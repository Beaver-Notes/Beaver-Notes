<template>
  <label class="checkbox-ui inline-flex items-center">
    <div
      class="relative h-5 w-5 inline-block focus-within:ring-1 ring-secondary rounded-xl"
    >
      <input
        type="checkbox"
        class="opacity-0 checkbox-ui__input"
        :value="modelValue"
        v-bind="{ checked: modelValue }"
        @change="changeHandler"
      />
      <div
        class="border rounded-xl absolute top-0 ltr:left-0 rtl:right-0 bg-input checkbox-ui__mark"
      >
        <v-remixicon
          name="riCheckLine"
          size="20"
          class="text-white"
        ></v-remixicon>
      </div>
    </div>
    <span v-if="$slots.default" class="ltr:ml-2 rtl:mr-2">
      <slot></slot>
    </span>
  </label>
</template>
<script>
export default {
  props: {
    modelValue: {
      type: Boolean,
      default: false,
    },
  },
  emits: ['update:modelValue', 'change'],
  setup(props, { emit }) {
    function changeHandler({ target: { checked } }) {
      emit('update:modelValue', checked);
      emit('change', checked);
    }

    return {
      changeHandler,
    };
  },
};
</script>
<style scoped>
@reference '../../assets/css/tailwind.css';
.checkbox-ui {
  &__mark {
    width: 100%;
    height: 100%;
    transition-property: background-color, border-color;
    transition-timing-function: var(--ease-snappy);
    transition-duration: 200ms;
    display: flex;
    align-items: center;
    justify-content: center;
    .remixicon-icon {
      transform: scale(0.95) !important;
      opacity: 0;
      transition: transform 200ms var(--ease-snappy), opacity 200ms var(--ease-snappy);
    }
  }
  &__input:checked ~ &__mark {
    @apply bg-primary border-primary;
  }
  &__input:checked ~ &__mark .v-remixicon {
    transform: scale(1) !important;
    opacity: 1;
  }
  .v-remixicon {
    transform: scale(0.95);
    opacity: 0;
  }
}
</style>
