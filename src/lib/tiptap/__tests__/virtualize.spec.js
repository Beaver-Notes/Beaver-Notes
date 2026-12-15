import { describe, expect, it } from 'vitest';
import * as Y from 'yjs';
import {
  ALWAYS_VIRTUALIZE_TOP_LEVEL,
  DEFAULT_VIRTUALIZE_TOP_LEVEL,
  LARGE_DOCUMENT_BYTES,
  documentBytes,
  virtualizeTopLevelFor,
} from '@/lib/tiptap/virtualize';

// C-47 (`audit/LARGE-NOTE-RENDER.md`): the fork's node-count threshold cannot
// see a note whose weight is a single paragraph, so the document's size
// decides whether top-level virtualization is engaged.

function ydocWith(paragraphs) {
  const doc = new Y.Doc();
  const fragment = doc.getXmlFragment('content');
  paragraphs.forEach((text) => {
    const paragraph = new Y.XmlElement('paragraph');
    const content = new Y.XmlText();
    content.insert(0, text);
    paragraph.insert(0, [content]);
    fragment.insert(fragment.length, [paragraph]);
  });
  return doc;
}

describe('large document detection', () => {
  it('measures a collaborative note by its encoded state', () => {
    const small = ydocWith(['a note']);
    const large = ydocWith(['x'.repeat(400_000)]);

    expect(documentBytes({ ydoc: small })).toBeGreaterThan(0);
    expect(documentBytes({ ydoc: small })).toBeLessThan(LARGE_DOCUMENT_BYTES);
    expect(documentBytes({ ydoc: large })).toBeGreaterThan(LARGE_DOCUMENT_BYTES);
  });

  it('measures a plain note by its content', () => {
    expect(documentBytes({ modelValue: 'short' })).toBe(5);
    expect(documentBytes({ modelValue: 'y'.repeat(LARGE_DOCUMENT_BYTES) })).toBe(
      LARGE_DOCUMENT_BYTES
    );
  });

  it('survives a document it cannot encode', () => {
    const broken = {
      get length() {
        throw new Error('nope');
      },
    };
    expect(documentBytes({ ydoc: broken })).toBe(0);
    expect(documentBytes({})).toBe(0);
  });
});

describe('virtualizeTopLevel choice', () => {
  it('leaves a small note on the threshold it always had', () => {
    const options = virtualizeTopLevelFor({ modelValue: 'a normal note' });

    expect(options).toEqual(DEFAULT_VIRTUALIZE_TOP_LEVEL);
    expect(options.threshold).toBe(500);
  });

  it('engages virtualization for a large note whatever its node count', () => {
    const options = virtualizeTopLevelFor({
      ydoc: ydocWith(['x'.repeat(400_000)]),
    });

    expect(options).toEqual(ALWAYS_VIRTUALIZE_TOP_LEVEL);
    // A note like this one has a handful of blocks, so the threshold has to
    // stop filtering on node count entirely.
    expect(options.threshold).toBe(0);
  });

  it('hands out a copy, so one editor cannot change another', () => {
    const first = virtualizeTopLevelFor({ modelValue: 'a' });
    first.threshold = 1;

    expect(DEFAULT_VIRTUALIZE_TOP_LEVEL.threshold).toBe(500);
    expect(virtualizeTopLevelFor({ modelValue: 'a' }).threshold).toBe(500);
  });
});
