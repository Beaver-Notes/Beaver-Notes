import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import JSZip from 'jszip';

const h = vi.hoisted(() => ({
  policy: { effective: {} },
  openDialog: vi.fn(),
  writeFile: vi.fn(async () => {}),
  copyPath: vi.fn(async () => {}),
  ensureDir: vi.fn(async () => {}),
  readDir: vi.fn(async () => []),
  readData: vi.fn(async () => 'AQID'),
  readFileBinaryBytes: vi.fn(async () => new Uint8Array([1, 2, 3])),
  removePath: vi.fn(async () => {}),
  stat: vi.fn(async () => ({ isFile: true, isDirectory: false })),
  exportBackup: vi.fn(async () => {}),
  getAppDirectory: vi.fn(async () => '/app'),
  getHelperPath: vi.fn(async () => '/helper/temp'),
  getAccountExport: vi.fn(async () => ({ profile: { id: 'u1' } })),
  getBinary: vi.fn(async () => new Uint8Array([9, 9])),
  readNoteContents: vi.fn(async () => ({})),
  readWorkspaceNoteContents: vi.fn(async () => ({})),
  readWorkspaceMeta: vi.fn(async () => ({ readable: true, notes: {} })),
}));

vi.mock('@/store/policy', () => ({ policyState: h.policy }));
vi.mock('@/lib/native/dialog', () => ({ openDialog: h.openDialog }));
vi.mock('@/lib/native/fs', () => ({
  writeFile: h.writeFile,
  copyPath: h.copyPath,
  ensureDir: h.ensureDir,
  readDir: h.readDir,
  readData: h.readData,
  readFileBinaryBytes: h.readFileBinaryBytes,
  removePath: h.removePath,
  stat: h.stat,
}));
vi.mock('@/lib/native/app', () => ({
  getAppDirectory: h.getAppDirectory,
  getHelperPath: h.getHelperPath,
}));
vi.mock('@/lib/native/backup', () => ({ exportBackup: h.exportBackup }));
vi.mock('@/lib/api/account', () => ({ getAccountExport: h.getAccountExport }));
vi.mock('@/lib/api/client', () => ({
  getApiClient: () => ({ getBinary: h.getBinary }),
}));
vi.mock('@/lib/yjs/meta-store', () => ({
  readNoteContents: h.readNoteContents,
  readWorkspaceNoteContents: h.readWorkspaceNoteContents,
}));
vi.mock('@/lib/workspace-repair', () => ({
  readWorkspaceMeta: h.readWorkspaceMeta,
}));
vi.mock('@/utils/crypto/encryption.js', () => ({
  isEncryptedContent: (value) =>
    !!value && typeof value === 'object' && value.ae === 6,
}));

import {
  buildAccountExportZip,
  chooseAccountExportFolder,
  exportAccountDataToFolder,
  loadWorkspaceNotes,
  renderNoteMarkdown,
} from '../account-export.js';

function doc(nodes) {
  return { type: 'doc', content: nodes };
}

function paragraph(text) {
  return { type: 'paragraph', content: text ? [{ type: 'text', text }] : [] };
}

function exportNote(overrides = {}) {
  return {
    id: 'note-1',
    title: 'Note one',
    createdAt: 1700000000000,
    updatedAt: 1700000100000,
    tags: ['work'],
    folderId: null,
    isArchived: false,
    locked: false,
    unreadable: false,
    content: doc([paragraph('hello')]),
    ...overrides,
  };
}

function zipFiles(zip) {
  return Object.keys(zip.files).filter((name) => !zip.files[name].dir);
}

async function writtenZip() {
  const [targetPath, base64] = h.writeFile.mock.calls.at(-1);
  const bytes = Uint8Array.from(atob(base64), (char) => char.charCodeAt(0));
  return { targetPath, zip: await JSZip.loadAsync(bytes) };
}

