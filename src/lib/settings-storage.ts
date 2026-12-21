import { getStoredValue, setStoredValue } from '@/lib/native/storage';

const STORE_NAME = 'settings';

// Unique string: native returns `def` when the row is absent, so a returned
// sentinel means "missing" without aliasing any value a user could have stored.
// storage.js defaults `def = null`, so TS infers null|undefined; native accepts any value.
const getRow = getStoredValue as (
  name: string,
  key: string,
  def?: unknown
) => unknown;

const MISSING = `__beaver_settings_missing__${Date.now()}_${Math.random()}`;

export async function readSettingRow(
  storageKey: string
): Promise<{ found: boolean; value: unknown }> {
  const value: unknown = await getRow(STORE_NAME, storageKey, MISSING);
  if (value === MISSING) return { found: false, value: undefined };
  return { found: true, value };
}

export async function writeSettingRow(
  storageKey: string,
  value: unknown
): Promise<void> {
  await setStoredValue(STORE_NAME, storageKey, value);
}
