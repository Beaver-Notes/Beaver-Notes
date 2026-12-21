import { describe, it, expect, vi, beforeEach } from 'vitest';

const h = vi.hoisted(() => ({
  localExists: true,
  writeFile: null,
  ensureDir: null,
  existsError: null,
  blob: '',
}));

vi.mock('@/lib/tauri-bridge', () => ({
  path: { join: (...parts) => parts.join('/') },
  backend: { invoke: vi.fn() },
}));

vi.mock('@/lib/native/fs', () => ({
  ensureDir: (...args) => {
    h.ensureDir(...args);
    return Promise.resolve();
  },
  writeFile: (...args) => {
    h.writeFile(...args);
    return Promise.resolve();
  },
  pathExists: () => {
    if (h.existsError) return Promise.reject(h.existsError);
    return Promise.resolve(h.localExists);
  },
}));

vi.mock('@/lib/native/app', () => ({ getAppDirectory: async () => '/app' }));
vi.mock('@/store/workspace.ts', () => ({ useWorkspaceStore: () => ({ activeId: null }) }));
vi.mock('@/store/settings', () => ({
  useSettingsStore: () => ({ values: { syncTransport: 'cloud' } }),
}));
vi.mock('@/store/account', () => ({
  useAccountStore: () => ({
    isAuthenticated: true,
    serverUrl: 'https://api.test',
    subscription: { plan: 'team' },
    activeOrg: null,
  }),
}));
vi.mock('@/lib/api/types', () => ({
  PLAN_NAMES: { FREE: 'free', STARTER: 'starter', PRO: 'pro', TEAM: 'team', ENTERPRISE: 'enterprise' },
  PAID_PLANS: ['starter', 'pro', 'team', 'enterprise'],
  SYNC_TRANSPORT: { REMOTE: 'cloud', FOLDER: 'folder' },
  canUseCloudSync: () => true,
  normalizeSyncTransport: (v) => v,
}));
vi.mock('@/lib/api/client', () => ({
  getApiClient: () => ({
    getAccountVaultKeyParams: async () => ({ keyParams: h.blob }),
  }),
}));
vi.mock('@/utils/crypto/codec.js', () => ({
  base64ToBuf: (v) => v,
}));
vi.mock('@/lib/account-storage', () => ({
  loadSessionToken: async () => 'token',
}));

import { fetchCloudKeyParams, getFetchedCloudKeyParams } from '../vault-key-params.js';

const BLOB = JSON.stringify({ version: 1, wrappedKey: 'old' });

describe('fetchCloudKeyParams does not overwrite a newer local key', () => {
  beforeEach(() => {
    h.localExists = true;
    h.existsError = null;
    h.writeFile = vi.fn();
    h.ensureDir = vi.fn();
    h.blob = BLOB;
  });

  it('keeps the local key params when this device already has them', async () => {
    const ok = await fetchCloudKeyParams({ force: true });

    expect(ok).toBe(true);
    expect(h.writeFile).not.toHaveBeenCalled();
    expect(getFetchedCloudKeyParams().paramsBlob).toBe(BLOB);
  });

  it('writes the fetched copy for a device that has none yet', async () => {
    h.localExists = false;
    const ok = await fetchCloudKeyParams({ force: true });

    expect(ok).toBe(true);
    expect(h.writeFile).toHaveBeenCalledTimes(1);
    expect(h.writeFile.mock.calls[0][1]).toBe(BLOB);
  });

  it('writes on an explicit opt-in', async () => {
    await fetchCloudKeyParams({ force: true, write: true });

    expect(h.writeFile).toHaveBeenCalledTimes(1);
  });

  // When the existence check itself fails, keep the file: an error is not a
  // missing copy.
  it('keeps the local key params when the check fails', async () => {
    h.existsError = new Error('fs failed');

    const ok = await fetchCloudKeyParams({ force: true });

    expect(ok).toBe(true);
    expect(h.writeFile).not.toHaveBeenCalled();
  });
});
