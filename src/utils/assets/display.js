import { needsHttpAssetOrigin } from '@/lib/tauri/runtime.js';

const ASSET_SCHEMES = ['assets', 'file-assets'];

/**
 * URL a webview can actually load for a stored asset ref (issue #479).
 *
 * Note content, sync payloads and exports always keep the canonical
 * `assets://<noteId>/<file>` (legacy `file-assets://`) ref. macOS/Linux
 * webviews resolve that scheme through the Rust protocol handler, but Windows
 * (WebView2) and Android only reach custom protocols at
 * `http://<scheme>.localhost/<path>`, so the same ref has to be rewritten at
 * the render sink or nothing loads (an image falls back to its alt text).
 */
export function displayAssetSource(value) {
  const source = String(value ?? '').trim();
  if (!source || !needsHttpAssetOrigin()) return source;

  const match = /^([a-z-]+):\/\//i.exec(source);
  if (!match) return source;

  const scheme = match[1].toLowerCase();
  if (!ASSET_SCHEMES.includes(scheme)) return source;

  return `http://${scheme}.localhost/${source.slice(match[0].length)}`;
}
