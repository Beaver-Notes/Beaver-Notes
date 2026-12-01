import { describe, it, expect, vi, beforeEach } from 'vitest';
import { mount } from '@vue/test-utils';

const { labelState, setColor } = vi.hoisted(() => ({
  labelState: { data: ['work'], colors: {} },
  setColor: vi.fn(),
}));

vi.mock('@/store/label', () => ({
  useLabelStore: () => ({
    data: labelState.data,
    colors: labelState.colors,
    getColor: (name) => labelState.colors[name] ?? null,
    setColor,
    rename: vi.fn(),
    delete: vi.fn(),
  }),
}));

vi.mock('@/store/note', () => ({
  useNoteStore: () => ({ notes: [] }),
}));

vi.mock('@/lib/dialog', () => ({
  useDialog: () => ({ confirm: vi.fn() }),
}));

vi.mock('@/composable/useTranslations', async () => {
  const { ref } = await import('vue');
  return { useTranslations: () => ({ translations: ref({}) }) };
});

import Labels from '@/pages/settings/Labels.vue';

function mountLabels() {
  return mount(Labels, {
    global: {
      stubs: {
        'settings-group': {
          template: '<div><slot name="description" /><slot /></div>',
        },
        'ui-input': { template: '<input />' },
        'ui-select': { template: '<select><slot /></select>' },
        'v-remixicon': { template: '<span />' },
      },
    },
  });
}

function circleFor(wrapper) {
  return wrapper.find('button[aria-label="Change color for work"]');
}

async function openPopover(wrapper) {
  await circleFor(wrapper).trigger('click');
}

describe('labels settings color picker', () => {
  beforeEach(() => {
    setColor.mockClear();
    labelState.colors = {};
  });

  it('centers the color circle in a flex wrapper instead of leaving it on the text baseline', () => {
    // happy-dom has no layout engine, so assert the rendered wrapper's flex
    // alignment classes: without them the inline-block button sits on the
    // line-box baseline and appears above the vertically centered label text.
    const wrapper = mountLabels();
    const wrapperClasses = circleFor(wrapper).element.parentElement.classList;

    expect(wrapperClasses.contains('flex')).toBe(true);
    expect(wrapperClasses.contains('items-center')).toBe(true);
  });

  it('keeps the popover open while the custom color input previews colors', async () => {
    const wrapper = mountLabels();
    await openPopover(wrapper);
    expect(wrapper.find('input[type="color"]').exists()).toBe(true);

    await wrapper.find('input[type="color"]').setValue('#ff0088');

    // Preview events must update the color but must not close the picker.
    expect(setColor).toHaveBeenCalledWith('work', '#ff0088');
    expect(wrapper.find('input[type="color"]').exists()).toBe(true);
  });

  it('still closes the popover after choosing a palette color', async () => {
    const wrapper = mountLabels();
    await openPopover(wrapper);
    expect(wrapper.find('button[aria-label="Red"]').exists()).toBe(true);

    await wrapper.find('button[aria-label="Red"]').trigger('click');

    expect(setColor).toHaveBeenCalledWith('work', '#ef4444');
    expect(wrapper.find('input[type="color"]').exists()).toBe(false);
  });
});
