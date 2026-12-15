import { isChunkSlot, isManifestSlot } from '@/lib/yjs/chunking.js';

// A version is a record of an edit, so a push alone is not enough: the sync
// engine also pushes chunk re-seeds, manifest bumps and echoes, and each of
// those used to append a history entry the user never made. This module is the
// single marker for "the user changed this note since its last version".
//
// Kept in its own file (no store/API imports) because the note persist path
// imports it on every keystroke flush; `record-commits.js` reads the same map.
// Persisted, so an edit still waiting for its push survives a restart — while a
// plain relaunch of an untouched note commits nothing.
const EDITED_KEY = 'beaver:history-edited-at';
const EDITED_TTL_MS = 7 * 24 * 60 * 60 * 1000;

const editedAt = load();

function load() {
  let parsed = {};
  try {
    parsed = JSON.parse(localStorage.getItem(EDITED_KEY) || '{}');
  } catch {
    return new Map();
  }
  const now = Date.now();
  return new Map(
    Object.entries(parsed)
      .map(([noteId, at]) => [noteId, Number(at) || 0])
      .filter(([, at]) => at > 0 && now - at < EDITED_TTL_MS),
  );
}

function persist() {
  // Map keeps insertion order, so the oldest notes fall off first.
  if (editedAt.size > 1024) {
    for (const key of [...editedAt.keys()].slice(0, 512)) editedAt.delete(key);
  }
  try {
    localStorage.setItem(EDITED_KEY, JSON.stringify(Object.fromEntries(editedAt)));
  } catch {
    /* Privacy mode or quota: the in-memory copy still covers this session. */
  }
}

/** Mark a note as edited by the user. Chunk slots and the manifest are ignored. */
export function markNoteEdited(noteId) {
  if (!noteId || isChunkSlot(noteId) || isManifestSlot(noteId)) return;
  editedAt.set(noteId, Date.now());
  persist();
}

/** True when the note has an edit newer than its last recorded version. */
export function hasLocalEdit(noteId) {
  const at = editedAt.get(noteId);
  return Boolean(at) && Date.now() - at < EDITED_TTL_MS;
}

/** The edit is now covered by a version (or was already committed). */
export function clearLocalEdit(noteId) {
  if (!editedAt.delete(noteId)) return;
  persist();
}

/// Test seam: the map persists across cases in one module graph.
export function _resetLocalEdits() {
  editedAt.clear();
  try {
    localStorage.removeItem(EDITED_KEY);
  } catch {
    /* No storage in this environment. */
  }
}
