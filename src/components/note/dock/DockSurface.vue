<template>
  <div v-bind="$attrs" :class="[DOCK_SURFACE_BASE, padded ? DOCK_SURFACE_PADDED : '']">
    <div
      class="flex items-center gap-0.5 overflow-x-auto whitespace-nowrap [-ms-overflow-style:none] [scrollbar-width:none] [&::-webkit-scrollbar]:hidden [&>*]:shrink-0"
    >
      <slot />
    </div>
  </div>
</template>

<script setup>
import {
  DOCK_SURFACE_BASE,
  DOCK_SURFACE_PADDED,
} from './dockClasses';

defineOptions({ inheritAttrs: false });
defineProps({
  padded: { type: Boolean, default: true },
});
</script>
