import { beforeEach, describe, expect, it, vi } from 'vitest';

const client = vi.hoisted(() => ({
  get: vi.fn(),
  post: vi.fn(),
  patch: vi.fn(),
  delete: vi.fn(),
}));
vi.mock('@/lib/api/client', () => ({ getApiClient: () => client }));

import {
  completeSsoSignIn,
  listOrganizationSsoConfigs,
  createOrganizationSsoConfig,
  updateOrganizationSsoConfig,
  deleteOrganizationSsoConfig,
} from '../sso';

const mockFetch = vi.fn();

beforeEach(() => {
  vi.stubGlobal('fetch', mockFetch);
  mockFetch.mockReset();
  vi.clearAllMocks();
});

describe('completeSsoSignIn', () => {
  it('exchanges the code, loads the account, and completes sign-in', async () => {
    mockFetch.mockResolvedValueOnce({
      ok: true,
      json: async () => ({ token: 'session-token', sessionToken: 'session-token', refreshToken: 'refresh-token' }),
    });
    mockFetch.mockResolvedValueOnce({
      ok: true,
      json: async () => ({
        user: { id: 'acct-1', email: 'sam@school.example', username: 'sam', emailVerified: true },
        subscription: { plan: 'enterprise', status: 'active' },
        organizations: [],
        devices: [],
      }),
    });
    const performSignIn = vi.fn().mockResolvedValue({});

    const result = await completeSsoSignIn('ABCDEFGHIJKLMNOP', {
      baseUrl: 'https://api.test/',
      performSignIn,
    });

    expect(mockFetch.mock.calls[0][0]).toBe('https://api.test/auth/sso/exchange');
    expect(mockFetch.mock.calls[0][1]).toMatchObject({
      method: 'POST',
      body: JSON.stringify({ code: 'ABCDEFGHIJKLMNOP' }),
    });
    expect(mockFetch.mock.calls[1][0]).toBe('https://api.test/account');
    expect(mockFetch.mock.calls[1][1].headers.Authorization).toBe('Bearer session-token');
    expect(performSignIn).toHaveBeenCalledWith({
      token: 'session-token',
      sessionToken: 'session-token',
      refreshToken: 'refresh-token',
      user: expect.objectContaining({ id: 'acct-1', email: 'sam@school.example' }),
      subscription: expect.objectContaining({ plan: 'enterprise' }),
      persist: true,
    });
    expect(result.profile.id).toBe('acct-1');
  });

  it('reports a rejected exchange code without signing in', async () => {
    mockFetch.mockResolvedValueOnce({
      ok: false,
      status: 401,
      json: async () => ({ error: 'invalid_code', message: 'Exchange code is invalid or expired.' }),
    });
    const performSignIn = vi.fn();

    await expect(
      completeSsoSignIn('ABCDEFGHIJKLMNOP', { baseUrl: 'https://api.test', performSignIn }),
    ).rejects.toThrow('Exchange code is invalid or expired.');
    expect(performSignIn).not.toHaveBeenCalled();
  });

  it('uses organisation-scoped SSO routes and keeps the workspace config shape', async () => {
    client.get.mockResolvedValue({ configs: [{ id: 's1', slug: 'acme' }] });
    client.post.mockResolvedValue({ config: { id: 's2', slug: 'new' } });
    client.patch.mockResolvedValue({ config: { id: 's1', slug: 'acme' } });
    client.delete.mockResolvedValue({});

    expect(await listOrganizationSsoConfigs('o1')).toEqual([{ id: 's1', slug: 'acme' }]);
    expect(client.get).toHaveBeenCalledWith('/organizations/o1/sso', { signal: undefined });
    expect(await createOrganizationSsoConfig('o1', { slug: 'new' })).toEqual({ id: 's2', slug: 'new' });
    expect(client.post).toHaveBeenCalledWith('/organizations/o1/sso', { slug: 'new' }, { signal: undefined });
    await updateOrganizationSsoConfig('o1', 's1', { slug: 'acme' });
    expect(client.patch).toHaveBeenCalledWith('/organizations/o1/sso/s1', { slug: 'acme' }, { signal: undefined });
    await deleteOrganizationSsoConfig('o1', 's1');
    expect(client.delete).toHaveBeenCalledWith('/organizations/o1/sso/s1', { signal: undefined });
  });
});
