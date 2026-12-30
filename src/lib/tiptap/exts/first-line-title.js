import { Extension } from '@tiptap/core';
import { Plugin, PluginKey } from '@tiptap/pm/state';
import { Decoration, DecorationSet } from '@tiptap/pm/view';

/**
 * First-line title.
 *
 * When enabled, the first top-level block of the document gets the
 * `first-line-title` class so CSS renders it as a heading. The node type is
 * untouched (stays a paragraph), so the ProseMirror schema and collaboration
 * semantics are unchanged — this is decoration only.
 *
 * The decoration is recomputed on every transaction (and on init) from the
 * current doc, so it survives remote edits, splits and joins with no store
 * round-trip. Toggle via `editor.storage.firstLineTitle.setEnabled(bool)`.
 */
export const FirstLineTitle = Extension.create({
  name: 'firstLineTitle',

  addStorage() {
    return {
      enabled: false,
      placeholder: '',
      setEnabled(value) {
        this.enabled = Boolean(value);
      },
    };
  },

  addProseMirrorPlugins() {
    const storage = this.storage;
    return [
      new Plugin({
        key: new PluginKey('firstLineTitle'),
        props: {
          decorations: (state) => {
            if (!storage.enabled) return null;
            const first = state.doc.child(0);
            if (!first) return null;
            const attrs = { class: 'first-line-title' };
            if (first.textContent.trim() === '') {
              attrs.class += ' is-empty';
              attrs['data-first-line-placeholder'] = storage.placeholder || '';
            }
            return DecorationSet.create(state.doc, [
              Decoration.node(0, first.nodeSize, attrs),
            ]);
          },
        },
      }),
    ];
  },
});

export default FirstLineTitle;