import { getActivePinia } from 'pinia';
import { useSettingsStore } from '@/store/settings';

const locales = import.meta.glob('@/assets/locales/*.json', { eager: true });

// Evaluate the language after the settings store exists; never snapshot a raw
// mirror or stale module-level default. Without an active Pinia (isolated unit
// imports such as editor extensions) only the built-in fallback is available.
export function getTranslations() {
  let lang = 'en';
  try {
    if (getActivePinia()) {
      lang = useSettingsStore().values.selectedLanguage || 'en';
    }
  } catch {
    lang = 'en';
  }
  const fallback = locales['/src/assets/locales/en.json']?.default ?? {};
  const selected =
    locales[`/src/assets/locales/${lang}.json`]?.default ?? fallback;
  return { ...fallback, ...selected };
}
