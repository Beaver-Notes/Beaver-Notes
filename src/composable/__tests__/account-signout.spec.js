import { beforeEach, describe, expect, it, vi } from 'vitest';
import { createPinia, setActivePinia } from 'pinia';

const { blobs, teardownSpy, switchSpy, detachSpy, listLocalSpy, activeLocalSpy, runInitSpy, fetchWsSpy, blobGate } = vi.hoisted(() => ({
  detachSpy: vi.fn(async () => {}),
  listLocalSpy: vi.fn(async () => []),
  activeLocalSpy: vi.fn(async () => null),
  blobs: new Map(),
  blobGate: { match: null, promise: null, onEnter: null },
  teardownSpy: vi.fn(async () => {}),
  switchSpy: vi.fn(async () => {}),
  runInitSpy: vi.fn(async () => {}),
  fetchWsSpy: vi.fn(async () => {}),
}));

const { internalPlanLimits } = vi.hoisted(() => ({
  internalPlanLimits: { value: null },
}));

vi.mock('@/lib/settings-internal', () => ({
  getInternalSetting: vi.fn(async (key) =>
    key === 'accountPlanLimits' ? internalPlanLimits.value : null
  ),
  setInternalSetting: vi.fn(async (_key, value) => value),
}));

vi.mock('@/lib/native/security', () => ({
  isEncryptionAvailable: vi.fn(async () => true),
  encryptString: vi.fn(async (s) => `cipher:${s}`),
  decryptString: vi.fn(async (s) => s.replace(/^cipher:/, '')),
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

// Signing out of one account runs the same heavy teardown as a full sign-out.
vi.mock('@/lib/api/auth', () => ({
  logout: vi.fn(async () => ({})),
  passwordLogin: vi.fn(async () => ({
    token: 'tok',
    refreshToken: 'refresh-tok',
    user: { id: 'n1', email: 'new@test.test' },
    subscription: { plan: 'pro' },
  })),
}));
vi.mock('@/lib/api/account', () => ({
  getAccount: vi.fn(async () => ({
    profile: { id: 'n1', email: 'new@test.test', kemPublicKey: 'pk' },
    subscription: { plan: 'pro' },
    organizations: [{ id: 'o1', workspaces: [{ id: 'w-new', name: 'New Team' }] }],
    devices: [],
  })),
}));
vi.mock('@/utils/sync/sync-repository.js', () => ({ getSyncDeviceId: vi.fn(async () => 'dev-1') }));
vi.mock('@/composable/useNoteYjs.js', () => ({ flushAllNoteYjsPending: vi.fn(async () => {}) }));
vi.mock('@/lib/sync/ws-sync.js', () => ({ getWsSync: () => ({ stop: vi.fn() }) }));
vi.mock('@/lib/yjs/workspace-doc.js', () => ({ flushPendingMetaUpdates: vi.fn(async () => {}) }));
vi.mock('@/lib/yjs/meta-doc.js', () => ({ destroyWorkspaceDoc: vi.fn() }));
vi.mock('@/store/note', () => ({
  useNoteStore: () => ({ data: {}, syncInProgress: false }),
  clearNoteContentSignatures: vi.fn(),
}));
vi.mock('@/store/comment', () => ({ useCommentStore: () => ({ reset: vi.fn() }) }));
vi.mock('@/store/collaborator', () => ({ useCollaboratorStore: () => ({ reset: vi.fn() }) }));
vi.mock('@/store/workspace', () => ({
  useWorkspaceStore: () => ({ activeId: null, reset: vi.fn() }),
}));
vi.mock('@/utils/note/search.js', () => ({ clearSearchIndex: vi.fn() }));
vi.mock('@/utils/sync/rust-shim.js', () => ({
  stopRustSync: vi.fn(async () => {}),
  startRustSync: vi.fn(async () => {}),
  isRustSyncActive: () => false,
}));

vi.mock('@/composable/useCloudWorkspaces', async (importOriginal) => {
  const actual = await importOriginal();
  return {
    ...actual,
    useCloudWorkspaces: () => ({
      ...actual.useCloudWorkspaces(),
      teardownLiveWorkspaceState: teardownSpy,
      fetchWorkspaces: fetchWsSpy,
    }),
  };
});
vi.mock('@/lib/native/workspaces', () => ({
  switchLocalWorkspace: switchSpy,
  listLocalWorkspaces: listLocalSpy,
  getActiveLocalWorkspace: activeLocalSpy,
  detachLocalWorkspace: detachSpy,
}));
vi.mock('@/composable/useAppShell', () => ({ runWorkspaceInit: runInitSpy }));
vi.mock('@/utils/crypto/identity', () => ({
  loadOrCreateIdentity: vi.fn(async () => ({ publicKeyHex: 'pk', privateKeyHex: 'sk' })),
  publishIdentity: vi.fn(async () => ({ ok: true })),
}));
vi.mock('@/utils/sync/shared-keys', () => ({ clearSharedSyncKeys: vi.fn(async () => {}) }));

import { useAccountAuth } from '@/composable/useAccountAuth';
import { useCloudWorkspaces } from '@/composable/useCloudWorkspaces';
import { useAccountStore } from '@/store/account';
import { clearIndex, getActiveAccountId, listAccounts, saveIndex } from '@/lib/accounts-index';
import { getAccount } from '@/lib/api/account';
import { loadRefreshToken, loadSessionToken, saveRefreshToken, saveSessionToken } from '@/lib/account-storage';

const PERSONAL = {
  id: 'p1',
  email: 'me@test.test',
  workspaces: [{ id: 'w-personal', name: 'Personal' }],
  activeWorkspaceId: 'w-personal',
};
const TEAM = {
  id: 't1',
  email: 'team@test.test',
  workspaces: [{ id: 'w-team', name: 'Acme Team' }],
  activeWorkspaceId: 'w-team',
};

describe('signInWithPassword', () => {
  let signIn = null;

  beforeEach(async () => {
    setActivePinia(createPinia());
    localStorage.clear();
    blobs.clear();
    vi.clearAllMocks();
    internalPlanLimits.value = null;
    await clearIndex();
    signIn = useAccountAuth().signInWithPassword;
  });

  it('records the account so the switcher can show it, and makes it active', async () => {
    const result = await signIn('new@test.test', 'password');

    expect(result.token).toBe('tok');
    // The session must land in the account's own slot: the record is what the
    // switcher renders and what a later switch reads the token back from.
    expect(await loadSessionToken('n1')).toBe('tok');
    expect(getActiveAccountId()).toBe('n1');
    expect(listAccounts()).toHaveLength(1);
    expect(listAccounts()[0]).toMatchObject({
      id: 'n1',
      email: 'new@test.test',
      activeWorkspaceId: 'w-new',
      workspaces: [{ id: 'w-new', name: 'New Team' }],
    });
    const store = useAccountStore();
    expect(store.token).toBe('tok');
    expect(store.status).toBe('authenticated');
  });

  it('activates the arriving account before fetching its profile', async () => {
    // The API client picks the credential by the active account id. Fetching
    // before the switch sent the previous account's token, so `/account` came
    // back with the previous account's profile under the new account's id.
    await saveIndex({ accounts: [PERSONAL], activeAccountId: 'p1' });
    await saveSessionToken('personal-token', 'p1');

    let atFetch = null;
    getAccount.mockImplementationOnce(async () => {
      const activeId = getActiveAccountId();
      atFetch = { activeId, token: await loadSessionToken(activeId) };
      return {
        profile: { id: 'n1', email: 'new@test.test', kemPublicKey: 'pk' },
        subscription: { plan: 'pro' },
        organizations: [],
        devices: [],
      };
    });

    await signIn('new@test.test', 'password');

    expect(atFetch).toEqual({ activeId: 'n1', token: 'tok' });
    // And the record that stays behind belongs to the account that just signed
    // in, not the one that was active before.
    expect(listAccounts()).toEqual([
      expect.objectContaining({ id: 'p1', email: 'me@test.test' }),
      expect.objectContaining({ id: 'n1', email: 'new@test.test' }),
    ]);
  });

  it('does not persist the leaving paid account plan limits into the arriving account record', async () => {
    const paidLimits = { plan: 'team', quotaBytes: 4096, historyDays: 90 };
    // Cold boot as paid A: its record carries no cache, the internal row does.
    internalPlanLimits.value = paidLimits;
    await saveIndex({
      accounts: [{ ...PERSONAL, planLimits: null }],
      activeAccountId: 'p1',
    });
    await saveSessionToken('personal-token', 'p1');
    const store = useAccountStore();
    await store.hydrateAccounts();
    expect(store.planLimits).toEqual(paidLimits);

    await signIn('new@test.test', 'password');

    const arriving = listAccounts().find((account) => account.id === 'n1');
    expect(arriving).toBeTruthy();
    expect(arriving.planLimits ?? null).toBeNull();
    // The leaving account keeps the cache that is its own.
    const leaving = listAccounts().find((account) => account.id === 'p1');
    expect(leaving.planLimits ?? null).toBeNull();
    expect(store.activeAccountId).toBe('n1');
    expect(store.planLimits).toBeNull();
    expect(store.historyDays).toBeNull();
  });

  it('moves the live workspace to the arriving account', async () => {
    // Workspaces belong to accounts. Adding one in place left the previous
    // account's workspace live, so the notes list and the sync scope belonged
    // to the account we had just left; the reload this used to do hid it.
    await saveIndex({ accounts: [PERSONAL], activeAccountId: 'p1' });
    await saveSessionToken('personal-token', 'p1');
    useCloudWorkspaces().activeId.value = 'w-personal';
    // A brand-new account with no organization, so its record carries no
    // workspace and the arrival's own list is what has to answer.
    getAccount.mockImplementation(async () => ({
      profile: { id: 'n1', email: 'new@test.test', kemPublicKey: 'pk' },
      subscription: { plan: 'pro' },
      organizations: [],
      devices: [],
    }));
    fetchWsSpy.mockImplementation(async () => {
      const cloud = useCloudWorkspaces();
      cloud.workspaces.value = [{ id: 'w-new', name: 'New Team' }];
      cloud.activeId.value = 'w-new';
    });

    await signIn('new@test.test', 'password');

    expect(switchSpy).toHaveBeenCalledWith('w-new');
    expect(useCloudWorkspaces().activeId.value).toBe('w-new');
    expect(useAccountStore().activeWorkspaceId).toBe('w-new');
  });
});

describe('signOut', () => {
  let signOut = null;

  beforeEach(async () => {
    setActivePinia(createPinia());
    localStorage.clear();
    blobs.clear();
    vi.clearAllMocks();
    teardownSpy.mockImplementation(async () => {});
    switchSpy.mockImplementation(async () => {});
    detachSpy.mockImplementation(async () => {});
    listLocalSpy.mockImplementation(async () => []);
    activeLocalSpy.mockImplementation(async () => null);
    runInitSpy.mockImplementation(async () => {});
    await clearIndex();
    useCloudWorkspaces().activeId.value = null;
    signOut = useAccountAuth().signOut;
  });

  it('returns to the local workspace and reloads stores when the UI signs out', async () => {
    await saveIndex({ accounts: [PERSONAL], activeAccountId: 'p1' });
    await saveSessionToken('session-p1', 'p1');
    await useAccountStore().hydrateAccounts();
    useCloudWorkspaces().workspaces.value = [{ id: 'w-cloud', name: 'Cloud' }];
    useCloudWorkspaces().activeId.value = 'w-cloud';
    listLocalSpy.mockResolvedValue([
      { id: 'w-cloud', workspaceType: 'personal', cloudSync: true },
      { id: 'default', workspaceType: 'personal', cloudSync: false },
    ]);
    activeLocalSpy.mockResolvedValue({ id: 'w-cloud', workspaceType: 'personal', cloudSync: true });

    await signOut();

    expect(switchSpy).toHaveBeenCalledWith('default');
    expect(runInitSpy).toHaveBeenCalledTimes(1);
    expect(listAccounts()).toEqual([]);
    expect(useAccountStore().status).toBe('anonymous');
  });
});

describe('fetchProfile', () => {
  let store = null;

  beforeEach(async () => {
    setActivePinia(createPinia());
    localStorage.clear();
    blobs.clear();
    blobGate.match = null;
    blobGate.promise = null;
    blobGate.onEnter = null;
    vi.clearAllMocks();
    await clearIndex();
    store = useAccountStore();
  });

  function deferred() {
    let resolve;
    const promise = new Promise((r) => {
      resolve = r;
    });
    return { promise, resolve };
  }

  it('persists refreshed organizations into the active account record', async () => {
    await saveIndex({ accounts: [PERSONAL], activeAccountId: 'p1' });
    await saveSessionToken('session-p1', 'p1');
    await store.activateAccount('p1');
    const organization = {
      id: 'o1',
      role: 'owner',
      subscription: { plan: 'team' },
      workspaces: [{ id: 'w-new', name: 'New Team' }],
    };
    getAccount.mockResolvedValueOnce({
      profile: { id: 'p1', email: 'me@test.test', kemPublicKey: 'pk' },
      subscription: { plan: 'team' },
      organizations: [organization],
      devices: [],
    });

    await useAccountAuth().refreshProfile();

    expect(store.activeAccount.organizations).toEqual([organization]);
    expect(listAccounts().find((account) => account.id === 'p1').organizations).toEqual([
      organization,
    ]);
    expect(store.activeOrgId).toBe('o1');
  });

  it('keeps a persisted org/workspace selection instead of resetting to the first org', async () => {
    const selected = {
      ...PERSONAL,
      organizations: [
        { id: 'o1', subscription: { plan: 'pro' }, workspaces: [{ id: 'w1' }] },
        { id: 'o2', subscription: { plan: 'team' }, workspaces: [{ id: 'w2' }] },
      ],
      activeOrgId: 'o2',
      activeWorkspaceId: 'w2',
    };
    await saveIndex({ accounts: [selected], activeAccountId: 'p1' });
    await saveSessionToken('session-p1', 'p1');
    await store.activateAccount('p1');
    getAccount.mockResolvedValueOnce({
      profile: { id: 'p1', email: 'me@test.test', kemPublicKey: 'pk' },
      subscription: { plan: 'pro' },
      organizations: selected.organizations,
      devices: [],
    });

    await useAccountAuth().refreshProfile();

    expect(store.activeOrgId).toBe('o2');
    expect(store.activeWorkspaceId).toBe('w2');
    expect(store.plan).toBe('team');
    const record = listAccounts().find((account) => account.id === 'p1');
    expect(record.activeOrgId).toBe('o2');
    expect(record.activeWorkspaceId).toBe('w2');
  });

  it('derives and persists the owning org when only an org workspace is selected', async () => {
    const selected = {
      ...PERSONAL,
      organizations: [
        { id: 'o1', subscription: { plan: 'pro' }, workspaces: [{ id: 'w1' }] },
        { id: 'o2', subscription: { plan: 'team' }, workspaces: [{ id: 'w2' }] },
      ],
      activeOrgId: null,
      activeWorkspaceId: 'w2',
    };
    await saveIndex({ accounts: [selected], activeAccountId: 'p1' });
    await saveSessionToken('session-p1', 'p1');
    await store.activateAccount('p1');
    expect(store.plan).toBe('team');
    getAccount.mockResolvedValueOnce({
      profile: { id: 'p1', email: 'me@test.test', kemPublicKey: 'pk' },
      subscription: { plan: 'pro' },
      organizations: selected.organizations,
      devices: [],
    });

    await useAccountAuth().refreshProfile();

    expect(store.activeOrgId).toBe('o2');
    expect(store.activeWorkspaceId).toBe('w2');
    expect(store.plan).toBe('team');
    const record = listAccounts().find((account) => account.id === 'p1');
    expect(record.activeOrgId).toBe('o2');
    expect(record.activeWorkspaceId).toBe('w2');
  });

  it('clears a stale org selection when the active workspace is a workspace-only org membership', async () => {
    const selected = {
      ...PERSONAL,
      organizations: [
        { id: 'o1', subscription: { plan: 'pro' }, workspaces: [{ id: 'w1' }] },
      ],
      workspaces: [
        { id: 'w1', role: 'owner', orgId: 'o1' },
        { id: 'w2', role: 'editor', orgId: 'org-hidden' },
      ],
      activeOrgId: 'o1',
      activeWorkspaceId: 'w2',
    };
    await saveIndex({ accounts: [selected], activeAccountId: 'p1' });
    await saveSessionToken('session-p1', 'p1');
    await store.activateAccount('p1');
    // Simulate a legacy record that still has the old org selection live.
    store.activeOrgId = 'o1';
    getAccount.mockResolvedValueOnce({
      profile: { id: 'p1', email: 'me@test.test', kemPublicKey: 'pk' },
      subscription: { plan: 'pro' },
      organizations: selected.organizations,
      devices: [],
    });

    await useAccountAuth().refreshProfile();

    expect(store.activeOrgId).toBeNull();
    expect(store.activeOrg).toBeNull();
    expect(store.activeWorkspaceId).toBe('w2');
    const record = listAccounts().find((account) => account.id === 'p1');
    expect(record.activeOrgId).toBeNull();
    expect(record.activeWorkspaceId).toBe('w2');
  });

  it('clears a stale org selection when /account reports no organisation memberships', async () => {
    const selected = {
      ...PERSONAL,
      organizations: [{ id: 'o1', subscription: { plan: 'team' }, workspaces: [] }],
      activeOrgId: 'o1',
    };
    await saveIndex({ accounts: [selected], activeAccountId: 'p1' });
    await saveSessionToken('session-p1', 'p1');
    await store.activateAccount('p1');
    getAccount.mockResolvedValueOnce({
      profile: { id: 'p1', email: 'me@test.test', kemPublicKey: 'pk' },
      subscription: { plan: 'free' },
      organizations: [],
      devices: [],
    });

    await useAccountAuth().refreshProfile();

    expect(store.activeOrgId).toBeNull();
    const record = listAccounts().find((account) => account.id === 'p1');
    expect(record.activeOrgId).toBeNull();
    expect(record.organizations).toEqual([]);
  });

  it('does not apply a stale profile response after the active account switches during profile caching', async () => {
    const team = { ...TEAM, profile: { id: 't1', email: 'team@test.test' } };
    await saveIndex({ accounts: [PERSONAL, team], activeAccountId: 'p1' });
    await saveSessionToken('session-p1', 'p1');
    await saveSessionToken('session-t1', 't1');
    await store.activateAccount('p1');
    const oldOrganization = {
      id: 'o-old',
      subscription: { plan: 'team' },
      workspaces: [{ id: 'w-old' }],
    };
    getAccount.mockResolvedValueOnce({
      profile: { id: 'p1', email: 'me@test.test' },
      subscription: { plan: 'team' },
      organizations: [oldOrganization],
      devices: [{ id: 'd-old' }],
    });

    const gate = deferred();
    let entered;
    const atGate = new Promise((resolve) => {
      entered = resolve;
    });
    blobGate.match = (key) => String(key).startsWith('accountProfile:');
    blobGate.promise = gate.promise;
    blobGate.onEnter = entered;

    const pending = useAccountAuth().refreshProfile();
    await atGate;
    await store.activateAccount('t1');
    expect(store.profile?.id).toBe('t1');

    gate.resolve();
    await pending;

    expect(store.activeAccountId).toBe('t1');
    expect(store.profile).toEqual({ id: 't1', email: 'team@test.test' });
    expect(store.activeOrgId).toBeNull();
    expect(store.activeWorkspaceId).toBe('w-team');
    expect(listAccounts().find((account) => account.id === 'p1').organizations).toBeUndefined();
  });

  it('does not apply a stale profile response after the active account switches while its organizations persist', async () => {
    const team = {
      ...TEAM,
      profile: { id: 't1', email: 'team@test.test' },
      organizations: [{ id: 'o-team', workspaces: [{ id: 'w-team-2' }] }],
      activeOrgId: 'o-team',
      activeWorkspaceId: 'w-team-2',
    };
    await saveIndex({ accounts: [PERSONAL, team], activeAccountId: 'p1' });
    await saveSessionToken('session-p1', 'p1');
    await saveSessionToken('session-t1', 't1');
    await store.activateAccount('p1');
    getAccount.mockResolvedValueOnce({
      profile: { id: 'p1', email: 'me@test.test' },
      subscription: { plan: 'team' },
      organizations: [{ id: 'o-old', workspaces: [{ id: 'w-old' }] }],
      devices: [],
    });

    const gate = deferred();
    let entered;
    const atGate = new Promise((resolve) => {
      entered = resolve;
    });
    blobGate.match = (key) => key === 'accountsIndex';
    blobGate.promise = gate.promise;
    blobGate.onEnter = entered;

    const pending = useAccountAuth().refreshProfile();
    await atGate;
    await store.activateAccount('t1');
    expect(store.activeAccountId).toBe('t1');

    gate.resolve();
    await pending;

    expect(store.activeAccountId).toBe('t1');
    expect(store.activeOrgId).toBe('o-team');
    expect(store.activeWorkspaceId).toBe('w-team-2');
    expect(store.subscription).toBeNull();
  });
});

describe('signOutAccount', () => {
  let signOutAccount = null;

  beforeEach(async () => {
    setActivePinia(createPinia());
    localStorage.clear();
    blobs.clear();
    vi.clearAllMocks();
    teardownSpy.mockImplementation(async () => {});
    switchSpy.mockImplementation(async () => {});
    detachSpy.mockImplementation(async () => {});
    listLocalSpy.mockImplementation(async () => []);
    activeLocalSpy.mockImplementation(async () => null);
    runInitSpy.mockImplementation(async () => {});
    await clearIndex();
    useCloudWorkspaces().activeId.value = null;
    signOutAccount = useAccountAuth().signOutAccount;
  });

  it('leaves no readable credential behind and moves to the remaining account', async () => {
    await saveIndex({ accounts: [PERSONAL, TEAM], activeAccountId: 't1' });
    await saveSessionToken('session-t1', 't1');
    await saveRefreshToken('refresh-t1', 't1');
    await saveSessionToken('session-p1', 'p1');

    const result = await signOutAccount('t1');

    expect(await loadSessionToken('t1')).toBeNull();
    expect(await loadRefreshToken('t1')).toBeNull();
    expect(listAccounts().map((a) => a.id)).not.toContain('t1');
    expect(getActiveAccountId()).toBe('p1');
    // The remaining account is re-initialised in place, on its own workspace.
    expect(result.switched).toBe(true);
    expect(switchSpy).toHaveBeenCalledWith('w-personal');
  });

  it('detaches the account workspace in place when it is the only one there is', async () => {
    // The account adopted this device's workspace, so there is no local twin to
    // return to: the workspace the user was reading *is* the cloud one. It stays
    // put, readable, and simply stops syncing.
    await saveIndex({ accounts: [PERSONAL], activeAccountId: 'p1' });
    await saveSessionToken('session-p1', 'p1');
    useCloudWorkspaces().workspaces.value = [{ id: 'w-cloud', name: 'Cloud' }];
    useCloudWorkspaces().activeId.value = 'w-cloud';
    listLocalSpy.mockResolvedValue([{ id: 'w-cloud', workspaceType: 'personal', cloudSync: true }]);
    activeLocalSpy.mockResolvedValue({ id: 'w-cloud', workspaceType: 'personal', cloudSync: true });

    const result = await signOutAccount('p1');

    expect(result).toEqual({ switched: false, reason: 'no-accounts' });
    expect(detachSpy).toHaveBeenCalledWith('w-cloud');
    expect(switchSpy).not.toHaveBeenCalled();
    expect(runInitSpy).toHaveBeenCalledTimes(1);
    expect(useCloudWorkspaces().workspaces.value).toEqual([]);
    expect(useCloudWorkspaces().activeId.value).toBeNull();
  });

  it('gates settings through the sign-out workspace fallback and reloads after', async () => {
    await saveIndex({ accounts: [PERSONAL], activeAccountId: 'p1' });
    await saveSessionToken('session-p1', 'p1');
    useCloudWorkspaces().workspaces.value = [{ id: 'w-cloud', name: 'Cloud' }];
    useCloudWorkspaces().activeId.value = 'w-cloud';
    listLocalSpy.mockResolvedValue([
      { id: 'w-cloud', workspaceType: 'personal', cloudSync: true },
      { id: 'default', workspaceType: 'personal', cloudSync: false },
    ]);
    activeLocalSpy.mockResolvedValue({ id: 'w-cloud', workspaceType: 'personal', cloudSync: true });

    const { useSettingsStore } = await import('@/store/settings');
    const settings = useSettingsStore();
    const calls = [];
    vi.spyOn(settings, 'beginWorkspaceChange').mockImplementation(async () => {
      calls.push('begin');
    });
    vi.spyOn(settings, 'endWorkspaceChange').mockImplementation(async () => {
      calls.push('end');
    });
    switchSpy.mockImplementation(async () => {
      calls.push('switch');
    });
    runInitSpy.mockImplementation(async () => {
      calls.push('init');
    });

    await signOutAccount('p1');

    expect(calls).toEqual(['begin', 'switch', 'init', 'end']);
  });

  it('returns to the local workspace when a copy left the real notes behind', async () => {
    // C-74: a copy into the account left a local workspace holding everything
    // while the account workspace held a subset, in its own folders. Signing out
    // must land on the local one, not on that mirror.
    await saveIndex({ accounts: [PERSONAL], activeAccountId: 'p1' });
    await saveSessionToken('session-p1', 'p1');
    useCloudWorkspaces().workspaces.value = [{ id: 'w-cloud', name: 'Cloud' }];
    useCloudWorkspaces().activeId.value = 'w-cloud';
    listLocalSpy.mockResolvedValue([
      { id: 'w-cloud', workspaceType: 'personal', cloudSync: true },
      { id: 'default', workspaceType: 'personal', cloudSync: false },
    ]);
    activeLocalSpy.mockResolvedValue({ id: 'w-cloud', workspaceType: 'personal', cloudSync: true });

    const result = await signOutAccount('p1');

    expect(result).toEqual({ switched: false, reason: 'no-accounts' });
    expect(switchSpy).toHaveBeenCalledWith('default');
    expect(detachSpy).not.toHaveBeenCalled();
    // The reset store must be projected from the workspace the native switch selected.
    expect(runInitSpy).toHaveBeenCalledTimes(1);
  });

  it('refreshes the stores when native already landed on the local workspace', async () => {
    await saveIndex({ accounts: [PERSONAL], activeAccountId: 'p1' });
    await saveSessionToken('session-p1', 'p1');
    useCloudWorkspaces().workspaces.value = [{ id: 'w-cloud', name: 'Cloud' }];
    useCloudWorkspaces().activeId.value = 'w-cloud';
    const local = { id: 'default', workspaceType: 'personal', cloudSync: false };
    listLocalSpy.mockResolvedValue([local]);
    activeLocalSpy.mockResolvedValue(local);

    const result = await signOutAccount('p1');

    expect(result).toEqual({ switched: false, reason: 'no-accounts' });
    expect(switchSpy).not.toHaveBeenCalled();
    expect(runInitSpy).toHaveBeenCalledTimes(1);
  });

  it('leaves the active account alone when an inactive one signs out', async () => {
    await saveIndex({ accounts: [PERSONAL, TEAM], activeAccountId: 'p1' });
    await saveSessionToken('session-t1', 't1');
    await saveSessionToken('session-p1', 'p1');

    const result = await signOutAccount('t1');

    expect(result.switched).toBe(false);
    expect(getActiveAccountId()).toBe('p1');
    expect(await loadSessionToken('p1')).toBe('session-p1');
    expect(await loadSessionToken('t1')).toBeNull();
    expect(switchSpy).not.toHaveBeenCalled();
  });
});
