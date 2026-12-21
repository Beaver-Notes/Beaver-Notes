/** Write ProseMirror JSON into Yjs doc at creation/import. Yjs is only content store, no later conversion. */

import * as Y from 'yjs';
import { appendUpdate, appendBatch, compactUpdates, getSnapshot } from '@/lib/native/yjs.js';
import { isEncryptedContent } from '@/utils/crypto/encryption.js';

let helpersPromise = null;
function getHelpers() {
  if (!helpersPromise) helpersPromise = import('@/lib/yjs/helpers.js');
  return helpersPromise;
}

async function encodeContentUpdate(schema, content) {
  // Only plaintext ProseMirror JSON is writable to Yjs. Locked notes keep
  // their encrypted content elsewhere; their doc is empty until unlocked.
  if (!content || typeof content !== 'object' || isEncryptedContent(content)) {
    return null;
  }
  const { prosemirrorJSONToYDoc } = await import('@tiptap/y-tiptap');
  const tempYdoc = prosemirrorJSONToYDoc(schema, content, 'content');
  const update = Y.encodeStateAsUpdate(tempYdoc);
  return update.byteLength > 0 ? update : null;
}

/**
 * Persist a single note's content into its Yjs doc (one IPC).
 */
export async function writeNoteContentToYjs(noteId, content) {
  if (!noteId || !content || typeof content !== 'object') return;
  const helpers = await getHelpers();
  const schema = await helpers.ensureSchema();
  const update = await encodeContentUpdate(schema, content);
  if (!update) return;
  await appendUpdate(noteId, update, helpers.getDeviceId());
}

/**
 * Persist many notes' content in a single batched IPC (used by imports).
 */
export async function writeNotesContentToYjs(notes) {
  if (!notes?.length) return;
  const helpers = await getHelpers();
  const schema = await helpers.ensureSchema();
  const entries = [];
  for (const note of notes) {
    if (!note?.id || !note.content || typeof note.content !== 'object') {
      continue;
    }
    const update = await encodeContentUpdate(schema, note.content);
    if (update) entries.push({ noteId: note.id, update });
  }
  if (entries.length === 0) return;
  const device = helpers.getDeviceId();
  await appendBatch(
    entries.map((e) => e.noteId),
    entries.map((e) => e.update),
    entries.map(() => device)
  );
}

/**
 * Update a note's existing Yjs content in place and compact the result.
 * `contentOrUpdater` is either full ProseMirror JSON or a function receiving
 * the current document from Yjs (or `fallbackContent` when the doc is empty).
 * Mutating the loaded doc gives the written state vector coverage over the
 * stored rows, so the compaction guard can safely replace them.
 */
export async function replaceNoteContentInYjs(
  noteId,
  contentOrUpdater,
  fallbackContent = null,
) {
  if (!noteId) return null;
  const helpers = await getHelpers();
  const schema = await helpers.ensureSchema();
  const { prosemirrorJSONToYXmlFragment, yXmlFragmentToProsemirrorJSON } =
    await import('@tiptap/y-tiptap');
  const doc = new Y.Doc();
  try {
    const snapshot = await getSnapshot(noteId);
    if (snapshot && snapshot.length > 0) {
      Y.applyUpdate(doc, helpers.toUint8Array(snapshot), 'load');
    }
    const frag = doc.getXmlFragment('content');
    const current =
      frag.length > 0
        ? await yXmlFragmentToProsemirrorJSON(frag)
        : fallbackContent;
    const next =
      typeof contentOrUpdater === 'function'
        ? await contentOrUpdater(current)
        : contentOrUpdater;
    if (!next || typeof next !== 'object' || isEncryptedContent(next)) {
      return null;
    }
    prosemirrorJSONToYXmlFragment(schema, next, frag);
    const update = Y.encodeStateAsUpdate(doc);
    if (update.byteLength > 0) {
      await compactUpdates(noteId, update);
    }
    return next;
  } finally {
    doc.destroy();
  }
}
