import { beforeEach, describe, expect, it, vi } from 'vitest';
import { reactive } from 'vue';

const mocks = vi.hoisted(() => ({
  account: null,
  settingsValues: null,
  set: vi.fn(),
  kickRustSync: vi.fn(),
}));

vi.mock('@/store/account', () => ({
  useAccountStore: () => mocks.account,
}));
vi.mock('@/store/settings', () => ({
  useSettingsStore: () => ({
    get values() {
      return mocks.settingsValues;
    },
    set: mocks.set,
  }),
}));
vi.mock('@/utils/sync/rust-shim.js', () => ({
  kickRustSync: mocks.kickRustSync,
}));

import { useSyncTransport } from '../useSyncTransport';

beforeEach(() => {
  vi.clearAllMocks();
  mocks.account = reactive({
    isPaidPlan: false,
    isAuthenticated: false,
    subscription: null,
  });
  mocks.settingsValues = reactive({ syncTransport: 'folder' });
  mocks.set.mockResolvedValue(undefined);
});

describe('useSyncTransport store mapping', () => {
  it('reads canonical stored folder and cloud values reactively', () => {
    mocks.settingsValues.syncTransport = 'folder';
    const transport = useSyncTransport();
    expect(transport.stored.value).toBe('folder');
    expect(transport.transport.value).toBe('folder');

    mocks.settingsValues.syncTransport = 'cloud';
    expect(transport.stored.value).toBe('remote');

    mocks.account.isPaidPlan = true;
    expect(transport.stored.value).toBe('remote');
    expect(transport.transport.value).toBe('remote');
    expect(transport.isRemote.value).toBe(true);
  });

  it('maps sync remote to the canonical cloud setting on write', async () => {
    mocks.account.isAuthenticated = true;
    const transport = useSyncTransport();

    await transport.setTransport('remote');

    expect(mocks.set).toHaveBeenCalledTimes(1);
    expect(mocks.set).toHaveBeenCalledWith('syncTransport', 'cloud');
    expect(mocks.kickRustSync).toHaveBeenCalledTimes(1);
  });

  it('maps folder to the canonical folder setting and ignores plan-incompatible choices', async () => {
    const transport = useSyncTransport();

    await transport.setTransport('folder');
    expect(mocks.set).toHaveBeenLastCalledWith('syncTransport', 'folder');

    mocks.set.mockClear();
    await transport.setTransport('both');
    await transport.setTransport('s3');
    expect(mocks.set).not.toHaveBeenCalled();

    mocks.account.isPaidPlan = true;
    mocks.account.isAuthenticated = true;
    await transport.setTransport('folder');
    expect(mocks.set).not.toHaveBeenCalled();
    expect(mocks.kickRustSync).not.toHaveBeenCalled();
  });

  it('keeps the last stored value when persistence rejects', async () => {
    mocks.account.isAuthenticated = true;
    mocks.settingsValues.syncTransport = 'folder';
    mocks.set.mockRejectedValueOnce(new Error('disk full'));
    const transport = useSyncTransport();

    await transport.setTransport('remote');

    expect(mocks.set).toHaveBeenCalledWith('syncTransport', 'cloud');
    expect(transport.stored.value).toBe('folder');
    expect(mocks.kickRustSync).not.toHaveBeenCalled();
  });
});
