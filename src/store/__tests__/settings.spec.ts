import { beforeEach, describe, expect, it, vi } from 'vitest';
import { createPinia, setActivePinia } from 'pinia';

const mocks = vi.hoisted(() => ({
  readSettingRow: vi.fn(),
  writeSettingRow: vi.fn(),
  applyAllSettings: vi.fn(),
  applySetting: vi.fn(),
  setMenuVisibility: vi.fn(),
  setZoomLevel: vi.fn(),
  backend: { isPhoneRuntime: vi.fn(() => false) },
}));

vi.mock('@/lib/settings-storage', () => ({
  readSettingRow: mocks.readSettingRow,
  writeSettingRow: mocks.writeSettingRow,
}));

vi.mock('@/lib/native/app', () => ({
  setMenuVisibility: mocks.setMenuVisibility,
  setZoomLevel: mocks.setZoomLevel,
}));

vi.mock('@/lib/tauri-bridge', () => ({
  backend: mocks.backend,
}));

import { useSettingsStore } from '@/store/settings';
import { runWorkspaceActivation } from '@/lib/workspace-activation';
// Real registry and wrappers: tests register the spies as the active effects, so
// store -> wrapper -> registered effect return values are exercised for real.
import { setSettingsEffects } from '@/lib/settings-effects';
import {
  INTERNAL_SETTING_KEYS,
  SETTINGS_SCHEMA,
  USER_SETTING_KEYS,
  defaultSettings,
} from '@/lib/settings-schema';
import type { SettingsValues, UserSettingKey } from '@/lib/settings-schema';

const {
  readSettingRow,
  writeSettingRow,
  applyAllSettings,
  applySetting,
  setMenuVisibility,
  setZoomLevel,
  backend,
} = mocks;

interface Row {
  found: boolean;
  value: unknown;
}

interface Deferred<T> {
  promise: Promise<T>;
  resolve(value: T): void;
  reject(error: unknown): void;
}

function deferred<T>(): Deferred<T> {
  let resolve!: (value: T) => void;
  let reject!: (error: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

function tick(): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, 0));
}

function storageKey(key: UserSettingKey): string {
  return SETTINGS_SCHEMA[key].storageKey;
}

// Mock the adapter's per-key reads: listed store keys are found rows, the rest are missing.
function mockStored(entries: Partial<Record<UserSettingKey, unknown>>): void {
  const rows = new Map<string, unknown>();
  for (const key of USER_SETTING_KEYS) {
    if (Object.prototype.hasOwnProperty.call(entries, key)) {
      rows.set(storageKey(key), entries[key]);
    }
  }
  readSettingRow.mockImplementation(async (key: string): Promise<Row> => {
    if (rows.has(key)) return { found: true, value: rows.get(key) };
    return { found: false, value: undefined };
  });
}

// Hold every adapter read until the test settles it by store key.
function deferredReads(): Map<UserSettingKey, Deferred<Row>> {
  const pending = new Map<UserSettingKey, Deferred<Row>>();
  const byStorageKey = new Map<string, UserSettingKey>();
  for (const key of USER_SETTING_KEYS) byStorageKey.set(storageKey(key), key);
  readSettingRow.mockImplementation((key: string) => {
    const storeKey = byStorageKey.get(key);
    if (!storeKey) throw new Error(`Unexpected storage key: ${key}`);
    const pendingRow = deferred<Row>();
    pending.set(storeKey, pendingRow);
    return pendingRow.promise;
  });
  return pending;
}

function settleAll(
  pending: Map<UserSettingKey, Deferred<Row>>,
  entries: Partial<Record<UserSettingKey, unknown>>
): void {
  for (const key of USER_SETTING_KEYS) {
    const pendingRow = pending.get(key);
    if (!pendingRow) continue;
    if (Object.prototype.hasOwnProperty.call(entries, key)) {
      pendingRow.resolve({ found: true, value: entries[key] });
    } else {
      pendingRow.resolve({ found: false, value: undefined });
    }
  }
}

function freshStore() {
  setActivePinia(createPinia());
  return useSettingsStore();
}

function expectDefaultsInMemory(store: ReturnType<typeof useSettingsStore>) {
  const defaults = defaultSettings();
  for (const key of USER_SETTING_KEYS) {
    expect(store.values[key]).toEqual(defaults[key]);
  }
}

beforeEach(() => {
  vi.clearAllMocks();
  setActivePinia(createPinia());
  backend.isPhoneRuntime.mockReturnValue(false);
  readSettingRow.mockImplementation(async () => ({
    found: false,
    value: undefined,
  }));
  writeSettingRow.mockResolvedValue(undefined);
  applyAllSettings.mockReturnValue(undefined);
  applySetting.mockReturnValue(undefined);
  setMenuVisibility.mockResolvedValue(undefined);
  setZoomLevel.mockResolvedValue(undefined);
  setSettingsEffects({ applyAll: applyAllSettings, apply: applySetting });
});

