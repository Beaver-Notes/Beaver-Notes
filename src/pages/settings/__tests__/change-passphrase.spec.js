import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';

const source = readFileSync(
  resolve(process.cwd(), 'src/pages/settings/Index.vue'),
  'utf8'
);

describe('change passphrase UI', () => {
  it('calls the rewrap helper with the current and new passphrase', () => {
    expect(source).toMatch(
      /const setupResult = await changePassphrase\(currentPass, newPass\);/
    );
    expect(source).not.toMatch(/await setupEncryption\(newPass\)/);
  });
});
