import { applyTheme } from '@/composable/theme';
import { applyLanguage } from '@/store/i18n';
import { applyDomEffect, applyDomEffects, setSettingsEffects } from './settings-effects';
import type { UserSettingKey } from './settings-schema';

function applyRuntimeSetting(
  key: UserSettingKey,
  value: unknown
): void | Promise<void> {
  applyDomEffect(key, value);
  if (key === 'theme') {
    applyTheme(String(value));
    return;
  }
  if (key === 'selectedLanguage') {
    return applyLanguage(String(value));
  }
}

// The DOM default effects cover fonts/accent/motion/spellcheck/phone zoom;
// theme and language/dayjs have their own apply functions with native
// listeners, so they are combined here once at boot.
export function installRuntimeSettingsEffects(): void {
  setSettingsEffects({
    applyAll(values) {
      applyDomEffects(values);
      applyTheme(values.theme);
      return applyLanguage(values.selectedLanguage);
    },
    apply(key, value) {
      return applyRuntimeSetting(key, value);
    },
  });
}
