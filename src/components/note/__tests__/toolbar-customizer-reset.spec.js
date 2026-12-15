import { describe, it, expect, vi, beforeEach } from 'vitest';
import { mount } from '@vue/test-utils';

const state = vi.hoisted(() => ({
  resetCalls: 0,
  toggleCalls: [],
  items: [],
}));

vi.mock('@/composable/useToolbarConfig', async () => {
  const { ref, computed } = await import('vue');
  const config = ref(state.items);
  return {
    useToolbarConfig: () => ({
      config,
      allItems: computed(() => config.value.map((c) => ({ ...c }))),
      visibleItems: computed(() => config.value.filter((c) => c.visible)),
      visibleCount: computed(() => config.value.filter((c) => c.visible).length),
      totalCount: computed(() => config.value.length),
      toggleItem: (id) => {
        state.toggleCalls.push(id);
        const item = config.value.find((c) => c.id === id);
        if (item) item.visible = !item.visible;
      },
      reorder: vi.fn(),
      reset: () => {
        state.resetCalls += 1;
        config.value = state.items.map(() => ({ ...state.defaults[0] }));
      },
    }),
  };
});

vi.mock('@/composable/useTranslations', async () => {
  const { ref } = await import('vue');
  return {
    useTranslations: () => ({
      translations: ref({
        toolbarCustomizer: { title: 'Customize toolbar', reset: 'Reset', done: 'Done', visible: 'visible' },
      }),
    }),
  };
});

vi.mock('@/lib/native/haptics', () => ({
  triggerInteractionHaptic: vi.fn(),
}));

import ToolbarCustomizer from '../ToolbarCustomizer.vue';

function mountCustomizer() {
  return mount(ToolbarCustomizer, {
    props: { modelValue: true },
    global: {
      stubs: {
        'ui-modal': { template: '<div><slot name="header" /><slot /></div>' },
        // A plain button: the native click reaches the parent's listener once
        // through attribute fallthrough, and re-emitting it would call it twice.
        'ui-button': { template: '<button type="button"><slot /></button>' },
        'v-remixicon': true,
      },
    },
  });
}

describe('toolbar customiser', () => {
  beforeEach(() => {
    state.resetCalls = 0;
    state.toggleCalls = [];
    state.defaults = [{ id: 'bold', visible: true }];
    state.items = [
      { id: 'bold', visible: true, meta: { label: 'Bold' } },
      { id: 'italic', visible: false, meta: { label: 'Italic' } },
    ];
  });

  it('offers a Reset control and calls the config reset', async () => {
    const wrapper = mountCustomizer();
    const button = wrapper.findAll('button').find((b) => b.text() === 'Reset');
    expect(button).toBeTruthy();

    await button.trigger('click');
    expect(state.resetCalls).toBe(1);
  });
});
