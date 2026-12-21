import { beforeEach, describe, expect, it, vi } from 'vitest';

const fsState = vi.hoisted(() => ({
  files: new Map(),
  dirs: new Map(),
  writes: [],
}));
const noteStore = vi.hoisted(() => ({ addMany: vi.fn(async () => {}) }));

vi.mock('@/lib/tauri-bridge', async () => {
  const pathModule = await import('@/lib/tauri/path.js');
  return {
    addCloseHandler: vi.fn(),
    path: {
      join: (...parts) => pathModule.buildPath(...parts),
      dirname: (value) => pathModule.dirnameSync(value),
      basename: (value) => pathModule.basenameSync(value),
      extname: (value) => pathModule.extnameSync(value),
      parse: (value) => pathModule.parseSync(value),
    },
    backend: { invoke: vi.fn() },
  };
});
vi.mock('@/lib/native/app', () => ({
  getAppDirectory: vi.fn(async () => '/app'),
}));
vi.mock('@/lib/native/fs', () => ({
  copyPath: vi.fn(),
  ensureDir: vi.fn(async () => {}),
  isFile: vi.fn(async (p) => fsState.files.has(p)),
  pathExists: vi.fn(async (p) => fsState.files.has(p)),
  readDir: vi.fn(async (dir) => fsState.dirs.get(dir) || []),
  readFile: vi.fn(async (p) => fsState.files.get(p)),
  readFileBinaryBytes: vi.fn(async (p) =>
    new TextEncoder().encode(fsState.files.get(p))
  ),
  writeFile: vi.fn(async (p, data) => {
    fsState.writes.push({ path: p, data });
  }),
}));
vi.mock('@/lib/native/imports', () => ({
  onImportProgress: vi.fn(),
  onImportComplete: vi.fn(),
}));
vi.mock('@/store/note', () => ({ useNoteStore: () => noteStore }));
vi.mock('@/store/folder', () => ({ useFolderStore: () => ({}) }));
vi.mock('@/utils/crypto/encryption.js', () => ({
  ensureKeyReadyForWrite: vi.fn(async () => {}),
}));

import { importGoogleKeep } from '@/utils/import/bulkImport';

const KEEP = '/keep/Takeout/Keep';

function seedTakeout() {
  fsState.files = new Map();
  fsState.dirs = new Map();
  fsState.writes = [];
  noteStore.addMany.mockClear();

  const notes = {
    'Shopping.json': JSON.stringify({
      title: 'Shopping',
      isTrashed: false,
      listContent: [
        { text: 'Milk', isChecked: true },
        { text: 'Eggs', isChecked: false },
      ],
      labels: [{ name: 'Home' }],
      createdTimestampUsec: 1_700_000_000_000_000,
      userEditedTimestampUsec: 1_700_000_100_000_000,
      attachments: [{ filePath: 'receipt.png', mimetype: 'image/png' }],
    }),
    'Story.json': JSON.stringify({
      title: 'Story',
      textContentHtml: '<p>Hello <b>world</b></p>',
      labels: ['Work'],
      userEditedTimestampUsec: 1_700_000_200_000_000,
    }),
    'Trashed.json': JSON.stringify({ title: 'Gone', isTrashed: true }),
    // Optional Takeout index file: must be skipped, not imported.
    'list.json': JSON.stringify({ title: 'index' }),
  };
  for (const [name, body] of Object.entries(notes)) {
    fsState.files.set(`${KEEP}/${name}`, body);
  }
  fsState.files.set(`${KEEP}/receipt.png`, 'png-bytes');
  fsState.dirs.set(KEEP, [...Object.keys(notes), 'receipt.png']);
}

describe('Google Keep Takeout import', () => {
  beforeEach(seedTakeout);

  it('imports JSON notes with checklist, labels, timestamps and attachments', async () => {
    const result = await importGoogleKeep(KEEP, noteStore, '/app');

    expect(result).toEqual({ imported: 2, folders: 0, errors: [] });
    expect(noteStore.addMany).toHaveBeenCalledTimes(1);
    const [notes] = noteStore.addMany.mock.calls[0];

    const shopping = notes.find((n) => n.title === 'Shopping');
    expect(shopping.labels).toEqual(['Home']);
    expect(shopping.createdAt).toBe(1_700_000_000_000);
    expect(shopping.updatedAt).toBe(1_700_000_100_000);
    expect(shopping.content.content[0].type).toBe('taskList');
    expect(
      shopping.content.content[0].content.map((item) => item.attrs.checked)
    ).toEqual([true, false]);
    expect(shopping.content.content.at(-1)).toMatchObject({
      type: 'image',
      attrs: { src: `assets://${shopping.id}/receipt.png` },
    });
    expect(fsState.writes).toEqual([
      expect.objectContaining({
        path: `/app/assets/${shopping.id}/receipt.png`,
      }),
    ]);

    const story = notes.find((n) => n.title === 'Story');
    expect(story.labels).toEqual(['Work']);
    expect(story.content.content[0].type).toBe('paragraph');
    expect(JSON.stringify(story.content)).toContain('world');

    expect(notes.find((n) => n.title === 'Gone')).toBeUndefined();
    expect(notes.find((n) => n.title === 'index')).toBeUndefined();
  });

  it('does not throw when the folder holds no JSON note', async () => {
    fsState.files = new Map();
    fsState.dirs = new Map([[KEEP, []]]);
    await expect(importGoogleKeep(KEEP, noteStore, '/app')).resolves.toEqual({
      imported: 0,
      folders: 0,
      errors: [],
    });
  });
});
