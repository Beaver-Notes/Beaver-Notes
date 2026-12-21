import { describe, expect, it } from 'vitest';
import { buildSyncTarget } from '../sync-target';

describe('buildSyncTarget', () => {
  it('never gives folder transport a cloud endpoint or credential', () => {
    const target = buildSyncTarget({
      mode: 'folder',
      folderId: '/Volumes/Notes/BeaverNotesSync/workspaces/ws-1',
      legacyTransport: 'folder',
      workspaceId: 'ws-1',
      serverUrl: 'https://sync.example.test',
      token: 'session-token',
    });

    expect(target).toMatchObject({
      transport: 'folder',
      folder_id: '/Volumes/Notes/BeaverNotesSync/workspaces/ws-1',
      workspace_id: '',
      server_url: '',
      token: '',
    });
  });

  it('pauses a downgraded cloud account without converting it to folder', () => {
    const target = buildSyncTarget({
      mode: 'folder',
      folderId: '/old/folder',
      legacyTransport: 'cloud',
      parentFolderPath: '',
      workspaceId: 'ws-1',
      serverUrl: 'https://sync.example.test',
      token: 'session-token',
    });

    expect(target).toMatchObject({
      transport: 'remote',
      folder_id: '',
      workspace_id: '',
      server_url: '',
      token: '',
    });
  });

  it('resumes folder sync after an explicit folder choice', () => {
    const target = buildSyncTarget({
      mode: 'folder',
      folderId: '/chosen/BeaverNotesSync/workspaces/ws-1',
      legacyTransport: 'cloud',
      parentFolderPath: '/chosen',
    });

    expect(target.transport).toBe('folder');
    expect(target.folder_id).toBe('/chosen/BeaverNotesSync/workspaces/ws-1');
  });

  it('gives cloud transport the workspace and session, and no folder', () => {
    const target = buildSyncTarget({
      mode: 'cloud',
      folderId: '/leftover/folder',
      workspaceId: 'ws-1',
      serverUrl: 'https://sync.example.test',
      token: 'session-token',
    });

    expect(target).toMatchObject({
      transport: 'remote',
      folder_id: '',
      workspace_id: 'ws-1',
      server_url: 'https://sync.example.test',
      token: 'session-token',
    });
  });
});
