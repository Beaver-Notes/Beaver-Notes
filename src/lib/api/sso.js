import { getApiClient } from './client';
import { normalizeAccountResponse } from './types';

function getClient(baseUrl) {
  return getApiClient(baseUrl ? { baseUrl } : undefined);
}

export async function listSsoConfigs(workspaceId, { baseUrl, signal } = {}) {
  const client = getClient(baseUrl);
  const raw = await client.get(`/workspaces/${encodeURIComponent(workspaceId)}/sso`, { signal });
  return raw?.configs ?? [];
}

export async function createSsoConfig(workspaceId, data, { baseUrl, signal } = {}) {
  const client = getClient(baseUrl);
  const raw = await client.post(`/workspaces/${encodeURIComponent(workspaceId)}/sso`, data, { signal });
  return raw?.config ?? null;
}

export async function updateSsoConfig(workspaceId, configId, data, { baseUrl, signal } = {}) {
  const client = getClient(baseUrl);
  const raw = await client.patch(`/workspaces/${encodeURIComponent(workspaceId)}/sso/${encodeURIComponent(configId)}`, data, { signal });
  return raw?.config ?? null;
}

export async function deleteSsoConfig(workspaceId, configId, { baseUrl, signal } = {}) {
  const client = getClient(baseUrl);
  await client.delete(`/workspaces/${encodeURIComponent(workspaceId)}/sso/${encodeURIComponent(configId)}`, { signal });
}

export async function listOrganizationSsoConfigs(orgId, { baseUrl, signal } = {}) {
  const client = getClient(baseUrl);
  const raw = await client.get(`/organizations/${encodeURIComponent(orgId)}/sso`, { signal });
  return raw?.configs ?? [];
}

export async function createOrganizationSsoConfig(orgId, data, { baseUrl, signal } = {}) {
  const client = getClient(baseUrl);
  const raw = await client.post(`/organizations/${encodeURIComponent(orgId)}/sso`, data, { signal });
  return raw?.config ?? null;
}

export async function updateOrganizationSsoConfig(orgId, configId, data, { baseUrl, signal } = {}) {
  const client = getClient(baseUrl);
  const raw = await client.patch(
    `/organizations/${encodeURIComponent(orgId)}/sso/${encodeURIComponent(configId)}`,
    data,
    { signal }
  );
  return raw?.config ?? null;
}

export async function deleteOrganizationSsoConfig(orgId, configId, { baseUrl, signal } = {}) {
  const client = getClient(baseUrl);
  await client.delete(`/organizations/${encodeURIComponent(orgId)}/sso/${encodeURIComponent(configId)}`, { signal });
}

// Short aliases for callers/tests that use the org abbreviation.
export const listOrgSsoConfigs = listOrganizationSsoConfigs;
export const createOrgSsoConfig = createOrganizationSsoConfig;
export const updateOrgSsoConfig = updateOrganizationSsoConfig;
export const deleteOrgSsoConfig = deleteOrganizationSsoConfig;

function apiBase(baseUrl) {
  return String(baseUrl || '').trim().replace(/\/+$/, '');
}

async function readJson(res) {
  const data = await res.json().catch(() => null);
  if (!res.ok) {
    const err = new Error(data?.message || data?.error || `Request failed (${res.status})`);
    err.status = res.status;
    throw err;
  }
  return data || {};
}

export async function exchangeSsoCode(code, { baseUrl } = {}) {
  const res = await fetch(`${apiBase(baseUrl)}/auth/sso/exchange`, {
    method: 'POST',
    headers: { Accept: 'application/json', 'Content-Type': 'application/json' },
    body: JSON.stringify({ code }),
  });
  return readJson(res);
}

export async function fetchSsoAccount(token, { baseUrl } = {}) {
  const res = await fetch(`${apiBase(baseUrl)}/account`, {
    headers: { Accept: 'application/json', Authorization: `Bearer ${token}` },
  });
  return normalizeAccountResponse(await readJson(res));
}

export async function completeSsoSignIn(code, { baseUrl, performSignIn } = {}) {
  if (typeof code !== 'string' || code.length < 16) {
    throw new Error('Invalid SSO code.');
  }
  const tokens = await exchangeSsoCode(code, { baseUrl });
  const token = tokens?.token || tokens?.sessionToken;
  if (!token) throw new Error('SSO exchange returned no session.');
  const account = await fetchSsoAccount(token, { baseUrl });
  await performSignIn({
    token,
    sessionToken: tokens.sessionToken || token,
    refreshToken: tokens.refreshToken || null,
    user: account.profile,
    subscription: account.subscription,
    persist: true,
  });
  return account;
}
