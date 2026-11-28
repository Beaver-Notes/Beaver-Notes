import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { shallowMount } from '@vue/test-utils';
import { useUiState } from '@/composable/useUiState';
import NoteBubbleMenu from '@/components/note/NoteBubbleMenu.vue';

// A plain text selection is exactly what search produces via setTextSelection:
// classifySelection() returns 'editor' for it, which normally shows the menu.
const editorWithTextSelection = () => ({
  state: {
    selection: { from: 4, to: 8, empty: false },
    doc: {
      nodesBetween(_from, _to, visit) {
        visit({ type: { name: 'text' } });
      },
    },
  },
});

function mountMenu() {
  return shallowMount(NoteBubbleMenu, {
    props: { editor: editorWithTextSelection(), note: {}, id: '' },
  });
}

describe('NoteBubbleMenu vs. search overlay', () => {
  beforeEach(() => {
    useUiState().searchOpen = false;
  });

  afterEach(() => {
    useUiState().searchOpen = false;
  });

  it('does not show or choose an editor menu while search is open', () => {
    useUiState().searchOpen = true;
    const wrapper = mountMenu();
    const { state } = wrapper.props('editor');

    expect(wrapper.vm.shouldShowMenuFn({ state })).toBe(false);
    expect(wrapper.vm.currentMenuComponent).toBe(null);
  });

  it('still shows the editor menu once search is closed', () => {
    const wrapper = mountMenu();
    const { state } = wrapper.props('editor');

    expect(wrapper.vm.shouldShowMenuFn({ state })).toBe(true);
    expect(wrapper.vm.currentMenuComponent).toBe('note-bubble-menu-editor');
  });
});
