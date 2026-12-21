import { getApiClient } from './client';
import { createRequestCoalescer } from './single-flight';

const coalesce = createRequestCoalescer();

// Organisations are a server concept the client never surfaced: `GET /organizations`
// (Beaver-Sync `src/routes/organizations.js:65`), its members, invites, plan and
// seats all exist, and no page read them. These calls are what the Organisation
// settings page uses.
//
// An organisation's `nameEncrypted` is sealed to an org key that only exists as a
// per-account envelope (`GET /organizations` returns `wrappedKey`). The client
// unwraps that envelope in `src/lib/organization-names.js` and shows the
// readable name; an org with no envelope falls back to its slug, never to the
// ciphertext, which would read as a garbled name.

export async function getOrganizations({ baseUrl, signal } = {}) {
  const run = async () => {
    const client = getApiClient(baseUrl);
    const raw = await client.get('/organizations', { signal });
    return Array.isArray(raw) ? raw : [];
  };
  return signal ? run() : coalesce(baseUrl || '', run);
}

export async function getOrganizationMembers(id, { baseUrl, signal } = {}) {
  const run = async () => {
    const client = getApiClient(baseUrl);
    const raw = await client.get(`/organizations/${id}/members`, { signal });
    return Array.isArray(raw) ? raw : [];
  };
  return signal ? run() : coalesce(`${baseUrl || ''}|members|${id}`, run);
}

const SAFE_INVITE_METADATA_KEYS = [
  'id',
  'role',
  'requireApproval',
  'maxUses',
  'usedCount',
  'expiresAt',
  'createdAt',
  'durationDays',
];

function safeInviteMetadata(raw) {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
  const out = {};
  for (const key of SAFE_INVITE_METADATA_KEYS) {
    if (raw[key] !== undefined) out[key] = raw[key];
  }
  return out.id !== undefined || out.role !== undefined ? out : null;
}

export async function getOrganizationInvites(id, { baseUrl, signal } = {}) {
  const client = getApiClient(baseUrl);
  const raw = await client.get(`/organizations/${id}/invite`, { signal });
  if (!Array.isArray(raw?.invites)) return [];
  return raw.invites.map(safeInviteMetadata).filter(Boolean);
}

// SC-3-01: seats are written by billing only, and a plan upgrade needs payment,
// so this is read-only from the owner's side (only a downgrade to free is
// accepted by the server).
export async function getOrganizationSubscription(id, { baseUrl, signal } = {}) {
  const client = getApiClient(baseUrl);
  return client.get(`/organizations/${id}/subscription`, { signal });
}

export async function inviteToOrganization(
  id,
  {
    email,
    role = 'member',
    requireApproval = false,
    maxUses = 0,
    expiresIn,
    durationDays,
  } = {},
  { baseUrl, signal } = {}
) {
  const client = getApiClient(baseUrl);
  const body = { role, requireApproval, maxUses };
  if (email) body.email = email;
  if (expiresIn) body.expiresIn = expiresIn;
  if (durationDays !== undefined && durationDays !== null) {
    body.durationDays = durationDays;
  }
  const raw = await client.post(`/organizations/${id}/invite`, body, { signal });
  const inviteSource =
    raw?.invite && typeof raw.invite === 'object' && !Array.isArray(raw.invite)
      ? raw.invite
      : raw;
  const invite = safeInviteMetadata({
    ...inviteSource,
    ...(inviteSource?.id === undefined && raw?.id !== undefined ? { id: raw.id } : {}),
  });
  const token =
    typeof raw?.token === 'string'
      ? raw.token
      : typeof raw?.invite?.token === 'string'
        ? raw.invite.token
        : null;
  const inviteUrl =
    typeof raw?.inviteUrl === 'string'
      ? raw.inviteUrl
      : typeof raw?.invite?.inviteUrl === 'string'
        ? raw.invite.inviteUrl
        : null;
  return { token, invite, inviteUrl };
}

