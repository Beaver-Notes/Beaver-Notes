<template>
  <div
    class="folder-card relative group cursor-pointer w-full min-h-[130px] max-h-[180px] [perspective:1000px] [aspect-ratio:6/5]"
    :class="{ 'is-drag-over': isDragOver }"
    :style="folderStyle"
    @click="handleCardClick($event, folder.id)"
    @contextmenu.prevent="openCtxMenu"
  >
    <div
      class="folder-card__tab absolute top-[10%] left-0 z-0 h-[20%] w-[40%] rounded-tl-xl rounded-tr-md"
    ></div>
    <div
      class="folder-card__back absolute top-[20%] left-0 z-0 h-[80%] w-full rounded-xl rounded-tl-none"
    ></div>

    <!-- Paper stack: A4 sheets using the same previews as note cards. -->
    <div
      class="folder-card__papers pointer-events-none absolute inset-0 z-10 overflow-hidden"
    >
      <div
        v-for="page in displayedNotePages"
        :key="page.note.id"
        class="folder-card__sheet"
        :class="
          page.isLatest
            ? 'folder-card__sheet--front'
            : 'folder-card__sheet--rear'
        "
        aria-hidden="true"
      >
        <div v-if="!page.note.isLocked" class="folder-card__sheet-title">
          <ui-highlight-text
            :text="page.note.title || translations.card.untitledNote"
            :query="highlightQuery"
          />
        </div>

        <div v-if="!page.note.isLocked" class="folder-card__sheet-body">
          <NotePreviewBlocks
            v-if="page.preview.blocks.length"
            :blocks="page.preview.blocks"
            :highlight-query="highlightQuery"
          />
          <div v-else class="note-card-preview-empty">
            {{ translations.card.content || 'Start writing...' }}
          </div>
        </div>

        <div v-else class="folder-card__sheet-body folder-card__sheet-locked">
          <v-remixicon name="riLockLine" class="size-3 shrink-0" />
          <span>{{ translations.card.isLocked || 'This note is locked' }}</span>
        </div>
      </div>

      <div
        v-for="(child, index) in previewChildFolders"
        :key="child.id"
        class="folder-card__subfolder"
        :class="folderPreviewClass(index)"
        :style="folderColorStyle(child)"
        aria-hidden="true"
      >
        <div class="folder-card__subfolder-tab"></div>
        <div class="folder-card__subfolder-panel">
          <div
            v-if="!hasDirectNotes && index === 0"
            class="folder-card__subfolder-content"
          >
            <span v-if="child.icon" class="folder-card__subfolder-icon">
              {{ child.icon }}
            </span>
            <v-remixicon
              v-else
              name="riFolder5Fill"
              class="folder-card__subfolder-icon size-4 drop-shadow-sm"
            />
            <span class="folder-card__subfolder-name">
              <ui-highlight-text
                :text="child.name || translations.card.untitledFolder"
                :query="highlightQuery"
              />
            </span>
          </div>
        </div>
      </div>
    </div>

    <!-- Original folder body and color, with a slightly translucent fill. -->
    <div
      class="folder-card__body absolute bottom-0 left-0 z-20 flex h-[65%] w-full flex-col rounded-xl px-3 pb-2.5 pt-3 text-white"
      :style="{ transformOrigin: 'bottom center' }"
    >
      <div class="flex min-h-0 flex-1 items-center justify-center py-0.5">
        <button
          data-testid="customize-folder-button"
          class="folder-emoji flex items-center justify-center text-white transition-transform active:scale-95"
          aria-label="Customize folder"
          @click.stop="openCustomizeModal"
        >
          <span
            v-if="folder.icon"
            class="text-4xl leading-none drop-shadow-sm"
            >{{ folder.icon }}</span
          >
          <v-remixicon
            v-else
            name="riFolder5Fill"
            class="size-8 drop-shadow-sm"
          />
        </button>
      </div>

      <!-- Bottom row: title + ... menu -->
      <div class="flex shrink-0 items-end justify-between gap-2">
        <div class="min-w-0 grow">
          <div class="flex flex-col">
            <h3
              class="cursor-pointer truncate text-sm font-bold leading-tight text-white"
              @click.stop="openCustomizeModal"
            >
              <ui-highlight-text
                :text="folder.name || translations.card.untitledFolder"
                :query="highlightQuery"
              />
            </h3>
            <p class="truncate text-xs font-medium text-white/80">
              {{ countLabel }}
            </p>
          </div>
        </div>

        <!-- Desktop: ... -> popover (same menu pattern as NoteActions). -->
        <div class="relative hidden shrink-0 sm:block" @click.stop>
          <ui-popover v-model="showMenu" placement="top-end">
            <template #trigger>
              <button
                class="flex size-6 items-center justify-center text-white/60 transition-colors hover:text-white"
                aria-label="More"
              >
                <v-remixicon name="riMoreFill" class="size-4" />
              </button>
            </template>

            <button
              class="hoverable flex w-full items-center gap-2 rounded-lg p-1.5 text-left transition-colors"
              @click="onMenuCustomize"
            >
              <v-remixicon name="riPaletteLine" />
              <span
                class="block text-sm font-medium dark:text-[color:var(--selected-dark-text)]"
              >
                {{ translations.card?.customize || 'Customize' }}
              </span>
            </button>
            <button
              class="hoverable flex w-full items-center gap-2 rounded-lg p-1.5 text-left transition-colors"
              @click="onMenuArchive"
            >
              <v-remixicon
                :name="
                  folder.isArchived ? 'riInboxUnarchiveLine' : 'riArchiveLine'
                "
              />
              <span
                class="block text-sm font-medium dark:text-[color:var(--selected-dark-text)]"
              >
                {{
                  folder.isArchived
                    ? translations.card?.unarchive || 'Unarchive'
                    : translations.card?.archive || 'Archive'
                }}
              </span>
            </button>
            <button
              class="hoverable flex w-full items-center gap-2 rounded-lg p-1.5 text-left transition-colors"
              @click="onMenuMove"
            >
              <v-remixicon name="riFolderTransferLine" />
              <span
                class="block text-sm font-medium dark:text-[color:var(--selected-dark-text)]"
              >
                {{ translations.card?.moveToFolder || 'Move' }}
              </span>
            </button>
            <button
              class="group flex w-full items-center gap-2 rounded-lg p-1.5 text-left transition-colors hover:bg-red-500/10"
              @click="onMenuDelete"
            >
              <v-remixicon
                name="riDeleteBin6Line"
                class="text-red-600 dark:text-red-400"
              />
              <span
                class="block text-sm font-medium text-red-600 dark:text-red-400"
              >
                {{ translations.card?.delete || 'Delete' }}
              </span>
            </button>
          </ui-popover>
        </div>
      </div>
    </div>

    <ui-customize-modal
      v-model="showCustomizeModal"
      kind="folder"
      :folder="customizeFolder"
      :parent-id="customizeParent"
      @saved="onCustomizeSaved"
    />
    <folder-tree
      v-if="showMoveModal"
      v-model="showMoveModal"
      :folders="folder ? [folder] : []"
      mode="folder"
      overlay-class="z-[60]"
      @moved="showMoveModal = false"
    />
    <folder-context-menu
      v-if="ctxMenu"
      :x="ctxMenu.x"
      :y="ctxMenu.y"
      :is-archived="folder.isArchived"
      @select="onCtxSelect"
      @close="ctxMenu = null"
    />
  </div>
