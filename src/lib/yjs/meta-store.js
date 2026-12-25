/** Meta Yjs hydration: pushes workspace-doc changes into Pinia, backfills previews. */

import * as Y from 'yjs';
import {
  appendBatch,
  getSnapshots,
  getWorkspaceSnapshots,
  undecodableSnapshotIds,
} from '@/lib/native/yjs.js';
import { buildNotePreview } from '@/utils/note/cardPreview.js';
import { isEncryptedContent } from '@/utils/crypto/encryption.js';
import { extractTextFromContent } from '@/utils/note/serializer.js';
import { useFolderStore } from '@/store/folder';
import { useNoteStore } from '@/store/note';
import { useLabelStore } from '@/store/label';
import { saveNote, syncSearchIndex, isSearchIndexCurrent } from '@/store/note/index';
import { yMapToObj, toUint8Array, getDeviceId } from '@/lib/yjs/helpers.js';
import { getWorkspaceDoc } from './meta-doc.js';
import { registerWsKeyForNotes } from '@/utils/sync/shared-keys.js';
import { getCachedWorkspaceKey } from '@/lib/api/workspaces';
import { useWorkspaceStore } from '@/store/workspace';
import { mergeNoteEntry, diffRemovedNoteIds } from './meta-merge.js';
import { isPendingNoteMeta } from './shared.js';
import {
  normalizeEpochTimestamp,
  noteDateEpoch,
  recoverTruncatedEpoch,
} from '@/utils/note/timestamps.js';

function buildNotePreviewFromContent(merged, content) {
  return buildNotePreview({
    content,
    preview: merged.preview || merged.searchText,
    searchText: merged.searchText,
    hidden: false,
  });
}

// Lazy: @tiptap/y-tiptap pulls in prosemirror; don't load until a preview needs it.
let yXmlToJsonPromise = null;
async function yXmlFragmentToProsemirrorJSON(xmlFragment) {
  if (!yXmlToJsonPromise) {
    yXmlToJsonPromise = import('@tiptap/y-tiptap');
  }
  const mod = await yXmlToJsonPromise;
  return mod.yXmlFragmentToProsemirrorJSON(xmlFragment);
}

/** Decode a batch of Yjs note snapshots into ProseMirror JSON, id by id. */
async function contentsFromSnapshots(snapshots, noteIds) {
  const contents = {};
  for (const id of noteIds) {
    const snapshot = snapshots?.[id];
    if (!snapshot || snapshot.length === 0) continue;
    const tmp = new Y.Doc();
    try {
      Y.applyUpdate(tmp, toUint8Array(snapshot));
      contents[id] = await yXmlFragmentToProsemirrorJSON(
        tmp.getXmlFragment('content'),
      );
    } catch (err) {
      console.warn('[meta-yjs] content load failed for', id, err);
    } finally {
      tmp.destroy();
    }
  }
  return contents;
}

/** Batch-load note CONTENT as ProseMirror JSON from Yjs snapshots (only content store). Missing notes absent, caller falls back. */
export async function readNoteContents(noteIds) {
  if (!Array.isArray(noteIds) || noteIds.length === 0) return {};
  let snapshots;
  try {
    snapshots = await getSnapshots(noteIds);
  } catch (err) {
    console.warn('[meta-yjs] snapshot batch failed', err);
    return {};
  }
  return contentsFromSnapshots(snapshots, noteIds);
}

/**
 * The same content decode for a workspace that is not the active one: the
 * account export reads every selected workspace without switching to it.
 */
export async function readWorkspaceNoteContents(workspaceId, noteIds) {
  if (!workspaceId || !Array.isArray(noteIds) || noteIds.length === 0) return {};
  let snapshots;
  try {
    snapshots = await getWorkspaceSnapshots(workspaceId, noteIds);
  } catch (err) {
    console.warn('[meta-yjs] workspace snapshot batch failed', err);
    return {};
  }
  return contentsFromSnapshots(snapshots, noteIds);
}

/** Evict store notes absent from the doc, except those whose meta write is
 * still in flight (store.add): the note exists in Pinia before its Yjs meta. */
function evictRemovedNotes(noteStore, docIds) {
  const removed = diffRemovedNoteIds(Object.keys(noteStore.data), docIds);
  for (const id of removed) {
    if (isPendingNoteMeta(id)) continue;
    delete noteStore.data[id];
  }
  // Evictions change folder counts (notes disappeared); caller rebuilds when >0.
  return removed.length;
}

