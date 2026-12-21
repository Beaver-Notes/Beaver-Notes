import { describe, expect, it } from 'vitest';
import {
  IS_TEST_BUILD,
  LOCAL_SYNC_API_URL,
  OFFICIAL_SERVER_ORIGIN,
} from '../server-url';
import {
  INTERNAL_SETTING_KEYS,
  SETTINGS_SCHEMA,
  USER_SETTING_KEYS,
  defaultSettings,
  parseSetting,
  validateSetting,
} from '../settings-schema';
import type {
  InternalSettingKey,
  SettingKey,
  SettingKind,
  SettingScope,
  SettingsValues,
  UserSettingKey,
} from '../settings-schema';

const DEFAULT_UI_FONT =
  "system-ui, -apple-system, BlinkMacSystemFont, 'Segoe UI', Inter, sans-serif";
const EXPECTED_SERVER_URL: string =
  (import.meta.env.VITE_BEAVER_SYNC_API_URL as string | undefined) ||
  (IS_TEST_BUILD ? LOCAL_SYNC_API_URL : OFFICIAL_SERVER_ORIGIN);

const EXPECTED_DEFAULTS: SettingsValues = {
  theme: 'system',
  selectedLanguage: 'en',
  accentColor: 'amber',
  zoomLevel: 1.0,
  selectedFont: DEFAULT_UI_FONT,
  selectedCodeFont: 'JetBrains Mono',
  selectedDarkText: 'white',
  menubarHidden: false,
  spellcheckEnabled: true,
  reducedMotion: false,
  highContrast: false,
  advancedSettings: false,
  todayDateFormat: 'DD-MM-YYYY',
  timeFormat: 'HH:mm',
  collapsibleHeading: true,
  openLastEdited: true,
  openAfterCreation: true,
  soundsEnabled: true,
  spotlightEnabled: false,
  toolbarConfig: null,
  onboardingCompleted: false,
  beaverAccountServerUrl: EXPECTED_SERVER_URL,
  syncTransport: 'folder',
  collaborationEnabled: true,
  syncPath: '',
  syncParentFolderPath: '',
  accountPlanLimits: null,
  vaultJoinDeclinedPath: '',
  strandedRepairDone: false,
  legacyTimestampsRepairDone: false,
  previewBackfillDone: false,
  syncPreferenceMigrated: false,
  legacyImportRecoveryDismissed: false,
};

const EXPECTED_ROWS: Array<
  [SettingKey, string, SettingKind, SettingScope, boolean]
> = [
  ['theme', 'theme', 'user', 'workspace', true],
  ['selectedLanguage', 'selectedLanguage', 'user', 'workspace', true],
  ['accentColor', 'colorScheme', 'user', 'workspace', true],
  ['zoomLevel', 'zoomLevel', 'user', 'device', false],
  ['selectedFont', 'selectedFont', 'user', 'workspace', true],
  ['selectedCodeFont', 'selectedCodeFont', 'user', 'workspace', true],
  ['selectedDarkText', 'selectedDarkText', 'user', 'workspace', true],
  ['menubarHidden', 'visibilityMenubar', 'user', 'device', false],
  ['spellcheckEnabled', 'spellcheckEnabled', 'user', 'device', false],
  ['reducedMotion', 'reducedMotion', 'user', 'device', false],
  ['highContrast', 'highContrast', 'user', 'device', false],
  ['advancedSettings', 'advancedSettings', 'user', 'device', false],
  ['todayDateFormat', 'todayDateFormat', 'user', 'workspace', true],
  ['timeFormat', 'timeFormat', 'user', 'workspace', true],
  ['collapsibleHeading', 'collapsibleHeading', 'user', 'workspace', true],
  ['openLastEdited', 'openLastEdited', 'user', 'workspace', true],
  ['openAfterCreation', 'openAfterCreation', 'user', 'workspace', true],
  ['soundsEnabled', 'soundsEnabled', 'user', 'workspace', true],
  ['spotlightEnabled', 'spotlightEnabled', 'user', 'workspace', true],
  ['toolbarConfig', 'toolbarConfig', 'user', 'workspace', true],
  ['onboardingCompleted', 'onboardingCompleted', 'user', 'device', false],
  ['beaverAccountServerUrl', 'beaverAccountServerUrl', 'user', 'device', false],
  ['syncTransport', 'syncTransport', 'user', 'device', false],
  ['collaborationEnabled', 'collaborationEnabled', 'user', 'workspace', true],
  ['syncPath', 'syncPath', 'user', 'device', false],
  ['syncParentFolderPath', 'syncParentFolderPath', 'user', 'device', false],
  ['accountPlanLimits', 'accountPlanLimits', 'internal', 'device', false],
  ['vaultJoinDeclinedPath', 'vaultJoinDeclinedPath', 'internal', 'device', false],
  ['strandedRepairDone', 'stranded_repair_done', 'internal', 'device', false],
  [
    'legacyTimestampsRepairDone',
    'legacy_timestamps_repair_done',
    'internal',
    'device',
    false,
  ],
  ['previewBackfillDone', 'preview_backfill_done', 'internal', 'device', false],
  [
    'syncPreferenceMigrated',
    'sync_preference_migrated',
    'internal',
    'device',
    false,
  ],
  [
    'legacyImportRecoveryDismissed',
    'legacy_import_recovery_dismissed',
    'internal',
    'device',
    false,
  ],
];

