import { applyRemote, getActiveDoc } from '@/lib/yjs/shared.js';
import { getSnapshot, getSnapshots, getUpdates, snapshotBytes } from '@/lib/native/yjs.js';
import { base64ToBuf } from '@/utils/crypto/codec.js';
import { activeSyncMode, SYNC_MODE } from '@/lib/sync-mode';
import { buildSyncTarget } from '@/lib/sync-target';
import { ensureSyncParentFolderLoaded, syncParentFolderPath } from '@/lib/sync-preference';
import { useSettingsStore } from '@/store/settings';
import { logger } from '@/utils/logger';

let rustSyncActive = false;
let unlistenApplied = null;
let unlistenPushed = null;
let kickTimer = null;
let dirtyTimer = null;

export function isRustSyncActive() {
  return rustSyncActive;
}

// A sync folder carries no workspace identity — commits are named
// `<note>~~<device>~~<ts>.yjs.json` (see `sync/local.rs`) — so it belongs to one
// account. `owner.json` records whose it is. A folder with no marker is claimed
// by whoever is configured today, so this can never make an existing install
// worse; an `anonymous` marker is not an identity, so signing in takes it over.
const FOLDER_OWNER_FILE = 'owner.json';

async function checkFolderOwner(syncPath) {
  const { useAccountStore } = await import('@/store/account');
  const { readJson, writeJson } = await import('@/lib/native/fs');
  const { path } = await import('@/lib/tauri-bridge');

  const owner = useAccountStore().activeAccountId || 'anonymous';
  const markerPath = path.join(syncPath, 'BeaverNotesSync', FOLDER_OWNER_FILE);

  let claimedBy = '';
  try {
    claimedBy = (await readJson(markerPath))?.accountId || '';
  } catch {
    claimedBy = '';
  }

  if (claimedBy && claimedBy !== 'anonymous' && claimedBy !== owner) {
    return { allowed: false, claimedBy };
  }

  if (claimedBy !== owner) {
    // Best-effort: a read-only folder still syncs, it just cannot be claimed,
    // which is exactly the behaviour before this marker existed.
    try {
      await writeJson(markerPath, {
        accountId: owner,
        claimedAt: new Date().toISOString(),
      });
    } catch {}
  }

  return { allowed: true, claimedBy };
}

async function reportForeignFolder(claimedBy) {
  try {
    const { useSyncProgressStore, describeStatus } = await import(
      '@/store/sync-progress'
    );
    const status = 'folder-owned-by-other-account';
    useSyncProgressStore().lastAction = {
      status,
      text: describeStatus(status).text,
      detail: `Folder belongs to account ${claimedBy}.`,
      at: Date.now(),
    };
  } catch {}
}

async function getSyncConfig() {
  const { useAccountStore } = await import('@/store/account');
  const { useWorkspaceStore } = await import('@/store/workspace');
  const { getSyncPath } = await import('./path.js');
  let folderId = '';
  try {
    folderId = (await getSyncPath()) || '';
  } catch {
    folderId = '';
  }

  const accountStore = useAccountStore();
  const settings = useSettingsStore();
  // Plan-derived, never the stored transport: a paid workspace ignores a
  // folder left on this install, and a downgraded one is paused, not converted.
  const mode = activeSyncMode(accountStore);
  if (mode !== SYNC_MODE.FOLDER) folderId = '';

  // Never ingest a folder that belongs to another account: the folder format
  // carries no workspace identity, so mixing two vaults is a data leak. A blank
  // folder_id makes the Rust tick a no-op.
  if (folderId) {
    const { allowed, claimedBy } = await checkFolderOwner(folderId);
    if (!allowed) {
      await reportForeignFolder(claimedBy);
      folderId = '';
    }
  }

  let deviceLabel = '';
  try {
    const { getDeviceModel } = await import('@/utils/device/device-model');
    deviceLabel = getDeviceModel() || '';
  } catch {}

  // A workspace that lives only on this device has no server counterpart. Its
  // id must not reach the cloud path, or the account token would publish local
  // notes under a workspace the account does not own.
  let workspaceId = useWorkspaceStore().activeId || '';
  try {
    const { getActiveLocalWorkspace } = await import('@/lib/native/workspaces');
    const activeLocal = await getActiveLocalWorkspace();
    if (activeLocal?.cloudSync === false) workspaceId = '';
  } catch {
    /* web build: nothing to check */
  }

  await ensureSyncParentFolderLoaded();
  return buildSyncTarget({
    mode,
    folderId,
    legacyTransport: settings.values.syncTransport,
    parentFolderPath: syncParentFolderPath.value,
    workspaceId,
    serverUrl: accountStore.serverUrl || '',
    token: accountStore.token || '',
    deviceLabel,
  });
}

