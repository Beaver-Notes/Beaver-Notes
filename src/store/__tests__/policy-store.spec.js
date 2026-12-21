import { beforeEach, describe, expect, it, vi } from 'vitest';

const api = vi.hoisted(() => ({
  getOrganizationPolicy: vi.fn(),
  updateOrganizationPolicy: vi.fn(),
  getOrganizationEffectivePolicy: vi.fn(),
  getWorkspacePolicy: vi.fn(),
  updateWorkspacePolicy: vi.fn(),
  getWorkspaceEffectivePolicy: vi.fn(),
}));

vi.mock('@/lib/api/policies', () => api);

import {
  fetchScopePolicy,
  loadEffectivePolicy,
  policyState,
  resetPolicyStore,
  saveScopePolicy,
} from '../policy';
import { getPolicyCacheSize, writePolicyCache } from '@/lib/policy-cache';

const ORG_EFFECTIVE = {
  policy: {
    'branding.workspaceName': { value: 'Acme Notes', locked: true, source: 'organization' },
  },
};
const WORKSPACE_EFFECTIVE = {
  policy: {
    'branding.workspaceName': { value: 'Acme Notes', locked: true, source: 'organization' },
    'security.allowExport': { value: false, locked: false, source: 'workspace' },
  },
};

describe('policy store', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    resetPolicyStore();
    api.getOrganizationEffectivePolicy.mockResolvedValue(ORG_EFFECTIVE);
    api.getWorkspaceEffectivePolicy.mockResolvedValue(WORKSPACE_EFFECTIVE);
    api.getOrganizationPolicy.mockResolvedValue({
      policy: { 'security.requireSso': true },
      locked: { 'security.requireSso': true },
      revision: 3,
      updatedAt: '2026-12-19T10:00:00.000Z',
    });
    api.getWorkspacePolicy.mockResolvedValue({
      policy: { 'collaboration.allowPublicLinks': false },
      locked: {},
      revision: 5,
      updatedAt: null,
    });
    api.updateOrganizationPolicy.mockResolvedValue({
      policy: { 'security.allowExport': false },
      locked: { 'security.allowExport': true },
      revision: 4,
      updatedAt: '2026-12-19T11:00:00.000Z',
    });
    api.updateWorkspacePolicy.mockResolvedValue({
      policy: { 'collaboration.allowPublicLinks': true },
      locked: {},
      revision: 6,
      updatedAt: null,
    });
  });

  it('loads and applies the workspace effective policy with account/scope context', async () => {
    const effective = await loadEffectivePolicy({
      accountId: 'a1',
      orgId: 'o1',
      workspaceId: 'w1',
      baseUrl: 'https://api.test',
    });
    expect(api.getOrganizationEffectivePolicy).toHaveBeenCalledWith('o1', {
      baseUrl: 'https://api.test',
    });
    expect(api.getWorkspaceEffectivePolicy).toHaveBeenCalledWith('w1', {
      baseUrl: 'https://api.test',
    });
    expect(effective).toEqual(WORKSPACE_EFFECTIVE.policy);
    expect(policyState.effective).toEqual(WORKSPACE_EFFECTIVE.policy);
    expect(policyState.accountId).toBe('a1');
    expect(policyState.orgId).toBe('o1');
    expect(policyState.workspaceId).toBe('w1');
    expect(getPolicyCacheSize()).toBe(2);
  });

  it('keeps organisation-only effective policy keys when a workspace policy exists', async () => {
    api.getOrganizationEffectivePolicy.mockResolvedValue({
      policy: {
        'workspace.limitCreationToOwners': {
          value: true,
          locked: true,
          source: 'organization',
        },
      },
    });
    const effective = await loadEffectivePolicy({
      accountId: 'a1',
      orgId: 'o1',
      workspaceId: 'w1',
      baseUrl: 'https://api.test',
    });
    expect(effective['workspace.limitCreationToOwners']).toEqual({
      value: true,
      locked: true,
      source: 'organization',
    });
    expect(effective['security.allowExport']).toEqual({
      value: false,
      locked: false,
      source: 'workspace',
    });
  });

  it('falls back to the organisation effective policy when workspace lookup fails', async () => {
    api.getWorkspaceEffectivePolicy.mockRejectedValue(new Error('offline'));
    const effective = await loadEffectivePolicy({
      accountId: 'a1',
      orgId: 'o1',
      workspaceId: 'w1',
      baseUrl: 'https://api.test',
    });
    expect(effective).toEqual(ORG_EFFECTIVE.policy);
    expect(policyState.error).toBe('');
  });

  it('uses the cached effective value when a later refresh fails', async () => {
    await loadEffectivePolicy({
      accountId: 'a1',
      orgId: 'o1',
      workspaceId: null,
      baseUrl: 'https://api.test',
    });
    api.getOrganizationEffectivePolicy.mockRejectedValueOnce(new Error('offline'));
    const effective = await loadEffectivePolicy({
      accountId: 'a1',
      orgId: 'o1',
      workspaceId: null,
      baseUrl: 'https://api.test',
    });
    expect(effective).toEqual(ORG_EFFECTIVE.policy);
  });

  it('clears effective policy when account or workspace context changes', async () => {
    await loadEffectivePolicy({
      accountId: 'a1',
      orgId: 'o1',
      workspaceId: null,
      baseUrl: 'https://api.test',
    });
    expect(policyState.effective).toEqual(ORG_EFFECTIVE.policy);
    api.getOrganizationEffectivePolicy.mockResolvedValueOnce({ policy: {} });
    api.getWorkspaceEffectivePolicy.mockResolvedValueOnce({ policy: {} });
    const effective = await loadEffectivePolicy({
      accountId: 'a2',
      orgId: null,
      workspaceId: 'w2',
      baseUrl: 'https://api.test',
    });
    expect(policyState.accountId).toBe('a2');
    expect(effective).toEqual({});
  });

  it('fetches raw org/workspace policies, normalizes and caches them', async () => {
    const org = await fetchScopePolicy('organization', 'o1', {
      baseUrl: 'https://api.test',
      accountId: 'a1',
    });
    expect(org).toEqual({
      policy: { 'security.requireSso': true },
      locked: { 'security.requireSso': true },
      revision: 3,
      updatedAt: '2026-12-19T10:00:00.000Z',
    });
    const workspace = await fetchScopePolicy('workspace', 'w1', {
      baseUrl: 'https://api.test',
      accountId: 'a1',
    });
    expect(workspace.policy).toEqual({ 'collaboration.allowPublicLinks': false });
    expect(workspace.revision).toBe(5);

    api.getWorkspacePolicy.mockRejectedValueOnce(new Error('offline'));
    const cached = await fetchScopePolicy('workspace', 'w1', {
      baseUrl: 'https://api.test',
      accountId: 'a1',
    });
    expect(cached.revision).toBe(5);
  });

  it('saves a policy with revision, sanitizes the body and refreshes effective policy', async () => {
    const saved = await saveScopePolicy('organization', 'o1', {
      policy: {
        'security.allowExport': false,
        'unknown.key': 'drop',
      },
      locked: { 'security.allowExport': true, unknown: true },
      revision: 3,
      baseUrl: 'https://api.test',
      accountId: 'a1',
      orgId: 'o1',
      workspaceId: 'w1',
    });
    expect(api.updateOrganizationPolicy).toHaveBeenCalledWith(
      'o1',
      {
        policy: { 'security.allowExport': false },
        locked: { 'security.allowExport': true },
        revision: 3,
      },
      { baseUrl: 'https://api.test' },
    );
    expect(saved).toEqual({
      policy: { 'security.allowExport': false },
      locked: { 'security.allowExport': true },
      revision: 4,
      updatedAt: '2026-12-19T11:00:00.000Z',
    });
    expect(api.getWorkspaceEffectivePolicy).toHaveBeenCalledWith('w1', {
      baseUrl: 'https://api.test',
    });
    expect(policyState.saving).toBe(false);
  });

  it('propagates a 409 revision conflict from the server', async () => {
    api.updateWorkspacePolicy.mockRejectedValueOnce({
      status: 409,
      body: { error: 'revision_conflict' },
      message: 'Request failed with status 409',
    });
    await expect(
      saveScopePolicy('workspace', 'w1', {
        policy: { 'security.allowExport': true },
        locked: {},
        revision: 2,
        baseUrl: 'https://api.test',
        accountId: 'a1',
      }),
    ).rejects.toMatchObject({ status: 409 });
    expect(policyState.saving).toBe(false);
  });

  it('reset clears reactive policy state and the module cache', async () => {
    await loadEffectivePolicy({
      accountId: 'a1',
      orgId: 'o1',
      workspaceId: 'w1',
      baseUrl: 'https://api.test',
    });
    writePolicyCache('manual-key', { policy: {}, locked: {}, revision: 1, updatedAt: null });
    expect(getPolicyCacheSize()).toBeGreaterThan(0);
    resetPolicyStore();
    expect(policyState.accountId).toBeNull();
    expect(policyState.effective).toEqual({});
    expect(policyState.org.policy).toEqual({});
    expect(policyState.workspace.policy).toEqual({});
    expect(getPolicyCacheSize()).toBe(0);
  });
});
