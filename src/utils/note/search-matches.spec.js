import { setActivePinia, createPinia } from 'pinia';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { useNoteStore } from '@/store/note';
import { runNoteQuery } from './note-query.js';
import { commands } from '@/lib/tauri/bindings';

vi.mock('@/lib/tauri/bindings', () => ({
  commands: {
    searchQuery: vi.fn(() => Promise.resolve({ status: 'ok', data: [] })),
  },
}));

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

beforeEach(() => {
  setActivePinia(createPinia());
  vi.mocked(commands.searchQuery).mockReset();
});

function seed(notes) {
  const store = useNoteStore();
  store.data = Object.fromEntries(notes.map((n) => [n.id, n]));
}

describe('runNoteQuery', () => {
  it('returns every searchable note for an empty or whitespace query without calling the command', async () => {
    seed([
      note('1', { title: 'A', updatedAt: 100 }),
      note('2', { title: 'B', isLocked: true, updatedAt: 200 }),
      note('3', { title: 'C', content: { ae: 6 }, searchText: 'x', updatedAt: 300 }),
    ]);
    const result = await runNoteQuery('', {});
    expect(commands.searchQuery).not.toHaveBeenCalled();
    expect(result.map((r) => r.note.id)).toEqual(['1']);
    expect(result.every((r) => r.score === 0)).toBe(true);
  });

  it('keeps notes that live in a folder off the list when the caller asks for the root', async () => {
    seed([
      note('root', { title: 'Root note' }),
      note('nested', { title: 'In a folder', folderId: 'f1' }),
    ]);
    const rootOnly = await runNoteQuery('', { folderId: null });
    expect(rootOnly.map((r) => r.note.id)).toEqual(['root']);
    // `undefined` is "any folder", which is what the archive and the command
    // palette ask for.
    const anywhere = await runNoteQuery('', {});
    expect(anywhere.map((r) => r.note.id).sort()).toEqual(['nested', 'root']);
  });

  it('lists only the notes of the folder the route asked for', async () => {
    seed([
      note('root', { title: 'Root note' }),
      note('nested', { title: 'In a folder', folderId: 'f1' }),
      note('other', { title: 'In another folder', folderId: 'f2' }),
    ]);
    const result = await runNoteQuery('', { folderId: 'f1' });
    expect(result.map((r) => r.note.id)).toEqual(['nested']);
  });

  it('keeps a search vault-wide even when the list is scoped to the root', async () => {
    seed([note('root', { title: 'Root' }), note('nested', { title: 'In a folder', folderId: 'f1' })]);
    vi.mocked(commands.searchQuery).mockResolvedValue({
      status: 'ok',
      data: [
        { id: 'nested', title: 'In a folder', labels: [], folderId: 'f1', snippet: 'hit', score: 3, updatedAt: 1 },
      ],
    });
    const result = await runNoteQuery('hit', { folderId: null });
    expect(result.map((r) => r.note.id)).toEqual(['nested']);
  });

  it('passes command results through in score order, mapped back to notes', async () => {
    seed([
      note('a', { title: 'Alpha', updatedAt: 10 }),
      note('b', { title: 'Beta', updatedAt: 20 }),
    ]);
    vi.mocked(commands.searchQuery).mockResolvedValue({
      status: 'ok',
      data: [
        { id: 'b', title: 'Beta', labels: [], folderId: null, snippet: '', score: 9, updatedAt: 20 },
        { id: 'a', title: 'Alpha', labels: [], folderId: null, snippet: '', score: 5, updatedAt: 10 },
      ],
    });
    const result = await runNoteQuery('query', {});
    expect(commands.searchQuery).toHaveBeenCalledWith({
      query: 'query',
      label: undefined,
      folderId: undefined,
      limit: 50,
    });
    expect(result.map((r) => ({ id: r.note.id, score: r.score }))).toEqual([
      { id: 'b', score: 9 },
      { id: 'a', score: 5 },
    ]);
  });

  it('excludes locked and encrypted notes', async () => {
    seed([
      note('ok', { title: 'Ok', updatedAt: 10 }),
      note('locked', { title: 'Locked', isLocked: true, updatedAt: 20 }),
      note('encrypted', { title: 'Encrypted', content: { ae: 6 }, searchText: 'x', updatedAt: 30 }),
    ]);
    vi.mocked(commands.searchQuery).mockResolvedValue({
      status: 'ok',
      data: [
        { id: 'ok', title: 'Ok', labels: [], folderId: null, snippet: '', score: 5, updatedAt: 10 },
        { id: 'locked', title: 'Locked', labels: [], folderId: null, snippet: '', score: 8, updatedAt: 20 },
        { id: 'encrypted', title: 'Encrypted', labels: [], folderId: null, snippet: '', score: 7, updatedAt: 30 },
      ],
    });
    const result = await runNoteQuery('x', {});
    expect(result.map((r) => r.note.id)).toEqual(['ok']);
  });

  it('forwards limit to the command', async () => {
    seed([note('1', { title: 'A', updatedAt: 10 })]);
    vi.mocked(commands.searchQuery).mockResolvedValue({
      status: 'ok',
      data: [{ id: '1', title: 'A', labels: [], folderId: null, snippet: '', score: 1, updatedAt: 10 }],
    });
    await runNoteQuery('query', { limit: 7 });
    expect(commands.searchQuery).toHaveBeenCalledWith({
      query: 'query',
      label: undefined,
      folderId: undefined,
      limit: 7,
    });
  });

  it('forwards label and folderId filters', async () => {
    seed([note('1', { title: 'A', updatedAt: 10 })]);
    vi.mocked(commands.searchQuery).mockResolvedValue({
      status: 'ok',
      data: [],
    });
    await runNoteQuery('query', { label: 'work', folderId: 'f1', limit: 20 });
    expect(commands.searchQuery).toHaveBeenCalledWith({
      query: 'query',
      label: 'work',
      folderId: 'f1',
      limit: 20,
    });
  });
});


describe('runNoteQuery filter normalization', () => {
  it('forwards an empty label and folder as no filter', async () => {
    seed([note('1', { title: 'A', updatedAt: 10 })]);
    vi.mocked(commands.searchQuery).mockResolvedValue({ status: 'ok', data: [] });

    await runNoteQuery('query', { label: '', folderId: '', limit: 20 });

    expect(commands.searchQuery).toHaveBeenCalledWith({
      query: 'query',
      label: undefined,
      folderId: undefined,
      limit: 20,
    });
  });

  it('keeps a real label filter', async () => {
    seed([note('1', { title: 'A', updatedAt: 10 })]);
    vi.mocked(commands.searchQuery).mockResolvedValue({ status: 'ok', data: [] });

    await runNoteQuery('query', { label: 'work', limit: 20 });

    expect(commands.searchQuery).toHaveBeenCalledWith({
      query: 'query',
      label: 'work',
      folderId: undefined,
      limit: 20,
    });
  });
});
