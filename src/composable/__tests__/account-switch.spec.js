import { describe, it, expect, vi, beforeEach } from 'vitest';
import { setActivePinia, createPinia } from 'pinia';

// Stateful blob mock: identity + credentials only reach storage through it.
const { blobs, nativeActive, teardownSpy, switchSpy, runInitSpy, fetchWsSpy, clearImagesSpy } = vi.hoisted(() => ({
  clearImagesSpy: vi.fn(),
  blobs: new Map(),
  // Rust keeps the active workspace itself; the mock models it following a
  // successful switch, because that is what makes the two agree in the app.
  nativeActive: { id: null },
  teardownSpy: vi.fn(async () => {}),
  switchSpy: vi.fn(async (id) => {
    nativeActive.id = id;
  }),
  runInitSpy: vi.fn(async () => {}),
  fetchWsSpy: vi.fn(async () => {}),
}));

vi.mock('@/lib/native/security', () => ({
  isEncryptionAvailable: vi.fn(async () => true),
  encryptString: vi.fn(async (s) => `cipher:${s}`),
  decryptString: vi.fn(async (s) => String(s).replace(/^cipher:/, '')),
  storeSecureBlob: vi.fn(async (k, v) => {
    blobs.set(k, v);
  }),
  fetchSecureBlob: vi.fn(async (k) => blobs.get(k) ?? null),
  clearSecureBlob: vi.fn(async (k) => {
    blobs.delete(k);
  }),
}));

// Only the live teardown is replaced: the rest of the composable (module state,
// activeId, the resets) stays real so this test exercises them.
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
  listLocalWorkspaces: vi.fn(async () => []),
  getActiveLocalWorkspace: vi.fn(async () => ({ id: nativeActive.id })),
}));

vi.mock('@/composable/useAppShell', () => ({
  runWorkspaceInit: runInitSpy,
}));
vi.mock('@/lib/api/images', () => ({
  clearImageObjectUrlCache: clearImagesSpy,
}));

vi.mock('@/utils/crypto/identity', () => ({
  loadOrCreateIdentity: vi.fn(async () => ({ publicKeyHex: 'pk', privateKeyHex: 'sk' })),
  publishIdentity: vi.fn(async () => ({ ok: true })),
}));

vi.mock('@/utils/sync/shared-keys', () => ({
  clearSharedSyncKeys: vi.fn(async () => {}),
}));

import { useAccountAuth } from '@/composable/useAccountAuth';
import { useAccountStore } from '@/store/account';
import { useCloudWorkspaces, findWorkspaceAccount } from '@/composable/useCloudWorkspaces';
import { clearIndex, getActiveAccountId, listAccounts, saveIndex } from '@/lib/accounts-index';
import { policyState, resetPolicyStore } from '@/store/policy';
import { getPolicyCacheSize, writePolicyCache } from '@/lib/policy-cache';

let switchAccount = null;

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

async function seed(accounts = [PERSONAL, TEAM], activeAccountId = 'p1') {
  await saveIndex({ accounts, activeAccountId });
}

beforeEach(async () => {
  setActivePinia(createPinia());
  resetPolicyStore();
  localStorage.clear();
  blobs.clear();
  nativeActive.id = null;
  vi.clearAllMocks();
  clearImagesSpy.mockClear();
  switchSpy.mockImplementation(async (id) => {
    nativeActive.id = id;
  });
  runInitSpy.mockImplementation(async () => {});
  fetchWsSpy.mockImplementation(async () => {});
  await clearIndex();
  useCloudWorkspaces().activeId.value = null;
  useCloudWorkspaces().workspaces.value = [];
  switchAccount = useAccountAuth().switchAccount;
  window.location.hash = '';
});

