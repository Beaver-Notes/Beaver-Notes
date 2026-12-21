import { beforeEach, describe, expect, it, vi } from 'vitest';
import { mount, flushPromises } from '@vue/test-utils';
import { reactive } from 'vue';

const orgApi = vi.hoisted(() => ({
  getOrganizations: vi.fn(),
  getOrganizationMembers: vi.fn(),
  getOrganizationInvites: vi.fn(),
  getOrganizationSubscription: vi.fn(),
  inviteToOrganization: vi.fn(),
  revokeOrganizationInvite: vi.fn(),
  changeOrganizationMemberRole: vi.fn(),
  removeOrganizationMember: vi.fn(),
  leaveOrganization: vi.fn(),
  deleteOrganization: vi.fn(),
  getOrganizationWorkspaceAccess: vi.fn(),
  grantOrganizationWorkspaceAccess: vi.fn(),
  revokeOrganizationWorkspaceAccess: vi.fn(),
  getOrganizationActivity: vi.fn(),
  setOrganizationWorkspaceDefault: vi.fn(),
  getOrganizationAdminRoles: vi.fn(),
  createOrganizationAdminRole: vi.fn(),
  updateOrganizationAdminRole: vi.fn(),
  deleteOrganizationAdminRole: vi.fn(),
  setOrganizationMemberAdminRoles: vi.fn(),
  listOrganizationScimTokens: vi.fn(),
  createOrganizationScimToken: vi.fn(),
  deleteOrganizationScimToken: vi.fn(),
}));
const workspaceApi = vi.hoisted(() => ({
  addMember: vi.fn(),
  getWorkspaceMembers: vi.fn(),
  removeMember: vi.fn(),
}));
const adminApi = vi.hoisted(() => ({
  changeMemberRole: vi.fn(),
  getAdminAudit: vi.fn(),
}));
const auditApi = vi.hoisted(() => ({
  getOrganizationAudit: vi.fn(),
}));
const ssoApi = vi.hoisted(() => ({
  listSsoConfigs: vi.fn(),
  createSsoConfig: vi.fn(),
  updateSsoConfig: vi.fn(),
  deleteSsoConfig: vi.fn(),
  listOrganizationSsoConfigs: vi.fn(),
  createOrganizationSsoConfig: vi.fn(),
  updateOrganizationSsoConfig: vi.fn(),
  deleteOrganizationSsoConfig: vi.fn(),
}));
const cloudApi = vi.hoisted(() => ({
  fetchWorkspaces: vi.fn(async () => {}),
  autoProvisionPendingKeys: vi.fn(async () => {}),
}));
const imageApi = vi.hoisted(() => ({
  getOrganizationImageObjectUrl: vi.fn(async () => null),
  getAccountImageObjectUrl: vi.fn(async () => null),
  uploadOrganizationImage: vi.fn(async () => ({ hasImage: true })),
  deleteOrganizationImage: vi.fn(async () => ({ hasImage: false })),
}));
const policiesApi = vi.hoisted(() => ({
  getOrganizationPolicy: vi.fn(),
  updateOrganizationPolicy: vi.fn(),
  getOrganizationEffectivePolicy: vi.fn(),
  getWorkspacePolicy: vi.fn(),
  updateWorkspacePolicy: vi.fn(),
  getWorkspaceEffectivePolicy: vi.fn(),
}));
const workspaceState = vi.hoisted(() => ({ workspaces: [] }));
const prepareImageMock = vi.hoisted(() =>
  vi.fn(async () => ({ blob: new Blob(['jpeg'], { type: 'image/jpeg' }) })),
);
const router = vi.hoisted(() => ({ push: vi.fn() }));
const dialogs = vi.hoisted(() => ({ confirm: vi.fn(), alert: vi.fn(), prompt: vi.fn() }));
const accountState = vi.hoisted(() => ({
  serverUrl: 'https://api.test',
  activeAccountId: 'me',
  activeWorkspaceId: 'w1',
  activeOrgId: 'o1',
  profile: { id: 'me' },
  activeAccount: null,
}));

vi.mock('@/lib/api/organizations', () => orgApi);
vi.mock('@/lib/api/workspaces', () => workspaceApi);
vi.mock('@/lib/api/admin', () => adminApi);
vi.mock('@/lib/api/audit', () => auditApi);
vi.mock('@/lib/api/sso', () => ssoApi);
vi.mock('@/lib/api/policies', () => policiesApi);
vi.mock('@/lib/api/images', () => imageApi);
vi.mock('@/utils/images/prepareImage', () => ({ prepareImage: prepareImageMock }));
vi.mock('@/composable/useCloudWorkspaces', () => ({
  useCloudWorkspaces: () => cloudApi,
}));
vi.mock('@/lib/dialog', () => ({ useDialog: () => dialogs }));
vi.mock('@/store/account', () => ({ useAccountStore: () => accountState }));
vi.mock('@/store/workspace', () => ({
  useWorkspaceStore: () => ({
    activeId: 'w1',
    get workspaces() {
      return workspaceState.workspaces;
    },
  }),
}));
vi.mock('vue-router', () => ({ useRouter: () => router }));
const translations = reactive({
  organisation: {},
  teamAdmin: { owner: 'Owner', admin: 'Admin', member: 'Member', editor: 'Editor', viewer: 'Viewer' },
});
vi.mock('@/composable/useTranslations', () => ({
  useTranslations: () => ({ translations }),
}));

import Organisation from '../Organisation.vue';
import { resetPolicyStore } from '@/store/policy';

const OWNER = { id: 'o1', slug: 'acme', role: 'owner', nameEncrypted: 'Y2lwaGVy', name: 'Acme' };
const WORKSPACES = [
  { id: 'w1', name: 'Design', memberCount: 4 },
  { id: 'w2', name: 'Client Projects', memberCount: 2 },
];

const selectStub = {
  props: ['modelValue', 'disabled'],
  emits: ['update:modelValue'],
  template:
    '<select :value="modelValue" :disabled="disabled" @change="$emit(\'update:modelValue\', $event.target.value)"><slot /></select>',
};
const inputStub = {
  props: ['modelValue', 'disabled', 'placeholder'],
  emits: ['update:modelValue'],
  template:
    '<input :value="modelValue" :disabled="disabled" :placeholder="placeholder" @input="$emit(\'update:modelValue\', $event.target.value)" />',
};
const buttonStub = {
  props: ['disabled'],
  emits: ['click'],
  template:
    '<button type="button" :disabled="disabled" @click="$emit(\'click\')"><slot /></button>',
};

function mountPage() {
  return mount(Organisation, {
    global: {
      stubs: {
        SettingsGroup: {
          props: ['title', 'badge'],
          template: '<section><h2>{{ title }}</h2><slot /></section>',
        },
        SettingsRow: {
          props: ['label', 'description'],
          template:
            '<div><span>{{ label }}</span><small v-if="description">{{ description }}</small><slot /></div>',
        },
        RulesGroup: {
          props: ['mode', 'orgId', 'workspaceCount', 'canEdit'],
          template:
            '<div data-testid="rules-group" :data-mode="mode" :data-workspace-count="workspaceCount" :data-can-edit="String(canEdit)" />',
        },
        'ui-switch': {
          props: ['modelValue', 'disabled'],
          emits: ['update:modelValue'],
          template:
            '<button type="button" role="switch" :aria-checked="String(!!modelValue)" :disabled="disabled" @click="!disabled && $emit(\'update:modelValue\', !modelValue)" />',
        },
        'ui-select': selectStub,
        'ui-input': inputStub,
        'ui-button': buttonStub,
        'ui-user-avatar': {
          props: ['name', 'src', 'size'],
          template: '<span data-testid="user-avatar" :data-src="src">{{ name }}</span>',
        },
        'v-remixicon': true,
      },
    },
  });
}

