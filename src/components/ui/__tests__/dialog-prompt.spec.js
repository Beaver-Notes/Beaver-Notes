import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';

const source = readFileSync(
  resolve(process.cwd(), 'src/components/ui/Dialog.vue'),
  'utf8',
);
const lines = source.split('\n');

describe('Dialog prompt width', () => {
  it('gives the prompt input a full-width column inside a full-width row', () => {
    const row = lines.find((line) => line.includes('items-start text-left'));
    const column = lines.find((line) => line.includes('min-w-0'));

    expect(row).toContain('w-full');
    expect(column).toContain('w-full');
  });
});
