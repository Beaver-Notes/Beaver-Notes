<template>
  <settings-group :title="title">
    <div class="space-y-3 px-4 py-3" data-testid="activity-group">
      <div class="flex flex-wrap items-start justify-between gap-3">
        <div class="min-w-0 space-y-1.5">
          <p class="text-xs leading-relaxed text-neutral-500 dark:text-neutral-400">
            {{ hint || 'What happened recently. Sync events and note content are never logged.' }}
          </p>
        </div>
        <ui-button
          variant="secondary"
          :disabled="loading"
          data-testid="activity-load-button"
          @click="$emit('load')"
        >
          {{
            loading
              ? 'Loading…'
              : loaded
                ? 'Refresh'
                : 'Load'
          }}
        </ui-button>
      </div>

      <div
        v-if="error"
        class="flex items-start gap-2 rounded-xl border border-red-200 bg-red-50 px-3 py-2.5 text-xs text-red-700 dark:border-red-900/60 dark:bg-red-950/30 dark:text-red-300"
        role="alert"
        data-testid="activity-error"
      >
        <v-remixicon name="riErrorWarningLine" size="16" class="mt-0.5 shrink-0" aria-hidden="true" />
        <div class="min-w-0">
          <p class="font-medium">{{ loadFailedText }}</p>
          <p class="mt-0.5 break-words">{{ error }}</p>
          <button
            type="button"
            class="mt-1 font-medium underline underline-offset-2 focus-visible:outline-hidden focus-visible:ring-2 focus-visible:ring-secondary"
            @click="$emit('load')"
          >
            Try again
          </button>
        </div>
      </div>

      <div
        v-else-if="loading"
        class="space-y-2 rounded-2xl border border-neutral-200 bg-white p-3 dark:border-neutral-800 dark:bg-neutral-900"
        role="status"
        aria-live="polite"
        aria-busy="true"
        data-testid="activity-loading"
      >
        <p class="text-xs text-neutral-500 dark:text-neutral-400">
          {{ loadingText }}
        </p>
        <div v-for="n in 3" :key="n" class="flex items-start gap-3" aria-hidden="true">
          <span class="h-8 w-8 shrink-0 animate-pulse rounded-full bg-neutral-200 dark:bg-neutral-800" />
          <span class="min-w-0 flex-1 space-y-1.5">
            <span class="block h-3 w-3/4 animate-pulse rounded bg-neutral-200 dark:bg-neutral-800" />
            <span class="block h-2.5 w-1/2 animate-pulse rounded bg-neutral-100 dark:bg-neutral-800/70" />
          </span>
        </div>
      </div>

      <div
        v-else-if="!loaded && logs.length === 0"
        class="rounded-2xl border border-dashed border-neutral-200 px-4 py-6 text-center dark:border-neutral-800"
        data-testid="activity-idle"
      >
        <v-remixicon name="riHistoryLine" size="22" class="mx-auto text-neutral-400" aria-hidden="true" />
        <p class="mt-1.5 text-sm text-neutral-500 dark:text-neutral-400">
          {{ idleText }}
        </p>
      </div>

      <template v-else>
        <p
          v-if="notice"
          class="rounded-xl border border-amber-200 bg-amber-50 px-3 py-2.5 text-xs text-amber-800 dark:border-amber-900/60 dark:bg-amber-950/30 dark:text-amber-200"
          role="status"
          data-testid="activity-partial"
        >
          {{ notice }}
        </p>

        <div class="flex flex-wrap items-center gap-2">
          <ui-select
            v-if="scope === 'organization'"
            v-model="workspaceFilter"
            class="w-40"
            aria-label="Filter by workspace"
            data-testid="activity-workspace-filter"
          >
            <option value="all">All workspaces</option>
            <option v-for="ws in workspaces" :key="ws.id" :value="ws.id">
              {{ ws.label }}
            </option>
          </ui-select>
          <ui-select
            v-model="typeFilter"
            class="w-36"
            aria-label="Filter by type"
            data-testid="activity-type-filter"
          >
            <option value="all">All events</option>
            <option v-for="option in typeOptions" :key="option.key" :value="option.key">
              {{ option.label }}
            </option>
          </ui-select>
          <ui-select
            v-model="dateFilter"
            class="w-36"
            aria-label="Filter by date"
            data-testid="activity-date-filter"
          >
            <option value="all">All time</option>
            <option value="7">Last 7 days</option>
            <option value="30">Last 30 days</option>
            <option value="90">Last 90 days</option>
          </ui-select>
          <span class="grow" />
          <ui-button
            v-if="canExport"
            variant="secondary"
            :disabled="filteredItems.length === 0"
            data-testid="activity-export-csv"
            @click="exportCsv"
          >
            Export CSV
          </ui-button>
        </div>

        <div
          v-if="filteredItems.length === 0"
          class="rounded-2xl border border-dashed border-neutral-200 px-4 py-6 text-center dark:border-neutral-800"
          data-testid="activity-empty"
        >
          <v-remixicon name="riHistoryLine" size="22" class="mx-auto text-neutral-400" aria-hidden="true" />
          <p class="mt-1.5 text-sm text-neutral-500 dark:text-neutral-400">
            {{ logs.length === 0 ? emptyText : 'No activity matches these filters.' }}
          </p>
        </div>

        <div v-else class="space-y-4" data-testid="activity-list">
          <section
            v-for="group in groups"
            :key="group.key"
            :aria-labelledby="`activity-group-${group.key}`"
            class="space-y-1.5"
          >
            <div class="flex items-center justify-between gap-2 px-1">
              <h3
                :id="`activity-group-${group.key}`"
                class="text-xs font-semibold uppercase tracking-[0.03em] text-neutral-500 dark:text-neutral-400"
              >
                {{ group.label }}
              </h3>
              <span class="text-[11px] tabular-nums text-neutral-400 dark:text-neutral-500">
                {{ group.logs.length }}
              </span>
            </div>
            <ul class="divide-y divide-neutral-200/80 overflow-hidden rounded-2xl border border-neutral-200 bg-white dark:divide-neutral-800 dark:border-neutral-800 dark:bg-neutral-900">
              <li v-for="item in group.logs" :key="item.id" data-testid="activity-item">
                <details v-if="item.changes.length || item.details.length" class="group/details">
                  <summary class="flex cursor-pointer list-none items-start gap-3 px-3.5 py-3 transition-colors hover:bg-neutral-50 motion-reduce:transition-none dark:hover:bg-neutral-800/40">
                    <span
                      class="mt-0.5 grid h-8 w-8 shrink-0 place-items-center rounded-full text-[11px] font-semibold uppercase"
                      :class="auditAvatarClass(item.avatarTone)"
                      :title="item.actor"
                      aria-hidden="true"
                    >{{ item.initials }}</span>
                    <div class="min-w-0 flex-1 space-y-1">
                      <p class="break-words text-sm leading-snug text-neutral-800 dark:text-neutral-100">
                        <span class="font-semibold">{{ item.actor }}</span>
                        {{ ' ' }}
                        <span class="text-neutral-600 dark:text-neutral-300">{{ item.actionText }}</span>
                      </p>
                      <div class="flex flex-wrap items-center gap-1.5">
                        <span
                          class="inline-flex items-center gap-1 rounded-full px-1.5 py-0.5 text-[11px] font-medium ring-1 ring-inset"
                          :class="auditToneClass(item.category.tone)"
                        >
                          <v-remixicon :name="item.category.icon" size="12" aria-hidden="true" />
                          {{ item.category.label }}
                        </span>
                        <span
                          class="inline-flex items-center gap-1 rounded-full px-1.5 py-0.5 text-[11px] font-medium ring-1 ring-inset"
                          :class="auditToneClass(item.severity.tone)"
                        >
                          <v-remixicon :name="item.severity.icon" size="12" aria-hidden="true" />
                          {{ item.severity.label }}
                        </span>
                        <span
                          v-for="detail in item.details"
                          :key="detail"
                          class="rounded-full bg-neutral-100 px-2 py-0.5 text-[11px] text-neutral-600 dark:bg-neutral-800 dark:text-neutral-300"
                        >{{ detail }}</span>
                        
                      </div>
                    </div>
                    <time
                      class="shrink-0 whitespace-nowrap pt-0.5 text-[11px] tabular-nums text-neutral-500 dark:text-neutral-400"
                      :datetime="item.iso || undefined"
                      :title="item.exactTime"
                      :aria-label="`${item.relativeTime}, ${item.exactTime}`"
                    >{{ item.relativeTime }}</time>
                  </summary>
                  <div class="space-y-1 px-3.5 pb-3 pl-14 text-xs text-neutral-500 dark:text-neutral-400" data-testid="activity-details">
                    <p v-if="item.workspaceName">Workspace: {{ item.workspaceName }}</p>
                    <p v-for="change in item.changes" :key="`${change.label}:${change.before}:${change.after}`">
                      {{ change.label }}: {{ change.before || '—' }} → {{ change.after || '—' }}
                    </p>
                  </div>
                </details>
                <div v-else class="flex items-start gap-3 px-3.5 py-3 transition-colors hover:bg-neutral-50 motion-reduce:transition-none dark:hover:bg-neutral-800/40">
                  <span
                    class="mt-0.5 grid h-8 w-8 shrink-0 place-items-center rounded-full text-[11px] font-semibold uppercase"
                    :class="auditAvatarClass(item.avatarTone)"
                    :title="item.actor"
                    aria-hidden="true"
                  >{{ item.initials }}</span>
                  <div class="min-w-0 flex-1 space-y-1">
                    <p class="break-words text-sm leading-snug text-neutral-800 dark:text-neutral-100">
                      <span class="font-semibold">{{ item.actor }}</span>
                      {{ ' ' }}
                      <span class="text-neutral-600 dark:text-neutral-300">{{ item.actionText }}</span>
                    </p>
                    <div class="flex flex-wrap items-center gap-1.5">
                      <span
                        class="inline-flex items-center gap-1 rounded-full px-1.5 py-0.5 text-[11px] font-medium ring-1 ring-inset"
                        :class="auditToneClass(item.category.tone)"
                      >
                        <v-remixicon :name="item.category.icon" size="12" aria-hidden="true" />
                        {{ item.category.label }}
                      </span>
                      <span
                        class="inline-flex items-center gap-1 rounded-full px-1.5 py-0.5 text-[11px] font-medium ring-1 ring-inset"
                        :class="auditToneClass(item.severity.tone)"
                      >
                        <v-remixicon :name="item.severity.icon" size="12" aria-hidden="true" />
                        {{ item.severity.label }}
                      </span>
                      <span
                        v-for="detail in item.details"
                        :key="detail"
                        class="rounded-full bg-neutral-100 px-2 py-0.5 text-[11px] text-neutral-600 dark:bg-neutral-800 dark:text-neutral-300"
                      >{{ detail }}</span>
                    </div>
                  </div>
                  <time
                    class="shrink-0 whitespace-nowrap pt-0.5 text-[11px] tabular-nums text-neutral-500 dark:text-neutral-400"
                    :datetime="item.iso || undefined"
                    :title="item.exactTime"
                    :aria-label="`${item.relativeTime}, ${item.exactTime}`"
                  >{{ item.relativeTime }}</time>
                </div>
              </li>
            </ul>
          </section>
        </div>

        <p class="text-xs text-neutral-400 dark:text-neutral-500">
          Sync events and note content are never logged.
        </p>
      </template>
    </div>
  </settings-group>
