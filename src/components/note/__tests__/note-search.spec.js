import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { mount } from '@vue/test-utils';
import { nextTick } from 'vue';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';

const { centerPosInView } = vi.hoisted(() => ({
  centerPosInView: vi.fn(() => true),
}));
const { foldState } = vi.hoisted(() => ({
  foldState: { isFoldable: false, orientation: 'none' },
}));
const { mousetrap } = vi.hoisted(() => ({
  mousetrap: { bind: vi.fn(), unbind: vi.fn() },
}));

vi.mock('@/utils/helpers', () => ({ debounce: (fn) => fn }));
vi.mock('@/utils/ui/scroll', () => ({ centerPosInView }));
vi.mock('@/lib/foldable', () => ({ foldState }));
vi.mock('@/lib/tauri-bridge', () => ({
  backend: { isMobileRuntime: () => false },
}));
vi.mock('@/lib/mousetrap', () => ({ default: mousetrap }));
vi.mock('@/composable/useSidebarAwareOverlay', async () => {
  const { ref } = await import('vue');
  return { useSidebarAwareOverlay: () => ({ boundsStyle: ref({}) }) };
});
vi.mock('@/composable/useTranslations', async () => {
  const { ref } = await import('vue');
  return {
    useTranslations: () => ({
      translations: ref({
        search: {
          useRegex: 'Regex',
          clear: 'Clear',
          searchPlaceholder: 'Search',
          replacePlaceholder: 'Replace',
          replace: 'Replace',
          replaceAll: 'Replace All',
        },
        searchReplace: {},
      }),
    }),
  };
});

import NoteSearch from '@/components/note/NoteSearch.vue';
import { useUiState } from '@/composable/useUiState';

function makeEditor({ text = '', results = [{ from: 4, to: 8 }, { from: 12, to: 16 }] } = {}) {
  const storage = { searchAndReplace: { results, resultIndex: 0 } };
  const move = (delta) => {
    if (!results.length) return false;
    const next = storage.searchAndReplace.resultIndex + delta;
    storage.searchAndReplace.resultIndex = (next + results.length) % results.length;
    return true;
  };
  return {
    state: {
      selection: { from: 0, to: 0 },
      doc: { textBetween: () => text },
    },
    storage,
    commands: {
      setSearchTerm: vi.fn(),
      setCaseSensitive: vi.fn(),
      setReplaceTerm: vi.fn(),
      resetIndex: vi.fn(),
      nextSearchResult: vi.fn(() => move(1)),
      previousSearchResult: vi.fn(() => move(-1)),
      setTextSelection: vi.fn(),
      scrollIntoView: vi.fn(),
    },
    isDestroyed: false,
  };
}

function mountSearch(editor) {
  return mount(NoteSearch, {
    props: { editor },
    global: {
      directives: { 'keep-focus': {}, tooltip: {} },
      stubs: {
        'v-remixicon': {
          props: ['name'],
          template: '<span :data-icon="name" />',
        },
        'ui-card': {
          template: '<div><slot /></div>',
        },
        'ui-button': {
          props: ['disabled'],
          template: '<button :disabled="disabled"><slot /></button>',
        },
        'ui-input': {
          props: ['modelValue'],
          template: `<span><input :value="modelValue" @input="$emit('update:modelValue', $event.target.value)" @keyup="$emit('keyup', $event)" /><slot name="append" /></span>`,
        },
      },
    },
  });
}

function rowButton(wrapper, index) {
  return wrapper.find('.search-row').findAll('button')[index];
}

