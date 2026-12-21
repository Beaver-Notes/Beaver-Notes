import { getApiClient } from './client';
import { normalizeAccountResponse } from './types';
import { getActiveAccountId } from '@/lib/accounts-index';

// Boot has several independent callers (auth hydrate, shell init, keypair
// publish follow-ups, cloud key registration). Share one normalized GET for a
// short window so they do not each fetch the same account; keypair publishes
// invalidate the cache so the new public key is visible immediately.
const ACCOUNT_CACHE_TTL_MS = 1000;
let accountCache = new Map();

export function clearAccountRequestCache() {
  accountCache.clear();
}

function getClient(baseUrl) {
  return getApiClient(baseUrl ? { baseUrl } : undefined);
}

export async function getAccount({ baseUrl, signal } = {}) {
  if (signal) {
    const raw = await getClient(baseUrl).get('/account', { signal });
    return normalizeAccountResponse(raw);
  }
  const key = `${baseUrl || ''}|${getActiveAccountId() || ''}`;
  const cached = accountCache.get(key);
  if (cached && Date.now() - cached.at < ACCOUNT_CACHE_TTL_MS) {
    return cached.promise;
  }
  const entry = { at: Date.now(), promise: null };
  entry.promise = (async () => {
    const raw = await getClient(baseUrl).get('/account');
    return normalizeAccountResponse(raw);
  })();
  accountCache.set(key, entry);
  try {
    return await entry.promise;
  } catch (err) {
    if (accountCache.get(key) === entry) accountCache.delete(key);
    throw err;
  }
}

export async function updateUsername(username, { baseUrl, signal } = {}) {
  const client = getClient(baseUrl);
  return client.patch('/account/username', { username }, { signal });
}

export async function deleteAccount(password, workspaceActions = [], { baseUrl, signal } = {}) {
  const client = getClient(baseUrl);
  return client.delete('/account', {
    body: { password, workspaceActions },
    signal,
  });
}

export async function getAccountDeletionPreview({ baseUrl, signal } = {}) {
  const client = getClient(baseUrl);
  return client.get('/account/deletion-preview', { signal });
}

export async function deleteDevice(deviceId, { baseUrl, signal } = {}) {
  const client = getClient(baseUrl);
  return client.delete(`/account/devices/${encodeURIComponent(deviceId)}`, {
    signal,
  });
}

export async function getAccountExport({ baseUrl, signal } = {}) {
  const client = getClient(baseUrl);
  return client.get('/account/export', { signal });
}

export async function generateRecoveryCode({ baseUrl, signal } = {}) {
  const client = getClient(baseUrl);
  return client.post('/account/recovery-code', {}, { signal });
}

export async function requestEmailVerification({ baseUrl, signal } = {}) {
  const client = getClient(baseUrl);
  return client.post('/account/verify-email/request', {}, { signal });
}

export async function confirmEmailVerification(token, { baseUrl, signal } = {}) {
  const client = getClient(baseUrl);
  return client.post('/account/verify-email/confirm', { token }, { signal, auth: false });
}

export async function changePassword(currentPassword, newPassword, { baseUrl, signal } = {}) {
  const client = getClient(baseUrl);
  return client.patch('/account/password', { currentPassword, newPassword }, { signal });
}
