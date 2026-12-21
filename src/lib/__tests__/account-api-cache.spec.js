import { beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({
  get: vi.fn(),
  accountId: 'a1',
}));

vi.mock('@/lib/api/client', () => ({
  getApiClient: () => ({ get: mocks.get }),
}));
vi.mock('@/lib/accounts-index', () => ({
  getActiveAccountId: () => mocks.accountId,
}));
vi.mock('@/lib/api/types', () => ({
  normalizeAccountResponse: (raw) => ({ ...raw, normalized: true }),
}));

import { clearAccountRequestCache, getAccount } from '../api/account.js';

describe('account API boot coalescing', () => {
  beforeEach(() => {
    clearAccountRequestCache();
    mocks.accountId = 'a1';
    mocks.get.mockReset();
  });

  it('shares one GET across nearby boot callers and clears after max age', async () => {
    mocks.get.mockResolvedValue({ profile: { id: 'a1' } });
    const now = vi.spyOn(Date, 'now');
    now.mockReturnValue(1000);

    const [a, b] = await Promise.all([
      getAccount({ baseUrl: 'http://api' }),
      getAccount({ baseUrl: 'http://api' }),
    ]);
    expect(mocks.get).toHaveBeenCalledTimes(1);
    expect(a.profile.id).toBe('a1');
    expect(b.normalized).toBe(true);

    now.mockReturnValue(2500);
    await getAccount({ baseUrl: 'http://api' });
    expect(mocks.get).toHaveBeenCalledTimes(2);
    now.mockRestore();
  });

  it('separates accounts and honors explicit invalidation', async () => {
    mocks.get.mockResolvedValue({ profile: { id: 'a1' } });
    await getAccount({ baseUrl: 'http://api' });
    mocks.accountId = 'a2';
    await getAccount({ baseUrl: 'http://api' });
    expect(mocks.get).toHaveBeenCalledTimes(2);

    clearAccountRequestCache();
    await getAccount({ baseUrl: 'http://api' });
    expect(mocks.get).toHaveBeenCalledTimes(3);
  });
});
