import { describe, expect, it } from 'vitest';
import { noteDateEpoch } from '@/utils/note/timestamps.js';

// C-70, measured 2026-12-12 on the user's own vault: cards showed 1970 for
// some notes, "in 56847 years" for others and "a few seconds ago" for notes
// that had no date at all. Each shape below is one of those cards, checked
// against what `dayjs(raw).fromNow()` reported before this helper existed.
describe('noteDateEpoch', () => {
  it('keeps a millisecond epoch as it is', () => {
    expect(noteDateEpoch(1795716338105)).toBe(1795716338105);
  });

  it('reads a seconds epoch as seconds instead of 1970', () => {
    expect(noteDateEpoch(1795716338)).toBe(1795716338000);
    expect(noteDateEpoch(1795716338)).toBeGreaterThan(1e12);
  });

  it('reads a microsecond epoch as milliseconds instead of year 58000', () => {
    expect(noteDateEpoch(1795716338105000)).toBe(1795716338105);
  });

  it('reads a numeric string, which dayjs turned into 226 years ago', () => {
    expect(noteDateEpoch('1795716338105')).toBe(1795716338105);
    expect(noteDateEpoch(' 1795716338 ')).toBe(1795716338000);
  });

  it('treats a sentinel, a counter or an empty value as no date', () => {
    expect(noteDateEpoch(0)).toBeNull();
    expect(noteDateEpoch(7)).toBeNull();
    expect(noteDateEpoch(-1)).toBeNull();
    expect(noteDateEpoch('')).toBeNull();
    expect(noteDateEpoch(null)).toBeNull();
    expect(noteDateEpoch(undefined)).toBeNull();
  });

  it('treats an unparseable value as no date rather than today', () => {
    expect(noteDateEpoch(Number.NaN)).toBeNull();
    expect(noteDateEpoch('not a date')).toBeNull();
    expect(noteDateEpoch({})).toBeNull();
  });
});
