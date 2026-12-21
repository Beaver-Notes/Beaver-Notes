import {
  IS_TEST_BUILD,
  LOCAL_SYNC_API_URL,
  OFFICIAL_SERVER_ORIGIN,
} from './server-url';

export type SettingKind = 'user' | 'internal';
export type SettingScope = 'workspace' | 'device';

export interface SettingsValues {
  theme: 'system' | 'light' | 'dark';
  selectedLanguage: string;
  accentColor: 'red' | 'amber' | 'green' | 'blue' | 'purple' | 'pink' | 'neutral';
  zoomLevel: number;
  selectedFont: string;
  selectedCodeFont: string;
  selectedDarkText: 'white' | '#CCCCCC';
  menubarHidden: boolean;
  spellcheckEnabled: boolean;
  reducedMotion: boolean;
  highContrast: boolean;
  advancedSettings: boolean;
  todayDateFormat: string;
  timeFormat: string;
  collapsibleHeading: boolean;
  openLastEdited: boolean;
  openAfterCreation: boolean;
  soundsEnabled: boolean;
  spotlightEnabled: boolean;
  toolbarConfig: unknown[] | null;
  onboardingCompleted: boolean;
  beaverAccountServerUrl: string;
  syncTransport: 'folder' | 'cloud';
  collaborationEnabled: boolean;
  syncPath: string;
  syncParentFolderPath: string;
  accountPlanLimits: Record<string, unknown> | null;
  vaultJoinDeclinedPath: string;
  strandedRepairDone: boolean;
  legacyTimestampsRepairDone: boolean;
  previewBackfillDone: boolean;
  syncPreferenceMigrated: boolean;
  legacyImportRecoveryDismissed: string;
}

export type InternalSettingKey =
  | 'accountPlanLimits'
  | 'vaultJoinDeclinedPath'
  | 'strandedRepairDone'
  | 'legacyTimestampsRepairDone'
  | 'previewBackfillDone'
  | 'syncPreferenceMigrated'
  | 'legacyImportRecoveryDismissed';

export type UserSettingKey = Exclude<keyof SettingsValues, InternalSettingKey>;
export type SettingKey = UserSettingKey | InternalSettingKey;

export interface SettingDef<T = unknown> {
  key: SettingKey;
  storageKey: string;
  kind: SettingKind;
  scope: SettingScope;
  syncable: boolean;
  defaultValue: T;
  parse(raw: unknown): T;
  validate(value: unknown): boolean;
}

// Kept here, not imported from settings.js: that module owns the storage mirror
// and reads it at import time.
export const DEFAULT_SERVER_URL =
  (typeof import.meta !== 'undefined' &&
    import.meta.env.VITE_BEAVER_SYNC_API_URL) ||
  (IS_TEST_BUILD ? LOCAL_SYNC_API_URL : OFFICIAL_SERVER_ORIGIN);

export const DEFAULT_UI_FONT_STACK =
  "system-ui, -apple-system, BlinkMacSystemFont, 'Segoe UI', Inter, sans-serif";

const THEMES: readonly SettingsValues['theme'][] = ['system', 'light', 'dark'];
const ACCENT_COLORS: readonly SettingsValues['accentColor'][] = [
  'red',
  'amber',
  'green',
  'blue',
  'purple',
  'pink',
  'neutral',
];
const DARK_TEXT_COLORS: readonly SettingsValues['selectedDarkText'][] = [
  'white',
  '#CCCCCC',
];
const SYNC_TRANSPORTS: readonly SettingsValues['syncTransport'][] = ['folder', 'cloud'];

const ZOOM_DEFAULT = 1.0;
const ZOOM_MIN = 0.5;
const ZOOM_MAX = 3.0;
const MAX_TOOLBAR_CONFIG_BYTES = 1024 * 1024;

function parseBoolean(raw: unknown, fallback: boolean): boolean {
  const value = typeof raw === 'string' ? raw.trim() : raw;
  if (value === true || value === 'true') return true;
  if (value === false || value === 'false') return false;
  return fallback;
}

function validateBoolean(value: unknown): boolean {
  return typeof value === 'boolean';
}

function parseEnum<T extends string>(
  raw: unknown,
  allowed: readonly T[],
  fallback: T
): T {
  if (typeof raw !== 'string') return fallback;
  const value = raw.trim() as T;
  return allowed.includes(value) ? value : fallback;
}