describe('NoteSearch', () => {
  beforeEach(() => {
    vi.stubGlobal('requestAnimationFrame', (cb) => {
      cb();
      return 1;
    });
    centerPosInView.mockClear();
    centerPosInView.mockReturnValue(true);
    mousetrap.bind.mockClear();
    mousetrap.unbind.mockClear();
    foldState.isFoldable = false;
    foldState.orientation = 'none';
    useUiState().searchOpen = false;
  });

  afterEach(() => {
    vi.unstubAllGlobals();
    useUiState().searchOpen = false;
  });

  it('scrolls to the numeric result position when the down arrow is clicked', async () => {
    const editor = makeEditor();
    const wrapper = mountSearch(editor);
    wrapper.vm.state.query = 'Rome';
    wrapper.vm.startSearch();
    await nextTick();

    await rowButton(wrapper, 4).trigger('click');
    await nextTick();

    expect(centerPosInView).toHaveBeenCalledWith(editor, 12);
    expect(editor.commands.scrollIntoView).not.toHaveBeenCalled();
  });

  it('disables navigation arrows when there are no results', async () => {
    const editor = makeEditor({ results: [] });
    const wrapper = mountSearch(editor);
    wrapper.vm.state.query = 'Rome';
    await nextTick();

    expect(rowButton(wrapper, 3).attributes('disabled')).toBeDefined();
    expect(rowButton(wrapper, 4).attributes('disabled')).toBeDefined();
    expect(wrapper.text()).toContain('0/0');
  });

  it('starts searching when a selection seeds the query on mount', async () => {
    const editor = makeEditor({ text: 'Rome' });
    const wrapper = mountSearch(editor);
    await nextTick();

    expect(wrapper.vm.state.query).toBe('Rome');
    expect(editor.commands.setSearchTerm).toHaveBeenCalledWith('Rome');
  });

  it('marks the shared UI state while the overlay is open and still moves the selection', async () => {
    const editor = makeEditor({ text: 'Rome' });
    const wrapper = mountSearch(editor);
    await nextTick();

    expect(useUiState().searchOpen).toBe(true);
    expect(editor.commands.setTextSelection).toHaveBeenCalledWith({ from: 4, to: 8 });

    wrapper.unmount();
    expect(useUiState().searchOpen).toBe(false);
  });

  it('updates the result counter after navigating', async () => {
    const editor = makeEditor();
    const wrapper = mountSearch(editor);
    wrapper.vm.state.query = 'Rome';
    wrapper.vm.startSearch();
    await nextTick();
    expect(wrapper.text()).toContain('1/2');

    await rowButton(wrapper, 4).trigger('click');
    await nextTick();

    expect(wrapper.text()).toContain('2/2');
  });

  it('uses the same wrapping layout on folded and unfolded foldables', () => {
    foldState.isFoldable = true;
    foldState.orientation = 'none';
    expect(mountSearch(makeEditor()).find('.search-row').exists()).toBe(true);

    foldState.orientation = 'vertical';
    const wrapper = mountSearch(makeEditor());
    expect(wrapper.classes()).not.toContain('runtime-compact');
    expect(wrapper.find('.search-row').exists()).toBe(true);
  });

  it('navigates with the up and down keyboard arrows', async () => {
    const editor = makeEditor();
    const wrapper = mountSearch(editor);
    wrapper.vm.state.query = 'Rome';
    wrapper.vm.startSearch();
    await nextTick();

    const handler = mousetrap.bind.mock.calls[0][1];
    handler({ preventDefault: vi.fn() }, 'down');
    await nextTick();
    expect(centerPosInView).toHaveBeenCalledWith(editor, 12);

    handler({ preventDefault: vi.fn() }, 'up');
    await nextTick();
    expect(centerPosInView).toHaveBeenLastCalledWith(editor, 4);
  });

  it('uses ui components for the search surface', () => {
    const wrapper = mountSearch(makeEditor());
    const source = readFileSync(
      resolve(process.cwd(), 'src/components/note/NoteSearch.vue'),
      'utf8',
    );
    expect(wrapper.find('.search-row').exists()).toBe(true);
    expect(source).toContain('flex flex-wrap items-center gap-1');
    expect(source).toContain('<ui-card');
    expect(source).toContain('<ui-input');
    expect(source).toContain('<ui-button');
    expect(source).toContain('radius="lg"');
    expect(source).toContain('!h-8 !w-8 !rounded-lg !p-0');
    expect(source).not.toContain('<button');
    expect(source).not.toContain('<input');
    expect(source).not.toContain('@container note-search');
    expect(source).not.toContain('padding-inline-end');
  });

  it('labels icon-only controls', () => {
    const wrapper = mountSearch(makeEditor());
    expect(rowButton(wrapper, 0).attributes('aria-label')).toBe('Match case');
    expect(rowButton(wrapper, 1).attributes('aria-label')).toBe('Regex');
    expect(rowButton(wrapper, 2).attributes('aria-label')).toBe('Previous result');
  });
});
