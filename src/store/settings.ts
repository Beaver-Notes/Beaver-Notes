import { defineStore } from 'pinia';
import { computed, reactive, ref } from 'vue';
import { backend } from '@/lib/tauri-bridge';
import { errorMessage } from '@/lib/tauri/errors';
import { setMenuVisibility, setZoomLevel } from '@/lib/native/app';
import { applyAllSettings, applySetting } from '@/lib/settings-effects';
import {
  SETTINGS_SCHEMA,
  USER_SETTING_KEYS,
  parseSetting,
  validateSetting,
} from '@/lib/settings-schema';
import type { SettingsValues, UserSettingKey } from '@/lib/settings-schema';
import { readSettingRow, writeSettingRow } from '@/lib/settings-storage';

type SettingRow = Awaited<ReturnType<typeof readSettingRow>>;

// The store holds user settings only; internal rows stay out of Pinia state.
function userDefaults(): SettingsValues {
  const defaults: Partial<Record<UserSettingKey, unknown>> = {};
  for (const key of USER_SETTING_KEYS) {
    defaults[key] = SETTINGS_SCHEMA[key].defaultValue;
  }
  return defaults as SettingsValues;
}

const BOOLEAN_KEYS = new Set<UserSettingKey>(
  USER_SETTING_KEYS.filter(
    (key) => typeof SETTINGS_SCHEMA[key].defaultValue === 'boolean'
  )
);

// Strict validators are for writes; stored rows may still be in a legacy shape
// the schema parser understands (boolean strings, numeric zoom, 'light' accent,
// stringified toolbar arrays). Anything else is an invalid row.
function isValidStoredValue(key: UserSettingKey, raw: unknown): boolean {
  if (validateSetting(key, raw)) return true;
  switch (key) {
    case 'accentColor':
      return typeof raw === 'string' && raw.trim() === 'light';
    case 'zoomLevel': {
      if (typeof raw === 'number') return Number.isFinite(raw);
      if (typeof raw !== 'string') return false;
      const trimmed = raw.trim();
      return trimmed !== '' && Number.isFinite(Number(trimmed));
    }
    case 'toolbarConfig': {
      if (typeof raw !== 'string') return false;
      const parsed = parseSetting('toolbarConfig', raw);
      return parsed !== null && validateSetting('toolbarConfig', parsed);
    }
    default:
      return (
        BOOLEAN_KEYS.has(key) &&
        typeof raw === 'string' &&
        (raw.trim() === 'true' || raw.trim() === 'false')
      );
  }
}

