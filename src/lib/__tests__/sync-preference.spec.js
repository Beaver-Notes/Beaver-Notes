import { beforeEach, describe, expect, it, vi } from 'vitest';
import { reactive } from 'vue';

const h = vi.hoisted(() => ({
  values: null,
  set: vi.fn(),
  invoke: vi.fn(),
  internal: new Map(),
  getInternal: vi.fn(),
  setInternal: vi.fn(),
  readJson: vi.fn(),
  writeJson: vi.fn(),
  info: vi.fn(),
  warn: vi.fn(),
}));

vi.mock('@/lib/tauri-bridge', () => ({
  backend: { invoke: h.invoke },
  path: { join: (...parts) => parts.join('/') },
}));
vi.mock('@/lib/native/fs', () => ({
  readJson: h.readJson,
  writeJson: h.writeJson,
}));
vi.mock('@/store/settings', () => ({
  useSettingsStore: () => ({
    get values() {
      return h.values;
    },
    set: h.set,
  }),
}));
vi.mock('@/lib/settings-internal', () => ({
  getInternalSetting: h.getInternal,
  setInternalSetting: h.setInternal,
}));
vi.mock('@/utils/logger', () => ({
  logger: { info: h.info, warn: h.warn },
}));

import {
  claimParentFolder,
  effectiveSyncFolder,
  ensureSyncParentFolderLoaded,
  normalizeParentFolderPath,
  planLegacySyncMigration,
  resetSyncParentFolderCache,
  runLegacySyncMigration,
  setSyncParentFolder,
  syncParentFolderPath,
  workspaceSyncFolder,
} from '../sync-preference';

beforeEach(() => {
  vi.clearAllMocks();
  resetSyncParentFolderCache();
  h.values = reactive({
    syncParentFolderPath: '',
    syncPath: '',
    syncTransport: 'folder',
  });
  h.invoke.mockResolvedValue(null);
  h.internal = new Map();
  h.getInternal.mockImplementation(async (key) => h.internal.get(key) ?? (key === 'syncPreferenceMigrated' ? false : ''));
  h.setInternal.mockImplementation(async (key, value) => {
    h.internal.set(key, value);
    return value;
  });
  h.set.mockImplementation(async (key, value) => {
    h.values[key] = value;
  });
  h.readJson.mockRejectedValue(new Error('missing'));
  h.writeJson.mockResolvedValue();
});

describe('parent folder path helpers', () => {
  it('normalizes whitespace and trailing separators but keeps roots', () => {
    expect(normalizeParentFolderPath('  /Users/me/Sync/  ')).toBe('/Users/me/Sync');
    expect(normalizeParentFolderPath('/Users/me/Sync///')).toBe('/Users/me/Sync');
    expect(normalizeParentFolderPath('/')).toBe('/');
    expect(normalizeParentFolderPath('C:\\')).toBe('C:\\');
    expect(normalizeParentFolderPath(null)).toBe('');
    expect(normalizeParentFolderPath('   ')).toBe('');
  });

  it('generates one subfolder per workspace', () => {
    expect(workspaceSyncFolder('/Users/me/Sync', 'ws-1')).toBe(
      '/Users/me/Sync/BeaverNotesSync/workspaces/ws-1',
    );
    expect(workspaceSyncFolder('/Users/me/Sync', 'ws 2/../x')).toBe(
      '/Users/me/Sync/BeaverNotesSync/workspaces/ws_2_.._x',
    );
    expect(workspaceSyncFolder('/Users/me/Sync', '..')).toBe(
      '/Users/me/Sync/BeaverNotesSync/workspaces/default',
    );
    expect(workspaceSyncFolder('', 'ws-1')).toBe('');
  });

  it('adopts a legacy root as the parent instead of silently moving it', () => {
    expect(
      effectiveSyncFolder({
        parentFolderPath: '/old/vault',
        legacySyncPath: '/old/vault/',
        workspaceId: 'ws-1',
      }),
    ).toBe('/old/vault');

    expect(
      effectiveSyncFolder({
        parentFolderPath: '/new/parent',
        legacySyncPath: '/old/vault',
        workspaceId: 'ws-1',
      }),
    ).toBe('/new/parent/BeaverNotesSync/workspaces/ws-1');

    expect(
      effectiveSyncFolder({
        parentFolderPath: '/new/parent',
        legacySyncPath: '',
        workspaceId: 'ws-1',
      }),
    ).toBe('/new/parent/BeaverNotesSync/workspaces/ws-1');

    expect(
      effectiveSyncFolder({ parentFolderPath: '', legacySyncPath: '/legacy' }),
    ).toBe('/legacy');
  });
});

