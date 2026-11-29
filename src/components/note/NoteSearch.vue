<template>
  <div
    class="fixed inset-x-0 z-40 flex justify-center pointer-events-none bottom-4 search-overlay px-2"
    :style="wrapperStyle"
  >
    <div
      class="pointer-events-auto relative w-[min(100%,38rem)] overflow-hidden rounded-[1.25rem] bg-white shadow-[var(--shadow-md)] dark:bg-neutral-900"
    >
      <!-- Search row. Wraps by itself on narrow widths: the field takes the full
           first line and the tools drop to a second line, right-aligned. -->
      <div class="search-row flex flex-wrap items-center gap-1 p-1.5">
        <div class="relative flex-1 basis-56 min-w-0">
          <ui-input
            v-model="state.query"
            ref="searchInput"
            prepend-icon="riSearchLine"
            :placeholder="translations.search.searchPlaceholder"
            class="w-full editor-search"
            @keyup="startSearch"
          />
          <div
            class="absolute inset-y-0 right-1 rtl:right-auto rtl:left-1 flex items-center gap-0.5"
          >
            <span
              class="text-xs font-medium tabular-nums text-neutral-500 dark:text-neutral-400 pointer-events-none px-1"
            >
              {{ state.resultIndex + 1 || 0 }}/{{ state.resultCount }}
            </span>
            <ui-button
              v-if="state.query"
              v-keep-focus
              v-tooltip="translations.search.clear"
              :aria-label="translations.search.clear"
              icon
              class="p-1"
              @click="clearSearch"
            >
              <v-remixicon
                name="riDeleteBackLine"
                class="w-4 h-4 text-neutral-600 dark:text-neutral-400"
              />
            </ui-button>
          </div>
        </div>

        <div class="flex items-center gap-0.5 ml-auto">
          <ui-button
            v-keep-focus
            v-tooltip="translations.search.caseSensitive || 'Match case'"
            :aria-label="translations.search.caseSensitive || 'Match case'"
            icon
            class="p-2 transition-colors"
            :class="toggleClass(state.caseSensitive)"
            :aria-pressed="state.caseSensitive"
            @click="toggleCaseSensitive"
          >
            <v-remixicon name="riFontSize" class="w-4 h-4" />
          </ui-button>
          <ui-button
            v-keep-focus
            v-tooltip="translations.search.useRegex"
            :aria-label="translations.search.useRegex"
            icon
            class="p-2 transition-colors"
            :class="toggleClass(state.useRegex)"
            :aria-pressed="state.useRegex"
            @click="toggleRegex"
          >
            <v-remixicon name="mdiRegex" class="w-4 h-4" />
          </ui-button>

          <span
            class="mx-1 h-5 w-px shrink-0 bg-neutral-200 dark:bg-neutral-700"
          ></span>

          <ui-button
            v-keep-focus
            :disabled="!state.query || state.resultCount === 0"
            :aria-label="translations.search.previous || 'Previous result'"
            icon
            class="p-2"
            @click="findPreviousResult"
          >
            <v-remixicon
              name="riArrowUpLine"
              class="w-4 h-4 text-neutral-600 dark:text-neutral-400"
            />
          </ui-button>
          <ui-button
            v-keep-focus
            :disabled="!state.query || state.resultCount === 0"
            :aria-label="translations.search.next || 'Next result'"
            icon
            class="p-2"
            @click="findNextResult"
          >
            <v-remixicon
              name="riArrowDownLine"
              class="w-4 h-4 text-neutral-600 dark:text-neutral-400"
            />
          </ui-button>

          <span
            class="mx-1 h-5 w-px shrink-0 bg-neutral-200 dark:bg-neutral-700"
          ></span>

          <ui-button
            v-keep-focus
            v-tooltip="translations.search.replace || 'Replace'"
            :aria-label="translations.search.replace || 'Replace'"
            icon
            class="p-2"
            :aria-expanded="state.showReplace"
            @click="state.showReplace = !state.showReplace"
          >
            <v-remixicon
              :name="state.showReplace ? 'riArrowUpSLine' : 'riArrowDownSLine'"
              class="w-4 h-4 text-neutral-600 dark:text-neutral-400"
            />
          </ui-button>
          <ui-button
            v-keep-focus
            :aria-label="translations.common?.close || 'Close'"
            icon
            class="p-2"
            @click="$emit('close')"
          >
            <v-remixicon
              name="riCloseLine"
              class="w-4 h-4 text-neutral-600 dark:text-neutral-400"
            />
          </ui-button>
        </div>
      </div>

      <!-- Replace row (collapsible) -->
      <div
        :class="[
          'transition-[max-height,opacity] duration-200 ease-[var(--ease-standard)] motion-reduce:transition-none overflow-hidden',
          state.showReplace ? 'max-h-20 opacity-100' : 'max-h-0 opacity-0',
        ]"
        :inert="state.showReplace ? null : ''"
      >
        <div
          class="flex items-center gap-1.5 border-t border-neutral-200 dark:border-neutral-700 p-1.5"
        >
          <ui-input
            v-model="state.replaceWith"
            :placeholder="translations.search.replacePlaceholder"
            class="flex-1 min-w-0"
            @keyup="startSearch"
          />
          <ui-button
            v-keep-focus
            v-tooltip="translations.searchReplace?.altEnter || 'Alt+Enter'"
            :disabled="!state.replaceWith || !state.query"
            class="shrink-0 px-3 text-xs"
            @click="replaceText"
          >
            {{ translations.search.replace || 'Replace' }}
          </ui-button>
          <ui-button
            v-keep-focus
            v-tooltip="
              translations.searchReplace?.ctrlAltEnter || 'Ctrl+Alt+Enter'
            "
            :disabled="!state.replaceWith || !state.query"
            class="shrink-0 px-3 text-xs"
            @click="replaceAllText"
          >
            {{ translations.search.replaceAll || 'Replace All' }}
          </ui-button>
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
        ? 'bg-secondary bg-opacity-20 text-primary'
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

<style scoped>
.editor-search :deep(input) {
  padding-inline-end: 5.5rem;
}
</style>