/** Push workspace-doc changes into Pinia (one-way doc to store). Idempotent, Y.Doc is metadata truth, content lives per-note. */
export async function writeStoresFromWorkspace(changedNoteIds, metaChanges) {
  const doc = getWorkspaceDoc();
  const folderStore = useFolderStore();
  const labelStore = useLabelStore();
  const noteStore = useNoteStore();

  const yLabels = doc.getArray('labels');
  const yLabelColors = doc.getMap('labelColors');
  const yFolders = doc.getMap('folders');
  const yNotes = doc.getMap('notes');

  // Peers' note docs are sealed with this workspace's key, but the pull only
  // learns the ids from this map. Register the key again on every projection:
  // on a fresh device the workspace key arrives before the note list, so the
  // one-shot registration at init sees no ids and their rows stay unreadable.
  try {
    const wsId = useWorkspaceStore().activeId;
    void registerWsKeyForNotes([...yNotes.keys()], wsId ? getCachedWorkspaceKey(wsId) : null);
  } catch (err) {
    // Sync prefix (store/key lookup): a throw here is an uncaught timer error
    // when the projection runs from a debounce, not a catchable rejection.
    console.warn('[meta-yjs] ws key registration skipped:', err?.message || err);
  }

  // A meta-doc pull used to force a full-list sweep (every note re-merged,
  // re-indexed, re-rendered) several times a minute on big shared workspaces.
  // Keep the per-id path instead: entries hydrate individually, and 'meta'
  // only forces the folder/label/color rebuilds plus eviction. Eviction reads
  // the full doc key set, so notes the doc still holds are never pruned.
  const sweptMeta = changedNoteIds instanceof Set && changedNoteIds.has('meta');
  const changedIds = changedNoteIds instanceof Set
    ? (sweptMeta ? new Set([...changedNoteIds].filter((id) => id !== 'meta')) : changedNoteIds)
    : null;
  const isInitialHydration = !metaChanges;
  let foldersNeedRebuild = isInitialHydration || metaChanges.folders || sweptMeta;
  let labelsNeedRebuild =
    isInitialHydration ||
    metaChanges.labels ||
    metaChanges.labelColors ||
    sweptMeta;

  // Folder counts derive from folderId (+ existence); rebuild the O(n) map
  // only when one of those actually changed instead of on every burst.
  let folderCountsDirty = isInitialHydration || sweptMeta;

  // Incremental batches rebuild only when flagged: avoids app-wide re-renders at scale. Initial rebuilds all.
  if (foldersNeedRebuild) {
    const folders = {};
    for (const [id, yFolder] of yFolders.entries()) {
      folders[id] = yMapToObj(yFolder);
    }
    folderStore.data = folders;
    folderStore._rebuildIndex();
  }

  if (labelsNeedRebuild) {
    labelStore.data = [...new Set(yLabels.toArray())];
    labelStore.colors = yMapToObj(yLabelColors);
  }

  // Content lives in per-note Yjs docs; previews without an in-memory
  // content source are built from the note's snapshot (batched below).
  const pendingPreviews = [];

  if (changedIds) {
    for (const id of changedIds) {
      const yNote = yNotes.get(id);
      if (!yNote) continue;
      const meta = yMapToObj(yNote);
      const existing = noteStore.data[id] || {};
      const { note: merged, needsSnapshot } = mergeNoteEntry(existing, meta);
      if (needsSnapshot) pendingPreviews.push(id);
      if (
        !existing.id ||
        existing.folderId !== merged.folderId ||
        existing.isArchived !== merged.isArchived
      ) {
        folderCountsDirty = true;
      }
      noteStore.data[id] = merged;
      // Remote/peered notes only reached the store here; without this they stay
      // unsearchable until the next launch rebuilds the index. Local saves
      // already re-indexed via saveNote → syncSearchIndex, so skip the
      // redundant re-tokenization when the index is known-current.
      if (!isSearchIndexCurrent(merged)) syncSearchIndex(merged);
    }

    if (evictRemovedNotes(noteStore, new Set(yNotes.keys())) > 0) {
      folderCountsDirty = true;
    }
  } else {
    for (const [id, yNote] of yNotes.entries()) {
      const meta = yMapToObj(yNote);
      const existing = noteStore.data[id] || {};
      const { note: merged, needsSnapshot } = mergeNoteEntry(existing, meta);
      if (needsSnapshot) pendingPreviews.push(id);
      if (
        !existing.id ||
        existing.folderId !== merged.folderId ||
        existing.isArchived !== merged.isArchived
      ) {
        folderCountsDirty = true;
      }
      noteStore.data[id] = merged;
      if (!isSearchIndexCurrent(merged)) syncSearchIndex(merged);
    }

    if (evictRemovedNotes(noteStore, new Set(yNotes.keys())) > 0) {
      folderCountsDirty = true;
    }
    // Full sweep: projections came from the whole doc, keep the old behavior.
    folderCountsDirty = true;
  }

  // Direct Yjs hydration bypasses the store's incremental counters. Skipped
  // when nothing folder-relevant changed: the version bump busts the Pinia
  // getter cache and used to force O(n) work + re-renders on every burst.
  if (folderCountsDirty) noteStore.rebuildFolderCounts();

  // Batch-load snapshots for notes with no in-memory content source.
  if (pendingPreviews.length > 0) {
    let snapshots;
    try {
      snapshots = await getSnapshots(pendingPreviews);
    } catch (err) {
      console.warn('[meta-yjs] batch preview load failed', err);
    }
    if (snapshots) {
      let syncNoteMeta;
      try {
        ({ syncNoteMeta } = await import('./workspace-doc.js'));
      } catch (err) {
        console.warn('[meta-yjs] batch preview load failed', err);
      }
      if (syncNoteMeta) {
        for (const id of pendingPreviews) {
          const snapshot = snapshots?.[id];
          if (!snapshot || snapshot.length === 0) continue;
          const tmp = new Y.Doc();
          try {
            Y.applyUpdate(tmp, toUint8Array(snapshot));
            const content = await yXmlFragmentToProsemirrorJSON(
              tmp.getXmlFragment('content'),
            );
            const merged = noteStore.data[id];
            if (!merged) continue;
            const text = extractTextFromContent(content);
            if (text) merged.searchText = text;
            const { cardPreview, preview } = buildNotePreviewFromContent(
              merged,
              content,
            );
            merged.cardPreview = cardPreview;
            if (!merged.preview) merged.preview = preview;
            // The index was built from the store projection before this load,
            // so it held the old preview text; re-index now that the Yjs
            // content is the source, or a note edited before the last quit
            // stays unsearchable by its new text until it is opened (S-4).
            if (text) syncSearchIndex(merged);
            // Persist the built preview so next launch skips content conversion.
            syncNoteMeta(merged);
          } catch (err) {
            console.warn('[meta-yjs] preview load failed for', id, err);
          } finally {
            tmp.destroy();
          }
        }
      }
    }
  }
}

