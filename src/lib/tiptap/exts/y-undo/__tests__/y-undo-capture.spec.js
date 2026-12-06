import { afterEach, describe, expect, it } from 'vitest';
import { Editor } from '@tiptap/core';
import StarterKit from '@tiptap/starter-kit';
import Collaboration from '@tiptap/extension-collaboration';
import * as Y from 'yjs';
import YUndo from '../index';

const editors = [];

function makeYjsEditor() {
  const ydoc = new Y.Doc();
  const editor = new Editor({
    extensions: [
      StarterKit.configure({ undoRedo: false }),
      YUndo,
      Collaboration.configure({ document: ydoc, field: 'content' }),
    ],
    enableCoreExtensions: { paste: false, textDirection: false },
  });
  editors.push(editor);
  return editor;
}

afterEach(() => {
  while (editors.length) {
    const ed = editors.pop();
    if (!ed.isDestroyed) ed.destroy();
  }
});

describe('which transactions become undo steps', () => {
  it('a formatting change is undoable', () => {
    const editor = makeYjsEditor();
    const mgr = editor.extensionStorage.yUndo.undoManager;
    editor.commands.insertContent('abc');
    mgr.stopCapturing();
    editor.commands.selectAll();
    editor.commands.setBold();
    mgr.stopCapturing();
    expect(mgr.undoStack.length).toBe(2);
    expect(editor.getHTML()).toContain('<strong>');

    editor.chain().focus().undo().run();
    expect(editor.getHTML()).not.toContain('<strong>');

    editor.chain().focus().redo().run();
    expect(editor.getHTML()).toContain('<strong>');
  });

  it('a delete is undoable together with its redo', () => {
    const editor = makeYjsEditor();
    const mgr = editor.extensionStorage.yUndo.undoManager;
    editor.commands.insertContent('abcdef');
    mgr.stopCapturing();
    editor.commands.deleteRange({ from: 2, to: 5 });
    mgr.stopCapturing();
    expect(editor.getText()).toBe('aef');
    expect(mgr.undoStack.length).toBe(2);

    editor.chain().focus().undo().run();
    expect(editor.getText()).toBe('abcdef');

    editor.commands.scrollIntoView();
    editor.commands.setTextSelection(3);
    editor.chain().focus().redo().run();
    expect(editor.getText()).toBe('aef');
  });

  it('selection moves and scrolls are not undo steps', () => {
    const editor = makeYjsEditor();
    const mgr = editor.extensionStorage.yUndo.undoManager;
    editor.commands.insertContent('x');
    mgr.stopCapturing();
    editor.commands.insertContent('abc');
    mgr.stopCapturing();
    expect(mgr.undoStack.length).toBe(2);

    editor.commands.setTextSelection(1);
    editor.commands.setTextSelection(3);
    editor.commands.scrollIntoView();
    expect(mgr.undoStack.length).toBe(2);

    editor.chain().focus().undo().run();
    expect(editor.getText()).toBe('x');
    expect(mgr.redoStack.length).toBe(1);

    // A click back into the editor (and the scroll it triggers) must not
    // swallow the redo that undo just made available.
    editor.commands.focus();
    editor.commands.scrollIntoView();
    expect(editor.can().redo()).toBe(true);

    editor.chain().focus().redo().run();
    expect(editor.getText()).toBe('xabc');
  });
});
