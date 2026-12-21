import { beforeEach, describe, expect, it, vi } from 'vitest';
import { defineComponent, ref } from 'vue';
import { mount } from '@vue/test-utils';

const h = vi.hoisted(() => ({
  store: null,
  setSyncPath: vi.fn(),
  getSyncPath: vi.fn(async () => ''),
  getInternal: vi.fn(async () => false),
  setInternal: vi.fn(async () => true),
  dialog: null,
  showAlert: vi.fn(),
  openDialog: vi.fn(async () => ({ canceled: true })),
  startRustSync: vi.fn(async () => {}),
  kickRustSync: vi.fn(),
}));

vi.mock('@/store/settings', () => ({
  useSettingsStore: () => h.store,
}));

vi.mock('@/lib/settings-internal', () => ({
  getInternalSetting: (...a) => h.getInternal(...a),
  setInternalSetting: (...a) => h.setInternal(...a),
}));

vi.mock('@/utils/sync/path.js', () => ({
  setSyncPath: (...a) => h.setSyncPath(...a),
  getSyncPath: (...a) => h.getSyncPath(...a),
}));

vi.mock('@/utils/crypto/codec.js', () => ({
  hexToBuf: vi.fn(),
  base64ToBuf: vi.fn(),
}));

vi.mock('@/utils/logger', () => ({
  logger: { warn: vi.fn(), error: vi.fn(), debug: vi.fn(), info: vi.fn() },
}));

vi.mock('@/utils/notes/local-note-count.js', () => ({
  localNoteCount: () => 0,
}));

vi.mock('@/lib/native/dialog', () => ({
  openDialog: (...a) => h.openDialog(...a),
  showMessage: (...a) => h.showAlert(...a),
}));

vi.mock('@/lib/native/app', () => ({
  getAppDirectory: vi.fn(async () => '/app'),
  getHelperPath: vi.fn(async () => '/tmp'),
  relaunchApp: vi.fn(async () => {}),
  setSpellcheck: vi.fn(),
}));

vi.mock('@/lib/native/backup', () => ({
  exportBackup: vi.fn(async () => {}),
  importBackup: vi.fn(async () => {}),
}));

vi.mock('@/lib/native/workspaces', () => ({
  getActiveLocalWorkspace: vi.fn(async () => ({ id: 'default' })),
  listLocalWorkspaces: vi.fn(async () => []),
}));

vi.mock('@/lib/tauri/errors', () => ({
  errorMessage: (e) => e?.message || String(e),
  isError: () => false,
}));

vi.mock('@/lib/tauri-bridge', () => ({
  path: { join: (...p) => p.join('/') },
  backend: { invoke: vi.fn(async () => {}) },
}));

vi.mock('@/lib/native/fs', () => ({
  copyPath: vi.fn(async () => {}),
  readJson: vi.fn(async () => ({})),
  removePath: vi.fn(async () => {}),
}));

vi.mock('@/store/i18n', () => ({
  useI18nStore: () => ({ setLanguage: vi.fn(async () => {}) }),
}));

vi.mock('@/utils/ui/globalShortcuts.js', () => ({
  bindGlobalShortcuts: vi.fn(() => () => {}),
}));

vi.mock('@/lib/native/security.js', () => ({
  clearAssetPassphrase: vi.fn(async () => {}),
  clearSecureBlob: vi.fn(async () => {}),
}));

vi.mock('@/utils/crypto/encryption.js', () => ({
  adoptVaultKey: vi.fn(async () => ({ ok: true })),
  ensureKeyReadyForWrite: vi.fn(async () => true),
  hasRemoteVaultKeyParams: vi.fn(async () => false),
  reconcileFolderVault: vi.fn(async () => true),
  setDeclinedVaultJoin: vi.fn(async () => {}),
  verifyPassphrase: vi.fn(async () => ({ ok: true })),
}));

vi.mock('@/utils/i18n/languages.js', () => ({
  ONBOARDING_LANGUAGE_CONFIG: { en: { name: 'English' }, ar: { name: 'Arabic' } },
  getLanguageDirection: (code) => (code === 'ar' ? 'rtl' : 'ltr'),
}));

vi.mock('@/utils/sync/rust-shim.js', () => ({
  startRustSync: (...a) => h.startRustSync(...a),
  kickRustSync: (...a) => h.kickRustSync(...a),
}));

import { useSettingsData } from '../useSettingsData.js';
import { exportBackup } from '@/lib/native/backup';
import { policyState } from '@/store/policy';

function makeStore(overrides = {}) {
  return {
    values: {
      advancedSettings: false,
      spellcheckEnabled: true,
      selectedFont: 'Inter',
      selectedCodeFont: 'JetBrains Mono',
      selectedLanguage: 'en',
      todayDateFormat: 'DD-MM-YYYY',
      timeFormat: 'HH:mm',
      zoomLevel: 1.2,
      syncPath: '/from-store',
      collapsibleHeading: true,
      openLastEdited: true,
      soundsEnabled: true,
      spotlightEnabled: false,
      openAfterCreation: true,
      ...overrides,
    },
    set: vi.fn(async () => {}),
  };
}

