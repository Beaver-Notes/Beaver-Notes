import { beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({ accountId: 'a1' }));
vi.mock('@/lib/accounts-index', () => ({
  getActiveAccountId: () => mocks.accountId,
}));

import { createRequestCoalescer } from '../single-flight.js';

describe('createRequestCoalescer', () => {
  beforeEach(() => {
    mocks.accountId = 'a1';
  });

  it('shares one concurrent read and refetches after it settles', async () => {
    const coalesce = createRequestCoalescer();
    let resolve;
    const start = vi.fn(() => new Promise((r) => (resolve = r)));
    const p1 = coalesce('key', start);
    const p2 = coalesce('key', start);
    await Promise.resolve();
    resolve({ ok: true });
    await Promise.all([p1, p2]);
    expect(start).toHaveBeenCalledTimes(1);

    const start2 = vi.fn(async () => ({ ok: true }));
    await coalesce('key', start2);
    expect(start2).toHaveBeenCalledTimes(1);
    expect(start).toHaveBeenCalledTimes(1);
  });

  it('keeps different keys and accounts apart', async () => {
    const coalesce = createRequestCoalescer();
    const start = vi.fn(async () => ({}));
    await Promise.all([coalesce('a', start), coalesce('b', start)]);
    expect(start).toHaveBeenCalledTimes(2);
    mocks.accountId = 'a2';
    await coalesce('a', start);
    expect(start).toHaveBeenCalledTimes(3);
  });
});
