import { beforeEach, describe, expect, it, vi } from 'vitest';
import { setActivePinia, createPinia } from 'pinia';

const { blobs, internalGet, internalSet, getAccount, getPlans, fetchWorkspaces, blobGate } =
  vi.hoisted(() => ({
    blobs: new Map(),
    blobGate: { match: null, promise: null, onEnter: null },
    internalGet: vi.fn(async () => null),
    internalSet: vi.fn(async (_key, value) => value),
    getAccount: vi.fn(),
    getPlans: vi.fn(),
    fetchWorkspaces: vi.fn(async () => {}),
  }));

vi.mock('@/lib/settings-internal', () => ({
  getInternalSetting: internalGet,
  setInternalSetting: internalSet,
}));

vi.mock('@/lib/native/security', () => ({
  isEncryptionAvailable: vi.fn(async () => true),
  encryptString: vi.fn(async (s) => `cipher:${s}`),
  decryptString: vi.fn(async (s) => String(s).replace(/^cipher:/, '')),
  storeSecureBlob: vi.fn(async (key, value) => {
    if (blobGate.promise && blobGate.match?.(key)) {
      blobGate.onEnter?.();
      await blobGate.promise;
    }
    blobs.set(key, value);
  }),
  fetchSecureBlob: vi.fn(async (key) => blobs.get(key) ?? null),
  clearSecureBlob: vi.fn(async (key) => {
    blobs.delete(key);
  }),
}));

vi.mock('@/lib/api/account', () => ({ getAccount }));
vi.mock('@/lib/api/plans', () => ({ getPlans }));
vi.mock('@/store', () => ({ useStore: vi.fn(() => ({})) }));
vi.mock('@/store/app', () => ({ useAppStore: vi.fn(() => ({})) }));
vi.mock('@/lib/tauri-bridge', () => ({
  backend: {
    isMobileRuntime: vi.fn(() => false),
    isPhoneRuntime: vi.fn(() => false),
    isDesktopRuntime: vi.fn(() => false),
  },
  onFileOpened: vi.fn(),
}));
vi.mock('@/lib/native/app', () => ({
  appReady: Promise.resolve(),
  initNotificationClicks: vi.fn(),
  setMenuVisibility: vi.fn(),
  setZoomLevel: vi.fn(),
}));
vi.mock('@/lib/native/updates', () => ({
  checkForUpdates: vi.fn(),
  getAutoUpdateStatus: vi.fn(),
  installUpdate: vi.fn(),
  isUpdateManaged: vi.fn(),
}));
vi.mock('@/utils/crypto/encryption.js', () => ({
  encryptionIsConfigured: vi.fn(),
  isKeyLoaded: vi.fn(),
}));
vi.mock('@/composable/theme', () => ({ useTheme: vi.fn() }));
vi.mock('@/composable/useUiState', () => ({ useUiState: vi.fn(() => ({})) }));
vi.mock('@/lib/foldable', () => ({ foldState: { isFoldable: false } }));
vi.mock('@/composable/useTranslations', () => ({
  useTranslations: vi.fn(() => ({ translations: {} })),
}));
vi.mock('@/lib/mousetrap', () => ({ default: vi.fn() }));
vi.mock('@/utils/share/BEA', () => ({ importBEA: vi.fn() }));
vi.mock('@/composable/useSoundActions', () => ({ useSoundActions: vi.fn() }));
vi.mock('@/composable/useAppEncryptionGate', () => ({
  useAppEncryptionGate: vi.fn(),
}));
vi.mock('@/lib/yjs/workspace-doc', () => ({
  loadWorkspaceDoc: vi.fn(),
  observeWorkspace: vi.fn(),
  writeStoresFromWorkspace: vi.fn(),
  backfillNotePreviews: vi.fn(),
  repairStrandedNotes: vi.fn(),
}));
vi.mock('@/utils/sync/app-sync.js', () => ({ initAppSync: vi.fn() }));
vi.mock('@/utils/sync/rust-shim.js', () => ({
  kickRustSync: vi.fn(),
  kickRustDirty: vi.fn(),
}));
vi.mock('@/composable/useCloudWorkspaces', () => ({
  useCloudWorkspaces: () => ({ fetchWorkspaces }),
}));
vi.mock('@/utils/ui/menuContext', () => ({
  buildMenuContext: vi.fn(),
  pushMenuContext: vi.fn(),
}));
vi.mock('@/composable/useSidebar', () => ({ useSidebar: vi.fn() }));

