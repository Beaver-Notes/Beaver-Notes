import { describe, expect, it, vi, beforeEach } from 'vitest';
import { setActivePinia, createPinia } from 'pinia';

const apiGetWorkspaces = vi.fn();
const apiDeleteWorkspace = vi.fn();
const apiGetWorkspacePublicKeys = vi.fn();
const forgetCachedWorkspaceKey = vi.fn();
const normalizeWorkspaceList = vi.fn((raw) => raw);

vi.mock('@/lib/api/workspaces', () => ({
  getWorkspaces: (...args) => apiGetWorkspaces(...args),
  createWorkspace: vi.fn(),
  deleteWorkspace: (...args) => apiDeleteWorkspace(...args),
  addMember: vi.fn(),
  removeMember: vi.fn(),
  joinWorkspace: vi.fn(),
  // The fetch backfills the passphrase-recoverable key copy; these tests run
  // with no cached key, so it never publishes here.
  publishWorkspaceVaultKeys: vi.fn(async () => null),
  getCachedWorkspaceKey: vi.fn(() => null),
  getCachedWorkspacePreviousKeys: () => [],
  requestWorkspaceKey: vi.fn(async () => ({ requested: true })),
  listWorkspaceKeyRequests: vi.fn(async () => []),
  // Reconciliation probes the workspace's key route to tell a list miss from a
  // removal the server confirms.
  getWorkspacePublicKeys: (...args) => apiGetWorkspacePublicKeys(...args),
  forgetCachedWorkspaceKey: (...args) => forgetCachedWorkspaceKey(...args),
}));

vi.mock('@/lib/api/types', () => ({
  normalizeWorkspaceList: (...args) => normalizeWorkspaceList(...args),
}));

vi.mock('@/store/account', () => ({
  useAccountStore: () => ({
    isAuthenticated: true,
    serverUrl: 'https://api.test',
    isPaidPlan: true,
    activeAccount: { organizations: [{ id: 'org-personal' }] },
    activeOrgId: 'org-personal',
  }),
}));

const native = vi.hoisted(() => ({
  listLocalWorkspaces: vi.fn(),
  getActiveLocalWorkspace: vi.fn(),
  switchLocalWorkspace: vi.fn(),
  deleteLocalWorkspace: vi.fn(),
  registerLocalWorkspace: vi.fn(),
  detachLocalWorkspace: vi.fn(),
  archiveLocalWorkspace: vi.fn(),
}));

vi.mock('@/lib/native/workspaces', () => native);

import { useCloudWorkspaces } from '../useCloudWorkspaces.js';

