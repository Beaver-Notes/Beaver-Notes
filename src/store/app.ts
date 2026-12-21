import { ref } from 'vue';
import { defineStore } from 'pinia';

// Settings live in the Pinia settings store; this store only keeps unrelated
// UI loading state.
export const useAppStore = defineStore('appStore', () => {
  const loading = ref(false);

  return { loading };
});
