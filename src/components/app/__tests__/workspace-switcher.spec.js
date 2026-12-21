import { describe, expect, it, beforeEach, vi } from 'vitest';
import { ref } from 'vue';
import { mount, flushPromises } from '@vue/test-utils';
import WorkspaceSwitcher from '@/components/app/WorkspaceSwitcher.vue';
import { clearIndex, saveIndex } from '@/lib/accounts-index';
import { policyState, resetPolicyStore } from '@/store/policy';

const { blobs, ctl, accountState, workspaceState, cloudState, orgNamesCtl, avatarCtl } = vi.hoisted(() => ({
  blobs: new Map(),
  avatarCtl: { getAccountImageObjectUrl: vi.fn(async () => null) },
  // Mutable so tests can flip the plan's dashboard flag.
  accountState: {
    planLimits: { flags: {} },
    activeOrgId: null,
    activeAccount: null,
    activeOrg: null,
  },
  orgNamesCtl: {
    getOrganizations: vi.fn(async () => []),
    resolveOrganizationNames: vi.fn(async (orgs) => orgs),
  },
  cloudState: {
    workspaces: [{ id: 'ws1' }, { id: 'ws2' }],
    activeId: 'ws1',
  },
  workspaceState: {
    workspaces: [
      { id: 'ws1', name: 'Personal', role: 'owner' },
      { id: 'ws2', name: 'Beta', role: 'owner' },
    ],
    activeId: 'ws1',
  },
  ctl: {
    confirm: vi.fn(),
    alert: vi.fn(),
    push: vi.fn(),
    switchAccount: vi.fn(async () => ({ switched: true })),
    signOutAccount: vi.fn(async () => ({ switched: true })),
    listArchived: vi.fn(async () => []),
    restoreLocal: vi.fn(async () => {}),
    renameLocal: vi.fn(async () => {}),
    saveDecoration: vi.fn(async () => {}),
    updateDecoration: vi.fn(async () => ({})),
    storeRename: vi.fn(async () => {}),
    storeCreate: vi.fn(async () => ({ id: 'ws-new', name: 'Projects' })),
    deleteWorkspace: vi.fn(async () => {}),
  },
}));

vi.mock('@/lib/native/security', () => ({
  isEncryptionAvailable: vi.fn(async () => true),
  encryptString: vi.fn(async (value) => `cipher:${value}`),
  decryptString: vi.fn(async (value) => String(value).replace(/^cipher:/, '')),
  storeSecureBlob: vi.fn(async (key, value) => {
    blobs.set(key, value);
  }),
  fetchSecureBlob: vi.fn(async (key) => (blobs.has(key) ? blobs.get(key) : null)),
  clearSecureBlob: vi.fn(async (key) => {
    blobs.delete(key);
  }),
}));

vi.mock('@/lib/dialog', () => ({
  useDialog: () => ({ confirm: ctl.confirm, alert: ctl.alert }),
}));

vi.mock('@/lib/native/workspaces', () => ({
  listArchivedWorkspaces: ctl.listArchived,
  restoreLocalWorkspace: ctl.restoreLocal,
  renameLocalWorkspace: ctl.renameLocal,
}));

vi.mock('vue-router', () => ({
  useRouter: () => ({ push: ctl.push, replace: ctl.push }),
}));

vi.mock('@/store/account', () => ({
  useAccountStore: () => ({
    isAuthenticated: true,
    isPaidPlan: true,
    serverUrl: 'https://api.test',
    get planLimits() {
      return accountState.planLimits;
    },
    get activeOrgId() {
      return accountState.activeOrgId;
    },
    get activeAccount() {
      return accountState.activeAccount;
    },
    get activeOrg() {
      return accountState.activeOrg;
    },
  }),
}));

vi.mock('@/store/workspace', () => ({
  saveLocalWorkspaceDecoration: ctl.saveDecoration,
  useWorkspaceStore: () => ({
    get workspaces() {
      return workspaceState.workspaces;
    },
    get activeId() {
      return workspaceState.activeId;
    },
    loading: false,
    retrieve: vi.fn(async () => {}),
    create: ctl.storeCreate,
    rename: ctl.storeRename,
  }),
}));