beforeEach(() => {
  vi.clearAllMocks();
  h.policy.effective = {};
  h.openDialog.mockResolvedValue({ canceled: false, filePaths: ['/out'] });
  h.readDir.mockResolvedValue([]);
  h.stat.mockResolvedValue({ isFile: true, isDirectory: false });
  h.readData.mockResolvedValue('AQID');
  h.readFileBinaryBytes.mockResolvedValue(new Uint8Array([1, 2, 3]));
  h.readNoteContents.mockResolvedValue({});
  h.readWorkspaceNoteContents.mockResolvedValue({});
  h.readWorkspaceMeta.mockResolvedValue({ readable: true, notes: {} });
  h.getAccountExport.mockResolvedValue({ profile: { id: 'u1' } });
  h.getBinary.mockResolvedValue(new Uint8Array([9, 9]));
});

afterEach(() => {
  h.policy.effective = {};
});

describe('account export formats', () => {
  it('writes only the selected formats', async () => {
    const { zip } = await buildAccountExportZip({
      workspaces: [{ id: 'ws1', name: 'Personal' }],
      formats: { markdown: true },
      notesByWorkspace: { ws1: [exportNote()] },
    });
    const files = zipFiles(zip);
    expect(files).toContain('markdown/Personal/Note one.md');
    expect(files).not.toContain('html/Personal/Note one.html');
    expect(files.some((name) => name.startsWith('json/'))).toBe(false);
  });

  it('writes the JSON bundle with server manifest and attachment index', async () => {
    const manifest = { profile: { id: 'u1' }, workspaces: [{ id: 'ws1' }] };
    const { zip } = await buildAccountExportZip({
      workspaces: [{ id: 'ws1', name: 'Personal' }],
      formats: { json: true },
      notesByWorkspace: {
        ws1: [
          exportNote({
            content: doc([
              { type: 'image', attrs: { src: 'assets://note-1/pic.png', alt: '' } },
            ]),
          }),
        ],
      },
      serverManifest: manifest,
      readAsset: async () => new Uint8Array([4, 5, 6]),
    });
    const files = zipFiles(zip);
    expect(files).toEqual(
      expect.arrayContaining([
        'json/notes.json',
        'json/server.json',
        'json/attachments.json',
        'assets/Personal/note-1/pic.png',
      ])
    );
    expect(JSON.parse(await zip.file('json/server.json').async('string'))).toEqual(
      manifest
    );
    const notes = JSON.parse(await zip.file('json/notes.json').async('string'));
    expect(notes.workspaces[0].notes[0]).toMatchObject({
      id: 'note-1',
      title: 'Note one',
      tags: ['work'],
    });
    const attachments = JSON.parse(
      await zip.file('json/attachments.json').async('string')
    );
    expect(attachments.files[0]).toMatchObject({
      ref: 'assets://note-1/pic.png',
      status: 'included',
      path: 'assets/Personal/note-1/pic.png',
    });
  });

  it('tolerates a missing avatar', async () => {
    const { zip, summary } = await buildAccountExportZip({
      workspaces: [{ id: 'ws1', name: 'Personal' }],
      formats: { markdown: true },
      notesByWorkspace: { ws1: [exportNote()] },
      avatar: null,
    });
    expect(summary.avatar).toBe(false);
    expect(zipFiles(zip)).not.toContain('profile/avatar.jpg');
  });

  it('includes the avatar when bytes are available', async () => {
    const { zip, summary } = await buildAccountExportZip({
      workspaces: [{ id: 'ws1', name: 'Personal' }],
      formats: { markdown: true },
      notesByWorkspace: { ws1: [exportNote()] },
      avatar: { bytes: new Uint8Array([1]), path: 'profile/avatar.jpg' },
    });
    expect(summary.avatar).toBe(true);
    expect(zipFiles(zip)).toContain('profile/avatar.jpg');
  });
});

