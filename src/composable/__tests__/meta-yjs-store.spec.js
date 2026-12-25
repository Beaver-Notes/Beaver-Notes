import { describe, it, expect, vi, beforeEach } from 'vitest';
import * as Y from 'yjs';

const { folderStoreMock, labelStoreMock, noteStoreMock, docHolder, nativeCtl, searchCtl } =
  vi.hoisted(() => {
    const folderStoreMock = { data: {}, deletedIds: {}, _rebuildIndex: vi.fn() };
    const labelStoreMock = { data: [], colors: {} };
    const noteStoreMock = { data: {}, deletedIds: {}, rebuildFolderCounts: vi.fn() };
    const docHolder = { doc: null };
    const nativeCtl = { getSnapshots: vi.fn() };
    const searchCtl = { sync: vi.fn() };
    return { folderStoreMock, labelStoreMock, noteStoreMock, docHolder, nativeCtl, searchCtl };
  });

vi.mock('@/lib/native/yjs.js', () => ({
  getSnapshots: (...a) => nativeCtl.getSnapshots(...a),
  appendBatch: vi.fn(),
  undecodableSnapshotIds: vi.fn(() => new Set()),
}));
vi.mock('@/store/folder', () => ({ useFolderStore: () => folderStoreMock }));
vi.mock('@/store/label', () => ({ useLabelStore: () => labelStoreMock }));
vi.mock('@/store/note', () => ({ useNoteStore: () => noteStoreMock }));
vi.mock('@/store/workspace.ts', () => ({ useWorkspaceStore: () => ({ activeId: null }) }));
vi.mock('@/store/note/index', () => ({
  saveNote: vi.fn(),
  syncSearchIndex: (...a) => searchCtl.sync(...a),
  isSearchIndexCurrent: vi.fn(() => false),
}));
vi.mock('@/lib/yjs/meta-doc.js', () => ({ getWorkspaceDoc: () => docHolder.doc }));
// The preview loader writes the built preview back through this module; the
// real one pulls the whole workspace doc graph, which the projection suite does
// not exercise.
vi.mock('@/lib/yjs/workspace-doc.js', () => ({ syncNoteMeta: vi.fn() }));

import { writeStoresFromWorkspace } from '@/lib/yjs/meta-store.js';

function seedDoc() {
  const doc = new Y.Doc();
  const folder = new Y.Map();
  folder.set('name', 'Work');
  folder.set('parentId', null);
  doc.getMap('folders').set('folder-1', folder);

  doc.getArray('labels').push(['alpha', 'beta']);
  doc.getMap('labelColors').set('alpha', '#112233');

  const note = new Y.Map();
  note.set('id', 'note-1');
  note.set('title', 'Seeded note');
  note.set('folderId', 'folder-1');
  note.set('updatedAt', 1000);
  doc.getMap('notes').set('note-1', note);

  docHolder.doc = doc;
}

function seedNoteStore(id) {
  noteStoreMock.data[id] = {
    id,
    content: { type: 'doc', content: [] },
    cardPreview: { blocks: [], hasMore: false, mediaCount: 0, visibleMediaCount: 0 },
  };
}

beforeEach(() => {
  nativeCtl.getSnapshots.mockReset();
  nativeCtl.getSnapshots.mockResolvedValue({});
  searchCtl.sync.mockReset();
  folderStoreMock.data = {};
  folderStoreMock.deletedIds = {};
  folderStoreMock._rebuildIndex.mockClear();
  labelStoreMock.data = [];
  labelStoreMock.colors = {};
  noteStoreMock.data = {};
  noteStoreMock.deletedIds = {};
  noteStoreMock.rebuildFolderCounts.mockClear();
});

