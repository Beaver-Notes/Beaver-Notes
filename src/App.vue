<template>
  <div
    v-show="showSafeAreaOverlay"
    class="safe-area-overlay safe-area-overlay--top"
  />
  <app-command-prompt />
  <teleport
    v-if="route.name !== 'Note' && isFoldableRail"
    defer
    to="#app-rail-status"
  >
    <recording-status />
  </teleport>
  <note-dock v-else-if="route.name !== 'Note'" mode="floating">
    <recording-status />
  </note-dock>
  <app-encryption-gate
    v-if="appEncryptionGate.show"
    @unlocked="handleEncryptionUnlocked"
  />

  <a
    href="#app-main"
    class="sr-only focus:not-sr-only focus:fixed focus:top-2 ltr:focus:left-2 rtl:focus:right-2 focus:z-[200] focus:bg-primary focus:text-white focus:px-4 focus:py-2 focus:rounded-lg focus:shadow-lg focus:outline-hidden"
    @click.prevent="skipToMain"
  >
    {{ translations.app?.skipToContent || 'Skip to content' }}
  </a>

  <div
    v-show="showMobileNavbar"
    class="fixed inset-x-0 z-40 flex justify-center px-4 no-print mobile:block hidden foldable:hidden"
    :style="mobileNavbarStyle"
  >
    <app-navbar v-if="!isFoldableRail" />
  </div>

  <div class="flex h-screen w-screen overflow-hidden">
    <app-sidebar
      v-if="onboardingCompleted"
      v-show="showSidebar"
      class="shrink-0"
      :class="!isFoldableSplit && 'mobile:hidden foldable:hidden'"
      :aria-label="translations.sidebar?.sidebar || 'Sidebar'"
    />
    <main
      id="app-main"
      ref="mainRef"
      v-if="retrieved"
      data-testid="app-main"
      class="flex-1 min-w-0 overflow-y-auto overflow-x-hidden mobile:pl-0 mobile:scroll-pb-[calc(var(--app-keyboard-inset-bottom)+4.5rem)] print:p-2"
      :style="mainStyle"
      tabindex="-1"
    >
      <div
        v-show="uiState.inReaderMode"
        class="fixed top-0 ltr:left-0 rtl:right-0 w-full h-full pointer-events-none z-50"
      ></div>

      <div
        v-show="updateBanner.show"
        class="fixed bottom-6 inset-x-0 z-[70] flex justify-center px-4 pointer-events-none"
        :style="bottomBannerStyle"
      >
        <ui-banner
          :content="updateBanner.content"
          :primary-text="updateBanner.primaryText"
          :secondary-text="updateBanner.secondaryText"
          :progress="updateBanner.progress"
          @button-1="handleUpdateInstall"
          @button-2="handleUpdateDismiss"
        />
      </div>

      <div
        v-show="appEncryptionMigrationBanner.show"
        class="fixed bottom-6 inset-x-0 z-[70] flex justify-center px-4 pointer-events-none"
        :class="updateBanner.show ? 'mb-16' : ''"
        :style="bottomBannerStyle"
      >
        <ui-banner
          icon="riLockLine"
          :content="appEncryptionMigrationBannerCopy.content"
          :primary-text="appEncryptionMigrationBannerCopy.primaryText"
          :secondary-text="appEncryptionMigrationBannerCopy.secondaryText"
          @button-1="openAppEncryptionMigrationSettings"
          @button-2="dismissAppEncryptionMigrationBanner"
        />
      <div
        v-show="accountKeyCopyBanner.show"
        class="fixed bottom-6 inset-x-0 z-[70] flex justify-center px-4 pointer-events-none"
        :class="updateBanner.show || appEncryptionMigrationBanner.show ? 'mb-16' : ''"
        :style="bottomBannerStyle"
      >
        <ui-banner
          icon="riShieldKeyholeLine"
          :content="accountKeyCopyBannerCopy.content"
          :primary-text="accountKeyCopyBannerCopy.primaryText"
          :secondary-text="accountKeyCopyBannerCopy.secondaryText"
          @button-1="publishAccountKeyCopy"
          @button-2="dismissAccountKeyCopyBanner"
        />
      </div>

      </div>

      <div
        v-show="legacyRecoveryBanner.show"
        class="fixed bottom-6 inset-x-0 z-[70] flex justify-center px-4 pointer-events-none"
        :class="
          updateBanner.show ||
          appEncryptionMigrationBanner.show ||
          accountKeyCopyBanner.show
            ? 'mb-16'
            : ''
        "
        :style="bottomBannerStyle"
      >
        <ui-banner
          icon="riHistoryLine"
          :content="legacyRecoveryCopy.content"
          :primary-text="legacyRecoveryCopy.primaryText"
          :secondary-text="legacyRecoveryCopy.secondaryText"
          @button-1="repairLegacyImport"
          @button-2="dismissLegacyRecoveryBanner"
        />
      </div>

      <div
        class="fixed bottom-6 z-[70] flex justify-center pointer-events-none"
        :style="undoBannerWrapperStyle"
      >
        <undo-banner :position-style="bottomBannerStyle" :fixed="false" />
      </div>

      <div class="route-stage">
        <router-view v-slot="{ Component, route: viewRoute }">
          <transition :name="animateRouteChange ? 'route-stage' : undefined">
            <component
              :is="Component"
              :key="getTopLevelRouteKey(viewRoute)"
              class="route-stage__page"
            />
          </transition>
        </router-view>
      </div>
    </main>
    <app-rail />
  </div>

  <ui-dialog />

  <!-- Paid plans are hidden this release; no purchase path in prod builds -->
  <paywall-dialog v-if="paidFeaturesEnabled" />

  <ui-toast-host />

  <import-folder-picker
    v-model="showImportDialog"
    :note-title="importNoteTitle"
    @confirm="handleImportConfirm"
    @cancel="handleImportCancel"
  />

  <share-preview-modal />

  <div
    id="a11y-live-region"
    aria-live="polite"
    aria-atomic="true"
    class="sr-only"
  ></div>