import { useAccountStore } from '@/store/account';
import { saveSessionToken } from '@/lib/account-storage';
import { clearIndex, listAccounts, saveIndex } from '@/lib/accounts-index';
import { refreshPlanQuietly } from '@/composable/useAppShell';

beforeEach(async () => {
  setActivePinia(createPinia());
  localStorage.clear();
  blobs.clear();
  blobGate.match = null;
  blobGate.promise = null;
  blobGate.onEnter = null;
  vi.clearAllMocks();
  internalGet.mockResolvedValue(null);
  internalSet.mockImplementation(async (_key, value) => value);
  await clearIndex();
});

describe('plan limits account race', () => {
  it('discards an in-flight paid A plans response after switching to free B', async () => {
    await saveSessionToken('token-paid', 'paid');
    await saveSessionToken('token-free', 'free');
    await saveIndex({
      accounts: [
        { id: 'paid', email: 'paid@test.test', planLimits: null },
        { id: 'free', email: 'free@test.test', planLimits: null },
      ],
      activeAccountId: 'paid',
    });
    const store = useAccountStore();
    await store.hydrateAccounts();
    expect(store.activeAccountId).toBe('paid');
    internalSet.mockClear();

    let resolveAccount;
    let resolvePlans;
    getAccount.mockImplementation(
      () => new Promise((resolve) => { resolveAccount = resolve; })
    );
    getPlans.mockImplementation(
      () => new Promise((resolve) => { resolvePlans = resolve; })
    );

    const refresh = refreshPlanQuietly();
    await vi.waitFor(() => expect(getPlans).toHaveBeenCalledTimes(1));

    await store.activateAccount('free');
    expect(store.activeAccountId).toBe('free');
    expect(store.planLimits).toBeNull();

    const paidLimits = { plan: 'team', quotaBytes: 4096, historyDays: 90 };
    resolveAccount({ subscription: { plan: 'team' }, organizations: [] });
    resolvePlans(paidLimits);
    await refresh;

    expect(store.activeAccountId).toBe('free');
    expect(store.planLimits).toBeNull();
    expect(store.historyDays).toBeNull();
    expect(store.planQuotaBytes).toBeNull();
    expect(store._hydratedPlanLimits).toBeNull();
    expect(internalSet).not.toHaveBeenCalledWith(
      'accountPlanLimits',
      paidLimits
    );
    expect(
      listAccounts().find((account) => account.id === 'free').planLimits ?? null
    ).toBeNull();
  });

  it('does not re-activate the old account if it switches while the plan patch persists', async () => {
    await saveSessionToken('token-paid', 'paid');
    await saveSessionToken('token-free', 'free');
    await saveIndex({
      accounts: [
        {
          id: 'paid',
          email: 'paid@test.test',
          activeOrgId: 'o-paid',
          activeWorkspaceId: 'w-paid',
          planLimits: null,
        },
        { id: 'free', email: 'free@test.test', planLimits: null },
      ],
      activeAccountId: 'paid',
    });
    const store = useAccountStore();
    await store.hydrateAccounts();
    expect(store.activeAccountId).toBe('paid');
    internalSet.mockClear();

    getAccount.mockResolvedValue({
      subscription: { plan: 'team' },
      organizations: [],
    });
    const paidLimits = { plan: 'team', quotaBytes: 4096, historyDays: 90 };
    getPlans.mockResolvedValue(paidLimits);

    let release;
    const gate = new Promise((resolve) => {
      release = resolve;
    });
    let entered;
    const atGate = new Promise((resolve) => {
      entered = resolve;
    });
    blobGate.match = (key) => key === 'accountsIndex';
    blobGate.promise = gate;
    blobGate.onEnter = entered;

    const nowSpy = vi.spyOn(Date, 'now').mockReturnValue(Date.UTC(2027, 0, 1));
    const refresh = refreshPlanQuietly();
    await atGate;
    await store.activateAccount('free');
    expect(store.activeAccountId).toBe('free');

    release();
    await refresh;
    nowSpy.mockRestore();

    expect(store.activeAccountId).toBe('free');
    expect(store.planLimits).toBeNull();
    expect(store._hydratedPlanLimits?.accountId).not.toBe('free');
    expect(getPlans).toHaveBeenCalledWith(
      expect.objectContaining({ orgId: 'o-paid', workspaceId: 'w-paid' })
    );
  });
});
