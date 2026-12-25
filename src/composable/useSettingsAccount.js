import { computed, onMounted, ref } from 'vue';
import { useAccountStore } from '@/store/account';
import { PLAN_NAMES } from '@/lib/api/types';
import { DEFAULT_SERVER_URL, validateSetting } from '@/lib/settings-schema';
import { errorMessage } from '@/lib/tauri/errors';
import { useSettingsStore } from '@/store/settings';
import { useAccountAuth } from '@/composable/useAccountAuth';
import { updateUsername as apiUpdateUsername, getAccountDeletionPreview } from '@/lib/api/account';
import { useWorkspaceStore } from '@/store/workspace';
import { logger } from '@/utils/logger';
import { localNoteCount } from '@/utils/notes/local-note-count.js';
import { getWsSync } from '@/lib/sync/ws-sync.js';

export function useSettingsAccount({ dialog, translations }) {
  const accountStore = useAccountStore();
  const auth = useAccountAuth();

  const signInEmail = ref('');
  const signInPassword = ref('');
  const signUpUsername = ref('');
  const passkeyEmail = ref('');
  const showPasswordAuth = ref(false);
  const showServerUrlEditor = ref(false);
  const draftServerUrl = ref(accountStore.serverUrl);
  const deletingAccount = ref(false);
  const deletePassword = ref('');
  const deletionPreview = ref(null);
  const deletionChoices = ref({});
  const deletionLoading = ref(false);
  const editingUsername = ref(false);
  const draftUsername = ref('');
  const sessions = ref([]);
  const loadingSessions = ref(false);

  const defaultServerUrl = DEFAULT_SERVER_URL;

  function activeBaseUrl() {
    return accountStore.serverUrl;
  }

  function clearError() {
    accountStore.setError('');
  }

  function tpl(raw, params) {
    return Object.entries(params).reduce(
      (s, [k, v]) => s.replace(`{${k}}`, String(v)),
      raw,
    );
  }

  async function saveServerUrl() {
    const next = (draftServerUrl.value || '').trim() || defaultServerUrl;
    if (!validateSetting('beaverAccountServerUrl', next)) {
      accountStore.setError('Server URL must start with http:// or https://.');
      return;
    }
    accountStore.setError('');
    // Persist first: the runtime reads the settings store, so a rejected write
    // must not have moved the URL the API client and relay use.
    const settingsStore = useSettingsStore();
    try {
      await settingsStore.set('beaverAccountServerUrl', next);
    } catch (err) {
      const message = errorMessage(err) || 'Could not save the server URL.';
      accountStore.setError(message);
      logger.warn('[settings] account serverUrl save failed:', message);
      return;
    }
    const savedUrl = settingsStore.values.beaverAccountServerUrl;
    accountStore.setServerUrl(savedUrl);
    // The account record captured the old URL at sign-in and activateAccount
    // restores it on restart, which would 401 the account off the new server;
    // keep the per-account record in step. (No active account: the store
    // refuses the unknown id and only the install-level setting applies.)
    await accountStore
      .persistActiveAccount({
        id: accountStore.activeAccountId,
        serverUrl: savedUrl,
      })
      .catch((e) =>
        logger.warn('[settings] account serverUrl patch failed:', e)
      );
    showServerUrlEditor.value = false;
    // Restart the relay here: the socket already holds the old host, and
    // sign-in/onboarding only start it, so presence would stay on the old
    // server while REST moved. Not awaited — the settings click must not hang
    // on a reconnect.
    Promise.resolve()
      .then(() => {
        const wsSync = getWsSync();
        wsSync.stop();
        wsSync.start({ userInitiated: true });
      })
      .catch((e) => logger.warn('[settings] relay reconnect failed:', e));
  }

  function resetServerUrl() {
    draftServerUrl.value = defaultServerUrl;
  }

  // Auth attempts must land on the draft server, not the stored one: persist
  // it first (same dance as Onboarding) and abort on a rejected/invalid URL
  // so the error stays visible instead of signing in against the old host.
  async function ensureServerUrl() {
    const url = (draftServerUrl.value || '').trim();
    if (!url || url === accountStore.serverUrl) return true;
    await saveServerUrl();
    return !accountStore.error;
  }

  // Signing in is not enough to seed: a fresh device with a remote vault must
  // join it (enter the Notes password) before the vault key is loaded. The
  // join prompt is non-blocking, so seeding right after it started the seed
  // watcher while the vault was still locked and always timed out.
  async function seedIfVaultReady() {
    const { isKeyLoaded } = await import('@/utils/crypto/encryption.js');
    if (!isKeyLoaded()) return;
    try {
      await auth.triggerSeed();
    } catch (e) {
      logger.warn('[settings] account seed failed:', e);
    }
  }

  async function handleSignInWithPassword() {
    if (!(await ensureServerUrl())) return;
    clearError();
    if (!signInEmail.value?.trim() || !signInPassword.value) {
      accountStore.setError(
        translations.value.account?.emailPasswordRequired ||
          'Email and password are required.'
      );
      return;
    }
    try {
      await auth.signInWithPassword(
        signInEmail.value.trim(),
        signInPassword.value
      );
      signInPassword.value = '';
      if (accountStore.isAuthenticated) {
        if (await detectAndPromptVaultJoin()) {
          await seedIfVaultReady();
        }
      }
    } catch {
      // error already on the store
    }
  }

  async function handleSignUpWithPassword() {
    if (!(await ensureServerUrl())) return;
    clearError();
    if (!signInEmail.value?.trim() || !signInPassword.value) {
      accountStore.setError(
        translations.value.account?.emailPasswordRequired ||
          'Email and password are required.'
      );
      return;
    }
    try {
      await auth.signUpWithPassword(
        signInEmail.value.trim(),
        signInPassword.value,
        signUpUsername.value?.trim() || undefined
      );
      signInPassword.value = '';
      signUpUsername.value = '';
      if (accountStore.isAuthenticated) {
        if (await detectAndPromptVaultJoin()) {
          await seedIfVaultReady();
        }
      }
    } catch {
      // error already on the store
    }
  }

  async function handleSignInWithPasskey() {
    if (!(await ensureServerUrl())) return;
    clearError();
    try {
      await auth.signInWithPasskey(passkeyEmail.value?.trim() || null);
      if (accountStore.isAuthenticated) {
        if (await detectAndPromptVaultJoin()) {
          await seedIfVaultReady();
        }
      }
    } catch {
      // error already on the store
    }
  }

  async function handleSignUpWithPasskey() {
    if (!(await ensureServerUrl())) return;
    clearError();
    try {
      await auth.signUpWithPasskey(passkeyEmail.value?.trim() || null);
      if (accountStore.isAuthenticated) {
        if (await detectAndPromptVaultJoin()) {
          await seedIfVaultReady();
        }
      }
    } catch {
      // error already on the store
    }
  }

  async function detectAndPromptVaultJoin() {
    try {
      const { fetchCloudKeyParams, getFetchedCloudKeyParams } = await import('@/utils/sync/vault-key-params.js');
      const { hasRemoteVaultKeyParams, adoptVaultKey } = await import('@/utils/crypto/encryption.js');

      // Remote vault differs or no local manifest: never skip, wrong local key still re-imports.
      await fetchCloudKeyParams({ force: true }).catch((e) =>
        logger.warn('[settings] cloud key-params fetch failed:', e)
      );
      let hasVault;
      try {
        hasVault = await hasRemoteVaultKeyParams();
      } catch (e) {
        logger.warn('[settings] cloud vault detection failed:', e);
        return false;
      }

      if (hasVault) {
        dialog.confirm({
          title: translations.value.account?.vaultDetected || 'Vault detected',
          body: `A vault was found in your sync source. Your ${localNoteCount()} local note(s) will be added to it. A backup is saved first.`,
          icon: 'riShieldKeyholeLine',
          okText: translations.value.account?.importVault || 'Import',
          cancelText: translations.value.dialog?.cancel || 'Cancel',
          onConfirm: () => {
            dialog.prompt({
              title: translations.value.account?.vaultKeyTitle || 'Enter vault key',
              body: translations.value.account?.vaultKeyBody || 'Enter the vault key for the existing encrypted vault in your sync source.',
              icon: 'riLockLine',
              okText: translations.value.account?.importVault || 'Import',
              cancelText: translations.value.dialog?.cancel || 'Cancel',
              placeholder: translations.value.settings?.vaultKeyPlaceholder || 'Vault key',
              password: true,
              onConfirm: async (pass) => {
                if (!pass) {
                  dialog.alert({
                    title: translations.value.settings?.alertTitle || 'Alert',
                    body: translations.value.settings?.invalidPassword || 'Enter the vault key.',
                    okText: translations.value.dialog?.close || 'Close',
                  });
                  return;
                }
                try {
                  const fetched = getFetchedCloudKeyParams();
                  const res = await adoptVaultKey(pass, fetched?.paramsBlob);
                  if (!res.ok) {
                    dialog.alert({
                      title: translations.value.settings?.alertTitle || 'Alert',
                      body: res.error || 'Failed to import the vault. Check the password.',
                      okText: translations.value.dialog?.close || 'Close',
                    });
                    return;
                  }
                  dialog.alert({
                    title: translations.value.account?.vaultImported || 'Vault imported',
                    body: translations.value.account?.vaultImportedBody || 'The vault has been imported. The app will reload.',
                    okText: translations.value.dialog?.close || 'Close',
                    onConfirm: () => window.location.reload(),
                  });
                } catch (e) {
                  dialog.alert({
                    title: translations.value.settings?.alertTitle || 'Alert',
                    body: e?.message || 'Failed to import the vault.',
                    okText: translations.value.dialog?.close || 'Close',
                  });
                }
              },
            });
          },
        });
      } else {
        // A brand-new account has no vault in its sync source: create this
        // device's vault key now, with the onboarding's steps, or the account
        // can never change one and its next device has nothing to join (C-44).
        await promptCreateVaultKey();
      }
    } catch (e) {
      logger.warn('[auth] vault detection failed:', e);
      return false;
    }
    return true;
  }

  /**
   * Create the first vault key on a freshly signed-in account. The account has
   * no vault in its sync source, so the onboarding's steps run here: at least
   * eight characters, confirmed, then the account-scope copy is published so
   * this account's next device can join (C-44). Without this, "Change vault
   * key" has nothing to change and no account-scope row to rewrap.
   */
  async function promptCreateVaultKey() {
    const { isKeyLoaded, setupEncryption } = await import(
      '@/utils/crypto/encryption.js'
    );
    const { publishCloudKeyParams } = await import(
      '@/utils/sync/vault-key-params.js'
    );
    if (isKeyLoaded()) {
      // The device already holds this vault's key (its local notes are
      // encrypted with it): the account only lacks its own account-scope copy,
      // so publish that instead of asking for a key that already exists. This
      // is the row "Change vault key" later rewraps; without it the account
      // has nothing to change (C-44).
      const published = await publishCloudKeyParams({ force: true }).catch(
        () => false,
      );
      if (!published) {
        logger.warn(
          '[settings] account key params not published for a device that already holds the key',
        );
      }
      return;
    }

    const t = translations.value;
    const baseBody =
      t.account?.createVaultKeyBody ||
      'Choose a vault key for this account. It encrypts your notes and lets your other devices join.';
    const promptKey = (errorText = '') =>
      dialog.prompt({
        title: t.settings?.setPassphrase || 'Set a vault key',
        body: errorText ? `${baseBody}\n\n${errorText}` : baseBody,
        icon: 'riLockLine',
        okText: t.settings?.next || 'Next',
        cancelText: t.dialog?.cancel || 'Cancel',
        placeholder: t.settings?.vaultKeyPlaceholder || 'Vault key',
        password: true,
        onConfirm: async (vaultKey) => {
          if (!vaultKey) {
            promptKey(t.settings?.vaultKeyPlaceholder || 'Enter a vault key.');
            return;
          }
          if (vaultKey.length < 8) {
            promptKey(
              t.settings?.passwordTooShort ||
                'Vault key must be at least 8 characters.',
            );
            return;
          }
          dialog.prompt({
            title: t.settings?.confirmPassphrase || 'Confirm vault key',
            body:
              t.settings?.confirmPassphraseDesc || 'Enter the vault key again.',
            icon: 'riLockLine',
            okText: t.settings?.setPassword || 'Set vault key',
            cancelText: t.dialog?.cancel || 'Cancel',
            placeholder:
              t.settings?.confirmPassphrasePlaceholder || 'Confirm vault key',
            password: true,
            onConfirm: async (confirmKey) => {
              if (vaultKey !== confirmKey) {
                promptKey('Vault keys do not match.');
                return;
              }
              try {
                const result = await setupEncryption(vaultKey);
                if (!result.ok) {
                  dialog.alert({
                    title: t.settings?.alertTitle || 'Alert',
                    body: result.error || 'Failed to set up the vault key.',
                    okText: t.dialog?.close || 'Close',
                  });
                  return;
                }
              } catch (e) {
                dialog.alert({
                  title: t.settings?.alertTitle || 'Alert',
                  body: e?.message || 'Failed to set up the vault key.',
                  okText: t.dialog?.close || 'Close',
                });
                return;
              }
              const published = await publishCloudKeyParams({
                force: true,
              }).catch(() => false);
              dialog.alert({
                title: t.account?.vaultKeyCreated || 'Vault key set',
                body: published
                  ? t.account?.vaultKeyCreatedBody ||
                    'This account now has a vault key. Sync will use it from now on.'
                  : t.account?.vaultKeyCreatedLocalBody ||
                    'The vault key is set on this device but not in your account. Check that you are signed in and online.',
                okText: t.dialog?.close || 'Close',
              });
            },
          });
        },
      });

    promptKey();
  }

  async function handleSignOut() {
    clearError();
    // Team accounts: local-data isolation is an owner-controlled default, so
    // the per-user confirmation is skipped and sign-out proceeds directly.
    const isTeamAccount =
      accountStore.plan === PLAN_NAMES.TEAM ||
      accountStore.plan === PLAN_NAMES.ENTERPRISE;
    if (isTeamAccount) {
      try {
        await auth.signOut();
      } catch {
        // error already on the store
      }
      return;
    }

    // Signing out deletes nothing: `teardownLocalAccountState` clears only
    // memory and `clearAllAccountStorage` only the credentials, while every
    // workspace stays in `workspaces/<id>` and is read again on the next start.
    // The old copy said the device's local copy would be cleared, which is
    // false and made signing out look like a data loss (C-72).
    const localNotes = localNoteCount();
    const body =
      localNotes > 0
        ? tpl(
            translations.value.account?.signOutKeepBody ||
              'Signing out stops syncing. The {count} note(s) on this device stay here, and changes sync again when you sign back in.',
            { count: localNotes },
          )
        : translations.value.account?.signOutBody ||
          'You can sign back in at any time. Local notes stay on this device.';

    dialog.confirm({
      title: translations.value.account?.signOutTitle || 'Sign out?',
      body,
      okText: translations.value.account?.signOut || 'Sign out',
      cancelText: translations.value.dialog?.cancel || 'Cancel',
      okVariant: 'danger',
      icon: 'riLogoutBoxRLine',
      onConfirm: async () => {
        try {
          await auth.signOut();
        } catch {
          return false;
        }
        return true;
      },
    });
  }

  async function handleSignOutEverywhere() {
    clearError();
    dialog.confirm({
      title:
        translations.value.account?.signOutEverywhereTitle ||
        'Sign out everywhere?',
      body:
        translations.value.account?.signOutEverywhereBody ||
        'Revoke all other devices. This device stays signed in.',
      okText:
        translations.value.account?.signOutEverywhere || 'Sign out everywhere',
      cancelText: translations.value.dialog?.cancel || 'Cancel',
      okVariant: 'danger',
      icon: 'riShieldKeyholeLine',
      onConfirm: async () => {
        try {
          await auth.signOutEverywhere();
        } catch {
          return false;
        }
        return true;
      },
    });
  }

  function handleRevokeDevice(device) {
    clearError();
    const label = device?.label || device?.deviceId || 'this device';
    dialog.confirm({
      title: tpl(
        translations.value.account?.revokeDeviceTitle || 'Revoke {device}?',
        { device: label },
      ),
      body:
        translations.value.account?.revokeDeviceBody ||
        'The device is signed out and must sign in again. Notes stored locally on it are not deleted.',
      icon: 'riComputerLine',
      okText: translations.value.account?.revokeDevice || 'Revoke',
      cancelText: translations.value.dialog?.cancel || 'Cancel',
      okVariant: 'danger',
      onConfirm: async () => {
        try {
          await auth.revokeDevice(device.deviceId);
        } catch {
          // error already on the store
        }
      },
    });
  }

  function workspaceLabel(workspace) {
    const local = useWorkspaceStore().workspaces.find((w) => w.id === workspace.id);
    return local?.name || workspace.id;
  }

  function resetDeletionState() {
    deletingAccount.value = false;
    deletePassword.value = '';
    deletionPreview.value = null;
    deletionChoices.value = {};
    deletionLoading.value = false;
  }

  async function openDeleteAccount() {
    clearError();
    deletePassword.value = '';
    deletionPreview.value = null;
    deletionChoices.value = {};
    deletingAccount.value = true;
    deletionLoading.value = true;
    try {
      const preview = await getAccountDeletionPreview({ baseUrl: activeBaseUrl() });
      deletionPreview.value = preview;
      const choices = {};
      for (const workspace of preview.workspaces || []) {
        // Never preselect deleting notes: a workspace with no other member is
        // the only case where deletion is the sole possible action.
        choices[workspace.id] = workspace.members?.length ? '' : 'delete';
      }
      deletionChoices.value = choices;
    } catch (err) {
      accountStore.setError(
        err?.message ||
          translations.value.account?.deletionLoadError ||
          'Could not load deletion options.',
      );
      deletingAccount.value = false;
    } finally {
      deletionLoading.value = false;
    }
  }

  function cancelDeleteAccount() {
    resetDeletionState();
  }

  const deletionActions = computed(() => {
    const actions = [];
    for (const workspace of deletionPreview.value?.workspaces || []) {
      const choice = deletionChoices.value[workspace.id];
      if (!choice) return null;
      if (choice === 'delete') {
        actions.push({ workspaceId: workspace.id, action: 'delete' });
      } else {
        actions.push({ workspaceId: workspace.id, action: 'transfer', newOwnerId: choice });
      }
    }
    return actions;
  });

  const canConfirmDeleteAccount = computed(
    () =>
      Boolean(deletePassword.value) &&
      !deletionLoading.value &&
      Boolean(deletionPreview.value) &&
      !deletionPreview.value.pendingDeletion &&
      deletionActions.value !== null,
  );

  async function confirmDeleteAccount() {
    clearError();
    if (!deletePassword.value) {
      accountStore.setError(
        translations.value.account?.deletePasswordRequired ||
          'Enter your password to confirm.'
      );
      return;
    }
    if (!deletionPreview.value) {
      accountStore.setError(
        translations.value.account?.deletionLoadError ||
          'Could not load deletion options.',
      );
      return;
    }
    if (deletionPreview.value.pendingDeletion) {
      accountStore.setError(
        translations.value.account?.deletionPending ||
          'A deletion request is already pending for this account.',
      );
      return;
    }
    const actions = deletionActions.value;
    if (!actions) {
      accountStore.setError(
        translations.value.account?.deletionActionRequired ||
          'Choose what happens to each workspace you own.',
      );
      return;
    }
    try {
      await auth.deleteAccount(deletePassword.value, actions);
      resetDeletionState();
    } catch {
      // error already on the store
    }
  }

  function startEditUsername() {
    draftUsername.value = accountStore.profile?.username || '';
    editingUsername.value = true;
  }

  function cancelEditUsername() {
    editingUsername.value = false;
    draftUsername.value = '';
  }

  async function saveUsername() {
    const name = draftUsername.value.trim();
    if (!name) return;
    clearError();
    try {
      await apiUpdateUsername(name, { baseUrl: activeBaseUrl() });
      accountStore.setProfile({ ...accountStore.profile, username: name });
      editingUsername.value = false;
    } catch (err) {
      accountStore.setError(err?.message || 'Failed to update username');
    }
  }

  async function loadSessions() {
    loadingSessions.value = true;
    try {
      sessions.value = await auth.listActiveSessions();
    } catch {
      sessions.value = [];
    } finally {
      loadingSessions.value = false;
    }
  }

  function revokeSession(session) {
    const label =
      session?.deviceInfo?.label ||
      session?.userAgent ||
      translations.value.account?.unknownSession ||
      'Unknown session';
    dialog.confirm({
      title: tpl(
        translations.value.account?.revokeSessionTitle || 'Revoke {device}?',
        { device: label },
      ),
      body:
        translations.value.account?.revokeSessionBody ||
        'The session is signed out. Signing in again on that device creates a new session.',
      icon: 'riShieldKeyholeLine',
      okText: translations.value.account?.revokeSession || 'Revoke',
      cancelText: translations.value.dialog?.cancel || 'Cancel',
      okVariant: 'danger',
      onConfirm: async () => {
        try {
          await auth.revokeActiveSession(session.id);
          await loadSessions();
        } catch {
          // error already on the store
        }
      },
    });
  }

  const accountExportBusy = ref(false);
  const exportDialogOpen = ref(false);
  const exportWorkspaces = ref([]);
  const exportFormats = ref({
    markdown: true,
    json: true,
    html: false,
    backup: false,
  });
  const exportStatus = ref('');
  const exportSummary = ref(null);
  const exportReady = computed(
    () =>
      exportWorkspaces.value.some((workspace) => workspace.checked) &&
      Object.values(exportFormats.value).some(Boolean)
  );

  async function openAccountExport() {
    clearError();
    exportStatus.value = '';
    exportSummary.value = null;
    exportFormats.value = {
      markdown: true,
      json: true,
      html: false,
      backup: false,
    };
    let list = [];
    try {
      const { useWorkspaceStore } = await import('@/store/workspace');
      list = (useWorkspaceStore().workspaces || []).map((workspace) => ({
        id: workspace.id,
        name: workspace.name || workspace.id,
      }));
      if (!list.length) {
        const { listLocalWorkspaces } = await import('@/lib/native/workspaces');
        list = ((await listLocalWorkspaces()) || [])
          .filter((workspace) => workspace?.id)
          .map((workspace) => ({
            id: workspace.id,
            name: workspace.name || workspace.id,
          }));
      }
    } catch (err) {
      logger.warn('[settings] workspace list for export failed:', err?.message);
    }
    exportWorkspaces.value = list.map((workspace) => ({
      ...workspace,
      checked: true,
    }));
    exportDialogOpen.value = true;
  }

  const exportPhaseLabels = {
    reading: 'Reading notes…',
    server: 'Fetching account data…',
    backup: 'Creating backup…',
    building: 'Building archive…',
    writing: 'Saving archive…',
  };

  async function runAccountExport() {
    if (accountExportBusy.value || !exportReady.value) return;
    accountExportBusy.value = true;
    exportStatus.value = '';
    exportSummary.value = null;
    try {
      const { chooseAccountExportFolder, exportAccountDataToFolder } =
        await import('@/utils/export/account-export.js');
      const dir = await chooseAccountExportFolder(
        translations.value.account?.exportData || 'Export account data'
      );
      if (!dir) return;
      let activeWorkspaceId = '';
      try {
        const { useWorkspaceStore } = await import('@/store/workspace');
        activeWorkspaceId = useWorkspaceStore().activeId || '';
      } catch {
        // No workspace store: every workspace goes through the stored-meta path.
      }
      const summary = await exportAccountDataToFolder({
        dir,
        workspaceIds: exportWorkspaces.value
          .filter((workspace) => workspace.checked)
          .map((workspace) => workspace.id),
        workspaces: exportWorkspaces.value.map(({ id, name }) => ({ id, name })),
        formats: { ...exportFormats.value },
        baseUrl: activeBaseUrl(),
        activeWorkspaceId,
        onProgress: ({ phase }) => {
          exportStatus.value = exportPhaseLabels[phase] || 'Exporting…';
        },
      });
      exportSummary.value = summary;
      exportStatus.value = summary.skipped.length
        ? `Saved ${summary.fileName} with ${summary.skipped.length} item(s) skipped.`
        : `Saved ${summary.fileName}.`;
    } catch (err) {
      exportStatus.value =
        errorMessage(err) || err?.message || 'Failed to export account data';
      logger.warn('[settings] account export failed:', exportStatus.value);
    } finally {
      accountExportBusy.value = false;
    }
  }

  onMounted(() => {
    // Hydration runs in the auth composable's own onMounted; refresh the
    // profile when the settings page opens.
    if (accountStore.isAuthenticated) {
      auth.refreshProfile().catch(() => {});
    }
  });

  return {
    accountStore,
    signInEmail,
    signInPassword,
    signUpUsername,
    passkeyEmail,
    showPasswordAuth,
    showServerUrlEditor,
    draftServerUrl,
    defaultServerUrl,
    deletingAccount,
    deletePassword,
    deletionPreview,
    deletionChoices,
    deletionLoading,
    canConfirmDeleteAccount,
    workspaceLabel,
    saveServerUrl,
    resetServerUrl,
    ensureServerUrl,
    handleSignInWithPassword,
    handleSignUpWithPassword,
    handleSignInWithPasskey,
    handleSignUpWithPasskey,
    handleSignOut,
    handleSignOutEverywhere,
    handleRevokeDevice,
    openDeleteAccount,
    cancelDeleteAccount,
    confirmDeleteAccount,
    clearError,
    triggerSeed: auth.triggerSeed,
    editingUsername,
    draftUsername,
    startEditUsername,
    cancelEditUsername,
    saveUsername,
    sessions,
    loadingSessions,
    loadSessions,
    revokeSession,
    openAccountExport,
    runAccountExport,
    exportDialogOpen,
    exportWorkspaces,
    exportFormats,
    exportStatus,
    exportSummary,
    exportReady,
    accountExportBusy,
  };
}
