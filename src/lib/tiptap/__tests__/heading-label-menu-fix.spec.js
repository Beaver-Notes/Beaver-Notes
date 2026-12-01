import { describe, it, expect, vi, beforeEach } from 'vitest';
import { mount } from '@vue/test-utils';
import { createPinia, setActivePinia } from 'pinia';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import SuggestionComponent from '../exts/suggestion/SuggestionComponent.vue';
import { Editor } from '@tiptap/core';
import Document from '@tiptap/extension-document';
import Paragraph from '@tiptap/extension-paragraph';
import Text from '@tiptap/extension-text';

// Floating UI's async autoUpdate outlives a test editor's teardown in
// happy-dom; keep positioning synchronous so no rejection escapes the test.
vi.mock('@floating-ui/dom', async (importOriginal) => ({
  ...(await importOriginal()),
  computePosition: () => Promise.resolve({ x: 0, y: 0 }),
  autoUpdate: () => () => {},
}));

function source(relative) {
  return readFileSync(resolve(process.cwd(), relative), 'utf8');
}

beforeEach(() => setActivePinia(createPinia()));

function typeText(editor, text) {
  for (const ch of text) {
    const { from, to } = editor.state.selection;
    const handled = editor.view.someProp('handleTextInput', (f) =>
      f(editor.view, from, to, ch)
    );
    if (!handled) editor.view.dispatch(editor.state.tr.insertText(ch, from, to));
  }
}

function press(editor, key) {
  const event = new KeyboardEvent('keydown', {
    key,
    bubbles: true,
    cancelable: true,
  });
  return editor.view.someProp('handleKeyDown', (f) => f(editor.view, event));
}

function mountMenu(overrides = {}) {
  const onSelect = vi.fn();
  const onAdd = vi.fn();
  const command = vi.fn();
  const wrapper = mount(SuggestionComponent, {
    props: {
      items: ['alpha', 'beta'],
      query: 'al',
      showAdd: true,
      onSelect,
      onAdd,
      command,
      editor: {},
      range: { from: 1, to: 3 },
      ...overrides,
    },
    global: {
      stubs: {
        'ui-card': true,
        'ui-list': true,
        'ui-list-item': true,
        'v-remixicon': true,
      },
    },
  });
  return { wrapper, onSelect, onAdd, command };
}

describe('label suggestion menu keyboard navigation', () => {
  it('Enter inserts the item selected with ArrowDown, including the add row', async () => {
    const { wrapper, onSelect, onAdd } = mountMenu();

    await wrapper.vm.onKeyDown({ event: { key: 'ArrowDown' } });
    await wrapper.vm.onKeyDown({ event: { key: 'Enter' } });
    expect(onSelect).toHaveBeenCalledTimes(1);
    expect(onSelect.mock.calls[0][0].item).toBe('beta');

    onSelect.mockClear();
    await wrapper.vm.onKeyDown({ event: { key: 'ArrowDown' } });
    await wrapper.vm.onKeyDown({ event: { key: 'Enter' } });
    expect(onSelect).not.toHaveBeenCalled();
    expect(onAdd).toHaveBeenCalledWith(
      'al',
      expect.any(Function),
      {},
      { from: 1, to: 3 }
    );
  });

  it('ArrowUp from the add row selects the last real item', async () => {
    const { wrapper, onSelect } = mountMenu();
    await wrapper.vm.onKeyDown({ event: { key: 'ArrowDown' } });
    await wrapper.vm.onKeyDown({ event: { key: 'ArrowDown' } });
    await wrapper.vm.onKeyDown({ event: { key: 'ArrowUp' } });
    await wrapper.vm.onKeyDown({ event: { key: 'Enter' } });
    expect(onSelect.mock.calls[0][0].item).toBe('beta');
  });

  it('accepts a label via Enter through the real suggestion plugin', async () => {
    const labelStore = {
      data: ['alpha', 'beta'],
      colors: {},
      getColor: () => null,
      add: vi.fn(async (name) => name),
    };
    vi.doMock('@/store/label', () => ({ useLabelStore: () => labelStore }));
    vi.resetModules();
    const LabelSuggestion = (await import('../exts/label-suggestion.js'))
      .default;
    const editor = new Editor({
      extensions: [Document, Paragraph, Text, LabelSuggestion],
      element: document.createElement('div'),
    });
    editor.commands.focus('start');
    typeText(editor, '#al');
    await new Promise((r) => setTimeout(r, 0));
    expect(press(editor, 'Enter')).toBe(true);
    expect(editor.getJSON().content[0].content[0]).toEqual({
      type: 'noteLabel',
      attrs: { id: 'alpha', label: null },
    });
    editor.destroy();
    vi.doUnmock('@/store/label');
  });
});

