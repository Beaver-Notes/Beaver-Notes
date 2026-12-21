<template>
  <div>
    <mobile-sync-strip v-if="isMobile" />

    <div class="container pt-5">
      <div class="flex flex-col gap-2 mb-6">
        <div class="flex items-center gap-3 min-w-0">
          <span v-if="folder.icon" class="text-2xl select-none shrink-0">
            {{ folder.icon }}
          </span>
          <v-remixicon
            v-else
            name="riFolder5Fill"
            class="w-6 h-6 shrink-0"
            :style="{ color: folder.color || '#6B7280' }"
          />
          <h1
            class="text-2xl md:text-3xl font-bold flex-1 min-w-0 truncate whitespace-nowrap"
          >
            {{ folder.name || translations.index.untitledFolder }}
          </h1>
        </div>

        <nav aria-label="Breadcrumb" class="text-sm">
          <ol class="flex flex-wrap items-center gap-1">
            <li>
              <router-link
                to="/"
                class="font-medium px-2 py-1 rounded-lg shrink-0 transition-colors"
                :class="
                  dragOverBreadcrumb === null
                    ? 'bg-primary/10 text-primary ring-1 ring-primary/30'
                    : 'bg-input hover:text-primary'
                "
                @dragover="handleBreadcrumbDragOver($event, null)"
                @dragleave="handleBreadcrumbDragLeave($event, null)"
                @drop="handleBreadcrumbDrop($event, null)"
              >
                {{ translations.index.home }}
              </router-link>
            </li>

            <template
              v-for="(pathFolder, index) in folderPath"
              :key="pathFolder?.id ?? index"
            >
              <li class="mx-1">/</li>

              <li
                v-if="index < folderPath.length - 1 && pathFolder?.id"
                class="min-w-0"
              >
                <router-link
                  :to="`/folder/${pathFolder.id}`"
                  class="font-medium px-2 py-1 rounded-lg shrink-0 inline-block align-middle max-w-[10rem] md:max-w-[14rem] lg:max-w-[18rem] transition-colors"
                  :class="
                    dragOverBreadcrumb === pathFolder.id
                      ? 'bg-primary/10 text-primary ring-1 ring-primary/30'
                      : 'bg-input hover:text-primary'
                  "
                  :title="pathFolder?.name || translations.index.untitledFolder"
                  @dragover="handleBreadcrumbDragOver($event, pathFolder.id)"
                  @dragleave="handleBreadcrumbDragLeave($event, pathFolder.id)"
                  @drop="handleBreadcrumbDrop($event, pathFolder.id)"
                >
                  <span class="truncate">
                    {{ pathFolder?.name || translations.index.untitledFolder }}
                  </span>
                </router-link>
              </li>

              <li v-else class="font-medium min-w-0">
                <span
                  class="text-primary font-medium bg-input px-2 py-1 rounded-lg shrink-0 inline-block align-middle max-w-[10rem] md:max-w-[14rem] lg:max-w-[18rem] truncate"
                  :title="pathFolder?.name || translations.index.untitledFolder"
                  aria-current="page"
                  @dragover="
                    handleBreadcrumbDragOver($event, currentFolderId)
                  "
                  @drop="handleBreadcrumbDrop($event, currentFolderId)"
                >
                  {{ pathFolder?.name || translations.index.untitledFolder }}
                </span>
              </li>
            </template>
          </ol>
        </nav>
      </div>
      <home-search
        v-model:query="state.query"
        v-model:label="state.activeLabel"
        v-model:sort-by="state.sortBy"
        v-model:sort-order="state.sortOrder"
      />
    </div>

    <div
      class="container md:pb-5"
      @mousedown="handleMouseDown"
      @click="handleGridClick"
    >
      <Teleport to="body">
        <div
          v-if="isSelecting"
          class="fixed border-2 border-primary bg-primary/30 pointer-events-none z-50"
          :style="selectionBoxStyle"
        />
      </Teleport>

      <template v-if="noteStore.notes.length !== 0 || folders.all.length !== 0">
        <section v-if="folders.all.length" class="mb-10">
          <p
            class="text-gray-600 dark:text-[color:var(--selected-dark-text)] capitalize mt-2 mb-4"
          >
            {{ translations.index.folders }}
          </p>
          <TransitionGroup
            tag="div"
            :css="isSorting"
            :name="isSorting ? 'sort-cards' : undefined"
            class="folder-grid"
          >
            <div
              v-for="childFolder in folders.all"
              :key="childFolder.id"
              :data-item-id="`folder-${childFolder.id}`"
              class="folder-grid__item"
              @click="
                handleItemClick(
                  $event,
                  'folder',
                  childFolder.id,
                  getAllVisibleItems,
                )
              "
              @touchstart="
                handleItemTouchStart($event, 'folder', childFolder.id)
              "
              @touchmove="handleItemTouchMove($event)"
              @touchend="handleItemTouchEnd($event, 'folder', childFolder.id)"
              @touchcancel="handleItemTouchCancel"
            >
              <home-folder-card
                :key="childFolder.id"
                :folder="childFolder"
                :disable-open="selectionMode"
                :is-drag-over="dragOverFolderId === childFolder.id"
                :highlight-query="state.query"
                :class="{
                  'transform scale-[1.02]':
                    dragOverFolderId === childFolder.id ||
                    (state.query && highlightedFolderIds.has(childFolder.id)),
                  'transform scale-[1.02] transition-transform duration-200':
                    selectedItems.has(`folder-${childFolder.id}`),
                }"
                class="[contain:layout_style]"
                draggable="true"
                @dragstart="handleFolderDragStart($event, childFolder.id)"
                @dragend="handleDragEnd"
                @dragover="handleDragOver($event, childFolder.id)"
                @dragleave="handleDragLeave"
                @drop="handleDrop($event, childFolder.id)"
              />
            </div>
          </TransitionGroup>
        </section>

        <section
          v-for="name in $route.query.archived
            ? ['archived']
            : ['bookmarked', 'all']"
          :key="name"
          class="mb-12"
        >
          <template v-if="notes[name].length !== 0">
            <p
              class="text-gray-600 dark:text-[color:var(--selected-dark-text)] capitalize mt-2 mb-4"
            >
              {{ translations.index[name] }}
            </p>

            <home-note-masonry
              :notes="notes[name]"
              :date-key="state.sortBy === 'updatedAt' ? 'updatedAt' : 'createdAt'"
              :selected-items="selectedItems"
              :selection-mode="selectionMode"
              :pulse="isFiltering"
              :highlight-query="state.query"
              :gap-px="24"
              @item-click="
                handleItemClick(
                  $event.event,
                  'note',
                  $event.noteId,
                  getAllVisibleItems,
                )
              "
              @item-touchstart="
                handleItemTouchStart($event.event, 'note', $event.noteId)
              "
              @item-touchmove="handleItemTouchMove($event.event)"
              @item-touchend="
                handleItemTouchEnd($event.event, 'note', $event.noteId)
              "
              @item-touchcancel="handleItemTouchCancel"
              @dragstart="handleNoteDragStart($event.event, $event.noteId)"
              @dragend="handleDragEnd($event.event)"
              @update:label="state.activeLabel = $event"
              @update="noteStore.update($event.noteId, $event.payload)"
              @move="openMoveForNote"
            />
          </template>
        </section>
      </template>

      <empty-state
        v-if="
          uiState.workspaceReady &&
          notes.all.length === 0 &&
          notes.bookmarked.length === 0 &&
          notes.archived.length === 0 &&
          folders.all.length === 0
        "
        class="flex items-center justify-center min-h-[calc(100vh-250px)]"
      />

      <folder-tree
        v-model="showMoveModal"
        v-bind="
          resolveMoveModalParams(
            moveTarget,
            selectedNotes,
            selectedFolders,
            moveMode,
          )
        "
        @moved="moveTarget ? handleSingleMoved : handleMoved"
      />
    </div>
    <actions
      :selected-items="selectedItems"
      @delete="bulkDelete"
      @move="bulkMove"
      @clear="clearSelection"
    />
  </div>
