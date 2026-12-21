// Organisation visibility and workspace ownership helpers shared by the
// settings nav, Workspace and Organisation pages. An organisation is only
// surfaced when it spans 2+ workspaces and the caller can manage it.

import { getEffectivePolicyValue } from '@/lib/policy-cache';

const ORG_ADMIN_ROLES = new Set(['owner', 'admin']);
const ORG_PEOPLE_ROLES = new Set(['owner', 'admin', 'membership_admin']);
const ORG_REGULAR_MEMBER_ROLES = new Set(['member', 'temporary_member']);

export const ORG_ADMIN_ROLE_PERMISSIONS = Object.freeze([
  'people.manage',
  'policies.manage',
  'sso.manage',
  'activity.view',
  'billing.view',
  'settings.manage',
  'workspaces.manage',
]);

export const ORG_BUILTIN_ADMIN_ROLE_PERMISSIONS = Object.freeze({
  people: ['people.manage'],
  it: ['sso.manage', 'settings.manage'],
  analytics: ['activity.view'],
  billing: ['billing.view'],
  compliance: ['policies.manage', 'activity.view'],
});

function permissionSet(value) {
  if (Array.isArray(value)) {
    return new Set(value.filter((entry) => typeof entry === 'string'));
  }
  if (!value || typeof value !== 'object') return new Set();
  if (Array.isArray(value.permissions)) return permissionSet(value.permissions);
  return new Set(
    Object.entries(value)
      .filter(([, enabled]) => enabled === true)
      .map(([key]) => key),
  );
}

function roleDefinitionMap(org, roles) {
  const map = new Map();
  const lists = [roles, org?.adminRoles, org?.assignedAdminRoles];
  for (const list of lists) {
    if (!Array.isArray(list)) continue;
    for (const entry of list) {
      if (!entry || typeof entry !== 'object') continue;
      if (entry.id) map.set(String(entry.id), entry);
      if (entry.slug) map.set(String(entry.slug), entry);
    }
  }
  return map;
}

function assignedRoleIds(org) {
  const ids = new Set();
  for (const list of [org?.adminRoleIds, org?.adminRoles, org?.assignedAdminRoleIds]) {
    if (!Array.isArray(list)) continue;
    for (const entry of list) {
      if (typeof entry === 'string') ids.add(entry);
      else if (entry?.id) ids.add(String(entry.id));
      else if (entry?.slug) ids.add(String(entry.slug));
    }
  }
  return ids;
}

export function isOrgAdmin(org) {
  return ORG_ADMIN_ROLES.has(String(org?.role || '').toLowerCase());
}

export function isRegularOrgMemberRole(role) {
  return ORG_REGULAR_MEMBER_ROLES.has(String(role || '').toLowerCase());
}

// Custom scoped admin roles grant one permission at a time. The server may
// send the flattened list on the org or only the assigned role definitions.
export function orgHasPermission(org, permission, roles = []) {
  if (!org || !permission) return false;
  if (isOrgAdmin(org)) return true;
  if (isOrgMembershipAdmin(org) && permission === 'people.manage') return true;
  if (permissionSet(org.adminRolePermissions).has(permission)) return true;
  if (permissionSet(org.permissions).has(permission)) return true;
  const defined = Array.isArray(roles) ? roles : [];
  const definitions = roleDefinitionMap(org, defined);
  for (const id of assignedRoleIds(org)) {
    const definition = definitions.get(id);
    if (!definition) {
      const builtinSlug = String(id).toLowerCase().replace(/^builtin[:_/-]/, '');
      if ((ORG_BUILTIN_ADMIN_ROLE_PERMISSIONS[builtinSlug] || []).includes(permission)) {
        return true;
      }
      continue;
    }
    const permissions = permissionSet(definition.permissions);
    if (permissions.size
      ? permissions.has(permission)
      : (ORG_BUILTIN_ADMIN_ROLE_PERMISSIONS[definition.slug] || []).includes(permission)) {
      return true;
    }
  }
  return false;
}

