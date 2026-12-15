import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';

const source = (relative) => readFileSync(resolve(process.cwd(), relative), 'utf8');

describe('cold-start file open', () => {
  it('queues file opens until the frontend signals ready instead of dropping them', () => {
    const bootstrap = source('src-tauri/src/bootstrap.rs');
    const i = bootstrap.indexOf('fn queue_or_emit_file_open');
    expect(i).toBeGreaterThan(-1);
    const fn = bootstrap.slice(i, bootstrap.indexOf('\n}', i));
    // Cold launch: webview exists but no JS listener is mounted, so emit_to
    // returns Ok and the event is silently lost. Queue until app_ready instead.
    expect(fn).toContain('frontend_ready');
    expect(fn).toContain('pending.push(path)');
  });

  it('flushes queued file opens on app_ready', () => {
    const app = source('src-tauri/src/commands/app.rs');
    const i = app.indexOf('pub(crate) fn app_ready');
    expect(i).toBeGreaterThan(-1);
    const fn = app.slice(i, app.indexOf('\n}', i));
    expect(fn).toContain('pending_open_files');
    expect(fn).toContain('file-opened');
  });

  it('has a JS file-opened listener that waits for stores before importing', () => {
    const shell = source('src/composable/useAppShell.js');
    const i = shell.indexOf('onFileOpened(async');
    expect(i).toBeGreaterThan(-1);
    const listener = shell.slice(i, i + 900);
    expect(listener).toContain('retrieved.value');
  });
});
