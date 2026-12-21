<template>
  <component
    :is="tag"
    role="button"
    class="ui-button h-10 relative transition-[transform,scale,background-color,opacity] active:scale-[0.97] focus-visible:outline-hidden focus-visible:ring-2 focus-visible:ring-offset-2 ring-secondary"
    :class="[
      color ? color : variants[variant],
      icon ? 'py-2 px-2' : 'py-2 px-4',
      circle ? 'rounded-full' : 'rounded-xl',
      { 'opacity-70': disabled, 'pointer-events-none': loading || disabled },
    ]"
    v-bind="{ disabled: loading || disabled, ...$attrs }"
  >
    <span
      class="ui-button__content flex justify-center gap-2 h-full items-center [&>svg]:shrink-0"
      :class="{ 'opacity-25': loading }"
    >
      <slot></slot>
    </span>
    <div v-if="loading" class="button-loading">
      <ui-spinner
        :color="variant === 'default' ? 'text-primary' : 'text-white'"
      ></ui-spinner>
    </div>
  </component>
</template>
<script>
import UiSpinner from './Spinner.vue';

export default {
  components: { UiSpinner },
  props: {
    icon: Boolean,
    disabled: Boolean,
    loading: Boolean,
    circle: Boolean,
    color: {
      type: String,
      default: '',
    },
    tag: {
      type: String,
      default: 'button',
    },
    variant: {
      type: String,
      default: 'default',
    },
  },
  setup() {
    const variants = {
      default: 'bg-input',
      primary: 'bg-primary text-white hover:bg-primary/90',
      secondary: 'bg-secondary text-white hover:bg-secondary/90',
      danger: 'bg-red-500 text-white hover:bg-red-500/90',
    };

    return {
      variants,
    };
  },
};
</script>
<style>
.ui-button {
  transition-duration: var(--motion-fast);
  transition-timing-function: var(--ease-standard);
}
@media (prefers-reduced-motion: reduce) {
  .ui-button {
    transition: none;
  }
}
.button-loading {
  position: absolute;
  top: 50%;
  left: 50%;
  transform: translate(-50%, -50%);
}
</style>
