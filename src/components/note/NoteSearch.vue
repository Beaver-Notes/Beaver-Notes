<template>
  <div
    class="fixed inset-x-0 z-40 flex justify-center pointer-events-none bottom-4 search-overlay px-2"
    :style="wrapperStyle"
  >
    <div
      class="pointer-events-auto w-[min(100%,36rem)] rounded-xl border border-neutral-200 bg-white p-1.5 shadow-md dark:border-neutral-800 dark:bg-neutral-900"
    >
      <div class="search-row flex flex-wrap items-center gap-1">
        <div
          class="flex min-w-0 flex-1 basis-56 items-center gap-1 rounded-lg bg-neutral-50 px-2 py-1.5 dark:bg-neutral-900"
        >
          <v-remixicon
            name="riSearchLine"
            class="size-5 shrink-0 text-neutral-500 dark:text-neutral-400"
          />
          <input
            :value="state.query"
            type="text"
            :placeholder="translations.search.searchPlaceholder"
            class="min-w-0 flex-1 bg-transparent text-sm text-neutral-900 outline-none placeholder-neutral-400 dark:text-neutral-100 dark:placeholder-neutral-500"
            @input="state.query = $event.target.value; startSearch()"
            @keyup.esc="$emit('close')"
          />
          <span
            class="shrink-0 px-1 text-xs font-medium tabular-nums text-neutral-500 dark:text-neutral-400"
          >
            {{ state.resultIndex + 1 || 0 }}/{{ state.resultCount }}
          </span>
          <button
            v-if="state.query"
            v-keep-focus
            v-tooltip="translations.search.clear"
            type="button"
            :aria-label="translations.search.clear"
            class="flex h-7 w-7 shrink-0 items-center justify-center rounded-lg transition-colors hover:bg-neutral-200 dark:hover:bg-neutral-800"
            @click="clearSearch"
          >
            <v-remixicon
              name="riDeleteBackLine"
              class="size-5 text-neutral-500 dark:text-neutral-400"
            />
          </button>
        </div>

        <div class="flex items-center gap-0.5">
          <button
            v-keep-focus
            v-tooltip="translations.search.caseSensitive || 'Match case'"
            type="button"
            :aria-label="translations.search.caseSensitive || 'Match case'"
            :aria-pressed="state.caseSensitive"
            class="flex h-8 w-8 shrink-0 items-center justify-center rounded-lg transition-colors hover:bg-neutral-100 dark:hover:bg-neutral-800"
            :class="toggleClass(state.caseSensitive)"
            @click="toggleCaseSensitive"
          >
            <v-remixicon name="riFontSize" class="size-6" />
          </button>
          <button
            v-keep-focus
            v-tooltip="translations.search.useRegex"
            type="button"
            :aria-label="translations.search.useRegex"
            :aria-pressed="state.useRegex"
            class="flex h-8 w-8 shrink-0 items-center justify-center rounded-lg transition-colors hover:bg-neutral-100 dark:hover:bg-neutral-800"
            :class="toggleClass(state.useRegex)"
            @click="toggleRegex"
          >
            <v-remixicon name="mdiRegex" class="size-6" />
          </button>

          <span class="mx-0.5 h-5 shrink-0 border-r border-neutral-200 dark:border-neutral-700" />

          <button
            v-keep-focus
            type="button"
            :disabled="!state.query || state.resultCount === 0"
            :aria-label="translations.search.previous || 'Previous result'"
            class="flex h-8 w-8 shrink-0 items-center justify-center rounded-lg text-neutral-600 transition-colors hover:bg-neutral-100 disabled:opacity-40 dark:text-neutral-400 dark:hover:bg-neutral-800"
            @click="findPreviousResult"
          >
            <v-remixicon name="riArrowUpLine" class="size-6" />
          </button>
          <button
            v-keep-focus
            type="button"
            :disabled="!state.query || state.resultCount === 0"
            :aria-label="translations.search.next || 'Next result'"
            class="flex h-8 w-8 shrink-0 items-center justify-center rounded-lg text-neutral-600 transition-colors hover:bg-neutral-100 disabled:opacity-40 dark:text-neutral-400 dark:hover:bg-neutral-800"
            @click="findNextResult"
          >
            <v-remixicon name="riArrowDownLine" class="size-6" />
          </button>

          <span class="mx-0.5 h-5 shrink-0 border-r border-neutral-200 dark:border-neutral-700" />

          <button
            v-keep-focus
            v-tooltip="translations.search.replace || 'Replace'"
            type="button"
            :aria-label="translations.search.replace || 'Replace'"
            :aria-expanded="state.showReplace"
            class="flex h-8 w-8 shrink-0 items-center justify-center rounded-lg text-neutral-600 transition-colors hover:bg-neutral-100 dark:text-neutral-400 dark:hover:bg-neutral-800"
            @click="state.showReplace = !state.showReplace"
          >
            <v-remixicon
              :name="state.showReplace ? 'riArrowUpSLine' : 'riArrowDownSLine'"
              class="size-6"
            />
          </button>
          <button
            v-keep-focus
            type="button"
            :aria-label="translations.common?.close || 'Close'"
            class="flex h-8 w-8 shrink-0 items-center justify-center rounded-lg text-neutral-600 transition-colors hover:bg-neutral-100 dark:text-neutral-400 dark:hover:bg-neutral-800"
            @click="$emit('close')"
          >
            <v-remixicon name="riCloseLine" class="size-6" />
          </button>
        </div>
      </div>

      <div
        :class="[
          'transition-[max-height,opacity] duration-200 ease-[var(--ease-standard)] motion-reduce:transition-none overflow-hidden',
          state.showReplace ? 'max-h-20 opacity-100' : 'max-h-0 opacity-0',
        ]"
        :inert="state.showReplace ? null : ''"
      >
        <div
          class="flex items-center gap-1.5 border-t border-neutral-200 p-1.5 dark:border-neutral-700"
        >
          <input
            :value="state.replaceWith"
            type="text"
            :placeholder="translations.search.replacePlaceholder"
            class="min-w-0 flex-1 rounded-lg border border-transparent bg-neutral-50 px-2 py-1.5 text-sm text-neutral-900 outline-none placeholder-neutral-400 transition-colors focus:border-primary dark:bg-neutral-900 dark:text-neutral-100 dark:placeholder-neutral-500"
            @input="state.replaceWith = $event.target.value; startSearch()"
          />
          <button
            v-keep-focus
            v-tooltip="translations.searchReplace?.altEnter || 'Alt+Enter'"
            type="button"
            :disabled="!state.replaceWith || !state.query"
            class="h-8 shrink-0 rounded-lg px-3 text-sm font-medium text-neutral-700 transition-colors hover:bg-neutral-100 disabled:opacity-40 dark:text-neutral-300 dark:hover:bg-neutral-800"
            @click="replaceText"
          >
            {{ translations.search.replace || 'Replace' }}
          </button>
          <button
            v-keep-focus
            v-tooltip="translations.searchReplace?.ctrlAltEnter || 'Ctrl+Alt+Enter'"
            type="button"
            :disabled="!state.replaceWith || !state.query"
            class="h-8 shrink-0 rounded-lg px-3 text-sm font-medium text-neutral-700 transition-colors hover:bg-neutral-100 disabled:opacity-40 dark:text-neutral-300 dark:hover:bg-neutral-800"
            @click="replaceAllText"
          >
            {{ translations.search.replaceAll || 'Replace All' }}
          </button>
        </div>
      </div>
    </div>
  </div>
