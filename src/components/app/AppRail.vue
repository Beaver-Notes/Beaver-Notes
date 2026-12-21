<template>
  <div
    v-show="railVisible"
    data-testid="app-rail"
    class="fixed inset-y-0 right-0 z-40 hidden w-[var(--app-rail-width)] flex-col justify-between no-print foldable:flex"
    :style="railStyle"
  >
    <!-- Back + note actions teleport here. Back owns its own top slot so the
         note actions can anchor to the bottom on a folded detail view. -->
    <div class="flex min-h-0 flex-1 flex-col items-center gap-2 overflow-y-auto [scrollbar-width:none] [&::-webkit-scrollbar]:hidden">
      <div
        id="app-rail-back"
        class="flex shrink-0 flex-col items-center gap-2 empty:hidden"
      />
      <div
        id="app-rail-top"
        class="flex w-full flex-col items-center gap-2"
        :class="foldedNote ? 'mt-auto' : ''"
      />
    </div>

    <div class="flex shrink-0 flex-col items-center gap-2 pb-3">
      <!-- Pills (recording, word count) live here on a foldable. Always
           rendered, so they also show on Note pages where the nav is hidden. -->
      <div
        id="app-rail-status"
        class="flex flex-col items-center gap-2 empty:hidden"
      />
      <template v-if="navVisible">
        <workspace-switcher />
        <app-navbar />
      </template>
    </div>
  </div>
</template>

<script>
import { computed } from 'vue';
import { useRoute } from 'vue-router';
import { foldState, isFoldableRailDevice } from '@/lib/foldable';
import { useUiState } from '@/composable/useUiState';
import AppRailNavbar from '@/components/app/AppRailNavbar.vue';
import WorkspaceSwitcher from '@/components/app/WorkspaceSwitcher.vue';

export default {
  components: { AppNavbar: AppRailNavbar, WorkspaceSwitcher },
  setup() {
    const route = useRoute();
    const uiState = useUiState();
    // Hidden under a modal overlay: blurred ghost controls behind the
    // backdrop read as tappable but are dead.
    const railVisible = computed(
      () =>
        isFoldableRailDevice() &&
        route.name !== 'Onboarding' &&
        !uiState.overlayCount,
    );
    // Unfolded: the left sidebar owns navigation; the rail keeps contextual controls.
    const isSplit = computed(() => railVisible.value && !foldState.folded);
    // Folded note detail: back sits at the rail top, actions sit at its bottom.
    const foldedNote = computed(
      () => railVisible.value && foldState.folded && route.name === 'Note',
    );
    // Folded list/settings keep the tab rail at the bottom; split hides it.
    const navVisible = computed(
      () => railVisible.value && !isSplit.value && !foldedNote.value,
    );
    // The rail column is exactly Apple's safe-area inset (see style.css) and
    // every slot centres its controls in it. The small right padding puts the
    // axis on the system icons: Apple centres them ~47pt from the trailing
    // edge, not at inset/2 (measured on the Duo simulator, both displays).
    const railStyle = {
      paddingTop: 'var(--app-rail-safe-top)',
      paddingBottom: 'var(--app-safe-area-bottom)',
      paddingRight: '0.625rem',
    };
    return { railStyle, railVisible, navVisible, foldedNote };
  },
};
</script>
