import { ref, computed, reactive } from 'vue';
import { useAccountStore } from '@/store/account';
import {
  getWorkspaces as apiGetWorkspaces,
  createWorkspace as apiCreateWorkspace,
  renameWorkspace as apiRenameWorkspace,
  updateWorkspaceDecoration as apiUpdateWorkspaceDecoration,
  deleteWorkspace as apiDeleteWorkspace,
  addMember as apiAddMember,
  removeMember as apiRemoveMember,
  joinWorkspace as apiJoinWorkspace,
  listMyPendingWorkspaceRequests as apiListMyPendingWorkspaceRequests,
  getWorkspacePublicKeys as apiGetWorkspacePublicKeys,
  requestWorkspaceKey as apiRequestWorkspaceKey,
  listWorkspaceKeyRequests as apiListWorkspaceKeyRequests,
  recoverWorkspaceKeyHex as apiRecoverWorkspaceKeyHex,
  recoverWorkspaceKeyFromRecord as apiRecoverWorkspaceKeyFromRecord,
  getWorkspaceKeyRecord as apiGetWorkspaceKeyRecord,
  provisionWorkspaceKey as apiProvisionWorkspaceKey,
  publishWorkspaceVaultKeys as apiPublishWorkspaceVaultKeys,
  getCachedWorkspaceKey,
  getCachedWorkspacePreviousKeys,
} from '@/lib/api/workspaces';
import { normalizeWorkspaceList } from '@/lib/api/types';
import { useStorage } from '@/lib/storage';
import { useWorkspaceStore } from '@/store/workspace';
import { getActiveAccountId, listAccounts } from '@/lib/accounts-index';
import { runWorkspaceActivation } from '@/lib/workspace-activation';
import { autoWrapOrganizationKeysForActiveAccount } from '@/lib/org-key-auto-wrap';
import {
  autoRotateWorkspaceKeys,
  resetWorkspaceKeyRotationState,
} from '@/lib/workspace-key-rotation';

const workspaces = ref([]);
const activeId = ref(null);
const loading = ref(false);
const error = ref('');
// The caller's own outstanding require-approval join requests, so the switcher
// can show "Awaiting owner approval" rows.
const pendingRequests = ref([]);
// ponytail: Set tracks terminal unwrap/provision failures to prevent infinite retry; cleared on success, retry, or new workspace list. Reactive so the settings notice can surface it.
const provisionFailures = reactive(new Set());
// Same-account retryable misses: this device has no usable envelope yet but a
// later fetch may (vault unlock, late envelope). Surfaces not-synced without
// arming the terminal skip, so the next pass re-fetches instead of no-op'ing.
const provisionPending = reactive(new Set());
// Devices whose public key changed since we first saw it (TOFU). We refuse to
// share the workspace key with them; persisted so the settings notice can say
// so instead of only logging.
const refusedDeviceKeys = reactive(new Set());
// Workspaces whose key this device could not recover and for which a key
// request was queued. One request per workspace per session: the server
// dedupes by (account, device) and clears it when an envelope lands, and the
// normal workspace fetch cadence retries a failed ask. No timer, no loop.
const waitingForKeyIds = reactive(new Set());
const keyRequestsSent = new Set();
// Holder-side pending requests by workspace id, as the server returned them.
// A request stays here until the server clears it (provisioned pair, removal,
// rotation), so a device with no public key stays visible instead of vanishing.
const pendingKeyRequests = reactive(new Map());

let fetchController = null;
let fetchInFlight = null;
let lastFetchBaseUrl = '';
let lastFetchAccountId = '';
let lastFetchSettledAt = 0;

/**
 * Drop every list this module holds in memory. An account switch must not let
 * the leaving account's workspace rows paint for the arriving one; the arriving
 * account fetches its own list afterwards.
 */
export function resetWorkspaceModuleState() {
  workspaces.value = [];
  activeId.value = null;
  pendingRequests.value = [];
  provisionFailures.clear();
  provisionPending.clear();
  refusedDeviceKeys.clear();
  waitingForKeyIds.clear();
  keyRequestsSent.clear();
  pendingKeyRequests.clear();
  resetWorkspaceKeyRotationState();
  fetchController = null;
  fetchInFlight = null;
  lastFetchBaseUrl = '';
  lastFetchAccountId = '';
  lastFetchSettledAt = 0;
}

// Used by an in-place account restore after reset dropped the module lists: the
// caller already fetched this account's workspaces in the same switch, so keep
// that snapshot instead of issuing a second identical GET on workspace init.
export function restoreWorkspaceModuleState(list, { baseUrl = '', accountId = null } = {}) {
  workspaces.value = Array.isArray(list) ? list.map((ws) => ({ ...ws })) : [];
  error.value = '';
  lastFetchBaseUrl = baseUrl || '';
  lastFetchAccountId = accountId || getActiveAccountId() || '';
  lastFetchSettledAt = Date.now();
}

/**
 * The account a workspace belongs to, for the switcher's grouping. A note
 * shared to us by single-note invite lives under whichever account is active,
 * so an unlisted workspace falls back to the active account rather than none.
 */
export function findWorkspaceAccount(workspaceId) {
  const owner = listAccounts().find((account) =>
    (account.workspaces || []).some((ws) => ws.id === workspaceId),
  );
  return owner?.id ?? getActiveAccountId();
}

export function computeRemovedSharedWorkspaces(localWorkspaces, backendWorkspaces) {
  const backendIds = new Set((backendWorkspaces || []).map((w) => w.id));
  return (localWorkspaces || [])
    .filter(
      (w) =>
        (w.workspaceType === 'shared' || Boolean(w.orgId)) &&
        w.cloudSync &&
        !backendIds.has(w.id),
    )
    .map((w) => w.id);
}

