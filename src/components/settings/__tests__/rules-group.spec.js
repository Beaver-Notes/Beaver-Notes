import { beforeEach, describe, expect, it, vi } from 'vitest';
import { mount, flushPromises } from '@vue/test-utils';

const storeMock = vi.hoisted(() => ({
  fetchScopePolicy: vi.fn(),
  saveScopePolicy: vi.fn(),
  policyState: { effective: {} },
}));
const accountState = vi.hoisted(() => ({
  serverUrl: 'https://api.test',
  activeAccountId: 'a1',
  activeAccount: { id: 'a1' },
  activeOrgId: 'o1',
  activeOrg: { id: 'o1' },
  activeWorkspaceId: 'w1',
}));

vi.mock('@/store/policy', () => storeMock);
vi.mock('@/store/account', () => ({
  useAccountStore: () => accountState,
}));

import RulesGroup from '../RulesGroup.vue';

const selectStub = {
  props: ['modelValue', 'disabled'],
  emits: ['update:modelValue'],
  template:
    '<select :value="modelValue" :disabled="disabled" @change="$emit(\'update:modelValue\', $event.target.value)"><slot /></select>',
};
const switchStub = {
  props: ['modelValue', 'disabled'],
  emits: ['update:modelValue'],
  template:
    '<button type="button" role="switch" :aria-checked="String(!!modelValue)" :disabled="disabled" @click="!disabled && $emit(\'update:modelValue\', !modelValue)"><slot /></button>',
};
const buttonStub = {
  props: ['disabled'],
  emits: ['click'],
  template:
    '<button type="button" :disabled="disabled" @click="$emit(\'click\')"><slot /></button>',
};

function mountRules(props = {}) {
  return mount(RulesGroup, {
    props,
    global: {
      stubs: {
        SettingsRow: {
          props: ['label', 'description'],
          template:
            '<div><span>{{ label }}</span><small v-if="description">{{ description }}</small><slot /></div>',
        },
        'ui-select': selectStub,
        'ui-switch': switchStub,
        'ui-button': buttonStub,
        'v-remixicon': true,
      },
    },
  });
}

const ORG_POLICY = {
  policy: {
    'branding.organizationName': 'Acme',
    'collaboration.allowPublicLinks': true,
    'security.allowExport': false,
    'security.requireSso': false,
  },
  locked: {
    'collaboration.allowPublicLinks': true,
    'security.requireSso': true,
  },
  revision: 3,
  updatedAt: null,
};

