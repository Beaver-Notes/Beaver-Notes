import { getSettingSync, setSetting } from '@/lib/settings';
import { setZoomLevel } from '@/lib/native/app';

const DEFAULT_ZOOM_LEVEL = 1.0;

// Set once at boot when the stored zoom is applied, so duplicate apply calls
// (entry + app-shell) collapse into a single IPC round-trip.
let zoomAppliedAtBoot = false;

export function markZoomAppliedAtBoot() {
  zoomAppliedAtBoot = true;
}

export function wasZoomAppliedAtBoot() {
  return zoomAppliedAtBoot;
}

export function getStoredZoomLevel(fallback = DEFAULT_ZOOM_LEVEL) {
  const parsed = parseFloat(getSettingSync('zoomLevel'));
  return Number.isNaN(parsed) ? fallback : parsed;
}

export function formatZoomLevel(level) {
  return Number(level).toFixed(2);
}

// A user choice: apply it and remember it.
export async function setStoredZoomLevel(newZoomLevel) {
  zoomAppliedAtBoot = true;
  await setZoomLevel(newZoomLevel);

  const formattedZoomLevel = formatZoomLevel(newZoomLevel);
  await setSetting('zoomLevel', formattedZoomLevel);

  return formattedZoomLevel;
}

/**
 * Boot: apply the stored zoom, never persist it.
 *
 * `getStoredZoomLevel()` reads the settings mirror, and the entry point runs
 * before the mirror's per-instance namespace resolves — so it can only see the
 * default, and `setStoredZoomLevel` then wrote that default over the user's
 * choice (the same shape as C-60 on the theme: the zoom reset to 1.00 on every
 * launch).
 */
export async function applyStoredZoomLevel(newZoomLevel) {
  zoomAppliedAtBoot = true;
  await setZoomLevel(newZoomLevel);
  return formatZoomLevel(newZoomLevel);
}
