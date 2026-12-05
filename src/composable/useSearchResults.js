import { ref, watch } from 'vue';
import { runNoteQuery } from '@/utils/note/note-query.js';

/**
 * Watch a query ref and options ref, debounce 120ms, run `runNoteQuery`, and
 * assign only the newest response (stale guard via a request counter).
 * Returns `{ results: Ref<Array<{note, score}>> }`.
 */
export function useSearchResults(queryRef, optionsRef) {
  const results = ref([]);
  let requestId = 0;
  let timer = null;

  const run = async () => {
    requestId++;
    const currentId = requestId;
    const data = await runNoteQuery(queryRef.value, optionsRef.value);
    // Stale guard: only assign when this is still the latest request.
    if (currentId === requestId) {
      results.value = data;
    }
  };

  watch(
    [queryRef, optionsRef],
    () => {
      if (timer) clearTimeout(timer);
      timer = setTimeout(run, 120);
    },
    { deep: true },
  );

  return { results };
}
