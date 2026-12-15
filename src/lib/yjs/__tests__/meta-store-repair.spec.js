import { describe, it, expect, vi, beforeEach } from 'vitest';
import * as Y from 'yjs';

const { docHolder, native } = vi.hoisted(() => ({
  docHolder: { doc: null },
  native: {
    getSnapshots: vi.fn(),
    appendBatch: vi.fn(),
    undecodableSnapshotIds: vi.fn(() => new Set()),
  },
}));

vi.mock('@/lib/native/yjs.js', () => ({
  getSnapshots: native.getSnapshots,
  appendBatch: native.appendBatch,
  undecodableSnapshotIds: native.undecodableSnapshotIds,
}));
vi.mock('@/lib/yjs/meta-doc.js', () => ({
  getWorkspaceDoc: () => docHolder.doc,
}));
vi.mock('@/lib/yjs/helpers.js', () => ({
  getDeviceId: () => 'device',
  yMapToObj: (map) => {
    const out = {};
    for (const [k, v] of map.entries()) out[k] = v;
    return out;
  },
  toUint8Array: (d) => d,
}));
vi.mock('@/lib/yjs/workspace-doc.js', () => ({
  removeNoteMeta: vi.fn(),
  syncNoteMeta: vi.fn(),
}));
vi.mock('@/store/folder', () => ({ useFolderStore: () => ({ data: {}, _rebuildIndex: vi.fn() }) }));
vi.mock('@/store/label', () => ({ useLabelStore: () => ({ data: [], colors: {} }) }));
vi.mock('@/store/note', () => ({ useNoteStore: () => ({ data: {}, deletedIds: {} }) }));
vi.mock('@/store/note/index', () => ({ saveNote: vi.fn(), syncSearchIndex: vi.fn(), isSearchIndexCurrent: vi.fn(() => false) }));

import { repairStrandedNotes } from '@/lib/yjs/meta-store.js';
import { removeNoteMeta } from '@/lib/yjs/workspace-doc.js';

describe('repairStrandedNotes (L3)', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    docHolder.doc = new Y.Doc();
    native.getSnapshots.mockResolvedValue({});
    native.appendBatch.mockResolvedValue(undefined);
  });

  it('does not drop an untitled note whose snapshot has not arrived yet', async () => {
    const note = new Y.Map();
    note.set('id', 'n1');
    note.set('title', '');
    docHolder.doc.getMap('notes').set('n1', note);

    const result = await repairStrandedNotes();

    expect(removeNoteMeta).not.toHaveBeenCalled();
    expect(result.dropped).toBe(0);
    expect(docHolder.doc.getMap('notes').has('n1')).toBe(true);
  });
});

// A snapshot that exists but cannot be decoded must never be read as "this note
// has no content": the repair writes into it, which would be a guess (C-51).
describe('repairStrandedNotes (unreadable snapshot)', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    docHolder.doc = new Y.Doc();
    native.appendBatch.mockResolvedValue(undefined);
    native.undecodableSnapshotIds.mockReturnValue(new Set());
  });

  it('skips a note whose snapshot could not be decoded', async () => {
    const note = new Y.Map();
    note.set('id', 'n1');
    note.set('title', 'kept');
    docHolder.doc.getMap('notes').set('n1', note);
    // Present in the note meta, absent from the decoded map, reported as
    // undecodable by getSnapshots.
    native.getSnapshots.mockResolvedValue({});
    native.undecodableSnapshotIds.mockReturnValue(new Set(['n1']));

    const result = await repairStrandedNotes();

    expect(native.appendBatch).not.toHaveBeenCalled();
    expect(result.repaired).toBe(0);
    expect(removeNoteMeta).not.toHaveBeenCalled();
  });

  it('still repairs a note that has no snapshot at all', async () => {
    const note = new Y.Map();
    note.set('id', 'n2');
    note.set('title', 'empty');
    docHolder.doc.getMap('notes').set('n2', note);
    native.getSnapshots.mockResolvedValue({});

    const result = await repairStrandedNotes();

    expect(native.appendBatch).toHaveBeenCalledTimes(1);
    expect(result.repaired).toBe(1);
  });
});
