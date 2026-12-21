import { describe, it, expect, vi, beforeEach } from 'vitest';
import { mount } from '@vue/test-utils';

const ctl = vi.hoisted(() => ({
  issue: null,
  retry: vi.fn(),
  waiting: [],
  pending: 0,
  grant: vi.fn(),
}));

vi.mock('@/composable/useCloudWorkspaces', async () => {
  const { ref } = await import('vue');
  return {
    useCloudWorkspaces: () => ({
      provisioningIssue: ref(ctl.issue),
      retryProvisioning: ctl.retry,
      waitingForKey: ref(ctl.waiting),
      pendingKeyRequestCount: ref(ctl.pending),
      grantPendingKeyRequests: ctl.grant,
    }),
  };
});

vi.mock('@/composable/useTranslations', async () => {
  const { ref } = await import('vue');
  return { useTranslations: () => ({ translations: ref({ settings: {} }) }) };
});

import SyncProvisioningNotice from '../SyncProvisioningNotice.vue';

function mountNotice() {
  return mount(SyncProvisioningNotice, {
    global: {
      stubs: {
        'ui-button': { template: '<button type="button"><slot /></button>' },
      },
    },
  });
}

describe('SyncProvisioningNotice', () => {
  beforeEach(() => {
    ctl.issue = null;
    ctl.waiting = [];
    ctl.pending = 0;
    ctl.retry.mockReset();
    ctl.grant.mockReset();
  });

  it('renders nothing when the device is fully synced', () => {
    const wrapper = mountNotice();
    expect(wrapper.find('[data-testid="sync-provisioning-notice"]').exists()).toBe(false);
    expect(wrapper.find('[data-testid="sync-provisioning-waiting"]').exists()).toBe(false);
    expect(wrapper.find('[data-testid="sync-provisioning-requests"]').exists()).toBe(false);
  });

  it('shows the waiting-for-key notice with the workspace name and no retry loop', () => {
    ctl.issue = 'not-synced';
    ctl.waiting = [{ id: 'w1', name: 'Design team' }];
    const wrapper = mountNotice();

    const waiting = wrapper.get('[data-testid="sync-provisioning-waiting"]');
    expect(waiting.text()).toContain('Waiting for a key holder');
    expect(waiting.text()).toContain('Design team');
    // The generic line would only repeat the waiting state.
    expect(wrapper.find('[data-testid="sync-provisioning-notice"]').exists()).toBe(false);
  });

  it('still shows a refused device key while waiting', () => {
    ctl.issue = 'key-changed';
    ctl.waiting = [{ id: 'w1', name: 'Design team' }];
    const wrapper = mountNotice();

    expect(wrapper.find('[data-testid="sync-provisioning-waiting"]').exists()).toBe(true);
    const notice = wrapper.get('[data-testid="sync-provisioning-notice"]');
    expect(notice.text()).toContain('key changed');
    expect(notice.attributes('role')).toBe('alert');
  });

  it('shows the waiting-for-key notice with a Retry action that retries provisioning', async () => {
    ctl.issue = 'not-synced';
    const wrapper = mountNotice();

    const notice = wrapper.get('[data-testid="sync-provisioning-notice"]');
    expect(notice.text()).toContain("isn't fully synced");

    await wrapper.get('[data-testid="provisioning-retry"]').trigger('click');
    expect(ctl.retry).toHaveBeenCalledTimes(1);
  });

  it('shows the refused-device-key case as a distinct, more serious line', () => {
    ctl.issue = 'key-changed';
    const wrapper = mountNotice();

    const notice = wrapper.get('[data-testid="sync-provisioning-notice"]');
    expect(notice.text()).toContain('key changed');
    expect(notice.text()).not.toContain("isn't fully synced");
    expect(notice.attributes('role')).toBe('alert');
  });

  it('shows a concise pending count and grants access on demand', async () => {
    ctl.pending = 2;
    const wrapper = mountNotice();

    const row = wrapper.get('[data-testid="sync-provisioning-requests"]');
    expect(row.text()).toContain('2 device(s) waiting for access');

    await wrapper.get('[data-testid="provisioning-grant"]').trigger('click');
    expect(ctl.grant).toHaveBeenCalledTimes(1);
  });
});
