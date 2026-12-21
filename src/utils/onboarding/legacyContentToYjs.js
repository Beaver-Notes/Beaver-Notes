/** Convert legacy Electron ProseMirror JSON into per-note Yjs docs at import time, never via KV. */

import * as Y from 'yjs';
import { appendBatch } from '@/lib/native/yjs.js';
import { ensureSchema, getDeviceId, toUint8Array } from '@/lib/yjs/helpers.js';
import { buildNotePreview } from '@/utils/note/cardPreview.js';
import { extractTextFromContent } from '@/utils/note/serializer.js';
import { isAppEncryptedEnvelope } from '@/utils/crypto/encryption.js';

const CHUNK_SIZE = 20;

const ASSET_NODE_TYPES = new Set(['image', 'Audio', 'Video', 'fileEmbed']);

/** Normalize legacy v4 asset paths that stored full paths or missed protocol prefix. */
function normalizeAssetPaths(node, noteId) {
  if (!node || typeof node !== 'object') return;

  if (ASSET_NODE_TYPES.has(node.type) && node.attrs?.src) {
    const src = node.attrs.src;

    if (src.startsWith('assets://') || src.startsWith('file-assets://')) {
      return;
    }

    let fileName = src;

    // Full path like /Users/.../notes-assets/{noteId}/{file} or /Users/.../file-assets/{noteId}/{file}
    const fsMatch = src.match(
      /(?:notes-assets|file-assets)\/([^/]+\/)?([^/]+)$/,
    );
    if (fsMatch) {
      // fsMatch[1] = "noteId/" (if present), fsMatch[2] = filename
      fileName = fsMatch[2];
    } else {
      // Relative path like file-assets/noteId/file: strip prefix to filename.
      const relMatch = src.match(
        /^(?:notes-assets|file-assets)(?:\/[^/]+)*\/([^/]+)$/,
      );
      if (relMatch) {
        fileName = relMatch[1];
      }
    }

    node.attrs = { ...node.attrs, src: `assets://${noteId}/${fileName}` };
    return;
  }

  if (Array.isArray(node.content)) {
    for (const child of node.content) {
      normalizeAssetPaths(child, noteId);
    }
  }
}

function yieldToUi() {
  return new Promise((resolve) => setTimeout(resolve, 0));
}

/**
 * Encode a single note's plaintext ProseMirror content as a Yjs state update.
 * Returns null when the note has no usable content.
 */
export async function convertLegacyNoteToUpdate(schema, content) {
  if (!content || typeof content !== 'object') return null;
  const { prosemirrorJSONToYDoc } = await import('@tiptap/y-tiptap');
  const tempYdoc = prosemirrorJSONToYDoc(schema, content, 'content');
  const frag = tempYdoc.getXmlFragment('content');
  const update = Y.encodeStateAsUpdate(tempYdoc);
  if (frag.length === 0 || update.byteLength === 0) return null;
  return update;
}

function nodeHasRealContent(node) {
  if (node instanceof Y.XmlText) return node.length > 0;
  if (node instanceof Y.XmlElement) {
    for (let i = 0; i < node.length; i++) {
      if (nodeHasRealContent(node.get(i))) return true;
    }
    // The stranded repair writes exactly one childless paragraph; any other
    // element (image, heading, list…) counts even when it is empty.
    return node.nodeName !== 'paragraph';
  }
  return true;
}

/**
 * True when a stored note snapshot holds real content. An empty paragraph
 * (what `repairStrandedNotes` writes) is not proof the note was converted: a
 * resumed import must reconvert it instead of silently skipping it.
 */
export function hasRealContent(snapshot) {
  if (!snapshot || snapshot.length === 0) return false;
  const tmp = new Y.Doc();
  try {
    Y.applyUpdate(tmp, toUint8Array(snapshot));
    const frag = tmp.getXmlFragment('content');
    for (let i = 0; i < frag.length; i++) {
      if (nodeHasRealContent(frag.get(i))) return true;
    }
    return false;
  } catch {
    // Undecodable is not a usable doc: let the import convert it again.
    return false;
  } finally {
    tmp.destroy();
  }
}

/**
 * Convert legacy notes into Yjs docs, batching `appendBatch` calls in chunks
 * and yielding to the UI between chunks.
 */
