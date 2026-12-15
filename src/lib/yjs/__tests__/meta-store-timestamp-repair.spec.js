import { describe, it, expect, vi, beforeEach } from 'vitest';
import * as Y from 'yjs';

const { docHolder, native, activityCtl } = vi.hoisted(() => ({
  docHolder: { doc: null },
  native: { getSnapshots: vi.fn(), appendBatch: vi.fn(), undecodableSnapshotIds: vi.fn(() => new Set()) },
  activityCtl: { list: vi.fn(async () => []) },
}));

vi.mock('@/lib/tauri/bindings', () => ({
  commands: { activityList: (...a) => activityCtl.list(...a) },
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
  // The repair writes through the one transaction helper every meta write uses;
  // the doc stands in for it so the assertion sees real Yjs values.
  transactWorkspace: (mutator) => docHolder.doc.transact(mutator, 'local'),
}));
vi.mock('@/store/folder', () => ({ useFolderStore: () => ({ data: {}, _rebuildIndex: vi.fn() }) }));
vi.mock('@/store/label', () => ({ useLabelStore: () => ({ data: [], colors: {} }) }));
vi.mock('@/store/note', () => ({ useNoteStore: () => ({ data: {}, deletedIds: {} }) }));
vi.mock('@/store/note/index', () => ({
  saveNote: vi.fn(),
  syncSearchIndex: vi.fn(),
  isSearchIndexCurrent: vi.fn(() => false),
}));

import {
  repairLegacyTimestamps,
  repairImportedTimestamps,
  repairUndatedTimestamps,
  hasImplausibleNoteTimestamps,
  seedWorkspaceDocFromData,
} from '@/lib/yjs/meta-store.js';

function seedNote(id, fields) {
  const note = new Y.Map();
  note.set('id', id);
  for (const [k, v] of Object.entries(fields)) note.set(k, v);
  docHolder.doc.getMap('notes').set(id, note);
}

describe('repairUndatedTimestamps', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    docHolder.doc = new Y.Doc();
  });

  it('recovers a date below the seconds threshold from the activity log', async () => {
    // A 5.0-created note landed at 822106459 (below 1e9, so noteDateEpoch
    // reads it as no date at all); its activity log holds the real times.
    seedNote('n1', { createdAt: 822106459, updatedAt: 822163100 });
    activityCtl.list.mockResolvedValue({
      status: 'ok',
      data: [
        { at: 1796118479828, kind: 'insert' },
        { at: 1796118462637, kind: 'insert' },
      ],
    });

    const result = await repairUndatedTimestamps();

    const note = docHolder.doc.getMap('notes').get('n1');
    expect(note.get('createdAt')).toBe(1796118462637);
    expect(note.get('updatedAt')).toBe(1796118479828);
    expect(result).toEqual({ repaired: 1, failed: 0 });
  });

  it('leaves a real date alone and asks the log only for the undated note', async () => {
    seedNote('good', { createdAt: 1796911317373, updatedAt: 1796911317373 });
    seedNote('bad', { createdAt: 822106459 });
    activityCtl.list.mockResolvedValue({ status: 'ok', data: [{ at: 1796118479828 }] });

    await repairUndatedTimestamps();

    expect(docHolder.doc.getMap('notes').get('good').get('createdAt')).toBe(1796911317373);
    expect(activityCtl.list).toHaveBeenCalledTimes(1);
    expect(activityCtl.list).toHaveBeenCalledWith('bad', 200, null);
  });

  it('leaves a note with no activity as it is', async () => {
    seedNote('empty', { createdAt: 822106459 });
    activityCtl.list.mockResolvedValue({ status: 'ok', data: [] });

    const result = await repairUndatedTimestamps();

    expect(docHolder.doc.getMap('notes').get('empty').get('createdAt')).toBe(822106459);
    expect(result).toEqual({ repaired: 0, failed: 0 });
  });
});