describe('writeStoresFromWorkspace incremental folder/label rebuilds', () => {
  it('initial hydration (no flags) rebuilds folders and labels', async () => {
    seedDoc();
    await writeStoresFromWorkspace();

    expect(folderStoreMock.data['folder-1']).toBeDefined();
    expect(folderStoreMock.data['folder-1'].name).toBe('Work');
    expect(folderStoreMock._rebuildIndex).toHaveBeenCalled();
    expect(labelStoreMock.data).toEqual(['alpha', 'beta']);
    expect(labelStoreMock.colors).toEqual({ alpha: '#112233' });
    expect(noteStoreMock.data['note-1']).toBeDefined();
  });

  it('re-indexes a note whose preview is rebuilt from its snapshot (S-4)', async () => {
    seedDoc();

    // No store entry and no persisted preview: the projection has to load the
    // note's snapshot to build one.
    const contentDoc = new Y.Doc();
    const fragment = contentDoc.getXmlFragment('content');
    const paragraph = new Y.XmlElement('paragraph');
    const text = new Y.XmlText();
    text.insert(0, 'Fresh body text');
    paragraph.insert(0, [text]);
    fragment.insert(0, [paragraph]);

    const note = new Y.Map();
    note.set('id', 'note-2');
    note.set('title', 'Edited note');
    note.set('updatedAt', 2000);
    docHolder.doc.getMap('notes').set('note-2', note);
    nativeCtl.getSnapshots.mockResolvedValue({
      'note-2': Y.encodeStateAsUpdate(contentDoc),
    });

    await writeStoresFromWorkspace(new Set(['note-2']));

    expect(noteStoreMock.data['note-2'].searchText).toContain('Fresh body text');
    expect(searchCtl.sync).toHaveBeenCalledWith(
      expect.objectContaining({ id: 'note-2' }),
    );
    contentDoc.destroy();
  });

  it('a note-only change does not touch folders or labels', async () => {
    seedDoc();
    await writeStoresFromWorkspace();
    seedNoteStore('note-1');

    const folderDataRef = folderStoreMock.data;
    const labelDataRef = labelStoreMock.data;
    folderStoreMock._rebuildIndex.mockClear();

    const changedNote = new Y.Map();
    changedNote.set('id', 'note-1');
    changedNote.set('title', 'Renamed title');
    changedNote.set('folderId', 'folder-1');
    docHolder.doc.getMap('notes').set('note-1', changedNote);

    await writeStoresFromWorkspace(new Set(['note-1']), {
      folders: false,
      labels: false,
      labelColors: false,
      deleted: false,
    });

    expect(folderStoreMock.data).toBe(folderDataRef);
    expect(labelStoreMock.data).toBe(labelDataRef);
    expect(folderStoreMock._rebuildIndex).not.toHaveBeenCalled();
    expect(noteStoreMock.data['note-1'].title).toBe('Renamed title');
  });

  it('a folder change rebuilds folders only', async () => {
    seedDoc();
    await writeStoresFromWorkspace();
    seedNoteStore('note-1');

    const labelDataRef = labelStoreMock.data;

    docHolder.doc.getMap('folders').get('folder-1').set('name', 'Renamed folder');

    await writeStoresFromWorkspace(new Set(), {
      folders: true,
      labels: false,
      labelColors: false,
      deleted: false,
    });

    expect(folderStoreMock.data['folder-1'].name).toBe('Renamed folder');
    expect(folderStoreMock._rebuildIndex).toHaveBeenCalled();
    expect(labelStoreMock.data).toBe(labelDataRef);
  });

  it('a label change rebuilds labels only', async () => {
    seedDoc();
    await writeStoresFromWorkspace();
    seedNoteStore('note-1');

    const folderDataRef = folderStoreMock.data;

    docHolder.doc.getArray('labels').push(['gamma']);

    await writeStoresFromWorkspace(new Set(), {
      folders: false,
      labels: true,
      labelColors: false,
      deleted: false,
    });

    expect(labelStoreMock.data).toEqual(['alpha', 'beta', 'gamma']);
    expect(folderStoreMock.data).toBe(folderDataRef);
  });
});