</template>

<script setup>
import { useTranslations } from '@/composable/useTranslations';
import { ref, computed, onMounted, onBeforeUnmount } from 'vue';
import { useNoteStore } from '@/store/note';
import { useFolderStore } from '@/store/folder';
import { useDialog } from '@/lib/dialog';
import { useRouter } from 'vue-router';
import FolderContextMenu from './FolderContextMenu.vue';
import FolderTree from './FolderTree.vue';
import NotePreviewBlocks from '@/components/note/NotePreviewBlocks.vue';
import { CUSTOMIZE_DEFAULT_COLOR, lightenHex } from '@/lib/customize';
import { EMPTY_CARD_PREVIEW } from '@/utils/note/cardPreview.js';
import { noteDateEpoch } from '@/utils/note/timestamps.js';
import { countNotesInFolderTree } from '@/lib/folder-counts.js';

const props = defineProps({
  folder: { type: Object, required: true },
  disableOpen: { type: Boolean, default: false },
  isDragOver: { type: Boolean, default: false },
  highlightQuery: { type: String, default: '' },
});

const noteStore = useNoteStore();
const folderStore = useFolderStore();
const dialog = useDialog();
const router = useRouter();
const showCustomizeModal = ref(false);
const showMenu = ref(false);
const showMoveModal = ref(false);
const ctxMenu = ref(null);
const customizeFolder = ref(null);
const customizeParent = ref(null);

