import { isEncryptedContent } from '@/utils/crypto/encryption.js';

/** Serialize a note to the v2 `SearchDoc` shape, field-for-field with Rust `SearchDoc`. */
export function noteToSearchDoc(note) {
  return {
    id: note.id,
    title: note.title || '',
    body: note.searchText || '',
    labels: Array.isArray(note.labels) ? note.labels : [],
    folderId: note.folderId ?? null,
    updatedAt: note.updatedAt || 0,
    locked: !!note.isLocked || isEncryptedContent(note.content),
  };
}
