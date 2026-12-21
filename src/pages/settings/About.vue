<template>
  <div class="general mb-14 w-full max-w-xl space-y-6">
    <!-- Identity -->
    <section
      class="flex flex-col items-center gap-4 rounded-3xl border border-neutral-200/80 bg-white px-5 pb-7 pt-8 text-center dark:border-neutral-800 dark:bg-neutral-900"
    >
      <div
        class="flex h-24 w-24 items-center justify-center rounded-2xl"
      >
        <img
          src="../../assets/images/logo-transparent.png"
          class="w-20 drop-shadow-sm"
          alt="Logo"
        />
      </div>
      <div class="space-y-1.5">
        <h1
          class="text-[1.5rem] font-bold leading-tight tracking-[-0.025em] text-neutral-900 dark:text-neutral-50"
        >
          {{ translations.about.title || '-' }}
        </h1>
        <p
          class="mx-auto max-w-sm text-sm leading-relaxed text-neutral-500 dark:text-neutral-400"
        >
          {{ translations.about.description || '-' }}
        </p>
      </div>
    </section>

    <!-- Version & update status -->
    <div
      class="flex items-center justify-between gap-4 rounded-2xl border border-neutral-200/80 bg-white px-4 py-4 dark:border-neutral-800 dark:bg-neutral-900"
    >
      <div class="min-w-0">
        <p
          class="text-[0.8125rem] font-semibold leading-5 tracking-[0.01em] text-neutral-500 dark:text-neutral-400"
        >
          {{ translations.about.versionLabel || '-' }}
        </p>
        <p
          class="text-lg font-semibold leading-6 tabular-nums text-neutral-900 dark:text-neutral-50"
        >
          {{ state.version }}
        </p>
        <p
          v-if="state.updateStatus"
          class="mt-0.5 text-[0.8125rem] leading-relaxed text-neutral-500 dark:text-neutral-400"
        >
          {{ state.updateStatus }}
        </p>
      </div>

      <!-- Update action (hidden when updates are externally managed) -->
      <ui-button
        v-if="!state.managed"
        class="flex h-10 w-10 shrink-0 items-center justify-center transition-all duration-300"
        :disabled="state.isProcessing"
        @click="handleUpdateAction"
      >
        <v-remixicon
          :name="getUpdateIcon()"
          :class="getIconClass()"
          class="text-lg"
        />
      </ui-button>
    </div>

    <settings-group>
      <settings-row
        v-if="!state.managed"
        control-id="about-auto-update"
        :label="translations.settings.autoUpdate || 'Automatic updates'"
      >
        <ui-switch
          id="about-auto-update"
          v-model="state.autoUpdateEnabled"
          @change="toggleAutoUpdate"
        />
      </settings-row>
      <settings-row
        :label="tr.showOnboardingAgain || 'Show onboarding again'"
        :description="
          tr.showOnboardingDescription ||
          'Reopen the first-run migration and setup screen without clearing your current notes.'
        "
      >
        <ui-button variant="secondary" @click="showOnboarding">
          {{ tr.showOnboarding || 'Show onboarding' }}
        </ui-button>
      </settings-row>
    </settings-group>

    <!-- External links -->
    <div
      class="grid grid-cols-3 gap-2 rounded-2xl border border-neutral-200/80 bg-white p-3 dark:border-neutral-800 dark:bg-neutral-900"
    >
      <a
        v-for="link in links"
        :key="link.name"
        :href="link.url"
        target="_blank"
        rel="noopener noreferrer"
        class="flex min-w-0 flex-col items-center justify-center gap-1.5 rounded-xl bg-white/70 px-2 py-3 text-xs font-medium text-neutral-600 transition-colors hover:bg-white hover:text-neutral-900 dark:bg-neutral-800/50 dark:text-neutral-300 dark:hover:bg-neutral-800 dark:hover:text-neutral-50"
      >
        <v-remixicon :name="link.icon" size="20" />
        <span class="max-w-full truncate">
          {{ translations.about[link.name] || '-' }}
        </span>
      </a>
    </div>
  </div>
</template>

<script>
const UPDATE_CHECK_DELAY_MS = 1000;
const UPDATE_DOWNLOAD_DELAY_MS = 1000;
const INITIAL_UPDATE_CHECK_DELAY_MS = 2000;

import { onMounted, shallowReactive, computed } from 'vue';
import { useRouter } from 'vue-router';
import SettingsGroup from '@/components/settings/SettingsGroup.vue';
import SettingsRow from '@/components/settings/SettingsRow.vue';
import { useTranslations } from '@/composable/useTranslations';
import { useSettingsStore } from '@/store/settings';
import { backend } from '@/lib/tauri-bridge';
import { getAppInfo } from '@/lib/native/app';
import {
  checkForUpdates as runUpdateCheck,
  downloadUpdate as runUpdateDownload,
  getAutoUpdateStatus,
  installUpdate,
  isUpdateManaged,
  toggleAutoUpdate as setAutoUpdateEnabled,
} from '@/lib/native/updates';

