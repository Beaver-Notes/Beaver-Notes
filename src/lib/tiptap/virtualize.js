import * as Y from 'yjs';

// Top-level virtualization is beaver-pm-view's: blocks outside the viewport are
// placeholders with a measured height and materialize on scroll, on caret
// movement and on hit testing (see the fork's README). `NoteEditor` decides
// whether to turn it on, and the fork only engages past a *node count*.
//
// That count misses the document this app has to open: a note whose whole
// weight sits in one or two paragraphs has a handful of top-level nodes, so it
// never reaches the threshold, the editor builds a text node of a million
// characters, and the window stops repainting for seconds
// (`audit/LARGE-NOTE-RENDER.md`). The size of the document is the signal that
// matters, so that is what decides here.
export const LARGE_DOCUMENT_BYTES = 256 * 1024;

// What the editor has always passed for a normal note.
export const DEFAULT_VIRTUALIZE_TOP_LEVEL = { threshold: 500, overscanPx: 800 };

// `threshold: 0` qualifies every document with at least one block, so the fork
// virtualizes it whatever its node count.
export const ALWAYS_VIRTUALIZE_TOP_LEVEL = { threshold: 0, overscanPx: 800 };

// Cheap on purpose: encoding a 2.2 MB workspace doc measured 3.3 ms, and this
// runs once per open. A non-collaborative note carries its content directly.
export function documentBytes({ ydoc = null, modelValue = '' } = {}) {
  if (ydoc) {
    try {
      return Y.encodeStateAsUpdate(ydoc).byteLength;
    } catch {
      return 0;
    }
  }
  return typeof modelValue === 'string' ? modelValue.length : 0;
}

export function virtualizeTopLevelFor(document = {}) {
  return documentBytes(document) > LARGE_DOCUMENT_BYTES
    ? { ...ALWAYS_VIRTUALIZE_TOP_LEVEL }
    : { ...DEFAULT_VIRTUALIZE_TOP_LEVEL };
}
