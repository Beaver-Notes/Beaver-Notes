/**
 * First-line titles: the first block of the note body IS the title.
 *
 * Pure helpers only — no Yjs/store access — so they are unit-testable and
 * reusable from the editor flush path, the one-time migration, and exports.
 *
 * Content is ProseMirror JSON (`{ type: 'doc', content: [...] }`). The title is
 * the plain text of the first top-level block; when that block is empty the
 * title is empty too and consumers fall back to "Untitled".
 */

/** Plain text of a single ProseMirror node, recursively. */
function nodeText(node) {
  if (!node) return '';
  if (node.type === 'text') return node.text || '';
  const children = Array.isArray(node.content) ? node.content : [];
  return children.map(nodeText).join('');
}

/** First top-level block of a ProseMirror doc, or null. */
function firstBlock(content) {
  const nodes = Array.isArray(content) ? content : content?.content;
  if (!Array.isArray(nodes) || nodes.length === 0) return null;
  return nodes[0];
}

/**
 * Title derived from the first body line. Empty string when the first block is
 * missing or empty, so callers can apply their own "Untitled" fallback.
 */
export function extractFirstLineTitle(content) {
  const block = firstBlock(content);
  if (!block) return '';
  return nodeText(block).trim();
}

/**
 * A paragraph node carrying `text` as its single text child — the shape the
 * migration inserts as the new first line. Kept as a bare paragraph (no marks)
 * so it renders as the styled first line in the editor and as plain text in
 * every consumer that reads title.
 */
export function buildFirstLineNode(text) {
  return {
    type: 'paragraph',
    content: text ? [{ type: 'text', text }] : [],
  };
}

/**
 * Whether a note needs the one-time "fold stored title into first line"
 * migration: the stored title is non-empty AND the first body line is empty or
 * differs from it. Idempotent — once the first line equals the title this is
 * false, so re-running never duplicates the line.
 */
export function shouldMigrateTitle(note) {
  if (!note) return false;
  const title = (note.title || '').trim();
  if (!title) return false;
  const firstLine = extractFirstLineTitle(note.content);
  return firstLine !== title;
}

/**
 * ProseMirror JSON with the stored title inserted as a new first paragraph.
 * Returns the input unchanged when no migration is needed.
 */
export function prependTitleToContent(note) {
  if (!shouldMigrateTitle(note)) return note?.content;
  const nodes = Array.isArray(note.content)
    ? note.content
    : note.content?.content || [];
  const merged = {
    ...(note.content && note.content.type ? note.content : { type: 'doc' }),
    content: [buildFirstLineNode(note.title.trim()), ...nodes],
  };
  return merged;
}