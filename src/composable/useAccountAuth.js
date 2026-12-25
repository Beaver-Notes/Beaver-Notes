import { onMounted } from 'vue';
import { useAccountStore } from '@/store/account';
import { useSettingsStore } from '@/store/settings';
import { runWorkspaceActivation } from '@/lib/workspace-activation';
import {
  loadSessionToken,
  saveSessionToken,
  clearSessionToken,
  loadCachedProfile,
  saveCachedProfile,
  clearCachedProfile,
  loadAccountDeviceId,
  saveAccountDeviceId,
  clearAllAccountStorage,
} from '@/lib/account-storage';
import { resetApiClient } from '@/lib/api/client';
import { getActiveAccountId, listAccounts, upsertAccount } from '@/lib/accounts-index';
import * as authApi from '@/lib/api/auth';
import * as accountApi from '@/lib/api/account';
import { loadOrCreateIdentity, publishIdentity } from '@/utils/crypto/identity';
import { logger } from '@/utils/logger';

// The local workspace every install has (src-tauri/src/shared/mod.rs).
const DEFAULT_WORKSPACE_ID = 'default';
// Logging out is bookkeeping: an unreachable server must not hold the local
// sign-out for the client's full request timeout.
const LOGOUT_TIMEOUT_MS = 2500;

function deriveDeviceLabel() {
  if (typeof navigator === 'undefined') return 'Unknown device';
  const ua = navigator.userAgent || '';
  const platform = (navigator.platform || '').trim();
  const isMac = /Mac/.test(platform) || /Mac OS X/.test(ua);
  const isWindows = /Windows/.test(platform) || /Windows NT/.test(ua);
  const isLinux = /Linux/.test(platform) && !/Android/.test(ua);
  const isAndroid = /Android/.test(ua);
  const isIPhone = /iPhone/.test(ua);
  const isIPad =
    /iPad/.test(ua) || (/Macintosh/.test(ua) && navigator.maxTouchPoints > 1);

  let os = 'Unknown OS';
  if (isMac) os = 'macOS';
  else if (isWindows) os = 'Windows';
  else if (isLinux) os = 'Linux';
  else if (isAndroid) os = 'Android';
  else if (isIPhone) os = 'iOS';
  else if (isIPad) os = 'iPadOS';

  const browser = /Edg\//.test(ua)
    ? 'Edge'
    : /Chrome\//.test(ua)
    ? 'Chrome'
    : /Firefox\//.test(ua)
    ? 'Firefox'
    : /Safari\//.test(ua)
    ? 'Safari'
    : 'Browser';

  return `${browser} on ${os}`;
}

function normalizeError(err) {
  if (!err) return 'Unknown error.';
  if (typeof err === 'string') return err;
  if (err.message) return err.message;
  return String(err);
}

// Rust emits `sync:progress` with these phases when it starts seeding or
// bootstrapping; either means the scheduler picked up the seed work.
const SEED_START_PHASES = new Set(['seed', 'bootstrap']);
const SEED_START_TIMEOUT_MS = 8000;
// Transient statuses keep the UI in "seeding" instead of failing the setup.
const SEED_TRANSIENT_STATUSES = new Set(['retrying', 'offline']);

let seedWatchUnlisten = [];

async function stopSeedWatch() {
  const unlisten = seedWatchUnlisten;
  seedWatchUnlisten = [];
  for (const fn of unlisten) {
    try {
      await fn();
    } catch {}
  }
}

// Account switching and per-account sign-out live at module scope, not inside
// the composable: the workspace switcher runs on pages that never instantiate
// `useAccountAuth`, and both only touch stores and singletons.

// Tear down everything owned by the signed-in account so the next account
// cannot read or write the previous account's doc, store, or live rooms.
async function teardownLocalAccountState() {
  // Persist buffered per-note Yjs deltas first: an edit inside the 300ms/2s
  // debounce window would otherwise be dropped when the store/doc are cleared.
  try {
    const { flushAllNoteYjsPending } = await import('@/composable/useNoteYjs.js');
    await flushAllNoteYjsPending();
  } catch (err) {
    console.warn('[auth] note delta flush failed:', err);
  }

  // Stop realtime providers first: no further remote updates land on a doc
  // that is about to be destroyed. Also clears room keys / unwrapped cache.
  try {
    const { getWsSync } = await import('@/lib/sync/ws-sync.js');
    getWsSync().stop();
  } catch (err) {
    console.warn('[auth] ws teardown failed:', err);
  }

  // Flush buffered meta writes before destroying the workspace doc singleton.
  try {
    const [{ flushPendingMetaUpdates }, { destroyWorkspaceDoc }] =
      await Promise.all([
        import('@/lib/yjs/workspace-doc.js'),
        import('@/lib/yjs/meta-doc.js'),
      ]);
    await flushPendingMetaUpdates();
    destroyWorkspaceDoc();
  } catch (err) {
    console.warn('[auth] workspace doc teardown failed:', err);
  }

  // Drop the previous account's notes from the in-memory store; the next
  // account hydrates its own from the workspace doc.
  try {
    const { useNoteStore, clearNoteContentSignatures } = await import('@/store/note');
    const noteStore = useNoteStore();
    noteStore.data = {};
    noteStore.syncInProgress = false;
    // The signatures hold note plaintext and outlive `data`, so they need
    // their own teardown.
    clearNoteContentSignatures();
  } catch (err) {
    console.warn('[auth] note store teardown failed:', err);
  }

  // Same for the decrypted remote-update buffer (SC-1-05): pulled Yjs updates
  // sit in module memory until a doc with the same id registers.
  try {
    const { clearPendingRemote } = await import('@/lib/yjs/shared.js');
    clearPendingRemote();
  } catch (err) {
    console.warn('[auth] pending remote teardown failed:', err);
  }

  // Drop the collaboration state that carries decrypted text and emails.
  try {
    const [{ useCommentStore }, { useCollaboratorStore }, { useWorkspaceStore }] =
      await Promise.all([
        import('@/store/comment'),
        import('@/store/collaborator'),
        import('@/store/workspace'),
      ]);
    useCommentStore().reset();
    useCollaboratorStore().reset();
    useWorkspaceStore().reset();
  } catch (err) {
    console.warn('[auth] collaboration store teardown failed:', err);
  }

  // Drop the previous account's search index so search can't surface it.
  // The Rust in-memory index is cleared on lock/sign-out; nothing JS-side to
  // teardown now that MiniSearch is removed.

  // Managed policy is account-scoped: never let the next account inherit the
  // previous account's effective policy or cached raw policies.
  try {
    const { resetPolicyStore } = await import('@/store/policy');
    resetPolicyStore();
  } catch (err) {
    console.warn('[auth] policy teardown failed:', err?.message || err);
  }

  // Profile-image blob URLs are authenticated reads of the leaving account.
  try {
    const { clearImageObjectUrlCache } = await import('@/lib/api/images');
    clearImageObjectUrlCache();
  } catch (err) {
    console.warn('[auth] image cache teardown failed:', err?.message || err);
  }
}