</template>

<script setup>
import { computed, ref } from 'vue';
import SettingsGroup from '@/components/settings/SettingsGroup.vue';
import {
  auditLogsToCsv,
  presentAuditLog,
} from '@/utils/audit-presentation';

const props = defineProps({
  title: { type: String, default: 'Activity' },
  scope: {
    type: String,
    default: 'workspace',
    validator: (value) => value === 'organization' || value === 'workspace',
  },
  logs: { type: Array, default: () => [] },
  loading: { type: Boolean, default: false },
  loaded: { type: Boolean, default: false },
  error: { type: String, default: '' },
  workspaces: { type: Array, default: () => [] },
  canExport: { type: Boolean, default: false },
  hint: { type: String, default: '' },
  idleText: { type: String, default: 'Load activity to browse recent changes.' },
  emptyText: { type: String, default: 'No activity has been recorded yet.' },
  loadingText: { type: String, default: 'Loading activity…' },
  loadFailedText: { type: String, default: 'Could not load activity.' },
  notice: { type: String, default: '' },
});

const emit = defineEmits(['load', 'export']);

const AUDIT_TONES = {
  slate: 'bg-neutral-100 text-neutral-600 ring-neutral-200 dark:bg-neutral-800 dark:text-neutral-300 dark:ring-neutral-700',
  violet: 'bg-violet-50 text-violet-700 ring-violet-200 dark:bg-violet-950/40 dark:text-violet-300 dark:ring-violet-900/60',
  amber: 'bg-amber-50 text-amber-700 ring-amber-200 dark:bg-amber-950/40 dark:text-amber-300 dark:ring-amber-900/60',
  sky: 'bg-sky-50 text-sky-700 ring-sky-200 dark:bg-sky-950/40 dark:text-sky-300 dark:ring-sky-900/60',
  indigo: 'bg-indigo-50 text-indigo-700 ring-indigo-200 dark:bg-indigo-950/40 dark:text-indigo-300 dark:ring-indigo-900/60',
  emerald: 'bg-emerald-50 text-emerald-700 ring-emerald-200 dark:bg-emerald-950/40 dark:text-emerald-300 dark:ring-emerald-900/60',
  cyan: 'bg-cyan-50 text-cyan-700 ring-cyan-200 dark:bg-cyan-950/40 dark:text-cyan-300 dark:ring-cyan-900/60',
  rose: 'bg-rose-50 text-rose-700 ring-rose-200 dark:bg-rose-950/40 dark:text-rose-300 dark:ring-rose-900/60',
  purple: 'bg-purple-50 text-purple-700 ring-purple-200 dark:bg-purple-950/40 dark:text-purple-300 dark:ring-purple-900/60',
};

