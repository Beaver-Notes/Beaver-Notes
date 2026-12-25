import { beforeEach, describe, expect, it, vi } from 'vitest';
import { createPinia, setActivePinia } from 'pinia';
import * as Y from 'yjs';

// One device can hold two workspaces with the same notes: the local one the
// user had before an account, and the copy an older build made into that
// account. This is the one place that resolves a pair like that, and these
// cases pin the three things that made the old arrangement unreliable:
//   * the question is asked once per pair, whatever path the app arrived by;
//   * an unanswered question is not an answer (the app quitting must not close
//     the pair for good);
//   * nothing is archived while a copy that may hold an edit is still unread.
const {
  localMeta,
  activeDoc,
  store,
  compareSpy,
  mergedSpy,
  markMergedSpy,
  markCopiedSpy,
  archiveSpy,
  snapshotsSpy,
  appendSpy,
  seedSpy,
  confirmSpy,
  alertSpy,
  progressState,
} = vi.hoisted(() => ({
  localMeta: { value: null },
  activeDoc: { value: null },
  store: { workspaces: [], retrieve: vi.fn(async () => {}) },
  compareSpy: vi.fn(),
  mergedSpy: vi.fn(async () => false),
  markMergedSpy: vi.fn(async () => {}),
  markCopiedSpy: vi.fn(async () => {}),
  archiveSpy: vi.fn(async () => {}),
  snapshotsSpy: vi.fn(async () => ({})),
  appendSpy: vi.fn(async () => 0),
  seedSpy: vi.fn(async () => ({ seededNotes: 0 })),
  confirmSpy: vi.fn(),
  alertSpy: vi.fn(),
  progressState: { status: 'idle', phase: '', message: '' },
}));

vi.mock('@/store/workspace', () => ({ useWorkspaceStore: () => store }));
vi.mock('@/lib/native/workspaces', () => ({
  compareLocalWorkspaces: compareSpy,
  localNotesMerged: mergedSpy,
  markLocalNotesMerged: markMergedSpy,
  markLocalNotesCopied: markCopiedSpy,
  archiveLocalWorkspace: archiveSpy,
}));
vi.mock('@/lib/native/yjs', () => ({
  getWorkspaceSnapshots: snapshotsSpy,
  appendBatch: appendSpy,
}));
vi.mock('@/lib/yjs/helpers', () => ({ getDeviceId: () => 'dev-1' }));
vi.mock('@/lib/yjs/meta-doc', async (importOriginal) => {
  const actual = await importOriginal();
  return { ...actual, getWorkspaceDoc: () => activeDoc.value };
});
vi.mock('@/lib/yjs/meta-store', () => ({
  seedWorkspaceDocFromData: seedSpy,
  writeStoresFromWorkspace: vi.fn(async () => {}),
}));
vi.mock('@/utils/sync/rust-shim', () => ({ kickRustSync: vi.fn() }));
vi.mock('@/store/sync-progress', () => ({
  useSyncProgressStore: () => progressState,
}));
vi.mock('@/lib/dialog', () => ({
  useDialog: () => ({ confirm: confirmSpy, alert: alertSpy }),
}));

import { resolveWorkspaceTwins } from '@/lib/workspace-twins';

/** A workspace doc's `notes`/`folders`/`labels` as the app stores them. */
function buildDoc({ notes = {}, folders = {}, labels = [], colors = {} } = {}) {
  const doc = new Y.Doc();
  const yNotes = doc.getMap('notes');
  for (const [id, fields] of Object.entries(notes)) {
    const entry = new Y.Map();
    for (const [key, value] of Object.entries(fields)) entry.set(key, value);
    yNotes.set(id, entry);
  }
  const yFolders = doc.getMap('folders');
  for (const [id, fields] of Object.entries(folders)) {
    const entry = new Y.Map();
    for (const [key, value] of Object.entries(fields)) entry.set(key, value);
    yFolders.set(id, entry);
  }
  if (labels.length) doc.getArray('labels').insert(0, labels);
  const yColors = doc.getMap('labelColors');
  for (const [key, value] of Object.entries(colors)) yColors.set(key, value);
  return { doc, snapshot: Y.encodeStateAsUpdate(doc) };
}

