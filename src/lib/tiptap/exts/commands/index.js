import { Extension } from '@tiptap/core';
import Suggestion from '@tiptap/suggestion';
import { PluginKey } from 'prosemirror-state';
import { computePosition, autoUpdate, offset, flip, shift } from '@floating-ui/dom';
import { VueRenderer } from '@tiptap/vue-3';
import Commands from './Commands.vue';

/**
 * Apply a slash command as a SINGLE transaction: build the chain, pass it to
 * the action so it can append its own commands, then run everything at once.
 * Two separate .run() calls break under the Yjs Collaboration extension because
 * the ySyncPlugin intercepts the first dispatch and the second transaction
 * applies against a stale state.
 */
export function runCommand({ editor, range, props }) {
  if (!editor || editor.isDestroyed) return;
  // The suggestion range is captured when the menu opens; the doc can shrink
  // underneath it (Yjs remote update, undo) so deleteRange would throw
  // `Position out of range`. Clamp to the live doc; a fully out-of-bounds
  // range just skips the delete and runs the action at the cursor.
  const size = editor.state.doc.content.size;
  const from = Math.min(Math.max(range?.from ?? 0, 0), size);
  const to = Math.min(Math.max(range?.to ?? from, from), size);
  const ch = editor.chain().focus();
  if (to > from) ch.deleteRange({ from, to });
  // Most actions queue onto the one chain. An action that needs the delete to
  // land first (Blockquote inside a list, E-3) returns a callback and runs it
  // against the state `ch.run()` leaves behind.
  const after = props.action(ch, editor);
  ch.run();
  if (typeof after === 'function') after(editor);
}

export default Extension.create({
  name: 'Commands',

  addOptions() {
    return {
      id: '',
      suggestion: {
        char: '/',
        pluginKey: new PluginKey('commands-menu'),
      },
    };
  },

  addProseMirrorPlugins() {
    return [
      Suggestion({
        editor: this.editor,
        pluginKey: this.options.suggestion.pluginKey,
        char: this.options.suggestion.char,
        command: ({ editor, range, props }) => {
          runCommand({ editor, range, props });
        },
        render: () => {
          let component;
          let popup;
          let cleanup;
          let virtualEl;
          let updatePosition;

          return {
            onStart: (props) => {
              component = new VueRenderer(Commands, {
                props: {
                  ...props,
                  editor: props.editor,
                  range: props.range,
                  id: this.options.id,
                  command: ({ editor, range, props }) => {
                    runCommand({ editor, range, props });
                  },
                },
                editor: props.editor,
              });

              popup = document.createElement('div');
              popup.dataset.commandMenu = '';
              popup.style.position = 'absolute';
              popup.style.top = '0';
              popup.style.left = '0';
              popup.style.zIndex = '1000';
              document.body.appendChild(popup);
              popup.appendChild(component.element);

              virtualEl = { getBoundingClientRect: props.clientRect };

              updatePosition = () => {
                computePosition(virtualEl, popup, {
                  placement: 'bottom-start',
                  middleware: [offset(8), flip(), shift({ padding: 8 })],
                }).then(({ x, y }) => {
                  Object.assign(popup.style, { left: `${x}px`, top: `${y}px` });
                });
              };

              updatePosition();
              cleanup = autoUpdate(virtualEl, popup, updatePosition);
            },

            onUpdate(props) {
              component.updateProps({
                ...props,
                editor: props.editor,
                range: props.range,
                command: ({ editor, range, props }) => {
                  runCommand({ editor, range, props });
                },
              });

              if (!props.clientRect) return;

              virtualEl.getBoundingClientRect = props.clientRect;
              updatePosition?.();
            },

            onKeyDown(props) {
              if (props.event.key === 'Escape') {
                popup.style.display = 'none';
                return true;
              }

              return component.ref?.onKeyDown?.(props);
            },

            onExit() {
              if (cleanup) cleanup();
              popup?.remove();
              component.destroy();
            },
          };
        },
      }),
    ];
  },
});
