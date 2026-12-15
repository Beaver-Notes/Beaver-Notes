import { describe, it, expect } from 'vitest';
import {
  REJOIN_BASE_MS,
  REJOIN_CAP_MS,
  rejoinDelayMs,
  shouldScheduleRejoin,
} from '@/lib/sync/rejoin-backoff';

// Finding C-69: with the relay unreachable the client retried a room forever and
// each attempt re-minted a ws-ticket. Measured on this machine 2026-12-12: 341
// rejoins and 203 "ws-ticket unavailable" lines in one instance's log, ~6s apart,
// because the delay flattened at 15s after a few attempts and nothing noticed the
// machine was offline.
describe('rejoin backoff', () => {
  it('doubles from one second', () => {
    expect(rejoinDelayMs(1)).toBe(1000);
    expect(rejoinDelayMs(2)).toBe(2000);
    expect(rejoinDelayMs(3)).toBe(4000);
    expect(rejoinDelayMs(4)).toBe(8000);
  });

  it('caps at a minute instead of flattening at 15 seconds', () => {
    expect(rejoinDelayMs(7)).toBe(REJOIN_CAP_MS);
    expect(rejoinDelayMs(20)).toBe(REJOIN_CAP_MS);
    expect(rejoinDelayMs(1000)).toBe(REJOIN_CAP_MS);
  });

  it('never exceeds the cap and never shrinks as attempts grow', () => {
    let previous = 0;
    for (let attempts = 1; attempts <= 40; attempts += 1) {
      const delay = rejoinDelayMs(attempts);
      expect(delay).toBeLessThanOrEqual(REJOIN_CAP_MS);
      expect(delay).toBeGreaterThanOrEqual(previous);
      previous = delay;
    }
  });

  it('starts at the base delay for a missing or nonsense attempt count', () => {
    expect(rejoinDelayMs(undefined)).toBe(REJOIN_BASE_MS);
    expect(rejoinDelayMs(0)).toBe(REJOIN_BASE_MS);
    expect(rejoinDelayMs(-3)).toBe(REJOIN_BASE_MS);
    expect(rejoinDelayMs(Number.NaN)).toBe(REJOIN_BASE_MS);
  });

  it('reaches the cap within seven attempts, so a dead relay costs a minute not 15 seconds', () => {
    expect(rejoinDelayMs(6)).toBe(32000);
    expect(rejoinDelayMs(7)).toBe(REJOIN_CAP_MS);
  });

  it('schedules an attempt only when the machine may have a network', () => {
    expect(shouldScheduleRejoin(true)).toBe(true);
    // A webview that does not report reachability must not disable rejoin.
    expect(shouldScheduleRejoin(undefined)).toBe(true);
    expect(shouldScheduleRejoin(false)).toBe(false);
  });
});
