import { describe, expect, it } from 'vitest';
import { noteToSearchDoc } from '@/utils/note/search.js';

describe('noteToSearchDoc (v2 snapshot serialization)', () => {
  it('serializes a note to the SearchDoc shape field-for-field', () => {
    const doc = noteToSearchDoc({
      id: 'n1',
      title: 'Title',
      searchText: 'body text',
      labels: ['a', 'b'],
      folderId: 'f1',
      updatedAt: 1234,
      isLocked: false,
      content: { type: 'doc', content: [] },
    });
    expect(doc).toEqual({
      id: 'n1',
      title: 'Title',
      body: 'body text',
      labels: ['a', 'b'],
      folderId: 'f1',
      updatedAt: 1234,
      locked: false,
    });
    expect(Object.keys(doc).sort()).toEqual([
      'body',
      'folderId',
      'id',
      'labels',
      'locked',
      'title',
      'updatedAt',
    ]);
  });

  it('marks locked notes as locked so Rust excludes them', () => {
    const locked = noteToSearchDoc({
      id: 'n2',
      title: 'Locked',
      searchText: 'secret',
      labels: [],
      folderId: null,
      updatedAt: 1,
      isLocked: true,
      content: 'plaintext',
    });
    expect(locked.locked).toBe(true);

    const encrypted = noteToSearchDoc({
      id: 'n3',
      title: 'Encrypted',
      searchText: 'secret',
      labels: [],
      folderId: null,
      updatedAt: 1,
      isLocked: false,
      content: { ae: 6 },
    });
    expect(encrypted.locked).toBe(true);
  });

  it('defaults missing fields to safe empty values', () => {
    const doc = noteToSearchDoc({ id: 'n4' });
    expect(doc).toEqual({
      id: 'n4',
      title: '',
      body: '',
      labels: [],
      folderId: null,
      updatedAt: 0,
      locked: false,
    });
  });
});