function validateEnum<T extends string>(
  value: unknown,
  allowed: readonly T[]
): boolean {
  return typeof value === 'string' && allowed.includes(value.trim() as T);
}

function parseTheme(raw: unknown): SettingsValues['theme'] {
  return parseEnum(raw, THEMES, 'system');
}

function parseAccentColor(raw: unknown): SettingsValues['accentColor'] {
  if (typeof raw !== 'string') return 'amber';
  const value = raw.trim();
  if (value === 'light') return 'amber';
  return ACCENT_COLORS.includes(value as SettingsValues['accentColor'])
    ? (value as SettingsValues['accentColor'])
    : 'amber';
}

function validateAccentColor(value: unknown): boolean {
  return validateEnum(value, ACCENT_COLORS);
}

function parseDarkText(raw: unknown): SettingsValues['selectedDarkText'] {
  return parseEnum(raw, DARK_TEXT_COLORS, 'white');
}

function validateDarkText(value: unknown): boolean {
  return validateEnum(value, DARK_TEXT_COLORS);
}

function parseSyncTransport(raw: unknown): SettingsValues['syncTransport'] {
  if (typeof raw !== 'string') return 'folder';
  const value = raw.trim();
  // Old builds stored remote/both; both meant cloud sync, so keep those users on cloud.
  if (value === 'remote' || value === 'both') return 'cloud';
  return parseEnum(value, SYNC_TRANSPORTS, 'folder');
}

function validateSyncTransport(value: unknown): boolean {
  return validateEnum(value, SYNC_TRANSPORTS);
}

function parseNonEmptyString(raw: unknown, fallback: string): string {
  if (typeof raw !== 'string') return fallback;
  const value = raw.trim();
  return value === '' ? fallback : value;
}

function validateNonEmptyString(value: unknown): boolean {
  return typeof value === 'string' && value.trim() !== '';
}

function parseZoom(raw: unknown): number {
  let value: number;
  if (typeof raw === 'number') {
    value = raw;
  } else if (typeof raw === 'string' && raw.trim() !== '') {
    value = Number(raw);
  } else {
    return ZOOM_DEFAULT;
  }
  if (!Number.isFinite(value)) return ZOOM_DEFAULT;
  return Math.min(ZOOM_MAX, Math.max(ZOOM_MIN, value));
}

function validateZoom(value: unknown): boolean {
  return (
    typeof value === 'number' &&
    Number.isFinite(value) &&
    value >= ZOOM_MIN &&
    value <= ZOOM_MAX
  );
}

function parsePath(raw: unknown): string {
  return typeof raw === 'string' ? raw.trim() : '';
}

function validatePath(value: unknown): boolean {
  return typeof value === 'string';
}

function jsonByteLength(value: unknown): number | null {
  try {
    const json = JSON.stringify(value);
    if (typeof json !== 'string') return null;
    return new TextEncoder().encode(json).byteLength;
  } catch {
    return null;
  }
}

function parseToolbarConfig(raw: unknown): unknown[] | null {
  if (raw == null || raw === '') return null;
  let candidate: unknown = raw;
  if (typeof raw === 'string') {
    if (new TextEncoder().encode(raw).byteLength > MAX_TOOLBAR_CONFIG_BYTES) {
      return null;
    }
    try {
      candidate = JSON.parse(raw);
    } catch {
      return null;
    }
  }
  if (!Array.isArray(candidate)) return null;
  const bytes = jsonByteLength(candidate);
  if (bytes === null || bytes > MAX_TOOLBAR_CONFIG_BYTES) return null;
  return candidate;
}

function validateToolbarConfig(value: unknown): boolean {
  if (value === null) return true;
  if (!Array.isArray(value)) return false;
  const bytes = jsonByteLength(value);
  return bytes !== null && bytes <= MAX_TOOLBAR_CONFIG_BYTES;
}

function isPlainRecord(value: unknown): value is Record<string, unknown> {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) {
    return false;
  }
  const proto = Object.getPrototypeOf(value);
  return proto === Object.prototype || proto === null;
}

function validateAccountPlanLimits(value: unknown): boolean {
  if (value === null) return true;
  if (!isPlainRecord(value)) return false;
  try {
    return typeof JSON.stringify(value) === 'string';
  } catch {
    return false;
  }
}

