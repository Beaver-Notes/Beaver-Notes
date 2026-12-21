import { computed, ref } from 'vue';
import { useRouter } from 'vue-router';
import { useAccountStore } from '@/store/account';
import { useWorkspaceStore } from '@/store/workspace';
import { useSettingsStore } from '@/store/settings';
import { useSyncProgressStore } from '@/store/sync-progress';
import { useDialog } from '@/lib/dialog';
import { openDialog } from '@/lib/native/dialog';
import { usePaywall } from '@/utils/paywall';
import { PAID_FEATURES_ENABLED } from '@/utils/paid-features';
import { buildSyncGroups, isUniformCloudSync } from '@/lib/sync-mode';
import {
  ensureSyncParentFolderLoaded,
  setSyncParentFolder,
  syncParentFolderPath,
} from '@/lib/sync-preference';

// General -> Sync state. The mode comes from the plan resolver; the only
// stored sync preference is the Free folder parent.
export function useSyncSettings() {
  const accountStore = useAccountStore();
  const workspaceStore = useWorkspaceStore();
  const settingsStore = useSettingsStore();
  const syncProgressStore = useSyncProgressStore();
  const dialog = useDialog();
  const paywall = usePaywall();
  const router = useRouter();

  const keptLocalOnly = ref(false);

  // The sync path readers retry; a failed load must not break settings rendering.
  ensureSyncParentFolderLoaded().catch(() => {});

  const parentFolderPath = computed(
    () => syncParentFolderPath.value || '',
  );

  const legacySyncPath = computed(() => settingsStore.values.syncPath || '');

  const hasSyncFolder = computed(
    () => Boolean(parentFolderPath.value || legacySyncPath.value),
  );

  const displayFolderPath = computed(
    () => parentFolderPath.value || legacySyncPath.value,
  );

  const isAuthenticated = computed(() => accountStore.isAuthenticated);

  // A cloud account that lost its plan: pause, never convert the transport.
  const downgraded = computed(
    () =>
      !accountStore.isPaidPlan &&
      !parentFolderPath.value &&
      (settingsStore.values.syncTransport === 'cloud' ||
        syncProgressStore.attention?.status === 'plan-upgrade-required'),
  );

  const showDowngradeBanner = computed(
    () => downgraded.value && !keptLocalOnly.value,
  );

  const groups = computed(() =>
    buildSyncGroups({
      workspaces: workspaceStore.workspaces,
      organisations: accountStore.activeAccount?.organizations || [],
      accountPlan: accountStore.subscription?.plan,
      personalPaused: showDowngradeBanner.value,
    }),
  );

  const allCloud = computed(() => isUniformCloudSync(groups.value));

  const personalGroup = computed(
    () => groups.value.find((group) => group.kind === 'personal') || null,
  );

  const canChooseFolder = computed(
    () => personalGroup.value?.mode === 'folder' && !personalGroup.value?.paused,
  );

  function chooseParentFolder() {
    void (async () => {
      let picked;
      try {
        picked = await openDialog({
          title: 'Choose a folder for local sync',
          properties: ['openDirectory'],
          useScopedStorage: true,
        });
      } catch (err) {
        dialog.alert({
          title: 'Could not open the folder picker',
          body: err?.message || String(err),
          okText: 'Close',
        });
        return;
      }
      const dir = picked?.filePaths?.[0];
      if (picked?.canceled || !dir) return;

      // Never act on the pick alone: the user confirms where notes go.
      dialog.confirm({
        title: 'Set up local folder sync?',
        body: `Notes will sync to a Beaver workspace subfolder inside "${dir}". Nothing is uploaded to Beaver Sync.`,
        okText: 'Use this folder',
        cancelText: 'Cancel',
        onConfirm: async () => {
          try {
            await setSyncParentFolder(dir, {
              accountId: accountStore.activeAccountId,
            });
            keptLocalOnly.value = false;
            return true;
          } catch (err) {
            dialog.alert({
              title: 'Folder not usable',
              body: err?.message || String(err),
              okText: 'Close',
            });
            return false;
          }
        },
      });
    })();
  }

  function keepLocalOnly() {
    keptLocalOnly.value = true;
    syncProgressStore.dismissError();
  }

  function renew() {
    if (PAID_FEATURES_ENABLED) {
      paywall.open('sync');
      return;
    }
    router.push('/settings/account');
  }

  return {
    parentFolderPath,
    legacySyncPath,
    hasSyncFolder,
    displayFolderPath,
    isAuthenticated,
    downgraded,
    showDowngradeBanner,
    groups,
    allCloud,
    personalGroup,
    canChooseFolder,
    keptLocalOnly,
    chooseParentFolder,
    keepLocalOnly,
    renew,
  };
}
