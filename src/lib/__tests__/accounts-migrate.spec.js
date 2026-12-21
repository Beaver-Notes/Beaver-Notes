import { beforeEach, describe, expect, it, vi } from 'vitest';

const { blobs, settingsState } = vi.hoisted(() => ({
  blobs: new Map(),
  settingsState: {
    serverUrl: 'https://migrated.example.test',
    planLimits: { plan: 'pro', quotaBytes: 4096, historyDays: 30 },
    load: vi.fn(async () => {}),
  },
}));

vi.mock('@/store/settings', () => ({
  useSettingsStore: () => ({
    values: {
      get beaverAccountServerUrl() {
        return settingsState.serverUrl;
      },
    },
    load: (...args) => settingsState.load(...args),
  }),
}));
vi.mock('@/lib/settings-internal', () => ({
  getInternalSetting: vi.fn(async (key) =>
    key === 'accountPlanLimits' ? settingsState.planLimits : null
  ),
  setInternalSetting: vi.fn(async (_key, value) => value),
}));

vi.mock('@/lib/native/security', () => ({
  isEncryptionAvailable: vi.fn(async () => true),
  encryptString: vi.fn(async (s) => `cipher:${s}`),
  decryptString: vi.fn(async (s) => s.replace(/^cipher:/, '')),
  storeSecureBlob: vi.fn(async (key, value) => {
    blobs.set(key, value);
  }),
  fetchSecureBlob: vi.fn(async (key) => blobs.get(key) ?? null),
  clearSecureBlob: vi.fn(async (key) => {
    blobs.delete(key);
  }),
}));

import { migrateSingleAccountToIndex } from '@/lib/accounts-migrate';
import { clearIndex, getActiveAccountId, listAccounts } from '@/lib/accounts-index';
import {
  loadRefreshToken,
  loadSessionToken,
  saveCachedProfile,
  saveRefreshToken,
  saveSessionToken,
} from '@/lib/account-storage';
import { fetchSecureBlob, storeSecureBlob } from '@/lib/native/security';

describe('migrateSingleAccountToIndex', () => {
  beforeEach(async () => {
    localStorage.clear();
    blobs.clear();
    vi.clearAllMocks();
    settingsState.serverUrl = 'https://migrated.example.test';
    settingsState.planLimits = { plan: 'pro', quotaBytes: 4096, historyDays: 30 };
    settingsState.load.mockResolvedValue(undefined);
    await clearIndex();
  });

  it('adopts a single-account install as accounts[0]', async () => {
    await saveSessionToken('legacy-token');
    await saveRefreshToken('legacy-refresh');
    await saveCachedProfile({ id: 'u1', email: 'me@test.test' });
    await storeSecureBlob('e2eIdentityKeypair', 'keypair-json');

    const result = await migrateSingleAccountToIndex();

    expect(result.migrated).toBe(true);
    expect(result.accountId).toBe('u1');
    expect(getActiveAccountId()).toBe('u1');
    expect(await loadSessionToken('u1')).toBe('legacy-token');
    expect(await loadRefreshToken('u1')).toBe('legacy-refresh');
    expect(listAccounts()[0]).toMatchObject({
      id: 'u1',
      email: 'me@test.test',
      serverUrl: 'https://migrated.example.test',
      planLimits: { plan: 'pro', quotaBytes: 4096, historyDays: 30 },
    });
    // The migrated values come from the settings store and the typed internal
    // plan-limits row, never from the old mirror facade.
    const internal = await import('@/lib/settings-internal');
    expect(internal.getInternalSetting).toHaveBeenCalledWith('accountPlanLimits');
    // The identity must follow the account, or the device key no longer matches
    // the keypair the server has on file for it (see identity.js).
    expect(await fetchSecureBlob('e2eIdentityKeypair:u1')).toBe('keypair-json');
  });

  it('waits for settings hydration before reading the migrated server URL', async () => {
    await saveSessionToken('legacy-token');
    await saveCachedProfile({ id: 'u1', email: 'me@test.test' });
    settingsState.serverUrl = 'https://unhydrated-default.invalid';
    let releaseLoad;
    const loadGate = new Promise((resolve) => {
      releaseLoad = resolve;
    });
    settingsState.load.mockImplementationOnce(async () => {
      await loadGate;
      settingsState.serverUrl = 'https://hydrated.example.test';
    });

    let settled = false;
    const pending = migrateSingleAccountToIndex().then((result) => {
      settled = true;
      return result;
    });
    await new Promise((resolve) => setTimeout(resolve, 10));

    expect(settingsState.load).toHaveBeenCalledTimes(1);
    expect(settled).toBe(false);
    expect(listAccounts()).toHaveLength(0);

    releaseLoad();
    await expect(pending).resolves.toMatchObject({ migrated: true, accountId: 'u1' });
    expect(listAccounts()[0].serverUrl).toBe('https://hydrated.example.test');
  });

  it('is idempotent and leaves the legacy slots alone', async () => {
    await saveSessionToken('legacy-token');
    await saveRefreshToken('legacy-refresh');
    await saveCachedProfile({ id: 'u1', email: 'me@test.test' });

    const first = await migrateSingleAccountToIndex();
    const second = await migrateSingleAccountToIndex();

    expect(first.migrated).toBe(true);
    expect(second).toEqual({ migrated: false, accountId: 'u1' });
    expect(listAccounts()).toHaveLength(1);
    // Copy, never move: a downgrade to a build that only knows the legacy keys
    // must still find the session.
    expect(await fetchSecureBlob('beaverAccountSession')).toBeTruthy();
    expect(await fetchSecureBlob('accountRefreshTokenBlob')).toBeTruthy();
  });

  it('does nothing on a fresh install', async () => {
    const result = await migrateSingleAccountToIndex();

    expect(result).toEqual({ migrated: false, accountId: null });
    expect(listAccounts()).toEqual([]);
    expect(getActiveAccountId()).toBeNull();
  });
});
