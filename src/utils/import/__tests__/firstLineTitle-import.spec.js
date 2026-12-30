import { describe, it, expect, vi, beforeEach } from 'vitest';

const h = vi.hoisted(() => ({
  pending: [],
  firstLineTitle: false,
}));

vi.mock('@/lib/settings', () => ({
  getSettingSync: (key) =>
    key === 'firstLineTitle' ? h.firstLineTitle : undefined,
}));
vi.mock('@/store/note', () => ({
  useNoteStore: () => ({
    addMany: async (notes) => {
      h.pending.push(...notes);
    },
  }),
}));

import { addImportedNote, flushImportedNotes } from '@/utils/import/helpers.js';

const doc = (firstText) => ({
  type: 'doc',
  content: [
    {
      type: 'paragraph',
      content: firstText ? [{ type: 'text', text: firstText }] : [],
    },
  ],
});

describe('addImportedNote with firstLineTitle mode', () => {
  beforeEach(() => {
    h.pending = [];
    h.firstLineTitle = false;
  });

  it('derives the title from the first body line instead of the payload title', async () => {
    h.firstLineTitle = true;
    addImportedNote({}, {
      id: 'n1',
      title: 'file-name-junk',
      content: doc('Real heading from H1'),
      labels: [],
    });
    await flushImportedNotes();
    expect(h.pending[0].title).toBe('Real heading from H1');
  });

  it('drops a junk payload title when the first line is empty', async () => {
    h.firstLineTitle = true;
    addImportedNote({}, {
      id: 'n2',
      title: 'file-name-junk',
      content: doc(''),
      labels: [],
    });
    await flushImportedNotes();
    expect(h.pending[0].title).toBe('');
  });

  it('keeps the payload title when the mode is off', async () => {
    h.firstLineTitle = false;
    addImportedNote({}, {
      id: 'n3',
      title: 'From file name',
      content: doc('First line body'),
      labels: [],
    });
    await flushImportedNotes();
    expect(h.pending[0].title).toBe('From file name');
  });
});