describe('repairLegacyTimestamps', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    docHolder.doc = new Y.Doc();
  });

  it('rewrites a note timestamp stored in seconds and keeps a millisecond one', async () => {
    seedNote('n1', { createdAt: 1531324678, updatedAt: 1796911317373 });

    const result = await repairLegacyTimestamps();

    const note = docHolder.doc.getMap('notes').get('n1');
    expect(note.get('createdAt')).toBe(1531324678000);
    expect(new Date(note.get('createdAt')).getUTCFullYear()).toBe(2018);
    expect(note.get('updatedAt')).toBe(1796911317373);
    expect(result).toEqual({ repaired: 1, failed: 0 });
  });

  it('normalizes microseconds and leaves a sentinel or a counter alone', async () => {
    seedNote('n1', { createdAt: 1796911317373000 });
    seedNote('n2', { createdAt: 0, updatedAt: 42 });

    const result = await repairLegacyTimestamps();

    const notes = docHolder.doc.getMap('notes');
    expect(notes.get('n1').get('createdAt')).toBe(1796911317373);
    expect(notes.get('n2').get('createdAt')).toBe(0);
    expect(notes.get('n2').get('updatedAt')).toBe(42);
    expect(result).toEqual({ repaired: 1, failed: 0 });
  });

  it('is idempotent: a second run rewrites nothing', async () => {
    seedNote('n1', { createdAt: 1531324678 });

    await repairLegacyTimestamps();
    const second = await repairLegacyTimestamps();

    expect(second).toEqual({ repaired: 0, failed: 0 });
    expect(docHolder.doc.getMap('notes').get('n1').get('createdAt')).toBe(1531324678000);
  });

  it('leaves a note without timestamps untouched', async () => {
    seedNote('n1', { title: 'no dates' });

    const result = await repairLegacyTimestamps();

    expect(result).toEqual({ repaired: 0, failed: 0 });
    expect(docHolder.doc.getMap('notes').get('n1').has('createdAt')).toBe(false);
  });
});

describe('hasImplausibleNoteTimestamps', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    docHolder.doc = new Y.Doc();
  });

  it('is false when every stored date is a real millisecond date', () => {
    seedNote('good', { createdAt: 1796911317373, updatedAt: 1796911317373 });
    expect(hasImplausibleNoteTimestamps()).toBe(false);
  });

  it('detects the 1914–2033 values the legacy import wrote', () => {
    seedNote('old', { createdAt: -1667623043000, updatedAt: 1796911317373 });
    expect(hasImplausibleNoteTimestamps()).toBe(true);
  });

  it('detects a missing or unusable date so a later pass can still repair it', () => {
    seedNote('missing', { createdAt: 1796911317373 });
    expect(hasImplausibleNoteTimestamps()).toBe(true);
    docHolder.doc = new Y.Doc();
    seedNote('undated', { createdAt: 822106459, updatedAt: 1796911317373 });
    expect(hasImplausibleNoteTimestamps()).toBe(true);
  });
});