vi.mock('@/composable/useCloudWorkspaces', () => ({
  useCloudWorkspaces: () => ({
    pendingRequests: ref([]),
    fetchMyPendingRequests: vi.fn(async () => []),
    joinWorkspace: vi.fn(async () => ({})),
    updateWorkspaceDecoration: ctl.updateDecoration,
    workspaces: ref(cloudState.workspaces),
    activeId: ref(cloudState.activeId),
    deleteWorkspace: ctl.deleteWorkspace,
  }),
}));

vi.mock('@/composable/useAccountAuth', () => ({
  switchAccount: ctl.switchAccount,
  signOutAccount: ctl.signOutAccount,
}));

vi.mock('@/lib/api/organizations', () => ({
  getOrganizations: (...args) => orgNamesCtl.getOrganizations(...args),
}));
vi.mock('@/lib/api/images', () => ({
  getAccountImageObjectUrl: (...args) => avatarCtl.getAccountImageObjectUrl(...args),
}));
vi.mock('@/lib/organization-names', () => ({
  resolveOrganizationNames: (...args) => orgNamesCtl.resolveOrganizationNames(...args),
}));
vi.mock('@/utils/crypto/identity', () => ({
  loadOrCreateIdentity: vi.fn(async () => ({ publicKeyHex: 'me-kem', privateKeyHex: 'me-sk' })),
}));

const ACCOUNTS = [
  {
    id: 'p1',
    email: 'me@test.test',
    subscription: { plan: 'pro' },
    workspaces: [{ id: 'ws1', name: 'Personal', role: 'owner' }],
    activeWorkspaceId: 'ws1',
  },
  {
    id: 't1',
    email: 'team@test.test',
    // What sign-in/migration actually leave behind: no subscription object,
    // the plan only in planLimits.
    subscription: null,
    planLimits: { plan: 'team' },
    workspaces: [{ id: 'ws2', name: 'Beta', role: 'owner' }],
    activeWorkspaceId: 'ws2',
  },
];

// The real popover needs a portal; this stub renders both slots so the trigger
// and the list are in the DOM. Stubs render no default slot by default.
const popoverStub = { template: '<div><slot name="trigger" /><slot /></div>' };

let reload = null;

function mountSwitcher() {
  return mount(WorkspaceSwitcher, {
    props: { expanded: true },
    global: {
      stubs: {
        'ui-popover': popoverStub,
        'ui-button': true,
        'ui-input': true,
        'v-remixicon': true,
        WorkspaceFormDialog: true,
      },
      directives: { tooltip: {} },
    },
  });
}

