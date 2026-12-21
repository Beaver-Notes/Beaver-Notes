import { beforeEach, describe, expect, it } from 'vitest';
import {
  POLICY_KEYS,
  applyEffectivePolicy,
  clearPolicyCache,
  emptyPolicy,
  getEffectivePolicyValue,
  getPolicyCacheGeneration,
  getPolicyCacheSize,
  isRevisionConflict,
  managedPolicyHint,
  managedPolicyScope,
  policyRestrictionHint,
  mergePolicyLayers,
  normalizeEffectivePolicy,
  normalizePolicyResponse,
  policyCacheKey,
  readPolicyCache,
  sanitizeLocked,
  sanitizePolicy,
  writePolicyCache,
} from '../policy-cache';

describe('policy cache and apply helpers', () => {
  beforeEach(() => {
    clearPolicyCache();
  });

  it('keeps only allowlisted keys with matching value types', () => {
    const result = sanitizePolicy({
      'branding.workspaceName': 'Acme',
      'branding.organizationName': 123,
      'collaboration.allowPublicLinks': true,
      'collaboration.requireInviteApproval': 'yes',
      'security.allowExport': false,
      'security.requireSso': null,
      'unknown.key': 'ignored',
      __proto__: { polluted: true },
    });
    expect(result).toEqual({
      'branding.workspaceName': 'Acme',
      'collaboration.allowPublicLinks': true,
      'security.allowExport': false,
    });
    expect(Object.keys(result).every((key) => POLICY_KEYS.includes(key))).toBe(true);
  });

  it('normalizes locked maps and revision metadata', () => {
    expect(sanitizeLocked({ 'security.allowExport': true, 'unknown': true, 'branding.workspaceName': false })).toEqual({
      'security.allowExport': true,
    });
    expect(
      normalizePolicyResponse(
        { policy: { 'security.allowExport': true }, revision: '4' },
        { updatedAt: '2026-12-19T00:00:00.000Z' },
      ),
    ).toEqual({
      policy: { 'security.allowExport': true },
      locked: {},
      revision: 4,
      updatedAt: '2026-12-19T00:00:00.000Z',
    });
  });

  it('normalizes effective policy entries and rejects malformed values', () => {
    const effective = normalizeEffectivePolicy({
      policy: {
        'branding.workspaceName': { value: 'Acme', locked: true, source: 'organization' },
        'security.allowExport': { value: 'no', locked: false, source: 'workspace' },
        'collaboration.allowPublicLinks': true,
        'security.requireSso': { value: true, locked: false, source: 'workspace' },
      },
    });
    expect(effective).toEqual({
      'branding.workspaceName': { value: 'Acme', locked: true, source: 'organization' },
      'security.requireSso': { value: true, locked: false, source: 'workspace' },
    });
  });

  it('merges layers weakest to strongest while honouring lower locks', () => {
    const merged = mergePolicyLayers([
      {
        source: 'organization',
        policy: {
          'branding.workspaceName': 'Acme',
          'collaboration.allowPublicLinks': false,
        },
        locked: { 'branding.workspaceName': true },
      },
      {
        source: 'workspace',
        policy: {
          'branding.workspaceName': 'Override attempt',
          'collaboration.allowPublicLinks': true,
          'security.allowExport': false,
        },
        locked: { 'security.allowExport': true },
      },
    ]);
    expect(merged['branding.workspaceName']).toEqual({
      value: 'Acme',
      locked: true,
      source: 'organization',
    });
    expect(merged['collaboration.allowPublicLinks']).toEqual({
      value: true,
      locked: false,
      source: 'workspace',
    });
    expect(merged['security.allowExport']).toEqual({
      value: false,
      locked: true,
      source: 'workspace',
    });
  });

  it('applies normalized effective policy to a target state', () => {
    const target = { effective: { stale: true } };
    applyEffectivePolicy(target, {
      policy: { 'security.requireSso': { value: true, locked: true, source: 'organization' } },
    });
    expect(target.effective).toEqual({
      'security.requireSso': { value: true, locked: true, source: 'organization' },
    });
    expect(getEffectivePolicyValue(target.effective, 'security.requireSso', false)).toBe(true);
  });

  it('reports who manages a policy value', () => {
    const effective = {
      'branding.workspaceName': { value: 'Acme', locked: true, source: 'organization' },
      'branding.organizationName': { value: 'Acme', locked: false, source: 'workspace' },
      'security.allowExport': { value: false, locked: false, source: 'default' },
      'security.requireSso': { value: true, locked: true, source: 'default' },
    };
    expect(managedPolicyScope(effective, 'branding.workspaceName')).toBe('organization');
    expect(managedPolicyHint(effective, 'branding.workspaceName')).toBe('Managed by organisation');
    expect(managedPolicyHint(effective, 'branding.organizationName')).toBe('Managed by workspace');
    expect(managedPolicyHint(effective, 'security.allowExport')).toBe('');
    expect(managedPolicyHint(effective, 'security.requireSso')).toBe('Managed by policy');
    expect(
      policyRestrictionHint(effective, 'branding.workspaceName', 'Export is disabled.')
    ).toBe('Managed by organisation: Export is disabled.');
    expect(
      policyRestrictionHint(effective, 'security.allowExport', 'Export is disabled.')
    ).toBe('Export is disabled.');
  });

  it('detects revision conflicts from status, code or body', () => {
    expect(isRevisionConflict({ status: 409 })).toBe(true);
    expect(isRevisionConflict({ code: 'revision_conflict' })).toBe(true);
    expect(isRevisionConflict({ body: { error: 'revision_conflict' } })).toBe(true);
    expect(isRevisionConflict({ status: 500 })).toBe(false);
    expect(isRevisionConflict(null)).toBe(false);
  });

  it('caches copies in memory and clears them with a generation bump', () => {
    const key = policyCacheKey({ baseUrl: 'https://api.test', accountId: 'a1', scope: 'organization', id: 'o1' });
    const value = { policy: { 'security.allowExport': false }, locked: {}, revision: 2, updatedAt: null };
    writePolicyCache(key, value);
    const read = readPolicyCache(key);
    read.policy['security.allowExport'] = true;
    expect(readPolicyCache(key).policy['security.allowExport']).toBe(false);
    expect(getPolicyCacheSize()).toBe(1);
    const generation = getPolicyCacheGeneration();
    clearPolicyCache();
    expect(getPolicyCacheSize()).toBe(0);
    expect(readPolicyCache(key)).toBeNull();
    expect(getPolicyCacheGeneration()).toBe(generation + 1);
  });

  it('provides schema-default editable values for every allowlisted field', () => {
    const empty = emptyPolicy();
    expect(Object.keys(empty)).toEqual([...POLICY_KEYS]);
    expect(empty['branding.workspaceName']).toBe('');
    expect(empty['collaboration.allowPublicLinks']).toBe(true);
    expect(empty['collaboration.allowGuests']).toBe(true);
    expect(empty['collaboration.membersCanInvite']).toBe(false);
    expect(empty['collaboration.requireInviteApproval']).toBe(false);
    expect(empty['security.allowExport']).toBe(true);
    expect(empty['security.requireSso']).toBe(false);
    expect(empty['workspace.limitCreationToOwners']).toBe(false);
    expect(
      sanitizePolicy({ 'workspace.limitCreationToOwners': true }),
    ).toEqual({ 'workspace.limitCreationToOwners': true });
    expect(
      sanitizePolicy({ 'collaboration.allowGuests': false }),
    ).toEqual({ 'collaboration.allowGuests': false });
    expect(sanitizePolicy({ 'collaboration.allowGuests': 'false' })).toEqual({});
  });
});
