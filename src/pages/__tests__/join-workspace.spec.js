import { describe, it, expect, vi, beforeEach } from 'vitest';
import { mount, flushPromises } from '@vue/test-utils';

const state = vi.hoisted(() => ({
  join: null,
  replace: null,
  token: 'tok-1',
}));

vi.mock('vue-router', () => ({
  useRoute: () => ({ params: { token: state.token } }),
  useRouter: () => ({ replace: state.replace }),
}));

vi.mock('@/store/account', () => ({
  useAccountStore: () => ({ isAuthenticated: true }),
}));

vi.mock('@/composable/useCloudWorkspaces', () => ({
  useCloudWorkspaces: () => ({ joinWorkspace: state.join }),
}));

vi.mock('@/composable/useTranslations', async () => {
  const { ref } = await import('vue');
  return { useTranslations: () => ({ translations: ref({ teamAdmin: {} }) }) };
});

import JoinWorkspace from '../JoinWorkspace.vue';

function mountPage() {
  return mount(JoinWorkspace, {
    global: { stubs: { 'ui-button': { template: '<button><slot /></button>' } } },
  });
}

beforeEach(() => {
  state.replace = vi.fn();
  state.token = 'tok-1';
  state.join = vi.fn(async () => ({ workspaceId: 'ws-1' }));
});

// The team page hands out `beaver-notes://join-ws/<token>`, and only one app can
// claim that scheme: this route is the same join reached inside the app, so the
// link works even when the OS opens the sender instead.
describe('JoinWorkspace route', () => {
  it('joins with the token and lands on the home page', async () => {
    const wrapper = mountPage();
    await flushPromises();

    expect(state.join).toHaveBeenCalledWith('tok-1');
    expect(state.replace).toHaveBeenCalledWith('/');
    expect(wrapper.text()).toContain('Joined');
    wrapper.unmount();
  });

  it('shows the reason and offers a retry when the join is refused', async () => {
    state.join = vi.fn(async () => {
      throw new Error('Cloud workspaces require a paid plan');
    });
    const wrapper = mountPage();
    await flushPromises();

    expect(wrapper.text()).toContain('Cloud workspaces require a paid plan');
    expect(wrapper.find('button').text()).toContain('Try again');
    expect(state.replace).not.toHaveBeenCalled();
    wrapper.unmount();
  });
});
