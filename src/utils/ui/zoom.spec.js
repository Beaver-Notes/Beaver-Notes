import { describe, expect, it } from 'vitest';
import { clampZoomLevel } from './zoom.js';

describe('zoom helpers', () => {
  it('clamps zoom to the supported range with a fallback for non-numbers', () => {
    expect(clampZoomLevel(0.1)).toBe(0.5);
    expect(clampZoomLevel(9)).toBe(3.0);
    expect(clampZoomLevel(1.2)).toBe(1.2);
    expect(clampZoomLevel('1.4')).toBe(1.4);
    expect(clampZoomLevel('not-a-number', 1.0)).toBe(1.0);
    expect(clampZoomLevel(Number.NaN)).toBe(1.0);
  });
});
