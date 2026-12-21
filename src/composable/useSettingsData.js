import { computed, onMounted, onUnmounted, reactive } from 'vue';
import { hexToBuf, base64ToBuf } from '@/utils/crypto/codec.js';
import { setSyncPath, getSyncPath } from '@/utils/sync/path.js';
import { logger } from '@/utils/logger';
import { localNoteCount } from '@/utils/notes/local-note-count.js';

import { openDialog, showMessage } from '@/lib/native/dialog';
import {
  getAppDirectory,
  getHelperPath,
  relaunchApp,
} from '@/lib/native/app';
import { exportBackup, importBackup } from '@/lib/native/backup';
import {
  getActiveLocalWorkspace,
  listLocalWorkspaces,
} from '@/lib/native/workspaces';
import { errorMessage, isError } from '@/lib/tauri/errors';
import { path } from '@/lib/tauri-bridge';
import {
  copyPath,
  readJson,
  removePath,
} from '@/lib/native/fs';
import { useSettingsStore } from '@/store/settings';
import { policyState } from '@/store/policy';
import { getEffectivePolicyValue, policyRestrictionHint } from '@/lib/policy-cache';
import { bindGlobalShortcuts } from '@/utils/ui/globalShortcuts.js';

import {
  clearAssetPassphrase,
  clearSecureBlob,
} from '@/lib/native/security.js';
import {
  adoptVaultKey,
  ensureKeyReadyForWrite,
  hasRemoteVaultKeyParams,
  reconcileFolderVault,
  setDeclinedVaultJoin,
  verifyPassphrase,
} from '@/utils/crypto/encryption.js';

import {
  ONBOARDING_LANGUAGE_CONFIG,
  getLanguageDirection,
} from '@/utils/i18n/languages.js';

async function decryptSettings(ciphertext, password) {
  const parsed = JSON.parse(ciphertext);
  if (parsed?.v !== 1) throw new Error('Unsupported format');
  const salt = hexToBuf(parsed.salt);
  const iv = hexToBuf(parsed.iv);
  const key = await crypto.subtle.importKey('raw', new TextEncoder().encode(password), 'PBKDF2', false, ['deriveKey']);
  const aesKey = await crypto.subtle.deriveKey(
    { name: 'PBKDF2', salt, iterations: 100000, hash: 'SHA-256' },
    key, { name: 'AES-GCM', length: 256 }, false, ['decrypt']
  );
  const pt = await crypto.subtle.decrypt({ name: 'AES-GCM', iv }, aesKey, base64ToBuf(parsed.cipher));
  return new TextDecoder().decode(pt);
}