describe('Markdown rendering', () => {
  it('covers the basic inline and block nodes', () => {
    const markdown = renderNoteMarkdown(
      exportNote({
        content: doc([
          { type: 'heading', attrs: { level: 2 }, content: [{ type: 'text', text: 'Title' }] },
          {
            type: 'paragraph',
            content: [
              { type: 'text', text: 'bold', marks: [{ type: 'bold' }] },
              { type: 'text', text: ' italic', marks: [{ type: 'italic' }] },
              { type: 'text', text: ' strike', marks: [{ type: 'strike' }] },
              { type: 'text', text: ' code', marks: [{ type: 'code' }] },
              {
                type: 'text',
                text: ' link',
                marks: [{ type: 'link', attrs: { href: 'https://example.test' } }],
              },
              { type: 'hardBreak' },
              { type: 'text', text: 'after break' },
            ],
          },
          {
            type: 'bulletList',
            content: [
              {
                type: 'listItem',
                content: [paragraph('bullet')],
              },
            ],
          },
          {
            type: 'orderedList',
            attrs: { order: 1 },
            content: [
              {
                type: 'listItem',
                content: [paragraph('ordered')],
              },
            ],
          },
          {
            type: 'blockquote',
            content: [paragraph('quoted')],
          },
          {
            type: 'codeBlock',
            attrs: { language: 'js' },
            content: [{ type: 'text', text: 'const a = 1;' }],
          },
          { type: 'image', attrs: { src: 'assets://note-1/pic.png', alt: 'pic' } },
          { type: 'fileEmbed', attrs: { src: 'assets://note-1/file.pdf', fileName: 'file.pdf' } },
        ]),
      }),
      { workspaceFolder: 'Personal' }
    );

    expect(markdown).toContain('title: "Note one"');
    expect(markdown).toContain('id: "note-1"');
    expect(markdown).toContain('tags:');
    expect(markdown).toContain('## Title');
    expect(markdown).toContain('**bold**');
    expect(markdown).toContain('* italic*');
    expect(markdown).toContain('~~ strike~~');
    expect(markdown).toContain('` code`');
    expect(markdown).toContain('[ link](https://example.test)');
    expect(markdown).toContain('\\\n');
    expect(markdown).toContain('- bullet');
    expect(markdown).toContain('1. ordered');
    expect(markdown).toContain('> quoted');
    expect(markdown).toContain('```js');
    expect(markdown).toContain(
      '![pic](../../assets/Personal/note-1/pic.png)'
    );
    expect(markdown).toContain(
      '[file.pdf](../../assets/Personal/note-1/file.pdf)'
    );
  });
});

describe('loadWorkspaceNotes', () => {
  it('reads a non-active workspace from its stored meta and snapshots', async () => {
    h.readWorkspaceMeta.mockResolvedValue({
      readable: true,
      notes: {
        n1: { id: 'n1', title: 'Stored', labels: ['x'] },
        n2: { id: 'n2', title: 'Locked', isLocked: true },
      },
    });
    h.readWorkspaceNoteContents.mockResolvedValue({
      n1: doc([paragraph('body')]),
    });

    const result = await loadWorkspaceNotes('ws2', {
      activeWorkspaceId: 'ws1',
    });

    expect(h.readWorkspaceNoteContents).toHaveBeenCalledWith('ws2', [
      'n1',
      'n2',
    ]);
    expect(result.readable).toBe(true);
    expect(result.notes[0]).toMatchObject({
      id: 'n1',
      title: 'Stored',
      tags: ['x'],
      locked: false,
    });
    expect(result.notes[0].content).toEqual(doc([paragraph('body')]));
    expect(result.notes[1]).toMatchObject({ id: 'n2', locked: true });
  });

  it('flags a workspace whose meta doc cannot be read', async () => {
    h.readWorkspaceMeta.mockResolvedValue({ readable: false, notes: {} });
    await expect(loadWorkspaceNotes('ws2')).resolves.toEqual({
      readable: false,
      notes: [],
    });
  });
});

