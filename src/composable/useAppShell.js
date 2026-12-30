import {
  nextTick,
  onMounted,
  onUnmounted,
  reactive,
  ref,
  computed,
  watch,
} from 'vue';
import { useRoute, useRouter } from 'vue-router';

const AUTO_UPDATE_CHECK_DELAY_MS = 1000;
import { useTheme } from './theme';
import { useStorage } from '@/lib/storage';
import {
  getSetting,
  getSettingSync,
  hasCompletedOnboarding,
  hydrateSettingsStore,
  setSetting,
} from '@/lib/settings';
import { useUiState } from '@/composable/useUiState';
import { foldState } from '@/lib/foldable';
import { useTranslations } from '@/composable/useTranslations';
import Mousetrap from '@/lib/mousetrap';
import emitter from 'tiny-emitter/instance';
import { useAppStore } from '@/store/app';
import { useI18nStore } from '@/store/i18n';
import { useAccountStore } from '@/store/account';
import { repairAccountKeyParams } from '@/lib/sync/repair-account-key-params.js';
import { useStore } from '@/store';

import { importBEA } from '@/utils/share/BEA';
import { useDialog } from '@/lib/dialog';
import { errorMessage } from '@/lib/tauri/errors';
import { logger } from '@/utils/logger';
import { backend, onFileOpened } from '@/lib/tauri-bridge';
import { writeFile } from '@/lib/native/fs';
import {
  appReady,
  getAppDirectory,
  getMigrationStatus,
  initNotificationClicks,
  readLegacyData,
  setMenuVisibility,
  setZoomLevel,
} from '@/lib/native/app';
import {
  checkForUpdates,
  getAutoUpdateStatus,
  installUpdate,
  isUpdateManaged,
} from '@/lib/native/updates';
import {
  getStoredZoomLevel,
  setStoredZoomLevel,
  wasZoomAppliedAtBoot,
} from '@/utils/ui/zoom';
import {
  encryptionNeedsGate,
  isKeyLoaded,
} from '@/utils/crypto/encryption.js';
import { useSoundActions } from './useSoundActions';
import { useAppEncryptionGate } from './useAppEncryptionGate';
import {
  loadWorkspaceDoc,
  observeWorkspace,
  writeStoresFromWorkspace,
  backfillNotePreviews,
  repairStrandedNotes,
  repairLegacyTimestamps,
  repairImportedTimestamps,
  repairUndatedTimestamps,
  hasImplausibleNoteTimestamps,
} from '@/lib/yjs/workspace-doc';
import { initAppSync } from '@/utils/sync/app-sync.js';
import { kickRustSync, kickRustDirty } from '@/utils/sync/rust-shim.js';

import { buildMenuContext, pushMenuContext } from '@/utils/ui/menuContext';
import { useSidebar } from '@/composable/useSidebar';
import { isAndroidRuntime } from '@/lib/tauri/runtime';
import { armBackButtonRestoreGuard } from '@/lib/tauri/close-handlers';

// Re-exported here so it stays unit-testable via this module
// (see src/composable/__tests__/menu-context.spec.js).
export { buildMenuContext };

const ONBOARDING_ROUTE_NAME = 'Onboarding';
// The landing route the startup restore may take over. A late init (auth
// workspace handover, profile fetch) used to push the last note over whatever
// page the user had already opened — `#/settings/account` included (C-42).
const HOME_ROUTE_NAME = 'Home';
const SETTINGS_ROUTE_PREFIX = '/settings';

function logStartupTiming() {
  const entries = performance
    .getEntriesByType('mark')
    .filter((entry) => entry.name.startsWith('init:'));
  if (entries.length < 2) return;

  const measures = [];
  for (let i = 1; i < entries.length; i++) {
    const name = `${entries[i - 1].name}->${entries[i].name}`;
    const duration = Math.round(entries[i].startTime - entries[i - 1].startTime);
    measures.push({ name, duration });
    try {
      performance.measure(name, entries[i - 1].name, entries[i].name);
    } catch {
      // Ignore duplicate/invalid marks.
    }
  }

  const total = Math.round(
    entries[entries.length - 1].startTime - entries[0].startTime,
  );
  const summary = { total, measures, at: Date.now() };
  try {
    window.__beaverStartupPerf = summary;
    localStorage.setItem('beaver:startup-perf', JSON.stringify(summary));
  } catch {
    // Ignore storage failures; perf is diagnostic only.
  }
  if (import.meta.env.DEV) {
    // eslint-disable-next-line no-console -- dev-only startup instrumentation
    console.info('[perf] Startup timeline:', summary);
  }
}

// Accent classes the document may carry; `dark` is the dark-mode class and
// `light`/`dark` were once accent names, so they are never applied here.
const ACCENT_COLOR_CLASSES = [
  'red',
  'amber',
  'green',
  'blue',
  'purple',
  'pink',
  'neutral',
];

function applyDocumentSettings() {
  document.documentElement.style.setProperty(
    '--selected-font',
    getSettingSync('selectedFont'),
  );
  document.documentElement.style.setProperty(
    '--selected-font-code',
    getSettingSync('selectedCodeFont'),
  );
  document.documentElement.style.setProperty(
    '--selected-dark-text',
    getSettingSync('selectedDarkText'),
  );
  for (const cls of ACCENT_COLOR_CLASSES) {
    document.documentElement.classList.remove(cls);
  }
  const accent = getSettingSync('colorScheme');
  document.documentElement.classList.add(
    ACCENT_COLOR_CLASSES.includes(accent) ? accent : 'amber',
  );
}

// Everything the shell reads synchronously happens before the settings
// namespace resolves, so those reads can only see the defaults (or a
// pre-namespace leftover) and the user's choice looks lost on every restart.
// Hydration is authoritative, so re-apply it to the state that already
// captured the early values.
function applyHydratedSettings(appStore, theme, hydrated) {
  for (const key of Object.keys(appStore.setting)) {
    if (key in hydrated) appStore.setting[key] = hydrated[key];
  }
  applyDocumentSettings();
  theme.loadTheme();
  // The language has the same boot-read problem as the theme and the zoom: the
  // i18n store is created before the settings namespace resolves, so it starts
  // from the mirror's default. Apply the hydrated value (never write it).
  if (hydrated.selectedLanguage) {
    void useI18nStore()
      .applyLanguage(hydrated.selectedLanguage)
      .catch((err) =>
        logger.warn('[i18n] re-apply failed:', err?.message || err),
      );
  }
}

// App.vue mounts one shell; it owns the live workspace init (the encryption
// gate's callback and the listener disposer). An account switch re-runs that
// same closure rather than building a second shell.
let liveWorkspaceInit = null;

export function runWorkspaceInit() {
  return liveWorkspaceInit ? liveWorkspaceInit() : undefined;
}

