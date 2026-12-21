import { computed } from 'vue';
import { useAccountStore } from '@/store/account';
import { useSettingsStore } from '@/store/settings';
import { SYNC_TRANSPORT, normalizeSyncTransport, resolveSyncTransport } from '@/lib/api/types.js';
import { kickRustSync } from '@/utils/sync/rust-shim.js';

export function useSyncTransport() {
  const accountStore = useAccountStore();
  const settings = useSettingsStore();
  // What this install stored. It is a preference, not the answer: the plan
  // decides (see `transport`), so a stored "remote" cannot outlive the plan.
  // The settings schema stores the cloud choice as "cloud"; the sync engine
  // API calls the same transport "remote".
  const stored = computed(() => {
    const value = settings.values.syncTransport;
    return normalizeSyncTransport(
      value === 'cloud' ? SYNC_TRANSPORT.REMOTE : value
    );
  });

  // Folder sync is the free/anonymous transport. A paid account syncs to the
  // cloud even if a folder path is still stored on this install, so a paid
  // workspace can never ingest a folder that belongs to a free one.
  const transport = computed(() => resolveSyncTransport(accountStore.isPaidPlan));
  const isFolder = computed(() => transport.value === SYNC_TRANSPORT.FOLDER);
  const isRemote = computed(() => transport.value === SYNC_TRANSPORT.REMOTE);

  // Reflects live Yjs engine transports, derived from same state at sync time: never drifts.
  const description = computed(() => {
    const active = [];
    if (isFolder.value) active.push('folder');
    if (isRemote.value) active.push('remote');
    return {
      setting: transport.value,
      remoteReady: isRemote.value,
      canUseRemote: accountStore.isPaidPlan,
      active,
      plan: accountStore.subscription?.plan ?? null,
    };
  });

  const activeTransportNames = computed(() => {
    if (isFolder.value) return ['local'];
    return ['cloud'];
  });

  async function setTransport(value) {
    if (
      value !== SYNC_TRANSPORT.FOLDER &&
      value !== SYNC_TRANSPORT.REMOTE
    ) {
      return;
    }
    if (value === SYNC_TRANSPORT.FOLDER && accountStore.isPaidPlan) return;
    try {
      await settings.set(
        'syncTransport',
        value === SYNC_TRANSPORT.REMOTE ? 'cloud' : 'folder'
      );
    } catch (err) {
      console.warn('[sync] transport write failed:', err?.message || err);
      return;
    }
    if (accountStore.isAuthenticated) {
      kickRustSync();
    }
  }

  return {
    stored,
    transport,
    isFolder,
    isRemote,
    description,
    activeTransportNames,
    setTransport,
  };
}