describe('Organisation settings page', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    resetPolicyStore();
    accountState.activeAccount = {
      id: 'me',
      organizations: [
        {
          id: 'o1',
          name: 'Acme',
          role: 'owner',
          subscription: { plan: 'enterprise' },
          workspaces: WORKSPACES,
        },
      ],
      workspaces: [
        { id: 'w1', name: 'Design', orgId: 'o1' },
        { id: 'w2', name: 'Client Projects', orgId: 'o1' },
      ],
    };
    orgApi.getOrganizations.mockResolvedValue([OWNER]);
    orgApi.getOrganizationMembers.mockResolvedValue([
      { accountId: 'me', username: 'maya', role: 'owner' },
      { accountId: 'u2', username: 'grace', role: 'member' },
    ]);
    orgApi.getOrganizationInvites.mockResolvedValue([]);
    orgApi.getOrganizationWorkspaceAccess.mockResolvedValue({
      workspaces: WORKSPACES,
      members: [
        { accountId: 'me', username: 'maya', orgRole: 'owner', roles: {} },
        {
          accountId: 'u2',
          username: 'grace',
          orgRole: 'member',
          roles: { w1: 'viewer' },
        },
      ],
    });
    orgApi.grantOrganizationWorkspaceAccess.mockResolvedValue({});
    orgApi.revokeOrganizationWorkspaceAccess.mockResolvedValue({});
    orgApi.getOrganizationActivity.mockResolvedValue({ activity: [] });
    orgApi.setOrganizationWorkspaceDefault.mockResolvedValue({});
    orgApi.getOrganizationAdminRoles.mockResolvedValue([]);
    orgApi.createOrganizationAdminRole.mockResolvedValue({ id: 'role-1' });
    orgApi.updateOrganizationAdminRole.mockResolvedValue({ id: 'role-1' });
    orgApi.deleteOrganizationAdminRole.mockResolvedValue({ deleted: true });
    orgApi.setOrganizationMemberAdminRoles.mockResolvedValue({});
    orgApi.listOrganizationScimTokens.mockResolvedValue([]);
    orgApi.createOrganizationScimToken.mockResolvedValue({
      id: 'scim-1',
      name: 'Okta',
      token: 'scim-secret-token',
    });
    orgApi.deleteOrganizationScimToken.mockResolvedValue({ deleted: true });
    cloudApi.fetchWorkspaces.mockClear();
    cloudApi.autoProvisionPendingKeys.mockClear();
    imageApi.getOrganizationImageObjectUrl.mockResolvedValue(null);
    imageApi.getAccountImageObjectUrl.mockReset();
    imageApi.getAccountImageObjectUrl.mockResolvedValue(null);
    workspaceState.workspaces = [];
    orgApi.getOrganizationSubscription.mockResolvedValue({
      plan: 'enterprise',
      seats: 5,
      storageUsedBytes: 0,
      storageQuotaBytes: Number.MAX_SAFE_INTEGER,
    });
    orgApi.deleteOrganization.mockResolvedValue({ deleted: true });
    workspaceApi.getWorkspaceMembers.mockImplementation(async (workspaceId) => ({
      members:
        workspaceId === 'w1'
          ? [
              { userId: 'me', role: 'owner' },
              { userId: 'u2', role: 'viewer' },
            ]
          : [{ userId: 'me', role: 'owner' }],
    }));
    workspaceApi.addMember.mockResolvedValue({});
    workspaceApi.removeMember.mockResolvedValue({});
    adminApi.changeMemberRole.mockResolvedValue({});
    adminApi.getAdminAudit.mockResolvedValue({ logs: [] });
    auditApi.getOrganizationAudit.mockResolvedValue({ logs: [] });
    ssoApi.listSsoConfigs.mockResolvedValue([]);
    ssoApi.listOrganizationSsoConfigs.mockResolvedValue([]);
    ssoApi.createOrganizationSsoConfig.mockResolvedValue({ id: 'sso-1' });
    ssoApi.updateOrganizationSsoConfig.mockResolvedValue({ id: 'sso-1' });
    ssoApi.deleteOrganizationSsoConfig.mockResolvedValue({});
    policiesApi.getOrganizationPolicy.mockReset();
    policiesApi.updateOrganizationPolicy.mockReset();
    policiesApi.getOrganizationEffectivePolicy.mockReset();
    policiesApi.getOrganizationEffectivePolicy.mockResolvedValue({ policy: {} });
    policiesApi.getWorkspacePolicy.mockReset();
    policiesApi.updateWorkspacePolicy.mockReset();
    policiesApi.getWorkspaceEffectivePolicy.mockReset();
    policiesApi.getWorkspaceEffectivePolicy.mockResolvedValue({ policy: {} });
    policiesApi.getOrganizationPolicy.mockResolvedValue({
      policy: {},
      locked: {},
      revision: 1,
      updatedAt: null,
    });
    policiesApi.updateOrganizationPolicy.mockImplementation(
      async (_id, body) => ({
        ...body,
        revision: (body.revision || 0) + 1,
        updatedAt: null,
      }),
    );
  });

  it('shows organisation identity, plan, workspaces, people once with workspace roles and rules', async () => {
    const wrapper = mountPage();
    await vi.waitFor(() => expect(wrapper.vm.selected).toBeTruthy());
    await flushPromises();

    expect(wrapper.text()).toContain('Acme');
    expect(wrapper.text()).not.toContain('Y2lwaGVy');
    expect(wrapper.text()).toContain('Enterprise, Organisation');
    expect(wrapper.findAll('[data-testid="organisation-workspace-row"]')).toHaveLength(2);
    expect(wrapper.text()).toContain('Design');
    expect(wrapper.text()).toContain('Client Projects');
    expect(wrapper.findAll('[data-testid="organisation-person"]')).toHaveLength(2);
    const subtitles = wrapper.findAll('[data-testid="person-subtitle"]').map((el) => el.text());
    expect(subtitles[0]).toContain('All workspaces');
    expect(subtitles[1]).toContain('Design (Viewer)');
    expect(wrapper.find('[data-testid="rules-group"]').attributes('data-workspace-count')).toBe('2');
    expect(wrapper.find('[data-testid="organisation-sso"]').exists()).toBe(true);
    expect(orgApi.getOrganizationMembers).toHaveBeenCalledTimes(1);
  });

  it('hides the page for an org-of-one or non-manager, and shows no organisation concept', async () => {
    accountState.activeAccount.organizations[0].workspaces = [{ id: 'w1', name: 'Design' }];
    accountState.activeAccount.workspaces = [{ id: 'w1', name: 'Design', orgId: 'o1' }];
    const wrapper = mountPage();
    await flushPromises();
    expect(wrapper.find('[data-testid="organisation-unavailable"]').exists()).toBe(true);
    expect(wrapper.text()).not.toContain('Organisation storage');
  });

  it('opens the Edit access sheet, searches workspaces and saves role changes', async () => {
    const wrapper = mountPage();
    await vi.waitFor(() => expect(wrapper.vm.selected).toBeTruthy());
    await flushPromises();

    await wrapper.find('[data-testid="edit-access-u2"]').trigger('click');
    const sheet = wrapper.find('[data-testid="access-sheet"]');
    expect(sheet.exists()).toBe(true);
    expect(sheet.text()).toContain('Design');
    expect(sheet.text()).toContain('Client Projects');

    await sheet.find('[data-testid="access-search"]').setValue('Client');
    expect(wrapper.findAll('[data-testid="access-workspace-row"]')).toHaveLength(1);
    expect(wrapper.find('[data-testid="access-workspace-row"]').text()).toContain('Client Projects');

    const checkbox = wrapper.find('[data-testid="access-workspace-row"] input[type="checkbox"]');
    await checkbox.setValue(true);
    await wrapper.find('[data-testid="access-save"]').trigger('click');
    await flushPromises();

    expect(orgApi.grantOrganizationWorkspaceAccess).toHaveBeenCalledWith(
      'o1',
      'w2',
      'u2',
      'editor',
      { baseUrl: 'https://api.test' },
    );
    expect(cloudApi.fetchWorkspaces).toHaveBeenCalled();
    expect(cloudApi.autoProvisionPendingKeys).toHaveBeenCalled();
    expect(wrapper.find('[data-testid="access-sheet"]').exists()).toBe(false);
  });

  it('removes workspace access directly without claiming the key is rotated', async () => {
    const wrapper = mountPage();
    await vi.waitFor(() => expect(wrapper.vm.selected).toBeTruthy());
    await flushPromises();

    await wrapper.find('[data-testid="edit-access-u2"]').trigger('click');
    expect(wrapper.find('[data-testid="access-sheet"]').text()).not.toContain(
      'rotates that workspace',
    );
    const checkbox = wrapper.find('[data-testid="access-workspace-row"] input[type="checkbox"]');
    await checkbox.setValue(false);
    await wrapper.find('[data-testid="access-save"]').trigger('click');
    await flushPromises();

    expect(orgApi.revokeOrganizationWorkspaceAccess).toHaveBeenCalledWith(
      'o1',
      'w1',
      'u2',
      { baseUrl: 'https://api.test' },
    );
  });

  it('restricts organisation role changes to org owners', async () => {
    accountState.activeAccount.organizations[0].role = 'admin';
    orgApi.getOrganizations.mockResolvedValue([{ ...OWNER, role: 'admin' }]);
    const wrapper = mountPage();
    await vi.waitFor(() => expect(wrapper.vm.selected).toBeTruthy());
    await flushPromises();

    expect(wrapper.find('[data-testid="edit-access-u2"]').exists()).toBe(true);
    const selects = wrapper.findAll('select');
    expect(selects.some((select) => select.text().includes('Member') && select.text().includes('Admin') && !select.text().includes('Editor'))).toBe(false);
  });

  it('loads everyday organisation activity and exports CSV for owner/admin', async () => {
    orgApi.getOrganizationActivity.mockResolvedValue({
      activity: [
        {
          event: 'member.role_changed',
          workspaceId: 'w1',
          workspaceName: 'ab'.repeat(32),
          actorUsername: 'maya',
          targetUsername: 'grace',
          previousRole: 'viewer',
          role: 'editor',
          createdAt: new Date().toISOString(),
        },
      ],
    });
    const wrapper = mountPage();
    await vi.waitFor(() => expect(wrapper.vm.selected).toBeTruthy());
    await flushPromises();

    await wrapper.find('[data-testid="activity-load-button"]').trigger('click');
    await vi.waitFor(() =>
      expect(wrapper.find('[data-testid="activity-list"]').exists()).toBe(true),
    );
    expect(orgApi.getOrganizationActivity).toHaveBeenCalledWith('o1', {
      baseUrl: 'https://api.test',
    });
    expect(auditApi.getOrganizationAudit).not.toHaveBeenCalled();
    expect(wrapper.text()).toContain('Role: Viewer → Editor');
    expect(wrapper.text()).toContain('Workspace: Design');
    expect(wrapper.text()).not.toContain('ab'.repeat(32));
    expect(wrapper.find('[data-testid="activity-export-csv"]').exists()).toBe(true);
  });

  it('uses organisation SSO endpoints instead of a workspace SSO route', async () => {
    ssoApi.listOrganizationSsoConfigs.mockResolvedValue([
      { id: 'cfg-1', protocol: 'saml', slug: 'acme' },
    ]);
    const wrapper = mountPage();
    await vi.waitFor(() => expect(wrapper.vm.selected).toBeTruthy());
    await flushPromises();

    expect(ssoApi.listOrganizationSsoConfigs).toHaveBeenCalledWith('o1', {
      baseUrl: 'https://api.test',
    });
    expect(ssoApi.listSsoConfigs).not.toHaveBeenCalled();
    expect(wrapper.text()).toContain('acme');
  });

  it('shows the organisation image with change/remove controls and removes through the image API', async () => {
    imageApi.getOrganizationImageObjectUrl.mockResolvedValue('blob:org-image');
    imageApi.deleteOrganizationImage.mockResolvedValue({ hasImage: false });
    const wrapper = mountPage();
    await vi.waitFor(() => expect(wrapper.vm.selected).toBeTruthy());
    await flushPromises();

    expect(wrapper.find('[data-testid="identity-image-preview"]').attributes('src')).toBe(
      'blob:org-image',
    );
    expect(wrapper.find('[data-testid="identity-image-change"]').text()).toContain(
      'Change image',
    );
    await wrapper.find('[data-testid="identity-image-remove"]').trigger('click');
    await flushPromises();
    expect(imageApi.deleteOrganizationImage).toHaveBeenCalledWith('o1', {
      baseUrl: 'https://api.test',
    });
  });

  it('uploads a new organisation image when IdentityHeader emits a File', async () => {
    const wrapper = mountPage();
    await vi.waitFor(() => expect(wrapper.vm.selected).toBeTruthy());
    await flushPromises();

    const file = new File(['jpeg'], 'logo.jpg', { type: 'image/jpeg' });
    wrapper.findComponent({ name: 'IdentityHeader' }).vm.$emit('image-change', file);
    await flushPromises();

    expect(prepareImageMock).toHaveBeenCalledWith(file);
    expect(imageApi.uploadOrganizationImage).toHaveBeenCalledWith(
      'o1',
      expect.any(Blob),
      { baseUrl: 'https://api.test' },
    );
    expect(imageApi.getOrganizationImageObjectUrl).toHaveBeenCalledWith('o1', {
      baseUrl: 'https://api.test',
      accountId: 'me',
      force: true,
    });
  });

  it('keeps personal workspaces out of the organisation list and access sheet', async () => {
    workspaceState.workspaces = [
      { id: 'personal-1', name: 'Personal', role: 'owner' },
      { id: 'w1', name: 'Design', orgId: 'o1' },
    ];
    const wrapper = mountPage();
    await vi.waitFor(() => expect(wrapper.vm.selected).toBeTruthy());
    await flushPromises();

    expect(wrapper.findAll('[data-testid="organisation-workspace-row"]')).toHaveLength(2);
    expect(wrapper.text()).not.toContain('Personal');
    await wrapper.find('[data-testid="edit-access-u2"]').trigger('click');
    const sheet = wrapper.find('[data-testid="access-sheet"]');
    expect(sheet.findAll('[data-testid="access-workspace-row"]')).toHaveLength(2);
    expect(sheet.text()).not.toContain('Personal');
  });

  it('shows and loads SSO on the Team plan too', async () => {
    accountState.activeAccount.organizations[0].subscription = { plan: 'team' };
    orgApi.getOrganizationSubscription.mockResolvedValue({
      plan: 'team',
      seats: 5,
      storageUsedBytes: 0,
      storageQuotaBytes: 100,
    });
    ssoApi.listOrganizationSsoConfigs.mockResolvedValue([
      { id: 'cfg-1', protocol: 'saml', slug: 'acme' },
    ]);
    const wrapper = mountPage();
    await vi.waitFor(() => expect(wrapper.vm.selected).toBeTruthy());
    await flushPromises();

    expect(wrapper.find('[data-testid="organisation-sso"]').exists()).toBe(true);
    expect(ssoApi.listOrganizationSsoConfigs).toHaveBeenCalledWith('o1', {
      baseUrl: 'https://api.test',
    });
  });

  it('uses hasIdpCert/hasSpPrivateKey hints and can clear allowedEmailDomains on edit', async () => {
    const cfg = {
      id: 'cfg-1',
      protocol: 'saml',
      slug: 'acme',
      allowedEmailDomains: 'acme.test',
      hasIdpCert: true,
      hasSpPrivateKey: true,
    };
    ssoApi.listOrganizationSsoConfigs.mockResolvedValue([cfg]);
    const wrapper = mountPage();
    await vi.waitFor(() => expect(wrapper.vm.selected).toBeTruthy());
    await flushPromises();

    wrapper.vm.ssoEditConfig(cfg);
    await flushPromises();
    expect(wrapper.find('[data-testid="sso-idp-cert-saved"]').exists()).toBe(true);
    expect(wrapper.find('[data-testid="sso-sp-private-key-saved"]').exists()).toBe(true);
    expect(wrapper.vm.sso.form.idpCert).toBe('');
    expect(wrapper.vm.sso.form.spPrivateKey).toBe('');
    expect(wrapper.vm.sso.form.allowedEmailDomains).toBe('acme.test');

    wrapper.vm.sso.form.allowedEmailDomains = '';
    await wrapper.vm.ssoSaveConfig();
    await flushPromises();

    expect(ssoApi.updateOrganizationSsoConfig).toHaveBeenCalledTimes(1);
    const payload = ssoApi.updateOrganizationSsoConfig.mock.calls[0][2];
    expect(payload.allowedEmailDomains).toBe('');
    expect(payload.idpCert).toBeUndefined();
    expect(payload.spPrivateKey).toBeUndefined();
    expect(ssoApi.updateOrganizationSsoConfig).toHaveBeenCalledWith(
      'o1',
      'cfg-1',
      expect.any(Object),
      { baseUrl: 'https://api.test' },
    );
  });

  it('creates an invite, keeps the one-time token, and revokes with it', async () => {
    orgApi.inviteToOrganization.mockResolvedValue({
      token: 'raw-invite-token',
      invite: {
        id: 'inv-new',
        role: 'member',
        requireApproval: false,
        maxUses: 0,
        expiresAt: null,
      },
    });
    orgApi.getOrganizationInvites.mockResolvedValue([
      {
        id: 'inv-new',
        role: 'member',
        requireApproval: false,
        maxUses: 0,
        expiresAt: null,
      },
    ]);
    dialogs.confirm.mockImplementation((options) => options.onConfirm());
    const wrapper = mountPage();
    await vi.waitFor(() => expect(wrapper.vm.selected).toBeTruthy());
    await flushPromises();

    const create = wrapper.find('[data-testid="org-create-invite"]');
    expect(create.text()).toContain('Create invite link');
    await wrapper.find('[data-testid="org-invite-email"]').setValue('person@example.com');
    await create.trigger('click');
    await flushPromises();

    expect(orgApi.inviteToOrganization).toHaveBeenCalledWith(
      'o1',
      { role: 'member', requireApproval: false, email: 'person@example.com' },
      { baseUrl: 'https://api.test' },
    );
    expect(wrapper.find('[data-testid="org-created-invite"]').text()).toContain(
      'raw-invite-token',
    );
    expect(wrapper.text()).not.toContain('Invitation sent');
    expect(wrapper.text()).not.toContain('email sent');

    const row = wrapper.find('[data-testid="org-invite-row"]');
    expect(row.exists()).toBe(true);
    expect(row.text()).toContain('Member');
    const revoke = row.find('[data-testid="org-invite-revoke"]');
    expect(revoke.exists()).toBe(true);
    await revoke.trigger('click');
    await flushPromises();
    expect(orgApi.revokeOrganizationInvite).toHaveBeenCalledWith('o1', 'raw-invite-token', {
      baseUrl: 'https://api.test',
    });
  });

  it('renders safe pending invites and omits Revoke when no token is available', async () => {
    orgApi.getOrganizationInvites.mockResolvedValue([
      {
        id: 'inv-old',
        role: 'admin',
        requireApproval: true,
        maxUses: 0,
        expiresAt: null,
        tokenHash: 'hidden-token-hash',
        createdBy: 'u-creator',
        approvedBy: 'u-approver',
        email: 'raw@example.com',
      },
    ]);
    const wrapper = mountPage();
    await vi.waitFor(() => expect(wrapper.vm.selected).toBeTruthy());
    await flushPromises();

    const row = wrapper.find('[data-testid="org-invite-row"]');
    expect(row.exists()).toBe(true);
    expect(row.text()).toContain('Admin');
    expect(row.text()).toContain('Needs approval');
    expect(row.text()).not.toContain('hidden-token-hash');
    expect(row.text()).not.toContain('u-creator');
    expect(row.text()).not.toContain('u-approver');
    expect(row.text()).not.toContain('raw@example.com');
    expect(row.find('[data-testid="org-invite-revoke"]').exists()).toBe(false);
    expect(row.find('[data-testid="org-invite-revoke-unavailable"]').exists()).toBe(true);
  });

  it('offers the admin role in the workspace access sheet', async () => {
    const wrapper = mountPage();
    await vi.waitFor(() => expect(wrapper.vm.selected).toBeTruthy());
    await flushPromises();

    await wrapper.find('[data-testid="edit-access-u2"]').trigger('click');
    const select = wrapper.find('[data-testid="access-workspace-row"] select');
    expect(select.text()).toContain('Admin');
    await wrapper.find('[data-testid="access-workspace-row"] input[type="checkbox"]').setValue(true);
    await select.setValue('admin');
    await wrapper.find('[data-testid="access-save"]').trigger('click');
    await flushPromises();
    expect(orgApi.grantOrganizationWorkspaceAccess).toHaveBeenCalledWith(
      'o1',
      'w1',
      'u2',
      'admin',
      { baseUrl: 'https://api.test' },
    );
  });

  it('shows cached authenticated profile images on people rows', async () => {
    imageApi.getAccountImageObjectUrl.mockImplementation(async (id) =>
      id === 'u2' ? 'blob:grace' : null,
    );
    const wrapper = mountPage();
    await vi.waitFor(() => expect(wrapper.vm.selected).toBeTruthy());
    await flushPromises();
    await vi.waitFor(() => {
      const rows = wrapper.findAll('[data-testid="organisation-person"]');
      const grace = rows.find((row) => row.text().includes('grace'));
      expect(grace?.find('[data-testid="user-avatar"]').attributes('data-src')).toBe(
        'blob:grace',
      );
    });
    expect(imageApi.getAccountImageObjectUrl).toHaveBeenCalledWith('u2', {
      baseUrl: 'https://api.test',
      accountId: 'me',
    });
  });

  it('removes the dead organisation delete action and its contradictory copy', async () => {
    const wrapper = mountPage();
    await vi.waitFor(() => expect(wrapper.vm.selected).toBeTruthy());
    await flushPromises();

    expect(wrapper.find('[data-testid="delete-organisation"]').exists()).toBe(false);
    expect(wrapper.text()).not.toContain('Delete organisation');
    expect(wrapper.text()).not.toContain('still has workspaces');
  });

  it('offers Membership admin in the role select only on Enterprise', async () => {
    const enterprise = mountPage();
    await vi.waitFor(() => expect(enterprise.vm.selected).toBeTruthy());
    await flushPromises();
    const roleSelect = enterprise.find('[data-testid="org-role-u2"]');
    expect(roleSelect.exists()).toBe(true);
    expect(roleSelect.text()).toContain('Membership admin');

    accountState.activeAccount.organizations[0].subscription = { plan: 'team' };
    orgApi.getOrganizations.mockResolvedValue([
      { ...OWNER, role: 'owner', subscription: { plan: 'team' } },
    ]);
    orgApi.getOrganizationSubscription.mockResolvedValue({
      plan: 'team',
      seats: 5,
      storageUsedBytes: 0,
      storageQuotaBytes: 100,
    });
    const team = mountPage();
    await vi.waitFor(() => expect(team.vm.selected).toBeTruthy());
    await flushPromises();
    const teamRoleSelect = team.find('[data-testid="org-role-u2"]');
    expect(teamRoleSelect.exists()).toBe(true);
    expect(teamRoleSelect.text()).not.toContain('Membership admin');
  });

  it('blocks assigning Membership admin when the org is not Enterprise', async () => {
    accountState.activeAccount.organizations[0].subscription = { plan: 'team' };
    orgApi.getOrganizations.mockResolvedValue([
      { ...OWNER, role: 'owner', subscription: { plan: 'team' } },
    ]);
    orgApi.getOrganizationSubscription.mockResolvedValue({
      plan: 'team',
      seats: 5,
      storageUsedBytes: 0,
      storageQuotaBytes: 100,
    });
    const wrapper = mountPage();
    await vi.waitFor(() => expect(wrapper.vm.selected).toBeTruthy());
    await flushPromises();
    wrapper.vm.changeRole({ accountId: 'u2', role: 'member' }, 'membership_admin');
    expect(dialogs.confirm).not.toHaveBeenCalled();
    expect(dialogs.alert).toHaveBeenCalledWith(
      expect.objectContaining({
        body: expect.stringContaining('Enterprise'),
      }),
    );
  });

  it('gives membership_admin people access but hides org settings and owner escalation', async () => {
    accountState.activeAccount.organizations[0].role = 'membership_admin';
    orgApi.getOrganizations.mockResolvedValue([
      { ...OWNER, role: 'membership_admin' },
    ]);
    orgApi.getOrganizationMembers.mockResolvedValue([
      { accountId: 'me', username: 'maya', role: 'membership_admin' },
      { accountId: 'u-owner', username: 'olivia', role: 'owner' },
      { accountId: 'u-admin', username: 'ada', role: 'admin' },
      { accountId: 'u-madmin', username: 'morgan', role: 'membership_admin' },
      { accountId: 'u2', username: 'grace', role: 'member' },
    ]);
    orgApi.getOrganizationWorkspaceAccess.mockResolvedValue({
      workspaces: WORKSPACES,
      members: [
        { accountId: 'u2', username: 'grace', orgRole: 'member', roles: { w1: 'viewer' } },
      ],
    });
    const wrapper = mountPage();
    await vi.waitFor(() => expect(wrapper.vm.selected).toBeTruthy());
    await flushPromises();

    expect(wrapper.find('[data-testid="org-name-field"]').exists()).toBe(false);
    expect(wrapper.find('[data-testid="identity-image-change"]').exists()).toBe(false);
    expect(wrapper.find('[data-testid="organisation-sso"]').exists()).toBe(false);
    expect(wrapper.find('[data-testid="rules-group"]').attributes('data-can-edit')).toBe('false');
    expect(wrapper.find('[data-testid="org-workspace-creation-toggle"]').attributes('disabled')).toBeDefined();
    expect(wrapper.find('[data-testid="org-create-invite"]').exists()).toBe(true);

    expect(wrapper.find('[data-testid="org-role-u2"]').exists()).toBe(false);
    expect(wrapper.find('[data-testid="edit-access-u2"]').exists()).toBe(true);
    expect(wrapper.find('[data-testid="remove-person-u2"]').exists()).toBe(true);
    expect(wrapper.find('[data-testid="edit-access-u-owner"]').exists()).toBe(false);
    expect(wrapper.find('[data-testid="edit-access-u-admin"]').exists()).toBe(false);
    expect(wrapper.find('[data-testid="edit-access-u-madmin"]').exists()).toBe(false);
    expect(wrapper.find('[data-testid="remove-person-u-admin"]').exists()).toBe(false);
    expect(wrapper.find('[data-testid="remove-person-u-madmin"]').exists()).toBe(false);

    await wrapper.find('[data-testid="edit-access-u2"]').trigger('click');
    const sheet = wrapper.find('[data-testid="access-sheet"]');
    expect(sheet.exists()).toBe(true);
    expect(sheet.find('select').text()).not.toContain('Owner');
    wrapper.vm.setAccessRole('w1', 'owner');
    expect(wrapper.vm.accessDraft.w1).toBe('viewer');
  });

  it('prevents membership_admin from opening or saving access for an existing workspace owner', async () => {
    accountState.activeAccount.organizations[0].role = 'membership_admin';
    orgApi.getOrganizations.mockResolvedValue([
      { ...OWNER, role: 'membership_admin' },
    ]);
    orgApi.getOrganizationWorkspaceAccess.mockResolvedValue({
      workspaces: WORKSPACES,
      members: [
        { accountId: 'u2', username: 'grace', orgRole: 'member', roles: { w1: 'owner' } },
      ],
    });
    const wrapper = mountPage();
    await vi.waitFor(() => expect(wrapper.vm.selected).toBeTruthy());
    await flushPromises();

    expect(wrapper.find('[data-testid="edit-access-u2"]').exists()).toBe(false);
    wrapper.vm.openAccessSheet({ accountId: 'u2', username: 'grace', role: 'member' });
    expect(wrapper.find('[data-testid="access-sheet"]').exists()).toBe(false);
  });

  it('loads the workspace creation limit and saves changes with the policy revision', async () => {
    policiesApi.getOrganizationPolicy.mockResolvedValue({
      policy: {
        'security.allowExport': false,
        'workspace.limitCreationToOwners': true,
      },
      locked: {},
      revision: 4,
      updatedAt: null,
    });
    const wrapper = mountPage();
    await vi.waitFor(() => expect(wrapper.vm.selected).toBeTruthy());
    await flushPromises();

    const toggle = wrapper.find('[data-testid="org-workspace-creation-toggle"]');
    expect(toggle.attributes('aria-checked')).toBe('true');
    expect(toggle.attributes('disabled')).toBeUndefined();

    await toggle.trigger('click');
    await flushPromises();

    expect(policiesApi.updateOrganizationPolicy).toHaveBeenCalledWith(
      'o1',
      {
        policy: {
          'security.allowExport': false,
          'workspace.limitCreationToOwners': false,
        },
        locked: {},
        revision: 4,
      },
      { baseUrl: 'https://api.test' },
    );
    expect(
      wrapper.find('[data-testid="org-workspace-creation-saved"]').exists(),
    ).toBe(true);
  });

  it('shows load errors and revision conflicts for the workspace creation limit', async () => {
    policiesApi.getOrganizationPolicy.mockRejectedValueOnce(new Error('offline'));
    const wrapper = mountPage();
    await vi.waitFor(() => expect(wrapper.vm.selected).toBeTruthy());
    await flushPromises();
    expect(
      wrapper.find('[data-testid="org-workspace-creation-error"]').text(),
    ).toContain('offline');

    policiesApi.getOrganizationPolicy.mockResolvedValue({
      policy: {},
      locked: {},
      revision: 2,
      updatedAt: null,
    });
    await wrapper.vm.loadCreationPolicy();
    await flushPromises();
    policiesApi.updateOrganizationPolicy.mockRejectedValueOnce({
      status: 409,
      message: 'Request failed with status 409',
    });
    await wrapper.find('[data-testid="org-workspace-creation-toggle"]').trigger('click');
    await flushPromises();
    expect(
      wrapper.find('[data-testid="org-workspace-creation-conflict"]').exists(),
    ).toBe(true);
  });

  it('creates a temporary invite with a default 30 day duration and validates 1-365 days', async () => {
    orgApi.inviteToOrganization.mockResolvedValue({
      token: 'temp-invite-token',
      invite: {
        id: 'inv-temp',
        role: 'temporary_member',
        requireApproval: false,
        durationDays: 30,
      },
    });
    const wrapper = mountPage();
    await vi.waitFor(() => expect(wrapper.vm.selected).toBeTruthy());
    await flushPromises();

    const roleSelect = wrapper.find('[data-testid="org-invite-role"]');
    expect(roleSelect.exists()).toBe(true);
    expect(roleSelect.text()).toContain('Temporary member');
    await roleSelect.setValue('temporary_member');
    const duration = wrapper.find('[data-testid="org-invite-duration"]');
    expect(duration.element.value).toBe('30');
    expect(wrapper.find('[data-testid="org-invite-temporary-hint"]').exists()).toBe(true);

    await wrapper.find('[data-testid="org-create-invite"]').trigger('click');
    await flushPromises();
    expect(orgApi.inviteToOrganization).toHaveBeenCalledWith(
      'o1',
      { role: 'temporary_member', requireApproval: false, durationDays: 30 },
      { baseUrl: 'https://api.test' },
    );

    orgApi.inviteToOrganization.mockClear();
    await wrapper.find('[data-testid="org-invite-duration"]').setValue(366);
    await wrapper.find('[data-testid="org-create-invite"]').trigger('click');
    expect(orgApi.inviteToOrganization).not.toHaveBeenCalled();
    expect(wrapper.vm.inviteError).toContain('between 1 and 365');
  });

  it('stages and saves a temporary membership with a required future expiry up to one year', async () => {
    orgApi.changeOrganizationMemberRole.mockResolvedValue({});
    const wrapper = mountPage();
    await vi.waitFor(() => expect(wrapper.vm.selected).toBeTruthy());
    await flushPromises();

    await wrapper.find('[data-testid="org-role-u2"]').setValue('temporary_member');
    expect(wrapper.find('[data-testid="temp-expiry-editor"]').exists()).toBe(true);
    expect(wrapper.find('[data-testid="temp-expiry-label-u2"]').exists()).toBe(true);

    await wrapper.find('[data-testid="temp-expiry-u2"]').setValue('');
    await wrapper.find('[data-testid="temp-save-u2"]').trigger('click');
    await flushPromises();
    expect(orgApi.changeOrganizationMemberRole).not.toHaveBeenCalled();
    expect(wrapper.find('[data-testid="temp-error-u2"]').text()).toContain(
      'expiry date',
    );

    await wrapper.find('[data-testid="temp-expiry-u2"]').setValue('2099-01-01');
    await wrapper.find('[data-testid="temp-save-u2"]').trigger('click');
    await flushPromises();
    expect(orgApi.changeOrganizationMemberRole).not.toHaveBeenCalled();
    expect(wrapper.find('[data-testid="temp-error-u2"]').text()).toContain(
      'one year',
    );

    const future = new Date();
    future.setDate(future.getDate() + 14);
    const value = `${future.getFullYear()}-${String(future.getMonth() + 1).padStart(2, '0')}-${String(future.getDate()).padStart(2, '0')}`;
    await wrapper.find('[data-testid="temp-expiry-u2"]').setValue(value);
    await wrapper.find('[data-testid="temp-save-u2"]').trigger('click');
    await flushPromises();
    expect(orgApi.changeOrganizationMemberRole).toHaveBeenCalledWith(
      'o1',
      'u2',
      'temporary_member',
      { baseUrl: 'https://api.test', expiresAt: expect.any(String) },
    );
  });

  it('lets org admins stage and clear temporary access without changing other roles', async () => {
    accountState.activeAccount.organizations[0].role = 'admin';
    orgApi.getOrganizations.mockResolvedValue([{ ...OWNER, role: 'admin' }]);
    orgApi.getOrganizationMembers.mockResolvedValue([
      { accountId: 'me', username: 'maya', role: 'admin' },
      { accountId: 'u2', username: 'grace', role: 'member' },
    ]);
    const wrapper = mountPage();
    await vi.waitFor(() => expect(wrapper.vm.selected).toBeTruthy());
    await flushPromises();

    const select = wrapper.find('[data-testid="org-role-u2"]');
    expect(select.exists()).toBe(true);
    expect(select.text()).not.toContain('Admin');
    expect(select.text()).toContain('Temporary member');
    await select.setValue('temporary_member');
    expect(wrapper.find('[data-testid="temp-expiry-editor"]').exists()).toBe(true);

    await select.setValue('member');
    expect(wrapper.find('[data-testid="temp-expiry-editor"]').exists()).toBe(false);
    expect(orgApi.changeOrganizationMemberRole).not.toHaveBeenCalled();
  });

  it('treats temporary members as regular people-admin targets with expiry shown', async () => {
    accountState.activeAccount.organizations[0].role = 'membership_admin';
    orgApi.getOrganizations.mockResolvedValue([
      { ...OWNER, role: 'membership_admin' },
    ]);
    const expiresAt = new Date(Date.now() + 7 * 86400000).toISOString();
    orgApi.getOrganizationMembers.mockResolvedValue([
      { accountId: 'me', username: 'maya', role: 'membership_admin' },
      {
        accountId: 'u2',
        username: 'grace',
        role: 'temporary_member',
        expiresAt,
      },
    ]);
    orgApi.getOrganizationWorkspaceAccess.mockResolvedValue({
      workspaces: WORKSPACES,
      members: [
        {
          accountId: 'u2',
          username: 'grace',
          orgRole: 'temporary_member',
          roles: { w1: 'viewer' },
        },
      ],
    });
    const wrapper = mountPage();
    await vi.waitFor(() => expect(wrapper.vm.selected).toBeTruthy());
    await flushPromises();

    expect(wrapper.find('[data-testid="org-role-u2"]').exists()).toBe(false);
    expect(wrapper.find('[data-testid="edit-access-u2"]').exists()).toBe(true);
    expect(wrapper.find('[data-testid="remove-person-u2"]').exists()).toBe(true);
    expect(wrapper.find('[data-testid="temp-expiry-editor"]').exists()).toBe(false);
    const subtitle = wrapper
      .findAll('[data-testid="person-subtitle"]')
      .map((row) => row.text())
      .join(' ');
    expect(subtitle).toContain('Temporary member');
  });

  it('toggles workspace default optimistically and handles success, rollback, conflict and reload', async () => {
    let resolvePut;
    orgApi.setOrganizationWorkspaceDefault.mockImplementationOnce(
      () => new Promise((resolve) => { resolvePut = resolve; }),
    );
    const wrapper = mountPage();
    await vi.waitFor(() => expect(wrapper.vm.selected).toBeTruthy());
    await flushPromises();

    expect(wrapper.find('[data-testid="org-default-workspace-hint"]').exists()).toBe(true);
    expect(wrapper.findAll('[data-testid="default-workspace-badge"]')).toHaveLength(0);
    const toggle = () => wrapper.find('[data-testid="org-workspace-default-w2"]');
    expect(toggle().text()).toContain('Make default');

    await toggle().trigger('click');
    expect(orgApi.setOrganizationWorkspaceDefault).toHaveBeenCalledWith(
      'o1',
      'w2',
      true,
      { baseUrl: 'https://api.test' },
    );
    expect(toggle().text()).toContain('Saving');
    expect(toggle().attributes('disabled')).toBeDefined();
    expect(wrapper.findAll('[data-testid="default-workspace-badge"]')).toHaveLength(1);

    resolvePut({ isDefault: true });
    await flushPromises();
    expect(toggle().text()).toContain('Remove default');
    expect(toggle().attributes('disabled')).toBeUndefined();
    expect(wrapper.findAll('[data-testid="default-workspace-badge"]')).toHaveLength(1);

    orgApi.setOrganizationWorkspaceDefault.mockResolvedValueOnce({ isDefault: false });
    await toggle().trigger('click');
    await flushPromises();
    expect(orgApi.setOrganizationWorkspaceDefault).toHaveBeenLastCalledWith(
      'o1',
      'w2',
      false,
      { baseUrl: 'https://api.test' },
    );
    expect(wrapper.findAll('[data-testid="default-workspace-badge"]')).toHaveLength(0);

    orgApi.setOrganizationWorkspaceDefault.mockRejectedValueOnce(new Error('server down'));
    await toggle().trigger('click');
    await flushPromises();
    expect(wrapper.find('[data-testid="org-workspace-default-error-w2"]').text()).toContain(
      'server down',
    );
    expect(wrapper.findAll('[data-testid="default-workspace-badge"]')).toHaveLength(0);
    expect(toggle().text()).toContain('Make default');

    orgApi.setOrganizationWorkspaceDefault.mockRejectedValueOnce({
      status: 409,
      message: 'conflict',
    });
    await toggle().trigger('click');
    await flushPromises();
    expect(
      wrapper.find('[data-testid="org-workspace-default-conflict-w2"]').exists(),
    ).toBe(true);
    expect(wrapper.findAll('[data-testid="default-workspace-badge"]')).toHaveLength(0);

    const listCalls = orgApi.getOrganizations.mock.calls.length;
    await wrapper
      .find('[data-testid="org-workspace-default-reload-w2"]')
      .trigger('click');
    await flushPromises();
    expect(orgApi.getOrganizations.mock.calls.length).toBeGreaterThan(listCalls);
    expect(
      wrapper.find('[data-testid="org-workspace-default-conflict-w2"]').exists(),
    ).toBe(false);
    expect(
      wrapper.find('[data-testid="org-workspace-default-error-w2"]').exists(),
    ).toBe(false);
  });

  it('gates organisation controls by effective custom permissions', async () => {
    const custom = {
      ...OWNER,
      role: 'member',
      permissions: ['workspaces.manage', 'activity.view'],
    };
    accountState.activeAccount.organizations[0] = {
      ...accountState.activeAccount.organizations[0],
      role: 'member',
      permissions: custom.permissions,
    };
    orgApi.getOrganizations.mockResolvedValue([custom]);
    orgApi.getOrganizationMembers.mockResolvedValue([
      { accountId: 'me', username: 'maya', role: 'member' },
      { accountId: 'u2', username: 'grace', role: 'member' },
    ]);
    const wrapper = mountPage();
    await vi.waitFor(() => expect(wrapper.vm.selected).toBeTruthy());
    await flushPromises();

    expect(wrapper.find('[data-testid="org-workspace-default-w2"]').exists()).toBe(true);
    expect(wrapper.find('[data-testid="org-workspace-creation-toggle"]').attributes('disabled')).toBeDefined();
    expect(wrapper.find('[data-testid="rules-group"]').attributes('data-can-edit')).toBe('false');
    expect(wrapper.find('[data-testid="organisation-sso"]').exists()).toBe(false);
    expect(wrapper.find('[data-testid="organisation-admin-roles"]').exists()).toBe(false);
    expect(wrapper.find('[data-testid="organisation-scim"]').exists()).toBe(false);
    expect(wrapper.find('[data-testid="edit-access-u2"]').exists()).toBe(false);
    expect(wrapper.find('[data-testid="remove-person-u2"]').exists()).toBe(false);
  });

  it('loads ready-made and custom admin roles for Enterprise owners and supports CRUD', async () => {
    dialogs.confirm.mockImplementation((options) => options.onConfirm());
    const builtin = {
      id: 'builtin:it',
      name: 'IT admin',
      permissions: ['sso.manage', 'settings.manage'],
      builtin: true,
    };
    const custom = {
      id: 'r1',
      name: 'Billing viewer',
      permissions: ['billing.view'],
      builtin: false,
    };
    orgApi.getOrganizationAdminRoles.mockResolvedValue([custom, builtin]);
    orgApi.createOrganizationAdminRole.mockResolvedValue({ id: 'r2' });
    orgApi.updateOrganizationAdminRole.mockResolvedValue({ id: 'r1' });
    orgApi.deleteOrganizationAdminRole.mockResolvedValue({ deleted: true });
    const wrapper = mountPage();
    await vi.waitFor(() => expect(wrapper.vm.selected).toBeTruthy());
    await flushPromises();

    expect(orgApi.getOrganizationAdminRoles).toHaveBeenCalledWith('o1', {
      baseUrl: 'https://api.test',
    });
    const group = wrapper.find('[data-testid="organisation-admin-roles"]');
    expect(group.exists()).toBe(true);
    expect(group.find('[data-testid="admin-role-r1"]').text()).toContain('Custom');
    expect(group.find('[data-testid="admin-role-r1"]').text()).toContain('Billing view');
    expect(group.find('[data-testid="admin-role-edit-r1"]').exists()).toBe(true);
    expect(group.find('[data-testid="admin-role-delete-r1"]').exists()).toBe(true);
    expect(group.find('[data-testid="admin-role-builtin:it"]').text()).toContain('Ready-made');
    expect(group.find('[data-testid="admin-role-edit-builtin:it"]').exists()).toBe(false);
    expect(group.find('[data-testid="admin-role-delete-builtin:it"]').exists()).toBe(false);

    await group.find('[data-testid="admin-role-add"]').trigger('click');
    expect(wrapper.find('[data-testid="admin-role-form"]').exists()).toBe(true);
    await wrapper.find('[data-testid="admin-role-save"]').trigger('click');
    expect(wrapper.find('[data-testid="admin-role-form-error"]').exists()).toBe(true);
    expect(orgApi.createOrganizationAdminRole).not.toHaveBeenCalled();

    await wrapper.find('[data-testid="admin-role-name"]').setValue('Support');
    await wrapper.find('[data-testid="admin-role-perm-activity.view"]').setValue(true);
    await wrapper.find('[data-testid="admin-role-save"]').trigger('click');
    await flushPromises();
    expect(orgApi.createOrganizationAdminRole).toHaveBeenCalledWith(
      'o1',
      { name: 'Support', permissions: ['activity.view'] },
      { baseUrl: 'https://api.test' },
    );
    expect(wrapper.find('[data-testid="admin-role-form"]').exists()).toBe(false);

    await wrapper.find('[data-testid="admin-role-edit-r1"]').trigger('click');
    await wrapper.find('[data-testid="admin-role-name"]').setValue('Billing lead');
    await wrapper.find('[data-testid="admin-role-save"]').trigger('click');
    await flushPromises();
    expect(orgApi.updateOrganizationAdminRole).toHaveBeenCalledWith(
      'o1',
      'r1',
      { name: 'Billing lead', permissions: ['billing.view'] },
      { baseUrl: 'https://api.test' },
    );

    const rolesCalls = orgApi.getOrganizationAdminRoles.mock.calls.length;
    await wrapper.find('[data-testid="admin-role-delete-r1"]').trigger('click');
    await flushPromises();
    expect(dialogs.confirm).toHaveBeenCalled();
    expect(orgApi.deleteOrganizationAdminRole).toHaveBeenCalledWith('o1', 'r1', {
      baseUrl: 'https://api.test',
    });
    expect(orgApi.getOrganizationAdminRoles.mock.calls.length).toBeGreaterThan(rolesCalls);
  });

  it('upsells admin roles on non-Enterprise plans and hides them from org admins', async () => {
    accountState.activeAccount.organizations[0].subscription = { plan: 'team' };
    orgApi.getOrganizations.mockResolvedValue([
      { ...OWNER, subscription: { plan: 'team' } },
    ]);
    orgApi.getOrganizationSubscription.mockResolvedValue({
      plan: 'team',
      seats: 5,
      storageUsedBytes: 0,
      storageQuotaBytes: 100,
    });
    const team = mountPage();
    await vi.waitFor(() => expect(team.vm.selected).toBeTruthy());
    await flushPromises();
    expect(team.find('[data-testid="organisation-admin-roles"]').exists()).toBe(true);
    expect(team.find('[data-testid="admin-roles-upsell"]').exists()).toBe(true);
    expect(team.find('[data-testid="admin-role-add"]').exists()).toBe(false);
    expect(orgApi.getOrganizationAdminRoles).not.toHaveBeenCalled();
    team.unmount();

    vi.clearAllMocks();
    dialogs.confirm.mockReset();
    dialogs.alert.mockReset();
    resetPolicyStore();
    accountState.activeAccount.organizations[0].role = 'admin';
    accountState.activeAccount.organizations[0].subscription = { plan: 'enterprise' };
    orgApi.getOrganizations.mockResolvedValue([{ ...OWNER, role: 'admin' }]);
    orgApi.getOrganizationMembers.mockResolvedValue([
      { accountId: 'me', username: 'maya', role: 'admin' },
      { accountId: 'u2', username: 'grace', role: 'member' },
    ]);
    orgApi.getOrganizationInvites.mockResolvedValue([]);
    orgApi.getOrganizationWorkspaceAccess.mockResolvedValue({
      workspaces: WORKSPACES,
      members: [{ accountId: 'u2', username: 'grace', orgRole: 'member', roles: { w1: 'viewer' } }],
    });
    orgApi.getOrganizationActivity.mockResolvedValue({ activity: [] });
    orgApi.getOrganizationSubscription.mockResolvedValue({
      plan: 'enterprise',
      seats: 5,
      storageUsedBytes: 0,
      storageQuotaBytes: 100,
    });
    cloudApi.fetchWorkspaces.mockClear();
    cloudApi.autoProvisionPendingKeys.mockClear();
    policiesApi.getOrganizationPolicy.mockResolvedValue({ policy: {}, locked: {}, revision: 1 });
    policiesApi.getOrganizationEffectivePolicy.mockResolvedValue({ policy: {} });
    ssoApi.listOrganizationSsoConfigs.mockResolvedValue([]);
    auditApi.getOrganizationAudit.mockResolvedValue({ logs: [] });
    imageApi.getOrganizationImageObjectUrl.mockResolvedValue(null);
    imageApi.getAccountImageObjectUrl.mockResolvedValue(null);
    const admin = mountPage();
    await vi.waitFor(() => expect(admin.vm.selected).toBeTruthy());
    await flushPromises();
    expect(admin.find('[data-testid="organisation-admin-roles"]').exists()).toBe(false);
    expect(orgApi.getOrganizationAdminRoles).not.toHaveBeenCalled();
  });

  it('assigns custom admin roles from the access sheet for Enterprise owners', async () => {
    orgApi.getOrganizationAdminRoles.mockResolvedValue([
      { id: 'r1', name: 'Support', permissions: ['activity.view'], builtin: false },
    ]);
    const wrapper = mountPage();
    await vi.waitFor(() => expect(wrapper.vm.selected).toBeTruthy());
    await flushPromises();

    await wrapper.find('[data-testid="edit-access-u2"]').trigger('click');
    const roles = wrapper.find('[data-testid="access-admin-roles"]');
    expect(roles.exists()).toBe(true);
    await roles.find('[data-testid="access-admin-role-r1"]').setValue(true);
    await wrapper.find('[data-testid="access-save"]').trigger('click');
    await flushPromises();
    expect(orgApi.setOrganizationMemberAdminRoles).toHaveBeenCalledWith(
      'o1',
      'u2',
      ['r1'],
      { baseUrl: 'https://api.test' },
    );
    expect(wrapper.find('[data-testid="access-sheet"]').exists()).toBe(false);
  });

  it('loads, creates, copies and revokes SCIM tokens for Enterprise organisations', async () => {
    const copyMock = vi.fn().mockResolvedValue();
    Object.defineProperty(window.navigator, 'clipboard', {
      value: { writeText: copyMock },
      configurable: true,
    });
    const existing = {
      id: 't-old',
      name: 'Existing IdP',
      createdAt: '2026-01-02T00:00:00.000Z',
      lastUsedAt: null,
    };
    orgApi.listOrganizationScimTokens
      .mockResolvedValueOnce([existing])
      .mockResolvedValueOnce([existing])
      .mockResolvedValueOnce([existing, {
        id: 'scim-1',
        name: 'Okta',
        createdAt: '2026-02-03T00:00:00.000Z',
        lastUsedAt: null,
      }]);
    orgApi.createOrganizationScimToken.mockResolvedValue({
      id: 'scim-1',
      name: 'Okta',
      token: 'scim_secret_value',
    });
    dialogs.confirm.mockImplementation((options) => options.onConfirm());
    const wrapper = mountPage();
    await vi.waitFor(() => expect(wrapper.vm.selected).toBeTruthy());
    await flushPromises();

    expect(wrapper.find('[data-testid="organisation-scim"]').exists()).toBe(true);
    expect(wrapper.find('[data-testid="scim-base-url"]').text()).toBe(
      'https://api.test/scim/v2/o1',
    );
    expect(wrapper.findAll('[data-testid="scim-token-row"]')).toHaveLength(1);
    expect(wrapper.find('[data-testid="scim-token-row"]').text()).toContain('Existing IdP');
    expect(wrapper.find('[data-testid="scim-token-row"]').text()).toContain('Never');
    expect(wrapper.find('[data-testid="scim-empty"]').exists()).toBe(false);

    await wrapper.find('[data-testid="scim-token-name"]').setValue('Okta');
    await wrapper.find('[data-testid="scim-token-create"]').trigger('click');
    await flushPromises();
    expect(orgApi.createOrganizationScimToken).toHaveBeenCalledWith(
      'o1',
      { name: 'Okta' },
      { baseUrl: 'https://api.test' },
    );
    expect(wrapper.find('[data-testid="scim-created-token"]').text()).toContain(
      'scim_secret_value',
    );
    expect(wrapper.findAll('[data-testid="scim-token-row"]')).toHaveLength(2);

    await wrapper.find('[data-testid="scim-token-copy"]').trigger('click');
    await flushPromises();
    expect(copyMock).toHaveBeenCalledWith('scim_secret_value');
    expect(wrapper.find('[data-testid="scim-token-copy"]').text()).toContain('Copied');

    await wrapper.find('[data-testid="scim-token-revoke-scim-1"]').trigger('click');
    await flushPromises();
    expect(orgApi.deleteOrganizationScimToken).toHaveBeenCalledWith('o1', 'scim-1', {
      baseUrl: 'https://api.test',
    });
    expect(wrapper.find('[data-testid="scim-created-token"]').exists()).toBe(false);
    expect(orgApi.listOrganizationScimTokens).toHaveBeenCalledTimes(3);
  });

  it('shows SCIM loading and error with retry instead of an empty state', async () => {
    let rejectLoad;
    orgApi.listOrganizationScimTokens.mockImplementationOnce(
      () => new Promise((_, reject) => { rejectLoad = reject; }),
    );
    const wrapper = mountPage();
    await vi.waitFor(() => expect(wrapper.vm.selected).toBeTruthy());
    await vi.waitFor(() => expect(wrapper.vm.scim.loading).toBe(true));
    await flushPromises();
    expect(wrapper.find('[data-testid="scim-loading"]').exists()).toBe(true);
    expect(wrapper.find('[data-testid="scim-empty"]').exists()).toBe(false);

    rejectLoad(new Error('SCIM unavailable'));
    await flushPromises();
    expect(wrapper.find('[data-testid="scim-loading"]').exists()).toBe(false);
    expect(wrapper.find('[data-testid="scim-error"]').text()).toContain('SCIM unavailable');
    expect(wrapper.find('[data-testid="scim-empty"]').exists()).toBe(false);

    orgApi.listOrganizationScimTokens.mockResolvedValueOnce([]);
    await wrapper.find('[data-testid="scim-retry"]').trigger('click');
    await flushPromises();
    expect(wrapper.find('[data-testid="scim-error"]').exists()).toBe(false);
    expect(wrapper.find('[data-testid="scim-empty"]').exists()).toBe(true);
  });

  it('shows SCIM to Enterprise org admins but hides it from members and non-Enterprise orgs', async () => {
    accountState.activeAccount.organizations[0].role = 'admin';
    orgApi.getOrganizations.mockResolvedValue([{ ...OWNER, role: 'admin' }]);
    orgApi.getOrganizationMembers.mockResolvedValue([
      { accountId: 'me', username: 'maya', role: 'admin' },
      { accountId: 'u2', username: 'grace', role: 'member' },
    ]);
    const admin = mountPage();
    await vi.waitFor(() => expect(admin.vm.selected).toBeTruthy());
    await flushPromises();
    expect(admin.find('[data-testid="organisation-scim"]').exists()).toBe(true);
    expect(orgApi.listOrganizationScimTokens).toHaveBeenCalledWith('o1', {
      baseUrl: 'https://api.test',
    });
    admin.unmount();

    vi.clearAllMocks();
    dialogs.confirm.mockReset();
    dialogs.alert.mockReset();
    resetPolicyStore();
    accountState.activeAccount.organizations[0].role = 'member';
    accountState.activeAccount.organizations[0].permissions = ['people.manage'];
    orgApi.getOrganizations.mockResolvedValue([
      { ...OWNER, role: 'member', permissions: ['people.manage'] },
    ]);
    orgApi.getOrganizationMembers.mockResolvedValue([
      { accountId: 'me', username: 'maya', role: 'member' },
      { accountId: 'u2', username: 'grace', role: 'member' },
    ]);
    orgApi.getOrganizationInvites.mockResolvedValue([]);
    orgApi.getOrganizationWorkspaceAccess.mockResolvedValue({
      workspaces: WORKSPACES,
      members: [{ accountId: 'u2', username: 'grace', orgRole: 'member', roles: { w1: 'viewer' } }],
    });
    orgApi.getOrganizationActivity.mockResolvedValue({ activity: [] });
    orgApi.getOrganizationSubscription.mockResolvedValue({
      plan: 'enterprise',
      seats: 5,
      storageUsedBytes: 0,
      storageQuotaBytes: 100,
    });
    cloudApi.fetchWorkspaces.mockClear();
    cloudApi.autoProvisionPendingKeys.mockClear();
    policiesApi.getOrganizationPolicy.mockResolvedValue({ policy: {}, locked: {}, revision: 1 });
    policiesApi.getOrganizationEffectivePolicy.mockResolvedValue({ policy: {} });
    ssoApi.listOrganizationSsoConfigs.mockResolvedValue([]);
    auditApi.getOrganizationAudit.mockResolvedValue({ logs: [] });
    imageApi.getOrganizationImageObjectUrl.mockResolvedValue(null);
    imageApi.getAccountImageObjectUrl.mockResolvedValue(null);
    const member = mountPage();
    await vi.waitFor(() => expect(member.vm.selected).toBeTruthy());
    await flushPromises();
    expect(member.find('[data-testid="organisation-scim"]').exists()).toBe(false);
    expect(orgApi.listOrganizationScimTokens).not.toHaveBeenCalled();
  });
});
