import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';

function source(relative) {
  return readFileSync(resolve(process.cwd(), relative), 'utf8').replace(/\r\n/g, '\n');
}

function between(text, start, end) {
  const from = text.indexOf(start);
  const to = text.indexOf(end, from);
  return from > -1 && to > from ? text.slice(from, to) : '';
}

describe('large bea import', () => {
  it('registers a native import_bea command that parses on the native side', () => {
    const lib = source('src-tauri/src/lib.rs');
    const specta = source('src-tauri/src/specta_setup.rs');
    expect(lib).toContain('commands::fs::import_bea');
    expect(specta).toContain('crate::commands::fs::import_bea');
  });

  it('imports .bea through the native command instead of buffering the whole file', () => {
    const bea = source('src/utils/share/BEA.js');
    expect(bea).toContain("invokeCommand('import:bea'");
    const importFn = between(
      bea,
      'export async function importBEA',
      'async function processImportedNote'
    );
    expect(importFn).not.toContain('readImportJson(filePath)');
    expect(importFn).not.toContain('stat(filePath)');
  });

  it('does not echo base64 assets back across the bridge from import_bea', () => {
    const fs = source('src-tauri/src/commands/fs.rs');
    // The native result must replace the asset maps with empty ones; returning
    // the parsed data unchanged re-introduces the multi-hundred-MB bridge
    // payload. `read_bea_meta` builds that result, and it must never carry the
    // assets it skipped.
    expect(fs).toMatch(
      /\.insert\(\s*"assets"\.into\(\),\s*serde_json::json!/,
    );
    const meta = between(fs, 'fn read_bea_meta', 'fn write_bea_assets');
    expect(meta).toContain('serde::de::IgnoredAny');
    expect(meta).toContain('serde_json::json!({ "notesAssets": {}, "fileAssets": {} })');
  });

  it('does not reference the deleted claimedId variable in the lockedNotes fallback', () => {
    const bea = source('src/utils/share/BEA.js');
    const processFn = between(
      bea,
      'async function processImportedNote',
      '\n}\n'
    );
    expect(processFn.length).toBeGreaterThan(0);
    expect(processFn).not.toContain('claimedId');
    // The legacy lockedNotes lookup must use the validated note id.
    expect(processFn).toContain('noteData.lockedNotes[noteId]');
  });

  it('surfaces a visible error when note import fails', () => {
    const shell = source('src/composable/useAppShell.js');
    expect(shell).toContain("import { useDialog } from '@/lib/dialog'");
    const confirm = between(
      shell,
      'async function handleImportConfirm',
      'function handleImportCancel'
    );
    expect(confirm).toContain('useDialog().alert');
  });
});
