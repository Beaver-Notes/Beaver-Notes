import { computed } from 'vue';
import { useSidebar } from '@/composable/useSidebar';
import { useUiState } from '@/composable/useUiState';
import { backend } from '@/lib/tauri-bridge';
import { foldState, isFoldableRailDevice } from '@/lib/foldable';

export function useSidebarAwareOverlay() {
  const { expanded: sidebarExpanded } = useSidebar();
  const uiState = useUiState();
  const isMobile = backend.isMobileRuntime();
  // Unfolded Duo shows the desktop-style sidebar on the left, so overlays must
  // clear it instead of using phone full-width bounds.
  const isSplit = isFoldableRailDevice() && !foldState.folded;

  const boundsStyle = computed(() => ({
    left:
      (isMobile && !isSplit) || uiState.inReaderMode
        ? '0.5rem'
        : sidebarExpanded.value
          ? 'calc(16rem + 0.5rem)'
          : 'calc(4rem + 0.5rem)',
    right: foldState.isFoldable
      ? 'calc(var(--app-rail-width) + 0.5rem)'
      : '0.5rem',
  }));

  return { boundsStyle };
}
