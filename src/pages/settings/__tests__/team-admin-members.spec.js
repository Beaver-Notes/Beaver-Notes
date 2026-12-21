import { describe, it, expect, vi, beforeEach } from 'vitest';
import { mount, flushPromises } from '@vue/test-utils';
import { ref } from 'vue';

const routerPush = vi.hoisted(() => ({ push: vi.fn() }));

// Partial: the workspace page embeds the sync and organisation sections, which
// pull the real router helpers in through their own imports.
vi.mock('vue-router', async (importOriginal) => {
  const actual = await importOriginal();
  return { ...actual, useRouter: () => routerPush };
});

const dialogCalls = vi.hoisted(() => ({ confirm: [] }));
vi.mock('@/lib/dialog', () => ({
  useDialog: () => ({
    confirm: (opts) => { dialogCalls.confirm.push(opts); },
    alert: vi.fn(),
    prompt: vi.fn(),
  }),
}));

const adminMock = vi.hoisted(() => ({
  members: [],
  auditLogs: [],
  joinRequests: [],
  workspaceInvites: [],
  removeMember: null,
  revoke: null,
  loadAudit: null,
  loadInvites: null,
  resendInvite: null,
  revokeInvite: null,
  addMemberByEmail: null,
  generateInviteLink: null,
  changeRole: null,
}));

vi.mock('@/composable/useTeamAdmin', async () => {
  const { ref: r } = await import('vue');
  adminMock.removeMember = vi.fn().mockResolvedValue({});
  adminMock.revoke = vi.fn().mockResolvedValue({});
  adminMock.loadAudit = vi.fn().mockResolvedValue({});
  adminMock.loadInvites = vi.fn().mockResolvedValue({});
  adminMock.resendInvite = vi.fn().mockResolvedValue({});
  adminMock.revokeInvite = vi.fn().mockResolvedValue({});
  adminMock.addMemberByEmail = vi.fn().mockResolvedValue({});
  adminMock.generateInviteLink = vi.fn().mockResolvedValue({ inviteUrl: 'https://api.test/join-ws/tok' });
  adminMock.changeRole = vi.fn().mockResolvedValue({});
  return {
    useTeamAdmin: () => ({
      members: r(adminMock.members),
      devices: r([]),
      sessions: r([]),
      auditLogs: r(adminMock.auditLogs),
      workspaceInvites: r(adminMock.workspaceInvites),
      joinRequests: r(adminMock.joinRequests),
      error: r(''),
      loadMembers: vi.fn().mockResolvedValue({}),
      loadDevices: vi.fn().mockResolvedValue({}),
      loadJoinRequests: vi.fn().mockResolvedValue({}),
      loadInvites: adminMock.loadInvites,
      resendInvite: adminMock.resendInvite,
      revokeInvite: adminMock.revokeInvite,
      loadAudit: adminMock.loadAudit,
      removeMember: adminMock.removeMember,
      revoke: adminMock.revoke,
      revokeSession: adminMock.revoke,
      addMemberByEmail: adminMock.addMemberByEmail,
      generateInviteLink: adminMock.generateInviteLink,
      changeRole: adminMock.changeRole,
    }),
  };
});

vi.mock('@/lib/api/plans', () => ({
  getPlans: vi.fn(async () => ({
    plan: 'team',
    flags: { dashboard: true, audit: false },
    quotaBytes: 0,
    historyDays: null,
  })),
}));

const policiesMock = vi.hoisted(() => ({
  getOrganizationPolicy: vi.fn(async () => ({
    policy: {},
    locked: {},
    revision: 0,
    updatedAt: null,
  })),
  updateOrganizationPolicy: vi.fn(),
  getOrganizationEffectivePolicy: vi.fn(async () => ({ policy: {} })),
  getWorkspacePolicy: vi.fn(async () => ({
    policy: {},
    locked: {},
    revision: 0,
    updatedAt: null,
  })),
  updateWorkspacePolicy: vi.fn(),
  getWorkspaceEffectivePolicy: vi.fn(async () => ({ policy: {} })),
}));
vi.mock('@/lib/api/policies', () => policiesMock);

vi.mock('@/lib/api/sso', () => ({
  listSsoConfigs: vi.fn(async () => []),
  createSsoConfig: vi.fn(),
  updateSsoConfig: vi.fn(),
  deleteSsoConfig: vi.fn(),
}));

