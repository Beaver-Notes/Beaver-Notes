import { useNoteStore } from '@/store/note';
import { isEncryptedContent } from '@/utils/crypto/encryption.js';
import { commands } from '@/lib/tauri/bindings';

export function isSearchableNote(note) {
  return !!note?.id && !note.isLocked && !isEncryptedContent(note.content);
}

/**
 * Single query entry point: ranked note results with optional label/folder filters.
 * Delegates to the Rust FTS5 index via `commands.searchQuery` and maps result ids
 * back to note objects through the note store. Empty/whitespace queries return all
 * searchable notes without calling the command.
 */
export async function runNoteQuery(query, options = {}) {
  const { label, folderId, limit } = options;
  const q = String(query || '').trim();
  const store = useNoteStore();
  const all = Object.values(store.data).filter(isSearchableNote);

  if (q === '') {
    return all.map((note) => ({ note, score: 0 })).slice(0, limit ?? 50);
  }

  // "" from the label picker or folder route means "no filter"; Rust reads
  // `Some("")` as a real label, and a missing Option field as None.
  const activeLabel = typeof label === 'string' ? label.trim() : '';
  const result = await commands.searchQuery({
    query: q,
    label: activeLabel || undefined,
    folderId: folderId || undefined,
    limit: limit ?? 50,
  });
  if (result.status !== 'ok') return [];

  const byId = store.data;
  const out = [];
  const seen = new Set();
  for (const hit of result.data) {
    if (seen.has(hit.id)) continue;
    const note = byId[hit.id];
    if (!note || !isSearchableNote(note)) continue;
    seen.add(hit.id);
    out.push({ note, score: hit.score });
  }
  return out.slice(0, limit ?? 50);
}
