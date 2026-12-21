import { useSettingsStore } from '@/store/settings';
import {
  effectiveSyncFolder,
  ensureSyncParentFolderLoaded,
  syncParentFolderPath,
} from '@/lib/sync-preference';

// The sync path is a user setting in the Pinia store. Native path approval
// happens in the store's persistence adapter (`storage_set`); a refusal rejects
// and leaves the store value untouched.
//
// The account/device parent folder, when set, decides the workspace folder:
// each workspace gets its own generated subfolder so two workspaces can never
// write into the same directory. The legacy `syncPath` stays the fallback and
// is never rewritten here.
export async function getSyncPath() {
  const settings = useSettingsStore();
  const legacy = settings.values.syncPath;
  await ensureSyncParentFolderLoaded();
  const parent = syncParentFolderPath.value;
  if (!parent) return legacy;

  let workspaceId = '';
  try {
    const { useWorkspaceStore } = await import('@/store/workspace');
    workspaceId = useWorkspaceStore().activeId || '';
  } catch {
    workspaceId = '';
  }
  return effectiveSyncFolder({
    parentFolderPath: parent,
    legacySyncPath: legacy,
    workspaceId,
  });
}

export async function setSyncPath(pathValue) {
  const normalized =
    typeof pathValue === 'string' ? pathValue.trim() : (pathValue ?? '');
  const settings = useSettingsStore();
  await settings.set('syncPath', normalized);
  return normalized;
}
