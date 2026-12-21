import { beforeEach, describe, expect, it, vi } from 'vitest';

const h = vi.hoisted(() => ({
  store: {
    values: { syncTransport: 'folder', syncPath: '' },
    set: vi.fn(async () => {}),
  },
  readLegacyPreferences: vi.fn(async () => ({})),
  setSyncPath: vi.fn(async (value) => value),
}));

vi.mock('@/store/settings', () => ({
  useSettingsStore: () => h.store,
}));

vi.mock('@/utils/sync/path.js', () => ({
  setSyncPath: (...a) => h.setSyncPath(...a),
}));

vi.mock('@/lib/native/app', () => ({
  readLegacyPreferences: (...a) => h.readLegacyPreferences(...a),
}));

import {
  applyOnboardingSyncPreferences,
  markOnboardingCompleted,
} from '../index.js';
import { importLegacyPreferences } from '../import-preferences.js';
import { DEFAULT_UI_FONT_STACK } from '@/lib/settings-schema';

beforeEach(() => {
  vi.clearAllMocks();
  h.store.values.syncTransport = 'folder';
  h.store.values.syncPath = '';
  h.store.set.mockImplementation(async (key, value) => {
    h.store.values[key] = value;
  });
  h.readLegacyPreferences.mockResolvedValue({});
  h.setSyncPath.mockImplementation(async (value) => value);
});

describe('onboarding settings consumers', () => {
  it('commits the sync path through the store-backed path action', async () => {
    await applyOnboardingSyncPreferences({ syncPath: '/chosen/folder' });
    expect(h.setSyncPath).toHaveBeenCalledWith('/chosen/folder');

    h.setSyncPath.mockRejectedValueOnce(new Error('Path not allowed'));
    await expect(
      applyOnboardingSyncPreferences({ syncPath: '/outside' })
    ).rejects.toThrow('Path not allowed');
  });

  it('marks onboarding completed through the settings store', async () => {
    await markOnboardingCompleted();
    expect(h.store.set).toHaveBeenCalledWith('onboardingCompleted', true);
  });

  it('imports legacy preferences into store values and the sync path action', async () => {
    h.readLegacyPreferences.mockResolvedValue({
      'selected-font': 'Arimo',
      'selected-font-code': 'Fira Code',
      'selected-dark-text': '#CCCCCC',
      'color-scheme': 'blue',
      theme: 'dark',
      zoomLevel: '1.2',
      directionPreference: 'rtl',
      selectedLanguage: 'ar',
      spellcheckEnabled: 'false',
      'visibility-menubar': 'true',
      openLastEdited: 'false',
      openAfterCreation: 'false',
      collapsibleHeading: 'false',
      'default-path': '/legacy/sync',
    });

    const written = await importLegacyPreferences('/legacy');

    expect(written).toBe(13);
    expect(h.setSyncPath).toHaveBeenCalledWith('/legacy/sync');
    expect(h.store.set).toHaveBeenCalledWith('selectedFont', DEFAULT_UI_FONT_STACK);
    expect(h.store.set).toHaveBeenCalledWith('selectedCodeFont', 'Fira Code');
    expect(h.store.set).toHaveBeenCalledWith('selectedDarkText', '#CCCCCC');
    expect(h.store.set).toHaveBeenCalledWith('accentColor', 'blue');
    expect(h.store.set).toHaveBeenCalledWith('theme', 'dark');
    expect(h.store.set).toHaveBeenCalledWith('zoomLevel', 1.2);
    expect(h.store.set).toHaveBeenCalledWith('selectedLanguage', 'ar');
    expect(h.store.set).toHaveBeenCalledWith('spellcheckEnabled', false);
    expect(h.store.set).toHaveBeenCalledWith('menubarHidden', true);
    expect(h.store.set).toHaveBeenCalledWith('openLastEdited', false);
    expect(h.store.set).toHaveBeenCalledWith('openAfterCreation', false);
    expect(h.store.set).toHaveBeenCalledWith('collapsibleHeading', false);
    expect(h.store.set).not.toHaveBeenCalledWith('syncPath', expect.anything());
    expect(h.store.set).not.toHaveBeenCalledWith(
      'directionPreference',
      expect.anything()
    );
  });

  it('never resurrects a local sync path for cloud transport', async () => {
    h.store.values.syncTransport = 'cloud';
    h.readLegacyPreferences.mockResolvedValue({
      'default-path': '/legacy/sync',
      theme: 'dark',
    });

    await importLegacyPreferences('/legacy');

    expect(h.setSyncPath).not.toHaveBeenCalled();
    expect(h.store.set).toHaveBeenCalledWith('theme', 'dark');
  });
});
