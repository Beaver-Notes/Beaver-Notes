import { describe, expect, it } from 'vitest';
import { Editor } from '@tiptap/core';
import Document from '@tiptap/extension-document';
import Paragraph from '@tiptap/extension-paragraph';
import Text from '@tiptap/extension-text';
import Blockquote from '@tiptap/extension-blockquote';
import BulletList from '@tiptap/extension-bullet-list';
import ListItem from '@tiptap/extension-list-item';
import TaskList from '@tiptap/extension-task-list';
import TaskItem from '@tiptap/extension-task-item';
import { blockquoteAction } from '../blockquote.js';

function editorWith(content) {
  const el = document.createElement('div');
  document.body.appendChild(el);
  return new Editor({
    element: el,
    extensions: [Document, Paragraph, Text, Blockquote, BulletList, ListItem, TaskList, TaskItem],
    content,
  });
}

function slashRange(editor) {
  let range = null;
  editor.state.doc.descendants((node, pos) => {
    if (node.isText && node.text === '/quo') range = { from: pos, to: pos + 4 };
  });
  return range;
}

// Mirrors runCommand: delete the slash query, run the chain, then the action's
// post step against the state that run left behind.
function chooseBlockquote(editor) {
  const range = slashRange(editor);
  editor.commands.setTextSelection(range);
  const chain = editor.chain().focus().deleteRange(range);
  const after = blockquoteAction(chain, editor);
  chain.run();
  after(editor);
}

describe('Blockquote from the slash menu', () => {
  it('wraps a top-level paragraph', () => {
    const editor = editorWith({
      type: 'doc',
      content: [{ type: 'paragraph', content: [{ type: 'text', text: '/quo' }] }],
    });
    chooseBlockquote(editor);
    expect(editor.getJSON()).toEqual({
      type: 'doc',
      content: [{ type: 'blockquote', content: [{ type: 'paragraph' }] }],
    });
    editor.destroy();
  });

  it('outdents and quotes an item chosen inside a bullet list', () => {
    const editor = editorWith({
      type: 'doc',
      content: [{
        type: 'bulletList',
        content: [{ type: 'listItem', content: [{ type: 'paragraph', content: [{ type: 'text', text: '/quo' }] }] }],
      }],
    });
    chooseBlockquote(editor);
    expect(editor.getJSON()).toEqual({
      type: 'doc',
      content: [{ type: 'blockquote', content: [{ type: 'paragraph' }] }],
    });
    editor.destroy();
  });

  it('outdents and quotes a task item', () => {
    const editor = editorWith({
      type: 'doc',
      content: [{
        type: 'taskList',
        content: [{ type: 'taskItem', attrs: { checked: false }, content: [{ type: 'paragraph', content: [{ type: 'text', text: '/quo' }] }] }],
      }],
    });
    chooseBlockquote(editor);
    expect(editor.getJSON().content[0].type).toBe('blockquote');
    editor.destroy();
  });
});
