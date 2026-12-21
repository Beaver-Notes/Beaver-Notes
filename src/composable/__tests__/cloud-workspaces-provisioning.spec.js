import { describe, expect, it, vi, beforeEach, afterEach } from 'vitest';
import { setActivePinia, createPinia } from 'pinia';

const apiGetWorkspaces = vi.fn();
const apiGetWorkspacePublicKeys = vi.fn();
const apiRequestWorkspaceKey = vi.fn();
const apiListWorkspaceKeyRequests = vi.fn();
const apiRecoverWorkspaceKeyHex = vi.fn();
const apiRecoverWorkspaceKeyFromRecord = vi.fn();
const apiProvisionWorkspaceKey = vi.fn();
const apiPublishWorkspaceVaultKeys = vi.fn();
const apiGetCachedWorkspaceKey = vi.fn();
const apiGetCachedWorkspacePreviousKeys = vi.fn(() => []);
const autoWrapOrganizationKeysForActiveAccount = vi.fn(async () => 0);

vi.mock('@/lib/org-key-auto-wrap', () => ({
  autoWrapOrganizationKeysForActiveAccount: (...args) =>
    autoWrapOrganizationKeysForActiveAccount(...args),
}));

vi.mock('@/lib/api/workspaces', () => ({
  getWorkspaces: (...args) => apiGetWorkspaces(...args),
  createWorkspace: vi.fn(),
  renameWorkspace: vi.fn(),
  updateWorkspaceDecoration: vi.fn(),
  deleteWorkspace: vi.fn(),
  addMember: vi.fn(),
  removeMember: vi.fn(),
  joinWorkspace: vi.fn(),
  listMyPendingWorkspaceRequests: vi.fn(),
  getWorkspacePublicKeys: (...args) => apiGetWorkspacePublicKeys(...args),
  requestWorkspaceKey: (...args) => apiRequestWorkspaceKey(...args),
  listWorkspaceKeyRequests: (...args) => apiListWorkspaceKeyRequests(...args),
  recoverWorkspaceKeyHex: (...args) => apiRecoverWorkspaceKeyHex(...args),
  recoverWorkspaceKeyFromRecord: (...args) => apiRecoverWorkspaceKeyFromRecord(...args),
  provisionWorkspaceKey: (...args) => apiProvisionWorkspaceKey(...args),
  publishWorkspaceVaultKeys: (...args) => apiPublishWorkspaceVaultKeys(...args),
  getCachedWorkspaceKey: (...args) => apiGetCachedWorkspaceKey(...args),
  getCachedWorkspacePreviousKeys: (...args) => apiGetCachedWorkspacePreviousKeys(...args),
}));

vi.mock('@/lib/api/types', () => ({
  normalizeWorkspaceList: (raw) => raw,
}));

vi.mock('@/store/account', () => ({
  useAccountStore: () => ({
    isAuthenticated: true,
    serverUrl: 'https://api.test',
    isPaidPlan: true,
    profile: { id: 'me' },
  }),
}));

vi.mock('@/utils/crypto/identity', () => ({
  loadOrCreateIdentity: vi.fn(async () => ({ privateKeyHex: 'priv' })),
}));

vi.mock('@/utils/crypto/note-key', () => ({
  wrapNoteKeyForRecipient: vi.fn(async () => 'wrapped-key'),
  buildNoteKeyPayload: (current, previous = []) =>
    JSON.stringify({ v: 1, cur: current, prev: previous }),
}));

import { useCloudWorkspaces, resetWorkspaceModuleState } from '../useCloudWorkspaces.js';

const OWNER_WORKSPACE = { id: 'w1', name: 'W', role: 'owner' };

