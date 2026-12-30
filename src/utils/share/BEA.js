import { useNoteStore } from '../../store/note';
import { useLabelStore } from '@/store/label';
import { useI18nStore } from '@/store/i18n';
import { readNoteContents } from '@/lib/yjs/meta-store.js';
import { path } from '@/lib/tauri-bridge';
import { getAppDirectory } from '@/lib/native/app';
import { readDir } from '@/lib/native/fs';
import {
  chooseExportDirectory,
  readExportData,
  writeExportJson,
} from '@/lib/native/exports';
import { sanitizeNoteContent } from '@/utils/note/contentSecurity.js';
import { invokeCommand } from '@/lib/tauri/commands';

const MAX_ASSET_BASE64_LENGTH = 64 * 1024 * 1024;

// SC-4-01: the note id from a .bea file is attacker-controlled and feeds
// storage paths; only nanoid-shaped ids (no separators, dots or JS magic
// keys) are honored, everything else gets a locally generated id.
const SAFE_NOTE_ID_RE = /^(?!(?:__proto__|constructor|prototype)$)[A-Za-z0-9_-]{1,64}$/;

export function safeImportedNoteId(id) {
  const value = String(id || '');
  return SAFE_NOTE_ID_RE.test(value) ? value : '';
}

const MAX_ASSET_KEY_LENGTH = 255;
const ASSET_KEY_CONTROL_RE = /[\0-\x1f\x7f]/;

/**
 * Asset keys come straight from the imported .bea JSON and are joined onto a
 * storage path, so validate before sanitize (SC-4-01). Rejects absolute
 * paths, '..'/'.' segments, control chars, whitespace-only and overlong
 * keys. Everything else (spaces, unicode, dots) is a legitimate filename
 * and is flattened by sanitizeFilename at write time.
 */
export function isSafeAssetKey(key) {
  if (typeof key !== 'string') return false;
  const value = key.trim();
  if (!value || value.length > MAX_ASSET_KEY_LENGTH) return false;
  if (ASSET_KEY_CONTROL_RE.test(value)) return false;
  if (
    value.startsWith('/') ||
    value.startsWith('\\') ||
    /^[A-Za-z]:/.test(value)
  ) {
    return false;
  }
  const segments = value.split(/[/\\]/);
  if (segments.some((seg) => seg === '' || seg === '.' || seg === '..')) {
    return false;
  }
  return true;
}

export function isInsideDir(target, dir) {
  const norm = (p) => String(p).replace(/\\/g, '/').replace(/\/+$/, '');
  const cleanDir = norm(dir);
  return norm(target).startsWith(`${cleanDir}/`);
}

export function decodeImportedAsset(base64Data) {
  if (
    typeof base64Data !== 'string' ||
    !base64Data ||
    base64Data.length > MAX_ASSET_BASE64_LENGTH
  ) {
    return null;
  }
  try {
    const decoded = atob(base64Data);
    if (!decoded) return null;
    return Uint8Array.from(decoded, (c) => c.charCodeAt(0));
  } catch {
    return null;
  }
}

/**
 * Point asset refs at the id the note actually got. Needed when a crafted
 * id was rejected and the store generated its own (SC-4-01).
 */
export function rewriteImportedAssetRefs(content, fromId, toId) {
  const from = String(fromId || '');
  if (!from || from === toId) return content;
  const prefixes = ['assets://', 'file-assets://'];
  const walk = (node) => {
    if (!node || typeof node !== 'object') return;
    if (typeof node.attrs?.src === 'string') {
      prefixes.forEach((scheme) => {
        const fromPrefix = `${scheme}${from}/`;
        if (node.attrs.src.startsWith(fromPrefix)) {
          node.attrs.src = `${scheme}${toId}/${node.attrs.src.slice(fromPrefix.length)}`;
        }
      });
    }
    if (Array.isArray(node.content)) node.content.forEach(walk);
    if (Array.isArray(node.marks)) node.marks.forEach(walk);
  };
  walk(content);
  return content;
}

function getShareTranslations() {
  try {
    return useI18nStore().messages?.share || {};
  } catch {
    return {};
  }
}

