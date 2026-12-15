import { describe, expect, it } from 'vitest';
import { Editor } from '@tiptap/core';
import Document from '@tiptap/extension-document';
import Paragraph from '@tiptap/extension-paragraph';
import Text from '@tiptap/extension-text';
import HorizontalRule from '@tiptap/extension-horizontal-rule';
import Typography from '../typography.js';

function makeEditor() {
  const el = document.createElement('div');
  document.body.appendChild(el);
  return new Editor({
    element: el,
    extensions: [Document, Paragraph, Text, HorizontalRule, Typography],
    content: { type: 'doc', content: [{ type: 'paragraph' }] },
  });
}

// Text arrives the way ProseMirror receives user input. `whole` delivers it
// in one handleTextInput call, as automation and IME commits do.
function type(editor, text, whole = false) {
  const feed = (chunk) => {
    const { from, to } = editor.state.selection;
    let handled = false;
    editor.view.someProp('handleTextInput', (fn) => {
      if (fn(editor.view, from, to, chunk)) {
        handled = true;
        return true;
      }
      return false;
    });
    if (!handled) editor.view.dispatch(editor.state.tr.insertText(chunk, from, to));
  };
  if (whole) feed(text);
  else for (const ch of text) feed(ch);
}

const firstType = (editor) => editor.getJSON().content[0].type;

describe('Markdown shortcuts', () => {
  for (const delivery of ['typed', 'whole']) {
    it(`--- makes a divider when ${delivery}`, () => {
      const editor = makeEditor();
      editor.commands.focus();
      type(editor, '---', delivery === 'whole');
      expect(firstType(editor)).toBe('horizontalRule');
      expect(editor.getText().trim()).toBe('');
      editor.destroy();
    });

    it(`___ and space still make a divider when ${delivery}`, () => {
      const editor = makeEditor();
      editor.commands.focus();
      type(editor, '___ ', delivery === 'whole');
      expect(firstType(editor)).toBe('horizontalRule');
      editor.destroy();
    });
  }

  it('still turns a double hyphen into an em dash while typing', () => {
    const editor = makeEditor();
    editor.commands.focus();
    type(editor, 'a--b');
    expect(editor.getText()).toBe('a—b');
    editor.destroy();
  });

  it('still turns a standalone double hyphen into an em dash', () => {
    const editor = makeEditor();
    editor.commands.focus();
    type(editor, '--', true);
    expect(editor.getText()).toBe('—');
    editor.destroy();
  });
});
