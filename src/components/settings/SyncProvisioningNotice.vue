<template>
  <div
    v-if="waitingForKey.length"
    data-testid="sync-provisioning-waiting"
    role="status"
    class="mx-4 my-3 rounded-xl bg-amber-50 px-3 py-2.5 text-sm text-amber-800 dark:bg-amber-900/20 dark:text-amber-200"
  >
    {{
      (
        translations.settings?.syncProvisioningWaiting ||
        'Waiting for a key holder to grant access to {workspace}.'
      ).replace('{workspace}', waitingWorkspaceNames)
    }}
  </div>
  <div
    v-if="showProvisioningIssue"
    data-testid="sync-provisioning-notice"
    :role="provisioningIssue === 'key-changed' ? 'alert' : 'status'"
    class="mx-4 my-3 flex items-center justify-between gap-3 rounded-xl px-3 py-2.5 text-sm"
    :class="
      provisioningIssue === 'key-changed'
        ? 'bg-red-50 text-red-700 dark:bg-red-900/30 dark:text-red-300'
        : 'bg-amber-50 text-amber-800 dark:bg-amber-900/20 dark:text-amber-200'
    "
  >
    <span>
      {{
        provisioningIssue === 'key-changed'
          ? translations.settings?.syncProvisioningKeyChanged ||
            "A device's key changed — for safety we didn't share the key. Review."
          : translations.settings?.syncProvisioningPending ||
            "This device isn't fully synced — waiting for a key from another device."
      }}
    </span>
    <ui-button
      data-testid="provisioning-retry"
      class="shrink-0"
      @click="retryProvisioning"
    >
      {{ translations.settings?.retry || 'Retry' }}
    </ui-button>
  </div>
  <div
    v-if="pendingKeyRequestCount > 0"
    data-testid="sync-provisioning-requests"
    role="status"
    class="mx-4 my-3 flex items-center justify-between gap-3 rounded-xl bg-amber-50 px-3 py-2.5 text-sm text-amber-800 dark:bg-amber-900/20 dark:text-amber-200"
  >
    <span>
      {{
        (
          translations.settings?.syncProvisioningRequests ||
          '{count} device(s) waiting for access.'
        ).replace('{count}', String(pendingKeyRequestCount))
      }}
    </span>
    <ui-button
      data-testid="provisioning-grant"
      class="shrink-0"
      @click="grantAccess"
    >
      {{ translations.settings?.grantAccess || 'Grant access' }}
    </ui-button>
  </div>
</template>

<script setup>
import { computed } from 'vue';
import { useCloudWorkspaces } from '@/composable/useCloudWorkspaces';
import { useTranslations } from '@/composable/useTranslations';

const {
  provisioningIssue,
  retryProvisioning,
  waitingForKey,
  pendingKeyRequestCount,
  grantPendingKeyRequests,
} = useCloudWorkspaces();
const { translations } = useTranslations();

const waitingWorkspaceNames = computed(() =>
  (waitingForKey.value || [])
    .map((ws) => ws?.name || 'Untitled workspace')
    .join(', ')
);

// The waiting line already names the workspace; the generic "not synced" line
// would only repeat it. A refused device key stays visible.
const showProvisioningIssue = computed(
  () =>
    Boolean(provisioningIssue.value) &&
    !(waitingForKey.value?.length && provisioningIssue.value === 'not-synced')
);

function grantAccess() {
  return grantPendingKeyRequests();
}
</script>
