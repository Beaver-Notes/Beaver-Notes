import { reactive, ref } from 'vue';

const inReaderMode = ref(false);
const searchOpen = ref(false);
const showPrompt = ref(false);
const overlayCount = ref(0);
const workspaceReady = ref(false);

function openOverlay() {
  overlayCount.value++;
}

function closeOverlay() {
  overlayCount.value = Math.max(0, overlayCount.value - 1);
}

const state = reactive({
  inReaderMode,
  searchOpen,
  showPrompt,
  overlayCount,
  workspaceReady,
  openOverlay,
  closeOverlay,
});

export function useUiState() {
  return state;
}
