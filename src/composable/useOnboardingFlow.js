import {
  computed,
  nextTick,
  onMounted,
  onUnmounted,
  reactive,
  ref,
  watch,
} from 'vue';
import { useTranslations } from '@/composable/useTranslations';
import { useTheme } from '@/composable/theme';
import { useAccountStore } from '@/store/account';
import { useDialog } from '@/lib/dialog';
import { localNoteCount } from '@/utils/notes/local-note-count.js';
import { PAID_FEATURES_ENABLED } from '@/utils/paid-features';
import {
  applyOnboardingSyncPreferences,
  getOnboardingMigrationStatus,
  markOnboardingCompleted,
  probeCustomMigrationPath,
  runOnboardingMigration,
  runOnboardingMigrationFromPath,
  ENTRANCE_DELAYS,
} from '@/utils/onboarding/index.js';
import {
  buildImportedSearchIndex,
  secureImportedAssets,
} from '@/utils/onboarding/import-finalize.js';
import {
  setupEncryption,
  verifyPassphrase,
  encryptionIsConfigured,
  hasRemoteVaultKeyParams,
  adoptVaultKey,
  isKeyLoaded,
  publishLocalKeyParamsToFolder,
  setDeclinedVaultJoin,
} from '@/utils/crypto/encryption.js';
import { logger } from '@/utils/logger';
import {
  getOnboardingSyncLocation,
} from '@/utils/onboarding/sync-policy.js';
import { kickRustSync } from '@/utils/sync/rust-shim.js';
import {
  detectLegacyLockedNotes,
  validateLegacyLockedPassword,
} from '@/utils/migration/legacyElectron.js';
import {
  ALL_PLATFORMS,
  ONBOARDING_IMPORT_SOURCE_MAP,
  PLATFORM_LABELS,
  getMigrationSourceCopy,
  getMigrationWhatGetsCopied,
  isPlatformVisible,
} from '@/utils/onboarding/platforms.js';
import { isMacOSRuntime } from '@/lib/tauri/runtime';
import { openDialog } from '@/lib/native/dialog';
import { readLegacyData, getAppDirectory } from '@/lib/native/app';
import { writeFile } from '@/lib/native/fs';
import { backend } from '@/lib/tauri-bridge';
import logoUrl from '@/assets/images/logo-transparent.png';
import {
  fetchCloudKeyParams,
  getFetchedCloudKeyParams,
  deriveVaultPassphraseProof,
} from '@/utils/sync/vault-key-params.js';
import {
  detectRemoteVaultJoin,
  completeRemoteVaultJoin,
  adoptActiveWorkspaceKeysFromVault,
} from '@/utils/onboarding/remote-vault-join.js';
import { useWorkspaceStore } from '@/store/workspace.ts';
import { useCloudWorkspaces } from '@/composable/useCloudWorkspaces';
import { getApiClient } from '@/lib/api/client';
import { loadSessionToken } from '@/lib/account-storage';
import { writeStoresFromWorkspace } from '@/lib/yjs/meta-store.js';

// A release build has no account step: welcome → vault key → import. Dev and
// duo builds keep it (see paid-features.js).
const WIZARD_STEPS = PAID_FEATURES_ENABLED
  ? ['account', 'password', 'import']
  : ['password', 'import'];

