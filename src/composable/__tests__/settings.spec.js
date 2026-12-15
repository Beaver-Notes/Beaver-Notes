import { describe, expect, it, vi, beforeEach, afterEach } from 'vitest';

const storageGet = vi.fn();
const storageSet = vi.fn();
const storageDelete = vi.fn();
const vaultCtl = vi.hoisted(() => ({ configured: false }));

vi.mock('@/utils/crypto/encryption.js', () => ({
  encryptionIsConfigured: vi.fn(async () => vaultCtl.configured),
}));

vi.mock('@/lib/tauri-bridge', () => ({
  backend: {
    invoke: vi.fn((channel, payload) => {
      if (channel === 'storage:get') return storageGet(payload);
      if (channel === 'storage:set') return storageSet(payload?.key, payload?.value);
      if (channel === 'storage:delete') return storageDelete(payload?.key);
      return null;
    }),
  },
}));

import {
  getSetting,
  getSettingSync,
  hasCompletedOnboarding,
  hydrateSettingsStore,
  invalidateSettingMirrors,
  SETTINGS_RECOVERY_MARKER,
  setSetting,
  setSettingsMirrorNamespace,
} from '@/lib/settings.js';

describe('getSetting localStorage fast path', () => {
  beforeEach(() => {
    storageGet.mockReset();
    storageSet.mockReset();
    localStorage.clear();
  });

  afterEach(() => {
    localStorage.clear();
  });

  it('returns the mirrored value from localStorage without an IPC read', async () => {
    localStorage.setItem('theme', 'dark');
    const value = await getSetting('theme');

    expect(value).toBe('dark');
    expect(storageGet).not.toHaveBeenCalled();
  });

  it('falls back to storage when the value is not mirrored', async () => {
    storageGet.mockResolvedValue('light');
    const value = await getSetting('theme');

    expect(value).toBe('light');
    expect(storageGet).toHaveBeenCalled();
  });

  it('writes the default back when storage has no value', async () => {
    storageGet.mockResolvedValue(null);
    const value = await getSetting('theme');

    expect(value).toBe('system');
    expect(storageSet).toHaveBeenCalledWith('theme', 'system');
  });

  it('parses mirrored boolean values', async () => {
    localStorage.setItem('collapsibleHeading', 'false');
    const value = await getSetting('collapsibleHeading');
    expect(value).toBe(false);
  });

  it('still returns correct values via getSettingSync', () => {
    expect(getSettingSync('theme')).toBe('system');
    localStorage.setItem('theme', 'dark');
    expect(getSettingSync('theme')).toBe('dark');
  });
});

describe('hasCompletedOnboarding', () => {
  beforeEach(() => {
    storageGet.mockReset();
    storageSet.mockReset();
    localStorage.clear();
    vaultCtl.configured = false;
  });

  afterEach(() => {
    localStorage.clear();
    vaultCtl.configured = false;
  });

  it('accepts a configured vault when the settings store is corrupt', async () => {
    storageGet.mockRejectedValue(new Error('corrupt settings store'));
    vaultCtl.configured = true;

    await expect(hasCompletedOnboarding()).resolves.toBe(true);
  });

  it('keeps a fresh install out of the app', async () => {
    storageGet.mockResolvedValue(null);
    vaultCtl.configured = false;

    await expect(hasCompletedOnboarding()).resolves.toBe(false);
  });

  it('honors the stored flag without consulting the vault', async () => {
    localStorage.setItem('onboardingCompleted', 'true');

    await expect(hasCompletedOnboarding()).resolves.toBe(true);
    expect(storageGet).not.toHaveBeenCalled();
  });
});

describe('invalidateSettingMirrors', () => {
  beforeEach(() => {
    storageGet.mockReset();
    storageSet.mockReset();
    localStorage.clear();
  });

  afterEach(() => {
    localStorage.clear();
  });

  it('removes the mirror so a subsequent getSetting performs an IPC read from the pool', async () => {
    localStorage.setItem('color-scheme', 'light');
    storageGet.mockResolvedValue('dark');

    await invalidateSettingMirrors(['colorScheme']);
    const value = await getSetting('colorScheme');

    expect(value).toBe('dark');
    expect(storageGet).toHaveBeenCalled();
  });

  it('leaves a stale mirror short-circuiting getSetting when not invalidated', async () => {
    localStorage.setItem('color-scheme', 'light');
    storageGet.mockResolvedValue('dark');

    const value = await getSetting('colorScheme');

    expect(value).toBe('light');
    expect(storageGet).not.toHaveBeenCalled();
  });
});


