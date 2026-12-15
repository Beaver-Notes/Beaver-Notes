/**
 * Asset URL helpers shared by import and export (issue #479).
 *
 * Stored content keeps canonical `assets://<noteId>/<file>` refs, while an
 * imported markdown/HTML document references its files by relative URL
 * (`assets/photo.png`, `images/a%20b.png`) and may also carry remote or inline
 * sources. These helpers tell the two apart without importing the markdown
 * pipeline, which imports these back (a cycle that left the regexes in the
 * temporal dead zone).
 */

// Any scheme (`https:`, `assets:`, `data:`) or a protocol-relative `//host`.
const ABSOLUTE_ASSET_SRC_RE = /^(?:[a-z][a-z0-9+.-]*:|\/\/)/i;

/** Whether a src names a file next to the document instead of a URL. */
export function isLocalAssetSrc(value) {
  const source = String(value || '').trim();
  return !!source && !ABSOLUTE_ASSET_SRC_RE.test(source);
}

/**
 * File a relative asset URL points at: query/hash stripped and the path
 * percent-decoded, or the copy looks for `a%20b.png` on disk while the imported
 * file is `a b.png`.
 */
export function localAssetFileName(value) {
  const pathPart = String(value || '').trim().split(/[?#]/)[0];
  const base = pathPart.split('/').pop() || '';
  try {
    return decodeURIComponent(base);
  } catch {
    return base;
  }
}

/**
 * Whether an href is a link target rather than a file next to the note. Only
 * these schemes may become link marks on import; every other scheme is dropped
 * instead of being turned into an asset.
 */
export function isLinkHref(value) {
  const href = String(value || '').trim();
  return (
    /^https?:\/\//i.test(href) ||
    /^mailto:/i.test(href) ||
    href.startsWith('#') ||
    href.startsWith('note://') ||
    href.startsWith('//')
  );
}