// The index record names a workspace only for accounts that belong to an org;
// a personal account has none, and its home is the first workspace the server
// lists for it. The cloud module keeps that list in module state, so it is
// reset first, and the arriving account has to be live before the fetch or the
// API client would send the leaving account's token.
async function resolveAccountWorkspace(accountId, record, workspaceId) {
  const explicit = workspaceId || record?.activeWorkspaceId || record?.workspaces?.[0]?.id;
  if (explicit) return explicit;
  try {
    const accountStore = useAccountStore();
    if (getActiveAccountId() !== accountId) await accountStore.activateAccount(accountId);
    const { useCloudWorkspaces, resetWorkspaceModuleState } = await import(
      '@/composable/useCloudWorkspaces.js'
    );
    resetWorkspaceModuleState();
    const cloud = useCloudWorkspaces();
    await cloud.fetchWorkspaces();
    return cloud.activeId.value || DEFAULT_WORKSPACE_ID;
  } catch (err) {
    console.warn('[auth] workspace lookup for the arriving account failed:', err?.message || err);
    return DEFAULT_WORKSPACE_ID;
  }
}

// The workspace's owning org, when the account record carries one. Used to keep
// the org selection/entitlement coherent when the active workspace changes.
function orgIdForWorkspace(organizations, workspaceId) {
  if (!workspaceId) return null;
  return (
    (organizations || []).find((org) =>
      (org.workspaces || []).some((ws) => ws.id === workspaceId),
    )?.id ?? null
  );
}

function workspaceOrgIdFor(organizations, workspaces, workspaceId) {
  if (!workspaceId) return null;
  return (
    orgIdForWorkspace(organizations, workspaceId) ??
    (workspaces || []).find((ws) => ws?.id === workspaceId)?.orgId ??
    null
  );
}

function compactCloudWorkspaces(rows) {
  if (!Array.isArray(rows)) return [];
  return rows
    .filter((ws) => ws?.id)
    .map((ws) => ({
      id: ws.id,
      name: ws.name ?? null,
      role: ws.role ?? null,
      ownerId: ws.ownerId ?? null,
      orgId: ws.orgId ?? null,
    }));
}

// In place, no reload: the leaving account is flushed and torn down while it
// is still the active one, so nothing pending can be posted under the
// arriving account's token.
async function performSwitch({ accountId, workspaceId, force = false } = {}) {
  const accountStore = useAccountStore();
  const settingsStore = useSettingsStore();
  const {
    useCloudWorkspaces,
    resetWorkspaceModuleState,
    restoreWorkspaceModuleState,
  } = await import('@/composable/useCloudWorkspaces.js');
  const cloud = useCloudWorkspaces();
  const [{ useWorkspaceStore }, { runWorkspaceInit }] = await Promise.all([
    import('@/store/workspace'),
    import('@/composable/useAppShell'),
  ]);
  const record = listAccounts().find((account) => account.id === accountId);
  if (!record) return { switched: false, reason: 'unknown-account' };
  const restoringSameAccount = getActiveAccountId() === accountId;

  // One activation gate for the whole switch: flush the leaving workspace's
  // settings writes before any network/teardown work, keep new writes blocked
  // through native switch + account updates + workspace init, and always reload
  // from whichever workspace native now considers active (even on failure).
  let carryOnboarding = false;
  const result = await runWorkspaceActivation(async () => {
    carryOnboarding = settingsStore.values.onboardingCompleted;

    // The pair, not the workspace alone: one workspace can legitimately appear
    // under two accounts. Read before the target is resolved, because resolving
    // may activate the arriving account and reset the workspace module state.
    const currentWorkspaceId =
      useWorkspaceStore().activeId || cloud.activeId.value || accountStore.activeWorkspaceId;
    const targetWorkspaceId = await resolveAccountWorkspace(accountId, record, workspaceId);

    // This store is not the only place that decides: Rust keeps the active
    // workspace in its registry and every sync cycle reads the data pool that
    // registry points at, so a store already showing the target still has to
    // move the registry, or the cycle would keep reading the leaving account's
    // pool (and publish its rows under the arriving token).
    const { getActiveLocalWorkspace } = await import('@/lib/native/workspaces');
    const nativeWorkspace = await getActiveLocalWorkspace().catch(() => null);
    if (
      !force &&
      getActiveAccountId() === accountId &&
      currentWorkspaceId === targetWorkspaceId &&
      nativeWorkspace?.id === targetWorkspaceId
    ) {
      return { switched: false, reason: 'already-active' };
    }

    // The target can be a freshly created cloud workspace that is not yet in
    // the native registry: resolveAccountWorkspace takes the explicit-id path
    // when the record already has activeWorkspaceId, so it never fetches. A
    // switch before registration fails with "Workspace not found" and silently
    // strands the local notes. fetchWorkspaces() registers cloud workspaces
    // (and coalesces with any in-flight fetch from the auth watcher).
    try {
      await cloud.fetchWorkspaces();
    } catch (err) {
      console.warn('[auth] cloud workspace registration before switch failed:', err?.message || err);
    }

    await cloud.teardownLiveWorkspaceState();
    try {
      const [{ clearWorkspaceKeyCache }, { clearSharedSyncKeys }] = await Promise.all([
        import('@/lib/api/workspaces'),
        import('@/utils/sync/shared-keys'),
      ]);
      clearWorkspaceKeyCache();
      await clearSharedSyncKeys();
      const { resetPolicyStore } = await import('@/store/policy');
      resetPolicyStore();
    } catch (err) {
      console.warn('[auth] leaving key material cleanup failed:', err?.message || err);
    }

    // Leave the note/folder route before the pools swap. A page still bound to a
    // note from the leaving workspace saves it into the arriving pool, so the note
    // shows up in both workspaces and can never sync back (F38). Notes and folders
    // also belong to one workspace, so the id in the address bar is almost never in
    // the arriving one.
    if (/^#\/(note|folder)\//.test(window.location.hash)) {
      window.location.hash = '#/';
      // Let the router unmount the note page before the pool moves.
      await new Promise((resolve) => setTimeout(resolve, 0));
    }

    // The durable half first: if the pool swap fails the index still points at
    // the leaving account, so a relaunch is coherent.
    try {
      const { switchLocalWorkspace } = await import('@/lib/native/workspaces');
      await switchLocalWorkspace(targetWorkspaceId);
    } catch (err) {
      console.warn('[auth] workspace switch failed:', err?.message || err);
      await runWorkspaceInit().catch(() => {});
      return { switched: false, reason: 'workspace-switch-failed' };
    }

    if (getActiveAccountId() !== accountId) {
      try {
        const { clearImageObjectUrlCache } = await import('@/lib/api/images');
        clearImageObjectUrlCache();
      } catch (err) {
        console.warn('[auth] image cache switch cleanup failed:', err?.message || err);
      }
    }
    await accountStore.activateAccount(accountId);
    accountStore.activeWorkspaceId = targetWorkspaceId;
    const switchedRecord = listAccounts().find((account) => account.id === accountId);
    const cloudWorkspaces = compactCloudWorkspaces(cloud.workspaces?.value);
    const knownWorkspaces = cloudWorkspaces.length
      ? cloudWorkspaces
      : switchedRecord?.workspaces || [];
    const owningOrgId =
      workspaceOrgIdFor(
        switchedRecord?.organizations,
        knownWorkspaces,
        targetWorkspaceId,
      );
    // Only a real org membership may select an org scope. A workspace-only
    // member of an org-owned workspace still gets the workspace entitlement
    // from /plans, but never an org record or org admin controls.
    const orgMemberId =
      owningOrgId &&
      (switchedRecord?.organizations || []).some((org) => org.id === owningOrgId)
        ? owningOrgId
        : null;
    accountStore.activeOrgId = orgMemberId;
    // Persist the selection and workspace metadata so the next activation or
    // profile refresh resolves the workspace's own org instead of falling back
    // to the first org, including workspace-only memberships.
    const patch = {
      id: accountId,
      activeOrgId: orgMemberId,
      activeWorkspaceId: targetWorkspaceId,
    };
    if (cloudWorkspaces.length) patch.workspaces = cloudWorkspaces;
    await upsertAccount(patch);
    accountStore.accounts = listAccounts();
    const preservedWorkspaces =
      restoringSameAccount && Array.isArray(cloud.workspaces?.value)
        ? cloud.workspaces.value.map((ws) => ({ ...ws }))
        : [];
    resetWorkspaceModuleState();
    if (preservedWorkspaces.length && typeof restoreWorkspaceModuleState === 'function') {
      restoreWorkspaceModuleState(preservedWorkspaces, {
        baseUrl: accountStore.serverUrl,
        accountId,
      });
    }
    cloud.activeId.value = targetWorkspaceId;
    // Re-runs the live init for the arriving account: profile, plans, identity
    // republish and the meta-room join all ride on it.
    await runWorkspaceInit();
    return { switched: true };
  });

  // The swap pointed settings at the arriving workspace's own settings.db, which
  // starts empty. `onboardingCompleted` is install-wide (the vault this device
  // set up is still the vault it opens), so carry the leaving workspace's
  // hydrated value explicitly through the store after the reload. Only when
  // missing: a workspace that holds its own answer keeps it.
  if (result.switched && carryOnboarding && !settingsStore.values.onboardingCompleted) {
    try {
      await settingsStore.set('onboardingCompleted', true);
    } catch (err) {
      console.warn('[auth] onboarding marker could not be carried:', err?.message || err);
    }
  }
  return result;
}

