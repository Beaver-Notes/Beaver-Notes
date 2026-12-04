import { afterEach, describe, expect, it } from 'vitest';
import {
  buildSearchIndex,
  clearSearchIndex,
  searchNotesRanked,
} from '@/utils/note/search.js';
import { runNoteQuery } from './note-query.js';
import { matchNoteIdsByQuery } from './search-matches.js';

function note(id, overrides = {}) {
  return {
    id,
    title: 'Untitled',
    content: 'plain content',
    searchText: '',
    labels: [],
    folderId: null,
    updatedAt: 0,
    isLocked: false,
    ...overrides,
  };
}

const notes = [
  note('1', { title: 'Shopping list', searchText: 'milk eggs bread', labels: ['personal'], updatedAt: 100 }),
  note('2', { title: 'Meeting notes', searchText: 'quarterly review', labels: ['work'], folderId: 'f1', updatedAt: 200 }),
  note('3', { title: 'Concatenate example', searchText: 'the cat sat', labels: [], folderId: 'f1', updatedAt: 300 }),
  note('4', { title: 'Recipe', searchText: 'cat food', labels: ['food'], folderId: 'f2', updatedAt: 400 }),
];

afterEach(() => clearSearchIndex());

describe('runNoteQuery', () => {
  it('returns every note for an empty or whitespace query', () => {
    expect(runNoteQuery(notes, '').map((r) => r.note.id)).toEqual(['4', '3', '2', '1']);
    expect(runNoteQuery(notes, '   ').map((r) => r.note.id)).toEqual(['4', '3', '2', '1']);
  });

  it('keeps MiniSearch score order', () => {
    const ranked = [
      note('body', { title: 'Notes', searchText: 'alpha beta', updatedAt: 10 }),
      note('title', { title: 'Alpha report', searchText: 'gamma', updatedAt: 1 }),
    ];
    buildSearchIndex(Object.fromEntries(ranked.map((n) => [n.id, n])));
    const expected = searchNotesRanked('alpha').map(({ id, score }) => ({ id, score }));
    expect(expected.length).toBe(2);
    const actual = runNoteQuery(ranked, 'alpha');
    expect(actual.map(({ note, score }) => ({ id: note.id, score }))).toEqual(expected);
    expect(actual[0].score).toBeGreaterThan(actual[1].score);
  });

  it('matches # labels only against note labels, never body text, and skips locked notes', () => {
    const labeled = [
      note('ok', { title: 'Some title', searchText: 'nothing relevant', labels: ['Work'], updatedAt: 10 }),
      note('body', { title: 'Work log', searchText: 'work work work', labels: ['personal'], updatedAt: 20 }),
      note('locked', { labels: ['work'], isLocked: true, updatedAt: 30 }),
    ];
    expect(runNoteQuery(labeled, '#work').map((r) => r.note.id)).toEqual(['ok']);
    expect(runNoteQuery(labeled, '#wor').map((r) => r.note.id)).toEqual(['ok']);
  });

  it('falls back to infix matching when all index hits are filtered out by #label', () => {
    const mixed = [
      note('unlabeled-hit', { title: 'Cat care', searchText: 'cat food', labels: ['personal'], updatedAt: 50 }),
      note('work-infix', { title: 'Planning', searchText: 'concatenate schedule', labels: ['work'], updatedAt: 10 }),
      note('locked-work', { searchText: 'cat', labels: ['work'], isLocked: true, updatedAt: 90 }),
    ];
    buildSearchIndex(Object.fromEntries(mixed.map((n) => [n.id, n])));
    expect(searchNotesRanked('cat').map(({ id }) => id)).toEqual(['unlabeled-hit']);
    expect(runNoteQuery(mixed, '#work cat').map((r) => r.note.id)).toEqual(['work-infix']);
  });

  it('finds infix matches when the index has no hits', () => {
    const russian = note('ru', { title: 'Заметка', searchText: 'полость', updatedAt: 10 });
    buildSearchIndex({ ru: russian });
    expect(searchNotesRanked('ость')).toEqual([]);
    expect(runNoteQuery([russian], 'ость').map((r) => [r.note.id, r.score])).toEqual([['ru', 0]]);
  });

  it('caps results at limit', () => {
    expect(runNoteQuery(notes, '', { limit: 2 }).map((r) => r.note.id)).toEqual(['4', '3']);
  });

  it('applies folderId after matching', () => {
    buildSearchIndex(Object.fromEntries(notes.map((n) => [n.id, n])));
    expect(runNoteQuery(notes, 'cat', { folderId: 'f1' }).map((r) => r.note.id)).toEqual(['3']);
  });

  it('excludes locked notes from legacy # label matches', () => {
    const labeled = [
      note('ok', { labels: ['work'] }),
      note('locked', { labels: ['work'], isLocked: true }),
    ];
    expect([...matchNoteIdsByQuery(labeled, '#work')]).toEqual(['ok']);
  });

  it('never returns locked or encrypted notes', () => {
    const all = [
      ...notes,
      note('locked', { title: 'Shopping secrets', searchText: 'milk', isLocked: true, updatedAt: 500 }),
      note('encrypted', { title: 'Encrypted milk', content: { ae: 6 }, searchText: 'milk', updatedAt: 600 }),
    ];
    for (const query of ['', 'milk']) {
      const ids = runNoteQuery(all, query).map((r) => r.note.id);
      expect(ids).not.toContain('locked');
      expect(ids).not.toContain('encrypted');
    }
  });
});
