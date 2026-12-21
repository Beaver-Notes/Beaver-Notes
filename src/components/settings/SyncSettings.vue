<template>
  <div>
    <settings-group id="settings-sync" :title="tr.syncTitle || 'Sync'">
      <!-- Plan-derived sync: there is no transport switcher. Free personal
           workspaces use a local folder; paid personal and Team/Enterprise
           workspaces use Beaver Sync. A lapsed plan pauses, never converts. -->
      <div class="px-4 py-3.5">
        <p class="text-sm font-medium text-neutral-800 dark:text-neutral-200">
          {{ tr.syncWhere || 'Where your notes go' }}
        </p>
        <p
          class="mt-0.5 text-xs leading-relaxed text-neutral-500 dark:text-neutral-400"
        >
          {{
            tr.syncWhereDescription ||
            'Beaver Notes keeps one copy of every note on this device and syncs it to one place.'
          }}
        </p>

        <!-- Downgrade: pause and ask. Never switch transport or upload a folder
             on the user's behalf. -->
        <div
          v-if="showDowngradeBanner"
          class="mt-3 rounded-xl border border-amber-200 bg-amber-50 px-3 py-2.5 text-xs text-amber-800 dark:border-amber-900/60 dark:bg-amber-950/30 dark:text-amber-200"
          role="status"
          data-testid="sync-downgrade-banner"
        >
          <p class="font-medium">
            Beaver Sync is no longer active. Your notes are still on this device.
            Choose how to continue.
          </p>
          <div class="mt-2 flex flex-wrap gap-2">
            <button
              type="button"
              class="rounded-lg bg-amber-800 px-2.5 py-1 font-medium text-white hover:bg-amber-900 dark:bg-amber-200 dark:text-amber-950"
              data-testid="sync-setup-folder"
              @click="chooseParentFolder"
            >
              Set up local folder sync
            </button>
            <button
              type="button"
              class="rounded-lg border border-amber-300 px-2.5 py-1 font-medium hover:bg-amber-100 dark:border-amber-800 dark:hover:bg-amber-900/40"
              data-testid="sync-keep-local"
              @click="keepLocalOnly"
            >
              Keep local only
            </button>
            <button
              type="button"
              class="rounded-lg border border-amber-300 px-2.5 py-1 font-medium hover:bg-amber-100 dark:border-amber-800 dark:hover:bg-amber-900/40"
              data-testid="sync-renew"
              @click="renew"
            >
              Renew
            </button>
          </div>
        </div>

        <div class="mt-3 space-y-2">
          <!-- Every workspace is plain cloud sync: one line, no fake choice. -->
          <div
            v-if="allCloud"
            class="rounded-xl border border-neutral-200 px-3 py-2.5 dark:border-neutral-700"
            data-testid="sync-group-all-cloud"
          >
            <div class="flex items-start gap-3">
              <div
                class="mt-0.5 flex h-8 w-8 shrink-0 items-center justify-center rounded-lg bg-neutral-50 text-neutral-500 dark:bg-neutral-900 dark:text-neutral-400"
              >
                <v-remixicon name="riCloudLine" size="16" />
              </div>
              <div class="min-w-0 flex-1">
                <p class="text-sm font-medium text-neutral-800 dark:text-neutral-200">
                  Beaver Sync,
                  <span class="font-normal text-neutral-500 dark:text-neutral-400">
                    Cloud sync
                  </span>
                </p>
                <p class="text-xs text-neutral-500 dark:text-neutral-400">
                  All workspaces on this account sync through Beaver Sync.
                </p>
                <p
                  v-if="managedNames"
                  class="mt-0.5 text-xs text-neutral-500 dark:text-neutral-400"
                >
                  Managed by {{ managedNames }}
                </p>
              </div>
            </div>
          </div>

          <template v-else>
            <div
              v-for="group in groups"
              :key="group.id"
              class="rounded-xl border border-neutral-200 px-3 py-2.5 dark:border-neutral-700"
              :data-testid="`sync-group-${group.id}`"
            >
            <div class="flex items-start gap-3">
              <div
                class="mt-0.5 flex h-8 w-8 shrink-0 items-center justify-center rounded-lg bg-neutral-50 text-neutral-500 dark:bg-neutral-900 dark:text-neutral-400"
              >
                <v-remixicon
                  :name="group.kind === 'organisation' ? 'riBuildingLine' : group.mode === 'folder' ? 'riFolderLine' : 'riCloudLine'"
                  size="16"
                />
              </div>
              <div class="min-w-0 flex-1">
                <p class="text-sm font-medium text-neutral-800 dark:text-neutral-200">
                  {{ groupTitle(group) }},
                  <span class="font-normal text-neutral-500 dark:text-neutral-400">
                    {{ groupModeLabel(group) }}
                  </span>
                </p>
                <p class="text-xs text-neutral-500 dark:text-neutral-400">
                  {{ groupDescription(group) }}
                </p>
                <p
                  v-if="group.managed && !group.paused"
                  class="mt-0.5 text-xs text-neutral-500 dark:text-neutral-400"
                >
                  Managed by {{ group.managedBy }}
                </p>
                <p
                  v-if="group.paused"
                  class="mt-0.5 text-xs text-amber-600 dark:text-amber-400"
                >
                  {{
                    group.kind === 'organisation'
                      ? `Sync paused while the ${group.name} plan is inactive. Notes stay on this device and will sync when the plan resumes.`
                      : 'Cloud sync is paused. Your notes stay on this device until you choose.'
                  }}
                </p>
                <p
                  v-if="group.kind === 'personal' && group.mode === 'folder' && !group.paused"
                  class="mt-1 truncate rounded-lg bg-neutral-50 px-2 py-1 font-mono text-xs text-neutral-500 dark:bg-neutral-900 dark:text-neutral-400"
                >
                  {{ displayFolderPath || 'No folder chosen' }}
                </p>
              </div>
              <ui-button
                v-if="group.kind === 'personal' && group.mode === 'folder' && !group.paused"
                class="shrink-0"
                @click="chooseParentFolder"
              >
                {{ displayFolderPath ? 'Change folder' : 'Choose folder' }}
              </ui-button>
            </div>
          </div>
          </template>
        </div>
      </div>

      <div
        v-if="syncProgressStore.attention?.tone === 'action'"
        class="mx-4 mb-3 px-3 py-2 rounded-xl bg-red-50 dark:bg-red-900/30 text-red-700 dark:text-red-300 text-sm"
        role="alert"
      >
        <div class="flex items-center justify-between gap-2">
          <span>{{ syncProgressStore.attention.text }}</span>
          <button
            class="shrink-0 opacity-70 hover:opacity-100"
            :aria-label="translations.app?.dismiss || 'Dismiss'"
            @click="syncProgressStore.dismissError()"
          >
            <v-remixicon name="riCloseLine" size="16" />
          </button>
        </div>
        <div class="mt-1.5 flex flex-wrap items-center gap-2">
          <ui-button v-if="attentionPrimary" size="sm" @click="attentionPrimary.onClick()">
            {{ attentionPrimary.label }}
          </ui-button>
          <details v-if="syncProgressStore.attention.detail" class="text-xs">
            <summary class="cursor-pointer opacity-80 hover:opacity-100">
              {{ translations.settings?.details || 'Details' }}
            </summary>
            <p class="mt-1 break-words font-mono text-[11px] opacity-90">
              {{ syncProgressStore.attention.detail }}
            </p>
            <button
              type="button"
              class="mt-1 underline opacity-80 hover:opacity-100"
              @click="copyLogPath"
            >
              {{
                logCopied
                  ? translations.settings?.logPathCopied || 'Log path copied'
                  : translations.settings?.copyLogPath || 'Copy log path'
              }}
            </button>
          </details>
        </div>
      </div>

      <sync-provisioning-notice v-if="paidFeaturesEnabled" />

      <div
        v-if="hasSyncFolder || isAuthenticated"
        class="border-t border-neutral-200 dark:border-neutral-700 flex items-center justify-between gap-3 px-4 py-3.5"
      >
        <p class="text-xs text-neutral-500 dark:text-neutral-400">
          {{ lastSyncLabel }}
        </p>
        <ui-button @click="syncProgressStore.isSyncing ? stopSync() : onSyncNow()">
          <v-remixicon
            :name="syncProgressStore.isSyncing ? 'riLoader4Line' : 'riRefreshLine'"
            size="16"
            :class="syncProgressStore.isSyncing ? 'animate-spin' : ''"
          />
          <span>{{
            syncProgressStore.isSyncing
              ? translations.settings?.stopSync || 'Stop sync'
              : translations.settings?.syncNow || 'Sync now'
          }}</span>
        </ui-button>
      </div>
      <transition name="setting-fade">
        <div
          v-if="syncProgressStore.isSyncing && syncProgressStore.total > 0"
          class="px-4 pb-4"
        >
          <p class="text-xs text-primary">
            {{ syncProgressStore.phaseMessage }}
          </p>
          <div class="mt-1.5 h-1.5 rounded bg-primary/70 dark:bg-primary/20">
            <div
              class="h-1.5 rounded bg-primary dark:bg-primary/80 transition-all duration-200"
              :style="{ width: syncProgressStore.progress + '%' }"
            />
          </div>
        </div>
      </transition>
    </settings-group>
  </div>