const orgApiMock = vi.hoisted(() => ({
  getOrganizationMembers: vi.fn(),
  grantOrganizationWorkspaceAccess: vi.fn(),
}));
vi.mock('@/lib/api/organizations', () => orgApiMock);
const cloudMock = vi.hoisted(() => ({
  fetchWorkspaces: vi.fn(async () => {}),
  autoProvisionPendingKeys: vi.fn(async () => {}),
}));
vi.mock('@/composable/useCloudWorkspaces', () => ({
  useCloudWorkspaces: () => cloudMock,
}));
const imageMock = vi.hoisted(() => ({
  getWorkspaceImageObjectUrl: vi.fn(async () => null),
  getAccountImageObjectUrl: vi.fn(async () => null),
  uploadWorkspaceImage: vi.fn(async () => ({ hasImage: true })),
  deleteWorkspaceImage: vi.fn(async () => ({ hasImage: false })),
}));
vi.mock('@/lib/api/images', () => imageMock);

const viewCtl = vi.hoisted(() => ({
  workspace: {
    id: 'ws-1',
    name: 'Field Notes',
    local: true,
    role: 'owner',
    emoji: '📚',
    color: '#cccccc',
  },
  workspaces: [],
  authenticated: true,
  paid: true,
  orgId: 'org-1',
  activeWorkspaceId: 'ws-1',
  planLimits: { flags: { teamWorkspaces: false } },
  activeAccount: null,
}));

vi.mock('@/store/account', () => ({
  useAccountStore: () => ({
    get activeAccount() {
      return viewCtl.activeAccount;
    },
    profile: { id: 'owner-id' },
    serverUrl: 'https://api.test',
    get isAuthenticated() {
      return viewCtl.authenticated;
    },
    get isPaidPlan() {
      return viewCtl.paid;
    },
    get planLimits() {
      return viewCtl.planLimits;
    },
    get activeOrgId() {
      return viewCtl.orgId;
    },
    get activeOrg() {
      return viewCtl.orgId ? { id: viewCtl.orgId } : null;
    },
    get activeWorkspaceId() {
      return viewCtl.activeWorkspaceId ?? null;
    },
  }),
}));

vi.mock('@/store/workspace', () => ({
  useWorkspaceStore: () => ({
    activeId: 'ws-1',
    get activeWorkspace() {
      return viewCtl.workspace;
    },
    get workspaces() {
      return viewCtl.workspaces;
    },
    loading: false,
  }),
}));

vi.mock('@/composable/useSyncControl', () => ({
  useSyncControl: () => ({ lastSyncLabel: ref('Synced just now') }),
}));

vi.mock('@/utils/paid-features', () => ({ PAID_FEATURES_ENABLED: true }));

vi.mock('@/composable/useTranslations', () => ({
  useTranslations: () => ({ translations: ref({}) }),
}));

import { getPlans } from '@/lib/api/plans';
import TeamAdmin from '../TeamAdmin.vue';
import { policyState, resetPolicyStore } from '@/store/policy';

const MEMBER = {
  userId: 'uuid-1',
  username: 'alice',
  email: 'alice@example.com',
  role: 'editor',
  deviceCount: 2,
  lastSeen: null,
  createdAt: null,
};

function mountAdmin() {
  return mount(TeamAdmin, {
    global: {
      stubs: {
        // The workspace page composes these two sections; the store- and
        // API-backed versions are covered by their own specs.
        'sync-settings': true,
        'organisation-settings': true,
        'ui-input': true,
        'ui-select': {
          props: ['modelValue', 'disabled'],
          emits: ['update:modelValue', 'change'],
          template:
            '<select :value="modelValue" :disabled="disabled" @change="$emit(\'change\', $event.target.value); $emit(\'update:modelValue\', $event.target.value)"><slot /></select>',
        },
        'ui-button': { template: '<button type="button"><slot /></button>' },
        'ui-modal': true,
        'ui-switch': {
          props: ['modelValue', 'disabled'],
          emits: ['update:modelValue'],
          template: '<button type="button" role="switch" :aria-checked="String(!!modelValue)" :disabled="disabled" @click="$emit(\'update:modelValue\', !modelValue)"><slot /></button>',
        },
        'ui-user-avatar': {
          props: ['name', 'src', 'size'],
          template: '<span data-testid="user-avatar" :data-src="src">{{ name }}</span>',
        },
        'ui-progress-bar': true,
        'v-remixicon': true,
      },
    },
  });
}

