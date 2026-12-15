import { beforeEach, describe, expect, it, vi } from 'vitest';
import { createPinia, setActivePinia } from 'pinia';

const state = vi.hoisted(() => ({ mirror: 'en', writes: [] }));

vi.mock('@/lib/settings', () => ({
  getSettingSync: (key) => (key === 'selectedLanguage' ? state.mirror : undefined),
  setSetting: (key, value) => {
    state.writes.push([key, value]);
    return Promise.resolve();
  },
}));
vi.mock('@/lib/dayjs', () => ({
  default: { locale: () => {}, extend: () => {} },
}));
vi.mock('@/utils/i18n/languages.js', () => ({
  getLanguageDirection: (code) => (code === 'he' ? 'rtl' : 'ltr'),
}));

import { useI18nStore } from '../i18n';

// The store is created before the settings namespace resolves, so `lang` starts
// from the mirror's default: persisting that read at creation reset the user's
// language on every launch (C-62, the shape of C-60/C-61).
describe('the i18n store never writes its initial read', () => {
  beforeEach(() => {
    state.writes = [];
    setActivePinia(createPinia());
    document.documentElement.removeAttribute('lang');
    document.documentElement.removeAttribute('dir');
  });

  it('applies the mirrored language at creation without persisting it', () => {
    state.mirror = 'it';
    const store = useI18nStore();

    expect(store.lang).toBe('it');
    expect(document.documentElement.getAttribute('lang')).toBe('it');
    expect(state.writes).toEqual([]);
  });

  it('persists a user choice with its direction', async () => {
    const store = useI18nStore();
    state.writes = [];
    await store.setLanguage('he');

    expect(state.writes).toEqual([
      ['selectedLanguage', 'he'],
      ['directionPreference', 'rtl'],
    ]);
  });
});