/**
 * Cold-start helper: fill `searchText` for notes whose content lives only in
 * their per-note Yjs doc, so the search index can be rebuilt with full text.
 * One batched snapshot round-trip for the whole library.
 *
 * A note is skipped when its searchText already looks complete — i.e. it was
 * extracted from content (via editing) rather than copied from the truncated
 * workspace-doc `preview` (which is capped at 400 chars).
 */
export async function ensureSearchTextFromSnapshots(data) {
  const ids = [];
  for (const [id, note] of Object.entries(data)) {
    if (!note || note.isLocked || isEncryptedContent(note.content) || note.content) {
      continue;
    }
    if (note.searchText && !(note.preview && note.searchText === note.preview)) {
      continue;
    }
    ids.push(id);
  }
  if (ids.length === 0) return;

  let snapshots = {};
  try {
    snapshots = await getSnapshots(ids);
  } catch (err) {
    console.warn('[meta-yjs] search-text snapshot batch failed', err);
    return;
  }

  for (const id of ids) {
    const snapshot = snapshots?.[id];
    const note = data[id];
    if (!snapshot || snapshot.length === 0 || !note) continue;
    try {
      const tmp = new Y.Doc();
      Y.applyUpdate(tmp, toUint8Array(snapshot));
      const content = await yXmlFragmentToProsemirrorJSON(
        tmp.getXmlFragment('content')
      );
      const text = extractTextFromContent(content);
      if (!text) continue;
      note.searchText = text;
      if (!note.preview) note.preview = text;
      // saveNote syncs the entry into the MiniSearch index
      await saveNote(id, note);
    } catch (err) {
      console.warn('[meta-yjs] search-text extraction failed for', id, err);
    }
  }
}

