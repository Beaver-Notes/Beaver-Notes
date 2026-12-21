import { computed, ref } from 'vue';
import { isTauri, invoke } from '@tauri-apps/api/core';
import { backend } from '@/lib/tauri-bridge';
import { getNativeDarkTheme } from '@/lib/native/app';
import { isMobileRuntime } from '@/lib/tauri/runtime';
import { useSettingsStore } from '@/store/settings';

/** Resolved theme, exported for consumers that only need to react to it
 *  (editor blocks) without re-running theme application on every mount. */
export const resolvedDarkTheme = ref(
  typeof document !== 'undefined' &&
    document.documentElement.classList.contains('dark')
);

// Theme currently applied to the document. Internal: the source of truth is
// the settings store; this only lets the system-color listeners ignore events
// while an explicit light/dark choice is active.
let appliedTheme = 'system';

let mediaQuery = null;
let mediaQueryListener = null;
let cleanupThemeSync = null;
let themeSurfaceSyncFrame = null;

function ensureThemeColorMeta() {
  if (typeof document === 'undefined') return null;

  let meta = document.querySelector('meta[name="theme-color"]');
  if (!meta) {
    meta = document.createElement('meta');
    meta.setAttribute('name', 'theme-color');
    document.head.appendChild(meta);
  }

  return meta;
}

function syncDocumentThemeSurface() {
  if (typeof window === 'undefined' || typeof document === 'undefined') return;

  if (themeSurfaceSyncFrame !== null) {
    window.cancelAnimationFrame(themeSurfaceSyncFrame);
  }

  themeSurfaceSyncFrame = window.requestAnimationFrame(() => {
    themeSurfaceSyncFrame = null;

    const rootElement = document.documentElement;
    const body = document.body;
    const appBackground =
      window
        .getComputedStyle(rootElement)
        .getPropertyValue('--app-theme-background')
        .trim() || window.getComputedStyle(rootElement).backgroundColor;

    rootElement.style.colorScheme = resolvedDarkTheme.value ? 'dark' : 'light';

    if (appBackground) {
      rootElement.style.backgroundColor = appBackground;
      if (body) {
        body.style.backgroundColor = appBackground;
      }
    }

    const meta = ensureThemeColorMeta();
    if (meta && appBackground) {
      meta.setAttribute('content', appBackground);
    }
  });
}

function getBrowserDarkPreference() {
  if (typeof window === 'undefined') return false;
  return window.matchMedia?.('(prefers-color-scheme: dark)').matches ?? false;
}

let pendingStatusBarSync = null;

async function syncNativeStatusBar() {
  if (!isTauri() || !isMobileRuntime()) return;

  const rootElement = document.documentElement;
  const appBackground =
    window
      .getComputedStyle(rootElement)
      .getPropertyValue('--app-theme-background')
      .trim() || window.getComputedStyle(rootElement).backgroundColor;

  if (!appBackground) return;

  try {
    await invoke('plugin:safe-area-insets-css|set_background_color', {
      color: appBackground,
    });
    await invoke('plugin:safe-area-insets-css|set_style', {
      style: resolvedDarkTheme.value ? 'DARK' : 'LIGHT',
    });
  } catch (error) {
    console.warn('Failed to sync native status bar:', error);
  }
}

function scheduleNativeStatusBarSync() {
  if (pendingStatusBarSync !== null) {
    cancelAnimationFrame(pendingStatusBarSync);
  }
  pendingStatusBarSync = requestAnimationFrame(async () => {
    pendingStatusBarSync = null;
    await syncNativeStatusBar();
  });
}

function isDark() {
  return resolvedDarkTheme.value;
}

function applyResolvedTheme(isDarkTheme) {
  const rootElement = document.documentElement;
  resolvedDarkTheme.value = Boolean(isDarkTheme);

  if (isDarkTheme) {
    rootElement.classList.add('dark');
  } else {
    rootElement.classList.remove('dark');
  }

  syncDocumentThemeSurface();
  scheduleNativeStatusBarSync();
}

