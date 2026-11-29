import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';

const menuSource = readFileSync(
  resolve(process.cwd(), 'src-tauri/src/menu.rs'),
  'utf8',
);

describe('native menu visibility', () => {
  it('preserves the hidden state when the menu is rebuilt', () => {
    const start = menuSource.indexOf('pub(crate) fn rebuild_menu');
    const end = menuSource.indexOf('/// Rebuild after a frontend language change');
    const rebuild = menuSource.slice(start, end);

    expect(rebuild).toContain('is_menu_visible()');
    expect(rebuild).toContain('hide_menu()');
  });
});