describe('switching account in place', () => {
  it('tears down, swaps, re-inits once and never reloads', async () => {
    await seed();
    const reload = vi.spyOn(window.location, 'reload').mockImplementation(() => {});

    await switchAccount({ accountId: 't1', workspaceId: 'w-team' });

    expect(reload).not.toHaveBeenCalled();
    expect(teardownSpy).toHaveBeenCalledTimes(1);
    expect(switchSpy).toHaveBeenCalledWith('w-team');
    expect(runInitSpy).toHaveBeenCalledTimes(1);
    expect(getActiveAccountId()).toBe('t1');
    expect(useCloudWorkspaces().activeId.value).toBe('w-team');
    expect(clearImagesSpy).toHaveBeenCalled();
  });

  it('flushes the leaving account before its pools are swapped', async () => {
    await seed();
    let accountAtSwap = null;
    switchSpy.mockImplementation(async () => {
      accountAtSwap = getActiveAccountId();
    });

    await switchAccount({ accountId: 't1', workspaceId: 'w-team' });

    // Still the leaving account: nothing the old account had pending can be
    // written under the arriving account's token.
    expect(accountAtSwap).toBe('p1');
    expect(teardownSpy.mock.invocationCallOrder[0]).toBeLessThan(
      switchSpy.mock.invocationCallOrder[0],
    );
  });

  it('switching to the same account and workspace is a no-op', async () => {
    await seed();
    await switchAccount({ accountId: 't1', workspaceId: 'w-team' });
    await switchAccount({ accountId: 't1', workspaceId: 'w-team' });

    expect(teardownSpy).toHaveBeenCalledTimes(1);
    expect(switchSpy).toHaveBeenCalledTimes(1);
    expect(runInitSpy).toHaveBeenCalledTimes(1);
  });

  it('switches when the store already shows the workspace but Rust never followed', async () => {
    await seed([PERSONAL, TEAM], 't1');
    const { useWorkspaceStore } = await import('@/store/workspace');
    useWorkspaceStore().activeId = 'w-team';
    nativeActive.id = 'w-personal';

    await switchAccount({ accountId: 't1', workspaceId: 'w-team' });

    expect(switchSpy).toHaveBeenCalledWith('w-team');
  });

  it('a second switch during the first cannot interleave', async () => {
    await seed();
    const first = switchAccount({ accountId: 't1', workspaceId: 'w-team' });
    const second = switchAccount({ accountId: 'p1', workspaceId: 'w-personal' });
    await Promise.all([first, second]);

    expect(switchSpy).toHaveBeenCalledTimes(1);
    expect(runInitSpy).toHaveBeenCalledTimes(1);
  });

  it('flushes and gates settings before the native switch, and reloads only after init', async () => {
    await seed();
    const { useSettingsStore } = await import('@/store/settings');
    const settings = useSettingsStore();
    const calls = [];
    const realBegin = settings.beginWorkspaceChange.bind(settings);
    const realEnd = settings.endWorkspaceChange.bind(settings);
    vi.spyOn(settings, 'beginWorkspaceChange').mockImplementation(async () => {
      calls.push('begin');
      await realBegin();
    });
    vi.spyOn(settings, 'endWorkspaceChange').mockImplementation(async () => {
      calls.push('end');
      await realEnd();
    });
    switchSpy.mockImplementation(async (id) => {
      calls.push('native-switch');
      nativeActive.id = id;
    });
    runInitSpy.mockImplementation(async () => {
      calls.push('init');
    });

    await switchAccount({ accountId: 't1', workspaceId: 'w-team' });

    expect(calls).toEqual(['begin', 'native-switch', 'init', 'end']);
    // Writes are rejected while the native switch and init are still running.
    let releaseInit;
    runInitSpy.mockImplementation(() => {
      calls.push('init');
      return new Promise((resolve) => { releaseInit = resolve; });
    });
    calls.length = 0;
    const pending = switchAccount({ accountId: 'p1', workspaceId: 'w-personal' });
    await vi.waitFor(() => expect(calls).toContain('init'));
    await expect(settings.set('theme', 'dark')).rejects.toThrow(/workspace/i);
    releaseInit();
    await pending;
    expect(calls).toEqual(['begin', 'native-switch', 'init', 'end']);
  });

  it('reloads the actual native workspace and reopens settings after a failed switch', async () => {
    await seed();
    const { useSettingsStore } = await import('@/store/settings');
    const settings = useSettingsStore();
    const endSpy = vi.spyOn(settings, 'endWorkspaceChange');
    switchSpy.mockRejectedValueOnce(new Error('workspace_switch failed'));

    const failed = await switchAccount({ accountId: 't1', workspaceId: 'w-team' });

    expect(failed).toEqual({ switched: false, reason: 'workspace-switch-failed' });
    expect(endSpy).toHaveBeenCalledTimes(1);
    expect(runInitSpy).toHaveBeenCalledTimes(1);
    await expect(settings.set('theme', 'dark')).resolves.toBeUndefined();
  });

  it('persists the chosen workspace and its owning org across reactivation', async () => {
    const team = {
      ...TEAM,
      organizations: [
        { id: 'o1', subscription: { plan: 'pro' }, workspaces: [{ id: 'w-one' }] },
        { id: 'o2', subscription: { plan: 'team' }, workspaces: [{ id: 'w-team' }] },
      ],
      activeOrgId: 'o1',
      activeWorkspaceId: 'w-one',
    };
    await seed([PERSONAL, team], 'p1');

    await switchAccount({ accountId: 't1', workspaceId: 'w-team' });

    let record = listAccounts().find((account) => account.id === 't1');
    expect(record.activeOrgId).toBe('o2');
    expect(record.activeWorkspaceId).toBe('w-team');
    expect(useAccountStore().plan).toBe('team');

    await switchAccount({ accountId: 'p1', workspaceId: 'w-personal' });
    await useAccountStore().activateAccount('t1');

    record = listAccounts().find((account) => account.id === 't1');
    expect(record.activeOrgId).toBe('o2');
    expect(record.activeWorkspaceId).toBe('w-team');
    expect(useAccountStore().activeWorkspaceId).toBe('w-team');
    expect(useAccountStore().plan).toBe('team');
  });

  it('persists workspace metadata for a workspace-only org member without selecting an org', async () => {
    const workspaceOnly = {
      id: 't1',
      email: 'member@test.test',
      subscription: { plan: 'free' },
      organizations: [],
      workspaces: [],
      activeWorkspaceId: null,
    };
    await seed([PERSONAL, workspaceOnly], 'p1');
    fetchWsSpy.mockImplementation(async () => {
      const cloud = useCloudWorkspaces();
      cloud.workspaces.value = [
        { id: 'w-org', name: 'Acme Notes', role: 'editor', orgId: 'org-hidden' },
      ];
      cloud.activeId.value = 'w-org';
    });

    const result = await switchAccount({ accountId: 't1' });
    expect(result.switched).toBe(true);

    const record = listAccounts().find((account) => account.id === 't1');
    expect(record.activeWorkspaceId).toBe('w-org');
    expect(record.activeOrgId).toBeNull();
    expect(record.workspaces).toEqual([
      expect.objectContaining({ id: 'w-org', role: 'editor', orgId: 'org-hidden' }),
    ]);
    const store = useAccountStore();
    expect(store.activeOrg).toBeNull();
    expect(store.activeOrgId).toBeNull();
    store.setPlanLimits({ plan: 'team', historyDays: null, quotaBytes: 1024 });
    expect(store.plan).toBe('team');
    expect(store.isPaidPlan).toBe(true);
  });

  it('drops the leaving workspace lists so the next account cannot paint them', async () => {
    await seed();
    useCloudWorkspaces().workspaces.value = [{ id: 'stale', name: 'Previous account' }];

    await switchAccount({ accountId: 't1', workspaceId: 'w-team' });

    expect(useCloudWorkspaces().workspaces.value).toEqual([]);
  });

  it('a failed pool swap keeps the current account and still switches later', async () => {
    await seed();
    switchSpy.mockRejectedValueOnce(new Error('workspace_switch failed'));

    const failed = await switchAccount({ accountId: 't1', workspaceId: 'w-team' });

    expect(failed.switched).toBe(false);
    expect(getActiveAccountId()).toBe('p1');

    const ok = await switchAccount({ accountId: 't1', workspaceId: 'w-team' });
    expect(ok.switched).toBe(true);
    expect(getActiveAccountId()).toBe('t1');
  });

  it('an account with no workspace of its own asks for its list first', async () => {
    await seed([PERSONAL, { id: 't1', email: 'team@test.test', workspaces: [] }], 'p1');
    fetchWsSpy.mockImplementation(async () => {
      const cloud = useCloudWorkspaces();
      cloud.workspaces.value = [{ id: 'w-fetched', name: 'Untitled Workspace' }];
      cloud.activeId.value = 'w-fetched';
    });

    await switchAccount({ accountId: 't1' });

    expect(switchSpy).toHaveBeenCalledWith('w-fetched');
    expect(useAccountStore().activeWorkspaceId).toBe('w-fetched');
  });

  it('falls back to the local default when the account has no workspace at all', async () => {
    await seed([PERSONAL, { id: 't1', email: 'team@test.test', workspaces: [] }], 'p1');

    await switchAccount({ accountId: 't1' });

    expect(switchSpy).toHaveBeenCalledWith('default');
  });

  it('leaves a note route for home so the arriving workspace is what shows', async () => {
    await seed();
    window.location.hash = '#/note/p9a0JhsEihdqx5OtIfb4G';

    await switchAccount({ accountId: 't1', workspaceId: 'w-team' });

    expect(window.location.hash).toBe('#/');
  });

  it('clears cached managed policy when switching accounts', async () => {
    await seed();
    policyState.accountId = 'p1';
    policyState.effective = {
      'security.allowExport': { value: false, locked: true, source: 'organization' },
    };
    writePolicyCache('p1-org', { policy: { 'security.allowExport': false } });
    expect(getPolicyCacheSize()).toBe(1);

    await switchAccount({ accountId: 't1', workspaceId: 'w-team' });

    expect(policyState.accountId).toBeNull();
    expect(policyState.effective).toEqual({});
    expect(getPolicyCacheSize()).toBe(0);
  });

  it('leaves every other route alone', async () => {
    await seed();
    window.location.hash = '#/settings/appearance';

    await switchAccount({ accountId: 't1', workspaceId: 'w-team' });

    expect(window.location.hash).toBe('#/settings/appearance');
  });
});

describe('findWorkspaceAccount', () => {
  it('names the owning account, and the active one for an unknown workspace', async () => {
    await seed();

    expect(findWorkspaceAccount('w-team')).toBe('t1');
    expect(findWorkspaceAccount('shared-note-workspace')).toBe('p1');
  });
});

describe('account store after a switch', () => {
  it('carries the arriving account credentials', async () => {
    await seed();
    const store = useAccountStore();
    store.token = 'personal-token';
    store.status = 'authenticated';

    await switchAccount({ accountId: 't1', workspaceId: 'w-team' });

    expect(store.activeAccountId).toBe('t1');
    expect(store.activeWorkspaceId).toBe('w-team');
    expect(store.token).toBe(null);
    expect(store.status).toBe('anonymous');
  });

  it('clears cached profile image URLs when switching accounts, not on a same-account workspace switch', async () => {
    await seed();
    await switchAccount({ accountId: 't1', workspaceId: 'w-team' });
    expect(clearImagesSpy).toHaveBeenCalledTimes(1);
    clearImagesSpy.mockClear();
    await switchAccount({ accountId: 't1', workspaceId: 'w-team-2' });
    expect(clearImagesSpy).not.toHaveBeenCalled();
  });
});