export async function revokeOrganizationInvite(id, token, { baseUrl, signal } = {}) {
  const client = getApiClient(baseUrl);
  return client.delete(`/organizations/${id}/invite/${token}`, { signal });
}

export async function changeOrganizationMemberRole(
  id,
  accountId,
  role,
  { baseUrl, signal, expiresAt } = {}
) {
  const client = getApiClient(baseUrl);
  const body = { role };
  if (expiresAt !== undefined) body.expiresAt = expiresAt;
  return client.patch(
    `/organizations/${encodeURIComponent(id)}/members/${encodeURIComponent(accountId)}`,
    body,
    { signal }
  );
}

// Direct add (existing account) with optional temporary-member expiry.
export async function addOrganizationMember(
  id,
  { accountId, email, username, role = 'member', expiresAt } = {},
  { baseUrl, signal } = {}
) {
  const client = getApiClient(baseUrl);
  const body = { role };
  if (accountId) body.accountId = accountId;
  if (email) body.email = email;
  if (username) body.username = username;
  if (expiresAt !== undefined) body.expiresAt = expiresAt;
  return client.post(
    `/organizations/${encodeURIComponent(id)}/members`,
    body,
    { signal }
  );
}

export async function removeOrganizationMember(id, accountId, { baseUrl, signal } = {}) {
  const client = getApiClient(baseUrl);
  return client.delete(`/organizations/${id}/members/${accountId}`, { signal });
}

// Leaving is the member's own off-boarding path; the server drops the same
// workspace grants and key envelopes an admin removal does
// (`src/routes/organizations.js:347`), so the notes become unreachable here.
export async function leaveOrganization(id, { baseUrl, signal } = {}) {
  const client = getApiClient(baseUrl);
  return client.post(`/organizations/${id}/leave`, {}, { signal });
}

export async function joinOrganization(token, { baseUrl, signal } = {}) {
  const client = getApiClient(baseUrl);
  return client.post(`/organizations/join/${encodeURIComponent(token)}`, {}, { signal });
}

// Option A: an organisation's name is sealed to an org key, wrapped per member.
// These are the two calls that carry it: the public keys to wrap for a member
// who has none yet, and the add-only key publish.
export async function getOrganizationPublicKeys(id, { baseUrl, signal } = {}) {
  const run = async () => {
    const client = getApiClient(baseUrl);
    return client.get(`/organizations/${id}/public-keys`, { signal });
  };
  return signal ? run() : coalesce(`${baseUrl || ''}|public-keys|${id}`, run);
}

export async function addOrganizationKeys(id, recipients, { baseUrl, signal } = {}) {
  const client = getApiClient(baseUrl);
  return client.post(`/organizations/${id}/keys`, { recipients }, { signal });
}

export async function updateOrganization(id, changes, { baseUrl, signal } = {}) {
  const client = getApiClient(baseUrl);
  return client.patch(`/organizations/${id}`, changes, { signal });
}

export async function deleteOrganization(id, { baseUrl, signal } = {}) {
  const client = getApiClient(baseUrl);
  return client.delete(`/organizations/${id}`, { signal });
}

export async function getOrganizationWorkspaceAccess(id, { baseUrl, signal } = {}) {
  const client = getApiClient(baseUrl);
  const raw = await client.get(`/organizations/${encodeURIComponent(id)}/workspace-access`, { signal });
  return {
    workspaces: Array.isArray(raw?.workspaces) ? raw.workspaces : [],
    members: Array.isArray(raw?.members) ? raw.members : [],
  };
}

export async function grantOrganizationWorkspaceAccess(
  id,
  workspaceId,
  accountId,
  role,
  { baseUrl, signal } = {}
) {
  const client = getApiClient(baseUrl);
  return client.put(
    `/organizations/${encodeURIComponent(id)}/workspaces/${encodeURIComponent(workspaceId)}/members/${encodeURIComponent(accountId)}`,
    { role },
    { signal }
  );
}