const AUDIT_AVATAR_TONES = {
  sky: 'bg-sky-100 text-sky-700 dark:bg-sky-950/60 dark:text-sky-300',
  emerald: 'bg-emerald-100 text-emerald-700 dark:bg-emerald-950/60 dark:text-emerald-300',
  violet: 'bg-violet-100 text-violet-700 dark:bg-violet-950/60 dark:text-violet-300',
  amber: 'bg-amber-100 text-amber-700 dark:bg-amber-950/60 dark:text-amber-300',
  rose: 'bg-rose-100 text-rose-700 dark:bg-rose-950/60 dark:text-rose-300',
  indigo: 'bg-indigo-100 text-indigo-700 dark:bg-indigo-950/60 dark:text-indigo-300',
};

const workspaceFilter = ref('all');
const typeFilter = ref('all');
const dateFilter = ref('all');

function auditToneClass(tone) {
  return AUDIT_TONES[tone] || AUDIT_TONES.slate;
}
function auditAvatarClass(tone) {
  return AUDIT_AVATAR_TONES[tone] || AUDIT_AVATAR_TONES.indigo;
}

// Sync plumbing never belongs in the activity timeline.
const allItems = computed(() =>
  (props.logs || [])
    .map((log) => presentAuditLog(log, { workspaces: props.workspaces }))
    .filter((item) => item.category?.key !== 'sync'),
);

