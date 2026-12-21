<template>
  <ui-card
    data-testid="note-card"
    class="group note-card flex flex-col cursor-pointer"
    padding="p-0"
    @click="openNote($event, note.id)"
  >
    <!-- Conflict banner -->
    <div
      v-if="note.isConflict"
      class="flex items-center gap-2 px-4 py-2 bg-amber-50 dark:bg-amber-900/20 border-b border-amber-200 dark:border-amber-800 text-amber-700 dark:text-amber-400 text-xs"
    >
      <v-remixicon name="riErrorWarningLine" size="14" class="shrink-0" />
      <span class="flex-1">{{
        translations.card.conflictCopy ||
        'Conflict copy: review and delete one version'
      }}</span>
    </div>

    <div class="pt-4 px-4 flex-1">
      <div>
        <div class="flex items-start gap-2">
          <div
            data-testid="note-card-title"
            dir="auto"
            class="text-md font-semibold text-lg block line-clamp leading-tight note-card__title flex-1"
          >
            <ui-highlight-text
              :text="note.title || translations.card.untitledNote"
              :query="highlightQuery"
            />
          </div>
          <!-- Shared with me: not a workspace member, collaborator on this note only -->
          <v-remixicon
            v-if="note.access"
            v-tooltip="translations.card.sharedNote || 'Shared with me'"
            name="riGroupLine"
            size="18"
            class="shrink-0 mt-1 text-primary"
          />
        </div>
        <div
          v-if="note.labels?.length"
          class="text-primary dark:text-primary mt-2 mb-1 w-full flex flex-wrap gap-1"
        >
          <span
            v-for="label in note.labels"
            :key="label"
            class="note-card__label inline-flex max-w-full hover:underline cursor-pointer px-1.5 py-0.5 bg-primary/10 dark:bg-primary/10 rounded-lg text-xs sm:text-sm text-primary"
            :style="
              labelColor(label)
                ? {
                    color: labelColor(label),
                    backgroundColor: labelColor(label) + '1a',
                  }
                : {}
            "
            @click.stop="$emit('update:label', label)"
          >
            #{{ label }}
          </span>
        </div>
      </div>
      <!-- Pending-extraction retry chip (offline URL shares) -->
      <button
        v-if="needsExtraction"
        data-testid="retry-extraction-chip"
        class="mt-2 inline-flex items-center gap-1.5 px-2 py-1 rounded-lg text-xs font-medium bg-amber-50 dark:bg-amber-900/20 border border-amber-200 dark:border-amber-800 text-amber-700 dark:text-amber-400 hover:bg-amber-100 dark:hover:bg-amber-900/30 disabled:opacity-60"
        :disabled="retrying"
        @click.stop="retryExtraction"
      >
        <v-remixicon name="riRefreshLine" size="14" class="shrink-0" />
        <span>{{
          retrying
            ? translations.card?.retrying || 'Retrying…'
            : translations.card?.needsExtraction ||
              'Needs extraction — tap to retry'
        }}</span>
      </button>
      <div
        v-if="!note.isLocked"
        data-preview-shell
        class="relative h-[140px] overflow-hidden mt-1.5 eio-fade-b-4"
      >
        <NotePreviewBlocks
          v-if="preview.blocks.length"
          :blocks="preview.blocks"
          :highlight-query="highlightQuery"
        />
        <div v-else class="note-card-preview-empty">
          {{ translations.card.content || 'Start writing...' }}
        </div>
      </div>

      <div
        v-else
        class="relative h-[140px] mt-1.5 flex flex-col items-center justify-center gap-2 p-4 cursor-pointer"
        role="button"
        tabindex="0"
        :aria-label="translations.card.unlock || 'Unlock'"
        @click.stop="unlockNote(note.id)"
        @keydown.enter.stop="unlockNote(note.id)"
        @keydown.space.prevent.stop="unlockNote(note.id)"
      >
        <v-remixicon
          name="riLockLine"
          size="32"
          class="text-neutral-400 dark:text-neutral-500"
        />
        <span
          class="text-xs font-medium text-neutral-600 dark:text-neutral-300"
          >{{ translations.card.isLocked || 'Locked note' }}</span
        >
        <span
          class="text-xs text-neutral-400 dark:text-neutral-500 text-center leading-tight"
          >{{
            translations.card.unlockToEdit ||
            'Tap to unlock: Face ID / vault key'
          }}</span
        >
      </div>
    </div>

    <!-- Unified action bar: shows full actions on desktop, bookmark-only on mobile -->
    <div
      class="bg-neutral-500/5 dark:bg-white/5 flex z-10 items-center text-neutral-600 dark:text-neutral-200 gap-1 p-2 px-4 bottom-0"
    >
      <button
        v-if="!note.isArchived"
        v-tooltip.group="
          note.isBookmarked
            ? translations.card.removeBookmark
            : translations.card.bookmark
        "
        :aria-label="
          note.isBookmarked
            ? translations.card.removeBookmark || 'Remove bookmark'
            : translations.card.bookmark || 'Bookmark'
        "
        class="note-card__action size-7 aspect-square flex items-center justify-center rounded-lg hover:bg-black/5 dark:hover:bg-white/10"
        :class="[note.isBookmarked ? 'text-primary' : 'hover:text-neutral-900']"
        @click.stop="toggleBookmark(note)"
      >
        <v-remixicon
          :name="note.isBookmarked ? 'riBookmarkFill' : 'riBookmarkLine'"
          class="size-5"
        />
      </button>

      <template v-if="!isMobile">
        <button
          v-tooltip.group="
            note.isArchived
              ? translations.card.unarchive
              : translations.card.archive
          "
          :aria-label="
            note.isArchived
              ? translations.card.unarchive || 'Unarchive'
              : translations.card.archive || 'Archive'
          "
          class="note-card__action size-7 aspect-square flex items-center justify-center rounded-lg hover:bg-black/5 dark:hover:bg-white/10 invisible group-hover:visible group-focus-within:visible focus-visible:visible"
          @click.stop="toggleArchive(note)"
        >
          <v-remixicon
            :name="note.isArchived ? 'riInboxUnarchiveLine' : 'riArchiveLine'"
            class="size-5"
          />
        </button>

        <button
          v-if="!note.isLocked"
          v-tooltip.group="translations.card.lock"
          :aria-label="translations.card.lock || 'Lock'"
          class="note-card__action size-7 aspect-square flex items-center justify-center rounded-lg hover:bg-black/5 dark:hover:bg-white/10 invisible group-hover:visible group-focus-within:visible focus-visible:visible"
          @click.stop="lockNote(note.id)"
        >
          <v-remixicon name="riLockLine" class="size-5" />
        </button>

        <button
          v-if="note.isLocked"
          v-tooltip.group="translations.card.unlock"
          :aria-label="translations.card.unlock || 'Unlock'"
          class="note-card__action size-7 aspect-square flex items-center justify-center rounded-lg hover:bg-black/5 dark:hover:bg-white/10 invisible group-hover:visible group-focus-within:visible focus-visible:visible"
          @click.stop="unlockNote(note.id)"
        >
          <v-remixicon
            :name="note.isLocked ? 'riLockUnlockLine' : 'riLockLine'"
            class="size-5"
          />
        </button>

        <button
          v-tooltip.group="translations.card.moveToFolder"
          :aria-label="translations.card.moveToFolder || 'Move to folder'"
          class="note-card__action size-7 aspect-square flex items-center justify-center rounded-lg hover:bg-black/5 dark:hover:bg-white/10 invisible group-hover:visible group-focus-within:visible focus-visible:visible"
          @click.stop="$emit('move', note)"
        >
          <v-remixicon name="riFolderTransferLine" class="size-5" />
        </button>

        <button
          v-tooltip.group="translations.card.delete"
          :aria-label="translations.card.delete || 'Delete'"
          class="note-card__action size-7 aspect-square flex items-center justify-center rounded-lg hover:bg-red-500/5 hover:text-red-500 invisible group-hover:visible group-focus-within:visible focus-visible:visible"
          @click.stop="deleteNote(note.id)"
        >
          <v-remixicon name="riDeleteBin6Line" class="size-5" />
        </button>
      </template>

      <div class="grow"></div>

      <p class="text-overflow text-sm opacity-70">
        {{
          note.isLocked
            ? translations.card.isLocked
            : formatDate(note[dateKey] ?? note.createdAt)
        }}
      </p>
    </div>
  </ui-card>