export async function convertLegacyNotesToYjs(
  notes = [],
  { onProgress, legacyPassword, alreadyConvertedIds, deletedIds } = {},
) {
  const schema = await ensureSchema();
  const device = getDeviceId();
  const failures = [];
  // {id, title, reason} for every non-converted note (surfaced in import
  // issues + excluded from meta seeding so no stranded cards are created).
  const skippedNotes = [];
  let converted = 0;
  let skipped = 0;
  const alreadyConverted =
    alreadyConvertedIds instanceof Set ? alreadyConvertedIds : new Set();
  const deleted =
    deletedIds instanceof Set
      ? deletedIds
      : new Set(Object.keys(deletedIds || {}));

  for (let i = 0; i < notes.length; i += CHUNK_SIZE) {
    const chunk = notes.slice(i, i + CHUNK_SIZE);
    const entries = [];
    for (const note of chunk) {
      // A note the legacy app deleted must not come back through any import:
      // skip before its body is converted or written.
      if (note?.id && deleted.has(note.id)) {
        skipped++;
        continue;
      }
      if (alreadyConverted.has(note.id)) {
        skipped++;
        continue;
      }
      if (!note?.id || !note.content || typeof note.content !== 'object') {
        skipped++;
        skippedNotes.push({
          id: note?.id || '',
          title: note?.title || '',
          reason: !note?.id ? 'missing id' : 'missing content',
        });
        continue;
      }
      try {
        let content = note.content;
        const isLocked =
          note.isLocked === true ||
          (typeof note.content.content?.[0] === 'string' &&
            (note.content.content[0].startsWith('U2FsdGVk') ||
              note.content.content[0].startsWith('{')));

        if (isLocked) {
          const { isAppEncryptedEnvelope, decryptContent } =
            await import('@/utils/crypto/encryption.js');
          // App-encrypted (ae:3/ae:6): workspace key always available here, runs regardless of legacyPassword.
          if (isAppEncryptedEnvelope(note.content)) {
            content = await decryptContent(note.content);
          } else {
            // Legacy CryptoJS/JSON: decrypt with onboarding legacy password.
            if (!legacyPassword) {
              skipped++;
              skippedNotes.push({
                id: note.id,
                title: note.title || '',
                reason: 'locked, no password provided',
              });
              continue;
            }
            const { decryptNoteWithPassword } =
              await import('@/utils/migration/legacyElectron.js');
            const ciphertext = note.content.content?.[0];
            if (typeof ciphertext !== 'string') {
              throw new Error('Locked note has no decryptable ciphertext');
            }
            const { plaintext } = await decryptNoteWithPassword(
              ciphertext,
              legacyPassword,
            );
            content = JSON.parse(plaintext);
          }
        }

        normalizeAssetPaths(content, note.id);

        const update = await convertLegacyNoteToUpdate(schema, content);
        if (update) {
          entries.push({ noteId: note.id, update });
          converted++;
        } else if (note.title?.trim()) {
          // Empty content but titled: import as an empty note so it opens
          // and deletes normally instead of stranding a doc-less card.
          const emptyUpdate = await convertLegacyNoteToUpdate(schema, {
            type: 'doc',
            content: [{ type: 'paragraph' }],
          });
          if (emptyUpdate) {
            entries.push({ noteId: note.id, update: emptyUpdate });
            converted++;
          } else {
            skipped++;
            skippedNotes.push({
              id: note.id,
              title: note.title,
              reason: 'empty content',
            });
          }
        } else {
          skipped++;
          skippedNotes.push({
            id: note.id,
            title: note.title || '',
            reason: 'empty content',
          });
        }
      } catch (err) {
        console.warn(
          `[legacy-content] failed to convert note ${note.id}:`,
          err?.message || err,
        );
        failures.push(note.id);
        skippedNotes.push({
          id: note.id,
          title: note?.title || '',
          reason: err?.message || 'conversion failed',
        });
      }
    }
    if (entries.length > 0) {
      await appendBatch(
        entries.map((e) => e.noteId),
        entries.map((e) => e.update),
        entries.map(() => device),
      );
    }
    onProgress?.(
      Math.min(i + CHUNK_SIZE, notes.length),
      notes.length,
      entries[0]?.noteId || '',
    );
    await yieldToUi();
  }

  return { converted, skipped, failures, skippedNotes };
}

/**
 * Ensure each legacy note carries cardPreview/preview/searchText before
 * seedWorkspaceDocFromData. Mutates in place; locked notes get empty previews.
 */
export function ensureLegacyNotesPreview(notesMap) {
  if (!notesMap || typeof notesMap !== 'object') return notesMap;
  for (const note of Object.values(notesMap)) {
    if (!note || typeof note !== 'object') continue;
    // Idempotency: non-empty preview is final, but EMPTY (blocks: []) is upgradeable.
    if (note.cardPreview?.blocks?.length > 0) continue;
    const content = note.content;
    // ae:3 / ae:6 envelopes are app-encrypted and must be hidden even when
    // isLocked is unset or the prefix heuristic misses them.
    let isAeEnvelope = false;
    try {
      isAeEnvelope =
        isAppEncryptedEnvelope(content) ||
        content?.ae === 3 ||
        content?.ae === 6;
    } catch {
      isAeEnvelope = content?.ae === 3 || content?.ae === 6;
    }
    const hasLegacyCipher =
      typeof content?.content?.[0] === 'string' &&
      (content.content[0].startsWith('U2FsdGVk') ||
        content.content[0].startsWith('{'));
    const isLocked = note.isLocked === true || isAeEnvelope || hasLegacyCipher;
    // Encrypted envelopes not structured content: hidden preview only.
    let contentForPreview = note.content;
    if (isLocked) contentForPreview = null;
    else if (
      contentForPreview &&
      typeof contentForPreview === 'object' &&
      contentForPreview.type !== 'doc'
    ) {
      contentForPreview = null;
    }
    const { cardPreview, preview } = buildNotePreview({
      content: contentForPreview,
      preview: note.preview,
      searchText: note.searchText,
      hidden: isLocked,
    });
    note.cardPreview = cardPreview;
    if (preview !== undefined) note.preview = preview;
    if (!isLocked) {
      const searchText =
        extractTextFromContent(contentForPreview) ||
        note.searchText ||
        preview ||
        '';
      if (searchText) note.searchText = searchText;
    } else {
      note.preview = '';
      note.searchText = '';
    }
  }
  return notesMap;
}
