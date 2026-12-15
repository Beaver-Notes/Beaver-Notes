import { describe, it, expect, vi, beforeEach } from 'vitest';
import { ref } from 'vue';

vi.mock('@/composable/useTranslations', () => ({
  useTranslations: () => ({ translations: ref({}) }),
}));

vi.mock('@/composable/useTheme', () => ({
  useTheme: () => ({ loadTheme: vi.fn() }),
}));

vi.mock('@/lib/settings', () => ({
  DEFAULT_UI_FONT_STACK: "'Inter'",
  getSetting: vi.fn(async () => null),
  getSettingSync: vi.fn(() => null),
  invalidateSettingMirrors: vi.fn(),
  setSetting: vi.fn(async () => {}),
}));

vi.mock('@/store/account', () => ({
  useAccountStore: () => ({
    isAuthenticated: true,
    isPaidPlan: true,
    canUseCloudSync: true,
    serverUrl: 'https://api.test',
    status: 'authenticated',
    subscription: { plan: 'team' },
    profile: { id: 'u1' },
    setProfile: vi.fn(),
    setSubscription: vi.fn(),
    setDevices: vi.fn(),
    setSeedStatus: vi.fn(),
    setSeedProgress: vi.fn(),
  }),
}));

const markOnboardingCompletedMock = vi.fn(async () => {});
vi.mock('@/utils/onboarding/index.js', () => ({
  applyOnboardingSyncPreferences: vi.fn(async () => {}),
  getOnboardingMigrationStatus: vi.fn(async () => ({ hasLegacyData: false })),
  markOnboardingCompleted: (...a) => markOnboardingCompletedMock(...a),
  probeCustomMigrationPath: vi.fn(async () => ({ hasLegacyData: false })),
  runOnboardingMigration: vi.fn(async () => {}),
  runOnboardingMigrationFromPath: vi.fn(async () => {}),
  ENTRANCE_DELAYS: { logo: 120, text: 580, cta: 1020 },
  CURTAIN_DURATIONS: { in: 420, out: 320 },
}));

const isKeyLoadedMock = vi.fn(() => false);
vi.mock('@/utils/crypto/encryption.js', () => ({
  setupEncryption: vi.fn(async () => ({ ok: true })),
  encryptionIsConfigured: vi.fn(async () => false),
  verifyPassphrase: vi.fn(async () => ({ ok: true })),
  hasRemoteVaultKeyParams: vi.fn(async () => false),
  adoptVaultKey: vi.fn(async () => ({ ok: true })),
  isKeyLoaded: (...a) => isKeyLoadedMock(...a),
}));

const triggerSeedMock = vi.fn(() => Promise.resolve());
vi.mock('@/composable/useAccountAuth', () => ({
  useAccountAuth: () => ({ triggerSeed: triggerSeedMock }),
}));

vi.mock('@/utils/onboarding/sync-policy.js', () => ({
  getOnboardingSyncTransport: vi.fn(() => 'remote'),
}));

vi.mock('@/utils/sync/path.js', () => ({
  setSyncPath: vi.fn(async () => {}),
}));

const kickRustSyncMock = vi.fn(() => true);
const startRustSyncMock = vi.fn(async () => {});
vi.mock('@/utils/sync/rust-shim.js', () => ({
  kickRustSync: (...a) => kickRustSyncMock(...a),
  startRustSync: (...a) => startRustSyncMock(...a),
}));

vi.mock('@/utils/onboarding/import-finalize.js', () => ({
  buildImportedSearchIndex: vi.fn(async () => {}),
  secureImportedAssets: vi.fn(async () => {}),
}));

vi.mock('@/utils/onboarding/remote-vault-join.js', () => ({
  detectRemoteVaultJoin: vi.fn(async () => false),
  completeRemoteVaultJoin: vi.fn(async () => ({ ok: true })),
  adoptActiveWorkspaceKeysFromVault: vi.fn(async () => false),
}));

