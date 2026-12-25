import { buildNotePreview, EMPTY_CARD_PREVIEW } from '@/utils/note/cardPreview.js';
import { normalizeEpochTimestamp } from '@/utils/note/timestamps.js';

/** Merge Yjs meta into record, keep existing preview (rebuilds expensive). needsSnapshot means load snapshot for missing preview. */
export function mergeNoteEntry(existing, meta) {
  const merged = { ...existing, ...meta };

  // The workspace doc can carry these in seconds (older builds and the server
  // meta write them that way): read as milliseconds they land in 1970 and the
  // list shows "57 years ago" (C-63). This is the one merge point for both
  // the incremental and the full projection, so normalize here.
  for (const key of ['createdAt', 'updatedAt']) {
    const raw = merged[key];
    if (raw === undefined || raw === null) continue;
    const normalized = normalizeEpochTimestamp(raw);
    if (Number.isFinite(normalized) && normalized !== raw) {
      merged[key] = normalized;
    }
  }

  if (meta.preview && meta.preview.length > 0) merged.preview = meta.preview;
  // searchText is not persisted in the workspace doc (size) — fall back to
  // the truncated preview rather than leaving it empty, so meta-only updates
  // never wipe the note's searchable text from memory.
  if (!merged.searchText && merged.preview) merged.searchText = merged.preview;

  let needsSnapshot = false;
  if (merged.isLocked) {
    merged.cardPreview = EMPTY_CARD_PREVIEW;
  } else if (meta.cardPreview && Array.isArray(meta.cardPreview.blocks) && meta.cardPreview.blocks.length > 0) {
    // Persisted preview: no content load or conversion (launch speed).
    merged.cardPreview = meta.cardPreview;
  } else if (meta.cardPreview && Array.isArray(meta.cardPreview.blocks) && meta.cardPreview.blocks.length === 0) {
    // An explicit empty preview can mean the note was cleared; don't keep a
    // stale non-empty card. Load the snapshot to confirm the current content.
    merged.cardPreview = meta.cardPreview;
    needsSnapshot = true;
  } else if (
    existing.cardPreview &&
    JSON.stringify(existing.cardPreview) !== JSON.stringify(EMPTY_CARD_PREVIEW)
  ) {
    merged.cardPreview = existing.cardPreview;
  } else {
    const previewContent = merged.content || existing.content;
    if (!previewContent) needsSnapshot = true;
    const { cardPreview, preview } = buildNotePreview({
      content: previewContent,
      preview: merged.preview || meta.preview || meta.searchText,
      searchText: merged.searchText || meta.searchText,
      hidden: false,
    });
    merged.cardPreview = cardPreview;
    if (!merged.preview) merged.preview = preview;
  }

  return { note: merged, needsSnapshot };
}

/** Notes in store missing from doc (deleted), so caller evicts exactly those. */
export function diffRemovedNoteIds(storeIds, docIds) {
  const removed = [];
  for (const id of storeIds) {
    if (!docIds.has(id)) removed.push(id);
  }
  return removed;
}
