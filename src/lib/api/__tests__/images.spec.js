import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({
  client: {
    baseUrl: 'https://api.test',
    getBinary: vi.fn(),
    put: vi.fn(),
    delete: vi.fn(),
  },
  loadSessionToken: vi.fn(),
  getActiveAccountId: vi.fn(),
}));

vi.mock('@/lib/api/client', () => ({ getApiClient: () => mocks.client }));
vi.mock('@/lib/account-storage', () => ({
  loadSessionToken: (...args) => mocks.loadSessionToken(...args),
}));
vi.mock('@/lib/accounts-index', () => ({
  getActiveAccountId: () => mocks.getActiveAccountId(),
}));

import {
  uploadAccountImage,
  deleteAccountImage,
  uploadWorkspaceImage,
  deleteWorkspaceImage,
  uploadOrganizationImage,
  deleteOrganizationImage,
  getAccountImageBinary,
  getWorkspaceImageBinary,
  getOrganizationImageBinary,
  getImageObjectUrl,
  clearImageObjectUrlCache,
} from '../images';

describe('image API helpers', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.getActiveAccountId.mockReturnValue('a1');
    mocks.loadSessionToken.mockResolvedValue('token-1');
    mocks.client.put.mockResolvedValue({ hasImage: true, updatedAt: 'now' });
    mocks.client.delete.mockResolvedValue({ hasImage: false });
    mocks.client.getBinary.mockResolvedValue(new Uint8Array([1, 2, 3]));
    vi.stubGlobal('URL', {
      createObjectURL: vi.fn(() => 'blob:image'),
      revokeObjectURL: vi.fn(),
    });
    clearImageObjectUrlCache();
  });

  afterEach(() => {
    clearImageObjectUrlCache();
    vi.unstubAllGlobals();
  });

  it('uploads raw JPEG blobs with the JPEG content type and deletes via the right paths', async () => {
    const blob = new Blob(['jpeg'], { type: 'image/jpeg' });
    await uploadAccountImage(blob);
    expect(mocks.client.put).toHaveBeenCalledWith('/account/image', blob, {
      contentType: 'image/jpeg',
      signal: undefined,
    });
    await deleteAccountImage();
    expect(mocks.client.delete).toHaveBeenCalledWith('/account/image', { signal: undefined });

    await uploadWorkspaceImage('w1', blob);
    expect(mocks.client.put).toHaveBeenCalledWith('/workspaces/w1/image', blob, {
      contentType: 'image/jpeg',
      signal: undefined,
    });
    await deleteWorkspaceImage('w1');
    expect(mocks.client.delete).toHaveBeenCalledWith('/workspaces/w1/image', { signal: undefined });

    await uploadOrganizationImage('o1', blob);
    expect(mocks.client.put).toHaveBeenCalledWith('/organizations/o1/image', blob, {
      contentType: 'image/jpeg',
      signal: undefined,
    });
    await deleteOrganizationImage('o1');
    expect(mocks.client.delete).toHaveBeenCalledWith('/organizations/o1/image', { signal: undefined });
  });

  it('reads binary images through authenticated getBinary and treats 404 as null', async () => {
    expect(Array.from(await getAccountImageBinary('a1'))).toEqual([1, 2, 3]);
    expect(mocks.client.getBinary).toHaveBeenCalledWith('/accounts/a1/image');
    await getWorkspaceImageBinary('w1');
    expect(mocks.client.getBinary).toHaveBeenCalledWith('/workspaces/w1/image');
    await getOrganizationImageBinary('o1');
    expect(mocks.client.getBinary).toHaveBeenCalledWith('/organizations/o1/image');

    const notFound = Object.assign(new Error('missing'), { status: 404 });
    mocks.client.getBinary.mockRejectedValueOnce(notFound);
    expect(await getAccountImageBinary('a1')).toBeNull();
  });

  it('caches object URLs by baseUrl/account and refreshes when the token changes', async () => {
    const first = await getImageObjectUrl('workspace', 'w1', { accountId: 'a1' });
    expect(first).toBe('blob:image');
    expect(mocks.client.getBinary).toHaveBeenCalledTimes(1);
    expect(await getImageObjectUrl('workspace', 'w1', { accountId: 'a1' })).toBe('blob:image');
    expect(mocks.client.getBinary).toHaveBeenCalledTimes(1);

    mocks.loadSessionToken.mockResolvedValueOnce('token-2');
    await getImageObjectUrl('workspace', 'w1', { accountId: 'a1' });
    expect(mocks.client.getBinary).toHaveBeenCalledTimes(2);
    expect(URL.revokeObjectURL).toHaveBeenCalledWith('blob:image');
  });

  it('returns null without a session token and invalidates cached URLs after mutations', async () => {
    mocks.loadSessionToken.mockResolvedValueOnce(null);
    expect(await getImageObjectUrl('organization', 'o1')).toBeNull();
    expect(mocks.client.getBinary).not.toHaveBeenCalled();

    await getImageObjectUrl('organization', 'o1');
    await uploadOrganizationImage('o1', new Blob(['x'], { type: 'image/jpeg' }));
    expect(URL.revokeObjectURL).toHaveBeenCalledWith('blob:image');
  });

  it('clears every cached object URL and cancels an in-flight cached read', async () => {
    let release;
    mocks.client.getBinary.mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          release = () => resolve(new Uint8Array([1, 2, 3]));
        }),
    );
    const pending = getImageObjectUrl('account', 'a1', { accountId: 'a1' });
    await vi.waitFor(() => expect(release).toBeTypeOf('function'));
    clearImageObjectUrlCache();
    release();
    expect(await pending).toBeNull();
    expect(URL.createObjectURL).not.toHaveBeenCalled();

    await getImageObjectUrl('account', 'a1', { accountId: 'a1' });
    expect(URL.createObjectURL).toHaveBeenCalledTimes(1);
    clearImageObjectUrlCache();
    expect(URL.revokeObjectURL).toHaveBeenCalledWith('blob:image');
  });

  it('deduplicates concurrent reads for the same cached image', async () => {
    let release;
    mocks.client.getBinary.mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          release = () => resolve(new Uint8Array([1, 2, 3]));
        }),
    );
    const first = getImageObjectUrl('account', 'a1', { accountId: 'a1' });
    const second = getImageObjectUrl('account', 'a1', { accountId: 'a1' });
    await vi.waitFor(() => expect(release).toBeTypeOf('function'));
    release();
    expect(await Promise.all([first, second])).toEqual(['blob:image', 'blob:image']);
    expect(mocks.client.getBinary).toHaveBeenCalledTimes(1);
  });
});
