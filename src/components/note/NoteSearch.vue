<template>
  <div
    class="fixed inset-x-0 z-40 flex justify-center pointer-events-none bottom-4 search-overlay px-2"
    :class="{ 'runtime-compact': runtimeCompact }"
    :style="wrapperStyle"
  >
    <div class="note-search-frame w-full">
      <div
        class="pointer-events-auto relative w-[min(100%,56rem)] overflow-hidden rounded-[1.25rem] bg-white shadow-[var(--shadow-md)] dark:bg-neutral-900"
      >
        <!-- Desktop Layout -->
        <div class="search-desktop p-2 space-y-2">
          <div class="flex items-center gap-2">
            <ui-button
              v-keep-focus
              v-tooltip="translations.search.useRegex"
              icon
              class="shrink-0"
              :aria-label="translations.search.useRegex"
              :class="{ 'text-primary': state.useRegex }"
              @click="toggleRegex"
            >
              <v-remixicon name="mdiRegex" />
            </ui-button>

            <div class="relative flex-1 min-w-[10rem]">
              <ui-input
                v-model="state.query"
                autofocus
                prepend-icon="riSearchLine"
                :placeholder="translations.search.searchPlaceholder"
                class="w-full editor-search"
                @keyup="startSearch"
              />
              <div
                class="pointer-events-none absolute right-3 rtl:left-3 top-1/2 -translate-y-1/2 text-xs font-medium tabular-nums text-neutral-500 dark:text-neutral-400"
              >
                {{ state.resultIndex + 1 || 0 }}/{{ state.resultCount }}
              </div>
            </div>

            <ui-button
              v-keep-focus
              v-tooltip="translations.search.clear"
              icon
              class="shrink-0"
              :aria-label="translations.search.clear"
              @click="clearSearch"
            >
              <v-remixicon name="riDeleteBackLine" />
            </ui-button>

            <ui-button
              v-keep-focus
              icon
              class="shrink-0"
              :aria-label="translations.search.caseSensitive || 'Match case'"
              :class="{ 'text-primary': state.caseSensitive }"
              @click="toggleCaseSensitive"
            >
              <v-remixicon name="riFontSize" />
            </ui-button>

            <div class="flex items-center shrink-0">
              <ui-button
                v-keep-focus
                :disabled="!state.query || state.resultCount === 0"
                icon
                :aria-label="translations.search.previous || 'Previous result'"
                @click="findPreviousResult"
              >
                <v-remixicon name="riArrowUpLine" class="text-neutral-600 dark:text-neutral-400" />
              </ui-button>
              <ui-button
                v-keep-focus
                :disabled="!state.query || state.resultCount === 0"
                icon
                :aria-label="translations.search.next || 'Next result'"
                @click="findNextResult"
              >
                <v-remixicon name="riArrowDownLine" class="text-neutral-600 dark:text-neutral-400" />
              </ui-button>
            </div>

            <ui-button
              v-keep-focus
              icon
              class="shrink-0"
              :aria-label="translations.common?.close || 'Close'"
              @click="$emit('close')"
            >
              <v-remixicon name="riCloseLine" class="text-neutral-600 dark:text-neutral-400" />
            </ui-button>
          </div>

          <div class="flex items-center gap-2">
            <ui-input
              v-model="state.replaceWith"
              :placeholder="translations.search.replacePlaceholder"
              class="flex-1 min-w-[10rem]"
              @keyup="startSearch"
            />
            <ui-button
              v-keep-focus
              v-tooltip="translations.searchReplace?.altEnter || 'Alt+Enter'"
              :disabled="!state.replaceWith"
              class="shrink-0"
              @click="replaceText"
            >
              {{ translations.search.replace || 'Replace' }}
            </ui-button>
            <ui-button
              v-keep-focus
              v-tooltip="translations.searchReplace?.ctrlAltEnter || 'Ctrl+Alt+Enter'"
              :disabled="!state.replaceWith"
              class="shrink-0"
              @click="replaceAllText"
            >
              {{ translations.search.replaceAll || 'Replace All' }}
            </ui-button>
          </div>
        </div>

        <!-- Mobile Layout -->
        <div class="search-compact">
          <!-- Search Row -->
          <div class="flex items-center gap-2 p-2">
            <div class="relative flex-1 min-w-0">
              <ui-input
                v-model="state.query"
                ref="mobileSearchInput"
                prepend-icon="riSearchLine"
                :placeholder="translations.search.searchPlaceholder"
                class="w-full editor-search"
                @keyup="startSearch"
              />
              <div
                class="pointer-events-none absolute right-3 rtl:left-3 top-1/2 -translate-y-1/2 text-xs font-medium tabular-nums text-neutral-500 dark:text-neutral-400"
              >
                {{ state.resultIndex + 1 || 0 }}/{{ state.resultCount }}
              </div>
            </div>

            <div class="flex items-center gap-1">
              <ui-button
                v-keep-focus
                :disabled="!state.query || state.resultCount === 0"
                icon
                class="p-2"
                :aria-label="translations.search.previous || 'Previous result'"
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
                icon
                class="p-2"
                :aria-label="translations.search.next || 'Next result'"
                @click="findNextResult"
              >
                <v-remixicon
                  name="riArrowDownLine"
                  class="w-4 h-4 text-neutral-600 dark:text-neutral-400"
                />
              </ui-button>
            </div>

            <ui-button
              v-keep-focus
              icon
              class="p-2"
              :aria-label="translations.search.toggleReplace || 'Toggle replace'"
              @click="state.showReplace = !state.showReplace"
            >
              <v-remixicon
                :name="state.showReplace ? 'riArrowUpSLine' : 'riArrowDownSLine'"
                class="w-4 h-4 text-neutral-600 dark:text-neutral-400"
              />
            </ui-button>

            <ui-button
              v-keep-focus
              icon
              class="p-2"
              :aria-label="translations.common?.close || 'Close'"
              @click="$emit('close')"
            >
              <v-remixicon
                name="riCloseLine"
                class="w-4 h-4 text-neutral-600 dark:text-neutral-400"
              />
            </ui-button>
          </div>

          <!-- Replace Row (Collapsible) -->
          <div
            :class="[
              'transition-[max-height,opacity] duration-200 ease-[var(--ease-standard)] motion-reduce:transition-none overflow-hidden',
              state.showReplace ? 'max-h-20 opacity-100' : 'max-h-0 opacity-0',
            ]"
          >
            <div class="border-t border-neutral-200 dark:border-neutral-700 p-2">
              <div class="flex items-center gap-2">
                <ui-input
                  v-model="state.replaceWith"
                  :placeholder="translations.search.replacePlaceholder"
                  class="flex-1 min-w-0"
                  @keyup="startSearch"
                />

                <div class="flex items-center gap-1">
                  <ui-button
                    v-keep-focus
                    :disabled="!state.replaceWith || !state.query"
                    class="px-3 py-2 text-xs"
                    @click="replaceText"
                  >
                    {{ translations.search.replace || 'Replace' }}
                  </ui-button>

                  <ui-button
                    v-keep-focus
                    :disabled="!state.replaceWith || !state.query"
                    class="px-3 py-2 text-xs"
                    @click="replaceAllText"
                  >
                    {{ translations.search.replaceAll || 'All' }}
                  </ui-button>

                  <ui-button
                    v-keep-focus
                    icon
                    class="p-2"
                    :aria-label="translations.search.caseSensitive || 'Match case'"
                    :class="{ 'text-primary': state.caseSensitive }"
                    @click="toggleCaseSensitive"
                  >
                    <v-remixicon name="riFontSize" class="w-4 h-4" />
                  </ui-button>
                </div>
              </div>
            </div>
          </div>
        </div>
      </div>
    </div>
  </div>