function parseAccountPlanLimits(raw: unknown): Record<string, unknown> | null {
  if (raw == null || raw === '') return null;
  let candidate: unknown = raw;
  if (typeof raw === 'string') {
    try {
      candidate = JSON.parse(raw);
    } catch {
      return null;
    }
  }
  if (!isPlainRecord(candidate)) return null;
  return validateAccountPlanLimits(candidate) ? candidate : null;
}

function normalizeServerUrl(raw: unknown): string | null {
  if (typeof raw !== 'string') return null;
  const value = raw.trim().replace(/\/+$/, '');
  if (value === '') return null;
  try {
    const protocol = new URL(value).protocol;
    if (protocol !== 'http:' && protocol !== 'https:') return null;
  } catch {
    return null;
  }
  return value;
}

function parseServerUrl(raw: unknown): string {
  return normalizeServerUrl(raw) ?? DEFAULT_SERVER_URL;
}

function validateServerUrl(value: unknown): boolean {
  return normalizeServerUrl(value) !== null;
}

export const SETTINGS_SCHEMA: {
  [K in SettingKey]: SettingDef<SettingsValues[K]>;
} = {
  theme: {
    key: 'theme',
    storageKey: 'theme',
    kind: 'user',
    scope: 'workspace',
    syncable: true,
    defaultValue: 'system',
    parse: parseTheme,
    validate: (value) => validateEnum(value, THEMES),
  },
  selectedLanguage: {
    key: 'selectedLanguage',
    storageKey: 'selectedLanguage',
    kind: 'user',
    scope: 'workspace',
    syncable: true,
    defaultValue: 'en',
    parse: (raw) => parseNonEmptyString(raw, 'en'),
    validate: validateNonEmptyString,
  },
  accentColor: {
    key: 'accentColor',
    storageKey: 'colorScheme',
    kind: 'user',
    scope: 'workspace',
    syncable: true,
    defaultValue: 'amber',
    parse: parseAccentColor,
    validate: validateAccentColor,
  },
  zoomLevel: {
    key: 'zoomLevel',
    storageKey: 'zoomLevel',
    kind: 'user',
    scope: 'device',
    syncable: false,
    defaultValue: ZOOM_DEFAULT,
    parse: parseZoom,
    validate: validateZoom,
  },
  selectedFont: {
    key: 'selectedFont',
    storageKey: 'selectedFont',
    kind: 'user',
    scope: 'workspace',
    syncable: true,
    defaultValue: DEFAULT_UI_FONT_STACK,
    parse: (raw) => parseNonEmptyString(raw, DEFAULT_UI_FONT_STACK),
    validate: validateNonEmptyString,
  },
  selectedCodeFont: {
    key: 'selectedCodeFont',
    storageKey: 'selectedCodeFont',
    kind: 'user',
    scope: 'workspace',
    syncable: true,
    defaultValue: 'JetBrains Mono',
    parse: (raw) => parseNonEmptyString(raw, 'JetBrains Mono'),
    validate: validateNonEmptyString,
  },
  selectedDarkText: {
    key: 'selectedDarkText',
    storageKey: 'selectedDarkText',
    kind: 'user',
    scope: 'workspace',
    syncable: true,
    defaultValue: 'white',
    parse: parseDarkText,
    validate: validateDarkText,
  },
  menubarHidden: {
    key: 'menubarHidden',
    storageKey: 'visibilityMenubar',
    kind: 'user',
    scope: 'device',
    syncable: false,
    defaultValue: false,
    parse: (raw) => parseBoolean(raw, false),
    validate: validateBoolean,
  },
  spellcheckEnabled: {
    key: 'spellcheckEnabled',
    storageKey: 'spellcheckEnabled',
    kind: 'user',
    scope: 'device',
    syncable: false,
    defaultValue: true,
    parse: (raw) => parseBoolean(raw, true),
    validate: validateBoolean,
  },
  reducedMotion: {
    key: 'reducedMotion',
    storageKey: 'reducedMotion',
    kind: 'user',
    scope: 'device',
    syncable: false,
    defaultValue: false,
    parse: (raw) => parseBoolean(raw, false),
    validate: validateBoolean,
  },
  highContrast: {
    key: 'highContrast',
    storageKey: 'highContrast',
    kind: 'user',
    scope: 'device',
    syncable: false,
    defaultValue: false,
    parse: (raw) => parseBoolean(raw, false),
    validate: validateBoolean,
  },
  advancedSettings: {
    key: 'advancedSettings',
    storageKey: 'advancedSettings',
    kind: 'user',
    scope: 'device',
    syncable: false,
    defaultValue: false,
    parse: (raw) => parseBoolean(raw, false),
    validate: validateBoolean,
  },
  todayDateFormat: {
    key: 'todayDateFormat',
    storageKey: 'todayDateFormat',
    kind: 'user',
    scope: 'workspace',
    syncable: true,
    defaultValue: 'DD-MM-YYYY',
    parse: (raw) => parseNonEmptyString(raw, 'DD-MM-YYYY'),
    validate: validateNonEmptyString,
  },
  timeFormat: {
    key: 'timeFormat',
    storageKey: 'timeFormat',
    kind: 'user',
    scope: 'workspace',
    syncable: true,
    defaultValue: 'HH:mm',
    parse: (raw) => parseNonEmptyString(raw, 'HH:mm'),
    validate: validateNonEmptyString,
  },
  collapsibleHeading: {
    key: 'collapsibleHeading',
    storageKey: 'collapsibleHeading',
    kind: 'user',
    scope: 'workspace',
    syncable: true,
    defaultValue: true,
    parse: (raw) => parseBoolean(raw, true),
    validate: validateBoolean,
  },
  openLastEdited: {
    key: 'openLastEdited',
    storageKey: 'openLastEdited',
    kind: 'user',
    scope: 'workspace',
    syncable: true,
    defaultValue: true,
    parse: (raw) => parseBoolean(raw, true),
    validate: validateBoolean,
  },
  openAfterCreation: {
    key: 'openAfterCreation',
    storageKey: 'openAfterCreation',
    kind: 'user',
    scope: 'workspace',
    syncable: true,
    defaultValue: true,
    parse: (raw) => parseBoolean(raw, true),
    validate: validateBoolean,
  },
  soundsEnabled: {
    key: 'soundsEnabled',
    storageKey: 'soundsEnabled',
    kind: 'user',
    scope: 'workspace',
    syncable: true,
    defaultValue: true,
    parse: (raw) => parseBoolean(raw, true),
    validate: validateBoolean,
  },
  spotlightEnabled: {
    key: 'spotlightEnabled',
    storageKey: 'spotlightEnabled',
    kind: 'user',
    scope: 'workspace',
    syncable: true,
    defaultValue: false,
    parse: (raw) => parseBoolean(raw, false),
    validate: validateBoolean,
  },
  toolbarConfig: {
    key: 'toolbarConfig',
    storageKey: 'toolbarConfig',
    kind: 'user',
    scope: 'workspace',
    syncable: true,
    defaultValue: null,
    parse: parseToolbarConfig,
    validate: validateToolbarConfig,
  },
  onboardingCompleted: {
    key: 'onboardingCompleted',
    storageKey: 'onboardingCompleted',
    kind: 'user',
    scope: 'device',
    syncable: false,
    defaultValue: false,
    parse: (raw) => parseBoolean(raw, false),
    validate: validateBoolean,
  },
  beaverAccountServerUrl: {
    key: 'beaverAccountServerUrl',
    storageKey: 'beaverAccountServerUrl',
    kind: 'user',
    scope: 'device',
    syncable: false,
    defaultValue: DEFAULT_SERVER_URL,
    parse: parseServerUrl,
    validate: validateServerUrl,
  },
  syncTransport: {
    key: 'syncTransport',
    storageKey: 'syncTransport',
    kind: 'user',
    scope: 'device',
    syncable: false,
    defaultValue: 'folder',
    parse: parseSyncTransport,
    validate: validateSyncTransport,
  },
  collaborationEnabled: {
    key: 'collaborationEnabled',
    storageKey: 'collaborationEnabled',
    kind: 'user',
    scope: 'workspace',
    syncable: true,
    defaultValue: true,
    parse: (raw) => parseBoolean(raw, true),
    validate: validateBoolean,
  },
  syncPath: {
    key: 'syncPath',
    storageKey: 'syncPath',
    kind: 'user',
    scope: 'device',
    syncable: false,
    defaultValue: '',
    parse: parsePath,
    validate: validatePath,
  },
  syncParentFolderPath: {
    key: 'syncParentFolderPath',
    storageKey: 'syncParentFolderPath',
    kind: 'user',
    scope: 'device',
    syncable: false,
    defaultValue: '',
    parse: parsePath,
    validate: validatePath,
  },
  accountPlanLimits: {
    key: 'accountPlanLimits',
    storageKey: 'accountPlanLimits',
    kind: 'internal',
    scope: 'device',
    syncable: false,
    defaultValue: null,
    parse: parseAccountPlanLimits,
    validate: validateAccountPlanLimits,
  },
  vaultJoinDeclinedPath: {
    key: 'vaultJoinDeclinedPath',
    storageKey: 'vaultJoinDeclinedPath',
    kind: 'internal',
    scope: 'device',
    syncable: false,
    defaultValue: '',
    parse: parsePath,
    validate: validatePath,
  },
  strandedRepairDone: {
    key: 'strandedRepairDone',
    storageKey: 'stranded_repair_done',
    kind: 'internal',
    scope: 'device',
    syncable: false,
    defaultValue: false,
    parse: (raw) => parseBoolean(raw, false),
    validate: validateBoolean,
  },
  legacyTimestampsRepairDone: {
    key: 'legacyTimestampsRepairDone',
    storageKey: 'legacy_timestamps_repair_done',
    kind: 'internal',
    scope: 'device',
    syncable: false,
    defaultValue: false,
    parse: (raw) => parseBoolean(raw, false),
    validate: validateBoolean,
  },
  previewBackfillDone: {
    key: 'previewBackfillDone',
    storageKey: 'preview_backfill_done',
    kind: 'internal',
    scope: 'device',
    syncable: false,
    defaultValue: false,
    parse: (raw) => parseBoolean(raw, false),
    validate: validateBoolean,
  },
  syncPreferenceMigrated: {
    key: 'syncPreferenceMigrated',
    storageKey: 'sync_preference_migrated',
    kind: 'internal',
    scope: 'device',
    syncable: false,
    defaultValue: false,
    parse: (raw) => parseBoolean(raw, false),
    validate: validateBoolean,
  },
  legacyImportRecoveryDismissed: {
    key: 'legacyImportRecoveryDismissed',
    storageKey: 'legacy_import_recovery_dismissed',
    kind: 'internal',
    scope: 'device',
    syncable: false,
    defaultValue: '',
    // Legacy rows stored `true` to mean "never ask again"; keep that meaning
    // as '*' while new dismissals store the exact missing-id fingerprint.
    parse: (raw) =>
      raw === true || raw === 'true'
        ? '*'
        : typeof raw === 'string'
          ? raw
          : '',
    validate: (value) => typeof value === 'string',
  },
};

