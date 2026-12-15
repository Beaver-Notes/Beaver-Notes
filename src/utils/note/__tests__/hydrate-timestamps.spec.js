import { describe, expect, it } from 'vitest';
import { hydrateNote } from '../serializer.js';

const base = {
  id: 'n1',
  title: 'note',
  content: { type: 'doc', content: [] },
  labels: [],
  folderId: null,
  isLocked: false,
  isArchived: false,
  isBookmarked: false,
};

// Timestamps arrive in seconds from some sources (the cloud meta path): read as
// milliseconds they land in 1970 and every note reads "57 years ago" (C-63).
describe('hydrateNote normalizes timestamps', () => {
  it('reads seconds as seconds, not as 1970 milliseconds', () => {
    const note = hydrateNote({ ...base, createdAt: 1531324678, updatedAt: 1796911317373 });

    expect(note.createdAt).toBe(1531324678000);
    expect(note.updatedAt).toBe(1796911317373);
    expect(new Date(note.createdAt).getUTCFullYear()).toBe(2018);
  });

  it('reads microseconds and numeric strings too, and leaves milliseconds alone', () => {
    const note = hydrateNote({
      ...base,
      createdAt: '1531324678',
      updatedAt: 1531324678000000,
    });
    expect(note.createdAt).toBe(1531324678000);
    expect(note.updatedAt).toBe(1531324678000);

    const untouched = hydrateNote({ ...base, createdAt: 1796845450129 });
    expect(untouched.createdAt).toBe(1796845450129);
  });

  it('leaves a missing timestamp missing', () => {
    const note = hydrateNote({ ...base });
    expect(note.createdAt).toBeUndefined();
    expect(note.updatedAt).toBeUndefined();
  });
});
