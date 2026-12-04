import { isSearchableNote, searchNotesRanked } from '@/utils/note/search.js';

function hasLabel(note, term) {
  return (
    Array.isArray(note.labels) &&
    note.labels.some((label) => String(label).toLocaleLowerCase().includes(term))
  );
}

function matchesText(note, text) {
  return (
    String(note.title || '').toLocaleLowerCase().includes(text) ||
    String(note.searchText || '').toLocaleLowerCase().includes(text) ||
    hasLabel(note, text)
  );
}

/**
 * Single query entry point: ranked note results with optional label/folder filters.
 * MiniSearch scores are primary; ties break on updatedAt. The substring pass only
 * runs when the index has no hits (it cannot match infixes like "ость" in "полость").
 */
export function runNoteQuery(notes, query, options = {}) {
  const { label, folderId, limit } = options;
  const q = String(query || '').trim().toLocaleLowerCase();

  const labelTerms = [];
  let textQuery = q;
  if (q.startsWith('#')) {
    const parsed = /^#(\S*)\s*/.exec(q);
    if (parsed?.[1]) labelTerms.push(parsed[1]);
    textQuery = q.slice(parsed?.[0].length ?? 1);
  }
  if (label) labelTerms.push(String(label).trim().toLocaleLowerCase());

  const matchesLabels = (note) => labelTerms.every((term) => hasLabel(note, term));
  const results = [];

  if (textQuery === '') {
    for (const note of notes) {
      if (isSearchableNote(note) && matchesLabels(note)) results.push({ note, score: 0 });
    }
  } else {
    let hits = [];
    try {
      hits = searchNotesRanked(textQuery) || [];
    } catch {
      // Index unavailable — the infix pass below still covers the query.
    }
    if (hits.length > 0) {
      const byId = new Map(notes.map((note) => [note.id, note]));
      for (const { id, score } of hits) {
        const note = byId.get(id);
        if (note && isSearchableNote(note) && matchesLabels(note)) {
          results.push({ note, score });
        }
      }
    } else {
      for (const note of notes) {
        if (isSearchableNote(note) && matchesLabels(note) && matchesText(note, textQuery)) {
          results.push({ note, score: 0 });
        }
      }
    }
  }

  const filtered =
    folderId == null ? results : results.filter(({ note }) => note.folderId === folderId);
  filtered.sort((a, b) => b.score - a.score || (b.note.updatedAt || 0) - (a.note.updatedAt || 0));
  return filtered.slice(0, limit ?? 50);
}
