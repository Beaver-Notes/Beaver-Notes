<template>
  <div
    :class="{ 'inline-block': !block, 'opacity-60 pointer-events-none': disabled }"
    class="ui-select"
  >
    <label
      v-if="label"
      :for="id || selectId"
      :id="`${selectId}-label`"
      class="text-neutral-600 dark:text-neutral-200 text-sm ltr:ml-2 rtl:mr-2"
    >
      {{ label }}
    </label>

    <div
      :class="[
        'ui-select__content flex items-center w-full transition focus-within:ring-1 ring-secondary bg-input appearance-none focus:outline-hidden relative',
        radiusClass,
      ]"
    >
      <v-remixicon
        v-if="prependIcon"
        :name="prependIcon"
        class="absolute text-neutral-600 dark:text-neutral-200 ltr:left-0 rtl:right-0 ltr:ml-2 rtl:mr-2"
      />

      <button
        :id="id || selectId"
        ref="selectButton"
        :class="[
          prependIcon ? 'ltr:pl-8 rtl:pr-8' : '',
          'px-4 ltr:pr-8 rtl:pl-8 py-2 z-10 w-full h-full ltr:text-left rtl:text-right bg-transparent focus:outline-hidden',
        ]"
        type="button"
        role="combobox"
        :aria-label="ariaLabel || $attrs['aria-label']"
        :aria-labelledby="label ? `${selectId}-label` : undefined"
        aria-haspopup="listbox"
        :aria-expanded="isOpen"
        :aria-controls="`${selectId}-listbox`"
        :aria-activedescendant="activeDescendant"
        :disabled="disabled"
        @click="toggle(false)"
        @keydown="onKeydown"
        @blur="handleBlur"
      >
        <span v-if="selectedText" class="block truncate">
          {{ selectedText }}
        </span>
        <span v-else-if="placeholder" class="block truncate text-neutral-500">
          {{ placeholder }}
        </span>
      </button>

      <v-remixicon
        name="riArrowDownSLine"
        :class="{ 'rotate-180': isOpen }"
        class="absolute ltr:right-2 rtl:left-2 top-1/2 -translate-y-1/2 text-neutral-600 dark:text-neutral-200 transition-transform duration-200 pointer-events-none"
      />

      <Teleport to="body">
        <Transition
          :enter-active-class="
            openedViaKeyboard
              ? 'transition-none'
              : 'transition duration-150 ease-[var(--ease-standard)] motion-reduce:transition-none'
          "
          enter-from-class="opacity-0 scale-[0.98] translate-x-[var(--select-enter-x,0px)] translate-y-[var(--select-enter-y,0px)]"
          enter-to-class="opacity-100 scale-100 translate-x-0 translate-y-0"
          leave-active-class="transition duration-100 ease-[var(--ease-standard)] motion-reduce:transition-none"
          leave-from-class="opacity-100 scale-100 translate-x-0 translate-y-0"
          leave-to-class="opacity-0 scale-[0.99]"
        >
          <div
            v-show="isOpen"
            :id="`${selectId}-listbox`"
            ref="dropdown"
            :style="floatingStyles"
            :class="[
              'bg-white dark:bg-neutral-900 border border-neutral-200 dark:border-neutral-800 shadow-xl z-50 p-1.5 box-border flex flex-col min-w-0',
              radiusClass,
              menuClass,
            ]"
            role="listbox"
            :aria-label="!label ? ariaLabel || $attrs['aria-label'] : undefined"
          >
            <div v-if="search" class="mb-2 w-full min-w-0">
              <ui-input
                ref="searchInput"
                v-model="searchQuery"
                type="text"
                :placeholder="translations.index?.search || 'Search...'"
                class="w-full box-border max-w-full"
                @keydown="onSearchKeydown"
                radius="lg"
              />
            </div>

            <div class="max-h-48 overflow-y-auto space-y-0.5 min-w-0">
              <div
                v-if="placeholder && !hidePlaceholderInDropdown"
                class="p-1.5 rounded-lg hoverable transition-colors truncate cursor-pointer"
                :class="{
                  'bg-primary/15 text-primary dark:bg-secondary/15 dark:text-secondary':
                    modelValue === '',
                  'text-neutral-500': modelValue !== '',
                }"
                :title="placeholder"
                @click="select({ value: '', text: placeholder })"
              >
                {{ placeholder }}
              </div>

              <div
                v-for="(option, index) in filteredOptions"
                :key="`${option.value}-${index}`"
                :ref="(el) => setOptionRef(el, index)"
                :id="`${selectId}-option-${index}`"
                class="p-1.5 rounded-lg hoverable transition-colors truncate cursor-pointer"
                role="option"
                :title="option.text"
                :aria-selected="option.value === String(modelValue)"
                :aria-disabled="option.disabled || undefined"
                :class="{
                  'bg-primary/15 text-primary dark:bg-secondary/15 dark:text-secondary':
                    option.value === String(modelValue),
                  'bg-neutral-100 dark:bg-neutral-700':
                    option.value !== String(modelValue) &&
                    index === focusedIndex &&
                    !option.disabled,
                  'opacity-50 cursor-not-allowed': option.disabled,
                }"
                @click="select(option)"
              >
                {{ option.text }}
              </div>

              <div
                v-if="search && searchQuery && filteredOptions.length === 0"
                class="p-1.5 rounded-lg text-neutral-500 text-center text-sm"
              >
                {{ translations.index?.notFound || 'No options found' }}
              </div>
            </div>
          </div>
        </Transition>
      </Teleport>
    </div>
  </div>
