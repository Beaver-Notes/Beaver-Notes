import { describe, it, expect, vi, beforeEach } from 'vitest';
import * as Y from 'yjs';

const { docHolder, hooks } = vi.hoisted(() => ({
  docHolder: { doc: null },
  hooks: { onCreate: null },
}));

// Mirrors the real meta-doc singleton: the persist handler is attached when the
// doc is first created, which is exactly the seam this repair writes through.
vi.mock('@/lib/yjs/meta-doc.js', () => ({
  getWorkspaceDoc: () => {
    if (!docHolder.doc) {
      docHolder.doc = new Y.Doc();
      hooks.onCreate?.(docHolder.doc);
    }
    return docHolder.doc;
  },
  META_DOC_ID: 'meta',
  onWorkspaceDocCreate: (cb) => {
    hooks.onCreate = cb;
  },
}));
vi.mock('@/lib/native/yjs.js', () => ({
  appendUpdate: vi.fn().mockResolvedValue(undefined),
  getSnapshot: vi.fn().mockResolvedValue(null),
  getUpdates: vi.fn().mockResolvedValue([]),
  getSnapshots: vi.fn().mockResolvedValue({}),
  appendBatch: vi.fn().mockResolvedValue(undefined),
  undecodableSnapshotIds: vi.fn(() => new Set()),
}));
vi.mock('@/utils/sync/pending-writes.js', () => ({ queueSyncWrite: vi.fn() }));
vi.mock('@/lib/yjs/shared.js', () => ({
  registerActiveDoc: vi.fn(),
  isPendingNoteMeta: vi.fn(() => false),
}));
vi.mock('@/lib/yjs/helpers.js', () => ({
  getDeviceId: () => 'device',
  toUint8Array: (d) => d,
  yMapToObj: (map) => {
    const out = {};
    for (const [k, v] of map.entries()) out[k] = v;
    return out;
  },
  objToYMap: (obj) => {
    const map = new Y.Map();
    for (const [key, value] of Object.entries(obj)) map.set(key, value);
    return map;
  },
}));
vi.mock('@/lib/sync/ws-sync', () => ({
  getWsSync: () => ({ leaveNoteRoom: vi.fn() }),
  setRoomKey: vi.fn(),
  buildMetaRoomName: vi.fn(),
  fireAndLog: vi.fn(),
}));
vi.mock('@/store/workspace', () => ({ useWorkspaceStore: () => ({ activeId: 'ws' }) }));
vi.mock('@/store/folder', () => ({
  useFolderStore: () => ({ data: {}, _rebuildIndex: vi.fn() }),
}));
vi.mock('@/store/label', () => ({ useLabelStore: () => ({ data: [], colors: {} }) }));
vi.mock('@/store/note', () => ({ useNoteStore: () => ({ data: {}, deletedIds: {} }) }));
vi.mock('@/store/note/index', () => ({
  saveNote: vi.fn(),
  syncSearchIndex: vi.fn(),
  isSearchIndexCurrent: vi.fn(() => false),
}));
vi.mock('@/lib/api/workspaces', () => ({
  getWorkspaceKey: vi.fn(),
  getCachedWorkspaceKey: vi.fn(() => null),
  getCachedWorkspacePreviousKeys: vi.fn(() => []),
  recoverWorkspaceKeyHex: vi.fn(),
}));
vi.mock('@/utils/sync/shared-keys', () => ({
  registerSharedSyncKey: vi.fn(),
  registerWsKeyForNotes: vi.fn(async () => {}),
  setActiveWsKey: vi.fn(),
  getActiveWsKey: vi.fn(() => null),
}));
vi.mock('@/utils/logger', () => ({
  logger: { warn: vi.fn(), error: vi.fn(), info: vi.fn() },
}));
vi.mock('@/utils/crypto/identity', () => ({ loadOrCreateIdentity: vi.fn() }));
vi.mock('@/utils/crypto/note-key', () => ({ unwrapNoteKey: vi.fn() }));

import { repairLegacyTimestamps } from '@/lib/yjs/workspace-doc.js';
import { flushPendingMetaUpdates } from '@/lib/yjs/workspace-doc.js';
import { getWorkspaceDoc } from '@/lib/yjs/meta-doc.js';
import { appendUpdate } from '@/lib/native/yjs.js';
import { queueSyncWrite } from '@/utils/sync/pending-writes.js';

describe('repairLegacyTimestamps persistence', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    docHolder.doc = null;
    appendUpdate.mockResolvedValue(undefined);
  });

  it('writes the corrected value through the meta persist path, so a reopen sees milliseconds', async () => {
    const doc = getWorkspaceDoc();
    const yNote = new Y.Map();
    yNote.set('id', 'n1');
    yNote.set('title', 'from 2018');
    yNote.set('createdAt', 1531324678);
    yNote.set('updatedAt', 1796911317373);
    doc.getMap('notes').set('n1', yNote);
    // The state as it sits on disk before the repair.
    const onDisk = Y.encodeStateAsUpdate(doc);

    const result = await repairLegacyTimestamps();
    await flushPendingMetaUpdates();

    expect(result).toEqual({ repaired: 1, failed: 0 });
    expect(appendUpdate).toHaveBeenCalled();
    // Replay what was persisted onto the pre-repair snapshot: this is what the
    // next boot loads, so it must already read as milliseconds.
    const reopened = new Y.Doc();
    Y.applyUpdate(reopened, onDisk);
    for (const call of appendUpdate.mock.calls) {
      expect(call[0]).toBe('meta');
      Y.applyUpdate(reopened, call[1]);
    }
    const note = reopened.getMap('notes').get('n1');
    expect(note.get('createdAt')).toBe(1531324678000);
    expect(note.get('updatedAt')).toBe(1796911317373);
    expect(queueSyncWrite).toHaveBeenCalledWith('meta');
  });

  it('writes nothing when every timestamp is already milliseconds', async () => {
    const doc = getWorkspaceDoc();
    const yNote = new Y.Map();
    yNote.set('id', 'n1');
    yNote.set('createdAt', 1796911317373);
    doc.getMap('notes').set('n1', yNote);
    // Seeding the note is itself a local meta write; only the repair's writes
    // are of interest here.
    await flushPendingMetaUpdates();
    vi.clearAllMocks();

    const result = await repairLegacyTimestamps();
    await flushPendingMetaUpdates();

    expect(result).toEqual({ repaired: 0, failed: 0 });
    expect(appendUpdate).not.toHaveBeenCalled();
    expect(queueSyncWrite).not.toHaveBeenCalled();
  });
});
