import { beforeEach, describe, expect, it, vi } from 'vitest';
import { reactive } from 'vue';

const h = vi.hoisted(() => ({
  values: null,
  set: vi.fn(),
  nativeGet: vi.fn(),
  nativeSet: vi.fn(),
  nativeDelete: vi.fn(),
}));

vi.mock('@/store/settings', () => ({
  useSettingsStore: () => ({
    get values() {
      return h.values;
    },
    set: h.set,
  }),
}));

// path.js must not read or write the raw native store, nor localStorage.
vi.mock('@/lib/native/storage', () => ({
  getStoredValue: h.nativeGet,
  setStoredValue: h.nativeSet,
  deleteStoredValue: h.nativeDelete,
}));

vi.mock('@/lib/sync-preference', () => ({
  effectiveSyncFolder: vi.fn(),
  ensureSyncParentFolderLoaded: async () => '',
  syncParentFolderPath: { value: '' },
}));

import { getSyncPath, setSyncPath } from '../path.js';

beforeEach(() => {
  vi.clearAllMocks();
  localStorage.clear();
  h.values = reactive({ syncPath: '' });
  h.set.mockImplementation(async (key, value) => {
    h.values[key] = value;
  });
});

describe('store-backed sync path', () => {
  it('reads the sync path from the settings store values', async () => {
    h.values.syncPath = '/synced/folder';

    await expect(getSyncPath()).resolves.toBe('/synced/folder');
    expect(h.nativeGet).not.toHaveBeenCalled();
    expect(localStorage.length).toBe(0);
  });

  it('writes through the store action and trims the path', async () => {
    await expect(setSyncPath('  /chosen/folder  ')).resolves.toBe('/chosen/folder');

    expect(h.set).toHaveBeenCalledTimes(1);
    expect(h.set).toHaveBeenCalledWith('syncPath', '/chosen/folder');
    expect(h.nativeSet).not.toHaveBeenCalled();
    expect(h.nativeDelete).not.toHaveBeenCalled();
    expect(localStorage.length).toBe(0);
  });

  it('clears through the store action instead of deleting a raw row', async () => {
    h.values.syncPath = '/old';
    await expect(setSyncPath('')).resolves.toBe('');

    expect(h.set).toHaveBeenCalledWith('syncPath', '');
    expect(h.nativeDelete).not.toHaveBeenCalled();
  });

  it('propagates a native path rejection and leaves the store value unchanged', async () => {
    h.values.syncPath = '/approved';
    h.set.mockRejectedValueOnce(new Error('Path not allowed'));

    await expect(setSyncPath('/outside')).rejects.toThrow('Path not allowed');

    expect(h.set).toHaveBeenCalledWith('syncPath', '/outside');
    await expect(getSyncPath()).resolves.toBe('/approved');
    expect(localStorage.length).toBe(0);
  });
});
