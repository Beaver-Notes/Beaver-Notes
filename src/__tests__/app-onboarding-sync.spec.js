import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';

function appSource() {
  return readFileSync(resolve(process.cwd(), 'src/App.vue'), 'utf8');
}

describe('App onboarding flag', () => {
  it('reads the reactive settings store and accepts vault/data proof once the shell is ready', () => {
    const source = appSource();
    expect(source).toContain('useSettingsStore');
    expect(source).toContain('hasOnboardingProof');
    expect(source).toMatch(/watch\(\s*shell\.retrieved/);
    expect(source).toContain('await hasOnboardingProof()');
  });

  it('reloads the store on route changes away from onboarding instead of reading defaults', () => {
    const source = appSource();
    expect(source).toMatch(/watch\(\s*\(\)\s*=>\s*route\.name,\s*async/);
    expect(source).toContain('await settings.reload()');
    expect(source).toContain('await waitForSettingsBoot(settings)');
  });
});