async function invokeSync(channel) {
  const { backend } = await import('@/lib/tauri-bridge');
  return backend.invoke(channel, await getSyncConfig());
}

async function hydrateAfterApply(noteIds) {
  try {
    const { writeStoresFromWorkspace } = await import('@/lib/yjs/meta-store.js');
    // Folders/labels/colors live inside the workspace ('meta') doc and the
    // incremental path only rebuilds them when flagged. A pulled meta update
    // must set the flags, otherwise peer folders/labels never appear.
    const metaChanged = noteIds.includes('meta');
    await writeStoresFromWorkspace(new Set(noteIds), {
      labels: metaChanged,
      labelColors: metaChanged,
      folders: metaChanged,
      deleted: false,
    });
  } catch (err) {
    logger.warn('[sync] store refresh after rust pull failed:', err?.message);
  }
  // ponytail: no placeholder creation here. Synthesizing title:'' for ids
  // whose meta hasn't arrived yet is what flashes "Untitled". The note
  // appears one tick later with its real title instead.
}

// A pulled doc often has updates but no snapshot yet (snapshots are written on
// compaction), so applying only snapshots left a rebuilt list invisible until
// the next boot replayed the updates. Apply whatever the doc actually has.
async function applyStored(backend, noteId, snapshot) {
  // Snapshot payloads leave Rust gzipped then base64: `@/lib/native/yjs.js`
  // inflates them. Handing the compressed bytes to `Y.applyUpdate` threw
  // `fs[t&31] is not a function`, which skipped the note *and* the update
  // replay below, so a pulled note never reached an open editor (F8).
  // A raw base64 payload can still reach this function from an older caller.
  // Decoding it here used to be enough only while payloads were uncompressed:
  // now that Rust gzips every snapshot, a local base64 decode yields gzip bytes
  // and `applyRemote` throws `fs[t&31]`, so go through the inflating helper.
  if (snapshot?.length) {
    try {
      applyRemote(noteId, await snapshotBytes(snapshot));
    } catch (err) {
      // A merged snapshot can be rejected by Yjs integration (orphaned struct
      // origin) while the per-update log still applies cleanly. Fall through to
      // the update replay instead of dropping the whole note from the batch.
      logger.warn(
        '[sync] snapshot apply failed, replaying stored updates for',
        noteId,
        err?.message,
      );
    }
  }
  // Only an open doc needs the update replay: buffering it for every closed
  // note churns the 8-entry pending buffer and the note reloads from disk on
  // open anyway (F24).
  if (!getActiveDoc(noteId)) return;
  // Snapshot first, then every stored update. Yjs applies are idempotent, and
  // replaying the updates is what brings an already-open editor current: the
  // snapshot is only as fresh as the last compaction (F24).
  // Snapshots are gzipped, individual updates are not (yjs_get_updates returns
  // them raw), so a plain base64 decode is right *here* — and only here. One
  // rejected update must not abort the replay: the note would stay missing
  // everything after it.
  const updates = await getUpdates(noteId);
  for (const upd of Array.isArray(updates) ? updates : []) {
    if (!upd) continue;
    try {
      applyRemote(noteId, base64ToBuf(upd));
    } catch (err) {
      logger.warn('[sync] skipping undecodable update for', noteId, err?.message);
    }
  }
}

