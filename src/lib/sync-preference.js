import { ref } from 'vue';
import { backend, path } from '@/lib/tauri-bridge';
import { readJson, writeJson } from '@/lib/native/fs';
import { useSettingsStore } from '@/store/settings';
import { getInternalSetting, setInternalSetting } from '@/lib/settings-internal';
import { logger } from '@/utils/logger';

// Account/device sync preference. It holds only the Free folder parent path:
// the transport is never stored, because the plan resolver decides it.
const SYNC_PARENT_FOLDER_KEY = 'syncParentFolderPath';
const SYNC_PREFERENCE_MIGRATED_KEY = 'syncPreferenceMigrated';
const SYNC_SUBFOLDER_ROOT = 'BeaverNotesSync';
const SYNC_WORKSPACES_DIR = 'workspaces';

// Reactive copy of the install-level value so settings UI and sync config see
// the same folder no matter which workspace is active.
export const syncParentFolderPath = ref('');
let loadPromise = null;

export function resetSyncParentFolderCache() {
  loadPromise = null;
  syncParentFolderPath.value = '';
}

/**
 * Read the one account/device parent folder from the install-level registry.
 * A `null` value means no value was ever stored: migrate the legacy
 * per-workspace settings row once, then never consult it again.
 */
export async function ensureSyncParentFolderLoaded() {
  if (loadPromise) return loadPromise;
  loadPromise = (async () => {
    const stored = await backend.invoke('sync:parentFolderGet');
    if (stored === null || stored === undefined) {
      const legacy = normalizeParentFolderPath(
        useSettingsStore().values[SYNC_PARENT_FOLDER_KEY],
      );
      if (legacy) {
        await backend.invoke('sync:parentFolderSet', { value: legacy });
      }
      syncParentFolderPath.value = legacy;
    } else {
      syncParentFolderPath.value = normalizeParentFolderPath(stored);
    }
    return syncParentFolderPath.value;
  })().catch((err) => {
    loadPromise = null;
    throw err;
  });
  return loadPromise;
}

async function persistSyncParentFolder(value) {
  const parent = normalizeParentFolderPath(value);
  await backend.invoke('sync:parentFolderSet', { value: parent });
  syncParentFolderPath.value = parent;
  loadPromise = Promise.resolve(parent);
  return parent;
}

const FOLDER_OWNER_FILE = 'owner.json';

export function normalizeParentFolderPath(value) {
  if (typeof value !== 'string') return '';
  let normalized = value.trim();
  if (!normalized) return '';
  const isRoot =
    normalized === '/' ||
    normalized === '\\' ||
    /^[A-Za-z]:[\\/]$/.test(normalized);
  if (!isRoot) normalized = normalized.replace(/[\\/]+$/, '');
  return normalized;
}

// One workspace, one subfolder: the folder format carries no workspace
// identity, so two workspaces must never write into the same directory.
function workspaceSyncSubfolder(workspaceId) {
  const safe = String(workspaceId ?? '')
    .trim()
    .replace(/[^A-Za-z0-9._-]/g, '_');
  if (!safe || safe === '.' || safe === '..') return 'default';
  return safe;
}

export function workspaceSyncFolder(parentFolderPath, workspaceId) {
  const parent = normalizeParentFolderPath(parentFolderPath);
  if (!parent) return '';
  return path.join(
    parent,
    SYNC_SUBFOLDER_ROOT,
    SYNC_WORKSPACES_DIR,
    workspaceSyncSubfolder(workspaceId),
  );
}

function samePath(a, b) {
  if (!a || !b) return false;
  return a.replace(/\\/g, '/').replace(/\/+$/, '').toLowerCase() ===
    b.replace(/\\/g, '/').replace(/\/+$/, '').toLowerCase();
}

/**
 * The folder the engine should use.
 *
 * A legacy folder adopted as the parent keeps running at its old root: moving
 * it into a generated subfolder would silently strand the existing vault.
 * Every other workspace gets its own generated subfolder.
 */
export function effectiveSyncFolder({
  parentFolderPath,
  legacySyncPath,
  workspaceId,
} = {}) {
  const parent = normalizeParentFolderPath(parentFolderPath);
  const legacy = normalizeParentFolderPath(legacySyncPath);
  if (!parent) return legacy;
  if (legacy && samePath(parent, legacy)) return legacy;
  return workspaceSyncFolder(parent, workspaceId);
}