</template>

<script setup>
import dayjs from '@/lib/dayjs';
import { ref, computed, onMounted, onUnmounted, watchEffect } from 'vue';
import { useNoteStore } from '@/store/note';
import { useSettingsStore } from '@/store/settings';
import {
  isBiometricAvailable,
  authenticateWithBiometrics,
} from '@/lib/native/biometric.js';
import { useGroupTooltip } from '@/composable/groupTooltip';
import { useTranslations } from '@/composable/useTranslations';
import { useRouter } from 'vue-router';
import { useDialog } from '@/lib/dialog';
import { useLabelStore } from '@/store/label';
import NotePreviewBlocks from '@/components/note/NotePreviewBlocks.vue';
import { useSounds } from '@/composable/useSounds';
import { hasPendingExtraction } from '@/lib/share/retryExtraction';
import { EMPTY_CARD_PREVIEW } from '@/utils/note/cardPreview.js';
import { noteDateEpoch } from '@/utils/note/timestamps.js';

const props = defineProps({
  note: {
    type: Object,
    default: () => ({}),
  },
  dateKey: {
    type: String,
    default: 'createdAt',
  },
  disableOpen: {
    type: Boolean,
    default: false,
  },
  highlightQuery: {
    type: String,
    default: '',
  },
});

const emit = defineEmits(['update', 'update:label', 'move']);

