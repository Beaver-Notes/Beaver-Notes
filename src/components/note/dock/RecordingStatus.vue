<template>
  <template v-if="isRecording">
    <div
      v-if="isCompact"
      class="relative"
      role="region"
      aria-label="Audio recording"
    >
      <button
        type="button"
        class="flex size-12 items-center justify-center rounded-full border border-neutral-200/80 bg-white/95 shadow-[var(--shadow-md)] backdrop-blur-xl transition-transform active:scale-95 dark:border-neutral-800 dark:bg-neutral-900/95"
        :aria-expanded="isExpanded ? 'true' : 'false'"
        :aria-label="
          isExpanded
            ? `Hide recording controls (${formattedTime})`
            : `Recording ${formattedTime} — show controls`
        "
        @click="toggle('recording')"
      >
        <span class="rec-dot size-2.5 shrink-0 rounded-full bg-red-500" />
      </button>
      <Transition
        enter-active-class="transition duration-200 ease-[var(--ease-snappy)] motion-reduce:transition-none"
        leave-active-class="transition duration-150 ease-[var(--ease-snappy)] motion-reduce:transition-none"
        enter-from-class="opacity-0 translate-x-2"
        leave-to-class="opacity-0 translate-x-2"
      >
        <div
          v-if="isExpanded"
          class="absolute right-full top-1/2 z-10 mr-2 flex -translate-y-1/2 items-center gap-0.5 whitespace-nowrap rounded-full border border-neutral-200/80 bg-white/95 p-1 shadow-xl backdrop-blur-xl dark:border-neutral-800 dark:bg-neutral-900/95"
        >
          <button
            type="button"
            class="flex h-9 shrink-0 items-center gap-2 rounded-full px-2.5 hover:bg-black/5 dark:hover:bg-white/10 transition-colors"
            :aria-label="goToTargetLabel"
            @click="goToTargetNote"
          >
            <span
              class="text-sm font-semibold tabular-nums text-neutral-900 dark:text-neutral-100"
              >{{ formattedTime }}</span
            >
          </button>
          <button
            type="button"
            class="flex size-9 shrink-0 items-center justify-center rounded-full hover:bg-black/5 dark:hover:bg-white/10 transition-colors text-neutral-500 dark:text-neutral-400"
            :aria-label="isPaused ? 'Resume recording' : 'Pause recording'"
            @click.stop="pauseResume()"
          >
            <v-remixicon
              :name="isPaused ? 'riPlayFill' : 'riPauseFill'"
              class="size-4"
            />
          </button>
          <button
            type="button"
            class="flex size-9 shrink-0 items-center justify-center rounded-full hover:bg-black/5 dark:hover:bg-white/10 transition-colors text-neutral-500 dark:text-neutral-400"
            aria-label="Stop recording"
            @click.stop="stop()"
          >
            <v-remixicon name="riStopCircleLine" class="size-5 text-red-500" />
          </button>
        </div>
      </Transition>
    </div>

    <DockSurface
      v-else
      role="region"
      aria-label="Audio recording"
    >
    <!-- Solo (not on the note page): full controls, tap behaves as before. -->
    <div v-if="isSolo" class="flex items-center gap-0.5">
      <button
        type="button"
        class="flex min-w-0 items-center gap-2 rounded-full h-9 pl-2.5 pr-3 hover:bg-black/5 dark:hover:bg-white/10 transition-colors"
        :aria-label="goToTargetLabel"
        @click="goToTargetNote"
      >
        <span class="rec-dot size-2.5 shrink-0 rounded-full bg-red-500" />
        <span
          class="shrink-0 text-sm font-semibold tabular-nums text-neutral-900 dark:text-neutral-100"
          >{{ formattedTime }}</span
        >
        <span
          class="max-w-[7rem] truncate text-sm text-neutral-500 dark:text-neutral-400 mobile:hidden tablet:hidden"
          >{{ recordingNoteTitle }}</span
        >
      </button>
      <button
        type="button"
        class="flex items-center justify-center rounded-full size-9 hover:bg-black/5 dark:hover:bg-white/10 transition-colors text-neutral-500 dark:text-neutral-400"
        :aria-label="isPaused ? 'Resume recording' : 'Pause recording'"
        @click.stop="pauseResume()"
      >
        <v-remixicon
          :name="isPaused ? 'riPlayFill' : 'riPauseFill'"
          class="size-4"
        />
      </button>
      <button
        type="button"
        class="flex items-center justify-center rounded-full size-9 hover:bg-black/5 dark:hover:bg-white/10 transition-colors text-neutral-500 dark:text-neutral-400"
        aria-label="Stop recording"
        @click.stop="stop()"
      >
        <v-remixicon name="riStopCircleLine" class="size-5 text-red-500" />
      </button>
    </div>

    <!-- Docked on the note dock: compact timer toggle plus collapsible controls. -->
    <div v-else class="flex items-center">
      <button
        type="button"
        class="flex h-9 shrink-0 items-center gap-2 rounded-full px-2.5 transition-colors hover:bg-black/5 active:scale-95 dark:hover:bg-white/10 motion-reduce:transition-none"
        :aria-expanded="isExpanded ? 'true' : 'false'"
        :aria-label="
          isExpanded
            ? `Hide recording controls (${formattedTime})`
            : `Recording ${formattedTime} — show controls`
        "
        @click="toggle('recording')"
      >
        <span class="rec-dot size-2.5 shrink-0 rounded-full bg-red-500" />
        <span
          class="shrink-0 text-sm font-semibold tabular-nums text-neutral-900 dark:text-neutral-100"
          >{{ formattedTime }}</span
        >
      </button>
      <div
        class="flex items-center gap-0.5 overflow-hidden transition-[max-width,opacity] duration-300 ease-[var(--ease-snappy)] motion-reduce:transition-none"
        :class="isExpanded ? 'max-w-[20rem] opacity-100' : 'max-w-0 opacity-0'"
        :inert="!isExpanded"
      >
        <button
          type="button"
          class="flex h-9 shrink-0 min-w-9 items-center justify-center gap-2 rounded-full px-2 hover:bg-black/5 dark:hover:bg-white/10 transition-colors"
          :aria-label="goToTargetLabel"
          @click="goToTargetNote"
        >
          <span
            class="max-w-[8rem] truncate text-sm text-neutral-500 dark:text-neutral-400 mobile:hidden tablet:hidden"
            >{{ recordingNoteTitle }}</span
          >
          <v-remixicon
            name="riExternalLinkLine"
            class="hidden size-4 text-neutral-400 mobile:block tablet:block"
          />
        </button>
        <button
          type="button"
          class="flex shrink-0 items-center justify-center rounded-full size-9 hover:bg-black/5 dark:hover:bg-white/10 transition-colors text-neutral-500 dark:text-neutral-400"
          :aria-label="isPaused ? 'Resume recording' : 'Pause recording'"
          @click.stop="pauseResume()"
        >
          <v-remixicon
            :name="isPaused ? 'riPlayFill' : 'riPauseFill'"
            class="size-4"
          />
        </button>
        <button
          type="button"
          class="flex shrink-0 items-center justify-center rounded-full size-9 hover:bg-black/5 dark:hover:bg-white/10 transition-colors text-neutral-500 dark:text-neutral-400"
          aria-label="Stop recording"
          @click.stop="stop()"
        >
          <v-remixicon name="riStopCircleLine" class="size-5 text-red-500" />
        </button>
      </div>
    </div>
  </DockSurface>
  </template>
