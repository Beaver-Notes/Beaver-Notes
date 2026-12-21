/** Workspace Y.Doc for metadata (folders, labels, tombstones, note meta). Content lives per-note. Owns lifecycle and sync. */

import * as Y from 'yjs';
import { getActivePinia } from 'pinia';
import { appendUpdate, getSnapshot, getUpdates } from '@/lib/native/yjs.js';
import { queueSyncWrite } from '@/utils/sync/pending-writes.js';
import { registerActiveDoc } from './shared.js';
import { getDeviceId, objToYMap, toUint8Array } from '@/lib/yjs/helpers.js';
import { getWorkspaceDoc, META_DOC_ID, onWorkspaceDocCreate } from './meta-doc.js';
import { getWsSync, setRoomKey, buildMetaRoomName, fireAndLog } from '@/lib/sync/ws-sync';
import { useWorkspaceStore } from '@/store/workspace';
import {
  getCachedWorkspaceKey,
  getCachedWorkspacePreviousKeys,
  recoverWorkspaceKeyHex,
} from '@/lib/api/workspaces';
import { logger } from '@/utils/logger';
import { loadOrCreateIdentity } from '@/utils/crypto/identity';
import { registerSharedSyncKey, registerWsKeyForNotes, setActiveWsKey } from '@/utils/sync/shared-keys';
import { normalizeEpochTimestamp } from '@/utils/note/timestamps.js';

// Re-export store hydration so consumers keep a single import path
export {
  writeStoresFromWorkspace,
  backfillNotePreviews,
  repairStrandedNotes,
  repairLegacyTimestamps,
  repairTruncatedNoteTimestamps,
  repairImportedTimestamps,
  repairUndatedTimestamps,
  hasImplausibleNoteTimestamps,
} from './meta-store.js';

const NOTE_META_FIELDS = [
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
  'preview',
  'cardPreview',
  'dir',
  'access',
];

// Per-doc guards, not module flags. A workspace switch destroys the doc and
// builds a fresh one; with a module flag stuck at `true`, that new doc got no
// persist handler and every meta write after the first switch was dropped
// silently — the note list then never reached SQLite or the server.
const persistDocs = new WeakSet();
const observedDocs = new WeakSet();

/**
 * Persist local meta writes for one doc. Idempotent per doc, and wired into
 * doc creation as well: a workspace switch builds a fresh doc, and without this
 * its meta writes (the note list!) would never reach SQLite or the server.
 */
function attachPersistHandler(doc) {
  if (persistDocs.has(doc)) return;
  doc.on('update', (update, origin, _doc, transaction) => {
    if (origin === 'load' || origin === 'sync' || origin === 'ws-relay') return;
    // Remote transactions are already persisted by the native pull path;
    // appending them here too echoes the same update back to the server.
    if (!transaction?.local) return;
    pendingMetaUpdates.push(update);
    scheduleMetaFlush();
  });

  persistDocs.add(doc);
}

onWorkspaceDocCreate(attachPersistHandler);

// One pagehide flush for the app lifetime. Attaching it per doc leaked a
// listener on every workspace switch (the doc is destroyed, the window
// listener is not).
if (typeof window !== 'undefined') {
  window.addEventListener('pagehide', flushPendingMetaUpdates);
}

// Debounced, merged persistence: a burst of meta edits would otherwise issue
// one SQLite IPC + AES encrypt per change. Buffer deltas, merge once
// (Y.mergeUpdates is lossless CRDT state), write once.
const META_FLUSH_DELAY_MS = 300;
let pendingMetaUpdates = [];
let metaFlushTimer = null;

function scheduleMetaFlush() {
  if (metaFlushTimer) clearTimeout(metaFlushTimer);
  metaFlushTimer = setTimeout(() => {
    metaFlushTimer = null;
    flushPendingMetaUpdates();
  }, META_FLUSH_DELAY_MS);
}

export async function flushPendingMetaUpdates() {
  if (pendingMetaUpdates.length === 0) return;
  const updates = pendingMetaUpdates.splice(0);
  const merged = Y.mergeUpdates(updates);
  if (merged.byteLength === 0) return;
  try {
    await persistWorkspace(merged);
  } catch {
    // Persist failed after retries: put the merged update back so a later
    // flush (next meta write, pagehide, next load) retries it instead of
    // silently losing the change (same policy as useNoteYjs.persistUpdate).
    pendingMetaUpdates.unshift(merged);
    scheduleMetaFlush();
  }
}

const MAX_WRITE_RETRIES = 3;
const WRITE_RETRY_DELAY_MS = 200;