export function useOnboardingFlow({ router, clipboard, runImportSource }) {
  const { translations } = useTranslations();
  const theme = useTheme();
  const accountStore = useAccountStore();

  const step = ref('welcome');
  const importPhase = ref('pick');
  const migrationPlatform = ref(null);
  const customLegacyPath = ref(null);
  const customLegacyStatus = ref(null);

  let legacyPassword = '';

  const navDirection = ref('forward');

  const getLegacyDir = () => customLegacyPath.value || state.status?.legacyDir;

  const logoIn = ref(false);
  const textIn = ref(false);
  const ctaIn = ref(false);
  const finishIn = ref(false);
  const confettiPieces = ref([]);

  const state = reactive({
    loading: true,
    migrating: false,
    migrationDone: false,
    migrationProgress: 0,
    migrationStatus: '',
    savingPreferences: false,
    openingWorkspace: false,
    openingWorkspaceMessage: '',
    error: '',
    status: null,
    migrationCurrent: '',
    migrationResult: null,
    migrationIssuesText: '',
    evernoteNotebookName: '',
    legacyHasLockedNotes: false,
    legacyLockedNoteCount: 0,
    legacyPasswordLoading: false,
    legacyPasswordError: '',
  });

  const fresh = reactive({
    syncPath: '',
  });

  const encryptionPassword = ref('');
  const encryptionConfirmPassword = ref('');
  const encryptionPasswordError = ref('');
  const encryptionPasswordLoading = ref(false);

  const vaultJoinMode = ref(false);
  // A vault already on this device (leftover app data, interrupted setup):
  // the native command can only unlock it, never mint a second key.
  const localVaultExists = ref(false);

  async function detectVaultJoin() {
    vaultJoinMode.value = false;
    try {
      let detected = false;
      if (accountStore.isAuthenticated) {

        const workspaceStore = useWorkspaceStore();
        if (!workspaceStore.activeId) {
          // The vault is still locked here, and `retrieve()` loads the meta
          // snapshot, which retried five times and held this step for minutes.
          // The main screen fetches workspaces after the unlock.
          if (isKeyLoaded()) {
            try {
              await workspaceStore.retrieve();
            } catch (e) {
              logger.warn(
                '[onboarding] workspace retrieve during vault detect failed:',
                e,
              );
            }
          }
        }
        detected = await detectRemoteVaultJoin({
          fetchCloudKeyParams,
          hasRemoteVaultKeyParams: async () => hasRemoteVaultKeyParams(),
        }).catch((err) => {
          logger.warn(
            '[onboarding][vault-detect] detectRemoteVaultJoin threw:',
            err,
          );
          return {};
        });
      } else {
        logger.debug(
          '[onboarding][vault-detect] not authenticated, skipping cloud detection (folder fallback still runs)',
        );
      }
      if (!detected && fresh.syncPath) {
        detected = await hasRemoteVaultKeyParams();
      }
      vaultJoinMode.value = detected;
      logger.debug('[onboarding][vault-detect] result:', {
        detected: !!detected,
        joinMode: vaultJoinMode.value,
      });
    } catch (e) {
      logger.warn('[onboarding] vault-join detection failed:', e);
      vaultJoinMode.value = false;
    }
  }

  const dialog = useDialog();
  const vaultJoinConfirmed = ref(false);

  function adoptVaultPassword() {
    const count = localNoteCount();
    if (count > 0 && !vaultJoinConfirmed.value) {
      const t = translations.value;
      dialog.confirm({
        title: t?.account?.vaultDetected || 'Vault detected',
        body: `Joining this vault merges this device's notes into it: ${count} local note(s) are re-encrypted with the vault key and kept. A backup is saved first.`,
        icon: 'riShieldKeyholeLine',
        okText: t?.common?.continue || 'Continue',
        cancelText: t?.dialog?.cancel || 'Cancel',
        onConfirm: () => {
          vaultJoinConfirmed.value = true;
          performVaultJoin();
        },
      });
      return;
    }
    return performVaultJoin();
  }

  async function performVaultJoin() {
    encryptionPasswordError.value = '';
    const t = translations.value;
    const pw = encryptionPassword.value;
    if (!pw) {
      encryptionPasswordError.value =
        t?.settings?.invalidPassword || 'Please enter the vault key.';
      return;
    }
    encryptionPasswordLoading.value = true;
    try {
      const workspaceId = useWorkspaceStore().activeId;
      const fetched = getFetchedCloudKeyParams();
      // Phase 2 account-scoped params carry no server-side passphrase proof and
      // the workspace verify route cannot see them, so only legacy
      // workspace-scoped params still need the challenge/verify round-trip.
      // Account-scope adoption validates the key locally (WrongPassword on
      // mismatch) — same as the settings import dialog.
      if (workspaceId && vaultJoinMode.value && fetched?.scope === 'workspace') {

        let token = null;
        for (let i = 0; i < 20 && !token; i++) {
          token = await loadSessionToken();
          if (!token) await new Promise((r) => setTimeout(r, 250));
        }
        if (!token) {
          encryptionPasswordError.value =
            'Session token not available. Please try again.';
          return;
        }
        const { challenge } = await getApiClient({
          baseUrl: accountStore.serverUrl,
        }).createVaultChallenge(workspaceId);
        const result = await completeRemoteVaultJoin({
          workspaceId,
          passphrase: pw,
          proofBlob: fetched.proofBlob,
          paramsBlob: fetched.paramsBlob,
          challenge,
          deriveProof: deriveVaultPassphraseProof,
          verify: (id, proof, challenge) =>
            getApiClient({
              baseUrl: accountStore.serverUrl,
            }).verifyVaultPassphrase(id, proof, challenge),
          adopt: adoptVaultKey,
        });
        if (!result?.ok) {
          encryptionPasswordError.value =
            result?.error || 'Failed to join this vault.';
          return;
        }

        try {
          const cloud = useCloudWorkspaces();
          await adoptActiveWorkspaceKeysFromVault({
            cloud,
            activeId: workspaceId,
          });
        } catch (recoverErr) {
          logger.warn(
            '[onboarding][vault-adopt] workspace key recovery skipped:',
            recoverErr?.message || recoverErr,
          );
        }
        goToNextStep();
        return;
      }
      const result = await adoptVaultKey(pw, fetched?.paramsBlob);
      if (!result.ok) {
        encryptionPasswordError.value =
          result.error || 'Failed to join this vault.';
        return;
      }
      // An account-scope vault carries no workspace-scope proof, so each
      // workspace key travels only in its vault-wrapped envelope. Seed it and
      // register it with the sync engine now; without this a fresh device's
      // bootstrap downloads the meta/note snapshots but waits on their key
      // forever, because no workspace page has opened yet to register it.
      try {
        const cloud = useCloudWorkspaces();
        await cloud.fetchWorkspaces();
        await adoptActiveWorkspaceKeysFromVault({
          cloud,
          activeId: useWorkspaceStore().activeId,
        });
      } catch (recoverErr) {
        logger.warn(
          '[onboarding][vault-adopt] workspace key adoption skipped:',
          recoverErr?.message || recoverErr,
        );
      }
      goToNextStep();
    } catch (e) {
      encryptionPasswordError.value = e?.message || String(e);
    } finally {
      encryptionPasswordLoading.value = false;
    }
  }

  async function setupEncryptionPassword() {
    encryptionPasswordError.value = '';
    const t = translations.value;
    const pw = encryptionPassword.value;
    if (!pw) {
      encryptionPasswordError.value =
        t?.settings?.invalidPassword || 'Please enter a password.';
      return;
    }

    const existingVault = await encryptionIsConfigured().catch(() => false);
    localVaultExists.value = existingVault;
    if (existingVault) {
      // The device already holds a vault (e.g. app data from an earlier
      // install): the native command only unlocks, so the same key must be
      // re-entered instead of minting a new one that can never match.
      if (isKeyLoaded()) {
        goToNextStep();
        return;
      }
      encryptionPasswordLoading.value = true;
      try {
        const result = await verifyPassphrase(pw);
        if (!result.ok) {
          encryptionPasswordError.value = result.error || 'Wrong vault key.';
          return;
        }
        await publishLocalKeyParamsToFolder();
        goToNextStep();
      } catch (e) {
        encryptionPasswordError.value = e?.message || String(e);
      } finally {
        encryptionPasswordLoading.value = false;
      }
      return;
    }

    if (pw.length < 8) {
      encryptionPasswordError.value =
        t?.settings?.passwordTooShort ||
        'Password must be at least 8 characters.';
      return;
    }
    if (pw !== encryptionConfirmPassword.value) {
      encryptionPasswordError.value =
        t?.settings?.passwordMismatch || 'Passwords do not match.';
      return;
    }
    encryptionPasswordLoading.value = true;
    try {
      const result = await setupEncryption(pw);
      if (!result.ok) {
        encryptionPasswordError.value =
          result.error || 'Failed to set up encryption.';
        return;
      }
      await publishLocalKeyParamsToFolder();
      await setDeclinedVaultJoin('').catch(() => {});
      goToNextStep();
    } catch (e) {
      encryptionPasswordError.value = e?.message || String(e);
    } finally {
      encryptionPasswordLoading.value = false;
    }
  }

  const isMobileRuntime = backend.isMobileRuntime();

  const isMacOS = computed(() => isMacOSRuntime());

  const visiblePlatforms = computed(() =>
    ALL_PLATFORMS.filter((platform) =>
      isPlatformVisible(platform, {
        isMacOS: isMacOS.value,
        isTouch: isMobileRuntime,
      }),
    ),
  );

  // One honest line about where notes will live, derived from the exact policy
  // that sets `syncTransport` in completeAccountStep. Inform, don't ask.
  const syncLocationCopy = computed(() => {
    const t = translations.value;
    return getOnboardingSyncLocation({
      isAuthenticated: accountStore.isAuthenticated,
      isPaidPlan: accountStore.isPaidPlan,
    }) === 'cloud'
      ? t?.onboarding?.syncLocationCloud ||
          'Syncing to Beaver Cloud — end-to-end encrypted.'
      : t?.onboarding?.syncLocationLocal ||
          'Local only — turn on sync in Settings.';
  });

  // The Connect footer shows one button: "Continue" when the user has
  // something to commit (signed in, or a sync folder picked), otherwise
  // "Skip for now" jumps straight past the step.
  const accountStepHasSyncChoice = computed(
    () => accountStore.isAuthenticated || !!fresh.syncPath,
  );

  const activeFlow = computed(() =>
    PAID_FEATURES_ENABLED
      ? ['welcome', 'account', 'password', 'import', 'finish']
      : ['welcome', 'password', 'import', 'finish'],
  );

  const isCardStep = computed(() => WIZARD_STEPS.includes(step.value));

  const isDark = computed(() => theme.isDark());

  const migrationDetectionCopy = computed(() => {
    if (customLegacyStatus.value?.hasLegacyData) {
      return 'Custom folder verified. Ready to import.';
    }
    if (customLegacyPath.value && !customLegacyStatus.value?.hasLegacyData) {
      return 'The selected folder does not contain a recognisable Beaver Notes app.';
    }
    if (state.status?.hasLegacyData) {
      return 'Found your legacy app data and ready to import.';
    }
    return 'No legacy app data detected. If you used the Windows Portable version, click "Browse…" to locate your data folder.';
  });

  const migrationPlatformLabel = computed(
    () => PLATFORM_LABELS[migrationPlatform.value] || 'legacy',
  );

  const migrationSourceCopy = computed(() => {
    const copy = getMigrationSourceCopy(migrationPlatform.value);
    if (copy === null) return migrationDetectionCopy.value;
    return copy;
  });

  const migrationWhatGetsCopied = computed(() =>
    getMigrationWhatGetsCopied(migrationPlatform.value),
  );

  const migrationActionDisabled = computed(() => {
    if (!migrationPlatform.value) return true;
    if (migrationPlatform.value === 'electron') {
      return (
        !state.status?.hasLegacyData && !customLegacyStatus.value?.hasLegacyData
      );
    }
    if (migrationPlatform.value === 'apple-notes') return !isMacOS.value;
    return false;
  });

  const migrationSourceBadge = computed(() => {
    if (state.status?.hasLegacyData || customLegacyStatus.value?.hasLegacyData)
      return 'Ready';
    return '';
  });

  const migrationSourceBadgeClass = computed(() => {
    if (state.status?.hasLegacyData || customLegacyStatus.value?.hasLegacyData)
      return 'bg-emerald-100 text-emerald-700 dark:bg-emerald-900/30 dark:text-emerald-400';
    return 'bg-neutral-100 text-neutral-600 dark:bg-neutral-900 dark:text-neutral-400';
  });

  const showLegacyLockedPrompt = computed(
    () =>
      importPhase.value === 'confirm' &&
      migrationPlatform.value === 'electron' &&
      state.legacyHasLockedNotes,
  );

  const goToStep = (s) => {
    const oldIndex = activeFlow.value.indexOf(step.value);
    const newIndex = activeFlow.value.indexOf(s);
    if (oldIndex !== -1 && newIndex !== -1) {
      navDirection.value = newIndex >= oldIndex ? 'forward' : 'backward';
    }
    step.value = s;
  };

  const goToPreviousStep = () => {
    const i = activeFlow.value.indexOf(step.value);
    if (i > 0) goToStep(activeFlow.value[i - 1]);
  };

  const goToNextStep = () => {
    const i = activeFlow.value.indexOf(step.value);
    if (i >= 0 && i < activeFlow.value.length - 1)
      goToStep(activeFlow.value[i + 1]);
  };

  // The Connect step commits both halves of the first-run setup in one place:
  // the sync folder the user picked and, when signed in, the sync transport.
  // detectVaultJoin then runs after the folder is committed so the vault step
  // can show "join" vs "create" for whatever vault that folder holds.
  async function completeAccountStep() {
    state.error = '';
    state.savingPreferences = true;
    try {
      await applyOnboardingSyncPreferences(fresh);

      await detectVaultJoin();

      localVaultExists.value =
        !vaultJoinMode.value &&
        (await encryptionIsConfigured().catch(() => false));

      if (accountStore.isAuthenticated && isKeyLoaded()) {
        try {
          const { useAccountAuth } =
            await import('@/composable/useAccountAuth');
          useAccountAuth()
            .triggerSeed()
            .catch(() => {});
        } catch {}
      }
      // Onboarding can be reopened on a device whose vault already exists
      // (Settings → Show onboarding again). Minting a key there would only
      // fail as "wrong password", so the password step has nothing to do.
      if (!vaultJoinMode.value && isKeyLoaded()) {
        goToStep('import');
        return;
      }
      goToNextStep();
    } catch (e) {
      state.error = e?.message || String(e);
    } finally {
      state.savingPreferences = false;
    }
  }

  // "Skip for now" on the folder-sync screen means "no folder", not "skip the
  // Connect step": the transport, and the vault-join detection that follows it,
  // still have to be committed. Advancing straight to the next step left a
  // signed-in user on folder transport with no account key params published,
  // so the account's next device minted a second vault instead of joining this
  // one (and no workspace ever got its vault-wrapped key from this device).
  async function skipFolderSync() {
    fresh.syncPath = '';
    await completeAccountStep();
  }

  const handlePrimaryContinue = () => {
    goToNextStep();
  };

  const resetImport = () => {
    importPhase.value = 'pick';
    migrationPlatform.value = null;
    customLegacyPath.value = null;
    customLegacyStatus.value = null;
    state.legacyHasLockedNotes = false;
    state.legacyLockedNoteCount = 0;
    state.migrationDone = false;
    state.migrationProgress = 0;
    state.migrationStatus = '';
    state.migrationCurrent = '';
    state.migrationResult = null;
    state.migrationIssuesText = '';
    state.evernoteNotebookName = '';
  };

  const skipImport = () => {
    resetImport();
    goToNextStep();
  };

  const backToPick = () => {
    importPhase.value = 'pick';
    migrationPlatform.value = null;
    state.legacyHasLockedNotes = false;
    state.legacyLockedNoteCount = 0;
  };

  async function selectImportSource(platform) {
    migrationPlatform.value = platform;
    importPhase.value = 'confirm';
    if (platform === 'electron') {
      const dir = getLegacyDir();
      if (dir) {
        const lockedInfo = await detectLegacyLockedNotes(dir);
        state.legacyHasLockedNotes = lockedInfo.hasLocked;
        state.legacyLockedNoteCount = lockedInfo.count;
      }
    }
  }

  async function refreshStatus() {
    state.error = '';
    state.status = await getOnboardingMigrationStatus();
    if (state.status?.hasLegacyData && state.status?.legacyDir) {
      const lockedInfo = await detectLegacyLockedNotes(state.status.legacyDir);
      state.legacyHasLockedNotes = lockedInfo.hasLocked;
      state.legacyLockedNoteCount = lockedInfo.count;
    }
  }

  async function browseForPortableData() {
    state.error = '';
    try {
      const {
        canceled,
        filePaths: [dir],
      } = await openDialog({
        title:
          translations.value.onboarding?.locatePortableData ||
          'Locate Beaver Notes portable data folder',
        properties: ['openDirectory'],
        useScopedStorage: true,
      });
      if (canceled || !dir) return;
      const probed = await probeCustomMigrationPath(dir);
      customLegacyPath.value = dir;
      customLegacyStatus.value = probed;
      if (probed?.hasLegacyData) {
        const lockedInfo = await detectLegacyLockedNotes(dir);
        state.legacyHasLockedNotes = lockedInfo.hasLocked;
        state.legacyLockedNoteCount = lockedInfo.count;
      }
    } catch (e) {
      state.error = e?.message || String(e);
    }
  }

  async function migrateLegacyData() {
    // One import per install (Rust writes the marker). A fresh, empty workspace
    // must not re-import the Electron store on top of data that came from it.
    if (state.status?.alreadyMigrated && !customLegacyPath.value) {
      state.error =
        'Your old Beaver Notes data was already imported on this device.';
      return;
    }
    state.error = '';
    state.migrating = true;
    state.migrationDone = false;
    state.migrationProgress = 0;
    state.migrationStatus =
      translations.value.onboarding?.startingImport || 'Starting import…';
    state.migrationCurrent = '';
    state.migrationResult = null;
    state.migrationIssuesText = '';
    importPhase.value = 'running';

    const COPY_WEIGHT = 60;
    const CONVERT_WEIGHT = 30;
    let unlistenProgress = null;

    try {
      unlistenProgress = await backend.listenPayload(
        'migration-progress',
        (payload) => {
          if (payload?.phase !== 'copy') return;
          const { done, total } = payload || {};
          state.migrationProgress = Math.min(
            total > 0 ? Math.round((done / total) * COPY_WEIGHT) : COPY_WEIGHT,
            COPY_WEIGHT,
          );
          state.migrationStatus =
            total > 0
              ? `Migrating data… ${done} of ${total}`
              : 'Migrating data…';
        },
      );

      if (customLegacyStatus.value?.hasLegacyData && customLegacyPath.value) {
        await runOnboardingMigrationFromPath(customLegacyPath.value);
      } else {
        await runOnboardingMigration();
      }
      logger.warn(
        '[onboarding] legacy Electron migration (Rust copy) finished',
      );

      const legacyDir = getLegacyDir();
      state.migrationStatus = 'Reading legacy data…';
      const legacyRaw = legacyDir ? await readLegacyData(legacyDir) : null;
      if (!legacyRaw) {
        throw new Error('No legacy data file found to import.');
      }
      const { unwrapLegacyData } = await import('@/utils/platform/legacyLock');
      const legacyData = unwrapLegacyData(JSON.parse(legacyRaw));

      state.migrationStatus = 'Migrating note content…';
      const { convertLegacyNotesToYjs, hasRealContent } =
        await import('@/utils/onboarding/legacyContentToYjs.js');
      const noteList = Object.entries(legacyData?.notes || {}).map(
        ([id, note]) => ({ ...note, id: note.id || id }),
      );

      const { loadWorkspaceDoc } = await import('@/lib/yjs/workspace-doc.js');
      await loadWorkspaceDoc();
      const allNoteIds = noteList.map((n) => n.id).filter(Boolean);
      let alreadyConvertedIds = new Set();
      if (allNoteIds.length > 0) {
        const { getSnapshots } = await import('@/lib/native/yjs.js');
        const snapshots = await getSnapshots(allNoteIds).catch((e) => {
          logger.warn('[onboarding] snapshot fetch failed:', e);
          return {};
        });
        // A snapshot can exist but hold only the empty paragraph a stranded
        // repair wrote: that note still needs its legacy content converted.
        alreadyConvertedIds = new Set(
          allNoteIds.filter((id) => hasRealContent(snapshots?.[id])),
        );
      }

      const convertResult = await convertLegacyNotesToYjs(noteList, {
        onProgress: (done, total) => {
          state.migrationProgress =
            COPY_WEIGHT + Math.round((done / total) * CONVERT_WEIGHT);
        },
        legacyPassword: legacyPassword || undefined,
        alreadyConvertedIds,
      });
      logger.warn(
        '[onboarding] note content conversion complete:',
        JSON.stringify(convertResult),
      );

      try {
        const { ensureLegacyNotesPreview } =
          await import('@/utils/onboarding/legacyContentToYjs.js');
        if (legacyData?.notes) ensureLegacyNotesPreview(legacyData.notes);
      } catch (e) {
        logger.warn('[onboarding] preview enrich failed:', e);
      }
      state.migrationStatus = 'Migrating workspace…';

      const excludeIds = new Set([
        ...(convertResult.failures || []),
        ...(convertResult.skippedNotes || [])
          .map((s) => s.id)
          .filter((id) => id !== undefined && id !== null),
      ]);
      const { seedWorkspaceDocFromData } =
        await import('@/lib/yjs/meta-store.js');
      const seedResult = await seedWorkspaceDocFromData(
        legacyData?.notes || {},
        legacyData?.folders || {},
        legacyData?.labels || [],
        legacyData?.labelColors || {},
        legacyData?.deletedIds || {},
        legacyData?.deletedFolderIds || {},
        excludeIds,
        // Resume: keep meta the user may have edited since a partial import.
        { skipExistingNotes: true },
      );
      // The Rust copy step writes `.legacy-store-copied`; this marker means the
      // import is complete and is what closes the one-shot import. Written only
      // after the seed: a failed write just offers the idempotent retry again.
      try {
        const appDir = await getAppDirectory();
        if (appDir) await writeFile(`${appDir}/.legacy-store-migrated`, 'ok');
      } catch (err) {
        logger.warn('[onboarding] import marker write failed:', err);
      }
      logger.warn(
        '[onboarding] workspace doc seeded from parsed data:',
        JSON.stringify(seedResult),
      );
      const importErrors = (convertResult.skippedNotes || []).map(
        ({ title, reason }) => ({
          title: title?.trim() || 'Untitled',
          reason: reason || 'Unknown error',
        }),
      );
      state.migrationResult = {
        imported: convertResult.converted,
        folders: seedResult?.seededFolders ?? 0,
        errors: importErrors,
      };
      state.migrationIssuesText = importErrors
        .map((issue) => `${issue.title}: ${issue.reason}`)
        .join('\n');

      try {
        const { importLegacyPreferences } =
          await import('@/utils/onboarding/import-preferences.js');
        if (legacyDir) {
          const imported = await importLegacyPreferences(legacyDir);
          logger.warn('[onboarding] imported', imported, 'legacy preferences');
        }
      } catch (err) {
        logger.warn('[onboarding] preference import failed:', err);
      }

      try {
        const { dumpDebugState } = await import('@/lib/debug/bridge.js');
        await dumpDebugState();
      } catch (err) {
        logger.warn('[onboarding] debug state dump failed:', err);
      }

      try {
        await buildImportedSearchIndex(legacyData?.notes || {});
      } catch (err) {
        logger.warn(
          '[onboarding] search index build after import failed:',
          err,
        );
      }

      state.migrationStatus = 'Securing assets…';
      try {
        await secureImportedAssets();
      } catch (e) {
        logger.warn('[onboarding] post-import asset re-encryption failed:', e);
      }

      state.migrationProgress = COPY_WEIGHT + CONVERT_WEIGHT;
      state.migrationStatus =
        translations.value.onboarding?.allDone || 'All done!';
      state.migrationDone = true;

      legacyPassword = '';
      importPhase.value = 'done';
      state.migrationProgress = 100;
    } catch (e) {
      const raw = e?.message || String(e);

      state.error = raw.includes('[fs-access]')
        ? 'Beaver Notes was blocked from reading that folder. Click "Browse…" and select it again from the system dialog to grant access.'
        : raw;
      importPhase.value = 'confirm';
    } finally {
      unlistenProgress?.();
      state.migrating = false;
    }
  }

  function handleImportProgress({ done, total, current }) {
    state.migrationProgress = total
      ? Math.max(5, Math.round((done / total) * 100))
      : 10;
    state.migrationStatus = total
      ? `Importing ${done} of ${total}…`
      : 'Importing…';
    state.migrationCurrent = current || '';
  }

  async function runImporterWithProgress(sourceKey, options = {}) {
    return runImportSource(sourceKey, {
      ...options,
      onProgress: ({ done, total, current }) => {
        handleImportProgress({ done, total, current });
        options.onProgress?.({ done, total, current });
      },
    });
  }

  async function runSelectedMigration() {
    if (migrationPlatform.value === 'electron') {
      await migrateLegacyData();
      return;
    }

    state.error = '';
    state.migrating = true;
    state.migrationDone = false;
    state.migrationProgress = 0;
    state.migrationStatus =
      translations.value.onboarding?.startingImport || 'Starting import…';
    state.migrationCurrent = '';
    state.migrationResult = null;
    state.migrationIssuesText = '';
    importPhase.value = 'running';

    try {
      const sourceKey = ONBOARDING_IMPORT_SOURCE_MAP[migrationPlatform.value];
      const result = sourceKey
        ? await runImporterWithProgress(sourceKey, {
            notebookName: state.evernoteNotebookName?.trim() || null,
          })
        : null;

      if (!result) return;

      state.migrationStatus = 'Securing assets…';
      try {
        await secureImportedAssets();
      } catch (e) {
        logger.warn('[onboarding] post-import asset re-encryption failed:', e);
      }

      state.migrationProgress = 100;
      state.migrationStatus =
        translations.value.onboarding?.allDone || 'All done!';
      state.migrationResult = result;
      state.migrationIssuesText = (result.errors || [])
        .map(
          (issue) =>
            `${issue.title || 'Untitled'}: ${issue.reason || 'Unknown error'}`,
        )
        .join('\n');
      state.migrationDone = true;
      importPhase.value = 'done';
    } catch (e) {
      state.error = e?.message || String(e);
      importPhase.value = 'confirm';
    } finally {
      state.migrating = false;
    }
  }

  async function handleLegacyPasswordSubmit(password) {
    state.legacyPasswordLoading = true;
    state.legacyPasswordError = '';
    let lockedCount = 0;

    try {
      const dir = getLegacyDir();
      if (!dir) {
        state.legacyHasLockedNotes = false;
        return { success: true, migratedCount: lockedCount };
      }

      legacyPassword = password;

      const validation = await validateLegacyLockedPassword(dir, password);
      lockedCount = validation?.count || 0;
      state.legacyHasLockedNotes = false;
      return { success: true, migratedCount: lockedCount };
    } catch (e) {
      logger.error('[onboarding] handleLegacyPasswordSubmit error:', e);
      legacyPassword = '';
      state.legacyPasswordError = e?.message || 'Incorrect password';
      return {
        success: false,
        migratedCount: lockedCount,
        error: state.legacyPasswordError,
      };
    } finally {
      state.legacyPasswordLoading = false;
    }
  }

  async function copyMigrationIssues() {
    if (!state.migrationIssuesText) return;
    try {
      await clipboard.writeText(state.migrationIssuesText);
    } catch (error) {
      state.error = error?.message || String(error);
    }
  }

  async function chooseSyncPath() {
    state.error = '';
    try {
      const {
        canceled,
        filePaths: [dir],
      } = await openDialog({
        title:
          translations.value.onboarding?.chooseSyncFolder ||
          'Choose a sync folder',
        properties: ['openDirectory'],
        useScopedStorage: true,
      });
      if (canceled || !dir) return;
      fresh.syncPath = dir;
      setDeclinedVaultJoin('').catch(() => {});
    } catch (error) {
      state.error = error?.message || String(error);
    }
  }

  function clearSyncPath() {
    fresh.syncPath = '';
  }

  async function completeAndOpenWorkspace() {
    if (state.openingWorkspace) return;
    state.error = '';
    state.openingWorkspace = true;
    try {
      await markOnboardingCompleted();

      try {
        await writeStoresFromWorkspace();
      } catch (e) {
        logger.warn('[onboarding] store hydration failed:', e);
      }

      try {
        const { startRustSync } = await import('@/utils/sync/rust-shim.js');
        await startRustSync();
      } catch {}

      kickRustSync();
      await router.replace('/');
    } catch (e) {
      state.error = e?.message || String(e);
    } finally {
      state.openingWorkspace = false;
      state.openingWorkspaceMessage = '';
    }
  }

  const prefersReducedMotion = () =>
    typeof window !== 'undefined' &&
    window.matchMedia?.('(prefers-reduced-motion: reduce)').matches;

  const timers = [];
  const delay = (fn, ms) => {
    const t = setTimeout(fn, ms);
    timers.push(t);
  };

  function launchConfetti() {
    if (prefersReducedMotion()) return;
    const colors = [
      '#FF4D6D',
      '#FFB000',
      '#FFD93D',
      '#3DDC97',
      '#4D96FF',
      '#9B5DE5',
      '#FFF',
      '#FF9A3C',
    ];
    const r = () => Math.random();
    confettiPieces.value = Array.from({ length: 42 }, (_, i) => {
      const side = i % 2 === 0 ? 'l' : 'r';
      return {
        id: `${Date.now()}-${i}`,
        style: {
          '--cw': `${8 + r() * 10}px`,
          '--ch': `${10 + r() * 16}px`,
          '--cc': colors[Math.floor(r() * colors.length)],
          '--cd': `${r() * 320}ms`,
          '--cdur': `${2400 + r() * 1000}ms`,
          '--cy': `${28 + r() * 44}vh`,
          '--cx': side === 'l' ? `${18 + r() * 40}vw` : `${-(18 + r() * 40)}vw`,
          '--co': `${3 + r() * 12}vw`,
          '--cr': `${280 + r() * 720}deg`,
          '--cbr': r() > 0.65 ? '999px' : `${2 + r() * 4}px`,
        },
      };
    });
    delay(() => {
      confettiPieces.value = [];
    }, 3800);
  }

  watch(step, async (next) => {
    if (next === 'finish') {
      finishIn.value = false;
      await nextTick();
      delay(() => {
        finishIn.value = true;
      }, 80);
      launchConfetti();
    }
  });

  onMounted(async () => {
    if (prefersReducedMotion()) {
      logoIn.value = textIn.value = ctaIn.value = true;
    } else {
      delay(() => {
        logoIn.value = true;
      }, ENTRANCE_DELAYS.logo);
      delay(() => {
        textIn.value = true;
      }, ENTRANCE_DELAYS.text);
      delay(() => {
        ctaIn.value = true;
      }, ENTRANCE_DELAYS.cta);
    }

    theme.loadTheme();

    try {
      await refreshStatus();
    } catch (e) {
      state.error = e?.message || String(e);
    } finally {
      state.loading = false;
    }
  });

  onUnmounted(() => timers.forEach(clearTimeout));

  const trackedSteps = computed(() =>
    activeFlow.value.filter((s) => s !== 'welcome' && s !== 'finish'),
  );

  const showStepProgress = computed(() =>
    trackedSteps.value.includes(step.value),
  );

  const currentStepNumber = computed(() => {
    const index = trackedSteps.value.indexOf(step.value);
    return index !== -1 ? index + 1 : 0;
  });

  const totalStepCount = computed(() => trackedSteps.value.length);

  const stepProgressPercent = computed(() =>
    totalStepCount.value > 0
      ? Math.round((currentStepNumber.value / totalStepCount.value) * 100)
      : 0,
  );

  return {
    step,
    importPhase,
    state,
    fresh,
    confettiPieces,
    logoIn,
    textIn,
    ctaIn,
    finishIn,
    migrationPlatform,
    customLegacyPath,
    customLegacyStatus,
    navDirection,

    logoUrl,
    isDark,

    isMobileRuntime,
    isMacOS,
    isCardStep,
    visiblePlatforms,
    migrationPlatformLabel,
    migrationSourceCopy,
    migrationWhatGetsCopied,
    migrationActionDisabled,
    migrationSourceBadge,
    migrationSourceBadgeClass,
    showLegacyLockedPrompt,

    goToStep,
    goToPreviousStep,
    goToNextStep,
    accountStepHasSyncChoice,
    completeAccountStep,
    skipFolderSync,
    syncLocationCopy,
    handlePrimaryContinue,
    skipImport,
    backToPick,
    selectImportSource,

    refreshStatus,
    runSelectedMigration,
    browseForPortableData,
    copyMigrationIssues,
    chooseSyncPath,
    clearSyncPath,
    completeAndOpenWorkspace,
    handleLegacyPasswordSubmit,

    encryptionPassword,
    encryptionConfirmPassword,
    encryptionPasswordError,
    encryptionPasswordLoading,
    setupEncryptionPassword,
    vaultJoinMode,
    localVaultExists,
    detectVaultJoin,
    adoptVaultPassword,

    trackedSteps,
    showStepProgress,
    currentStepNumber,
    totalStepCount,
    stepProgressPercent,
  };
}
