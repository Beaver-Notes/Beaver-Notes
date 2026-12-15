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

  // `folderId: null` is a scope, not "no filter". The home list asks for the
  // vault root with it, and reading it as absent listed a note on the home page
  // right beside the folder card that already holds it. A query typed in the
  // same field stays vault-wide (folding a search's reach into the scope was a
  // decision nobody took), so only the list — the empty query — is scoped here.
  const rootOnly = folderId === null;
  // A named folder is a scope too. The folder route passes its id, so the list
  // under an empty search field shows that folder, not the whole vault.
  const scopedFolderId =
    typeof folderId === 'string' && folderId.trim() !== '' ? folderId : null;

  if (q === '') {
    return all
      .filter((note) => {
        if (rootOnly) return !note.folderId;
        if (scopedFolderId) return note.folderId === scopedFolderId;
        return true;
      })
      .map((note) => ({ note, score: 0 }))
      .slice(0, limit ?? 50);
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
