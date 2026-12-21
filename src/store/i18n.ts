// src/store/i18n.js
import { defineStore } from 'pinia';
import { computed } from 'vue';
import dayjs from '@/lib/dayjs';
import { useSettingsStore } from '@/store/settings';
import { getLanguageDirection } from '@/utils/i18n/languages.js';

const localeFiles = import.meta.glob<{ default: Record<string, string> }>('@/assets/locales/*.json', {
  eager: true,
});

const dayjsLocales = import.meta.glob('../../node_modules/dayjs/locale/*.js');

// Apply a language to the DOM, dayjs and the native menu. This is the single
// effect for the `selectedLanguage` setting; direction follows the language.
export async function applyLanguage(newLang: string): Promise<void> {
  const lang = newLang || 'en';
  if (typeof document !== 'undefined') {
    document.documentElement.setAttribute('lang', lang);
    document.documentElement.setAttribute('dir', getLanguageDirection(lang));
  }
  if (lang !== 'en') {
    try {
      await dayjsLocales[`../../node_modules/dayjs/locale/${lang}.js`]?.();
    } catch {
      // default to 'en'
    }
  }
  dayjs.locale(lang);
  // Keep the native (Rust-built) application menu in the same language.
  // Dynamic import + best-effort: a no-op outside the Tauri runtime (tests).
  try {
    const { emit } = await import('@tauri-apps/api/event');
    await emit('menu-language', lang);
  } catch {
    // not running inside Tauri
  }
}

export const useI18nStore = defineStore('i18n', () => {
  const settings = useSettingsStore();
  const lang = computed<string>(() => settings.values.selectedLanguage);

  let _cachedLang: string | null = null;
  let _cachedMessages: Record<string, string> | null = null;

  const messages = computed(() => {
    if (lang.value === _cachedLang && _cachedMessages) return _cachedMessages;
    const fallback: Record<string, string> = localeFiles[`/src/assets/locales/en.json`]?.default ?? {};
    const selected: Record<string, string> =
      lang.value === 'en'
        ? fallback
        : localeFiles[`/src/assets/locales/${lang.value}.json`]?.default ??
          fallback;
    _cachedLang = lang.value;
    _cachedMessages = lang.value === 'en' ? fallback : { ...fallback, ...selected };
    return _cachedMessages;
  });

  // A user choice: the store persists it and applies the language effect.
  async function setLanguage(newLang: string) {
    await settings.set('selectedLanguage', newLang);
  }

  return { lang, messages, setLanguage, applyLanguage };
});
