import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';

function source(relative) {
  return readFileSync(resolve(process.cwd(), relative), 'utf8');
}

describe('note open fixes', () => {
  it('indexes spotlight items with a deep link url', () => {
    const sync = source('src/utils/platform/spotlightSync.js');
    expect(sync).toContain("beaver-notes://note/");
    expect(sync).toContain('url:');
  });

  it('declares the Core Spotlight activity type in both plists', () => {
    expect(source('buildResources/info-mac.plist')).toContain('NSUserActivityTypes');
    expect(source('buildResources/info-mac.plist')).toContain('CSSearchableItemActionType');
    expect(source('src-tauri/Info.ios.plist')).toContain('NSUserActivityTypes');
    expect(source('src-tauri/Info.ios.plist')).toContain('CSSearchableItemActionType');
  });

  it('routes deep links to a note by id', () => {
    const shell = source('src/composable/useAppShell.js');
    expect(shell).toContain("path.startsWith('note/')");
  });

  it('queues deep links until the frontend signals ready', () => {
    const state = source('src-tauri/src/shared/state.rs');
    const appCmd = source('src-tauri/src/commands/app.rs');
    const lib = source('src-tauri/src/lib.rs');
    expect(state).toContain('pending_deep_links');
    expect(lib).toContain('frontend_ready');
    expect(appCmd).toContain('pending_deep_links');
  });

  it('opens the last edited note for local users, not just authenticated ones', () => {
    const shell = source('src/composable/useAppShell.js');
    const restore = shell.indexOf("localStorage.getItem('lastNoteEdit')");
    const authBlockEnd = shell.indexOf('pre-sync auth/workspace hydrate failed');
    expect(restore).toBeGreaterThan(-1);
    expect(authBlockEnd).toBeGreaterThan(-1);
    // Restore must sit after the auth block's catch, not inside the auth branch.
    expect(restore).toBeGreaterThan(authBlockEnd);
  });

  it('validates the last edited note before navigating', () => {
    const actions = source('src/composable/useAppShellActions.js');
    const fn = actions.indexOf('function openLastEdited()');
    expect(fn).toBeGreaterThan(-1);
    const body = actions.slice(fn, fn + 900);
    expect(body).toContain('getById');
    expect(body).toContain('lastNoteWorkspace');
  });
});