const LOCAL = { id: 'default', name: 'Default', local: true };
const CLOUD = { id: 'w-personal', name: 'Personal', role: 'owner', orgId: null };

describe('one device holding two copies of the same notes', () => {
  beforeEach(() => {
    setActivePinia(createPinia());
    vi.clearAllMocks();
    Object.assign(progressState, { status: 'idle', phase: '', message: '' });
    store.workspaces = [CLOUD, LOCAL];
    mergedSpy.mockResolvedValue(false);
    confirmSpy.mockReset();
    compareSpy.mockResolvedValue({
      localId: 'default',
      cloudId: 'w-personal',
      localOnly: [],
      cloudOnly: [],
      shared: 0,
    });
    // The account's workspace, open now, is empty unless a case says otherwise.
    activeDoc.value = buildDoc().doc;
    localMeta.value = buildDoc({ notes: {} }).snapshot;
    snapshotsSpy.mockImplementation(async (id, ids) => {
      if (id !== 'default') return {};
      const out = {};
      for (const noteId of ids) {
        // 'meta' is the workspace doc; every other id is a note body.
        out[noteId] = noteId === 'meta' ? localMeta.value : new Uint8Array([1, 2, 3]);
      }
      return out;
    });
  });

  it('asks once, brings the notes over, and retires the extra copy', async () => {
    compareSpy.mockResolvedValue({
      localId: 'default',
      cloudId: 'w-personal',
      localOnly: [{ id: 'n1', title: 'Before the account' }],
      cloudOnly: [],
      shared: 0,
    });
    localMeta.value = buildDoc({
      notes: {
        n1: { id: 'n1', title: 'Before the account', folderId: 'f1', labels: ['work'], updatedAt: 5 },
      },
      folders: { f1: { id: 'f1', name: 'Ideas', parentId: null } },
      labels: ['work'],
      colors: { work: '#ff0000' },
    }).snapshot;
    confirmSpy.mockImplementation(async (options) => {
      expect(options.title).toBe('Bring these notes into your account?');
      expect(options.body).toContain('1 note');
      expect(options.okText).toBe('Bring them over');
      await options.onConfirm();
    });

    const result = await resolveWorkspaceTwins({ reason: 'test' });

    expect(result.resolved).toBe(1);
    expect(confirmSpy).toHaveBeenCalledTimes(1);
    // Bodies as stored bytes, no decryption, so a locked note stays locked.
    expect(appendSpy).toHaveBeenCalledWith(['n1'], [new Uint8Array([1, 2, 3])], ['dev-1']);
    // The note arrives inside its folder, wearing its label.
    expect(Object.keys(seedSpy.mock.calls[0][0])).toEqual(['n1']);
    expect(Object.keys(seedSpy.mock.calls[0][1])).toEqual(['f1']);
    expect(seedSpy.mock.calls[0][2]).toEqual(['work']);
    expect(seedSpy.mock.calls[0][3]).toEqual({ work: '#ff0000' });
    // Answered and retired: the pair is closed for good, both markers written.
    expect(markMergedSpy).toHaveBeenCalledWith('default');
    expect(markCopiedSpy).toHaveBeenCalledWith('default');
    expect(archiveSpy).toHaveBeenCalledWith('default');
    // The switcher is rebuilt from the registry, so the retired copy is gone
    // from the list without waiting for a relaunch.
    expect(store.retrieve).toHaveBeenCalled();
  });

  it('shows the merge progress while carrying notes over', async () => {
    compareSpy.mockResolvedValue({
      localId: 'default',
      cloudId: 'w-personal',
      localOnly: [{ id: 'n1', title: 'Before the account' }],
      cloudOnly: [],
      shared: 0,
    });
    const seen = [];
    snapshotsSpy.mockImplementation(async (id, ids) => {
      seen.push({ ...progressState });
      if (id !== 'default') return {};
      const out = {};
      for (const noteId of ids) {
        out[noteId] = noteId === 'meta' ? localMeta.value : new Uint8Array([1, 2, 3]);
      }
      return out;
    });
    confirmSpy.mockImplementation(async (options) => {
      await options.onConfirm();
    });

    await resolveWorkspaceTwins({ reason: 'test' });

    expect(seen).toContainEqual({
      status: 'syncing',
      phase: 'merge',
      message: 'Bringing your notes over…',
    });
    expect(progressState).toEqual({ status: 'idle', phase: '', message: '' });
  });

  it('clears the merge progress when bringing notes over fails', async () => {
    compareSpy.mockResolvedValue({
      localId: 'default',
      cloudId: 'w-personal',
      localOnly: [{ id: 'n1', title: 'Only here' }],
      cloudOnly: [],
      shared: 0,
    });
    snapshotsSpy.mockResolvedValue({});
    confirmSpy.mockImplementation(async (options) => {
      await options.onConfirm();
    });

    await resolveWorkspaceTwins({ reason: 'test' });

    expect(progressState).toEqual({ status: 'idle', phase: '', message: '' });
  });

  it('shows why the notes could not be brought over', async () => {
    compareSpy.mockResolvedValue({
      localId: 'default',
      cloudId: 'w-personal',
      localOnly: [{ id: 'n1', title: 'Only here' }],
      cloudOnly: [],
      shared: 0,
    });
    snapshotsSpy.mockResolvedValue({});
    confirmSpy.mockImplementation(async (options) => {
      await options.onConfirm();
    });

    await resolveWorkspaceTwins({ reason: 'test' });

    expect(alertSpy).toHaveBeenCalledWith(
      expect.objectContaining({
        title: 'Could not bring the notes over',
        body: 'The notes could not be read from this device.',
      }),
    );
  });

  it('keeps both when the user declines, and never asks about that pair again', async () => {
    compareSpy.mockResolvedValue({
      localId: 'default',
      cloudId: 'w-personal',
      localOnly: [{ id: 'n1', title: 'Stays here' }],
      cloudOnly: [],
      shared: 0,
    });
    localMeta.value = buildDoc({ notes: { n1: { id: 'n1', title: 'Stays here' } } }).snapshot;
    confirmSpy.mockImplementation(async (options) => {
      await options.onCancel();
    });

    await resolveWorkspaceTwins({ reason: 'test' });

    expect(appendSpy).not.toHaveBeenCalled();
    expect(archiveSpy).not.toHaveBeenCalled();
    expect(markCopiedSpy).not.toHaveBeenCalled();
    // The answer is recorded, so the next run does not reopen the question.
    expect(markMergedSpy).toHaveBeenCalledWith('default');

    mergedSpy.mockResolvedValue(true);
    confirmSpy.mockClear();
    await resolveWorkspaceTwins({ reason: 'test' });
    expect(confirmSpy).not.toHaveBeenCalled();
  });

  it('does not close the pair when the app quits on the dialog', async () => {
    compareSpy.mockResolvedValue({
      localId: 'default',
      cloudId: 'w-personal',
      localOnly: [{ id: 'n1', title: 'Unsure' }],
      cloudOnly: [],
      shared: 0,
    });
    localMeta.value = buildDoc({ notes: { n1: { id: 'n1', title: 'Unsure' } } }).snapshot;
    // The dialog closes without an answer (window gone, dialog replaced): the
    // promise never settles, so nothing may be recorded.
    confirmSpy.mockImplementation(async () => {});

    const pending = resolveWorkspaceTwins({ reason: 'test' });
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(markMergedSpy).not.toHaveBeenCalled();
    expect(archiveSpy).not.toHaveBeenCalled();
    // Answer it late: a dialog that was dismissed and reopened elsewhere must
    // still be able to settle, or the guard would block every later run.
    const options = confirmSpy.mock.calls[0][0];
    options.onCancel();
    await pending;
  });

  it('retires a copy that holds nothing the account lacks, without asking', async () => {
    localMeta.value = buildDoc({ notes: { n1: { id: 'n1', title: 'Same', updatedAt: 5 } } }).snapshot;
    activeDoc.value = buildDoc({ notes: { n1: { id: 'n1', title: 'Same', updatedAt: 9 } } }).doc;
    compareSpy.mockResolvedValue({
      localId: 'default',
      cloudId: 'w-personal',
      localOnly: [],
      cloudOnly: [],
      shared: 1,
    });

    const result = await resolveWorkspaceTwins({ reason: 'test' });

    expect(confirmSpy).not.toHaveBeenCalled();
    expect(archiveSpy).toHaveBeenCalledWith('default');
    expect(result.resolved).toBe(1);
  });

  it('brings a shared note whose local copy is newer than the account’s', async () => {
    localMeta.value = buildDoc({ notes: { n1: { id: 'n1', title: 'Edited here', updatedAt: 20 } } }).snapshot;
    activeDoc.value = buildDoc({ notes: { n1: { id: 'n1', title: 'Old copy', updatedAt: 10 } } }).doc;
    compareSpy.mockResolvedValue({
      localId: 'default',
      cloudId: 'w-personal',
      localOnly: [],
      cloudOnly: [],
      shared: 1,
    });
    confirmSpy.mockImplementation(async (options) => {
      await options.onConfirm();
    });

    await resolveWorkspaceTwins({ reason: 'test' });

    expect(appendSpy).toHaveBeenCalledWith(['n1'], [new Uint8Array([1, 2, 3])], ['dev-1']);
    // A shared note whose local copy is newer carries its metadata too, merged
    // into the existing account note instead of silently keeping the stale one.
    expect(Object.keys(seedSpy.mock.calls[0][0])).toEqual(['n1']);
    expect(seedSpy.mock.calls[0][0].n1.title).toBe('Edited here');
    expect(seedSpy.mock.calls[0][7]).toEqual({ mergeExistingNotes: true });
  });

  it('never archives a workspace whose meta cannot be read', async () => {
    // No meta doc: the notes are only in note_content, so whether an edit is
    // still missing cannot be known. Leave the pair open rather than guess.
    snapshotsSpy.mockImplementation(async () => ({}));
    compareSpy.mockResolvedValue({
      localId: 'default',
      cloudId: 'w-personal',
      localOnly: [],
      cloudOnly: [],
      shared: 3,
    });

    await resolveWorkspaceTwins({ reason: 'test' });

    expect(archiveSpy).not.toHaveBeenCalled();
    expect(markMergedSpy).not.toHaveBeenCalled();
    expect(confirmSpy).not.toHaveBeenCalled();
  });

  it('waits for the account workspace instead of recording a decision without one', async () => {
    // Boot order: the local copy is known, the account's list has not arrived.
    store.workspaces = [LOCAL];
    localMeta.value = buildDoc({ notes: { n1: { id: 'n1', title: 'Only here' } } }).snapshot;

    await resolveWorkspaceTwins({ reason: 'test' });

    expect(compareSpy).not.toHaveBeenCalled();
    expect(markMergedSpy).not.toHaveBeenCalled();
    expect(confirmSpy).not.toHaveBeenCalled();
  });

  it('never merges into a team workspace', async () => {
    // The user owns a team workspace too; their personal notes must not land in
    // a space their colleagues read.
    const team = { id: 'w-team', name: 'Studio', role: 'owner', orgId: 'o1' };
    store.workspaces = [team, LOCAL];
    localMeta.value = buildDoc({ notes: { n1: { id: 'n1', title: 'Mine' } } }).snapshot;

    await resolveWorkspaceTwins({ reason: 'test' });

    expect(compareSpy).not.toHaveBeenCalled();
    expect(appendSpy).not.toHaveBeenCalled();
    expect(archiveSpy).not.toHaveBeenCalled();
  });

  it('asks nothing and does nothing with no local copy on the device', async () => {
    store.workspaces = [CLOUD];

    const result = await resolveWorkspaceTwins({ reason: 'test' });

    expect(result.skipped).toBe('no-local');
    expect(compareSpy).not.toHaveBeenCalled();
  });
});
