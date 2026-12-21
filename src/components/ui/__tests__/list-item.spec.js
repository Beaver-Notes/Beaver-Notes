import { describe, expect, it } from 'vitest';
import { mount } from '@vue/test-utils';
import ListItem from '../ListItem.vue';

describe('ListItem', () => {
  it('renders a real disabled button without listitem role', () => {
    const wrapper = mount(ListItem, {
      props: { tag: 'button', disabled: true },
      slots: { default: 'Export' },
    });
    expect(wrapper.element.tagName).toBe('BUTTON');
    expect(wrapper.element.disabled).toBe(true);
    expect(wrapper.attributes('role')).toBeUndefined();
    expect(wrapper.classes()).toContain('opacity-50');
  });

  it('keeps listitem role for non-button rows', () => {
    const wrapper = mount(ListItem, { slots: { default: 'Row' } });
    expect(wrapper.element.tagName).toBe('DIV');
    expect(wrapper.attributes('role')).toBe('listitem');
    expect(wrapper.attributes('disabled')).toBeUndefined();
  });
});
