import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { ref } from 'vue';
import { mount, flushPromises } from '@vue/test-utils';
import emitter from 'tiny-emitter/instance';

const ctl = vi.hoisted(() => ({
  paid: false,
  storage: null,
  routeQuery: {},
}));
const imageCtl = vi.hoisted(() => ({
  getAccountImageObjectUrl: vi.fn(async () => null),
}));
vi.mock('@/lib/api/images', () => ({
  getAccountImageObjectUrl: (...args) => imageCtl.getAccountImageObjectUrl(...args),
  uploadAccountImage: vi.fn(async () => ({ hasImage: true })),
  deleteAccountImage: vi.fn(async () => ({ hasImage: false })),
}));

vi.mock('vue-router', () => ({
  useRoute: () => ({ query: ctl.routeQuery }),
  useRouter: () => ({ push: vi.fn(), replace: vi.fn(async () => {}) }),
  createRouter: vi.fn(() => ({
    beforeEach: vi.fn(),
    afterEach: vi.fn(),
    push: vi.fn(),
    replace: vi.fn(),
  })),
  createWebHashHistory: vi.fn(() => ({})),
}));

vi.mock('@/lib/dialog', () => ({
  useDialog: () => ({ alert: vi.fn(), confirm: vi.fn(), prompt: vi.fn() }),
}));

vi.mock('@/composable/useTranslations', () => ({
  useTranslations: () => ({ translations: ref({}) }),
}));

vi.mock('@/lib/tauri/runtime', () => ({
  isMobileRuntime: () => true,
  isIOSRuntime: () => false,
  isMacOSRuntime: () => false,
}));

vi.mock('@/store/account', () => ({
  useAccountStore: () => ({
    isAnonymous: false,
    isAuthenticated: true,
    get isPaidPlan() {
      return ctl.paid;
    },
    get plan() {
      return ctl.paid ? 'pro' : 'free';
    },
    profile: { id: 'u1' },
    serverUrl: 'https://api.test',
    get subscription() {
      return { plan: ctl.paid ? 'pro' : 'free', storage: ctl.storage };
    },
    get storageUsedPercent() {
      return 0;
    },
    devices: [],
    busy: false,
    error: '',
    seedProgress: {},
    setError: vi.fn(),
    setServerUrl: () => true,
  }),
}));

vi.mock('@/composable/useSettingsAccount', () => ({
  useSettingsAccount: () => ({
    sessions: ref([]),
    loadingSessions: ref(false),
    loadSessions: vi.fn(),
    revokeSession: vi.fn(),
    exportWorkspaces: ref([]),
    exportFormats: ref({ markdown: false, json: false, html: false, backup: false }),
    exportDialogOpen: ref(false),
    openAccountExport: vi.fn(),
    triggerSeed: vi.fn(),
    saveServerUrl: vi.fn(),
    resetServerUrl: vi.fn(),
    clearError: vi.fn(),
  }),
}));

import Account from '../Account.vue';
import { clearIndex, saveIndex } from '@/lib/accounts-index';

describe('Account paywall CTA (mounted)', () => {
  const reasons = [];
  const onPaywall = ({ reason } = {}) => reasons.push(reason);

  beforeEach(() => {
    ctl.paid = false;
    ctl.storage = null;
    ctl.routeQuery = {};
    reasons.length = 0;
    imageCtl.getAccountImageObjectUrl.mockReset();
    imageCtl.getAccountImageObjectUrl.mockResolvedValue(null);
    emitter.on('show-paywall', onPaywall);
  });

  afterEach(() => {
    emitter.off('show-paywall', onPaywall);
  });

  const mountAccount = () =>
    mount(Account, {
      global: {
        stubs: {
          'ui-input': true,
          'ui-user-avatar': {
            props: ['name', 'src', 'size'],
            template: '<span data-testid="user-avatar" :data-src="src" />',
          },
          'ui-button': { template: '<button data-testid="primary-cta"><slot /></button>' },
          'ui-modal': { template: '<div><slot /></div>' },
          'ui-card': { template: '<div><slot /></div>' },
          'SettingsAlert': {
            template:
              '<div><slot /><button data-testid="banner-primary" @click="$emit(\'button-1\')" /></div>',
          },
          'v-remixicon': true,
        },
      },
    });

  it('free users get a CTA that opens the paywall with reason settings', async () => {
    const w = mountAccount();
    await flushPromises();
    const upgrade = w.find('[data-testid="upgrade-choose-plan"]');
    expect(upgrade.exists()).toBe(true);
    await upgrade.trigger('click');
    expect(reasons).toEqual(['settings']);
  });

  it('warns above 85% storage and opens the paywall from the banner', async () => {
    ctl.paid = true;
    ctl.storage = { usedBytes: 90, quotaBytes: 100 };
    const w = mountAccount();
    await flushPromises();
    expect(w.vm.storageNearLimit).toBe(true);
    expect(w.find('[data-testid="storage-quota-warning"]').exists()).toBe(true);
    await w.find('[data-testid="banner-primary"]').trigger('click');
    expect(reasons).toEqual(['storage']);
  });

  it('does not warn below the storage threshold', async () => {
    ctl.paid = true;
    ctl.storage = { usedBytes: 10, quotaBytes: 100 };
    const w = mountAccount();
    await flushPromises();
    expect(w.vm.storageNearLimit).toBe(false);
    expect(w.find('[data-testid="storage-quota-warning"]').exists()).toBe(false);
  });

  it('shows the storage meter when the plan includes cloud storage', async () => {
    ctl.paid = true;
    ctl.storage = { usedBytes: 125 * 1024 ** 3, quotaBytes: 125 * 1024 ** 3 };
    const w = mountAccount();
    await flushPromises();
    expect(w.vm.hasCloudStorage).toBe(true);
    expect(w.text()).toContain('125.0');
    expect(w.text()).not.toContain('No cloud storage');
  });

  it('deep link ?upgrade=pro lands on the paywall', async () => {
    ctl.routeQuery = { upgrade: 'pro' };
    mountAccount();
    await flushPromises();
    expect(reasons).toEqual(['settings']);
  });

  it('free users get a cloud-sync CTA that opens the paywall with reason sync', async () => {
    const w = mountAccount();
    await flushPromises();
    const cta = w.find('[data-testid="cloud-sync-upgrade"]');
    expect(cta.exists()).toBe(true);
    await cta.trigger('click');
    expect(reasons).toEqual(['sync']);
  });

  it('shows cached profile images on other-account rows', async () => {
    await clearIndex();
    await saveIndex({
      accounts: [
        { id: 'u1', email: 'me@test.test', subscription: { plan: 'pro' }, workspaces: [] },
        { id: 'u2', email: 'other@test.test', subscription: { plan: 'pro' }, workspaces: [] },
      ],
      activeAccountId: 'u1',
    });
    imageCtl.getAccountImageObjectUrl.mockImplementation(async (id) =>
      id === 'u2' ? 'blob:other-avatar' : null,
    );
    const w = mountAccount();
    await flushPromises();
    await vi.waitFor(() =>
      expect(
        w.find('[data-testid="account-manager-option"] [data-testid="user-avatar"]').attributes('data-src'),
      ).toBe('blob:other-avatar'),
    );
    expect(imageCtl.getAccountImageObjectUrl).toHaveBeenCalledWith('u2', {
      baseUrl: 'https://api.test',
      accountId: 'u1',
    });
    await clearIndex();
  });
});
