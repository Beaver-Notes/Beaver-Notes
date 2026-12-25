import { describe, it, expect, vi, beforeEach } from 'vitest';
import { ref } from 'vue';

const h = vi.hoisted(() => ({
  authenticated: false,
  keyLoaded: true,
  publish: null,
  setup: null,
  seedCalls: [],
}));

vi.mock('@/store/account', () => ({
  useAccountStore: () => ({
    get isAuthenticated() {
      return h.authenticated;
    },
    serverUrl: 'https://api.test',
    plan: 'free',
    profile: null,
    setError: vi.fn(),
    setProfile: vi.fn(),
  }),
}));

vi.mock('@/lib/api/types', async (importOriginal) => ({
  ...(await importOriginal()),
  PLAN_NAMES: { TEAM: 'team', ENTERPRISE: 'enterprise' },
}));

vi.mock('@/lib/api/account', () => ({
  updateUsername: vi.fn(async () => {}),
  getAccountExport: vi.fn(async () => ({})),
}));

vi.mock('@/utils/notes/local-note-count.js', () => ({
  localNoteCount: () => 0,
}));

vi.mock('@/lib/sync/ws-sync.js', () => ({ getWsSync: () => null }));

vi.mock('@/composable/useAccountAuth', () => ({
  useAccountAuth: () => ({
    signUpWithPassword: vi.fn(async () => {
      h.authenticated = true;
    }),
    triggerSeed: (...a) => {
      h.seedCalls.push(a);
      return Promise.resolve();
    },
    refreshProfile: vi.fn(async () => {}),
    signOut: vi.fn(),
    signOutEverywhere: vi.fn(),
    deleteAccount: vi.fn(),
    listActiveSessions: vi.fn(async () => []),
    revokeDevice: vi.fn(),
    revokeActiveSession: vi.fn(),
  }),
}));

vi.mock('@/utils/sync/vault-key-params.js', () => ({
  fetchCloudKeyParams: vi.fn(async () => ({})),
  getFetchedCloudKeyParams: vi.fn(() => null),
  publishCloudKeyParams: (...args) => {
    h.publish = args;
    return Promise.resolve(true);
  },
}));

vi.mock('@/utils/crypto/encryption.js', () => ({
  hasRemoteVaultKeyParams: vi.fn(async () => false),
  isKeyLoaded: () => h.keyLoaded,
  setupEncryption: (...args) => {
    h.setup = args;
    return Promise.resolve({ ok: true });
  },
  adoptVaultKey: vi.fn(async () => ({ ok: true })),
}));

import { useSettingsAccount } from '../useSettingsAccount.js';

function makeDialog() {
  return { confirm: vi.fn(), alert: vi.fn(), prompt: vi.fn() };
}

describe('useSettingsAccount vault key for a fresh account', () => {
  beforeEach(() => {
    h.authenticated = false;
    h.keyLoaded = true;
    h.publish = null;
    h.setup = null;
    h.seedCalls = [];
  });

  // C-44: a freshly created account has no account-scope key params row, so
  // "Change vault key" has nothing to change. This device already holds the
  // vault key (its notes are encrypted with it), so signing up must publish
  // that key for the account instead of staying silent.
  it('publishes the device key for a freshly signed-up account', async () => {
    const account = useSettingsAccount({
      dialog: makeDialog(),
      translations: ref({ account: {}, dialog: { cancel: 'Cancel' } }),
    });
    account.signInEmail.value = 'ui-d@example.test';
    account.signInPassword.value = 'AuditPassw0rd!';

    await account.handleSignUpWithPassword();
    await new Promise((r) => setTimeout(r, 0));

    expect(h.authenticated).toBe(true);
    expect(h.publish).toEqual([{ force: true }]);
    expect(h.setup).toBeNull();
    expect(h.seedCalls).toHaveLength(1);
  });

  it('does not start seeding while a sign-in vault key is still locked', async () => {
    h.keyLoaded = false;
    const account = useSettingsAccount({
      dialog: makeDialog(),
      translations: ref({ account: {}, dialog: { cancel: 'Cancel' } }),
    });
    account.signInEmail.value = 'ui-d@example.test';
    account.signInPassword.value = 'AuditPassw0rd!';

    await account.handleSignUpWithPassword();
    await new Promise((r) => setTimeout(r, 0));

    // Seeding now would hit the Rust scheduler while the vault is locked
    // (`!vault.0` → idle, no progress) and surface as "Sync setup timed out".
    expect(h.seedCalls).toHaveLength(0);
  });

  it('asks for a key when the device has none yet', async () => {
    h.keyLoaded = false;
    const dialog = makeDialog();
    const account = useSettingsAccount({
      dialog,
      translations: ref({ account: {}, dialog: { cancel: 'Cancel' } }),
    });
    account.signInEmail.value = 'ui-d@example.test';
    account.signInPassword.value = 'AuditPassw0rd!';

    await account.handleSignUpWithPassword();
    await new Promise((r) => setTimeout(r, 0));

    expect(dialog.prompt).toHaveBeenCalled();
    const opts = dialog.prompt.mock.calls[0][0];
    expect(opts.placeholder).toMatch(/vault key/i);
    expect(h.publish).toBeNull();
  });
});