function handleCardClick(event, folderId) {
  if (event.metaKey || event.ctrlKey || event.shiftKey) return;
  if (props.disableOpen) return;
  router.push(`/folder/${folderId}`);
}

function openCustomizeModal() {
  customizeFolder.value = props.folder;
  customizeParent.value = null;
  showCustomizeModal.value = true;
}

function onCustomizeSaved() {
  showCustomizeModal.value = false;
}
function onMenuCustomize() {
  showMenu.value = false;
  openCustomizeModal();
}
function onMenuArchive() {
  showMenu.value = false;
  if (props.folder.isArchived) folderStore.unarchive(props.folder.id);
  else folderStore.archive(props.folder.id);
}
function onMenuMove() {
  showMenu.value = false;
  showMoveModal.value = true;
}
function onMenuDelete() {
  showMenu.value = false;
  dialog.confirm({
    title: translations.value?.card?.confirmPromptFolder || 'Delete folder?',
    body: translations.value?.card?.deleteAction || 'This cannot be undone',
    icon: 'riDeleteBin6Line',
    okVariant: 'danger',
    onConfirm: async () => {
      await folderStore.delete(props.folder.id, { deleteContents: true });
    },
  });
}
function openCtxMenu(event) {
  showMenu.value = false;
  ctxMenu.value = { x: event.clientX, y: event.clientY };
}
function onCtxSelect(action) {
  if (action === 'subfolder') {
    customizeFolder.value = null;
    customizeParent.value = props.folder.id;
    showCustomizeModal.value = true;
    return;
  }
  if (action === 'customize') onMenuCustomize();
  else if (action === 'archive') onMenuArchive();
  else if (action === 'move') onMenuMove();
  else if (action === 'delete') onMenuDelete();
}
function onClickOutside() {
  showMenu.value = false;
  ctxMenu.value = null;
}
onMounted(() => window.addEventListener('click', onClickOutside));
onBeforeUnmount(() => window.removeEventListener('click', onClickOutside));

const noteCount = computed(() => {
  return countNotesInFolderTree(props.folder.id, folderStore, noteStore);
});

const folderCount = computed(() => {
  return (folderStore.getDescendants(props.folder.id) || []).length;
});

const countLabel = computed(() => {
  const tr = translations.value?.folderTree;
  const parts = [];
  if (noteCount.value > 0) {
    const label =
      noteCount.value === 1
        ? tr?.noteSingular || 'note'
        : tr?.notePlural || 'notes';
    parts.push(`${noteCount.value} ${label}`);
  }
  if (folderCount.value > 0) {
    const label =
      folderCount.value === 1
        ? tr?.folderSingular || 'folder'
        : tr?.folderPlural || 'folders';
    parts.push(`${folderCount.value} ${label}`);
  }
  return parts.join(', ');
});

const folderStyle = computed(() => folderColorStyle(props.folder));

