import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { effectScope, ref } from 'vue';
import { createPinia, setActivePinia } from 'pinia';

vi.mock('@/utils/note/note-query.js', () => ({ runNoteQuery: vi.fn(async () => []) }));

import { runNoteQuery } from '@/utils/note/note-query.js';
import { useNoteStore } from '@/store/note';
import { useSearchResults } from '../useSearchResults.js';

// `patchLocal` replaces the note object, so the query results hold the old
// reference: archiving a note used to leave it on the home list until the next
// query ran (C-58). The store bumps a revision for exactly the fields the lists
// are built from, and this composable re-runs on it.
describe('the list re-reads when a note changes list', () => {
  beforeEach(() => {
    setActivePinia(createPinia());
    vi.useFakeTimers();
    vi.mocked(runNoteQuery).mockClear();
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  function seed() {
    const store = useNoteStore();
    store.data = {
      n1: {
        id: 'n1',
        title: 'note one',
        content: { type: 'doc', content: [] },
        labels: [],
        folderId: null,
        isArchived: false,
        isBookmarked: false,
        isLocked: false,
        updatedAt: 1,
      },
    };
    return store;
  }

  function mountResults() {
    const scope = effectScope();
    let api = null;
    scope.run(() => {
      api = useSearchResults(ref(''), ref({}));
    });
    return { scope, api };
  }

  it('re-runs for an archive and stays put for a content-only patch', async () => {
    const store = seed();
    const { scope } = mountResults();
    await vi.advanceTimersByTimeAsync(200);
    const first = vi.mocked(runNoteQuery).mock.calls.length;
    expect(first).toBeGreaterThan(0);

    store.patchLocal('n1', { content: { type: 'doc', content: [] } });
    await vi.advanceTimersByTimeAsync(200);
    expect(vi.mocked(runNoteQuery).mock.calls.length).toBe(first);

    store.patchLocal('n1', { isArchived: true });
    await vi.advanceTimersByTimeAsync(200);
    expect(vi.mocked(runNoteQuery).mock.calls.length).toBeGreaterThan(first);

    scope.stop();
  });

  it('re-runs for a folder move and for a label change', async () => {
    const store = seed();
    const { scope } = mountResults();
    await vi.advanceTimersByTimeAsync(200);
    const first = vi.mocked(runNoteQuery).mock.calls.length;

    store.patchLocal('n1', { folderId: 'f1' });
    await vi.advanceTimersByTimeAsync(200);
    const afterMove = vi.mocked(runNoteQuery).mock.calls.length;
    expect(afterMove).toBeGreaterThan(first);

    store.patchLocal('n1', { labels: ['l1'] });
    await vi.advanceTimersByTimeAsync(200);
    expect(vi.mocked(runNoteQuery).mock.calls.length).toBeGreaterThan(afterMove);

    scope.stop();
  });
});