</template>

<script>
import { computed, ref, watch, onMounted, onBeforeUnmount } from 'vue';
import { useRoute } from 'vue-router';
import ImportFolderPicker from './components/home/ImportFolderPicker.vue';
import SharePreviewModal from '@/components/share/SharePreviewModal.vue';
import PaywallDialog from '@/components/billing/PaywallDialog.vue';
import { useIncomingShare } from '@/composable/useIncomingShare';
import { useShareExtensionSync } from '@/composable/useShareExtensionSync';
import { retryPendingExtractions } from '@/lib/share/retryExtraction';
import AppSidebar from './components/app/AppSidebar.vue';
import AppCommandPrompt from './components/app/AppCommandPrompt.vue';
import UndoBanner from './components/app/UndoBanner.vue';
import AppEncryptionGate from './components/app/AppEncryptionGate.vue';
import NoteDock from './components/note/dock/NoteDock.vue';
import RecordingStatus from './components/note/dock/RecordingStatus.vue';
import { useAppShell } from './composable/useAppShell';
import { getWsSync, isIOSNetworkUnlocked } from '@/lib/sync/ws-sync';
import { useAccountStore } from './store/account';
import { useCloudWorkspaces } from './composable/useCloudWorkspaces';
import { useDevicePasswordSetup } from './lib/device-password-setup';
import AppNavbar from './components/app/AppNavbar.vue';
import AppRail from './components/app/AppRail.vue';
import { foldState, isFoldableRailDevice } from '@/lib/foldable';
import { useSettingsStore } from '@/store/settings';
import { hasOnboardingProof, waitForSettingsBoot } from '@/lib/settings-boot';
import { useTranslations } from '@/composable/useTranslations';
import { backend } from '@/lib/tauri-bridge';
import { PAID_FEATURES_ENABLED } from '@/utils/paid-features';

