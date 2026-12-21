<template>
  <header class="flex items-start gap-4">
    <!-- The tile is the one saturated surface on the page: it says which
         workspace this is before a word is read, and clicking it changes the
         icon and colour. -->
    <button
      type="button"
      class="group relative grid h-14 w-14 shrink-0 place-items-center rounded-[18px] text-[26px] leading-none ring-1 ring-inset ring-black/5 transition-shadow dark:ring-white/10"
      :style="tileStyle"
      :aria-label="tileLabel || 'Change icon and colour'"
      :disabled="!canEdit"
      @click="canEdit && emit('customize')"
    >
      <img
        v-if="imageUrl"
        :src="imageUrl"
        alt=""
        class="h-full w-full rounded-[18px] object-cover"
        data-testid="identity-image-preview"
        @error="emit('image-error')"
      />
      <span v-else aria-hidden="true">{{ emoji || '📁' }}</span>
      <span
        v-if="canEdit"
        class="pointer-events-none absolute inset-0 grid place-items-center rounded-[18px] bg-black/25 text-[13px] text-white opacity-0 transition-opacity group-hover:opacity-100 group-focus-visible:opacity-100"
        aria-hidden="true"
      ><v-remixicon name="riEditLine" size="16" /></span>
    </button>

    <div class="min-w-0 flex-1 pt-0.5">
      <!-- The name is a heading you can type into, not a "Name" row with a text
           box beside it: the thing you read is the thing you edit. -->
      <input
        v-if="editing"
        ref="nameInput"
        v-model="draft"
        class="w-full max-w-sm rounded-lg bg-transparent px-0 py-0 text-[22px] font-semibold tracking-[-0.01em] text-neutral-900 outline-hidden placeholder:text-neutral-400 dark:text-neutral-50"
        :maxlength="80"
        :aria-label="nameLabel || 'Name'"
        @keydown.enter.prevent="commit"
        @keydown.esc.prevent="cancel"
        @blur="commit"
        @keydown.stop
      />
      <h2
        v-else
        class="flex min-w-0 items-baseline gap-2 text-[22px] font-semibold tracking-[-0.01em] text-neutral-900 dark:text-neutral-50"
        :data-testid="headingTestId || undefined"
      >
        <button
          v-if="canEdit && canRename"
          type="button"
          class="min-w-0 truncate rounded-md text-left outline-hidden transition-colors hover:text-neutral-700 focus-visible:ring-2 focus-visible:ring-primary/60 dark:hover:text-neutral-300"
          :title="nameLabel || 'Rename'"
          @click="startEditing"
        >{{ displayName }}</button>
        <span v-else class="min-w-0 truncate">{{ displayName }}</span>
      </h2>

      <!-- One sentence answers "which is this, is it synced, who else is in
           it" — the facts a settings page used to spread across rows. -->
      <p v-if="subtitle" class="mt-1 truncate text-[13px] text-neutral-500 dark:text-neutral-400">
        {{ subtitle }}
      </p>
      <p v-if="error" class="mt-1 text-xs text-red-500" role="alert">{{ error }}</p>
      <div v-if="canEditImage" class="mt-2 flex flex-wrap items-center gap-2">
        <input
          ref="imageInput"
          type="file"
          accept="image/*"
          class="hidden"
          data-testid="identity-image-input"
          @change="onImageInput"
        />
        <button
          type="button"
          class="motion-press inline-flex min-h-11 items-center rounded-lg border border-neutral-200 px-3 text-xs font-medium text-neutral-600 transition-colors hover:bg-neutral-100 disabled:opacity-50 md:min-h-8 dark:border-neutral-700 dark:text-neutral-300 dark:hover:bg-neutral-800"
          :disabled="imageBusy"
          data-testid="identity-image-change"
          @click="imageInput?.click()"
        >
          {{ imageBusy ? 'Updating…' : 'Change image' }}
        </button>
        <button
          v-if="imageUrl"
          type="button"
          class="motion-press inline-flex min-h-11 items-center rounded-lg border border-neutral-200 px-3 text-xs font-medium text-neutral-600 transition-colors hover:bg-neutral-100 disabled:opacity-50 md:min-h-8 dark:border-neutral-700 dark:text-neutral-300 dark:hover:bg-neutral-800"
          :disabled="imageBusy"
          data-testid="identity-image-remove"
          @click="emit('image-remove')"
        >
          Remove image
        </button>
      </div>
    </div>
  </header>
</template>

<script setup>
import { computed, nextTick, ref } from 'vue';

const props = defineProps({
  emoji: { type: String, default: '' },
  color: { type: String, default: '' },
  name: { type: String, default: '' },
  subtitle: { type: String, default: '' },
  canEdit: { type: Boolean, default: false },
  canRename: { type: Boolean, default: true },
  error: { type: String, default: '' },
  nameLabel: { type: String, default: '' },
  tileLabel: { type: String, default: '' },
  headingTestId: { type: String, default: '' },
  imageUrl: { type: String, default: '' },
  imageBusy: { type: Boolean, default: false },
  canEditImage: { type: Boolean, default: false },
});
const emit = defineEmits(['customize', 'rename', 'image-change', 'image-remove', 'image-error']);

const editing = ref(false);
const draft = ref('');
const nameInput = ref(null);
const imageInput = ref(null);

const displayName = computed(
  () => props.name || props.nameLabel || 'Untitled workspace'
);
const tileStyle = computed(() => {
  const base = props.color || '#e5e7eb';
  return { background: `${base}55`, borderColor: `${base}66` };
});

async function startEditing() {
  if (!props.canEdit || !props.canRename) return;
  draft.value = props.name || '';
  editing.value = true;
  await nextTick();
  nameInput.value?.focus?.();
  nameInput.value?.select?.();
}
function commit() {
  if (!editing.value) return;
  editing.value = false;
  const next = draft.value.trim();
  if (next && next !== props.name) emit('rename', next);
}
function cancel() {
  editing.value = false;
}
function onImageInput(event) {
  const file = event?.target?.files?.[0] || null;
  if (event?.target) event.target.value = '';
  if (file) emit('image-change', file);
}
</script>