describe('RulesGroup', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    storeMock.policyState.effective = {};
    storeMock.fetchScopePolicy.mockResolvedValue(structuredClone(ORG_POLICY));
    storeMock.saveScopePolicy.mockImplementation(async (scope, _id, payload) => ({
      policy: payload.policy,
      locked: payload.locked,
      revision: payload.revision + 1,
      updatedAt: null,
      scope,
    }));
  });

  it('maps organisation policy locks to the three states and saves one payload', async () => {
    const wrapper = mountRules({
      mode: 'organization',
      orgId: 'o1',
      workspaceCount: 4,
    });
    await flushPromises();

    expect(storeMock.fetchScopePolicy).toHaveBeenCalledWith('organization', 'o1', {
      baseUrl: 'https://api.test',
      accountId: 'a1',
    });
    expect(wrapper.vm.states['collaboration.allowPublicLinks']).toBe('enabled_for_everyone');
    expect(wrapper.vm.states['security.allowExport']).toBe('workspace_managed');
    expect(wrapper.vm.states['security.requireSso']).toBe('disabled_for_everyone');
    expect(wrapper.vm.states['collaboration.membersCanInvite']).toBe('workspace_managed');
    expect(wrapper.text()).toContain('Applies to all 4 workspaces');

    await wrapper
      .find('[data-testid="org-rule-collaboration.allowPublicLinks"]')
      .setValue('workspace_managed');
    await wrapper
      .find('[data-testid="org-rule-collaboration.membersCanInvite"]')
      .setValue('enabled_for_everyone');
    expect(wrapper.text()).toContain('Unsaved changes');

    await wrapper.find('[data-testid="rules-save"]').trigger('click');
    await flushPromises();

    expect(storeMock.saveScopePolicy).toHaveBeenCalledWith(
      'organization',
      'o1',
      expect.objectContaining({
        revision: 3,
        baseUrl: 'https://api.test',
        accountId: 'a1',
        orgId: 'o1',
        workspaceId: 'w1',
        policy: expect.objectContaining({
          'branding.organizationName': 'Acme',
          'security.requireSso': false,
          'collaboration.membersCanInvite': true,
        }),
        locked: expect.objectContaining({
          'security.requireSso': true,
          'collaboration.membersCanInvite': true,
        }),
      }),
    );
    const payload = storeMock.saveScopePolicy.mock.calls[0][2];
    expect(payload.policy).not.toHaveProperty('collaboration.allowPublicLinks');
    expect(payload.locked).not.toHaveProperty('collaboration.allowPublicLinks');
    expect(payload.policy).not.toHaveProperty('security.allowExport');
    expect(wrapper.find('[data-testid="rules-saved"]').exists()).toBe(true);
  });

  it('shows a conflict and reloads the latest organisation policy', async () => {
    storeMock.saveScopePolicy.mockRejectedValueOnce({
      status: 409,
      body: { error: 'revision_conflict' },
    });
    const wrapper = mountRules({ mode: 'organization', orgId: 'o1', workspaceCount: 2 });
    await flushPromises();
    await wrapper
      .find('[data-testid="org-rule-security.requireSso"]')
      .setValue('enabled_for_everyone');
    await wrapper.find('[data-testid="rules-save"]').trigger('click');
    await flushPromises();

    expect(wrapper.find('[data-testid="rules-conflict"]').text()).toContain('changed');
    storeMock.fetchScopePolicy.mockResolvedValueOnce({
      ...ORG_POLICY,
      revision: 4,
      policy: { ...ORG_POLICY.policy, 'security.allowExport': true },
      locked: { ...ORG_POLICY.locked, 'security.allowExport': true },
    });
    await wrapper.find('[data-testid="rules-reload"]').trigger('click');
    await flushPromises();
    expect(storeMock.fetchScopePolicy).toHaveBeenCalledTimes(2);
    expect(wrapper.vm.states['security.allowExport']).toBe('enabled_for_everyone');
    expect(wrapper.find('[data-testid="rules-conflict"]').exists()).toBe(false);
  });

  it('renders workspace switches, disables org-locked/non-owner rules and writes only unlocked keys', async () => {
    storeMock.policyState.effective = {
      'collaboration.allowPublicLinks': {
        value: false,
        locked: true,
        source: 'organization',
      },
    };
    storeMock.fetchScopePolicy.mockResolvedValue({
      policy: { 'collaboration.allowPublicLinks': true },
      locked: {},
      revision: 2,
      updatedAt: null,
    });
    const wrapper = mountRules({
      mode: 'workspace',
      workspaceId: 'w1',
      orgId: 'o1',
      orgName: 'Acme',
      canEdit: true,
    });
    await flushPromises();

    const managed = wrapper.find('[data-testid="rule-switch-collaboration.allowPublicLinks"]');
    expect(managed.attributes('disabled')).toBeDefined();
    expect(managed.attributes('aria-checked')).toBe('false');
    expect(wrapper.find('[data-testid="rule-managed-collaboration.allowPublicLinks"]').text()).toContain(
      'Managed by Acme',
    );

    const exportSwitch = wrapper.find('[data-testid="rule-switch-security.allowExport"]');
    expect(exportSwitch.attributes('disabled')).toBeUndefined();
    await exportSwitch.trigger('click');
    await flushPromises();

    expect(storeMock.saveScopePolicy).toHaveBeenCalledWith(
      'workspace',
      'w1',
      expect.objectContaining({
        revision: 2,
        workspaceId: 'w1',
        orgId: 'o1',
        policy: expect.objectContaining({ 'security.allowExport': false }),
      }),
    );
    const payload = storeMock.saveScopePolicy.mock.calls[0][2];
    expect(payload.policy).not.toHaveProperty('collaboration.allowPublicLinks');
    expect(wrapper.find('[data-testid="rules-saved"]').exists()).toBe(true);
  });

  it('disables all workspace switches for non-owners', async () => {
    const wrapper = mountRules({
      mode: 'workspace',
      workspaceId: 'w1',
      canEdit: false,
    });
    await flushPromises();
    const switches = wrapper.findAll('button[role="switch"]');
    expect(switches.length).toBeGreaterThan(0);
    expect(switches.every((entry) => entry.attributes('disabled') !== undefined)).toBe(true);
  });
});
