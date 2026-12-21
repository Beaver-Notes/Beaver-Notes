import { beforeEach, describe, expect, it, vi } from 'vitest';

const { getStoredValue, setStoredValue } = vi.hoisted(() => ({
  getStoredValue: vi.fn(),
  setStoredValue: vi.fn(),
}));

vi.mock('@/lib/native/storage', () => ({
  getStoredValue,
  setStoredValue,
}));

import { readSettingRow, writeSettingRow } from '@/lib/settings-storage';

describe('settings-storage adapter', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  describe('readSettingRow', () => {
    it('reads from the settings store under the storage key', async () => {
      getStoredValue.mockResolvedValue('dark');

      await expect(readSettingRow('colorScheme')).resolves.toEqual({
        found: true,
        value: 'dark',
      });
      expect(getStoredValue).toHaveBeenCalledTimes(1);
      const [storeName, key, def] = getStoredValue.mock.calls[0];
      expect(storeName).toBe('settings');
      expect(key).toBe('colorScheme');
      expect(typeof def).toBe('string');
      expect(def).not.toBe('dark');
      expect(setStoredValue).not.toHaveBeenCalled();
    });

    it('reports a missing row when native returns the sentinel', async () => {
      getStoredValue.mockImplementation(
        async (_name: string, _key: string, def: unknown) => def
      );

      await expect(readSettingRow('theme')).resolves.toEqual({
        found: false,
        value: undefined,
      });

      const sentinel = getStoredValue.mock.calls[0][2];
      expect(typeof sentinel).toBe('string');
      expect(sentinel.length).toBeGreaterThan(0);
      expect(setStoredValue).not.toHaveBeenCalled();
    });

    it('returns falsy stored values as found', async () => {
      for (const value of [false, 0, '', null]) {
        getStoredValue.mockResolvedValueOnce(value);
        await expect(readSettingRow('syncPath')).resolves.toEqual({
          found: true,
          value,
        });
      }
    });

    it('propagates native read failures', async () => {
      getStoredValue.mockRejectedValue(new Error('kv offline'));

      await expect(readSettingRow('theme')).rejects.toThrow('kv offline');
      expect(setStoredValue).not.toHaveBeenCalled();
    });
  });

  describe('writeSettingRow', () => {
    it('writes to the settings store under the storage key', async () => {
      setStoredValue.mockResolvedValue(undefined);

      await expect(
        writeSettingRow('accountPlanLimits', { plan: 'pro' })
      ).resolves.toBeUndefined();
      expect(setStoredValue).toHaveBeenCalledTimes(1);
      expect(setStoredValue).toHaveBeenCalledWith(
        'settings',
        'accountPlanLimits',
        { plan: 'pro' }
      );
      expect(getStoredValue).not.toHaveBeenCalled();
    });

    it('propagates native write failures', async () => {
      setStoredValue.mockRejectedValue(new Error('disk full'));

      await expect(writeSettingRow('theme', 'dark')).rejects.toThrow(
        'disk full'
      );
    });
  });
});
