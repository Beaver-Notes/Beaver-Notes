// The one place a sync target is assembled for the Rust engine. Keeping it
// pure makes the transport boundary testable: folder mode carries no cloud
// credentials, and a paused downgrade carries no target at all.
const SYNC_TARGET_TRANSPORT = Object.freeze({
  FOLDER: 'folder',
  REMOTE: 'remote',
});

export function buildSyncTarget({
  mode,
  folderId = '',
  legacyTransport = '',
  parentFolderPath = '',
  workspaceId = '',
  serverUrl = '',
  token = '',
  deviceLabel = '',
} = {}) {
  if (mode === 'cloud') {
    return {
      workspace_id: workspaceId,
      server_url: serverUrl,
      token,
      folder_id: '',
      transport: SYNC_TARGET_TRANSPORT.REMOTE,
      device_label: deviceLabel,
    };
  }

  // A downgraded cloud account stays paused until it explicitly chooses.
  // Never convert it to folder, even if an old folder path is still on disk.
  const downgradePaused =
    legacyTransport === 'cloud' && !String(parentFolderPath || '').trim();
  if (downgradePaused) {
    return {
      workspace_id: '',
      server_url: '',
      token: '',
      folder_id: '',
      transport: SYNC_TARGET_TRANSPORT.REMOTE,
      device_label: deviceLabel,
    };
  }

  // Folder transport never carries a cloud target: no token, no workspace id,
  // no server URL, so a folder workspace cannot mint a ws-ticket or call cloud.
  return {
    workspace_id: '',
    server_url: '',
    token: '',
    folder_id: folderId || '',
    transport: SYNC_TARGET_TRANSPORT.FOLDER,
    device_label: deviceLabel,
  };
}
