<template>
  <div>
    <settings-group id="settings-sync" :title="tr.syncTitle || 'Sync'">
      <!-- One question, two answers. The transport is a property of the
           workspace and lives with it, not in General among behaviour
           switches: this block was one of four screens that talked about
           where a note goes. -->
      <div v-if="cloudSync.isAuthenticated" class="px-4 py-3.5">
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
        <div class="mt-3 space-y-2">
          <div
            v-for="opt in cloudSync.options"
            :key="opt.value"
            class="flex items-center gap-3 rounded-xl border px-3 py-2.5 transition-colors"
            :class="[
              cloudSync.transport.transport.value === opt.value
                ? 'border-primary bg-primary/5'
                : 'border-neutral-200 dark:border-neutral-700 hover:border-neutral-300 dark:hover:border-neutral-600',
              isTransportDisabled(opt) ? 'opacity-60 cursor-not-allowed' : 'cursor-pointer',
            ]"
            @click="!isTransportDisabled(opt) && cloudSync.selectTransport(opt.value)"
          >
            <div
              class="shrink-0 w-8 h-8 rounded-lg flex items-center justify-center"
              :class="
                cloudSync.transport.transport.value === opt.value
                  ? 'bg-primary text-white'
                  : 'bg-neutral-100 dark:bg-neutral-900 text-neutral-500 dark:text-neutral-400'
              "
            >
              <v-remixicon :name="opt.icon" size="16" />
            </div>
            <div class="min-w-0 flex-1">
              <p class="text-sm font-medium text-neutral-800 dark:text-neutral-200">
                {{ opt.title }}
              </p>
              <p class="text-xs text-neutral-500 dark:text-neutral-400">
                {{ opt.description }}
              </p>
              <!-- A greyed-out row with no reason is the worst state in this
                   list: say what is missing and put the fix on the row. -->
              <p
                v-if="transportRequirement(opt)"
                class="mt-1 text-xs text-amber-600 dark:text-amber-400"
              >
                {{ transportRequirement(opt).text }}
                <template v-if="transportRequirement(opt).onClick">
                  —
                  <button
                    type="button"
                    class="font-medium text-primary hover:underline"
                    @click.stop="transportRequirement(opt).onClick()"
                  >{{ transportRequirement(opt).action }}</button>
                </template>
              </p>
            </div>
            <div
              v-if="cloudSync.transport.transport.value === opt.value"
              class="shrink-0 w-5 h-5 rounded-full bg-primary flex items-center justify-center"
            >
              <v-remixicon name="riCheckLine" size="12" class="text-white" />
            </div>
          </div>
        </div>
      </div>

      <!-- The folder transport has one setting of its own, and it only
           applies when that transport is the chosen one. -->
      <div
        v-if="cloudSync.transport.transport.value === SYNC_TRANSPORT.FOLDER"
        class="flex flex-col gap-3 px-4 py-3.5"
        :class="
          cloudSync.isAuthenticated
            ? 'border-t border-neutral-200 dark:border-neutral-700'
            : ''
        "
      >
        <div class="min-w-0">
          <p class="text-sm font-medium text-neutral-800 dark:text-neutral-200">
            {{ translations.settings.syncPath || 'Sync folder' }}
          </p>
          <p
            class="mt-0.5 text-xs leading-relaxed text-neutral-500 dark:text-neutral-400"
          >
            {{
              translations.settings.syncPathDescription ||
              'The folder where your notes and assets are stored on disk.'
            }}
          </p>
        </div>
        <div class="flex items-center gap-2 justify-between">
          <span
            class="max-w-32 sm:max-w-64 truncate rounded-lg bg-neutral-100 px-2 py-1 font-mono text-xs text-neutral-500 dark:bg-neutral-900 dark:text-neutral-400"
            >{{
              dataSettings.state.syncPath ||
              translations.settings.pathPlaceholder ||
              'Not set'
            }}</span
          >
          <div class="flex gap-2">
            <ui-button @click="dataSettings.chooseDefaultPath">{{
              translations.settings.selectPath || 'Browse'
            }}</ui-button>
            <ui-button v-if="dataSettings.state.syncPath" @click="dataSettings.clearPath"
              ><v-remixicon name="riDeleteBin6Line"
            /></ui-button>
          </div>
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
        v-if="dataSettings.state.syncPath || (cloudSync.isAuthenticated && cloudSync.isPaid)"
        class="border-t border-neutral-200 dark:border-neutral-700 flex items-center justify-between gap-3 px-4 py-3.5"
      >
        <p class="text-xs text-neutral-500 dark:text-neutral-400">
          {{ lastSyncLabel }}
        </p>
        <ui-button :disabled="syncProgressStore.isSyncing" @click="onSyncNow">
          <v-remixicon
            :name="syncProgressStore.isSyncing ? 'riLoader4Line' : 'riRefreshLine'"
            size="16"
            :class="syncProgressStore.isSyncing ? 'animate-spin' : ''"
          />
          <span>{{
            syncProgressStore.isSyncing
              ? translations.settings?.syncing || 'Syncing...'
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
import { useAccountStore } from '@/store/account';
import { useFolderStore } from '@/store/folder';
import { useNoteStore } from '@/store/note';
import { useTranslations } from '@/composable/useTranslations';
import { useDialog } from '@/lib/dialog';
import { useSyncProgressStore } from '@/store/sync-progress';
import { useSyncControl } from '@/composable/useSyncControl';
import { useSettingsData } from '@/composable/useSettingsData';
import {
  useSettingsCloudSync,
  transportRequirement as transportRequirementBase,
} from '@/utils/sync/settings-cloud-sync';
import { SYNC_TRANSPORT } from '@/lib/api/types';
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
    const dialog = useDialog();
    const accountStore = useAccountStore();
    const folderStore = useFolderStore();
    const noteStore = useNoteStore();
    const router = useRouter();
    const paywall = usePaywall();

    const tr = computed(() => translations.value?.workspaceSettings || {});
    const paidFeaturesEnabled = PAID_FEATURES_ENABLED;

    const dataSettings = useSettingsData({
      dialog,
      folderStore,
      noteStore,
      translations,
    });
    const syncProgressStore = useSyncProgressStore();
    const { lastSyncLabel, syncNow: onSyncNow } = useSyncControl();
    const cloudSync = useSettingsCloudSync();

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

    function isTransportDisabled(opt) {
      return (
        (opt.value !== SYNC_TRANSPORT.FOLDER && !cloudSync.isPaid) ||
        (opt.value !== SYNC_TRANSPORT.REMOTE && !dataSettings.state.syncPath) ||
        (opt.value === SYNC_TRANSPORT.FOLDER && cloudSync.isPaid)
      );
    }

    function transportRequirement(opt) {
      const unmet = transportRequirementBase(opt, {
        isPaid: cloudSync.isPaid,
        hasSyncPath: dataSettings.state.syncPath,
      });
      if (!unmet) return null;
      if (unmet.kind === 'included') return unmet;
      return {
        ...unmet,
        onClick:
          unmet.kind === 'plan'
            ? paidFeaturesEnabled
              ? () => paywall.open('sync')
              : null
            : dataSettings.chooseDefaultPath,
      };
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
        return { label: 'Choose folder', onClick: () => dataSettings.chooseDefaultPath() };
      return null;
    });

    return {
      tr,
      translations,
      SYNC_TRANSPORT,
      paidFeaturesEnabled,
      accountStore,
      dataSettings,
      syncProgressStore,
      lastSyncLabel,
      onSyncNow,
      cloudSync,
      logCopied,
      copyLogPath,
      isTransportDisabled,
      transportRequirement,
      attentionPrimary,
    };
  },
};
</script>