</template>

<script>
import { computed, onUnmounted } from 'vue';
import { useRouter } from 'vue-router';
import DockSurface from './DockSurface.vue';
import { useAudioRecorder } from '@/composable/useAudioRecorder';
import { usePillDock } from '@/composable/usePillDock';
import { useNoteStore } from '@/store/note';
import { isFoldableRailDevice } from '@/lib/foldable';
import { insertAudioIntoClosedNote } from '@/utils/assets/audioInsert';

export default {
  components: { DockSurface },
  setup() {
    const router = useRouter();
    const noteStore = useNoteStore();
    const recorder = useAudioRecorder();
    const { isRecording, isPaused, formattedTime, targetNoteId } = recorder;
    const { expandedPill, toggle } = usePillDock();

    const isCompact = computed(() => isFoldableRailDevice());
    const isSolo = computed(() => router.currentRoute.value.name !== 'Note');
    const isExpanded = computed(() =>
      isCompact.value
        ? expandedPill.value === 'recording'
        : isSolo.value || (expandedPill.value ?? 'recording') === 'recording'
    );

    const recordingNoteTitle = computed(() => {
      const note = noteStore.getById(targetNoteId.value);
      return note?.title || 'Recording';
    });

    const goToTargetLabel = computed(
      () => `Go to note: ${recordingNoteTitle.value}`
    );

    function goToTargetNote() {
      const route = router.currentRoute.value;
      if (route.name === 'Note' && route.params.id === targetNoteId.value) {
        return;
      }
      router.push({ name: 'Note', params: { id: targetNoteId.value } });
    }

    // Global fallback when the recording's note is not open in an editor. The
    // open note page claims itself via `recorder.openNoteId` (authority, not
    // the route), so the two paths can never race for the same note.
    const unsubscribeStopped = recorder.onStopped((payload) => {
      const { filePath, noteId, cursorPos } = payload;
      if (noteId === recorder.openNoteId.value) return;
      payload.markConsumed();
      void insertAudioIntoClosedNote(
        noteId,
        filePath,
        noteStore,
        cursorPos
      ).catch((error) => {
        console.error('Failed to insert recording into note:', error);
      });
    });
    onUnmounted(unsubscribeStopped);

    return {
      isRecording,
      isPaused,
      formattedTime,
      recordingNoteTitle,
      goToTargetLabel,
      goToTargetNote,
      isSolo,
      isCompact,
      isExpanded,
      toggle,
      pauseResume: recorder.pauseResume,
      stop: recorder.stop,
    };
  },
};
</script>

<style scoped>
.rec-dot {
  animation: recording-pulse 1.5s ease-in-out infinite;
}

@keyframes recording-pulse {
  0%,
  100% {
    opacity: 1;
  }
  50% {
    opacity: 0.35;
  }
}

@media (prefers-reduced-motion: reduce) {
  .rec-dot {
    animation: none;
  }
}
</style>