</template>

<script>
import {
  shallowReactive,
  onMounted,
  onUnmounted,
  ref,
  nextTick,
  computed,
} from 'vue';
import { debounce } from '@/utils/helpers';
import { centerPosInView } from '@/utils/ui/scroll';
import { useTranslations } from '@/composable/useTranslations';
import { useSidebarAwareOverlay } from '@/composable/useSidebarAwareOverlay';
import { useUiState } from '@/composable/useUiState';
import { backend } from '@/lib/tauri-bridge';
import { foldState } from '@/lib/foldable';
import Mousetrap from '@/lib/mousetrap';

export default {
  props: {
    context: {
      type: String,
      default: 'note',
    },
    editor: {
      type: Object,
      default: null,
    },
  },
  emits: ['close'],
  setup(props) {
    const { translations } = useTranslations();
    const { boundsStyle } = useSidebarAwareOverlay();
    const uiState = useUiState();
    uiState.searchOpen = true;
    const searchInput = ref(null);

    // Presentation, not user agent: the unfolded Duo is a regular-width canvas.
    const isMobile = backend.isMobileRuntime() && !foldState.isFoldable;

    const wrapperStyle = computed(() => {
      return {
        ...boundsStyle.value,
        ...(isMobile
          ? { bottom: 'var(--app-keyboard-inset-bottom, 1rem)' }
          : {}),
      };
    });

    const state = shallowReactive({
      query: '',
      replaceWith: '',
      useRegex: false,
      caseSensitive: false,
      showReplace: false,
      resultIndex: -1,
      resultCount: 0,
    });

    function toggleClass(active) {
      return active
        ? 'bg-neutral-100 text-neutral-900 dark:bg-neutral-800 dark:text-white'
        : 'text-neutral-600 dark:text-neutral-400';
    }

    function syncSearchState() {
      const { results, resultIndex } =
        props.editor?.storage?.searchAndReplace || {};
      state.resultIndex = resultIndex ?? -1;
      state.resultCount = results?.length || 0;
    }

    function toggleRegex() {
      if (!props.editor) return;
      state.useRegex = !state.useRegex;
      props.editor.commands.setSearchTerm(state.query);
      props.editor.commands.setCaseSensitive(state.caseSensitive);
      syncSearchState();
    }

    function clearSearch() {
      if (!props.editor) return;
      state.query = '';
      state.replaceWith = '';
      props.editor.commands.setSearchTerm('');
      props.editor.commands.setReplaceTerm('');
      props.editor.commands.resetIndex();
      syncSearchState();
    }

    // The search extension rebuilds full-document decorations on every term
    // change; on large notes that is hundreds of milliseconds per keystroke.
    // Debounce it like every other editor-wide recompute (Notion-style).
    const debouncedTermSearch = debounce(() => {
      if (!props.editor) return;
      props.editor.commands.setSearchTerm(state.query);
      props.editor.commands.setCaseSensitive(state.caseSensitive);
      goToSelection();
    }, 250);

    function startSearch() {
      if (!props.editor) return;
      props.editor.commands.setReplaceTerm(state.replaceWith);
      debouncedTermSearch();
      syncSearchState();
    }

    function findNextResult() {
      if (!props.editor) return;
      props.editor.commands.nextSearchResult();
      goToSelection();
    }

    function findPreviousResult() {
      if (!props.editor) return;
      props.editor.commands.previousSearchResult();
      goToSelection();
    }

    function goToSelection() {
      if (!props.editor) return;
      const { results, resultIndex } =
        props.editor.storage?.searchAndReplace || {};
      const position = results?.[resultIndex];

      syncSearchState();
      if (!position) return;

      props.editor.commands.setTextSelection(position);

      // Let ProseMirror/virtualization materialize the target, then glide to it.
      requestAnimationFrame(() => {
        if (props.editor.isDestroyed) return;
        try {
          props.editor.commands.setTextSelection(position);
          if (!centerPosInView(props.editor, position.from)) {
            props.editor.commands.scrollIntoView();
          }
        } catch {
          try {
            props.editor.commands.scrollIntoView();
          } catch {
            /* editor destroyed or position invalid */
          }
        }
      });
    }

    function replaceText() {
      if (!props.editor || !state.replaceWith) return;
      props.editor.commands.replace();
    }

    function replaceAllText() {
      if (!props.editor || !state.replaceWith) return;
      props.editor.commands.replaceAll();
    }

    function toggleCaseSensitive() {
      if (!props.editor) return;
      state.caseSensitive = !state.caseSensitive;
      props.editor.commands.setCaseSensitive(state.caseSensitive);
      syncSearchState();
    }

    const shortcuts = {
      'alt+r': toggleRegex,
      'alt+enter': replaceText,
      'mod+alt+enter': replaceAllText,
      enter: findNextResult,
      up: findPreviousResult,
      down: findNextResult,
    };

    const shortcutKeys = Object.keys(shortcuts);
    Mousetrap.bind(shortcutKeys, (event, combo) => {
      event.preventDefault();
      shortcuts[combo]();
    });

    onMounted(() => {
      if (props.editor) {
        const { state: editorState } = props.editor;
        const { from, to } = editorState.selection;
        const text = editorState.doc.textBetween(from, to, ' ');

        if (text) {
          state.query = text;
          startSearch();
        }
      }

      nextTick(() => {
        const el =
          searchInput.value?.$el?.querySelector?.('input') ??
          searchInput.value?.$el;
        if (el) {
          el.focus({ preventScroll: window.innerWidth < 768 });
        }
      });
    });

    onUnmounted(() => {
      uiState.searchOpen = false;
      // Unbind first: the early return below must not leak the shortcuts.
      Mousetrap.unbind(shortcutKeys);
      if (!props.editor) return;
      state.query = '';
      state.replaceWith = '';
      props.editor.commands.setSearchTerm('');
      props.editor.commands.setReplaceTerm('');
      props.editor.commands.resetIndex();
    });

    return {
      props,
      state,
      translations,
      wrapperStyle,
      isMobile,
      searchInput,
      toggleClass,
      startSearch,
      replaceText,
      replaceAllText,
      findNextResult,
      findPreviousResult,
      toggleRegex,
      clearSearch,
      toggleCaseSensitive,
    };
  },
};
</script>
