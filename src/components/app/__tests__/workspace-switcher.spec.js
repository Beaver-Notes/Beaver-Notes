import { describe, expect, it, beforeEach, vi } from 'vitest';
import { ref } from 'vue';
import { mount, flushPromises } from '@vue/test-utils';
import WorkspaceSwitcher from '@/components/app/WorkspaceSwitcher.vue';
import { clearIndex, saveIndex } from '@/lib/accounts-index';

const { blobs, ctl, accountState } = vi.hoisted(() => ({
  blobs: new Map(),
  // Mutable so tests can flip the plan's dashboard flag.
  accountState: { planLimits: { flags: {} } },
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
  }),
}));

vi.mock('@/store/workspace', () => ({
  saveLocalWorkspaceDecoration: ctl.saveDecoration,
  useWorkspaceStore: () => ({
    workspaces: [
      { id: 'ws1', name: 'Personal', role: 'owner' },
      { id: 'ws2', name: 'Beta', role: 'owner' },
    ],
    activeId: 'ws1',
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
    workspaces: ref([{ id: 'ws1' }, { id: 'ws2' }]),
    activeId: ref('ws1'),
    deleteWorkspace: ctl.deleteWorkspace,
  }),
}));

vi.mock('@/composable/useAccountAuth', () => ({
  switchAccount: ctl.switchAccount,
  signOutAccount: ctl.signOutAccount,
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
    expect(wrapper.text()).toContain('pro');
    expect(wrapper.text()).toContain('team');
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
      copySettings: true,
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
});