// A tier change happens on another device or through the billing webhook;
// nothing pushes it to a running app, and the plan is otherwise read once at
// boot. Refetch on return-to-window so an upgrade or downgrade lands without a
// reload. `accountPlan` in the switcher reads the stored account record, so
// both that record and the live limits have to be updated.
// Throttled: focus fires often, and this is two authenticated GETs. Lives at
// module scope (and is exported) so the org heal stays unit-testable without
// mounting the whole shell.
let lastPlanRefresh = 0;
export function refreshPlanQuietly() {
  const now = Date.now();
  if (now - lastPlanRefresh < 60000) return;
  const store = useAccountStore();
  if (!store.isAuthenticated || !store.activeAccountId) return;
  lastPlanRefresh = now;
  const previousPlan = store.plan;
  return (async () => {
    try {
      const [{ getAccount }, { getPlans }] = await Promise.all([
        import('@/lib/api/account'),
        import('@/lib/api/plans'),
      ]);
      const [data, plans] = await Promise.all([
        getAccount({ baseUrl: store.serverUrl }),
        getPlans({ baseUrl: store.serverUrl }),
      ]);
      const patch = { id: store.activeAccountId };
      if (plans) {
        store.setPlanLimits(plans);
        patch.planLimits = plans;
      }
      if (data?.subscription) {
        store.setSubscription(data.subscription);
        patch.subscription = data.subscription;
      }
      // The plan getters read the org record, which was only written at
      // sign-in; without this a mid-session plan or org change stays
      // invisible until the next login.
      patch.organizations = data?.organizations || [];
      // A member added to their first org mid-session has no stored selection;
      // pick the only org so the plan getters see it. Never override an
      // existing choice, and never guess with 0 or 2+ orgs.
      if (!store.activeOrgId && data?.organizations?.length === 1) {
        store.activeOrgId = data.organizations[0].id;
        // persistActiveAccount re-derives activeOrgId from the stored record,
        // so the selection has to ride in the patch.
        patch.activeOrgId = store.activeOrgId;
      }
      await store.persistActiveAccount(patch);
      // A free account that upgrades mid-session has a new workspace awaiting
      // it (server ensurePaidProvisioning), with no key envelope on this device
      // yet. Nothing pushes that to a running app, so re-fetch workspaces when
      // the tier changes to run key recovery and re-arm the realtime rooms.
      if (store.plan !== previousPlan) {
        const { useCloudWorkspaces } = await import('@/composable/useCloudWorkspaces');
        await useCloudWorkspaces().fetchWorkspaces();
      }
    } catch {
      /* non-critical: the next focus retries. */
    }
  })();
}

