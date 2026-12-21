/**
 * Import legacy Electron preferences (Chromium localStorage) into the settings
 * store; only keys present in the new schema are written, the rest ignored.
 */
import {
  DEFAULT_UI_FONT_STACK,
  parseSetting,
} from '@/lib/settings-schema';
import { useSettingsStore } from '@/store/settings';
import { readLegacyPreferences } from '@/lib/native/app';
import { SYNC_TRANSPORT } from '@/lib/api/types';

// Legacy Electron preference key -> current schema key. `directionPreference` is
// intentionally ignored and left untouched on disk: direction follows language.
const LEGACY_TO_NEW = {
  'selected-font': 'selectedFont',
  'selected-font-code': 'selectedCodeFont',
  'selected-dark-text': 'selectedDarkText',
  'color-scheme': 'accentColor',
  theme: 'theme',
  zoomLevel: 'zoomLevel',
  selectedLanguage: 'selectedLanguage',
  spellcheckEnabled: 'spellcheckEnabled',
  'visibility-menubar': 'menubarHidden',
  openLastEdited: 'openLastEdited',
  openAfterCreation: 'openAfterCreation',
  collapsibleHeading: 'collapsibleHeading',
  'default-path': 'syncPath',
};

// LEGACY-MIGRATION: Electron localStorage preferences -> settings schema.
// Remove when no legacy install remains to import.
export async function importLegacyPreferences(dir) {
  let prefs = {};
  try {
    prefs = (await readLegacyPreferences(dir)) || {};
  } catch (err) {
    console.warn('[onboarding] legacy preferences read failed:', err?.message || err);
    return 0;
  }

  const settings = useSettingsStore();
  let written = 0;
  for (const [legacyKey, newKey] of Object.entries(LEGACY_TO_NEW)) {
    const value = prefs[legacyKey];
    if (value == null || value === '') continue;

    if (newKey === 'syncPath') {
      // Cloud users have no local path: never resurrect cleared syncPath, only folder transport imports default.
      const transport = settings.values.syncTransport;
      if (transport === SYNC_TRANSPORT.REMOTE || transport === 'cloud') {
        continue;
      }
      try {
        // Path writes go through the store's syncPath action, which keeps native
        // path approval and validates the folder.
        const { setSyncPath } = await import('@/utils/sync/path.js');
        await setSyncPath(value);
        written++;
      } catch (err) {
        console.warn(`[onboarding] failed to import preference ${legacyKey}:`, err?.message || err);
      }
      continue;
    }

    // Arimo legacy default unshipped: map to system default.
    const importValue = newKey === 'selectedFont' && value === 'Arimo' ? DEFAULT_UI_FONT_STACK : value;
    try {
      // Legacy preferences are untyped strings; parse them into the schema's
      // typed value before the strict store write validates it.
      await settings.set(newKey, parseSetting(newKey, importValue));
      written++;
    } catch (err) {
      console.warn(`[onboarding] failed to import preference ${legacyKey}:`, err?.message || err);
    }
  }
  return written;
}