function mountSettings(customStore) {
  h.store = customStore || makeStore();
  let exposed;
  const Host = defineComponent({
    setup() {
      exposed = useSettingsData({
        dialog: h.dialog,
        folderStore: {},
        noteStore: {},
        translations: ref({ settings: {}, dialog: {} }),
      });
      return () => null;
    },
  });
  mount(Host);
  return exposed;
}

beforeEach(() => {
  vi.clearAllMocks();
  h.dialog = { alert: vi.fn(), confirm: vi.fn(), prompt: vi.fn(), select: vi.fn() };
  h.setSyncPath.mockImplementation(async (value) => value);
  h.getSyncPath.mockResolvedValue('/from-store');
});

describe('useSettingsData uses the settings store and internal rows', () => {
  it('exposes reactive store-backed setting fields and setter writes through the store', () => {
    const store = makeStore({ selectedLanguage: 'ar', todayDateFormat: 'YYYY-MM-DD' });
    const exposed = mountSettings(store);

    expect(exposed.advancedSettings.value).toBe(false);
    expect(exposed.spellcheckEnabled.value).toBe(true);
    expect(exposed.selectedFont.value).toBe('Inter');
    expect(exposed.selectedLanguage.value).toBe('ar');
    expect(exposed.todayDateFormat.value).toBe('YYYY-MM-DD');
    expect(exposed.timeFormat.value).toBe('HH:mm');
    expect(exposed.directionPreference.value).toBe('rtl');
    expect(exposed.state.syncPath).toBe('/from-store');

    exposed.advancedSettings.value = true;
    exposed.todayDateFormat.value = 'DD/MM/YYYY';
    exposed.timeFormat.value = 'hh:mm A';
    expect(store.set).toHaveBeenCalledWith('advancedSettings', true);
    expect(store.set).toHaveBeenCalledWith('todayDateFormat', 'DD/MM/YYYY');
    expect(store.set).toHaveBeenCalledWith('timeFormat', 'hh:mm A');
  });

  it('reads a live store change without stale copies', () => {
    const store = makeStore({ syncPath: '/first', selectedLanguage: 'en' });
    const exposed = mountSettings(store);

    store.values.syncPath = '/second';
    store.values.selectedLanguage = 'ar';

    expect(exposed.state.syncPath).toBe('/second');
    expect(exposed.hasSyncFolder.value).toBe(true);
    expect(exposed.selectedLanguage.value).toBe('ar');
    expect(exposed.directionPreference.value).toBe('rtl');
  });

  it('writes the sync path through setSyncPath and applies no local copy on rejection', async () => {
    const store = makeStore({ syncPath: '/old' });
    const exposed = mountSettings(store);
    h.openDialog.mockResolvedValueOnce({ canceled: false, filePaths: ['/rejected'] });
    h.setSyncPath.mockRejectedValueOnce(new Error('Path is not allowed'));
    const consoleError = vi.spyOn(console, 'error').mockImplementation(() => {});

    await exposed.chooseDefaultPath();

    expect(h.setSyncPath).toHaveBeenCalledWith('/rejected');
    expect(h.showAlert).toHaveBeenCalledWith(
      expect.objectContaining({ message: expect.stringContaining('Path is not allowed') })
    );
    expect(exposed.state.syncPath).toBe('/old');
    expect(h.startRustSync).not.toHaveBeenCalled();
    consoleError.mockRestore();
  });

  it('clears the sync path through setSyncPath', async () => {
    const exposed = mountSettings(makeStore({ syncPath: '/old' }));

    await exposed.clearPath();

    expect(h.setSyncPath).toHaveBeenCalledWith('');
  });

  it('ignores directionPreference: language updates go through i18n and no direction setting is written', async () => {
    const store = makeStore({ selectedLanguage: 'en' });
    const exposed = mountSettings(store);

    await exposed.updateLanguage('ar');

    expect(store.set).not.toHaveBeenCalledWith('directionPreference', expect.anything());
    expect(store.set).toHaveBeenCalledWith('selectedLanguage', 'ar');
  });

  it('does not snapshot the zoom display or drift it with toFixed', () => {
    const exposed = mountSettings(makeStore({ zoomLevel: 1.2 }));
    expect(exposed.state.zoomLevel).toBeUndefined();
  });

  it('leaves spellcheck effects to the persisted store effect, not a direct toggle hook', () => {
    const input = document.createElement('input');
    document.body.appendChild(input);
    const exposed = mountSettings(makeStore({ spellcheckEnabled: true }));

    expect(exposed.toggleSpellcheck).toBeUndefined();
    expect(exposed.applySpellcheckAttribute).toBeUndefined();
    expect(input.getAttribute('spellcheck')).toBeNull();
    expect(h.store.set).not.toHaveBeenCalled();
    document.body.innerHTML = '';
  });

  it('blocks direct backup export when the effective policy disallows export', async () => {
    const exposed = mountSettings(makeStore());
    const previous = policyState.effective;
    policyState.effective = {
      'security.allowExport': { value: false, locked: true, source: 'organization' },
    };
    try {
      await exposed.exportData(['default']);

      expect(h.openDialog).not.toHaveBeenCalled();
      expect(exportBackup).not.toHaveBeenCalled();
      expect(h.showAlert).toHaveBeenCalledWith(
        expect.objectContaining({ message: expect.stringContaining('export is disabled.') })
      );
    } finally {
      policyState.effective = previous;
    }
  });
});
