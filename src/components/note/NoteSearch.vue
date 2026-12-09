<template>
  <div
    class="fixed inset-x-0 z-40 flex justify-center pointer-events-none bottom-4 search-overlay"
    :style="wrapperStyle"
  >
    <div
      class="pointer-events-auto w-full max-w-4xl bg-neutral-50 dark:bg-neutral-900 border border-neutral-200 dark:border-neutral-700 rounded-2xl shadow-lg p-2 search-card"
    >
      <div class="search-surface">
        <div class="desktop-bar flex items-center gap-2 search-row">
          <ui-button
            v-keep-focus
            v-tooltip="translations.search.useRegex"
            icon
            :color="state.useRegex ? toggleOn : toggleOff"
            :aria-label="translations.search.useRegex"
            :aria-pressed="state.useRegex"
            class="shrink-0"
            @click="toggleRegex"
          >
            <v-remixicon name="mdiRegex" class="size-5" />
          </ui-button>

          <div class="relative min-w-0 flex-1 find-field">
            <ui-input
              v-model="state.query"
              ref="desktopSearchInput"
              autofocus
              prepend-icon="riSearchLine"
              :placeholder="translations.search.searchPlaceholder"
              class="w-full editor-search"
            />
            <span
              class="pointer-events-none absolute right-2 rtl:left-2 top-1/2 -translate-y-1/2 text-xs font-medium tabular-nums"
              :class="noResults ? 'text-red-500 dark:text-red-400' : 'opacity-40'"
              role="status"
              aria-live="polite"
              aria-atomic="true"
              >{{ resultLabel }}</span
            >
          </div>

          <ui-input
            v-model="state.replaceWith"
            :placeholder="translations.search.replacePlaceholder"
            class="replace-field min-w-0"
          />

          <ui-button
            v-keep-focus
            v-tooltip="translations.search.clear"
            icon
            :aria-label="translations.search.clear"
            class="shrink-0"
            @click="clearSearch"
          >
            <v-remixicon name="riDeleteBackLine" class="size-5" />
          </ui-button>
          <ui-button
            v-keep-focus
            v-tooltip="translations.searchReplace?.altEnter || 'Alt+Enter'"
            :disabled="!state.replaceWith || !state.query"
            class="shrink-0"
            @click="replaceText"
          >
            {{ translations.search.replace || 'Replace' }}
          </ui-button>
          <ui-button
            v-keep-focus
            v-tooltip="translations.searchReplace?.ctrlAltEnter || 'Ctrl+Alt+Enter'"
            :disabled="!state.replaceWith || !state.query"
            class="shrink-0"
            @click="replaceAllText"
          >
            {{ translations.search.replaceAll || 'Replace All' }}
          </ui-button>
          <ui-button
            v-keep-focus
            v-tooltip="translations.search.caseSensitive || 'Match case'"
            icon
            :color="state.caseSensitive ? toggleOn : toggleOff"
            :aria-label="translations.search.caseSensitive || 'Match case'"
            :aria-pressed="state.caseSensitive"
            class="shrink-0"
            @click="toggleCaseSensitive"
          >
            <v-remixicon name="riFontSize" class="size-5" />
          </ui-button>
          <ui-button
            v-keep-focus
            icon
            :disabled="!state.query || state.resultCount === 0"
            :aria-label="translations.search.previous || 'Previous result'"
            class="shrink-0"
            @click="findPreviousResult"
          >
            <v-remixicon name="riArrowUpLine" class="size-5" />
          </ui-button>
          <ui-button
            v-keep-focus
            icon
            :disabled="!state.query || state.resultCount === 0"
            :aria-label="translations.search.next || 'Next result'"
            class="shrink-0"
            @click="findNextResult"
          >
            <v-remixicon name="riArrowDownLine" class="size-5" />
          </ui-button>
          <ui-button
            v-keep-focus
            icon
            :aria-label="translations.common?.close || 'Close'"
            class="shrink-0"
            @click="$emit('close')"
          >
            <v-remixicon name="riCloseLine" class="size-5" />
          </ui-button>
        </div>

        <div class="mobile-bar">
          <div class="flex items-center gap-2 search-row">
            <div class="relative min-w-0 flex-1 find-field">
              <ui-input
                v-model="state.query"
                ref="mobileSearchInput"
                autofocus
                prepend-icon="riSearchLine"
                :placeholder="translations.search.searchPlaceholder"
                class="w-full editor-search"
              />
              <span
                class="pointer-events-none absolute right-2 rtl:left-2 top-1/2 -translate-y-1/2 text-xs font-medium tabular-nums"
                :class="noResults ? 'text-red-500 dark:text-red-400' : 'opacity-40'"
                role="status"
                aria-live="polite"
                aria-atomic="true"
                >{{ resultLabel }}</span
              >
            </div>
            <ui-button
              v-keep-focus
              icon
              :disabled="!state.query || state.resultCount === 0"
              :aria-label="translations.search.previous || 'Previous result'"
              class="shrink-0"
              @click="findPreviousResult"
            >
              <v-remixicon name="riArrowUpLine" class="size-5" />
            </ui-button>
            <ui-button
              v-keep-focus
              icon
              :disabled="!state.query || state.resultCount === 0"
              :aria-label="translations.search.next || 'Next result'"
              class="shrink-0"
              @click="findNextResult"
            >
              <v-remixicon name="riArrowDownLine" class="size-5" />
            </ui-button>
            <ui-button
              v-keep-focus
              v-tooltip="translations.search.replace || 'Replace'"
              icon
              :aria-label="translations.search.replace || 'Replace'"
              :aria-expanded="state.showReplace"
              class="shrink-0"
              @click="state.showReplace = !state.showReplace"
            >
              <v-remixicon
                :name="state.showReplace ? 'riArrowUpSLine' : 'riArrowDownSLine'"
                class="size-5"
              />
            </ui-button>
            <ui-button
              v-keep-focus
              icon
              :aria-label="translations.common?.close || 'Close'"
              class="shrink-0"
              @click="$emit('close')"
            >
              <v-remixicon name="riCloseLine" class="size-5" />
            </ui-button>
          </div>

          <div
            class="replace-row overflow-hidden transition-all duration-200 ease-in-out"
            :class="[
              state.showReplace ? 'max-h-20 opacity-100' : 'max-h-0 opacity-0',
              { 'replace-expanded': state.showReplace },
            ]"
            :inert="state.showReplace ? null : ''"
          >
            <div class="border-t mt-2 border-neutral-200 dark:border-neutral-700 p-2">
              <div class="flex items-center gap-2">
                <ui-input
                  v-model="state.replaceWith"
                  :placeholder="translations.search.replacePlaceholder"
                  class="min-w-0 flex-1"
                />
                <ui-button
                  v-keep-focus
                  :disabled="!state.replaceWith || !state.query"
                  class="shrink-0"
                  @click="replaceText"
                >
                  {{ translations.search.replace || 'Replace' }}
                </ui-button>
                <ui-button
                  v-keep-focus
                  :disabled="!state.replaceWith || !state.query"
                  class="shrink-0"
                  @click="replaceAllText"
                >
                  {{ translations.search.replaceAll || 'All' }}
                </ui-button>
                <ui-button
                  v-keep-focus
                  v-tooltip="translations.search.caseSensitive || 'Match case'"
                  icon
                  :color="state.caseSensitive ? toggleOn : toggleOff"
                  :aria-label="translations.search.caseSensitive || 'Match case'"
                  :aria-pressed="state.caseSensitive"
                  class="shrink-0"
                  @click="toggleCaseSensitive"
                >
                  <v-remixicon name="riFontSize" class="size-5" />
                </ui-button>
                <ui-button
                  v-keep-focus
                  v-tooltip="translations.search.useRegex"
                  icon
                  :color="state.useRegex ? toggleOn : toggleOff"
                  :aria-label="translations.search.useRegex"
                  :aria-pressed="state.useRegex"
                  class="shrink-0"
                  @click="toggleRegex"
                >
                  <v-remixicon name="mdiRegex" class="size-5" />
                </ui-button>
              </div>
            </div>
          </div>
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
  watch,
} from 'vue';
import { debounce } from '@/utils/helpers';
import { centerPosInView } from '@/utils/ui/scroll';
import { useTranslations } from '@/composable/useTranslations';
import { useSidebarAwareOverlay } from '@/composable/useSidebarAwareOverlay';
import { useUiState } from '@/composable/useUiState';
import { backend } from '@/lib/tauri-bridge';
import { foldState } from '@/lib/foldable';
import Mousetrap from '@/lib/mousetrap';

