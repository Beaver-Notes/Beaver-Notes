import { isPhoneRuntime } from '@/lib/tauri/runtime';
import { USER_SETTING_KEYS } from './settings-schema';
import type { SettingsValues, UserSettingKey } from './settings-schema';

export interface SettingsEffects {
  applyAll(values: SettingsValues): void;
  apply(key: UserSettingKey, value: unknown): void;
}

const ACCENT_COLOR_CLASSES = [
  'red',
  'amber',
  'green',
  'blue',
  'purple',
  'pink',
  'neutral',
];
const EDITABLE_SELECTOR = 'input, textarea, [contenteditable="true"]';

function rootElement(): HTMLElement | null {
  return typeof document === 'undefined' ? null : document.documentElement;
}

export function applyDomEffect(key: UserSettingKey, value: unknown): void {
  const root = rootElement();
  if (!root) return;

  switch (key) {
    case 'reducedMotion':
      root.classList.toggle('prefers-reduced-motion', Boolean(value));
      return;
    case 'highContrast':
      root.classList.toggle('high-contrast', Boolean(value));
      return;
    case 'spellcheckEnabled': {
      const enabled = String(Boolean(value));
      document.querySelectorAll(EDITABLE_SELECTOR).forEach((element) => {
        element.setAttribute('spellcheck', enabled);
      });
      return;
    }
    case 'zoomLevel': {
      // Desktop zoom is native; phones use the single CSS fallback.
      if (!isPhoneRuntime() || !document.body) return;
      const zoom = typeof value === 'number' ? value : Number(value);
      if (!Number.isFinite(zoom)) return;
      document.body.style.zoom = zoom === 1 ? '' : String(zoom);
      return;
    }
    case 'selectedFont':
      root.style.setProperty('--selected-font', String(value));
      return;
    case 'selectedCodeFont':
      root.style.setProperty('--selected-font-code', String(value));
      return;
    case 'selectedDarkText':
      root.style.setProperty('--selected-dark-text', String(value));
      return;
    case 'accentColor': {
      for (const cls of ACCENT_COLOR_CLASSES) root.classList.remove(cls);
      const accent = typeof value === 'string' ? value.trim() : '';
      root.classList.add(
        ACCENT_COLOR_CLASSES.includes(accent) ? accent : 'amber'
      );
      return;
    }
    default:
      return;
  }
}

export function applyDomEffects(values: SettingsValues): void {
  for (const key of USER_SETTING_KEYS) {
    applyDomEffect(key, values[key]);
  }
}

let currentEffects: SettingsEffects = {
  applyAll: applyDomEffects,
  apply: applyDomEffect,
};

export function setSettingsEffects(effects: SettingsEffects): void {
  currentEffects = effects;
}

export function applyAllSettings(values: SettingsValues): void {
  // Forward the runtime return value: registered effects may be async, and the
  // store awaits these wrappers to catch rejections and serialize work.
  return currentEffects.applyAll(values);
}

export function applySetting(key: UserSettingKey, value: unknown): void {
  return currentEffects.apply(key, value);
}