// C-76: the version 4 import wrote values that are not a unit mistake — on the
// reporter's vault 233 of 284 notes read 1914–2033, 162 of them negative, and
// none of them matches anything in the version 4 store (not even permuted, within
// ±2 ms). So they cannot be normalized; they are replaced from the legacy store,
// which still holds the real millisecond dates for the same note ids.
describe('repairImportedTimestamps', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    docHolder.doc = new Y.Doc();
  });

  it('restores the dates the version 4 store still carries', async () => {
    seedNote('e57rlT5msvV3I681aYZsK', {
      createdAt: -1667623043000,
      updatedAt: -2088825038000,
    });
    seedNote('5mDM7PIn4pRPV81bxtL9Z', {
      createdAt: 808562138,
      updatedAt: 1101897390000,
    });

    const result = await repairImportedTimestamps({
      e57rlT5msvV3I681aYZsK: {
        createdAt: 1694844458877,
        updatedAt: 1767437700914,
      },
      '5mDM7PIn4pRPV81bxtL9Z': {
        createdAt: 1690477927720,
        updatedAt: 1690478074279,
      },
    });

    const notes = docHolder.doc.getMap('notes');
    expect(notes.get('e57rlT5msvV3I681aYZsK').get('createdAt')).toBe(
      1694844458877,
    );
    expect(notes.get('e57rlT5msvV3I681aYZsK').get('updatedAt')).toBe(
      1767437700914,
    );
    expect(notes.get('5mDM7PIn4pRPV81bxtL9Z').get('createdAt')).toBe(
      1690477927720,
    );
    // Its `updatedAt` is 2004-12-01, a plausible date: left alone rather than
    // replaced by the older legacy value (C-78).
    expect(notes.get('5mDM7PIn4pRPV81bxtL9Z').get('updatedAt')).toBe(
      1101897390000,
    );
    expect(result).toEqual({ repaired: 3, unmatched: 0, failed: 0 });
  });

  it('leaves a note the legacy store does not know, and counts it', async () => {
    seedNote('made-in-v5', { createdAt: -1739186904000 });

    const result = await repairImportedTimestamps({});

    expect(
      docHolder.doc.getMap('notes').get('made-in-v5').get('createdAt'),
    ).toBe(-1739186904000);
    expect(result).toEqual({ repaired: 0, unmatched: 1, failed: 0 });
  });

  it('ignores an implausible legacy value instead of writing it', async () => {
    seedNote('n1', { createdAt: -1667623043000 });

    const result = await repairImportedTimestamps({
      n1: { createdAt: 0, updatedAt: 999 },
    });

    expect(docHolder.doc.getMap('notes').get('n1').get('createdAt')).toBe(
      -1667623043000,
    );
    expect(result.repaired).toBe(0);
  });

  it('is idempotent: a second run rewrites nothing', async () => {
    seedNote('n1', { createdAt: -1667623043000 });
    const legacy = {
      n1: { createdAt: 1694844458877, updatedAt: 1767437700914 },
    };

    await repairImportedTimestamps(legacy);
    const second = await repairImportedTimestamps(legacy);

    expect(second.repaired).toBe(0);
    expect(second.unmatched).toBe(0);
  });

  it('never replaces a good date with the older legacy one', async () => {
    // C-78: the repair used to rewrite every difference, so on each start the
    // older legacy date went back over a good newer one — a note from days ago
    // slid to years. Only an implausible current value is replaced now.
    seedNote('fresh', { createdAt: 1796986577625, updatedAt: 1796986577625 });
    const legacy = {
      fresh: { createdAt: 1694844458877, updatedAt: 1694844458877 },
    };

    const result = await repairImportedTimestamps(legacy);

    const note = docHolder.doc.getMap('notes').get('fresh');
    expect(note.get('createdAt')).toBe(1796986577625);
    expect(note.get('updatedAt')).toBe(1796986577625);
    expect(result.repaired).toBe(0);
  });

  it('fails closed when the workspace doc cannot be loaded', async () => {
    docHolder.doc = null;
    const result = await repairImportedTimestamps({
      n1: { createdAt: 1694844458877 },
    });
    expect(result.failed).toBe(1);
    expect(result.repaired).toBe(0);
  });
});

// C-76, at the import itself: `seedWorkspaceDocFromData` used to copy the
// legacy date verbatim, so a store that carried seconds put 1970 in the doc for
// good. This is the one place the import writes a date.
describe('seedWorkspaceDocFromData dates', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    docHolder.doc = new Y.Doc();
  });

  it('reads a legacy date in seconds as seconds and keeps milliseconds', async () => {
    await seedWorkspaceDocFromData(
      {
        a: { id: 'a', title: 'A', createdAt: 1531324678, updatedAt: 1694844458877 },
      },
      {},
      [],
      {},
      {},
      {},
      new Set(),
    );

    const note = docHolder.doc.getMap('notes').get('a');
    expect(note.get('createdAt')).toBe(1531324678000);
    expect(note.get('updatedAt')).toBe(1694844458877);
    expect(new Date(note.get('createdAt')).getUTCFullYear()).toBe(2018);
  });

  it('drops a legacy date that cannot be a real note date', async () => {
    await seedWorkspaceDocFromData(
      {
        b: { id: 'b', createdAt: 856217130, updatedAt: 1796986577625 },
        c: { id: 'c', createdAt: '95500', updatedAt: -1667623043000 },
      },
      {},
      [],
      {},
      {},
      {},
      new Set(),
    );

    const notes = docHolder.doc.getMap('notes');
    // 856217130 seconds is 1997, an implausible note date: not stored.
    expect(notes.get('b').has('createdAt')).toBe(false);
    expect(notes.get('b').get('updatedAt')).toBe(1796986577625);
    expect(notes.get('c').has('createdAt')).toBe(false);
    expect(notes.get('c').has('updatedAt')).toBe(false);
  });
});