const labelStore = useLabelStore();
const router = useRouter();
const dialog = useDialog();
const { play } = useSounds();

const { translations } = useTranslations();

const preview = computed(() => {
  const cp = props.note?.cardPreview;
  return cp && (cp.blocks?.length || cp.hasMore || cp.mediaCount)
    ? cp
    : EMPTY_CARD_PREVIEW;
});

const labelColorMap = computed(() => {
  const map = {};
  for (const label of props.note?.labels ?? []) {
    map[label] = labelStore.getColor(label);
  }
  return map;
});

const needsExtraction = computed(() => hasPendingExtraction(props.note));
const retrying = ref(false);

async function retryExtraction() {
  if (retrying.value || !needsExtraction.value) return;
  retrying.value = true;
  try {
    await useNoteStore().retryNoteExtraction(props.note.id);
  } finally {
    retrying.value = false;
  }
}

function labelColor(name) {
  return labelColorMap.value[name] ?? null;
}

const showCardAlert = (message) =>
  dialog.alert({
    title: translations.value.settings?.alertTitle || 'Alert',
    body: message,
    okText: translations.value.dialog?.close || 'Close',
  });

const mobileQuery = window.matchMedia('(max-width: 767px)');
const isMobile = ref(mobileQuery.matches);
const onMobileChange = (e) => {
  isMobile.value = e.matches;
};
onMounted(() => mobileQuery.addEventListener('change', onMobileChange));
onUnmounted(() => mobileQuery.removeEventListener('change', onMobileChange));

useGroupTooltip();

async function lockNote(note) {
  const noteStore = useNoteStore();
  try {
    await noteStore.lockNote(note);
  } catch (error) {
    console.error('Error locking note:', error);
  }
}

let biometricAvailableCache = null;
async function getBiometricAvailable() {
  if (biometricAvailableCache !== null) return biometricAvailableCache;
  try {
    biometricAvailableCache = await isBiometricAvailable();
  } catch {
    biometricAvailableCache = false;
  }
  return biometricAvailableCache;
}

async function unlockNote(noteId) {
  const noteStore = useNoteStore();
  if (await getBiometricAvailable()) {
    try {
      await authenticateWithBiometrics('Unlock note');
      await noteStore.unlockNote(noteId);
      return;
    } catch (e) {
      const msg = String(e?.message || '');
      if (/cancel/i.test(msg) || /User canceled/i.test(msg)) return;
    }
  }
  // Vault fallback shares UnlockCard with gate/editor: open note where card shows.
  router.push(`/note/${noteId}`);
}

