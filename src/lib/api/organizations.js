import { getApiClient } from './client';

// Organisations are a server concept the client never surfaced: `GET /organizations`
// (Beaver-Sync `src/routes/organizations.js:65`), its members, invites, plan and
// seats all exist, and no page read them. These calls are what the Organisation
// settings page uses.
//
// An organisation's `nameEncrypted` is sealed to an org key that only exists as a
// per-account envelope (`GET /organizations` returns `wrappedKey`); this build
// cannot unwrap it (that envelope has no client implementation yet), so the page
// shows the `slug` the server did issue — the one plaintext identifier — rather
// than the ciphertext, which would read as a garbled name.

export async function getOrganizations({ baseUrl, signal } = {}) {
  const client = getApiClient(baseUrl);
  const raw = await client.get('/organizations', { signal });
  return Array.isArray(raw) ? raw : [];
}

export async function getOrganizationMembers(id, { baseUrl, signal } = {}) {
  const client = getApiClient(baseUrl);
  const raw = await client.get(`/organizations/${id}/members`, { signal });
  return Array.isArray(raw) ? raw : [];
}

export async function getOrganizationInvites(id, { baseUrl, signal } = {}) {
  const client = getApiClient(baseUrl);
  const raw = await client.get(`/organizations/${id}/invite`, { signal });
  return Array.isArray(raw?.invites) ? raw.invites : [];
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
  { email, role = 'member', requireApproval = false, maxUses = 0, expiresIn } = {},
  { baseUrl, signal } = {}
) {
  const client = getApiClient(baseUrl);
  const body = { role, requireApproval, maxUses };
  if (email) body.email = email;
  if (expiresIn) body.expiresIn = expiresIn;
  return client.post(`/organizations/${id}/invite`, body, { signal });
}

export async function revokeOrganizationInvite(id, token, { baseUrl, signal } = {}) {
  const client = getApiClient(baseUrl);
  return client.delete(`/organizations/${id}/invite/${token}`, { signal });
}

export async function changeOrganizationMemberRole(
  id,
  accountId,
  role,
  { baseUrl, signal } = {}
) {
  const client = getApiClient(baseUrl);
  return client.patch(`/organizations/${id}/members/${accountId}`, { role }, { signal });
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
