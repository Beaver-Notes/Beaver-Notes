import { beforeEach, describe, expect, it, vi } from 'vitest';
import { setActivePinia, createPinia } from 'pinia';

const h = vi.hoisted(() => ({
  serverUrl: 'https://api.test',
  getInternal: vi.fn(async () => null),
  setInternal: vi.fn(async () => null),
  settingsSet: vi.fn(async () => {}),
}));

vi.mock('@/store/settings', () => ({
  useSettingsStore: () => ({
    values: {
      get beaverAccountServerUrl() {
        return h.serverUrl;
      },
    },
    set: h.settingsSet,
  }),
}));

vi.mock('@/lib/settings-internal', () => ({
  getInternalSetting: (...args) => h.getInternal(...args),
  setInternalSetting: (...args) => h.setInternal(...args),
}));

vi.mock('@/lib/native/security', () => ({
  isEncryptionAvailable: vi.fn(async () => true),
  encryptString: vi.fn(async (s) => `cipher:${s}`),
  decryptString: vi.fn(async (s) => s.replace(/^cipher:/, '')),
  storeSecureBlob: vi.fn(async () => {}),
  fetchSecureBlob: vi.fn(async () => null),
  clearSecureBlob: vi.fn(async () => {}),
}));

import { useAccountStore } from '@/store/account';
import { clearIndex, listAccounts, saveIndex } from '@/lib/accounts-index';

beforeEach(async () => {
  setActivePinia(createPinia());
  vi.clearAllMocks();
  h.serverUrl = 'https://api.test';
  h.getInternal.mockResolvedValue(null);
  h.setInternal.mockImplementation(async (_key, value) => value);
  await clearIndex();
  localStorage.clear();
});

