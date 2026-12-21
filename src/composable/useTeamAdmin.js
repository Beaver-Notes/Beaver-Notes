import { ref } from 'vue';
import { useAccountStore } from '@/store/account';
import {
  getAdminMembers,
  getAdminDevices,
  revokeSession,
  memberLookup,
  changeMemberRole,
} from '@/lib/api/admin';
import {
  addMember as apiAddMember,
  removeMember as apiRemoveMember,
  listAllWorkspaceJoinRequests,
  approveWorkspaceJoinRequest,
  denyWorkspaceJoinRequest,
  getWorkspaceActivity,
  listWorkspaceInvites,
  resendWorkspaceInvite,
  revokeWorkspaceInvite,
} from '@/lib/api/workspaces';
import {
  listAllNoteJoinRequests,
  approveNoteJoinRequest,
  denyNoteJoinRequest,
} from '@/lib/api/collaboration';

export function useTeamAdmin(workspaceId) {
  const accountStore = useAccountStore();

  function activeBaseUrl() {
    return accountStore.serverUrl;
  }

  // Accept a static id or a getter so callers can recompute when the active
  // workspace changes instead of capturing a stale id at setup time.
  function resolveWorkspaceId() {
    return typeof workspaceId === 'function' ? workspaceId() : workspaceId;
  }

  const members = ref([]);
  const devices = ref([]);
  const sessions = ref([]);
  const auditLogs = ref([]);
  const activityLogs = auditLogs;
  const workspaceInvites = ref([]);
  // Pending require-approval join requests the caller can act on, from both
  // workspace links (`type: 'workspace'`) and note links (`type: 'note'`).
  const joinRequests = ref([]);
  const loading = ref(false);
  const error = ref('');

  async function loadMembers() {
    const id = resolveWorkspaceId();
    if (!id) return;
    loading.value = true;
    error.value = '';
    try {
      const res = await getAdminMembers(id, { baseUrl: activeBaseUrl() });
      members.value = res?.members ?? [];
    } catch (err) {
      error.value = err?.message || 'Failed to load members';
      throw err;
    } finally {
      loading.value = false;
    }
  }

  async function loadDevices() {
    const id = resolveWorkspaceId();
    if (!id) return;
    loading.value = true;
    error.value = '';
    try {
      const res = await getAdminDevices(id, { baseUrl: activeBaseUrl() });
      devices.value = res?.devices ?? [];
      sessions.value = res?.sessions ?? [];
    } catch (err) {
      error.value = err?.message || 'Failed to load devices';
      throw err;
    } finally {
      loading.value = false;
    }
  }

  async function loadAudit() {
    const id = resolveWorkspaceId();
    if (!id) return;
    loading.value = true;
    error.value = '';
    try {
      const res = await getWorkspaceActivity(id, { baseUrl: activeBaseUrl() });
      auditLogs.value = Array.isArray(res?.activity) ? res.activity : [];
    } catch (err) {
      error.value = err?.message || 'Failed to load activity';
      throw err;
    } finally {
      loading.value = false;
    }
  }

  async function loadInvites() {
    const id = resolveWorkspaceId();
    if (!id) return;
    error.value = '';
    try {
      workspaceInvites.value = await listWorkspaceInvites(id, { baseUrl: activeBaseUrl() });
    } catch (err) {
      error.value = err?.message || 'Failed to load invites';
      throw err;
    }
  }

  async function resendInvite(inviteId) {
    const id = resolveWorkspaceId();
    if (!id || !inviteId) return;
    error.value = '';
    try {
      await resendWorkspaceInvite(id, inviteId, { baseUrl: activeBaseUrl() });
      await loadInvites();
    } catch (err) {
      error.value = err?.message || 'Failed to resend invite';
      throw err;
    }
  }

  async function revokeInvite(inviteId) {
    const id = resolveWorkspaceId();
    if (!id || !inviteId) return;
    error.value = '';
    try {
      await revokeWorkspaceInvite(id, inviteId, { baseUrl: activeBaseUrl() });
      await loadInvites();
    } catch (err) {
      error.value = err?.message || 'Failed to revoke invite';
      throw err;
    }
  }

  async function addMemberByEmail(usernameOrEmail, role = 'editor', { requireApproval = false } = {}) {
    const identifier = (usernameOrEmail ?? '').trim();
    if (!identifier) {
      throw new Error('Enter an email or username.');
    }
    const isEmail = /\S+@\S+\.\S+/.test(identifier);
    const query = isEmail
      ? { email: identifier.toLowerCase() }
      : { username: identifier.toLowerCase() };
    const lookup = await memberLookup(resolveWorkspaceId(), query, { baseUrl: activeBaseUrl() });
    if (!lookup?.found) {
      throw new Error('No Beaver account found with that email or username.');
    }
    if (lookup.alreadyMember) {
      throw new Error('That user is already a member of this workspace.');
    }

    // The add-member endpoint provisions a token invite the invitee accepts via
    // `beaver-notes://join/<token>` (see the backend invite/join flow). The
    // workspace key envelope for the new member is NOT wrapped client-side here:
    // `POST /workspaces/:id/members` accepts no wrapped key/recipients, so there
    // is no target device set yet. Once the invitee joins, a key-holding member's
    // next workspace fetch re-wraps for every device `/workspaces/:id/public-keys`
    // reports `hasEnvelope: false` (see autoProvisionPendingKeys).
    const options = { baseUrl: activeBaseUrl() };
    if (requireApproval) options.requireApproval = true;
    return apiAddMember(resolveWorkspaceId(), identifier, role, options);
  }

  async function generateInviteLink(usernameOrEmail, role = 'editor', { requireApproval = false } = {}) {
    const identifier = (usernameOrEmail ?? '').trim();
    if (!identifier) {
      throw new Error('Enter an email or username.');
    }
    const options = { baseUrl: activeBaseUrl() };
    if (requireApproval) options.requireApproval = true;
    const res = await apiAddMember(resolveWorkspaceId(), identifier, role, options);
    // Workspace invites use the `join-ws/` discriminator so the deep-link
    // handler routes them to the workspace-join endpoint; note invites keep
    // `join/`. Without the discriminator a workspace token was misrouted to
    // `POST /collaboration/join/:token` and failed.
    const base = String(activeBaseUrl() || '').replace(/\/+$/, '');
    const inviteUrl = res?.inviteUrl
      || (res?.token ? `${base}/join-ws/${encodeURIComponent(res.token)}` : null);
    return { ...res, inviteUrl };
  }

  async function changeRole(userId, role) {
    error.value = '';
    try {
      await changeMemberRole(resolveWorkspaceId(), userId, role, { baseUrl: activeBaseUrl() });
      const m = members.value.find((x) => x.userId === userId);
      if (m) m.role = role;
    } catch (err) {
      error.value = err?.message || 'Failed to change role';
      throw err;
    }
  }

  async function loadJoinRequests() {
    error.value = '';
    try {
      const [workspaceRequests, noteRequests] = await Promise.all([
        listAllWorkspaceJoinRequests({ baseUrl: activeBaseUrl() }),
        listAllNoteJoinRequests({ baseUrl: activeBaseUrl() }),
      ]);
      joinRequests.value = [
        ...workspaceRequests.map((r) => ({ ...r, type: 'workspace' })),
        ...noteRequests.map((r) => ({ ...r, type: 'note' })),
      ];
    } catch (err) {
      error.value = err?.message || 'Failed to load join requests';
      throw err;
    }
  }

  async function approveJoinRequest(request) {
    error.value = '';
    try {
      if (request.type === 'note') {
        await approveNoteJoinRequest(request.id, { baseUrl: activeBaseUrl() });
      } else {
        await approveWorkspaceJoinRequest(request.id, { baseUrl: activeBaseUrl() });
        await loadMembers();
      }
      joinRequests.value = joinRequests.value.filter((r) => r.id !== request.id);
    } catch (err) {
      error.value = err?.message || 'Failed to approve request';
      throw err;
    }
  }

  async function denyJoinRequest(request) {
    error.value = '';
    try {
      if (request.type === 'note') {
        await denyNoteJoinRequest(request.id, { baseUrl: activeBaseUrl() });
      } else {
        await denyWorkspaceJoinRequest(request.id, { baseUrl: activeBaseUrl() });
      }
      joinRequests.value = joinRequests.value.filter((r) => r.id !== request.id);
    } catch (err) {
      error.value = err?.message || 'Failed to deny request';
      throw err;
    }
  }

  async function removeMember(userId) {
    error.value = '';
    try {
      await apiRemoveMember(resolveWorkspaceId(), userId, { baseUrl: activeBaseUrl() });
      members.value = members.value.filter((x) => x.userId !== userId);
    } catch (err) {
      error.value = err?.message || 'Failed to remove member';
      throw err;
    }
  }

  async function revoke(hash) {
    error.value = '';
    try {
      await revokeSession(hash, { baseUrl: activeBaseUrl() });
      sessions.value = sessions.value.filter((s) => s.idHash !== hash);
    } catch (err) {
      error.value = err?.message || 'Failed to revoke session';
      throw err;
    }
  }

  return {
    members,
    devices,
    sessions,
    auditLogs,
    activityLogs,
    workspaceInvites,
    joinRequests,
    loading,
    error,
    loadMembers,
    loadDevices,
    loadAudit,
    loadActivity: loadAudit,
    loadInvites,
    resendInvite,
    revokeInvite,
    loadJoinRequests,
    approveJoinRequest,
    denyJoinRequest,
    addMemberByEmail,
    generateInviteLink,
    changeRole,
    removeMember,
    revoke,
    revokeSession: revoke,
  };
}