describe('settings store', () => {
  describe('load', () => {
    it('loads known keys per key and never writes', async () => {
      mockStored({
        theme: 'dark',
        accentColor: 'blue',
        menubarHidden: true,
        zoomLevel: 1.2,
        selectedDarkText: '#CCCCCC',
        toolbarConfig: [{ id: 'bold' }],
      });
      const store = useSettingsStore();
      expect(store.ready).toBe(false);
      expect(store.loadFailed).toBe(false);
      expect(store.lastError).toBeNull();

      const loading = store.load();
      // Every read is requested before any row resolves (parallel per-key reads).
      expect(readSettingRow).toHaveBeenCalledTimes(USER_SETTING_KEYS.length);

      await loading;

      const readKeys = readSettingRow.mock.calls.map(([key]) => key as string);
      expect(readKeys).toHaveLength(USER_SETTING_KEYS.length);
      for (const key of USER_SETTING_KEYS) {
        const expectedKey = storageKey(key);
        expect(readKeys.filter((key) => key === expectedKey)).toHaveLength(1);
      }
      for (const key of INTERNAL_SETTING_KEYS) {
        expect(readKeys).not.toContain(SETTINGS_SCHEMA[key].storageKey);
        expect(Object.prototype.hasOwnProperty.call(store.values, key)).toBe(false);
      }
      expect(writeSettingRow).not.toHaveBeenCalled();
      expect(store.ready).toBe(true);
      expect(store.loadFailed).toBe(false);
      expect(store.lastError).toBeNull();
      expect(store.values.theme).toBe('dark');
      expect(store.values.accentColor).toBe('blue');
      expect(store.values.menubarHidden).toBe(true);
      expect(store.values.zoomLevel).toBe(1.2);
      expect(store.values.selectedDarkText).toBe('#CCCCCC');
      expect(store.values.toolbarConfig).toEqual([{ id: 'bold' }]);
      const defaults = defaultSettings();
      expect(store.values.selectedFont).toBe(defaults.selectedFont);
      expect(store.values.spellcheckEnabled).toBe(defaults.spellcheckEnabled);
      expect(applyAllSettings).toHaveBeenCalledTimes(1);
      expect(applyAllSettings.mock.calls[0][0]).toMatchObject({
        theme: 'dark',
        accentColor: 'blue',
        menubarHidden: true,
        zoomLevel: 1.2,
      });
      expect(applySetting).not.toHaveBeenCalled();
    });

    it('parses legacy stored strings and treats them as known stored', async () => {
      mockStored({
        theme: ' dark ',
        accentColor: 'light',
        zoomLevel: '1.20',
        menubarHidden: 'true',
        spellcheckEnabled: 'false',
        selectedFont: '  Inter  ',
        syncPath: '  /notes  ',
        toolbarConfig: '["bold"]',
      });
      const store = freshStore();

      await store.load();

      expect(store.values.theme).toBe('dark');
      expect(store.values.accentColor).toBe('amber');
      expect(store.values.zoomLevel).toBe(1.2);
      expect(store.values.menubarHidden).toBe(true);
      expect(store.values.spellcheckEnabled).toBe(false);
      expect(store.values.selectedFont).toBe('Inter');
      expect(store.values.syncPath).toBe('/notes');
      expect(store.values.toolbarConfig).toEqual(['bold']);

      await store.set('zoomLevel', 1.2);
      await store.set('menubarHidden', true);
      await store.set('theme', 'dark');
      await store.set('accentColor', 'amber');
      expect(writeSettingRow).not.toHaveBeenCalled();
      expect(applySetting).not.toHaveBeenCalled();
    });

    it('missing and invalid rows use defaults in memory without writing', async () => {
      mockStored({
        theme: 'neon',
        accentColor: 'chartreuse',
        zoomLevel: 'NaN',
        menubarHidden: 'maybe',
        spellcheckEnabled: 1,
        selectedLanguage: '   ',
        selectedDarkText: 'black',
        syncTransport: 'pigeon',
        toolbarConfig: '{"broken":',
        beaverAccountServerUrl: 'not a url',
        syncPath: 42,
      });
      const store = freshStore();

      await store.load();

      expectDefaultsInMemory(store);
      expect(writeSettingRow).not.toHaveBeenCalled();
      expect(applySetting).not.toHaveBeenCalled();
      expect(store.ready).toBe(true);
      expect(store.loadFailed).toBe(false);
      expect(store.lastError).toBeNull();
      expect(applyAllSettings).toHaveBeenCalledTimes(1);
      expect(applyAllSettings.mock.calls[0][0]).toMatchObject({
        theme: 'system',
        accentColor: 'amber',
        zoomLevel: 1,
        menubarHidden: false,
        toolbarConfig: null,
      });
    });

    it('records an async rejection from the real registry applyAll during load and reload without discarding stored values', async () => {
      mockStored({ theme: 'dark' });
      const store = freshStore();

      applyAllSettings.mockRejectedValueOnce(
        new Error('async applyAll failed')
      );
      await expect(store.load()).resolves.toBeUndefined();

      expect(store.ready).toBe(true);
      expect(store.loadFailed).toBe(false);
      expect(store.values.theme).toBe('dark');
      expect(store.lastError).toBe('async applyAll failed');
      expect(writeSettingRow).not.toHaveBeenCalled();

      // A later clean reload clears the warning.
      await store.reload();
      expect(store.ready).toBe(true);
      expect(store.lastError).toBeNull();

      applyAllSettings.mockRejectedValueOnce(
        new Error('async reload applyAll failed')
      );
      await expect(store.reload()).resolves.toBeUndefined();
      expect(store.ready).toBe(true);
      expect(store.loadFailed).toBe(false);
      expect(store.values.theme).toBe('dark');
      expect(store.lastError).toBe('async reload applyAll failed');
      expect(writeSettingRow).not.toHaveBeenCalled();
    });

    it('load waits for an async real-registry applyAll effect to settle', async () => {
      mockStored({ theme: 'dark' });
      const store = freshStore();
      const pendingAll = deferred<void>();
      applyAllSettings.mockImplementationOnce(() => pendingAll.promise);

      let loaded = false;
      const loading = store.load().then(() => {
        loaded = true;
      });
      await tick();
      expect(loaded).toBe(false);
      expect(store.values.theme).toBe('dark');

      pendingAll.resolve();
      await loading;
      expect(loaded).toBe(true);
      expect(store.lastError).toBeNull();
    });

    it('native read failure leaves defaults, logs the failure and later retryLoad applies stored values', async () => {
      const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
      readSettingRow.mockRejectedValue(new Error('kv offline'));
      const store = freshStore();

      await expect(store.load()).resolves.toBeUndefined();

      expect(store.ready).toBe(false);
      expect(store.loadFailed).toBe(true);
      expect(store.lastError).toBe('kv offline');
      expectDefaultsInMemory(store);
      expect(writeSettingRow).not.toHaveBeenCalled();
      // Failed authoritative reads leave defaults applied, never stale effects.
      expect(applyAllSettings).toHaveBeenCalledTimes(1);
      expect(applyAllSettings.mock.calls[0][0]).toMatchObject({
        theme: 'system',
        accentColor: 'amber',
        zoomLevel: 1,
      });
      expect(warn).toHaveBeenCalledWith('[settings] load failed:', 'kv offline');
      warn.mockRestore();

      applyAllSettings.mockClear();
      mockStored({ theme: 'dark', zoomLevel: 1.4 });
      await expect(store.retryLoad()).resolves.toBeUndefined();

      expect(store.ready).toBe(true);
      expect(store.loadFailed).toBe(false);
      expect(store.lastError).toBeNull();
      expect(store.values.theme).toBe('dark');
      expect(store.values.zoomLevel).toBe(1.4);
      expect(writeSettingRow).not.toHaveBeenCalled();
      expect(applyAllSettings).toHaveBeenCalledTimes(1);
      expect(applyAllSettings.mock.calls[0][0]).toMatchObject({
        theme: 'dark',
        zoomLevel: 1.4,
      });
    });

    it('a failed reload leaves defaults, clears stored keys and applies default effects while retaining the error', async () => {
      const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
      mockStored({ theme: 'dark', accentColor: 'blue' });
      const store = freshStore();
      await store.load();
      expect(store.ready).toBe(true);
      expect(store.values.theme).toBe('dark');
      applyAllSettings.mockClear();

      readSettingRow.mockRejectedValue(new Error('read broke'));
      await expect(store.reload()).resolves.toBeUndefined();

      expectDefaultsInMemory(store);
      expect(store.ready).toBe(true);
      expect(store.loadFailed).toBe(true);
      expect(store.lastError).toBe('read broke');
      expect(writeSettingRow).not.toHaveBeenCalled();
      expect(applyAllSettings).toHaveBeenCalledTimes(1);
      expect(applyAllSettings.mock.calls[0][0]).toMatchObject({
        theme: 'system',
        accentColor: 'amber',
      });
      expect(warn).toHaveBeenCalledWith('[settings] load failed:', 'read broke');
      warn.mockRestore();

      // The defaults shown after the failed reload are not assumed stored in the
      // arriving workspace: choosing one persists it there.
      await store.set('theme', 'system');
      expect(writeSettingRow).toHaveBeenCalledTimes(1);
      expect(writeSettingRow).toHaveBeenCalledWith('theme', 'system');
      expect(store.values.theme).toBe('system');
      expect(applySetting).toHaveBeenCalledWith('theme', 'system');

      await store.set('accentColor', 'amber');
      expect(writeSettingRow).toHaveBeenCalledTimes(2);
      expect(writeSettingRow).toHaveBeenLastCalledWith('colorScheme', 'amber');
      expect(store.values.accentColor).toBe('amber');
      expect(applySetting).toHaveBeenLastCalledWith('accentColor', 'amber');
    });

    it('keeps a failed-load error through clean setting writes until a retry succeeds', async () => {
      const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
      mockStored({ theme: 'dark', accentColor: 'blue' });
      const store = freshStore();
      await store.load();

      readSettingRow.mockRejectedValue(new Error('read broke'));
      await store.reload();
      expect(store.loadFailed).toBe(true);
      expect(store.lastError).toBe('read broke');

      await store.set('theme', 'light');
      await store.set('accentColor', 'green');
      expect(store.values.theme).toBe('light');
      expect(store.values.accentColor).toBe('green');
      expect(store.loadFailed).toBe(true);
      expect(store.lastError).toBe('read broke');
      expect(store.loadError).toBe('read broke');

      mockStored({ theme: 'dark', accentColor: 'blue' });
      await store.retryLoad();
      expect(store.loadFailed).toBe(false);
      expect(store.loadError).toBeNull();
      expect(store.lastError).toBeNull();
      expect(store.values.theme).toBe('dark');
      expect(store.values.accentColor).toBe('blue');
      warn.mockRestore();
    });

    it('a failed reload after a workspace switch reopens on defaults and the first choice persists into the arriving workspace', async () => {
      const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
      mockStored({
        theme: 'dark',
        accentColor: 'blue',
        selectedLanguage: 'fr',
        zoomLevel: 1.5,
      });
      const store = freshStore();
      await store.load();
      expect(store.values.theme).toBe('dark');
      applyAllSettings.mockClear();
      applySetting.mockClear();
      writeSettingRow.mockClear();

      readSettingRow.mockRejectedValue(new Error('arriving settings unreadable'));
      await runWorkspaceActivation(async () => 'switched');

      expectDefaultsInMemory(store);
      expect(store.loadFailed).toBe(true);
      expect(store.lastError).toBe('arriving settings unreadable');
      expect(writeSettingRow).not.toHaveBeenCalled();
      expect(applyAllSettings).toHaveBeenCalledTimes(1);
      expect(applyAllSettings.mock.calls[0][0]).toMatchObject({
        theme: 'system',
        accentColor: 'amber',
        selectedLanguage: 'en',
        zoomLevel: 1,
      });
      warn.mockRestore();

      // The gate reopened with defaults and no known-stored assumptions: picking
      // the displayed default is a real write for the arriving workspace.
      await store.set('theme', 'system');
      expect(writeSettingRow).toHaveBeenCalledTimes(1);
      expect(writeSettingRow).toHaveBeenCalledWith('theme', 'system');
      expect(store.values.theme).toBe('system');
      expect(applySetting).toHaveBeenCalledWith('theme', 'system');
      expect(store.loadFailed).toBe(true);
    });

    it('serializes a load effect before a later write so a slow old language apply cannot win', async () => {
      mockStored({ selectedLanguage: 'en' });
      const store = freshStore();
      const slowOldApply = deferred<void>();
      let runtimeLanguage: unknown = null;
      applyAllSettings.mockImplementationOnce((values: SettingsValues) => {
        const applied = values.selectedLanguage;
        return slowOldApply.promise.then(() => {
          runtimeLanguage = applied;
        });
      });
      applySetting.mockImplementationOnce(async (key: UserSettingKey, value: unknown) => {
        if (key === 'selectedLanguage') runtimeLanguage = value;
      });

      const loading = store.load();
      await tick();
      expect(applyAllSettings).toHaveBeenCalledTimes(1);

      let writeDone = false;
      const setting = store.set('selectedLanguage', 'fr').then(() => {
        writeDone = true;
      });
      await tick();
      // The newer write and its effect wait behind the slow load effect.
      expect(writeDone).toBe(false);
      expect(writeSettingRow).not.toHaveBeenCalled();
      expect(runtimeLanguage).toBeNull();

      slowOldApply.resolve();
      await setting;
      await loading;

      expect(runtimeLanguage).toBe('fr');
      expect(store.values.selectedLanguage).toBe('fr');
      expect(writeSettingRow).toHaveBeenCalledTimes(1);
      expect(writeSettingRow).toHaveBeenCalledWith('selectedLanguage', 'fr');
      expect(applySetting).toHaveBeenCalledWith('selectedLanguage', 'fr');
      expect(store.lastError).toBeNull();
    });

    it('serializes a reload behind a slow earlier load effect so the newest snapshot wins', async () => {
      mockStored({ selectedLanguage: 'en' });
      const store = freshStore();
      const slowOldApply = deferred<void>();
      let runtimeLanguage: unknown = null;
      const applied: unknown[] = [];
      applyAllSettings.mockImplementation((values: SettingsValues) => {
        const language = values.selectedLanguage;
        applied.push(language);
        if (applied.length === 1) {
          return slowOldApply.promise.then(() => {
            runtimeLanguage = language;
          });
        }
        runtimeLanguage = language;
      });

      const loading = store.load();
      await tick();
      expect(applied).toEqual(['en']);

      mockStored({ selectedLanguage: 'de' });
      let reloadDone = false;
      const reloading = store.reload().then(() => {
        reloadDone = true;
      });
      await tick();
      // The reload effect is queued behind the still-running older load effect.
      expect(store.values.selectedLanguage).toBe('de');
      expect(applied).toEqual(['en']);
      expect(runtimeLanguage).toBeNull();
      expect(reloadDone).toBe(false);

      slowOldApply.resolve();
      await reloading;
      await loading;

      expect(applied).toEqual(['en', 'de']);
      expect(runtimeLanguage).toBe('de');
      expect(store.values.selectedLanguage).toBe('de');
      expect(store.lastError).toBeNull();
    });

    it('a successful write during a slow load wins over the stale result for that key, while other keys take loaded values', async () => {
      const pending = deferredReads();
      const store = freshStore();

      const loading = store.load();
      expect(pending.size).toBe(USER_SETTING_KEYS.length);

      await store.set('theme', 'dark');
      expect(writeSettingRow).toHaveBeenCalledTimes(1);
      expect(writeSettingRow).toHaveBeenCalledWith('theme', 'dark');
      expect(store.values.theme).toBe('dark');
      expect(applySetting).toHaveBeenCalledTimes(1);
      expect(applySetting).toHaveBeenCalledWith('theme', 'dark');
      expect(store.ready).toBe(false);

      // The reads held a snapshot from before the write: theme is stale, accent is fresh.
      settleAll(pending, { theme: 'light', accentColor: 'green' });
      await loading;

      expect(store.ready).toBe(true);
      expect(store.loadFailed).toBe(false);
      expect(store.values.theme).toBe('dark');
      expect(store.values.accentColor).toBe('green');
      expect(store.values.zoomLevel).toBe(1);
      expect(writeSettingRow).toHaveBeenCalledTimes(1);
      expect(applyAllSettings).toHaveBeenCalledTimes(1);
      expect(applyAllSettings.mock.calls[0][0]).toMatchObject({
        theme: 'dark',
        accentColor: 'green',
      });

      // theme is known stored from the write, accent from the load.
      applySetting.mockClear();
      await store.set('theme', 'dark');
      await store.set('accentColor', 'green');
      expect(writeSettingRow).toHaveBeenCalledTimes(1);
      expect(applySetting).not.toHaveBeenCalled();
    });

    it('ignores keys written during a load that started from missing rows', async () => {
      const pending = deferredReads();
      const store = freshStore();

      const loading = store.load();
      // Persist the default value while the load is pending: it is a real user write.
      await store.set('theme', 'system');
      expect(writeSettingRow).toHaveBeenCalledWith('theme', 'system');

      settleAll(pending, { theme: 'dark' });
      await loading;

      expect(store.values.theme).toBe('system');
      await store.set('theme', 'system');
      expect(writeSettingRow).toHaveBeenCalledTimes(1);
    });

    it('concurrent normal load calls join one single-flight attempt', async () => {
      const pending = deferredReads();
      const store = freshStore();

      const first = store.load();
      const second = store.load();
      const third = store.load();

      expect(readSettingRow).toHaveBeenCalledTimes(USER_SETTING_KEYS.length);

      settleAll(pending, { theme: 'dark' });
      await Promise.all([first, second, third]);

      expect(store.ready).toBe(true);
      expect(store.values.theme).toBe('dark');
      expect(applyAllSettings).toHaveBeenCalledTimes(1);
    });
  });

  describe('retryLoad', () => {
    it('retryLoad supersedes a hung attempt; the late old result is ignored', async () => {
      const pending = deferredReads();
      const store = freshStore();

      const oldAttempt = store.load();
      expect(pending.size).toBe(USER_SETTING_KEYS.length);

      // A fresh adapter implementation serves the retry with stored rows only.
      mockStored({ theme: 'dark', accentColor: 'purple', zoomLevel: 1.3 });
      const retried = store.retryLoad();
      await retried;

      expect(store.ready).toBe(true);
      expect(store.loadFailed).toBe(false);
      expect(store.lastError).toBeNull();
      expect(store.values.theme).toBe('dark');
      expect(store.values.accentColor).toBe('purple');
      expect(store.values.zoomLevel).toBe(1.3);
      expect(applyAllSettings).toHaveBeenCalledTimes(1);

      settleAll(pending, { theme: 'light', accentColor: 'red', zoomLevel: 2 });
      await oldAttempt;

      expect(store.values.theme).toBe('dark');
      expect(store.values.accentColor).toBe('purple');
      expect(store.values.zoomLevel).toBe(1.3);
      expect(store.ready).toBe(true);
      expect(store.loadFailed).toBe(false);
      expect(store.lastError).toBeNull();
      expect(applyAllSettings).toHaveBeenCalledTimes(1);
      expect(writeSettingRow).not.toHaveBeenCalled();
    });

    it('ignores a late failure from a superseded attempt', async () => {
      const pending = deferredReads();
      const store = freshStore();

      const oldAttempt = store.load();
      mockStored({ theme: 'dark' });
      await store.retryLoad();
      expect(store.ready).toBe(true);
      expect(store.values.theme).toBe('dark');

      for (const [key, pendingRow] of pending) {
        if (key === 'theme') pendingRow.reject(new Error('late failure'));
        else pendingRow.resolve({ found: false, value: undefined });
      }
      await expect(oldAttempt).resolves.toBeUndefined();

      expect(store.ready).toBe(true);
      expect(store.loadFailed).toBe(false);
      expect(store.lastError).toBeNull();
      expect(store.values.theme).toBe('dark');
      expect(applyAllSettings).toHaveBeenCalledTimes(1);
    });
  });

  describe('reload', () => {
    it('clears loadFailed at the start of a fresh attempt and applies stored values', async () => {
      readSettingRow.mockRejectedValue(new Error('offline'));
      const store = freshStore();
      await store.load();
      expect(store.loadFailed).toBe(true);
      expect(store.ready).toBe(false);
      // The failed attempt left defaults applied in memory only.
      expect(applyAllSettings).toHaveBeenCalledTimes(1);
      expect(applyAllSettings.mock.calls[0][0]).toMatchObject({
        theme: 'system',
        zoomLevel: 1,
      });
      applyAllSettings.mockClear();

      const pending = deferredReads();
      const reloading = store.reload();
      expect(store.loadFailed).toBe(false);
      expect(pending.size).toBe(USER_SETTING_KEYS.length);

      settleAll(pending, { theme: 'dark', zoomLevel: 1.25 });
      await reloading;

      expect(store.ready).toBe(true);
      expect(store.loadFailed).toBe(false);
      expect(store.lastError).toBeNull();
      expect(store.values.theme).toBe('dark');
      expect(store.values.zoomLevel).toBe(1.25);
      expect(applyAllSettings).toHaveBeenCalledTimes(1);
      expect(applyAllSettings.mock.calls[0][0]).toMatchObject({
        theme: 'dark',
        zoomLevel: 1.25,
      });
      expect(writeSettingRow).not.toHaveBeenCalled();
    });

    it('replaces values and knownStored with the arriving workspace and applies all effects', async () => {
      mockStored({
        theme: 'dark',
        accentColor: 'blue',
        selectedFont: 'Inter',
      });
      const store = freshStore();
      await store.load();
      expect(store.values.accentColor).toBe('blue');
      expect(store.values.selectedFont).toBe('Inter');
      applyAllSettings.mockClear();

      const pending = deferredReads();
      const reloading = store.reload();
      settleAll(pending, { theme: 'light', zoomLevel: 1.25 });
      await reloading;

      const defaults = defaultSettings();
      expect(store.values.theme).toBe('light');
      expect(store.values.accentColor).toBe('amber');
      expect(store.values.selectedFont).toBe(defaults.selectedFont);
      expect(store.values.zoomLevel).toBe(1.25);
      expect(applyAllSettings).toHaveBeenCalledTimes(1);
      expect(applyAllSettings.mock.calls[0][0]).toMatchObject({
        theme: 'light',
        accentColor: 'amber',
        zoomLevel: 1.25,
      });
      expect(writeSettingRow).not.toHaveBeenCalled();

      // accentColor was known stored in the old workspace, but is missing in the new one.
      await store.set('accentColor', 'amber');
      expect(writeSettingRow).toHaveBeenCalledWith('colorScheme', 'amber');
      expect(writeSettingRow).toHaveBeenCalledTimes(1);
      expect(applySetting).toHaveBeenCalledWith('accentColor', 'amber');
    });
  });

  describe('set', () => {
    it('retries a superseded reload result when a write succeeds during the reload', async () => {
      mockStored({ theme: 'dark', accentColor: 'blue' });
      const store = freshStore();
      await store.load();

      const pending = deferredReads();
      const reloading = store.reload();
      await store.set('theme', 'system');
      expect(store.values.theme).toBe('system');
      expect(writeSettingRow).toHaveBeenCalledWith('theme', 'system');

      settleAll(pending, { theme: 'dark', accentColor: 'red' });
      await reloading;

      expect(store.values.theme).toBe('system');
      expect(store.values.accentColor).toBe('red');
      expect(writeSettingRow).toHaveBeenCalledTimes(1);
    });

    it('normalizes accepted values before persisting and applying them', async () => {
      mockStored({});
      const store = freshStore();

      await store.set(
        'theme',
        ' dark ' as unknown as SettingsValues['theme']
      );
      expect(writeSettingRow).toHaveBeenLastCalledWith('theme', 'dark');
      expect(store.values.theme).toBe('dark');
      expect(applySetting).toHaveBeenLastCalledWith('theme', 'dark');

      await store.set('selectedFont', '  Inter  ' as SettingsValues['selectedFont']);
      expect(writeSettingRow).toHaveBeenLastCalledWith('selectedFont', 'Inter');
      expect(store.values.selectedFont).toBe('Inter');

      await store.set(
        'beaverAccountServerUrl',
        ' https://sync.example.com/// ' as SettingsValues['beaverAccountServerUrl']
      );
      expect(writeSettingRow).toHaveBeenLastCalledWith(
        'beaverAccountServerUrl',
        'https://sync.example.com'
      );
      expect(store.values.beaverAccountServerUrl).toBe('https://sync.example.com');

      await store.set('zoomLevel', 1.25);
      expect(writeSettingRow).toHaveBeenLastCalledWith('zoomLevel', 1.25);
      expect(store.values.zoomLevel).toBe(1.25);
      expect(applyAllSettings).not.toHaveBeenCalled();
    });

    it('validates before native and rejects bad values without touching state or effects', async () => {
      mockStored({});
      const store = freshStore();
      const defaults = defaultSettings();

      const bad: Array<[UserSettingKey, unknown]> = [
        ['theme', 'neon'],
        ['accentColor', 'chartreuse'],
        ['zoomLevel', 9],
        ['zoomLevel', 0.4],
        ['zoomLevel', Number.NaN],
        ['selectedLanguage', '   '],
        ['menubarHidden', 'true'],
        ['toolbarConfig', 'not-an-array'],
        ['selectedDarkText', '#cccccc'],
        ['syncTransport', 'pigeon'],
      ];
      for (const [key, value] of bad) {
        await expect(
          store.set(key, value as never)
        ).rejects.toThrow(new RegExp(`Invalid value for setting: ${key}`));
      }
      await expect(
        store.set('accountPlanLimits' as never, {} as never)
      ).rejects.toThrow(/Not a user setting: accountPlanLimits/);
      await expect(
        store.set('bogus' as never, true as never)
      ).rejects.toThrow(/Not a user setting: bogus/);

      expect(writeSettingRow).not.toHaveBeenCalled();
      expect(applySetting).not.toHaveBeenCalled();
      expect(applyAllSettings).not.toHaveBeenCalled();
      expect(setMenuVisibility).not.toHaveBeenCalled();
      expect(setZoomLevel).not.toHaveBeenCalled();
      for (const key of USER_SETTING_KEYS) {
        expect(store.values[key]).toEqual(defaults[key]);
      }
      expect(store.ready).toBe(false);
      expect(store.lastError).toBeNull();
    });

    it('persistence rejection leaves state and effects untouched and rejects', async () => {
      mockStored({});
      const store = freshStore();
      await store.load();
      applyAllSettings.mockClear();

      writeSettingRow.mockRejectedValueOnce(new Error('disk full'));
      await expect(store.set('theme', 'dark')).rejects.toThrow('disk full');
      expect(store.values.theme).toBe('system');
      expect(applySetting).not.toHaveBeenCalled();
      expect(applyAllSettings).not.toHaveBeenCalled();
      expect(store.lastError).toBeNull();
      expect(store.loadFailed).toBe(false);

      writeSettingRow.mockRejectedValueOnce(new Error('disk full'));
      await expect(store.set('zoomLevel', 1.5)).rejects.toThrow('disk full');
      expect(store.values.zoomLevel).toBe(1);
      expect(setZoomLevel).not.toHaveBeenCalled();
      expect(applySetting).not.toHaveBeenCalled();

      // Neither failed write became known stored: retrying the default still persists.
      await store.set('theme', 'dark');
      expect(writeSettingRow).toHaveBeenCalledTimes(3);
      expect(store.values.theme).toBe('dark');
      expect(applySetting).toHaveBeenCalledTimes(1);
      expect(applySetting).toHaveBeenCalledWith('theme', 'dark');
    });

    it('effect rejection keeps the persisted state and records the warning', async () => {
      mockStored({});
      const store = freshStore();
      await store.load();
      applyAllSettings.mockClear();

      applySetting.mockRejectedValueOnce(new Error('effect exploded'));
      await expect(store.set('theme', 'dark')).resolves.toBeUndefined();

      expect(writeSettingRow).toHaveBeenCalledWith('theme', 'dark');
      expect(store.values.theme).toBe('dark');
      expect(store.lastError).toBe('effect exploded');
      expect(store.loadFailed).toBe(false);
      expect(applyAllSettings).not.toHaveBeenCalled();

      // The key stays known stored after the persisted write: same value is skipped.
      await store.set('theme', 'dark');
      expect(writeSettingRow).toHaveBeenCalledTimes(1);
      expect(applySetting).toHaveBeenCalledTimes(1);

      // A later clean successful set clears the warning.
      await store.set('accentColor', 'blue');
      expect(store.values.accentColor).toBe('blue');
      expect(store.lastError).toBeNull();
    });

    it('a native apply rejection after persistence keeps state, records a warning and still applies the effect', async () => {
      mockStored({});
      const store = freshStore();
      await store.load();
      applyAllSettings.mockClear();

      setZoomLevel.mockRejectedValueOnce(new Error('zoom native unavailable'));
      await expect(store.set('zoomLevel', 1.5)).resolves.toBeUndefined();

      expect(writeSettingRow).toHaveBeenCalledWith('zoomLevel', 1.5);
      expect(setZoomLevel).toHaveBeenCalledWith(1.5);
      expect(store.values.zoomLevel).toBe(1.5);
      expect(applySetting).toHaveBeenCalledWith('zoomLevel', 1.5);
      expect(store.lastError).toBe('zoom native unavailable');
      expect(store.loadFailed).toBe(false);

      await store.set('zoomLevel', 1.5);
      expect(writeSettingRow).toHaveBeenCalledTimes(1);
      expect(setZoomLevel).toHaveBeenCalledTimes(1);
    });

    it('a clean successful set clears an earlier warning', async () => {
      mockStored({});
      const store = freshStore();
      await store.load();

      applySetting.mockRejectedValueOnce(new Error('first warning'));
      await store.set('theme', 'dark');
      expect(store.lastError).toBe('first warning');

      await store.set('accentColor', 'blue');
      expect(store.values.accentColor).toBe('blue');
      expect(store.lastError).toBeNull();
    });

    it('write equal to a default persists when the key was missing or load failed; skips only when known stored', async () => {
      mockStored({});
      const store = freshStore();
      await store.load();
      expect(store.values.theme).toBe('system');

      await store.set('theme', 'system');
      expect(writeSettingRow).toHaveBeenCalledTimes(1);
      expect(writeSettingRow).toHaveBeenCalledWith('theme', 'system');
      expect(applySetting).toHaveBeenCalledTimes(1);
      expect(applySetting).toHaveBeenCalledWith('theme', 'system');
      expect(store.values.theme).toBe('system');

      await store.set('theme', 'system');
      expect(writeSettingRow).toHaveBeenCalledTimes(1);
      expect(applySetting).toHaveBeenCalledTimes(1);

      // A stored canonical default is known stored, so choosing it is a no-op.
      let next = freshStore();
      vi.clearAllMocks();
      mockStored({ theme: 'system' });
      await next.load();
      await next.set('theme', 'system');
      expect(writeSettingRow).not.toHaveBeenCalled();
      expect(applySetting).not.toHaveBeenCalled();

      // A different value persists, then repeating it is skipped.
      await next.set('theme', 'dark');
      expect(writeSettingRow).toHaveBeenCalledTimes(1);
      expect(applySetting).toHaveBeenCalledWith('theme', 'dark');
      await next.set('theme', 'dark');
      expect(writeSettingRow).toHaveBeenCalledTimes(1);
      expect(applySetting).toHaveBeenCalledTimes(1);

      // Normalized input equal to a known stored current value is skipped.
      next = freshStore();
      vi.clearAllMocks();
      mockStored({ selectedLanguage: 'en' });
      await next.load();
      await next.set('selectedLanguage', '  en  ');
      expect(writeSettingRow).not.toHaveBeenCalled();
      expect(applySetting).not.toHaveBeenCalled();

      // An invalid stored row falls back in memory but is not known stored.
      next = freshStore();
      vi.clearAllMocks();
      mockStored({ theme: 'neon' });
      await next.load();
      expect(next.values.theme).toBe('system');
      await next.set('theme', 'system');
      expect(writeSettingRow).toHaveBeenCalledTimes(1);
      expect(writeSettingRow).toHaveBeenCalledWith('theme', 'system');

      // A failed load is not known stored: choosing the default persists it.
      next = freshStore();
      vi.clearAllMocks();
      readSettingRow.mockRejectedValue(new Error('offline'));
      await next.load();
      expect(next.loadFailed).toBe(true);
      await next.set('reducedMotion', false);
      expect(writeSettingRow).toHaveBeenCalledTimes(1);
      expect(writeSettingRow).toHaveBeenCalledWith('reducedMotion', false);
      expect(applySetting).toHaveBeenCalledWith('reducedMotion', false);
    });

    it('serializes writes in call order, applies effects inside the queue and flush waits for all of them', async () => {
      mockStored({});
      const store = freshStore();
      await store.load();
      applyAllSettings.mockClear();

      const firstWrite = deferred<void>();
      const secondWrite = deferred<void>();
      const thirdWrite = deferred<void>();
      const firstEffect = deferred<void>();
      writeSettingRow
        .mockImplementationOnce(() => firstWrite.promise)
        .mockImplementationOnce(() => secondWrite.promise)
        .mockImplementationOnce(() => thirdWrite.promise);
      applySetting.mockImplementationOnce(() => firstEffect.promise);

      let flushed = false;
      const first = store.set('theme', 'dark');
      const second = store.set('accentColor', 'blue');
      const third = store.set('zoomLevel', 1.5);
      const flushing = store.flush().then(() => {
        flushed = true;
      });

      await tick();
      expect(writeSettingRow).toHaveBeenCalledTimes(1);
      expect(writeSettingRow).toHaveBeenNthCalledWith(1, 'theme', 'dark');
      expect(applySetting).not.toHaveBeenCalled();
      expect(store.values.theme).toBe('system');
      expect(store.values.accentColor).toBe('amber');
      expect(store.values.zoomLevel).toBe(1);
      expect(flushed).toBe(false);

      firstWrite.resolve();
      await tick();
      // Persistence succeeded, but the queue waits for the effect before the next write.
      expect(store.values.theme).toBe('dark');
      expect(applySetting).toHaveBeenCalledTimes(1);
      expect(applySetting).toHaveBeenNthCalledWith(1, 'theme', 'dark');
      expect(writeSettingRow).toHaveBeenCalledTimes(1);
      expect(setZoomLevel).not.toHaveBeenCalled();
      expect(flushed).toBe(false);

      firstEffect.resolve();
      await tick();
      expect(writeSettingRow).toHaveBeenCalledTimes(2);
      expect(writeSettingRow).toHaveBeenNthCalledWith(2, 'colorScheme', 'blue');
      expect(applySetting).toHaveBeenCalledTimes(1);
      expect(store.values.accentColor).toBe('amber');

      secondWrite.resolve();
      await tick();
      expect(store.values.accentColor).toBe('blue');
      expect(applySetting).toHaveBeenCalledTimes(2);
      expect(applySetting).toHaveBeenNthCalledWith(2, 'accentColor', 'blue');
      expect(writeSettingRow).toHaveBeenCalledTimes(3);
      expect(writeSettingRow).toHaveBeenNthCalledWith(3, 'zoomLevel', 1.5);
      expect(store.values.zoomLevel).toBe(1);
      expect(setZoomLevel).not.toHaveBeenCalled();

      thirdWrite.resolve();
      await Promise.all([first, second, third]);
      await flushing;

      expect(flushed).toBe(true);
      expect(store.values.theme).toBe('dark');
      expect(store.values.accentColor).toBe('blue');
      expect(store.values.zoomLevel).toBe(1.5);
      expect(setZoomLevel).toHaveBeenCalledTimes(1);
      expect(setZoomLevel).toHaveBeenCalledWith(1.5);
      expect(applySetting.mock.calls).toEqual([
        ['theme', 'dark'],
        ['accentColor', 'blue'],
        ['zoomLevel', 1.5],
      ]);
      expect(
        writeSettingRow.mock.invocationCallOrder[0] <
          applySetting.mock.invocationCallOrder[0]
      ).toBe(true);
      expect(
        applySetting.mock.invocationCallOrder[0] <
          writeSettingRow.mock.invocationCallOrder[1]
      ).toBe(true);
      expect(
        writeSettingRow.mock.invocationCallOrder[2] <
          setZoomLevel.mock.invocationCallOrder[0]
      ).toBe(true);
    });

    it('recovers the queue after a persistence rejection and flush still resolves', async () => {
      mockStored({});
      const store = freshStore();
      await store.load();
      applyAllSettings.mockClear();

      writeSettingRow.mockRejectedValueOnce(new Error('disk full'));
      const failed = store.set('theme', 'dark');
      const next = store.set('accentColor', 'blue');

      await expect(failed).rejects.toThrow('disk full');
      await expect(next).resolves.toBeUndefined();
      await expect(store.flush()).resolves.toBeUndefined();

      expect(writeSettingRow.mock.calls).toEqual([
        ['theme', 'dark'],
        ['colorScheme', 'blue'],
      ]);
      expect(store.values.theme).toBe('system');
      expect(store.values.accentColor).toBe('blue');
      expect(applySetting).toHaveBeenCalledTimes(1);
      expect(applySetting).toHaveBeenCalledWith('accentColor', 'blue');
      expect(store.lastError).toBeNull();
    });
  });

  describe('workspace change gate', () => {
    it('beginWorkspaceChange sets the gate synchronously, flushes pending work and rejects new sets', async () => {
      mockStored({ theme: 'dark' });
      const store = freshStore();
      await store.load();
      applyAllSettings.mockClear();
      writeSettingRow.mockClear();

      const write = deferred<void>();
      const effect = deferred<void>();
      writeSettingRow.mockImplementationOnce(() => write.promise);
      applySetting.mockImplementationOnce(() => effect.promise);
      const pendingSet = store.set('accentColor', 'blue');
      await tick();
      expect(writeSettingRow).toHaveBeenCalledTimes(1);

      let begun = false;
      const beginning = store.beginWorkspaceChange().then(() => {
        begun = true;
      });

      await expect(store.set('theme', 'light')).rejects.toThrow(/workspace/i);
      await expect(store.set('zoomLevel', 2)).rejects.toThrow(/workspace/i);
      expect(writeSettingRow).toHaveBeenCalledTimes(1);
      expect(store.values.theme).toBe('dark');
      expect(store.values.zoomLevel).toBe(1);
      expect(begun).toBe(false);

      write.resolve();
      await tick();
      expect(begun).toBe(false);
      expect(store.values.accentColor).toBe('blue');

      effect.resolve();
      await beginning;
      await pendingSet;
      expect(begun).toBe(true);
      expect(applySetting).toHaveBeenCalledTimes(1);
      expect(applySetting).toHaveBeenCalledWith('accentColor', 'blue');
      expect(writeSettingRow).toHaveBeenCalledWith('colorScheme', 'blue');
    });

    it('endWorkspaceChange reloads the arriving workspace before reopening writes', async () => {
      mockStored({ theme: 'dark', accentColor: 'blue' });
      const store = freshStore();
      await store.load();
      applyAllSettings.mockClear();

      await store.beginWorkspaceChange();
      await expect(store.set('theme', 'light')).rejects.toThrow(/workspace/i);
      expect(writeSettingRow).not.toHaveBeenCalled();

      const pending = deferredReads();
      let ended = false;
      const ending = store.endWorkspaceChange().then(() => {
        ended = true;
      });

      expect(pending.size).toBe(USER_SETTING_KEYS.length);
      expect(store.loadFailed).toBe(false);
      // Still gated while the reload reads are in flight.
      await expect(store.set('theme', 'light')).rejects.toThrow(/workspace/i);
      expect(writeSettingRow).not.toHaveBeenCalled();
      expect(ended).toBe(false);

      settleAll(pending, {
        theme: 'light',
        accentColor: 'red',
        zoomLevel: 1.5,
      });
      await ending;

      expect(ended).toBe(true);
      expect(store.values.theme).toBe('light');
      expect(store.values.accentColor).toBe('red');
      expect(store.values.zoomLevel).toBe(1.5);
      expect(applyAllSettings).toHaveBeenCalledTimes(1);
      expect(applyAllSettings.mock.calls[0][0]).toMatchObject({
        theme: 'light',
        accentColor: 'red',
        zoomLevel: 1.5,
      });
      expect(writeSettingRow).not.toHaveBeenCalled();

      // Writes are accepted again and go to the arriving workspace.
      await store.set('theme', 'dark');
      expect(writeSettingRow).toHaveBeenCalledTimes(1);
      expect(writeSettingRow).toHaveBeenCalledWith('theme', 'dark');
      expect(store.values.theme).toBe('dark');
      expect(applySetting).toHaveBeenLastCalledWith('theme', 'dark');
    });

    it('endWorkspaceChange still clears the gate when reload reads fail, leaving defaults applied', async () => {
      mockStored({ theme: 'dark' });
      const store = freshStore();
      await store.load();
      await store.beginWorkspaceChange();

      readSettingRow.mockRejectedValue(new Error('read failed'));
      await expect(store.endWorkspaceChange()).resolves.toBeUndefined();

      expect(store.loadFailed).toBe(true);
      expect(store.lastError).toBe('read failed');
      expect(store.values.theme).toBe('system');
      expect(store.values.accentColor).toBe('amber');
      expect(applyAllSettings).toHaveBeenLastCalledWith(
        expect.objectContaining({ theme: 'system', accentColor: 'amber' })
      );
      expect(writeSettingRow).not.toHaveBeenCalled();

      await store.set('theme', 'light');
      expect(writeSettingRow).toHaveBeenCalledWith('theme', 'light');
      expect(writeSettingRow).toHaveBeenCalledTimes(1);
      expect(store.values.theme).toBe('light');

      // A displayed default is not assumed stored either.
      await store.set('accentColor', 'amber');
      expect(writeSettingRow).toHaveBeenCalledTimes(2);
      expect(writeSettingRow).toHaveBeenLastCalledWith('colorScheme', 'amber');
    });
  });

  describe('native desktop effects', () => {
    it('calls existing menu visibility and zoom commands only after persistence on desktop', async () => {
      backend.isPhoneRuntime.mockReturnValue(false);
      mockStored({});
      const store = freshStore();
      await store.load();
      applyAllSettings.mockClear();
      expect(setMenuVisibility).not.toHaveBeenCalled();
      expect(setZoomLevel).not.toHaveBeenCalled();

      const menuWrite = deferred<void>();
      writeSettingRow.mockImplementationOnce(() => menuWrite.promise);
      const menuSet = store.set('menubarHidden', true);
      await tick();
      expect(writeSettingRow).toHaveBeenCalledWith('visibilityMenubar', true);
      expect(setMenuVisibility).not.toHaveBeenCalled();
      expect(store.values.menubarHidden).toBe(false);

      menuWrite.resolve();
      await menuSet;
      expect(setMenuVisibility).toHaveBeenCalledTimes(1);
      expect(setMenuVisibility).toHaveBeenCalledWith(false);
      expect(setZoomLevel).not.toHaveBeenCalled();
      expect(store.values.menubarHidden).toBe(true);
      expect(
        writeSettingRow.mock.invocationCallOrder[0] <
          setMenuVisibility.mock.invocationCallOrder[0]
      ).toBe(true);
      expect(applySetting).toHaveBeenLastCalledWith('menubarHidden', true);

      await store.set('menubarHidden', false);
      expect(writeSettingRow).toHaveBeenLastCalledWith('visibilityMenubar', false);
      expect(setMenuVisibility).toHaveBeenCalledTimes(2);
      expect(setMenuVisibility).toHaveBeenLastCalledWith(true);
      expect(applySetting).toHaveBeenLastCalledWith('menubarHidden', false);

      const zoomWrite = deferred<void>();
      writeSettingRow.mockImplementationOnce(() => zoomWrite.promise);
      const zoomSet = store.set('zoomLevel', 1.5);
      await tick();
      expect(writeSettingRow).toHaveBeenLastCalledWith('zoomLevel', 1.5);
      expect(setZoomLevel).not.toHaveBeenCalled();
      expect(store.values.zoomLevel).toBe(1);

      zoomWrite.resolve();
      await zoomSet;
      expect(setZoomLevel).toHaveBeenCalledTimes(1);
      expect(setZoomLevel).toHaveBeenCalledWith(1.5);
      expect(store.values.zoomLevel).toBe(1.5);
      expect(applySetting).toHaveBeenLastCalledWith('zoomLevel', 1.5);
      expect(
        writeSettingRow.mock.invocationCallOrder[2] <
          setZoomLevel.mock.invocationCallOrder[0]
      ).toBe(true);
      expect(store.lastError).toBeNull();
    });

    it('phones do not call native zoom or menu commands', async () => {
      backend.isPhoneRuntime.mockReturnValue(true);
      mockStored({});
      const store = freshStore();
      await store.load();
      applyAllSettings.mockClear();

      await store.set('zoomLevel', 1.25);
      expect(writeSettingRow).toHaveBeenCalledWith('zoomLevel', 1.25);
      expect(store.values.zoomLevel).toBe(1.25);
      expect(applySetting).toHaveBeenCalledWith('zoomLevel', 1.25);
      expect(setZoomLevel).not.toHaveBeenCalled();

      await store.set('menubarHidden', true);
      expect(writeSettingRow).toHaveBeenCalledWith('visibilityMenubar', true);
      expect(store.values.menubarHidden).toBe(true);
      expect(applySetting).toHaveBeenCalledWith('menubarHidden', true);
      expect(setMenuVisibility).not.toHaveBeenCalled();
      expect(setZoomLevel).not.toHaveBeenCalled();
      expect(store.lastError).toBeNull();
    });
  });
});
