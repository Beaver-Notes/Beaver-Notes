import { backend } from '@/lib/tauri-bridge';
import { bufToBase64 } from '@/utils/crypto/codec.js';

// Rust yjs commands take base64 strings. Tauri serializes Uint8Array as number array, rejected by serde: convert first.
function toIpcBinary(value) {
  if (value == null || typeof value === 'string') return value;
  if (value instanceof Uint8Array) return bufToBase64(value);
  if (value instanceof ArrayBuffer) return bufToBase64(new Uint8Array(value));
  if (Array.isArray(value)) return bufToBase64(new Uint8Array(value));
  return value;
}

export function appendUpdate(noteId, update, device = '') {
  return backend.invoke('yjs:append', { noteId, update: toIpcBinary(update), device });
}

export function appendBatch(noteIds, updates, devices) {
  return backend.invoke('yjs:appendBatch', {
    noteIds,
    updates: updates.map(toIpcBinary),
    devices,
  });
}

export function getUpdates(noteId) {
  return backend.invoke('yjs:getUpdates', noteId);
}

export function getStateVector(noteId) {
  return backend.invoke('yjs:getStateVector', { noteId });
}

export function getContentVersion(noteId) {
  return backend.invoke('yjs:contentVersion', { noteId });
}

// Snapshot responses may arrive gzipped (newer binaries gzip the yjs bytes
// before base64 — detectable by the 0x1f 0x8b magic). Decompress natively;
// raw bytes pass through unchanged so older binaries keep working.
async function maybeGunzip(bytes) {
  if (isGzip(bytes)) {
    const stream = new Blob([bytes])
      .stream()
      .pipeThrough(new DecompressionStream('gzip'));
    return new Uint8Array(await new Response(stream).arrayBuffer());
  }
  return bytes;
}

function isGzip(bytes) {
  return bytes.length > 2 && bytes[0] === 0x1f && bytes[1] === 0x8b;
}

/**
 * Update bytes for a snapshot payload, in whatever shape it arrives: base64
 * string, byte array or already-decoded `Uint8Array`, gzipped or not. Every
 * path that turns a stored snapshot into `Y.applyUpdate` input must come
 * through here: the gzip magic handed to yjs throws
 * `contentRefs[info & 31] is not a function`, and decoding base64 locally
 * (`toUint8Array`, `base64ToBuf`) is what produced exactly that.
 */
export async function snapshotBytes(snapshot) {
  if (snapshot == null) return new Uint8Array(0);
  let bytes;
  if (typeof snapshot === 'string') {
    if (snapshot.length === 0) return new Uint8Array(0);
    const { base64ToBuf } = await import('@/utils/crypto/codec.js');
    bytes = base64ToBuf(snapshot);
  } else if (snapshot instanceof Uint8Array) {
    bytes = snapshot;
  } else if (snapshot instanceof ArrayBuffer) {
    bytes = new Uint8Array(snapshot);
  } else {
    bytes = new Uint8Array(snapshot);
  }
  return maybeGunzip(bytes);
}

export async function getSnapshot(noteId) {
  // One decoder for every snapshot shape (`snapshotBytes`); an empty result
  // stays an empty string so callers' `snapshot.length` checks keep working.
  const payload = await backend.invoke('yjs:getSnapshot', noteId);
  if (!payload) return payload;
  return snapshotBytes(payload);
}

// Ids whose snapshot was present but could not be decoded in the latest
// `getSnapshots` call. "Undecodable" must not read as "absent": the stranded-note
// repair treats an absent snapshot as a note with no content and writes into it
// (`meta-store.repairStrandedNotes`), so it asks for this list and skips them.
let undecodableIds = new Set();

/** Note ids the latest {@link getSnapshots} could not decode. */
export function undecodableSnapshotIds() {
  return new Set(undecodableIds);
}

export async function getSnapshots(noteIds) {
  const result = await backend.invoke('yjs:getSnapshots', noteIds);
  undecodableIds = new Set();
  if (result && typeof result === 'object') {
    // Decompress chunks concurrently: each one is a base64 + gzip round trip
    // whose DecompressionStream runs off the main thread. With a heavy editor
    // mounted (49k elements) the main thread is busy with style/layout, so
    // decoding the 15 chunks sequentially inflates wall time (~1.8s vs ~0.4s
    // unmounted). Parallelizing overlaps the off-thread gunzip with that
    // contention instead of serializing behind it.
    await Promise.all(
      Object.entries(result).map(async ([id, snap]) => {
        if (typeof snap === 'string' && snap.length > 0) {
          try {
            result[id] = await snapshotBytes(snap);
          } catch (err) {
            // Never hand the raw payload on: a caller that base64-decodes it
            // would feed gzip bytes to `Y.applyUpdate` (fs[t&31]). Dropping
            // the entry makes every loader take its unreadable-slot path, and
            // the warning keeps the loss visible instead of silent.
            delete result[id];
            undecodableIds.add(id);
            console.warn('[yjs] snapshot undecodable, skipping', id, err?.message);
          }
        }
      })
    );
  }
  return result;
}

/**
 * The same snapshots as {@link getSnapshots}, read from a workspace that is not
 * the active one. Used to carry notes out of a local copy that sits beside the
 * account's workspace, without switching the app over to it.
 */
export async function getWorkspaceSnapshots(workspaceId, noteIds) {
  const result = await backend.invoke('workspace:readSnapshots', {
    id: workspaceId,
    noteIds,
  });
  if (!result || typeof result !== 'object') return {};
  await Promise.all(
    Object.entries(result).map(async ([id, snap]) => {
      if (typeof snap === 'string' && snap.length > 0) {
        try {
          result[id] = await snapshotBytes(snap);
        } catch (err) {
          delete result[id];
          console.warn('[yjs] workspace snapshot undecodable, skipping', id, err?.message);
        }
      }
    })
  );
  return result;
}

export function compactUpdates(noteId, snapshot) {
  return backend.invoke('yjs:compact', { noteId, snapshot: toIpcBinary(snapshot) });
}

// Rust-side compaction: merges rows via yrs `merge_updates` off the main
// thread, no snapshot bytes over IPC. Channel maps via fallback
// (`sync:compact-note` → `sync_compact_note`), same as rust-shim sync:*.
export function compactNote(noteId) {
  return backend.invoke('sync:compact-note', { note_id: noteId, noteId });
}

export function deleteUpdates(noteId) {
  return backend.invoke('yjs:delete', noteId);
}