export const useSettingsStore = defineStore('settings', () => {
  const values = reactive<SettingsValues>(userDefaults());
  const ready = ref(false);
  const loadFailed = ref(false);
  const loadError = ref<string | null>(null);
  const saveError = ref<string | null>(null);
  const lastError = computed(() => loadError.value ?? saveError.value);

  const knownStored = new Set<UserSettingKey>();
  let queueTail: Promise<void> = Promise.resolve();
  let workspaceChangeActive = false;

  let attemptCounter = 0;
  let activeAttemptId = 0;
  let loading: Promise<void> | null = null;

  // Write generation per key: a load may only accept keys not written since it started.
  let writeCounter = 0;
  const lastWriteByKey = new Map<UserSettingKey, number>();

  // Every persistence write and every full effect apply runs on one queue, so a
  // slow async effect (language/dayjs) can never finish after a newer one.
  function enqueue<T>(task: () => T | Promise<T>): Promise<T> {
    const run = queueTail.then(task, task);
    queueTail = run.then(
      () => undefined,
      () => undefined
    );
    return run;
  }

  // Failed authoritative reads leave defaults in memory and never write them.
  // A user write that succeeded since the failed attempt started is real and
  // stays the value for its own key; every other key loses its old assumption.
  function resetAfterFailedLoad(startWriteCounter: number): void {
    const defaults = userDefaults();
    const nextKnown = new Set<UserSettingKey>();
    for (const key of USER_SETTING_KEYS) {
      if (
        (lastWriteByKey.get(key) ?? 0) > startWriteCounter &&
        knownStored.has(key)
      ) {
        nextKnown.add(key);
        continue;
      }
      (values as Record<UserSettingKey, unknown>)[key] = defaults[key];
    }
    knownStored.clear();
    for (const key of nextKnown) knownStored.add(key);
  }

  function startAttempt(clearLoadFailed: boolean): Promise<void> {
    const id = ++attemptCounter;
    activeAttemptId = id;
    if (clearLoadFailed) loadFailed.value = false;
    const startWriteCounter = writeCounter;
    const warn = typeof console !== 'undefined' ? console.warn : null;

    const run = (async () => {
      let rows: Array<{ key: UserSettingKey; row: SettingRow }>;
      try {
        rows = await Promise.all(
          USER_SETTING_KEYS.map(async (key) => ({
            key,
            row: await readSettingRow(SETTINGS_SCHEMA[key].storageKey),
          }))
        );
      } catch (err) {
        if (id !== activeAttemptId) return;
        const message = errorMessage(err);
        resetAfterFailedLoad(startWriteCounter);
        loadFailed.value = true;
        loadError.value = message;
        warn?.('[settings] load failed:', message);
        try {
          // Defaults must also replace the leaving workspace's applied effects.
          await enqueue(() => applyAllSettings(values));
        } catch (effectErr) {
          warn?.('[settings] default apply failed:', errorMessage(effectErr));
        }
        return;
      }
      if (id !== activeAttemptId) return;

      const nextKnown = new Set<UserSettingKey>();
      for (const { key, row } of rows) {
        if ((lastWriteByKey.get(key) ?? 0) > startWriteCounter) {
          if (knownStored.has(key)) nextKnown.add(key);
          continue;
        }
        (values as Record<UserSettingKey, unknown>)[key] = parseSetting(
          key,
          row.value
        );
        if (row.found && isValidStoredValue(key, row.value)) {
          nextKnown.add(key);
        }
      }
      knownStored.clear();
      for (const key of nextKnown) knownStored.add(key);

      ready.value = true;
      loadFailed.value = false;
      loadError.value = null;
      let warning: string | null = null;
      try {
        await enqueue(() => applyAllSettings(values));
      } catch (err) {
        warning = errorMessage(err);
      }
      if (id !== activeAttemptId) return;
      saveError.value = warning;
    })();

    loading = run;
    const clearLoading = () => {
      if (loading === run) loading = null;
    };
    void run.then(clearLoading, clearLoading);
    return run;
  }

  function load(): Promise<void> {
    if (loading) return loading;
    return startAttempt(false);
  }

  function retryLoad(): Promise<void> {
    return startAttempt(false);
  }

  function reload(): Promise<void> {
    return startAttempt(true);
  }

  async function set<K extends UserSettingKey>(
    key: K,
    value: SettingsValues[K]
  ): Promise<void> {
    if (workspaceChangeActive) {
      throw new Error('Cannot change settings while the workspace is changing');
    }
    if (!USER_SETTING_KEYS.includes(key)) {
      throw new Error(`Not a user setting: ${String(key)}`);
    }
    if (!validateSetting(key, value)) {
      throw new Error(`Invalid value for setting: ${String(key)}`);
    }
    const candidate = parseSetting(key, value);
    if (knownStored.has(key) && Object.is(values[key], candidate)) return;

    const task = async () => {
      await writeSettingRow(SETTINGS_SCHEMA[key].storageKey, candidate);
      writeCounter += 1;
      lastWriteByKey.set(key, writeCounter);
      values[key] = candidate;
      knownStored.add(key);

      let warning: string | null = null;
      if (!backend.isPhoneRuntime()) {
        if (key === 'menubarHidden') {
          try {
            await setMenuVisibility(!candidate);
          } catch (err) {
            warning = errorMessage(err);
          }
        } else if (key === 'zoomLevel') {
          try {
            await setZoomLevel(candidate);
          } catch (err) {
            warning = errorMessage(err);
          }
        }
      }
      try {
        await applySetting(key, candidate);
      } catch (err) {
        warning = errorMessage(err);
      }
      saveError.value = warning;
    };

    return enqueue(task);
  }

  function flush(): Promise<void> {
    return queueTail;
  }

  // Re-applies every effect from current values on the same queue as writes.
  function applyAll(): Promise<void> {
    return enqueue(() => applyAllSettings(values));
  }

  async function beginWorkspaceChange(): Promise<void> {
    workspaceChangeActive = true;
    await flush();
  }

  async function endWorkspaceChange(): Promise<void> {
    try {
      await reload();
    } finally {
      workspaceChangeActive = false;
    }
  }

  return {
    values,
    ready,
    loadFailed,
    loadError,
    saveError,
    lastError,
    load,
    retryLoad,
    set,
    flush,
    applyAll,
    reload,
    beginWorkspaceChange,
    endWorkspaceChange,
  };
});
