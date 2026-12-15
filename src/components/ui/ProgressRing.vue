<template>
  <svg
    :width="size"
    :height="size"
    viewBox="0 0 20 20"
    class="shrink-0 -rotate-90"
    aria-hidden="true"
  >
    <circle
      cx="10"
      cy="10"
      r="8"
      fill="none"
      stroke-width="2.5"
      class="stroke-neutral-200 dark:stroke-neutral-700"
    />
    <circle
      cx="10"
      cy="10"
      r="8"
      fill="none"
      stroke-width="2.5"
      stroke-linecap="round"
      class="stroke-primary transition-[stroke-dashoffset] duration-300 ease-out motion-reduce:transition-none"
      :stroke-dasharray="circumference"
      :style="{ strokeDashoffset: dashOffset }"
    />
  </svg>
</template>

<script>
/**
 * Donut progress ring, the shape the updater pill shows while an update
 * downloads. `value` is 0–100 and is clamped.
 */
const RADIUS = 8;
const CIRCUMFERENCE = 2 * Math.PI * RADIUS;

export default {
  name: 'ProgressRing',
  props: {
    value: { type: Number, default: 0 },
    size: { type: [String, Number], default: 18 },
  },
  data() {
    return { circumference: CIRCUMFERENCE };
  },
  computed: {
    percent() {
      const n = Number.isFinite(this.value) ? this.value : 0;
      return Math.max(0, Math.min(100, n));
    },
    dashOffset() {
      return CIRCUMFERENCE * (1 - this.percent / 100);
    },
  },
};
</script>