export function hasOrgManagementAccess(org) {
  if (isOrgPeopleAdmin(org)) return true;
  return ORG_ADMIN_ROLE_PERMISSIONS.some((permission) =>
    orgHasPermission(org, permission),
  );
}

export function isOrgPeopleAdmin(org) {
  return (
    ORG_PEOPLE_ROLES.has(String(org?.role || '').toLowerCase()) ||
    orgHasPermission(org, 'people.manage')
  );
}

export function isOrgMembershipAdmin(org) {
  return String(org?.role || '').toLowerCase() === 'membership_admin';
}

export function isOrgOwner(org) {
  return String(org?.role || '').toLowerCase() === 'owner';
}

function workspaceCreationRestricted(effective) {
  return (
    getEffectivePolicyValue(effective, 'workspace.limitCreationToOwners') === true
  );
}

function orgRoleCanCreateWorkspace(role) {
  return ORG_ADMIN_ROLES.has(String(role || '').toLowerCase());
}

export function canCreateWorkspaceInOrg(org, effective) {
  if (!org?.id) return true;
  if (!workspaceCreationRestricted(effective)) return true;
  return orgRoleCanCreateWorkspace(org.role);
}

export function orgWorkspaceIds(org, accountWorkspaces = [], extraWorkspaces = []) {
  const ids = new Set();
  if (!org?.id) return ids;
  for (const row of org.workspaces || []) {
    if (row?.id) ids.add(row.id);
  }
  for (const list of [accountWorkspaces, extraWorkspaces]) {
    for (const row of list || []) {
      if (!row?.id) continue;
      if (row.orgId && row.orgId !== org.id) continue;
      if (row.orgId === org.id || (org.workspaces || []).some((w) => w?.id === row.id)) {
        ids.add(row.id);
      }
    }
  }
  return ids;
}

export function hasOrganisationWorkspace(org, workspace, accountWorkspaces = []) {
  if (!org?.id || !workspace?.id) return false;
  if (workspace.orgId === org.id) return true;
  if ((org.workspaces || []).some((row) => row?.id === workspace.id)) return true;
  return (accountWorkspaces || []).some(
    (row) => row?.id === workspace.id && row?.orgId === org.id,
  );
}

export function manageableOrganisation(
  account,
  { workspaces = [], activeOrgId = null } = {},
) {
  const orgs = Array.isArray(account?.organizations) ? account.organizations : [];
  const candidates = orgs.filter((org) => {
    if (!org?.id || !hasOrgManagementAccess(org)) return false;
    return (
      orgWorkspaceIds(org, account?.workspaces || [], workspaces).size > 1
    );
  });
  if (!candidates.length) return null;
  return (
    candidates.find((org) => org.id === activeOrgId) || candidates[0] || null
  );
}

export function workspaceOrganisation(
  organisations,
  workspace,
  accountWorkspaces = [],
) {
  if (!workspace) return null;
  const orgs = Array.isArray(organisations) ? organisations : [];
  if (workspace.orgId) {
    const direct = orgs.find((org) => org?.id === workspace.orgId);
    if (direct) return direct;
  }
  return (
    orgs.find((org) =>
      hasOrganisationWorkspace(org, workspace, accountWorkspaces),
    ) || null
  );
}

export function orgDisplayName(org, fallback = 'Organisation') {
  if (!org) return fallback;
  const name = typeof org.name === 'string' ? org.name.trim() : '';
  const encrypted =
    typeof org.nameEncrypted === 'string' ? org.nameEncrypted.trim() : '';
  if (name && name !== encrypted) return name;
  const slug = typeof org.slug === 'string' ? org.slug.trim() : '';
  if (slug && !/^org-[0-9a-f-]{16,}$/i.test(slug)) return slug;
  return fallback;
}
