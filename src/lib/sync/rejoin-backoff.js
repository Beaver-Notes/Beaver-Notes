// Reconnect pacing for the collaboration rooms (finding C-69).
//
// `scheduleRejoin` retried a room forever: with the relay unreachable every
// attempt re-minted a ws-ticket (`/auth/ws-ticket`), logged four lines and ran
// again 15s later, for as long as the app stayed open (measured: 341 rejoins and
// 203 "ws-ticket unavailable" lines in one instance's log). Two things were
// wrong with it — a flat `1000 * attempts` that reached its ceiling in 15
// attempts and then hammered at that cadence indefinitely, and no notice that the
// machine was simply offline, where no retry can succeed.
//
// This module is the pure part: the delay for a given attempt, and whether an
// attempt is worth scheduling at all. Kept free of the websocket/provider state
// so it can be tested without a relay.

/// Longest wait between two attempts. A relay that stays unreachable is retried
/// once a minute — enough to recover within seconds of it coming back, without a
/// server round-trip (and a log line) every 15s for days.
export const REJOIN_CAP_MS = 60_000;

/// First attempt's wait; doubled per attempt up to [`REJOIN_CAP_MS`].
export const REJOIN_BASE_MS = 1_000;

/// Delay before rejoin attempt `attempts` (1-based). Exponential from
/// `REJOIN_BASE_MS`, capped: 1s, 2s, 4s, 8s, 16s, 32s, 60s, 60s…
export function rejoinDelayMs(attempts) {
  const n = Number(attempts);
  if (!Number.isFinite(n) || n < 1) return REJOIN_BASE_MS;
  // `2 ** n` overflows to Infinity long before the cap at realistic counts;
  // cap the exponent so the shift stays exact.
  const exponent = Math.min(Math.floor(n) - 1, 16);
  return Math.min(REJOIN_BASE_MS * 2 ** exponent, REJOIN_CAP_MS);
}

/// Whether to schedule a rejoin now. `online` is `navigator.onLine`, which the
/// caller passes so this stays testable: while the machine has no network every
/// attempt fails before it reaches the relay, so wait for the `online` event
/// instead of burning tickets. `undefined` (a webview that does not report it) is
/// treated as online.
export function shouldScheduleRejoin(online) {
  return online !== false;
}
