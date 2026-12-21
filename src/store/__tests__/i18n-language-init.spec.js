import { beforeEach, describe, expect, it, vi } from 'vitest';
import { createPinia, setActivePinia } from 'pinia';

const mocks = vi.hoisted(() => ({
  readSettingRow: vi.fn(),
  writeSettingRow: vi.fn(),
  dayjsLocale: vi.fn(),
  emitMenuLanguage: vi.fn(async () => {}),
}));

vi.mock('@/lib/settings-storage', () => ({
  readSettingRow: mocks.readSettingRow,
  writeSettingRow: mocks.writeSettingRow,
}));
vi.mock('@/lib/dayjs', () => ({
  default: { locale: mocks.dayjsLocale, extend: vi.fn() },
}));
vi.mock('@tauri-apps/api/event', () => ({
  emit: mocks.emitMenuLanguage,
  listen: vi.fn(async () => () => {}),
}));
vi.mock('@/utils/i18n/languages.js', () => ({
  getLanguageDirection: (code) => (code === 'he' || code === 'ar' ? 'rtl' : 'ltr'),
}));

import { useSettingsStore } from '@/store/settings';
import { installRuntimeSettingsEffects } from '@/lib/settings-runtime';
import { useI18nStore } from '../i18n';

function mockLanguage(value) {
  mocks.readSettingRow.mockImplementation(async (key) => {
    if (key === 'selectedLanguage') return { found: true, value };
    return { found: false, value: undefined };
  });
}

beforeEach(() => {
  vi.clearAllMocks();
  setActivePinia(createPinia());
  localStorage.clear();
  document.documentElement.removeAttribute('lang');
  document.documentElement.removeAttribute('dir');
  mocks.writeSettingRow.mockResolvedValue(undefined);
  installRuntimeSettingsEffects();
});

describe('the i18n store is store-backed', () => {
  it('applies the stored language without writing or using directionPreference', async () => {
    mockLanguage('it');
    const settings = useSettingsStore();
    const store = useI18nStore();

    expect(store.lang).toBe('en');
    await settings.load();

    expect(store.lang).toBe('it');
    expect(document.documentElement.getAttribute('lang')).toBe('it');
    expect(document.documentElement.getAttribute('dir')).toBe('ltr');
    expect(mocks.writeSettingRow).not.toHaveBeenCalled();
    expect(localStorage.length).toBe(0);
  });

  it('persists a language choice through the store only, deriving direction from language', async () => {
    mockLanguage('en');
    const settings = useSettingsStore();
    await settings.load();
    const store = useI18nStore();

    await store.setLanguage('he');

    expect(mocks.writeSettingRow).toHaveBeenCalledTimes(1);
    expect(mocks.writeSettingRow).toHaveBeenCalledWith('selectedLanguage', 'he');
    expect(settings.values.selectedLanguage).toBe('he');
    expect(settings.values).not.toHaveProperty('directionPreference');
    expect(store.lang).toBe('he');
    expect(document.documentElement.getAttribute('lang')).toBe('he');
    expect(document.documentElement.getAttribute('dir')).toBe('rtl');
    expect(localStorage.length).toBe(0);
  });

  it('keeps rebuilding the native menu language from the applied language', async () => {
    mockLanguage('en');
    const settings = useSettingsStore();
    await settings.load();
    mocks.emitMenuLanguage.mockClear();

    await settings.set('selectedLanguage', 'fr');

    expect(mocks.emitMenuLanguage).toHaveBeenCalledWith('menu-language', 'fr');
  });

  it('does not write on store creation or when a write is rejected', async () => {
    mockLanguage('en');
    mocks.writeSettingRow.mockRejectedValueOnce(new Error('disk full'));
    const settings = useSettingsStore();
    await settings.load();
    const store = useI18nStore();

    await expect(store.setLanguage('he')).rejects.toThrow('disk full');
    expect(settings.values.selectedLanguage).toBe('en');
    expect(document.documentElement.getAttribute('lang')).toBe('en');
  });
});
