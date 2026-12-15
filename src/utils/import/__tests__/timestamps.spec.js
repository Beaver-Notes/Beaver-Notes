import { describe, expect, it, vi } from 'vitest';

vi.mock('@/lib/tauri-bridge', () => ({
  path: { join: (...parts) => parts.join('/') },
  backend: { invoke: vi.fn() },
}));
vi.mock('@/lib/native/app', () => ({ getAppDirectory: vi.fn(async () => '/app') }));
vi.mock('@/lib/native/fs', () => ({
  copyPath: vi.fn(), ensureDir: vi.fn(), isFile: vi.fn(), pathExists: vi.fn(),
  readDir: vi.fn(async () => []), readFile: vi.fn(),
}));
vi.mock('@/utils/markdown', () => ({ convertMarkdownToTiptap: vi.fn() }));
vi.mock('@/store/note', () => ({ useNoteStore: () => ({ data: {} }) }));
vi.mock('@/utils/note/cardPreview.js', () => ({ buildNotePreview: () => ({ cardPreview: '', preview: '' }) }));
vi.mock('@/utils/note/serializer.js', () => ({ extractTextFromContent: () => '' }));
vi.mock('@/utils/crypto/encryption.js', () => ({ ensureKeyReadyForWrite: vi.fn() }));

import { normalizeTimestamp, parseDateValue } from '../helpers';

describe('import timestamp normalization (C-25)', () => {
  const NOW = Date.now();

  it('seconds → ms, ms unchanged, microseconds → ms', () => {
    expect(normalizeTimestamp(NOW / 1000)).toBeCloseTo(NOW, -3);
    expect(normalizeTimestamp(NOW)).toBe(NOW);
    expect(normalizeTimestamp(NOW * 1000)).toBe(NOW);
  });

  it('parseDateValue handles numeric seconds instead of falling back to today', () => {
    const seconds = NOW / 1000;
    expect(parseDateValue(seconds)).toBeCloseTo(NOW, -3);
    expect(parseDateValue('2024-01-01T00:00:00Z')).toBe(Date.parse('2024-01-01T00:00:00Z'));
  });
});