let switchInFlight = null;
export function switchAccount(options = {}) {
  // shortcut: a switch during a switch joins the first (a double-click);
  // upgrade to a queue if two different targets must both land.
  if (!switchInFlight) {
    switchInFlight = performSwitch(options).finally(() => {
      switchInFlight = null;
    });
  }
  return switchInFlight;
}

// Signing out of the last account leaves the app with no account to read a
// cloud workspace from, but the notes are still on this device and must stay
// reachable.
//
// Two shapes exist and they need opposite answers. Where a copy was made into
// an account (the old path, or a move the user confirmed), the local workspace
// that holds the real notes is still here and the cloud one is a subset (C-74):
// go back to the local one. Where the account adopted this device's workspace,
// there is no local twin to go back to — the workspace the user has been using
// *is* the cloud one, so it is detached in place instead: same directory, same
// notes, sync off, and the next sign-in re-attaches it by id.
async function leaveWorkspaceAfterSignOut() {
  try {
    const { listLocalWorkspaces, getActiveLocalWorkspace, switchLocalWorkspace, detachLocalWorkspace } =
      await import('@/lib/native/workspaces');
    const { runWorkspaceInit } = await import('@/composable/useAppShell');
    // The fallback switch/detach and re-init are native workspace mutations:
    // gate settings writes through them and reload whichever workspace is active.
    await runWorkspaceActivation(async () => {
      const local = (await listLocalWorkspaces().catch(() => [])) || [];
      const active = await getActiveLocalWorkspace().catch(() => null);

      // A workspace that was never synced and holds notes is the vault the user
      // had before the account: prefer it over anything the account left behind.
      const localOnly = local.find(
        (ws) =>
          ws.id !== active?.id &&
          ws.workspaceType === 'personal' &&
          !ws.cloudSync &&
          !ws.archivedAt
      );
      if (localOnly) {
        await switchLocalWorkspace(localOnly.id);
      } else if (active && active.cloudSync) {
        await detachLocalWorkspace(active.id);
      } else if (!active) {
        await switchLocalWorkspace(DEFAULT_WORKSPACE_ID);
      }
      // Sign-out reset the JS stores. Project them again from the local workspace
      // the native side just selected; a plain retrieve() skips local rows signed out.
      await runWorkspaceInit();
    });
  } catch (err) {
    console.warn('[auth] workspace on sign-out failed:', err?.message || err);
  }
}

// Sign out of one account while the others stay signed in. The live state is
// torn down only when the leaving account was the active one; the app then
// moves to a remaining account in place.
export async function signOutAccount(accountId) {
  const accountStore = useAccountStore();
  const wasActive = getActiveAccountId() === accountId;
  if (wasActive) {
    try {
      await authApi.logout({
        baseUrl: accountStore.serverUrl,
        timeoutMs: LOGOUT_TIMEOUT_MS,
      });
    } catch (err) {
      console.warn('[auth] logout server call failed:', err);
    }
    try {
      const { stopRustSync } = await import('@/utils/sync/rust-shim.js');
      await stopRustSync();
    } catch {}
    await teardownLocalAccountState();
    resetApiClient();
  }
  // Drops the record and that account's own credentials. The install-level
  // device registration stays, so the remaining accounts keep theirs.
  await accountStore.forgetAccount(accountId);
  const remaining = listAccounts();
  if (!remaining.length) {
    // Signed out nothing can list a cloud workspace, but two things still name
    // the last one: the module-level cloud list the account left behind, and
    // the native registry it wrote on its last switch. Both then win at boot,
    // so the app shows a cloud mirror (a subset of the real notes, in its own
    // folders) while the local vault looks empty (C-74).
    if (wasActive) {
      try {
        const { resetWorkspaceModuleState } = await import(
          '@/composable/useCloudWorkspaces.js'
        );
        resetWorkspaceModuleState();
      } catch (err) {
        console.warn('[auth] cloud workspace reset failed:', err);
      }
      await leaveWorkspaceAfterSignOut();
    }
    return { switched: false, reason: 'no-accounts' };
  }
  if (!wasActive) return { switched: false, reason: 'other-account-active' };
  // force: the note store was just torn down, so the arriving account has to
  // re-init even when its workspace id is the one already in the pool.
  return switchAccount({
    accountId: remaining[0].id,
    workspaceId: remaining[0].activeWorkspaceId,
    force: true,
  });
}