</template>

<script>
import { shallowReactive, onMounted, onUnmounted, ref, nextTick, computed } from 'vue';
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
    const mobileSearchInput = ref(null);

    // Presentation, not user agent: the unfolded Duo is a regular-width canvas
    // and gets the single-row layout.
    const isMobile = backend.isMobileRuntime() && !foldState.isFoldable;
    const runtimeCompact = computed(
      () => isMobile || (foldState.isFoldable && foldState.orientation !== 'none'),
    );

    const wrapperStyle = computed(() => {
      return {
        ...boundsStyle.value,
        ...(isMobile ? { bottom: 'var(--app-keyboard-inset-bottom, 1rem)' } : {}),
      };
    });

    const state = shallowReactive({
      query: '',
      replaceWith: '',
      useRegex: false,
      caseSensitive: false,
      showReplace: false, // Added for mobile toggle
      resultIndex: -1,
      resultCount: 0,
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
          } catch { /* editor destroyed or position invalid */ }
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
      if (!props.editor) return;
      const { state: editorState } = props.editor;
      const { from, to } = editorState.selection;
      const text = editorState.doc.textBetween(from, to, ' ');

      if (text) {
        state.query = text;
        startSearch();
      }

      nextTick(() => {
        const el =
          mobileSearchInput.value?.$el?.querySelector?.('input') ??
          mobileSearchInput.value?.$el;
        if (el) {
          el.focus({ preventScroll: window.innerWidth < 768 });
        }
      });
    });

    onUnmounted(() => {
      uiState.searchOpen = false;
      if (!props.editor) return;
      state.query = '';
      state.replaceWith = '';
      props.editor.commands.setSearchTerm('');
      props.editor.commands.setReplaceTerm('');
      props.editor.commands.resetIndex();
      Mousetrap.unbind(shortcutKeys);
    });

    return {
      props,
      state,
      translations,
      wrapperStyle,
      isMobile,
      runtimeCompact,
      mobileSearchInput,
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
.note-search-frame {
  container: note-search / inline-size;
}

.search-compact {
  display: none;
}

@container note-search (max-width: 42rem) {
  .search-desktop {
    display: none;
  }

  .search-compact {
    display: block;
  }
}

.runtime-compact .search-desktop {
  display: none;
}

.runtime-compact .search-compact {
  display: block;
}
</style>