export function useSettingsData({
  dialog,
  folderStore,
  noteStore: _noteStore,
  storage: _storage = null,
  translations,
}) {

  const storage = _storage;
  let _unregSettingsShortcuts;

  const settingsStore = useSettingsStore();
  const languages = Object.entries(ONBOARDING_LANGUAGE_CONFIG).map(
    ([code, { name }]) => ({
      code,
      name,
    })
  );

  // No copies: values stay reactive on the Pinia store; syncPath is a store
  // value read through getSyncPath and written only through setSyncPath.
  const state = reactive({
    get syncPath() {
      return settingsStore.values.syncPath;
    },
    lastUpdated: null,
  });

  const defaultPath = computed(() => settingsStore.values.syncPath);

  const persistedSetting = (key) => (value) => {
    void settingsStore.set(key, value).catch((err) =>
      console.warn('[settings] write failed:', err?.message || err),
    );
  };

  const storeSetting = (key) =>
    computed({
      get() {
        return settingsStore.values[key];
      },
      set: persistedSetting(key),
    });

  const advancedSettings = storeSetting('advancedSettings');
  const spellcheckEnabled = storeSetting('spellcheckEnabled');
  const selectedFont = storeSetting('selectedFont');
  const selectedLanguage = storeSetting('selectedLanguage');
  // Direction is derived from the language; `directionPreference` is ignored
  // and never written to disk.
  const directionPreference = computed(() =>
    getLanguageDirection(settingsStore.values.selectedLanguage),
  );

  const collapsibleHeading = computed({
    get() {
      return settingsStore.values.collapsibleHeading;
    },
    set: persistedSetting('collapsibleHeading'),
  });

  const openLastEdited = computed({
    get() {
      return settingsStore.values.openLastEdited;
    },
    set: persistedSetting('openLastEdited'),
  });

  const soundsEnabled = computed({
    get() {
      return settingsStore.values.soundsEnabled;
    },
    set: persistedSetting('soundsEnabled'),
  });

  const spotlightEnabled = computed({
    get() {
      return settingsStore.values.spotlightEnabled;
    },
    set: persistedSetting('spotlightEnabled'),
  });

  const openAfterCreation = computed({
    get() {
      return settingsStore.values.openAfterCreation;
    },
    set: persistedSetting('openAfterCreation'),
  });

  const todayDateFormat = storeSetting('todayDateFormat');
  const timeFormat = storeSetting('timeFormat');
  const hasSyncFolder = computed(() => Boolean(state.syncPath?.trim()));

  const dateFormats = [
    { value: 'DD-MM-YYYY', label: '17-02-2026 (DD-MM-YYYY)' },
    { value: 'MM-DD-YYYY', label: '02-17-2026 (MM-DD-YYYY)' },
    { value: 'YYYY-MM-DD', label: '2026-02-17 (ISO)' },
    { value: 'DD/MM/YYYY', label: '17/02/2026 (European)' },
    { value: 'MM/DD/YYYY', label: '02/17/2026 (US)' },
    { value: 'D MMM YYYY', label: '17 Feb 2026' },
    { value: 'MMMM D, YYYY', label: 'February 17, 2026' },
  ];

  const timeFormats = [
    { value: 'HH:mm', label: '14:35 (24h)' },
    { value: 'hh:mm A', label: '02:35 PM (12h)' },
    { value: 'HH:mm:ss', label: '14:35:20' },
  ];

  function showAlert(message, options = {}) {
    showMessage({
      type: 'error',
      title: translations.value.settings.alertTitle || 'Alert',
      message,
      ...options,
    });
  }

  function showDialogAlert(message) {
    dialog.alert({
      title: translations.value.settings.alertTitle || 'Alert',
      body: message,
      okText: translations.value.dialog?.close || 'Close',
    });
  }

  async function getEffectiveAppDirectory() {
    const directory = await getAppDirectory();
    return typeof directory === 'string' ? directory.trim() : '';
  }

  async function makeBackupStaging() {
    return path.join(
      await getHelperPath('temp'),
      `beaver-backup-${Date.now()}`
    );
  }

  function isScopedPath(value) {
    return String(value || '').startsWith('scoped:');
  }

  // Returns the workspace ids to include, `null` to let the backend export the
  // active workspace, or `undefined` when the user cancelled the selector.
  async function exportWorkspaceChoices() {
    let workspaces = [];
    try {
      const list = await listLocalWorkspaces();
      if (Array.isArray(list)) workspaces = list.filter((w) => w?.id);
    } catch {
      workspaces = [];
    }

    if (workspaces.length <= 1) {
      let active = workspaces[0]?.id;
      if (!active) {
        try {
          active = (await getActiveLocalWorkspace())?.id;
        } catch {
          active = '';
        }
      }
      return active ? [active] : null;
    }

    return new Promise((resolve) => {
      let settled = false;
      const finish = (value) => {
        if (!settled) {
          settled = true;
          resolve(value);
        }
      };
      dialog.select({
        title:
          translations.value.settings?.exportWorkspacesTitle || 'Export backup',
        body:
          translations.value.settings?.exportWorkspacesBody ||
          'Choose which workspaces to include in this backup.',
        choices: workspaces.map((w) => ({
          value: w.id,
          label: w.name || w.id,
        })),
        defaultValues: workspaces.map((w) => w.id),
        allLabel:
          translations.value.settings?.exportWorkspacesAll || 'All workspaces',
        okText: translations.value.settings?.export || 'Export',
        cancelText: translations.value.dialog?.cancel || 'Cancel',
        onCancel: () => finish(undefined),
        onConfirm: (selected) =>
          finish(
            Array.isArray(selected) && selected.length ? selected : undefined
          ),
      });
    });
  }

  async function exportData(selectedWorkspaces) {
    if (getEffectivePolicyValue(policyState.effective, 'security.allowExport') === false) {
      showAlert(
        policyRestrictionHint(policyState.effective, 'security.allowExport', 'export is disabled.')
      );
      return;
    }
    try {
      const workspaces =
        selectedWorkspaces ?? (await exportWorkspaceChoices());
      if (workspaces === undefined) return;

      const { canceled, filePaths } = await openDialog({
        title: translations.value.settings.exportData,
        properties: ['openDirectory'],
        useScopedStorage: true,
      });

      if (canceled || !filePaths?.length) return;

      const { default: dayjs } = await import('@/lib/dayjs');
      const folderName = dayjs().format('[Beaver Notes] YYYY-MM-DD');
      const folderPath = path.join(filePaths[0], folderName);

      if (isScopedPath(filePaths[0])) {
        const staging = await makeBackupStaging();
        const stagedFolder = path.join(staging, folderName);
        await exportBackup(stagedFolder, workspaces);
        try {
          await copyPath(stagedFolder, folderPath);
        } finally {
          await removePath(staging).catch(() => {});
        }
      } else {
        await exportBackup(folderPath, workspaces);
      }

      if (!folderPath.includes('gvfs')) {
        showDialogAlert(
          `${translations.value.settings.exportMessage}"${folderName}"`
        );
      }
    } catch (error) {
      console.error(error);
      showAlert(errorMessage(error));
    }
  }

  async function mergeImportedData(data) {
    try {

      const lockedIds = new Set([
        ...Object.entries(data.lockStatus ?? {})
          .filter(([, v]) => v === 'locked')
          .map(([k]) => k),
        ...Object.entries(data.isLocked ?? {})
          .filter(([, v]) => v === true)
          .map(([k]) => k),
      ]);
      if (lockedIds.size && data.notes) {
        for (const id of lockedIds) {
          if (data.notes[id]) data.notes[id].isLocked = true;
        }
      }

      const keys = [
        { key: 'notes', dfData: {} },
        { key: 'labels', dfData: [] },
        { key: 'folders', dfData: {} },
      ];

      if (storage) {

        for (const { key, dfData } of keys) {
          const currentData = await storage.get(key, dfData);
          const importedData = data[key] ?? dfData;
          const mergedData =
            key === 'labels'
              ? [...new Set([...currentData, ...importedData])]
              : { ...currentData, ...importedData };

          await storage.set(key, mergedData);
        }
        await folderStore.retrieve();
      } else {

        if (Array.isArray(data.labels) && data.labels.length) {
          try {
            const { useLabelStore } = await import('@/store/label');
            const labelStore = useLabelStore();
            for (const label of data.labels) {
              if (label && !labelStore.data.includes(label)) await labelStore.add(label);
            }
          } catch {}
        }
        if (data.folders && typeof data.folders === 'object') {
          const { syncFolder } = await import('@/lib/yjs/workspace-doc.js');
          for (const folder of Object.values(data.folders)) {
            if (!folder?.id || folderStore.data[folder.id]) continue;
            folderStore.data[folder.id] = folder;
            try {
              syncFolder(folder);
            } catch {}
          }
          try {
            folderStore._rebuildIndex?.();
          } catch {}
        }
      }

      if (data.notes) {
        try {
          const { syncNoteMeta } = await import('@/lib/yjs/workspace-doc.js');
          for (const note of Object.values(data.notes)) {
            if (note?.id) syncNoteMeta(note);
          }
        } catch {}
      }
    } catch (error) {
      console.error(error);
    }
  }

  async function runBackupImport(dirPath, vaultKey) {
    if (isScopedPath(dirPath)) {
      const staging = await makeBackupStaging();
      try {
        await copyPath(dirPath, staging);
        return vaultKey
          ? await importBackup(staging, vaultKey)
          : await importBackup(staging);
      } finally {
        await removePath(staging).catch(() => {});
      }
    }
    return vaultKey ? importBackup(dirPath, vaultKey) : importBackup(dirPath);
  }

  // Shown only when the backup's payloads do not decrypt with this device's
  // current vault key. The source vault key is the same kind of secret used
  // everywhere else — never a separate "backup password".
  function promptForBackupVaultKey(dirPath) {
    dialog.prompt({
      title: translations.value.settings?.password || 'Vault key',
      body:
        translations.value.settings?.backupDifferentVaultKey ||
        'This backup was made with a different vault key — enter it to import.',
      password: true,
      placeholder: translations.value.settings?.vaultKeyPlaceholder || 'Vault key',
      okText: translations.value.settings.import,
      cancelText: translations.value.dialog?.cancel || 'Cancel',
      onConfirm: async (vaultKey) => {
        if (!vaultKey) {
          showAlert(translations.value.settings.invalidPassword);
          return false;
        }
        try {
          await runBackupImport(dirPath, vaultKey);
        } catch (error) {
          console.error(error);
          showAlert(
            isError(error, 'WrongPassword')
              ? translations.value.settings?.wrongBackupVaultKey ||
                  'Wrong vault key. Enter the vault key this backup was made with.'
              : errorMessage(error)
          );
          return false;
        }
        await relaunchApp();
        return true;
      },
    });
  }

  async function importData() {
    try {
      const appDirectory = await getEffectiveAppDirectory();
      const {
        canceled,
        filePaths: [dirPath],
      } = await openDialog({
        title: translations.value.settings.importData,
        properties: ['openDirectory'],
        useScopedStorage: true,
      });

      if (canceled || !dirPath) return;

      let legacy;
      try {
        legacy = await readJson(path.join(dirPath, 'data.json'));
      } catch {
        legacy = null;
      }
      if (legacy && !legacy.data) {
        showAlert(translations.value.settings.invalidData);
        return;
      }

      if (!legacy) {
        dialog.confirm({
          title: translations.value.settings.importData,
          body:
            translations.value.settings.importReplaceWarning ||
            'Importing this backup will REPLACE all data on this device.',
          okText: translations.value.settings.import,
          cancelText: translations.value.dialog?.cancel || 'Cancel',
          okVariant: 'danger',
          onConfirm: async () => {
            try {
              await runBackupImport(dirPath);
            } catch (error) {
              if (isError(error, 'VaultKeyRequired')) {
                promptForBackupVaultKey(dirPath);
                return true;
              }
              console.error(error);
              showAlert(errorMessage(error));
              return false;
            }
            await relaunchApp();
            return true;
          },
        });
        return;
      }

      let { data } = legacy;

      const finishImport = async (result) => {
        await mergeImportedData(result);

        await ensureKeyReadyForWrite();
        await copyPath(
          path.join(dirPath, 'assets'),
          path.join(appDirectory, 'assets')
        );
      };

      dialog.prompt({
        title: translations.value.settings.inputPassword,
        body:
          translations.value.settings?.backupPasswordPrompt ||
          'This is a legacy backup. Enter the password set when it was exported.',
        okText: translations.value.settings.import,
        cancelText: translations.value.settings.cancel,
        placeholder:
          translations.value.settings?.backupPasswordPlaceholder ||
          'Backup password',
        password: true,
        onConfirm: async (pass) => {
          if (!pass) {
            showAlert(translations.value.settings.invalidPassword);
            return false;
          }

          if (typeof data === 'string') {
            try {
              const result = await decryptSettings(data, pass);
              await finishImport(JSON.parse(result));
            } catch {
              showAlert(
                translations.value.settings.wrongBackupPassword ||
                  'Wrong backup password'
              );
              return false;
            }
            return true;
          }

          const verification = await verifyPassphrase(pass);
          if (!verification.ok) {
            showAlert(
              translations.value.settings.wrongWorkspacePassphrase ||
                verification.error ||
                translations.value.settings.invalidPassword
            );
            return false;
          }

          try {
            await finishImport(data);
          } catch {
            showAlert(
              translations.value.settings.wrongWorkspacePassphrase ||
                translations.value.settings.invalidPassword
            );
            return false;
          }
          return true;
        },
      });
    } catch (error) {
      console.error(error);
    }
  }

  async function chooseDefaultPath() {
    try {
      const {
        canceled,
        filePaths: [dir],
      } = await openDialog({
        title: translations.value.settings.selectPath,
        properties: ['openDirectory'],
        useScopedStorage: true,
      });

      if (canceled || !dir) return;
      try {
        // Native path approval happens in the store's storage_set adapter; a
        // refusal rejects here and leaves the stored path unchanged.
        await setSyncPath(dir);
      } catch (error) {
        console.error(error);
        showAlert(errorMessage(error));
        return;
      }

      try {
        const { startRustSync } = await import('@/utils/sync/rust-shim.js');
        await startRustSync();
      } catch {}

      detectVaultAndSync(dir).catch((error) => {
        console.error(error);
      });
    } catch (error) {
      console.error(error);
      showAlert(errorMessage(error));
    }
  }

  async function detectVaultAndSync(dir) {
    try {
      const { kickRustSync } = await import('@/utils/sync/rust-shim.js');
      let hasRemoteVault;
      try {
        hasRemoteVault = await hasRemoteVaultKeyParams();
      } catch (e) {
        logger.warn('[settings] vault detection failed:', e);
        dialog.alert({
          title: translations.value.settings?.alertTitle || 'Alert',
          body:
            translations.value.settings?.vaultDetectFailed ||
            'Could not check the sync folder for an existing vault. Sync was not started.',
          okText: translations.value.dialog?.close || 'Close',
        });
        return;
      }
      if (hasRemoteVault) {

        setDeclinedVaultJoin(dir).catch(() => {});
        dialog.prompt({
          title: translations.value.settings?.vaultDetected || 'Vault detected',
          body:
            `This folder holds an existing encrypted vault. Importing merges this device's notes into it: ${localNoteCount()} local note(s) are re-encrypted with the vault key and kept. A backup is saved first. Enter the vault key to import it.`,
          password: true,
          onConfirm: async (pass) => {
            if (!pass) return;
            try {
              const res = await adoptVaultKey(pass);
              if (!res.ok) {
                dialog.alert({
                  title: translations.value.settings?.alertTitle || 'Alert',
                  body: res.error || 'Failed to import the vault. Check the password.',
                  okText: translations.value.dialog?.close || 'Close',
                });
                return;
              }
            } catch (e) {
              dialog.alert({
                title: translations.value.settings?.alertTitle || 'Alert',
                body: e?.message || 'Failed to import the vault.',
                okText: translations.value.dialog?.close || 'Close',
              });
              return;
            }
            kickRustSync();
          },
        });
        return;
      }
      await reconcileFolderVault();
      kickRustSync();
    } catch (error) {
      console.error(error);
    }
  }

  async function clearPath() {
    try {
      await setSyncPath('');
    } catch (error) {
      console.error(error);
      showAlert(errorMessage(error));
    }
  }

  async function nukeAppDebugOnly() {
    if (!import.meta.env.DEV) {
      return;
    }

    dialog.confirm({
      title: translations.value.settings?.debugResetApp || 'Debug reset app?',
      body: translations.value.settings?.debugResetDescription || 'This will permanently delete local notes, folders, labels, settings, cached encryption keys, and local asset files on this device, then relaunch the app into a fresh state.',
      okText: translations.value.settings?.debugNukeApp || 'Nuke app',
      cancelText: translations.value.dialog?.cancel || 'Cancel',
      okVariant: 'danger',
      onConfirm: async () => {
        try {
          const appDirectory = await getEffectiveAppDirectory().catch(() => '');

          const cleanupPaths = [
            appDirectory ? path.join(appDirectory, 'assets') : '',
            appDirectory ? path.join(appDirectory, 'app-crypto') : '',
          ].filter(Boolean);

          const { backend } = await import('@/lib/tauri-bridge');
          await Promise.allSettled([
              ...cleanupPaths.map((targetPath) => removePath(targetPath)),
              backend.invoke('storage:clear', { name: 'data' }),
              backend.invoke('storage:clear', { name: 'settings' }),
              clearSecureBlob('encryptionPassphraseBlob'),
              clearAssetPassphrase(),
              setSyncPath(''),
            ]);

          localStorage.clear();
          sessionStorage.clear();

          if (import.meta.env.DEV) {
            window.location.reload();
            return;
          }
          await relaunchApp();
        } catch (error) {
          console.error('Error nuking app in debug mode:', error);
          showAlert('Debug reset failed. Check the console for details.');
          return false;
        }
      },
    });
  }

  // v-model's store-backed computed setter persists the value; the store's
  // `spellcheckEnabled` effect applies DOM spellcheck only after SQLite succeeds.
  const toggleAdvancedSettings = () => {};

  const updateLanguage = (languageCode = settingsStore.values.selectedLanguage) => {
    // The store's selectedLanguage effect applies DOM lang/dir, dayjs and the
    // native menu. No directionPreference row is written.
    return settingsStore.set('selectedLanguage', languageCode).catch((err) =>
      logger.warn('[settings] language write failed:', err?.message || err),
    );
  };

  const saveTodayDateFormat = (value = todayDateFormat.value) => {
    if (String(value ?? '').trim() === '') {
      todayDateFormat.value = 'DD-MM-YYYY';
    }
  };

  const saveTimeFormat = (value = timeFormat.value) => {
    if (String(value ?? '').trim() === '') {
      timeFormat.value = 'HH:mm';
    }
  };

  onMounted(() => {
    void (async () => {
      // Warm the store-backed path; state.syncPath reads live store values.
      await getSyncPath();
    })().catch((err) =>
      logger.warn('[settings] sync path read failed:', err?.message || err),
    );
  });

  onMounted(() => {
    _unregSettingsShortcuts = bindGlobalShortcuts({
      'mod+s': importData,
      'mod+shift+e': exportData,
    });
  });
  onUnmounted(() => _unregSettingsShortcuts?.());

  return {
    LANGUAGE_CONFIG: ONBOARDING_LANGUAGE_CONFIG,
    getLanguageDirection,
    state,
    defaultPath,
    advancedSettings,
    spellcheckEnabled,
    selectedFont,
    selectedLanguage,
    directionPreference,
    languages,
    collapsibleHeading,
    openLastEdited,
    openAfterCreation,
    todayDateFormat,
    timeFormat,
    dateFormats,
    timeFormats,
    hasSyncFolder,
    exportData,
    importData,
    chooseDefaultPath,
    clearPath,
    nukeAppDebugOnly,

    toggleAdvancedSettings,
    updateLanguage,
    saveTodayDateFormat,
    saveTimeFormat,
    showAlert,
    showDialogAlert,
    getEffectiveAppDirectory,
    soundsEnabled,
    spotlightEnabled,
  };
}