/** Seed workspace Y.Doc from legacy data (no KV reads) in one seed transaction. Yjs delete plus doc wipe is tombstone. */
export async function seedWorkspaceDocFromData(
  notes,
  folders,
  labels,
  labelColors,
  deletedIds,
  deletedFolderIds,
  excludeIds,
  { skipExistingNotes = false, mergeExistingNotes = false } = {},
) {
  const doc = getWorkspaceDoc();
  const yNotes = doc.getMap('notes');
  const yFolders = doc.getMap('folders');
  const yLabels = doc.getArray('labels');
  const yLabelColors = doc.getMap('labelColors');

  const SEED_META_FIELDS = [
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
    'cardPreview',
    'preview',
    'searchText',
  ];

  let seededNotes = 0;
  let updatedNotes = 0;
  let seededFolders = 0;
  let seededLabels = 0;
  // A note/folder the legacy app deleted must never be recreated by an import.
  const deletedNoteIds =
    deletedIds instanceof Set
      ? deletedIds
      : new Set(Object.keys(deletedIds || {}));
  const deletedFolderIdsSet =
    deletedFolderIds instanceof Set
      ? deletedFolderIds
      : new Set(Object.keys(deletedFolderIds || {}));

  doc.transact(() => {
    for (const [id, note] of Object.entries(notes || {})) {
      // Notes skipped during conversion (empty/corrupt/no-id) get no meta,
      // so they can never strand as doc-less cards.
      if (excludeIds?.has(id)) continue;
      if (deletedNoteIds.has(id) || deletedNoteIds.has(note?.id)) continue;
      // A resumed import must not clobber titles/previews edited since the
      // partial import (nor resurrect notes the user deleted).
      if (skipExistingNotes && yNotes.has(id)) continue;
      const existingNote = yNotes.get(id);
      if (existingNote instanceof Y.Map && mergeExistingNotes) {
        // Twin repair: a shared note whose source copy is newer updates its
        // metadata in place without replacing the Y.Map identity.
        for (const field of SEED_META_FIELDS) {
          if (field === 'createdAt' || field === 'updatedAt') {
            const raw = note[field];
            if (raw === undefined) continue;
            const normalized = normalizeEpochTimestamp(raw);
            if (!Number.isFinite(normalized)) continue;
            const year = new Date(normalized).getUTCFullYear();
            if (year < 2000 || year > 2100) continue;
            existingNote.set(field, normalized);
          } else if (field === 'labels' && Array.isArray(note.labels)) {
            // Labels are a Y.Array so concurrent add/remove merges per element;
            // replacing it with a plain array would be whole-array LWW.
            const desired = note.labels.filter((label) => typeof label === 'string');
            const current = existingNote.get('labels');
            if (current instanceof Y.Array) {
              const present = current.toArray();
              for (let i = present.length - 1; i >= 0; i--) {
                if (!desired.includes(present[i])) current.delete(i, 1);
              }
              const after = current.toArray();
              for (const label of desired) {
                if (!after.includes(label)) current.push([label]);
              }
            } else {
              const arr = new Y.Array();
              if (desired.length) arr.push(desired);
              existingNote.set('labels', arr);
            }
          } else if (note[field] !== undefined) {
            existingNote.set(field, note[field]);
          }
        }
        updatedNotes++;
        continue;
      }
      const yNote = new Y.Map();
      for (const field of SEED_META_FIELDS) {
        if (field === 'createdAt' || field === 'updatedAt') {
          // Legacy stores carry seconds as well as milliseconds for a date, and
          // an imported note read raw would show 1970 for the rest of its life
          // (C-76). Normalize here, at the one place the import writes a date,
          // and skip a value that cannot be a real date instead of storing it.
          const raw = note[field];
          if (raw === undefined) continue;
          const normalized = normalizeEpochTimestamp(raw);
          if (!Number.isFinite(normalized)) continue;
          const year = new Date(normalized).getUTCFullYear();
          if (year < 2000 || year > 2100) continue;
          yNote.set(field, normalized);
        } else if (field === 'labels' && Array.isArray(note.labels)) {
          const arr = new Y.Array();
          const desired = note.labels.filter((label) => typeof label === 'string');
          if (desired.length) arr.push(desired);
          yNote.set('labels', arr);
        } else if (note[field] !== undefined) {
          yNote.set(field, note[field]);
        }
      }
      yNotes.set(id, yNote);
      seededNotes++;
    }
    for (const [id, folder] of Object.entries(folders || {})) {
      if (deletedFolderIdsSet.has(id)) continue;
      if (yFolders.has(id)) continue;
      const yFolder = new Y.Map();
      for (const [k, v] of Object.entries(folder)) yFolder.set(k, v);
      yFolders.set(id, yFolder);
      seededFolders++;
    }
    for (const name of labels || []) {
      if (!yLabels.toArray().includes(name)) {
        yLabels.push([name]);
        seededLabels++;
      }
    }
    for (const [k, v] of Object.entries(labelColors || {})) {
      if (!yLabelColors.has(k)) yLabelColors.set(k, v);
    }
  }, 'seed');

  return { seededNotes, updatedNotes, seededFolders, seededLabels };
}