// Boot reads run before `app:directory` answers, so the mirror namespace is the
// empty placeholder for the first ticks of every launch. Without re-mirroring,
// the values the user changed live under the instance namespace while the
// session reads the placeholder, and each restart looks like it lost them.
describe('settings mirror namespace', () => {
  const NAMESPACE = '/Users/me/Library/Application Support/Beaver Notes';

  beforeEach(() => {
    storageGet.mockReset();
    storageSet.mockReset();
    invalidateSettingMirrors(['theme', 'colorScheme']);
    setSettingsMirrorNamespace('');
    localStorage.clear();
  });

  afterEach(() => {
    invalidateSettingMirrors(['theme', 'colorScheme']);
    setSettingsMirrorNamespace('');
    localStorage.clear();
  });

  it('re-mirrors values written before the namespace resolved', async () => {
    storageSet.mockResolvedValue(undefined);

    await setSetting('theme', 'dark');
    expect(localStorage.getItem('theme')).toBe('dark');

    setSettingsMirrorNamespace(NAMESPACE);

    expect(localStorage.getItem(`${NAMESPACE}::theme`)).toBe('dark');
    expect(getSettingSync('theme')).toBe('dark');
  });

  it('re-mirrors hydrated values into the instance namespace', async () => {
    storageGet.mockImplementation(async ({ key }) =>
      key === 'colorScheme' ? 'blue' : null,
    );

    const hydrated = await hydrateSettingsStore(['colorScheme']);
    expect(hydrated.colorScheme).toBe('blue');

    setSettingsMirrorNamespace(NAMESPACE);

    expect(localStorage.getItem(`${NAMESPACE}::color-scheme`)).toBe('blue');
    expect(getSettingSync('colorScheme')).toBe('blue');
  });

  it('hydrates from the store even when the mirror holds a stale value', async () => {
    localStorage.setItem('color-scheme', 'light');
    storageGet.mockImplementation(async ({ key }) =>
      key === 'colorScheme' ? 'purple' : null,
    );

    const hydrated = await hydrateSettingsStore(['colorScheme']);

    expect(hydrated.colorScheme).toBe('purple');
    expect(getSettingSync('colorScheme')).toBe('purple');
  });
});

// AP-10/C-65: a settings store the backend cannot open ("file is not a database")
// rejects every read and write. Settings must keep working from the device's
// mirror instead of booting the app on defaults and losing every change.
describe('a settings store that cannot be read', () => {
  const corruption = new Error('file is not a database');

  beforeEach(() => {
    storageGet.mockReset();
    storageSet.mockReset();
    storageGet.mockRejectedValue(corruption);
    storageSet.mockRejectedValue(corruption);
    localStorage.clear();
  });

  afterEach(() => {
    localStorage.clear();
  });

  it('hydrates from the mirrored value instead of the default', async () => {
    localStorage.setItem('theme', 'dark');

    const hydrated = await hydrateSettingsStore(['theme']);

    expect(hydrated.theme).toBe('dark');
    expect(storageGet).toHaveBeenCalled();
  });

  it('keeps a change the user makes, and does not reject the write', async () => {
    await expect(setSetting('theme', 'dark')).resolves.toBe('dark');

    expect(localStorage.getItem('theme')).toBe('dark');
    expect(getSettingSync('theme')).toBe('dark');
  });

  it('answers with the default instead of throwing on a read', async () => {
    await expect(getSetting('theme')).resolves.toBe('system');
  });

  it('keeps a one-time repair marker through the mirror, so the repair does not repeat', async () => {
    // C-83: the markers were written raw, so a store that lost one read back
    // as "not done" and the repair ran again on every launch.
    await expect(setSetting('stranded_repair_done', true)).resolves.toBe(true);

    await expect(getSetting('stranded_repair_done')).resolves.toBe(true);
    expect(getSettingSync('stranded_repair_done')).toBe(true);
  });

  it('stores the marker under the key the older builds wrote', async () => {
    await setSetting('legacy_timestamps_repair_done', true);

    const written = storageSet.mock.calls.map((call) => call[0]);
    expect(written).toContain('legacy_timestamps_repair_done');
  });

  it('finds the value the data-dir namespace holds, before the namespace is applied', async () => {
    localStorage.setItem('/data/session::theme', 'dark');

    const hydrated = await hydrateSettingsStore(['theme']);

    expect(hydrated.theme).toBe('dark');
  });
});