describe('WorkspaceSwitcher accounts', () => {
  beforeEach(async () => {
    localStorage.clear();
    blobs.clear();
    vi.clearAllMocks();
    accountState.planLimits = { flags: {} };
    accountState.activeOrgId = null;
    accountState.activeAccount = null;
    accountState.activeOrg = null;
    resetPolicyStore();
    cloudState.workspaces = [{ id: 'ws1' }, { id: 'ws2' }];
    cloudState.activeId = 'ws1';
    workspaceState.workspaces = [
      { id: 'ws1', name: 'Personal', role: 'owner' },
      { id: 'ws2', name: 'Beta', role: 'owner' },
    ];
    workspaceState.activeId = 'ws1';
    orgNamesCtl.getOrganizations.mockReset();
    orgNamesCtl.getOrganizations.mockResolvedValue([]);
    orgNamesCtl.resolveOrganizationNames.mockReset();
    orgNamesCtl.resolveOrganizationNames.mockImplementation(async (orgs) => orgs);
    avatarCtl.getAccountImageObjectUrl.mockReset();
    avatarCtl.getAccountImageObjectUrl.mockResolvedValue(null);
    ctl.switchAccount.mockImplementation(async () => ({ switched: true }));
    ctl.signOutAccount.mockImplementation(async () => ({ switched: true }));
    ctl.confirm.mockReset();
    ctl.listArchived.mockImplementation(async () => []);
    ctl.restoreLocal.mockImplementation(async () => {});
    reload = vi.fn();
    vi.stubGlobal('location', { ...window.location, hash: '', reload });
    await clearIndex();
    await saveIndex({ accounts: ACCOUNTS, activeAccountId: 'p1' });
  });

  it('lists every account with its plan and nests the active workspaces', async () => {
    const wrapper = mountSwitcher();
    await flushPromises();

    expect(wrapper.findAll('[data-testid="account-option"]')).toHaveLength(1);
    expect(wrapper.findAll('[data-testid="account-option-active"]')).toHaveLength(1);
    expect(wrapper.text()).toContain('me@test.test');
    expect(wrapper.text()).toContain('team@test.test');
    expect(wrapper.text()).toContain('pro, Account');
    expect(wrapper.text()).toContain('team, Workspace');
    expect(wrapper.find('[data-testid="workspace-option-active"]').exists()).toBe(
      true,
    );
    expect(wrapper.find('[data-testid="workspace-option"]').exists()).toBe(true);
  });

  it('is a destination list: no rename, settings or delete on a workspace row', async () => {
    accountState.planLimits = { flags: { dashboard: true } };
    const wrapper = mountSwitcher();
    await flushPromises();

    // One row is a place to go. Rename, team settings and delete live on the
    // Workspace settings page, so a mis-click cannot cost a workspace.
    const labels = wrapper.findAll('[aria-label]').map((el) => el.attributes('aria-label'));
    expect(labels.some((label) => label.startsWith('Customize '))).toBe(false);
    expect(labels.some((label) => label.startsWith('Team settings for '))).toBe(false);
    expect(labels.some((label) => label.startsWith('Delete '))).toBe(false);
    // Switching still works, and that is the whole job of a row.
    expect(wrapper.find('[data-testid="workspace-option"]').exists()).toBe(true);
  });

  it('switching account goes through switchAccount without a reload', async () => {
    const wrapper = mountSwitcher();
    await flushPromises();

    await wrapper.find('[data-testid="account-option"]').trigger('click');
    await flushPromises();

    expect(ctl.switchAccount).toHaveBeenCalledWith({ accountId: 't1' });
    expect(reload).not.toHaveBeenCalled();
  });

  it('switching workspace stays in place too', async () => {
    const wrapper = mountSwitcher();
    await flushPromises();

    await wrapper.find('[data-testid="workspace-option"]').trigger('click');
    await flushPromises();

    expect(ctl.switchAccount).toHaveBeenCalledWith({
      accountId: 'p1',
      workspaceId: 'ws2',
    });
    expect(reload).not.toHaveBeenCalled();
  });

  it('lists a deleted local workspace and restores it in place', async () => {
    ctl.listArchived.mockImplementation(async () => [
      { id: 'default', name: 'Default', archivedAt: new Date().toISOString() },
    ]);
    const wrapper = mountSwitcher();
    await flushPromises();

    expect(wrapper.text()).toContain('Deleted (restorable 10 days)');

    await wrapper.find('[aria-label="Restore Default"]').trigger('click');
    await flushPromises();

    expect(ctl.restoreLocal).toHaveBeenCalledWith('default');
  });

  it('creates a workspace in place and opens it', async () => {
    const wrapper = mountSwitcher();
    await flushPromises();

    await wrapper.vm.handleFormConfirm({ name: 'Projects', emoji: '📁', color: null });

    expect(ctl.storeCreate).toHaveBeenCalledWith('Projects', {
      copySettings: false,
      emoji: '📁',
      color: null,
    });
    expect(ctl.switchAccount).toHaveBeenCalledWith({
      accountId: 'p1',
      workspaceId: 'ws-new',
    });
  });

  it('asks before signing an account out', async () => {
    let confirmOptions = null;
    ctl.confirm.mockImplementation((options) => {
      confirmOptions = options;
    });
    const wrapper = mountSwitcher();
    await flushPromises();

    await wrapper.find('[data-testid="account-signout"]').trigger('click');
    expect(ctl.signOutAccount).not.toHaveBeenCalled();
    expect(confirmOptions?.title).toBe('Sign out?');

    await confirmOptions.onConfirm();
    expect(ctl.signOutAccount).toHaveBeenCalledWith('p1');
  });

  it('add account opens the sign-in form on the account page', async () => {
    const wrapper = mountSwitcher();
    await flushPromises();

    await wrapper.find('[data-testid="add-account"]').trigger('click');

    expect(ctl.push).toHaveBeenCalledWith({
      path: '/settings/account',
      query: { addAccount: '1' },
    });
  });

  it('keeps no-org personal workspaces a plain Personal group without org plumbing', async () => {
    const wrapper = mountSwitcher();
    await flushPromises();

    expect(wrapper.find('[data-testid="workspace-group-personal"]').exists()).toBe(true);
    expect(wrapper.find('[data-testid="workspace-group-org"]').exists()).toBe(false);
    expect(wrapper.find('[data-testid="workspace-group-plan"]').exists()).toBe(false);
    expect(wrapper.find('[data-testid="workspace-group-role"]').exists()).toBe(false);
  });

  it('groups multi-workspace team workspaces under their organisation with a scoped plan and no org role', async () => {
    workspaceState.activeId = 'pws';
    workspaceState.workspaces = [
      { id: 'pws', name: 'Personal', role: 'owner' },
      // No `orgId` on the store row: membership comes from the account's
      // organisation record, which is already available without new APIs.
      { id: 'tws', name: 'Acme Notes', role: 'editor' },
    ];
    await saveIndex({
      accounts: [
        {
          id: 'p1',
          email: 'me@test.test',
          subscription: { plan: 'team' },
          organizations: [
            {
              id: 'org1',
              name: 'Acme',
              slug: 'acme',
              role: 'admin',
              memberCount: 4,
              subscription: { plan: 'team' },
              workspaces: [
                { id: 'tws', name: 'Acme Notes' },
                { id: 'tws-2', name: 'Acme Research' },
              ],
            },
          ],
          workspaces: [{ id: 'pws', name: 'Personal', role: 'owner' }],
          activeWorkspaceId: 'pws',
        },
      ],
      activeAccountId: 'p1',
    });

    const wrapper = mountSwitcher();
    await flushPromises();

    const personal = wrapper.find('[data-testid="workspace-group-personal"]');
    const org = wrapper.find('[data-testid="workspace-group-org"]');
    expect(personal.exists()).toBe(true);
    expect(personal.text()).toContain('Personal');
    expect(personal.text()).not.toContain('Team');
    expect(org.exists()).toBe(true);
    expect(org.text()).toContain('Acme');
    expect(org.find('[data-testid="workspace-group-role"]').exists()).toBe(false);
    expect(org.find('[data-testid="workspace-group-plan"]').text()).toBe(
      'Team, Workspace',
    );
    expect(wrapper.text()).not.toContain('Admin');
    expect(
      wrapper.findAll(
        '[data-testid="workspace-option"], [data-testid="workspace-option-active"]',
      ),
    ).toHaveLength(2);

    await org.find('[data-testid="workspace-option"]').trigger('click');
    await flushPromises();
    expect(ctl.switchAccount).toHaveBeenCalledWith({
      accountId: 'p1',
      workspaceId: 'tws',
    });
  });

  it('shows the workspace plan for a workspace-only member without an org record or admin controls', async () => {
    workspaceState.workspaces = [
      { id: 'w-org', name: 'Acme Notes', role: 'editor' },
    ];
    workspaceState.activeId = 'w-org';
    cloudState.workspaces = [
      { id: 'w-org', name: 'Acme Notes', role: 'editor', orgId: 'org-hidden' },
    ];
    cloudState.activeId = 'w-org';
    accountState.planLimits = { plan: 'team', flags: { teamWorkspaces: true } };
    await saveIndex({
      accounts: [
        {
          id: 'p1',
          email: 'member@test.test',
          subscription: { plan: 'free' },
          organizations: [],
          workspaces: [
            { id: 'w-org', name: 'Acme Notes', role: 'editor', orgId: 'org-hidden' },
          ],
          activeWorkspaceId: 'w-org',
        },
      ],
      activeAccountId: 'p1',
    });

    const wrapper = mountSwitcher();
    await flushPromises();

    expect(wrapper.find('[data-testid="workspace-group-workspace"]').exists()).toBe(true);
    expect(wrapper.find('[data-testid="workspace-group-org"]').exists()).toBe(false);
    expect(wrapper.find('[data-testid="workspace-group-personal"]').exists()).toBe(false);
    expect(wrapper.text()).toContain('team, Workspace');
    expect(wrapper.text()).not.toContain('Organisation');
    expect(wrapper.text()).not.toContain('Admin');
    expect(wrapper.text()).not.toContain('org-hidden');
  });

  it('keeps a single-workspace Team account workspace-owned without organisation plumbing', async () => {
    workspaceState.workspaces = [
      { id: 'teamws', name: 'Acme Notes', role: 'owner' },
    ];
    workspaceState.activeId = 'teamws';
    await saveIndex({
      accounts: [
        {
          id: 'p1',
          email: 'team@test.test',
          subscription: { plan: 'team' },
          organizations: [
            {
              id: 'org1',
              name: 'Acme',
              slug: 'acme',
              role: 'admin',
              memberCount: 4,
              subscription: { plan: 'team' },
              workspaces: [{ id: 'teamws', name: 'Acme Notes' }],
            },
          ],
          workspaces: [{ id: 'teamws', name: 'Acme Notes', role: 'owner' }],
          activeWorkspaceId: 'teamws',
        },
      ],
      activeAccountId: 'p1',
    });

    const wrapper = mountSwitcher();
    await flushPromises();

    expect(wrapper.find('[data-testid="workspace-group-org"]').exists()).toBe(false);
    expect(wrapper.find('[data-testid="workspace-group-personal"]').exists()).toBe(false);
    expect(wrapper.find('[data-testid="workspace-group-workspace"]').exists()).toBe(true);
    expect(wrapper.text()).toContain('Acme Notes');
    expect(wrapper.text()).not.toContain('Organisation');
    expect(wrapper.text()).not.toContain('Admin');
    expect(wrapper.text()).not.toContain('Personal');
  });

  it('opens workspace settings from the switcher footer', async () => {
    const wrapper = mountSwitcher();
    await flushPromises();

    const button = wrapper.find('[data-testid="open-workspace-settings"]');
    expect(button.text()).toContain('Workspace settings');
    await button.trigger('click');

    expect(ctl.push).toHaveBeenCalledWith('/settings/workspace');
  });

  it('labels workspace groups and marks the current workspace for assistive tech', async () => {
    const wrapper = mountSwitcher();
    await flushPromises();

    const active = wrapper.find('[data-testid="workspace-option-active"]');
    expect(active.attributes('aria-current')).toBe('true');
    expect(wrapper.find('[data-testid="workspace-list-heading"]').text()).toContain('Workspaces');
    const personalGroup = wrapper.find('[data-testid="workspace-group-personal"]');
    expect(personalGroup.attributes('role')).toBe('group');
    expect(personalGroup.attributes('aria-label')).toBe('Personal workspaces');
  });

  it('treats a solo Pro/Starter/Free wrapper org as personal, hiding org plumbing', async () => {
    workspaceState.workspaces = [
      { id: 'ws1', name: 'Mine', role: 'owner', orgId: 'org-pro' },
    ];
    await saveIndex({
      accounts: [
        {
          id: 'p1',
          email: 'me@test.test',
          subscription: { plan: 'pro' },
          organizations: [
            {
              id: 'org-pro',
              name: 'Y2lwaGVy',
              nameEncrypted: 'Y2lwaGVy',
              slug: 'org-12345678-1234-1234-1234-123456789abc',
              role: 'owner',
              memberCount: 1,
              subscription: { plan: 'pro' },
              workspaces: [{ id: 'ws1' }],
            },
          ],
          workspaces: [{ id: 'ws1', name: 'Mine', role: 'owner', orgId: 'org-pro' }],
          activeWorkspaceId: 'ws1',
        },
      ],
      activeAccountId: 'p1',
    });

    const wrapper = mountSwitcher();
    await flushPromises();

    expect(wrapper.find('[data-testid="workspace-group-org"]').exists()).toBe(false);
    const personal = wrapper.find('[data-testid="workspace-group-personal"]');
    expect(personal.exists()).toBe(true);
    expect(personal.text()).toContain('Mine');
    expect(wrapper.text()).not.toContain('Y2lwaGVy');
    expect(wrapper.text()).not.toContain('Organisation');
  });

  it('never shows ciphertext as an org label and falls back to a readable slug', async () => {
    workspaceState.workspaces = [
      { id: 'ws2', name: 'Beta', role: 'owner', orgId: 'org1' },
    ];
    await saveIndex({
      accounts: [
        {
          id: 'p1',
          email: 'me@test.test',
          subscription: { plan: 'enterprise' },
          organizations: [
            {
              id: 'org1',
              name: 'Y2lwaGVy',
              nameEncrypted: 'Y2lwaGVy',
              slug: 'acme',
              role: 'owner',
              memberCount: 2,
              subscription: { plan: 'enterprise' },
              workspaces: [{ id: 'ws2' }],
            },
          ],
          workspaces: [{ id: 'ws2', name: 'Beta', role: 'owner', orgId: 'org1' }],
          activeWorkspaceId: 'ws2',
        },
      ],
      activeAccountId: 'p1',
    });

    const wrapper = mountSwitcher();
    await flushPromises();

    const org = wrapper.find('[data-testid="workspace-group-org"]');
    expect(org.exists()).toBe(true);
    expect(org.text()).toContain('acme');
    expect(org.text()).not.toContain('Y2lwaGVy');
    expect(org.find('[data-testid="workspace-group-plan"]').text()).toBe(
      'Enterprise, Organisation',
    );
  });

  it('shows the decrypted organisation name resolved through /organizations', async () => {
    workspaceState.workspaces = [
      { id: 'ws2', name: 'Beta', role: 'owner', orgId: 'org1' },
    ];
    await saveIndex({
      accounts: [
        {
          id: 'p1',
          email: 'me@test.test',
          subscription: { plan: 'enterprise' },
          organizations: [
            {
              id: 'org1',
              name: 'Y2lwaGVy',
              nameEncrypted: 'Y2lwaGVy',
              slug: 'org-12345678-1234-1234-1234-123456789abc',
              role: 'owner',
              memberCount: 2,
              subscription: { plan: 'enterprise' },
              workspaces: [{ id: 'ws2' }],
            },
          ],
          workspaces: [{ id: 'ws2', name: 'Beta', role: 'owner', orgId: 'org1' }],
          activeWorkspaceId: 'ws2',
        },
      ],
      activeAccountId: 'p1',
    });
    const sealedOrg = {
      id: 'org1',
      nameEncrypted: 'Y2lwaGVy',
      slug: 'org-12345678-1234-1234-1234-123456789abc',
      role: 'owner',
      wrappedKey: 'envelope',
    };
    orgNamesCtl.getOrganizations.mockResolvedValue([sealedOrg]);
    orgNamesCtl.resolveOrganizationNames.mockImplementation(async () => [
      { ...sealedOrg, name: 'Acme HQ' },
    ]);

    const wrapper = mountSwitcher();
    await vi.waitFor(() =>
      expect(wrapper.find('[data-testid="workspace-group-org"]').text()).toContain(
        'Acme HQ',
      ),
    );

    const org = wrapper.find('[data-testid="workspace-group-org"]');
    expect(org.text()).not.toContain('Y2lwaGVy');
    expect(org.text()).not.toContain('org-12345678');
  });

  it('keeps the slug fallback when no wrapped org key is available', async () => {
    workspaceState.workspaces = [
      { id: 'ws2', name: 'Beta', role: 'owner', orgId: 'org1' },
    ];
    await saveIndex({
      accounts: [
        {
          id: 'p1',
          email: 'me@test.test',
          subscription: { plan: 'enterprise' },
          organizations: [
            {
              id: 'org1',
              name: 'Y2lwaGVy',
              nameEncrypted: 'Y2lwaGVy',
              slug: 'acme',
              role: 'owner',
              memberCount: 2,
              subscription: { plan: 'enterprise' },
              workspaces: [{ id: 'ws2' }],
            },
          ],
          workspaces: [{ id: 'ws2', name: 'Beta', role: 'owner', orgId: 'org1' }],
          activeWorkspaceId: 'ws2',
        },
      ],
      activeAccountId: 'p1',
    });
    const sealedOrg = {
      id: 'org1',
      nameEncrypted: 'Y2lwaGVy',
      slug: 'acme',
      role: 'owner',
      wrappedKey: null,
    };
    orgNamesCtl.getOrganizations.mockResolvedValue([sealedOrg]);
    orgNamesCtl.resolveOrganizationNames.mockResolvedValue([sealedOrg]);

    const wrapper = mountSwitcher();
    await flushPromises();

    const org = wrapper.find('[data-testid="workspace-group-org"]');
    expect(org.exists()).toBe(true);
    expect(org.text()).toContain('acme');
    expect(org.text()).not.toContain('Y2lwaGVy');
  });

  it('shows a Recent group at the top with the active workspace', async () => {
    const wrapper = mountSwitcher();
    await flushPromises();

    const recent = wrapper.find('[data-testid="workspace-recent-group"]');
    expect(recent.exists()).toBe(true);
    expect(recent.text()).toContain('Personal');
    const html = wrapper.html();
    expect(html.indexOf('workspace-recent-group')).toBeLessThan(
      html.indexOf('account-option-active'),
    );
  });

  it('shows switcher search only above 8 workspaces or 3 accounts and filters existing entries', async () => {
    const wrapper = mountSwitcher();
    await flushPromises();
    expect(wrapper.find('[data-testid="workspace-switcher-search"]').exists()).toBe(false);

    workspaceState.workspaces = Array.from({ length: 9 }, (_, i) => ({
      id: `ws-${i + 1}`,
      name: i === 1 ? 'Beta' : `Workspace ${i + 1}`,
      role: 'owner',
    }));
    workspaceState.activeId = 'ws-1';
    const manyWorkspaces = mountSwitcher();
    await flushPromises();
    const search = manyWorkspaces.find('[data-testid="workspace-switcher-search"]');
    expect(search.exists()).toBe(true);

    await search.setValue('Beta');
    expect(manyWorkspaces.text()).toContain('Beta');
    expect(manyWorkspaces.text()).not.toContain('team@test.test');

    await search.setValue('team@');
    expect(manyWorkspaces.text()).toContain('team@test.test');
    expect(manyWorkspaces.text()).not.toContain('me@test.test');
  });

  it('shows switcher search when there are more than 3 accounts', async () => {
    await saveIndex({
      accounts: [
        ...ACCOUNTS,
        { id: 'a3', email: 'three@test.test', subscription: { plan: 'pro' }, workspaces: [] },
        { id: 'a4', email: 'four@test.test', subscription: { plan: 'pro' }, workspaces: [] },
      ],
      activeAccountId: 'p1',
    });
    const wrapper = mountSwitcher();
    await flushPromises();
    expect(wrapper.find('[data-testid="workspace-switcher-search"]').exists()).toBe(true);
  });

  it('persists recent workspace choices per account across remounts', async () => {
    const first = mountSwitcher();
    await flushPromises();
    await first.find('[data-testid="workspace-option"]').trigger('click');
    await flushPromises();
    first.unmount();

    const stored = JSON.parse(localStorage.getItem('beaver:switcher-recent:p1'));
    expect(stored[0]).toBe('ws2');

    const second = mountSwitcher();
    await flushPromises();
    const recent = second.find('[data-testid="workspace-recent-group"]');
    const options = recent.findAll('[data-testid="workspace-recent-option"]');
    expect(options[0].text()).toContain('Beta');

    const storedForOtherAccount = localStorage.getItem('beaver:switcher-recent:t1');
    expect(storedForOtherAccount).toBeNull();
  });

  it('remembers recent account choices and filters them in search', async () => {
    await saveIndex({
      accounts: [
        ...ACCOUNTS,
        { id: 'a3', email: 'three@test.test', subscription: { plan: 'pro' }, workspaces: [] },
        { id: 'a4', email: 'four@test.test', subscription: { plan: 'pro' }, workspaces: [] },
      ],
      activeAccountId: 'p1',
    });
    const wrapper = mountSwitcher();
    await flushPromises();
    await wrapper.findAll('[data-testid="account-option"]')[0].trigger('click');
    await flushPromises();

    expect(localStorage.getItem('beaver:switcher-recent-accounts')).toContain('t1');
    const recentAccount = wrapper.find('[data-testid="workspace-recent-account-option"]');
    expect(recentAccount.exists()).toBe(true);
    expect(recentAccount.text()).toContain('team@test.test');

    await wrapper.find('[data-testid="workspace-switcher-search"]').setValue('team@');
    expect(wrapper.findAll('[data-testid="workspace-recent-account-option"]')).toHaveLength(1);
    expect(wrapper.text()).toContain('team@test.test');
  });

  it('caps persisted recent workspaces at five and keeps the active one in Recent', async () => {
    workspaceState.workspaces = Array.from({ length: 7 }, (_, i) => ({
      id: `ws-${i + 1}`,
      name: `Workspace ${i + 1}`,
      role: 'owner',
    }));
    workspaceState.activeId = 'ws-1';
    const wrapper = mountSwitcher();
    await flushPromises();
    for (let i = 2; i <= 7; i += 1) {
      const row = wrapper
        .findAll('[data-testid="workspace-option"], [data-testid="workspace-option-active"]')
        .find((el) => el.text().includes(`Workspace ${i}`));
      await row.trigger('click');
    }
    const stored = JSON.parse(localStorage.getItem('beaver:switcher-recent:p1'));
    expect(stored).toHaveLength(5);
    expect(stored[0]).toBe('ws-7');
    expect(wrapper.findAll('[data-testid="workspace-recent-option"]').length).toBeLessThanOrEqual(5);
  });

  it('shows cached account profile images on account rows with initials fallback', async () => {
    avatarCtl.getAccountImageObjectUrl.mockImplementation(async (id) =>
      id === 't1' ? 'blob:team-avatar' : null,
    );
    const wrapper = mountSwitcher();
    await flushPromises();
    await vi.waitFor(() =>
      expect(
        wrapper.find('[data-testid="account-option"] img').attributes('src'),
      ).toBe('blob:team-avatar'),
    );
    expect(avatarCtl.getAccountImageObjectUrl).toHaveBeenCalledWith('t1', {
      baseUrl: 'https://api.test',
      accountId: 'p1',
    });
    expect(
      wrapper.find('[data-testid="account-option-active"]').find('img').exists(),
    ).toBe(false);
    expect(wrapper.find('[data-testid="account-option-active"]').text()).toContain('M');
  });

  it('hides New Workspace for non-owner/admin org roles when creation is limited', async () => {
    accountState.planLimits = { flags: { teamWorkspaces: true } };
    accountState.activeOrgId = 'org1';
    accountState.activeAccount = {
      id: 'p1',
      organizations: [{ id: 'org1', role: 'member', name: 'Acme' }],
    };
    policyState.effective = {
      'workspace.limitCreationToOwners': {
        value: true,
        locked: true,
        source: 'organization',
      },
    };
    const member = mountSwitcher();
    await flushPromises();
    expect(member.vm.canCreateWorkspace).toBe(false);
    expect(member.text()).not.toContain('New Workspace');

    accountState.activeAccount = {
      id: 'p1',
      organizations: [{ id: 'org1', role: 'membership_admin', name: 'Acme' }],
    };
    const membership = mountSwitcher();
    await flushPromises();
    expect(membership.vm.canCreateWorkspace).toBe(false);
    expect(membership.text()).not.toContain('New Workspace');

    accountState.activeAccount = {
      id: 'p1',
      organizations: [{ id: 'org1', role: 'admin', name: 'Acme' }],
    };
    const admin = mountSwitcher();
    await flushPromises();
    expect(admin.vm.canCreateWorkspace).toBe(true);
    expect(admin.text()).toContain('New Workspace');

    accountState.activeAccount = {
      id: 'p1',
      organizations: [{ id: 'org1', role: 'owner', name: 'Acme' }],
    };
    const owner = mountSwitcher();
    await flushPromises();
    expect(owner.vm.canCreateWorkspace).toBe(true);

    accountState.activeAccount = {
      id: 'p1',
      organizations: [{ id: 'org1', role: 'editor', name: 'Acme' }],
    };
    policyState.effective = {
      'workspace.limitCreationToOwners': {
        value: false,
        locked: true,
        source: 'organization',
      },
    };
    const off = mountSwitcher();
    await flushPromises();
    expect(off.vm.canCreateWorkspace).toBe(true);
  });

  it('keeps New Workspace for personal workspaces when no organisation is active', async () => {
    accountState.planLimits = { flags: { teamWorkspaces: true } };
    policyState.effective = {
      'workspace.limitCreationToOwners': {
        value: true,
        locked: true,
        source: 'organization',
      },
    };
    const wrapper = mountSwitcher();
    await flushPromises();
    expect(wrapper.vm.canCreateWorkspace).toBe(true);
    expect(wrapper.text()).toContain('New Workspace');
  });
});
