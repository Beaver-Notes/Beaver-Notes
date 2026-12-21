import { describe, expect, it, vi } from 'vitest';

vi.mock('@/utils/import/bulkImport', () => ({
  importObsidian: vi.fn(),
  importNotion: vi.fn(),
  importBear: vi.fn(),
  importSimplenote: vi.fn(),
  importGenericMarkdown: vi.fn(),
  importGoogleKeep: vi.fn(),
  startRustImport: vi.fn(),
}));

vi.mock('@/lib/native/dialog', () => ({ openDialog: vi.fn() }));
vi.mock('@/lib/native/app', () => ({ getAppDirectory: vi.fn() }));
vi.mock('@/lib/native/imports', () => ({
  importAppleNotes: vi.fn(),
  importEvernote: vi.fn(),
}));
vi.mock('@/composable/useTranslations', () => ({
  useTranslations: () => ({ translations: { value: {} } }),
}));

import { useImport } from '@/composable/useImport';

describe('useImport progress state', () => {
  it('has a progress state for every import source, Google Keep included', async () => {
    const api = useImport({
      noteStore: {},
      folderStore: {},
      clipboard: {},
      isMacOS: false,
    });

    expect(api.importState.googleKeep).toBeDefined();
    await expect(
      api.runImport('googleKeep', async () => ({ imported: 0, errors: [] }))
    ).resolves.toEqual({ imported: 0, errors: [] });
  });
});