export function useAppShell(onboardingCompleted = true) {
  const { translations } = useTranslations();
  const theme = useTheme();
  const store = useStore();
  const route = useRoute();
  const router = useRouter();
  const settingsStorage = useStorage('settings');

  const appStore = useAppStore();

  useSoundActions();

  const uiState = useUiState();
  const retrieved = ref(false);
  const animateRouteChange = ref(true);
  const showImportDialog = ref(false);
  const importFilePath = ref('');
  const importNoteTitle = ref('');
  const importFileType = ref(''); // 'bea' | 'md' | 'mdx' | 'txt' | 'html'
  const importFileContent = ref('');
  const state = reactive({
    zoomLevel: getStoredZoomLevel().toFixed(1),
  });
  const keyboardVisible = ref(false);
  const pluginKeyboardVisible = ref(false);
  const isMobileRuntime = computed(() => backend.isMobileRuntime());
  const isPhoneRuntime = computed(() => backend.isPhoneRuntime());
  const isTabletRuntime = computed(() => backend.isTabletRuntime?.() ?? false);
  // Hardware, not size: a folded Duo must keep the same chrome as an open one.
  const isFoldableDevice = computed(() => foldState.isFoldable);
  const showSidebar = computed(
    () => !uiState.inReaderMode && route.name !== ONBOARDING_ROUTE_NAME,
  );
  const showMobileNavbar = computed(
    () =>
      route.name !== ONBOARDING_ROUTE_NAME &&
      route.name !== 'Note' &&
      !isFoldableDevice.value &&
      !isTabletRuntime.value &&
      (!isPhoneRuntime.value || !keyboardVisible.value),
  );
  const useMobileBottomDockSpacing = computed(
    () => isPhoneRuntime.value && showMobileNavbar.value,
  );
  const mainStyle = computed(() => {
    if (!isMobileRuntime.value || route.name === ONBOARDING_ROUTE_NAME)
      return undefined;
    return {
      paddingTop: 'var(--app-safe-area-top)',
      // The rail owns that edge when there is one; it already includes the inset.
      paddingRight: isFoldableDevice.value
        ? 'var(--app-rail-width)'
        : 'var(--app-safe-area-right)',
      paddingBottom: useMobileBottomDockSpacing.value
        ? 'var(--app-mobile-content-offset)'
        : 'var(--app-safe-area-bottom)',
      paddingLeft: 'var(--app-safe-area-left)',
    };
  });
  const bottomBannerStyle = computed(() => {
    if (!isMobileRuntime.value) return undefined;
    return {
      bottom: useMobileBottomDockSpacing.value
        ? 'var(--app-mobile-floating-offset)'
        : 'var(--app-safe-area-bottom)',
      ...(isFoldableDevice.value ? { right: 'var(--app-rail-width)' } : {}),
    };
  });
  const { expanded: sidebarExpanded } = useSidebar();
  const undoBannerWrapperStyle = computed(() => {
    if (isMobileRuntime.value) {
      return {
        ...bottomBannerStyle.value,
        left: '0',
        right: isFoldableDevice.value ? 'var(--app-rail-width)' : '0',
      };
    }
    if (!showSidebar.value) return undefined;
    return {
      left: sidebarExpanded.value ? '16rem' : '4rem',
      right: '0',
    };
  });
  const mobileNavbarStyle = computed(() => {
    if (!isMobileRuntime.value || !showMobileNavbar.value) return undefined;
    return {
      bottom: 'var(--app-safe-area-bottom)',
    };
  });
  const showSafeAreaOverlay = computed(() => {
    if (!isMobileRuntime.value) return false;
    if (route.name === ONBOARDING_ROUTE_NAME) return false;
    if (uiState.overlayCount > 0) return false;
    return true;
  });

  // Keep the native menu in sync with the current screen. Desktop only;
  // debounced so rapid navigation coalesces into one rebuild.
  watch(
    () => [route.name, uiState.inReaderMode],
    () => {
      if (!backend.isDesktopRuntime()) return;
      pushMenuContext(
        buildMenuContext({
          routeName: route.name,
          inReaderMode: uiState.inReaderMode,
        }),
      );
    },
    { immediate: true },
  );

  let maxVisualViewportHeight = 0;
  let pendingBlurTimeout = null;
  let removeMobileKeyboardListeners = () => {};

  const isEditableElement = (element) => {
    if (!element || typeof element !== 'object') return false;
    const tagName = element.tagName?.toLowerCase?.() || '';
    if (tagName === 'input' || tagName === 'textarea' || tagName === 'select') {
      return true;
    }
    return Boolean(element.isContentEditable);
  };

  const syncKeyboardVisibility = () => {
    if (
      typeof window === 'undefined' ||
      !isMobileRuntime.value ||
      !window.visualViewport
    ) {
      return;
    }
    const viewportHeight = window.visualViewport.height;
    if (viewportHeight > maxVisualViewportHeight) {
      maxVisualViewportHeight = viewportHeight;
    }
    const activeElement = document.activeElement;
    const hasEditableFocus = isEditableElement(activeElement);
    const keyboardDelta = maxVisualViewportHeight - viewportHeight;
    keyboardVisible.value =
      hasEditableFocus && (keyboardDelta > 120 || pluginKeyboardVisible.value);
  };

  watch(
    showMobileNavbar,
    (visible) => {
      if (typeof document === 'undefined' || !isPhoneRuntime.value) return;
      document.documentElement.style.setProperty(
        '--app-mobile-dock-height-active',
        visible ? 'var(--app-mobile-dock-height)' : '0px',
      );
    },
    { immediate: true },
  );

  watch(
    keyboardVisible,
    (visible) => {
      if (typeof document === 'undefined' || !isMobileRuntime.value) return;
      document.documentElement.style.setProperty(
        '--app-keyboard-inset-bottom',
        visible ? '8px' : 'var(--app-safe-area-bottom)',
      );
      document.documentElement.style.setProperty(
        '--app-note-page-padding',
        `calc(56px + var(--app-keyboard-inset-bottom) + 0.75rem)`,
      );
    },
    { immediate: true },
  );

  // ponytail: 1.5s ceiling, real safe-area plugin can hang on cold iOS launch, never block first paint
  const withTimeout = (p, ms, label) =>
    Promise.race([
      p,
      new Promise((_, rej) =>
        setTimeout(() => rej(new Error(`${label} timeout after ${ms}ms`)), ms),
      ),
    ]);

  const initializeSafeAreaInsets = async () => {
    if (!isMobileRuntime.value) return;
    try {
      const { getTopInset, getBottomInset } = await withTimeout(
        import('@saurl/tauri-plugin-safe-area-insets-css-api'),
        1500,
        'safe-area import',
      );
      const [topInset, bottomInset] = await withTimeout(
        Promise.all([getTopInset(), getBottomInset()]),
        1500,
        'safe-area insets',
      );
      const bottomInsetValue = `${bottomInset?.inset ?? 0}px`;
      const rootStyle = document.documentElement.style;
      rootStyle.setProperty(
        '--safe-area-inset-top',
        `${topInset?.inset ?? 0}px`,
      );
      rootStyle.setProperty('--safe-area-inset-bottom', bottomInsetValue);
      rootStyle.setProperty('--app-keyboard-inset-bottom', bottomInsetValue);
      rootStyle.setProperty('--app-toolbar-bottom', bottomInsetValue);
    } catch (error) {
      console.warn('Safe area inset CSS plugin failed to initialize:', error);
    }
  };

  // ponytail: asymmetric insets change on fold; plugin has top/bottom only, left/right ride the env() fallback in CSS
  let safeAreaTimer = 0;
  const handleSafeAreaResize = () => {
    if (!isMobileRuntime.value) return;
    window.clearTimeout(safeAreaTimer);
    safeAreaTimer = window.setTimeout(() => {
      initializeSafeAreaInsets();
    }, 150);
  };
  window.addEventListener('resize', handleSafeAreaResize);

  const initializeMobileKeyboardTracking = (unlistenFns) => {
    if (!isMobileRuntime.value) return;
    unlistenFns.push(
      backend.listen('keyboard_shown', () => {
        pluginKeyboardVisible.value = true;
        keyboardVisible.value = true;
      }),
      backend.listen('keyboard_hidden', () => {
        pluginKeyboardVisible.value = false;
        keyboardVisible.value = false;
      }),
    );
    maxVisualViewportHeight =
      window.visualViewport?.height ?? window.innerHeight ?? 0;
    const handleFocusIn = () => {
      if (pendingBlurTimeout) {
        clearTimeout(pendingBlurTimeout);
        pendingBlurTimeout = null;
      }
      requestAnimationFrame(syncKeyboardVisibility);
    };
    const handleFocusOut = () => {
      pendingBlurTimeout = window.setTimeout(() => {
        syncKeyboardVisibility();
        pendingBlurTimeout = null;
      }, 180);
    };
    const handleViewportChange = () => {
      requestAnimationFrame(syncKeyboardVisibility);
    };
    document.addEventListener('focusin', handleFocusIn);
    document.addEventListener('focusout', handleFocusOut);
    window.visualViewport?.addEventListener('resize', handleViewportChange);
    window.visualViewport?.addEventListener('scroll', handleViewportChange);
    removeMobileKeyboardListeners = () => {
      document.removeEventListener('focusin', handleFocusIn);
      document.removeEventListener('focusout', handleFocusOut);
      window.visualViewport?.removeEventListener(
        'resize',
        handleViewportChange,
      );
      window.visualViewport?.removeEventListener(
        'scroll',
        handleViewportChange,
      );
      if (pendingBlurTimeout) {
        clearTimeout(pendingBlurTimeout);
        pendingBlurTimeout = null;
      }
    };
    syncKeyboardVisibility();
  };

  onUnmounted(() => {
    window.removeEventListener('resize', handleSafeAreaResize);
    window.clearTimeout(safeAreaTimer);
    removeMobileKeyboardListeners();
  });

  const updateBanner = reactive({
    show: false,
    content: '',
    primaryText: '',
    secondaryText: '',
    version: '',
    // 0–100 while the update downloads; null once it is ready to install.
    progress: null,
  });
  const appEncryptionMigrationBanner = reactive({
    show: false,
    dismissed: false,
    status: null,
    error: null,
  });

  const appEncryptionMigrationBannerCopy = computed(() => ({
    content:
      appEncryptionMigrationBanner.status === 'in_progress'
        ? translations.value.app?.encryptionMigrationInProgress ||
          'App encryption migration is in progress. Please wait for it to complete.'
        : translations.value.app?.encryptionMigrationFailed ||
          'App encryption migration did not complete. Please re-enable app encryption from Settings.',
    primaryText: translations.value.app?.openSettings || 'Open Settings',
    secondaryText: translations.value.app?.dismiss || 'Dismiss',
  }));

  // A key change whose account-scope publish failed leaves the account copy
  // on the old key: this device opens, but any device that joins from the
  // account gets the old key. Never republish silently — the device that made
  // the change is the only safe source, and the user confirms.
  const accountKeyCopyBanner = reactive({ show: false });
  const accountKeyCopyBannerCopy = computed(() => ({
    content:
      translations.value.app?.vaultKeyCopyStale ||
      "This account's vault-key copy is out of date. Your other devices may still get the old key.",
    primaryText:
      translations.value.app?.publishKeyCopy || 'Publish from this device',
    secondaryText: translations.value.app?.dismiss || 'Dismiss',
  }));
  const dismissAccountKeyCopyBanner = () => {
    accountKeyCopyBanner.show = false;
  };
  const onVaultKeyCopyStale = () => {
    accountKeyCopyBanner.show = true;
  };
  emitter.on('vault-key-copy-stale', onVaultKeyCopyStale);
  const publishAccountKeyCopy = async () => {
    const [{ useDialog }, { publishCloudKeyParams }, { promptPublishAccountKeyCopy }] =
      await Promise.all([
        import('@/lib/dialog'),
        import('@/utils/sync/vault-key-params.js'),
        import('@/lib/sync/account-key-copy-prompt.js'),
      ]);
    promptPublishAccountKeyCopy({
      copy: accountKeyCopyBannerCopy.value,
      translations: translations.value,
      dialog: useDialog(),
      publish: () => publishCloudKeyParams({ force: true }),
      onSettled: () => {
        accountKeyCopyBanner.show = false;
      },
    });
  };

  const handleUpdateInstall = (installUpdate) => {
    installUpdate();
    updateBanner.show = false;
  };

  const handleUpdateDismiss = () => {
    updateBanner.show = false;
  };

  const dismissAppEncryptionMigrationBanner = () => {
    appEncryptionMigrationBanner.dismissed = true;
    appEncryptionMigrationBanner.show = false;
  };

  const openAppEncryptionMigrationSettings = () => {
    appEncryptionMigrationBanner.show = false;
    router.push(SETTINGS_ROUTE_PREFIX);
  };

  const checkAppEncryptionMigration = (migrationStatus) => {
    if (!migrationStatus) return;
    const { status, error } = migrationStatus;
    if (status === 'in_progress' || status === 'error') {
      appEncryptionMigrationBanner.status = status;
      appEncryptionMigrationBanner.error = error || null;
      if (!appEncryptionMigrationBanner.dismissed) {
        appEncryptionMigrationBanner.show = true;
      }
    }
  };

  let removeRouteGuard = null;
  let removeBeforeRouteGuard = null;
  const unlistenFns = [];

  applyDocumentSettings();

  const getTopLevelRouteKey = (viewRoute) =>
    viewRoute?.fullPath || viewRoute?.path || route.fullPath;

  // Await the write: state.zoomLevel must only ever hold the formatted string
  // setStoredZoomLevel resolves to (a stored Promise parses to NaN on the next
  // zoom step and would persist "NaN"). Rejections surface at the non-Vue
  // call sites below, which attach their own catch.
  const setZoom = async (newZoomLevel) => {
    state.zoomLevel = await setStoredZoomLevel(newZoomLevel);
  };

  const updateZoomBy = (delta) => {
    const currentZoomLevel = parseFloat(state.zoomLevel);
    const nextZoomLevel = Math.min(Math.max(currentZoomLevel + delta, 0.5), 3);
    return setZoom(nextZoomLevel);
  };

  const hasExistingWorkspaceData = async () => {
    const isLocked = (e) => {
      const msg = String(e?.message || e || '');
      return (
        msg.includes('EncryptionLocked') ||
        msg.includes('App encryption is locked')
      );
    };
    // Yjs workspace doc is the source for notes/folders (KV `notes`/`folders`
    // are legacy, never written post-migration); KV is only a fallback for
    // not-yet-migrated users.
    try {
      // `yjs:getSnapshot` answers base64(gzip(yjs bytes)) — a string, with no
      // `.data`. Reading `snap.data.length` off it was always undefined, so a
      // vault holding Yjs data but no legacy KV read as "no data" and a user
      // whose `onboardingCompleted` was lost would be sent to onboarding over
      // an existing vault (C-49). Go through the inflating helper and test the
      // decoded byte length.
      const { getSnapshot } = await import('@/lib/native/yjs.js');
      const snap = await withTimeout(
        getSnapshot('meta'),
        2000,
        'yjs:getSnapshot',
      );
      if (snap?.length) return true;
    } catch (e) {
      if (isLocked(e)) return true;
    }
    try {
      const { useStorage: _useStorage } = await import('@/lib/storage');
      const legacy = _useStorage('data');
      const [notesData, foldersData] = await withTimeout(
        Promise.all([legacy.get('notes', {}), legacy.get('folders', {})]),
        2000,
        'legacy storage',
      );
      return (
        Object.keys(notesData || {}).length > 0 ||
        Object.keys(foldersData || {}).length > 0
      );
    } catch (e) {
      if (isLocked(e)) return true;
      return false;
    }
  };

  const initializeWorkspace = async () => {
    performance.mark('init:start');
    uiState.workspaceReady = false;

    retrieved.value = true;

    // Credentials became per-account slots; a pre-existing single-account install
    // is adopted into the account index before anything reads a credential, and
    // the store then hydrates from that index. Bounded, so a stalled keystore
    // cannot hold the workspace init open.
    try {
      const { migrateSingleAccountToIndex } = await import('@/lib/accounts-migrate');
      await Promise.race([
        (async () => {
          await migrateSingleAccountToIndex();
          await useAccountStore().hydrateAccounts();
        })(),
        new Promise((resolve) => setTimeout(resolve, 5000)),
      ]);
    } catch (err) {
      console.warn('[app] account migration failed:', err);
    }

    const hydratedSettings = await hydrateSettingsStore();
    applyHydratedSettings(appStore, theme, hydratedSettings);
    void setSetting(
      'spellcheckEnabled',
      getSettingSync('spellcheckEnabled'),
    ).catch((err) =>
      logger.warn('[app] settings write failed:', err?.message || err),
    );
    performance.mark('init:settings');

    // A corrupt settings store or a lost marker must not open the wizard over
    // an existing vault (C-65, C-49): `hasCompletedOnboarding` also accepts a
    // configured vault as proof that setup already ran.
    const [hasData, onboardingCompleted] = await Promise.all([
      hasExistingWorkspaceData(),
      hasCompletedOnboarding(),
    ]);

    if (!hasData && !onboardingCompleted) {
      // Start the sync scheduler before onboarding so post-onboarding sync
      // has a live scheduler; with no sync target the cycles are no-ops.
      void initAppSync().catch((err) =>
        logger.warn('[sync] init failed:', err?.message || err),
      );
      uiState.workspaceReady = true;
      performance.mark('init:done');
      logStartupTiming();
      if (route.name !== ONBOARDING_ROUTE_NAME) {
        await router.replace('/onboarding');
      }
      return;
    }

    // Derive/restore the encryption key BEFORE reading note data: blobs are
    // encrypted at rest, and handing ciphertext to the Yjs decoder makes it
    // abort on invalid UTF-8.
    await restoreEncryptionKeys();
    performance.mark('init:encryption');

    // The vault key is user-set during onboarding; startup never
    // auto-creates encryption. The yjs layer fails closed if it is missing.
    // A vault whose setup file is missing belongs here too: opening the
    // workspace would show it empty while the encrypted notes stay on disk.
    if ((await encryptionNeedsGate()) && !isKeyLoaded()) {
      // Key configured but unrestorable: defer to gate, remainder runs on unlock.
      retrieved.value = true;
      return;
    }

    await finishWorkspaceInit();
  };

  // A switch re-runs the init in this same window, so the listeners are removed
  // before they are added again. Both the unmount handler and the switch dispose
  // through here.
  const disposeWorkspaceInitListeners = () => {
    document.removeEventListener('visibilitychange', handleVisibilityChange);
    window.removeEventListener('focus', refreshSharedNotesQuietly);
    window.removeEventListener('focus', refreshPlanQuietly);
  };

  // A settings store the backend cannot open rejects every read (AP-10/C-65), and
  // the one-time flags these blocks gate on live in it. A failure here must never
  // throw: everything below — the workspace projection that fills the note list —
  // would be skipped, and the user would see an empty library over intact data
  // (measured: 23 notes → 0). `undefined` also means "do not run the one-time
  // repair", since a run that cannot record its flag would repeat on every launch.
  // One file path inside this app's own data directory, for a one-time marker.
  const appMarkerPath = async (name) => {
    try {
      const dir = await getAppDirectory();
      return dir ? `${dir}/${name}` : null;
    } catch (err) {
      console.warn('[app] app directory unavailable:', err?.message || err);
      return null;
    }
  };

  // The legacy (version 4) store still carries the real dates for the notes the
  // import wrote wrong. Read-only: this never writes to the legacy directory.
  const readImportedNoteDates = async () => {
    try {
      const status = await getMigrationStatus().catch(() => null);
      const dir = status?.legacyDir;
      if (!dir) return null;
      const raw = await readLegacyData(dir).catch(() => null);
      if (!raw) return null;
      const parsed = JSON.parse(raw);
      const notes = parsed?.notes;
      if (!notes || typeof notes !== 'object') return null;
      const dates = {};
      for (const [id, note] of Object.entries(notes)) {
        if (!note || typeof note !== 'object') continue;
        dates[id] = {
          createdAt: note.createdAt,
          updatedAt: note.updatedAt,
        };
      }
      return Object.keys(dates).length > 0 ? dates : null;
    } catch (err) {
      console.warn('[app] legacy note dates unavailable:', err?.message || err);
      return null;
    }
  };

  // A one-time repair's marker goes through the typed settings path: a read
  // falls back to the mirror when the store refuses, and the write is validated.
  // Written raw, a marker a corrupt store had lost read back as "not done" and
  // the repair repeated on every launch (C-83).
  const readOneTimeFlag = async (key) => {
    try {
      return (await getSetting(key)) === true;
    } catch (err) {
      console.warn('[app] one-time flag unreadable:', err?.message || err);
      return false;
    }
  };

  const writeOneTimeFlag = async (key) => {
    try {
      await setSetting(key, true);
    } catch (err) {
      console.warn('[app] one-time flag write failed:', err?.message || err);
    }
  };

  const readSettingOrUndefined = async (key, def) => {
    try {
      return await settingsStorage.get(key, def);
    } catch (err) {
      logger.warn('[app] settings unavailable:', err?.message || err);
      return undefined;
    }
  };

  // A workspace copied into an account by an older build (or by a move the user
  // confirmed) is still on this device next to the account's copy. Neither side
  // is authoritative: the local one may hold notes the copy never carried, and
  // the account's one may hold notes made since. `resolveWorkspaceTwins` shows
  // what differs, once per workspace, and lets the user decide.
  //
  // Called after the workspace list is loaded and again once auth has hydrated:
  // the first call may arrive before the account's workspaces do, and it returns
  // without recording anything, so the second one still asks. The question is
  // the same from either entry point, and a pair that was answered is never
  // asked again.
  const resolveTwins = async (reason) => {
    try {
      const { resolveWorkspaceTwins } = await import('@/lib/workspace-twins');
      await resolveWorkspaceTwins({ reason });
    } catch (err) {
      logger.warn('[app] workspace twin resolution failed:', err?.message || err);
    }
  };

  const finishWorkspaceInit = async () => {
    const migrationStatus = await readSettingOrUndefined(
      'app_encryption_migration',
      null,
    );
    if (migrationStatus) {
      checkAppEncryptionMigration(migrationStatus);
    }

    // Load unified workspace Y.Doc: single truth for note/folder/label metadata, seeded during onboarding.
    await loadWorkspaceDoc();
    performance.mark('init:workspace-doc');

    // One-time repair for legacy imports that seeded meta without a Yjs doc
    // (unopenable, undeletable cards): titled notes get empty docs, untitled
    // and id-less notes are dropped. Awaited so drops land before hydration.
    if ((await readOneTimeFlag('stranded_repair_done')) === false) {
      try {
        const result = await repairStrandedNotes();
        if (!result.failed) {
          await writeOneTimeFlag('stranded_repair_done');
        }
      } catch (err) {
        console.warn('[app] stranded repair failed:', err?.message || err);
      }
    }

    // One-time repair for meta written in seconds by an older build: reading is
    // normalized anyway (C-63), but only a write-back fixes the stored value
    // for every other build and device. Runs before the projection below, so
    // the store's first paint already has the corrected dates.
    if ((await readOneTimeFlag('legacy_timestamps_repair_done')) === false) {
      try {
        const result = await repairLegacyTimestamps();
        if (!result.failed) {
          await writeOneTimeFlag('legacy_timestamps_repair_done');
        }
      } catch (err) {
        console.warn('[app] timestamp repair failed:', err?.message || err);
      }
    }

    // C-76: the version 4 → 5 import wrote dates that are not a unit mistake
    // (1914–2033, many negative, none matching the legacy store even permuted).
    // They cannot be normalized, only replaced from the legacy store, which still
    // has the real millisecond dates for the same note ids.
    // A marker file, not a settings key: the key this used to set never landed
    // in the store, so the repair repeated on every start, and each run copied
    // the older version 4 date back over a good newer one (C-79). Every other
    // one-time step in this app records itself as a file beside
    // `.workspace-migrated` for the same reason.
    const importedDatesMarker = await appMarkerPath('.imported-dates-repaired');
    // The marker records that a pass ran; it must not block a later pass: a
    // backup restore or an older peer can bring implausible dates back after
    // the marker was written. The repair is idempotent and only touches values
    // outside 2000–2100, so run it whenever any remain.
    if (importedDatesMarker && (await hasImplausibleNoteTimestamps())) {
      try {
        const legacyNotes = await readImportedNoteDates();
        if (legacyNotes) {
          const result = await repairImportedTimestamps(legacyNotes);
          if (!result.failed) {
            await writeFile(importedDatesMarker, 'ok');
          }
        }
      } catch (err) {
        console.warn('[app] imported timestamp repair failed:', err?.message || err);
      }
    }

    observeWorkspace(writeStoresFromWorkspace);
    await writeStoresFromWorkspace();
    performance.mark('init:workspace-write');

    // Stores now from Yjs: retrieve() must NOT read KV.
    await store.retrieve();
    performance.mark('init:retrieve');
    // The workspace list is loaded here on every way in — a boot, a switch, an
    // unlock — so this is the one place a leftover local copy is compared with
    // the account's workspace. A run that finds no account workspace yet records
    // nothing and is repeated after auth hydrates below.
    void resolveTwins('init');
    // A local-first account created before this build has no account-scope key
    // params row (C-44): its next device has nothing to join from and Change
    // vault key has nothing to rewrap. This device holds the key, so publish
    // it once — absent-only and idempotent, so a second launch writes nothing.
    void repairAccountKeyParams();
    // A note an older 5.0 build created could land with a date below the
    // seconds threshold (822106459, 1996): it reads as no date at all, while
    // its activity log still holds the real creation and last-edit times. Run
    // after the store is projected and the vault key is loaded (the activity
    // log decrypts then), then refresh the projection; idempotent, so a failed
    // run retries on the next launch and a repaired one stops asking.
    const undatedMarker = await appMarkerPath('.undated-dates-repaired');
    // Same rule as the imported-date repair: the marker is a record, not a
    // gate. Writing it after a pass that repaired nothing (no activity entry
    // yet) used to retire a still-undated note forever.
    if (undatedMarker) {
      void (async () => {
        try {
          const result = await repairUndatedTimestamps();
          try { localStorage.setItem('debug:undated-repair', JSON.stringify({ step: 'result', result })); } catch {}
          if (result.failed) {
            console.warn('[app] undated timestamp repair failed:', result.failed);
            return;
          }
          if (result.repaired > 0) await writeStoresFromWorkspace();
          await writeFile(undatedMarker, 'ok');
        } catch (err) {
          try { localStorage.setItem('debug:undated-repair', JSON.stringify({ step: 'error', error: String(err?.message || err) })); } catch {}
          console.warn('[app] undated timestamp repair failed:', err?.message || err);
        }
      })();
    }

    // One-time idempotent re-encryption of legacy migration rows (plaintext
    // titles/folder metadata on disk).
    backend.invoke('storage:reencryptLegacyRows').catch((err) => {
      console.warn(
        '[app] legacy row re-encryption failed:',
        err?.message || err,
      );
    });
    // One-time repair: rows sealed while settings were incorrectly encrypted
    // become plaintext after the fix; decrypt with the now-loaded key.
    backend.invoke('storage:repairSettings').catch((err) => {
      console.warn('[app] settings repair failed:', err?.message || err);
    });

    // One-time backfill of previews for notes predating persisted `cardPreview`.
    // Retries until every missing preview has its snapshot: a device that ran the
    // first pass before its pull finished would otherwise keep empty cards forever.
    if ((await readOneTimeFlag('preview_backfill_done')) === false) {
      let backfillTries = 0;
      const runBackfill = () => {
        backfillNotePreviews()
          .then((state) => {
            if (state === 'complete') {
              writeOneTimeFlag('preview_backfill_done');
              return;
            }
            if (backfillTries++ < 20) setTimeout(runBackfill, 60 * 1000);
          })
          .catch((err) => {
            console.warn('[app] preview backfill failed:', err);
            if (backfillTries++ < 20) setTimeout(runBackfill, 60 * 1000);
          });
      };
      runBackfill();
    }

    // The last note is restored below, once the active workspace is known.

    // Always init so runtime sync works without restart. Autosync on: periodic sync when visible.
    try {
      const { useWorkspaceStore } = await import('@/store/workspace.ts');
      const accountStore = useAccountStore();
      // Hydrate auth before sync: hydrate() runs in onMounted, may not have mounted yet.
      if (!useAccountStore().isAuthenticated) {
        const { loadSessionToken } = await import('@/lib/account-storage');
        const token = await loadSessionToken().catch(() => null);
        if (token) {
          accountStore.setToken(token);
          accountStore.setStatus('authenticated');
        }
      }
      if (useAccountStore().isAuthenticated) {
        // Fetch profile/subscription so _remoteAllowed has plan info; awaited
        // so initAppSync() runs with full auth state.
        try {
          const { getAccount } = await import('@/lib/api/account');
          const data = await getAccount({ baseUrl: accountStore.serverUrl });
          if (data) {
            accountStore.setProfile(data.profile);
            accountStore.setSubscription(data.subscription);
            accountStore.setDevices(data.devices || []);
          }
          // Effective plan limits (history window, storage quota). Separate call
          // because /account does not carry them; non-critical, same catch.
          const { getPlans } = await import('@/lib/api/plans');
          const plans = await getPlans({ baseUrl: accountStore.serverUrl });
          accountStore.setPlanLimits(plans);
        } catch {
          // non-critical: sync retries next cycle.
        }
        // Observed bug: a session restored from secure storage never re-published
        // the ML-KEM keypair (only interactive sign-in did), so the server held no
        // device key for this account and other accounts could not encrypt for it.
        try {
          const { loadOrCreateIdentity, publishIdentity } = await import(
            '@/utils/crypto/identity'
          );
          const { loadAccountDeviceId } = await import('@/lib/account-storage');
          const { getSyncDeviceId } = await import('@/utils/sync/sync-repository.js');
          const identity = await loadOrCreateIdentity();
          const deviceId =
            (await getSyncDeviceId().catch(() => null)) ||
            (await loadAccountDeviceId().catch(() => null));
          if (identity?.publicKeyHex && deviceId) {
            await publishIdentity(identity, deviceId, accountStore.serverUrl);
            const { getAccount } = await import('@/lib/api/account');
            const refreshed = await getAccount({
              baseUrl: accountStore.serverUrl,
            });
            if (refreshed) accountStore.setProfile(refreshed.profile);
          }
        } catch (err) {
          logger.warn(
            '[app] restored-session keypair publish failed:',
            err?.message || err,
          );
        }
        await useWorkspaceStore().retrieve();

        // Auth is hydrated and the account's workspaces are known: the run that
        // happened during workspace init may have been too early to see them.
        void resolveTwins('hydrate');

        // Join meta room now activeId known (was null at loadWorkspaceDoc).
        const { getWsSync, retryParkedNoteJoins, fireAndLog } = await import(
          '@/lib/sync/ws-sync'
        );
        const { ensureMetaRoomKey } = await import('@/lib/yjs/workspace-doc');
        const wsId = useWorkspaceStore().activeId;
        if (wsId) {
          await ensureMetaRoomKey(wsId).catch(() => {});
          fireAndLog(
            getWsSync().joinMetaRoom(wsId),
            `meta room join for workspace ${wsId} (app init)`,
          );
          // A note page that mounted before this hydrate parked its room join
          // because the workspace id was still null. Now that activeId is known,
          // replay those joins, or the room stays unjoined for the whole session:
          // no realtime typing, no presence.
          retryParkedNoteJoins();
        }
      }
    } catch (err) {
      console.warn('[app] pre-sync auth/workspace hydrate failed:', err);
    }

    // Restore the last note for local and authenticated users alike. This must
    // sit outside the auth branch above so local-only users get their note back.
    // Only from the landing route: init can finish long after the user opened a
    // page, and a restore that ran anyway would navigate away from it (C-42).
    if (appStore.setting.openLastEdited && route.name === HOME_ROUTE_NAME) {
      try {
        const { useWorkspaceStore: wsStore } = await import('@/store/workspace.ts');
        const lastNoteEdit = localStorage.getItem('lastNoteEdit');
        const noteWorkspace = localStorage.getItem('lastNoteWorkspace') || '';
        const activeWorkspace = wsStore().activeId || '';
        if (
          lastNoteEdit &&
          (!noteWorkspace || !activeWorkspace || noteWorkspace === activeWorkspace)
        ) {
          // Android: the restored note becomes the only history entry, so the
          // native back gesture has nothing to go back to. Arm the back-button
          // guard (registered in the bridge) to route that first press to the
          // note list instead of the launcher. Other platforms keep the push:
          // back returns through the history stack like on desktop.
          router[isAndroidRuntime() ? 'replace' : 'push'](`/note/${lastNoteEdit}`);
          if (isAndroidRuntime()) {
            armBackButtonRestoreGuard(() => router.push('/'));
          }
        }
      } catch (err) {
        console.warn('[app] last-note restore failed:', err);
      }
    }

    void initAppSync().catch((err) =>
      logger.warn('[sync] init failed:', err?.message || err),
    );
    // Tapping a notification must land on the note it announced.
    initNotificationClicks();
    disposeWorkspaceInitListeners();
    document.addEventListener('visibilitychange', handleVisibilityChange);
    window.addEventListener('focus', refreshSharedNotesQuietly);
    window.addEventListener('focus', refreshPlanQuietly);

    uiState.workspaceReady = true;
    performance.mark('init:done');
    logStartupTiming();
  };

  // App.vue mounts one shell and it owns this init; an account switch re-runs
  // the same closure instead of building a second shell.
  liveWorkspaceInit = finishWorkspaceInit;

  const encryptionGate = useAppEncryptionGate({
    finishWorkspaceInit,
    onUnlockError: () => {
      retrieved.value = true;
    },
  });
  const {
    appEncryptionGate,
    restoreEncryptionKeys,
    refreshEncryptionGate,
    handleEncryptionUnlocked,
  } = encryptionGate;

  const handleDeepLink = async (payload) => {
    try {
      const raw =
        typeof payload === 'string'
          ? payload
          : payload?.url || payload?.path || '';
      const path = raw.replace(/^beaver-notes:\/\//, '');
      if (path.startsWith('note/')) {
        const noteId = path.slice('note/'.length);
        if (noteId) {
          await router.isReady();
          router.push('/note/' + encodeURIComponent(noteId));
        }
        return;
      }
      if (path.startsWith('join-ws/')) {
        const token = path.slice('join-ws/'.length);
        if (!token) return;
        const accountStore = useAccountStore();
        if (!accountStore.isAuthenticated) {
          console.warn('[deep-link] Cannot join workspace: not authenticated');
          return;
        }
        const { useCloudWorkspaces } = await import(
          '@/composable/useCloudWorkspaces'
        );
        const result = await useCloudWorkspaces().joinWorkspace(token);
        // A require-approval invite grants nothing until approved; stay put so
        // the pending state is visible instead of switching as if joined.
        if (!result?.pending && result?.workspaceId) {
          const { switchAccount } = await import('@/composable/useAccountAuth');
          const { getActiveAccountId } = await import('@/lib/accounts-index');
          await switchAccount({
            accountId: getActiveAccountId(),
            workspaceId: result.workspaceId,
          });
        }
        return;
      }
      if (path.startsWith('join/')) {
        const token = path.slice('join/'.length);
        if (!token) return;
        const accountStore = useAccountStore();
        if (!accountStore.isAuthenticated) {
          console.warn('[deep-link] Cannot join note: not authenticated');
          return;
        }
        const { joinViaInviteLink } = await import('@/lib/api/collaboration');
        const result = await joinViaInviteLink(token, {
          baseUrl: accountStore.serverUrl,
        });
        if (result?.noteId) {
          try {
            const { useSharedNotes } = await import(
              '@/composable/useSharedNotes'
            );
            await useSharedNotes().refreshSharedNotes();
          } catch {
            // fall through to navigation
          }
          router.push(`/note/${result.noteId}`);
        }
      }
    } catch (err) {
      console.error('[deep-link] Failed to handle deep link:', err);
    }
  };

  onMounted(async () => {
    if (Number(state.zoomLevel) !== 1) {
      document.body.style.zoom = state.zoomLevel;
    }

    unlistenFns.push(
      backend.listen('menu-new-note', () => emitter.emit('new-note')),
      backend.listen('menu-zoom-in', () =>
        void updateZoomBy(0.1).catch((err) =>
          logger.warn('[app] zoom failed:', err?.message || err),
        ),
      ),
      backend.listen('menu-zoom-out', () =>
        void updateZoomBy(-0.1).catch((err) =>
          logger.warn('[app] zoom failed:', err?.message || err),
        ),
      ),
      backend.listen('update-banner', (_, bannerData) => {
        updateBanner.content = bannerData.content;
        updateBanner.primaryText = bannerData.primaryText;
        updateBanner.secondaryText = bannerData.secondaryText;
        updateBanner.version = bannerData.version;
        updateBanner.progress = null;
        updateBanner.show = true;
      }),
      // The updater pill tracks the download as a donut: show it from the first
      // chunk, then swap to the ready banner's Install / Later actions.
      backend.listenPayload('update-progress-changed', (payload = {}) => {
        const raw = Number.isFinite(payload.percent) ? payload.percent : 0;
        const percent = Math.max(0, Math.min(100, raw));
        const label = translations.value.about?.downloading || 'Downloading…';
        updateBanner.content = `${label} ${Math.round(percent)}%`;
        updateBanner.progress = percent;
        updateBanner.show = true;
        return 'received';
      }),
      backend.listenPayload('update-status-changed', (payload = {}) => {
        const failed = ['error', 'not-available', 'managed'].includes(
          payload.type,
        );
        // Only clear the pill while it is tracking a download: a later check
        // must not dismiss a ready update's Install / Later banner.
        if (failed && updateBanner.progress !== null) {
          updateBanner.progress = null;
          updateBanner.show = false;
        }
        return 'received';
      }),
      backend.listen('spellcheck-changed', () => {}),
      backend.listen('deep-link://received', (_, payload) => {
        handleDeepLink(payload);
      }),
    );

    if (!onboardingCompleted) {
      retrieved.value = true;
      return;
    }

    const platform = navigator.userAgent.toLowerCase();
    const isWindowsOrLinux =
      platform.includes('win') || platform.includes('linux');

    if (isWindowsOrLinux) {
      Mousetrap.bind(['ctrl+=', 'ctrl+plus'], () => {
        void updateZoomBy(0.1).catch((err) =>
          logger.warn('[app] zoom failed:', err?.message || err),
        );
      });

      Mousetrap.bind('ctrl+-', () => {
        void updateZoomBy(-0.1).catch((err) =>
          logger.warn('[app] zoom failed:', err?.message || err),
        );
      });

      Mousetrap.bind('ctrl+0', () => {
        void setZoom(1.0).catch((err) =>
          logger.warn('[app] zoom failed:', err?.message || err),
        );
      });
    }



    // ponytail: native ready plus safe-area must never block first paint on iOS, run in background with timeouts
    const nativeReady = Promise.allSettled([
      withTimeout(appReady(), 2000, 'appReady').catch((e) =>
        console.warn('[app] appReady failed:', e?.message || e),
      ),
      withTimeout(initializeSafeAreaInsets(), 2000, 'safeArea').catch((e) =>
        console.warn('[app] safeArea failed:', e?.message || e),
      ),
    ]);

    initializeMobileKeyboardTracking(unlistenFns);

    try {
      const managed = await withTimeout(
        isUpdateManaged(),
        1500,
        'isUpdateManaged',
      );
      if (!managed) {
        const autoUpdateEnabled = await withTimeout(
          getAutoUpdateStatus(),
          1500,
          'getAutoUpdateStatus',
        ).catch(() => false);
        if (autoUpdateEnabled) {
          setTimeout(async () => {
            try {
              await checkForUpdates();
            } catch (error) {
              console.warn('Auto-update check failed:', error);
            }
          }, AUTO_UPDATE_CHECK_DELAY_MS);
        }
      }
    } catch (error) {
      console.warn(
        'Error checking auto-update status:',
        error?.message || error,
      );
    }

    // Always run workspace init even if nativeReady pending: retrieved set sync so UI paints.
    try {
      await withTimeout(initializeWorkspace(), 8000, 'initializeWorkspace');
    } catch (error) {
      console.error('Error initializing workspace:', error?.message || error);
      try {
        const [hasData, onboardingCompleted] = await Promise.all([
          withTimeout(
            hasExistingWorkspaceData(),
            2000,
            'hasExistingWorkspaceData',
          ).catch(() => false),
          withTimeout(
            hasCompletedOnboarding(),
            2500,
            'onboardingCompleted',
          ).catch(() => false),
        ]);
        if (!hasData && !onboardingCompleted) {
          retrieved.value = true;
          uiState.workspaceReady = true;
          await router.replace('/onboarding');
          return;
        }
      } catch (innerError) {
        console.error('Fallback onboarding check failed:', innerError);
      }
      retrieved.value = true;
      uiState.workspaceReady = true;
    } finally {
      // No await: let it settle in background.
      void nativeReady;
    }

    removeBeforeRouteGuard = router.beforeEach((to, from, next) => {
      animateRouteChange.value =
        Boolean(from.name) && to.fullPath !== from.fullPath;
      next();
    });
    removeRouteGuard = router.afterEach(async () => {
      await nextTick();
      const mainEl = document.querySelector('[data-testid="app-main"]');
      if (mainEl) mainEl.scrollTop = 0;
    });
  });

  // A new invite reaches a running app through no push channel: the pull only
  // runs on a workspace fetch (app start, workspace switch). Refresh whenever
  // the user returns to the window, so an invite lands without a reload.
  function refreshSharedNotesQuietly() {
    void import('@/composable/useSharedNotes')
      .then(({ useSharedNotes }) => useSharedNotes().refreshSharedNotes())
      .catch(() => {});
  }

  function handleVisibilityChange() {
    if (document.hidden) {
      kickRustDirty();
    } else {
      kickRustSync();
      // iOS suspends the webview: the relay sockets die with their single-use
      // tickets, so the rooms must be reopened or nothing arrives afterwards.
      import('@/lib/sync/ws-sync')
        .then(({ getWsSync }) => getWsSync().repairRealtime())
        .catch(() => {});
      refreshSharedNotesQuietly();
      refreshPlanQuietly();
    }
  }

  onUnmounted(() => {
    if (removeBeforeRouteGuard) removeBeforeRouteGuard();
    if (removeRouteGuard) removeRouteGuard();
    disposeWorkspaceInitListeners();
    liveWorkspaceInit = null;
    unlistenFns.forEach((subscription) => {
      Promise.resolve(subscription)
        .then((unlisten) => unlisten?.())
        .catch(() => {});
    });
  });

  theme.loadTheme();

  onFileOpened(async (path) => {
    await router.isReady();
    if (!retrieved.value) {
      await new Promise((resolve) => {
        const unwatch = watch(
          retrieved,
          (val) => {
            if (val) {
              unwatch();
              resolve();
            }
          },
          { immediate: true },
        );
      });
    }

    const ext = path.split('.').pop().toLowerCase();

    const SUPPORTED = ['bea', 'md', 'mdx', 'markdown', 'txt', 'html'];
    if (!SUPPORTED.includes(ext)) {
      console.warn('Unsupported file format for import:', ext, path);
      return;
    }

    importFileType.value = ext;

    try {
      let title;

      if (ext === 'bea') {
        const fileContent = await import('@/lib/native/exports').then((m) =>
          m.readImportJson(path),
        );
        title =
          fileContent?.data?.title ||
          path
            .split('/')
            .pop()
            .replace(/\.bea$/i, '') ||
          'Untitled';
      } else {
        // Read once; raw content is reused for title extraction and import.
        const { readFile } = await import('@/lib/native/fs');
        const { extractImportTitle } =
          await import('@/utils/import/fileImport');
        const raw = await readFile(path);
        importFileContent.value = raw;
        title = await extractImportTitle(path, raw);
      }

      importNoteTitle.value = title;
      importFilePath.value = path;
      showImportDialog.value = true;
    } catch (error) {
      console.error('Failed to read file metadata:', error);
    }
  });

  async function handleImportConfirm(folderId) {
    if (!importFilePath.value) return;
    const path_ = importFilePath.value;
    const type = importFileType.value;
    const rawContent = importFileContent.value || undefined;
    try {
      if (type === 'bea') {
        await importBEA(path_, router, store, folderId);
      } else {
        const { importSingleFile } = await import('@/utils/import/fileImport');
        const noteId = await importSingleFile(path_, folderId, rawContent);
        router.push(`/note/${noteId}`);
      }
    } catch (error) {
      console.error(`Failed to import ${type} file:`, error);
      useDialog().alert({
        title: 'Import failed',
        body: errorMessage(error) || String(error),
        okText: 'OK',
      });
    } finally {
      importFilePath.value = '';
      importNoteTitle.value = '';
      importFileType.value = '';
      importFileContent.value = '';
      showImportDialog.value = false;
    }
  }

  function handleImportCancel() {
    importFilePath.value = '';
    importNoteTitle.value = '';
    importFileType.value = '';
    importFileContent.value = '';
    showImportDialog.value = false;
  }

  if (!wasZoomAppliedAtBoot()) {
    setZoomLevel(getStoredZoomLevel());
  }
  setMenuVisibility(!getSettingSync('visibilityMenubar'));

  return {
    animateRouteChange,
    appStore,
    handleImportCancel,
    handleImportConfirm,
    importFilePath,
    importNoteTitle,
    importFileType,
    showImportDialog,
    bottomBannerStyle,
    undoBannerWrapperStyle,
    getTopLevelRouteKey,
    handleUpdateDismiss,
    handleUpdateInstall: () => handleUpdateInstall(installUpdate),
    initializeWorkspace,
    mainStyle,
    mobileNavbarStyle,
    retrieved,
    showMobileNavbar,
    showSidebar,
    state,
    store,
    appEncryptionGate,
    refreshEncryptionGate,
    handleEncryptionUnlocked,
    updateBanner,
    appEncryptionMigrationBanner,
    appEncryptionMigrationBannerCopy,
    dismissAppEncryptionMigrationBanner,
    openAppEncryptionMigrationSettings,
    accountKeyCopyBanner,
    accountKeyCopyBannerCopy,
    dismissAccountKeyCopyBanner,
    publishAccountKeyCopy,
    showSafeAreaOverlay,
    uiState,
  };
}