vi.mock('@/utils/migration/legacyElectron.js', () => ({
  detectLegacyLockedNotes: vi.fn(async () => ({ hasLocked: false, count: 0 })),
  validateLegacyLockedPassword: vi.fn(async () => ({ ok: true, count: 0 })),
}));

vi.mock('@/utils/onboarding/platforms.js', () => ({
  ALL_PLATFORMS: [],
  ONBOARDING_IMPORT_SOURCE_MAP: {},
  PLATFORM_LABELS: {},
  getMigrationSourceCopy: vi.fn(() => null),
  getMigrationWhatGetsCopied: vi.fn(() => null),
}));

vi.mock('@/lib/native/dialog', () => ({ openDialog: vi.fn(async () => ({ canceled: true })) }));

vi.mock('@/lib/tauri-bridge', () => ({
  backend: {
    isMobileRuntime: () => false,
    invoke: vi.fn(async () => {}),
    listenPayload: vi.fn(async () => () => {}),
    listen: vi.fn(),
  },
  addCloseHandler: vi.fn(),
  path: { join: (...p) => p.join('/') },
}));

vi.mock('@/assets/images/logo-transparent.png', () => ({ default: 'logo.png' }));

vi.mock('@/utils/sync/vault-key-params.js', () => ({
  fetchCloudKeyParams: vi.fn(async () => null),
  getFetchedCloudKeyParams: vi.fn(() => null),
  deriveVaultPassphraseProof: vi.fn(async () => 'proof'),
}));

vi.mock('@/store/workspace.ts', () => ({
  useWorkspaceStore: () => ({ activeId: 'ws-1', workspaces: [] }),
}));

vi.mock('@/lib/api/client', () => ({
  getApiClient: () => ({
    createVaultChallenge: vi.fn(async () => ({ challenge: 'c' })),
    verifyVaultPassphrase: vi.fn(async () => ({ ok: true })),
  }),
}));

vi.mock('@/lib/account-storage', () => ({
  loadSessionToken: vi.fn(async () => 'token'),
}));

import { useOnboardingFlow } from '../useOnboardingFlow.js';

describe('useOnboardingFlow.completeAccountStep', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    isKeyLoadedMock.mockImplementation(() => false);
    triggerSeedMock.mockImplementation(() => Promise.resolve());
  });

  const makeFlow = () =>
    useOnboardingFlow({
      router: { replace: vi.fn(async () => {}) },
      clipboard: {},
      runImportSource: vi.fn(async () => {}),
    });

  it('does not seed before the vault key exists (fresh onboarding)', async () => {
    const flow = makeFlow();

    await flow.completeAccountStep();

    expect(triggerSeedMock).not.toHaveBeenCalled();
  });

  it('still seeds when the vault key is already loaded', async () => {
    isKeyLoadedMock.mockImplementation(() => true);
    const flow = makeFlow();

    await flow.completeAccountStep();

    expect(triggerSeedMock).toHaveBeenCalledTimes(1);
  });
});

describe('useOnboardingFlow.completeAndOpenWorkspace', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    markOnboardingCompletedMock.mockImplementation(async () => {});
    kickRustSyncMock.mockImplementation(() => true);
    startRustSyncMock.mockImplementation(async () => {});
  });

  it('triggers the first sync after marking onboarding complete', async () => {
    const flow = useOnboardingFlow({
      router: { replace: vi.fn(async () => {}) },
      clipboard: {},
      runImportSource: vi.fn(async () => {}),
    });

    await flow.completeAndOpenWorkspace();

    expect(markOnboardingCompletedMock).toHaveBeenCalledTimes(1);
    expect(kickRustSyncMock).toHaveBeenCalledTimes(1);
  });

  it('still navigates home when the sync trigger fails', async () => {
    const replace = vi.fn(async () => {});
    const flow = useOnboardingFlow({
      router: { replace },
      clipboard: {},
      runImportSource: vi.fn(async () => {}),
    });
    startRustSyncMock.mockImplementation(() => Promise.reject(new Error('sync down')));

    await flow.completeAndOpenWorkspace();

    expect(replace).toHaveBeenCalledWith('/');
    expect(flow.state.error).toBe('');
  });
});