export default {
  components: { SettingsGroup, SettingsRow },
  setup() {
    const router = useRouter();
    const settings = useSettingsStore();
    const { translations } = useTranslations();
    const tr = computed(() => translations.value.about || {});
    function fmt(key, params) {
      const raw = tr.value[key] ?? key;
      if (!params) return raw;
      return Object.entries(params).reduce((s, [k, v]) => s.replace(`{${k}}`, String(v)), raw);
    }
    const links = [
      {
        name: 'website',
        url: 'https://www.beavernotes.com',
        icon: 'riGlobalLine',
      },
      {
        name: 'github',
        url: 'https://github.com/Daniele-rolli/Beaver-Notes',
        icon: 'riGithubFill',
      },
      {
        name: 'donate',
        url: 'https://www.buymeacoffee.com/beavernotes',
        icon: 'riCupLine',
      },
    ];

    const state = shallowReactive({
      version: '0.0.0',
      autoUpdateEnabled: true,
      isProcessing: false,
      updateStatus: null,
      updateProgress: null,
      updateStatusType: 'idle',
      managed: false,
    });

    const checkForUpdates = async () => {
      if (state.isProcessing) return;
      state.isProcessing = true;
      state.updateStatus = 'Checking...';
      state.updateStatusType = 'checking';

      try {
        await runUpdateCheck();
      } catch (e) {
        state.updateStatus = 'Error';
        state.updateStatusType = 'error';
      } finally {
        state.isProcessing = false;
      }
    };

    const downloadUpdate = async () => {
      if (state.isProcessing) return;
      state.isProcessing = true;
      state.updateStatus = 'Downloading...';
      state.updateStatusType = 'downloading';

      try {
        await runUpdateDownload();
      } catch (e) {
        state.updateStatus = 'Download error';
        state.updateStatusType = 'error';
      }
    };

    const installPendingUpdate = () => installUpdate().catch(console.error);

    const showOnboarding = async () => {
      await settings.set('onboardingCompleted', false);
      await router.push('/onboarding');
    };

    const handleUpdateAction = () => {
      const type = state.updateStatusType;
      if (['idle', 'not-available', 'error'].includes(type)) checkForUpdates();
      else if (type === 'available') downloadUpdate();
      else if (type === 'ready') installPendingUpdate();
    };

    const toggleAutoUpdate = async () => {
      try {
        await setAutoUpdateEnabled(state.autoUpdateEnabled);
        if (state.autoUpdateEnabled && state.updateStatusType === 'idle')
          setTimeout(checkForUpdates, UPDATE_CHECK_DELAY_MS);
      } catch {
        state.autoUpdateEnabled = !state.autoUpdateEnabled;
      }
    };

    const setupListeners = () => {
      const bridge = backend;
      if (!bridge) return;

      bridge.listenPayload('update-status-changed', (data) => {
        state.updateStatus = data.message;
        state.updateStatusType = data.type;
        state.isProcessing = ['checking', 'downloading'].includes(data.type);
        if (data.type !== 'downloading') state.updateProgress = null;
        if (data.type === 'available' && state.autoUpdateEnabled)
          setTimeout(downloadUpdate, UPDATE_DOWNLOAD_DELAY_MS);
        return 'received';
      });

      bridge.listenPayload('update-progress-changed', ({ percent }) => {
        state.updateProgress = percent;
        state.updateStatusType = 'downloading';
        state.updateStatus = `Downloading ${Math.round(percent)}%`;
        state.isProcessing = true;
        return 'received';
      });
    };

    const getUpdateIcon = () =>
      ({
        checking: 'riLoader4Line',
        available: 'riDownloadLine',
        downloading: 'riDownload2Line',
        ready: 'riRestartLine',
        'not-available': 'riCheckLine',
        error: 'riErrorWarningLine',
      }[state.updateStatusType] || 'riRefreshLine');

    const getIconClass = () =>
      state.updateStatusType === 'checking' ? 'animate-spin' : '';

    onMounted(async () => {
      setupListeners();
      const bridge = backend;
      if (bridge) {
        try {
          Object.assign(state, await getAppInfo());
          state.managed = await isUpdateManaged();
          if (!state.managed) {
            state.autoUpdateEnabled = await getAutoUpdateStatus();
          }
        } catch (e) {
          console.error('Bridge error:', e);
        }

        if (!state.managed && state.autoUpdateEnabled)
          setTimeout(checkForUpdates, INITIAL_UPDATE_CHECK_DELAY_MS);
      }
    });

    return {
      state,
      links,
      translations,
      tr,
      fmt,
      handleUpdateAction,
      toggleAutoUpdate,
      showOnboarding,
      getUpdateIcon,
      getIconClass,
    };
  },
};
</script>

<style scoped>
.animate-spin {
  animation: spin 1s linear infinite;
}

@keyframes spin {
  from {
    transform: rotate(0deg);
  }
  to {
    transform: rotate(360deg);
  }
}

button:disabled {
  opacity: 0.6;
  cursor: not-allowed;
}
</style>