/** Reader adoption for a received note: when the meta mirror never carried a
 * title, take the sharer's authored `title` Y.Text (they author it on every
 * keystroke). Legacy docs keep the title as an XmlFragment, which getText
 * rejects — same guard as useNoteYjs's migration path. */
export function adoptDocTitle(note, doc) {
  if (!note || note.title || !doc) return false;
  try {
    const docTitle = doc.getText('title').toString();
    if (docTitle) {
      note.title = docTitle;
      return true;
    }
  } catch {
    /* legacy XmlFragment title: leave the mirror as-is */
  }
  return false;
}

/**
 * One-time backfill: rebuild missing cardPreview plus preview from Yjs snapshots. Deferred, non-blocking, once per device.
 * Returns true when some snapshots were still missing (the caller should retry; a first pass that ran
 * before the pull finished would otherwise leave empty cards forever). */
export async function backfillNotePreviews() {
  const noteStore = useNoteStore();
  const needsSnapshot = [];
  for (const [id, note] of Object.entries(noteStore.data || {})) {
    if (!note || !id || note.isLocked) continue;
    if (note.cardPreview && note.cardPreview.blocks?.length) continue;
    if (isEncryptedContent(note.content)) continue;
    needsSnapshot.push(id);
  }
  if (needsSnapshot.length === 0) {
    // A boot-time pass that saw no notes at all must NOT mark the install done:
    // its notes have not been pulled yet, and later arrivals keep empty cards.
    return Object.keys(noteStore.data || {}).length ? 'complete' : 'later';
  }
  const unresolved = new Set(needsSnapshot);

  let snapshots = {};
  try {
    snapshots = await getSnapshots(needsSnapshot);
  } catch (err) {
    console.warn('[meta-yjs] preview backfill batch failed', err);
    return;
  }

  let syncNoteMeta;
  try {
    ({ syncNoteMeta } = await import('./workspace-doc.js'));
  } catch (e) {
    console.warn('[meta-yjs] workspace-doc import failed', e);
    return;
  }
  for (const [id, snapshot] of Object.entries(snapshots)) {
    const note = noteStore.data[id];
    if (!note || !snapshot || snapshot.length === 0) continue;
    unresolved.delete(id);
    const tmp = new Y.Doc();
    try {
      Y.applyUpdate(tmp, toUint8Array(snapshot));
      // A received note whose meta entry never carried a title: adopt the
      // sharer's authored title instead of leaving the card "Untitled".
      adoptDocTitle(note, tmp);
      const content = await yXmlFragmentToProsemirrorJSON(
        tmp.getXmlFragment('content'),
      );
      // The store may have moved while the content was decoding (note
      // deleted, or a fresh meta write landed): carry the result onto the
      // live entry and skip when it is gone.
      const live = noteStore.data[id];
      if (!live) continue;
      if (!content || !content.content?.length) {
        if (note.title) {
          await saveNote(id, live);
          syncNoteMeta(live);
        }
        continue;
      }

      const previewText = extractTextFromContent(content);
      const { cardPreview, preview } = buildNotePreview({
        content,
        preview: previewText,
      });
      live.cardPreview = cardPreview;
      live.preview = preview;
      await saveNote(id, live);
      syncNoteMeta(live);
    } catch (err) {
      console.warn('[meta-yjs] preview backfill failed for', id, err);
    } finally {
      tmp.destroy();
    }
  }
  return unresolved.size > 0 ? 'later' : 'complete';
}

/** One-time repair: the workspace doc can carry `createdAt`/`updatedAt` in
 * seconds (an older build wrote them that way, so every note read as 1970 and
 * the list said "57 years ago"). Readers normalize at hydration (C-63), but a
 * read-time fix leaves the seconds value on disk: every other build, every other
 * device and every export still sees it. Write the corrected value back once —
 * one local transaction, so it persists and syncs like any meta edit.
 * Returns the number of fields rewritten. */
