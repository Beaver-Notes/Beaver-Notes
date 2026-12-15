import { Extension } from '@tiptap/core';
import * as Y from 'yjs';
import { ySyncPluginKey } from '@tiptap/y-tiptap';

// Yjs-mode undo. Collaboration already registers yUndoPlugin (plus the
// Mod-z / Mod-y / Shift-Mod-z commands), so returning a second one here would
// make EditorState.create throw "Adding different instances of a keyed plugin
// (y-undo$)". Instead the manager built below is handed to Collaboration via
// its yUndoOptions: whole-doc scope, the default deleteFilter and a
// captureTransaction that drops no-op transactions (see below), tracked only
// against ySyncPluginKey so remote sync and title writes stay out of the stack
// while block-level deletions (file cards, embeds) remain undoable.
const YUndo = Extension.create({
  name: 'yUndo',

  // Exposed so the paste handler can stopCapturing() before a streamed
  // paste, keeping the whole paste a single undo step.
  addStorage() {
    return { undoManager: null };
  },

  // Before Collaboration (priority 1000): its addProseMirrorPlugins reads
  // yUndoOptions, so the override below has to be installed first.
  priority: 1001,

  addProseMirrorPlugins() {
    const collab = this.editor.extensionManager.extensions.find(
      (ext) => ext.name === 'collaboration'
    );
    const ydoc = collab?.options?.document;
    if (!ydoc) return [];

    const undoManager = new Y.UndoManager(ydoc, {
      trackedOrigins: new Set([ySyncPluginKey]),
      // y-sync wraps every editor transaction in a Y.Doc transaction, including
      // the ones that only move the selection or scroll (a plain click, an arrow
      // key, `scrollIntoView`). Those write nothing, yet Yjs still fires
      // `afterTransaction` for them, and with whole-doc scope the UndoManager's
      // scope check always passes — so each one became an empty undo step and,
      // worse, cleared the redo stack. Redo then never fired, and undo spent
      // its first clicks on steps that change nothing. Only keep transactions
      // that actually touched the document.
      captureTransaction: (transaction) =>
        transaction.meta.get('addToHistory') !== false &&
        (transaction.changedParentTypes.size > 0 ||
          transaction.deleteSet.clients.size > 0),
    });
    this.storage.undoManager = undoManager;

    // extension.options is a recomputed getter, so a plain assignment would
    // be lost on the next read — wrap addOptions instead.
    const prevAddOptions = collab.config.addOptions;
    collab.config.addOptions = function () {
      const base = (prevAddOptions ? prevAddOptions.call(this) : {}) || {};
      return { ...base, yUndoOptions: { ...base.yUndoOptions, undoManager } };
    };

    return [];
  },

  // The manager is this extension's, and y-tiptap no longer retires a manager it did not create
  // (`patches/@tiptap+y-tiptap+3.3.0.patch`): ProseMirror rebuilds every plugin view whenever the
  // plugin set is reconfigured, and the manager has to outlive that, or it removes itself from
  // `trackedOrigins` and its own undo transaction stops being tracked — the redo stack then never
  // fills again. So the teardown that used to happen there happens once, here.
  onDestroy() {
    const manager = this.storage.undoManager;
    this.storage.undoManager = null;
    manager?.destroy?.();
  },
});

export default YUndo;
