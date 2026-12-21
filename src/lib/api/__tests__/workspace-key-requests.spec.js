import { describe, test, expect, vi, beforeEach } from 'vitest';

// The workspace key request queue is an opaque relay: the server stores who
// asked for which device and a holder answers with an ML-KEM envelope. These
// tests pin the client contract only, with the HTTP client mocked.

const clientMock = {
  get: vi.fn(),
  post: vi.fn(),
  patch: vi.fn(),
  delete: vi.fn(),
};
vi.mock('../client', () => ({
  getApiClient: () => clientMock,
  ApiError: class ApiError extends Error {},
}));
vi.mock('@/store/account', () => ({
  useAccountStore: () => ({ profile: { id: 'user-1' } }),
}));
vi.mock('@/utils/crypto/identity', () => ({
  loadOrCreateIdentity: async () => ({ publicKeyHex: 'pk-hex', privateKeyHex: 'sk-hex' }),
}));
vi.mock('@/utils/crypto/comment-crypto', () => ({
  encryptName: async () => 'enc-name',
  decryptName: async () => 'name',
}));

const {
  requestWorkspaceKey,
  listWorkspaceKeyRequests,
  deleteWorkspaceKeyRequest,
} = await import('../workspaces.js');

describe('workspace key request API', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  test('requestWorkspaceKey posts the device id and normalizes the reply', async () => {
    clientMock.post.mockResolvedValue({ requested: true, deviceId: 'dev-1' });

    const res = await requestWorkspaceKey('ws 1', {
      deviceId: 'dev-1',
      baseUrl: 'https://api.test',
    });

    expect(clientMock.post).toHaveBeenCalledWith(
      '/workspaces/ws%201/key-requests',
      { deviceId: 'dev-1' },
      { signal: undefined }
    );
    expect(res).toEqual({ requested: true, alreadyHasKey: false, deviceId: 'dev-1' });
  });

  test('requestWorkspaceKey sends an empty body without a device id and reports an existing key', async () => {
    clientMock.post.mockResolvedValue({ requested: false, alreadyHasKey: true });

    const res = await requestWorkspaceKey('ws-1');

    expect(clientMock.post).toHaveBeenCalledWith(
      '/workspaces/ws-1/key-requests',
      {},
      { signal: undefined }
    );
    expect(res).toEqual({ requested: false, alreadyHasKey: true, deviceId: null });
  });

  test('listWorkspaceKeyRequests keeps only well-formed rows and normalizes fields', async () => {
    clientMock.get.mockResolvedValue({
      requests: [
        { accountId: 'a1', deviceId: 'd1', username: 'alice', requestedAt: '2026-01-01' },
        { accountId: 'a2' },
        null,
        { accountId: 'a3', deviceId: 'd3', username: 42 },
      ],
    });

    expect(await listWorkspaceKeyRequests('ws-1')).toEqual([
      { accountId: 'a1', deviceId: 'd1', username: 'alice', requestedAt: '2026-01-01' },
      { accountId: 'a3', deviceId: 'd3', username: '', requestedAt: null },
    ]);
    expect(clientMock.get).toHaveBeenCalledWith('/workspaces/ws-1/key-requests', {
      signal: undefined,
    });
  });

  test('listWorkspaceKeyRequests returns [] for a malformed body', async () => {
    clientMock.get.mockResolvedValue({ requests: 'not-an-array' });
    expect(await listWorkspaceKeyRequests('ws-1')).toEqual([]);

    clientMock.get.mockResolvedValue(null);
    expect(await listWorkspaceKeyRequests('ws-1')).toEqual([]);
  });

  test('deleteWorkspaceKeyRequest encodes both identifiers and skips an incomplete pair', async () => {
    clientMock.delete.mockResolvedValue({ deleted: true });

    expect(await deleteWorkspaceKeyRequest('ws-1', 'acct/1', 'dev 1')).toEqual({
      deleted: true,
    });
    expect(clientMock.delete).toHaveBeenCalledWith(
      '/workspaces/ws-1/key-requests/acct%2F1/dev%201',
      { signal: undefined }
    );

    clientMock.delete.mockClear();
    expect(await deleteWorkspaceKeyRequest('ws-1', 'acct', '')).toBeNull();
    expect(clientMock.delete).not.toHaveBeenCalled();
  });
});
