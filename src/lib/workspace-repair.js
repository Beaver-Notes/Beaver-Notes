import { getWorkspaceSnapshots, appendBatch } from '@/lib/native/yjs';
import { getDeviceId } from '@/lib/yjs/helpers';
import { getWorkspaceDoc } from '@/lib/yjs/meta-doc';
import * as Y from 'yjs';

/** The fields the workspace doc's `notes` map carries per note. */
const NOTE_FIELDS = [
  'id',
  'title',
  'folderId',
  'labels',
  'isArchived',
  'isLocked',
  'isBookmarked',
  'isFullWidth',
  'createdAt',
  'updatedAt',
  'deletedAt',
];

const EMPTY = { notes: {}, folders: {}, labels: [], labelColors: {} };

/** A Yjs scalar or nested type read as the plain value the stores use. */
function plain(raw) {
  if (raw === undefined || raw === null) return raw;
  if (typeof raw === 'object' && typeof raw.toJSON === 'function') return raw.toJSON();
  return raw;
}

/** One note entry out of the doc's `notes` map. */
function noteEntry(id, value) {
  const entry = { id };
  for (const field of NOTE_FIELDS) {
    const raw = value?.get?.(field);
    if (raw !== undefined) entry[field] = plain(raw);
  }
  return entry;
}

/** The four things a workspace keeps in its meta doc, read out of `doc`. */
function readDoc(doc) {
  const notes = {};
  for (const [id, value] of doc.getMap('notes').entries()) {
    notes[id] = noteEntry(id, value);
  }
  const folders = {};
  for (const [id, value] of doc.getMap('folders').entries()) {
    folders[id] = plain(value) || {};
  }
  const labels = doc
    .getArray('labels')
    .toArray()
    .map(plain)
    .filter((name) => typeof name === 'string' && name);
  const labelColors = plain(doc.getMap('labelColors')) || {};
  return { notes, folders, labels, labelColors };
}

/** The workspace that is open right now: what a repair would write into. */
export function readActiveWorkspaceMeta() {
  try {
    return readDoc(getWorkspaceDoc());
  } catch (err) {
    console.warn('[repair] active workspace unreadable:', err?.message || err);
    return { ...EMPTY };
  }
}

/**
 * Another workspace on this device, read from its stored meta doc.
 *
 * `readable` is false when there is no meta to read, which is not the same as a
 * workspace with no notes: a legacy or never-opened workspace keeps its notes in
 * `note_content` and has no meta doc yet. Callers must not treat an unreadable
 * side as empty.
 */
export async function readWorkspaceMeta(workspaceId) {
  if (!workspaceId) return { ...EMPTY, readable: false };
  let snapshot;
  try {
    const snapshots = await getWorkspaceSnapshots(workspaceId, ['meta']);
    snapshot = snapshots?.meta;
  } catch (err) {
    console.warn('[repair] workspace meta unavailable:', err?.message || err);
    return { ...EMPTY, readable: false };
  }
  if (!snapshot || !snapshot.length) return { ...EMPTY, readable: false };
  const doc = new Y.Doc();
  try {
    Y.applyUpdate(doc, snapshot);
    return { ...readDoc(doc), readable: true };
  } catch (err) {
    console.warn('[repair] workspace meta unreadable:', err?.message || err);
    return { ...EMPTY, readable: false };
  } finally {
    doc.destroy();
  }
}

/**
 * Note ids whose copy in `target` is not at least as new as in `source`.
 *
 * The ids are the identity a repair works on; the timestamp decides whether a
 * note shared by both sides still needs its content carried over. A note that
 * cannot prove the target is current counts as needing it, because a merge that
 * appends a stored update is harmless while a skipped one loses an edit.
 */
export function isNewerNote(sourceNote, targetNote) {
  const mine = Number(sourceNote?.updatedAt);
  const theirs = Number(targetNote?.updatedAt);
  if (!Number.isFinite(theirs)) return true;
  if (!Number.isFinite(mine)) return true;
  return mine > theirs;
}

function isNewerMetadata(sourceNote, targetNote) {
  const mine = Number(sourceNote?.updatedAt);
  const theirs = Number(targetNote?.updatedAt);
  return Number.isFinite(mine) && Number.isFinite(theirs) && mine > theirs;
}

