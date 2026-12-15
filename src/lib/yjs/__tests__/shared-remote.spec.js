import { afterEach, describe, expect, it } from 'vitest';
import * as Y from 'yjs';
import {
  applyRemote,
  clearPendingRemote,
  onRemoteApplied,
  registerActiveDoc,
  unregisterActiveDoc,
} from '@/lib/yjs/shared.js';

afterEach(() => {
  unregisterActiveDoc('n1');
});

// SC-1-05: the pendingRemote buffer holds decrypted note fragments, so it must
// not survive sign-out. Clearing it also stops a later doc registration from
// replaying the previous account's updates.
describe('clearPendingRemote (sign-out teardown)', () => {
  it('drops buffered remote updates and the replay they would trigger', () => {
    // Buffer an update for a note with no active doc.
    const source = new Y.Doc();
    source.getText('t').insert(0, 'plaintext fragment');
    expect(applyRemote('n1', Y.encodeStateAsUpdate(source))).toBe(false);

    clearPendingRemote();

    // A doc registered afterwards must NOT receive the buffered plaintext.
    const doc = new Y.Doc();
    registerActiveDoc('n1', doc);
    expect(doc.getText('t').toString()).toBe('');
  });
});


// The replay loop drops the queue before it iterates, so an update `applyUpdate`
// rejects must be skipped rather than aborting the rest of the batch.
describe('replayPendingRemote resilience', () => {
  it('applies the updates queued after an undecodable one', () => {
    const good = new Y.Doc();
    good.getText('t').insert(0, 'kept');
    const goodBytes = Y.encodeStateAsUpdate(good);

    // Queue a payload yjs cannot decode, then a good one, both before any doc
    // exists so they land in the pending buffer.
    expect(applyRemote('n1', new Uint8Array([0xff, 0xff, 0xff, 0xff]))).toBe(false);
    expect(applyRemote('n1', goodBytes)).toBe(false);

    const doc = new Y.Doc();
    registerActiveDoc('n1', doc);

    expect(doc.getText('t').toString()).toBe('kept');
  });
});

// A device that only receives content never runs a local flush, so the chunk
// index has no other trigger to refresh itself. The listener is how the
// composable hears about a pull; it must fire for a real apply and stay quiet
// when the update was only buffered.
describe('onRemoteApplied', () => {
  it('notifies only when a remote update actually reached the active doc', () => {
    const seen = [];
    const stop = onRemoteApplied((noteId) => seen.push(noteId));
    try {
      const source = new Y.Doc();
      source.getText('t').insert(0, 'remote');
      const update = Y.encodeStateAsUpdate(source);

      // No doc registered: buffered, no notification.
      expect(applyRemote('n1', update)).toBe(false);
      expect(seen).toEqual([]);

      const doc = new Y.Doc();
      registerActiveDoc('n1', doc);
      // Registering replays the buffer; then a fresh apply of the same bytes is
      // a no-op for yjs but still a successful apply of a known update.
      const second = new Y.Doc();
      second.getText('t').insert(0, 'more');
      expect(applyRemote('n1', Y.encodeStateAsUpdate(second))).toBe(true);
      expect(seen).toEqual(['n1']);
    } finally {
      stop();
    }
  });

  it('stops notifying after unsubscribe', () => {
    const seen = [];
    const stop = onRemoteApplied((noteId) => seen.push(noteId));
    stop();
    const doc = new Y.Doc();
    registerActiveDoc('n1', doc);
    const source = new Y.Doc();
    source.getText('t').insert(0, 'x');
    applyRemote('n1', Y.encodeStateAsUpdate(source));
    expect(seen).toEqual([]);
  });
});
