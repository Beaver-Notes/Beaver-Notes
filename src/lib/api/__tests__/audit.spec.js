import { beforeEach, describe, expect, it, vi } from 'vitest';

const get = vi.fn();

vi.mock('@/lib/api/client', () => ({
  getApiClient: () => ({ get }),
}));

import { getOrganizationAudit } from '../audit.js';

describe('organisation audit API', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    get.mockResolvedValue({ logs: [] });
  });

  it('requests the organisation-wide audit endpoint with orgId and limit', async () => {
    get.mockResolvedValue({
      logs: [{ id: 'log-1', workspaceId: 'w1', action: 'member_removed' }],
    });
    const signal = new AbortController().signal;

    const res = await getOrganizationAudit(' o1 ', {
      baseUrl: 'https://api.test',
      signal,
      query: { limit: 500 },
    });

    expect(get).toHaveBeenCalledWith('/audit', {
      baseUrl: 'https://api.test',
      signal,
      query: { orgId: 'o1', limit: 500 },
    });
    expect(res.logs).toHaveLength(1);
    expect(res.logs[0].workspaceId).toBe('w1');
  });

  it('keeps orgId authoritative when a caller tries to override it', async () => {
    await getOrganizationAudit('o1', { query: { orgId: 'other', limit: 50 } });

    expect(get).toHaveBeenCalledWith('/audit', {
      baseUrl: undefined,
      signal: undefined,
      query: { orgId: 'o1', limit: 50 },
    });
  });

  it('refuses to send a request without an organisation id', async () => {
    await expect(getOrganizationAudit('  ')).rejects.toThrow('Organisation id is required.');
    expect(get).not.toHaveBeenCalled();
  });
});
