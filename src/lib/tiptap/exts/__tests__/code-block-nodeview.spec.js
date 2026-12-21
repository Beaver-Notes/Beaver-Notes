import { describe, expect, it, beforeEach, afterEach, vi } from 'vitest';
import { Editor } from '@tiptap/core';
import Document from '@tiptap/extension-document';
import Paragraph from '@tiptap/extension-paragraph';
import Text from '@tiptap/extension-text';
import CodeBlock from '../code-block/index.js';
import { TextDirection } from '../text-direction/index.js';

// happy-dom never fires IntersectionObserver callbacks, so the lazy chrome
// would not mount here; the node view mounts it eagerly when the API is
// missing, the path a browser without it takes.
beforeEach(() => {
  vi.stubGlobal('IntersectionObserver', undefined);
});

afterEach(() => {
  vi.unstubAllGlobals();
});

function makeEditor(text = '') {
  return new Editor({
    extensions: [Document, Paragraph, Text, CodeBlock],
    content: {
      type: 'doc',
      content: [
        {
          type: 'codeBlock',
          ...(text ? { content: [{ type: 'text', text }] } : {}),
        },
      ],
    },
  });
}

// The layout a note actually has: the block sits between paragraphs, which is
// what the editor's trailing paragraph gives it in the app.
function makeSurroundedEditor(text = '') {
  return new Editor({
    extensions: [Document, Paragraph, Text, CodeBlock],
    content: {
      type: 'doc',
      content: [
        { type: 'paragraph', content: [{ type: 'text', text: 'before' }] },
        {
          type: 'codeBlock',
          ...(text ? { content: [{ type: 'text', text }] } : {}),
        },
        { type: 'paragraph' },
      ],
    },
  });
}

// Text typed into the block the way a browser does it: a transaction, because
// insertContent() parses the string and would fold the newlines away.
function type(editor, text, at) {
  editor.view.dispatch(editor.state.tr.insertText(text, at ?? 1));
}

function makeDirectionEditor(dir) {
  return new Editor({
    extensions: [
      Document,
      Paragraph,
      Text,
      CodeBlock,
      TextDirection.configure({ types: ['codeBlock'] }),
    ],
    content: {
      type: 'doc',
      content: [
        {
          type: 'codeBlock',
          ...(dir ? { attrs: { dir } } : {}),
          content: [{ type: 'text', text: 'const x = 1' }],
        },
      ],
    },
  });
}

const blockDir = (editor) =>
  editor.view.dom.querySelector('pre.codeblock-pre')?.getAttribute('dir');

const gutterNumbers = (editor) =>
  [...editor.view.dom.querySelectorAll('.codeblock-gutter > span')].map(
    (el) => el.textContent
  );

const languageSelect = (editor) => editor.view.dom.querySelector('select');

const tokenSpans = (editor) => [
  ...editor.view.dom.querySelectorAll('code [class*="shj-syn-"]'),
];

function chooseLanguage(editor, language) {
  const select = languageSelect(editor);
  select.value = language;
  select.dispatchEvent(new Event('change'));
}

// A real keydown through ProseMirror's view handler, as a browser sends it.
function press(editor, key) {
  editor.view.dom.dispatchEvent(
    new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true })
  );
}

const chromeLeft = (editor) => ({
  wrappers: editor.view.dom.querySelectorAll('.codeblock-lazy').length,
  gutters: editor.view.dom.querySelectorAll('.codeblock-gutter').length,
  pickers: editor.view.dom.querySelectorAll('select').length,
  buttons: editor.view.dom.querySelectorAll('button').length,
  tokens: editor.view.dom.querySelectorAll('[class*="shj-syn-"]').length,
});

const NO_CHROME = {
  wrappers: 0,
  gutters: 0,
  pickers: 0,
  buttons: 0,
  tokens: 0,
};

async function waitFor(check, timeout = 4000) {
  const start = Date.now();
  while (Date.now() - start < timeout) {
    if (check()) return true;
    await new Promise((resolve) => setTimeout(resolve, 50));
  }
  return check();
}