describe('legacy sync migration', () => {
  it('copies a legacy folder only for a Free personal workspace', () => {
    expect(
      planLegacySyncMigration({
        mode: 'folder',
        legacyTransport: 'folder',
        legacyPath: '/legacy/vault',
      }),
    ).toEqual({ action: 'copy', path: '/legacy/vault' });

    expect(
      planLegacySyncMigration({
        mode: 'folder',
        legacyTransport: 'cloud',
        legacyPath: '/legacy/vault',
      }),
    ).toEqual({ action: 'none', reason: 'nothing-to-migrate' });
  });

  it('ignores a legacy folder on paid personal, Team and Enterprise workspaces', () => {
    for (const mode of ['cloud']) {
      expect(
        planLegacySyncMigration({
          mode,
          legacyTransport: 'folder',
          legacyPath: '/legacy/vault',
        }),
      ).toEqual({ action: 'ignore', reason: 'cloud-plan-ignores-folder' });
    }
  });

  it('is a no-op once the parent is set', () => {
    expect(
      planLegacySyncMigration({
        mode: 'folder',
        legacyTransport: 'folder',
        legacyPath: '/legacy/vault',
        parentFolderPath: '/already/chosen',
      }),
    ).toEqual({ action: 'none', reason: 'parent-already-set' });
  });

  it('writes the parent once and is idempotent on the second boot', async () => {
    const first = await runLegacySyncMigration({
      mode: 'folder',
      legacyTransport: 'folder',
      legacyPath: '/legacy/vault',
    });
    expect(first).toEqual({ action: 'copy', path: '/legacy/vault' });
    expect(h.invoke).toHaveBeenCalledWith('sync:parentFolderSet', {
      value: '/legacy/vault',
    });
    expect(h.internal.get('syncPreferenceMigrated')).toBe(true);

    h.invoke.mockClear();
    const second = await runLegacySyncMigration({
      mode: 'folder',
      legacyTransport: 'folder',
      legacyPath: '/legacy/vault',
    });
    expect(second).toEqual({ action: 'none', reason: 'already-migrated' });
    expect(h.invoke).not.toHaveBeenCalled();
  });

  it('migrates the legacy settings row into the install-level value once', async () => {
    h.values.syncParentFolderPath = '/old/parent';

    await expect(ensureSyncParentFolderLoaded()).resolves.toBe('/old/parent');
    await expect(ensureSyncParentFolderLoaded()).resolves.toBe('/old/parent');

    expect(h.invoke).toHaveBeenCalledTimes(2);
    expect(h.invoke).toHaveBeenNthCalledWith(1, 'sync:parentFolderGet');
    expect(h.invoke).toHaveBeenNthCalledWith(2, 'sync:parentFolderSet', {
      value: '/old/parent',
    });
    expect(syncParentFolderPath.value).toBe('/old/parent');
  });

  it('never writes a folder path when a cloud plan ignores the legacy row', async () => {
    const plan = await runLegacySyncMigration({
      mode: 'cloud',
      legacyTransport: 'folder',
      legacyPath: '/legacy/vault',
    });

    expect(plan).toEqual({ action: 'ignore', reason: 'cloud-plan-ignores-folder' });
    expect(h.invoke).not.toHaveBeenCalledWith(
      'sync:parentFolderSet',
      expect.anything(),
    );
    expect(h.info).toHaveBeenCalledWith(
      '[sync] ignoring legacy folder transport on a cloud plan; no folder path written',
    );
    expect(h.internal.get('syncPreferenceMigrated')).toBe(true);
  });

  it('keeps the marker unset when the native path write is refused', async () => {
    h.invoke.mockImplementation(async (channel) => {
      if (channel === 'sync:parentFolderSet') throw new Error('Path not allowed');
      return null;
    });

    const plan = await runLegacySyncMigration({
      mode: 'folder',
      legacyTransport: 'folder',
      legacyPath: '/not/approved',
    });

    expect(plan).toEqual({ action: 'error', reason: 'write-failed' });
    expect(h.warn).toHaveBeenCalled();
    expect(h.internal.has('syncPreferenceMigrated')).toBe(false);
  });
});

describe('folder ownership', () => {
  it('claims an unowned or anonymous parent', async () => {
    await expect(claimParentFolder('/sync', 'acct-a')).resolves.toEqual({
      allowed: true,
      claimedBy: '',
    });
    expect(h.writeJson).toHaveBeenCalledWith(
      '/sync/BeaverNotesSync/owner.json',
      expect.objectContaining({ accountId: 'acct-a' }),
    );

    h.writeJson.mockClear();
    h.readJson.mockResolvedValue({ accountId: 'anonymous' });
    await claimParentFolder('/sync', 'acct-a');
    expect(h.writeJson).toHaveBeenCalled();
  });

  it('rejects a parent already owned by another account', async () => {
    h.readJson.mockResolvedValue({ accountId: 'acct-b' });

    await expect(claimParentFolder('/sync', 'acct-a')).resolves.toEqual({
      allowed: false,
      claimedBy: 'acct-b',
    });
    expect(h.writeJson).not.toHaveBeenCalled();
  });

  it('does not store a rejected shared parent', async () => {
    h.readJson.mockResolvedValue({ accountId: 'acct-b' });

    await expect(
      setSyncParentFolder('/shared', { accountId: 'acct-a' }),
    ).rejects.toThrow(/another account/);
    expect(h.invoke).not.toHaveBeenCalledWith(
      'sync:parentFolderSet',
      expect.anything(),
    );
  });

  it('stores an approved parent once', async () => {
    await expect(
      setSyncParentFolder('  /sync/  ', { accountId: 'acct-a' }),
    ).resolves.toBe('/sync');
    expect(h.invoke).toHaveBeenCalledTimes(1);
    expect(h.invoke).toHaveBeenCalledWith('sync:parentFolderSet', {
      value: '/sync',
    });
    expect(h.set).not.toHaveBeenCalledWith('syncPath', expect.anything());
    expect(h.set).not.toHaveBeenCalledWith('syncTransport', expect.anything());
  });
});