// C-65: the native guard quarantines a corrupt settings store and opens a fresh
// one with a recovery marker. Hydration must put the mirrored values back into
// that store instead of writing defaults over them, and remove the marker.
describe('recovering a corrupt settings store', () => {
  const backupPath = '/data/workspaces/default/settings.db.corrupt-1797331366823';

  beforeEach(() => {
    storageGet.mockReset();
    storageSet.mockReset();
    storageDelete.mockReset();
    localStorage.clear();
    invalidateSettingMirrors([
      'theme',
      'selectedLanguage',
      'onboardingCompleted',
      'colorScheme',
    ]);
    setSettingsMirrorNamespace('');
    storageGet.mockImplementation(async ({ key }) =>
      key === SETTINGS_RECOVERY_MARKER ? backupPath : null,
    );
    storageSet.mockResolvedValue(undefined);
    storageDelete.mockResolvedValue(undefined);
  });

  afterEach(() => {
    localStorage.clear();
  });

  it('writes the mirrored values into the fresh store and clears the marker', async () => {
    localStorage.setItem('/data/session::theme', 'dark');
    localStorage.setItem('/data/session::selectedLanguage', 'it');
    localStorage.setItem('/data/session::onboardingCompleted', 'true');

    const hydrated = await hydrateSettingsStore();

    expect(hydrated.theme).toBe('dark');
    expect(hydrated.selectedLanguage).toBe('it');
    expect(hydrated.onboardingCompleted).toBe(true);
    expect(storageSet).toHaveBeenCalledWith('theme', 'dark');
    expect(storageSet).toHaveBeenCalledWith('selectedLanguage', 'it');
    expect(storageSet).toHaveBeenCalledWith('onboardingCompleted', true);
    expect(storageDelete).toHaveBeenCalledWith(SETTINGS_RECOVERY_MARKER);
    expect(getSettingSync('theme')).toBe('dark');
  });

  it('keeps the marker while restoring only part of the settings', async () => {
    localStorage.setItem('/data/session::theme', 'dark');

    const hydrated = await hydrateSettingsStore(['theme']);

    expect(hydrated.theme).toBe('dark');
    expect(storageSet).toHaveBeenCalledWith('theme', 'dark');
    expect(storageDelete).not.toHaveBeenCalled();
  });

  it('uses defaults for keys that have no mirrored value yet', async () => {
    const hydrated = await hydrateSettingsStore(['theme']);

    expect(hydrated.theme).toBe('system');
    expect(storageSet).toHaveBeenCalledWith('theme', 'system');
  });

  it('records onboarding completion when a configured vault is the proof', async () => {
    vaultCtl.configured = true;
    storageGet.mockImplementation(async () => null);

    await expect(hasCompletedOnboarding()).resolves.toBe(true);

    expect(storageSet).toHaveBeenCalledWith('onboardingCompleted', true);
    vaultCtl.configured = false;
  });
});

// C-84: a settings write resolves its store when the native command runs, so a
// write started just before a workspace switch landed in the arriving
// workspace's settings. A switch waits for every write in flight first.
describe('a settings write in flight across a workspace switch', () => {
  let release = null;

  beforeEach(() => {
    storageSet.mockReset();
    storageGet.mockReset();
    localStorage.clear();
    release = null;
    storageSet.mockImplementation(
      () =>
        new Promise((resolve) => {
          release = resolve;
        }),
    );
  });

  afterEach(() => {
    localStorage.clear();
  });

  it('waits for the write before the switch can move the store', async () => {
    const { flushSettingsWrites } = await import('@/lib/settings');

    const write = setSetting('theme', 'dark');
    let flushed = false;
    const flush = flushSettingsWrites().then(() => {
      flushed = true;
    });

    await Promise.resolve();
    expect(flushed).toBe(false);

    release();
    await write;
    await flush;

    expect(flushed).toBe(true);
  });

  it('resolves at once when nothing is in flight', async () => {
    const { flushSettingsWrites } = await import('@/lib/settings');

    await expect(flushSettingsWrites()).resolves.toBeUndefined();
  });
});
