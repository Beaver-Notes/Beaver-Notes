import { describe, it, expect, vi, beforeEach } from 'vitest';
import { mount, flushPromises } from '@vue/test-utils';
import { setActivePinia, createPinia } from 'pinia';

const state = vi.hoisted(() => ({
  collaborators: [],
  inviteLinks: [],
  inviteImpl: () => Promise.resolve({ userId: 'u9' }),
  removeImpl: () => Promise.resolve(),
  revokeImpl: () => Promise.resolve(),
  generateImpl: () =>
    Promise.resolve({ id: 'l-new', token: 'tok-new', role: 'editor', expiresAt: null }),
  inviteCalls: [],
  removeCalls: [],
  revokeCalls: [],
  generateCalls: [],
  confirm: [],
  haptics: [],
  errorRef: null,
}));

vi.mock('@/lib/dialog', () => ({
  useDialog: () => ({
    confirm: (opts) => { state.confirm.push(opts); },
    alert: vi.fn(),
    prompt: vi.fn(),
  }),
}));

vi.mock('@/lib/native/haptics', () => ({
  triggerInteractionHaptic: (...a) => { state.haptics.push(a); },
  triggerSelectionHaptic: vi.fn(),
}));

vi.mock('@/composable/useNoteSharing', async () => {
  const { ref } = await import('vue');
  const errorRef = ref('');
  state.errorRef = errorRef;
  return {
    useNoteSharing: () => ({
      collaborators: ref(state.collaborators),
      loading: ref(false),
      error: errorRef,
      invite: (...a) => { state.inviteCalls.push(a); return state.inviteImpl(...a); },
      remove: (...a) => { state.removeCalls.push(a); return state.removeImpl(...a); },
      fetchCollaborators: vi.fn(),
      inviteLinks: ref(state.inviteLinks),
      linkLoading: ref(false),
      fetchLinks: vi.fn(),
      generateLink: (...a) => { state.generateCalls.push(a); return state.generateImpl(...a); },
      revokeLink: (...a) => { state.revokeCalls.push(a); return state.revokeImpl(...a); },
      joinRequests: ref([]),
      fetchJoinRequests: vi.fn(),
      approveJoinRequest: vi.fn(),
      denyJoinRequest: vi.fn(),
    }),
  };
});

let mockIsAuthenticated = true;
let mockProfile = null;
vi.mock('@/store/account', () => ({
  useAccountStore: () => ({
    isAuthenticated: mockIsAuthenticated,
    profile: mockProfile,
    serverUrl: 'https://api.test',
  }),
}));

let mockIsMobile = true;
vi.mock('@/lib/tauri-bridge', () => ({
  backend: { isMobileRuntime: () => mockIsMobile },
}));

vi.mock('@/store/workspace', () => ({
  useWorkspaceStore: () => ({ activeId: 'ws-1' }),
}));

// blueprint-fidelity rename: ShareModal now resolves `Share "<title>"` via the note store
vi.mock('@/store/note', () => ({
  useNoteStore: () => ({ data: {} }),
}));

import ShareModal from '../ShareModal.vue';
import { policyState, resetPolicyStore } from '@/store/policy';

