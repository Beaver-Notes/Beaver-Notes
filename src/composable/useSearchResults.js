import { ref, watch } from 'vue';
import { useNoteStore } from '@/store/note';
import { notesListRevision } from '@/store/note/index';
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

  // A note's own flags are not part of `data`'s key set, and `patchLocal`
  // replaces the note object: the results held the old reference, so archiving a
  // note left it on the list until the next query. The store bumps a revision
  // for exactly the fields the lists are built from.
  watch(
    () => {
      void noteStore.data;
      return notesListRevision();
    },
    () => schedule(),
  );

  return { results };
}