export const USER_SETTING_KEYS: UserSettingKey[] = (
  Object.keys(SETTINGS_SCHEMA) as SettingKey[]
).filter((key): key is UserSettingKey => SETTINGS_SCHEMA[key].kind === 'user');

export const INTERNAL_SETTING_KEYS: InternalSettingKey[] = [
  'accountPlanLimits',
  'vaultJoinDeclinedPath',
  'strandedRepairDone',
  'legacyTimestampsRepairDone',
  'previewBackfillDone',
  'syncPreferenceMigrated',
  'legacyImportRecoveryDismissed',
];

export function defaultSettings(): SettingsValues {
  const values: Partial<Record<SettingKey, unknown>> = {};
  for (const key of Object.keys(SETTINGS_SCHEMA) as SettingKey[]) {
    values[key] = SETTINGS_SCHEMA[key].defaultValue;
  }
  return values as SettingsValues;
}

function getSettingDef(key: string): SettingDef {
  if (!Object.prototype.hasOwnProperty.call(SETTINGS_SCHEMA, key)) {
    throw new Error(`Unknown setting key: ${key}`);
  }
  return SETTINGS_SCHEMA[key as SettingKey];
}

export function parseSetting<K extends SettingKey>(
  key: K,
  raw: unknown
): SettingsValues[K] {
  return getSettingDef(key).parse(raw) as SettingsValues[K];
}

export function validateSetting<K extends SettingKey>(
  key: K,
  value: unknown
): boolean {
  if (!Object.prototype.hasOwnProperty.call(SETTINGS_SCHEMA, key)) return false;
  return SETTINGS_SCHEMA[key].validate(value);
}
