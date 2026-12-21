import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const { isPhoneRuntime, nativeApp } = vi.hoisted(() => ({
  isPhoneRuntime: vi.fn(() => false),
  nativeApp: {
    setMenuVisibility: vi.fn(),
    setZoomLevel: vi.fn(),
    setSpellcheck: vi.fn(),
    setReducedMotion: vi.fn(),
  },
}));

vi.mock('@/lib/tauri/runtime', () => ({ isPhoneRuntime }));
vi.mock('@/lib/native/app', () => nativeApp);

import {
  applyDomEffect,
  applyDomEffects,
  applyAllSettings,
  applySetting,
  setSettingsEffects,
} from '@/lib/settings-effects';
import type { SettingsEffects } from '@/lib/settings-effects';
import { defaultSettings } from '@/lib/settings-schema';
import type { SettingsValues, UserSettingKey } from '@/lib/settings-schema';

function withValues(overrides: Partial<SettingsValues>): SettingsValues {
  return { ...defaultSettings(), ...overrides };
}

function restoreDefaultEffects(): void {
  setSettingsEffects({ applyAll: applyDomEffects, apply: applyDomEffect });
}

describe('settings effects registry', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    isPhoneRuntime.mockReturnValue(false);
    restoreDefaultEffects();
    document.documentElement.className = '';
    document.documentElement.removeAttribute('style');
    document.body.removeAttribute('style');
    document.body.innerHTML = '';
  });

  afterEach(() => {
    restoreDefaultEffects();
  });

  describe('default DOM effects', () => {
    it('applies classes, CSS variables and spellcheck attributes without native calls', () => {
      document.body.innerHTML =
        '<input id="text"><textarea id="area"></textarea><div id="editable" contenteditable="true"></div><div id="plain"></div>';
      document.documentElement.classList.add('red');

      applyDomEffects(
        withValues({
          reducedMotion: true,
          highContrast: true,
          spellcheckEnabled: false,
          zoomLevel: 1.5,
          accentColor: 'blue',
          selectedFont: 'Inter',
          selectedCodeFont: 'Fira Code',
          selectedDarkText: '#CCCCCC',
        })
      );

      const html = document.documentElement;
      expect(html.classList.contains('prefers-reduced-motion')).toBe(true);
      expect(html.classList.contains('high-contrast')).toBe(true);
      expect(html.classList.contains('red')).toBe(false);
      expect(html.classList.contains('blue')).toBe(true);
      expect(html.style.getPropertyValue('--selected-font')).toBe('Inter');
      expect(html.style.getPropertyValue('--selected-font-code')).toBe(
        'Fira Code'
      );
      expect(html.style.getPropertyValue('--selected-dark-text')).toBe(
        '#CCCCCC'
      );
      expect(
        document.getElementById('text')?.getAttribute('spellcheck')
      ).toBe('false');
      expect(
        document.getElementById('area')?.getAttribute('spellcheck')
      ).toBe('false');
      expect(
        document.getElementById('editable')?.getAttribute('spellcheck')
      ).toBe('false');
      expect(
        document.getElementById('plain')?.getAttribute('spellcheck')
      ).toBeNull();
      // Desktop zoom is native; the DOM fallback stays idle.
      expect(document.body.style.zoom || '').toBe('');
      for (const spy of Object.values(nativeApp)) {
        expect(spy).not.toHaveBeenCalled();
      }
    });

    it('toggles classes off, swaps the accent class and updates variables', () => {
      applyDomEffects(
        withValues({
          reducedMotion: true,
          highContrast: true,
          spellcheckEnabled: false,
          accentColor: 'blue',
          selectedFont: 'Inter',
          selectedCodeFont: 'Fira Code',
          selectedDarkText: '#CCCCCC',
        })
      );
      document.body.innerHTML = '<input id="text">';

      applyDomEffects(
        withValues({
          reducedMotion: false,
          highContrast: false,
          spellcheckEnabled: true,
          accentColor: 'green',
          selectedFont: 'System',
          selectedCodeFont: 'Mono',
          selectedDarkText: 'white',
        })
      );

      const html = document.documentElement;
      expect(html.classList.contains('prefers-reduced-motion')).toBe(false);
      expect(html.classList.contains('high-contrast')).toBe(false);
      expect(html.classList.contains('blue')).toBe(false);
      expect(html.classList.contains('amber')).toBe(false);
      expect(html.classList.contains('green')).toBe(true);
      expect(html.style.getPropertyValue('--selected-font')).toBe('System');
      expect(html.style.getPropertyValue('--selected-font-code')).toBe('Mono');
      expect(html.style.getPropertyValue('--selected-dark-text')).toBe(
        'white'
      );
      expect(
        document.getElementById('text')?.getAttribute('spellcheck')
      ).toBe('true');
      for (const spy of Object.values(nativeApp)) {
        expect(spy).not.toHaveBeenCalled();
      }
    });

    it('applies the CSS zoom fallback only on phone runtime and clears it at 1', () => {
      isPhoneRuntime.mockReturnValue(true);

      applyDomEffect('zoomLevel', 1.25);
      expect(document.body.style.zoom).toBe('1.25');

      applyDomEffect('zoomLevel', 0.9);
      expect(document.body.style.zoom).toBe('0.9');

      applyDomEffect('zoomLevel', 1);
      expect(document.body.style.zoom || '').toBe('');

      isPhoneRuntime.mockReturnValue(false);
      applyDomEffect('zoomLevel', 1.5);
      expect(document.body.style.zoom || '').toBe('');

      for (const spy of Object.values(nativeApp)) {
        expect(spy).not.toHaveBeenCalled();
      }
    });

    it('leaves keys without a DOM effect alone, including menubar and zoom on desktop', () => {
      expect(() =>
        applyDomEffects(
          withValues({
            theme: 'dark',
            selectedLanguage: 'fr',
            menubarHidden: true,
            zoomLevel: 1.5,
            selectedDarkText: 'white',
          })
        )
      ).not.toThrow();

      expect(
        document.documentElement.classList.contains('prefers-reduced-motion')
      ).toBe(false);
      expect(document.body.style.zoom || '').toBe('');
      for (const spy of Object.values(nativeApp)) {
        expect(spy).not.toHaveBeenCalled();
      }
    });
  });

  describe('registered effects', () => {
    it('delegates applyAll and apply to the registered implementation', () => {
      const fake: SettingsEffects = {
        applyAll: vi.fn(),
        apply: vi.fn(),
      };
      setSettingsEffects(fake);
      const values = defaultSettings();

      applyAllSettings(values);
      applySetting('theme', 'dark');

      expect(fake.applyAll).toHaveBeenCalledTimes(1);
      expect(fake.applyAll).toHaveBeenCalledWith(values);
      expect(fake.apply).toHaveBeenCalledTimes(1);
      expect(fake.apply).toHaveBeenCalledWith('theme', 'dark');
    });

    it('forwards pending and rejecting return values from registered async effects', async () => {
      let resolvePending!: () => void;
      const pending = new Promise<void>((resolve) => {
        resolvePending = resolve;
      });
      const rejected = Promise.reject(new Error('async apply failed'));
      rejected.catch(() => undefined);
      const applyAll = vi.fn((_values: SettingsValues) => pending);
      const apply = vi.fn((_key: UserSettingKey, _value: unknown) => rejected);
      const fake = { applyAll, apply } as unknown as SettingsEffects;
      setSettingsEffects(fake);

      const values = defaultSettings();
      const allResult = applyAllSettings(values) as unknown as Promise<void>;
      expect(applyAll).toHaveBeenCalledWith(values);
      expect(allResult).toBe(pending);
      let settled = false;
      const observed = allResult.then(() => {
        settled = true;
      });
      await Promise.resolve();
      expect(settled).toBe(false);
      resolvePending();
      await observed;
      expect(settled).toBe(true);

      const applyResult = applySetting('theme', 'dark') as unknown as Promise<void>;
      expect(apply).toHaveBeenCalledWith('theme', 'dark');
      expect(applyResult).toBe(rejected);
      await expect(applyResult).rejects.toThrow('async apply failed');
    });

    it('uses the latest registered implementation and can restore the DOM default', () => {
      const first = { applyAll: vi.fn(), apply: vi.fn() };
      const second = { applyAll: vi.fn(), apply: vi.fn() };
      setSettingsEffects(first);
      applySetting('reducedMotion', true);
      expect(first.apply).toHaveBeenCalledWith('reducedMotion', true);
      expect(document.documentElement.classList.contains('prefers-reduced-motion')).toBe(false);

      setSettingsEffects(second);
      applyAllSettings(defaultSettings());
      expect(second.applyAll).toHaveBeenCalledTimes(1);
      expect(first.applyAll).not.toHaveBeenCalled();

      restoreDefaultEffects();
      applySetting('reducedMotion', true);
      expect(document.documentElement.classList.contains('prefers-reduced-motion')).toBe(true);
      expect(second.apply).not.toHaveBeenCalled();
    });
  });
});