function folderColorStyle(folder) {
  const color = folder?.color || CUSTOMIZE_DEFAULT_COLOR;
  return {
    '--folder-color': color,
    '--folder-color-light': lightenHex(color, 0.18),
  };
}

const previewPages = computed(() => {
  const newest = noteStore
    .getByFolder(props.folder.id)
    .sort(
      (a, b) =>
        (noteDateEpoch(b.updatedAt) ?? 0) - (noteDateEpoch(a.updatedAt) ?? 0),
    )
    .slice(0, 2)
    .reverse();

  return newest.map((note, index) => {
    const cp = note.cardPreview;
    const hasPreview = cp && (cp.blocks?.length || cp.hasMore || cp.mediaCount);
    return {
      note,
      preview: !note.isLocked && hasPreview ? cp : EMPTY_CARD_PREVIEW,
      isLatest: index === newest.length - 1,
    };
  });
});

const hasDirectNotes = computed(() => previewPages.value.length > 0);

const directChildFolders = computed(() => {
  const archived = Boolean(props.folder.isArchived);
  return (folderStore.getByParent(props.folder.id) || [])
    .filter((child) => child?.id && Boolean(child.isArchived) === archived)
    .sort((a, b) => (a.name || '').localeCompare(b.name || ''))
    .slice(0, 2);
});

const previewChildFolders = directChildFolders;
const hasChildFolders = computed(() => previewChildFolders.value.length > 0);
const displayedNotePages = computed(() =>
  hasChildFolders.value ? previewPages.value.slice(-1) : previewPages.value,
);

function folderPreviewClass(index) {
  if (!hasDirectNotes.value && index === 0) {
    return 'folder-card__subfolder--front';
  }
  return index === 0
    ? 'folder-card__subfolder--behind'
    : 'folder-card__subfolder--rear';
}

const { translations } = useTranslations();
</script>

<style scoped>
.folder-card {
  transition: transform var(--motion-fast) var(--ease-standard);
}

.folder-card:active {
  transform: scale(0.99);
}

.folder-card__tab {
  position: absolute;
  top: 9%;
  left: 0;
  z-index: 0;
  width: 43%;
  height: 22%;
  border-radius: 0.8rem 0.8rem 0.2rem 0;
  background-color: var(--folder-color);
  filter: saturate(0.8);
  transition: background-color var(--motion-base) var(--ease-standard);
}

.folder-card__back {
  position: absolute;
  top: 19%;
  left: 0;
  z-index: 0;
  width: 100%;
  height: 81%;
  border-radius: 0 0.95rem 0.95rem 0.95rem;
  background-color: var(--folder-color);
  filter: saturate(0.8);
  transition: background-color var(--motion-base) var(--ease-standard);
}

/* Original folder body/color; 96% alpha lets a hint of paper through. */
.folder-card__body {
  background: linear-gradient(
    to bottom,
    color-mix(in srgb, var(--folder-color-light) 90%, transparent),
    color-mix(in srgb, var(--folder-color) 90%, transparent)
  );
  transition:
    background-color var(--motion-base) var(--ease-standard),
    transform 0.35s var(--ease-spring);
}

