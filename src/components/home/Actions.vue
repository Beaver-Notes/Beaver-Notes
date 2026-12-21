<template>
  <teleport to="body">
    <div
      v-if="selectedItems.size > 0"
      data-selection-keep
      class="mobile:hidden fixed inset-x-0 z-40 pointer-events-none transition-[opacity,transform,translate,scale] duration-[var(--motion-slow)] ease-[var(--ease-standard)] bottom-4"
      :style="boundsStyle"
    >
      <div
        class="pointer-events-auto relative bg-white dark:bg-neutral-900 border rounded-2xl shadow-xl overflow-hidden w-full max-w-3xl p-2 mx-auto"
      >
        <div class="flex flex-wrap items-center justify-between gap-2">
          <div class="flex items-center gap-3 shrink-0">
            <span class="text-sm font-medium">
              {{ selectedItems.size }} items selected
            </span>
          </div>
          <div class="flex flex-wrap gap-2 [&>*]:shrink-0">
            <ui-button
              v-if="selectedNotes.length > 0 || selectedFolders.length > 0"
              v-tooltip.group="
                shouldArchive
                  ? translations.card.archive
                  : translations.card.unarchive
              "
              @click="handleToggleArchive"
            >
              <v-remixicon
                :name="shouldArchive ? 'riArchiveLine' : 'riInboxUnarchiveLine'"
              />
            </ui-button>

            <ui-button
              v-if="selectedNotes.length > 0"
              v-tooltip.group="
                shouldBookmark
                  ? translations.card.bookmark
                  : translations.card.removeBookmark
              "
              @click="handleToggleBookmark"
            >
              <v-remixicon
                :name="shouldBookmark ? 'riBookmarkLine' : 'riBookmarkFill'"
              />
            </ui-button>
            <ui-button
              v-tooltip.group="translations.card.moveToFolder"
              @click="$emit('move')"
            >
              <v-remixicon name="riFolderTransferLine" />
            </ui-button>
            <ui-button
              v-tooltip.group="translations.card.delete"
              class="hover:bg-red-500 hover:text-white"
              @click="$emit('delete')"
            >
              <v-remixicon name="riDeleteBin6Line" />
            </ui-button>
            <ui-button
              v-tooltip.group="translations.index.close"
              @click="$emit('clear')"
            >
              <v-remixicon name="riCloseLine" />
            </ui-button>
          </div>
        </div>
      </div>
    </div>
  </teleport>
</template>

<script setup>
import { computed } from 'vue';
import { useSidebarAwareOverlay } from '@/composable/useSidebarAwareOverlay';
import { useNoteStore } from '@/store/note';
import { useFolderStore } from '@/store/folder';
import { useUndoStore } from '@/store/undo';
import { useTranslations } from '@/composable/useTranslations';
import { parseItemId } from '@/utils/helpers/index.js';

const props = defineProps({
  selectedItems: {
    type: Object,
    required: true,
  },
});

const emit = defineEmits(['clear', 'delete', 'move']);

const noteStore = useNoteStore();
const folderStore = useFolderStore();
const { translations } = useTranslations();
const { boundsStyle } = useSidebarAwareOverlay();

const selectedNotes = computed(() => {
  return Array.from(props.selectedItems)
    .map(parseItemId)
    .filter(({ type, id }) => type === 'note' && id)
    .map(({ id }) => noteStore.getById(id))
    .filter(Boolean);
});

const selectedFolders = computed(() => {
  return Array.from(props.selectedItems)
    .map(parseItemId)
    .filter(({ type, id }) => type === 'folder' && id)
    .map(({ id }) => folderStore.getById(id))
    .filter(Boolean);
});

// Archive logic: notes plus folders.
const shouldArchive = computed(() => {
  const notes = selectedNotes.value;
  const folders = selectedFolders.value;

  // If only folders selected, check folder archive status
  if (notes.length === 0 && folders.length > 0) {
    const archivedCount = folders.filter((f) => f.isArchived).length;
    return archivedCount < folders.length / 2;
  }

  if (folders.length === 0 && notes.length > 0) {
    const archivedCount = notes.filter((n) => n.isArchived).length;
    return archivedCount < notes.length / 2;
  }

  // Mixed selection: archive if any item is not archived
  const allNotesArchived = notes.every((n) => n.isArchived);
  const allFoldersArchived = folders.every((f) => f.isArchived);
  return !(allNotesArchived && allFoldersArchived);
});

// Bookmark logic (notes only)
const shouldBookmark = computed(() => {
  const notes = selectedNotes.value;
  const bookmarkedCount = notes.filter((n) => n.isBookmarked).length;
  return bookmarkedCount < notes.length / 2;
});

async function handleToggleArchive() {
  const archive = shouldArchive.value;
  const undo = useUndoStore();
  undo.startBatch();
  for (const folder of selectedFolders.value) {
    if (archive && !folder.isArchived) await folderStore.archive(folder.id);
    else if (!archive && folder.isArchived) await folderStore.unarchive(folder.id);
  }
  for (const note of selectedNotes.value) await noteStore.update(note.id, { isArchived: archive });
  undo.commitBatch();
  emit('clear');
}

async function handleToggleBookmark() {
  const bookmark = shouldBookmark.value;
  const undo = useUndoStore();
  undo.startBatch();
  for (const note of selectedNotes.value) await noteStore.update(note.id, { isBookmarked: bookmark });
  undo.commitBatch();
  emit('clear');
}
</script>