/**
 * What the first-boot migration does, without touching storage.
 *
 * - Free personal with a legacy folder actually in use: copy.
 * - Cloud plan (paid personal, Team, Enterprise): ignore a legacy folder.
 * - Already migrated / nothing to migrate: no-op.
 */
export function planLegacySyncMigration({
  mode,
  legacyTransport,
  legacyPath,
  parentFolderPath,
} = {}) {
  if (normalizeParentFolderPath(parentFolderPath)) {
    return { action: 'none', reason: 'parent-already-set' };
  }
  const folderPath = normalizeParentFolderPath(legacyPath);
  const transport = typeof legacyTransport === 'string'
    ? legacyTransport.trim().toLowerCase()
    : '';
  if (mode === 'folder' && folderPath && transport !== 'cloud') {
    return { action: 'copy', path: folderPath };
  }
  if (mode === 'cloud' && transport === 'folder') {
    return { action: 'ignore', reason: 'cloud-plan-ignores-folder' };
  }
  return { action: 'none', reason: 'nothing-to-migrate' };
}

export async function runLegacySyncMigration({
  mode,
  legacyTransport,
  legacyPath,
} = {}) {
  const alreadyDone = await getInternalSetting(
    SYNC_PREFERENCE_MIGRATED_KEY,
  ).catch(() => false);
  if (alreadyDone) return { action: 'none', reason: 'already-migrated' };

  const parentFolderPath = await ensureSyncParentFolderLoaded();
  const plan = planLegacySyncMigration({
    mode,
    legacyTransport,
    legacyPath,
    parentFolderPath,
  });

  if (plan.action === 'copy') {
    try {
      await persistSyncParentFolder(plan.path);
    } catch (err) {
      logger.warn(
        '[sync] legacy folder migration failed, keeping legacy rows:',
        err?.message || err,
      );
      // No marker: the native path may become approvable on the next boot.
      return { action: 'error', reason: 'write-failed' };
    }
    logger.info('[sync] copied the legacy folder path into the sync preference');
  } else if (plan.action === 'ignore') {
    logger.info(
      '[sync] ignoring legacy folder transport on a cloud plan; no folder path written',
    );
  }

  await setInternalSetting(SYNC_PREFERENCE_MIGRATED_KEY, true).catch(() => {});
  return plan;
}

function folderOwnerPath(parentFolderPath) {
  return path.join(
    normalizeParentFolderPath(parentFolderPath),
    SYNC_SUBFOLDER_ROOT,
    FOLDER_OWNER_FILE,
  );
}

async function readParentFolderOwner(parentFolderPath) {
  const parent = normalizeParentFolderPath(parentFolderPath);
  if (!parent) return '';
  try {
    const owner = await readJson(folderOwnerPath(parent));
    return typeof owner?.accountId === 'string' ? owner.accountId : '';
  } catch {
    return '';
  }
}

/**
 * Reject a parent another account already uses; claim an unowned one.
 * A read-only folder still syncs, it just cannot be claimed.
 */
export async function claimParentFolder(parentFolderPath, accountId) {
  const parent = normalizeParentFolderPath(parentFolderPath);
  if (!parent || !accountId) return { allowed: true, claimedBy: '' };
  const claimedBy = await readParentFolderOwner(parent);
  if (claimedBy && claimedBy !== 'anonymous' && claimedBy !== accountId) {
    return { allowed: false, claimedBy };
  }
  if (claimedBy !== accountId) {
    try {
      await writeJson(folderOwnerPath(parent), {
        accountId,
        claimedAt: new Date().toISOString(),
      });
    } catch {
      // Best-effort, same as the engine's folder owner marker.
    }
  }
  return { allowed: true, claimedBy };
}

// The one write path for a parent folder. It is install-level, so every
// workspace sees the same choice; the folder owner marker still gates it.
export async function setSyncParentFolder(value, { accountId } = {}) {
  const parent = normalizeParentFolderPath(value);
  if (!parent) {
    return persistSyncParentFolder('');
  }
  const { allowed, claimedBy } = await claimParentFolder(parent, accountId);
  if (!allowed) {
    throw new Error(
      `This folder already belongs to another account (${claimedBy}). Choose a different folder.`,
    );
  }
  return persistSyncParentFolder(parent);
}

export function clearSyncParentFolder() {
  return setSyncParentFolder('');
}
