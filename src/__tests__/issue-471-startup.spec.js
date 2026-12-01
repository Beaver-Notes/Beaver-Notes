import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';

function source(relative) {
  return readFileSync(resolve(process.cwd(), relative), 'utf8');
}

describe('issue 471 startup hardening', () => {
  it('fails open when the onboarding settings read stalls', () => {
    const router = source('src/router.js');
    expect(router).toContain('Promise.race');
    expect(router).toContain("getSettingSync('onboardingCompleted')");
    expect(router).not.toContain("await getSetting('onboardingCompleted')");
  });

  it('does not block app mount on the app directory IPC', () => {
    const index = source('src/index.js');
    expect(index).toContain("setSettingsMirrorNamespace('')");
    expect(index).toContain('getAppDirectory().then');
    expect(index).not.toContain('await getAppDirectory()');
  });

  it('registers JS menu listeners before the onboarding early return', () => {
    const shell = source('src/composable/useAppShell.js');
    const listener = shell.indexOf("backend.listen('menu-new-note'");
    const earlyReturn = shell.indexOf('if (!onboardingCompleted)');
    expect(listener).toBeGreaterThan(-1);
    expect(earlyReturn).toBeGreaterThan(-1);
    expect(listener).toBeLessThan(earlyReturn);
  });
});
