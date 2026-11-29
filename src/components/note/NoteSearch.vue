<template>
  <div
    class="fixed inset-x-0 z-40 flex justify-center pointer-events-none bottom-4 search-overlay px-2"
    :style="wrapperStyle"
  >
    <ui-card
      tag="div"
      class="pointer-events-auto w-[min(100%,36rem)] border-neutral-200 dark:border-neutral-800"
      bg="bg-white dark:bg-neutral-900"
      radius="rounded-xl"
      padding="p-1.5"
    >
      <div class="search-row flex flex-wrap items-center gap-1">
        <ui-input
          v-model="state.query"
          ref="searchInput"
          prepend-icon="riSearchLine"
          radius="lg"
          :placeholder="translations.search.searchPlaceholder"
          class="min-w-0 flex-1 basis-56"
          @keyup="startSearch"
        >
          <template #append>
            <span
              class="text-xs font-medium tabular-nums text-neutral-500 dark:text-neutral-400"
            >
              {{ state.resultIndex + 1 || 0 }}/{{ state.resultCount }}
            </span>
            <ui-button
              v-if="state.query"
              v-keep-focus
              v-tooltip="translations.search.clear"
              icon
              :aria-label="translations.search.clear"
              class="!h-7 !w-7 !rounded-lg !p-0 shrink-0"
              @click="clearSearch"
            >
              <v-remixicon
                name="riDeleteBackLine"
                class="size-5 text-neutral-500 dark:text-neutral-400"
              />
            </ui-button>
          </template>
        </ui-input>

        <div class="flex items-center gap-0.5">
          <ui-button
            v-keep-focus
            v-tooltip="translations.search.caseSensitive || 'Match case'"
            icon
            :color="toggleClass(state.caseSensitive)"
            :aria-label="translations.search.caseSensitive || 'Match case'"
            :aria-pressed="state.caseSensitive"
            class="!h-8 !w-8 !rounded-lg !p-0 shrink-0"
            @click="toggleCaseSensitive"
          >
            <v-remixicon name="riFontSize" class="size-6" />
          </ui-button>
          <ui-button
            v-keep-focus
            v-tooltip="translations.search.useRegex"
            icon
            :color="toggleClass(state.useRegex)"
            :aria-label="translations.search.useRegex"
            :aria-pressed="state.useRegex"
            class="!h-8 !w-8 !rounded-lg !p-0 shrink-0"
            @click="toggleRegex"
          >
            <v-remixicon name="mdiRegex" class="size-6" />
          </ui-button>

          <span class="mx-0.5 h-5 shrink-0 border-r border-neutral-200 dark:border-neutral-700" />

          <ui-button
            v-keep-focus
            icon
            :disabled="!state.query || state.resultCount === 0"
            :color="toggleClass(false)"
            :aria-label="translations.search.previous || 'Previous result'"
            class="!h-8 !w-8 !rounded-lg !p-0 shrink-0"
            @click="findPreviousResult"
          >
            <v-remixicon name="riArrowUpLine" class="size-6" />
          </ui-button>
          <ui-button
            v-keep-focus
            icon
            :disabled="!state.query || state.resultCount === 0"
            :color="toggleClass(false)"
            :aria-label="translations.search.next || 'Next result'"
            class="!h-8 !w-8 !rounded-lg !p-0 shrink-0"
            @click="findNextResult"
          >
            <v-remixicon name="riArrowDownLine" class="size-6" />
          </ui-button>

          <span class="mx-0.5 h-5 shrink-0 border-r border-neutral-200 dark:border-neutral-700" />

          <ui-button
            v-keep-focus
            v-tooltip="translations.search.replace || 'Replace'"
            icon
            :color="toggleClass(false)"
            :aria-label="translations.search.replace || 'Replace'"
            :aria-expanded="state.showReplace"
            class="!h-8 !w-8 !rounded-lg !p-0 shrink-0"
            @click="state.showReplace = !state.showReplace"
          >
            <v-remixicon
              :name="state.showReplace ? 'riArrowUpSLine' : 'riArrowDownSLine'"
              class="size-6"
            />
          </ui-button>
          <ui-button
            v-keep-focus
            icon
            :color="toggleClass(false)"
            :aria-label="translations.common?.close || 'Close'"
            class="!h-8 !w-8 !rounded-lg !p-0 shrink-0"
            @click="$emit('close')"
          >
            <v-remixicon name="riCloseLine" class="size-6" />
          </ui-button>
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
          <ui-input
            v-model="state.replaceWith"
            radius="lg"
            :placeholder="translations.search.replacePlaceholder"
            class="min-w-0 flex-1"
            @keyup="startSearch"
          />
          <ui-button
            v-keep-focus
            v-tooltip="translations.searchReplace?.altEnter || 'Alt+Enter'"
            :disabled="!state.replaceWith || !state.query"
            class="!h-8 !rounded-lg !px-3 !py-1 !text-sm shrink-0"
            @click="replaceText"
          >
            {{ translations.search.replace || 'Replace' }}
          </ui-button>
          <ui-button
            v-keep-focus
            v-tooltip="translations.searchReplace?.ctrlAltEnter || 'Ctrl+Alt+Enter'"
            :disabled="!state.replaceWith || !state.query"
            class="!h-8 !rounded-lg !px-3 !py-1 !text-sm shrink-0"
            @click="replaceAllText"
          >
            {{ translations.search.replaceAll || 'Replace All' }}
          </ui-button>
        </div>
      </div>
    </ui-card>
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
        : 'bg-transparent text-neutral-600 dark:text-neutral-400';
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
