import { afterEach, describe, expect, it, vi } from 'vitest';
import { Editor } from '@tiptap/core';
import { Plugin, PluginKey } from '@tiptap/pm/state';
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

  it('a reconfigured editor keeps redo working', () => {
    const editor = makeYjsEditor();
    const mgr = editor.extensionStorage.yUndo.undoManager;
    const retired = vi.fn();
    const realDestroy = mgr.destroy.bind(mgr);
    mgr.destroy = () => {
      retired();
      return realDestroy();
    };
    editor.commands.insertContent('ab');
    mgr.stopCapturing();

    // A reconfigured plugin set rebuilds every plugin view: `Editor.createView`
    // does it on construction and this register/unregister pair does it here.
    // ProseMirror destroys and re-creates the views while the plugin *state* —
    // and so the manager — is kept, so the manager must survive that, or it
    // retires itself and its own undo transaction stops being tracked.
    editor.registerPlugin(new Plugin({ key: new PluginKey('view-rebuild-probe') }));
    editor.unregisterPlugin('view-rebuild-probe');

    // The manager belongs to the extension, so only the extension retires it: being detached here
    // is what left the live editor with a manager whose own undo transaction was not tracked.
    expect(retired).not.toHaveBeenCalled();
    expect(mgr.trackedOrigins.has(mgr)).toBe(true);
    expect(editor.can().undo()).toBe(true);
    editor.chain().focus().undo().run();
    expect(editor.getText()).toBe('');
    expect(editor.can().redo()).toBe(true);
    editor.chain().focus().redo().run();
    expect(editor.getText()).toBe('ab');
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
