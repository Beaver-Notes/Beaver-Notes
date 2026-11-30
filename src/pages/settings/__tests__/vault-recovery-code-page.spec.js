import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';

const source = readFileSync(
  resolve(process.cwd(), 'src/pages/settings/Index.vue'),
  'utf8',
);

describe('settings recovery code dialog', () => {
  it('puts the button in Security and opens the dialog with the generated code', () => {
    const detailsIndex = source.indexOf('<details');
    const buttonIndex = source.indexOf('translations.settings.showRecoveryCode');
    expect(buttonIndex).toBeGreaterThan(-1);
    expect(detailsIndex).toBeGreaterThan(-1);
    expect(buttonIndex).toBeLessThan(detailsIndex);

    expect(source).not.toMatch(/body:\s*\(?t\.settings\.recoveryCodeBody/);
    expect(source).toContain("const recoveryCode = ref('')");
    expect(source).toContain('recoveryCode.value = code');
    expect(source).toContain('<vault-recovery-code-dialog');
    expect(source).toContain(':code="recoveryCode"');
    expect(source).toContain(`@close="recoveryCode = ''"`);
    expect(source).toContain('VaultRecoveryCodeDialog');
  });
});
