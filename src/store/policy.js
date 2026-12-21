import { reactive } from 'vue';
import * as policiesApi from '@/lib/api/policies';
import {
  applyEffectivePolicy,
  clearPolicyCache,
  emptyPolicyPayload,
  getPolicyCacheGeneration,
  normalizeEffectivePolicy,
  normalizePolicyResponse,
  policyCacheKey,
  readPolicyCache,
  sanitizeLocked,
  sanitizePolicy,
  writePolicyCache,
} from '@/lib/policy-cache';

export const policyState = reactive({
  accountId: null,
  orgId: null,
  workspaceId: null,
  org: emptyPolicyPayload(),
  workspace: emptyPolicyPayload(),
  effective: {},
  loading: false,
  saving: false,
  error: '',
  lastLoadedAt: 0,
});

let requestSeq = 0;

function resetContextFields() {
  Object.assign(policyState.org, emptyPolicyPayload());
  Object.assign(policyState.workspace, emptyPolicyPayload());
  applyEffectivePolicy(policyState, {});
  policyState.error = '';
  policyState.lastLoadedAt = 0;
}

export function resetPolicyStore() {
  requestSeq += 1;
  clearPolicyCache();
  policyState.accountId = null;
  policyState.orgId = null;
  policyState.workspaceId = null;
  policyState.loading = false;
  policyState.saving = false;
  resetContextFields();
}

function applyEffective(rawEffective) {
  return applyEffectivePolicy(policyState, rawEffective);
}

function effectiveCacheKey(baseUrl, accountId, scope, id) {
  return `${policyCacheKey({ baseUrl, accountId, scope, id })}:effective`;
}

export async function loadEffectivePolicy({
  accountId = null,
  orgId = null,
  workspaceId = null,
  baseUrl = '',
} = {}) {
  if (
    policyState.accountId !== accountId ||
    policyState.orgId !== orgId ||
    policyState.workspaceId !== workspaceId
  ) {
    policyState.accountId = accountId;
    policyState.orgId = orgId;
    policyState.workspaceId = workspaceId;
    resetContextFields();
  }
  if (!accountId || (!orgId && !workspaceId)) {
    applyEffectivePolicy(policyState, {});
    policyState.loading = false;
    return policyState.effective;
  }

  const seq = ++requestSeq;
  const generation = getPolicyCacheGeneration();
  policyState.loading = true;
  policyState.error = '';

  const orgKey = orgId
    ? effectiveCacheKey(baseUrl, accountId, 'organization', orgId)
    : null;
  const workspaceKey = workspaceId
    ? effectiveCacheKey(baseUrl, accountId, 'workspace', workspaceId)
    : null;

  try {
    const [orgResult, workspaceResult] = await Promise.allSettled([
      orgId && typeof policiesApi.getOrganizationEffectivePolicy === 'function'
        ? policiesApi.getOrganizationEffectivePolicy(orgId, { baseUrl })
        : Promise.resolve(null),
      workspaceId && typeof policiesApi.getWorkspaceEffectivePolicy === 'function'
        ? policiesApi.getWorkspaceEffectivePolicy(workspaceId, { baseUrl })
        : Promise.resolve(null),
    ]);
    if (seq !== requestSeq || generation !== getPolicyCacheGeneration()) {
      return policyState.effective;
    }

    let orgEffective = {};
    let orgFailed = false;
    if (orgId) {
      if (orgResult.status === 'fulfilled') {
        orgEffective = normalizeEffectivePolicy(orgResult.value);
        writePolicyCache(orgKey, orgEffective);
      } else {
        orgFailed = true;
        orgEffective = normalizeEffectivePolicy(readPolicyCache(orgKey));
      }
    }

    let workspaceEffective = {};
    let workspaceFailed = false;
    if (workspaceId) {
      if (workspaceResult.status === 'fulfilled') {
        workspaceEffective = normalizeEffectivePolicy(workspaceResult.value);
        writePolicyCache(workspaceKey, workspaceEffective);
      } else {
        workspaceFailed = true;
        workspaceEffective = normalizeEffectivePolicy(
          readPolicyCache(workspaceKey),
        );
      }
    }

    // The workspace effective response is authoritative for the keys it
    // carries, but organisation defaults (e.g. workspace.limitCreationToOwners)
    // must still survive when the workspace endpoint omits them.
    const effective = workspaceId
      ? { ...orgEffective, ...workspaceEffective }
      : orgEffective;
    if (orgFailed && workspaceFailed && !Object.keys(effective).length) {
      policyState.error = 'Unable to load managed policy.';
    }
    applyEffective(effective);
    policyState.lastLoadedAt = Date.now();
    return policyState.effective;
  } finally {
    if (seq === requestSeq) policyState.loading = false;
  }
}

export async function fetchScopePolicy(
  scope,
  id,
  { baseUrl = '', accountId = null } = {},
) {
  if (!id) throw new Error('Policy target id is required.');
  const key = policyCacheKey({ baseUrl, accountId, scope, id });
  const cached = readPolicyCache(key);
  const getter =
    scope === 'organization'
      ? policiesApi.getOrganizationPolicy
      : policiesApi.getWorkspacePolicy;
  try {
    const raw = await getter(id, { baseUrl });
    const normalized = normalizePolicyResponse(raw, cached || {});
    writePolicyCache(key, normalized);
    if (scope === 'organization') Object.assign(policyState.org, normalized);
    else Object.assign(policyState.workspace, normalized);
    return normalized;
  } catch (err) {
    if (cached) return cached;
    throw err;
  }
}

export async function saveScopePolicy(
  scope,
  id,
  {
    policy,
    locked,
    revision,
    baseUrl = '',
    accountId = null,
    orgId = null,
    workspaceId = null,
  } = {},
) {
  if (!id) throw new Error('Policy target id is required.');
  const key = policyCacheKey({ baseUrl, accountId, scope, id });
  const previous = readPolicyCache(key) || emptyPolicyPayload();
  const body = {
    policy: sanitizePolicy(policy),
    locked: sanitizeLocked(locked),
    revision,
  };
  const updater =
    scope === 'organization'
      ? policiesApi.updateOrganizationPolicy
      : policiesApi.updateWorkspacePolicy;
  policyState.saving = true;
  try {
    const raw = await updater(id, body, { baseUrl });
    const saved = normalizePolicyResponse(raw, {
      ...previous,
      policy: body.policy,
      locked: body.locked,
    });
    writePolicyCache(key, saved);
    if (scope === 'organization') Object.assign(policyState.org, saved);
    else Object.assign(policyState.workspace, saved);

    const effectiveAccountId = accountId ?? policyState.accountId;
    const effectiveOrgId =
      scope === 'organization' ? id : (orgId ?? policyState.orgId);
    const effectiveWorkspaceId =
      scope === 'workspace' ? id : (workspaceId ?? policyState.workspaceId);
    if (effectiveAccountId) {
      await loadEffectivePolicy({
        accountId: effectiveAccountId,
        orgId: effectiveOrgId,
        workspaceId: effectiveWorkspaceId,
        baseUrl,
      });
    }
    return saved;
  } finally {
    policyState.saving = false;
  }
}