describe('account store settings boundaries', () => {
  it('reads the account server URL from the settings store', () => {
    h.serverUrl = 'https://custom.example.test';
    const store = useAccountStore();
    expect(store.serverUrl).toBe('https://custom.example.test');
  });

  it('persists plan limits as an internal row, never as user settings', async () => {
    const store = useAccountStore();
    const limits = { plan: 'pro', quotaBytes: 1024, historyDays: 30 };

    store.setPlanLimits(limits);
    await vi.waitFor(() =>
      expect(h.setInternal).toHaveBeenCalledWith('accountPlanLimits', limits)
    );
    expect(h.settingsSet).not.toHaveBeenCalled();
    expect(store.planLimits).toEqual(limits);

    store.setPlanLimits(null);
    await vi.waitFor(() =>
      expect(h.setInternal).toHaveBeenLastCalledWith('accountPlanLimits', null)
    );
    expect(h.settingsSet).not.toHaveBeenCalled();
  });

  it('ignores plan limits for a stale owner instead of tagging them to the active account', async () => {
    await saveIndex({
      accounts: [
        { id: 'paid', email: 'paid@test.test', planLimits: null },
        { id: 'free', email: 'free@test.test', planLimits: null },
      ],
      activeAccountId: 'free',
    });
    const store = useAccountStore();
    await store.hydrateAccounts();
    expect(store.activeAccountId).toBe('free');
    h.setInternal.mockClear();

    const paidLimits = { plan: 'team', quotaBytes: 4096, historyDays: 90 };
    store.setPlanLimits(paidLimits, 'paid');
    await Promise.resolve();

    expect(store.planLimits).toBeNull();
    expect(store.historyDays).toBeNull();
    expect(store.planQuotaBytes).toBeNull();
    expect(store._hydratedPlanLimits).toBeNull();
    expect(h.setInternal).not.toHaveBeenCalledWith('accountPlanLimits', paidLimits);
    expect(
      listAccounts().find((account) => account.id === 'free').planLimits ?? null
    ).toBeNull();
  });

  it('hydrates the cached plan limits for the active account when its record has no cache', async () => {
    h.getInternal.mockImplementation(async (key) =>
      key === 'accountPlanLimits'
        ? { plan: 'team', quotaBytes: 4096, historyDays: 90 }
        : null
    );
    await saveIndex({
      accounts: [{ id: 'a1', email: 'a@test.test', planLimits: null }],
      activeAccountId: 'a1',
    });
    const store = useAccountStore();
    await store.hydrateAccounts();

    expect(store.plan).toBe('free');
    // The hydrated internal cache is tagged with the boot account it belongs to.
    expect(store._hydratedPlanLimits).toEqual({
      accountId: 'a1',
      limits: { plan: 'team', quotaBytes: 4096, historyDays: 90 },
    });
    expect(store.planLimits).toEqual({
      plan: 'team',
      quotaBytes: 4096,
      historyDays: 90,
    });
  });

  it('cold-boot paid A hydrated from the internal row, then free B with no cache gets no limits', async () => {
    const paidLimits = { plan: 'team', quotaBytes: 4096, historyDays: 90 };
    h.getInternal.mockImplementation(async (key) =>
      key === 'accountPlanLimits' ? paidLimits : null
    );
    await saveIndex({
      accounts: [
        { id: 'paid', email: 'paid@test.test', planLimits: null },
        { id: 'free', email: 'free@test.test', planLimits: null },
      ],
      activeAccountId: 'paid',
    });
    const store = useAccountStore();
    await store.hydrateAccounts();

    // Paid A boots from the install-level row because its own record has no cache.
    expect(store.activeAccountId).toBe('paid');
    expect(store._hydratedPlanLimits).toEqual({
      accountId: 'paid',
      limits: paidLimits,
    });
    expect(store.planLimits).toEqual(paidLimits);
    expect(store.historyDays).toBe(90);

    await store.activateAccount('free');

    expect(store.activeAccountId).toBe('free');
    expect(store.plan).toBe('free');
    expect(store.planLimits).toBeNull();
    expect(store.historyDays).toBeNull();
    expect(store.planQuotaBytes).toBeNull();
  });

  it('does not apply hydrated plan limits when no account is active', async () => {
    h.getInternal.mockResolvedValue({
      plan: 'team',
      quotaBytes: 4096,
      historyDays: 90,
    });
    await clearIndex();
    const store = useAccountStore();
    await store.hydrateAccounts();

    expect(store._hydratedPlanLimits).toBeNull();
    expect(store.planLimits).toBeNull();
    expect(store.historyDays).toBeNull();
  });

  it('clears a paid account record limits when switching to a limitless account', async () => {
    await saveIndex({
      accounts: [
        {
          id: 'paid',
          email: 'paid@test.test',
          planLimits: { plan: 'pro', quotaBytes: 2048, historyDays: 30 },
        },
        { id: 'free', email: 'free@test.test' },
      ],
      activeAccountId: 'paid',
    });
    const store = useAccountStore();
    await store.hydrateAccounts();
    expect(store.planLimits).toEqual({
      plan: 'pro',
      quotaBytes: 2048,
      historyDays: 30,
    });

    await store.activateAccount('free');

    // The leaving account's live limits are not an install-level fallback.
    expect(store.planLimits).toBeNull();
    expect(store.historyDays).toBeNull();
    expect(store.planQuotaBytes).toBeNull();
  });

  it('does not inherit the previous account live plan limits', async () => {
    await saveIndex({
      accounts: [
        { id: 'paid', email: 'paid@test.test' },
        { id: 'free', email: 'free@test.test' },
      ],
      activeAccountId: 'paid',
    });
    const store = useAccountStore();
    await store.hydrateAccounts();
    store.setPlanLimits({ plan: 'pro', quotaBytes: 2048, historyDays: 30 });
    expect(store.historyDays).toBe(30);

    await store.activateAccount('free');

    expect(store.planLimits).toBeNull();
    expect(store.historyDays).toBeNull();
  });

  it('ignores malformed cached plan limits', async () => {
    h.getInternal.mockResolvedValue({ plan: 'pro' });
    const store = useAccountStore();
    await store.hydrateAccounts();

    expect(store.planLimits).toBeNull();
  });
});