export default {
  components: {
    AppSidebar,
    AppCommandPrompt,
    UndoBanner,
    AppNavbar,
    AppRail,
    ImportFolderPicker,
    AppEncryptionGate,
    NoteDock,
    RecordingStatus,
    SharePreviewModal,
    PaywallDialog,
  },
  setup() {
    useIncomingShare();
    useShareExtensionSync();
    const { translations } = useTranslations();
    const paidFeaturesEnabled = PAID_FEATURES_ENABLED;
    const settings = useSettingsStore();
    const onboardingCompleted = ref(
      settings.ready && settings.values.onboardingCompleted,
    );
    const shell = useAppShell(onboardingCompleted.value);
    const mainRef = ref(null);

    // The settings store is reactive and single-source; the sidebar/init gate
    // flips only when the loaded values prove onboarding completed.
    watch(
      () => settings.ready && settings.values.onboardingCompleted,
      (done) => {
        if (done) onboardingCompleted.value = true;
      },
      { immediate: true },
    );

    // The sidebar gate must also accept a configured vault or existing
    // workspace data as proof once the shell is ready.
    watch(
      shell.retrieved,
      async (retrieved) => {
        if (!retrieved || onboardingCompleted.value) return;
        try {
          onboardingCompleted.value = await hasOnboardingProof();
        } catch (err) {
          console.warn('[app] onboarding recheck failed:', err);
        }
      },
      { immediate: true },
    );
    const accountStore = useAccountStore();
    const cloudWorkspaces = useCloudWorkspaces();
    const { maybePrompt: maybePromptDevicePassword } = useDevicePasswordSetup();
    const route = useRoute();
    const isFoldableRail = computed(() => isFoldableRailDevice());
    // Unfolded (flat-open) Duo: navigation lives in the left pane like a split view.
    const isFoldableSplit = computed(
      () => isFoldableRail.value && !foldState.folded,
    );

    watch(
      () => accountStore.isAuthenticated,
      async (authenticated) => {
        if (authenticated) {
          // iOS: defer network until explicit user action to avoid launch prompt.
          if (backend.isIOSRuntime() && !isIOSNetworkUnlocked()) return;
          await cloudWorkspaces.fetchWorkspaces({ reuseRecentMs: 10000 });
          // Auth is restored asynchronously by `shell.initializeWorkspace()`
          // (loadSessionToken), so `onMounted` runs `start()` before the token
          // exists and it bails. Start here too, or a restored session never
          // gets realtime or presence until the user signs out and back in.
          getWsSync().start();
        }
      },
      { immediate: true },
    );

    // When onboarding completes and we leave the Onboarding route, flip the
    // reactive flag. This triggers the watcher below which starts init + ws-sync.
    watch(
      () => route.name,
      async (name) => {
        if (name !== 'Onboarding' && !onboardingCompleted.value) {
          try {
            await waitForSettingsBoot(settings);
            if (settings.values.onboardingCompleted) {
              onboardingCompleted.value = true;
              return;
            }
            // Onboarding may have persisted the flag outside this store
            // instance; reload reads the active workspace's rows again.
            await settings.reload();
            if (
              settings.values.onboardingCompleted ||
              (await hasOnboardingProof())
            ) {
              onboardingCompleted.value = true;
            }
          } catch (err) {
            console.warn('[app] onboarding route recheck failed:', err);
          }
        }
      },
    );

    // When onboardingCompleted flips true (first-time user finishing onboarding),
    // run the shell init in the background and start ws-sync.
    watch(onboardingCompleted, async (val) => {
      if (val) {
        try {
          await shell.initializeWorkspace();
        } catch (err) {
          console.error('[app] workspace init after onboarding failed:', err);
        }
        const wsSync = getWsSync();
        // Completing onboarding is a user action; on iOS this unlocks network.
        wsSync.start({ userInitiated: true });
        if (backend.isIOSRuntime()) {
          void cloudWorkspaces.fetchWorkspaces().catch(() => {});
          setTimeout(() => void retryPendingExtractions(), 3000);
        }
      }
    });

    function skipToMain() {
      document.getElementById('app-main')?.focus();
    }

    function preventDropNavigation(e) {
      // Let native file inputs keep their default drop-to-fill behavior.
      if (e.target?.closest?.('input[type="file"]')) return;
      e.preventDefault();
    }

    onMounted(() => {
      if (onboardingCompleted.value) {
        if (!backend.isIOSRuntime() || isIOSNetworkUnlocked()) {
          getWsSync().start();
        }
      }
      maybePromptDevicePassword();
      // Delayed so initial hydration/sync wins the race; failures stay flagged for next launch.
      // Skip on iOS before network unlock to avoid launch permission prompt.
      if (!backend.isIOSRuntime() || isIOSNetworkUnlocked()) {
        setTimeout(() => void retryPendingExtractions(), 3000);
      }
      // Safety net: drops outside the editor's own handler (title, toolbar,
      // sidebar, home) must never navigate the webview like a browser would.
      // Editor insertion still works — ProseMirror handles the event first.
      window.addEventListener('dragover', preventDropNavigation);
      window.addEventListener('drop', preventDropNavigation);
    });

    onBeforeUnmount(() => {
      if (onboardingCompleted.value) {
        const wsSync = getWsSync();
        wsSync.stop();
      }
    });

    return {
      ...shell,
      route,
      isFoldableRail,
      isFoldableSplit,
      paidFeaturesEnabled,
      mainRef,
      skipToMain,
      onboardingCompleted,
      translations,
    };
  },
};
</script>
