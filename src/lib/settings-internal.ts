import {
  INTERNAL_SETTING_KEYS,
  SETTINGS_SCHEMA,
  parseSetting,
  validateSetting,
} from './settings-schema';
import type { InternalSettingKey, SettingsValues } from './settings-schema';
import { readSettingRow, writeSettingRow } from './settings-storage';

function assertInternalKey(key: InternalSettingKey): void {
  if (!INTERNAL_SETTING_KEYS.includes(key)) {
    throw new Error(`Not an internal setting: ${String(key)}`);
  }
}

export async function getInternalSetting<K extends InternalSettingKey>(
  key: K
): Promise<SettingsValues[K]> {
  assertInternalKey(key);
  const { value } = await readSettingRow(SETTINGS_SCHEMA[key].storageKey);
  // Missing or invalid rows fall back to the default in memory, never a write.
  return parseSetting(key, value);
}

export async function setInternalSetting<K extends InternalSettingKey>(
  key: K,
  value: SettingsValues[K]
): Promise<SettingsValues[K]> {
  assertInternalKey(key);
  if (!validateSetting(key, value)) {
    throw new Error(`Invalid value for internal setting: ${key}`);
  }
  await writeSettingRow(SETTINGS_SCHEMA[key].storageKey, value);
  return value;
}