describe('register + reconcile cloud workspaces', () => {
  beforeEach(() => {
    setActivePinia(createPinia());
    vi.clearAllMocks();
    apiGetWorkspaces.mockResolvedValue([]);
    apiDeleteWorkspace.mockResolvedValue({});
    normalizeWorkspaceList.mockImplementation((raw) => raw);
    native.listLocalWorkspaces.mockResolvedValue([]);
    native.getActiveLocalWorkspace.mockResolvedValue({ id: 'default' });
    native.registerLocalWorkspace.mockResolvedValue({});
    native.switchLocalWorkspace.mockResolvedValue({});
    native.deleteLocalWorkspace.mockResolvedValue({});
    native.detachLocalWorkspace.mockResolvedValue({});
    native.archiveLocalWorkspace.mockResolvedValue({});
    // A successful probe means the account is still a member.
    apiGetWorkspacePublicKeys.mockResolvedValue([]);
  });

  it('forgets the key and retires the copy when the server confirms a removal', async () => {
    // An admin removed this account from the workspace (or its organisation).
    // The server already deleted the key envelopes; a client that kept its own
    // cached key would leave those notes readable on a device that lost access.
    apiGetWorkspacePublicKeys.mockRejectedValue(
      Object.assign(new Error('Not a member of this workspace.'), { status: 403 }),
    );
    apiGetWorkspaces.mockResolvedValue([]);
    native.listLocalWorkspaces.mockResolvedValue([
      { id: 'default', workspaceType: 'personal', cloudSync: false },
      { id: 'shared-1', workspaceType: 'shared', cloudSync: true },
    ]);

    const cloud = useCloudWorkspaces();
    await cloud.fetchWorkspaces();
    await vi.waitFor(() => expect(forgetCachedWorkspaceKey).toHaveBeenCalledWith('shared-1'));
    await vi.waitFor(() =>
      expect(native.archiveLocalWorkspace).toHaveBeenCalledWith('shared-1'),
    );

    expect(native.detachLocalWorkspace).toHaveBeenCalledWith('shared-1');
  });

  it('forgets the key and retires an org workspace when single-org membership disappears', async () => {
    // With one org, the old organizations[0] fallback registered this org
    // workspace as "personal" even though its orgId is set. Revocation must
    // still forget the cached key and retire the local mirror.
    apiGetWorkspacePublicKeys.mockRejectedValue(
      Object.assign(new Error('Not a member of this workspace.'), { status: 403 }),
    );
    apiGetWorkspaces.mockResolvedValue([]);
    native.listLocalWorkspaces.mockResolvedValue([
      { id: 'default', workspaceType: 'personal', cloudSync: false },
      { id: 'school-ws', workspaceType: 'personal', orgId: 'org-personal', cloudSync: true },
    ]);

    const cloud = useCloudWorkspaces();
    await cloud.fetchWorkspaces();
    await vi.waitFor(() => expect(forgetCachedWorkspaceKey).toHaveBeenCalledWith('school-ws'));
    await vi.waitFor(() =>
      expect(native.archiveLocalWorkspace).toHaveBeenCalledWith('school-ws'),
    );

    expect(native.detachLocalWorkspace).toHaveBeenCalledWith('school-ws');
  });

  it('registers an org workspace as shared when it is the account only org', async () => {
    apiGetWorkspaces.mockResolvedValue([
      { id: 'school-ws', name: 'School', orgId: 'org-personal', ownerId: 'u1' },
      { id: 'personal-cloud', name: 'Mine', orgId: null, ownerId: 'u1' },
    ]);

    const cloud = useCloudWorkspaces();
    await cloud.fetchWorkspaces();

    expect(native.registerLocalWorkspace).toHaveBeenCalledWith(
      expect.objectContaining({ id: 'school-ws', orgId: 'org-personal', workspaceType: 'shared' }),
    );
    expect(native.registerLocalWorkspace).toHaveBeenCalledWith(
      expect.objectContaining({ id: 'personal-cloud', orgId: null, workspaceType: 'personal' }),
    );
  });

  it('leaves the org-less personal workspace intact when the backend list omits it', async () => {
    apiGetWorkspaces.mockResolvedValue([]);
    native.listLocalWorkspaces.mockResolvedValue([
      { id: 'default', workspaceType: 'personal', cloudSync: false },
      { id: 'personal-cloud', workspaceType: 'personal', cloudSync: true },
    ]);

    const cloud = useCloudWorkspaces();
    await cloud.fetchWorkspaces();
    await vi.waitFor(() => expect(native.listLocalWorkspaces).toHaveBeenCalled());
    await new Promise((resolve) => setTimeout(resolve, 0));

    expect(native.detachLocalWorkspace).not.toHaveBeenCalled();
    expect(forgetCachedWorkspaceKey).not.toHaveBeenCalled();
    expect(native.archiveLocalWorkspace).not.toHaveBeenCalled();
  });

  it('keeps the key when the probe cannot answer, so a blip is not a revocation', async () => {
    apiGetWorkspacePublicKeys.mockRejectedValue(new Error('getaddrinfo ENOTFOUND'));
    apiGetWorkspaces.mockResolvedValue([]);
    native.listLocalWorkspaces.mockResolvedValue([
      { id: 'default', workspaceType: 'personal', cloudSync: false },
      { id: 'shared-1', workspaceType: 'shared', cloudSync: true },
    ]);

    const cloud = useCloudWorkspaces();
    await cloud.fetchWorkspaces();
    await vi.waitFor(() => expect(native.detachLocalWorkspace).toHaveBeenCalledWith('shared-1'));

    expect(forgetCachedWorkspaceKey).not.toHaveBeenCalled();
    expect(native.archiveLocalWorkspace).not.toHaveBeenCalled();
  });

  
  it('never deletes local data when a shared workspace is missing from one successful list', async () => {
    apiGetWorkspaces.mockResolvedValue([
      { id: 'personal-cloud', name: 'Mine', orgId: 'org-personal', ownerId: 'u1' },
    ]);
    native.listLocalWorkspaces.mockResolvedValue([
      { id: 'default', workspaceType: 'personal', cloudSync: false },
      { id: 'shared-1', workspaceType: 'shared', cloudSync: true },
      { id: 'personal-cloud', workspaceType: 'personal', cloudSync: true },
    ]);

    const cloud = useCloudWorkspaces();
    await cloud.fetchWorkspaces();
    await vi.waitFor(() => expect(native.detachLocalWorkspace).toHaveBeenCalledWith('shared-1'));

    expect(native.deleteLocalWorkspace).not.toHaveBeenCalled();
    expect(native.detachLocalWorkspace).not.toHaveBeenCalledWith('default');
    expect(native.detachLocalWorkspace).not.toHaveBeenCalledWith('personal-cloud');
  });

  it('converges: an already-detached workspace is never reprocessed or deleted', async () => {
    const local = [
      { id: 'default', workspaceType: 'personal', cloudSync: false },
      { id: 'shared-1', workspaceType: 'shared', cloudSync: true },
    ];
    apiGetWorkspaces.mockResolvedValue([]);
    native.listLocalWorkspaces.mockImplementation(async () => local.map((w) => ({ ...w })));
    native.detachLocalWorkspace.mockImplementation(async (id) => {
      const ws = local.find((w) => w.id === id);
      if (ws) ws.cloudSync = false;
    });

    const cloud = useCloudWorkspaces();
    await cloud.fetchWorkspaces();
    await vi.waitFor(() => expect(native.detachLocalWorkspace).toHaveBeenCalledTimes(1));

    await cloud.fetchWorkspaces();
    await new Promise((resolve) => setTimeout(resolve, 0));

    expect(native.detachLocalWorkspace).toHaveBeenCalledTimes(1);
    expect(native.deleteLocalWorkspace).not.toHaveBeenCalled();
  });

  it('removes the local mirror on an intentional user-initiated deletion', async () => {
    native.listLocalWorkspaces.mockResolvedValue([
      { id: 'default', workspaceType: 'personal', cloudSync: false },
      { id: 'shared-1', workspaceType: 'shared', cloudSync: true },
    ]);
    native.getActiveLocalWorkspace.mockResolvedValue({ id: 'default' });

    const cloud = useCloudWorkspaces();
    await cloud.deleteWorkspace('shared-1');

    expect(apiDeleteWorkspace).toHaveBeenCalledWith('shared-1', expect.anything());
    expect(native.deleteLocalWorkspace).toHaveBeenCalledWith('shared-1');
  });

  it('switches away from the active workspace before an intentional delete', async () => {
    native.listLocalWorkspaces.mockResolvedValue([
      { id: 'default', workspaceType: 'personal', cloudSync: false },
      { id: 'shared-1', workspaceType: 'shared', cloudSync: true },
    ]);
    native.getActiveLocalWorkspace.mockResolvedValue({ id: 'shared-1' });

    const cloud = useCloudWorkspaces();
    await cloud.deleteWorkspace('shared-1');

    expect(native.switchLocalWorkspace).toHaveBeenCalledWith('default');
    expect(native.deleteLocalWorkspace).toHaveBeenCalledWith('shared-1');
  });

  it('gates settings while switching away from the active workspace before deleting it', async () => {
    native.listLocalWorkspaces.mockResolvedValue([
      { id: 'default', workspaceType: 'personal', cloudSync: false },
      { id: 'shared-1', workspaceType: 'shared', cloudSync: true },
    ]);
    native.getActiveLocalWorkspace.mockResolvedValue({ id: 'shared-1' });

    const { useSettingsStore } = await import('@/store/settings');
    const settings = useSettingsStore();
    const calls = [];
    vi.spyOn(settings, 'beginWorkspaceChange').mockImplementation(async () => {
      calls.push('begin');
    });
    vi.spyOn(settings, 'endWorkspaceChange').mockImplementation(async () => {
      calls.push('end');
    });
    native.switchLocalWorkspace.mockImplementation(async () => {
      calls.push('switch');
    });
    native.deleteLocalWorkspace.mockImplementation(async () => {
      calls.push('delete');
    });

    const cloud = useCloudWorkspaces();
    await cloud.deleteWorkspace('shared-1');

    expect(calls).toEqual(['begin', 'switch', 'delete', 'end']);
  });

  it('does not hold loading while reconciliation detaches in the background', async () => {
    apiGetWorkspaces.mockResolvedValue([
      { id: 'personal-cloud', name: 'Mine', orgId: 'org-personal', ownerId: 'u1' },
    ]);
    native.listLocalWorkspaces.mockResolvedValue([
      { id: 'default', workspaceType: 'personal', cloudSync: false },
      { id: 'shared-1', workspaceType: 'shared', cloudSync: true },
    ]);

    const cloud = useCloudWorkspaces();
    await cloud.fetchWorkspaces();

    expect(cloud.loading.value).toBe(false);
    await vi.waitFor(() => expect(native.detachLocalWorkspace).toHaveBeenCalled());
  });
});
