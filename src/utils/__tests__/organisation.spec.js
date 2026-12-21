import { describe, expect, it } from 'vitest';
import {
  canCreateWorkspaceInOrg,
  hasOrganisationWorkspace,
  hasOrgManagementAccess,
  isOrgAdmin,
  isOrgPeopleAdmin,
  isRegularOrgMemberRole,
  manageableOrganisation,
  orgDisplayName,
  orgHasPermission,
  orgWorkspaceIds,
  workspaceOrganisation,
} from '../organisation';

const WS = [
  { id: 'w1', name: 'Design', orgId: 'o1' },
  { id: 'w2', name: 'Client', orgId: 'o1' },
];
const ORG = {
  id: 'o1',
  name: 'Acme',
  role: 'owner',
  workspaces: [{ id: 'w1' }, { id: 'w2' }],
};

describe('organisation helpers', () => {
  it('keeps an org-of-one and non-manager organisations hidden', () => {
    expect(
      manageableOrganisation({
        organizations: [{ ...ORG, workspaces: [{ id: 'w1' }] }],
        workspaces: [WS[0]],
      }),
    ).toBeNull();
    expect(
      manageableOrganisation({
        organizations: [{ ...ORG, role: 'member' }],
        workspaces: WS,
      }),
    ).toBeNull();
  });

  it('returns a manageable organisation spanning 2+ workspaces', () => {
    const account = { organizations: [ORG], workspaces: WS };
    expect(manageableOrganisation(account)).toEqual(ORG);
    expect(orgWorkspaceIds(ORG, WS).size).toBe(2);
    expect(hasOrganisationWorkspace(ORG, WS[0], WS)).toBe(true);
    expect(workspaceOrganisation([ORG], { id: 'w2' }, WS)).toEqual(ORG);
  });

  it('exposes manageable organisations to membership_admin but keeps settings admin-only', () => {
    const membershipAdmin = { ...ORG, role: 'membership_admin' };
    const account = { organizations: [membershipAdmin], workspaces: WS };
    expect(isOrgPeopleAdmin(membershipAdmin)).toBe(true);
    expect(isOrgAdmin(membershipAdmin)).toBe(false);
    expect(manageableOrganisation(account)).toEqual(membershipAdmin);
  });

  it('restricts workspace creation to owner/admin only when the org policy is on', () => {
    const effective = {
      'workspace.limitCreationToOwners': {
        value: true,
        locked: true,
        source: 'organization',
      },
    };
    expect(canCreateWorkspaceInOrg({ id: 'o1', role: 'member' }, effective)).toBe(false);
    expect(canCreateWorkspaceInOrg({ id: 'o1', role: 'membership_admin' }, effective)).toBe(false);
    expect(canCreateWorkspaceInOrg({ id: 'o1', role: 'admin' }, effective)).toBe(true);
    expect(canCreateWorkspaceInOrg({ id: 'o1', role: 'owner' }, effective)).toBe(true);
    expect(canCreateWorkspaceInOrg(null, effective)).toBe(true);
    expect(canCreateWorkspaceInOrg({ id: 'o1', role: 'member' }, {})).toBe(true);
  });

  it('never shows ciphertext or synthetic slug as the organisation name', () => {
    expect(
      orgDisplayName({ name: 'Y2lwaGVy', nameEncrypted: 'Y2lwaGVy', slug: 'acme' }),
    ).toBe('acme');
    expect(
      orgDisplayName({
        name: 'Y2lwaGVy',
        nameEncrypted: 'Y2lwaGVy',
        slug: 'org-12345678-1234-1234-1234-123456789abc',
      }),
    ).toBe('Organisation');
    expect(orgDisplayName({ name: 'Northstar' })).toBe('Northstar');
  });

  it('grants permissions to owners/admins and only scoped permissions to custom roles', () => {
    expect(orgHasPermission({ role: 'owner' }, 'settings.manage')).toBe(true);
    expect(orgHasPermission({ role: 'admin' }, 'billing.view')).toBe(true);
    expect(orgHasPermission({ role: 'member' }, 'settings.manage')).toBe(false);
    expect(orgHasPermission({ role: 'temporary_member' }, 'people.manage')).toBe(false);
    expect(
      orgHasPermission({ role: 'membership_admin' }, 'people.manage'),
    ).toBe(true);
    expect(
      orgHasPermission({ role: 'membership_admin' }, 'settings.manage'),
    ).toBe(false);
  });

  it('resolves ready-made built-in admin roles and custom role definitions', () => {
    expect(
      orgHasPermission(
        { role: 'member', adminRoleIds: ['builtin:it'] },
        'settings.manage',
      ),
    ).toBe(true);
    expect(
      orgHasPermission(
        { role: 'member', adminRoleIds: ['builtin:it'] },
        'people.manage',
      ),
    ).toBe(false);
    expect(
      orgHasPermission(
        { role: 'member', adminRoleIds: ['builtin:billing'] },
        'billing.view',
      ),
    ).toBe(true);
    const customOrg = {
      role: 'member',
      adminRoleIds: ['r1'],
      adminRoles: [{ id: 'r1', permissions: ['activity.view'] }],
    };
    expect(orgHasPermission(customOrg, 'activity.view')).toBe(true);
    expect(orgHasPermission(customOrg, 'billing.view')).toBe(false);
    expect(
      orgHasPermission(
        { role: 'member', adminRoleIds: ['r1'] },
        'activity.view',
        [{ id: 'r1', permissions: ['activity.view'] }],
      ),
    ).toBe(true);
    expect(
      orgHasPermission(
        { role: 'member', adminRolePermissions: ['sso.manage'] },
        'sso.manage',
      ),
    ).toBe(true);
  });

  it('treats temporary members as regular members for people-admin targets', () => {
    expect(isRegularOrgMemberRole('temporary_member')).toBe(true);
    expect(isRegularOrgMemberRole('member')).toBe(true);
    expect(isRegularOrgMemberRole('membership_admin')).toBe(false);
    expect(isRegularOrgMemberRole('admin')).toBe(false);
    expect(isOrgPeopleAdmin({ role: 'temporary_member' })).toBe(false);
    const customPeopleOrg = {
      id: 'o1',
      role: 'member',
      adminRoleIds: ['r-people'],
      adminRoles: [{ id: 'r-people', permissions: ['people.manage'] }],
      workspaces: [{ id: 'w1' }, { id: 'w2' }],
    };
    expect(isOrgPeopleAdmin(customPeopleOrg)).toBe(true);
    expect(hasOrgManagementAccess(customPeopleOrg)).toBe(true);
    expect(
      manageableOrganisation({
        organizations: [customPeopleOrg],
        workspaces: WS,
      }),
    ).toEqual(customPeopleOrg);
    expect(
      manageableOrganisation({
        organizations: [{ ...ORG, role: 'member', adminRoleIds: ['builtin:it'] }],
        workspaces: WS,
      }),
    ).not.toBeNull();
  });
});