async function reconcileRemovedSharedWorkspaces(backendWorkspaces) {
  try {
    const { listLocalWorkspaces, detachLocalWorkspace } = await import('@/lib/native/workspaces');
    const localWorkspaces = (await listLocalWorkspaces().catch(() => [])) || [];
    const removed = computeRemovedSharedWorkspaces(localWorkspaces, backendWorkspaces);
    if (removed.length === 0) return;

    // A list miss is not proof of deletion: a partial or transient `/workspaces`
    // response (org change, plan blip, pagination) must never destroy local
    // notes. Detach instead of delete — the workspace keeps its directory and
    // notes, just stops being treated as a cloud mirror, and re-attaches
    // automatically if the backend lists it again. Intentional user deletion
    // goes through `deleteWorkspace`, which removes the local mirror only after
    // the server confirms the delete.
    //
    // The one case that is not a list miss is a removal the server confirms on
    // its own route: a member dropped from a workspace (or an organisation) is
    // answered 403/404 there while the workspace still exists, and the server
    // has already deleted that account's key envelopes. Keeping the key here
    // would leave the notes readable on a device that lost access, so a
    // confirmed revocation forgets the key and retires the copy instead.
    for (const id of removed) {
      try {
        const revoked = await isWorkspaceAccessRevoked(id);
        if (revoked) {
          await forgetRevokedWorkspace(id);
          continue;
        }
        await detachLocalWorkspace(id);
      } catch (err) {
        console.warn(
          `[useCloudWorkspaces] could not detach removed shared workspace ${id}:`,
          err?.message || err
        );
      }
    }
  } catch (err) {
    console.warn('[useCloudWorkspaces] local workspace reconciliation skipped:', err);
  }
}

/**
 * Ask the server whether this account still belongs to a workspace that the
 * list no longer mentions. A 403/404 is an answer; a network failure is thrown,
 * and the caller keeps the workspace as a mere detach (never a revocation).
 */
async function isWorkspaceAccessRevoked(workspaceId) {
  try {
    await apiGetWorkspacePublicKeys(workspaceId, { baseUrl: useAccountStore().serverUrl });
    return false;
  } catch (err) {
    const status = err?.status;
    return status === 403 || status === 404;
  }
}

// The notes stay on disk (a revoked member may need their own copy as evidence),
// but the key goes: the sealed payloads become unreadable, and the workspace
// leaves the switcher the same way a moved copy does. Reversible only while the
// kept copy exists, which is the ten-day window.
async function forgetRevokedWorkspace(workspaceId) {
  try {
    const { forgetCachedWorkspaceKey } = await import('@/lib/api/workspaces');
    forgetCachedWorkspaceKey(workspaceId);
  } catch (err) {
    console.warn('[useCloudWorkspaces] could not forget a revoked workspace key:', err);
  }
  try {
    const { detachLocalWorkspace, archiveLocalWorkspace, getActiveLocalWorkspace } =
      await import('@/lib/native/workspaces');
    // Archive refuses the active workspace; detaching first is what the archive
    // path expects, and the active one is moved away by the account switch that
    // follows a revocation anyway.
    await detachLocalWorkspace(workspaceId);
    const active = await getActiveLocalWorkspace().catch(() => null);
    if (active?.id !== workspaceId) await archiveLocalWorkspace(workspaceId);
  } catch (err) {
    console.warn(
      `[useCloudWorkspaces] could not retire revoked workspace ${workspaceId}:`,
      err?.message || err
    );
  }
}

// Remove the local mirror of a workspace only after the server has confirmed
// its deletion. Switches away first if it is the active workspace, since the
// native delete refuses to remove the active one.
async function removeLocalWorkspace(id) {
  try {
    const {
      listLocalWorkspaces,
      getActiveLocalWorkspace,
      switchLocalWorkspace,
      deleteLocalWorkspace,
    } = await import('@/lib/native/workspaces');
    const localWorkspaces = (await listLocalWorkspaces().catch(() => [])) || [];
    if (!localWorkspaces.some((w) => w.id === id)) return;

    // Switching away and deleting are native workspace mutations: gate settings
    // writes through the whole operation and reload the actual active workspace.
    await runWorkspaceActivation(async () => {
      const active = await getActiveLocalWorkspace().catch(() => null);
      if (active?.id === id) {
        const fallback =
          localWorkspaces.find((w) => w.id !== id && w.workspaceType === 'personal')?.id ??
          'default';
        await switchLocalWorkspace(fallback);
      }
      await deleteLocalWorkspace(id);
    });
  } catch (err) {
    console.warn(
      `[useCloudWorkspaces] could not remove local workspace ${id}:`,
      err?.message || err
    );
  }
}

async function registerCloudWorkspaces(backendWorkspaces) {
  if (!Array.isArray(backendWorkspaces) || backendWorkspaces.length === 0) return;
  const { registerLocalWorkspace } = await import('@/lib/native/workspaces');
  for (const ws of backendWorkspaces) {
    // Any org-scoped workspace can be revoked with org membership, including
    // the account's only org. Org-less workspaces are the personal ones.
    const isShared = Boolean(ws.orgId);
    try {
      await registerLocalWorkspace({
        id: ws.id,
        name: ws.name,
        orgId: ws.orgId,
        ownerId: ws.ownerId,
        workspaceType: isShared ? 'shared' : 'personal',
        createdAt: ws.createdAt,
      });
    } catch (err) {
      console.warn(
        `[useCloudWorkspaces] could not register workspace ${ws.id}:`,
        err?.message || err
      );
    }
  }
}

// Stop realtime, flush buffered meta writes, and destroy the singleton
// workspace doc. Runs before a native workspace switch so the flush lands in
// the still-active pool and nothing keeps writing after the pools swap —
// otherwise stale content leaks into the target workspace (note_content rows
// written at switch time). Mirrors the sign-out teardown in useAccountAuth;
// callers reload right after, and startup rebuilds everything for the new
// workspace.
async function teardownLiveWorkspaceState() {
  try {
    const { getWsSync } = await import('@/lib/sync/ws-sync.js');
    getWsSync().stop();
  } catch (err) {
    console.warn('[useCloudWorkspaces] ws teardown failed:', err?.message || err);
  }
  try {
    const [{ flushPendingMetaUpdates }, { destroyWorkspaceDoc }] = await Promise.all([
      import('@/lib/yjs/workspace-doc.js'),
      import('@/lib/yjs/meta-doc.js'),
    ]);
    await flushPendingMetaUpdates();
    destroyWorkspaceDoc();
    // The note list belongs to the workspace that just closed: clear it so the
    // next workspace's projection can never show the previous one's notes.
    const [{ useNoteStore }, { clearAllPendingNoteMeta }] = await Promise.all([
      import('@/store/note'),
      import('@/lib/yjs/shared.js'),
    ]);
    useNoteStore().data = {};
    clearAllPendingNoteMeta();
  } catch (err) {
    console.warn('[useCloudWorkspaces] workspace doc teardown failed:', err?.message || err);
  }
}