const TRUE_BY_DEFAULT = [
  'spellcheckEnabled',
  'collapsibleHeading',
  'openLastEdited',
  'openAfterCreation',
  'soundsEnabled',
  'collaborationEnabled',
] as const;

const FALSE_BY_DEFAULT = [
  'menubarHidden',
  'reducedMotion',
  'highContrast',
  'advancedSettings',
  'spotlightEnabled',
  'onboardingCompleted',
  'syncPreferenceMigrated',
] as const;

const REPAIR_KEYS = [
  'strandedRepairDone',
  'legacyTimestampsRepairDone',
  'previewBackfillDone',
] as const;

describe('settings schema', () => {
  it('declares every row with its storage key, kind, scope, and syncability', () => {
    expect(EXPECTED_ROWS).toHaveLength(33);
    for (const [key, storageKey, kind, scope, syncable] of EXPECTED_ROWS) {
      expect(SETTINGS_SCHEMA[key]).toMatchObject({
        key,
        storageKey,
        kind,
        scope,
        syncable,
      });
    }
    expect(Object.keys(SETTINGS_SCHEMA).sort()).toEqual(
      EXPECTED_ROWS.map(([key]) => key).sort()
    );
  });

  it('defaults every setting to the expected value', () => {
    expect(defaultSettings()).toEqual(EXPECTED_DEFAULTS);
    for (const key of Object.keys(SETTINGS_SCHEMA) as SettingKey[]) {
      expect(SETTINGS_SCHEMA[key].defaultValue).toEqual(EXPECTED_DEFAULTS[key]);
      expect(parseSetting(key, undefined)).toEqual(EXPECTED_DEFAULTS[key]);
    }
  });

  it('returns a fresh defaults object every call', () => {
    const first = defaultSettings();
    first.theme = 'dark';
    first.syncPath = '/changed';
    expect(first).not.toBe(defaultSettings());
    expect(defaultSettings().theme).toBe('system');
    expect(defaultSettings().syncPath).toBe('');
  });

  it('lists each key exactly once and separates user rows from internal rows', () => {
    const all = [...USER_SETTING_KEYS, ...INTERNAL_SETTING_KEYS];
    expect(all).toHaveLength(EXPECTED_ROWS.length);
    expect(new Set(all).size).toBe(all.length);
    expect([...all].sort()).toEqual(Object.keys(SETTINGS_SCHEMA).sort());

    const expectedUserKeys = EXPECTED_ROWS.filter(
      ([, , kind]) => kind === 'user'
    ).map(([key]) => key as UserSettingKey);
    expect(USER_SETTING_KEYS).toEqual(expectedUserKeys);
    expect(INTERNAL_SETTING_KEYS).toEqual([
      'accountPlanLimits',
      'vaultJoinDeclinedPath',
      'strandedRepairDone',
      'legacyTimestampsRepairDone',
      'previewBackfillDone',
      'syncPreferenceMigrated',
      'legacyImportRecoveryDismissed',
    ] satisfies InternalSettingKey[]);
  });

  it('rejects unknown keys for validation and parsing', () => {
    const unknownKey = 'notASetting' as unknown as SettingKey;
    expect(validateSetting(unknownKey, true)).toBe(false);
    expect(validateSetting('toString' as unknown as SettingKey, 'x')).toBe(false);
    expect(validateSetting('__proto__' as unknown as SettingKey, {})).toBe(false);
    expect(() => parseSetting(unknownKey, 'x')).toThrow(/Unknown setting key/);
  });

  it('parses and validates themes strictly, trimming surrounding whitespace', () => {
    for (const theme of ['system', 'light', 'dark'] as const) {
      expect(parseSetting('theme', theme)).toBe(theme);
      expect(parseSetting('theme', ` ${theme} `)).toBe(theme);
      expect(validateSetting('theme', theme)).toBe(true);
      expect(validateSetting('theme', ` ${theme} `)).toBe(true);
    }
    for (const raw of ['', '   ', 'midnight', null, undefined, 1, true, {}]) {
      expect(parseSetting('theme', raw)).toBe('system');
      expect(validateSetting('theme', raw)).toBe(false);
    }
  });

  it('parses non-empty text settings with their documented defaults', () => {
    const rows = [
      ['selectedLanguage', 'en', 'fr'],
      ['selectedCodeFont', 'JetBrains Mono', 'Fira Code'],
      ['todayDateFormat', 'DD-MM-YYYY', 'YYYY-MM-DD'],
      ['timeFormat', 'HH:mm', 'hh:mm A'],
      ['selectedFont', DEFAULT_UI_FONT, 'Inter, sans-serif'],
    ] as const;

    for (const [key, fallback, custom] of rows) {
      expect(parseSetting(key, custom)).toBe(custom);
      expect(parseSetting(key, `  ${custom}  `)).toBe(custom);
      expect(parseSetting(key, '')).toBe(fallback);
      expect(parseSetting(key, '   ')).toBe(fallback);
      expect(parseSetting(key, null)).toBe(fallback);
      expect(parseSetting(key, 42)).toBe(fallback);
      expect(parseSetting(key, {})).toBe(fallback);
      expect(validateSetting(key, custom)).toBe(true);
      expect(validateSetting(key, `  ${custom}  `)).toBe(true);
      expect(validateSetting(key, '')).toBe(false);
      expect(validateSetting(key, '   ')).toBe(false);
      expect(validateSetting(key, null)).toBe(false);
      expect(validateSetting(key, 42)).toBe(false);
    }

    expect(parseSetting('todayDateFormat', ' DD MMM YYYY ')).toBe('DD MMM YYYY');
  });

  it('maps legacy accent light to amber and accepts only the seven canonical colors', () => {
    const colors = [
      'red',
      'amber',
      'green',
      'blue',
      'purple',
      'pink',
      'neutral',
    ] as const;

    for (const color of colors) {
      expect(parseSetting('accentColor', color)).toBe(color);
      expect(parseSetting('accentColor', ` ${color} `)).toBe(color);
      expect(validateSetting('accentColor', color)).toBe(true);
      expect(validateSetting('accentColor', ` ${color} `)).toBe(true);
    }

    expect(parseSetting('accentColor', 'light')).toBe('amber');
    expect(parseSetting('accentColor', ' light ')).toBe('amber');
    expect(validateSetting('accentColor', 'light')).toBe(false);

    for (const raw of ['', 'black', '#ff0000', null, undefined, 1, true]) {
      expect(parseSetting('accentColor', raw)).toBe('amber');
      expect(validateSetting('accentColor', raw)).toBe(false);
    }
  });

  it('accepts only white and #CCCCCC for selected dark text', () => {
    expect(parseSetting('selectedDarkText', 'white')).toBe('white');
    expect(parseSetting('selectedDarkText', '#CCCCCC')).toBe('#CCCCCC');
    expect(parseSetting('selectedDarkText', ' #CCCCCC ')).toBe('#CCCCCC');
    expect(validateSetting('selectedDarkText', 'white')).toBe(true);
    expect(validateSetting('selectedDarkText', '#CCCCCC')).toBe(true);
    expect(validateSetting('selectedDarkText', ' #CCCCCC ')).toBe(true);

    for (const raw of [
      'black',
      '#cccccc',
      '#FFFFFF',
      '',
      '   ',
      null,
      undefined,
      false,
    ]) {
      expect(parseSetting('selectedDarkText', raw)).toBe('white');
      expect(validateSetting('selectedDarkText', raw)).toBe(false);
    }
  });

  it('parses zoom as a finite number or numeric string and clamps only on parse', () => {
    expect(parseSetting('zoomLevel', '1.20')).toBe(1.2);
    expect(parseSetting('zoomLevel', 1.2)).toBe(1.2);
    expect(parseSetting('zoomLevel', ' 0.9 ')).toBe(0.9);
    expect(parseSetting('zoomLevel', 2)).toBe(2);
    expect(parseSetting('zoomLevel', '2.5')).toBe(2.5);
    expect(parseSetting('zoomLevel', 0.5)).toBe(0.5);
    expect(parseSetting('zoomLevel', 3)).toBe(3);

    expect(parseSetting('zoomLevel', 'NaN')).toBe(1);
    expect(parseSetting('zoomLevel', Number.NaN)).toBe(1);
    expect(parseSetting('zoomLevel', Number.POSITIVE_INFINITY)).toBe(1);
    expect(parseSetting('zoomLevel', Number.NEGATIVE_INFINITY)).toBe(1);
    expect(parseSetting('zoomLevel', 'Infinity')).toBe(1);
    expect(parseSetting('zoomLevel', '-Infinity')).toBe(1);
    for (const raw of ['abc', '', '   ', null, undefined, {}, true, []]) {
      expect(parseSetting('zoomLevel', raw)).toBe(1);
    }

    expect(parseSetting('zoomLevel', 9)).toBe(3);
    expect(parseSetting('zoomLevel', '9')).toBe(3);
    expect(parseSetting('zoomLevel', 3.1)).toBe(3);
    expect(parseSetting('zoomLevel', 0.4)).toBe(0.5);
    expect(parseSetting('zoomLevel', '0.4')).toBe(0.5);
    expect(parseSetting('zoomLevel', -2)).toBe(0.5);
    expect(parseSetting('zoomLevel', 0)).toBe(0.5);

    for (const value of [0.5, 1, 1.2, 2.5, 3]) {
      expect(validateSetting('zoomLevel', value)).toBe(true);
    }
    for (const value of [
      Number.NaN,
      Number.POSITIVE_INFINITY,
      Number.NEGATIVE_INFINITY,
      0.4,
      3.1,
      9,
      0,
      -1,
      '1.2',
      null,
      undefined,
      true,
    ]) {
      expect(validateSetting('zoomLevel', value)).toBe(false);
    }
  });

  it('parses booleans from canonical booleans and legacy strings', () => {
    for (const key of TRUE_BY_DEFAULT) {
      expect(parseSetting(key, true)).toBe(true);
      expect(parseSetting(key, 'true')).toBe(true);
      expect(parseSetting(key, false)).toBe(false);
      expect(parseSetting(key, 'false')).toBe(false);
      for (const raw of ['yes', '1', 1, 0, null, undefined, {}]) {
        expect(parseSetting(key, raw)).toBe(true);
      }
    }

    for (const key of FALSE_BY_DEFAULT) {
      expect(parseSetting(key, true)).toBe(true);
      expect(parseSetting(key, 'true')).toBe(true);
      expect(parseSetting(key, false)).toBe(false);
      expect(parseSetting(key, 'false')).toBe(false);
      for (const raw of ['yes', '1', 1, 0, null, undefined, {}]) {
        expect(parseSetting(key, raw)).toBe(false);
      }
    }
  });

  it('validates only real booleans on write', () => {
    for (const key of [...TRUE_BY_DEFAULT, ...FALSE_BY_DEFAULT]) {
      expect(validateSetting(key, true)).toBe(true);
      expect(validateSetting(key, false)).toBe(true);
      for (const raw of ['true', 'false', 1, 0, null, undefined, {}]) {
        expect(validateSetting(key, raw)).toBe(false);
      }
    }
  });

  it('keeps spellcheckEnabled as a user device setting', () => {
    expect(SETTINGS_SCHEMA.spellcheckEnabled).toMatchObject({
      key: 'spellcheckEnabled',
      storageKey: 'spellcheckEnabled',
      kind: 'user',
      scope: 'device',
      syncable: false,
      defaultValue: true,
    });
    expect(USER_SETTING_KEYS).toContain('spellcheckEnabled');
  });

  it('keeps syncPath as a non-syncable user device setting', () => {
    expect(SETTINGS_SCHEMA.syncPath).toMatchObject({
      key: 'syncPath',
      storageKey: 'syncPath',
      kind: 'user',
      scope: 'device',
      syncable: false,
      defaultValue: '',
    });
    expect(USER_SETTING_KEYS).toContain('syncPath');
    expect(INTERNAL_SETTING_KEYS).not.toContain('syncPath');
  });

  it('marks accountPlanLimits, vaultJoinDeclinedPath, and repair markers internal and never syncable', () => {
    for (const key of INTERNAL_SETTING_KEYS) {
      expect(SETTINGS_SCHEMA[key].kind).toBe('internal');
      expect(SETTINGS_SCHEMA[key].scope).toBe('device');
      expect(SETTINGS_SCHEMA[key].syncable).toBe(false);
      expect(USER_SETTING_KEYS).not.toContain(key);
    }
  });

  it('parses repair markers as booleans and validates canonical booleans', () => {
    for (const key of REPAIR_KEYS) {
      expect(parseSetting(key, true)).toBe(true);
      expect(parseSetting(key, 'true')).toBe(true);
      expect(parseSetting(key, false)).toBe(false);
      expect(parseSetting(key, 'false')).toBe(false);
      expect(parseSetting(key, 'garbage')).toBe(false);
      expect(parseSetting(key, null)).toBe(false);
      expect(validateSetting(key, true)).toBe(true);
      expect(validateSetting(key, false)).toBe(true);
      expect(validateSetting(key, 'true')).toBe(false);
      expect(validateSetting(key, 1)).toBe(false);
    }
  });

  it('trims syncPath and vaultJoinDeclinedPath without approving paths in the schema', () => {
    for (const key of ['syncPath', 'syncParentFolderPath', 'vaultJoinDeclinedPath'] as const) {
      expect(parseSetting(key, '  /home/user/Sync  ')).toBe('/home/user/Sync');
      expect(parseSetting(key, '')).toBe('');
      expect(parseSetting(key, '   ')).toBe('');
      expect(parseSetting(key, null)).toBe('');
      expect(parseSetting(key, 7)).toBe('');
      expect(validateSetting(key, '')).toBe(true);
      expect(validateSetting(key, '   ')).toBe(true);
      expect(validateSetting(key, '/home/user/Sync')).toBe(true);
      expect(validateSetting(key, '  /padded/path  ')).toBe(true);
      for (const raw of [null, undefined, 7, {}, []]) {
        expect(validateSetting(key, raw)).toBe(false);
      }
    }
  });

  it('parses toolbarConfig arrays and JSON arrays, defaulting everything else to null', () => {
    const toolbar = ['bold', { type: 'heading', level: 2 }, ['nested']];
    expect(parseSetting('toolbarConfig', toolbar)).toEqual(toolbar);
    expect(parseSetting('toolbarConfig', JSON.stringify(toolbar))).toEqual(toolbar);
    expect(parseSetting('toolbarConfig', [])).toEqual([]);
    expect(parseSetting('toolbarConfig', '[]')).toEqual([]);

    for (const raw of [
      null,
      undefined,
      '',
      '   ',
      '{}',
      '{"a":1}',
      'null',
      '42',
      'not json',
      {},
      42,
      true,
    ]) {
      expect(parseSetting('toolbarConfig', raw)).toBeNull();
    }
  });

  it('validates toolbarConfig writes as arrays or null only', () => {
    expect(validateSetting('toolbarConfig', null)).toBe(true);
    expect(validateSetting('toolbarConfig', [])).toBe(true);
    expect(validateSetting('toolbarConfig', ['bold', 'italic'])).toBe(true);

    for (const raw of [
      '[]',
      '["bold"]',
      {},
      { items: [] },
      '',
      undefined,
      42,
      true,
    ]) {
      expect(validateSetting('toolbarConfig', raw)).toBe(false);
    }

    const circular: unknown[] = [];
    circular.push(circular);
    expect(validateSetting('toolbarConfig', circular)).toBe(false);
    expect(parseSetting('toolbarConfig', circular)).toBeNull();
  });

  it('caps toolbarConfig JSON at 1 MB in both parser and validator', () => {
    const limit = 1024 * 1024;
    // JSON.stringify adds [" and "] around a single string item: four bytes.
    const atLimit = ['x'.repeat(limit - 4)];
    const overLimit = ['x'.repeat(limit - 3)];

    expect(validateSetting('toolbarConfig', atLimit)).toBe(true);
    expect(parseSetting('toolbarConfig', atLimit)).toEqual(atLimit);
    expect(validateSetting('toolbarConfig', overLimit)).toBe(false);
    expect(parseSetting('toolbarConfig', overLimit)).toBeNull();
    expect(parseSetting('toolbarConfig', JSON.stringify(overLimit))).toBeNull();

    const multibyteOver = ['\u00e9'.repeat(limit / 2)];
    expect(multibyteOver[0].length).toBeLessThan(limit);
    expect(validateSetting('toolbarConfig', multibyteOver)).toBe(false);
    expect(parseSetting('toolbarConfig', multibyteOver)).toBeNull();
  });

  it('parses accountPlanLimits objects and JSON objects, defaulting everything else to null', () => {
    const limits = { plan: 'pro', maxNotes: 1000, nested: { historyDays: null } };
    expect(parseSetting('accountPlanLimits', limits)).toEqual(limits);
    expect(parseSetting('accountPlanLimits', JSON.stringify(limits))).toEqual(limits);
    expect(parseSetting('accountPlanLimits', {})).toEqual({});
    expect(parseSetting('accountPlanLimits', '{}')).toEqual({});

    for (const raw of [
      null,
      undefined,
      '',
      '   ',
      'null',
      '[]',
      '[1,2]',
      'not json',
      '42',
      '"text"',
      [],
      [1],
      42,
      true,
      'true',
    ]) {
      expect(parseSetting('accountPlanLimits', raw)).toBeNull();
    }
  });

  it('validates accountPlanLimits writes as plain objects or null only', () => {
    expect(validateSetting('accountPlanLimits', null)).toBe(true);
    expect(validateSetting('accountPlanLimits', {})).toBe(true);
    expect(
      validateSetting('accountPlanLimits', { plan: 'pro', limits: { maxNotes: 1000 } })
    ).toBe(true);

    for (const raw of [
      undefined,
      '{"plan":"pro"}',
      '{}',
      [],
      [1],
      'text',
      42,
      true,
      new Date(),
      () => {},
      new Map(),
    ]) {
      expect(validateSetting('accountPlanLimits', raw)).toBe(false);
    }

    const circular: Record<string, unknown> = {};
    circular.self = circular;
    expect(validateSetting('accountPlanLimits', circular)).toBe(false);
    expect(parseSetting('accountPlanLimits', circular)).toBeNull();
  });

  it('accepts only folder and cloud for syncTransport', () => {
    for (const transport of ['folder', 'cloud'] as const) {
      expect(parseSetting('syncTransport', transport)).toBe(transport);
      expect(parseSetting('syncTransport', ` ${transport} `)).toBe(transport);
      expect(validateSetting('syncTransport', transport)).toBe(true);
      expect(validateSetting('syncTransport', ` ${transport} `)).toBe(true);
    }

    for (const raw of ['', 's3', 'FOLDER', null, undefined, 1, true, {}]) {
      expect(parseSetting('syncTransport', raw)).toBe('folder');
      expect(validateSetting('syncTransport', raw)).toBe(false);
    }
  });

  it('migrates legacy remote and both syncTransport values to cloud on read only', () => {
    expect(parseSetting('syncTransport', 'cloud')).toBe('cloud');
    expect(parseSetting('syncTransport', 'folder')).toBe('folder');
    expect(parseSetting('syncTransport', 'remote')).toBe('cloud');
    expect(parseSetting('syncTransport', 'both')).toBe('cloud');
    expect(parseSetting('syncTransport', ' remote ')).toBe('cloud');
    expect(parseSetting('syncTransport', ' both ')).toBe('cloud');

    for (const raw of ['', 's3', 'REMOTE', 'BOTH', null, undefined, 1, true, {}]) {
      expect(parseSetting('syncTransport', raw)).toBe('folder');
      expect(validateSetting('syncTransport', raw)).toBe(false);
    }
    for (const raw of ['remote', 'both', ' remote ', ' both ', 'REMOTE', 'BOTH']) {
      expect(validateSetting('syncTransport', raw)).toBe(false);
    }
    expect(validateSetting('syncTransport', 'cloud')).toBe(true);
    expect(validateSetting('syncTransport', 'folder')).toBe(true);
    expect(validateSetting('syncTransport', ' cloud ')).toBe(true);
    expect(validateSetting('syncTransport', ' folder ')).toBe(true);
  });

  it('defaults beaverAccountServerUrl to the existing default server url', () => {
    expect(defaultSettings().beaverAccountServerUrl).toBe(EXPECTED_SERVER_URL);
    expect(validateSetting('beaverAccountServerUrl', EXPECTED_SERVER_URL)).toBe(true);
  });

  it('trims surrounding whitespace and trailing slashes from beaverAccountServerUrl', () => {
    expect(
      parseSetting('beaverAccountServerUrl', '  https://sync.example.com/  ')
    ).toBe('https://sync.example.com');
    expect(
      parseSetting('beaverAccountServerUrl', 'https://sync.example.com///')
    ).toBe('https://sync.example.com');
    expect(parseSetting('beaverAccountServerUrl', 'http://localhost:4000/')).toBe(
      'http://localhost:4000'
    );
    expect(parseSetting('beaverAccountServerUrl', 'https://example.com/base/')).toBe(
      'https://example.com/base'
    );
    expect(parseSetting('beaverAccountServerUrl', 'https://example.com')).toBe(
      'https://example.com'
    );
  });

  it('rejects invalid or non-http(s) account server urls', () => {
    const invalid = [
      '',
      '   ',
      '/',
      'not-a-url',
      'example.com',
      'ftp://example.com',
      'javascript:alert(1)',
      'file:///tmp/x',
      'https://exa mple.com',
      null,
      undefined,
      42,
      true,
      {},
    ];

    for (const raw of invalid) {
      expect(parseSetting('beaverAccountServerUrl', raw)).toBe(EXPECTED_SERVER_URL);
      expect(validateSetting('beaverAccountServerUrl', raw)).toBe(false);
    }

    expect(validateSetting('beaverAccountServerUrl', 'https://example.com')).toBe(true);
    expect(validateSetting('beaverAccountServerUrl', 'http://localhost:4000')).toBe(true);
    expect(validateSetting('beaverAccountServerUrl', '  https://example.com/  ')).toBe(true);
    expect(validateSetting('beaverAccountServerUrl', 'https://example.com/base///')).toBe(
      true
    );
  });
});
