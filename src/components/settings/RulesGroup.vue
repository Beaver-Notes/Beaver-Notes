<template>
  <div data-testid="rules-group" class="divide-y divide-neutral-200 dark:divide-neutral-800">
      <settings-row
        v-for="rule in rules"
        :key="rule.key"
        :label="rule.label"
        :description="rule.description"
      >
        <p
          v-if="isWorkspaceMode && isOrgManaged(rule.key)"
          :data-testid="`rule-managed-${rule.key}`"
          class="mr-2 text-xs text-neutral-500 dark:text-neutral-400"
        >
          Managed by {{ orgName || 'organisation' }}
        </p>
        <template v-if="isWorkspaceMode">
          <ui-switch
            :id="`rule-switch-${rule.key}`"
            :model-value="workspaceValue(rule.key)"
            :disabled="!canEdit || loading || saving || isOrgManaged(rule.key)"
            :data-testid="`rule-switch-${rule.key}`"
            @update:model-value="(value) => toggleWorkspaceRule(rule.key, value)"
          />
        </template>
        <template v-else>
          <ui-select
            class="w-56"
            :model-value="states[rule.key]"
            :disabled="!canEdit || loading || saving"
            :aria-label="rule.label"
            :data-testid="`org-rule-${rule.key}`"
            @update:model-value="(value) => setOrgState(rule.key, value)"
          >
            <option
              v-for="option in ORG_RULE_STATES"
              :key="option.value"
              :value="option.value"
            >
              {{ option.label }}
            </option>
          </ui-select>
        </template>
      </settings-row>

      <div
        v-if="loading"
        class="px-4 py-3.5 text-xs text-neutral-500 dark:text-neutral-400"
        role="status"
        data-testid="rules-loading"
      >
        Loading rules…
      </div>
      <div
        v-else-if="loadError"
        class="px-4 py-3.5"
        role="alert"
        data-testid="rules-load-error"
      >
        <p class="text-xs text-red-500">{{ loadError }}</p>
        <button
          type="button"
          class="mt-1 text-xs font-medium text-primary underline underline-offset-2"
          data-testid="rules-retry"
          @click="load"
        >
          Try again
        </button>
      </div>

      <div
        v-if="conflict"
        class="px-4 py-3.5"
        role="alert"
        data-testid="rules-conflict"
      >
        <p class="text-xs font-medium text-amber-800 dark:text-amber-200">
          These rules changed since you loaded them. Reload the latest version before saving.
        </p>
        <button
          type="button"
          class="mt-1 text-xs font-medium text-primary underline underline-offset-2"
          data-testid="rules-reload"
          @click="reload"
        >
          Reload latest
        </button>
      </div>
      <p
        v-else-if="saveError"
        class="px-4 py-3.5 text-xs text-red-500"
        role="alert"
        data-testid="rules-error"
      >
        {{ saveError }}
      </p>

      <template v-if="!isWorkspaceMode">
        <p
          v-if="saved"
          class="px-4 py-3.5 text-xs text-green-600 dark:text-green-400"
          role="status"
          data-testid="rules-saved"
        >
          Rules saved.
        </p>
        <settings-row
          v-if="canEdit"
          :label="saveLabel"
          description="Anything left as Workspace managed is decided by each workspace owner."
        >
          <ui-button
            variant="primary"
            class="motion-press"
            :disabled="!dirty || saving || loading || !!loadError"
            data-testid="rules-save"
            @click="save"
          >
            {{ saving ? 'Saving…' : 'Save' }}
          </ui-button>
        </settings-row>
      </template>
      <template v-else>
        <p
          v-if="saved"
          class="px-4 py-3.5 text-xs text-green-600 dark:text-green-400"
          role="status"
          data-testid="rules-saved"
        >
          Rules saved.
        </p>
      </template>
  </div>
</template>

<script setup>
import { computed, onMounted, reactive, ref, watch } from 'vue';
import { useAccountStore } from '@/store/account';
import { fetchScopePolicy, policyState, saveScopePolicy } from '@/store/policy';
import {
  ORG_RULE_STATES,
  RULE_DEFINITIONS,
  buildOrgRulesPayload,
  isOrgManagedRule,
  orgRuleState,
} from '@/utils/rules';
import { getPolicyField, isRevisionConflict } from '@/lib/policy-cache';
import SettingsRow from '@/components/settings/SettingsRow.vue';

const props = defineProps({
  mode: {
    type: String,
    default: 'workspace',
    validator: (value) => value === 'organization' || value === 'workspace',
  },
  orgId: { type: String, default: '' },
  workspaceId: { type: String, default: '' },
  orgName: { type: String, default: '' },
  workspaceCount: { type: Number, default: 0 },
  canEdit: { type: Boolean, default: true },
  title: { type: String, default: '' },
});

const emit = defineEmits(['saved']);

const accountStore = useAccountStore();
const rules = RULE_DEFINITIONS;
const isWorkspaceMode = computed(() => props.mode === 'workspace');
const targetId = computed(() =>
  isWorkspaceMode.value ? props.workspaceId : props.orgId
);

const states = reactive(
  Object.fromEntries(rules.map((rule) => [rule.key, 'workspace_managed']))
);
const snapshotStates = ref({ ...states });
const rawPolicy = ref({});
const rawLocked = ref({});
const revision = ref(0);
const loading = ref(false);
const saving = ref(false);
const loadError = ref('');
const saveError = ref('');
const conflict = ref(false);
const saved = ref(false);
let loadSeq = 0;

