import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';

function source(relative) {
  return readFileSync(resolve(process.cwd(), relative), 'utf8');
}

// Behavioural coverage for the settings parts of #471 lives in
// settings-boot-proof.spec.ts (bounded wait and onboarding proof),
// settings-boot.spec.js (real boot mounts after the timeout and applies a late
// snapshot) and settings-startup-routing.spec.js (router guards).
describe('issue 471 startup hardening', () => {
  it('registers JS menu listeners before the onboarding early return', () => {
    const shell = source('src/composable/useAppShell.js');
    const listener = shell.indexOf("backend.listen('menu-new-note'");
    const earlyReturn = shell.indexOf('if (!onboardingCompleted)');
    expect(listener).toBeGreaterThan(-1);
    expect(earlyReturn).toBeGreaterThan(-1);
    expect(listener).toBeLessThan(earlyReturn);
  });

  it('paints before the keystore reads, and bounds the account adoption', () => {
    // On Linux the first credential read goes over D-Bus (Secret Service), and
    // a blocked bus never answers: doing that before `retrieved` leaves the
    // window up and empty, which is issue 471 in the Flatpak.
    const shell = source('src/composable/useAppShell.js');
    const paint = shell.indexOf('retrieved.value = true;');
    const adoption = shell.indexOf('migrateSingleAccountToIndex()');
    expect(paint).toBeGreaterThan(-1);
    expect(adoption).toBeGreaterThan(-1);
    expect(paint).toBeLessThan(adoption);

    const migrate = shell.indexOf('migrateSingleAccountToIndex()');
    const race = shell.lastIndexOf('Promise.race(', shell.indexOf('hydrateAccounts()'));
    const ceiling = shell.indexOf('setTimeout(resolve, 5000)');
    expect(race).toBeGreaterThan(-1);
    expect(race).toBeLessThan(migrate);
    expect(ceiling).toBeGreaterThan(race);
  });

  it('replaces the blank window with a diagnostic when boot never mounts', () => {
    // The window must never stay blank with no way out: if nothing mounted
    // (a stalled native IPC), the guard alone fills #app.
    const index = source('index.html');
    expect(index).toContain('<script src="/boot-guard.js" defer></script>');

    const guard = source('public/boot-guard.js');
    expect(guard).toContain('root.childElementCount > 0');
    expect(guard).toContain('setTimeout(showBootDiagnostic');
    expect(guard).toContain('window.location.reload()');
  });

  it('reports natively when no page ever loads, where no script runs', () => {
    // Everything above needs a page: a renderer that never starts (a VM
    // without GPU access) runs no script at all, so the boot guard and
    // `app-ready` stay silent and the window keeps showing nothing. Only the
    // native side is left — it waits for a real load, reloads once, then says
    // why instead of leaving the window blank.
    const bootstrap = source('src-tauri/src/bootstrap.rs');
    expect(bootstrap).toContain('fn watch_first_page_load');
    expect(bootstrap).toContain('connect_load_changed');
    expect(bootstrap).toContain('fn report_blank_window');
    expect(bootstrap).toContain('watch_first_page_load(app.handle());');

    const armed = bootstrap.indexOf('watch_first_page_load(app.handle());');
    const explain = bootstrap.indexOf('fn report_blank_window');
    expect(armed).toBeGreaterThan(-1);
    expect(explain).toBeGreaterThan(armed);
  });
});
