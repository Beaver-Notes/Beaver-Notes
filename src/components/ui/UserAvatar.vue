<template>
  <div
    class="inline-flex shrink-0 items-center justify-center overflow-hidden rounded-full font-medium text-white"
    :style="{
      backgroundColor: bgColor,
      width: size + 'px',
      height: size + 'px',
      fontSize: size * 0.4 + 'px',
    }"
  >
    <img
      v-if="showImage"
      :src="src"
      alt=""
      class="h-full w-full object-cover"
      data-testid="user-avatar-image"
      @error="failed = true"
    />
    <template v-else>{{ initials }}</template>
  </div>
</template>

<script setup>
import { computed, ref, watch } from 'vue';

const props = defineProps({
  name: { type: String, default: '' },
  size: { type: Number, default: 32 },
  src: { type: String, default: '' },
});

const failed = ref(false);
watch(
  () => props.src,
  () => {
    failed.value = false;
  },
);
const showImage = computed(() => !!props.src && !failed.value);

const initials = computed(() => {
  const words = props.name.trim().split(/\s+/);
  if (words.length >= 2) return (words[0][0] + words[1][0]).toUpperCase();
  return (words[0]?.[0] || '?').toUpperCase();
});

const bgColor = computed(() => {
  let hash = 0;
  for (const c of props.name) hash = ((hash << 5) - hash + c.charCodeAt(0)) | 0;
  const hue = Math.abs(hash) % 360;
  return `hsl(${hue}, 55%, 45%)`;
});
</script>
