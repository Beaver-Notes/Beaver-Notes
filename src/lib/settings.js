import { useStorage } from './storage';
import { IS_TEST_BUILD, LOCAL_SYNC_API_URL } from './server-url';

const settingsStorage = useStorage('settings');

// Direct member read: Vite replaces `import.meta.env.VITE_*` at build time,
// but not an optional-chained read, which kept the vendor URL in every build.
// A dev or duo build defaults to the local test API, not the vendor one: built
// by hand (no `.env.development`), the store otherwise pointed every request
// at production and the client's own guard refused them.
export const DEFAULT_SERVER_URL =
  (typeof import.meta !== 'undefined' &&
    import.meta.env.VITE_BEAVER_SYNC_API_URL) ||
  (IS_TEST_BUILD ? LOCAL_SYNC_API_URL : 'https://api.beavernotes.com');

export const DEFAULT_UI_FONT_STACK =
  "system-ui, -apple-system, BlinkMacSystemFont, 'Segoe UI', Inter, sans-serif";

const settingDefs = {
  theme: { legacyKey: 'theme', defaultValue: 'system', parse: String },
  selectedLanguage: {
    legacyKey: 'selectedLanguage',
    defaultValue: 'en',
    parse: String,
  },
  directionPreference: {
    legacyKey: 'directionPreference',
    defaultValue: 'ltr',
    parse: String,
  },
  colorScheme: {
    legacyKey: 'color-scheme',
    defaultValue: 'amber',
    parse: String,
  },
  zoomLevel: { legacyKey: 'zoomLevel', defaultValue: '1.0', parse: String },
  selectedFont: {
    legacyKey: 'selected-font',
    defaultValue: DEFAULT_UI_FONT_STACK,
    parse: String,
  },
  selectedCodeFont: {
    legacyKey: 'selected-font-code',
    defaultValue: 'JetBrains Mono',
    parse: String,
  },
  selectedDarkText: {
    legacyKey: 'selected-dark-text',
    defaultValue: 'white',
    parse: String,
  },
  visibilityMenubar: {
    legacyKey: 'visibility-menubar',
    defaultValue: false,
    parse: (value) => value === true || value === 'true',
  },

  spellcheckEnabled: {
    legacyKey: 'spellcheckEnabled',
    defaultValue: true,
    parse: (value) => value === true || value === 'true',
  },
  reducedMotion: {
    legacyKey: 'reducedMotion',
    defaultValue: false,
    parse: (value) => value === true || value === 'true',
  },
  highContrast: {
    legacyKey: 'highContrast',
    defaultValue: false,
    parse: (value) => value === true || value === 'true',
  },
  advancedSettings: {
    legacyKey: 'advanced-settings',
    defaultValue: false,
    parse: (value) => value === true || value === 'true',
  },
  todayDateFormat: {
    legacyKey: 'todayDateFormat',
    defaultValue: 'DD-MM-YYYY',
    parse: String,
  },
  timeFormat: {
    legacyKey: 'timeFormat',
    defaultValue: 'HH:mm',
    parse: String,
  },
  collapsibleHeading: {
    legacyKey: 'collapsibleHeading',
    defaultValue: true,
    parse: (value) => value === true || value === 'true',
  },
  openLastEdited: {
    legacyKey: 'openLastEdited',
    defaultValue: true,
    parse: (value) => value === true || value === 'true',
  },
  openAfterCreation: {
    legacyKey: 'openAfterCreation',
    defaultValue: true,
    parse: (value) => value === true || value === 'true',
  },
  soundsEnabled: {
    legacyKey: 'soundsEnabled',
    defaultValue: true,
    parse: (value) => value === true || value === 'true',
  },
  spotlightEnabled: {
    legacyKey: 'spotlightEnabled',
    defaultValue: false,
    parse: (value) => value === true || value === 'true',
  },
  // First-line titles: the first line of the note body IS the title.
  // Off by default; the separate title <h1> stays the source of truth when off.
  firstLineTitle: {
    legacyKey: 'firstLineTitle',
    defaultValue: false,
    parse: (value) => value === true || value === 'true',
  },
  toolbarConfig: {
    legacyKey: 'toolbarConfig',
    defaultValue: null,
    parse: (value) => {
      if (value == null || value === '') return null;
      if (Array.isArray(value)) return value;
      try {
        const parsed = JSON.parse(value);
        return Array.isArray(parsed) ? parsed : null;
      } catch {
        return null;
      }
    },
  },
  onboardingCompleted: {
    legacyKey: 'onboardingCompleted',
    defaultValue: false,
    parse: (value) => value === true || value === 'true',
  },
  beaverAccountServerUrl: {
    legacyKey: 'beaverAccountServerUrl',
    defaultValue: DEFAULT_SERVER_URL,
    parse: String,
  },
  syncTransport: {
    legacyKey: 'syncTransport',
    defaultValue: 'folder',
    parse: String,
  },
  collaborationEnabled: {
    legacyKey: 'collaborationEnabled',
    defaultValue: true,
    parse: (value) => value === true || value === 'true',
  },
  // Last known good GET /plans payload, so the plan UI still shows real limits
  // while the account server is unreachable. Written, never authoritative:
  // a live fetch always overwrites it.
  accountPlanLimits: {
    legacyKey: 'accountPlanLimits',
    defaultValue: null,
    parse: (value) => {
      try {
        const parsed = JSON.parse(value);
        return parsed && typeof parsed === 'object' ? parsed : null;
      } catch {
        return null;
      }
    },
  },
  syncPath: {
    legacyKey: 'default-path',
    defaultValue: '',
    parse: String,
  },
  vaultJoinDeclinedPath: {
    legacyKey: 'vaultJoinDeclinedPath',
    defaultValue: '',
    parse: String,
  },
  // One-time repairs. They belong in this table like every other setting so a
  // read goes through the mirror fallback and a write is validated: written raw
  // through `useStorage`, a marker that a corrupt store lost read back as
  // "not done" and the repair repeated on every launch (C-83).
  // The key is the marker's own name: the older builds wrote it raw under that
  // string, and `setSetting` stores the key itself, so a camelCase alias would
  // miss the value already on disk.
  stranded_repair_done: {
    legacyKey: 'stranded_repair_done',
    defaultValue: false,
    parse: (value) => value === true || value === 'true',
  },
  legacy_timestamps_repair_done: {
    legacyKey: 'legacy_timestamps_repair_done',
    defaultValue: false,
    parse: (value) => value === true || value === 'true',
  },
  preview_backfill_done: {
    legacyKey: 'preview_backfill_done',
    defaultValue: false,
    parse: (value) => value === true || value === 'true',
  },
};

