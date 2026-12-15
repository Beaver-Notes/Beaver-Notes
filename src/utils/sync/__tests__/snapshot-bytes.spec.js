import { describe, expect, it, vi } from 'vitest';
import { gzipSync } from 'node:zlib';
import * as Y from 'yjs';

// Rust gzips every snapshot before base64 (`src-tauri/src/commands/yjs.rs`).
// Handing those bytes to `Y.applyUpdate` throws `contentRefs[info & 31] is not
// a function` — the `fs[t&31]` crash — so every consumer must inflate first.
const invoke = vi.hoisted(() => vi.fn());
vi.mock('@/lib/tauri-bridge', () => ({ backend: { invoke } }));

import {
  snapshotBytes,
  getSnapshots,
  undecodableSnapshotIds,
} from '@/lib/native/yjs.js';

function encodedUpdate() {
  const doc = new Y.Doc();
  doc.getText('title').insert(0, 'gzipped');
  doc.getXmlFragment('content');
  const bytes = Y.encodeStateAsUpdate(doc);
  doc.destroy();
  return bytes;
}

function textOf(bytes) {
  const doc = new Y.Doc();
  Y.applyUpdate(doc, bytes);
  const text = doc.getText('title').toString();
  doc.destroy();
  return text;
}

const toBase64 = (bytes) => Buffer.from(bytes).toString('base64');

describe('snapshotBytes', () => {
  it('reproduces the crash when the gzip payload goes in raw', () => {
    const gz = new Uint8Array(gzipSync(encodedUpdate()));

    // Only the throw is asserted: yjs decides which internal error a payload
    // that is not an update produces from the random client id inside it, so
    // "is not a function" (a garbage content ref) and "Integer out of Range"
    // both occur for the same bytes (IR-08). The guarantee is that the bytes
    // never apply, not the wording of the failure.
    expect(() => textOf(gz)).toThrow();
  });

  it('inflates a gzipped byte payload', async () => {
    const gz = new Uint8Array(gzipSync(encodedUpdate()));

    expect(textOf(await snapshotBytes(gz))).toBe('gzipped');
  });

  it('inflates a gzipped base64 payload', async () => {
    const b64 = toBase64(gzipSync(encodedUpdate()));

    expect(textOf(await snapshotBytes(b64))).toBe('gzipped');
  });

  it('passes uncompressed bytes and base64 through', async () => {
    const raw = encodedUpdate();

    expect(textOf(await snapshotBytes(raw))).toBe('gzipped');
    expect(textOf(await snapshotBytes(toBase64(raw)))).toBe('gzipped');
  });

  it('answers empty input with empty bytes', async () => {
    expect(await snapshotBytes(null)).toEqual(new Uint8Array(0));
    expect(await snapshotBytes('')).toEqual(new Uint8Array(0));
  });
});

describe('getSnapshots', () => {
  it('never hands an undecodable entry on raw', async () => {
    const good = toBase64(gzipSync(encodedUpdate()));
    invoke.mockResolvedValueOnce({ noteA: good, noteB: 'not base64 !!' });

    const result = await getSnapshots(['noteA', 'noteB']);

    // noteA is inflated for its caller; noteB is dropped so the loaders take
    // their unreadable-slot path instead of feeding gzip bytes to yjs.
    expect(textOf(result.noteA)).toBe('gzipped');
    expect('noteB' in result).toBe(false);
  });
});

describe('undecodableSnapshotIds', () => {
  it('reports the entries getSnapshots had to drop, so "unreadable" is not read as "empty"', async () => {
    invoke.mockResolvedValueOnce({
      noteA: toBase64(gzipSync(encodedUpdate())),
      noteB: 'not base64 !!',
    });

    await getSnapshots(['noteA', 'noteB']);

    expect([...undecodableSnapshotIds()]).toEqual(['noteB']);
  });

  it('is cleared by the next call', async () => {
    invoke.mockResolvedValueOnce({ noteB: 'not base64 !!' });
    await getSnapshots(['noteB']);
    expect(undecodableSnapshotIds().size).toBe(1);

    invoke.mockResolvedValueOnce({ noteA: toBase64(gzipSync(encodedUpdate())) });
    await getSnapshots(['noteA']);

    expect(undecodableSnapshotIds().size).toBe(0);
  });
});