export function useCloudWorkspaces() {
  const accountStore = useAccountStore();

  function activeBaseUrl() {
    return accountStore.serverUrl;
  }

  const activeWorkspace = computed(() =>
    workspaces.value.find((w) => w.id === activeId.value) ?? null
  );

  const isPaid = computed(() => accountStore.isPaidPlan);
  const isAuthenticated = computed(() => accountStore.isAuthenticated);

  async function fetchWorkspaces({ reuseRecentMs = 0 } = {}) {
    if (!isAuthenticated.value) return;
    // Coalesce concurrent callers (e.g. App.vue mount + workspace store boot)
    // into a single request instead of aborting and re-firing.
    if (fetchInFlight) return fetchInFlight;
    // Boot hydration can settle one fetch and immediately start another from a
    // sibling initializer; allow boot callers to reuse a just-settled list.
    if (
      reuseRecentMs > 0 &&
      !error.value &&
      lastFetchBaseUrl === activeBaseUrl() &&
      lastFetchAccountId === (getActiveAccountId() || '') &&
      Date.now() - lastFetchSettledAt < reuseRecentMs
    ) {
      return;
    }
    loading.value = true;
    error.value = '';
    if (fetchController) fetchController.abort();
    fetchController = new AbortController();
    let succeeded = false;
    fetchInFlight = (async () => {
      try {
        const raw = await apiGetWorkspaces({ baseUrl: activeBaseUrl(), signal: fetchController.signal });
        workspaces.value = normalizeWorkspaceList(raw);
        // A workspace that left the list (removed, deleted) can no longer be
        // waiting on a grant; its request is gone server-side too.
        for (const id of waitingForKeyIds) {
          if (!workspaces.value.some((ws) => ws.id === id)) waitingForKeyIds.delete(id);
        }
        for (const id of pendingKeyRequests.keys()) {
          if (!workspaces.value.some((ws) => ws.id === id)) pendingKeyRequests.delete(id);
        }
        // Durable shared mark: the Rust push path must know a workspace has
        // peers before it decides how to seal note payloads, even offline.
        const sharedFlags = useStorage();
        for (const ws of workspaces.value) {
          if ((ws.memberCount || 1) > 1) await sharedFlags.set(`wsShared:${ws.id}`, true);
          else await sharedFlags.delete(`wsShared:${ws.id}`);
        }
        if (!activeId.value && workspaces.value.length > 0) {
          // The native active id is the persisted one; honor it so a reload
          // doesn't silently move the user back to the first workspace.
          const { getActiveLocalWorkspace } = await import('@/lib/native/workspaces');
          const local = await getActiveLocalWorkspace().catch(() => null);
          const localInList = local?.id && workspaces.value.some((w) => w.id === local.id);
          activeId.value = localInList ? local.id : workspaces.value[0].id;
        }
        await registerCloudWorkspaces(workspaces.value);
        await ensureDeviceKeyRegistered();
        await recoverDeviceWorkspaceKeys();
        // A member with a KEM identity but no envelope asks a holder for one.
        // Recovery just ran, so anything recoverable is already cached and
        // only genuinely keyless workspaces queue a request.
        await requestMissingWorkspaceKeys();
        await backfillVaultWrappedKeys();
        await backfillAccountVaultKeyParams();
        // New fetch epoch: recovery already re-checked last epoch's retryable
        // misses against fresh records, so drop the rest and let the pass
        // below retry instead of skipping on a stale marker.
        provisionPending.clear();
        void autoProvisionPendingKeys();
        // A member removal flags the workspace server-side; the first online
        // key-holding client rotates it and sweeps per-note keys afterwards.
        // Fire-and-forget: rotation is slow (KEM wraps) and must not block the
        // workspace list. Failures keep the marker and retry on the next fetch.
        void autoRotateWorkspaceKeys(workspaces.value, {
          activeId: activeId.value,
          baseUrl: activeBaseUrl(),
        });
        void autoWrapOrganizationKeysForActiveAccount();
        // Notes invited to this account directly (not members of the owning
        // workspace) are listed and synced under their owning workspace.
        import('@/composable/useSharedNotes')
          .then(({ useSharedNotes }) => useSharedNotes().fetchSharedNotes())
          .catch(() => {});
        // Removal reconciliation must not hold `loading` during the delete loop.
        void reconcileRemovedSharedWorkspaces(workspaces.value);
        succeeded = true;
      } catch (err) {
        if (err?.name === 'AbortError') return;
        error.value = err?.message || 'Failed to load workspaces';
        console.error('[useCloudWorkspaces] fetchWorkspaces failed:', err);
      } finally {
        loading.value = false;
        fetchInFlight = null;
        if (succeeded) {
          lastFetchBaseUrl = activeBaseUrl();
          lastFetchAccountId = getActiveAccountId() || '';
          lastFetchSettledAt = Date.now();
        }
      }
    })();
    return fetchInFlight;
  }

  /**
   * @param {string} name
   * @param {{ emoji?: string, color?: string, copySettings?: boolean }} [options]
   */
  async function createWorkspace(name, { emoji, color, copySettings = false } = {}) {
    if (!isPaid.value) throw new Error('Cloud workspaces require a paid plan');
    try {
      const raw = await apiCreateWorkspace(name, {
        baseUrl: activeBaseUrl(),
        emoji,
        color,
        copySettings,
      });
      const ws = {
        id: raw.id,
        name: raw.name || name,
        role: 'owner',
        ownerId: null,
        storageUsedBytes: 0,
        createdAt: raw.createdAt || null,
        emoji: raw.emoji,
        color: raw.color,
        orgId: raw.orgId ?? null,
        isDefault: raw.isDefault === true,
      };
      workspaces.value.push(ws);
      void registerCloudWorkspaces([ws]);
      // The create payload wraps the key for this account only; give this device
      // its own envelope now so sync works before the next provisioning pass.
      void ensureOwnDeviceEnvelope(ws.id);
      return ws;
    } catch (err) {
      error.value = err?.message || 'Failed to create workspace';
      throw err;
    }
  }

  async function deleteWorkspace(id) {
    if (!isPaid.value) throw new Error('Cloud workspaces require a paid plan');
    const previous = workspaces.value.slice();
    workspaces.value = workspaces.value.filter((w) => w.id !== id);
    if (activeId.value === id) {
      activeId.value = workspaces.value[0]?.id ?? null;
    }
    try {
      await apiDeleteWorkspace(id, { baseUrl: activeBaseUrl() });
    } catch (err) {
      workspaces.value = previous;
      error.value = err?.message || 'Failed to delete workspace';
      throw err;
    }
    // Server confirmed the deletion, so it is now safe to drop the local mirror.
    // This is the only destructive path; a list miss only detaches.
    await removeLocalWorkspace(id);
  }

  async function renameWorkspace(id, newName) {
    const ws = workspaces.value.find((w) => w.id === id);
    if (!ws) throw new Error('Workspace not found');
    // Mirrors the server (PATCH /workspaces/:id): owners and admins may edit
    // on any plan; everyone else gets the same denial the server would send.
    if (!['owner', 'admin'].includes(ws.role)) {
      throw new Error('Only owners or admins can update workspaces.');
    }

    const { importCollabKey } = await import('@/utils/crypto/collab');
    const { encryptName } = await import('@/utils/crypto/comment-crypto');

    // Prefer the locally cached raw key (seeded at creation or after
    // vault-passphrase recovery) to skip the fetch + ML-KEM unwrap path.
    let workspaceKeyHex = getCachedWorkspaceKey(id);
    if (!workspaceKeyHex) {
      const { loadOrCreateIdentity } = await import('@/utils/crypto/identity');
      const identity = await loadOrCreateIdentity();
      if (!identity?.privateKeyHex) throw new Error('Missing encryption identity');
      workspaceKeyHex = await apiRecoverWorkspaceKeyHex(id, identity, { baseUrl: activeBaseUrl() });
      if (!workspaceKeyHex) throw new Error('Cannot decrypt workspace key');
    }
    const key = await importCollabKey(workspaceKeyHex);
    const nameEncrypted = await encryptName(key, newName);

    await apiRenameWorkspace(id, nameEncrypted, { baseUrl: activeBaseUrl() });

    ws.name = newName;
    return ws;
  }

  async function updateWorkspaceDecoration(id, { emoji, color }) {
    const ws = workspaces.value.find((w) => w.id === id);
    if (!ws) throw new Error('Workspace not found');
    // Same owner/admin rule as renameWorkspace — see above.
    if (!['owner', 'admin'].includes(ws.role)) {
      throw new Error('Only owners or admins can update workspaces.');
    }

    await apiUpdateWorkspaceDecoration(id, { emoji, color, baseUrl: activeBaseUrl() });

    if (emoji !== undefined) ws.emoji = emoji;
    if (color !== undefined) ws.color = color;
    return ws;
  }

  async function addMember(workspaceId, identifier, role = 'editor') {
    if (!isPaid.value) throw new Error('Cloud workspaces require a paid plan');
    const result = await apiAddMember(workspaceId, identifier, role, { baseUrl: activeBaseUrl() });
    void retryProvisioning();
    return result;
  }

  async function removeMember(workspaceId, userId) {
    if (!isPaid.value) throw new Error('Cloud workspaces require a paid plan');
    return apiRemoveMember(workspaceId, userId, { baseUrl: activeBaseUrl() });
  }

  async function fetchMyPendingRequests() {
    if (!isAuthenticated.value) {
      pendingRequests.value = [];
      return pendingRequests.value;
    }
    try {
      pendingRequests.value = await apiListMyPendingWorkspaceRequests({ baseUrl: activeBaseUrl() });
    } catch (err) {
      console.warn('[useCloudWorkspaces] failed to load pending join requests:', err?.message || err);
      pendingRequests.value = [];
    }
    return pendingRequests.value;
  }

  async function joinWorkspace(token) {
    if (!isPaid.value) throw new Error('Cloud workspaces require a paid plan');
    const raw = await apiJoinWorkspace(token, { baseUrl: activeBaseUrl() });
    // A require-approval invite returns `{ pending: true }` and grants nothing.
    // Do not reload the workspace list or provision keys as if the join landed;
    // surface the pending state to the caller instead.
    if (raw?.pending) {
      await fetchMyPendingRequests();
      return raw;
    }
    await fetchWorkspaces();
    // Retry provisioning on demand: clear terminal markers so a joiner whose
    // device still lacks an envelope can be re-wrapped by any online key holder.
    void retryProvisioning();
    return raw;
  }

  // On-demand retry: clear the terminal failure markers and re-run provisioning
  // for every workspace this client holds a key for (a key-holding member can
  // re-wrap for members/devices still missing one).
  async function retryProvisioning() {
    provisionFailures.clear();
    provisionPending.clear();
    refusedDeviceKeys.clear();
    await autoProvisionPendingKeys();
  }

  // UI-facing summary of provisioning problems (console-only before):
  //   'key-changed' -> a device's key changed; we refused to share (TOFU)
  //   'not-synced'  -> this device has no usable envelope / provisioning failed
  //   null          -> nothing actionable
  const provisioningIssue = computed(() => {
    if (refusedDeviceKeys.size > 0) return 'key-changed';
    if (provisionFailures.size > 0) return 'not-synced';
    if (provisionPending.size > 0) return 'not-synced';
    return null;
  });

  // Requester-facing: this device asked for the workspace key and a holder has
  // not granted it yet. Carries the workspace name so the notice can say which
  // workspace it is waiting on instead of a generic "not synced".
  const waitingForKey = computed(() =>
    [...waitingForKeyIds].map((id) => ({
      id,
      name: workspaces.value.find((ws) => ws.id === id)?.name || '',
    }))
  );
  const pendingKeyRequestCount = computed(() => {
    let total = 0;
    for (const requests of pendingKeyRequests.values()) total += requests.length;
    return total;
  });

  // Wrap the workspace key for every (user, device) the server reports as
  // missing one. Only a device that already holds the plaintext key can wrap
  // it, so this runs on a key-holding member (owner/admin/editor).
  async function provisionMissingDevices(workspaceId, missing) {
    const targets = (missing || []).filter((c) => c?.kemPublicKey);
    if (targets.length === 0) return 0;

    const { loadOrCreateIdentity } = await import('@/utils/crypto/identity');
    const { wrapNoteKeyForRecipient, buildNoteKeyPayload } = await import(
      '@/utils/crypto/note-key'
    );

    const identity = await loadOrCreateIdentity();
    if (!identity?.privateKeyHex) return 0;

    // Share the key this device actually seals with. Server recovery can hand
    // back an envelope addressed to an older device row (this account keeps
    // stale `default`/rotated entries), and wrapping that older key for a peer
    // leaves it unable to read any current update. Recovery is the fallback.
    const workspaceKeyHex =
      getCachedWorkspaceKey(workspaceId) ||
      (await apiRecoverWorkspaceKeyHex(workspaceId, identity, {
        baseUrl: activeBaseUrl(),
      }));
    if (!workspaceKeyHex) {
      // No envelope this device can unwrap yet (fresh device, locked vault):
      // retryable, not terminal. Surfaces not-synced via provisionPending and
      // re-arms on the next fetch; a terminal marker here would skip forever.
      provisionPending.add(`ws:${workspaceId}`);
      console.warn(`[useCloudWorkspaces] no usable workspace-key envelope for ${workspaceId}`);
      return 0;
    }

    // Hand a new device the whole ring, not just the current generation: after
    // a rotation it must still read pre-rotation rows.
    const previousKeys = getCachedWorkspacePreviousKeys(workspaceId);
    const payload = previousKeys.length
      ? buildNoteKeyPayload(workspaceKeyHex, previousKeys)
      : workspaceKeyHex;
    const recipients = [];
    for (const c of targets) {
      // TOFU pin per (user, device): warn if a device key changes. Full
      // transparency needs a server-signed key directory (follow-up).
      try {
        const pinKey = `kem-pin:${c.userId}:${c.deviceId || 'default'}`;
        const pinned = localStorage.getItem(pinKey);
        if (pinned && pinned !== c.kemPublicKey) {
          refusedDeviceKeys.add(`${c.userId}:${c.deviceId || 'default'}`);
          console.warn(`[useCloudWorkspaces] device key changed for ${c.userId}/${c.deviceId}; refusing to provision until re-verified`);
          continue;
        }
        if (!pinned) localStorage.setItem(pinKey, c.kemPublicKey);
      } catch {
        // Pin storage unavailable: provision anyway, server remains authoritative.
      }
      const wrappedKey = await wrapNoteKeyForRecipient(c.kemPublicKey, payload);
      recipients.push({ userId: c.userId, deviceId: c.deviceId || 'default', wrappedKey });
    }

    if (recipients.length === 0) return 0;
    await apiProvisionWorkspaceKey(workspaceId, recipients, { baseUrl: activeBaseUrl() });
    for (const r of recipients) {
      provisionFailures.delete(`${workspaceId}:${r.userId}:${r.deviceId}`);
    }
    provisionFailures.delete(`ws:${workspaceId}`);
    provisionPending.delete(`ws:${workspaceId}`);
    return recipients.length;
  }

  // Ask once per keyless member workspace. Role is not checked: any member
  // without the key is stuck, and only a holder can answer. A successful ask
  // arms `waitingForKey`; a failed one is forgotten so the next fetch retries.
  async function requestMissingWorkspaceKeys() {
    if (!isAuthenticated.value) return;
    const candidates = workspaces.value.filter(
      (ws) => ws?.id && !ws.local && !getCachedWorkspaceKey(ws.id)
    );
    for (const ws of candidates) {
      if (keyRequestsSent.has(ws.id)) {
        waitingForKeyIds.add(ws.id);
        continue;
      }
      keyRequestsSent.add(ws.id);
      try {
        const res = await apiRequestWorkspaceKey(ws.id, { baseUrl: activeBaseUrl() });
        if (res?.requested) waitingForKeyIds.add(ws.id);
        else waitingForKeyIds.delete(ws.id);
      } catch (err) {
        keyRequestsSent.delete(ws.id);
        console.warn(
          `[useCloudWorkspaces] could not request the workspace key for ${ws.id}:`,
          err?.message || err
        );
      }
    }
  }

  // A request is granted only for a (account, device) the server still lists a
  // wrap-able public key for and that holds no envelope yet. Removed members
  // are absent from public-keys, so their stale request can never be wrapped.
  function matchRequestedDevices(requests, collaborators) {
    const bySlot = new Map();
    for (const c of collaborators || []) {
      if (!c?.userId || !c?.kemPublicKey) continue;
      bySlot.set(`${c.userId}:${c.deviceId || 'default'}`, c);
    }
    const matched = [];
    const seen = new Set();
    for (const req of requests || []) {
      if (!req?.accountId) continue;
      const slot = `${req.accountId}:${req.deviceId || 'default'}`;
      const device = bySlot.get(slot);
      if (!device || device.hasEnvelope !== false || seen.has(slot)) continue;
      seen.add(slot);
      matched.push(device);
    }
    return matched;
  }

  function dedupeTargets(targets) {
    const seen = new Set();
    return (targets || []).filter((c) => {
      if (!c?.userId || !c?.kemPublicKey) return false;
      const slot = `${c.userId}:${c.deviceId || 'default'}`;
      if (seen.has(slot)) return false;
      seen.add(slot);
      return true;
    });
  }

  async function fetchKeyRequests(workspaceId) {
    const requests = await apiListWorkspaceKeyRequests(workspaceId, {
      baseUrl: activeBaseUrl(),
    });
    pendingKeyRequests.set(workspaceId, requests);
    return requests;
  }

  // Explicit "Grant access": bypasses the failure markers on purpose (the user
  // asked), wraps exactly the requested devices that can still receive a key,
  // then refreshes the list so granted requests disappear and the rest stay.
  async function grantPendingKeyRequests(workspaceId = null) {
    const ids = workspaceId ? [workspaceId] : [...pendingKeyRequests.keys()];
    let granted = 0;
    for (const id of ids) {
      const ws = workspaces.value.find((w) => w.id === id);
      if (!ws || ws.local || !['owner', 'admin', 'editor'].includes(ws.role)) continue;
      if (!getCachedWorkspaceKey(id)) continue;
      try {
        const collaborators = await apiGetWorkspacePublicKeys(id, {
          baseUrl: activeBaseUrl(),
        });
        const requests = await fetchKeyRequests(id);
        const missing = dedupeTargets(matchRequestedDevices(requests, collaborators));
        if (missing.length > 0) granted += await provisionMissingDevices(id, missing);
        if (requests.length > 0) await fetchKeyRequests(id);
      } catch (err) {
        console.warn(
          `[useCloudWorkspaces] could not grant key requests for ${id}:`,
          err?.message || err
        );
      }
    }
    return granted;
  }

  // Read-only refresh for a surface that shows the pending count (settings).
  async function refreshPendingKeyRequests(workspaceId) {
    if (!workspaceId) return [];
    try {
      return await fetchKeyRequests(workspaceId);
    } catch (err) {
      console.warn(
        `[useCloudWorkspaces] could not load key requests for ${workspaceId}:`,
        err?.message || err
      );
      return pendingKeyRequests.get(workspaceId) || [];
    }
  }

  // A workspace created here starts with an account-level envelope, and a
  // workspace whose key we recovered locally holds no device envelope at all.
  // Either way this device is reported as `hasEnvelope: false`, so nothing in the
  // key-holder loop can hand it back a key it already holds. Wrap the key we
  // already have for our own device and upload it; the other devices then fall
  // to the normal `autoProvisionPendingKeys` path. Failure is transient (a
  // network blip, a server without the route yet) so it only warns: no
  // provisionFailures marker, so the next load retries.
  async function ensureOwnDeviceEnvelope(workspaceId, workspaceKeyHex) {
    const key = workspaceKeyHex ?? getCachedWorkspaceKey(workspaceId);
    if (!key) return false;
    try {
      const { loadOrCreateIdentity } = await import('@/utils/crypto/identity');
      const { wrapNoteKeyForRecipient, buildNoteKeyPayload } = await import(
        '@/utils/crypto/note-key'
      );
      const identity = await loadOrCreateIdentity();
      if (!identity?.publicKeyHex) return false;

      const collaborators = await apiGetWorkspacePublicKeys(workspaceId, { baseUrl: activeBaseUrl() });
      // Match on the published public key rather than a device id: it is the
      // one identifier this device is certain of, and the server record supplies
      // the deviceId to register the envelope under.
      const self = (collaborators || []).find(
        (c) => c?.kemPublicKey && c.kemPublicKey === identity.publicKeyHex
      );
      if (!self || self.hasEnvelope !== false) return false;

      const deviceId = self.deviceId || 'default';
      const pinKey = `kem-pin:${self.userId}:${deviceId}`;
      try {
        const pinned = localStorage.getItem(pinKey);
        if (pinned && pinned !== self.kemPublicKey) {
          console.warn(
            `[useCloudWorkspaces] own device key changed for ${self.userId}/${deviceId}; not re-uploading envelope for ${workspaceId}`
          );
          return false;
        }
        if (!pinned) localStorage.setItem(pinKey, self.kemPublicKey);
      } catch {
        // Pin storage unavailable: upload anyway, server remains authoritative.
      }

      const previousKeys = getCachedWorkspacePreviousKeys(workspaceId);
      const payload = previousKeys.length ? buildNoteKeyPayload(key, previousKeys) : key;
      const wrappedKey = await wrapNoteKeyForRecipient(self.kemPublicKey, payload);
      await apiProvisionWorkspaceKey(
        workspaceId,
        [{ userId: self.userId, deviceId, wrappedKey }],
        { baseUrl: activeBaseUrl() }
      );
      provisionFailures.delete(`ws:${workspaceId}`);
      provisionPending.delete(`ws:${workspaceId}`);
      return true;
    } catch (err) {
      console.warn(
        `[useCloudWorkspaces] could not upload own device key for ${workspaceId}:`,
        err?.message || err
      );
      return false;
    }
  }

  async function provisionKeysForMember(workspaceId, memberUserId) {
    const collaborators = await apiGetWorkspacePublicKeys(workspaceId, { baseUrl: activeBaseUrl() });
    const missing = collaborators.filter(
      (c) => c?.userId === memberUserId && c?.kemPublicKey && c?.hasEnvelope === false
    );
    return provisionMissingDevices(workspaceId, missing);
  }

  // Silently cache the workspace key for every workspace this device can read
  // from one of its own envelopes: device KEM first, then the legacy items-key
  // (session AEK) envelope. No password is ever requested. A workspace with no
  // usable envelope stays uncached; the key-holder provisioning loop re-wraps
  // it later and SyncProvisioningNotice surfaces it instead of blocking.
  // On a clean-reset device the identity is fresh, so registration runs first:
  // without the new public key on the server no envelope can ever target it.
  async function ensureDeviceKeyRegistered() {
    try {
      const { loadOrCreateIdentity, publishIdentity } = await import('@/utils/crypto/identity');
      const { loadAccountDeviceId, saveAccountDeviceId } = await import('@/lib/account-storage');
      const { getSyncDeviceId } = await import('@/utils/sync/sync-repository.js');
      const identity = await loadOrCreateIdentity().catch(() => null);
      if (!identity?.publicKeyHex) return;
      const profileKey = accountStore.profile?.kemPublicKey;
      if (profileKey && profileKey === identity.publicKeyHex) return;
      let deviceId = (await getSyncDeviceId().catch(() => null)) || (await loadAccountDeviceId().catch(() => null));
      if (!deviceId) {
        deviceId =
          typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function'
            ? crypto.randomUUID()
            : `dev-${Date.now()}-${Math.random().toString(36).slice(2, 12)}`;
        try {
          await saveAccountDeviceId(deviceId);
        } catch {
          // Persist is best-effort; the keypair post below still registers it.
        }
      }
      await publishIdentity(identity, deviceId, activeBaseUrl());
      try {
        const { getAccount } = await import('@/lib/api/account');
        const refreshed = await getAccount({ baseUrl: activeBaseUrl() });
        if (refreshed?.profile) accountStore.setProfile(refreshed.profile);
      } catch {
        // Profile refresh is best-effort; the keypair post already landed.
      }
    } catch (err) {
      console.warn('[useCloudWorkspaces] device key registration failed:', err?.message || err);
    }
  }

  // A workspace can be left without the passphrase-recoverable copy of its key:
  // the paid personal workspace is provisioned server-side at signup, before this
  // account has a vault key, so only per-device envelopes exist. Reinstalling
  // then leaves every envelope addressed to a device that no longer exists and
  // the workspace key is gone. Publish the AEK-wrapped copy from the first
  // device that holds the key; the server keeps an existing copy (409), so this
  // never rotates a vault's key or overwrites another device's envelope.
  async function backfillVaultWrappedKeys() {
    for (const ws of workspaces.value) {
      if (!ws?.id || ws.vaultWrappedKeys) continue;
      const key = getCachedWorkspaceKey(ws.id);
      if (!key) continue;
      try {
        const saved = await apiPublishWorkspaceVaultKeys(ws.id, key, {
          baseUrl: activeBaseUrl(),
        });
        if (saved) ws.vaultWrappedKeys = saved;
      } catch (err) {
        console.warn(
          `[useCloudWorkspaces] could not publish the vault-wrapped key for ${ws.id}:`,
          err?.message || err
        );
      }
    }
  }

  // The account-scope params are published by onboarding's vault step, and a
  // build whose folder-sync "Skip for now" advanced past that step left them
  // published nowhere: the account's next device then had nothing to adopt and
  // minted a vault of its own, so this device's notes stayed unreachable from
  // it. Publish this device's copy from here; the server keeps an existing copy
  // (409), so this never rewrites the account's vault or rotates its key.
  // `force` skips the transport half of the gate only (a paid account on
  // folder transport still has a vault a second device must be able to join).
  async function backfillAccountVaultKeyParams() {
    try {
      const { publishCloudKeyParams } = await import(
        '@/utils/sync/vault-key-params'
      );
      await publishCloudKeyParams({ force: true });
    } catch (err) {
      // 409: another device published a different vault first — keep its copy.
      if (err?.status !== 409) {
        console.warn(
          '[useCloudWorkspaces] could not publish the account vault key params:',
          err?.message || err
        );
      }
    }
  }

  async function recoverDeviceWorkspaceKeys() {
    // Never let silent recovery break workspace loading: a key that cannot be
    // read here is surfaced by the provisioning notice, not an error screen.
    try {
      const cached = (ws) => {
        try {
          return getCachedWorkspaceKey(ws.id);
        } catch {
          return null;
        }
      };
      // Recovery runs from the fetch list first (the record the server just
      // handed back), then re-checks any key record that landed late: an
      // envelope provisioned by the other device after this fetch's first
      // pass only becomes readable on a fresh read.
      const seen = new Set();
      const fromFetch = workspaces.value.filter(
        (ws) =>
          !cached(ws) &&
          (ws.wrappedKeys?.length || ws.wrappedKey || ws.vaultWrappedKeys)
      );
      if (fromFetch.length === 0 && provisionPending.size === 0) return;
      const { loadOrCreateIdentity } = await import('@/utils/crypto/identity');
      const identity = await loadOrCreateIdentity().catch(() => null);
      if (!identity?.privateKeyHex) return;
      const recoverOne = async (ws) => {
        if (!ws?.id || seen.has(ws.id) || cached(ws)) return;
        seen.add(ws.id);
        try {
          const recovered = await apiRecoverWorkspaceKeyFromRecord(ws, identity);
          if (recovered) {
            provisionPending.delete(`ws:${ws.id}`);
            waitingForKeyIds.delete(ws.id);
            keyRequestsSent.delete(ws.id);
            await repairMetaRoomJoin(ws.id, recovered);
          }
        } catch (err) {
          console.warn(
            `[useCloudWorkspaces] silent workspace-key recovery failed for ${ws.id}:`,
            err?.message || err
          );
        }
      };
      for (const ws of fromFetch) {
        await recoverOne(ws);
      }
      // Late envelopes: a workspace whose no-usable-envelope pass parked a
      // retryable marker gets one fresh server read per recovery run, so the
      // first device to provision unblocks the parked meta join in this fetch.
      // One read per pending workspace per run, no loop — no infinite retry.
      for (const key of provisionPending) {
        if (!key.startsWith('ws:')) continue;
        const workspaceId = key.slice(3);
        if (seen.has(workspaceId) || !workspaces.value.some((ws) => ws.id === workspaceId)) continue;
        try {
          const record = await apiGetWorkspaceKeyRecord(workspaceId, { baseUrl: activeBaseUrl() });
          if (record) await recoverOne(record);
        } catch (err) {
          console.warn(
            `[useCloudWorkspaces] late envelope check failed for ${workspaceId}:`,
            err?.message || err
          );
        }
      }
    } catch (err) {
      console.warn(
        '[useCloudWorkspaces] silent workspace-key recovery skipped:',
        err?.message || err
      );
    }
  }

  // A key that lands after the first meta-room attempt (clean-reset sign-in:
  // the envelope only became readable once this fetch's recovery ran) must
  // revive the parked join instead of waiting for a reload. setRoomKey on the
  // meta room re-runs joinMetaRoom via pendingKeyJoins; no-op when already keyed.
  async function repairMetaRoomJoin(workspaceId, workspaceKeyHex) {
    if (!workspaceId || !workspaceKeyHex) return;
    try {
      const { setRoomKey, buildMetaRoomName, getWsSync, fireAndLog } = await import('@/lib/sync/ws-sync');
      await setRoomKey(buildMetaRoomName(workspaceId), workspaceKeyHex);
      fireAndLog(
        getWsSync().joinMetaRoom(workspaceId),
        `meta room join repair for workspace ${workspaceId}`,
      );
    } catch (err) {
      console.warn(`[useCloudWorkspaces] meta room repair failed for ${workspaceId}:`, err?.message || err);
    }
  }

  async function autoProvisionPendingKeys() {
    const accountStore = useAccountStore();
    const userId = accountStore.profile?.id;
    if (!userId) return;

    // Workspaces already parked as retryable this epoch are not re-fetched in
    // this same pass — a no-usable-envelope result does no fetch on its own,
    // so re-entering would only re-park. The next fetch epoch re-arms them.
    // Direct repeats without a fetch (the contract tests) still re-run: they
    // assert observable retry, not fetch counts.
    const parkedThisPass = new Set();
    // The cloud list can be empty after an account reset while the workspace
    // store still holds the account's workspaces. Sweeping the empty list left a
    // reinstalled device without an envelope forever, so fall back to the store.
    const list = workspaces.value.length
      ? workspaces.value
      : (useWorkspaceStore().workspaces || []);
    for (const ws of list) {
      // The rotation replaces every envelope atomically; adding an old-key
      // envelope now would race it and split the workspace onto two keys.
      if (ws.keyRotationNeeded === true) continue;
      // Any member who holds the workspace key can re-wrap it for a member or
      // device still missing one (server accepts owner/admin/editor).
      if (provisionFailures.has(`ws:${ws.id}`)) continue;
      if (parkedThisPass.has(ws.id) || provisionPending.has(`ws:${ws.id}`)) continue;
      // Before wrapping for anyone else: make sure this device itself is
      // covered, otherwise every recipient below needs a key we cannot read.
      // Needs no role — it only re-uploads a key this device already holds.
      await ensureOwnDeviceEnvelope(ws.id);
      if (!['owner', 'admin', 'editor'].includes(ws.role)) continue;

      try {
        const collaborators = await apiGetWorkspacePublicKeys(ws.id, { baseUrl: activeBaseUrl() });
        // `hasEnvelope === false` only: an older server omits the field and we
        // no-op rather than wrap every device on every open.
        const pending = (collaborators || []).filter(
          (c) => c?.kemPublicKey
            && c?.hasEnvelope === false
            && !provisionFailures.has(`${ws.id}:${c.userId}:${c.deviceId || 'default'}`)
        );
        // Requests queued by keyless member devices. Only the active workspace
        // is polled: the settings surface shows that one, and a background
        // workspace gets its turn when the user opens it.
        let requests = [];
        const trackRequests = ws.id === activeId.value;
        if (trackRequests) {
          try {
            requests = await fetchKeyRequests(ws.id);
          } catch (err) {
            console.warn(
              `[useCloudWorkspaces] could not load key requests for ${ws.id}:`,
              err?.message || err
            );
          }
        }
        // A requested device that already failed this session is not retried
        // automatically; "Grant access" is the explicit retry. Removed members
        // are absent from public-keys, so their request never matches.
        const requested = trackRequests
          ? matchRequestedDevices(requests, collaborators).filter(
              (c) => !provisionFailures.has(`${ws.id}:${c.userId}:${c.deviceId || 'default'}`)
            )
          : [];
        const targets = dedupeTargets([...pending, ...requested]);
        if (targets.length > 0) {
          const hadPendingMarker = provisionPending.has(`ws:${ws.id}`);
          try {
            await provisionMissingDevices(ws.id, targets);
            // A no-usable-envelope pass just parked a retryable marker: skip any
            // later duplicate entry for this workspace in the same pass.
            if (!hadPendingMarker && provisionPending.has(`ws:${ws.id}`)) {
              parkedThisPass.add(ws.id);
            }
          } catch (err) {
            const msg = err?.message || String(err);
            console.warn(`[useCloudWorkspaces] failed to provision keys for ${ws.id}:`, msg);
            for (const c of targets) {
              provisionFailures.add(`${ws.id}:${c.userId}:${c.deviceId || 'default'}`);
            }
            if (msg.toLowerCase().includes('unwrap') || msg.toLowerCase().includes('decap') || msg.toLowerCase().includes('decrypt')) {
              provisionFailures.add(`ws:${ws.id}`);
            }
          }
        }
        // The server clears requests for provisioned pairs; re-read so a
        // granted device leaves the list and a keyless one stays visible.
        if (trackRequests && requests.length > 0) {
          await fetchKeyRequests(ws.id).catch(() => {});
        }
      } catch (err) {
        console.warn(`[useCloudWorkspaces] failed to check devices for ${ws.id}:`, err?.message);
      }
    }
  }

  return {
    workspaces,
    activeId,
    activeWorkspace,
    loading,
    error,
    isPaid,
    isAuthenticated,
    fetchWorkspaces,
    createWorkspace,
    renameWorkspace,
    updateWorkspaceDecoration,
    deleteWorkspace,
    addMember,
    removeMember,
    joinWorkspace,
    pendingRequests,
    fetchMyPendingRequests,
    provisionKeysForMember,
    autoProvisionPendingKeys,
    retryProvisioning,
    provisioningIssue,
    waitingForKey,
    pendingKeyRequests,
    pendingKeyRequestCount,
    requestMissingWorkspaceKeys,
    grantPendingKeyRequests,
    refreshPendingKeyRequests,
    resetWorkspaceModuleState,
    restoreWorkspaceModuleState,
    // The account switch tears the live workspace down itself (it swaps pools
    // directly), so it needs this one by name.
    teardownLiveWorkspaceState,
    findWorkspaceAccount,
  };
}