function baseContext() {
  return {
    baseUrl: accountStore.serverUrl,
    accountId:
      accountStore.activeAccountId || accountStore.activeAccount?.id || null,
  };
}

function fallbackValue(key) {
  return getPolicyField(key)?.default === true;
}

function effective() {
  return policyState.effective || {};
}

function isOrgManaged(key) {
  return isWorkspaceMode.value && isOrgManagedRule(effective(), key);
}

function workspaceValue(key) {
  const eff = effective();
  if (isOrgManaged(key)) {
    const value = eff[key]?.value;
    return typeof value === 'boolean' ? value : fallbackValue(key);
  }
  if (typeof rawPolicy.value[key] === 'boolean') return rawPolicy.value[key];
  const effValue = eff[key]?.value;
  if (typeof effValue === 'boolean') return effValue;
  return fallbackValue(key);
}

function applyLoaded(data) {
  rawPolicy.value = Object.assign({}, data?.policy);
  rawLocked.value = Object.assign({}, data?.locked);
  revision.value = Number.isFinite(data?.revision) ? data.revision : 0;
  if (!isWorkspaceMode.value) {
    for (const rule of rules) {
      states[rule.key] = orgRuleState(rawPolicy.value, rawLocked.value, rule.key);
    }
  }
  snapshotStates.value = { ...states };
}

async function load() {
  if (!targetId.value) return;
  const seq = ++loadSeq;
  loading.value = true;
  loadError.value = '';
  saveError.value = '';
  conflict.value = false;
  saved.value = false;
  try {
    const data = await fetchScopePolicy(
      isWorkspaceMode.value ? 'workspace' : 'organization',
      targetId.value,
      baseContext()
    );
    if (seq !== loadSeq) return;
    applyLoaded(data);
  } catch (err) {
    if (seq !== loadSeq) return;
    loadError.value = err?.message || 'Could not load rules.';
  } finally {
    if (seq === loadSeq) loading.value = false;
  }
}

async function reload() {
  conflict.value = false;
  saved.value = false;
  await load();
}

function setOrgState(key, value) {
  if (!props.canEdit) return;
  if (!(key in states)) return;
  states[key] = value;
  saved.value = false;
}

const dirty = computed(() =>
  rules.some((rule) => states[rule.key] !== snapshotStates.value[rule.key])
);

const saveLabel = computed(() => {
  if (dirty.value) return 'Unsaved changes';
  if (saved.value) return 'Saved';
  const count = props.workspaceCount || 0;
  return `Applies to all ${count} workspace${count === 1 ? '' : 's'}`;
});

function saveContext() {
  return {
    ...baseContext(),
    orgId: isWorkspaceMode.value
      ? (props.orgId || accountStore.activeOrg?.id || accountStore.activeOrgId || null)
      : props.orgId,
    workspaceId: isWorkspaceMode.value
      ? props.workspaceId
      : (accountStore.activeWorkspaceId || null),
  };
}

async function saveOrg() {
  if (!props.canEdit || loading.value || !dirty.value) return;
  const next = buildOrgRulesPayload(rawPolicy.value, rawLocked.value, { ...states });
  const savedPolicy = await saveScopePolicy('organization', props.orgId, {
    policy: next.policy,
    locked: next.locked,
    revision: revision.value,
    ...saveContext(),
  });
  applyLoaded(savedPolicy);
  saved.value = true;
  emit('saved', savedPolicy);
}

async function toggleWorkspaceRule(key, value) {
  if (
    !props.canEdit ||
    loading.value ||
    saving.value ||
    isOrgManaged(key)
  ) {
    return;
  }
  saving.value = true;
  saveError.value = '';
  conflict.value = false;
  saved.value = false;
  try {
    const nextValue = Boolean(value);
    const policy = { ...rawPolicy.value };
    const locked = { ...rawLocked.value };
    for (const rule of rules) {
      if (isOrgManaged(rule.key)) {
        delete policy[rule.key];
        delete locked[rule.key];
      }
    }
    policy[key] = nextValue;
    if (!Object.prototype.hasOwnProperty.call(rawLocked.value, key)) {
      delete locked[key];
    }
    const savedPolicy = await saveScopePolicy('workspace', props.workspaceId, {
      policy,
      locked,
      revision: revision.value,
      ...saveContext(),
    });
    applyLoaded(savedPolicy);
    saved.value = true;
    emit('saved', savedPolicy);
  } catch (err) {
    if (isRevisionConflict(err)) conflict.value = true;
    else saveError.value = err?.message || 'Could not save rules.';
  } finally {
    saving.value = false;
  }
}

async function save() {
  if (!props.canEdit || saving.value || loading.value || isWorkspaceMode.value) return;
  saving.value = true;
  saveError.value = '';
  conflict.value = false;
  saved.value = false;
  try {
    await saveOrg();
  } catch (err) {
    if (isRevisionConflict(err)) conflict.value = true;
    else saveError.value = err?.message || 'Could not save rules.';
  } finally {
    saving.value = false;
  }
}

watch(
  () => [props.mode, targetId.value],
  () => {
    load();
  }
);

onMounted(load);

defineExpose({
  states,
  dirty,
  loading,
  saving,
  load,
  reload,
  save,
  isOrgManaged,
  workspaceValue,
  setOrgState,
  toggleWorkspaceRule,
});
</script>
