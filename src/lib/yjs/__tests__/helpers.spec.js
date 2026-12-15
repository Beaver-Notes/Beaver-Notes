import { describe, it, expect, vi, afterEach } from 'vitest';
import { gzipSync } from 'node:zlib';
import * as Y from 'yjs';
import {
  deterministicClientId,
  seedDeterministically,
  toUint8Array,
} from '@/lib/yjs/helpers.js';

describe('deterministicClientId', () => {
  it('is stable, non-zero and seed-dependent', () => {
    expect(deterministicClientId('note:1')).toBe(
      deterministicClientId('note:1'),
    );
    expect(deterministicClientId('note:1')).not.toBe(0);
    expect(deterministicClientId('a')).not.toBe(deterministicClientId('b'));
  });
});

describe('seedDeterministically', () => {
  it('dedupes identical concurrent seeds instead of concatenating', () => {
    const build = (doc) => doc.getText('title').insert(0, 'hello');
    const a = new Y.Doc();
    const b = new Y.Doc();

    seedDeterministically(a, 'n1:legacy-title', build);
    seedDeterministically(b, 'n1:legacy-title', build);
    Y.applyUpdate(a, Y.encodeStateAsUpdate(b));
    Y.applyUpdate(b, Y.encodeStateAsUpdate(a));

    expect(a.getText('title').toString()).toBe('hello');
    expect(b.getText('title').toString()).toBe('hello');
  });

  it('merges seeds with different keys as separate edits', () => {
    const doc = new Y.Doc();
    seedDeterministically(doc, 'n1:content', (d) =>
      d.getText('t').insert(0, 'A'),
    );
    seedDeterministically(doc, 'n2:content', (d) =>
      d.getText('t').insert(0, 'B'),
    );

    const text = doc.getText('t').toString();
    expect(text).toHaveLength(2);
    expect(text).toContain('A');
    expect(text).toContain('B');
  });
});

// Only stored snapshots are gzipped, and they must be decoded with
// `snapshotBytes()`. A snapshot reaching this update decoder is a call-site bug
// that yjs reports as `contentRefs[info & 31] is not a function`; the warning
// names the real cause instead (C-48).
describe('toUint8Array', () => {
  afterEach(() => vi.restoreAllMocks());

  it('decodes base64 update payloads', () => {
    const doc = new Y.Doc();
    doc.getText('t').insert(0, 'update');
    const bytes = Y.encodeStateAsUpdate(doc);
    const b64 = Buffer.from(bytes).toString('base64');

    expect(toUint8Array(b64)).toEqual(bytes);
  });

  it('warns when a gzipped snapshot reaches it', () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const gz = new Uint8Array(gzipSync(new Uint8Array([1, 2, 3])));

    toUint8Array(gz);

    expect(warn).toHaveBeenCalledWith(
      expect.stringContaining('snapshotBytes()'),
    );
  });

  it('stays quiet for a normal update', () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const doc = new Y.Doc();
    doc.getText('t').insert(0, 'x');

    toUint8Array(Y.encodeStateAsUpdate(doc));

    expect(warn).not.toHaveBeenCalled();
  });
});
