import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';

const readRepoFile = (relativePath) =>
  readFileSync(resolve(process.cwd(), relativePath), 'utf8');

describe('native close support', () => {
  it('grants the JS close hook permission to force-close the window', () => {
    const capability = JSON.parse(
      readRepoFile('src-tauri/capabilities/default.json'),
    );

    expect(capability.permissions).toContain('core:window:allow-destroy');
  });

  it('wires Linux exit and close menu items to a graceful close', () => {
    const menu = readRepoFile('src-tauri/src/menu.rs');

    expect(menu).toMatch(/MenuItem::with_id\(\s*app,\s*"exit"/);
    expect(menu).toMatch(/MenuItem::with_id\(\s*app,\s*"close"/);
    expect(menu).toMatch(/"exit"\s*\|\s*"close"/);
    expect(menu).toMatch(/window\.close\(\)/);
  });
});