async function encodeAssets(sourcePath) {
  const assets = {};
  try {
    const files = await readDir(sourcePath);
    for (const file of files) {
      const filePath = path.join(sourcePath, file);
      const base64Data = await readExportData(filePath);
      if (!base64Data) {
        console.warn(`File ${file} could not be read or is empty.`);
        assets[file] = '';
        continue;
      }
      assets[file] = base64Data;
    }
  } catch (error) {
    console.error(`Error reading assets from ${sourcePath}:`, error);
  }
  return assets;
}

async function chooseRootExportDir(title) {
  const { canceled, filePaths = [] } = await chooseExportDirectory(title);
  if (canceled || !filePaths.length) return null;
  return filePaths[0];
}

export async function exportBEA(noteId, noteTitle) {
  const noteStore = useNoteStore();
  const share = getShareTranslations();
  try {
    const rootDir = await chooseRootExportDir(
      share.exportNoteDialogTitle || 'Export note'
    );
    if (!rootDir) return;
    const noteToExport = noteStore.data[noteId];
    if (!noteToExport) {
      console.warn(`Note with ID ${noteId} not found for export.`);
      return;
    }
    const appDirectory = await getAppDirectory();
    const assetsSource = path.join(appDirectory, 'assets', noteId);
    const assets = {
      notesAssets: await encodeAssets(assetsSource),
      fileAssets: {},
    };
    // Content lives in per-note Yjs docs; fall back to any in-memory copy.
    const contents = await readNoteContents([noteId]);
    const exportedData = {
      data: {
        id: noteId,
        title: noteToExport.title,
        content: contents[noteId] ?? noteToExport.content,
        isLocked: !!noteToExport.isLocked,
        assets,
        labels: noteToExport.labels || [],
      },
    };
    const outputFileName = `${noteTitle}.bea`;
    await writeExportJson(path.join(rootDir, outputFileName), exportedData);
  } catch (error) {
    console.error(error);
  }
}

export async function importBEA(filePath, router, store, folderId = null) {
  // The native command reads and parses the .bea and streams every asset to
  // disk; only note metadata/content crosses the bridge, so large notes no
  // longer OOM the webview and the per-asset base64 cap does not apply.
  const fileData = await invokeCommand('import:bea', { path: filePath });
  if (!fileData || !fileData.id || !fileData.title || !fileData.content)
    throw new Error('Invalid file format or empty file.');
  await processImportedNote(fileData, router, folderId);
  return true;
}

async function processImportedNote(noteData, router, folderId = null) {
  const noteStore = useNoteStore();
  const labelStore = useLabelStore();
  try {
    for (const label of noteData.labels || []) {
      if (!labelStore.data.includes(label)) await labelStore.add(label);
    }
    // The native importer validated the id and wrote assets under it.
    const noteId = noteData.id;
    const isLocked =
      typeof noteData.isLocked === 'boolean'
        ? noteData.isLocked
        : !!(noteData.lockedNotes && noteData.lockedNotes[noteId]);
    const content = sanitizeNoteContent(noteData.content);
    // First-line mode: derive the title from the first body line. A
    // stored title that differs would be glued on top by the open-time
    // migration, duplicating it; a BEA exported from the new mode always has
    // title === first line, so this is a no-op for those.
    let title = noteData.title;
    try {
      const { getSettingSync } = await import('@/lib/settings.js');
      if (getSettingSync('firstLineTitle') === true) {
        const { extractFirstLineTitle } = await import(
          '@/utils/note/firstLineTitle.js'
        );
        title = extractFirstLineTitle(content) || '';
      }
    } catch {}
    const notePayload = {
      id: noteId,
      title,
      content,
      labels: noteData.labels || [],
      folderId,
      isLocked,
    };
    if (noteStore.data[noteId]) await noteStore.update(noteId, notePayload);
    else await noteStore.add(notePayload);
    // Assets were written natively under this note's id already.
    await noteStore.retrieve();
    router.push('/note/' + noteId);
  } catch (error) {
    console.error('Error processing imported note:', error);
    throw error;
  }
}
