<template>
  <label class="relative inline-flex items-center">
    <input
      :id="id"
      :checked="modelValue"
      :disabled="disabled"
      type="checkbox"
      class="peer sr-only"
      @change="handleChange"
    />
    <div
      class="peer h-6 w-11 rounded-full border bg-neutral-200 dark:bg-neutral-700 transition-colors after:absolute ltr:after:left-[2px] rtl:after:right-[2px] after:top-0.5 after:h-5 after:w-5 after:rounded-full after:border after:border-neutral-300 after:bg-white after:transition-transform after:content-[''] peer-checked:bg-primary ltr:peer-checked:after:translate-x-full rtl:peer-checked:after:-translate-x-full peer-focus:ring-1 peer-focus:ring-secondary"
    ></div>
  </label>
</template>

<script setup>
defineProps({
  modelValue: {
    type: Boolean,
    default: false,
  },
  id: {
    type: String,
    default: 'switch',
  },
  disabled: {
    type: Boolean,
    default: false,
  },
});

const emits = defineEmits(['update:modelValue', 'change']);

function handleChange(event) {
  if (event.target.disabled) return;
  emits('update:modelValue', event.target.checked);
  emits('change', event.target.checked);
}
</script>
<style>
@media (prefers-reduced-motion: reduce) {
  .peer,
  .peer::after {
    transition-duration: 0.01ms !important;
  }
}
</style>
