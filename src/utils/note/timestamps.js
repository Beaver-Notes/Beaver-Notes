/**
 * Epoch timestamps as they arrive from other sources: seconds, milliseconds or
 * microseconds, sometimes as a numeric *string*.
 *
 * A note whose timestamp is in seconds is read as milliseconds, which lands in
 * 1970 and reads "57 years ago" in the list (C-25 for imports, C-63 for the
 * cloud meta path). Anything below 1e11 cannot be milliseconds for a real date
 * (1e11 ms is 1973), so it is seconds; anything at or above 1e14 is
 * microseconds.
 *
 * Lives here, not in the import helpers, so the note store can normalize at
 * hydration without importing the import machinery (and its cycle back into
 * `note/serializer.js`).
 */
const U32_PERIOD = 0x1_0000_0000;
const FUTURE_SKEW_MS = 5 * 60 * 1000;

/**
 * Recover a millisecond timestamp whose high 32 bits were dropped.
 *
 * A 13-digit millisecond epoch kept in an unsigned 32-bit integer becomes its
 * low 32 bits (for 2026-12-16: 1797428581421 -> 2132251693). That is in the
 * seconds range, so the normalizer multiplied it by 1000 again and the note read
 * as 2037 ("in 11 years") while the iPhone, holding the untruncated value, read
 * "34 minutes ago". Milliseconds after the truncation are below 2^32 and the
 * genuine seconds reading is in the future: only that shape is recovered.
 *
 * The high bits are reconstructed from the current clock (2^32 ms = 49.7 days),
 * so this recovers a note from the last 49.7 days exactly. `null` means the
 * value is not this shape and must be left to the normal seconds/ms/us rules.
 */
export function recoverTruncatedEpoch(value, now = Date.now()) {
  const numeric = typeof value === 'number' ? value : Number(value);
  if (!Number.isFinite(numeric) || numeric <= 0 || numeric > 0xffff_ffff) {
    return null;
  }
  // A genuine seconds value for a recent note is not in the future. Leave past
  // values alone: they can be real seconds from imports, not truncated ms.
  if (numeric * 1000 <= now + FUTURE_SKEW_MS) return null;
  const candidate =
    numeric + Math.floor((now - numeric) / U32_PERIOD) * U32_PERIOD;
  if (
    candidate <= Date.UTC(2020, 0, 1) ||
    candidate > now + FUTURE_SKEW_MS
  ) {
    return null;
  }
  return candidate;
}

export function normalizeTimestamp(value) {
  const numeric = typeof value === 'number' ? value : Number(value);
  if (!Number.isFinite(numeric)) return NaN;
  const recovered = recoverTruncatedEpoch(numeric);
  if (recovered !== null) return recovered;
  const magnitude = Math.abs(numeric);
  if (magnitude < 1e11) return numeric * 1000;
  if (magnitude >= 1e14) return Math.round(numeric / 1000);
  return numeric;
}

export function parseDateValue(value) {
  if (!value) return Date.now();
  if (typeof value === 'number' || /^\d+(\.\d+)?$/.test(String(value).trim())) {
    const normalized = normalizeTimestamp(value);
    if (Number.isFinite(normalized)) return normalized;
  }
  const timestamp = Date.parse(value);
  return Number.isNaN(timestamp) ? Date.now() : timestamp;
}

/**
 * Normalize a value that is supposed to be a real date.
 *
 * `normalizeTimestamp` treats every magnitude below 1e11 as seconds, which is
 * right for a real timestamp and wrong for a synthetic one (a counter, or `0`
 * standing for "unset"): those are left untouched, so a sentinel stays a
 * sentinel while a real seconds value still becomes milliseconds (C-63).
 */
export function normalizeEpochTimestamp(value) {
  const numeric = typeof value === 'number' ? value : Number(value);
  if (!Number.isFinite(numeric) || Math.abs(numeric) < 1e9) return value;
  return normalizeTimestamp(numeric);
}

/**
 * A note's date for the UI, or null when it carries none.
 *
 * The stored meta arrives in every shape an older build or an import wrote:
 * seconds, milliseconds, microseconds, a numeric string, `0`, or nothing at
 * all. `dayjs(raw).fromNow()` turns each of them into a date a user reads:
 * 1970 ("57 years ago") for seconds or `0`, "in 56847 years" for
 * microseconds, "226 years ago" for a numeric string, and "a few seconds ago"
 * for `undefined` (measured 2026-12-12 on the user's own vault, where cards
 * showed all four). Normalize here, and treat a sentinel as "no date" rather
 * than as 1970.
 */
export function noteDateEpoch(value) {
  if (value === null || value === undefined || value === '') return null;
  const numeric =
    typeof value === 'number' ? value : Number(String(value).trim());
  if (!Number.isFinite(numeric)) return null;
  if (Math.abs(numeric) < 1e9) return null;
  return normalizeTimestamp(numeric);
}
