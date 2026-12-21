// Shared allowlist, normalization, merge/apply helpers and the in-memory
// cache for admin management policies. Cache is account-scoped by callers and
// cleared on sign-out / account switch.

const POLICY_FIELDS = Object.freeze([
  {
    key: 'branding.workspaceName',
    type: 'string',
    group: 'Branding',
    label: 'Workspace name',
    placeholder: 'Managed workspace name',
  },
  {
    key: 'branding.organizationName',
    type: 'string',
    group: 'Branding',
    label: 'Organisation name',
    placeholder: 'Managed organisation name',
  },
  {
    key: 'collaboration.allowPublicLinks',
    type: 'boolean',
    group: 'Collaboration',
    label: 'Allow public links',
    default: true,
  },
  {
    key: 'collaboration.allowGuests',
    type: 'boolean',
    group: 'Collaboration',
    label: 'Allow guests',
    default: true,
  },
  {
    key: 'collaboration.membersCanInvite',
    type: 'boolean',
    group: 'Collaboration',
    label: 'Allow members to invite',
    default: false,
  },
  {
    key: 'collaboration.requireInviteApproval',
    type: 'boolean',
    group: 'Collaboration',
    label: 'Require invite approval',
    default: false,
  },
  {
    key: 'security.allowExport',
    type: 'boolean',
    group: 'Security',
    label: 'Allow export',
    default: true,
  },
  {
    key: 'security.requireSso',
    type: 'boolean',
    group: 'Security',
    label: 'Require single sign-on',
    default: false,
  },
  {
    key: 'workspace.limitCreationToOwners',
    type: 'boolean',
    group: 'Workspace',
    label: 'Limit workspace creation to owners & admins',
    default: false,
  },
]);

export const POLICY_KEYS = Object.freeze(POLICY_FIELDS.map((field) => field.key));
const FIELD_BY_KEY = new Map(POLICY_FIELDS.map((field) => [field.key, field]));

export function getPolicyField(key) {
  return FIELD_BY_KEY.get(key) || null;
}

export function emptyPolicy() {
  const policy = {};
  for (const field of POLICY_FIELDS) {
    policy[field.key] =
      field.type === 'boolean' ? field.default === true : '';
  }
  return policy;
}

export function emptyPolicyPayload() {
  return { policy: {}, locked: {}, revision: 0, updatedAt: null };
}

export function sanitizePolicy(raw) {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return {};
  const out = {};
  for (const field of POLICY_FIELDS) {
    if (!Object.prototype.hasOwnProperty.call(raw, field.key)) continue;
    const value = raw[field.key];
    if (field.type === 'string' && typeof value === 'string') {
      out[field.key] = value;
    } else if (field.type === 'boolean' && typeof value === 'boolean') {
      out[field.key] = value;
    }
  }
  return out;
}

export function sanitizeLocked(raw) {
  if (Array.isArray(raw)) {
    const out = {};
    for (const key of raw) {
      if (typeof key === 'string' && POLICY_KEYS.includes(key)) out[key] = true;
    }
    return out;
  }
  if (!raw || typeof raw !== 'object') return {};
  const out = {};
  for (const key of POLICY_KEYS) {
    if (!Object.prototype.hasOwnProperty.call(raw, key)) continue;
    const value = raw[key];
    if (value === true) out[key] = true;
    else if (value && typeof value === 'object' && value.locked === true) out[key] = true;
  }
  return out;
}

function normalizeRevision(value, fallback = 0) {
  if (value === undefined || value === null || value === '') return fallback;
  const number = Number(value);
  return Number.isFinite(number) ? number : fallback;
}

export function normalizePolicyResponse(raw, fallback = {}) {
  const source = raw && typeof raw === 'object' ? raw : {};
  const base = fallback && typeof fallback === 'object' ? fallback : {};
  return {
    policy: sanitizePolicy(source.policy ?? base.policy),
    locked: sanitizeLocked(source.locked ?? base.locked),
    revision: normalizeRevision(source.revision, normalizeRevision(base.revision, 0)),
    updatedAt: source.updatedAt ?? base.updatedAt ?? null,
  };
}

