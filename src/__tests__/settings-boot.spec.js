import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => {
  const backend = {
    isPhoneRuntime: vi.fn(() => false),
    isMobileRuntime: vi.fn(() => false),
    isIPadRuntime: vi.fn(() => false),
    isFoldablePhoneRuntime: vi.fn(() => false),
    isTabletRuntime: vi.fn(() => false),
    isIOSRuntime: vi.fn(() => false),
    isMacOSRuntime: vi.fn(() => false),
    isDesktopRuntime: vi.fn(() => true),
    listen: vi.fn(async () => () => {}),
    listenPayload: vi.fn(async () => () => {}),
    emit: vi.fn(async () => {}),
    invoke: vi.fn(async () => undefined),
  };
  return {
    readSettingRow: vi.fn(),
    writeSettingRow: vi.fn(async () => {}),
    setMenuVisibility: vi.fn(async () => {}),
    setZoomLevel: vi.fn(async () => {}),
    getNativeDarkTheme: vi.fn(async () => false),
    backend,
    emit: vi.fn(async () => {}),
    listen: vi.fn(async () => () => {}),
    getSystemFonts: vi.fn(async () => []),
  };
});

vi.mock('@/lib/settings-storage', () => ({
  readSettingRow: mocks.readSettingRow,
  writeSettingRow: mocks.writeSettingRow,
}));

vi.mock('@/lib/native/app', () => ({
  setMenuVisibility: mocks.setMenuVisibility,
  setZoomLevel: mocks.setZoomLevel,
  getNativeDarkTheme: mocks.getNativeDarkTheme,
  getSystemFonts: mocks.getSystemFonts,
}));

vi.mock('@/lib/tauri-bridge', () => ({ backend: mocks.backend }));

vi.mock('@/lib/tauri/runtime', () => ({
  isPhoneRuntime: () => mocks.backend.isPhoneRuntime(),
  isMobileRuntime: () => mocks.backend.isMobileRuntime(),
  isMacOSRuntime: () => mocks.backend.isMacOSRuntime(),
  isIOSRuntime: () => mocks.backend.isIOSRuntime(),
  isIPadRuntime: () => mocks.backend.isIPadRuntime(),
  isFoldablePhoneRuntime: () => mocks.backend.isFoldablePhoneRuntime(),
  isTabletRuntime: () => mocks.backend.isTabletRuntime(),
  isDesktopRuntime: () => mocks.backend.isDesktopRuntime(),
}));

vi.mock('@tauri-apps/api/event', () => ({
  emit: mocks.emit,
  listen: mocks.listen,
}));

vi.mock('@/lib/dayjs', () => ({
  default: { locale: vi.fn(), extend: vi.fn() },
}));

vi.mock('@/lib/perf/recorder', () => ({ initPerfRecorder: vi.fn() }));
vi.mock('@/lib/native/scribble', () => ({ initScribbleTargets: vi.fn() }));
vi.mock('@/lib/foldable', () => ({
  foldState: { isFoldable: false, revision: 0 },
  initFoldState: vi.fn(),
}));

vi.mock('../router', () => ({
  default: { install() {} },
}));
vi.mock('../lib/comps-ui', () => ({
  default: { install() {} },
}));
vi.mock('../App.vue', async () => {
  const { h } = await import('vue');
  return {
    default: {
      name: 'BootTestApp',
      render: () => h('div', { id: 'boot-mounted' }, 'mounted'),
    },
  };
});

const USER_ROWS = {
  theme: 'theme',
  selectedLanguage: 'selectedLanguage',
  colorScheme: 'colorScheme',
  zoomLevel: 'zoomLevel',
  selectedFont: 'selectedFont',
  selectedCodeFont: 'selectedCodeFont',
  selectedDarkText: 'selectedDarkText',
  visibilityMenubar: 'visibilityMenubar',
  spellcheckEnabled: 'spellcheckEnabled',
  reducedMotion: 'reducedMotion',
  highContrast: 'highContrast',
};

function mockStored(entries) {
  mocks.readSettingRow.mockImplementation(async (key) => {
    if (Object.prototype.hasOwnProperty.call(entries, key)) {
      return { found: true, value: entries[key] };
    }
    return { found: false, value: undefined };
  });
}

function resetDocument() {
  document.documentElement.className = '';
  document.documentElement.removeAttribute('style');
  document.documentElement.removeAttribute('lang');
  document.documentElement.removeAttribute('dir');
  document.body.removeAttribute('style');
  document.body.innerHTML = '';
  document.body.innerHTML = '<div id="app"></div><input id="editor-input" />';
}

async function bootFresh() {
  const mod = await import('../index.js');
  await mod.bootPromise;
  return mod;
}

beforeEach(() => {
  vi.resetModules();
  vi.clearAllMocks();
  localStorage.clear();
  resetDocument();
  mocks.backend.isPhoneRuntime.mockReturnValue(false);
  mocks.backend.isMobileRuntime.mockReturnValue(false);
  mocks.emit.mockResolvedValue(undefined);
  mocks.listen.mockResolvedValue(() => {});
  mocks.backend.listenPayload.mockResolvedValue(() => {});
  mocks.backend.listen.mockResolvedValue(() => {});
  mocks.writeSettingRow.mockResolvedValue(undefined);
  mocks.setMenuVisibility.mockResolvedValue(undefined);
  mocks.setZoomLevel.mockResolvedValue(undefined);
});

