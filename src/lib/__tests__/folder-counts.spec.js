import { describe, expect, it } from 'vitest';
import { countNotesInFolderTree } from '../folder-counts.js';

describe('countNotesInFolderTree', () => {
  it('includes notes filed in nested descendant folders', () => {
    const folderStore = {
      getDescendants: () => [{ id: 'projects' }, { id: 'archive-projects' }],
    };
    const noteStore = {
      notesCountByFolder: new Map([
        ['work', 1],
        ['projects', 30],
        ['archive-projects', 4],
      ]),
    };
    expect(countNotesInFolderTree('work', folderStore, noteStore)).toBe(35);
  });

  it('returns zero for a missing folder id', () => {
    expect(countNotesInFolderTree(null, { getDescendants: () => [] }, { notesCountByFolder: new Map() })).toBe(0);
  });
});