export async function repairLegacyTimestamps() {
  let transactWorkspace;
  try {
    ({ transactWorkspace } = await import('./workspace-doc.js'));
  } catch (e) {
    console.warn('[meta-yjs] timestamp repair: workspace-doc import failed', e);
    return { repaired: 0, failed: 1 };
  }
  const yNotes = getWorkspaceDoc().getMap('notes');
  let repaired = 0;
  try {
    transactWorkspace(() => {
      for (const [, yNote] of yNotes.entries()) {
        if (!yNote || typeof yNote.get !== 'function') continue;
        for (const key of ['createdAt', 'updatedAt']) {
          const raw = yNote.get(key);
          if (raw === undefined || raw === null) continue;
          const normalized = normalizeEpochTimestamp(raw);
          // A sentinel, an unparseable value or an already-correct one is left
          // alone: only a real seconds/microseconds date is rewritten.
          if (!Number.isFinite(normalized) || normalized === raw) continue;
          yNote.set(key, normalized);
          repaired++;
        }
      }
    });
  } catch (err) {
    console.warn('[meta-yjs] timestamp repair failed', err);
    return { repaired: 0, failed: 1 };
  }
  if (repaired > 0) {
    console.warn(
      `[meta-yjs] timestamp repair rewrote ${repaired} note timestamp(s) from seconds to milliseconds`,
    );
  }
  return { repaired, failed: 0 };
}

/**
 * Persist the repair for note dates whose millisecond epoch was truncated to
 * 32 bits in transit (1797428581421 -> 2132251693 -> read as 2037). Readers
 * already recover the value in memory; write it back once to the workspace
 * meta doc so every device and export sees the real date. Idempotent: a repaired
 * timestamp is a normal 13-digit epoch and is left alone on the next pass.
 */
export async function repairTruncatedNoteTimestamps() {
  let transactWorkspace;
  try {
    ({ transactWorkspace } = await import('./workspace-doc.js'));
  } catch (e) {
    console.warn('[meta-yjs] truncated timestamp repair: import failed', e);
    return { repaired: 0, failed: 1 };
  }
  const yNotes = getWorkspaceDoc().getMap('notes');
  let repaired = 0;
  try {
    transactWorkspace(() => {
      for (const [, yNote] of yNotes.entries()) {
        if (!yNote || typeof yNote.get !== 'function') continue;
        for (const key of ['createdAt', 'updatedAt']) {
          const raw = yNote.get(key);
          if (typeof raw !== 'number') continue;
          const recovered = recoverTruncatedEpoch(raw);
          if (recovered === null || recovered === raw) continue;
          yNote.set(key, recovered);
          repaired++;
        }
      }
    });
  } catch (err) {
    console.warn('[meta-yjs] truncated timestamp repair failed', err);
    return { repaired: 0, failed: 1 };
  }
  if (repaired > 0) {
    console.warn(
      `[meta-yjs] truncated timestamp repair restored ${repaired} note date field(s)`,
    );
  }
  return { repaired, failed: 0 };
}

/**
 * One-time repair for a note created by an older 5.0 build with a date below
 * the seconds threshold (e.g. 822106459, which reads as 1996 or as no date).
 *
 * The stored value cannot be normalized, but the note's activity log still holds
 * the exact times: its earliest entry is the creation, its latest the last edit.
 * Only a note whose stored date is unusable (`noteDateEpoch` null) and that has
 * an entry at all is touched; a real date is never replaced.
 */
