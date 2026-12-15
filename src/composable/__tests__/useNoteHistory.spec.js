import { beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('@/lib/api/history', () => ({
  COMMIT_PAGE_SIZE: 50,
  listCommitPage: vi.fn(),
  getCommitSnapshot: vi.fn(),
}));

import { listCommitPage } from '@/lib/api/history';
import { useNoteHistory } from '@/composable/useNoteHistory';

function deferred() {
  let resolve;
  let reject;
  const promise = new Promise((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

beforeEach(() => {
  vi.clearAllMocks();
});

describe('useNoteHistory request ordering and pagination', () => {
  it('does not let an older note request replace the latest history', async () => {
    const oldRequest = deferred();
    const newRequest = deferred();
    listCommitPage.mockReturnValueOnce(oldRequest.promise).mockReturnValueOnce(newRequest.promise);
    const history = useNoteHistory();

    const oldLoad = history.loadCommits('old-note');
    const newLoad = history.loadCommits('new-note');
    newRequest.resolve({
      commits: [{ hash: 'new-commit', createdAt: '2026-01-02T00:00:00Z' }],
      hasMore: false,
    });
    await newLoad;
    oldRequest.resolve({
      commits: [{ hash: 'old-commit', createdAt: '2026-01-01T00:00:00Z' }],
      hasMore: false,
    });
    await oldLoad;

    expect(history.commits.value.map((commit) => commit.hash)).toEqual(['new-commit']);
    expect(history.error.value).toBeNull();
    expect(history.loading.value).toBe(false);
  });

  it('appends older pages using the last commit as a stable cursor', async () => {
    const newest = { hash: 'newest', createdAt: '2026-01-03T00:00:00Z' };
    const cursor = { hash: 'cursor', createdAt: '2026-01-02T00:00:00Z' };
    const oldest = { hash: 'oldest', createdAt: '2026-01-01T00:00:00Z' };
    listCommitPage
      .mockResolvedValueOnce({ commits: [newest, cursor], hasMore: true })
      .mockResolvedValueOnce({ commits: [oldest], hasMore: false });
    const history = useNoteHistory();

    await history.loadCommits('note-1');
    expect(history.hasMore.value).toBe(true);
    await history.loadMoreCommits('note-1');

    expect(listCommitPage).toHaveBeenNthCalledWith(1, 'note-1', { limit: 50 });
    expect(listCommitPage).toHaveBeenNthCalledWith(2, 'note-1', {
      before: Date.parse(cursor.createdAt),
      beforeId: cursor.hash,
      limit: 50,
    });
    expect(history.commits.value.map((commit) => commit.hash)).toEqual([
      'newest',
      'cursor',
      'oldest',
    ]);
    expect(history.hasMore.value).toBe(false);
    expect(history.loadingMore.value).toBe(false);
  });

  it('does not page when the server said there is no more history', async () => {
    listCommitPage.mockResolvedValueOnce({ commits: [{ hash: 'only', createdAt: '2026-01-01T00:00:00Z' }], hasMore: false });
    const history = useNoteHistory();

    await history.loadCommits('note-1');
    await history.loadMoreCommits('note-1');

    expect(listCommitPage).toHaveBeenCalledTimes(1);
    expect(history.commits.value.map((commit) => commit.hash)).toEqual(['only']);
  });

  it('keeps the loaded page when a continuation fails', async () => {
    listCommitPage
      .mockResolvedValueOnce({ commits: [{ hash: 'newest', createdAt: '2026-01-02T00:00:00Z' }], hasMore: true })
      .mockRejectedValueOnce(new Error('offline'));
    const history = useNoteHistory();

    await history.loadCommits('note-1');
    await history.loadMoreCommits('note-1');

    expect(history.commits.value.map((commit) => commit.hash)).toEqual(['newest']);
    expect(history.error.value).toBe('offline');
    expect(history.loadingMore.value).toBe(false);
  });
});