export function newerNoteIds(source, target) {
  const ids = [];
  for (const [id, note] of Object.entries(source?.notes || {})) {
    if (!target?.notes?.[id]) continue;
    if (isNewerNote(note, target.notes[id])) ids.push(id);
  }
  return ids;
}

/**
 * Every folder the source workspace has that the target lacks. A twin archive
 * is being retired, so empty folders and the folder tree are part of what the
 * user is keeping; folders with the same id already in the target are left
 * alone (the active workspace wins a metadata collision).
 */
function foldersToSeed(allFolders, existingFolders) {
  const wanted = {};
  for (const [id, folder] of Object.entries(allFolders || {})) {
    if (!id || existingFolders?.[id] || !folder) continue;
    wanted[id] = folder;
  }
  return wanted;
}

/** All source labels and colours the target lacks, not just those on new notes. */
function labelsToSeed(sourceLabels, allColors, existingLabels, existingColors = {}) {
  const have = new Set(existingLabels || []);
  const labels = [];
  const labelColors = {};
  for (const name of sourceLabels || []) {
    if (!name || labels.includes(name)) continue;
    if (!have.has(name)) labels.push(name);
    if (allColors?.[name] && !existingColors?.[name]) labelColors[name] = allColors[name];
  }
  return { labels, labelColors };
}

/**
 * Carry notes that exist only in one workspace into the active one.
 *
 * The repair of a workspace that an account copied before adoption existed: the
 * local original holds notes the account's copy never received (or holds them
 * newer), and it is not the active workspace, so both its bodies and its meta
 * are read through the native side. Nothing is removed from either workspace
 * here — the caller retires the local copy only after this returns, and only
 * writes what it reports.
 *
 * Bodies go in as stored Yjs bytes (no decryption, so a locked note stays
 * locked) and the CRDT merge keeps both sides' content. Metadata is seeded only
 * for notes the target does not have: a shared note keeps the account's copy of
 * its title, folder and dates, or a second device would overwrite them back.
 *
 * @param {string} sourceId the workspace to read from (not necessarily active)
 * @param {string[]} noteIds the notes to carry
 * @returns `{ ids, meta, folders, labels, labelColors }`, all empty when nothing
 *   could be read — never a partial write.
 */
export async function carryNotesIntoActiveWorkspace(sourceId, noteIds) {
  const ids = [...new Set((Array.isArray(noteIds) ? noteIds : []).filter(Boolean))];
  if (!sourceId) {
    return { ids: [], meta: [], folders: {}, labels: [], labelColors: {} };
  }

  const [bodies, source] = await Promise.all([
    ids.length ? getWorkspaceSnapshots(sourceId, ids) : Promise.resolve({}),
    readWorkspaceMeta(sourceId),
  ]);
  // A note whose body never reached the store (created but never opened) has
  // nothing to carry; skipping it beats creating a card that opens empty.
  const carried = ids.filter((id) => bodies[id] && bodies[id].length > 0);
  if (carried.length > 0) {
    await appendBatch(
      carried,
      carried.map((id) => bodies[id]),
      carried.map(() => getDeviceId()),
    );
  }

  const active = readActiveWorkspaceMeta();
  // New notes get their full meta. A shared note whose local copy is newer
  // also carries its meta (title, folder, labels, dates) so the merge is not
  // body-only and the user's newer metadata is not lost to the stale copy.
  const meta = [];
  for (const id of carried) {
    const sourceNote = source.notes[id];
    const existing = active.notes[id];
    if (!existing) {
      meta.push(sourceNote || { id, title: '' });
    } else if (sourceNote && isNewerMetadata(sourceNote, existing)) {
      // Never overwrite an existing note from missing/stale local meta.
      meta.push(sourceNote);
    }
  }
  const folders = foldersToSeed(source.folders, active.folders);
  const { labels, labelColors } = labelsToSeed(
    source.labels,
    source.labelColors,
    active.labels,
    active.labelColors,
  );
  return { ids: carried, meta, folders, labels, labelColors };
}