// Per-instance namespace for the localStorage settings mirror. Both the real app
// and any second instance share one WKWebView localStorage DB (same bundle id),
// so the mirror must be scoped to this instance's data dir; the per-instance kv
// stays the source of truth.
let mirrorNamespace = '';

// Last authoritative value mirrored for each key. The namespace only becomes
// known once the `app:directory` IPC answers — after mount — so every read and
// write before that lands in the placeholder namespace. Those values are
// re-mirrored the moment the real namespace arrives, or the mirror would stay
// empty for the rest of the session and each restart would fall back to the
// defaults.
const mirroredValues = new Map();

export function setSettingsMirrorNamespace(namespace) {
  const next = namespace ? `${namespace}::` : '';
  if (next === mirrorNamespace) return;
  mirrorNamespace = next;
  for (const [key, value] of mirroredValues) writeMirror(key, value);
}

function getSettingDef(key) {
  const def = settingDefs[key];
  if (!def) {
    throw new Error(`Unknown setting key: ${key}`);
  }
  return def;
}

function mirrorKey(legacyKey) {
  return `${mirrorNamespace}${legacyKey}`;
}

// Shared so path.js mirrors its legacy `default-path` under the same
// per-instance namespace instead of leaking one folder to every instance.
export function settingsMirrorKey(legacyKey) {
  return mirrorKey(legacyKey);
}

function writeMirror(key, value) {
  const { legacyKey } = getSettingDef(key);
  if (value == null) {
    localStorage.removeItem(mirrorKey(legacyKey));
    return;
  }

  if (typeof value === 'object') {
    localStorage.setItem(mirrorKey(legacyKey), JSON.stringify(value));
    return;
  }

  localStorage.setItem(mirrorKey(legacyKey), String(value));
}

