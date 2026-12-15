import { beforeEach, describe, expect, it, vi } from 'vitest';

const state = vi.hoisted(() => ({ writes: [], applied: [] }));

vi.mock('@/lib/settings', () => ({
  getSettingSync: () => '1.20',
  setSetting: (key, value) => {
    state.writes.push([key, value]);
    return Promise.resolve();
  },
}));
vi.mock('@/lib/native/app', () => ({
  setZoomLevel: (level) => {
    state.applied.push(level);
    return Promise.resolve();
  },
}));

import {
  applyStoredZoomLevel,
  getStoredZoomLevel,
  setStoredZoomLevel,
} from '../zoom.js';

// The entry point applies the stored zoom before the settings namespace
// resolves, so the value it reads is the default: persisting it there reset the
// user's zoom to 1.00 on every launch (C-61).
describe('the boot zoom never writes back', () => {
  beforeEach(() => {
    state.writes = [];
    state.applied = [];
  });

  it('applies the stored level without persisting it', async () => {
    expect(getStoredZoomLevel()).toBe(1.2);
    await applyStoredZoomLevel(getStoredZoomLevel());

    expect(state.applied).toEqual([1.2]);
    expect(state.writes).toEqual([]);
  });

  it('persists a user choice', async () => {
    await setStoredZoomLevel(1.2);

    expect(state.applied).toEqual([1.2]);
    expect(state.writes).toEqual([['zoomLevel', '1.20']]);
  });
});
