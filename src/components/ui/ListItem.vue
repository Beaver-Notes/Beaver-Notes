<template>
  <component
    :is="tag"
    class="ui-list-item rounded-xl flex items-center transition-[background-color,color] w-full focus:outline-hidden"
    :role="tag === 'button' ? undefined : 'listitem'"
    :disabled="tag === 'button' ? disabled : undefined"
    :class="[
      active
        ? 'bg-primary/10 text-primary dark:bg-secondary/10 dark:text-secondary'
        : 'hoverable',
      'p-1.5',
      { 'pointer-events-none opacity-50': disabled },
    ]"
  >
    <slot></slot>
  </component>
</template>
<script>
export default {
  props: {
    active: Boolean,
    disabled: Boolean,
    small: Boolean,
    tag: {
      type: String,
      default: 'div',
    },
  },
};
</script>
