import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';

function source(relativePath) {
  return readFileSync(resolve(process.cwd(), relativePath), 'utf8');
}

describe('iPad safe-area surface', () => {
  it('paints the CSS safe-area overlay fully opaque', () => {
    const css = source('src/assets/css/style.css');
    const block = css.match(/\.safe-area-overlay\s*\{[^}]*\}/)?.[0] || '';
    expect(block).not.toMatch(/opacity:\s*0\.9/);
  });

  it('registers the native status bar commands in the plugin', () => {
    const lib = source('vendor/tauri-plugin-safe-area-insets-css/src/lib.rs');
    expect(lib).toContain('commands::set_background_color');
    expect(lib).toContain('commands::set_style');

    const swift = source('vendor/tauri-plugin-safe-area-insets-css/ios/Sources/InsetPlugin.swift');
    expect(swift).toContain('@objc public func setBackgroundColor');
    expect(swift).toContain('@objc public func setStyle');
    const defaultPermissions = readFileSync(
      resolve(
        process.cwd(),
        'vendor/tauri-plugin-safe-area-insets-css/permissions/default.toml',
      ),
      'utf8',
    );
    expect(defaultPermissions).toContain('allow-set-background-color');
    expect(defaultPermissions).toContain('allow-set-style');
  });

  it('parses hex colors from the theme surface', () => {
    const swift = source('vendor/tauri-plugin-safe-area-insets-css/ios/Sources/InsetPlugin.swift');
    expect(swift).toMatch(/hasPrefix\("#"\)/);
  });
});