</template>

<script>
import { computed, reactive, ref, watch, onMounted, onUnmounted, toRef } from 'vue';
import emitter from 'tiny-emitter/instance';
import { useTranslations } from '@/composable/useTranslations';
import { useRoute, useRouter } from 'vue-router';
import { useNoteStore } from '@/store/note';
import { useLabelStore } from '@/store/label';
import { useDialog } from '@/lib/dialog';
import { sortArray } from '@/utils/helpers/index.js';
import { memoizedSort } from '@/utils/helpers/memoized-sort.js';
import HomeNoteMasonry from '@/components/home/HomeNoteMasonry.vue';
import HomeFolderCard from '@/components/home/HomeFolderCard.vue';
import { useFolderStore } from '@/store/folder';
import HomeSearch from '@/components/home/HomeSearch.vue';
import FolderTree from '@/components/home/FolderTree.vue';
import Actions from '@/components/home/Actions.vue';
import { useNotesBrowser } from '@/composable/useNotesBrowser';
import { useSearchResults } from '@/composable/useSearchResults.js';
import { resolveMoveModalParams } from '@/utils/ui/move-modal-params.js';
import { useNoteMove } from '@/composable/useNoteMove';
import { useSelectionBar } from '@/composable/useSelectionBar';
import EmptyState from '@/components/app/EmptyState.vue';
import MobileSyncStrip from '@/components/app/MobileSyncStrip.vue';
import { isMobileRuntime } from '@/lib/tauri/runtime';
import { noteDateEpoch } from '@/utils/note/timestamps.js';
import { useUiState } from '@/composable/useUiState';

