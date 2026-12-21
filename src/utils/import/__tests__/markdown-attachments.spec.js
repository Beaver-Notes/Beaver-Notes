import { describe, it, expect, vi, beforeEach } from 'vitest';

const fsState = vi.hoisted(() => ({
  files: new Set(),
  copies: [],
}));

vi.mock('@/lib/tauri-bridge', async () => {
  const pathModule = await import('@/lib/tauri/path.js');
  return {
    addCloseHandler: vi.fn(),
    backend: {
      invoke: vi.fn(async (channel, payload) => {
        if (channel !== 'fs:copy') throw new Error(`unexpected ${channel}`);
        if (!fsState.files.has(payload.path)) throw new Error('missing');
        fsState.copies.push({ path: payload.path, dest: payload.dest });
        fsState.files.add(payload.dest);
      }),
    },
    path: {
      join: (...parts) => pathModule.buildPath(...parts),
      dirname: (value) => pathModule.dirnameSync(value),
      basename: (value) => pathModule.basenameSync(value),
      extname: (value) => pathModule.extnameSync(value),
      parse: (value) => pathModule.parseSync(value),
    },
  };
});

vi.mock('@/lib/native/app', () => ({
  getAppDirectory: vi.fn(async () => '/app'),
}));

import { convertMarkdownToTiptap } from '@/utils/markdown';

function collectImages(node, out = []) {
  if (!node || typeof node !== 'object') return out;
  if (node.type === 'image') out.push(node);
  for (const child of node.content || []) collectImages(child, out);
  return out;
}

describe('markdown import attachments', () => {
  beforeEach(() => {
    fsState.files = new Set();
    fsState.copies = [];
  });

  it('copies a subfolder image relative to the note and points at app storage', async () => {
    fsState.files.add('/vault/Attachments/diagram.png');

    const { content } = await convertMarkdownToTiptap(
      '![diagram](Attachments/diagram.png)',
      'note-1',
      '/vault',
      { sourceDirectory: '/vault', sourceRoot: '/vault' }
    );

    expect(fsState.copies).toEqual([
      {
        path: '/vault/Attachments/diagram.png',
        dest: '/app/assets/note-1/diagram.png',
      },
    ]);
    expect(collectImages(content).map((node) => node.attrs.src)).toEqual([
      'assets://note-1/diagram.png',
    ]);
  });

  it('resolves parent-relative attachments from a nested note folder', async () => {
    fsState.files.add('/vault/Attachments/diagram.png');

    const { content } = await convertMarkdownToTiptap(
      '![diagram](../../Attachments/diagram.png)',
      'note-2',
      '/vault/School/Physics',
      {
        sourceDirectory: '/vault/School/Physics',
        sourceRoot: '/vault',
      }
    );

    expect(fsState.copies).toEqual([
      {
        path: '/vault/Attachments/diagram.png',
        dest: '/app/assets/note-2/diagram.png',
      },
    ]);
    expect(collectImages(content).map((node) => node.attrs.src)).toEqual([
      'assets://note-2/diagram.png',
    ]);
  });

  it('decodes percent-encoded folder and file names', async () => {
    fsState.files.add('/vault/My Files/photo 1.png');

    const { content } = await convertMarkdownToTiptap(
      '![photo](My%20Files/photo%201.png)',
      'note-3',
      '/vault',
      { sourceDirectory: '/vault', sourceRoot: '/vault' }
    );

    expect(fsState.copies).toEqual([
      {
        path: '/vault/My Files/photo 1.png',
        dest: '/app/assets/note-3/photo 1.png',
      },
    ]);
    expect(collectImages(content).map((node) => node.attrs.src)).toEqual([
      'assets://note-3/photo 1.png',
    ]);
  });

  it('leaves an unresolved bad relative path out of the note without failing', async () => {
    fsState.files.add('/vault/Attachments/diagram.png');

    const result = await convertMarkdownToTiptap(
      '![diagram](../Attachments/diagram.png)',
      'note-4',
      '/vault/School/Physics',
      {
        sourceDirectory: '/vault/School/Physics',
        sourceRoot: '/vault',
      }
    );

    expect(fsState.copies).toEqual([]);
    expect(collectImages(result.content)).toEqual([]);
    expect(JSON.stringify(result.content)).not.toContain('../Attachments');
  });

  it('refuses a relative path that escapes the import root', async () => {
    fsState.files.add('/etc/passwd');

    const result = await convertMarkdownToTiptap(
      '![secret](../../../../etc/passwd)',
      'note-5',
      '/vault/Notes',
      { sourceDirectory: '/vault/Notes', sourceRoot: '/vault' }
    );

    expect(fsState.copies).toEqual([]);
    expect(collectImages(result.content)).toEqual([]);
  });

  it('keeps resolving staged Obsidian-style assets from the staging root', async () => {
    fsState.files.add('/app/.import-staging/note-6/assets/pic.png');

    const { content } = await convertMarkdownToTiptap(
      '![pic](pic.png)',
      'note-6',
      '/app/.import-staging/note-6',
      {
        sourceDirectory: '/vault/School/Physics',
        sourceRoot: '/vault',
      }
    );

    expect(fsState.copies).toEqual([
      {
        path: '/app/.import-staging/note-6/assets/pic.png',
        dest: '/app/assets/note-6/pic.png',
      },
    ]);
    expect(collectImages(content).map((node) => node.attrs.src)).toEqual([
      'assets://note-6/pic.png',
    ]);
  });
});
