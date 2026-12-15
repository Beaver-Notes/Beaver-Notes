// src/store/i18n.js
import { defineStore } from 'pinia';
import { ref, computed } from 'vue';
import dayjs from '@/lib/dayjs';
import { getSettingSync, setSetting } from '@/lib/settings';
import { getLanguageDirection } from '@/utils/i18n/languages.js';

const localeFiles = import.meta.glob<{ default: Record<string, string> }>('@/assets/locales/*.json', {
  eager: true,
});

const dayjsLocales = import.meta.glob('../../node_modules/dayjs/locale/*.js');

export const useI18nStore = defineStore('i18n', () => {
  const lang = ref<string>(getSettingSync('selectedLanguage') as string);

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

  // Apply a language to the DOM, dayjs and the native menu. It never persists:
  // this store is created before the settings namespace resolves, so `lang` was
  // initialized from the mirror's default, and persisting that read here reset
  // the user's language on every launch (C-62, the shape of C-60/C-61).
  async function applyLanguage(newLang: string) {
    lang.value = newLang;
    document.documentElement.setAttribute('lang', newLang);
    document.documentElement.setAttribute('dir', getLanguageDirection(newLang));
    if (newLang !== 'en') {
      try {
        await dayjsLocales[`../../node_modules/dayjs/locale/${newLang}.js`]?.();
      } catch {
        // default to 'en'
      }
    }
    dayjs.locale(newLang);
    // Keep the native (Rust-built) application menu in the same language.
    // Dynamic import + best-effort: a no-op outside the Tauri runtime (tests).
    try {
      const { emit } = await import('@tauri-apps/api/event');
      await emit('menu-language', newLang);
    } catch {
      // not running inside Tauri
    }
  }

  // A user choice: apply it and remember it.
  async function setLanguage(newLang: string) {
    await applyLanguage(newLang);
    await setSetting('selectedLanguage', newLang);
    await setSetting('directionPreference', getLanguageDirection(newLang));
  }

  applyLanguage(lang.value).catch((error) => {
    console.error('[i18n] failed to initialize language:', error);
  });

  return { lang, messages, setLanguage, applyLanguage };
});
