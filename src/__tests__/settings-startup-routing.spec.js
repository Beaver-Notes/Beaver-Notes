import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const boot = vi.hoisted(() => ({
  ready: false,
  onboardingCompleted: false,
  vaultConfigured: false,
  accounts: [],
  metaSnapshot: '',
  notes: {},
  folders: {},
  load: vi.fn(),
}));

vi.mock('@/store/settings', () => ({
  useSettingsStore: () => ({
    get ready() {
      return boot.ready;
    },
    get values() {
      return { onboardingCompleted: boot.onboardingCompleted };
    },
    load: boot.load,
  }),
}));

vi.mock('@/utils/crypto/encryption', () => ({
  encryptionIsConfigured: vi.fn(async () => boot.vaultConfigured),
}));
vi.mock('@/lib/accounts-index', () => ({
  listAccounts: vi.fn(() => boot.accounts),
}));
vi.mock('@/lib/native/yjs.js', () => ({
  getSnapshot: vi.fn(async () => boot.metaSnapshot),
}));
vi.mock('@/lib/storage', () => ({
  useStorage: () => ({
    get: vi.fn(async (key, fallback) =>
      key === 'notes' ? boot.notes : key === 'folders' ? boot.folders : fallback
    ),
  }),
}));

// Router guards run without rendering pages; stub every page module it imports.
const page = vi.hoisted(
  () => () => ({ default: { name: 'RouteStub', render: () => null } }),
);
vi.mock('@/pages/Settings.vue', page);
vi.mock('@/pages/Onboarding.vue', page);
vi.mock('@/pages/settings/Index.vue', page);
vi.mock('@/pages/settings/Appearance.vue', page);
vi.mock('@/pages/settings/Shortcuts.vue', page);
vi.mock('@/pages/settings/About.vue', page);
vi.mock('@/pages/settings/Labels.vue', page);
vi.mock('@/pages/settings/Account.vue', page);
vi.mock('@/pages/settings/TeamAdmin.vue', page);
vi.mock('@/pages/JoinWorkspace.vue', page);
vi.mock('@/pages/VerifyEmail.vue', page);
vi.mock('@/pages/ResetPassword.vue', page);
vi.mock('@/pages/Index.vue', page);
vi.mock('@/pages/note/_id.vue', page);
vi.mock('@/pages/folder/_id.vue', page);

import router from '@/router';

beforeEach(() => {
  vi.clearAllMocks();
  boot.ready = false;
  boot.onboardingCompleted = false;
  boot.vaultConfigured = false;
  boot.accounts = [];
  boot.metaSnapshot = '';
  boot.notes = {};
  boot.folders = {};
});

afterEach(() => {
  vi.useRealTimers();
});

describe('settings startup routing', () => {
  it('stays on the requested route when the initial settings read stalls instead of redirecting from an unready default', async () => {
    vi.useFakeTimers();
    boot.load.mockReturnValue(new Promise(() => {}));

    const navigation = router.push('/note/n1');
    await vi.advanceTimersByTimeAsync(1500);
    await navigation;

    expect(router.currentRoute.value.name).toBe('Note');
    expect(router.currentRoute.value.params.id).toBe('n1');
    expect(boot.load).toHaveBeenCalledTimes(1);
    expect(boot.load).toHaveBeenCalledWith();
  });

  it('redirects to onboarding only when settings are ready and completion is not proved', async () => {
    boot.ready = true;
    boot.onboardingCompleted = false;

    await router.push('/note/n2');

    expect(router.currentRoute.value.name).toBe('Onboarding');
    expect(boot.load).not.toHaveBeenCalled();
  });

  it('sends a completed user away from the onboarding route to Home', async () => {
    boot.ready = true;
    boot.onboardingCompleted = true;

    await router.push('/note/n3');
    expect(router.currentRoute.value.name).toBe('Note');

    await router.push('/onboarding');

    expect(router.currentRoute.value.name).toBe('Home');
  });

  it('accepts vault proof after the bounded wait while settings are still unready', async () => {
    vi.useFakeTimers();
    boot.vaultConfigured = true;
    boot.load.mockReturnValue(new Promise(() => {}));

    const navigation = router.push('/onboarding');
    await vi.advanceTimersByTimeAsync(1500);
    await navigation;

    expect(router.currentRoute.value.name).toBe('Home');
    expect(boot.load).toHaveBeenCalledTimes(1);
  });
});
