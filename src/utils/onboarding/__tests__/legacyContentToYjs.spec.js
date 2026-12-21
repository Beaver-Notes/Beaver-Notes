import { describe, it, expect, vi } from 'vitest';
import * as Y from 'yjs';

vi.mock('@/lib/native/yjs.js', () => ({ appendBatch: vi.fn() }));
vi.mock('@/lib/yjs/helpers.js', () => ({
  ensureSchema: vi.fn(),
  getDeviceId: () => 'device',
  toUint8Array: (data) =>
    data instanceof Uint8Array ? data : new Uint8Array(data),
}));

import { hasRealContent } from '../legacyContentToYjs.js';

function encoded(build) {
  const doc = new Y.Doc();
  build(doc.getXmlFragment('content'));
  const update = Y.encodeStateAsUpdate(doc);
  doc.destroy();
  return update;
}

describe('hasRealContent', () => {
  it('rejects the empty paragraph a stranded repair writes', () => {
    const empty = encoded((fragment) => {
      fragment.push([new Y.XmlElement('paragraph')]);
    });

    expect(hasRealContent(empty)).toBe(false);
    expect(hasRealContent(new Uint8Array(0))).toBe(false);
    expect(hasRealContent(undefined)).toBe(false);
  });

  it('accepts a snapshot with text', () => {
    const text = encoded((fragment) => {
      const paragraph = new Y.XmlElement('paragraph');
      const content = new Y.XmlText();
      content.insert(0, 'Hello');
      paragraph.insert(0, [content]);
      fragment.insert(0, [paragraph]);
    });

    expect(hasRealContent(text)).toBe(true);
  });
});
