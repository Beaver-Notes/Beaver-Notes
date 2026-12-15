import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { setActivePinia, createPinia } from 'pinia';

// A dev or duo build must never reach the production server. One duo instance
// built without its sync URL registered on production on 2026-12-10 and had to be
// deleted (scripts/build-duo-instance.sh:10-13); the build wrapper refuses the
// URL, but a bundle built by hand, a pasted URL in Settings, or an account index
// carried over bypasses it.

vi.mock('@/lib/account-storage', () => ({
  loadSessionToken: () => null,
  clearSessionToken: vi.fn(),
}));

import { getApiClient, resetApiClient, IS_TEST_BUILD } from '../client.js';

const PROD = 'https://api.beavernotes.com';

describe('a test build refuses the production server', () => {
  beforeEach(() => {
    setActivePinia(createPinia());
    resetApiClient();
    vi.unstubAllGlobals();
  });

  afterEach(() => vi.unstubAllGlobals());

  it('runs as a test build under vitest', () => {
    expect(IS_TEST_BUILD).toBe(true);
  });

  it('refuses the production origin before any request is made', () => {
    const fetchSpy = vi.fn(async () => new Response('{}', { status: 200 }));
    vi.stubGlobal('fetch', fetchSpy);

    // Refused when the client is built, not when it first calls out: a guard on
    // the request would already have let the request leave.
    expect(() => getApiClient({ baseUrl: PROD })).toThrow(/test build/i);
    // Not one request left the app: a refusal after the request would already
    // have registered or signed in on production.
    expect(fetchSpy).not.toHaveBeenCalled();
  });

  it('still talks to the local test API', async () => {
    const fetchSpy = vi.fn(
      async () => new Response(JSON.stringify({ ok: true }), { status: 200 }),
    );
    vi.stubGlobal('fetch', fetchSpy);

    const client = getApiClient({ baseUrl: 'http://localhost:4000' });
    await client.get('/workspaces');

    expect(fetchSpy).toHaveBeenCalledTimes(1);
    expect(fetchSpy.mock.calls[0][0]).toContain('http://localhost:4000');
  });
});