describe('useCloudWorkspaces provisioning issue', () => {
  beforeEach(async () => {
    setActivePinia(createPinia());
    resetWorkspaceModuleState();
    vi.clearAllMocks();
    localStorage.clear();
    apiGetWorkspaces.mockResolvedValue([]);
    apiGetWorkspacePublicKeys.mockResolvedValue([]);
    apiRequestWorkspaceKey.mockReset();
    apiRequestWorkspaceKey.mockResolvedValue({ requested: true, deviceId: 'd1' });
    apiListWorkspaceKeyRequests.mockReset();
    apiListWorkspaceKeyRequests.mockResolvedValue([]);
    apiRecoverWorkspaceKeyHex.mockResolvedValue(null);
    apiProvisionWorkspaceKey.mockResolvedValue({});
    apiPublishWorkspaceVaultKeys.mockResolvedValue(null);
    apiGetCachedWorkspaceKey.mockReturnValue(null);
    apiGetCachedWorkspacePreviousKeys.mockReturnValue([]);
    autoWrapOrganizationKeysForActiveAccount.mockClear();

    const cloud = useCloudWorkspaces();
    cloud.workspaces.value = [];
    await cloud.retryProvisioning();
  });

  afterEach(() => {
    localStorage.clear();
  });

  it('reports no issue when no device is missing an envelope', async () => {
    const cloud = useCloudWorkspaces();
    cloud.workspaces.value = [OWNER_WORKSPACE];
    apiGetWorkspacePublicKeys.mockResolvedValue([
      { userId: 'me', deviceId: 'd1', kemPublicKey: 'k1', hasEnvelope: true },
    ]);

    await cloud.autoProvisionPendingKeys();

    expect(cloud.provisioningIssue.value).toBeNull();
  });

  it('surfaces a not-synced issue when this device has no usable workspace key', async () => {
    const cloud = useCloudWorkspaces();
    cloud.workspaces.value = [OWNER_WORKSPACE];
    apiGetWorkspacePublicKeys.mockResolvedValue([
      { userId: 'me', deviceId: 'd1', kemPublicKey: 'k1', hasEnvelope: false },
    ]);
    apiRecoverWorkspaceKeyHex.mockResolvedValue(null);

    await cloud.autoProvisionPendingKeys();

    expect(cloud.provisioningIssue.value).toBe('not-synced');
    expect(apiProvisionWorkspaceKey).not.toHaveBeenCalled();
  });

  it('auto-wraps only members/devices missing a workspace envelope with the local key', async () => {
    const cloud = useCloudWorkspaces();
    cloud.workspaces.value = [OWNER_WORKSPACE];
    apiGetCachedWorkspaceKey.mockReturnValue('workspace-key-hex');
    apiGetWorkspacePublicKeys.mockResolvedValue([
      { userId: 'me', deviceId: 'd1', kemPublicKey: 'k-self', hasEnvelope: true },
      { userId: 'bob', deviceId: 'd2', kemPublicKey: 'k-bob', hasEnvelope: false },
      { userId: 'eve', deviceId: 'd3', kemPublicKey: 'k-eve', hasEnvelope: true },
    ]);

    await cloud.autoProvisionPendingKeys();

    expect(apiProvisionWorkspaceKey).toHaveBeenCalledTimes(1);
    expect(apiProvisionWorkspaceKey).toHaveBeenCalledWith(
      'w1',
      [{ userId: 'bob', deviceId: 'd2', wrappedKey: 'wrapped-key' }],
      { baseUrl: 'https://api.test' },
    );
  });

  it('wraps the whole keyring, not just the current key, after a rotation', async () => {
    const cloud = useCloudWorkspaces();
    cloud.workspaces.value = [OWNER_WORKSPACE];
    apiGetCachedWorkspaceKey.mockReturnValue('workspace-key-hex');
    apiGetCachedWorkspacePreviousKeys.mockReturnValue(['previous-key-hex']);
    apiGetWorkspacePublicKeys.mockResolvedValue([
      { userId: 'bob', deviceId: 'd2', kemPublicKey: 'k-bob', hasEnvelope: false },
    ]);
    const { wrapNoteKeyForRecipient } = await import('@/utils/crypto/note-key');

    await cloud.autoProvisionPendingKeys();

    expect(wrapNoteKeyForRecipient).toHaveBeenCalledWith(
      'k-bob',
      JSON.stringify({ v: 1, cur: 'workspace-key-hex', prev: ['previous-key-hex'] }),
    );
  });

  it('flags a refused device-key change distinctly and shares nothing', async () => {
    const cloud = useCloudWorkspaces();
    cloud.workspaces.value = [OWNER_WORKSPACE];
    localStorage.setItem('kem-pin:me:d1', 'old-key');
    apiGetWorkspacePublicKeys.mockResolvedValue([
      { userId: 'me', deviceId: 'd1', kemPublicKey: 'new-key', hasEnvelope: false },
    ]);
    apiRecoverWorkspaceKeyHex.mockResolvedValue('workspace-key-hex');

    await cloud.autoProvisionPendingKeys();

    expect(cloud.provisioningIssue.value).toBe('key-changed');
    expect(apiProvisionWorkspaceKey).not.toHaveBeenCalled();
  });

  it('reports no issue when this device provisions successfully', async () => {
    const cloud = useCloudWorkspaces();
    cloud.workspaces.value = [OWNER_WORKSPACE];
    apiGetWorkspacePublicKeys.mockResolvedValue([
      { userId: 'me', deviceId: 'd1', kemPublicKey: 'k1', hasEnvelope: false },
    ]);
    apiRecoverWorkspaceKeyHex.mockResolvedValue('workspace-key-hex');

    await cloud.autoProvisionPendingKeys();
    expect(apiProvisionWorkspaceKey).toHaveBeenCalledTimes(1);
    expect(cloud.provisioningIssue.value).toBeNull();
  });

  it('silently caches a recoverable workspace key on load, no password involved', async () => {
    const cloud = useCloudWorkspaces();
    apiGetWorkspaces.mockResolvedValue([
      {
        id: 'w2',
        name: 'W',
        role: 'editor',
        wrappedKeys: [{ deviceId: 'd1', wrappedKey: 'env' }],
      },
    ]);
    apiRecoverWorkspaceKeyFromRecord.mockResolvedValue('workspace-key-hex');

    await cloud.fetchWorkspaces();

    expect(apiRecoverWorkspaceKeyFromRecord).toHaveBeenCalledTimes(1);
    const [record, identity] = apiRecoverWorkspaceKeyFromRecord.mock.calls[0];
    expect(record.id).toBe('w2');
    expect(identity).toEqual({ privateKeyHex: 'priv' });
    expect(autoWrapOrganizationKeysForActiveAccount).toHaveBeenCalledTimes(1);
  });

  // A workspace provisioned before the account had a vault key is wrapped for
  // devices only: a reinstall leaves no unwrappable envelope. The first device
  // that holds the key publishes the passphrase-recoverable copy.
  it('publishes the recoverable key copy for a workspace that has none', async () => {
    const cloud = useCloudWorkspaces();
    apiGetWorkspaces.mockResolvedValue([{ id: 'w3', name: 'W', role: 'owner' }]);
    apiRecoverWorkspaceKeyFromRecord.mockResolvedValue(null);
    apiGetCachedWorkspaceKey.mockReturnValue('key-hex');
    apiPublishWorkspaceVaultKeys.mockResolvedValue('envelope');

    await cloud.fetchWorkspaces();

    expect(apiPublishWorkspaceVaultKeys).toHaveBeenCalledTimes(1);
    const [workspaceId, keyHex, options] = apiPublishWorkspaceVaultKeys.mock.calls[0];
    expect(workspaceId).toBe('w3');
    expect(keyHex).toBe('key-hex');
    expect(options.baseUrl).toBe('https://api.test');
    // The record carries the envelope now, so recovery works on a cold device.
    expect(cloud.workspaces.value[0].vaultWrappedKeys).toBe('envelope');

    // A workspace that already has a copy is never rewritten.
    apiPublishWorkspaceVaultKeys.mockClear();
    apiGetWorkspaces.mockResolvedValue([
      { id: 'w4', name: 'W', role: 'owner', vaultWrappedKeys: 'stored' },
    ]);
    await cloud.fetchWorkspaces();
    expect(apiPublishWorkspaceVaultKeys).not.toHaveBeenCalled();
  });

  // Without the plaintext key this device cannot mint the copy: it must not
  // publish a placeholder (the server keeps a real envelope, write-once).
  it('does not publish a copy when this device holds no workspace key', async () => {
    const cloud = useCloudWorkspaces();
    apiGetWorkspaces.mockResolvedValue([{ id: 'w5', name: 'W', role: 'editor' }]);
    apiRecoverWorkspaceKeyFromRecord.mockResolvedValue(null);
    apiGetCachedWorkspaceKey.mockReturnValue(null);

    await cloud.fetchWorkspaces();

    expect(apiPublishWorkspaceVaultKeys).not.toHaveBeenCalled();
  });

  // Requester half: a member whose device has no envelope asks a holder, once
  // per session, and the notice names the workspace while it waits.
  it('asks for the key while loading a member workspace it cannot recover', async () => {
    const cloud = useCloudWorkspaces();
    apiGetWorkspaces.mockResolvedValue([{ id: 'w6', name: 'Team', role: 'editor' }]);
    apiRecoverWorkspaceKeyFromRecord.mockResolvedValue(null);
    apiGetCachedWorkspaceKey.mockReturnValue(null);

    await cloud.fetchWorkspaces();

    expect(apiRequestWorkspaceKey).toHaveBeenCalledTimes(1);
    expect(apiRequestWorkspaceKey).toHaveBeenCalledWith('w6', { baseUrl: 'https://api.test' });
    expect(cloud.waitingForKey.value).toEqual([{ id: 'w6', name: 'Team' }]);
  });

  it('queues at most one key request per device session for a keyless member', async () => {
    const cloud = useCloudWorkspaces();
    cloud.workspaces.value = [{ id: 'w1', name: 'Design', role: 'editor' }];
    apiGetCachedWorkspaceKey.mockReturnValue(null);

    await cloud.requestMissingWorkspaceKeys();
    await cloud.requestMissingWorkspaceKeys();

    expect(apiRequestWorkspaceKey).toHaveBeenCalledTimes(1);
    expect(apiRequestWorkspaceKey).toHaveBeenCalledWith('w1', { baseUrl: 'https://api.test' });
    expect(cloud.waitingForKey.value).toEqual([{ id: 'w1', name: 'Design' }]);
  });

  it('does not request a key this device can already recover', async () => {
    const cloud = useCloudWorkspaces();
    cloud.workspaces.value = [{ id: 'w1', name: 'Design', role: 'editor' }];
    apiGetCachedWorkspaceKey.mockReturnValue('workspace-key-hex');

    await cloud.requestMissingWorkspaceKeys();

    expect(apiRequestWorkspaceKey).not.toHaveBeenCalled();
    expect(cloud.waitingForKey.value).toEqual([]);
  });

  it('retries a failed ask on the next fetch instead of waiting on nothing', async () => {
    const cloud = useCloudWorkspaces();
    cloud.workspaces.value = [{ id: 'w1', name: 'Design', role: 'editor' }];
    apiGetCachedWorkspaceKey.mockReturnValue(null);
    apiRequestWorkspaceKey
      .mockRejectedValueOnce(new Error('offline'))
      .mockResolvedValueOnce({ requested: true });

    await cloud.requestMissingWorkspaceKeys();
    expect(cloud.waitingForKey.value).toEqual([]);
    await cloud.requestMissingWorkspaceKeys();

    expect(apiRequestWorkspaceKey).toHaveBeenCalledTimes(2);
    expect(cloud.waitingForKey.value).toHaveLength(1);
  });

  // Holder half: only requested (account, device) pairs that still have a
  // public key and no envelope are wrapped, then the queue is re-read.
  it('grants exactly the requested devices with a public key and refreshes the queue', async () => {
    const cloud = useCloudWorkspaces();
    cloud.workspaces.value = [OWNER_WORKSPACE];
    apiGetCachedWorkspaceKey.mockReturnValue('workspace-key-hex');
    apiGetWorkspacePublicKeys.mockResolvedValue([
      { userId: 'bob', deviceId: 'd2', kemPublicKey: 'k-bob', hasEnvelope: false },
      { userId: 'eve', deviceId: 'd3', kemPublicKey: 'k-eve', hasEnvelope: true },
    ]);
    apiListWorkspaceKeyRequests
      .mockResolvedValueOnce([
        { accountId: 'bob', deviceId: 'd2', username: 'bob' },
        { accountId: 'eve', deviceId: 'd3', username: 'eve' },
      ])
      .mockResolvedValueOnce([{ accountId: 'eve', deviceId: 'd3', username: 'eve' }]);

    await cloud.grantPendingKeyRequests('w1');

    expect(apiProvisionWorkspaceKey).toHaveBeenCalledTimes(1);
    expect(apiProvisionWorkspaceKey).toHaveBeenCalledWith(
      'w1',
      [{ userId: 'bob', deviceId: 'd2', wrappedKey: 'wrapped-key' }],
      { baseUrl: 'https://api.test' },
    );
    expect(apiListWorkspaceKeyRequests).toHaveBeenCalledTimes(2);
    expect(cloud.pendingKeyRequests.get('w1')).toEqual([
      { accountId: 'eve', deviceId: 'd3', username: 'eve' },
    ]);
  });

  it('keeps a request for a device with no public key visible and grants nothing', async () => {
    const cloud = useCloudWorkspaces();
    cloud.workspaces.value = [OWNER_WORKSPACE];
    apiGetCachedWorkspaceKey.mockReturnValue('workspace-key-hex');
    apiGetWorkspacePublicKeys.mockResolvedValue([
      { userId: 'bob', deviceId: 'd2', kemPublicKey: 'k-bob', hasEnvelope: false },
    ]);
    apiListWorkspaceKeyRequests.mockResolvedValue([
      { accountId: 'carol', deviceId: 'd9', username: 'carol' },
    ]);

    await cloud.grantPendingKeyRequests('w1');

    expect(apiProvisionWorkspaceKey).not.toHaveBeenCalled();
    expect(cloud.pendingKeyRequests.get('w1')).toEqual([
      { accountId: 'carol', deviceId: 'd9', username: 'carol' },
    ]);
    expect(apiListWorkspaceKeyRequests).toHaveBeenCalledTimes(2);
  });

  it('never wraps for a removed member whose request outlived the removal', async () => {
    const cloud = useCloudWorkspaces();
    cloud.workspaces.value = [OWNER_WORKSPACE];
    apiGetCachedWorkspaceKey.mockReturnValue('workspace-key-hex');
    // The removed member is gone from public-keys: nothing to wrap for.
    apiGetWorkspacePublicKeys.mockResolvedValue([
      { userId: 'bob', deviceId: 'd2', kemPublicKey: 'k-bob', hasEnvelope: true },
    ]);
    apiListWorkspaceKeyRequests.mockResolvedValue([
      { accountId: 'removed', deviceId: 'd4', username: 'removed' },
    ]);

    await cloud.grantPendingKeyRequests('w1');

    expect(apiProvisionWorkspaceKey).not.toHaveBeenCalled();
  });

  it('merges requested devices into the automatic holder pass and refreshes', async () => {
    const cloud = useCloudWorkspaces();
    cloud.activeId.value = 'w1';
    cloud.workspaces.value = [OWNER_WORKSPACE];
    apiGetCachedWorkspaceKey.mockReturnValue('workspace-key-hex');
    apiGetWorkspacePublicKeys.mockResolvedValue([
      { userId: 'bob', deviceId: 'd2', kemPublicKey: 'k-bob', hasEnvelope: false },
    ]);
    apiListWorkspaceKeyRequests
      .mockResolvedValueOnce([{ accountId: 'bob', deviceId: 'd2', username: 'bob' }])
      .mockResolvedValueOnce([]);

    await cloud.autoProvisionPendingKeys();

    expect(apiProvisionWorkspaceKey).toHaveBeenCalledTimes(1);
    expect(apiListWorkspaceKeyRequests).toHaveBeenCalledTimes(2);
    expect(cloud.pendingKeyRequests.get('w1')).toEqual([]);
  });
});
