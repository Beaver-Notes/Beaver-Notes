import { beforeEach, describe, expect, it, vi } from 'vitest';

const client = vi.hoisted(() => ({
  get: vi.fn(),
  put: vi.fn(),
}));

vi.mock('@/lib/api/client', () => ({
  getApiClient: () => client,
}));

import {
  getOrganizationEffectivePolicy,
  getOrganizationPolicy,
  getWorkspaceEffectivePolicy,
  getWorkspacePolicy,
  updateOrganizationPolicy,
  updateWorkspacePolicy,
} from '../policies';

describe('policies api', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    client.get.mockResolvedValue({ policy: {}, locked: {}, revision: 1 });
    client.put.mockResolvedValue({ policy: {}, locked: {}, revision: 2 });
  });

  it('reads and writes organisation policy at the organisation route', async () => {
    const signal = new AbortController().signal;
    await getOrganizationPolicy('org 1', { baseUrl: 'https://api.test', signal });
    expect(client.get).toHaveBeenCalledWith('/organizations/org%201/policy', { signal });

    await updateOrganizationPolicy(
      'o1',
      { policy: { 'security.allowExport': false }, locked: { 'security.allowExport': true }, revision: 3 },
      { baseUrl: 'https://api.test' },
    );
    expect(client.put).toHaveBeenCalledWith(
      '/organizations/o1/policy',
      {
        policy: { 'security.allowExport': false },
        locked: ['security.allowExport'],
        revision: 3,
      },
      { signal: undefined },
    );
  });

  it('reads and writes workspace policy at the workspace route', async () => {
    await getWorkspacePolicy('ws-1', { baseUrl: 'https://api.test' });
    expect(client.get).toHaveBeenCalledWith('/workspaces/ws-1/policy', { signal: undefined });

    await updateWorkspacePolicy(
      'ws-1',
      {
        policy: { 'collaboration.allowPublicLinks': true },
        locked: {},
        revision: 7,
      },
      { baseUrl: 'https://api.test' },
    );
    expect(client.put).toHaveBeenCalledWith(
      '/workspaces/ws-1/policy',
      {
        policy: { 'collaboration.allowPublicLinks': true },
        locked: [],
        revision: 7,
      },
      { signal: undefined },
    );
  });

  it('reads effective policy for both scopes', async () => {
    await getOrganizationEffectivePolicy('o1', { baseUrl: 'https://api.test' });
    expect(client.get).toHaveBeenCalledWith('/organizations/o1/effective-policy', {
      signal: undefined,
    });

    await getWorkspaceEffectivePolicy('ws-1', { baseUrl: 'https://api.test' });
    expect(client.get).toHaveBeenCalledWith('/workspaces/ws-1/effective-policy', {
      signal: undefined,
    });
  });

  it('coerces missing policy and locked bodies to empty objects', async () => {
    await updateWorkspacePolicy('ws-1', { revision: 0 }, { baseUrl: 'https://api.test' });
    expect(client.put).toHaveBeenCalledWith(
      '/workspaces/ws-1/policy',
      { policy: {}, locked: [], revision: 0 },
      { signal: undefined },
    );
  });

  it('refuses an empty target id before calling the server', async () => {
    await expect(getOrganizationPolicy('  ')).rejects.toThrow('Organisation id is required.');
    await expect(getWorkspacePolicy('')).rejects.toThrow('Workspace id is required.');
    expect(client.get).not.toHaveBeenCalled();
  });
});
