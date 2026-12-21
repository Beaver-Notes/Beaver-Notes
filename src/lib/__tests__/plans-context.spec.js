import { beforeEach, describe, expect, it, vi } from 'vitest';

const { get } = vi.hoisted(() => ({
  get: vi.fn(async () => ({ plan: 'free' })),
}));

vi.mock('@/lib/api/client', () => ({
  getApiClient: vi.fn(() => ({ get })),
}));

import { getPlans } from '@/lib/api/plans';

beforeEach(() => {
  vi.clearAllMocks();
});

describe('getPlans request context', () => {
  it('forwards the active org and workspace so /plans resolves the org plan', async () => {
    await getPlans({
      baseUrl: 'https://api.test',
      orgId: 'org-1',
      workspaceId: 'ws-1',
      signal: undefined,
    });

    expect(get).toHaveBeenCalledWith('/plans', {
      baseUrl: 'https://api.test',
      signal: undefined,
      query: { orgId: 'org-1', workspaceId: 'ws-1' },
    });
  });
});