describe('seedWorkspaceDocFromData (frontend-led import)', () => {
  beforeEach(() => {
    docHolder.doc = new Y.Doc();
  });

  it('seeds note meta, folders, labels and colors; skips deleted ids without tombstone maps', async () => {
    const { seedWorkspaceDocFromData } = await import('@/lib/yjs/meta-store.js');
    const notes = {
      'note-1': { id: 'note-1', title: 'One', folderId: 'f1', labels: ['alpha'], createdAt: 1, updatedAt: 2 },
      'dead-1': { id: 'dead-1', title: 'Deleted in the legacy app' },
    };
    const folders = {
      f1: { id: 'f1', name: 'Folder' },
      'dead-f1': { id: 'dead-f1', name: 'Deleted folder' },
    };
    const labels = ['alpha'];
    const labelColors = { alpha: '#112233' };
    const deletedIds = { 'dead-1': 123 };
    const deletedFolderIds = { 'dead-f1': 456 };

    await seedWorkspaceDocFromData(notes, folders, labels, labelColors, deletedIds, deletedFolderIds);

    const doc = docHolder.doc;
    const yNote = doc.getMap('notes').get('note-1');
    expect(yNote.get('id')).toBe('note-1');
    expect(yNote.get('title')).toBe('One');
    expect(yNote.get('folderId')).toBe('f1');
    expect(yNote.has('content')).toBe(false);
    expect(doc.getMap('folders').get('f1').get('name')).toBe('Folder');
    expect(doc.getArray('labels').toArray()).toEqual(['alpha']);
    expect(doc.getMap('labelColors').get('alpha')).toBe('#112233');
    // A deleted legacy note/folder is not recreated...
    expect(doc.getMap('notes').has('dead-1')).toBe(false);
    expect(doc.getMap('folders').has('dead-f1')).toBe(false);
    // ...and no tombstone maps are written (Yjs delete is the tombstone).
    expect(doc.getMap('deletedNoteIds').size).toBe(0);
    expect(doc.getMap('deletedFolderIds').size).toBe(0);
  });

  it('overwrites stale note entries from a prior broken seed (valid ids win)', async () => {
    // Simulate a stale workspace doc: a note key exists but carries an empty
    // id (the first broken migration seeded KV envelopes which had no readable
    // id/title). The parsed legacy data is authoritative and must win.
    const { seedWorkspaceDocFromData } = await import('@/lib/yjs/meta-store.js');
    const doc = docHolder.doc;
    const stale = new Y.Map();
    stale.set('id', '');
    doc.getMap('notes').set('note-1', stale);

    await seedWorkspaceDocFromData(
      { 'note-1': { id: 'note-1', title: 'Correct', createdAt: 1, updatedAt: 2 } },
      {},
      [],
      {},
      {},
      {}
    );

    const yNote = doc.getMap('notes').get('note-1');
    expect(yNote.get('id')).toBe('note-1');
    expect(yNote.get('title')).toBe('Correct');
  });

  it('keeps existing meta when a resumed import re-seeds', async () => {
    // A partial import left n1 in the workspace list; the user may have edited
    // it since. The resumed import must not clobber it, but still seeds n2.
    const { seedWorkspaceDocFromData } = await import('@/lib/yjs/meta-store.js');
    const doc = docHolder.doc;
    const edited = new Y.Map();
    edited.set('id', 'n1');
    edited.set('title', 'edited');
    doc.getMap('notes').set('n1', edited);

    await seedWorkspaceDocFromData(
      {
        n1: { id: 'n1', title: 'legacy' },
        n2: { id: 'n2', title: 'new' },
      },
      {},
      [],
      {},
      {},
      {},
      new Set(),
      { skipExistingNotes: true },
    );

    expect(doc.getMap('notes').get('n1')).toBe(edited);
    expect(doc.getMap('notes').get('n1').get('title')).toBe('edited');
    expect(doc.getMap('notes').get('n2').get('title')).toBe('new');
  });

  it('merges newer twin metadata into an existing note in place', async () => {
    const { seedWorkspaceDocFromData } = await import('@/lib/yjs/meta-store.js');
    const doc = docHolder.doc;
    const existing = new Y.Map();
    existing.set('id', 'n1');
    existing.set('title', 'stale');
    existing.set('folderId', 'old-folder');
    doc.getMap('notes').set('n1', existing);

    const result = await seedWorkspaceDocFromData(
      { n1: { id: 'n1', title: 'newer', folderId: 'f2', labels: ['work'], updatedAt: 1700000000000 } },
      { f2: { id: 'f2', name: 'Work' } },
      ['work'],
      { work: '#00ff00' },
      {},
      {},
      new Set(),
      { mergeExistingNotes: true },
    );

    const merged = doc.getMap('notes').get('n1');
    expect(merged).toBe(existing);
    expect(merged.get('title')).toBe('newer');
    expect(merged.get('folderId')).toBe('f2');
    expect(merged.get('labels')).toBeInstanceOf(Y.Array);
    expect(merged.get('labels').toArray()).toEqual(['work']);
    expect(merged.get('updatedAt')).toBe(1700000000000);
    expect(result.updatedNotes).toBe(1);
    expect(doc.getMap('folders').get('f2').get('name')).toBe('Work');
    expect(doc.getArray('labels').toArray()).toEqual(['work']);
  });
});

describe('adoptDocTitle', () => {
  it('adopts a missing store title from the doc title', async () => {
    const { adoptDocTitle } = await import('@/lib/yjs/meta-store.js');
    const doc = new Y.Doc();
    doc.getText('title').insert(0, 'Shared note');
    const note = { title: '' };
    expect(adoptDocTitle(note, doc)).toBe(true);
    expect(note.title).toBe('Shared note');
  });

  it('keeps a real store title untouched', async () => {
    const { adoptDocTitle } = await import('@/lib/yjs/meta-store.js');
    const doc = new Y.Doc();
    doc.getText('title').insert(0, 'Doc title');
    const note = { title: 'Store title' };
    expect(adoptDocTitle(note, doc)).toBe(false);
    expect(note.title).toBe('Store title');
  });

  it('does not crash on a legacy XmlFragment title doc', async () => {
    const { adoptDocTitle } = await import('@/lib/yjs/meta-store.js');
    const doc = new Y.Doc();
    doc.getXmlFragment('title');
    const note = { title: '' };
    expect(adoptDocTitle(note, doc)).toBe(false);
    expect(note.title).toBe('');
  });
});