const typeOptions = computed(() => {
  const seen = new Map();
  for (const item of allItems.value) {
    const category = item.category;
    if (category && !seen.has(category.key)) seen.set(category.key, category);
  }
  return [...seen.values()].map((category) => ({
    key: category.key,
    label: category.label,
  }));
});

const selectedWorkspaceLabel = computed(
  () =>
    props.workspaces.find((ws) => ws.id === workspaceFilter.value)?.label || '',
);

const filteredItems = computed(() => {
  const now = Date.now();
  const days = Number(dateFilter.value);
  return allItems.value.filter((item) => {
    if (typeFilter.value !== 'all' && item.category?.key !== typeFilter.value) {
      return false;
    }
    if (
      props.scope === 'organization' &&
      workspaceFilter.value !== 'all' &&
      item.workspaceId !== workspaceFilter.value &&
      (!selectedWorkspaceLabel.value ||
        item.workspaceName !== selectedWorkspaceLabel.value)
    ) {
      return false;
    }
    if (Number.isFinite(days) && days > 0) {
      if (item.timestamp === null) return false;
      if (now - item.timestamp > days * 24 * 60 * 60 * 1000) return false;
    }
    return true;
  });
});

const groups = computed(() => {
  const sorted = [...filteredItems.value].sort((a, b) => {
    if (a.timestamp === null && b.timestamp === null) return 0;
    if (a.timestamp === null) return 1;
    if (b.timestamp === null) return -1;
    return b.timestamp - a.timestamp;
  });
  const result = [];
  const byKey = new Map();
  for (const item of sorted) {
    let group = byKey.get(item.dateKey);
    if (!group) {
      group = { key: item.dateKey, label: item.dateLabel, logs: [] };
      byKey.set(item.dateKey, group);
      result.push(group);
    }
    group.logs.push(item);
  }
  return result;
});

function exportCsv() {
  const csv = auditLogsToCsv(filteredItems.value);
  emit('export', csv);
  try {
    if (typeof URL === 'undefined' || typeof URL.createObjectURL !== 'function') return;
    const blob = new Blob([csv], { type: 'text/csv;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    const anchor = document.createElement('a');
    anchor.href = url;
    anchor.download = 'activity.csv';
    anchor.click();
    URL.revokeObjectURL?.(url);
  } catch {
    // The CSV is still emitted for callers/tests when downloads are blocked.
  }
}

defineExpose({ filteredItems, exportCsv });
</script>