// Best-effort IPC read with boot-transient retries. Returns null when the
// backend never answers; callers fall through to their next recovery step.
async function bootFetch(fn, label, attempts = 5) {
  for (let attempt = 1; attempt <= attempts; attempt++) {
    try {
      return await fn();
    } catch (err) {
      if (attempt === attempts) {
        logger.warn(
          `[meta-yjs] ${label} failed after ${attempts} attempts:`,
          err?.message,
        );
        return null;
      }
      await new Promise((r) => setTimeout(r, 500));
    }
  }
}

async function retryWrite(fn, label) {
  for (let attempt = 1; attempt <= MAX_WRITE_RETRIES; attempt++) {
    try {
      await fn();
      return;
    } catch (err) {
      if (attempt === MAX_WRITE_RETRIES) {
        console.error(
          `[meta-yjs] ${label} failed after ${MAX_WRITE_RETRIES} attempts:`,
          err,
        );
        throw err;
      }
      console.warn(
        `[meta-yjs] ${label} attempt ${attempt} failed, retrying...`,
        err,
      );
      await new Promise((r) => setTimeout(r, WRITE_RETRY_DELAY_MS));
    }
  }
}

async function persistWorkspace(update) {
  if (!update || update.byteLength === 0) return;
  // No swallow: a failed append must not dirty-kick Rust for a write that
  // never landed — flushPendingMetaUpdates re-buffers and retries instead.
  await retryWrite(
    () => appendUpdate(META_DOC_ID, update, getDeviceId()),
    `SQLite appendUpdate for meta`,
  );
  queueSyncWrite(META_DOC_ID);
}

export async function loadWorkspaceDoc() {
  // Flush buffered meta updates BEFORE reading SQLite so freshly seeded
  // state is persisted and can't be lost on reload.
  await flushPendingMetaUpdates();

  const doc = getWorkspaceDoc();
  // Already attached at doc creation; this covers a doc built before this module loaded.
  attachPersistHandler(doc);

  let snapshotLoaded = false;
  // ponytail: the backend can still be starting when the UI boots (migrations,
  // re-encryption). One failed read must not mean a permanently empty list,
  // so retry transient IPC failures before falling back to update replay.
  const snapshot = await bootFetch(
    () => getSnapshot(META_DOC_ID),
    'meta snapshot load',
  );
  try {
    if (snapshot && snapshot.length > 0) {
      Y.applyUpdate(doc, toUint8Array(snapshot), 'load');
      snapshotLoaded = true;
    }
  } catch (err) {
    console.error(
      '[meta-yjs] snapshot corrupted: attempting recovery from updates:',
      err?.message,
    );
  }

  // Recovery: replay individual updates, skip corrupted: snapshot invalid but history may be intact.
  if (!snapshotLoaded) {
    try {
      const updates = await bootFetch(
        () => getUpdates(META_DOC_ID),
        'meta update replay',
      );
      if (Array.isArray(updates) && updates.length > 0) {
        let applied = 0;
        for (const upd of updates) {
          try {
            const bytes = upd?.update
              ? toUint8Array(upd.update)
              : upd instanceof Uint8Array
                ? upd
                : null;
            if (bytes && bytes.byteLength > 0) {
              Y.applyUpdate(doc, bytes, 'load');
              applied++;
            }
          } catch {
            // Skip corrupted updates: best-effort recovery.
          }
        }
        if (applied > 0) {
          console.warn(
            `[meta-yjs] recovered ${applied}/${updates.length} updates from history`,
          );
        } else {
          console.warn(
            '[meta-yjs] all updates corrupted: starting with empty workspace doc',
          );
        }
      }
    } catch (updateErr) {
      console.warn('[meta-yjs] update replay also failed:', updateErr?.message);
    }
  }

  registerActiveDoc(META_DOC_ID, doc);

  const wsSync = getWsSync();
  const workspaceStore = useWorkspaceStore();
  const wsId = workspaceStore.activeId;
  if (wsId) {
    // Supply WORKSPACE key to Hocuspocus meta room before join, else inbound meta corrupts and grid goes blank.
    // joinMetaRoom parks the join when the key is missing and setRoomKey
    // revives it once the workspace fetch path repairs the envelope.
    await ensureMetaRoomKey(wsId).catch((err) => {
      console.warn(
        '[meta-yjs] could not derive workspace meta key:',
        err?.message || err,
      );
    });
    fireAndLog(wsSync.joinMetaRoom(wsId), `meta room join for workspace ${wsId} (doc load)`);
  }

  return doc;
}

