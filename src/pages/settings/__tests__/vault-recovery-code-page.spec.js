import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';

const source = readFileSync(
  resolve(process.cwd(), 'src/pages/settings/Index.vue'),
  'utf8',
);

describe('settings recovery code dialog', () => {
  it('puts the button in Security and opens the dialog with the generated code', () => {
    const securityIndex = source.indexOf("translations.settings.security || 'Security'");
    const buttonIndex = source.indexOf('translations.settings.showRecoveryCode');
    const securityEnd = source.indexOf('</settings-group>', securityIndex);
    expect(securityIndex).toBeGreaterThan(-1);
    expect(buttonIndex).toBeGreaterThan(securityIndex);
    // In the Security group, beside the vault key — not behind a menu.
    expect(buttonIndex).toBeLessThan(securityEnd);

    expect(source).not.toMatch(/body:\s*\(?t\.settings\.recoveryCodeBody/);
    expect(source).toContain("const recoveryCode = ref('')");
    expect(source).toContain('recoveryCode.value = code');
    expect(source).toContain('<vault-recovery-code-dialog');
    expect(source).toContain(':code="recoveryCode"');
    expect(source).toContain(`@close="recoveryCode = ''"`);
    expect(source).toContain('VaultRecoveryCodeDialog');
  });
});
