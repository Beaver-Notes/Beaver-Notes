const DEFAULT_ZOOM_LEVEL = 1.0;
const MIN_ZOOM_LEVEL = 0.5;
const MAX_ZOOM_LEVEL = 3.0;

export function clampZoomLevel(level, fallback = DEFAULT_ZOOM_LEVEL) {
  const numeric = Number(level);
  if (!Number.isFinite(numeric)) return fallback;
  return Math.min(Math.max(numeric, MIN_ZOOM_LEVEL), MAX_ZOOM_LEVEL);
}
