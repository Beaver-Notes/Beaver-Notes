import { describe, expect, it, vi, beforeEach } from 'vitest';

vi.mock('../commit-snapshot.js', () => ({
  captureNoteSnapshot: vi.fn(),
  captureNoteSnapshotFromBytes: vi.fn(),
}));

vi.mock('@/lib/native/yjs.js', () => ({
  getSnapshot: vi.fn(),
}));

vi.mock('@/lib/yjs/helpers.js', () => ({
  toUint8Array: (d) => d,
}));

vi.mock('@/lib/api/history.js', () => ({
  createCommit: vi.fn(),
}));

vi.mock('@/utils/logger', () => ({
  logger: { debug: vi.fn(), info: vi.fn(), warn: vi.fn(), error: vi.fn() },
}));

import {
  captureNoteSnapshot,
  captureNoteSnapshotFromBytes,
} from '../commit-snapshot.js';
import { getSnapshot } from '@/lib/native/yjs.js';
import { createCommit } from '@/lib/api/history.js';
import { logger } from '@/utils/logger';
import { recordPushedCommits, _resetCommitCache } from '../record-commits.js';
import { markNoteEdited } from '../history-edits.js';

const snapshot = { content: '<p>hi</p>', title: 'hi' };
// A version is recorded only for a note the user edited: the sync engine also
// pushes chunk re-seeds, manifest bumps and echoes, and committing those filled
// history with entries nobody made.
const edited = (...ids) => ids.forEach((id) => markNoteEdited(id));

describe('recordPushedCommits', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    _resetCommitCache();
    captureNoteSnapshot.mockResolvedValue(snapshot);
    captureNoteSnapshotFromBytes.mockResolvedValue(snapshot);
    getSnapshot.mockResolvedValue(null);
    createCommit.mockResolvedValue();
  });

  it('records a commit for a background note from its stored bytes (L4)', async () => {
    // No active doc: the note is closed, so only bytes from the DB can build
    // its history. Without this path background notes never get a commit.
    captureNoteSnapshot.mockResolvedValue(null);
    getSnapshot.mockResolvedValue('stored-bytes');
    edited('bg');

    await recordPushedCommits(['bg']);

    expect(captureNoteSnapshotFromBytes).toHaveBeenCalledWith('bg', 'stored-bytes');
    expect(createCommit).toHaveBeenCalledWith('bg', snapshot);
  });

  it('creates exactly one commit per pushed note', async () => {
    edited('a', 'b');
    await recordPushedCommits(['a', 'b']);

    expect(createCommit).toHaveBeenCalledTimes(2);
    expect(createCommit).toHaveBeenCalledWith('a', snapshot);
    expect(createCommit).toHaveBeenCalledWith('b', snapshot);
  });

  it('skips notes whose snapshot is unavailable', async () => {
    captureNoteSnapshot.mockResolvedValue(null);
    edited('a');

    await recordPushedCommits(['a']);

    expect(createCommit).not.toHaveBeenCalled();
  });

  it('dedupes note ids already in flight', async () => {
    let release;
    createCommit.mockImplementation(
      () => new Promise((resolve) => { release = resolve; }),
    );

    edited('a');
    const first = recordPushedCommits(['a']);
    await vi.waitFor(() => expect(createCommit).toHaveBeenCalledTimes(1));
    const second = recordPushedCommits(['a']);
    await second;
    release();
    await first;

    expect(createCommit).toHaveBeenCalledTimes(1);
  });

  it('caps work at 30 notes per event', async () => {
    const ids = Array.from({ length: 31 }, (_, i) => `n${i}`);
    edited(...ids);

    await recordPushedCommits(ids);

    expect(createCommit).toHaveBeenCalledTimes(30);
  });

  it('never runs more than 4 commits concurrently', async () => {
    let active = 0;
    let peak = 0;
    createCommit.mockImplementation(async () => {
      active += 1;
      peak = Math.max(peak, active);
      await new Promise((resolve) => setTimeout(resolve, 1));
      active -= 1;
    });

    const ids = Array.from({ length: 8 }, (_, i) => `n${i}`);
    edited(...ids);
    await recordPushedCommits(ids);

    expect(peak).toBe(4);
  });

  it('records nothing for a push the user did not edit (echo, merge, chunk re-seed)', async () => {
    await recordPushedCommits(['untouched']);

    expect(createCommit).not.toHaveBeenCalled();
  });

  it('commits a chunked note once, under its own id, not once per chunk slot', async () => {
    edited('big');
    await recordPushedCommits(['big_c0', 'big_c1', 'big_manifest', 'big']);

    expect(createCommit).toHaveBeenCalledTimes(1);
    expect(createCommit).toHaveBeenCalledWith('big', snapshot);
  });

  it('clears the edit mark once the version is recorded', async () => {
    edited('a');
    await recordPushedCommits(['a']);
    await recordPushedCommits(['a']);

    // The second push has nothing new to version.
    expect(createCommit).toHaveBeenCalledTimes(1);
  });

  it('logs commit failures and does not reject', async () => {
    createCommit.mockRejectedValue(new Error('boom'));
    edited('a');

    await expect(recordPushedCommits(['a'])).resolves.toBeUndefined();

    expect(logger.warn).toHaveBeenCalledWith(
      '[sync] failed to record history commit for a:',
      'boom',
    );
  });
});
