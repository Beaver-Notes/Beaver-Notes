import { onMounted } from 'vue';
import { useAccountStore } from '@/store/account';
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
import { getActiveAccountId, listAccounts } from '@/lib/accounts-index';
import * as authApi from '@/lib/api/auth';
import * as accountApi from '@/lib/api/account';
import { loadOrCreateIdentity, publishIdentity } from '@/utils/crypto/identity';
import { logger } from '@/utils/logger';

// The local workspace every install has (src-tauri/src/shared/mod.rs).
const DEFAULT_WORKSPACE_ID = 'default';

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
  try {
    const { clearSearchIndex } = await import('@/utils/note/search.js');
    clearSearchIndex();
  } catch (err) {
    console.warn('[auth] search index teardown failed:', err);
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

// In place, no reload: the leaving account is flushed and torn down while it
// is still the active one, so nothing pending can be posted under the
// arriving account's token.
async function performSwitch({ accountId, workspaceId, force = false } = {}) {
  const accountStore = useAccountStore();
  const { useCloudWorkspaces, resetWorkspaceModuleState } = await import(
    '@/composable/useCloudWorkspaces.js'
  );
  const cloud = useCloudWorkspaces();
  const [{ useWorkspaceStore }, { runWorkspaceInit }] = await Promise.all([
    import('@/store/workspace'),
    import('@/composable/useAppShell'),
  ]);
  const record = listAccounts().find((account) => account.id === accountId);
  if (!record) return { switched: false, reason: 'unknown-account' };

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

  await accountStore.activateAccount(accountId);
  accountStore.activeWorkspaceId = targetWorkspaceId;
  resetWorkspaceModuleState();
  cloud.activeId.value = targetWorkspaceId;
  // Re-runs the live init for the arriving account: profile, plans, identity
  // republish and the meta-room join all ride on it.
  await runWorkspaceInit();
  return { switched: true };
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

// Sign out of one account while the others stay signed in. The live state is
// torn down only when the leaving account was the active one; the app then
// moves to a remaining account in place.
export async function signOutAccount(accountId) {
  const accountStore = useAccountStore();
  const wasActive = getActiveAccountId() === accountId;
  if (wasActive) {
    try {
      await authApi.logout({ baseUrl: accountStore.serverUrl });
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
  if (!remaining.length) return { switched: false, reason: 'no-accounts' };
  if (!wasActive) return { switched: false, reason: 'other-account-active' };
  // force: the note store was just torn down, so the arriving account has to
  // re-init even when its workspace id is the one already in the pool.
  return switchAccount({
    accountId: remaining[0].id,
    workspaceId: remaining[0].activeWorkspaceId,
    force: true,
  });
}

// Notes made before an account existed live in a local-only workspace. Adding
// an account moves the app to the arriving account's workspace, so capture the
// local notes first and copy them after the swap.
async function captureLocalWorkspaceNotes() {
  try {
    const { getActiveLocalWorkspace, localNotesCopied } = await import(
      '@/lib/native/workspaces'
    );
    const active = await getActiveLocalWorkspace().catch(() => null);
    if (!active || active.cloudSync !== false) return null;
    // One copy per local workspace, ever. Without this, signing into a second
    // account while the local workspace is active copies the same notes into
    // that account's workspace too.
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

// Resolves false only when the copy failed, so the caller retries on the next
// sign-in instead of marking the local workspace as copied.
async function seedArrivingWorkspace(captured) {
  if (!captured) return true;
  try {
    const [{ appendBatch }, { getDeviceId }, { getWorkspaceDoc }, { getSetting, setSetting }] = await Promise.all([
      import('@/lib/native/yjs'),
      import('@/lib/yjs/helpers'),
      import('@/lib/yjs/meta-doc'),
      import('@/lib/settings'),
    ]);
    // The pool swap pointed settings at a fresh settings.db with no rows. Carry
    // the completed marker over, or the router sends the user back through
    // onboarding on the next restart (localStorage alone is install-wide and
    // not the source of truth after the swap).
    if (await getSetting('onboardingCompleted')) {
      await setSetting('onboardingCompleted', true);
    }
    // Copy only the ids the arriving workspace does not already have: a second
    // sign-in, or a workspace seeded elsewhere, must not get duplicates or
    // overwritten metadata.
    const existing = new Set(getWorkspaceDoc().getMap('notes').keys());
    const notes = Object.fromEntries(
      Object.entries(captured.notes).filter(([id]) => !existing.has(id)),
    );
    const ids = Object.keys(notes);
    if (!ids.length) return true;
    const withBytes = ids.filter((id) => captured.snapshots[id]?.length);
    if (withBytes.length) {
      const device = getDeviceId();
      await appendBatch(
        withBytes,
        withBytes.map((id) => captured.snapshots[id]),
        withBytes.map(() => device),
      );
    }
    // A note can hold content in the store with no stored bytes yet; convert
    // those instead of copying, skipping ids already written above.
    const rest = ids
      .filter((id) => !withBytes.includes(id))
      .map((id) => notes[id]);
    if (rest.length) {
      const { convertLegacyNotesToYjs } = await import(
        '@/utils/onboarding/legacyContentToYjs'
      );
      await convertLegacyNotesToYjs(rest, {
        alreadyConvertedIds: new Set(withBytes),
      });
    }
    const { seedWorkspaceDocFromData, writeStoresFromWorkspace } = await import(
      '@/lib/yjs/meta-store'
    );
    await seedWorkspaceDocFromData(
      notes,
      captured.folders,
      captured.labels,
      captured.labelColors,
      {},
      {},
      new Set(),
    );
    // Project the seeded doc into the stores now, instead of waiting for the
    // observer tick, so the notes list is populated before the page repaints.
    await writeStoresFromWorkspace();
    // Push the copies on the next cycle rather than waiting for an edit.
    const { kickRustSync } = await import('@/utils/sync/rust-shim');
    kickRustSync?.();
    return true;
  } catch (err) {
    console.warn('[auth] local workspace copy failed:', err?.message || err);
    return false;
  }
}

// The copy leaves the local workspace untouched. Once it is done, ask whether
// to delete it; the backend keeps the files for ten days so the answer stays
// reversible. The marker makes both the copy and this question one-shot.
async function offerArchiveOfLocalWorkspace(captured) {
  if (!captured?.workspaceId) return;
  try {
    const { getActiveLocalWorkspace, markLocalNotesCopied, archiveLocalWorkspace } =
      await import('@/lib/native/workspaces');
    // Signed in offline: the account kept the local workspace, so there is no
    // second copy to delete.
    const active = await getActiveLocalWorkspace().catch(() => null);
    if (active?.id === captured.workspaceId) return;
    await markLocalNotesCopied(captured.workspaceId);
    const { useDialog } = await import('@/lib/dialog');
    const name = captured.workspaceName || 'the local workspace';
    useDialog().confirm({
      title: 'Workspace copied',
      body: `Your notes from “${name}” are now in this account's workspace. Delete the local copy? It can be restored for 10 days.`,
      okText: 'Delete local copy',
      cancelText: 'Keep it',
      icon: 'riDeleteBin6Line',
      async onConfirm() {
        try {
          await archiveLocalWorkspace(captured.workspaceId);
          const { useWorkspaceStore } = await import('@/store/workspace');
          await useWorkspaceStore().retrieve();
        } catch (err) {
          useDialog().alert({
            title: 'Could not delete the local copy',
            description: err?.message || 'Nothing was removed.',
          });
        }
      },
    });
  } catch (err) {
    console.warn(
      '[auth] local workspace delete prompt failed:',
      err?.message || err,
    );
  }
}

// Moving the notes out of a local-only workspace is needed on both paths that
// can arrive at an account: an interactive sign-in and a restored session on
// boot. Keep the capture BEFORE the switch — it clears the note store and
// swaps the pool, so the local notes are only readable at that moment.
async function handoffLocalWorkspaceNotes(accountId, failureLabel) {
  if (!accountId) return;
  const localNotes = await captureLocalWorkspaceNotes();
  try {
    const { switched } = await performSwitch({ accountId, force: true });
    if (switched && (await seedArrivingWorkspace(localNotes))) {
      await offerArchiveOfLocalWorkspace(localNotes);
    }
  } catch (err) {
    console.warn(failureLabel, err?.message || err);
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
    try {
      const data = await accountApi.getAccount({ baseUrl: activeBaseUrl() });
      if (data) {
        accountStore.setProfile(data.profile);
        accountStore.setSubscription(data.subscription);
        accountStore.setDevices(data.devices || []);
        if (data.profile) {
          await saveCachedProfile(data.profile);
        }
        if (data.organizations?.length > 0) {
          const org = data.organizations[0];
          accountStore.activeOrgId = org.id;
          if (org.workspaces?.length > 0) {
            accountStore.activeWorkspaceId = org.workspaces[0].id;
          }
        }
      }
      return data;
    } catch (err) {
      if (err && err.status === 401) {
        // client.js already cleared the persisted token on this 401, so the session
        // is dead. Leaving the in-memory token would strand the app: REST reads
        // storage (anonymous) while ws-sync reads this store (still authenticating).
        accountStore.setToken(null);
        accountStore.setStatus('anonymous');
        // Mirror the plain signOut() teardown: leftover subscription/planLimits
        // would keep a signed-out account rendering paid-plan UI.
        accountStore.setSubscription(null);
        accountStore.setPlanLimits(null);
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
          planLimits: accountStore.planLimits,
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
    // list and the sync scope stayed on the account we just left.
    if (persist && accountId) {
      await handoffLocalWorkspaceNotes(accountId, '[auth] workspace handover after sign-in failed:');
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
      const result = await authApi.passwordRegister(normalizedEmail, password, {
        baseUrl: activeBaseUrl(),
        kemPublicKey: identity.publicKeyHex,
        username: typeof username === 'string' ? username.trim().slice(0, 50) : undefined,
      });
      return performSignIn(result || {});
    });
  }

  async function signOut() {
    try {
      await authApi.logout({ baseUrl: activeBaseUrl() });
    } catch (err) {
      console.warn('[auth] logout server call failed:', err);
    }
    try {
      const { stopRustSync } = await import('@/utils/sync/rust-shim.js');
      await stopRustSync();
    } catch {}
    await teardownLocalAccountState();
    await clearAllAccountStorage();
    resetApiClient();
    setStatus('anonymous');
    accountStore.setToken(null);
    accountStore.setProfile(null);
    accountStore.setSubscription(null);
    accountStore.setPlanLimits(null);
    accountStore.setDevices([]);
    accountStore.setActiveSessions([]);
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

  async function deleteAccount(password) {
    clearAuthError();
    accountStore.setBusy(true);
    try {
      await accountApi.deleteAccount(password, { baseUrl: activeBaseUrl() });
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
    // A restored session used to register the arriving cloud workspace but
    // never copy the local notes into it, leaving them stranded in 'default'.
    const accountId = getActiveAccountId();
    await handoffLocalWorkspaceNotes(accountId, '[auth] workspace handover after restore failed:');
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
      return skipSeed(
        'plan-not-paid',
        'Cloud sync needs a paid plan. Your notes stay on this device.'
      );
    }

    const settings = await import('@/lib/settings');
    const transportSetting = settings.getSettingSync('syncTransport');
    const { normalizeSyncTransport } = await import('@/lib/api/types.js');
    if (normalizeSyncTransport(transportSetting) !== 'remote') {
      // Folder mode requires a chosen folder: an empty sync path means the
      // `folder` value is just the unset default (Settings sign-in never
      // writes syncTransport), so adopt remote for this paid account and seed.
      const syncPath = settings.getSettingSync('syncPath');
      if (accountStore.isPaidPlan && !String(syncPath ?? '').trim()) {
        await settings.setSetting('syncTransport', 'remote');
      } else {
        return skipSeed(
          'transport-not-remote',
          'Sync is set to a local folder, so there is no cloud copy to seed.'
        );
      }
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