// The workspace page no longer sells a plan inside itself: the members block
// appears only on a plan that has one, and the plan and its CTA live in
// Account. These cases cover the team's own behaviour.
describe('TeamAdmin member identity', () => {
  beforeEach(() => {
    resetPolicyStore();
    dialogCalls.confirm.length = 0;
    adminMock.members = [MEMBER];
    adminMock.auditLogs = [];
    adminMock.joinRequests = [];
    adminMock.workspaceInvites = [];
    adminMock.removeMember.mockClear();
    adminMock.revoke.mockClear();
    adminMock.loadAudit.mockReset();
    adminMock.loadAudit.mockResolvedValue({});
    adminMock.loadInvites.mockClear();
    adminMock.resendInvite.mockClear();
    adminMock.revokeInvite.mockClear();
    adminMock.addMemberByEmail.mockClear();
    adminMock.generateInviteLink.mockClear();
    adminMock.changeRole.mockClear();
    orgApiMock.getOrganizationMembers.mockReset();
    orgApiMock.getOrganizationMembers.mockResolvedValue([]);
    orgApiMock.grantOrganizationWorkspaceAccess.mockReset();
    orgApiMock.grantOrganizationWorkspaceAccess.mockResolvedValue({});
    cloudMock.fetchWorkspaces.mockClear();
    cloudMock.autoProvisionPendingKeys.mockClear();
    imageMock.getWorkspaceImageObjectUrl.mockReset();
    imageMock.getWorkspaceImageObjectUrl.mockResolvedValue(null);
    imageMock.getAccountImageObjectUrl.mockReset();
    imageMock.getAccountImageObjectUrl.mockResolvedValue(null);
    getPlans.mockClear();
    viewCtl.orgId = 'org-1';
    viewCtl.activeAccount = null;
    viewCtl.workspace = {
      id: 'ws-1',
      name: 'Field Notes',
      local: false,
      role: 'owner',
      emoji: '📚',
      color: '#cccccc',
    };
    viewCtl.workspaces = [viewCtl.workspace];
    viewCtl.authenticated = true;
    viewCtl.paid = true;
    viewCtl.planLimits = { flags: { teamWorkspaces: true } };
  });

  it('renders the active workspace header and ticked row, with create last', async () => {
    viewCtl.workspaces = [
      viewCtl.workspace,
      { id: 'ws-2', name: 'Archive', local: true, emoji: '🗂', color: '#aaaaaa' },
    ];
    const wrapper = mountAdmin();
    await flushPromises();

    const header = wrapper.find('header');
    expect(header.text()).toContain('Field Notes');
    const subtitle = header.text();
    expect(subtitle).toContain('Personal workspace');
    expect(subtitle).toContain('Synced just now');
    expect(subtitle).toContain('Just you');
    expect(wrapper.text()).toContain('Archive');
    const rows = wrapper.findAll('button[aria-current]');
    expect(rows).toHaveLength(1);
    expect(rows[0].text()).toContain('Field Notes');
    expect(
      wrapper.findAll('button').some((b) => b.text().includes('New workspace')),
    ).toBe(true);
  });

  it('scopes the workspace member count and member list separately from the organisation', async () => {
    adminMock.members = [
      { ...MEMBER, userId: 'owner-id', username: 'owner', role: 'owner' },
      MEMBER,
    ];
    const wrapper = mountAdmin();
    await flushPromises();

    expect(wrapper.find('header').text()).toContain('2 workspace members');
    expect(wrapper.text()).toContain('Workspace members');
    expect(wrapper.text()).toContain('People who can access this workspace and its notes.');
    expect(wrapper.text()).not.toContain('open the Organisation tab');
  });

  it('keeps untitled workspaces distinguishable by showing their scope on each row', async () => {
    viewCtl.workspace = {
      ...viewCtl.workspace,
      name: '',
    };
    viewCtl.workspaces = [
      viewCtl.workspace,
      { id: 'ws-2', name: '', local: true, emoji: '🗂', color: '#aaaaaa' },
    ];
    const wrapper = mountAdmin();
    await flushPromises();

    expect(wrapper.find('header').text()).toContain('Untitled workspace');
    const untitledRows = wrapper
      .findAll('button.w-full')
      .filter((row) => row.text().includes('Untitled workspace'));
    expect(untitledRows).toHaveLength(2);
    expect(untitledRows[0].text()).toContain('Personal workspace');
    expect(untitledRows[1].text()).toContain('On this device');
  });

  it('renders the member by username, never their email or the raw UUID', async () => {
    const wrapper = mountAdmin();
    await flushPromises();

    expect(wrapper.text()).toContain('alice');
    expect(wrapper.text()).not.toContain('alice@example.com');
    expect(wrapper.text()).not.toContain('uuid-1');
    expect(wrapper.find('[title="uuid-1"]').exists()).toBe(false);
  });

  it('labels the signed-in member as You instead of their raw account id', async () => {
    adminMock.members = [{ ...MEMBER, userId: 'owner-id', username: null }];
    const wrapper = mountAdmin();
    await flushPromises();

    expect(wrapper.text()).toContain('You');
    expect(wrapper.text()).not.toContain('owner-id');
  });

  it('falls back to a neutral member label, never a raw id or email, when a member has no username', async () => {
    adminMock.members = [{ ...MEMBER, username: null }];
    const wrapper = mountAdmin();
    await flushPromises();

    expect(wrapper.text()).toContain('Member');
    expect(wrapper.text()).not.toContain('uuid-1');
    expect(wrapper.text()).not.toContain('alice@example.com');
  });

  it('never renders a raw account id for a pending request without a username', async () => {
    adminMock.joinRequests = [
      {
        type: 'workspace',
        id: 'r1',
        username: null,
        accountId: '00000000-0000-4000-8000-000000000001',
        role: 'viewer',
      },
    ];
    const wrapper = mountAdmin();
    await flushPromises();

    expect(wrapper.text()).toContain('Pending requests');
    expect(wrapper.text()).toContain('Member');
    expect(wrapper.text()).not.toContain('00000000');
  });

  it('confirms before removing a member and names them', async () => {
    const wrapper = mountAdmin();
    await flushPromises();

    wrapper.vm.handleRemoveMember(MEMBER);

    expect(dialogCalls.confirm).toHaveLength(1);
    expect(dialogCalls.confirm[0].title).toContain('alice');
    expect(adminMock.removeMember).not.toHaveBeenCalled();

    await dialogCalls.confirm[0].onConfirm();
    expect(adminMock.removeMember).toHaveBeenCalledWith('uuid-1');
  });

  it('confirms before revoking a session and labels it with the device', async () => {
    adminMock.members = [];
    const wrapper = mountAdmin();
    await flushPromises();

    const session = { idHash: 'h1', deviceLabel: 'Work MacBook', deviceId: 'dev-1' };
    wrapper.vm.handleRevoke(session);

    expect(dialogCalls.confirm).toHaveLength(1);
    expect(dialogCalls.confirm[0].title).toContain('Work MacBook');
    expect(adminMock.revoke).not.toHaveBeenCalled();

    await dialogCalls.confirm[0].onConfirm();
    expect(adminMock.revoke).toHaveBeenCalledWith('h1');
  });

  it('shows pending join requests above the members list', async () => {
    adminMock.joinRequests = [
      { type: 'workspace', id: 'r1', username: 'ines', accountId: 'a9', role: 'viewer' },
    ];
    const wrapper = mountAdmin();
    await flushPromises();

    const text = wrapper.text();
    expect(text).toContain('ines');
    expect(text).toContain('alice');
    expect(text.indexOf('ines')).toBeLessThan(text.indexOf('alice'));
  });

  it('loads plans with the active org and workspace context', async () => {
    viewCtl.orgId = 'org-7';
    const wrapper = mountAdmin();
    await flushPromises();
    expect(wrapper.exists()).toBe(true);
    expect(getPlans).toHaveBeenCalledWith({
      baseUrl: 'https://api.test',
      orgId: 'org-7',
      workspaceId: 'ws-1',
    });
  });

  it('does not embed organisation SSO or organisation settings in the workspace page', async () => {
    getPlans.mockResolvedValueOnce({
      plan: 'enterprise',
      flags: { dashboard: true, audit: true },
      quotaBytes: 0,
      historyDays: null,
    });
    const wrapper = mountAdmin();
    await flushPromises();

    expect(wrapper.text()).not.toContain('Single Sign-On');
    expect(wrapper.text()).not.toContain('Organisation members');
    expect(wrapper.find('[data-testid="settings-scope-switcher"]').exists()).toBe(false);
    expect(wrapper.find('[data-testid="policy-editor"]').exists()).toBe(false);
  });

  it('renders audit logs as dated groups with human-readable rows and badges', async () => {
    getPlans.mockResolvedValueOnce({
      plan: 'enterprise',
      flags: { dashboard: true, audit: false },
      quotaBytes: 0,
      historyDays: null,
    });
    const now = Date.now();
    adminMock.auditLogs = [
      {
        id: 'l1',
        action: 'member_added',
        actorUsername: 'maya',
        metadata: { targetUsername: 'alice', role: 'editor' },
        createdAt: new Date(now).toISOString(),
      },
      {
        id: 'l2',
        action: 'workspace_key_provisioned',
        createdAt: new Date(now - 60000).toISOString(),
      },
    ];
    const wrapper = mountAdmin();
    await flushPromises();

    expect(wrapper.find('[data-testid="activity-group"]').exists()).toBe(true);
    expect(wrapper.text()).not.toContain('Audit logs');
    const rows = wrapper.findAll('li');
    expect(rows).toHaveLength(2);
    expect(rows[0].text()).toContain('Maya');
    expect(rows[0].text()).toContain('added Alice as Editor');
    expect(rows[0].text()).toContain('Members');
    expect(rows[0].text()).toContain('Success');
    expect(rows[1].text()).toContain('System');
    expect(rows[1].text()).toContain('provisioned workspace keys');
    expect(wrapper.find('ul').classes()).toContain('divide-y');
    expect(wrapper.html()).toContain('riTeamLine');
    expect(wrapper.html()).toContain('riShieldKeyholeLine');
    expect(wrapper.find('h3').text()).toBe('Today');
    const time = rows[0].find('time');
    expect(time.attributes('datetime')).toBeTruthy();
    expect(time.attributes('title')).toBeTruthy();
    expect(time.text()).toBe('just now');
  });

  it('shows audit idle, loading, empty and error states', async () => {
    getPlans.mockResolvedValueOnce({
      plan: 'enterprise',
      flags: { dashboard: true, audit: false },
      quotaBytes: 0,
      historyDays: null,
    });
    const wrapper = mountAdmin();
    await flushPromises();
    expect(wrapper.find('[data-testid="activity-idle"]').exists()).toBe(true);

    let rejectLoad;
    adminMock.loadAudit.mockImplementationOnce(
      () => new Promise((_, reject) => { rejectLoad = reject; }),
    );
    const loadButton = wrapper.find('[data-testid="activity-load-button"]');
    await loadButton.trigger('click');
    expect(wrapper.find('[data-testid="activity-loading"]').exists()).toBe(true);
    expect(wrapper.find('[data-testid="activity-load-button"]').attributes('disabled')).toBeDefined();

    rejectLoad(new Error('Network down'));
    await flushPromises();
    expect(wrapper.find('[data-testid="activity-error"]').text()).toContain('Network down');
    expect(wrapper.find('[role="alert"]').exists()).toBe(true);

    adminMock.loadAudit.mockResolvedValueOnce({});
    await wrapper.find('[data-testid="activity-error"] button').trigger('click');
    await flushPromises();
    expect(wrapper.find('[data-testid="activity-empty"]').exists()).toBe(true);
    expect(wrapper.find('[data-testid="activity-empty"]').text()).toContain('No activity has been recorded');
  });

  it('keeps a single-workspace Team account workspace-owned without organisation tabs', async () => {
    getPlans.mockResolvedValueOnce({
      plan: 'team',
      flags: { dashboard: true, audit: false },
      quotaBytes: 0,
      historyDays: null,
    });
    viewCtl.activeAccount = {
      organizations: [
        { id: 'org-1', slug: 'acme', workspaces: [{ id: 'ws-1' }] },
      ],
    };
    const wrapper = mountAdmin();
    await flushPromises();

    expect(wrapper.find('[data-testid="settings-scope-switcher"]').exists()).toBe(false);
    expect(wrapper.find('[data-testid="settings-scope-organisation"]').exists()).toBe(false);
    expect(wrapper.find('#settings-panel-organisation').exists()).toBe(false);
    expect(wrapper.text()).not.toContain('Organisation');
    expect(wrapper.text()).toContain('Workspace members');
  });

  it('keeps the workspace page workspace-only: no organisation scope tabs', async () => {
    getPlans.mockResolvedValueOnce({
      plan: 'enterprise',
      flags: { dashboard: true, audit: false },
      quotaBytes: 0,
      historyDays: null,
    });
    viewCtl.activeAccount = {
      organizations: [
        { id: 'org-1', slug: 'acme', workspaces: [{ id: 'ws-1' }, { id: 'ws-2' }] },
      ],
    };
    viewCtl.workspaces = [
      viewCtl.workspace,
      { id: 'ws-2', name: 'Archive', local: false, role: 'owner' },
    ];
    const wrapper = mountAdmin();
    await flushPromises();

    expect(wrapper.find('[data-testid="settings-scope-switcher"]').exists()).toBe(false);
    expect(wrapper.find('[data-testid="settings-scope-workspace"]').exists()).toBe(false);
    expect(wrapper.find('[data-testid="settings-scope-organisation"]').exists()).toBe(false);
    expect(wrapper.find('#settings-panel-organisation').exists()).toBe(false);
  });

  it('shows workspace Rules switches for owners and disables them for non-owners', async () => {
    const owner = mountAdmin();
    await flushPromises();
    expect(owner.vm.canEditWorkspacePolicy).toBe(true);
    expect(owner.find('[data-testid="rules-group"]').exists()).toBe(true);
    expect(owner.find('button[role="switch"]').attributes('disabled')).toBeUndefined();

    viewCtl.workspace = { ...viewCtl.workspace, local: false, role: 'editor' };
    viewCtl.workspaces = [viewCtl.workspace];
    const editor = mountAdmin();
    await flushPromises();
    expect(editor.vm.canEditWorkspacePolicy).toBe(false);
    expect(editor.find('[data-testid="rules-group"]').exists()).toBe(true);
    expect(editor.find('button[role="switch"]').attributes('disabled')).toBeDefined();

    viewCtl.workspace = { ...viewCtl.workspace, local: true, role: 'owner' };
    viewCtl.workspaces = [viewCtl.workspace];
    const local = mountAdmin();
    await flushPromises();
    expect(local.vm.canEditWorkspacePolicy).toBe(false);
    expect(local.find('[data-testid="rules-group"]').exists()).toBe(false);
  });

  it('uses Add from organisation for org workspaces instead of the email invite row', async () => {
    viewCtl.workspace = {
      ...viewCtl.workspace,
      local: false,
      role: 'owner',
      orgId: 'org-1',
    };
    viewCtl.workspaces = [viewCtl.workspace];
    viewCtl.activeAccount = {
      id: 'owner-id',
      organizations: [
        {
          id: 'org-1',
          name: 'Acme',
          role: 'owner',
          workspaces: [{ id: 'ws-1' }, { id: 'ws-2' }],
        },
      ],
      workspaces: [{ id: 'ws-1', orgId: 'org-1' }, { id: 'ws-2', orgId: 'org-1' }],
    };
    orgApiMock.getOrganizationMembers.mockResolvedValue([
      { accountId: 'u2', username: 'grace', role: 'member' },
      { accountId: 'uuid-1', username: 'alice', role: 'member' },
    ]);
    const wrapper = mountAdmin();
    await flushPromises();

    expect(wrapper.find('[data-testid="add-from-organisation"]').exists()).toBe(true);
    expect(wrapper.text()).not.toContain('Copy invite link');
    expect(wrapper.vm.addableOrgMembers.map((m) => m.username)).toEqual(['grace']);
    wrapper.vm.addFromOrgId = 'u2';
    await wrapper.vm.handleAddFromOrganisation();
    expect(orgApiMock.grantOrganizationWorkspaceAccess).toHaveBeenCalledWith(
      'org-1',
      'ws-1',
      'u2',
      'editor',
      { baseUrl: 'https://api.test' },
    );
    expect(adminMock.addMemberByEmail).not.toHaveBeenCalled();
    expect(cloudMock.fetchWorkspaces).toHaveBeenCalled();
    expect(cloudMock.autoProvisionPendingKeys).toHaveBeenCalled();
  });

  it('falls back to the workspace invite flow when the caller is not an org admin', async () => {
    viewCtl.workspace = {
      ...viewCtl.workspace,
      local: false,
      role: 'owner',
      orgId: 'org-1',
    };
    viewCtl.workspaces = [viewCtl.workspace];
    viewCtl.activeAccount = {
      id: 'owner-id',
      organizations: [
        {
          id: 'org-1',
          name: 'Acme',
          role: 'member',
          workspaces: [{ id: 'ws-1' }, { id: 'ws-2' }],
        },
      ],
      workspaces: [{ id: 'ws-1', orgId: 'org-1' }, { id: 'ws-2', orgId: 'org-1' }],
    };
    orgApiMock.getOrganizationMembers.mockResolvedValue([
      { accountId: 'u2', username: 'grace', role: 'member' },
    ]);
    const wrapper = mountAdmin();
    await flushPromises();

    expect(wrapper.vm.canManageOrgAccess).toBe(false);
    wrapper.vm.addFromOrgId = 'u2';
    await wrapper.vm.handleAddFromOrganisation();
    expect(adminMock.addMemberByEmail).toHaveBeenCalledWith('grace', 'editor', {
      requireApproval: false,
    });
    expect(orgApiMock.grantOrganizationWorkspaceAccess).not.toHaveBeenCalled();
  });

  it('shows pending workspace invites with resend and revoke actions and no secrets', async () => {
    adminMock.workspaceInvites = [
      {
        id: 'inv-1',
        accountId: 'u9',
        username: 'linus',
        role: 'viewer',
        expiresAt: new Date(Date.now() + 86400000).toISOString(),
        status: 'pending',
        token: 'secret-token-never-render',
      },
    ];
    const wrapper = mountAdmin();
    await flushPromises();

    expect(adminMock.loadInvites).toHaveBeenCalled();
    const rows = wrapper.findAll('[data-testid="workspace-invite-row"]');
    expect(rows).toHaveLength(1);
    expect(rows[0].text()).toContain('linus');
    expect(rows[0].text()).toContain('Viewer');
    expect(rows[0].text()).toContain('Pending');
    expect(rows[0].text()).not.toContain('secret-token-never-render');
    expect(rows[0].text()).not.toContain('u9');

    const loadsBeforeActions = adminMock.loadInvites.mock.calls.length;
    await rows[0].find('[data-testid="workspace-invite-resend"]').trigger('click');
    await flushPromises();
    expect(adminMock.resendInvite).toHaveBeenCalledWith('inv-1');
    expect(adminMock.loadInvites.mock.calls.length).toBe(loadsBeforeActions);
    await rows[0].find('[data-testid="workspace-invite-revoke"]').trigger('click');
    await flushPromises();
    expect(adminMock.revokeInvite).toHaveBeenCalledWith('inv-1');
    expect(adminMock.loadInvites.mock.calls.length).toBe(loadsBeforeActions);
  });

  it('shows workspace image controls for cloud owners and removes via the image API', async () => {
    imageMock.getWorkspaceImageObjectUrl.mockResolvedValue('blob:ws-image');
    imageMock.deleteWorkspaceImage.mockResolvedValue({ hasImage: false });
    const wrapper = mountAdmin();
    await flushPromises();

    expect(wrapper.find('[data-testid="identity-image-preview"]').attributes('src')).toBe(
      'blob:ws-image',
    );
    expect(wrapper.find('[data-testid="identity-image-change"]').text()).toContain(
      'Change image',
    );
    await wrapper.find('[data-testid="identity-image-remove"]').trigger('click');
    await flushPromises();
    expect(imageMock.deleteWorkspaceImage).toHaveBeenCalledWith('ws-1', {
      baseUrl: 'https://api.test',
    });
  });

  it('shows workspace activity for owners without the enterprise audit flag', async () => {
    getPlans.mockResolvedValueOnce({
      plan: 'team',
      flags: { dashboard: true, audit: false },
      quotaBytes: 0,
      historyDays: null,
    });
    const wrapper = mountAdmin();
    await flushPromises();
    expect(wrapper.find('[data-testid="activity-group"]').exists()).toBe(true);
  });

  it('shows member invite affordances only when the effective membersCanInvite rule is on', async () => {
    viewCtl.workspace = { ...viewCtl.workspace, local: false, role: 'editor' };
    viewCtl.workspaces = [viewCtl.workspace];
    policyState.effective = {
      'collaboration.membersCanInvite': {
        value: false,
        locked: false,
        source: 'workspace',
      },
    };
    const denied = mountAdmin();
    await flushPromises();
    expect(denied.vm.membersCanInvite).toBe(false);
    expect(denied.text()).not.toContain('Copy invite link');

    policyState.effective = {
      'collaboration.membersCanInvite': {
        value: true,
        locked: false,
        source: 'workspace',
      },
    };
    const allowed = mountAdmin();
    await flushPromises();
    expect(allowed.vm.membersCanInvite).toBe(true);
    expect(allowed.text()).toContain('Copy invite link');
  });

  it('shows a managed-by-organisation workspace-name hint and disables inline renaming', async () => {
    policyState.effective = {
      'branding.workspaceName': {
        value: 'Managed Workspace',
        locked: true,
        source: 'organization',
      },
    };
    const wrapper = mountAdmin();
    await flushPromises();
    expect(wrapper.find('[data-testid="workspace-name-managed"]').text()).toContain(
      'Managed by organisation',
    );
    expect(wrapper.vm.workspaceNameEditable).toBe(false);
    expect(wrapper.find('header button[title="Rename workspace"]').exists()).toBe(false);
  });

  it('forces workspace invite approval and disables invite-link creation per managed policy', async () => {
    policyState.effective = {
      'collaboration.requireInviteApproval': {
        value: true,
        locked: false,
        source: 'organization',
      },
      'collaboration.allowPublicLinks': {
        value: false,
        locked: true,
        source: 'workspace',
      },
    };
    const wrapper = mountAdmin();
    await flushPromises();

    expect(
      wrapper.find('[data-testid="workspace-invite-approval-policy-hint"]').text(),
    ).toContain('Managed by organisation');
    expect(
      wrapper.find('[data-testid="workspace-public-links-policy-hint"]').text(),
    ).toContain('Managed by workspace');

    wrapper.vm.inviteInput = 'alice@example.com';
    await wrapper.vm.handleAddMember();
    expect(adminMock.addMemberByEmail).toHaveBeenCalledWith(
      'alice@example.com',
      'editor',
      { requireApproval: true },
    );

    await wrapper.vm.handleCopyInviteLink();
    expect(adminMock.generateInviteLink).not.toHaveBeenCalled();
  });

  it('hides owner-only controls from workspace admins and guards handlers', async () => {
    viewCtl.workspace = { ...viewCtl.workspace, local: false, role: 'admin' };
    viewCtl.workspaces = [viewCtl.workspace];
    adminMock.members = [
      { ...MEMBER, userId: 'owner-id', username: 'olivia', role: 'owner' },
      MEMBER,
    ];
    const wrapper = mountAdmin();
    await flushPromises();

    const ownerRow = wrapper.find('[data-testid="workspace-member-row-owner-id"]');
    expect(ownerRow.exists()).toBe(true);
    expect(ownerRow.find('select').exists()).toBe(false);
    expect(ownerRow.find('button').exists()).toBe(false);
    const editorRow = wrapper.find('[data-testid="workspace-member-row-uuid-1"]');
    expect(editorRow.find('select').exists()).toBe(true);
    expect(editorRow.find('select').text()).not.toContain('Owner');

    await wrapper.vm.handleChangeRole('uuid-1', 'owner');
    expect(adminMock.changeRole).not.toHaveBeenCalled();
    await wrapper.vm.handleChangeRole('owner-id', 'editor');
    expect(adminMock.changeRole).not.toHaveBeenCalled();
    wrapper.vm.handleRemoveMember({
      ...MEMBER,
      userId: 'owner-id',
      username: 'olivia',
      role: 'owner',
    });
    expect(dialogCalls.confirm).toHaveLength(0);
    expect(adminMock.removeMember).not.toHaveBeenCalled();
  });

  it('keeps owner role controls for workspace owners', async () => {
    adminMock.members = [
      { ...MEMBER, userId: 'owner-id', username: 'owner', role: 'owner' },
      MEMBER,
    ];
    const wrapper = mountAdmin();
    await flushPromises();

    const editorRow = wrapper.find('[data-testid="workspace-member-row-uuid-1"]');
    expect(editorRow.find('select').text()).toContain('Owner');
    await wrapper.vm.handleChangeRole('uuid-1', 'owner');
    expect(adminMock.changeRole).toHaveBeenCalledWith('uuid-1', 'owner');
  });

  it('shows cached profile images on workspace member and request rows', async () => {
    adminMock.members = [{ ...MEMBER, userId: 'u2', username: 'alice' }];
    adminMock.joinRequests = [
      { type: 'workspace', id: 'r1', username: 'ines', accountId: 'a9', role: 'viewer' },
    ];
    imageMock.getAccountImageObjectUrl.mockImplementation(async (id) =>
      id === 'u2' ? 'blob:alice' : id === 'a9' ? 'blob:ines' : null,
    );
    const wrapper = mountAdmin();
    await flushPromises();
    await vi.waitFor(() =>
      expect(
        wrapper.find('[data-testid="workspace-member-row-u2"] [data-testid="user-avatar"]').attributes('data-src'),
      ).toBe('blob:alice'),
    );
    expect(
      wrapper.find('[data-testid="user-avatar"]').attributes('data-src'),
    ).toBe('blob:ines');
    expect(
      wrapper.find('[data-testid="workspace-member-row-u2"] [data-testid="user-avatar"]').attributes('data-src'),
    ).toBe('blob:alice');
  });

  it('hides New workspace for non-owner/admin org roles when creation is limited', async () => {
    viewCtl.planLimits = { flags: { teamWorkspaces: true } };
    viewCtl.activeAccount = {
      id: 'owner-id',
      organizations: [
        {
          id: 'org-1',
          name: 'Acme',
          role: 'member',
          workspaces: [{ id: 'ws-1' }, { id: 'ws-2' }],
        },
      ],
      workspaces: [{ id: 'ws-1', orgId: 'org-1' }],
    };
    policyState.effective = {
      'workspace.limitCreationToOwners': {
        value: true,
        locked: true,
        source: 'organization',
      },
    };
    const member = mountAdmin();
    await flushPromises();
    expect(member.vm.canCreateWorkspace).toBe(false);
    expect(
      member.findAll('button').some((b) => b.text().includes('New workspace')),
    ).toBe(false);

    viewCtl.activeAccount.organizations[0].role = 'membership_admin';
    const membership = mountAdmin();
    await flushPromises();
    expect(membership.vm.canCreateWorkspace).toBe(false);

    viewCtl.activeAccount.organizations[0].role = 'admin';
    const admin = mountAdmin();
    await flushPromises();
    expect(admin.vm.canCreateWorkspace).toBe(true);

    viewCtl.activeAccount.organizations[0].role = 'owner';
    const owner = mountAdmin();
    await flushPromises();
    expect(owner.vm.canCreateWorkspace).toBe(true);

    policyState.effective = {};
    viewCtl.activeAccount.organizations[0].role = 'editor';
    const off = mountAdmin();
    await flushPromises();
    expect(off.vm.canCreateWorkspace).toBe(true);
  });

  it('keeps New workspace without an organisation even when the policy value is true', async () => {
    viewCtl.planLimits = { flags: { teamWorkspaces: true } };
    viewCtl.activeAccount = null;
    viewCtl.orgId = null;
    viewCtl.workspace = { ...viewCtl.workspace, local: true, orgId: undefined };
    viewCtl.workspaces = [viewCtl.workspace];
    policyState.effective = {
      'workspace.limitCreationToOwners': {
        value: true,
        locked: true,
        source: 'organization',
      },
    };
    const wrapper = mountAdmin();
    await flushPromises();
    expect(wrapper.vm.canCreateWorkspace).toBe(true);
  });
});