/** Derive workspace key and register on Hocuspocus meta room. Cache to store wrapped key to API fetch. */
export async function ensureMetaRoomKey(wsId) {
  if (!wsId) return;
  // Cache-first, then the Phase 1 recovery helper: device KEM envelopes first,
  // then the legacy items-key envelope, so a workspace whose key predates
  // per-device envelopes still recovers its meta room. Never prompts; recovery
  // only reads and caches.
  let workspaceKeyHex = getCachedWorkspaceKey(wsId);
  if (!workspaceKeyHex) {
    const identity = await loadOrCreateIdentity();
    if (!identity?.privateKeyHex) {
      console.warn('[meta-yjs] missing encryption identity for meta key');
      return null;
    }
    workspaceKeyHex = await recoverWorkspaceKeyHex(wsId, identity);
  }
  if (!workspaceKeyHex) {
    console.warn('[meta-yjs] no recoverable workspace key for this device', wsId);
    return null;
  }
  // Durable `meta` doc seals under the shared workspace key, not the account
  // items key, so every member can read folders/labels. Registration must not
  // depend on the realtime relay: a failed room-key join used to abort here and
  // leave the Rust session sealing every row with the account items key, which
  // no peer (and no later session) can open.
  const previousKeys = getCachedWorkspacePreviousKeys?.(wsId) || [];
  setActiveWsKey(workspaceKeyHex);
  await registerSharedSyncKey(META_DOC_ID, workspaceKeyHex, previousKeys);
  // O7 Fix A: workspace note bodies seal under the workspace key too, so every
  // member can read each other's content. Registered per existing note id now;
  // new notes are covered by the meta-doc observer via registerWsKeyForNotes.
  await registerWsKeyForNotes(
    getWorkspaceDoc().getMap('notes').keys(),
    workspaceKeyHex,
    previousKeys
  );
  try {
    await setRoomKey(buildMetaRoomName(wsId), workspaceKeyHex);
  } catch (err) {
    console.warn('[meta-yjs] meta room key not applied:', err?.message || err);
  }
  return workspaceKeyHex;
}

let observerTimer = null;
let pendingChangedNoteIds = new Set();
let metaFlags = { folders: false, labels: false, labelColors: false };
export function observeWorkspace(callback, debounceMs = 150) {
  const doc = getWorkspaceDoc();
  if (observedDocs.has(doc)) return;
  doc.getMap('folders').observeDeep((_events, transaction) => {
    if (transaction?.origin === 'seed') return;
    metaFlags.folders = true;
    schedule();
  });
  doc.getMap('notes').observeDeep((events, transaction) => {
    if (transaction?.origin === 'seed') return;
    for (const event of events) {
      if (event.path?.length === 1) {
        pendingChangedNoteIds.add(event.path[0]);
      } else if (event.target === doc.getMap('notes')) {
        for (const key of event.keys?.keys() ?? []) {
          pendingChangedNoteIds.add(key);
        }
      }
    }
    schedule();
  });
  doc.getArray('labels').observeDeep((_events, transaction) => {
    if (transaction?.origin === 'seed') return;
    metaFlags.labels = true;
    schedule();
  });
  doc.getMap('labelColors').observeDeep((_events, transaction) => {
    if (transaction?.origin === 'seed') return;
    metaFlags.labelColors = true;
    schedule();
  });
  observedDocs.add(doc);

  function schedule() {
    if (observerTimer) clearTimeout(observerTimer);
    observerTimer = setTimeout(() => {
      observerTimer = null;
      const changed = pendingChangedNoteIds;
      pendingChangedNoteIds = new Set();
      // O7 Fix A: notes appearing after the initial join (created locally or
      // synced from a teammate) must also seal under the workspace key.
      try {
        void registerWsKeyForNotes([...changed], getCachedWorkspaceKey(useWorkspaceStore().activeId));
      } catch (err) {
        // Sync prefix (store/key lookup) runs inside the timer: a throw here
        // would be an uncaught timer error and skip the projection below.
        console.warn('[meta-yjs] ws key registration skipped:', err?.message || err);
      }
      const flags = metaFlags;
      metaFlags = { folders: false, labels: false, labelColors: false };
      callback(changed, flags);
    }, debounceMs);
  }
}

export function transactWorkspace(mutator) {
  getWorkspaceDoc().transact(mutator, 'local');
}

export function syncFolder(folder) {
  if (!folder || !folder.id) return;
  const foldersMap = getWorkspaceDoc().getMap('folders');
  transactWorkspace(() => {
    foldersMap.set(folder.id, objToYMap(folder));
  });
}

export function removeFolder(id) {
  const foldersMap = getWorkspaceDoc().getMap('folders');
  transactWorkspace(() => {
    foldersMap.delete(id);
  });
}

/** Merge partial entries into Yjs Map without deleting absent keys: remote deletions after snapshot survive. */
export function mergeIntoMap(mapName, entries) {
  if (!entries || typeof entries !== 'object') return;
  const map = getWorkspaceDoc().getMap(mapName);
  transactWorkspace(() => {
    for (const [key, value] of Object.entries(entries)) {
      map.set(key, value);
    }
  });
}

export function syncLabel(name) {
  if (typeof name !== 'string' || !name) return;
  const arr = getWorkspaceDoc().getArray('labels');
  transactWorkspace(() => {
    for (let i = 0; i < arr.length; i++) {
      if (arr.get(i) === name) return;
    }
    arr.push([name]);
  });
}