</template>

<script>
import { computed, ref } from 'vue';
import { useRouter } from 'vue-router';
import { useTranslations } from '@/composable/useTranslations';
import { useSyncProgressStore } from '@/store/sync-progress';
import { useSyncControl } from '@/composable/useSyncControl';
import { useSyncSettings } from '@/composable/useSyncSettings';
import { PAID_FEATURES_ENABLED } from '@/utils/paid-features';
import { usePaywall } from '@/utils/paywall';
import SettingsGroup from '@/components/settings/SettingsGroup.vue';
import SyncProvisioningNotice from '@/components/settings/SyncProvisioningNotice.vue';
import { backend } from '@/lib/tauri-bridge';

export default {
  name: 'SyncSettings',
  components: { SettingsGroup, SyncProvisioningNotice },
  setup() {
    const { translations } = useTranslations();
    const router = useRouter();
    const paywall = usePaywall();
    const syncProgressStore = useSyncProgressStore();
    const {
      lastSyncLabel,
      syncNow: onSyncNow,
      stopSync,
    } = useSyncControl();
    const {
      hasSyncFolder,
      displayFolderPath,
      isAuthenticated,
      showDowngradeBanner,
      groups,
      allCloud,
      chooseParentFolder,
      keepLocalOnly,
      renew,
    } = useSyncSettings();

    const tr = computed(() => translations.value?.workspaceSettings || {});
    const paidFeaturesEnabled = PAID_FEATURES_ENABLED;
    const managedNames = computed(() => [
      ...new Set(
        groups.value
          .filter((group) => group.managed && group.managedBy)
          .map((group) => group.managedBy),
      ),
    ].join(', '));

    function groupTitle(group) {
      return group.kind === 'organisation'
        ? `${group.name} workspaces`
        : 'Personal workspaces';
    }

    function groupModeLabel(group) {
      if (group.paused) return 'Sync paused';
      return group.mode === 'folder' ? 'Local folder only' : 'Beaver Sync';
    }

    function groupDescription(group) {
      if (group.kind === 'organisation') {
        return group.paused
          ? 'Your organisation manages sync for these workspaces.'
          : 'These workspaces sync through Beaver Sync.';
      }
      if (group.paused) return 'Choose how to continue above.';
      return group.mode === 'folder'
        ? 'Your notes stay on this device and sync through the folder you choose.'
        : 'Your notes sync through Beaver Sync.';
    }

    const logCopied = ref(false);
    async function copyLogPath() {
      try {
        const path = await backend.invoke('log_file_path');
        await navigator.clipboard.writeText(path || 'Log file not initialized yet');
        logCopied.value = true;
        setTimeout(() => {
          logCopied.value = false;
        }, 2000);
      } catch {
        logCopied.value = false;
      }
    }

    function focusPassphrasePrompt() {
      document.querySelector('#app-encryption-gate-passphrase input')?.focus();
    }

    const attentionPrimary = computed(() => {
      const status = syncProgressStore.attention?.status;
      if (status === 'plan-upgrade-required')
        return paidFeaturesEnabled
          ? { label: 'Upgrade', onClick: () => paywall.open('sync') }
          : null;
      if (status === 'authorization-failed')
        return paidFeaturesEnabled
          ? { label: 'Sign in again', onClick: () => router.push('/settings/account') }
          : null;
      if (status === 'unlock-required')
        return { label: 'Unlock', onClick: focusPassphrasePrompt };
      if (status === 'decrypt-failed' || status === 'workspace-reset')
        return { label: 'Get support', onClick: copyLogPath };
      if (status === 'sync-failed') return { label: 'Retry sync', onClick: onSyncNow };
      if (status === 'folder-owned-by-other-account')
        return { label: 'Choose folder', onClick: chooseParentFolder };
      return null;
    });

    return {
      tr,
      translations,
      paidFeaturesEnabled,
      syncProgressStore,
      lastSyncLabel,
      onSyncNow,
      stopSync,
      hasSyncFolder,
      displayFolderPath,
      isAuthenticated,
      showDowngradeBanner,
      groups,
      allCloud,
      managedNames,
      chooseParentFolder,
      keepLocalOnly,
      renew,
      groupTitle,
      groupModeLabel,
      groupDescription,
      logCopied,
      copyLogPath,
      attentionPrimary,
    };
  },
};
</script>
