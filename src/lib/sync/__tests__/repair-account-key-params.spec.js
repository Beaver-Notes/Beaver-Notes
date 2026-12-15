import { describe, it, expect, vi, beforeEach } from 'vitest';

const h = vi.hoisted(() => ({
  authenticated: true,
  keyLoaded: true,
  remote: null,
  remoteError: null,
  publishCalls: [],
  publishResult: true,
  accountGets: 0,
  fetchCloudCalls: 0,
}));

vi.mock('@/store/account', () => ({
  useAccountStore: () => ({
    get isAuthenticated() {
      return h.authenticated;
    },
    serverUrl: 'https://api.test',
  }),
}));

vi.mock('@/lib/api/client', () => ({
  getApiClient: () => ({
    getAccountVaultKeyParams: async () => {
      h.accountGets += 1;
      if (h.remoteError) throw h.remoteError;
      return h.remote;
    },
  }),
}));

vi.mock('@/utils/crypto/encryption.js', () => ({
  isKeyLoaded: () => h.keyLoaded,
}));

vi.mock('@/utils/sync/vault-key-params.js', () => ({
  fetchCloudKeyParams: async () => {
    h.fetchCloudCalls += 1;
    return null;
  },
  publishCloudKeyParams: async (args) => {
    h.publishCalls.push(args);
    if (h.publishResult) h.remote = { keyParams: 'x' };
    return h.publishResult;
  },
}));

vi.mock('@/utils/logger', () => ({
  logger: { info: vi.fn(), warn: vi.fn() },
}));

import { repairAccountKeyParams } from '../repair-account-key-params.js';

describe('repairAccountKeyParams', () => {
  beforeEach(() => {
    h.authenticated = true;
    h.keyLoaded = true;
    h.remote = null;
    h.remoteError = null;
    h.publishCalls.length = 0;
    h.publishResult = true;
    h.accountGets = 0;
    h.fetchCloudCalls = 0;
  });

  // C-44 in production: an account created before the fix has no
  // account-scope row, so its next device cannot join from it.
  it('publishes the device key when the account has no copy', async () => {
    const result = await repairAccountKeyParams();

    expect(result).toEqual({ repaired: true, reason: 'published' });
    expect(h.publishCalls).toEqual([{ force: true }]);
  });

  it('writes nothing when the account already has a copy', async () => {
    h.remote = { keyParams: 'existing' };

    const result = await repairAccountKeyParams();

    expect(result).toEqual({ repaired: false, reason: 'present' });
    expect(h.publishCalls).toHaveLength(0);
  });

  // fetchCloudKeyParams writes the account blob over this device's
  // keyParams.json: a stale account copy would then replace a newer local
  // key. The repair must read the account copy through the API client only.
  it('never overwrites the local key params through the fetch', async () => {
    await repairAccountKeyParams();

    expect(h.fetchCloudCalls).toBe(0);
    expect(h.accountGets).toBe(1);
  });

  it('does nothing while locked or signed out', async () => {
    h.keyLoaded = false;
    expect(await repairAccountKeyParams()).toEqual({
      repaired: false,
      reason: 'locked',
    });

    h.keyLoaded = true;
    h.authenticated = false;
    // Signed out: nothing to publish, and never a write on someone's behalf.
    expect(await repairAccountKeyParams()).toEqual({
      repaired: false,
      reason: 'locked',
    });
    expect(h.publishCalls).toHaveLength(0);
  });

  // A network error is not an absence: publishing on it could overwrite a copy
  // that exists, which is exactly what the repair must never do.
  it('never publishes when the account check fails', async () => {
    h.remoteError = Object.assign(new Error('network'), { status: 500 });

    const result = await repairAccountKeyParams();

    expect(result).toEqual({ repaired: false, reason: 'error' });
    expect(h.publishCalls).toHaveLength(0);
  });

  it('publishes on a clean 404', async () => {
    h.remoteError = Object.assign(new Error('missing'), { status: 404 });

    const result = await repairAccountKeyParams();

    expect(result).toEqual({ repaired: true, reason: 'published' });
    expect(h.publishCalls).toEqual([{ force: true }]);
  });
});