afterEach(() => {
  vi.useRealTimers();
  document.documentElement.className = '';
  document.documentElement.removeAttribute('style');
  document.documentElement.removeAttribute('lang');
  document.documentElement.removeAttribute('dir');
  document.body.removeAttribute('style');
});

describe('renderer settings boot', () => {
  it('applies stored theme, fonts, accent, motion, contrast and language without native menu/zoom calls', async () => {
    mockStored({
      theme: 'dark',
      colorScheme: 'blue',
      selectedFont: 'Inter',
      selectedCodeFont: 'Fira Code',
      selectedDarkText: '#CCCCCC',
      reducedMotion: true,
      highContrast: true,
      selectedLanguage: 'he',
      spellcheckEnabled: false,
      zoomLevel: 1.2,
      visibilityMenubar: true,
    });
    const setItem = vi.spyOn(localStorage, 'setItem');

    await bootFresh();

    expect(document.getElementById('boot-mounted')).not.toBeNull();
    const html = document.documentElement;
    expect(html.classList.contains('dark')).toBe(true);
    expect(html.classList.contains('blue')).toBe(true);
    expect(html.classList.contains('amber')).toBe(false);
    expect(html.classList.contains('prefers-reduced-motion')).toBe(true);
    expect(html.classList.contains('high-contrast')).toBe(true);
    expect(html.style.getPropertyValue('--selected-font')).toBe('Inter');
    expect(html.style.getPropertyValue('--selected-font-code')).toBe('Fira Code');
    expect(html.style.getPropertyValue('--selected-dark-text')).toBe('#CCCCCC');
    expect(html.getAttribute('lang')).toBe('he');
    expect(html.getAttribute('dir')).toBe('rtl');
    expect(document.getElementById('editor-input')?.getAttribute('spellcheck')).toBe('false');

    // Desktop zoom/menu were already applied by native boot; renderer does not repeat them.
    expect(mocks.setMenuVisibility).not.toHaveBeenCalled();
    expect(mocks.setZoomLevel).not.toHaveBeenCalled();
    expect(document.body.style.zoom || '').toBe('');

    // No settings mirror reads/writes in localStorage.
    expect(setItem).not.toHaveBeenCalled();
    expect(localStorage.length).toBe(0);
    for (const [key, storeKey] of Object.entries(USER_ROWS)) {
      expect(localStorage.getItem(key)).toBeNull();
      expect(localStorage.getItem(storeKey)).toBeNull();
    }
    expect(mocks.readSettingRow).toHaveBeenCalled();
  });

  it('mounts with defaults after the bounded timeout and applies a late snapshot when it arrives', async () => {
    let resolveReads;
    const readsReady = new Promise((resolve) => {
      resolveReads = resolve;
    });
    const stored = {
      theme: 'dark',
      colorScheme: 'green',
      selectedFont: 'Inter',
      reducedMotion: true,
      highContrast: true,
      selectedLanguage: 'he',
    };
    mocks.readSettingRow.mockImplementation(async (key) => {
      await readsReady;
      if (Object.prototype.hasOwnProperty.call(stored, key)) {
        return { found: true, value: stored[key] };
      }
      return { found: false, value: undefined };
    });

    vi.useFakeTimers();
    const mod = await import('../index.js');
    // The settings read stalls: the timeout lets the app mount with defaults.
    await vi.advanceTimersByTimeAsync(1500);
    await mod.bootPromise;

    expect(document.getElementById('boot-mounted')).not.toBeNull();
    const html = document.documentElement;
    expect(html.classList.contains('dark')).toBe(false);
    expect(html.classList.contains('amber')).toBe(true);
    expect(html.getAttribute('lang')).toBe('en');
    expect(html.classList.contains('prefers-reduced-motion')).toBe(false);
    expect(mocks.setMenuVisibility).not.toHaveBeenCalled();
    expect(mocks.setZoomLevel).not.toHaveBeenCalled();

    // The native read resolves late: the same store applies the arriving values.
    resolveReads();
    await vi.advanceTimersByTimeAsync(0);
    await Promise.resolve();
    await Promise.resolve();

    expect(html.classList.contains('dark')).toBe(true);
    expect(html.classList.contains('green')).toBe(true);
    expect(html.classList.contains('amber')).toBe(false);
    expect(html.style.getPropertyValue('--selected-font')).toBe('Inter');
    expect(html.classList.contains('prefers-reduced-motion')).toBe(true);
    expect(html.classList.contains('high-contrast')).toBe(true);
    expect(html.getAttribute('lang')).toBe('he');
    expect(html.getAttribute('dir')).toBe('rtl');
    expect(mocks.setMenuVisibility).not.toHaveBeenCalled();
    expect(mocks.setZoomLevel).not.toHaveBeenCalled();
  });

  it('uses only the CSS zoom fallback on phones and never native zoom at boot', async () => {
    mocks.backend.isPhoneRuntime.mockReturnValue(true);
    mocks.backend.isMobileRuntime.mockReturnValue(true);
    mockStored({ zoomLevel: 1.25 });

    await bootFresh();

    expect(document.body.style.zoom).toBe('1.25');
    expect(mocks.setZoomLevel).not.toHaveBeenCalled();
  });
});