export default {
  components: {
    HomeNoteMasonry,
    HomeSearch,
    EmptyState,
    HomeFolderCard,
    FolderTree,
    Actions,
    MobileSyncStrip,
  },
  setup() {
    const { translations } = useTranslations();
    const isMobile = isMobileRuntime();
    const highlightedFolderIds = ref(new Set());
    const route = useRoute();
    const router = useRouter();
    const noteStore = useNoteStore();
    const folderStore = useFolderStore();
    const labelStore = useLabelStore();
    const dialog = useDialog();
    const uiState = useUiState();
    const state = reactive({
      query: '',
      activeLabel: '',
      sortBy: 'createdAt',
      sortOrder: 'asc',
    });
    const currentFolderId = computed(() => route.params.id);
    const dragOverBreadcrumb = ref(undefined);

    const { results: searchResults } = useSearchResults(
      toRef(state, 'query'),
      computed(() => ({
        label: state.activeLabel,
        folderId: currentFolderId.value,
        limit: 50,
      })),
    );

    const notes = computed(() => {
      const ranked = searchResults.value.map((r) => r.note);
      // Empty and label-only queries have no score signal; keep the sort.
      const q = state.query.trim();
      const ordered =
        q === '' || /^#\S*$/.test(q)
          ? memoizedSort({
              data: ranked,
              order: state.sortOrder,
              key: state.sortBy,
            })
          : ranked;
      return filterNotes(ordered);
    });

    const folders = computed(() => {
      const isArchiveView = route.query.archived === 'true';

      let childFolders = folderStore.folders.filter(
        (f) =>
          f.parentId === currentFolderId.value,
      );

      // Archive view: only archived folders; normal view: only non-archived.
      childFolders = childFolders.filter((f) =>
        isArchiveView ? f.isArchived : !f.isArchived,
      );

      return {
        all: filterFolders(childFolders),
        bookmarked: [],
        archived: [],
      };
    });

    function filterNotes(notes) {
      const filteredNotes = {
        all: [],
        archived: [],
        bookmarked: [],
      };

      notes.forEach((note) => {
        const { isArchived, isBookmarked, labels } = note;

        if (state.activeLabel && !labels?.includes(state.activeLabel)) return;

        if (isArchived) return filteredNotes.archived.push(note);

        if (isBookmarked) {
          filteredNotes.bookmarked.push(note);
        } else {
          filteredNotes.all.push(note);
        }
      });

      return filteredNotes;
    }

    function filterFolders(folders) {
      return folders.filter((folder) => {
        const normalizedName =
          folder.name && folder.name.trim() !== ''
            ? folder.name
            : translations.value.card?.untitledFolder || '';

        const queryLower = state.query.toLocaleLowerCase();
        const matchesQuery = normalizedName
          .toLocaleLowerCase()
          .includes(queryLower);

        return matchesQuery;
      });
    }

    function deleteLabel(id) {
      labelStore.delete(id).then(() => {
        state.activeLabel = '';
      });
    }

    const pageController = useNotesBrowser({
      state,
      route,
      router,
      noteStore,
      folderStore,
      dialog,
      translations,
      notes,
      folders,
      enableFilterPulse: true,
      listenForLabelEvents: true,
    });

    const { showMoveModal } = pageController;
    const noteMove = useNoteMove(showMoveModal);

    const selectionBar = useSelectionBar();
    watch(
      () => pageController.selectedItems.value,
      (items) => {
        selectionBar.syncSelection(items, {
          onClear: pageController.clearSelection,
          onDelete: pageController.bulkDelete,
          onMove: pageController.bulkMove,
        });
      },
      { immediate: true },
    );

    const folder = computed(() => {
      if (!currentFolderId.value) return null;
      return folderStore.getById(currentFolderId.value) ?? null;
    });

    const childFolders = computed(() => {
      if (!currentFolderId.value) return [];
      return folderStore
        .getByParent(currentFolderId.value)
        .filter((f) => f?.id)
        .sort((a, b) => a.name.localeCompare(b.name));
    });

    const notesInFolder = computed(() => {
      if (!currentFolderId.value) return [];
      return noteStore
        .getByFolder(currentFolderId.value)
        .filter((note) => note && typeof note === 'object' && note.id)
        .sort(
          (a, b) =>
            (noteDateEpoch(b.updatedAt) ?? 0) -
            (noteDateEpoch(a.updatedAt) ?? 0),
        );
    });

    const folderPath = computed(() => {
      if (!currentFolderId.value) return [];
      return folderStore.getFolderPath(currentFolderId.value) || [];
    });

    function handleBreadcrumbDragOver(event, targetFolderId) {
      if (!event.dataTransfer?.types?.includes('application/json')) return;
      event.preventDefault();

      if (targetFolderId === currentFolderId.value) {
        dragOverBreadcrumb.value = undefined;
        event.dataTransfer.dropEffect = 'none';
        return;
      }

      event.dataTransfer.dropEffect = 'move';
      dragOverBreadcrumb.value = targetFolderId;
    }

    function handleBreadcrumbDragLeave(event, targetFolderId) {
      if (
        !event.currentTarget.contains(event.relatedTarget) &&
        dragOverBreadcrumb.value === targetFolderId
      ) {
        dragOverBreadcrumb.value = undefined;
      }
    }

    function handleBreadcrumbDrop(event, targetFolderId) {
      dragOverBreadcrumb.value = undefined;
      if (targetFolderId === currentFolderId.value) {
        event.preventDefault();
        return;
      }
      pageController.handleDrop(event, targetFolderId);
    }

    function handleDragEnd() {
      dragOverBreadcrumb.value = undefined;
      return pageController.handleDragEnd();
    }

    return {
      notes,
      state,
      noteStore,
      folderStore,
      labelStore,
      translations,
      folders,
      folder,
      deleteLabel,
      highlightedFolderIds,
      childFolders,
      notesInFolder,
      folderPath,
      isMobile,
      uiState,
      ...noteMove,
      resolveMoveModalParams,
      ...pageController,
      currentFolderId,
      dragOverBreadcrumb,
      handleDragEnd,
      handleBreadcrumbDragOver,
      handleBreadcrumbDragLeave,
      handleBreadcrumbDrop,
    };
  },
};
</script>

<style scoped>
.folder-grid {
  --folder-card-max: 216px;
  display: grid;
  grid-template-columns: repeat(
    auto-fit,
    minmax(min(100%, 180px), var(--folder-card-max))
  );
  justify-content: start;
  align-items: stretch;
  gap: 1rem;
}

.folder-grid__item {
  width: 100%;
}

.sort-cards-move {
  transition: transform 0.01ms linear;
}

.sort-cards-enter-active {
  transition:
    opacity 0.01ms linear,
    transform 0.01ms linear;
}

.sort-cards-enter-from {
  opacity: 0;
  transform: translateY(6px);
}

@media (prefers-reduced-motion: no-preference) {
  .sort-cards-move {
    transition: transform 320ms cubic-bezier(0.25, 0.46, 0.45, 0.94);
  }

  .sort-cards-enter-active {
    transition:
      opacity 200ms ease,
      transform 200ms ease;
  }
}
</style>