export function normalizeEffectivePolicy(raw) {
  const map =
    raw && typeof raw === 'object'
      ? raw.policy && typeof raw.policy === 'object'
        ? raw.policy
        : raw
      : {};
  const out = {};
  for (const field of POLICY_FIELDS) {
    if (!Object.prototype.hasOwnProperty.call(map, field.key)) continue;
    const entry = map[field.key];
    if (!entry || typeof entry !== 'object' || Array.isArray(entry)) continue;
    if (!Object.prototype.hasOwnProperty.call(entry, 'value')) continue;
    const sanitized = sanitizePolicy({ [field.key]: entry.value });
    if (!Object.prototype.hasOwnProperty.call(sanitized, field.key)) continue;
    out[field.key] = {
      value: sanitized[field.key],
      locked: entry.locked === true,
      source:
        typeof entry.source === 'string' && entry.source.trim()
          ? entry.source.trim()
          : 'default',
    };
  }
  return out;
}

// Layers are ordered from weakest to strongest. A lower layer that marks a key
// locked prevents higher layers from overriding it.
export function mergePolicyLayers(layers) {
  const out = {};
  for (const layer of Array.isArray(layers) ? layers : []) {
    if (!layer || typeof layer !== 'object') continue;
    const policy = sanitizePolicy(layer.policy);
    const locked = sanitizeLocked(layer.locked);
    const source =
      typeof layer.source === 'string' && layer.source.trim()
        ? layer.source.trim()
        : 'default';
    for (const key of POLICY_KEYS) {
      const existing = out[key];
      if (existing?.locked) continue;
      if (Object.prototype.hasOwnProperty.call(policy, key)) {
        out[key] = { value: policy[key], locked: locked[key] === true, source };
      }
      if (locked[key] === true && out[key]) {
        out[key] = { ...out[key], locked: true };
      }
    }
  }
  return out;
}

export function applyEffectivePolicy(target, rawEffective) {
  const normalized = normalizeEffectivePolicy(rawEffective);
  if (target && typeof target === 'object' && 'effective' in target) {
    target.effective = normalized;
    return target.effective;
  }
  return normalized;
}

function normalizePolicySource(source) {
  const value = String(source || '').trim().toLowerCase();
  if (
    value === 'organization' ||
    value === 'organisation' ||
    value === 'org' ||
    value.startsWith('organization_') ||
    value.startsWith('organisation_') ||
    value.startsWith('org_')
  ) {
    return 'organization';
  }
  if (value === 'workspace' || value.startsWith('workspace_')) return 'workspace';
  return value || 'default';
}

function getEffectivePolicyEntry(effective, key) {
  if (!effective || typeof effective !== 'object') return null;
  const entry = effective[key];
  return entry && typeof entry === 'object' ? entry : null;
}

export function getEffectivePolicyValue(effective, key, fallback = undefined) {
  const entry = getEffectivePolicyEntry(effective, key);
  if (!entry || !Object.prototype.hasOwnProperty.call(entry, 'value')) return fallback;
  return entry.value;
}

export function managedPolicyScope(effective, key) {
  const entry = getEffectivePolicyEntry(effective, key);
  if (!entry) return null;
  const source = normalizePolicySource(entry.source);
  if (source === 'organization') return 'organization';
  if (source === 'workspace') return 'workspace';
  if (entry.locked === true) return 'policy';
  return null;
}

export function managedPolicyHint(effective, key) {
  const scope = managedPolicyScope(effective, key);
  if (scope === 'organization') return 'Managed by organisation';
  if (scope === 'workspace') return 'Managed by workspace';
  if (scope === 'policy') return 'Managed by policy';
  return '';
}

export function policyRestrictionHint(effective, key, message) {
  const hint = managedPolicyHint(effective, key);
  return hint ? `${hint}: ${message}` : message;
}

export function isRevisionConflict(error) {
  if (!error) return false;
  return (
    error.status === 409 ||
    error.code === 'revision_conflict' ||
    error.body?.error === 'revision_conflict'
  );
}

// In-memory only: policy payloads are per-account and must not survive an
// account switch on disk.
const cache = new Map();
let cacheGeneration = 0;

export function getPolicyCacheGeneration() {
  return cacheGeneration;
}

export function policyCacheKey({ baseUrl = '', accountId = '', scope, id }) {
  return `${baseUrl}|${accountId}|${scope}:${id}`;
}

export function readPolicyCache(key) {
  if (!key || !cache.has(key)) return null;
  try {
    return JSON.parse(JSON.stringify(cache.get(key)));
  } catch {
    return null;
  }
}

export function writePolicyCache(key, value) {
  if (!key) return;
  cache.set(key, JSON.parse(JSON.stringify(value)));
}

export function clearPolicyCache() {
  cache.clear();
  cacheGeneration += 1;
}

export function getPolicyCacheSize() {
  return cache.size;
}