describe('code block node view', () => {
  it('gives every line its own number in the gutter', () => {
    const editor = makeEditor('a\nb\nc');
    expect(gutterNumbers(editor)).toEqual(['1', '2', '3']);
    editor.destroy();
  });

  it('adds a number as lines are inserted', () => {
    const editor = makeEditor('a');
    expect(gutterNumbers(editor)).toEqual(['1']);

    type(editor, '\nb\nc', 2);
    expect(gutterNumbers(editor)).toEqual(['1', '2', '3']);
    editor.destroy();
  });

  it('writes the chosen language to the node and keeps it on edit', () => {
    const editor = makeEditor('const x = 1');

    chooseLanguage(editor, 'py');
    expect(editor.getJSON().content[0].attrs.language).toBe('py');

    // A content change re-runs the node view's update: the picker must still
    // show the chosen language instead of falling back to "auto".
    type(editor, '\nmore', editor.state.doc.content.size - 1);
    expect(languageSelect(editor).value).toBe('py');
    expect(editor.getJSON().content[0].attrs.language).toBe('py');
    editor.destroy();
  });

  it('decorates the code with the tokens of the chosen language', async () => {
    const editor = makeEditor('const x = 1');
    chooseLanguage(editor, 'js');

    expect(await waitFor(() => tokenSpans(editor).length > 0)).toBe(true);
    // The keyword is a token of its own, so the line is split, not left plain.
    expect(tokenSpans(editor).some((span) => span.textContent === 'const')).toBe(
      true
    );
    editor.destroy();
  });

  it('drops the tokens when the block is emptied', async () => {
    const editor = makeEditor('const x = 1');
    chooseLanguage(editor, 'js');
    await waitFor(() => tokenSpans(editor).length > 0);

    editor.view.dispatch(editor.state.tr.delete(1, editor.state.doc.content.size - 1));

    expect(await waitFor(() => tokenSpans(editor).length === 0)).toBe(true);
    editor.destroy();
  });

  it('takes the gutter, picker and tokens away when Backspace exits the block', async () => {
    // Backspace on the last remaining character is our own handler (a browser's
    // native delete is not reachable in this environment): the block empties and
    // turns into a paragraph in one transaction.
    const editor = makeEditor('a');
    chooseLanguage(editor, 'js');
    await waitFor(() => tokenSpans(editor).length > 0);
    expect(chromeLeft(editor).pickers).toBe(1);

    editor.commands.setTextSelection(2);
    press(editor, 'Backspace');

    expect(editor.getJSON().content[0].type).toBe('paragraph');
    expect(chromeLeft(editor)).toEqual(NO_CHROME);
    editor.destroy();
  });

  it('takes the gutter, picker and tokens away when a selection is deleted', async () => {
    const editor = makeEditor('const x = 1');
    chooseLanguage(editor, 'js');
    await waitFor(() => tokenSpans(editor).length > 0);

    editor.commands.setTextSelection({ from: 1, to: 12 });
    press(editor, 'Backspace');

    expect(editor.getJSON().content[0].type).toBe('paragraph');
    expect(chromeLeft(editor)).toEqual(NO_CHROME);
    editor.destroy();
  });

  it('takes the gutter and tokens away when an empty block is exited', async () => {
    const editor = makeEditor('');
    chooseLanguage(editor, 'js');
    expect(chromeLeft(editor).pickers).toBe(1);

    editor.commands.setTextSelection(1);
    press(editor, 'Backspace');

    expect(editor.getJSON().content[0].type).toBe('paragraph');
    expect(chromeLeft(editor)).toEqual(NO_CHROME);
    editor.destroy();
  });

  it('exits an empty block that sits between paragraphs', async () => {
    // clearNodes() throws "Invalid content for node doc" here, which left the
    // empty block and its picker, bar and gutter in the note.
    const editor = makeSurroundedEditor('');
    chooseLanguage(editor, 'js');
    expect(chromeLeft(editor).pickers).toBe(1);

    editor.commands.setTextSelection(9);
    expect(editor.state.selection.$anchor.parent.type.name).toBe('codeBlock');
    press(editor, 'Backspace');

    expect(editor.getJSON().content.map((node) => node.type)).toEqual([
      'paragraph',
      'paragraph',
      'paragraph',
    ]);
    expect(chromeLeft(editor)).toEqual(NO_CHROME);
    editor.destroy();
  });

  it('turns a block into a paragraph when Backspace is pressed at its start', async () => {
    const editor = makeSurroundedEditor('const a = 1');
    chooseLanguage(editor, 'js');
    await waitFor(() => tokenSpans(editor).length > 0);
    editor.commands.setTextSelection(9);

    press(editor, 'Backspace');

    expect(editor.getJSON().content[1].type).toBe('paragraph');
    expect(editor.getJSON().content[1].content[0].text).toBe('const a = 1');
    expect(chromeLeft(editor)).toEqual(NO_CHROME);
    editor.destroy();
  });

  it('passes the block direction through to the code block and defaults to auto', () => {
    const rtl = makeDirectionEditor('rtl');
    expect(blockDir(rtl)).toBe('rtl');
    rtl.destroy();

    const ltr = makeDirectionEditor('ltr');
    expect(blockDir(ltr)).toBe('ltr');
    ltr.destroy();

    const unpinned = makeDirectionEditor(null);
    expect(blockDir(unpinned)).toBe('auto');
    unpinned.destroy();
  });

  it('updates the rendered direction when the node attribute changes', () => {
    const editor = makeDirectionEditor('rtl');

    editor.view.dispatch(
      editor.state.tr.setNodeMarkup(0, undefined, {
        ...editor.state.doc.nodeAt(0).attrs,
        dir: 'ltr',
      })
    );

    expect(blockDir(editor)).toBe('ltr');
    editor.destroy();
  });

  it('takes the gutter and tokens away when the block delete button is used', async () => {
    const editor = makeEditor('const x = 1\nconst y = 2');
    chooseLanguage(editor, 'js');
    await waitFor(() => tokenSpans(editor).length > 0);

    const del = [...editor.view.dom.querySelectorAll('button')].find(
      (el) => el.getAttribute('aria-label') === 'Delete code block'
    );
    expect(del).toBeTruthy();
    del.dispatchEvent(new Event('click'));

    expect(editor.getJSON().content.some((node) => node.type === 'codeBlock')).toBe(
      false
    );
    expect(chromeLeft(editor)).toEqual(NO_CHROME);
    editor.destroy();
  });
});