/* Real paper in both themes: dark ink on a light A4 sheet. */
.folder-card__sheet {
  --text-dark: var(--color-neutral-800);
  --border-input: var(--color-neutral-400);
  color-scheme: light;
  position: absolute;
  display: flex;
  flex-direction: column;
  overflow: hidden;
  aspect-ratio: 210 / 297;
  border: 1px solid var(--color-neutral-200);
  border-radius: 0.55rem;
  background-color: var(--color-white);
  background-image: linear-gradient(180deg, #ffffff 0%, #fcfcfa 100%);
  color: var(--color-neutral-700);
  box-shadow:
    0 1px 2px rgb(0 0 0 / 0.1),
    0 10px 20px -4px rgb(0 0 0 / 0.12);
}

.dark .folder-card__sheet {
  --text-dark: var(--color-neutral-800);
  border-color: rgb(0 0 0 / 0.14);
  background-color: var(--color-white);
  background-image: linear-gradient(180deg, #ffffff 0%, #fcfcfa 100%);
  color: var(--color-neutral-700);
  box-shadow:
    0 2px 4px rgb(0 0 0 / 0.35),
    0 12px 24px -4px rgb(0 0 0 / 0.42);
}

.folder-card__sheet--rear {
  z-index: 1;
  top: 9.5%;
  left: 17%;
  width: 71%;
  padding: 0.5rem 0.6rem 0;
  transform: rotate(2.2deg);
  transform-origin: bottom center;
  transition: transform 0.3s var(--ease-spring) 40ms;
}

.folder-card__sheet--front {
  z-index: 2;
  top: 13.5%;
  left: 12.5%;
  width: 75%;
  padding: 0.62rem 0.65rem 0;
  transform: rotate(-0.9deg);
  transform-origin: bottom center;
  transition: transform 0.3s var(--ease-spring);
}

/* The rear sheet is just the indexed edge behind the newest page. */
.folder-card__sheet--rear > * {
  visibility: hidden;
}

.folder-card__subfolder {
  position: absolute;
  aspect-ratio: 6 / 5;
  overflow: hidden;
  border-radius: 0.55rem;
  box-shadow:
    0 1px 2px rgb(0 0 0 / 0.1),
    0 10px 20px -4px rgb(0 0 0 / 0.12);
  transform-origin: bottom center;
  transition: transform 0.3s var(--ease-spring);
}

.folder-card__subfolder--front {
  z-index: 2;
  top: 8%;
  left: 12.5%;
  width: 75%;
  transform: rotate(-0.9deg);
}

.folder-card__subfolder--behind {
  z-index: 1;
  top: 9%;
  left: 16%;
  width: 72%;
  transform: rotate(1deg);
}

.folder-card__subfolder--rear {
  z-index: 0;
  top: 5%;
  left: 17%;
  width: 71%;
  transform: rotate(2.2deg);
}

.folder-card__subfolder-tab {
  position: absolute;
  top: 0;
  left: 0;
  width: 42%;
  height: 18%;
  border-radius: 0.55rem 0.3rem 0 0;
  background-color: var(--folder-color);
  filter: saturate(0.8);
}

.folder-card__subfolder-panel {
  position: absolute;
  top: 16%;
  left: 0;
  display: flex;
  flex-direction: column;
  width: 100%;
  height: 84%;
  overflow: hidden;
  border-radius: 0.55rem;
  background: linear-gradient(
    to bottom,
    color-mix(in srgb, var(--folder-color-light) 96%, transparent),
    color-mix(in srgb, var(--folder-color) 96%, transparent)
  );
}

.folder-card__subfolder-content {
  display: flex;
  align-items: center;
  gap: 0.25rem;
  min-width: 0;
  padding: 0.35rem 0.4rem 0;
  color: var(--color-white);
}

.folder-card__subfolder-icon {
  display: inline-flex;
  flex: none;
  align-items: center;
  font-size: 0.9rem;
  line-height: 1;
  filter: drop-shadow(0 1px 1px rgb(0 0 0 / 0.18));
}

.folder-card__subfolder-name {
  display: block;
  min-width: 0;
  overflow: hidden;
  color: var(--color-white);
  font-size: 0.625rem;
  font-weight: 700;
  line-height: 1.15;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.folder-card__subfolder--rear .folder-card__subfolder-content {
  visibility: hidden;
}

.folder-card__sheet-title {
  flex: none;
  overflow: hidden;
  color: var(--color-neutral-900);
  font-size: 0.75rem;
  font-weight: 700;
  line-height: 1.2;
  letter-spacing: -0.015em;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.folder-card__sheet-body {
  flex: 1;
  min-height: 0;
  overflow: hidden;
}

.folder-card__sheet-locked {
  display: flex;
  align-items: flex-start;
  gap: 0.25rem;
  padding-top: 0.15rem;
  color: var(--color-neutral-600);
  font-size: 0.59375rem;
  font-weight: 500;
  line-height: 1.3;
}

.dark .folder-card__sheet-locked {
  color: var(--color-neutral-600);
}

.folder-card__sheet-body :deep(.note-card-preview-stack) {
  min-height: 0;
  padding: 0.15rem 0 0;
  font-size: 0.65625rem;
  line-height: 1.38;
}

.folder-card__sheet-body :deep(.note-card-preview-block) {
  margin: 0.32em 0;
  font-size: inherit;
  line-height: inherit;
  color: var(--color-neutral-700);
}

.folder-card__sheet-body :deep(.note-card-preview-block.is-heading) {
  margin: 0.35em 0 0.15em;
  color: var(--color-neutral-900);
  font-size: 0.78125rem;
  line-height: 1.25;
}

.folder-card__sheet-body :deep(.note-card-preview-block.is-list) {
  margin: 0.16em 0;
  padding-left: 0.9rem;
}

.folder-card__sheet-body :deep(.note-card-preview-block.is-list::before) {
  left: 0.16rem;
  width: 0.24rem;
  height: 0.24rem;
}

.folder-card__sheet-body :deep(.note-card-preview-block.is-task) {
  gap: 0.3rem;
  margin: 0.2em 0;
}

.folder-card__sheet-body :deep(.note-card-preview-check) {
  width: 0.7rem;
  height: 0.7rem;
  border-width: 1.5px;
}

.folder-card__sheet-body :deep(.note-card-preview-check svg) {
  width: 0.6rem;
  height: 0.6rem;
}

.folder-card__sheet-body :deep(.note-card-preview-block.is-quote) {
  margin: 0.25em 0;
  padding: 0.1rem 0.5rem 0.1rem 0.5rem;
  border-left: 2px solid var(--color-neutral-300);
  color: var(--color-neutral-700);
}

/* Folder paper is always light-themed, even when the app is dark. */
.folder-card__sheet :deep(.note-card-preview-block.is-callout.tone-green) {
  border-color: var(--color-green-700);
  background-color: color-mix(in srgb, var(--color-green-900) 10%, transparent);
}

.folder-card__sheet :deep(.note-card-preview-block.is-callout.tone-black) {
  border-color: var(--color-neutral-700);
  background-color: color-mix(
    in srgb,
    var(--color-neutral-900) 10%,
    transparent
  );
}

.folder-card__sheet-body :deep(.note-card-preview-block.is-code) {
  margin: 0.25em 0;
  padding: 0.3rem 0.4rem;
  border: 1px solid var(--color-neutral-200);
  border-radius: 0.375rem;
  background: var(--color-neutral-50);
  color: var(--color-neutral-700);
  font-size: 0.625rem;
}

.folder-card__sheet-body :deep(.note-card-preview-block.is-media) {
  gap: 0.35rem;
  margin: 0.25em 0;
  padding: 0.3rem 0.4rem;
  border-radius: 0.5rem;
}

.folder-card__sheet-body
  :deep(
    .note-card-preview-block.is-media.tone-diagram .note-card-preview-media-icon
  ),
.folder-card__sheet-body
  :deep(
    .note-card-preview-block.is-media.tone-diagram
      .note-card-preview-media-label
  ),
.folder-card__sheet-body
  :deep(
    .note-card-preview-block.is-media.tone-math .note-card-preview-media-icon
  ),
.folder-card__sheet-body
  :deep(
    .note-card-preview-block.is-media.tone-math .note-card-preview-media-label
  ),
.folder-card__sheet-body
  :deep(
    .note-card-preview-block.is-media.tone-sketch .note-card-preview-media-icon
  ),
.folder-card__sheet-body
  :deep(
    .note-card-preview-block.is-media.tone-sketch .note-card-preview-media-label
  ),
.folder-card__sheet-body :deep(.note-card-preview-media-label),
.folder-card__sheet-body :deep(.note-card-preview-media-icon) {
  color: var(--preview-media-accent);
}

.folder-card__sheet-body :deep(.note-card-preview-media-icon) {
  background: var(--preview-media-icon-surface);
}

.folder-card__sheet-body :deep(.note-card-preview-media-text) {
  color: var(--color-zinc-700);
}

.folder-card__sheet-body :deep(.note-card-preview-block.is-media.tone-file),
.folder-card__sheet-body :deep(.note-card-preview-block.is-media.tone-audio),
.folder-card__sheet-body :deep(.note-card-preview-block.is-media.tone-video) {
  --preview-media-accent: var(--color-neutral-500);
}

.folder-card__sheet-body :deep(.note-card-preview-file-name) {
  color: var(--color-zinc-800);
}

.folder-card__sheet-body :deep(.note-card-preview-file-kind) {
  color: var(--color-zinc-500);
}

.folder-card__sheet-body :deep(.note-card-preview-image) {
  border-color: color-mix(in oklab, var(--color-neutral-200) 90%, transparent);
  background: var(--color-neutral-100);
}

.folder-card__sheet-body :deep(.note-card-preview-table-wrap) {
  border-color: var(--color-neutral-200);
}

.folder-card__sheet-body :deep(.note-card-preview-table) {
  background: var(--color-white);
}

.folder-card__sheet-body :deep(.note-card-preview-table-cell) {
  border-color: var(--color-neutral-200);
  color: var(--color-neutral-700);
}

.folder-card__sheet-body :deep(.note-card-preview-table-cell:is(th)) {
  background: var(--color-neutral-100);
}

.folder-card__sheet-body
  :deep(
    .note-card-preview-block.is-task.is-checked .note-card-preview-task-text
  ) {
  color: var(--color-zinc-500);
}

.folder-card__sheet-body :deep(.note-card-preview-meta) {
  color: var(--color-zinc-500);
}

.folder-card__sheet-body :deep(.note-card-preview-empty) {
  display: block;
  height: auto;
  color: var(--color-zinc-400);
  font-size: 0.625rem;
  line-height: 1.35;
}

@media (hover: hover) and (pointer: fine) and (prefers-reduced-motion: no-preference) {
  .folder-card:hover .folder-card__sheet--front {
    transform: rotate(-1.6deg) translateY(-6px);
  }

  .folder-card:hover .folder-card__sheet--rear {
    transform: rotate(3.4deg) translateY(-3px);
  }

  .folder-card:hover .folder-card__subfolder--front {
    transform: rotate(-1.6deg) translateY(-6px);
  }

  .folder-card:hover .folder-card__subfolder--behind {
    transform: rotate(1.8deg) translateY(-2px);
  }

  .folder-card:hover .folder-card__subfolder--rear {
    transform: rotate(3.4deg) translateY(-3px);
  }
}

.folder-card.is-drag-over .folder-card__body {
  transform: scale(1.02);
}

.folder-card.is-drag-over .folder-card__sheet--front {
  transform: rotate(-0.9deg) translateY(-4px);
}

.folder-card.is-drag-over .folder-card__sheet--rear {
  transform: rotate(2.2deg) translateY(-2px);
}

.folder-card.is-drag-over .folder-card__subfolder--front {
  transform: rotate(-0.9deg) translateY(-4px);
}

.folder-card.is-drag-over .folder-card__subfolder--behind {
  transform: rotate(1deg) translateY(-2px);
}

.folder-card.is-drag-over .folder-card__subfolder--rear {
  transform: rotate(2.2deg) translateY(-2px);
}

@media (prefers-reduced-motion: reduce) {
  .folder-card,
  .folder-card__tab,
  .folder-card__back,
  .folder-card__body,
  .folder-card__sheet,
  .folder-card__subfolder {
    transition: none;
  }
}
</style>
