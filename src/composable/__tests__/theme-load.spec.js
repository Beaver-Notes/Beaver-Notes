import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createPinia, setActivePinia } from 'pinia';

const mocks = vi.hoisted(() => {
  const backend = {
    isPhoneRuntime: vi.fn(() => false),
    isMobileRuntime: vi.fn(() => false),
    listenPayload: vi.fn(async () => () => {}),
  };
  return {
    readSettingRow: vi.fn(),
    writeSettingRow: vi.fn(),
    getNativeDarkTheme: vi.fn(async () => false),
    backend,
  };
});

vi.mock('@/lib/settings-storage', () => ({
  readSettingRow: mocks.readSettingRow,
  writeSettingRow: mocks.writeSettingRow,
}));
vi.mock('@/lib/native/app', () => ({
  getNativeDarkTheme: mocks.getNativeDarkTheme,
}));
vi.mock('@/lib/tauri-bridge', () => ({ backend: mocks.backend }));
vi.mock('@/lib/tauri/runtime', () => ({
  isPhoneRuntime: () => false,
  isMobileRuntime: () => false,
}));

import { useSettingsStore } from '@/store/settings';
import { installRuntimeSettingsEffects } from '@/lib/settings-runtime';
import { resolvedDarkTheme, useTheme } from '../theme';

function mockTheme(value) {
  mocks.readSettingRow.mockImplementation(async (key) => {
    if (key === 'theme') return { found: true, value };
    return { found: false, value: undefined };
  });
}

function makeMatchMedia() {
  const listeners = [];
  let matches = false;
  const query = {
    get matches() {
      return matches;
    },
    addEventListener: vi.fn((_event, listener) => listeners.push(listener)),
    removeEventListener: vi.fn((_event, listener) => {
      const index = listeners.indexOf(listener);
      if (index >= 0) listeners.splice(index, 1);
    }),
  };
  const matchMedia = vi.fn(() => query);
  return {
    matchMedia,
    listeners,
    setMatches(value) {
      matches = value;
    },
  };
}

const originalMatchMedia = window.matchMedia;

beforeEach(() => {
  vi.clearAllMocks();
  setActivePinia(createPinia());
  localStorage.clear();
  document.documentElement.className = '';
  document.documentElement.removeAttribute('style');
  document.documentElement.removeAttribute('lang');
  document.documentElement.removeAttribute('dir');
  mocks.writeSettingRow.mockResolvedValue(undefined);
  installRuntimeSettingsEffects();
});

afterEach(() => {
  window.matchMedia = originalMatchMedia;
  document.documentElement.className = '';
  document.documentElement.removeAttribute('style');
});

describe('theme is store-backed', () => {
  it('applies the stored theme from settings without writing or mirroring it', async () => {
    mockTheme('dark');
    const store = useSettingsStore();
    await store.load();

    const theme = useTheme();
    expect(theme.currentTheme.value).toBe('dark');
    expect(theme.isDark()).toBe(true);
    expect(resolvedDarkTheme.value).toBe(true);
    expect(document.documentElement.classList.contains('dark')).toBe(true);
    expect(theme.currentTheme.value).toBe('dark');

    theme.loadTheme();
    expect(document.documentElement.classList.contains('dark')).toBe(true);
    expect(mocks.writeSettingRow).not.toHaveBeenCalled();
    expect(localStorage.length).toBe(0);
  });

  it('persists a user choice through the store only', async () => {
    mockTheme('dark');
    const store = useSettingsStore();
    await store.load();
    const theme = useTheme();

    await theme.setTheme('light');

    expect(mocks.writeSettingRow).toHaveBeenCalledTimes(1);
    expect(mocks.writeSettingRow).toHaveBeenCalledWith('theme', 'light');
    expect(store.values.theme).toBe('light');
    expect(theme.currentTheme.value).toBe('light');
    expect(document.documentElement.classList.contains('dark')).toBe(false);
    expect(resolvedDarkTheme.value).toBe(false);
    expect(localStorage.length).toBe(0);
  });

  it('keeps the system dark listener following OS changes', async () => {
    const media = makeMatchMedia();
    window.matchMedia = media.matchMedia;
    mockTheme('system');
    const store = useSettingsStore();
    await store.load();
    const theme = useTheme();

    expect(theme.currentTheme.value).toBe('system');
    expect(theme.isDark()).toBe(false);
    expect(media.listeners.length).toBeGreaterThan(0);

    media.setMatches(true);
    media.listeners[0]({ matches: true });
    expect(document.documentElement.classList.contains('dark')).toBe(true);
    expect(resolvedDarkTheme.value).toBe(true);

    media.setMatches(false);
    media.listeners[0]({ matches: false });
    expect(document.documentElement.classList.contains('dark')).toBe(false);
    expect(mocks.writeSettingRow).not.toHaveBeenCalled();
  });
});
