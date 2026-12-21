import { beforeEach, describe, expect, it, vi } from 'vitest';
import { mount } from '@vue/test-utils';

const h = vi.hoisted(() => ({
  sync: {
    groups: [],
    allCloud: false,
    showDowngradeBanner: false,
    parentFolderPath: '',
    displayFolderPath: '',
    isAuthenticated: true,
    hasSyncFolder: true,
    chooseParentFolder: vi.fn(),
    keepLocalOnly: vi.fn(),
    renew: vi.fn(),
  },
  progress: {
    attention: null,
    isSyncing: false,
    total: 0,
    progress: 0,
    phaseMessage: '',
    dismissError: vi.fn(),
  },
  translations: {
    app: {},
    settings: {},
    workspaceSettings: {},
  },
  lastSyncLabel: 'Never synced yet',
  syncNow: vi.fn(),
  stopSync: vi.fn(),
}));

vi.mock('@/composable/useSyncSettings', async () => {
  const { ref } = await import('vue');
  const stateKeys = new Set([
    'groups',
    'allCloud',
    'showDowngradeBanner',
    'parentFolderPath',
    'displayFolderPath',
    'isAuthenticated',
    'hasSyncFolder',
  ]);
  return {
    useSyncSettings: () =>
      Object.fromEntries(
        Object.entries(h.sync).map(([key, value]) => [
          key,
          stateKeys.has(key) ? ref(value) : value,
        ]),
      ),
  };
});
vi.mock('@/composable/useSyncControl', () => ({
  useSyncControl: () => ({
    lastSyncLabel: h.lastSyncLabel,
    syncNow: h.syncNow,
    stopSync: h.stopSync,
  }),
}));
vi.mock('@/store/sync-progress', () => ({
  useSyncProgressStore: () => h.progress,
}));
vi.mock('@/composable/useTranslations', () => ({
  useTranslations: () => ({ translations: { value: h.translations } }),
}));
vi.mock('@/utils/paid-features', () => ({ PAID_FEATURES_ENABLED: true }));
vi.mock('@/utils/paywall', () => ({
  usePaywall: () => ({ open: vi.fn() }),
}));
vi.mock('@/lib/tauri-bridge', () => ({
  backend: { invoke: vi.fn(async () => '') },
}));
vi.mock('vue-router', () => ({
  useRouter: () => ({ push: vi.fn() }),
}));
vi.mock('@/components/settings/SyncProvisioningNotice.vue', () => ({
  default: { template: '<div />' },
}));

import SyncSettings from '../SyncSettings.vue';

const buttonStub = {
  emits: ['click'],
  template: '<button type="button" @click="$emit(\'click\')"><slot /></button>',
};

function mountSettings() {
  return mount(SyncSettings, {
    global: {
      stubs: {
        'ui-button': buttonStub,
        'v-remixicon': true,
      },
    },
  });
}

beforeEach(() => {
  vi.clearAllMocks();
  h.sync.groups = [];
  h.sync.allCloud = false;
  h.sync.showDowngradeBanner = false;
  h.sync.parentFolderPath = '';
  h.sync.isAuthenticated = true;
  h.progress.attention = null;
  h.progress.isSyncing = false;
});

describe('SyncSettings', () => {
  it('renders grouped effective modes for a mixed account', () => {
    h.sync.groups = [
      {
        id: 'personal',
        kind: 'personal',
        name: 'Personal',
        mode: 'folder',
        managed: false,
        paused: false,
      },
      {
        id: 'org-1',
        kind: 'organisation',
        name: 'Northstar Studio',
        mode: 'cloud',
        managed: true,
        managedBy: 'Northstar Studio',
        paused: false,
      },
    ];

    const wrapper = mountSettings();

    expect(wrapper.text()).toContain('Personal workspaces');
    expect(wrapper.text()).toContain('Local folder only');
    expect(wrapper.text()).toContain('Northstar Studio workspaces');
    expect(wrapper.text()).toContain('Beaver Sync');
    expect(wrapper.text()).toContain('Managed by Northstar Studio');
  });

  it('collapses an all-cloud account into one simple group', () => {
    h.sync.allCloud = true;
    h.sync.groups = [
      {
        id: 'org-1',
        kind: 'organisation',
        name: 'Northstar Studio',
        mode: 'cloud',
        managed: true,
        managedBy: 'Northstar Studio',
        paused: false,
      },
    ];

    const wrapper = mountSettings();

    expect(
      wrapper.find('[data-testid="sync-group-all-cloud"]').exists(),
    ).toBe(true);
    expect(wrapper.find('[data-testid="sync-group-org-1"]').exists()).toBe(false);
    expect(wrapper.text()).toContain('Managed by Northstar Studio');
  });

  it('offers no folder button for a managed organisation workspace', () => {
    h.sync.groups = [
      {
        id: 'org-1',
        kind: 'organisation',
        name: 'Northstar Studio',
        mode: 'cloud',
        managed: true,
        managedBy: 'Northstar Studio',
        paused: false,
      },
    ];

    const wrapper = mountSettings();

    expect(
      wrapper.findAll('[data-testid="sync-group-org-1"] button'),
    ).toHaveLength(0);
  });

  it('shows the paused organisation copy without a folder action', () => {
    h.sync.groups = [
      {
        id: 'org-1',
        kind: 'organisation',
        name: 'Northstar Studio',
        mode: 'cloud',
        managed: true,
        managedBy: 'Northstar Studio',
        paused: true,
        pauseReason: 'organisation-inactive',
      },
    ];

    const wrapper = mountSettings();

    expect(wrapper.text()).toContain('Sync paused');
    expect(wrapper.text()).toContain(
      'Sync paused while the Northstar Studio plan is inactive',
    );
    expect(
      wrapper.findAll('[data-testid="sync-group-org-1"] button'),
    ).toHaveLength(0);
  });

  it('requires an explicit downgrade action', async () => {
    h.sync.showDowngradeBanner = true;

    const wrapper = mountSettings();

    expect(wrapper.text()).toContain(
      'Beaver Sync is no longer active. Your notes are still on this device.',
    );

    await wrapper.get('[data-testid="sync-setup-folder"]').trigger('click');
    await wrapper.get('[data-testid="sync-keep-local"]').trigger('click');
    await wrapper.get('[data-testid="sync-renew"]').trigger('click');

    expect(h.sync.chooseParentFolder).toHaveBeenCalledTimes(1);
    expect(h.sync.keepLocalOnly).toHaveBeenCalledTimes(1);
    expect(h.sync.renew).toHaveBeenCalledTimes(1);
  });

  it('shows the stored parent folder on a personal folder workspace', () => {
    h.sync.parentFolderPath = '/Users/me/Notes Sync';
    h.sync.displayFolderPath = '/Users/me/Notes Sync';
    h.sync.groups = [
      {
        id: 'personal',
        kind: 'personal',
        name: 'Personal',
        mode: 'folder',
        managed: false,
        paused: false,
      },
    ];

    const wrapper = mountSettings();

    expect(wrapper.text()).toContain('/Users/me/Notes Sync');
    expect(wrapper.text()).toContain('Change folder');
  });

  it('offers Stop sync while syncing and calls it', async () => {
    h.progress.isSyncing = true;

    const wrapper = mountSettings();
    const stop = wrapper
      .findAll('button')
      .find((button) => button.text().includes('Stop sync'));

    expect(stop).toBeTruthy();
    await stop.trigger('click');
    expect(h.stopSync).toHaveBeenCalledTimes(1);
    expect(h.syncNow).not.toHaveBeenCalled();
  });
});
