import { beforeEach, describe, expect, it, vi } from 'vitest';

const { getStoredValue, setStoredValue } = vi.hoisted(() => ({
  getStoredValue: vi.fn(),
  setStoredValue: vi.fn(),
}));

vi.mock('@/lib/native/storage', () => ({
  getStoredValue,
  setStoredValue,
}));

import {
  INTERNAL_SETTING_KEYS,
  SETTINGS_SCHEMA,
  defaultSettings,
} from '@/lib/settings-schema';
import type { InternalSettingKey } from '@/lib/settings-schema';
import {
  getInternalSetting,
  setInternalSetting,
} from '@/lib/settings-internal';

// Native storage answers with the `def` argument when the row is absent.
function mockMissingRow() {
  getStoredValue.mockImplementation(
    async (_name: string, _key: string, def: unknown) => def
  );
}

function mockStoredRow(value: unknown) {
  getStoredValue.mockResolvedValue(value);
}

describe('settings-internal API', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mockMissingRow();
    setStoredValue.mockResolvedValue(undefined);
  });

  describe('getInternalSetting', () => {
    it('reads each internal key from its schema storage key', async () => {
      const expected: Array<[InternalSettingKey, string]> = [
        ['accountPlanLimits', 'accountPlanLimits'],
        ['vaultJoinDeclinedPath', 'vaultJoinDeclinedPath'],
        ['strandedRepairDone', 'stranded_repair_done'],
        ['legacyTimestampsRepairDone', 'legacy_timestamps_repair_done'],
        ['previewBackfillDone', 'preview_backfill_done'],
        ['syncPreferenceMigrated', 'sync_preference_migrated'],
        ['legacyImportRecoveryDismissed', 'legacy_import_recovery_dismissed'],
      ];
      expect(expected.map(([key]) => key).sort()).toEqual(
        [...INTERNAL_SETTING_KEYS].sort()
      );

      for (const [key, storageKey] of expected) {
        vi.clearAllMocks();
        mockMissingRow();
        await getInternalSetting(key);
        expect(getStoredValue).toHaveBeenCalledTimes(1);
        expect(getStoredValue.mock.calls[0][0]).toBe('settings');
        expect(getStoredValue.mock.calls[0][1]).toBe(storageKey);
        expect(storageKey).toBe(SETTINGS_SCHEMA[key].storageKey);
      }
    });

    it('returns defaults in memory when rows are missing and never writes', async () => {
      const defaults = defaultSettings();

      for (const key of INTERNAL_SETTING_KEYS) {
        mockMissingRow();
        await expect(getInternalSetting(key)).resolves.toEqual(defaults[key]);
      }
      expect(setStoredValue).not.toHaveBeenCalled();
    });

    it('returns defaults in memory for invalid stored values and never writes', async () => {
      const defaults = defaultSettings();

      mockStoredRow('maybe');
      await expect(getInternalSetting('strandedRepairDone')).resolves.toBe(
        false
      );
      expect(setStoredValue).not.toHaveBeenCalled();

      mockStoredRow('{not json');
      await expect(getInternalSetting('accountPlanLimits')).resolves.toBeNull();
      expect(setStoredValue).not.toHaveBeenCalled();

      for (const key of [
        'strandedRepairDone',
        'legacyTimestampsRepairDone',
        'previewBackfillDone',
        'vaultJoinDeclinedPath',
        'accountPlanLimits',
      ] as const) {
        mockStoredRow(42);
        await expect(getInternalSetting(key)).resolves.toEqual(defaults[key]);
      }
      expect(setStoredValue).not.toHaveBeenCalled();
    });

    it('reads legacy repair rows stored under their own names', async () => {
      mockStoredRow(true);
      await expect(getInternalSetting('strandedRepairDone')).resolves.toBe(
        true
      );
      expect(getStoredValue.mock.calls[0][1]).toBe('stranded_repair_done');

      mockStoredRow('true');
      await expect(
        getInternalSetting('legacyTimestampsRepairDone')
      ).resolves.toBe(true);
      expect(getStoredValue.mock.calls[1][1]).toBe(
        'legacy_timestamps_repair_done'
      );

      mockStoredRow(false);
      await expect(getInternalSetting('previewBackfillDone')).resolves.toBe(
        false
      );
      expect(getStoredValue.mock.calls[2][1]).toBe('preview_backfill_done');
      expect(setStoredValue).not.toHaveBeenCalled();
    });

    it('reads accountPlanLimits stored as an object or a JSON string', async () => {
      const limits = { plan: 'pro', maxWorkspaces: 10, nested: { a: [1] } };

      mockStoredRow(limits);
      await expect(getInternalSetting('accountPlanLimits')).resolves.toEqual(
        limits
      );

      mockStoredRow(JSON.stringify(limits));
      await expect(getInternalSetting('accountPlanLimits')).resolves.toEqual(
        limits
      );

      mockStoredRow(null);
      await expect(getInternalSetting('accountPlanLimits')).resolves.toBeNull();
      expect(setStoredValue).not.toHaveBeenCalled();
    });

    it('propagates native read failures without writing', async () => {
      getStoredValue.mockRejectedValue(new Error('kv offline'));

      await expect(getInternalSetting('strandedRepairDone')).rejects.toThrow(
        'kv offline'
      );
      expect(setStoredValue).not.toHaveBeenCalled();
    });
  });

  describe('setInternalSetting', () => {
    it('validates then writes the mapped row and returns the persisted value', async () => {
      const limits = { plan: 'pro', maxWorkspaces: 10 };

      await expect(
        setInternalSetting('accountPlanLimits', limits)
      ).resolves.toBe(limits);
      expect(setStoredValue).toHaveBeenCalledTimes(1);
      expect(setStoredValue).toHaveBeenCalledWith(
        'settings',
        'accountPlanLimits',
        limits
      );

      await expect(
        setInternalSetting('strandedRepairDone', true)
      ).resolves.toBe(true);
      expect(setStoredValue).toHaveBeenLastCalledWith(
        'settings',
        'stranded_repair_done',
        true
      );

      await expect(
        setInternalSetting('legacyTimestampsRepairDone', true)
      ).resolves.toBe(true);
      expect(setStoredValue).toHaveBeenLastCalledWith(
        'settings',
        'legacy_timestamps_repair_done',
        true
      );

      await expect(
        setInternalSetting('previewBackfillDone', true)
      ).resolves.toBe(true);
      expect(setStoredValue).toHaveBeenLastCalledWith(
        'settings',
        'preview_backfill_done',
        true
      );

      await expect(
        setInternalSetting('vaultJoinDeclinedPath', '/vaults/a')
      ).resolves.toBe('/vaults/a');
      expect(setStoredValue).toHaveBeenLastCalledWith(
        'settings',
        'vaultJoinDeclinedPath',
        '/vaults/a'
      );

      expect(getStoredValue).not.toHaveBeenCalled();
    });

    it('rejects invalid values without calling native storage', async () => {
      await expect(
        setInternalSetting(
          'strandedRepairDone',
          'yes' as unknown as boolean
        )
      ).rejects.toThrow();
      await expect(
        setInternalSetting(
          'legacyTimestampsRepairDone',
          1 as unknown as boolean
        )
      ).rejects.toThrow();
      await expect(
        setInternalSetting('previewBackfillDone', null as unknown as boolean)
      ).rejects.toThrow();
      await expect(
        setInternalSetting(
          'vaultJoinDeclinedPath',
          42 as unknown as string
        )
      ).rejects.toThrow();
      await expect(
        setInternalSetting('accountPlanLimits', [] as unknown as null)
      ).rejects.toThrow();
      await expect(
        setInternalSetting(
          'accountPlanLimits',
          'pro' as unknown as Record<string, unknown>
        )
      ).rejects.toThrow();

      expect(setStoredValue).not.toHaveBeenCalled();
    });

    it('accepts null for accountPlanLimits and clears the cached plan', async () => {
      await expect(
        setInternalSetting('accountPlanLimits', null)
      ).resolves.toBeNull();
      expect(setStoredValue).toHaveBeenCalledWith(
        'settings',
        'accountPlanLimits',
        null
      );
    });

    it('propagates native write failures', async () => {
      setStoredValue.mockRejectedValue(new Error('disk full'));

      await expect(
        setInternalSetting('strandedRepairDone', true)
      ).rejects.toThrow('disk full');
    });
  });
});