export async function repairUndatedTimestamps() {
  let transactWorkspace;
  let activityList;
  try {
    ({ transactWorkspace } = await import('./workspace-doc.js'));
    const { commands } = await import('@/lib/tauri/bindings');
    activityList = commands?.activityList;
  } catch (err) {
    console.warn('[meta-yjs] undated timestamp repair: imports failed', err);
    return { repaired: 0, failed: 1 };
  }
  if (typeof activityList !== 'function') return { repaired: 0, failed: 1 };
  const yNotes = getWorkspaceDoc().getMap('notes');
  const need = [];
  for (const [noteId, yNote] of yNotes.entries()) {
    if (!yNote || typeof yNote.get !== 'function') continue;
    const created = noteDateEpoch(yNote.get('createdAt'));
    const updated = noteDateEpoch(yNote.get('updatedAt'));
    if (created !== null && updated !== null) continue;
    need.push(noteId);
  }
  if (need.length === 0) return { repaired: 0, failed: 0 };

  let failed = 0;
  let lastRepairError = '';
  const times = new Map();
  for (const noteId of need) {
    try {
      // The typed binding answers `{ status, data }`, never the array itself:
      // mapping the wrapper threw and every undated note failed the repair.
      const reply = await activityList(noteId, 200, null);
      if (reply?.status !== 'ok') {
        failed++;
        lastRepairError = String(
          reply?.error?.message || reply?.error || 'activity list failed',
        );
        continue;
      }
      const ats = (reply.data || [])
        .map((entry) => Number(entry?.at))
        .filter((at) => Number.isFinite(at) && at >= 1e9);
      if (ats.length === 0) continue;
      times.set(noteId, {
        createdAt: Math.min(...ats),
        updatedAt: Math.max(...ats),
      });
    } catch (err) {
      failed++;
      lastRepairError = String(err?.message || err);
    }
  }
  if (times.size === 0) {
    return failed > 0
      ? { repaired: 0, failed, error: lastRepairError }
      : { repaired: 0, failed };
  }

  let repaired = 0;
  try {
    transactWorkspace(() => {
      for (const [noteId, t] of times) {
        const yNote = yNotes.get(noteId);
        if (!yNote) continue;
        yNote.set('createdAt', t.createdAt);
        yNote.set('updatedAt', t.updatedAt);
        repaired++;
      }
    });
  } catch (err) {
    console.warn('[meta-yjs] undated timestamp repair failed', err);
    return { repaired: 0, failed: failed + 1 };
  }
  if (repaired > 0) {
    try {
      useNoteStore().data = useNoteStore().data;
    } catch {
      // The projection below the repair refreshes the store anyway.
    }
  }
  return { repaired, failed };
}

/**
 * True while any note still carries a stored date that cannot be a real one
 * (missing/null, before 2000 or after 2100). The imported-date repair is
 * idempotent, so gating it on this instead of a done-once marker lets it heal
 * a vault restored from backup or synced from an older device while writing
 * nothing on a healthy one.
 */
export function hasImplausibleNoteTimestamps() {
  let yNotes;
  try {
    yNotes = getWorkspaceDoc()?.getMap('notes');
  } catch {
    return false;
  }
  if (!yNotes) return false;
  const min = Date.UTC(2000, 0, 1);
  const max = Date.UTC(2100, 0, 1);
  const plausible = (value) => {
    if (value === undefined || value === null || value === '') return false;
    const numeric = typeof value === 'number' ? value : Number(value);
    return Number.isFinite(numeric) && numeric >= min && numeric < max;
  };
  for (const [, yNote] of yNotes.entries()) {
    if (!yNote || typeof yNote.get !== 'function') continue;
    if (!plausible(yNote.get('createdAt'))) return true;
    if (!plausible(yNote.get('updatedAt'))) return true;
  }
  return false;
}

/**
 * One-time repair for notes whose meta dates were written by the legacy import
 * (C-76).
 *
 * The version 4 → version 5 import wrote `createdAt`/`updatedAt` values that are
 * neither seconds nor milliseconds: on the reporter's vault 233 of 284 notes read
 * 1914–2033, 162 of them negative, and the values match nothing in the version 4
 * store (not even permuted, within ±2 ms), so they cannot be normalized — they
 * have to be replaced from the source that still has the truth. The version 4
 * `config.json` (read through `migrationReadLegacyData`) carries the same note ids
 * with correct millisecond dates, so this copies them back, per id.
 *
 * `legacyNotes` is `{ [noteId]: { createdAt, updatedAt } }` from that file. A
 * note the legacy store does not know, or a date that is not a plausible epoch
 * (below 2000, above 2100), is left untouched: this replaces wrong values with
 * real ones and never invents a date.
 */
