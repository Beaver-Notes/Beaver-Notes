import { getApiClient } from './client';

// Cross-instance admin management policies. The server owns validation and
// persistence; the client sends only the allowlisted shape it edited.

function requireId(id, label) {
  const value = typeof id === 'string' ? id.trim() : '';
  if (!value) throw new Error(`${label} id is required.`);
  return encodeURIComponent(value);
}

function policyBody({ policy, locked, revision } = {}) {
  const rawPolicy = policy && typeof policy === 'object' ? policy : {};
  const clean = {};
  for (const [key, value] of Object.entries(rawPolicy)) {
    if (typeof value === 'string' && !value.trim()) continue;
    clean[key] = value;
  }
  const rawLocked = locked && typeof locked === 'object' ? locked : {};
  const lockedList = Object.entries(rawLocked)
    .filter(([key, value]) => value === true && Object.prototype.hasOwnProperty.call(clean, key))
    .map(([key]) => key)
    .sort();
  return { policy: clean, locked: lockedList, revision };
}

export async function getOrganizationPolicy(id, { baseUrl, signal } = {}) {
  const client = getApiClient(baseUrl);
  return client.get(`/organizations/${requireId(id, 'Organisation')}/policy`, { signal });
}

export async function updateOrganizationPolicy(
  id,
  { policy, locked, revision } = {},
  { baseUrl, signal } = {}
) {
  const client = getApiClient(baseUrl);
  return client.put(
    `/organizations/${requireId(id, 'Organisation')}/policy`,
    policyBody({ policy, locked, revision }),
    { signal }
  );
}

export async function getWorkspacePolicy(id, { baseUrl, signal } = {}) {
  const client = getApiClient(baseUrl);
  return client.get(`/workspaces/${requireId(id, 'Workspace')}/policy`, { signal });
}

export async function updateWorkspacePolicy(
  id,
  { policy, locked, revision } = {},
  { baseUrl, signal } = {}
) {
  const client = getApiClient(baseUrl);
  return client.put(
    `/workspaces/${requireId(id, 'Workspace')}/policy`,
    policyBody({ policy, locked, revision }),
    { signal }
  );
}

export async function getOrganizationEffectivePolicy(id, { baseUrl, signal } = {}) {
  const client = getApiClient(baseUrl);
  return client.get(`/organizations/${requireId(id, 'Organisation')}/effective-policy`, {
    signal,
  });
}

export async function getWorkspaceEffectivePolicy(id, { baseUrl, signal } = {}) {
  const client = getApiClient(baseUrl);
  return client.get(`/workspaces/${requireId(id, 'Workspace')}/effective-policy`, {
    signal,
  });
}
