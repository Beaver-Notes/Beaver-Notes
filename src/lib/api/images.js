import { getApiClient } from './client';
import { loadSessionToken } from '@/lib/account-storage';
import { getActiveAccountId } from '@/lib/accounts-index';

const JPEG = 'image/jpeg';

function normalizeKind(kind) {
  const value = String(kind || '').toLowerCase();
  if (value === 'account') return 'account';
  if (value === 'workspace') return 'workspace';
  if (value === 'organization' || value === 'organisation' || value === 'org') {
    return 'organization';
  }
  throw new Error('Unknown image target.');
}

function pathFor(kind, id, method = 'GET') {
  const target = normalizeKind(kind);
  const encoded = id ? encodeURIComponent(id) : '';
  if (target === 'account') {
    if (method === 'GET') {
      if (!encoded) throw new Error('Account id is required.');
      return `/accounts/${encoded}/image`;
    }
    return '/account/image';
  }
  if (!encoded) throw new Error(`${target === 'workspace' ? 'Workspace' : 'Organisation'} id is required.`);
  if (target === 'workspace') return `/workspaces/${encoded}/image`;
  return `/organizations/${encoded}/image`;
}

const objectUrlCache = new Map();
const inFlightObjectUrls = new Map();
let objectUrlGeneration = 0;

function revokeUrl(url) {
  try {
    if (url && typeof URL !== 'undefined' && typeof URL.revokeObjectURL === 'function') {
      URL.revokeObjectURL(url);
    }
  } catch {
    // Best-effort cleanup.
  }
}

export function clearImageObjectUrls() {
  clearImageObjectUrlCache();
}

export function clearImageObjectUrlCache() {
  objectUrlGeneration += 1;
  inFlightObjectUrls.clear();
  for (const entry of objectUrlCache.values()) revokeUrl(entry.url);
  objectUrlCache.clear();
}

function invalidateImageObjectUrl(kind, id) {
  let target;
  try {
    target = normalizeKind(kind);
  } catch {
    return;
  }
  const wanted = id ? String(id) : null;
  for (const [key, entry] of objectUrlCache.entries()) {
    if (entry.kind !== target) continue;
    if (wanted && entry.id !== wanted) continue;
    revokeUrl(entry.url);
    objectUrlCache.delete(key);
  }
}

async function getImageBinary(kind, id, { baseUrl, accountId } = {}) {
  const target = normalizeKind(kind);
  const activeId = getActiveAccountId();
  const account = accountId ?? activeId ?? '';
  const token = await loadSessionToken(account).catch(() => null);
  if (!token) return null;
  const client = getApiClient(baseUrl);
  const path = pathFor(target, id, 'GET');
  try {
    if (!accountId || accountId === activeId) {
      return await client.getBinary(path);
    }
    const response = await fetch(`${client.baseUrl}${path}`, {
      method: 'GET',
      headers: { Accept: 'image/*', Authorization: `Bearer ${token}` },
      credentials: 'omit',
    });
    if (response.status === 404) return null;
    if (!response.ok) {
      const error = new Error(`Request failed with status ${response.status}`);
      error.status = response.status;
      throw error;
    }
    return new Uint8Array(await response.arrayBuffer());
  } catch (err) {
    if (err?.status === 404) return null;
    throw err;
  }
}

export async function uploadImage(kind, id, blob, { baseUrl, signal } = {}) {
  if (!blob) throw new Error('Choose an image.');
  const target = normalizeKind(kind);
  const client = getApiClient(baseUrl);
  const res = await client.put(pathFor(target, id, 'PUT'), blob, {
    contentType: JPEG,
    signal,
  });
  invalidateImageObjectUrl(target, target === 'account' ? null : id);
  return res;
}

export async function removeImage(kind, id, { baseUrl, signal } = {}) {
  const target = normalizeKind(kind);
  const client = getApiClient(baseUrl);
  const res = await client.delete(pathFor(target, id, 'DELETE'), { signal });
  invalidateImageObjectUrl(target, target === 'account' ? null : id);
  return res;
}

export function uploadAccountImage(blob, options = {}) {
  return uploadImage('account', null, blob, options);
}
export function deleteAccountImage(options = {}) {
  return removeImage('account', null, options);
}
export function getAccountImageBinary(accountId, options = {}) {
  return getImageBinary('account', accountId, options);
}

export function uploadWorkspaceImage(workspaceId, blob, options = {}) {
  return uploadImage('workspace', workspaceId, blob, options);
}
export function deleteWorkspaceImage(workspaceId, options = {}) {
  return removeImage('workspace', workspaceId, options);
}
export function getWorkspaceImageBinary(workspaceId, options = {}) {
  return getImageBinary('workspace', workspaceId, options);
}

export function uploadOrganizationImage(orgId, blob, options = {}) {
  return uploadImage('organization', orgId, blob, options);
}
export function deleteOrganizationImage(orgId, options = {}) {
  return removeImage('organization', orgId, options);
}
export function getOrganizationImageBinary(orgId, options = {}) {
  return getImageBinary('organization', orgId, options);
}

export async function getImageObjectUrl(kind, id, { baseUrl, accountId, force = false } = {}) {
  const target = normalizeKind(kind);
  if (typeof URL === 'undefined' || typeof URL.createObjectURL !== 'function') return null;
  const activeId = getActiveAccountId();
  const account = accountId ?? activeId ?? '';
  const client = getApiClient(baseUrl);
  const cacheKey = `${client.baseUrl}|${account}|${target}:${id || ''}`;
  const token = await loadSessionToken(account).catch(() => null);
  if (!token) return null;
  const cached = objectUrlCache.get(cacheKey);
  if (cached && !force && cached.token === token) return cached.url;
  if (cached) {
    revokeUrl(cached.url);
    objectUrlCache.delete(cacheKey);
  }
  const requestKey = `${objectUrlGeneration}|${cacheKey}|${token}`;
  if (!force && inFlightObjectUrls.has(requestKey)) {
    return inFlightObjectUrls.get(requestKey);
  }
  const generation = objectUrlGeneration;
  const pending = (async () => {
    let bytes;
    try {
      bytes = await getImageBinary(target, id, { baseUrl, accountId: account });
    } catch {
      return null;
    }
    if (generation !== objectUrlGeneration) return null;
    if (!bytes || !bytes.length) return null;
    const url = URL.createObjectURL(new Blob([bytes], { type: JPEG }));
    if (generation !== objectUrlGeneration) {
      revokeUrl(url);
      return null;
    }
    objectUrlCache.set(cacheKey, { url, token, kind: target, id: id ? String(id) : null });
    return url;
  })();
  if (!force) inFlightObjectUrls.set(requestKey, pending);
  try {
    return await pending;
  } finally {
    if (inFlightObjectUrls.get(requestKey) === pending) {
      inFlightObjectUrls.delete(requestKey);
    }
  }
}

export function getAccountImageObjectUrl(accountId, options = {}) {
  return getImageObjectUrl('account', accountId, options);
}
export function getWorkspaceImageObjectUrl(workspaceId, options = {}) {
  return getImageObjectUrl('workspace', workspaceId, options);
}
export function getOrganizationImageObjectUrl(orgId, options = {}) {
  return getImageObjectUrl('organization', orgId, options);
}