export async function revokeOrganizationWorkspaceAccess(
  id,
  workspaceId,
  accountId,
  { baseUrl, signal } = {}
) {
  const client = getApiClient(baseUrl);
  return client.delete(
    `/organizations/${encodeURIComponent(id)}/workspaces/${encodeURIComponent(workspaceId)}/members/${encodeURIComponent(accountId)}`,
    { signal }
  );
}

export async function getOrganizationActivity(id, { baseUrl, signal, query } = {}) {
  const client = getApiClient(baseUrl);
  const raw = await client.get(`/organizations/${encodeURIComponent(id)}/activity`, {
    signal,
    query,
  });
  return {
    activity: Array.isArray(raw?.activity) ? raw.activity : [],
  };
}

export async function setOrganizationWorkspaceDefault(
  id,
  workspaceId,
  isDefault,
  { baseUrl, signal } = {}
) {
  const client = getApiClient(baseUrl);
  return client.put(
    `/organizations/${encodeURIComponent(id)}/workspaces/${encodeURIComponent(workspaceId)}/default`,
    { isDefault: isDefault === true },
    { signal }
  );
}

export async function getOrganizationAdminRoles(id, { baseUrl, signal } = {}) {
  const client = getApiClient(baseUrl);
  const raw = await client.get(`/organizations/${encodeURIComponent(id)}/admin-roles`, {
    signal,
  });
  return Array.isArray(raw?.roles) ? raw.roles : [];
}

export async function createOrganizationAdminRole(
  id,
  { name, permissions } = {},
  { baseUrl, signal } = {}
) {
  const client = getApiClient(baseUrl);
  return client.post(
    `/organizations/${encodeURIComponent(id)}/admin-roles`,
    { name, permissions: Array.isArray(permissions) ? permissions : [] },
    { signal }
  );
}

export async function updateOrganizationAdminRole(
  id,
  roleId,
  { name, permissions } = {},
  { baseUrl, signal } = {}
) {
  const client = getApiClient(baseUrl);
  return client.patch(
    `/organizations/${encodeURIComponent(id)}/admin-roles/${encodeURIComponent(roleId)}`,
    { name, permissions: Array.isArray(permissions) ? permissions : [] },
    { signal }
  );
}

export async function deleteOrganizationAdminRole(id, roleId, { baseUrl, signal } = {}) {
  const client = getApiClient(baseUrl);
  return client.delete(
    `/organizations/${encodeURIComponent(id)}/admin-roles/${encodeURIComponent(roleId)}`,
    { signal }
  );
}

export async function setOrganizationMemberAdminRoles(
  id,
  accountId,
  roleIds,
  { baseUrl, signal } = {}
) {
  const client = getApiClient(baseUrl);
  return client.put(
    `/organizations/${encodeURIComponent(id)}/members/${encodeURIComponent(accountId)}/admin-roles`,
    { roleIds: Array.isArray(roleIds) ? roleIds : [] },
    { signal }
  );
}

export async function listOrganizationScimTokens(id, { baseUrl, signal } = {}) {
  const client = getApiClient(baseUrl);
  const raw = await client.get(`/organizations/${encodeURIComponent(id)}/scim/tokens`, {
    signal,
  });
  return Array.isArray(raw?.tokens) ? raw.tokens : Array.isArray(raw) ? raw : [];
}

export async function createOrganizationScimToken(
  id,
  { name } = {},
  { baseUrl, signal } = {}
) {
  const client = getApiClient(baseUrl);
  return client.post(
    `/organizations/${encodeURIComponent(id)}/scim/tokens`,
    { name },
    { signal }
  );
}

export async function deleteOrganizationScimToken(
  id,
  tokenId,
  { baseUrl, signal } = {}
) {
  const client = getApiClient(baseUrl);
  return client.delete(
    `/organizations/${encodeURIComponent(id)}/scim/tokens/${encodeURIComponent(tokenId)}`,
    { signal }
  );
}