describe('exportAccountDataToFolder', () => {
  const workspaces = [
    { id: 'ws1', name: 'Personal' },
    { id: 'ws2', name: 'Work' },
  ];

  it('exports only the selected workspaces and writes one zip', async () => {
    h.readNoteContents.mockResolvedValue({ 'note-1': doc([paragraph('hello')]) });
    h.readWorkspaceMeta.mockResolvedValue({
      readable: true,
      notes: { 'note-2': { id: 'note-2', title: 'Work note' } },
    });

    const summary = await exportAccountDataToFolder({
      dir: '/out',
      workspaceIds: ['ws1'],
      workspaces,
      formats: { markdown: true },
      activeWorkspaceId: 'ws1',
      noteStore: { data: { 'note-1': exportNote() } },
    });

    expect(h.readWorkspaceMeta).not.toHaveBeenCalled();
    expect(summary.notes).toBe(1);
    expect(summary.fileName).toMatch(/^beaver-account-export-\d{4}-\d{2}-\d{2}\.zip$/);
    const { zip } = await writtenZip();
    expect(zipFiles(zip)).toContain('markdown/Personal/Note one.md');
    expect(
      zipFiles(zip).some((name) => name.includes('Work'))
    ).toBe(false);
    expect(h.copyPath).toHaveBeenCalledWith(
      expect.stringContaining(summary.fileName),
      expect.stringMatching(/^\/out\/Beaver Account Export \d{4}-\d{2}-\d{2}$/)
    );
    expect(summary.filePath).toMatch(
      /^\/out\/Beaver Account Export \d{4}-\d{2}-\d{2}\/beaver-account-export-\d{4}-\d{2}-\d{2}\.zip$/
    );
  });

  it('reports locked and unreadable notes but still writes the zip', async () => {
    h.readNoteContents.mockResolvedValue({
      'note-1': doc([
        { type: 'image', attrs: { src: 'assets://note-1/pic.png' } },
      ]),
    });
    h.readData.mockRejectedValue(new Error('missing file'));

    const summary = await exportAccountDataToFolder({
      dir: '/out',
      workspaceIds: ['ws1'],
      workspaces,
      formats: { markdown: true },
      activeWorkspaceId: 'ws1',
      noteStore: {
        data: {
          'note-1': exportNote({
            content: doc([
              { type: 'image', attrs: { src: 'assets://note-1/pic.png' } },
            ]),
          }),
          'note-2': exportNote({ id: 'note-2', title: 'Locked', isLocked: true }),
          'note-3': exportNote({
            id: 'note-3',
            title: 'Broken',
            content: null,
            unreadable: true,
          }),
        },
      },
    });

    expect(summary.notes).toBe(1);
    expect(summary.skipped).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ noteId: 'note-2', reason: 'locked' }),
        expect.objectContaining({ noteId: 'note-3', reason: 'unreadable' }),
        expect.objectContaining({ kind: 'attachment', reason: 'unreadable' }),
      ])
    );
    await writtenZip();
  });

  it('reports an unreadable workspace and keeps going', async () => {
    h.readWorkspaceMeta.mockResolvedValue({ readable: false, notes: {} });

    const summary = await exportAccountDataToFolder({
      dir: '/out',
      workspaceIds: ['ws2'],
      workspaces,
      formats: { markdown: true },
      activeWorkspaceId: 'ws1',
      noteStore: { data: {} },
    });

    expect(summary.skipped).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ kind: 'workspace', workspaceId: 'ws2' }),
      ])
    );
    await writtenZip();
  });

  it('keeps the export when the server manifest fails', async () => {
    h.getAccountExport.mockRejectedValue(new Error('network down'));

    const summary = await exportAccountDataToFolder({
      dir: '/out',
      workspaceIds: ['ws1'],
      workspaces,
      formats: { json: true },
      activeWorkspaceId: 'ws1',
      noteStore: { data: {} },
    });

    expect(summary.serverManifest).toBe(false);
    expect(summary.skipped).toEqual(
      expect.arrayContaining([expect.objectContaining({ kind: 'server' })])
    );
    const { zip } = await writtenZip();
    expect(zipFiles(zip)).toContain('json/notes.json');
    expect(zipFiles(zip)).not.toContain('json/server.json');
  });

  it('tolerates an avatar fetch failure', async () => {
    h.getAccountExport.mockResolvedValue({
      profile: { id: 'u1', avatarPath: '/accounts/u1/image' },
    });
    h.getBinary.mockRejectedValue(new Error('not found'));

    const summary = await exportAccountDataToFolder({
      dir: '/out',
      workspaceIds: ['ws1'],
      workspaces,
      formats: { json: true },
      activeWorkspaceId: 'ws1',
      noteStore: { data: {} },
    });

    expect(summary.avatar).toBe(false);
    expect(summary.skipped).toEqual(
      expect.arrayContaining([expect.objectContaining({ kind: 'avatar' })])
    );
    const { zip } = await writtenZip();
    expect(zipFiles(zip)).not.toContain('profile/avatar.jpg');
  });

  it('stages and includes the Beaver backup when selected', async () => {
    h.readDir.mockImplementation(async (target) => {
      if (target.endsWith('/backup')) return ['manifest.json', 'workspaces'];
      if (target.endsWith('/backup/workspaces')) return ['ws1'];
      if (target.endsWith('/backup/workspaces/ws1')) return ['data.db'];
      return [];
    });
    h.stat.mockImplementation(async (target) => ({
      isDirectory: !target.includes('.'),
      isFile: target.includes('.'),
    }));

    const summary = await exportAccountDataToFolder({
      dir: '/out',
      workspaceIds: ['ws1'],
      workspaces,
      formats: { backup: true },
      activeWorkspaceId: 'ws1',
      noteStore: { data: {} },
    });

    expect(h.exportBackup).toHaveBeenCalledWith(
      expect.stringContaining('/backup'),
      ['ws1']
    );
    expect(summary.backupFiles).toBe(2);
    const { zip } = await writtenZip();
    expect(zipFiles(zip)).toEqual(
      expect.arrayContaining([
        'backup/manifest.json',
        'backup/workspaces/ws1/data.db',
      ])
    );
    expect(h.removePath).toHaveBeenCalledWith(
      expect.stringContaining('beaver-account-export-')
    );
  });

  it('refuses to export when the policy forbids it', async () => {
    h.policy.effective = {
      'security.allowExport': {
        value: false,
        locked: true,
        source: 'workspace',
      },
    };

    await expect(
      exportAccountDataToFolder({
        dir: '/out',
        workspaceIds: ['ws1'],
        workspaces,
        formats: { markdown: true },
        activeWorkspaceId: 'ws1',
        noteStore: { data: {} },
      })
    ).rejects.toThrow(/Export is disabled/);
    expect(h.writeFile).not.toHaveBeenCalled();
    expect(h.copyPath).not.toHaveBeenCalled();
  });

  it('removes the target zip when the copy fails', async () => {
    h.copyPath.mockRejectedValue(new Error('disk full'));

    await expect(
      exportAccountDataToFolder({
        dir: '/out',
        workspaceIds: ['ws1'],
        workspaces,
        formats: { markdown: true },
        activeWorkspaceId: 'ws1',
        noteStore: { data: {} },
      })
    ).rejects.toThrow('disk full');
    expect(h.removePath).toHaveBeenCalledWith(
      expect.stringMatching(
        /^\/out\/Beaver Account Export \d{4}-\d{2}-\d{2}\/beaver-account-export-.*\.zip$/
      )
    );
  });
});

describe('chooseAccountExportFolder', () => {
  it('returns the picked folder and nothing on cancel', async () => {
    await expect(chooseAccountExportFolder()).resolves.toBe('/out');
    h.openDialog.mockResolvedValue({ canceled: true, filePaths: [] });
    await expect(chooseAccountExportFolder()).resolves.toBe('');
  });
});