describe('ShareModal', () => {
  beforeEach(() => {
    setActivePinia(createPinia());
    resetPolicyStore();
    mockIsAuthenticated = true;
    mockIsMobile = true;
    mockProfile = null;
    state.collaborators = [];
    state.inviteLinks = [];
    state.inviteImpl = () => Promise.resolve({ userId: 'u9' });
    state.removeImpl = () => Promise.resolve();
    state.revokeImpl = () => Promise.resolve();
    state.generateImpl = () =>
      Promise.resolve({ id: 'l-new', token: 'tok-new', role: 'editor', expiresAt: null });
    state.inviteCalls.length = 0;
    state.removeCalls.length = 0;
    state.revokeCalls.length = 0;
    state.generateCalls.length = 0;
    state.confirm.length = 0;
    state.haptics.length = 0;
    if (state.errorRef) state.errorRef.value = '';
  });

  const mountModal = (shareActions = []) =>
    mount(ShareModal, {
      props: { modelValue: true, noteId: 'n1', shareActions },
      global: {
        stubs: {
          'ui-modal': { template: '<div><slot name="header" /><slot name="actions" /><slot /></div>' },
          'ui-input': true,
          'ui-select': true,
          'ui-button': {
            props: ['disabled'],
            template: '<button type="button" :disabled="disabled"><slot /></button>',
          },
          'ui-list': { template: '<div><slot /></div>' },
          'ui-list-item': { template: '<div><slot /></div>' },
          'ui-user-avatar': true,
          'ui-spinner': true,
          'v-remixicon': true,
        },
      },
    });

  async function openMobileTab(wrapper, label) {
    const tab = wrapper
      .get('[data-testid="share-mobile-tabs"]')
      .findAll('button')
      .find((b) => b.text().includes(label));
    await tab.trigger('click');
    await flushPromises();
  }

  it('renders a Done footer action (close path without the X)', () => {
    const wrapper = mountModal();
    expect(wrapper.text()).toContain('Done');
  });

  it('renders export tiles when shareActions provided', async () => {
    const wrapper = mountModal([
      { name: 'bea', title: 'BEA', icon: 'riFileTextFill', handler: vi.fn() },
      { name: 'pdf', title: 'PDF', icon: 'riFile2Line', handler: vi.fn() },
    ]);
    expect(wrapper.text()).toContain('Export');
    await openMobileTab(wrapper, 'Export');
    expect(wrapper.text()).toContain('BEA');
    expect(wrapper.text()).toContain('PDF');
  });

  it('hides collaborate section and export grid when signed out', () => {
    mockIsAuthenticated = false;
    const wrapper = mountModal([
      { name: 'bea', title: 'BEA', icon: 'riFileTextFill', handler: vi.fn() },
    ]);
    expect(wrapper.text()).not.toContain('Invite');
    expect(wrapper.text()).toContain('Export');
  });

  it('omits export grid on desktop', () => {
    mockIsMobile = false;
    const wrapper = mountModal([
      { name: 'bea', title: 'BEA', icon: 'riFileTextFill', handler: vi.fn() },
    ]);
    expect(wrapper.text()).not.toContain('Export');
    expect(wrapper.text()).toContain('People with access');
  });

  it('does not create a public link when managed policy disables public links', async () => {
    policyState.effective = {
      'collaboration.allowPublicLinks': {
        value: false,
        locked: true,
        source: 'organization',
      },
    };
    const wrapper = mountModal();
    await flushPromises();

    expect(state.generateCalls).toHaveLength(0);
    expect(
      wrapper.get('[data-testid="share-public-links-policy-hint"]').text(),
    ).toContain('Managed by organisation');
    expect(
      wrapper.get('[data-testid="share-link-reset"]').attributes('disabled'),
    ).toBeDefined();

    wrapper.vm.linkAccess = 'editor';
    await flushPromises();
    expect(state.generateCalls).toHaveLength(0);
  });

  it('forces invite approval when managed policy requires it', async () => {
    policyState.effective = {
      'collaboration.requireInviteApproval': {
        value: true,
        locked: false,
        source: 'workspace',
      },
    };
    const wrapper = mountModal();
    await flushPromises();

    expect(state.generateCalls).toHaveLength(1);
    expect(state.generateCalls[0][1]).toMatchObject({ requireApproval: true });
    expect(
      wrapper.get('[data-testid="share-invite-approval-policy-hint"]').text(),
    ).toContain('Managed by workspace');
  });

  it('disables and annotates export tiles when managed policy disables export', async () => {
    policyState.effective = {
      'security.allowExport': {
        value: false,
        locked: true,
        source: 'organization',
      },
    };
    const handler = vi.fn();
    const wrapper = mountModal([
      { name: 'bea', title: 'BEA', icon: 'riFileTextFill', handler },
    ]);
    await openMobileTab(wrapper, 'Export');

    expect(
      wrapper.get('[data-testid="share-export-policy-hint"]').text(),
    ).toContain('Managed by organisation');
    const tile = wrapper
      .find('[data-testid="share-export-section"]')
      .findAll('button')
      .find((button) => button.text().includes('BEA'));
    expect(tile.attributes('disabled')).toBeDefined();
  });

  it('keeps invite-link creation enabled when the account email is unverified', async () => {
    mockProfile = { emailVerified: false };
    const wrapper = mountModal();
    await flushPromises();

    expect(state.generateCalls).toHaveLength(1);
    expect(state.generateCalls[0][0]).toBe('n1');
    expect(wrapper.get('[data-testid="share-links-section"]').text()).toContain(
      'Anyone with the link',
    );
  });

  it('auto-creates a single link on open when the server has none', async () => {
    mountModal();
    await flushPromises();

    expect(state.generateCalls).toHaveLength(1);
    expect(state.generateCalls[0][0]).toBe('n1');
  });

  it('does not create a new link when a session link already exists', async () => {
    state.inviteLinks = [{ id: 'l1', token: 'tok1', role: 'editor', expiresAt: null }];
    const wrapper = mountModal();
    await flushPromises();

    expect(state.generateCalls).toHaveLength(0);
    expect(wrapper.get('[data-testid="share-link-url"]').text()).toContain(
      'https://api.test/join/tok1',
    );
  });

  it('uses the relay URL returned by the server for an invite link', async () => {
    state.inviteLinks = [
      {
        id: 'l1',
        token: 'tok1',
        role: 'editor',
        expiresAt: null,
        inviteUrl: 'https://relay.test/join/servertok',
      },
    ];
    const wrapper = mountModal();
    await flushPromises();

    expect(wrapper.get('[data-testid="share-link-url"]').text()).toContain(
      'https://relay.test/join/servertok',
    );
  });

  it('does not stack new links when only tokenless links exist', async () => {
    state.inviteLinks = [{ id: 'l1', role: 'editor', expiresAt: null }];
    mountModal();
    await flushPromises();

    expect(state.generateCalls).toHaveLength(0);
  });

  it('confirms before resetting the link, revokes all, then creates a new one', async () => {
    state.inviteLinks = [{ id: 'l1', token: 'tok1', role: 'editor', expiresAt: null }];
    const wrapper = mountModal();
    await flushPromises();

    wrapper.vm.handleResetLink();
    expect(state.confirm).toHaveLength(1);
    expect(state.revokeCalls).toHaveLength(0);
    expect(state.generateCalls).toHaveLength(0);

    await state.confirm[0].onConfirm();
    await flushPromises();

    expect(state.revokeCalls).toEqual([['n1', 'l1']]);
    expect(state.generateCalls).toHaveLength(1);
  });

  it('turns link access off only after confirmation, without auto-revoking on open', async () => {
    state.inviteLinks = [{ id: 'l1', token: 'tok1', role: 'editor', expiresAt: null }];
    const wrapper = mountModal();
    await flushPromises();

    expect(state.revokeCalls).toHaveLength(0);

    wrapper.vm.linkAccess = 'off';
    expect(state.confirm).toHaveLength(1);
    expect(state.revokeCalls).toHaveLength(0);

    await state.confirm[0].onConfirm();
    await flushPromises();

    expect(state.revokeCalls).toEqual([['n1', 'l1']]);
    expect(state.generateCalls).toHaveLength(0);
  });

  it('confirms before removing a collaborator and names them', async () => {
    const collab = { userId: 'u2', username: 'alice', email: 'alice@example.com', role: 'editor' };
    state.collaborators = [collab];
    const wrapper = mountModal();
    await flushPromises();

    wrapper.vm.handleRemove(collab);

    expect(state.confirm).toHaveLength(1);
    expect(state.confirm[0].title).toContain('alice');
    expect(state.confirm[0].body).toMatch(/lose access|future/i);
    expect(state.removeCalls).toHaveLength(0);

    await state.confirm[0].onConfirm();
    expect(state.removeCalls).toHaveLength(1);
    expect(state.removeCalls[0]).toEqual(['n1', 'u2']);
  });

  it('confirms before revoking an invite link, then awaits and surfaces failure', async () => {
    state.inviteLinks = [{ id: 'l1', token: 'tok1', role: 'editor', expiresAt: null }];
    state.revokeImpl = () => Promise.reject(new Error('network down'));
    const wrapper = mountModal();
    await flushPromises();

    wrapper.vm.handleRevokeLink(state.inviteLinks[0]);
    expect(state.confirm).toHaveLength(1);
    expect(state.revokeCalls).toHaveLength(0);

    await state.confirm[0].onConfirm();
    await flushPromises();

    expect(state.revokeCalls).toEqual([['n1', 'l1']]);
    expect(wrapper.text()).toContain('network down');
  });

  it('invites with the active workspace id and shows no error on success', async () => {
    const wrapper = mountModal();
    wrapper.vm.inviteInput = 'tester@example.com';
    await wrapper.vm.handleInvite();
    await flushPromises();

    expect(state.inviteCalls).toHaveLength(1);
    expect(state.inviteCalls[0]).toEqual([
      'n1',
      'tester@example.com',
      'editor',
      { workspaceId: 'ws-1' },
    ]);
    expect(wrapper.text()).not.toContain('Only a member of the workspace');
  });

  it('humanizes a collaborator role instead of rendering the raw id', async () => {
    state.collaborators = [
      { userId: 'u2', username: 'alice', email: 'alice@example.com', role: 'editor' },
    ];
    const wrapper = mountModal();
    await flushPromises();
    expect(wrapper.text()).toContain('Editor');
    expect(wrapper.text()).not.toContain('editor');
  });

  it('surfaces alreadyInvited as a friendly no-op message', async () => {
    state.inviteImpl = () => Promise.resolve({ alreadyInvited: true });
    const wrapper = mountModal();
    wrapper.vm.inviteInput = 'tester@example.com';
    await wrapper.vm.handleInvite();
    await flushPromises();
    expect(wrapper.text()).toContain('Already a collaborator');
  });

  it('shows actionable workspace copy for an unconfirmed note, never the raw server string', async () => {
    const raw = 'Only the owner of the workspace that owns this note can claim it.';
    const friendly =
      "We couldn't confirm which workspace this note belongs to. Open Settings → Sync, then try again.";
    state.inviteImpl = () => {
      if (state.errorRef) state.errorRef.value = friendly;
      return Promise.reject(new Error(raw));
    };
    const wrapper = mountModal();
    wrapper.vm.inviteInput = 'tester@example.com';
    await wrapper.vm.handleInvite();
    await flushPromises();

    expect(wrapper.text()).toContain(friendly);
    expect(wrapper.text()).not.toContain(raw);
  });

  it('plays haptics on successful invite and collaborator removal', async () => {
    state.collaborators = [
      { userId: 'u2', username: 'alice', email: 'alice@example.com', role: 'editor' },
    ];
    const wrapper = mountModal();
    await flushPromises();

    wrapper.vm.inviteInput = 'tester@example.com';
    await wrapper.vm.handleInvite();
    await flushPromises();
    expect(state.haptics).toEqual([['noteCreate']]);

    wrapper.vm.handleRemove(state.collaborators[0]);
    await state.confirm[0].onConfirm();
    await flushPromises();
    expect(state.haptics).toEqual([['noteCreate'], ['delete']]);
  });
});
