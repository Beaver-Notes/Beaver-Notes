import { beforeEach, describe, expect, it, vi } from 'vitest';
import * as Y from 'yjs';

// Repair of a workspace that was copied into an account before adoption existed:
// carry the notes that exist only in the local copy into the account's
// workspace, touch nothing else.

const snapshotsSpy = vi.fn(async () => ({}));
const appendBatchSpy = vi.fn(async () => 0);

vi.mock('@/lib/native/yjs', () => ({
  getWorkspaceSnapshots: (...args) => snapshotsSpy(...args),
  appendBatch: (...args) => appendBatchSpy(...args),
}));
vi.mock('@/lib/yjs/helpers', () => ({ getDeviceId: () => 'dev-1' }));

import { carryNotesIntoActiveWorkspace } from '../workspace-repair.js';

/** A meta doc shaped the way the workspace doc holds one. */
function metaSnapshot(notes) {
  const doc = new Y.Doc();
  const map = doc.getMap('notes');
  for (const note of notes) {
    const entry = new Y.Map();
    for (const [key, value] of Object.entries(note)) entry.set(key, value);
    map.set(note.id, entry);
  }
  return Y.encodeStateAsUpdate(doc);
}

describe('workspace repair', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    snapshotsSpy.mockResolvedValue({});
    appendBatchSpy.mockResolvedValue(0);
  });

  it('writes the bodies of the requested notes and returns their metadata', async () => {
    snapshotsSpy.mockImplementation(async (workspaceId, ids) => {
      const out = {};
      for (const id of ids) {
        if (id === 'meta') out.meta = metaSnapshot([{ id: 'n1', title: 'Only here', folderId: 'f1' }]);
        else out[id] = new Uint8Array([1, 2, 3]);
      }
      return out;
    });

    const carried = await carryNotesIntoActiveWorkspace('local-1', ['n1']);

    expect(appendBatchSpy).toHaveBeenCalledWith(['n1'], [new Uint8Array([1, 2, 3])], ['dev-1']);
    expect(carried.ids).toEqual(['n1']);
    // The title and folder travel with the body, or the repaired note would come
    // back untitled and out of its folder.
    expect(carried.meta).toEqual([{ id: 'n1', title: 'Only here', folderId: 'f1' }]);
  });

  it('skips a note with no stored body instead of half-creating it', async () => {
    snapshotsSpy.mockImplementation(async (workspaceId, ids) => {
      const out = {};
      for (const id of ids) {
        if (id === 'meta') out.meta = metaSnapshot([]);
        else if (id === 'n2') out[id] = new Uint8Array([9]);
      }
      return out;
    });

    const carried = await carryNotesIntoActiveWorkspace('local-1', ['n1', 'n2']);

    expect(appendBatchSpy).toHaveBeenCalledWith(['n2'], [new Uint8Array([9])], ['dev-1']);
    expect(carried.ids).toEqual(['n2']);
  });

  it('writes nothing when the local copy cannot be read', async () => {
    snapshotsSpy.mockResolvedValue({});

    const carried = await carryNotesIntoActiveWorkspace('local-1', ['n1']);

    expect(appendBatchSpy).not.toHaveBeenCalled();
    expect(carried).toEqual({ ids: [], meta: [], folders: {}, labels: [], labelColors: {} });
  });

  it('does nothing without a workspace; empty ids still reads metadata', async () => {
    const empty = { ids: [], meta: [], folders: {}, labels: [], labelColors: {} };
    expect(await carryNotesIntoActiveWorkspace('', ['n1'])).toEqual(empty);
    snapshotsSpy.mockImplementation(async (workspaceId, ids) => {
      if (ids.includes('meta')) return { meta: metaSnapshot([]) };
      return {};
    });
    expect(await carryNotesIntoActiveWorkspace('local-1', [])).toEqual(empty);
  });
});
