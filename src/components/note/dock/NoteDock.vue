<template>
  <teleport to="body">
    <div
      class="note-dock fixed inset-x-0 flex justify-center pointer-events-none print:hidden"
      :class="rootClasses"
      :style="rootStyle"
    >
      <div
        v-if="mode === 'editor'"
        class="flex w-full flex-col items-center gap-2"
      >
        <div
          v-if="$slots.status"
          class="pointer-events-auto relative z-10 flex max-w-full flex-col items-center gap-2"
        >
          <teleport v-if="isFoldableRail" defer to="#app-rail-status">
            <slot name="status" />
          </teleport>
          <slot v-else name="status" />
        </div>
        <div class="pointer-events-auto relative z-0 hidden w-full justify-center mobile:flex tablet:flex">
          <slot />
        </div>
      </div>
      <div
        v-else
        class="pointer-events-auto flex max-w-full flex-wrap items-center justify-center gap-2"
      >
        <slot name="status" />
        <slot />
      </div>
    </div>
  </teleport>
</template>

<script setup>
import { computed } from 'vue';
import { useSidebarAwareOverlay } from '@/composable/useSidebarAwareOverlay';
import { useSelectionBar } from '@/composable/useSelectionBar';
import { isFoldableRailDevice } from '@/lib/foldable';
import { backend } from '@/lib/tauri-bridge';

const props = defineProps({
  mode: {
    type: String,
    default: 'editor',
    validator: (value) => ['editor', 'reader', 'floating'].includes(value),
  },
});

const { boundsStyle } = useSidebarAwareOverlay();
const selectionBar = useSelectionBar();
const isFoldableRail = computed(() => isFoldableRailDevice());

const rootClasses = computed(() => {
  if (props.mode === 'floating') {
    return 'z-[70] bottom-6 mobile:bottom-[var(--app-mobile-floating-offset)] tablet:bottom-[var(--app-pill-dock-bottom)]';
  }
  if (props.mode === 'reader') {
    return 'z-[70] bottom-6 mobile:bottom-[var(--app-pill-dock-bottom)] tablet:bottom-[var(--app-pill-dock-bottom)]';
  }
  return 'z-40 bottom-6 mobile:bottom-[var(--app-toolbar-bottom)] tablet:bottom-[var(--app-toolbar-bottom)]';
});

const rootStyle = computed(() => {
  if (props.mode === 'floating') {
    // Actions bar: bottom-4 (1rem) + p-2 + h-10 button (3.5rem) + gap.
    return selectionBar.hasSelection && !backend.isMobileRuntime()
      ? { bottom: 'calc(1rem + 3.5rem + 0.75rem)' }
      : undefined;
  }
  return boundsStyle.value;
});
</script>
