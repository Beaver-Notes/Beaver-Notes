import { getApiClient } from './client';

// Organisation-wide compliance audit: GET /audit?orgId=...
// The server derives the workspace set from the organisation, so no workspace
// list is needed and the caller cannot widen the scope with workspaceId.
export async function getOrganizationAudit(orgId, { baseUrl, signal, query } = {}) {
  const id = typeof orgId === 'string' ? orgId.trim() : '';
  if (!id) throw new Error('Organisation id is required.');
  const params = { orgId: id };
  if (query && typeof query === 'object') {
    for (const [key, value] of Object.entries(query)) {
      if (key === 'orgId' || value === undefined) continue;
      params[key] = value;
    }
  }
  const client = getApiClient(baseUrl);
  return client.get('/audit', {
    baseUrl,
    signal,
    query: params,
  });
}
