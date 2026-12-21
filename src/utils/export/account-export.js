/**
 * Account data export: collects this device's notes, the server manifest and
 * optional assets/backup, renders Markdown/JSON/HTML, and writes ONE zip to a
 * folder the user picks. Nothing is ever auto-downloaded.
 */
import JSZip from 'jszip';
import { path } from '@/lib/tauri-bridge';
import { getAppDirectory, getHelperPath } from '@/lib/native/app';
import { openDialog } from '@/lib/native/dialog';
import {
  copyPath,
  ensureDir,
  readData,
  readDir,
  readFileBinaryBytes,
  removePath,
  stat,
  writeFile,
} from '@/lib/native/fs';
import { exportBackup } from '@/lib/native/backup';
import { getAccountExport } from '@/lib/api/account';
import { getApiClient } from '@/lib/api/client';
import { escapeHtml, tiptapToMarkdown } from '@/utils/markdown';
import { sanitizeFileName, tiptapToHtml } from '@/utils/share/exportBulk';
import { base64ToUint8Array, uint8ArrayToBase64 } from '@/utils/helpers';
import { policyState } from '@/store/policy';
import {
  getEffectivePolicyValue,
  policyRestrictionHint,
} from '@/lib/policy-cache';
import { isEncryptedContent } from '@/utils/crypto/encryption.js';
import { logger } from '@/utils/logger';

function defaultExportFormats() {
  return { markdown: true, json: true, html: false, backup: false };
}

/** Same policy gate the Privacy row shows: managed accounts can forbid export. */
function assertExportAllowed() {
  if (
    getEffectivePolicyValue(policyState.effective, 'security.allowExport') ===
    false
  ) {
    throw new Error(
      policyRestrictionHint(
        policyState.effective,
        'security.allowExport',
        'Export is disabled by your organization.'
      )
    );
  }
}

function dateStamp(date) {
  const value = new Date(date);
  const pad = (part) => String(part).padStart(2, '0');
  return `${value.getFullYear()}-${pad(value.getMonth() + 1)}-${pad(
    value.getDate()
  )}`;
}

function isoOrNull(value) {
  if (value === null || value === undefined || value === '') return null;
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? null : date.toISOString();
}

function yamlString(value) {
  return JSON.stringify(String(value ?? ''));
}

function normalizeTags(note) {
  const tags = Array.isArray(note?.tags)
    ? note.tags
    : Array.isArray(note?.labels)
      ? note.labels
      : [];
  return tags.filter((tag) => typeof tag === 'string' && tag.trim());
}

function plainTextFromContent(content) {
  const parts = [];
  const visit = (value) => {
    if (typeof value === 'string') {
      parts.push(value);
      return;
    }
    if (Array.isArray(value)) {
      value.forEach(visit);
      return;
    }
    if (!value || typeof value !== 'object') return;
    if (typeof value.text === 'string') parts.push(value.text);
    if (Array.isArray(value.content)) value.content.forEach(visit);
  };
  visit(content);
  return parts.join('\n').trim();
}

function normalizeContent(raw) {
  if (raw === null || raw === undefined) return null;
  if (isEncryptedContent(raw)) return null;
  if (typeof raw === 'string') {
    const trimmed = raw.trim();
    if (!trimmed) return { type: 'doc', content: [] };
    try {
      return JSON.parse(trimmed);
    } catch {
      // Legacy plain-text bodies are readable; ciphertext is not.
      return { type: 'doc', content: [{ type: 'paragraph', content: [{ type: 'text', text: trimmed }] }] };
    }
  }
  return raw;
}

/** One note in the shape the export renders, independent of where it came from. */
function toExportNote(meta = {}, content = undefined) {
  const rawContent = content !== undefined ? content : meta.content;
  const normalized = normalizeContent(rawContent);
  return {
    id: meta.id,
    title: meta.title || 'Untitled',
    createdAt: meta.createdAt ?? null,
    updatedAt: meta.updatedAt ?? null,
    tags: normalizeTags(meta),
    folderId: meta.folderId ?? null,
    isArchived: meta.isArchived === true,
    locked: meta.isLocked === true || isEncryptedContent(rawContent),
    content: normalized,
    unreadable: normalized === null,
  };
}