// The id a new account's workspace will get. Minted before registration so the
// server row and this device name the same workspace, and random so two installs
// adopting their own `default` never collide on one server.
function newWorkspaceId() {
  if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') {
    return crypto.randomUUID();
  }
  return `ws-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 12)}`;
}

// What this device would hand to a new account, or null when there is nothing to
// adopt: the active workspace is already cloud-synced, so its notes already
// belong to an account and a second one must not claim them too.
async function prepareWorkspaceAdoption() {
  try {
    const { getActiveLocalWorkspace } = await import('@/lib/native/workspaces');
    const active = await getActiveLocalWorkspace().catch(() => null);
    if (!active || active.cloudSync !== false) return null;
    return { from: active.id, targetId: newWorkspaceId(), name: active.name };
  } catch (err) {
    console.warn('[auth] workspace adoption unavailable:', err?.message || err);
    return null;
  }
}

// Rename this device's workspace to the id the server just gave the account, so
// the notes it already holds are the account's notes. Runs between the
// registration reply and the sign-in switch: by the time `performSwitch` looks
// for the arriving workspace it is this one, already here, with its notes.
// A failure is not fatal — the workspace stays local and the sign-in falls back
// to the one-time move offer.
async function completeWorkspaceAdoption(adoption, result) {
  try {
    // Only a server that said yes may have this device's workspace renamed: a
    // build without the adoption field ignores it and mints an id of its own, and
    // renaming to an id the server never created would leave the notes in a
    // workspace no account can reach.
    const serverWorkspaceId = result?.workspace?.id;
    if (!serverWorkspaceId || serverWorkspaceId !== adoption.targetId) {
      console.warn('[auth] server did not adopt this workspace; keeping it local');
      return null;
    }
    const { adoptLocalWorkspace } = await import('@/lib/native/workspaces');
    const { useCloudWorkspaces } = await import('@/composable/useCloudWorkspaces');
    const cloud = useCloudWorkspaces();
    // Adoption renames and re-activates this device's active workspace: gate
    // settings writes through the native rename and the cloud refresh/rename.
    return await runWorkspaceActivation(async () => {
      const adopted = await adoptLocalWorkspace({
        id: adoption.from,
        targetId: adoption.targetId,
        orgId: result?.organization?.id ?? null,
        ownerId: result?.user?.id ?? result?.profile?.id ?? null,
        name: adoption.name,
      });
      // The server stored a placeholder name for the workspace ("Personal", or
      // nothing at all on a paid plan, where the name is encrypted with a key the
      // server mints). Give it the name the user has been using, once the key is
      // readable — best effort, the workspace is already the right one.
      await cloud.fetchWorkspaces().catch(() => {});
      if (adoption.name) {
        await cloud.renameWorkspace(adopted.id, adoption.name).catch((err) => {
          console.warn('[auth] could not carry the workspace name over:', err?.message || err);
        });
      }
      return adopted;
    });
  } catch (err) {
    console.warn('[auth] workspace adoption failed:', err?.message || err);
    return null;
  }
}

