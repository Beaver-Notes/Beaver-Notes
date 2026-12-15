import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';

function appSource() {
  return readFileSync(resolve(process.cwd(), 'src/App.vue'), 'utf8');
}

describe('App onboarding flag', () => {
  it('re-reads the onboarding state, vault-aware, once the shell is ready', () => {
    const source = appSource();
    expect(source).toContain('hasCompletedOnboarding');
    expect(source).toMatch(/watch\(\s*shell\.retrieved/);
    expect(source).toContain('await hasCompletedOnboarding()');
  });

  it('uses the async setting read on route changes', () => {
    const source = appSource();
    expect(source).toMatch(/watch\(\s*\(\)\s*=>\s*route\.name,\s*async/);
  });
});