async function deleteNote(note) {
  const noteStore = useNoteStore();
  dialog.confirm({
    title: translations.value.card.confirmPrompt,
    body:
      translations.value.card?.deleteAction || 'This action cannot be undone',
    icon: 'riDeleteBin6Line',
    okVariant: 'danger',
    okText: translations.value.card.confirm,
    cancelText: translations.value.dialog.cancel,
    onConfirm: async () => {
      await noteStore.delete(note);
    },
  });
}

const settings = useSettingsStore();
watchEffect(() => {
  dayjs.locale(settings.values.selectedLanguage || 'en');
});

function formatDate(date) {
  // The stored meta arrives in seconds, microseconds, as a numeric string or
  // unset, and `dayjs(raw)` reports each as a different wrong date (1970,
  // "in 56847 years", "a few seconds ago"). A note with no real date shows
  // none instead of one of those (C-70).
  const epoch = noteDateEpoch(date);
  return epoch === null ? '' : dayjs(epoch).fromNow();
}

function openNote(event, noteId) {
  if (props.disableOpen) return;
  if (event.metaKey || event.ctrlKey || event.shiftKey) return;
  // Don't navigate when the click ends a text-selection drag on the card.
  if (window.getSelection()?.toString()) return;
  router.push(`/note/${noteId}`);
}

function emitUpdate(payload) {
  emit('update', payload);
}

function toggleBookmark(note) {
  emitUpdate({ isBookmarked: !note.isBookmarked });
}

function toggleArchive(note) {
  emitUpdate({ isArchived: !note.isArchived });
}
</script>

<style>
@reference '../../assets/css/tailwind.css';
.note-card {
  content-visibility: auto;
  contain-intrinsic-size: 320px;
  min-width: 0;
  transform: translate3d(0, 0, 0) scale(1);
  transition:
    transform var(--motion-fast) var(--ease-standard),
    box-shadow var(--motion-fast) var(--ease-standard),
    background-color var(--motion-fast) var(--ease-standard),
    border-color var(--motion-fast) var(--ease-standard);
  will-change: transform;
}

.note-card__title {
  overflow-wrap: anywhere;
  word-break: break-word;
}