export function useAccountAuth() {
  const accountStore = useAccountStore();

  function activeBaseUrl() {
    return accountStore.serverUrl;
  }

  function setAuthError(message) {
    accountStore.setError(message);
  }

  function clearAuthError() {
    accountStore.setError('');
  }

  function setStatus(status) {
    accountStore.setStatus(status);
  }

  async function persistToken(token, profile, accountId) {
    if (token) {
      try {
        await saveSessionToken(token, accountId);
      } catch (err) {
        console.error('[auth] persistToken failed:', err);
      }
    } else {
      await clearSessionToken(accountId);
    }
    if (profile) {
      try {
        await saveCachedProfile(profile, accountId);
      } catch (err) {
        console.error('[auth] persist profile failed:', err);
      }
    } else if (!token) {
      await clearCachedProfile(accountId);
    }
    resetApiClient();
  }

  async function fetchProfile() {
    const requestAccountId = accountStore.activeAccountId;
    const stillActive = () => accountStore.activeAccountId === requestAccountId;
    try {
      const data = await accountApi.getAccount({ baseUrl: activeBaseUrl() });
      if (data && stillActive()) {
        accountStore.setProfile(data.profile);
        accountStore.setSubscription(data.subscription);
        accountStore.setDevices(data.devices || []);
        if (data.profile) {
          await saveCachedProfile(data.profile, requestAccountId);
          if (!stillActive()) return data;
        }
        if (requestAccountId && Array.isArray(data.organizations)) {
          await upsertAccount({ id: requestAccountId, organizations: data.organizations });
          if (!stillActive()) return data;
          accountStore.accounts = listAccounts();
        }
        if (!stillActive()) return data;
        const orgs = Array.isArray(data.organizations) ? data.organizations : [];
        if (orgs.length > 0) {
          // Keep a still-valid selection; the workspace's own org wins over a
          // stale org id, and only an unselected account falls back to org[0].
          const record = listAccounts().find((a) => a.id === requestAccountId);
          const workspaceOrgId = workspaceOrgIdFor(
            orgs,
            record?.workspaces,
            accountStore.activeWorkspaceId,
          );
          const workspaceRow = (record?.workspaces || []).find(
            (ws) => ws?.id === accountStore.activeWorkspaceId,
          );
          // A workspace owned by an org missing from `/account` is a
          // workspace-only membership: never attach an unrelated org to it.
          const workspaceOnlyOrg =
            !!workspaceRow?.orgId &&
            !orgs.some((o) => o.id === workspaceRow.orgId);
          const org =
            (workspaceOrgId && orgs.find((o) => o.id === workspaceOrgId)) ||
            (!workspaceOnlyOrg &&
              (orgs.find((o) => o.id === accountStore.activeOrgId) || orgs[0]));
          const nextOrgId = org?.id ?? null;
          const nextWorkspaceId =
            accountStore.activeWorkspaceId ||
            org?.workspaces?.[0]?.id ||
            null;
          if (
            requestAccountId &&
            (record?.activeOrgId !== nextOrgId ||
              record?.activeWorkspaceId !== nextWorkspaceId)
          ) {
            await upsertAccount({
              id: requestAccountId,
              activeOrgId: nextOrgId,
              activeWorkspaceId: nextWorkspaceId,
            });
            if (!stillActive()) return data;
            accountStore.accounts = listAccounts();
          }
          if (!stillActive()) return data;
          accountStore.activeOrgId = nextOrgId;
          accountStore.activeWorkspaceId = nextWorkspaceId;
        } else {
          const record = listAccounts().find((a) => a.id === requestAccountId);
          if (accountStore.activeOrgId !== null || record?.activeOrgId) {
            accountStore.activeOrgId = null;
            if (requestAccountId) {
              await upsertAccount({ id: requestAccountId, activeOrgId: null });
              if (!stillActive()) return data;
              accountStore.accounts = listAccounts();
            }
          }
        }
      }
      return data;
    } catch (err) {
      if (err && err.status === 401) {
        // client.js already cleared the persisted token on this 401, so the session
        // is dead. Leaving the in-memory token would strand the app: REST reads
        // storage (anonymous) while ws-sync reads this store (still authenticating).
        if (accountStore.activeAccountId === requestAccountId) {
          accountStore.setToken(null, requestAccountId);
          accountStore.setStatus('anonymous');
          // Mirror the plain signOut() teardown: leftover subscription/planLimits
          // would keep a signed-out account rendering paid-plan UI.
          accountStore.setSubscription(null);
          accountStore.setPlanLimits(null, requestAccountId);
        }
        console.warn('[auth] fetchProfile 401: session rejected, signing out');
      } else {
        console.error('[auth] fetchProfile failed:', err);
      }
      return null;
    }
  }

  async function ensureDeviceId() {
    let id = null;
    try {
      // The Rust id is installation-global and survives sign-out, the secure
      // blob does not; prefer it so a re-login keeps its published identity
      // (and session device_id matches account.device_keys).
      const { getSyncDeviceId } = await import('@/utils/sync/sync-repository.js');
      id = await getSyncDeviceId();
    } catch {
      id = null;
    }
    if (!id) {
      id = await loadAccountDeviceId().catch(() => null);
    }
    if (!id) {
      id =
        typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function'
          ? crypto.randomUUID()
          : `dev-${Date.now()}-${Math.random().toString(36).slice(2, 12)}`;
    }
    try {
      await saveAccountDeviceId(id);
    } catch (err) {
      console.error('[auth] saveAccountDeviceId failed:', err);
    }
    return id;
  }

  // A local-only workspace whose notes an account has not received yet. The
  // count comes from the store without reading a single body; bodies are only
  // read once the user says to move them.
  const MOVE_DECLINED_KEY = 'beaver.localWorkspaceMoveDeclined';
  function moveDeclinedIds() {
    try {
      const parsed = JSON.parse(localStorage.getItem(MOVE_DECLINED_KEY) || '[]');
      return Array.isArray(parsed) ? parsed.filter((id) => typeof id === 'string') : [];
    } catch {
      return [];
    }
  }
  function markMoveDeclined(workspaceId) {
    try {
      const ids = moveDeclinedIds();
      if (!ids.includes(workspaceId)) {
        ids.push(workspaceId);
        localStorage.setItem(MOVE_DECLINED_KEY, JSON.stringify(ids));
      }
    } catch {
      // Worst case the question is asked again.
    }
  }
  async function pendingLocalWorkspace() {
    try {
      const { getActiveLocalWorkspace, localNotesCopied } = await import('@/lib/native/workspaces');
      const active = await getActiveLocalWorkspace().catch(() => null);
      if (!active || active.cloudSync !== false) return null;
      // One copy per local workspace, ever: a second account must not receive
      // the same notes too.
      if (await localNotesCopied(active.id).catch(() => false)) return null;
      if (moveDeclinedIds().includes(active.id)) return null;
      const { useNoteStore } = await import('@/store/note');
      const noteCount = Object.keys(useNoteStore().data || {}).length;
      return { id: active.id, name: active.name, noteCount };
    } catch (err) {
      console.warn('[auth] local workspace probe failed:', err?.message || err);
      return null;
    }
  }
  // The dialog is callback-based; this makes one question awaitable between two
  // steps of a sign-in.
  function askMove(options) {
    return new Promise((resolve) => {
      let settled = false;
      const once = (answer) => {
        if (settled) return;
        settled = true;
        resolve(answer);
      };
      import('@/lib/dialog').then(({ useDialog }) => {
        useDialog().confirm({
          ...options,
          onConfirm: () => once(true),
          onCancel: () => once(false),
        });
      });
    });
  }
  // The local notes, read while their workspace is still the active one: the
  // switch clears the note store and swaps the pool.
  async function captureLocalWorkspaceNotes() {
    try {
      const { getActiveLocalWorkspace, localNotesCopied } = await import('@/lib/native/workspaces');
      const active = await getActiveLocalWorkspace().catch(() => null);
      if (!active || active.cloudSync !== false) return null;
      if (await localNotesCopied(active.id).catch(() => false)) return null;
      const [{ useNoteStore }, { useFolderStore }, { useLabelStore }, { getSnapshots }] =
        await Promise.all([
          import('@/store/note'),
          import('@/store/folder'),
          import('@/store/label'),
          import('@/lib/native/yjs'),
        ]);
      const notes = useNoteStore().data || {};
      const ids = Object.keys(notes);
      if (!ids.length) return null;
      // Bodies are copied as stored Yjs bytes: no decryption needed, and locked
      // notes stay locked.
      const snapshots = (await getSnapshots(ids).catch(() => null)) || {};
      return {
        workspaceId: active.id,
        workspaceName: active.name,
        notes,
        folders: { ...useFolderStore().data },
        labels: [...(useLabelStore().data || [])],
        labelColors: { ...useLabelStore().colors },
        snapshots,
      };
    } catch (err) {
      console.warn('[auth] local workspace capture failed:', err?.message || err);
      return null;
    }
  }
  // Resolves false only when the copy failed, so a failure is offered again on
  // the next sign-in instead of being marked as done.
  async function seedArrivingWorkspace(captured) {
    if (!captured) return true;
    try {
      const [{ appendBatch }, { seedWorkspaceDocFromData, writeStoresFromWorkspace }, { getDeviceId }] =
        await Promise.all([
          import('@/lib/native/yjs'),
          import('@/lib/yjs/meta-store'),
          import('@/lib/yjs/helpers'),
        ]);
      const ids = Object.keys(captured.notes || {});
      const device = getDeviceId();
      const withBody = ids.filter((id) => {
        const snap = captured.snapshots?.[id];
        return typeof snap === 'string' ? snap.length > 0 : !!snap && snap.length > 0;
      });
      if (withBody.length) {
        await appendBatch(withBody, withBody.map((id) => captured.snapshots[id]), withBody.map(() => device));
      }
      seedWorkspaceDocFromData(
        captured.notes,
        captured.folders,
        captured.labels,
        captured.labelColors,
        new Set(),
        new Set(),
        new Set(),
      );
      await writeStoresFromWorkspace();
      try {
        const { kickRustSync } = await import('@/utils/sync/rust-shim');
        kickRustSync?.();
      } catch {
        // The next sync tick picks the new rows up.
      }
      return true;
    } catch (err) {
      console.warn('[auth] local workspace copy failed:', err?.message || err);
      return false;
    }
  }
  // After a confirmed move the local workspace is a second copy of notes the
  // account holds: it leaves the switcher for the kept-copies list (restorable
  // ten days). Marked copied so it is never offered again.
  async function archiveMovedLocalWorkspace(captured) {
    if (!captured?.workspaceId) return;
    try {
      const { getActiveLocalWorkspace, markLocalNotesCopied, archiveLocalWorkspace } =
        await import('@/lib/native/workspaces');
      const active = await getActiveLocalWorkspace().catch(() => null);
      if (active?.id === captured.workspaceId) return;
      await markLocalNotesCopied(captured.workspaceId);
      await archiveLocalWorkspace(captured.workspaceId);
      const { useWorkspaceStore } = await import('@/store/workspace');
      await useWorkspaceStore().retrieve();
    } catch (err) {
      console.warn('[auth] local workspace retire failed:', err?.message || err);
    }
  }
  // Both paths that arrive at an account (a sign-in and a restored session on
  // boot) run this after the switch: the offer comes BEFORE anything is copied,
  // "leave them here" is remembered per workspace, and a moved copy leaves the
  // switcher with one question, never two.
  async function handoffLocalWorkspaceNotes(accountId, failureLabel) {
    if (!accountId) return;
    const local = await pendingLocalWorkspace();
    let move = false;
    if (local && local.noteCount > 0) {
      const account = listAccounts().find((entry) => entry.id === accountId);
      const label = account?.label || account?.email || 'this account';
      const count = local.noteCount;
      move = await askMove({
        title: `Move these notes into ${label}?`,
        body: `“${local.name || 'This workspace'}” has ${count} note${count === 1 ? '' : 's'} only on this device. Move them into ${label}? A local copy stays for 10 days; leaving them keeps this workspace local.`,
        okText: 'Move them',
        cancelText: 'Leave them here',
        icon: 'riArrowRightLine',
      });
      if (!move) markMoveDeclined(local.id);
    }
    const localNotes = move ? await captureLocalWorkspaceNotes() : null;
    try {
      const { switched } = await performSwitch({ accountId, force: true });
      if (move && switched && (await seedArrivingWorkspace(localNotes))) {
        await archiveMovedLocalWorkspace(localNotes);
      }
    } catch (err) {
      console.warn(failureLabel, err?.message || err);
    }
  }

  async function performSignIn({ token, sessionToken, user, subscription, refreshToken = null, persist = true }) {
    // The passkey replies historically used `sessionToken` only; the server now
    // sends both names, and accepting either keeps sign-in working across a
    // version skew between this client and a deployed API.
    const sessionId = token || sessionToken;
    if (!sessionId) {
      throw new Error('Sign-in response did not include a session token.');
    }
    // The account id keys every credential slot. When the reply omits the user
    // the install keeps today's single-slot behaviour rather than recording an
    // account whose session it never wrote.
    // Registration replies sometimes omit the user; fetchProfile below
    // resolves the real id from the profile, so keep this mutable.
    let accountId = user?.id || null;
    if (persist) {
      try {
        const { clearImageObjectUrlCache } = await import('@/lib/api/images');
        clearImageObjectUrlCache();
      } catch {}
      await persistToken(sessionId, user, accountId);
      // Keep the rotating refresh token beside the session so a later 401 can
      // be recovered silently instead of signing the user out.
      if (refreshToken) {
        try {
          const { saveRefreshToken } = await import('@/lib/account-storage');
          await saveRefreshToken(refreshToken, accountId);
        } catch (err) {
          console.error('[auth] persist refresh token failed:', err);
        }
      }
    }
    accountStore.setToken(sessionId);
    setStatus('authenticated');
    if (user) accountStore.setProfile(user);
    if (subscription) accountStore.setSubscription(subscription);
    // Record and activate the account *before* talking to the server: the API
    // client picks the credential by the active account id, so a fetch issued
    // while the previous account is still active would come back with the
    // previous account's profile and store it under the new id.
    if (persist && accountId) {
      try {
        await accountStore.persistActiveAccount({
          id: accountId,
          email: user?.email || null,
          serverUrl: accountStore.serverUrl,
          profile: user || {},
        });
      } catch (err) {
        console.warn('[auth] account record seed failed:', err?.message || err);
      }
    }
    const accountData = await fetchProfile();
    // A fresh registration may not echo the user id. The profile we just
    // fetched is authoritative — without this the account record is never
    // seeded and the local-notes handover is silently skipped.
    if (!accountId && accountData?.profile?.id) accountId = accountData.profile.id;
    // Re-arm realtime: a prior sign-out called `stop()`, which dropped every
    // provider. Without this, rooms stay dead until an app restart (L7).
    try {
      const { getWsSync } = await import('@/lib/sync/ws-sync.js');
      getWsSync().start({ userInitiated: true });
    } catch (err) {
      console.warn('[auth] ws re-arm failed:', err?.message || err);
    }
    // E2E identity: ensure a keypair exists and the server knows its public key
    try {
      const identity = await loadOrCreateIdentity();
      const deviceId = await ensureDeviceId();
      const userKem = accountStore.profile?.kemPublicKey;
      if (!userKem || userKem !== identity.publicKeyHex) {
        await publishIdentity(identity, deviceId, activeBaseUrl());
        await fetchProfile();
      }
    } catch (err) {
      console.warn('[e2e] identity reconcile failed:', err?.message);
    }
    // The account list is what the switcher renders, so every sign-in records
    // itself there; persistActiveAccount also makes it the active one.
    if (persist && accountId) {
      try {
        const profile = accountData?.profile || user || {};
        await accountStore.persistActiveAccount({
          id: accountId,
          email: profile.email || null,
          serverUrl: accountStore.serverUrl,
          profile,
          subscription: accountStore.subscription,
          // Never copy the leaving account's live planLimits into this record:
          // the arriving account's own cache/fetch is the only source.
          organizations: accountData?.organizations || [],
          activeOrgId: accountStore.activeOrgId,
          activeWorkspaceId: accountStore.activeWorkspaceId,
          workspaces: (accountData?.organizations || []).flatMap((org) => org.workspaces || []),
        });
      } catch (err) {
        console.warn('[auth] account record persist failed:', err?.message || err);
      }
    }
    // Adding an account used to end in a reload, which re-derived the active
    // workspace for the arriving account. In place nothing did, so the notes
    // list and the sync scope stayed on the account we just left. The switch
    // re-runs the workspace init, which is also where a leftover local copy is
    // offered to the account (useWorkspaceTwin).
    if (persist && accountId) {
      try {
        await performSwitch({ accountId, force: true });
      } catch (err) {
        console.warn('[auth] workspace switch after sign-in failed:', err?.message || err);
      }
      await handoffLocalWorkspaceNotes(accountId, '[auth] workspace handover after sign-in failed:');
    }
    // The banner describes the credential this sign-in just replaced; the next
    // sync tick reports its own state, so a stale "Session expired" must not
    // survive a successful sign-in.
    try {
      const { useSyncProgressStore } = await import('@/store/sync-progress');
      useSyncProgressStore().clearAuthFailure();
    } catch (err) {
      console.warn('[auth] clearing the stale session banner failed:', err?.message || err);
    }
    // Settings renders "Your devices" from this list. A sign-in done from that
    // page kept the pre-sign-in list ("No active devices") until Refresh.
    try {
      await listActiveSessions();
    } catch {
      // listActiveSessions already surfaced the failure on the account store.
    }
    return { token: sessionId, user, subscription };
  }

  async function runAuthFlow(fn) {
    clearAuthError();
    setStatus('authenticating');
    accountStore.setBusy(true);
    try {
      return await fn();
    } catch (err) {
      setStatus('anonymous');
      setAuthError(normalizeError(err));
      throw err;
    } finally {
      accountStore.setBusy(false);
    }
  }

  async function signInWithPasskey(email) {
    return runAuthFlow(async () => {
      const normalizedEmail = String(email || '').trim();
      if (!normalizedEmail) {
        throw new Error('Email is required.');
      }
      await ensureDeviceId();
      const requestOptions = await authApi.passkeyLoginBegin(normalizedEmail, {
        baseUrl: activeBaseUrl(),
      });
      const result = await authApi.passkeyLoginComplete(
        normalizedEmail,
        { baseUrl: activeBaseUrl() },
        requestOptions
      );
      return performSignIn(result || {});
    });
  }

  async function signUpWithPasskey(email) {
    return runAuthFlow(async () => {
      const normalizedEmail = String(email || '').trim();
      if (!normalizedEmail) {
        throw new Error('Email is required.');
      }
      await ensureDeviceId();
      const deviceLabel = deriveDeviceLabel();
      const createOptions = await authApi.passkeyRegisterBegin(
        normalizedEmail,
        deviceLabel,
        { baseUrl: activeBaseUrl() }
      );
      const result = await authApi.passkeyRegisterComplete(
        normalizedEmail,
        { baseUrl: activeBaseUrl() },
        createOptions
      );
      await ensureDeviceId();
      return performSignIn(result || {});
    });
  }

  async function signInWithPassword(email, password) {
    return runAuthFlow(async () => {
      const normalizedEmail = String(email || '').trim();
      if (!normalizedEmail || !password) {
        throw new Error('Email and password are required.');
      }
      await ensureDeviceId();
      const result = await authApi.passwordLogin(normalizedEmail, password, {
        baseUrl: activeBaseUrl(),
      });
      return performSignIn(result || {});
    });
  }

  async function signUpWithPassword(email, password, username) {
    return runAuthFlow(async () => {
      const normalizedEmail = String(email || '').trim();
      if (!normalizedEmail || !password) {
        throw new Error('Email and password are required.');
      }
      if (password.length < 12) {
        throw new Error('Password must be at least 12 characters.');
      }
      const identity = await loadOrCreateIdentity();
      await ensureDeviceId();
      // A new account takes over the workspace this device already has instead
      // of receiving a copy of its notes: the id is minted here so it can never
      // collide with another install's, the server creates the account's
      // workspace with it, and the local directory is renamed to it below. A
      // workspace that is already cloud-synced is not a candidate (the notes are
      // already in an account).
      const adoption = await prepareWorkspaceAdoption();
      let result;
      try {
        result = await authApi.passwordRegister(normalizedEmail, password, {
          baseUrl: activeBaseUrl(),
          kemPublicKey: identity.publicKeyHex,
          username: typeof username === 'string' ? username.trim().slice(0, 50) : undefined,
          workspaceId: adoption?.targetId,
        });
      } catch (err) {
        // A workspace id already taken on this server answers 409 registration
        // failed, which reads as "the account could not be created". An account
        // is the user's goal and adoption is an optimisation, so retry once
        // without it: the notes then arrive through the one-time move offer.
        if (!adoption || err?.status !== 409) throw err;
        result = await authApi.passwordRegister(normalizedEmail, password, {
          baseUrl: activeBaseUrl(),
          kemPublicKey: identity.publicKeyHex,
          username: typeof username === 'string' ? username.trim().slice(0, 50) : undefined,
        });
      }
      if (adoption) await completeWorkspaceAdoption(adoption, result);
      return performSignIn(result || {});
    });
  }

  async function signOut() {
    const accountId = accountStore.activeAccountId;
    if (accountId) return signOutAccount(accountId);
    try {
      await authApi.logout({
        baseUrl: activeBaseUrl(),
        timeoutMs: LOGOUT_TIMEOUT_MS,
      });
    } catch (err) {
      console.warn('[auth] logout server call failed:', err);
    }
    try {
      const { stopRustSync } = await import('@/utils/sync/rust-shim.js');
      await stopRustSync();
    } catch {}
    await teardownLocalAccountState();
    resetApiClient();
    setStatus('anonymous');
  }

  async function signOutEverywhere() {
    clearAuthError();
    try {
      const result = await authApi.revokeAllSessions({
        baseUrl: activeBaseUrl(),
        keepCurrent: true,
      });
      return result;
    } catch (err) {
      setAuthError(normalizeError(err));
      throw err;
    }
  }

  async function listActiveSessions() {
    try {
      const sessions = await authApi.listSessions({
        baseUrl: activeBaseUrl(),
      });
      accountStore.setActiveSessions(sessions || []);
      return sessions || [];
    } catch (err) {
      setAuthError(normalizeError(err));
      throw err;
    }
  }

  async function revokeActiveSession(id) {
    try {
      await authApi.revokeSession(id, { baseUrl: activeBaseUrl() });
      await listActiveSessions();
    } catch (err) {
      setAuthError(normalizeError(err));
      throw err;
    }
  }

  async function refreshProfile() {
    return fetchProfile();
  }

  async function revokeDevice(deviceId) {
    try {
      await accountApi.deleteDevice(deviceId, {
        baseUrl: activeBaseUrl(),
      });
      await fetchProfile();
    } catch (err) {
      setAuthError(normalizeError(err));
      throw err;
    }
  }

  async function deleteAccount(password, workspaceActions) {
    clearAuthError();
    accountStore.setBusy(true);
    try {
      await accountApi.deleteAccount(password, workspaceActions, { baseUrl: activeBaseUrl() });
      try {
        const { stopRustSync } = await import('@/utils/sync/rust-shim.js');
        await stopRustSync();
      } catch {}
      await teardownLocalAccountState();
      await clearAllAccountStorage();
      resetApiClient();
      accountStore.removeAccount(accountStore.activeAccountId);
      if (accountStore.accounts.length === 0) {
        setStatus('anonymous');
        accountStore.setProfile(null);
        accountStore.setSubscription(null);
        accountStore.setPlanLimits(null);
        accountStore.setDevices([]);
        accountStore.setActiveSessions([]);
      }
    } catch (err) {
      setAuthError(normalizeError(err));
      throw err;
    } finally {
      accountStore.setBusy(false);
    }
  }

  async function hydrate() {
    const token = await loadSessionToken();
    if (!token) {
      setStatus('anonymous');
      const cached = await loadCachedProfile();
      if (cached) {
        accountStore.setProfile(cached);
      }
      return false;
    }
    accountStore.setToken(token);
    setStatus('authenticated');
    const cached = await loadCachedProfile();
    if (cached) accountStore.setProfile(cached);
    await ensureDeviceId();
    await fetchProfile();
    // A restored session still has to land on the account's workspace: the
    // native registry may point at the one left behind by the last sign-out, and
    // the workspace init this switch runs is also what resolves a leftover local
    // copy (useWorkspaceTwin).
    const accountId = getActiveAccountId();
    if (accountId) {
      try {
        await performSwitch({ accountId, force: true });
      } catch (err) {
        console.warn('[auth] workspace switch after restore failed:', err?.message || err);
      }
      await handoffLocalWorkspaceNotes(accountId, '[auth] workspace handover after restore failed:');
    }
    return true;
  }

  // A skipped seed used to return `false` with nothing recorded, so the
  // onboarding "seeding" phase resolved having done nothing. Report the reason
  // through the seedStatus/seedError pair the failure panel already renders.
  function skipSeed(reason, message) {
    logger.error(`[auth] cloud sync seed skipped: ${reason}`);
    accountStore.setSeedStatus('error');
    accountStore.setSeedError(message);
    return { started: false, reason };
  }

  async function triggerSeed(onProgress) {
    if (!accountStore.isAuthenticated) {
      return skipSeed('not-authenticated', 'Sign in to set up cloud sync.');
    }
    if (!accountStore.isPaidPlan) {
      // A free plan is not a failure: the seed error made every free sign-in
      // show the paid-plan notice. The log keeps the reason.
      logger.info('[auth] cloud sync seed skipped: plan-not-paid');
      accountStore.setSeedStatus('idle');
      accountStore.setSeedError(null);
      return { started: false, reason: 'plan-not-paid' };
    }

    // The resolver decides the transport; the stored row is a legacy
    // preference and is never rewritten here. A paid workspace seeds the cloud
    // even if a folder path from before the upgrade is still on disk.
    const { activeSyncMode } = await import('@/lib/sync-mode.js');
    if (activeSyncMode(accountStore) !== 'cloud') {
      return skipSeed(
        'transport-not-cloud',
        'Sync is set to a local folder, so there is no cloud copy to seed.'
      );
    }

    // A locked (or not-yet-created) vault cannot seed: the Rust scheduler
    // returns idle without ever emitting progress, which surfaced as an 8s
    // "Sync setup timed out" on fresh devices that signed in before entering
    // their Notes password. Report the real cause immediately instead.
    const { isKeyLoaded } = await import('@/utils/crypto/encryption.js');
    if (!isKeyLoaded()) {
      return skipSeed(
        'vault-locked',
        'Unlock your Notes password to finish setting up sync.'
      );
    }

    accountStore.setSeedStatus('seeding');
    accountStore.setSeedError('');
    accountStore.setSeedProgress({ phase: 'starting', uploaded: 0, total: 0 });

    // Listen before starting the scheduler: Rust runs a tick immediately on
    // `sync:start`, so subscribing afterwards would race the first `seed`.
    await stopSeedWatch();
    const { backend } = await import('@/lib/tauri-bridge');
    const { describeStatus } = await import('@/store/sync-progress');

    let resolveStarted;
    const started = new Promise((resolve) => {
      resolveStarted = resolve;
    });
    let settled = false;
    let sawActivity = false;
    const finish = () => {
      if (settled) return;
      settled = true;
      resolveStarted();
    };

    const handleProgress = (payload) => {
      const phase = payload?.phase;
      if (!phase) return;
      sawActivity = true;
      const progress = {
        phase,
        uploaded: payload.processed || 0,
        total: payload.total || 0,
      };
      accountStore.setSeedProgress(progress);
      onProgress?.(progress);
      if (SEED_START_PHASES.has(phase)) finish();
      if (phase === 'done') {
        accountStore.setSeedStatus('done');
        stopSeedWatch();
      }
    };

    const onStatus = (payload) => {
      const status = payload?.status;
      if (!status || status === 'syncing' || status === 'idle') return;
      if (status === 'complete') {
        if (accountStore.seedStatus === 'seeding') {
          accountStore.setSeedStatus('done');
        }
        stopSeedWatch();
        return;
      }
      if (SEED_TRANSIENT_STATUSES.has(status)) return;
      const described = describeStatus(status, payload?.message);
      accountStore.setSeedStatus('error');
      accountStore.setSeedError(
        described?.text || payload?.message || 'Sync setup failed.',
      );
      finish();
      stopSeedWatch();
    };

    const onError = (payload) => {
      accountStore.setSeedStatus('error');
      accountStore.setSeedError(payload?.message || 'Sync setup failed.');
      finish();
      stopSeedWatch();
    };

    seedWatchUnlisten = [
      await backend.listenPayload('sync:progress', handleProgress),
      await backend.listenPayload('sync:status', onStatus),
      await backend.listenPayload('sync:error', onError),
    ];

    try {
      const { initAppSync } = await import('@/utils/sync/app-sync.js');
      const { startRustSync, kickRustSync } = await import(
        '@/utils/sync/rust-shim.js'
      );
      await initAppSync({ userInitiated: true });
      // initAppSync may skip when no target is configured; seed always has a
      // cloud target, so start the scheduler explicitly to reset its guards.
      await startRustSync();
      kickRustSync();
    } catch (err) {
      logger.error('[auth] seed failed:', err?.message || err);
      accountStore.setSeedStatus('error');
      accountStore.setSeedError(err?.message || 'Sync setup failed.');
      await stopSeedWatch();
      return { started: false, reason: 'start-failed' };
    }

    await Promise.race([
      started,
      new Promise((resolve) => setTimeout(resolve, SEED_START_TIMEOUT_MS)),
    ]);

    if (!settled && !sawActivity) {
      logger.error('[auth] seed did not start within timeout');
      accountStore.setSeedStatus('error');
      accountStore.setSeedError('Sync setup timed out.');
      await stopSeedWatch();
      return { started: false, reason: 'start-timeout' };
    }
    return { started: true, reason: null };
  }

  onMounted(() => {
    hydrate().catch((err) => console.error('[auth] hydrate failed:', err));
  });

  return {
    signInWithPasskey,
    signUpWithPasskey,
    signInWithPassword,
    signUpWithPassword,
    // Recovery (Onboarding.vue) re-enters the normal sign-in path instead of
    // hand-saving a bare token.
    performSignIn,
    signOut,
    signOutAccount,
    signOutEverywhere,
    switchAccount,
    listActiveSessions,
    revokeActiveSession,
    refreshProfile,
    revokeDevice,
    deleteAccount,
    hydrate,
    deriveDeviceLabel,
    triggerSeed,
  };
}
