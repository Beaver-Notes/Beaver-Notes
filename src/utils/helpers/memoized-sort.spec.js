import { describe, expect, it } from 'vitest';
import { memoizedSort } from './memoized-sort.js';

const notes = [
  { id: 'a', title: 'Zebra', updatedAt: 1795716337001 },
  { id: 'b', title: 'Apple', updatedAt: 1795716337002 },
  { id: 'c', title: 'Mango', updatedAt: 1795716337003 },
];

describe('memoizedSort', () => {
  it('returns a sorted array', () => {
    const sorted = memoizedSort({ data: notes, key: 'title', order: 'asc' });
    expect(sorted.map((n) => n.id)).toEqual(['b', 'c', 'a']);
  });

  it('skips re-sorting when the order is unchanged but data changed', () => {
    // 'c' changes updatedAt but keeps its title: the order is identical.
    // We should still return current objects (no stale data).
    memoizedSort({ data: notes, key: 'title', order: 'asc' });
    const changed = [...notes];
    changed[2] = { ...changed[2], updatedAt: 1795716337999 };
    const second = memoizedSort({ data: changed, key: 'title', order: 'asc' });
    expect(second.map((n) => n.id)).toEqual(['b', 'c', 'a']);
    expect(second[1].updatedAt).toBe(1795716337999); // current object, not stale
  });

  it('recomputes when a sort-relevant field changes order', () => {
    memoizedSort({ data: notes, key: 'title', order: 'asc' });
    const changed = [...notes];
    changed[0] = { ...changed[0], title: 'Ant' };
    const second = memoizedSort({ data: changed, key: 'title', order: 'asc' });
    expect(second.map((n) => n.id)).toEqual(['a', 'b', 'c']);
  });

  it('recomputes when the key or order changes', () => {
    memoizedSort({ data: notes, key: 'title', order: 'asc' });
    const second = memoizedSort({ data: notes, key: 'title', order: 'desc' });
    expect(second.map((n) => n.id)).toEqual(['a', 'c', 'b']);
  });

  it('does not collide different string values', () => {
    const data = [
      { id: 'a', title: 'ab' },
      { id: 'b', title: 'aa' },
    ];
    const sorted = memoizedSort({ data, key: 'title', order: 'asc' });
    expect(sorted.map((n) => n.id)).toEqual(['b', 'a']);
  });

  it('sorts numbers descending like sortArray', () => {
    const sorted = memoizedSort({ data: notes, key: 'updatedAt', order: 'desc' });
    expect(sorted.map((n) => n.id)).toEqual(['c', 'b', 'a']);
  });
  it('orders mixed date shapes by the real instant, newest first', () => {
    const data = [
      { id: 'seconds', createdAt: 1795716338 },
      { id: 'micros', createdAt: 1795716338105000 },
      { id: 'string', createdAt: '1795716339000' },
      { id: 'millis', createdAt: 1795716337000 },
    ];
    const sorted = memoizedSort({ data, key: 'createdAt', order: 'desc' });
    expect(sorted.map((n) => n.id)).toEqual([
      'string',
      'micros',
      'seconds',
      'millis',
    ]);
  });

  it('puts a sentinel date last in both directions, never in 1970', () => {
    const data = [
      { id: 'unset', createdAt: 0 },
      { id: 'older', createdAt: 1795716337000 },
      { id: 'newer', createdAt: '1795716339000' },
    ];
    expect(
      memoizedSort({ data, key: 'createdAt', order: 'desc' }).map((n) => n.id)
    ).toEqual(['newer', 'older', 'unset']);
    expect(
      memoizedSort({ data, key: 'createdAt', order: 'asc' }).map((n) => n.id)
    ).toEqual(['older', 'newer', 'unset']);
  });
});
