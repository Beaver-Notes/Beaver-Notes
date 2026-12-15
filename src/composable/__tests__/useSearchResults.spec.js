import { setActivePinia, createPinia } from 'pinia';
import { nextTick, ref } from 'vue';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('@/lib/tauri/bindings', () => ({
  commands: { searchQuery: vi.fn(() => Promise.resolve({ status: 'ok', data: [] })) },
}));

import { useSearchResults } from '@/composable/useSearchResults.js';
import { useNoteStore } from '@/store/note';

function note(id, overrides = {}) {
  return {
    id,
    title: 'Untitled',
    content: 'plain content',
    searchText: '',
    labels: [],
    folderId: null,
    updatedAt: 0,
    isLocked: false,
    ...overrides,
  };
}

beforeEach(() => {
  setActivePinia(createPinia());
  vi.useFakeTimers();
});

afterEach(() => {
  vi.useRealTimers();
});

describe('useSearchResults', () => {
  it('resolves the first results on mount without waiting for a query change', async () => {
    const store = useNoteStore();
    store.data = { n1: note('n1', { title: 'First', updatedAt: 10 }) };

    const query = ref('');
    const options = ref({});
    const { results } = useSearchResults(query, options);

    await vi.advanceTimersByTimeAsync(200);

    expect(results.value.map((r) => r.note.id)).toEqual(['n1']);
  });

  it('resolves again when the corpus loads after mount', async () => {
    // First mount: the workspace is still loading, so the store is empty.
    const store = useNoteStore();
    store.data = {};
    const query = ref('');
    const options = ref({});
    const { results } = useSearchResults(query, options);

    await vi.advanceTimersByTimeAsync(200);
    expect(results.value).toEqual([]);

    // The notes arrive: the home must fill without a keystroke.
    store.data = { n1: note('n1', { title: 'Late', updatedAt: 10 }) };
    await nextTick();
    await vi.advanceTimersByTimeAsync(200);

    expect(results.value.map((r) => r.note.id)).toEqual(['n1']);
  });
});