export async function applySyncedNotes(noteIds) {
  if (!noteIds?.length) return;
  logger.debug('[sync] applied notes from rust pull:', noteIds.join(','));
  const { backend } = await import('@/lib/tauri-bridge');
  try {
    const snapshots = await getSnapshots(noteIds);
    const entries = Array.isArray(snapshots)
      ? snapshots.map((entry) => ({
          noteId: entry?.noteId ?? entry?.[0],
          snapshot: entry?.snapshot ?? entry?.[1],
        }))
      : Object.entries(snapshots || {}).map(([noteId, snapshot]) => ({ noteId, snapshot }));
    // Meta first so workspace titles exist before content previews hydrate.
    entries.sort((a, b) => {
      const aid = a.noteId ?? a[0];
      const bid = b.noteId ?? b[0];
      if (aid === 'meta') return -1;
      if (bid === 'meta') return 1;
      return 0;
    });
    for (const entry of entries) {
      try {
        const noteId = entry.noteId ?? entry[0];
        const snapshot = entry.snapshot ?? entry[1];
        if (!noteId) continue;
        await applyStored(backend, noteId, snapshot);
      } catch (err) {
        logger.warn('[sync] snapshot apply failed, skipping note in batch', noteId, err?.message);
      }
    }
  } catch {
    for (const noteId of noteIds) {
      try {
        const snapshot = await getSnapshot(noteId);
        await applyStored(backend, noteId, snapshot);
      } catch (err) {
        logger.warn('[sync] snapshot apply failed for', noteId, err?.message);
      }
    }
  }
  await hydrateAfterApply(noteIds);
}

export async function stopRustSync() {
  rustSyncActive = false;
  if (kickTimer) { clearTimeout(kickTimer); kickTimer = null; }
  if (dirtyTimer) { clearTimeout(dirtyTimer); dirtyTimer = null; }
  try {
    const { backend } = await import('@/lib/tauri-bridge');
    await backend.invoke('sync:stop');
  } catch {}
}

export async function startRustSync() {
  const config = await getSyncConfig();
  const { backend } = await import('@/lib/tauri-bridge');

  await backend.invoke('sync:start', config);
  rustSyncActive = true;
  if (!unlistenApplied) {
    unlistenApplied = await backend.listenPayload('sync:applied', (payload) => {
      applySyncedNotes(payload?.noteIds ?? []).catch(() => {});
    });
  }
  if (!unlistenPushed) {
    unlistenPushed = await backend.listenPayload('sync:pushed', (payload) => {
      void handlePushed(payload);
    });
  }
}

async function handlePushed(payload) {
  try {
    const { ensureSyncKeyReadyForWrite } = await import('./crypto.js');
    await ensureSyncKeyReadyForWrite();
  } catch (err) {
    logger.debug('[sync] skipping history commits, key not ready:', err?.message);
    return;
  }
  try {
    const { recordPushedCommits } = await import('./record-commits.js');
    await recordPushedCommits(payload?.noteIds ?? []);
  } catch (err) {
    logger.warn('[sync] history commit recording failed:', err?.message);
  }
}

function kick(timerName, channel, ms) {
  if (!rustSyncActive) return timerName === 'kick' ? false : undefined;
  if (timerName === 'kick') {
    if (kickTimer) return true;
    kickTimer = setTimeout(async () => {
      kickTimer = null;
      try {
        await invokeSync(channel);
      } catch {}
    }, ms);
    return true;
  }
  if (dirtyTimer) return undefined;
  dirtyTimer = setTimeout(async () => {
    dirtyTimer = null;
    try {
      await invokeSync(channel);
    } catch {}
  }, ms);
  return undefined;
}

export function kickRustSync() {
  return kick('kick', 'sync:kick', 150);
}

export function kickRustDirty() {
  return kick('dirty', 'sync:kick-dirty', 300);
}
