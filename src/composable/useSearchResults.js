import { ref, watch } from 'vue';
import { useNoteStore } from '@/store/note';
import { runNoteQuery } from '@/utils/note/note-query.js';

/**
 * Watch a query ref and options ref, debounce 120ms, run `runNoteQuery`, and
 * assign only the newest response (stale guard via a request counter).
 * Returns `{ results: Ref<Array<{note, score}>> }`.
 */
export function useSearchResults(queryRef, optionsRef) {
  const results = ref([]);
  const noteStore = useNoteStore();
  let requestId = 0;
  let timer = null;
  let corpusSize = -1;

  const run = async () => {
    requestId++;
    const currentId = requestId;
    const data = await runNoteQuery(queryRef.value, optionsRef.value);
    // Stale guard: only assign when this is still the latest request.
    if (currentId === requestId) {
      results.value = data;
    }
  };

  const schedule = () => {
    if (timer) clearTimeout(timer);
    timer = setTimeout(run, 120);
  };

  watch([queryRef, optionsRef], schedule, {
    // The list is fed from these results: resolve on mount, not on first input.
    deep: true,
    immediate: true,
  });

  // The corpus often loads after mount, and an empty query reads it from the store.
  watch(
    () => Object.keys(noteStore.data).length,
    (size) => {
      if (size === corpusSize) return;
      corpusSize = size;
      schedule();
    },
    { immediate: true },
  );

  return { results };
}