// Shared class strings so the template stays readable.
const toggleOn =
  'bg-primary/15 text-primary dark:bg-secondary/20 dark:text-secondary';
const toggleOff =
  'text-neutral-500 hover:bg-neutral-200 dark:text-neutral-400 dark:hover:bg-neutral-700';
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
  setup(props, { emit }) {
    const { translations } = useTranslations();
    const { boundsStyle } = useSidebarAwareOverlay();
    const uiState = useUiState();
    uiState.searchOpen = true;
    const desktopSearchInput = ref(null);
    const mobileSearchInput = ref(null);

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
      // The scan may already be case-sensitive or in regex mode from last time.
      useRegex: Boolean(props.editor?.storage?.searchAndReplace?.useRegex),
      caseSensitive: Boolean(
        props.editor?.storage?.searchAndReplace?.caseSensitive,
      ),
      showReplace: false,
      resultIndex: -1,
      resultCount: 0,
    });

    const noResults = computed(
      () => state.query !== '' && state.resultCount === 0,
    );

    // "3/12", or "No results" for a query with no match; the empty field keeps
    // the plain "0/0".
    const resultLabel = computed(() => {
      if (state.query && state.resultCount === 0) {
        return translations.value.search?.noResults || 'No results';
      }
      const shown = state.resultCount === 0 ? 0 : state.resultIndex + 1;
      return `${shown}/${state.resultCount}`;
    });

    function syncSearchState() {
      const { results, resultIndex } =
        props.editor?.storage?.searchAndReplace || {};
      state.resultIndex = resultIndex ?? -1;
      state.resultCount = results?.length || 0;
    }

    function toggleRegex() {
      if (!props.editor) return;
      state.useRegex = !state.useRegex;
      // The extension owns the flag, so the scan picks up the toggle.
      props.editor.commands.setUseRegex(state.useRegex);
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

    // Watch the values instead of @keyup: keyup also fires for Enter/arrows,
    // which re-ran the search and could reset the current result.
    watch(() => state.query, startSearch);
    watch(
      () => state.replaceWith,
      (value) => props.editor?.commands.setReplaceTerm(value),
    );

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
      syncSearchState();
    }

    function replaceAllText() {
      if (!props.editor || !state.replaceWith) return;
      props.editor.commands.replaceAll();
      syncSearchState();
    }

    function toggleCaseSensitive() {
      if (!props.editor) return;
      state.caseSensitive = !state.caseSensitive;
      props.editor.commands.setCaseSensitive(state.caseSensitive);
      syncSearchState();
    }

    const shortcuts = {
      // The field loses focus when a result scrolls the editor into view.
      esc: () => emit('close'),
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

        // The query watcher kicks off the search.
        if (text) state.query = text;
      }

      nextTick(() => {
        const fields = [desktopSearchInput.value, mobileSearchInput.value]
          .map((cmp) => cmp?.$el?.querySelector?.('input') ?? cmp?.$el)
          .filter(Boolean);
        const el = fields.find((field) => field.offsetParent !== null) ?? fields[0];
        if (el) {
          el.focus({ preventScroll: window.innerWidth < 768 });
          el.select?.();
        }
      });
    });

    onUnmounted(() => {
      uiState.searchOpen = false;
      // Unbind first: the early return below must not leak the shortcuts.
      Mousetrap.unbind(shortcutKeys);
      if (!props.editor) return;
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
      desktopSearchInput,
      mobileSearchInput,
      toggleOn,
      toggleOff,
      noResults,
      resultLabel,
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
.search-overlay {
  container-type: inline-size;
  container-name: search;
}

.desktop-bar {
  display: none;
}

.mobile-bar {
  display: block;
}

.search-surface .mobile-bar .find-field {
  flex: 1 1 auto;
  min-width: 0;
}

.search-surface .mobile-bar > div:first-child {
  flex-wrap: wrap;
}

.replace-row {
  transition: all 200ms ease-in-out;
}

@container search (min-width: 56rem) {
  .mobile-bar {
    display: none;
  }

  .desktop-bar {
    display: flex;
  }

  .find-field {
    flex: 1 1 15rem;
    min-width: 0;
  }

  .replace-field {
    flex: 1 1 11rem;
    min-width: 0;
  }
}

@container search (max-width: 55.99rem) {
  .desktop-bar {
    display: none;
  }

  .mobile-bar {
    display: block;
  }
}

@media (prefers-reduced-motion: reduce) {
  .replace-row {
    transition: none;
  }
}
</style>
