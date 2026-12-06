<template>
  <ui-modal
    :model-value="show"
    :overlay-class="overlayClass"
    content-class="max-w-md"
    @update:model-value="$emit('close')"
  >
    <ui-card class="space-y-4 p-5">
      <div>
        <h3 class="text-base font-semibold text-neutral-900 dark:text-neutral-100">
          {{ title }}
        </h3>
        <p class="mt-1 text-sm text-neutral-600 dark:text-neutral-400">
          {{ body }}
        </p>
      </div>

      <div
        class="flex items-center gap-2 rounded-xl bg-neutral-50 p-2 dark:bg-neutral-900"
      >
        <code
          data-testid="vault-code"
          class="min-w-0 flex-1 break-all font-mono text-sm text-neutral-900 dark:text-neutral-100"
        >{{ code }}</code>
        <ui-button
          icon
          :aria-label="copyState === 1 ? copiedLabel : copyLabel"
          @click="copyToClipboard(code)"
        >
          <v-remixicon
            :name="copyState === 1 ? 'riCheckLine' : 'riFileCopyLine'"
            class="size-5"
          />
        </ui-button>
      </div>

      <p v-if="copyState === 2" aria-live="polite" class="text-xs text-red-600 dark:text-red-400">
        {{ copyFailedLabel }}
      </p>

      <p
        class="whitespace-pre-line text-xs leading-relaxed text-neutral-500 dark:text-neutral-400"
      >
        {{ secretsMap }}
      </p>

      <div class="flex justify-end">
        <ui-button @click="$emit('close')">{{ doneLabel }}</ui-button>
      </div>
    </ui-card>
  </ui-modal>
</template>

<script>
import { computed } from 'vue';
import { useTranslations } from '@/composable/useTranslations';
import { useClipboard } from '@/composable/clipboard';

export default {
  props: {
    show: { type: Boolean, default: false },
    code: { type: String, default: '' },
    // The modal has no z-index of its own, so a host that stacks its own
    // layers above it (the onboarding wizard) has to raise it here or the
    // code renders behind the host.
    overlayClass: { type: String, default: '' },
  },
  emits: ['close'],
  setup() {
    const { translations } = useTranslations();
    const { copyState, copyToClipboard } = useClipboard();
    const t = computed(() => translations.value || {});

    const title = computed(() => t.value.settings?.recoveryCode || 'Vault recovery code');
    const body = computed(() => t.value.settings?.recoveryCodeBody || 'Keep this code somewhere safe.');
    const copyLabel = computed(() => t.value.common?.copy || 'Copy');
    const copiedLabel = computed(() => t.value.common?.copied || 'Copied');
    const copyFailedLabel = computed(() => t.value.common?.copyFailed || 'Copy failed');
    const doneLabel = computed(() => t.value.common?.close || 'Done');
    const secretsMap = computed(() =>
      t.value.whatUnlocksWhat || t.value.settings?.whatUnlocksWhat || ''
    );

    return {
      title,
      body,
      copyLabel,
      copiedLabel,
      copyFailedLabel,
      doneLabel,
      secretsMap,
      copyState,
      copyToClipboard,
    };
  },
};
</script>
