import { Extension } from '@tiptap/core';

const DIRECTIONS = ['auto', 'ltr', 'rtl'];

/**
 * Per-block text direction (issue #444).
 *
 * Every block renders `dir="auto"`, so the browser's own BiDi algorithm picks
 * the direction per paragraph from its first strong character: an RTL paragraph
 * under an LTR interface (and the other way round) is laid out and aligned
 * correctly, mixed content included, with no JavaScript detection pass and
 * nothing extra written into the note's content.
 *
 * A block can still be pinned: `setTextDirection('rtl')` stores `dir="rtl"` on
 * the selection and `unsetTextDirection()` puts it back on `auto`.
 * `defaultDirection` pins every block at once (a note whose own `dir` is not
 * `auto`).
 */
export const TextDirection = Extension.create({
  // Not `textDirection`: that is Tiptap's own core extension, and editors
  // built from the shared `extensions` array keep the core one enabled.
  name: 'tiptapTextDirection',

  addOptions() {
    return {
      types: ['heading', 'paragraph', 'blockquote', 'listItem', 'codeBlock'],
      // `null` leaves blocks on `auto`; `ltr`/`rtl` pins every block.
      defaultDirection: null,
    };
  },

  addGlobalAttributes() {
    const pinned = () => {
      const { defaultDirection } = this.options;
      return defaultDirection === 'ltr' || defaultDirection === 'rtl'
        ? defaultDirection
        : null;
    };

    return [
      {
        types: this.options.types,
        attributes: {
          dir: {
            // `undefined`, not `null`: ProseMirror drops attributes equal to
            // their default when serialising, so an unpinned block keeps no
            // `dir` in the stored JSON and existing notes are not rewritten.
            default: pinned() ?? undefined,
            parseHTML: (element) => {
              const dir = element.getAttribute('dir');
              if (DIRECTIONS.includes(dir)) return dir;
              return pinned() ?? undefined;
            },
            // Always rendered: a block without `dir` would inherit the
            // interface direction, which is what puts RTL text in an LTR
            // paragraph (left aligned, punctuation on the wrong side).
            renderHTML: (attributes) => ({
              dir: DIRECTIONS.includes(attributes.dir)
                ? attributes.dir
                : pinned() ?? 'auto',
            }),
          },
        },
      },
    ];
  },

  addCommands() {
    const resolveRange = (state, position) => {
      if (typeof position === 'number') {
        return { from: position, to: position };
      }
      if (position && 'from' in position && 'to' in position) {
        return position;
      }
      return { from: state.selection.from, to: state.selection.to };
    };

    const setDir = (position, dir) => ({ state, dispatch }) => {
      if (!dispatch) return true;
      const { from, to } = resolveRange(state, position);
      const { tr } = state;
      state.doc.nodesBetween(from, to, (node, pos) => {
        if (!this.options.types.includes(node.type.name)) return;
        tr.setNodeMarkup(pos, undefined, { ...node.attrs, dir });
      });
      dispatch(tr);
      return true;
    };

    return {
      setTextDirection:
        (direction, position) =>
        (props) => {
          if (!DIRECTIONS.includes(direction)) return false;
          return setDir(position, direction)(props);
        },

      unsetTextDirection: (position) => (props) =>
        setDir(position, null)(props),
    };
  },

  addKeyboardShortcuts() {
    return {
      'Mod-Alt-l': () => this.editor.commands.setTextDirection('ltr'),
      'Mod-Alt-r': () => this.editor.commands.setTextDirection('rtl'),
    };
  },
});
