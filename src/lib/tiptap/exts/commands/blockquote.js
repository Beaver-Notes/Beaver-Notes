/**
 * Slash-menu Blockquote action.
 *
 * `toggleBlockquote()` cannot wrap a paragraph that still sits inside a list
 * item, so choosing Blockquote there silently did nothing (E-3). Outdent the
 * item first, then quote it. Both transforms run after the slash range has
 * been deleted, each on the state the previous one produced.
 */
export function blockquoteAction(chain, editor) {
  const itemType = editor?.isActive('taskItem')
    ? 'taskItem'
    : editor?.isActive('listItem')
      ? 'listItem'
      : null;
  if (!itemType) {
    return () => {
      editor.chain().focus().toggleBlockquote().run();
    };
  }
  return () => {
    editor.chain().focus().liftListItem(itemType).run();
    editor.chain().focus().toggleBlockquote().run();
  };
}