function mirrorToLocalStorage(key, value) {
  mirroredValues.set(key, value);
  writeMirror(key, value);
}

export function getSettingSync(key) {
  const { legacyKey, defaultValue, parse } = getSettingDef(key);
  const raw = localStorage.getItem(mirrorKey(legacyKey));
  return raw == null ? defaultValue : parse(raw);
}

function hasMirroredValue(key) {
  const { legacyKey } = getSettingDef(key);
  return localStorage.getItem(mirrorKey(legacyKey)) != null;
}

// A corrupt settings store must not take the user's preferences with it. The
// native side keeps the broken file byte-for-byte beside a fresh store and
// writes this marker into it; the first hydration restores the mirrored values
// into the new store, then removes the marker (C-65). The mirror is also the
// fallback while a store cannot be read for any other reason: it holds the last
// value this install wrote, so reads answer from it and writes apply now and
// survive the next launch.
export const SETTINGS_RECOVERY_MARKER = '__beaver_settings_recovered__';
let storeFailureReported = false;

function reportStoreFailure(err) {
  if (storeFailureReported) return;
  storeFailureReported = true;
  const message = err?.message || err;
  console.warn('[settings] store unavailable, using the mirrored values:', message);
}

// The mirror is namespaced by data dir and that namespace is applied in the
// background at boot (`index.js`), so a fallback read can land before it is set.
// It scans for the key instead of resolving the namespace: the data dir itself
// is answered by the backend through this same store, and waiting for it here
// would make the fallback depend on the call that just failed. One webview has
// one data dir, so the suffixed key it finds belongs to this instance.
function readMirroredSettingEntry(key) {
  const { legacyKey, parse } = getSettingDef(key);
  const direct = localStorage.getItem(mirrorKey(legacyKey));
  if (direct != null) return parse(direct);
  const suffix = `::${legacyKey}`;
  for (let i = 0; i < localStorage.length; i++) {
    const stored = localStorage.key(i);
    if (!stored || !stored.endsWith(suffix)) continue;
    const raw = localStorage.getItem(stored);
    if (raw != null) return parse(raw);
  }
  return undefined;
}

function readMirroredSetting(key) {
  const { defaultValue } = getSettingDef(key);
  const value = readMirroredSettingEntry(key);
  return value === undefined ? defaultValue : value;
}

export async function getSetting(key) {
  const { defaultValue } = getSettingDef(key);

  // Fast path: the value is mirrored to localStorage on every read/write, so a
  // mirrored value can be returned without an IPC round-trip.
  if (hasMirroredValue(key)) {
    return getSettingSync(key);
  }

  let value;
  try {
    value = await settingsStorage.get(key, null);
  } catch (err) {
    reportStoreFailure(err);
    return readMirroredSetting(key);
  }
  if (value == null) {
    try {
      await settingsStorage.set(key, defaultValue);
    } catch (err) {
      reportStoreFailure(err);
    }
    mirrorToLocalStorage(key, defaultValue);
    return defaultValue;
  }
  mirrorToLocalStorage(key, value);
  return value;
}

// A settings write resolves its store when the native command runs, not when the
// call is made: a write started just before a workspace switch therefore lands
// in the *newly* active workspace's settings. Track every write in flight so a
// switch can wait for them first (C-84).
const pendingStoreWrites = new Set();

/// Resolve once every settings write started before this call has settled.
/// A caller about to change workspace awaits this, so a pending write cannot
/// land in the arriving workspace's store.
export async function flushSettingsWrites() {
  if (pendingStoreWrites.size === 0) return;
  // A copy: each write removes itself from the set as it settles.
  await Promise.allSettled(Array.from(pendingStoreWrites));
}

export async function setSetting(key, value) {
  mirrorToLocalStorage(key, value);
  const write = (async () => {
    try {
      await settingsStorage.set(key, value);
    } catch (err) {
      // The mirror already holds the new value, so the change applies now and
      // survives the next launch through the hydration fallback. Rejecting would
      // only make every caller log a write the user cannot do anything about.
      reportStoreFailure(err);
    }
  })();
  pendingStoreWrites.add(write);
  try {
    await write;
  } finally {
    pendingStoreWrites.delete(write);
  }
  return value;
}