describe('hash heading input rule', () => {
  it('does not let the label suggestion claim a leading hash', () => {
    const config = source('src/lib/tiptap/exts/label-suggestion.js');
    expect(config).toContain('startOfLine: true');
    expect(config).toContain('allowedPrefixes: null');
  });

  it('turns "# " into a heading even when the label suggestion is registered', async () => {
    const labelStore = {
      data: ['alpha'],
      colors: {},
      getColor: () => null,
      add: vi.fn(async (name) => name),
    };
    vi.doMock('@/store/label', () => ({ useLabelStore: () => labelStore }));
    vi.resetModules();
    const heading = (await import('../exts/headings.js')).default;
    const LabelSuggestion = (await import('../exts/label-suggestion.js'))
      .default;
    const editor = new Editor({
      extensions: [Document, Paragraph, Text, heading, LabelSuggestion],
      element: document.createElement('div'),
    });
    editor.commands.focus('start');
    typeText(editor, '# ');
    expect(editor.getJSON().content[0].type).toBe('heading');
    editor.destroy();
    vi.doUnmock('@/store/label');
  });
});

describe('heading created by the command palette', () => {
  it('registers one configured heading extension in the note editor', () => {
    const editorSource = source('src/components/note/NoteEditor.vue');
    expect(editorSource).toContain('CollapseHeading.configure');
  });

  it('keeps the NodeView DOM in sync when the heading level changes', async () => {
    const CollapseHeading = (await import('../exts/collapse-heading/index.js'))
      .default;
    const editor = new Editor({
      extensions: [Document, Paragraph, Text, CollapseHeading],
      element: document.createElement('div'),
    });
    editor.commands.setContent({
      type: 'doc',
      content: [
        {
          type: 'heading',
          attrs: { level: 1 },
          content: [{ type: 'text', text: 'Title' }],
        },
      ],
    });
    expect(editor.view.dom.querySelector('h1')?.tagName).toBe('H1');
    editor.commands.updateAttributes('heading', { level: 2 });
    expect(editor.getJSON().content[0].attrs.level).toBe(2);
    expect(editor.view.dom.querySelector('h2')?.tagName).toBe('H2');
    editor.destroy();
  });

  it('creates a heading that accepts typing and deletes cleanly', async () => {
    const CollapseHeading = (await import('../exts/collapse-heading/index.js'))
      .default;
    const { runCommand } = await import('../exts/commands/index.js');
    const editor = new Editor({
      extensions: [Document, Paragraph, Text, CollapseHeading],
      element: document.createElement('div'),
    });
    runCommand({
      editor,
      range: { from: 1, to: 1 },
      props: { action: (ch) => ch.toggleHeading({ level: 1 }) },
    });
    expect(editor.getJSON().content[0].type).toBe('heading');
    // The ending space is the app's placeholder so an empty heading has a
    // caret position; typed text is inserted before it.
    editor.commands.focus('end');
    typeText(editor, 'X');
    expect(editor.state.selection.empty).toBe(true);
    expect(press(editor, 'Backspace')).toBe(true);
    expect(editor.state.selection.from).toBe(2);
    editor.destroy();
  });
});
