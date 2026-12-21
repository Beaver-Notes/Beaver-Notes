import { describe, expect, it } from 'vitest';
import { mount, flushPromises } from '@vue/test-utils';
import ActivityGroup from '../ActivityGroup.vue';

const selectStub = {
  props: ['modelValue', 'disabled'],
  emits: ['update:modelValue'],
  template:
    '<select :value="modelValue" :disabled="disabled" @change="$emit(\'update:modelValue\', $event.target.value)"><slot /></select>',
};
const buttonStub = {
  props: ['disabled'],
  emits: ['click'],
  template:
    '<button type="button" :disabled="disabled" @click="$emit(\'click\')"><slot /></button>',
};

function mountActivity(props = {}) {
  return mount(ActivityGroup, {
    props: {
      logs: [],
      loaded: true,
      ...props,
    },
    global: {
      stubs: {
        SettingsGroup: {
          props: ['title', 'badge'],
          template: '<section><h2>{{ title }}</h2><slot /></section>',
        },
        'ui-select': selectStub,
        'ui-button': buttonStub,
        'v-remixicon': true,
      },
    },
  });
}

const now = Date.now();
const LOGS = [
  {
    id: 'l1',
    workspaceId: 'w1',
    action: 'member_role_changed',
    actorUsername: 'maya',
    createdAt: new Date(now - 60_000).toISOString(),
    metadata: { targetUsername: 'grace', previousRole: 'viewer', role: 'editor' },
  },
  {
    id: 'l2',
    workspaceId: 'w2',
    action: 'member_added',
    actorUsername: 'ada',
    createdAt: new Date(now - 12 * 86400_000).toISOString(),
    metadata: { targetUsername: 'linus', role: 'viewer' },
  },
  {
    id: 'l3',
    workspaceId: 'w1',
    action: 'yjs_push_batch',
    actorUsername: 'maya',
    createdAt: new Date(now).toISOString(),
    metadata: {},
  },
];

describe('ActivityGroup', () => {
  it('filters by type and date, never shows sync events, and expands before→after details', async () => {
    const wrapper = mountActivity({
      logs: LOGS,
      scope: 'workspace',
    });
    await flushPromises();

    expect(wrapper.text()).not.toContain('synced note changes');
    const items = wrapper.findAll('[data-testid="activity-item"]');
    expect(items).toHaveLength(2);
    expect(wrapper.find('[data-testid="activity-details"]').text()).toContain(
      'Role: Viewer → Editor',
    );

    await wrapper.find('[data-testid="activity-type-filter"]').setValue('members');
    expect(wrapper.findAll('[data-testid="activity-item"]')).toHaveLength(2);

    await wrapper.find('[data-testid="activity-date-filter"]').setValue('7');
    const recent = wrapper.findAll('[data-testid="activity-item"]');
    expect(recent).toHaveLength(1);
    expect(recent[0].text()).toContain('Maya');
  });

  it('filters organisation activity by workspace and exports CSV for allowed roles', async () => {
    const wrapper = mountActivity({
      logs: LOGS,
      scope: 'organization',
      canExport: true,
      workspaces: [
        { id: 'w1', label: 'Design' },
        { id: 'w2', label: 'Client Projects' },
      ],
    });
    await flushPromises();

    await wrapper.find('[data-testid="activity-workspace-filter"]').setValue('w2');
    const items = wrapper.findAll('[data-testid="activity-item"]');
    expect(items).toHaveLength(1);
    expect(items[0].text()).toContain('Ada');

    await wrapper.find('[data-testid="activity-export-csv"]').trigger('click');
    const emitted = wrapper.emitted('export');
    expect(emitted).toHaveLength(1);
    expect(emitted[0][0]).toContain('Time,Actor,Action');
    expect(emitted[0][0]).toContain('Ada');
    expect(emitted[0][0]).not.toContain('synced note changes');
  });

  it('hides CSV export when not allowed and renders idle/loading/error states', async () => {
    const denied = mountActivity({
      logs: LOGS,
      scope: 'organization',
      canExport: false,
    });
    await flushPromises();
    expect(denied.find('[data-testid="activity-export-csv"]').exists()).toBe(false);

    const loading = mountActivity({ logs: [], loaded: false, loading: true });
    expect(loading.find('[data-testid="activity-loading"]').exists()).toBe(true);

    const idle = mountActivity({ logs: [], loaded: false, loading: false });
    expect(idle.find('[data-testid="activity-idle"]').exists()).toBe(true);

    const error = mountActivity({ logs: [], loaded: false, error: 'Network down' });
    expect(error.find('[data-testid="activity-error"]').text()).toContain('Network down');

    const empty = mountActivity({ logs: [], loaded: true });
    expect(empty.find('[data-testid="activity-empty"]').exists()).toBe(true);
  });

  it('ignores encrypted server workspace names and resolves labels from the workspace list in rows and CSV', async () => {
    const ciphertext = 'cd'.repeat(32);
    const wrapper = mountActivity({
      logs: [
        {
          id: 'c1',
          event: 'member.role_changed',
          action: 'member_role_changed',
          workspaceId: 'w1',
          workspaceName: ciphertext,
          actorUsername: 'maya',
          targetUsername: 'grace',
          previousRole: 'viewer',
          role: 'editor',
          createdAt: new Date().toISOString(),
        },
      ],
      scope: 'organization',
      canExport: true,
      workspaces: [{ id: 'w1', label: 'Design' }],
    });
    await flushPromises();

    expect(wrapper.text()).toContain('Maya');
    expect(wrapper.text()).toContain('changed role of Grace to Editor');
    expect(wrapper.text()).not.toContain(ciphertext);
    expect(wrapper.find('[data-testid="activity-details"]').text()).toContain('Workspace: Design');
    await wrapper.find('[data-testid="activity-export-csv"]').trigger('click');
    const csv = wrapper.emitted('export')[0][0];
    expect(csv).toContain('Design');
    expect(csv).not.toContain(ciphertext);
  });
});