export function repairImportedTimestamps(legacyNotes) {
  let transactWorkspace;
  const notes = legacyNotes && typeof legacyNotes === 'object' ? legacyNotes : {};
  return import('./workspace-doc.js')
    .then((mod) => {
      transactWorkspace = mod.transactWorkspace;
      const yNotes = getWorkspaceDoc().getMap('notes');
      let repaired = 0;
      let unmatched = 0;
      const min = Date.UTC(2000, 0, 1);
      const max = Date.UTC(2100, 0, 1);
      const plausible = (value) => {
        const numeric = typeof value === 'number' ? value : Number(value);
        return Number.isFinite(numeric) && numeric >= min && numeric < max
          ? numeric
          : null;
      };
      transactWorkspace(() => {
        for (const [noteId, yNote] of yNotes.entries()) {
          if (!yNote || typeof yNote.get !== 'function') continue;
          const legacy = notes[noteId];
          if (!legacy) {
            unmatched++;
            continue;
          }
          for (const key of ['createdAt', 'updatedAt']) {
            const real = plausible(legacy[key]);
            if (real === null) continue;
            // Only a *current* value that cannot be a real date is replaced.
            // Rewriting every difference instead applied the older legacy value
            // over a good newer one on each start, which is the drift the
            // reporter saw: a note from days ago sliding back to years (C-78).
            const current = plausible(yNote.get(key));
            if (current !== null) continue;
            yNote.set(key, real);
            repaired++;
          }
        }
      });
      if (repaired > 0) {
        console.warn(
          `[meta-yjs] imported timestamp repair rewrote ${repaired} field(s) from the legacy store (${unmatched} note(s) had no legacy match)`,
        );
      }
      return { repaired, unmatched, failed: 0 };
    })
    .catch((err) => {
      console.warn('[meta-yjs] imported timestamp repair failed', err);
      return { repaired: 0, unmatched: 0, failed: 1 };
    });
}

/** One-time repair: legacy imports once seeded meta without a Yjs doc, stranding
 * unopenable, undeletable cards. Any note missing a snapshot gets a valid empty
 * doc (never deleted: an absent snapshot may just not have arrived yet, and
 * deleting the meta would orphan the content permanently). Only id-less entries,
 * which can never own a doc, are dropped. Locked notes are left alone. */
export async function repairStrandedNotes() {
  let removeNoteMeta;
  try {
    ({ removeNoteMeta } = await import('./workspace-doc.js'));
  } catch (e) {
    console.warn('[meta-yjs] stranded repair: workspace-doc import failed', e);
    return { repaired: 0, dropped: 0, failed: 1 };
  }
  const yNotes = getWorkspaceDoc().getMap('notes');
  const dropIds = [];
  const checkIds = [];
  for (const [id, yNote] of yNotes.entries()) {
    if (!id) {
      // Id-less meta can never own a doc (the converter skips no-id notes
      // before converting): drop without a snapshot round-trip.
      dropIds.push(id);
      continue;
    }
    if (!yNote || typeof yNote.get !== 'function') continue;
    if (yNote.get('isLocked')) continue;
    checkIds.push(id);
  }
  let snapshots = {};
  if (checkIds.length > 0) {
    try {
      snapshots = await getSnapshots(checkIds);
    } catch (err) {
      console.warn('[meta-yjs] stranded repair snapshot batch failed', err);
      return { repaired: 0, dropped: 0, failed: 1 };
    }
  }
  // A snapshot that is present but could not be decoded is not "stranded": it
  // has content this build cannot read, and writing an empty paragraph into it
  // would be a guess. `getSnapshots` reports those ids (C-48/C-51).
  const unreadable = undecodableSnapshotIds();
  const repairIds = [];
  let skippedUnreadable = 0;
  for (const id of checkIds) {
    const snapshot = snapshots?.[id];
    if (snapshot && snapshot.length > 0) continue;
    if (unreadable.has(id)) {
      skippedUnreadable += 1;
      continue;
    }
    repairIds.push(id);
  }
  if (skippedUnreadable > 0) {
    console.warn(
      `[meta-yjs] stranded repair skipped ${skippedUnreadable} note(s) whose snapshot could not be decoded`,
    );
  }
  let repaired = 0;
  let failed = 0;
  if (repairIds.length > 0) {
    try {
      // Empty paragraph, no schema/editor needed. Structurally identical to
      // what the converter writes for titled empty notes.
      const tmp = new Y.Doc();
      tmp.getXmlFragment('content').push([new Y.XmlElement('paragraph')]);
      const update = Y.encodeStateAsUpdate(tmp);
      tmp.destroy();
      const device = getDeviceId();
      await appendBatch(
        repairIds,
        repairIds.map(() => update),
        repairIds.map(() => device),
      );
      repaired = repairIds.length;
    } catch (err) {
      console.warn('[meta-yjs] stranded repair doc write failed', err);
      failed += repairIds.length;
    }
  }
  let dropped = 0;
  for (const id of dropIds) {
    try {
      removeNoteMeta(id);
      dropped++;
    } catch (err) {
      console.warn('[meta-yjs] stranded repair drop failed for', id, err);
      failed++;
    }
  }
  if (repaired > 0 || dropped > 0) {
    console.warn(
      `[meta-yjs] stranded repair: ${repaired} emptied, ${dropped} dropped`,
    );
  }
  return { repaired, dropped, failed };
}
