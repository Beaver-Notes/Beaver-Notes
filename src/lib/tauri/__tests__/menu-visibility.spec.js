import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';

const menuSource = readFileSync(
  resolve(process.cwd(), 'src-tauri/src/menu.rs'),
  'utf8',
);

describe('native menu visibility', () => {
  it('re-applies stored visibility after rebuilding the menu instead of trusting window visibility', () => {
    const start = menuSource.indexOf('pub(crate) fn rebuild_menu');
    const end = menuSource.indexOf('/// Rebuild after a frontend language change');
    const rebuild = menuSource.slice(start, end);
    const setMenuAt = rebuild.indexOf('app.set_menu(menu)');
    const applyStoredAt = rebuild.indexOf(
      'crate::settings_boot::apply_stored_ui_settings(app, state.inner())',
    );

    // set_menu() re-shows the menu, so the stored visibilityMenubar value must
    // be applied afterwards. The Rust behaviour of that helper is covered by
    // settings_boot::tests::menu_rebuild_reapplies_stored_hidden_state_after_set_menu_reshows_it.
    expect(setMenuAt).toBeGreaterThan(-1);
    expect(applyStoredAt).toBeGreaterThan(setMenuAt);
    expect(rebuild).not.toContain('is_menu_visible()');
  });
});