</template>

<script>
import { ref, computed, onMounted, onUnmounted, nextTick, watch } from 'vue';
import {
  useFloating,
  offset,
  flip,
  shift,
  size,
  autoUpdate,
} from '@floating-ui/vue';
import { useTranslations } from '@/composable/useTranslations';
import { useScrollLock } from '@/utils/ui/scrollLock.js';

export default {
  props: {
    modelValue: [String, Number],
    // Caller-provided id lands on the trigger, so a <label for> in a parent
    // (settings rows) points at the focusable control, not the wrapper div.
    id: String,
    label: String,
    prependIcon: String,
    placeholder: String,
    block: Boolean,
    search: Boolean,
    disabled: Boolean,
    ariaLabel: String,
    hidePlaceholderInDropdown: {
      type: Boolean,
      default: false,
    },
    menuClass: {
      type: [String, Object, Array],
      default: '',
    },
    options: {
      type: Array,
      default: () => [],
    },
    radius: {
      type: String,
      default: 'xl',
    },
  },
  emits: ['update:modelValue', 'change'],
  setup(props, { emit, slots }) {
    const selectId = `select-${Math.random().toString(36).substr(2, 9)}`;
    const selectButton = ref(null);
    const dropdown = ref(null);
    const searchInput = ref(null);
    const isOpen = ref(false);
    const focusedIndex = ref(-1);
    const searchQuery = ref('');
    const optionRefs = ref([]);
    const { translations } = useTranslations();

    const { floatingStyles, update } = useFloating(selectButton, dropdown, {
      placement: 'bottom-start',
      middleware: [
        offset(6),
        flip(),
        shift({ padding: 8 }),
        size({
          apply({ rects, availableWidth, availableHeight, elements }) {
            Object.assign(elements.floating.style, {
              minWidth: `${Math.max(180, rects.reference.width)}px`,
              maxWidth: `${Math.min(320, availableWidth - 16)}px`,
              maxHeight: `${Math.min(260, availableHeight - 16)}px`,
            });
          },
        }),
        {
          name: 'transformOrigin',
          fn({ x, y, placement, rects, elements }) {
            const side = String(placement).split('-')[0];
            const triggerCenterX =
              rects.reference.x + rects.reference.width / 2 - x;
            const triggerCenterY =
              rects.reference.y + rects.reference.height / 2 - y;
            const originX =
              side === 'left'
                ? rects.floating.width
                : side === 'right'
                  ? 0
                  : Math.min(
                      Math.max(triggerCenterX, 0),
                      rects.floating.width,
                    );
            const originY =
              side === 'top'
                ? rects.floating.height
                : side === 'bottom'
                  ? 0
                  : Math.min(
                      Math.max(triggerCenterY, 0),
                      rects.floating.height,
                    );
            elements.floating.style.transformOrigin = `${originX}px ${originY}px`;
            // Start the reveal on the trigger-facing edge so the panel reads
            // as coming out of the control, never sliding in from a side.
            elements.floating.style.setProperty(
              '--select-enter-x',
              side === 'left' ? '4px' : side === 'right' ? '-4px' : '0px',
            );
            elements.floating.style.setProperty(
              '--select-enter-y',
              side === 'top' ? '4px' : side === 'bottom' ? '-4px' : '0px',
            );
            return {};
          },
        },
      ],
      whileElementsMounted: autoUpdate,
    });

    const setOptionRef = (el, index) => {
      if (el) {
        optionRefs.value[index] = el;
      }
    };

    watch(focusedIndex, async (newIndex) => {
      if (newIndex >= 0 && isOpen.value) {
        await nextTick();
        const focusedElement = optionRefs.value[newIndex];
        if (focusedElement && focusedElement.scrollIntoView) {
          focusedElement.scrollIntoView({
            block: 'nearest',
            behavior: 'smooth',
          });
        }
      }
    });

    const allOptions = computed(() => {
      if (props.options.length > 0) {
        return props.options.map((opt) =>
          typeof opt === 'string'
            ? { value: opt, text: opt, disabled: false }
            : { disabled: false, ...opt },
        );
      }

      const slotContent = slots.default?.();
      if (!slotContent) return [];

      const options = [];
      const parseVNode = (vnode) => {
        if (vnode?.type === 'option') {
          const value = vnode.props?.value ?? '';
          const text = vnode.children || value;
          options.push({
            value: String(value),
            text: String(text),
            disabled: !!vnode.props?.disabled,
          });
        } else if (Array.isArray(vnode)) {
          vnode.forEach(parseVNode);
        } else if (vnode?.children) {
          parseVNode(vnode.children);
        }
      };

      parseVNode(slotContent);
      return options;
    });

    const filteredOptions = computed(() => {
      if (!props.search || !searchQuery.value) return allOptions.value;

      const query = searchQuery.value.toLowerCase();
      return allOptions.value.filter((opt) =>
        opt.text.toLowerCase().includes(query),
      );
    });

    const selectedText = computed(() => {
      const option = allOptions.value.find(
        (opt) => opt.value === String(props.modelValue),
      );
      return option?.text || '';
    });

    const { lock: lockScroll, unlock: unlockScroll } = useScrollLock();
    // One scroll lock per open cycle: blur, Escape, select and outside-click
    // can all fire for the same open, and each extra unlock would release a
    // lock another overlay still owns.
    let scrollLocked = false;
    const lockOnce = () => {
      if (scrollLocked) return;
      scrollLocked = true;
      lockScroll();
    };
    const unlockOnce = () => {
      if (!scrollLocked) return;
      scrollLocked = false;
      unlockScroll();
    };

    const openedViaKeyboard = ref(false);

    const close = (refocus = false) => {
      if (!isOpen.value) {
        unlockOnce();
        return;
      }
      isOpen.value = false;
      optionRefs.value = [];
      unlockOnce();
      if (refocus) selectButton.value?.focus();
    };

    const toggle = (instant = false) => {
      if (props.disabled) return;
      openedViaKeyboard.value = instant;
      if (isOpen.value) {
        close();
        return;
      }
      lockOnce();
      isOpen.value = true;
      nextTick(() => {
        update();
        searchQuery.value = '';
        optionRefs.value = [];

        const currentIndex = filteredOptions.value.findIndex(
          (opt) => opt.value === String(props.modelValue),
        );
        focusedIndex.value = Math.max(0, currentIndex);

        if (props.search && searchInput.value) {
          searchInput.value.focus();
        }
      });
    };

    const select = (option) => {
      if (option.disabled) return;

      emit('update:modelValue', option.value);
      emit('change', option.value);
      close(true);
    };

    const selectFocused = () => {
      const option = filteredOptions.value[focusedIndex.value];
      if (option && !option.disabled) {
        select(option);
      }
    };

    const moveFocus = (direction) => {
      const options = filteredOptions.value;
      const max = options.length - 1;
      if (max < 0) {
        focusedIndex.value = -1;
        return;
      }
      let newIndex = Math.min(Math.max(focusedIndex.value + direction, 0), max);
      if (focusedIndex.value < 0 || focusedIndex.value > max) {
        newIndex = direction > 0 ? 0 : max;
      }

      let attempts = 0;
      while (options[newIndex]?.disabled && attempts < options.length) {
        newIndex += direction;
        if (newIndex < 0) newIndex = max;
        if (newIndex > max) newIndex = 0;
        attempts++;
      }

      focusedIndex.value = newIndex;
    };

    // Filtering can leave focusedIndex pointing at a removed option.
    watch(filteredOptions, (options) => {
      if (!isOpen.value) return;
      if (options.length === 0) {
        focusedIndex.value = -1;
      } else if (focusedIndex.value > options.length - 1) {
        focusedIndex.value = options.length - 1;
      }
    });

    const onKeydown = (e) => {
      if (!isOpen.value) {
        if (['Enter', ' ', 'ArrowDown', 'ArrowUp'].includes(e.key)) {
          e.preventDefault();
          toggle(true);
        }
        return;
      }

      switch (e.key) {
        case 'Escape':
          e.preventDefault();
          close(true);
          break;
        case 'Enter':
        case ' ':
          e.preventDefault();
          selectFocused();
          break;
        case 'ArrowDown':
          e.preventDefault();
          moveFocus(1);
          break;
        case 'ArrowUp':
          e.preventDefault();
          moveFocus(-1);
          break;
        case 'Tab':
          close();
          break;
      }
    };

    const onSearchKeydown = (e) => {
      switch (e.key) {
        case 'ArrowDown':
          e.preventDefault();
          moveFocus(1);
          break;
        case 'ArrowUp':
          e.preventDefault();
          moveFocus(-1);
          break;
        case 'Enter':
          e.preventDefault();
          selectFocused();
          break;
        case 'Escape':
          e.preventDefault();
          close(true);
          break;
      }
    };

    let blurTimer = null;
    const handleBlur = () => {
      clearTimeout(blurTimer);
      blurTimer = setTimeout(() => {
        if (!dropdown.value?.contains(document.activeElement)) {
          close();
        }
      }, 150);
    };

    const onClickOutside = (e) => {
      if (
        !selectButton.value?.contains(e.target) &&
        !dropdown.value?.contains(e.target)
      ) {
        close();
      }
    };

    onMounted(() => {
      document.addEventListener('click', onClickOutside);
    });

    onUnmounted(() => {
      clearTimeout(blurTimer);
      document.removeEventListener('click', onClickOutside);
      unlockOnce();
    });

    const radiusClass = computed(() => {
      const map = {
        sm: 'rounded-sm',
        md: 'rounded-md',
        lg: 'rounded-lg',
        xl: 'rounded-xl',
        '2xl': 'rounded-2xl',
        full: 'rounded-full',
      };
      return map[props.radius] || 'rounded-xl';
    });

    // Only a real option gets an id in the DOM; -1 (or no options) must not
    // point aria-activedescendant at an element that does not exist.
    const activeDescendant = computed(() =>
      isOpen.value && focusedIndex.value >= 0
        ? `${selectId}-option-${focusedIndex.value}`
        : undefined,
    );

    return {
      selectId,
      selectButton,
      dropdown,
      searchInput,
      isOpen,
      focusedIndex,
      searchQuery,
      selectedText,
      filteredOptions,
      optionRefs,
      floatingStyles,
      openedViaKeyboard,
      activeDescendant,
      translations,
      setOptionRef,
      toggle,
      select,
      onKeydown,
      onSearchKeydown,
      handleBlur,
      radiusClass,
    };
  },
};
</script>

<style>
@reference '../../assets/css/tailwind.css';
.ui-select__arrow {
  top: 50%;
  transform: translateY(-50%) rotate(90deg);
}

.ui-select .optgroup-container {
  @apply bg-neutral-100 dark:bg-neutral-700;
}

.ui-select .z-50 {
  z-index: 50;
}

/* Custom scrollbar for dropdown */
.ui-select .max-h-60::-webkit-scrollbar {
  width: 6px;
}

.ui-select .max-h-60::-webkit-scrollbar-track {
  @apply bg-neutral-200 dark:bg-neutral-900;
}

.ui-select .max-h-60::-webkit-scrollbar-thumb {
  @apply bg-neutral-400 dark:bg-neutral-600 rounded;
}

.ui-select .max-h-60::-webkit-scrollbar-thumb:hover {
  @apply bg-neutral-500 dark:bg-neutral-500;
}
</style>