const ASSET_REF_RE =
  /(?:assets|file-assets):\/\/([^/\s"'<>]+)\/([^\s"'<>)]+)/g;

function cleanAssetFileName(value) {
  const withoutQuery = String(value || '').split(/[?#]/)[0];
  try {
    return decodeURIComponent(withoutQuery);
  } catch {
    return withoutQuery;
  }
}

/** Every local asset reference anywhere in a note body, deduplicated. */
function collectAssetRefs(content) {
  const found = new Map();
  const visit = (value) => {
    if (typeof value === 'string') {
      ASSET_REF_RE.lastIndex = 0;
      let match;
      while ((match = ASSET_REF_RE.exec(value)) !== null) {
        const ref = match[0];
        if (found.has(ref)) continue;
        const filename = cleanAssetFileName(match[2]);
        if (!filename) continue;
        found.set(ref, { ref, assetId: match[1], filename });
      }
      return;
    }
    if (Array.isArray(value)) {
      value.forEach(visit);
      return;
    }
    if (value && typeof value === 'object') {
      Object.values(value).forEach(visit);
    }
  };
  visit(content);
  return [...found.values()];
}

function safeZipSegment(value, fallback) {
  const cleaned = String(value || '')
    .replace(/\\/g, '/')
    .split('/')
    .filter((part) => part && part !== '.' && part !== '..')
    .join('-');
  return sanitizeFileName(cleaned, fallback);
}

function assetZipPath(workspaceFolder, assetId, filename) {
  return [
    'assets',
    safeZipSegment(workspaceFolder, 'workspace'),
    safeZipSegment(assetId, 'assets'),
    safeZipSegment(filename, 'file'),
  ].join('/');
}

/** Frontmatter required by the export contract: title, id, dates, tags. */
function buildExportFrontmatter(note = {}) {
  const lines = [
    '---',
    `title: ${yamlString(note.title || 'Untitled')}`,
    `id: ${yamlString(note.id || '')}`,
  ];
  const created = isoOrNull(note.createdAt);
  if (created) lines.push(`created: ${created}`);
  const updated = isoOrNull(note.updatedAt);
  if (updated) lines.push(`updated: ${updated}`);
  const tags = normalizeTags(note);
  if (tags.length) {
    lines.push('tags:');
    tags.forEach((tag) => lines.push(`  - ${yamlString(tag)}`));
  } else {
    lines.push('tags: []');
  }
  lines.push('---');
  return lines.join('\n');
}

/**
 * Point asset links at the zip's shared `assets/<workspace>/` tree. Both the
 * Markdown and HTML files sit two levels below the zip root.
 */
function rewriteAssetRefs(text, workspaceFolder) {
  const prefix = `../../assets/${safeZipSegment(workspaceFolder, 'workspace')}/`;
  return String(text ?? '')
    .replace(/\]\(assets\//g, `](${prefix}`)
    .replace(/src="assets\//g, `src="${prefix}`)
    .replace(/href="assets\//g, `href="${prefix}`);
}

export function renderNoteMarkdown(note, { workspaceFolder = '' } = {}) {
  let body = '';
  try {
    body = tiptapToMarkdown(note.content, { noteId: note.id });
  } catch (err) {
    logger.warn('[export] markdown render failed:', note.id, err?.message);
    body = plainTextFromContent(note.content);
  }
  return `${buildExportFrontmatter(note)}\n\n${rewriteAssetRefs(
    body,
    workspaceFolder
  )}\n`;
}

const HTML_DOCUMENT_STYLE = `
body { font-family: -apple-system, BlinkMacSystemFont, 'Segoe UI', sans-serif; line-height: 1.6; color: #1f2937; max-width: 46rem; margin: 2rem auto; padding: 0 1.25rem; }
h1.export-title { font-size: 2rem; line-height: 1.2; margin: 0 0 1.5rem; }
img, video { max-width: 100%; height: auto; }
pre { background: #f3f4f6; padding: 0.75rem; border-radius: 0.5rem; overflow-x: auto; }
blockquote { border-left: 3px solid #d1d5db; margin-left: 0; padding-left: 1rem; color: #4b5563; }
table { border-collapse: collapse; }
td, th { border: 1px solid #d1d5db; padding: 0.25rem 0.5rem; }
`.trim();

function renderNoteHtml(note, { workspaceFolder = '' } = {}) {
  let body = '';
  try {
    body = tiptapToHtml(note.content, { noteId: note.id });
  } catch (err) {
    logger.warn('[export] html render failed:', note.id, err?.message);
    body = `<p>${escapeHtml(plainTextFromContent(note.content))}</p>`;
  }
  const title = escapeHtml(note.title || 'Untitled');
  return `<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width, initial-scale=1">
  <title>${title}</title>
  <style>${HTML_DOCUMENT_STYLE}</style>
</head>
<body>
  <h1 class="export-title">${title}</h1>
  ${rewriteAssetRefs(body, workspaceFolder)}
</body>
</html>
`;
}

function uniqueNames(items, getBase) {
  const names = {};
  const used = new Set();
  for (const item of items) {
    const base = safeZipSegment(getBase(item), 'Untitled');
    let candidate = base;
    let index = 2;
    while (used.has(candidate.toLowerCase())) {
      candidate = `${base} (${index})`;
      index += 1;
    }
    used.add(candidate.toLowerCase());
    names[item.id] = candidate;
  }
  return names;
}

function workspaceFolderNames(workspaces) {
  return uniqueNames(
    workspaces,
    (workspace) => workspace.name || workspace.id || 'workspace'
  );
}

function noteFileNames(notes) {
  return uniqueNames(notes, (note) => note.title || 'Untitled');
}

function attachmentStatusEntry(workspaceId, noteId, ref, status, zipPath = null) {
  return { workspaceId, noteId, ref: ref.ref, path: zipPath, status };
}

/**
 * Render every selected format into an in-memory zip. Pure apart from the
 * injected `readAsset` reader, so tests can feed it fixtures.
 */
export async function buildAccountExportZip({
  workspaces = [],
  formats = defaultExportFormats(),
  notesByWorkspace = {},
  serverManifest = null,
  avatar = null,
  readAsset = null,
  backupFiles = [],
  skipped = [],
  generatedAt = new Date(),
} = {}) {
  const zip = new JSZip();
  const folders = workspaceFolderNames(workspaces);
  const summary = {
    generatedAt: new Date(generatedAt).toISOString(),
    workspaces: workspaces.map((workspace) => ({
      id: workspace.id,
      name: workspace.name || workspace.id,
    })),
    formats: {
      markdown: !!formats.markdown,
      json: !!formats.json,
      html: !!formats.html,
      backup: !!formats.backup,
    },
    notes: 0,
    markdownFiles: 0,
    htmlFiles: 0,
    attachments: 0,
    serverManifest: false,
    avatar: false,
    backupFiles: 0,
    skipped: [...skipped],
  };
  const attachments = [];
  const notesJson = {
    generatedAt: summary.generatedAt,
    workspaces: [],
  };
  const exportedAssets = new Set();

  for (const workspace of workspaces) {
    const folder = folders[workspace.id];
    const notes = Array.isArray(notesByWorkspace[workspace.id])
      ? notesByWorkspace[workspace.id]
      : [];
    const fileNames = noteFileNames(notes);
    const workspaceJson = {
      id: workspace.id,
      name: workspace.name || '',
      notes: [],
    };

    for (const note of notes) {
      if (note.locked) {
        summary.skipped.push({
          kind: 'note',
          workspaceId: workspace.id,
          noteId: note.id,
          title: note.title,
          reason: 'locked',
        });
        continue;
      }
      if (!note.content) {
        summary.skipped.push({
          kind: 'note',
          workspaceId: workspace.id,
          noteId: note.id,
          title: note.title,
          reason: 'unreadable',
        });
        continue;
      }

      summary.notes += 1;
      const base = fileNames[note.id] || sanitizeFileName(note.title);
      const links = [];
      for (const ref of collectAssetRefs(note.content)) {
        const zipPath = assetZipPath(folder, ref.assetId, ref.filename);
        links.push({ ref: ref.ref, path: zipPath });
        if (exportedAssets.has(zipPath)) continue;
        if (!readAsset) {
          attachments.push(
            attachmentStatusEntry(workspace.id, note.id, ref, 'not-read', zipPath)
          );
          continue;
        }
        try {
          const data = await readAsset(ref, {
            workspaceId: workspace.id,
            noteId: note.id,
          });
          if (data && data.length) {
            zip.file(zipPath, data);
            exportedAssets.add(zipPath);
            summary.attachments += 1;
            attachments.push(
              attachmentStatusEntry(workspace.id, note.id, ref, 'included', zipPath)
            );
          } else {
            attachments.push(
              attachmentStatusEntry(workspace.id, note.id, ref, 'missing')
            );
            summary.skipped.push({
              kind: 'attachment',
              workspaceId: workspace.id,
              noteId: note.id,
              ref: ref.ref,
              reason: 'missing',
            });
          }
        } catch (err) {
          attachments.push(
            attachmentStatusEntry(workspace.id, note.id, ref, 'unreadable')
          );
          summary.skipped.push({
            kind: 'attachment',
            workspaceId: workspace.id,
            noteId: note.id,
            ref: ref.ref,
            reason: 'unreadable',
            message: err?.message || '',
          });
        }
      }

      if (formats.markdown) {
        zip.file(
          `markdown/${folder}/${base}.md`,
          renderNoteMarkdown(note, { workspaceFolder: folder })
        );
        summary.markdownFiles += 1;
      }
      if (formats.html) {
        zip.file(
          `html/${folder}/${base}.html`,
          renderNoteHtml(note, { workspaceFolder: folder })
        );
        summary.htmlFiles += 1;
      }

      workspaceJson.notes.push({
        id: note.id,
        title: note.title,
        createdAt: note.createdAt ?? null,
        updatedAt: note.updatedAt ?? null,
        tags: normalizeTags(note),
        folderId: note.folderId ?? null,
        isArchived: note.isArchived === true,
        content: note.content,
        attachments: links,
      });
    }

    notesJson.workspaces.push(workspaceJson);
  }

  if (formats.json) {
    zip.file('json/notes.json', JSON.stringify(notesJson, null, 2));
    zip.file(
      'json/attachments.json',
      JSON.stringify({ generatedAt: summary.generatedAt, files: attachments }, null, 2)
    );
    if (serverManifest) {
      zip.file('json/server.json', JSON.stringify(serverManifest, null, 2));
      summary.serverManifest = true;
    }
  }

  if (avatar?.bytes?.length) {
    zip.file(avatar.path || 'profile/avatar.jpg', avatar.bytes);
    summary.avatar = true;
  }

  for (const file of backupFiles || []) {
    if (!file?.path || !file.data) continue;
    zip.file(`backup/${file.path}`, file.data);
    summary.backupFiles += 1;
  }

  zip.file('export-summary.json', JSON.stringify(summary, null, 2));
  return { zip, summary };
}

/**
 * Read one workspace's notes without switching the app over to it: the active
 * workspace comes from the note store, every other one from its stored meta
 * doc plus per-note snapshots.
 */
export async function loadWorkspaceNotes(
  workspaceId,
  { activeWorkspaceId = '', noteStore = null } = {}
) {
  if (!workspaceId) return { readable: false, notes: [] };

  if (workspaceId === activeWorkspaceId) {
    let store = noteStore;
    if (!store) {
      const { useNoteStore } = await import('@/store/note');
      store = useNoteStore();
    }
    const list = Object.values(store?.data || {}).filter((note) => note?.id);
    const ids = list.map((note) => note.id);
    let contents = {};
    if (ids.length) {
      try {
        const { readNoteContents } = await import('@/lib/yjs/meta-store');
        contents = await readNoteContents(ids);
      } catch (err) {
        logger.warn('[export] active workspace content read failed:', err?.message);
      }
    }
    return {
      readable: true,
      notes: list.map((note) =>
        toExportNote(note, contents[note.id] ?? note.content)
      ),
    };
  }

  const { readWorkspaceMeta } = await import('@/lib/workspace-repair');
  const meta = await readWorkspaceMeta(workspaceId);
  if (!meta.readable) return { readable: false, notes: [] };

  const ids = Object.keys(meta.notes || {});
  let contents = {};
  if (ids.length) {
    try {
      const { readWorkspaceNoteContents } = await import('@/lib/yjs/meta-store');
      contents = await readWorkspaceNoteContents(workspaceId, ids);
    } catch (err) {
      logger.warn('[export] workspace content read failed:', workspaceId, err?.message);
    }
  }
  return {
    readable: true,
    notes: ids.map((id) => toExportNote(meta.notes[id], contents[id])),
  };
}

async function readAssetBytes(ref) {
  const appDirectory = await getAppDirectory();
  const target = path.join(appDirectory, 'assets', ref.assetId, ref.filename);
  // Stored assets are sealed on disk: fs:readData returns the decrypted bytes.
  return base64ToUint8Array(await readData(target));
}

async function readDirectoryFiles(root, relative = '') {
  const target = relative ? path.join(root, relative) : root;
  let entries = [];
  try {
    entries = await readDir(target);
  } catch {
    return [];
  }
  const files = [];
  for (const entry of entries) {
    const rel = relative ? `${relative}/${entry}` : entry;
    const full = path.join(root, rel);
    const info = await stat(full);
    if (info?.isDirectory) {
      files.push(...(await readDirectoryFiles(root, rel)));
    } else if (info?.isFile) {
      files.push({ path: rel, data: await readFileBinaryBytes(full) });
    }
  }
  return files;
}

function avatarExportPath(avatarPath) {
  const match = String(avatarPath || '').match(
    /\.(jpe?g|png|webp|gif)(?:[?#]|$)/i
  );
  const ext = (match?.[1] || 'jpg').toLowerCase().replace('jpeg', 'jpg');
  return `profile/avatar.${ext}`;
}

function normalizeSelectedWorkspaces(workspaces, workspaceIds) {
  const wanted = new Set((workspaceIds || []).filter(Boolean));
  const byId = new Map();
  for (const workspace of workspaces || []) {
    if (!workspace?.id) continue;
    if (wanted.size && !wanted.has(workspace.id)) continue;
    byId.set(workspace.id, {
      id: workspace.id,
      name: workspace.name || workspace.id,
    });
  }
  for (const id of wanted) {
    if (!byId.has(id)) byId.set(id, { id, name: id });
  }
  return [...byId.values()];
}

/**
 * Full export flow after the dialog confirmed workspaces and formats: pick a
 * folder, gather everything, write one zip there, and report what was skipped.
 */
export async function exportAccountDataToFolder({
  dir,
  workspaceIds = [],
  workspaces = [],
  formats = defaultExportFormats(),
  baseUrl = '',
  activeWorkspaceId = '',
  noteStore = null,
  onProgress = () => {},
} = {}) {
  assertExportAllowed();
  if (!dir) throw new Error('Choose a folder for the export.');
  const selected = normalizeSelectedWorkspaces(workspaces, workspaceIds);
  if (!selected.length) throw new Error('Choose at least one workspace.');

  const skipped = [];
  const notesByWorkspace = {};

  for (const workspace of selected) {
    onProgress({ phase: 'reading', workspaceId: workspace.id });
    try {
      const result = await loadWorkspaceNotes(workspace.id, {
        activeWorkspaceId,
        noteStore,
      });
      notesByWorkspace[workspace.id] = result.notes;
      if (!result.readable) {
        skipped.push({
          kind: 'workspace',
          workspaceId: workspace.id,
          title: workspace.name,
          reason: 'unreadable',
        });
      }
    } catch (err) {
      notesByWorkspace[workspace.id] = [];
      skipped.push({
        kind: 'workspace',
        workspaceId: workspace.id,
        title: workspace.name,
        reason: err?.message || 'unreadable',
      });
    }
  }

  // Always fetched: JSON embeds it and the profile avatar needs its path.
  let serverManifest = null;
  onProgress({ phase: 'server' });
  try {
    serverManifest = await getAccountExport({ baseUrl });
  } catch (err) {
    if (formats.json) {
      skipped.push({
        kind: 'server',
        reason: err?.message || 'unavailable',
      });
    }
  }

  let avatar = null;
  const avatarPath = serverManifest?.profile?.avatarPath;
  if (avatarPath) {
    try {
      const bytes = await getApiClient(baseUrl).getBinary(avatarPath);
      if (bytes?.length) avatar = { bytes, path: avatarExportPath(avatarPath) };
      else skipped.push({ kind: 'avatar', reason: 'empty' });
    } catch (err) {
      skipped.push({ kind: 'avatar', reason: err?.message || 'unavailable' });
    }
  }

  let backupFiles = [];
  let staging = null;
  if (formats.backup) {
    onProgress({ phase: 'backup' });
    try {
      staging = path.join(
        await getHelperPath('temp'),
        `beaver-account-export-${Date.now()}`
      );
      const backupDir = path.join(staging, 'backup');
      await exportBackup(
        backupDir,
        selected.map((workspace) => workspace.id)
      );
      backupFiles = await readDirectoryFiles(backupDir);
    } catch (err) {
      skipped.push({ kind: 'backup', reason: err?.message || 'failed' });
    } finally {
      if (staging) await removePath(staging).catch(() => {});
    }
  }

  const generatedAt = new Date();
  onProgress({ phase: 'building' });
  const { zip, summary } = await buildAccountExportZip({
    workspaces: selected,
    formats,
    notesByWorkspace,
    serverManifest,
    avatar,
    readAsset: readAssetBytes,
    backupFiles,
    skipped,
    generatedAt,
  });

  const bytes = await zip.generateAsync({
    type: 'uint8array',
    compression: 'DEFLATE',
    compressionOptions: { level: 6 },
  });
  const fileName = `beaver-account-export-${dateStamp(generatedAt)}.zip`;

  onProgress({ phase: 'writing' });
  // Stage the zip locally, then copy it in one operation: scoped destinations
  // receive bytes through fs:copy, while fs:writeFile there expects text.
  const outputDir = path.join(
    dir,
    `Beaver Account Export ${dateStamp(generatedAt)}`
  );
  const tempRoot = path.join(
    await getHelperPath('temp'),
    `beaver-account-export-zip-${Date.now()}`
  );
  const tempFile = path.join(tempRoot, fileName);
  try {
    await ensureDir(outputDir);
    await writeFile(tempFile, uint8ArrayToBase64(bytes));
    await copyPath(tempFile, outputDir);
  } catch (err) {
    await removePath(path.join(outputDir, fileName)).catch(() => {});
    throw err;
  } finally {
    await removePath(tempRoot).catch(() => {});
  }

  summary.fileName = fileName;
  summary.filePath = path.join(outputDir, fileName);
  return summary;
}

/** Ask for the export folder; returns '' when the user cancels. */
export async function chooseAccountExportFolder(title = 'Export account data') {
  const { canceled, filePaths } = await openDialog({
    title,
    properties: ['openDirectory'],
    useScopedStorage: true,
  });
  if (canceled || !filePaths?.length) return '';
  return filePaths[0];
}
