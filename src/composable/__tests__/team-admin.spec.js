import { describe, expect, it, vi, beforeEach } from 'vitest';

const api = vi.hoisted(() => ({
  getAdminMembers: vi.fn(),
  getAdminDevices: vi.fn(),
  getAdminAudit: vi.fn(),
  revokeSession: vi.fn(),
  memberLookup: vi.fn(),
  changeMemberRole: vi.fn(),
  addMember: vi.fn(),
  removeMember: vi.fn(),
  getWorkspaceActivity: vi.fn(),
  listWorkspaceInvites: vi.fn(),
  resendWorkspaceInvite: vi.fn(),
  revokeWorkspaceInvite: vi.fn(),
}));
vi.mock('@/lib/api/admin', () => ({
  getAdminMembers: (...args) => api.getAdminMembers(...args),
  getAdminDevices: (...args) => api.getAdminDevices(...args),
  getAdminAudit: (...args) => api.getAdminAudit(...args),
  revokeSession: (...args) => api.revokeSession(...args),
  memberLookup: (...args) => api.memberLookup(...args),
  changeMemberRole: (...args) => api.changeMemberRole(...args),
}));
vi.mock('@/lib/api/workspaces', () => ({
  addMember: (...args) => api.addMember(...args),
  removeMember: (...args) => api.removeMember(...args),
  getWorkspaceActivity: (...args) => api.getWorkspaceActivity(...args),
  listWorkspaceInvites: (...args) => api.listWorkspaceInvites(...args),
  resendWorkspaceInvite: (...args) => api.resendWorkspaceInvite(...args),
  revokeWorkspaceInvite: (...args) => api.revokeWorkspaceInvite(...args),
}));
vi.mock('@/store/account', () => ({
  useAccountStore: () => ({ serverUrl: 'https://api.test' }),
}));

import { useTeamAdmin } from '../useTeamAdmin.js';

describe('useTeamAdmin', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    api.getAdminMembers.mockResolvedValue({ workspaceId: 'w1', members: [{ userId: 'u1', role: 'editor' }] });
    api.memberLookup.mockResolvedValue({ found: true, accountId: 'u2', hasKemPublicKey: true, alreadyMember: false });
    api.addMember.mockResolvedValue({ workspaceId: 'w1', token: 'tok' });
  });

  
  
  
  it('addMemberByEmail looks up an email as email and delegates add', async () => {
    api.memberLookup.mockResolvedValue({ found: true, accountId: 'u2', hasKemPublicKey: true, alreadyMember: false });
    const admin = useTeamAdmin('w1');
    await admin.addMemberByEmail('alice@example.com', 'editor');
    expect(api.memberLookup).toHaveBeenCalledWith('w1', { email: 'alice@example.com' }, { baseUrl: 'https://api.test' });
    expect(api.addMember).toHaveBeenCalledWith('w1', 'alice@example.com', 'editor', { baseUrl: 'https://api.test' });
  });

  it('addMemberByEmail looks up a username as username', async () => {
    const admin = useTeamAdmin('w1');
    await admin.addMemberByEmail('alice', 'viewer');
    expect(api.memberLookup).toHaveBeenCalledWith('w1', { username: 'alice' }, { baseUrl: 'https://api.test' });
    expect(api.addMember).toHaveBeenCalledWith('w1', 'alice', 'viewer', { baseUrl: 'https://api.test' });
  });

  it('addMemberByEmail rejects an unknown user', async () => {
    api.memberLookup.mockResolvedValue({ found: false });
    const admin = useTeamAdmin('w1');
    await expect(admin.addMemberByEmail('ghost@example.com')).rejects.toThrow('No Beaver account found');
    expect(api.addMember).not.toHaveBeenCalled();
  });

  it('addMemberByEmail rejects an existing member', async () => {
    api.memberLookup.mockResolvedValue({ found: true, accountId: 'u2', hasKemPublicKey: true, alreadyMember: true });
    const admin = useTeamAdmin('w1');
    await expect(admin.addMemberByEmail('alice@example.com')).rejects.toThrow('already a member');
    expect(api.addMember).not.toHaveBeenCalled();
  });

  it('generateInviteLink builds an HTTPS relay URL on the API origin', async () => {
    const admin = useTeamAdmin('w1');
    const invite = await admin.generateInviteLink('alice@example.com');
    expect(invite.inviteUrl).toBe('https://api.test/join-ws/tok');
  });

  it('generateInviteLink prefers the relay URL returned by the server', async () => {
    api.addMember.mockResolvedValueOnce({
      workspaceId: 'w1',
      token: 'tok',
      inviteUrl: 'https://relay.test/join-ws/tok',
    });
    const admin = useTeamAdmin('w1');
    const invite = await admin.generateInviteLink('alice@example.com');
    expect(invite.inviteUrl).toBe('https://relay.test/join-ws/tok');
  });

  it('passes forced invite approval through for both email and link invites', async () => {
    api.memberLookup.mockResolvedValue({ found: true, accountId: 'u2', hasKemPublicKey: true, alreadyMember: false });
    const admin = useTeamAdmin('w1');
    await admin.addMemberByEmail('alice@example.com', 'editor', { requireApproval: true });
    await admin.generateInviteLink('alice@example.com', 'editor', { requireApproval: true });

    expect(api.addMember).toHaveBeenNthCalledWith(1, 'w1', 'alice@example.com', 'editor', {
      baseUrl: 'https://api.test',
      requireApproval: true,
    });
    expect(api.addMember).toHaveBeenNthCalledWith(2, 'w1', 'alice@example.com', 'editor', {
      baseUrl: 'https://api.test',
      requireApproval: true,
    });
  });

  it('loads workspace activity through the everyday activity endpoint', async () => {
    api.getWorkspaceActivity.mockResolvedValue({ activity: [{ event: 'member.added', createdAt: new Date().toISOString() }] });
    const admin = useTeamAdmin('w1');
    await admin.loadAudit();
    expect(api.getWorkspaceActivity).toHaveBeenCalledWith('w1', { baseUrl: 'https://api.test' });
    expect(admin.auditLogs.value).toHaveLength(1);
  });

  it('loads, resends and revokes workspace invites and reloads after actions', async () => {
    api.listWorkspaceInvites.mockResolvedValue([
      { id: 'i1', username: 'linus', role: 'viewer', status: 'pending' },
    ]);
    api.resendWorkspaceInvite.mockResolvedValue({});
    api.revokeWorkspaceInvite.mockResolvedValue({});
    const admin = useTeamAdmin('w1');
    await admin.loadInvites();
    expect(api.listWorkspaceInvites).toHaveBeenCalledWith('w1', { baseUrl: 'https://api.test' });
    expect(admin.workspaceInvites.value).toHaveLength(1);
    await admin.resendInvite('i1');
    expect(api.resendWorkspaceInvite).toHaveBeenCalledWith('w1', 'i1', { baseUrl: 'https://api.test' });
    expect(api.listWorkspaceInvites).toHaveBeenCalledTimes(2);
    await admin.revokeInvite('i1');
    expect(api.revokeWorkspaceInvite).toHaveBeenCalledWith('w1', 'i1', { baseUrl: 'https://api.test' });
    expect(api.listWorkspaceInvites).toHaveBeenCalledTimes(3);
  });
});
