import { describe, test, expect, vi, beforeEach } from 'vitest';

// Issue 3 root cause: a free account that upgrades later is provisioned a new
// workspace on the server (ensurePaidProvisioning) with no key envelope, and the
// running client never discovers it. The client's key-params/vault fetch is
// gated on a paid plan, so a stale free subscription silences it after upgrade.
// The self-healing recovery paths only run from fetchWorkspaces(), which is
// never re-invoked on a plan change. Regression: a plan upgrade must trigger a
// fresh workspace fetch so late-provisioned keys are recovered and realtime
// rooms can re-arm.

const { ctl } = vi.hoisted(() => ({
  ctl: {
    subscription: { plan: 'free' },
    fetchWorkspaces: vi.fn(async () => {}),
  },
}));

const { blobs } = vi.hoisted(() => ({ blobs: new Map() }));
vi.mock('@/lib/native/security', () => ({
  isEncryptionAvailable: vi.fn(async () => true),
  encryptString: vi.fn(async (s) => `cipher:${s}`),
  decryptString: vi.fn(async (s) => String(s).replace(/^cipher:/, '')),
  storeSecureBlob: vi.fn(async (key, value) => { blobs.set(key, value); }),
  fetchSecureBlob: vi.fn(async (key) => blobs.get(key) ?? null),
  clearSecureBlob: vi.fn(async (key) => { blobs.delete(key); }),
}));

vi.mock('@/lib/api/account', () => ({
  getAccount: vi.fn(async () => ({
    subscription: ctl.subscription,
    organizations: [],
  })),
}));
vi.mock('@/lib/api/plans', () => ({
  getPlans: vi.fn(async () => ({ historyDays: 30 })),
}));
vi.mock('@/store', () => ({ useStore: vi.fn(() => ({})) }));
vi.mock('@/store/app', () => ({ useAppStore: vi.fn(() => ({})) }));
vi.mock('@/composable/theme', () => ({ useTheme: vi.fn() }));
vi.mock('@/composable/useUiState', () => ({ useUiState: vi.fn(() => ({})) }));
vi.mock('@/composable/useTranslations', () => ({
  useTranslations: vi.fn(() => ({ translations: {} })),
}));
vi.mock('@/composable/useSoundActions', () => ({ useSoundActions: vi.fn() }));
vi.mock('@/composable/useAppEncryptionGate', () => ({
  useAppEncryptionGate: vi.fn(),
}));
vi.mock('@/lib/mousetrap', () => ({ default: vi.fn() }));
vi.mock('@/utils/share/BEA', () => ({ importBEA: vi.fn() }));
vi.mock('@/lib/foldable', () => ({ foldState: { isFoldable: false } }));
vi.mock('@/lib/tauri-bridge', () => ({
  backend: {
    invoke: vi.fn(async () => undefined),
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
vi.mock('@/utils/ui/zoom', () => ({
  getStoredZoomLevel: vi.fn(() => 1),
  setStoredZoomLevel: vi.fn(),
  wasZoomAppliedAtBoot: vi.fn(() => false),
}));
vi.mock('@/utils/crypto/encryption.js', () => ({
  encryptionIsConfigured: vi.fn(),
  isKeyLoaded: vi.fn(),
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
vi.mock('@/utils/ui/menuContext', () => ({
  buildMenuContext: vi.fn(),
  pushMenuContext: vi.fn(),
}));
vi.mock('@/composable/useSidebar', () => ({ useSidebar: vi.fn() }));
vi.mock('@/composable/useCloudWorkspaces', () => ({
  useCloudWorkspaces: () => ({ fetchWorkspaces: ctl.fetchWorkspaces }),
}));

import { setActivePinia, createPinia } from 'pinia';
import { useAccountStore } from '@/store/account';
import { saveSessionToken } from '@/lib/account-storage';
import { clearIndex } from '@/lib/accounts-index';
import { refreshPlanQuietly } from '@/composable/useAppShell';

beforeEach(async () => {
  setActivePinia(createPinia());
  localStorage.clear();
  blobs.clear();
  vi.clearAllMocks();
  await clearIndex();
  ctl.subscription = { plan: 'free' };
  ctl.fetchWorkspaces.mockImplementation(async () => {});
  vi.useFakeTimers();
});

describe('refreshPlanQuietly recovers workspace keys after a plan upgrade', () => {
  test('a free account upgraded to paid re-fetches workspaces so late keys are recovered', async () => {
    vi.setSystemTime(new Date('2026-01-01T00:00:00Z'));
    const store = useAccountStore();
    await store.hydrateAccounts();
    await saveSessionToken('session-upgrade', 'upgrade-account');
    store.setStatus('authenticated');
    store.setToken('session-upgrade');
    await store.persistActiveAccount({
      id: 'upgrade-account',
      email: 'upgrade@test.test',
      organizations: [],
      activeOrgId: null,
      subscription: { plan: 'free' },
      planLimits: null,
    });
    expect(store.isPaidPlan).toBe(false);

    // Webhook provisioned a new workspace and the plan is now paid on the server.
    ctl.subscription = { plan: 'pro' };

    await refreshPlanQuietly();

    // The newly provisioned workspace has no local key envelope yet; only a
    // fresh fetch runs recoverDeviceWorkspaceKeys() and re-arms the rooms.
    expect(ctl.fetchWorkspaces).toHaveBeenCalledTimes(1);
  });
});
