import { describe, it, expect, vi, beforeEach } from 'vitest';
import { ref } from 'vue';

const h = vi.hoisted(() => ({
  confirm: [],
  revokeDevice: null,
  revokeActiveSession: null,
  listSessions: null,
  deleteAccount: null,
  deletionPreview: null,
  // Sign-out copy depends on how many notes the store holds (C-72).
  localNotes: 0,
}));

vi.mock('@/store/account', () => ({
  useAccountStore: () => ({
    isAuthenticated: false,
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
  getAccountDeletionPreview: vi.fn(async () => h.deletionPreview),
}));

vi.mock('@/utils/notes/local-note-count.js', () => ({ localNoteCount: () => h.localNotes }));

vi.mock('@/composable/useAccountAuth', () => ({
  useAccountAuth: () => {
    h.revokeDevice = vi.fn(async () => {});
    h.revokeActiveSession = vi.fn(async () => {});
    h.listSessions = vi.fn(async () => []);
    h.deleteAccount = vi.fn(async () => {});
    return {
      revokeDevice: h.revokeDevice,
      revokeActiveSession: h.revokeActiveSession,
      listActiveSessions: h.listSessions,
      refreshProfile: vi.fn(async () => {}),
      triggerSeed: vi.fn(),
      signOut: vi.fn(),
      signOutEverywhere: vi.fn(),
      deleteAccount: h.deleteAccount,
    };
  },
}));

import { useSettingsAccount } from '../useSettingsAccount.js';

function makeDialog() {
  return {
    confirm: (opts) => h.confirm.push(opts),
    alert: vi.fn(),
    prompt: vi.fn(),
  };
}

describe('useSettingsAccount revoke confirmations', () => {
  beforeEach(() => {
    h.confirm.length = 0;
    h.localNotes = 0;
    h.deletionPreview = null;
  });

  // C-72: the sign-out dialog said "Signing out clears this device's local copy
  // of N note(s)", which is false — nothing on disk is removed — and it made a
  // user with notes avoid signing out at all, the one action that removes an
  // account.
  it('says the notes stay when signing out with notes on the device', () => {
    h.localNotes = 12;
    const account = useSettingsAccount({
      dialog: makeDialog(),
      translations: ref({ account: {}, dialog: { cancel: 'Cancel' } }),
    });

    account.handleSignOut();

    expect(h.confirm).toHaveLength(1);
    const { body } = h.confirm[0];
    expect(body).toContain('12');
    expect(body).not.toMatch(/clears/i);
    expect(body).not.toMatch(/local copy/i);
    expect(body).toMatch(/stay/i);
  });

  it('keeps the plain copy when the device holds no notes', () => {
    const account = useSettingsAccount({
      dialog: makeDialog(),
      translations: ref({ account: {}, dialog: { cancel: 'Cancel' } }),
    });

    account.handleSignOut();

    expect(h.confirm[0].body).toMatch(/stay on this device/i);
  });

  it('confirms a device revoke and labels it with the device name', async () => {
    const account = useSettingsAccount({
      dialog: makeDialog(),
      translations: ref({ account: {}, dialog: { cancel: 'Cancel' } }),
    });

    account.handleRevokeDevice({ deviceId: 'dev-1', label: 'Work MacBook' });

    expect(h.confirm).toHaveLength(1);
    expect(h.confirm[0].title).toContain('Work MacBook');
    expect(h.revokeDevice).not.toHaveBeenCalled();

    await h.confirm[0].onConfirm();
    expect(h.revokeDevice).toHaveBeenCalledWith('dev-1');
  });

  it('confirms a session revoke and labels it with the device name', async () => {
    const account = useSettingsAccount({
      dialog: makeDialog(),
      translations: ref({ account: {}, dialog: { cancel: 'Cancel' } }),
    });

    account.revokeSession({ id: 'sess-1', deviceInfo: { label: 'iPhone' } });

    expect(h.confirm).toHaveLength(1);
    expect(h.confirm[0].title).toContain('iPhone');
    expect(h.revokeActiveSession).not.toHaveBeenCalled();

    await h.confirm[0].onConfirm();
    expect(h.revokeActiveSession).toHaveBeenCalledWith('sess-1');
    expect(h.listSessions).toHaveBeenCalled();
  });

  it('builds the deletion plan from the chosen workspace owner', async () => {
    h.deletionPreview = {
      pendingDeletion: false,
      workspaces: [{
        id: 'ws-1',
        nameEncrypted: 'enc',
        memberCount: 2,
        ownerCount: 1,
        members: [{ id: 'acct-2', username: 'bob', role: 'editor' }],
      }],
    };
    const account = useSettingsAccount({
      dialog: makeDialog(),
      translations: ref({ account: {}, dialog: { cancel: 'Cancel' } }),
    });

    await account.openDeleteAccount();

    // A workspace with another member is never preselected for deletion.
    expect(account.deletionChoices.value['ws-1']).toBe('');
    account.deletePassword.value = 'secret';
    expect(account.canConfirmDeleteAccount.value).toBe(false);

    account.deletionChoices.value['ws-1'] = 'acct-2';
    expect(account.canConfirmDeleteAccount.value).toBe(true);

    await account.confirmDeleteAccount();
    expect(h.deleteAccount).toHaveBeenCalledWith('secret', [
      { workspaceId: 'ws-1', action: 'transfer', newOwnerId: 'acct-2' },
    ]);
  });
});