function clearSystemThemeSync() {
  if (themeSurfaceSyncFrame !== null) {
    window.cancelAnimationFrame(themeSurfaceSyncFrame);
    themeSurfaceSyncFrame = null;
  }

  if (mediaQuery && mediaQueryListener) {
    if (typeof mediaQuery.removeEventListener === 'function') {
      mediaQuery.removeEventListener('change', mediaQueryListener);
    } else if (typeof mediaQuery.removeListener === 'function') {
      mediaQuery.removeListener(mediaQueryListener);
    }
  }

  mediaQuery = null;
  mediaQueryListener = null;
  cleanupThemeSync?.();
  cleanupThemeSync = null;
}

async function syncSystemThemeFromNative() {
  if (appliedTheme !== 'system') return;

  // matchMedia tracks the OS theme; the native window theme reports Light
  // when unset, so it can only demote, never inform. Browser wins.
  applyResolvedTheme(getBrowserDarkPreference());
  if (typeof window.matchMedia !== 'undefined') return;

  if (isTauri() && !backend.isMobileRuntime()) {
    try {
      applyResolvedTheme(await getNativeDarkTheme());
    } catch {}
  }
}

function ensureSystemThemeSync() {
  clearSystemThemeSync();
  if (typeof window === 'undefined' || typeof window.matchMedia !== 'function') {
    return;
  }

  mediaQuery = window.matchMedia('(prefers-color-scheme: dark)');
  mediaQueryListener = (event) => {
    if (appliedTheme !== 'system') return;
    applyResolvedTheme(event.matches);
    void syncSystemThemeFromNative();
  };

  if (typeof mediaQuery.addEventListener === 'function') {
    mediaQuery.addEventListener('change', mediaQueryListener);
  } else if (typeof mediaQuery.addListener === 'function') {
    mediaQuery.addListener(mediaQueryListener);
  }

  const handleVisibilityOrFocus = () => {
    if (appliedTheme !== 'system') return;
    void syncSystemThemeFromNative();
  };

  window.addEventListener('focus', handleVisibilityOrFocus);
  document.addEventListener('visibilitychange', handleVisibilityOrFocus);

  const unlistenPromise = backend.listenPayload(
    'system-theme-changed',
    ({ dark }) => {
      if (appliedTheme !== 'system') return;
      // matchMedia already tracks the OS theme via its own listener;
      // the native event can only disagree when the window theme is unset.
      if (typeof window.matchMedia !== 'undefined') return;
      applyResolvedTheme(Boolean(dark));
    }
  );

  cleanupThemeSync = () => {
    window.removeEventListener('focus', handleVisibilityOrFocus);
    document.removeEventListener('visibilitychange', handleVisibilityOrFocus);
    Promise.resolve(unlistenPromise)
      .then((unlisten) => unlisten?.())
      .catch(() => {});
  };
}

// Apply a theme to the document. Never persists: the settings store owns the
// choice and calls this from its registered effects after a successful write.
export function applyTheme(themeValue) {
  const normalized =
    themeValue === 'light' || themeValue === 'dark' || themeValue === 'system'
      ? themeValue
      : 'system';
  clearSystemThemeSync();

  appliedTheme = normalized;

  if (normalized === 'system') {
    applyResolvedTheme(getBrowserDarkPreference());
    ensureSystemThemeSync();
    void syncSystemThemeFromNative();
  } else {
    applyResolvedTheme(normalized === 'dark');
  }
}

export function useTheme() {
  const store = useSettingsStore();
  const currentTheme = computed(() => store.values.theme);

  // A user choice: persisted by the store; its registered effect applies it.
  async function setTheme(name) {
    try {
      await store.set('theme', name);
    } catch (err) {
      console.warn('[theme] write failed:', err?.message || err);
    }
  }

  // Compatibility for callers that only need to re-sync the document with
  // the store's current value. It reads/writes no settings storage.
  function loadTheme() {
    applyTheme(store.values.theme);
  }

  return {
    isDark,
    setTheme,
    loadTheme,
    currentTheme,
    resolvedDarkTheme,
  };
}
