import { noteDateEpoch } from '@/utils/note/timestamps.js';

const cache = new WeakMap();
const DATE_KEYS = new Set(['createdAt', 'updatedAt']);

/** Sort objects by key, cached on array reference plus key/order. Pinia getters return fresh array on change, so hit is O(1). */
export function memoizedSort({ data, key, order = 'asc' }) {
  if (!Array.isArray(data)) return data;

  const cacheKey = `${key}:${order}`;
  const entry = cache.get(data);
  if (entry !== undefined && entry.cacheKey === cacheKey) {
    return entry.items;
  }

  const isDate = DATE_KEYS.has(key);
  const sorted = data.slice().sort((a, b) => {
    // A date arrives in seconds, microseconds or as a numeric string from
    // older imports; comparing those raw puts a seconds value in 1970 and a
    // numeric string before every number, so the newest-first list was wrong
    // for exactly the notes H-2/H-5 flagged (C-70 normalized only the card).
    const varA = isDate ? noteDateEpoch(a[key]) : a[key];
    const varB = isDate ? noteDateEpoch(b[key]) : b[key];

    if (varA == null && varB == null) return 0;
    if (varA == null) return 1;
    if (varB == null) return -1;

    let comparison = 0;
    if (typeof varA === 'string') {
      comparison = varA.localeCompare(varB);
    } else {
      comparison = varA > varB ? 1 : varA < varB ? -1 : 0;
    }

    return order === 'desc' ? -comparison : comparison;
  });

  cache.set(data, { cacheKey, items: sorted });
  return sorted;
}
