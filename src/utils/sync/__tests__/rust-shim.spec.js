import { describe, expect, it, vi, beforeEach } from 'vitest';

vi.mock('@/lib/tauri-bridge', () => ({
  backend: { invoke: vi.fn(), listenPayload: vi.fn(() => Promise.resolve()) },
  path: { join: (...parts) => parts.join('/') },
}));

vi.mock('../path.js', () => ({ getSyncPath: vi.fn() }));

vi.mock('@/lib/native/fs', () => ({
  readJson: vi.fn(),
  writeJson: vi.fn(() => Promise.resolve()),
}));

const nativeWorkspace = vi.hoisted(() => ({ active: null }));

vi.mock('@/lib/native/workspaces', () => ({
  getActiveLocalWorkspace: vi.fn(async () => nativeWorkspace.active),
}));

const accountState = vi.hoisted(() => ({
  activeAccountId: 'acct-a',
  serverUrl: '',
  token: '',
  isPaidPlan: false,
}));

vi.mock('@/store/account', () => ({
  useAccountStore: vi.fn(() => accountState),
}));

vi.mock('@/lib/sync-preference', () => ({
  ensureSyncParentFolderLoaded: vi.fn(async () => ''),
  syncParentFolderPath: { value: '' },
}));

vi.mock('@/store/workspace', () => ({
  useWorkspaceStore: vi.fn(() => ({ activeId: 'ws-1' })),
}));

const settingsState = vi.hoisted(() => ({
  values: { syncTransport: 'folder', syncParentFolderPath: '' },
}));

vi.mock('@/store/settings', () => ({
  useSettingsStore: () => ({ values: settingsState.values }),
}));

vi.mock('@/utils/device/device-model', () => ({
  getDeviceModel: vi.fn(() => 'Test Mac'),
}));

vi.mock('@/store/sync-progress', async () => {
  const actual = await vi.importActual('@/store/sync-progress');
  return {
    ...actual,
    useSyncProgressStore: vi.fn(() => ({ lastAction: null })),
  };
});

vi.mock('@/lib/yjs/shared.js', () => ({
  applyRemote: vi.fn(),
  getActiveDoc: vi.fn(() => null),
}));

vi.mock('@/lib/yjs/meta-store.js', () => ({
  writeStoresFromWorkspace: vi.fn(() => Promise.resolve()),
}));

vi.mock('@/utils/logger', () => ({
  logger: { debug: vi.fn(), info: vi.fn(), warn: vi.fn(), error: vi.fn() },
}));

import { gzipSync } from 'node:zlib';

import { backend } from '@/lib/tauri-bridge';
import { applyRemote } from '@/lib/yjs/shared.js';
import { writeStoresFromWorkspace } from '@/lib/yjs/meta-store.js';
import { logger } from '@/utils/logger';
import { readJson, writeJson } from '@/lib/native/fs';
import { getSyncPath } from '../path.js';
import { applySyncedNotes, startRustSync, stopRustSync } from '../rust-shim.js';

describe('applySyncedNotes', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    backend.invoke.mockResolvedValue([]);
    writeStoresFromWorkspace.mockResolvedValue();
  });

  it('hydrates stores for the applied note ids without synthesizing placeholders', async () => {
    await applySyncedNotes(['a', 'b']);

    expect(writeStoresFromWorkspace).toHaveBeenCalledWith(new Set(['a', 'b']), {
      labels: false,
      labelColors: false,
      folders: false,
      deleted: false,
    });
  });

  it('rebuilds folders/labels when the batch includes the workspace meta doc', async () => {
    await applySyncedNotes(['meta', 'a']);

    expect(writeStoresFromWorkspace).toHaveBeenCalledWith(new Set(['meta', 'a']), {
      labels: true,
      labelColors: true,
      folders: true,
      deleted: false,
    });
  });

  it('logs store-refresh failures and never rejects the handler', async () => {
    writeStoresFromWorkspace.mockRejectedValueOnce(new Error('boom'));

    await expect(applySyncedNotes(['a'])).resolves.toBeUndefined();

    expect(logger.warn).toHaveBeenCalledWith(
      '[sync] store refresh after rust pull failed:',
      'boom',
    );
  });

  // Rust gzips snapshot bytes before base64: applying the compressed payload
  // threw `fs[t&31] is not a function` and skipped the note's update replay.
  it('inflates a gzipped snapshot before handing it to yjs', async () => {
    const update = new Uint8Array([1, 2, 3, 4]);
    const payload = gzipSync(Buffer.from(update)).toString('base64');
    backend.invoke.mockImplementation(async (command) =>
      command === 'yjs:getSnapshots' ? { a: payload } : [],
    );

    await applySyncedNotes(['a']);

    expect(applyRemote).toHaveBeenCalledWith('a', expect.anything());
    const applied = applyRemote.mock.calls[0][1];
    expect(Array.from(applied)).toEqual([1, 2, 3, 4]);
  });
});

