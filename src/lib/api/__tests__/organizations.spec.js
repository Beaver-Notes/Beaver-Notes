import { beforeEach, describe, expect, it, vi } from 'vitest';

// The organisation surface: the server has had these routes all along
// (Beaver-Sync `src/routes/organizations.js`) and the client had no calls for
// them, so nothing in the UI could name an organisation, its members or its
// seats.

const get = vi.fn();
const post = vi.fn();
const patch = vi.fn();
const del = vi.fn();

vi.mock('@/lib/api/client', () => ({
  getApiClient: () => ({ get, post, patch, delete: del }),
}));

import {
  getOrganizations,
  getOrganizationMembers,
  getOrganizationInvites,
  getOrganizationSubscription,
  inviteToOrganization,
  revokeOrganizationInvite,
  changeOrganizationMemberRole,
  removeOrganizationMember,
  leaveOrganization,
} from '../organizations.js';

describe('organisation API', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    get.mockResolvedValue([]);
    post.mockResolvedValue({});
    patch.mockResolvedValue({});
    del.mockResolvedValue({});
  });

  it('reads the organisations the account belongs to', async () => {
    get.mockResolvedValue([{ id: 'o1', slug: 'acme', role: 'member' }]);

    const orgs = await getOrganizations({ baseUrl: 'https://api.test' });

    expect(get).toHaveBeenCalledWith('/organizations', { signal: undefined });
    expect(orgs).toEqual([{ id: 'o1', slug: 'acme', role: 'member' }]);
  });

  it('reads members, invites and the plan of one organisation', async () => {
    get.mockImplementation(async (path) => {
      if (path.endsWith('/members')) return [{ accountId: 'a1', role: 'owner' }];
      if (path.endsWith('/invite')) return { invites: [{ id: 'i1', role: 'member' }] };
      return { plan: 'team', seats: 3 };
    });

    expect(await getOrganizationMembers('o1')).toEqual([{ accountId: 'a1', role: 'owner' }]);
    // The route wraps its list in `{ invites }`; a caller reading the body
    // directly would iterate the envelope's keys.
    expect(await getOrganizationInvites('o1')).toEqual([{ id: 'i1', role: 'member' }]);
    expect(await getOrganizationSubscription('o1')).toEqual({ plan: 'team', seats: 3 });
  });

  it('never sends a client-chosen seat count', async () => {
    // SC-3-01: seats come from billing, and an upgrade needs payment, so the
    // only subscription write is a downgrade. This module only reads it.
    await getOrganizationSubscription('o1');
    expect(patch).not.toHaveBeenCalled();
  });

  it('invites by email without inventing a wrapped key', async () => {
    await inviteToOrganization('o1', { email: 'b@test.test', role: 'member' });

    expect(post).toHaveBeenCalledWith(
      '/organizations/o1/invite',
      { role: 'member', requireApproval: false, maxUses: 0, email: 'b@test.test' },
      { signal: undefined },
    );
  });

  it('revokes an invite by its token', async () => {
    await revokeOrganizationInvite('o1', 'tok-1');

    expect(del).toHaveBeenCalledWith('/organizations/o1/invite/tok-1', {
      signal: undefined,
    });
  });

  it('sends the role change and the removal to their own routes', async () => {
    await changeOrganizationMemberRole('o1', 'a2', 'admin');
    await removeOrganizationMember('o1', 'a2');

    expect(patch).toHaveBeenCalledWith(
      '/organizations/o1/members/a2',
      { role: 'admin' },
      { signal: undefined },
    );
    expect(del).toHaveBeenCalledWith('/organizations/o1/members/a2', { signal: undefined });
  });

  it('leaves through the member path, not the admin removal', async () => {
    // The server drops the same grants on `/leave` as on an admin removal
    // (`organizations.js:347`); a self-removal is refused by the other route.
    await leaveOrganization('o1');

    expect(post).toHaveBeenCalledWith('/organizations/o1/leave', {}, { signal: undefined });
    expect(del).not.toHaveBeenCalled();
  });
});
