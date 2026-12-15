import { ref, onMounted, onUnmounted } from 'vue';
import { getSettingSync, setSetting } from '@/lib/settings';
import { isTauri, invoke } from '@tauri-apps/api/core';
import { backend } from '@/lib/tauri-bridge';
import { getNativeDarkTheme } from '@/lib/native/app';
import { isMobileRuntime } from '@/lib/tauri/runtime';
const currentTheme = ref('');
/** Resolved theme, exported for consumers that only need to react to it
 *  (editor blocks) without re-running loadTheme on every mount. */
export const resolvedDarkTheme = ref(
  typeof document !== 'undefined' &&
    document.documentElement.classList.contains('dark')
);

let mediaQuery = null;
let mediaQueryListener = null;
let cleanupThemeSync = null;
let themeComposableUsers = 0;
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
  if (currentTheme.value !== 'system') return;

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

  mediaQuery = window.matchMedia('(prefers-color-scheme: dark)');
  mediaQueryListener = (event) => {
    if (currentTheme.value !== 'system') return;
    applyResolvedTheme(event.matches);
    void syncSystemThemeFromNative();
  };

  if (typeof mediaQuery.addEventListener === 'function') {
    mediaQuery.addEventListener('change', mediaQueryListener);
  } else if (typeof mediaQuery.addListener === 'function') {
    mediaQuery.addListener(mediaQueryListener);
  }

  const handleVisibilityOrFocus = () => {
    if (currentTheme.value !== 'system') return;
    void syncSystemThemeFromNative();
  };

  window.addEventListener('focus', handleVisibilityOrFocus);
  document.addEventListener('visibilitychange', handleVisibilityOrFocus);

  const unlistenPromise = backend.listenPayload(
    'system-theme-changed',
    ({ dark }) => {
      if (currentTheme.value !== 'system') return;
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

// Apply a theme to the document. It never persists: the boot path runs before
// the settings store is hydrated, so it can only see the default (or a
// pre-namespace leftover), and writing that back here overwrote the user's real
// choice before hydration could read it — the choice was lost on every launch.
function applyTheme(name, isSystem = false) {
  clearSystemThemeSync();

  currentTheme.value = isSystem ? 'system' : name;

  if (currentTheme.value === 'system') {
    applyResolvedTheme(getBrowserDarkPreference());
    ensureSystemThemeSync();
    void syncSystemThemeFromNative();
  } else {
    applyResolvedTheme(currentTheme.value === 'dark');
  }
}

// A user choice: apply it and remember it.
function setTheme(name, isSystem = false) {
  applyTheme(name, isSystem);

  void setSetting('theme', currentTheme.value).catch((err) =>
    console.warn('[theme] write failed:', err?.message || err),
  );
}

// Boot: apply what is already stored. `applyHydratedSettings` calls this again
// once the settings store is authoritative, so this read stays write-free.
function loadTheme() {
  const themeName = getSettingSync('theme') || 'system';
  applyTheme(themeName, themeName === 'system');
}

export function useTheme() {
  onMounted(() => {
    themeComposableUsers += 1;
    loadTheme();
  });

  onUnmounted(() => {
    themeComposableUsers = Math.max(0, themeComposableUsers - 1);
    if (themeComposableUsers === 0) {
      clearSystemThemeSync();
    }
  });

  return {
    isDark,
    setTheme,
    loadTheme,
    currentTheme,
    resolvedDarkTheme,
  };
}