// The folder format carries no workspace identity, so a folder belongs to one
// account. Handing Rust another account's folder would ingest their notes.
describe('folder ownership', () => {
  const FOLDER = '/Volumes/Shared/Notes';
  const MARKER = `${FOLDER}/BeaverNotesSync/owner.json`;

  beforeEach(() => {
    vi.clearAllMocks();
    accountState.isPaidPlan = false;
    settingsState.values = { syncTransport: 'folder', syncParentFolderPath: '' };
    backend.invoke.mockResolvedValue(undefined);
    getSyncPath.mockResolvedValue(FOLDER);
    readJson.mockRejectedValue(new Error('missing'));
    writeJson.mockResolvedValue();
  });

  function startedFolderId() {
    return backend.invoke.mock.calls.find(([c]) => c === 'sync:start')?.[1]
      ?.folder_id;
  }

  it('claims a folder that has no owner marker', async () => {
    await startRustSync();

    expect(writeJson).toHaveBeenCalledWith(
      MARKER,
      expect.objectContaining({ accountId: 'acct-a' }),
    );
    expect(startedFolderId()).toBe(FOLDER);
  });

  it('keeps a folder already claimed by the active account', async () => {
    readJson.mockResolvedValue({ accountId: 'acct-a' });

    await startRustSync();

    expect(writeJson).not.toHaveBeenCalled();
    expect(startedFolderId()).toBe(FOLDER);
  });

  it('never hands Rust a folder claimed by another account', async () => {
    readJson.mockResolvedValue({ accountId: 'acct-b' });

    await startRustSync();

    expect(startedFolderId()).toBe('');
    expect(writeJson).not.toHaveBeenCalled();
  });

  it('takes over an anonymous folder when an account signs in', async () => {
    readJson.mockResolvedValue({ accountId: 'anonymous' });

    await startRustSync();

    expect(writeJson).toHaveBeenCalledWith(
      MARKER,
      expect.objectContaining({ accountId: 'acct-a' }),
    );
    expect(startedFolderId()).toBe(FOLDER);
  });

  it('ignores a folder on a paid account and syncs to the cloud', async () => {
    accountState.isPaidPlan = true;

    await startRustSync();

    const config = backend.invoke.mock.calls.find(
      ([c]) => c === 'sync:start',
    )?.[1];
    expect(config.folder_id).toBe('');
    expect(config.transport).toBe('remote');
  });
});

// A device-local workspace has no server counterpart. Sending its id to the
// cloud path would publish local notes under the signed-in account's token.
describe('local-only workspace', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    accountState.isPaidPlan = true;
    backend.invoke.mockResolvedValue(undefined);
    getSyncPath.mockResolvedValue('');
    nativeWorkspace.active = { id: 'default', cloudSync: false };
  });

  it('hands Rust an empty workspace id so the cloud path stays off', async () => {
    await startRustSync();

    const config = backend.invoke.mock.calls.find(
      ([c]) => c === 'sync:start',
    )?.[1];
    expect(config.workspace_id).toBe('');
  });
});

describe('stopRustSync', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it('asks the backend to stop and still resolves when it rejects', async () => {
    backend.invoke.mockRejectedValueOnce(new Error('no bridge'));

    await expect(stopRustSync()).resolves.toBeUndefined();
    expect(backend.invoke).toHaveBeenCalledWith('sync:stop');
  });
});
