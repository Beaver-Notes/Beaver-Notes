import { describe, it, expect, vi, beforeEach } from 'vitest';

const h = vi.hoisted(() => ({
  files: [],
  addImported: vi.fn(),
  flush: vi.fn(async () => {}),
}));

vi.mock('@/utils/import/helpers.js', async (importOriginal) => ({
  ...(await importOriginal()),
  listFilesRecursive: vi.fn(async () => h.files),
  ensureAppDirectory: vi.fn(async (dir) => dir || '/app'),
  importMarkdownFile: vi.fn(async () => {}),
}));
vi.mock('@/lib/native/imports.js', () => ({
  onImportComplete: vi.fn(),
  onImportProgress: vi.fn(),
}));
vi.mock('@/store/note', () => ({ useNoteStore: () => ({}) }));
vi.mock('@/store/folder', () => ({ useFolderStore: () => ({}) }));
vi.mock('@/utils/markdown', () => ({ convertMarkdownToTiptap: vi.fn() }));
vi.mock('@/utils/assets/paths.js', () => ({
  isLinkHref: vi.fn(() => true),
  isLocalAssetSrc: vi.fn(() => true),
  localAssetFileName: vi.fn((v) => v),
}));

import { importGenericMarkdown } from '@/utils/import/bulkImport.js';

// C-77: a markdown folder import that found nothing reported "0 folders 0 files"
// and stopped there, which tells the user nothing about why.
describe('importGenericMarkdown with no files', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    h.files = [];
  });

  it('reports the folder it searched instead of a silent zero', async () => {
    await expect(
      importGenericMarkdown('/tmp/empty-folder', {}, {}, '/app'),
    ).rejects.toThrow('/tmp/empty-folder');
  });

  it('imports every file it finds', async () => {
    h.files = ['/tmp/vault/a.md', '/tmp/vault/b.md'];

    const result = await importGenericMarkdown('/tmp/vault', {}, {}, '/app');

    expect(result.imported).toBe(2);
  });
});