export function removeLabel(name) {
  const arr = getWorkspaceDoc().getArray('labels');
  transactWorkspace(() => {
    for (let i = 0; i < arr.length; i++) {
      if (arr.get(i) === name) {
        arr.delete(i, 1);
        return;
      }
    }
  });
}

export function syncLabelColor(name, color) {
  const map = getWorkspaceDoc().getMap('labelColors');
  transactWorkspace(() => {
    if (color) map.set(name, color);
    else map.delete(name);
  });
}

function metaValuesEqual(a, b) {
  if (a === b) return true;
  if (a && b && typeof a === 'object' && typeof b === 'object') {
    return JSON.stringify(a) === JSON.stringify(b);
  }
  return false;
}

function makeLabelArray(labels) {
  const arr = new Y.Array();
  if (Array.isArray(labels) && labels.length > 0) arr.push(labels);
  return arr;
}

// Labels are a Y.Array so concurrent add/remove on two clients merge per
// element. A plain JS array stored under the key would be whole-array
// last-write-wins (one client's labels would clobber the other's).
function reconcileLabels(yNote, desired) {
  const next = Array.isArray(desired)
    ? desired.filter((label) => typeof label === 'string')
    : [];
  const current = yNote.get('labels');
  if (!(current instanceof Y.Array)) {
    yNote.set('labels', makeLabelArray(next));
    return;
  }
  const present = current.toArray();
  for (let i = present.length - 1; i >= 0; i--) {
    if (!next.includes(present[i])) current.delete(i, 1);
  }
  const after = current.toArray();
  for (const label of next) {
    if (!after.includes(label)) current.push([label]);
  }
}

export function syncNoteMeta(note) {
  if (!note || !note.id) return;
  // A note belongs to exactly one workspace. Writing it into whichever
  // workspace happens to be active is how one library ended up inside every
  // workspace (F30/F26): the meta doc is per-workspace truth, so a foreign
  // note must never be claimed here.
  // `getActivePinia` keeps unit tests (no app) from throwing here.
  const activeId = getActivePinia() ? useWorkspaceStore().activeId : null;
  if (note.workspaceId && activeId && note.workspaceId !== activeId) return;
  const notesMap = getWorkspaceDoc().getMap('notes');
  transactWorkspace(() => {
    const meta = {};
    for (const field of NOTE_META_FIELDS) {
      if (field === 'preview') {
        // Short snippet only: full text bloats meta doc, search lives in index.
        meta.preview = String(
          note.preview || note.searchText || note.cardPreview?.text || '',
        ).slice(0, 400);
      } else if (field === 'cardPreview') {
        if (note.cardPreview && typeof note.cardPreview === 'object') {
          meta.cardPreview = note.cardPreview;
        }
      } else if (field === 'createdAt' || field === 'updatedAt') {
        if (note[field] === undefined) continue;
        const normalized = normalizeEpochTimestamp(note[field]);
        if (Number.isFinite(normalized)) meta[field] = normalized;
      } else if (note[field] !== undefined) {
        meta[field] = note[field];
      }
    }

    const existing = notesMap.get(note.id);
    if (!(existing instanceof Y.Map)) {
      // First write (or legacy plain-object entry): claim the key as a Y.Map.
      const yNote = objToYMap(meta);
      // Claim labels as a Y.Array from the very first write, else two devices
      // creating the note concurrently start from plain arrays and never merge.
      if (Array.isArray(meta.labels)) {
        yNote.set('labels', makeLabelArray(meta.labels));
      }
      notesMap.set(note.id, yNote);
      return;
    }

    // Update fields in place. Replacing the whole nested map (the old
    // `notesMap.set(id, objToYMap(meta))`) made every local change rewrite all
    // fields, so concurrent edits on two clients clobbered each other
    // (whole-object last-write-wins). Per-key writes merge independently.
    for (const [key, value] of Object.entries(meta)) {
      if (key === 'labels') {
        reconcileLabels(existing, value);
        continue;
      }
      const prev = existing.get(key);
      const prevVal = prev instanceof Y.Map ? prev.toJSON() : prev;
      if (metaValuesEqual(prevVal, value)) continue;
      const next =
        value && typeof value === 'object' && !Array.isArray(value)
          ? objToYMap(value)
          : value;
      existing.set(key, next);
    }

    // `access` is the one field that goes away again (the note stops being
    // shared with this account). Absent values are skipped above, so a
    // cleared `access` would leave the stale grant on the note forever.
    if (note.access === undefined && existing.has('access')) {
      existing.delete('access');
    }
  });
}

export function removeNoteMeta(id) {
  const notesMap = getWorkspaceDoc().getMap('notes');
  transactWorkspace(() => {
    notesMap.delete(id);
  });
}


