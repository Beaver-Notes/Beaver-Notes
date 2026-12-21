<template>
  <teleport to="#pill-dock" :disabled="!dockTarget">
    <RecordingStatus />
  </teleport>
</template>

<script>
import RecordingStatus from './dock/RecordingStatus.vue';

export default {
  components: { RecordingStatus },
  setup() {
    const dockTarget =
      typeof document !== 'undefined' &&
      !!document.getElementById('pill-dock');
    return { dockTarget };
  },
};
</script>
