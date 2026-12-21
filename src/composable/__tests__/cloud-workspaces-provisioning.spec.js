import { describe, expect, it, vi, beforeEach, afterEach } from 'vitest';
import { setActivePinia, createPinia } from 'pinia';

const apiGetWorkspaces = vi.fn();
const apiGetWorkspacePublicKeys = vi.fn();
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

import { useCloudWorkspaces } from '../useCloudWorkspaces.js';

const OWNER_WORKSPACE = { id: 'w1', name: 'W', role: 'owner' };

describe('useCloudWorkspaces provisioning issue', () => {
  beforeEach(async () => {
    setActivePinia(createPinia());
    vi.clearAllMocks();
    localStorage.clear();
    apiGetWorkspaces.mockResolvedValue([]);
    apiGetWorkspacePublicKeys.mockResolvedValue([]);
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
});