.note-card__label {
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.note-card.active-note .group-hover\:visible {
  visibility: visible;
}

/* Touch-primary devices (phones, tablets without a mouse): hover is unreliable,
   so keep card actions visible instead of hover-revealed. */
@media (hover: none) {
  .note-card .invisible.group-hover\:visible,
  .note-card__action.invisible {
    visibility: visible !important;
  }
}

.note-card:active {
  transform: translate3d(0, 0, 0) scale(0.998);
}

.note-card__action {
  transition:
    background-color var(--motion-fast) var(--ease-standard),
    color var(--motion-fast) var(--ease-standard),
    transform var(--motion-fast) var(--ease-standard);
  transform: translate3d(0, 0, 0);
}

.note-card__action:active {
  transform: scale(0.96);
}

.note-card [data-preview-shell] {
  contain: layout paint style;
}

/* Preview tokens mirror editor.css and callout styles. */
.note-card-preview-stack {
  display: flex;
  min-height: 100%;
  flex-direction: column;
  gap: 0;
  padding: 0.05rem 0 0.3rem;
  font-family: var(--selected-font), sans-serif;
  font-size: 0.94rem;
  line-height: 1.5;
  letter-spacing: normal;
  word-spacing: normal;
  font-kerning: normal;
  font-variant-ligatures: normal;
}

.note-card-preview-block {
  display: block;
  margin: 0.5em 0;
  overflow: hidden;
  color: var(--color-neutral-700);
  line-height: 1.5;
  text-wrap: pretty;
  white-space: pre-wrap;
  word-break: normal;
  overflow-wrap: anywhere;
}

.note-card-preview-stack > *:first-child {
  margin-top: 0 !important;
}

.note-card-preview-stack > *:last-child {
  margin-bottom: 0 !important;
}

.dark .note-card-preview-block {
  color: var(--text-dark);
}

.note-card-preview-block.is-image,
.note-card-preview-block.is-table,
.note-card-preview-block.is-media {
  display: block;
}

.note-card-preview-block.is-paragraph,
.note-card-preview-block.is-list,
.note-card-preview-block.is-task,
.note-card-preview-block.is-quote,
.note-card-preview-block.is-callout {
  color: var(--color-neutral-700);
}

.dark .note-card-preview-block.is-paragraph,
.dark .note-card-preview-block.is-list,
.dark .note-card-preview-block.is-task,
.dark .note-card-preview-block.is-quote,
.dark .note-card-preview-block.is-callout {
  color: var(--text-dark);
}

.note-card-preview-block.is-heading {
  color: var(--color-neutral-900);
  font-size: 1.02rem;
  font-weight: 600;
  line-height: 1.35;
  letter-spacing: -0.015em;
  margin: 0.9em 0 0.55em;
}

.dark .note-card-preview-block.is-heading {
  color: var(--text-dark);
}

.note-card-preview-block.is-list {
  position: relative;
  padding-left: 1rem;
  margin: 0.25em 0;
}

.note-card-preview-block.is-list::before {
  content: '';
  position: absolute;
  top: 0.68em;
  left: 0.18rem;
  height: 0.32rem;
  width: 0.32rem;
  border-radius: 999px;
  background: currentColor;
}

.note-card-preview-block.is-quote {
  border-left: 3px solid var(--color-neutral-300);
  margin: 0.5em 0;
  padding: 0.25rem 0.25rem 0.25rem 0.9rem;
  color: var(--color-neutral-700);
}

.dark .note-card-preview-block.is-quote {
  border-left-color: var(--color-neutral-600);
  color: var(--text-dark);
}

/* Callouts mirror callout cssClass. */
.note-card-preview-block.is-callout {
  border-left-width: 4px;
  border-left-style: solid;
  margin: 0.5em 0;
  padding: 0.25rem 0.5rem 0.25rem 0.9rem;
  border-radius: 0 0.35rem 0.35rem 0;
}

.note-card-preview-block.is-callout.tone-blue {
  @apply border-blue-300 bg-blue-500/10;
}

.note-card-preview-block.is-callout.tone-yellow {
  @apply border-yellow-300 bg-yellow-500/10;
}

.note-card-preview-block.is-callout.tone-red {
  @apply border-red-300 bg-red-500/10;
}

.note-card-preview-block.is-callout.tone-purple {
  @apply border-purple-300 bg-purple-500/10;
}

.note-card-preview-block.is-callout.tone-green {
  @apply border-green-700 dark:border-green-500 bg-green-900/10 dark:bg-green-400/10;
}

.note-card-preview-block.is-callout.tone-black {
  @apply border-neutral-700 dark:border-neutral-500 bg-neutral-900/10 dark:bg-neutral-400/10;
}

/* Code mirrors ProseMirror pre/inline-code. */
.note-card-preview-block.is-code {
  margin: 0.55em 0;
  @apply border bg-neutral-50 dark:bg-neutral-900 rounded-lg dark:text-neutral-200;
  color: var(--color-neutral-700);
  padding: 0.5rem 0.75rem;
  font-family: var(--selected-font-code), 'Source Code Pro', monospace;
  font-size: 0.82rem;
  line-height: 1.45;
}

.note-card-preview-block.is-media {
  display: flex;
  align-items: flex-start;
  gap: 0.65rem;
  margin: 0.55em 0;
  --preview-media-accent: var(--color-sky-500);
  --preview-media-surface: color-mix(in oklab, var(--color-sky-500) 10%, transparent);
  --preview-media-surface-alt: color-mix(in oklab, var(--color-blue-500) 4%, transparent);
  --preview-media-icon-surface: color-mix(in oklab, var(--color-white) 58%, transparent);
  border: 1px solid
    color-mix(in srgb, var(--preview-media-accent) 18%, transparent);
  border-radius: 0.75rem;
  background: linear-gradient(
    135deg,
    var(--preview-media-surface),
    var(--preview-media-surface-alt)
  );
  padding: 0.65rem 0.8rem;
}

.note-card-preview-block.is-media.tone-diagram {
  --preview-media-accent: var(--color-indigo-600);
  --preview-media-surface: color-mix(in oklab, var(--color-indigo-500) 12%, transparent);
  --preview-media-surface-alt: color-mix(in oklab, var(--color-indigo-400) 5%, transparent);
}

/* Rendered diagram/math art needs no pill chrome — drop the container entirely */
.note-card-preview-block.is-media.has-art {
  padding: 0;
  border: 0;
  background: none;
}

.note-card-preview-block.is-media.tone-math {
  --preview-media-accent: var(--color-orange-700);
  --preview-media-surface: color-mix(in oklab, var(--color-orange-500) 12%, transparent);
  --preview-media-surface-alt: color-mix(in oklab, var(--color-orange-400) 5%, transparent);
}

.note-card-preview-block.is-media.tone-sketch {
  --preview-media-accent: var(--color-emerald-600);
  --preview-media-surface: color-mix(in oklab, var(--color-emerald-500) 12%, transparent);
  --preview-media-surface-alt: color-mix(in oklab, var(--color-emerald-400) 5%, transparent);
}

.note-card-preview-block.is-media.tone-file,
.note-card-preview-block.is-media.tone-audio,
.note-card-preview-block.is-media.tone-video {
  --preview-media-accent: var(--color-neutral-500);
  --preview-media-surface: color-mix(in oklab, var(--color-neutral-500) 7%, transparent);
  --preview-media-surface-alt: transparent;
  align-items: center;
  background: var(--preview-media-surface);
  padding: 0.5rem 0.65rem;
}

.note-card-preview-media-label {
  display: inline-flex;
  align-items: center;
  margin-bottom: 0.2rem;
  color: var(--preview-media-accent);
  font-size: 0.78rem;
  font-weight: 600;
  letter-spacing: 0.01em;
}

.note-card-preview-media-icon {
  display: inline-flex;
  flex: 0 0 auto;
  align-items: center;
  justify-content: center;
  width: 1.75rem;
  height: 1.75rem;
  border-radius: 0.5rem;
  background: var(--preview-media-icon-surface);
  color: var(--preview-media-accent);
}

.note-card-preview-media-copy {
  display: block;
  min-width: 0;
  flex: 1 1 auto;
}

.note-card-preview-media-text {
  display: block;
  color: var(--color-zinc-700);
  font-size: 0.82rem;
  line-height: 1.4;
}

.dark .note-card-preview-media-label {
  color: var(--preview-media-accent);
}

.dark .note-card-preview-media-icon {
  background: color-mix(in oklab, var(--color-zinc-900) 45%, transparent);
  color: var(--preview-media-accent);
}

.dark .note-card-preview-media-text {
  color: var(--color-zinc-200);
}

.dark
  .note-card-preview-block.is-media.tone-diagram
  .note-card-preview-media-icon,
.dark
  .note-card-preview-block.is-media.tone-diagram
  .note-card-preview-media-label {
  color: var(--color-indigo-300);
}

.dark .note-card-preview-block.is-media.tone-math .note-card-preview-media-icon,
.dark
  .note-card-preview-block.is-media.tone-math
  .note-card-preview-media-label {
  color: var(--color-amber-300);
}

.dark
  .note-card-preview-block.is-media.tone-sketch
  .note-card-preview-media-icon,
.dark
  .note-card-preview-block.is-media.tone-sketch
  .note-card-preview-media-label {
  color: var(--color-emerald-300);
}

.dark .note-card-preview-block.is-media.tone-file,
.dark .note-card-preview-block.is-media.tone-audio,
.dark .note-card-preview-block.is-media.tone-video {
  --preview-media-accent: var(--color-neutral-400);
}

.note-card-preview-file-icon {
  display: inline-flex;
  flex: 0 0 auto;
  align-items: center;
  justify-content: center;
  width: 2rem;
  height: 2rem;
  color: var(--preview-media-accent);
}

.note-card-preview-file-name {
  display: block;
  overflow: hidden;
  color: var(--color-zinc-800);
  font-size: 0.82rem;
  font-weight: 600;
  line-height: 1.4;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.note-card-preview-file-kind {
  display: block;
  color: var(--color-zinc-500);
  font-size: 0.72rem;
  line-height: 1.35;
}

.dark .note-card-preview-file-name {
  color: var(--color-zinc-100);
}

.dark .note-card-preview-file-kind {
  color: var(--color-zinc-400);
}

.note-card-preview-image {
  display: block;
  width: 100%;
  max-height: 82px;
  border: 1px solid color-mix(in oklab, var(--color-neutral-200) 90%, transparent);
  border-radius: 0.75rem;
  object-fit: cover;
  background: var(--color-neutral-100);
}

.dark .note-card-preview-image {
  border-color: color-mix(in oklab, var(--color-neutral-700) 90%, transparent);
  background: var(--color-neutral-900);
}

.note-card-preview-table-wrap {
  overflow: hidden;
  border-radius: 0.75rem;
  border: 1px solid var(--color-neutral-200);
}

.dark .note-card-preview-table-wrap {
  border-color: var(--color-neutral-700);
}

.note-card-preview-table {
  width: 100%;
  table-layout: auto;
  border-collapse: separate;
  border-spacing: 0;
  overflow: hidden;
  @apply bg-white dark:bg-neutral-900;
}

.dark .note-card-preview-table {
  background: color-mix(in oklab, var(--color-zinc-900) 95%, transparent);
}

.note-card-preview-table-row {
  background: transparent;
}

.note-card-preview-table-cell {
  overflow: hidden;
  /* Right + bottom dividers only — the wrap draws the continuous outer border */
  border-style: solid;
  border-width: 0 1px 1px 0;
  border-color: var(--color-neutral-200);
  background: transparent;
  padding: 0.42rem 0.48rem;
  color: var(--color-neutral-700);
  font-size: 0.76rem;
  line-height: 1.35;
  text-overflow: ellipsis;
  white-space: nowrap;
  text-align: left;
  font-weight: 400;
}

.note-card-preview-table-cell:is(th) {
  background: var(--color-neutral-100);
  font-weight: 600;
}

/* Dividers stop where they meet the wrap's outer border — no doubled edges */
.note-card-preview-table-row:last-child .note-card-preview-table-cell {
  border-bottom-width: 0;
}

.note-card-preview-table-cell:last-child,
.note-card-preview-table-cell:last-of-type {
  border-right-width: 0;
}

.dark .note-card-preview-table-cell {
  border-color: var(--color-neutral-700);
  color: var(--color-zinc-200);
}

.dark .note-card-preview-table-cell:is(th) {
  background: rgb(82 82 82 / 0.3);
}

.note-card-preview-diagram {
  max-height: 140px;
  overflow: hidden;
}

.note-card-preview-diagram .mermaid-viewer {
  overflow: hidden;
}

.note-card-preview-diagram .mermaid-svg svg {
  display: block;
  width: 100%;
  height: auto;
  max-height: 140px;
}

.note-card-preview-math {
  max-height: 140px;
  overflow: hidden;
  font-size: 0.8rem;
}

.note-card-preview-check {
  display: inline-flex;
  width: 18px;
  height: 18px;
  flex: 0 0 auto;
  align-items: center;
  justify-content: center;
  border-radius: 20%;
  border: 2px solid var(--border-input);
  background: transparent;
  margin-top: 0.1rem;
}

.note-card-preview-check[data-checked='true'] {
  @apply bg-primary border-primary;
}

.note-card-preview-check-icon {
  color: white;
}

.note-card-preview-block.is-task {
  display: flex;
  align-items: center;
  gap: 0.5rem;
  margin: 0.25em 0;
}

.note-card-preview-task-text {
  line-height: 1.45;
}

.note-card-preview-block.is-task.is-checked .note-card-preview-task-text {
  color: var(--color-zinc-500);
  text-decoration: line-through;
}

.dark .note-card-preview-block.is-task.is-checked .note-card-preview-task-text {
  color: var(--color-zinc-400);
}

.note-card-preview-meta {
  margin-top: 0.35rem;
  color: var(--color-zinc-500);
  font-size: 0.78rem;
  font-weight: 500;
}

.dark .note-card-preview-meta {
  color: var(--color-zinc-400);
}

.note-card-preview-empty {
  display: flex;
  height: 100%;
  align-items: center;
  color: var(--color-zinc-400);
  font-size: 0.93rem;
  line-height: 1.5;
}

.dark .note-card-preview-empty {
  color: var(--color-zinc-500);
}

@media (prefers-reduced-motion: reduce) {
  .note-card,
  .note-card__action {
    transition-duration: 0.01ms;
  }

  .note-card:hover,
  .note-card:active,
  .note-card__action:active {
    transform: none;
  }
}
</style>
