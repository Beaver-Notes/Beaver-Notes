import { backend } from '@/lib/tauri-bridge';

export async function listLocalWorkspaces() {
  return backend.invoke('workspace:list');
}

export async function getActiveLocalWorkspace() {
  return backend.invoke('workspace:getActive');
}

export async function deleteLocalWorkspace(workspaceId) {
  return backend.invoke('workspace:delete', workspaceId);
}

export async function archiveLocalWorkspace(workspaceId) {
  return backend.invoke('workspace:archive', workspaceId);
}

export async function listArchivedWorkspaces() {
  return backend.invoke('workspace:archivedList');
}

export async function restoreLocalWorkspace(workspaceId) {
  return backend.invoke('workspace:restore', workspaceId);
}

export async function localNotesCopied(workspaceId) {
  return backend.invoke('workspace:notesCopied', workspaceId);
}

export async function markLocalNotesCopied(workspaceId) {
  return backend.invoke('workspace:markNotesCopied', workspaceId);
}

export async function detachLocalWorkspace(workspaceId) {
  return backend.invoke('workspace:detach', workspaceId);
}

export async function registerLocalWorkspace({
  id,
  name,
  orgId = null,
  ownerId = null,
  workspaceType = 'shared',
  createdAt = null,
} = {}) {
  return backend.invoke('workspace:registerCloud', {
    id,
    name,
    orgId,
    ownerId,
    workspaceType,
    createdAt,
  });
}

/**
 * Adopt a local-only workspace as the account's cloud workspace, in place: the
 * directory is renamed to the id the server minted for it and the registry row
 * takes that id as a cloud-synced workspace. Nothing is copied.
 */
export async function adoptLocalWorkspace({
  id,
  targetId,
  orgId = null,
  ownerId = null,
  name = null,
} = {}) {
  return backend.invoke('workspace:adoptCloud', {
    id,
    targetId,
    orgId,
    ownerId,
    name,
  });
}

/**
 * Whether this workspace's copy into an account was already repaired, or the
 * repair offered once and answered. Per workspace, so the merge runs once for
 * each pair and then never again.
 */
export async function localNotesMerged(id) {
  return backend.invoke('workspace:notesMerged', { id });
}

export async function getDeletedNoteIds(workspaceId) {
  return backend.invoke('workspace:deletedNoteIds', { id: workspaceId });
}

export async function markLocalNotesMerged(id) {
  return backend.invoke('workspace:markNotesMerged', { id });
}

/**
 * Note-level difference between a local workspace and the account workspace it
 * was copied into. `localOnly` is what a repair would move; `cloudOnly` is never
 * touched by a repair.
 */
export async function compareLocalWorkspaces(localId, cloudId) {
  return backend.invoke('workspace:compare', { localId, cloudId });
}

/**
 * Note bodies held by a workspace that is not the active one, base64 + gzip,
 * the same shape `yjs:getSnapshots` answers for the active workspace.
 */
export async function readWorkspaceSnapshots(id, noteIds) {
  return backend.invoke('workspace:readSnapshots', { id, noteIds });
}

export async function switchLocalWorkspace(workspaceId) {
  return backend.invoke('workspace:switch', workspaceId);
}

export async function renameLocalWorkspace(workspaceId, name) {
  return backend.invoke('workspace:rename', { id: workspaceId, name });
}