// Read straight from the settings store and never from the mirror. Hydration is
// the one reader that has to be authoritative: the mirror can hold a stale
// pre-namespace value (or the default written before the namespace resolved),
// and hydrating that back would persist the wrong preference over the real one.
async function readSettingFromStore(key) {
  const { defaultValue } = getSettingDef(key);
  try {
    const value = await settingsStorage.get(key, null);
    return value == null ? defaultValue : value;
  } catch (err) {
    // No store to be authoritative about: the mirror is the only value left,
    // and a corrupt store must not boot the app on defaults (C-65).
    reportStoreFailure(err);
    return readMirroredSetting(key);
  }
}

// After the native guard replaces a corrupt store, the fresh one is empty and
// the mirror is the only copy of the user's preferences. Write those back
// before anything reads defaults over them. Returns the restored entries, or
// null when this was not a recovery boot (the normal path).
async function restoreMirrorAfterRecovery(keys) {
  let backupPath;
  try {
    backupPath = await settingsStorage.get(SETTINGS_RECOVERY_MARKER, null);
  } catch (err) {
    reportStoreFailure(err);
    return null;
  }
  if (!backupPath) return null;

  const entries = [];
  for (const key of keys) {
    const def = getSettingDef(key);
    const mirrored = readMirroredSettingEntry(key);
    const value = mirrored === undefined ? def.defaultValue : mirrored;
    mirrorToLocalStorage(key, value);
    try {
      // Persist into the fresh store so the next launch reads it as usual.
      await settingsStorage.set(key, value);
    } catch (err) {
      reportStoreFailure(err);
    }
    entries.push([key, value]);
  }
  const allKeys = Object.keys(settingDefs);
  if (keys.length >= allKeys.length) {
    try {
      await settingsStorage.delete(SETTINGS_RECOVERY_MARKER);
    } catch (err) {
      reportStoreFailure(err);
    }
  }
  console.warn(
    '[settings] recovered a corrupt settings store from the mirrored values; the old file was kept at:',
    backupPath,
  );
  return Object.fromEntries(entries);
}

/**
 * Whether this install already completed onboarding. The flag lives in the
 * settings store, which can be corrupt (C-65) or lose the value across a
 * namespace change (C-49). A configured vault is proof enough: only the wizard
 * creates one, so an install that has it must not be sent to onboarding over
 * its own notes. Callers that gate a boot decision use this instead of the
 * raw flag.
 */
export async function hasCompletedOnboarding() {
  try {
    if (await getSetting('onboardingCompleted')) return true;
  } catch (err) {
    reportStoreFailure(err);
  }
  try {
    const { encryptionIsConfigured } = await import(
      '@/utils/crypto/encryption'
    );
    const configured = Boolean(await encryptionIsConfigured().catch(() => false));
    if (configured) {
      // A configured vault is proof enough that setup ran. Record it so a
      // store that was repaired (and had no mirrored onboarding flag) does
      // not send the next route through the wizard (C-65).
      void setSetting('onboardingCompleted', true).catch(() => {});
      return true;
    }
    return false;
  } catch {
    return false;
  }
}

export async function hydrateSettingsStore(keys = Object.keys(settingDefs)) {
  const recovered = await restoreMirrorAfterRecovery(keys);
  if (recovered) return recovered;
  const entries = await Promise.all(
    keys.map(async (key) => {
      try {
        // Read the store, never the mirror: a mirrored value is only a cache
        // written before the namespace resolved (or by a pre-namespace build),
        // so trusting it hydrates the defaults right back over the real value.
        const value = await readSettingFromStore(key);
        mirrorToLocalStorage(key, value);
        return [key, value];
      } catch (err) {
        console.warn(`[settings] Failed to hydrate "${key}":`, err);
        return [key, getSettingDef(key).defaultValue];
      }
    })
  );
  return Object.fromEntries(entries);
}

export function invalidateSettingMirrors(keys) {
  for (const key of keys) {
    mirroredValues.delete(key);
    writeMirror(key, null);
  }
}
