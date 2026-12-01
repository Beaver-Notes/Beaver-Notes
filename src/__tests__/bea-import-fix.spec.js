import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';

function source(relative) {
  return readFileSync(resolve(process.cwd(), relative), 'utf8');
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
