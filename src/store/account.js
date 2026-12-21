import { defineStore } from 'pinia';
import { useSettingsStore } from '@/store/settings';
import { getInternalSetting, setInternalSetting } from '@/lib/settings-internal';
import { PAID_PLANS, PLAN_NAMES } from '@/lib/api/types';
import {
  getActiveAccountId,
  listAccounts,
  loadIndex,
  removeAccountRecord,
  setActiveAccountId,
  upsertAccount,
} from '@/lib/accounts-index';
import { clearAllAccountStorage, loadSessionToken } from '@/lib/account-storage';
import {
  OFFICIAL_SERVER_ORIGIN,
  isOfficialServer,
  IS_TEST_BUILD,
  LOCAL_SYNC_API_URL,
} from '@/lib/server-url';

// Last known good GET /plans payload. Internal row, never Pinia user settings
// or syncable preferences.
async function getCachedPlanLimits() {
  let cached;
  try {
    cached = await getInternalSetting('accountPlanLimits');
  } catch {
    return null;
  }
  if (!cached) return null;
  // Only trust it if it describes a plan we still know about.
  return typeof cached.plan === 'string' &&
    Number.isFinite(cached.quotaBytes) &&
    (cached.historyDays === null || Number.isFinite(cached.historyDays))
    ? cached
    : null;
}

function workspaceMetaFor(state, account) {
  if (!state.activeWorkspaceId) return null;
  return (
    (account?.workspaces || []).find(
      (workspace) => workspace?.id === state.activeWorkspaceId,
    ) ?? null
  );
}

function resolveActiveOrg(state) {
  const account = state.accounts.find((a) => a.id === state.activeAccountId);
  const orgs = account?.organizations ?? [];
  const workspaceMeta = workspaceMetaFor(state, account);
  // An org-owned workspace carries its owning org's entitlement even if the
  // stored org selection is stale or absent.
  const owningOrg = state.activeWorkspaceId
    ? orgs.find(
        (o) =>
          (workspaceMeta?.orgId && o.id === workspaceMeta.orgId) ||
          (o.workspaces || []).some((w) => w.id === state.activeWorkspaceId),
      )
    : null;
  if (owningOrg) return owningOrg;
  // A cached workspace that belongs to an org missing from `organizations` is
  // a workspace-only membership: never borrow an unrelated stored org record.
  if (state.activeWorkspaceId && workspaceMeta) return null;
  return orgs.find((o) => o.id === state.activeOrgId) ?? null;
}

function resolvePlan(state, activeOrg) {
  // Org subscription first, workspace-only fallback, legacy fallback,
  // fail-closed to free.
  const orgPlan = activeOrg?.subscription?.plan;
  if (orgPlan) return orgPlan;
  if (!activeOrg && state.activeWorkspaceId) {
    const account = state.accounts.find((a) => a.id === state.activeAccountId);
    const workspaceMeta = workspaceMetaFor(state, account);
    const orgs = account?.organizations ?? [];
    const knownPersonalWorkspace = !!workspaceMeta && !workspaceMeta.orgId;
    const workspaceOnlyOrg =
      !!workspaceMeta?.orgId || (!!state.activeWorkspaceId && orgs.length === 0);
    if (
      workspaceOnlyOrg &&
      !knownPersonalWorkspace &&
      typeof state.planLimits?.plan === 'string'
    ) {
      // GET /plans was scoped to this workspace; the server already verified
      // the caller's participation, so its effective plan is authoritative.
      return state.planLimits.plan;
    }
  }
  return state.subscription?.plan ?? PLAN_NAMES.FREE;
}

export const useAccountStore = defineStore('account', {
  state: () => {
    const settings = useSettingsStore();
    return {
      status: 'anonymous',
      // A dev or duo build starts on the local test API: built by hand (no
      // `.env.development`) this default was production, and the client's own
      // guard then refused every request.
      _serverUrl: null,
      get serverUrl() {
        return (
          this._serverUrl ||
          settings.values.beaverAccountServerUrl ||
          (IS_TEST_BUILD ? LOCAL_SYNC_API_URL : OFFICIAL_SERVER_ORIGIN)
        );
      },
      set serverUrl(value) {
        this._serverUrl = value;
      },
      token: null,
    accounts: [],
    activeAccountId: null,
    activeOrgId: null,
    activeWorkspaceId: null,
    // Legacy fields for compat.
    profile: null,
    subscription: null,
    // Limits for the effective plan, from GET /plans. Falls back to the last
    // known good value so a down server does not blank the plan UI. Null until
    // either source has produced something.
    planLimits: null,
    // Install-level cache hydrated once from the internal row at boot, tagged
    // with the account it was read for. Kept separate from the live
    // `planLimits` above: a previous account's cached or live limits must
    // never leak into the next account on switch.
    _hydratedPlanLimits: null,
    devices: [],
    activeSessions: [],
    error: '',
    busy: false,
    seedStatus: 'idle',
    seedProgress: { total: 0, uploaded: 0, phase: '' },
      seedError: '',
    };
  },

  getters: {
    isAuthenticated: (state) => state.status === 'authenticated' && !!state.token,
    isAnonymous: (state) => state.status === 'anonymous',
    isOfficialServer: (state) => isOfficialServer(state.serverUrl),
    // History is a plan capability: free accounts (historyDays 0) have none.
    // Null means unlimited or not loaded yet, so keep the UI available.
    canUseHistory() {
      return this.isAuthenticated && this.historyDays !== 0;
    },

    activeAccount: (state) =>
      state.accounts.find((a) => a.id === state.activeAccountId) ?? null,

    activeOrg: (state) => resolveActiveOrg(state),

    plan: (state) => resolvePlan(state, resolveActiveOrg(state)),

    isPaidPlan: (state) =>
      PAID_PLANS.includes(resolvePlan(state, resolveActiveOrg(state))),

    canUseCloudSync(state) {
      if (state.status !== 'authenticated') return false;
      return this.isPaidPlan;
    },

    storageUsedPercent: (state) =>
      state.subscription?.storage?.usedPercent ?? 0,

    // Null = not loaded yet, 0 = genuinely no history (free). Callers must treat
    // null as "unknown", not as "none".
    historyDays: (state) => state.planLimits?.historyDays ?? null,
    planQuotaBytes: (state) => state.planLimits?.quotaBytes ?? null,
  },

  actions: {
    setStatus(status) {
      this.status = status;
    },

    setError(message) {
      this.error = message || '';
    },

    setBusy(value) {
      this.busy = !!value;
    },

    // Fail-closed: only http(s) URLs are stored. Returns false when refused.
    // Non-loopback cleartext is additionally blocked by the desktop CSP.
    setServerUrl(url) {
      const next = (url || '').trim().replace(/\/+$/, '');
      let protocol = '';
      try {
        protocol = new URL(next).protocol;
      } catch {
        return false;
      }
      if (protocol !== 'http:' && protocol !== 'https:') return false;
      this.serverUrl = next;
      return true;
    },

    setToken(token, accountId = this.activeAccountId) {
      // A refresh can land after the user switched away; the token belongs to the
      // account that made the call, not to whichever one is active by then.
      if (accountId && accountId !== this.activeAccountId) return;
      this.token = token || null;
    },

    setProfile(profile) {
      this.profile = profile || null;
    },

    setSubscription(subscription) {
      this.subscription = subscription || null;
    },

    setPlanLimits(limits, accountId = this.activeAccountId) {
      if (accountId !== this.activeAccountId) return;
      const next = limits || null;
      this.planLimits = next;
      // Only the currently active account may use these as its fallback cache.
      this._hydratedPlanLimits =
        next && accountId ? { accountId, limits: next } : null;
      // Fire and forget: the cache is an optimisation, never authoritative.
      // Internal row: never Pinia user state and never synced.
      setInternalSetting('accountPlanLimits', next).catch(() => {});
    },

    setDevices(devices) {
      this.devices = Array.isArray(devices) ? devices : [];
    },

    setActiveSessions(sessions) {
      this.activeSessions = Array.isArray(sessions) ? sessions : [];
    },

    // Multi-account actions

    // Restart path: the accounts and their cached lists come back from the index,
    // and whichever one was active is re-selected.
    async hydrateAccounts() {
      const cachedLimits = await getCachedPlanLimits();
      await loadIndex();
      const activeId = getActiveAccountId();
      // The internal row belongs to the boot workspace, so it is only a
      // fallback for the account that was active when it was read.
      this._hydratedPlanLimits =
        cachedLimits && activeId ? { accountId: activeId, limits: cachedLimits } : null;
      this.planLimits = this._hydratedPlanLimits?.limits ?? null;
      this.accounts = listAccounts();
      if (activeId) await this.activateAccount(activeId);
    },

    // Swaps every per-account field in one pass. Unknown ids are refused: an id
    // that is not in the index must never become active.
    async activateAccount(accountId) {
      const account = listAccounts().find((a) => a.id === accountId);
      if (!account) return;
      this.accounts = listAccounts();
      setActiveAccountId(accountId);
      this.activeAccountId = accountId;
      const token = await loadSessionToken(accountId);
      if (this.activeAccountId !== accountId) return;
      this.token = token;
      this.profile = account.profile ?? null;
      this.subscription = account.subscription ?? null;
      this.activeWorkspaceId = account.activeWorkspaceId ?? null;
      const orgs = account.organizations ?? [];
      const workspaceMeta = workspaceMetaFor(this, account);
      const owningOrg = this.activeWorkspaceId
        ? orgs.find(
            (o) =>
              (workspaceMeta?.orgId && o.id === workspaceMeta.orgId) ||
              (o.workspaces || []).some((w) => w.id === this.activeWorkspaceId),
          )
        : null;
      this.activeOrgId = owningOrg?.id ??
        (this.activeWorkspaceId
          ? workspaceMeta
            ? null
            : account.activeOrgId ?? null
          : account.activeOrgId ?? null);
      // Direct assignment: setPlanLimits would rewrite the install-level cache.
      // The hydrated fallback applies only to the account it was read for and
      // only when the arriving record carries none; the leaving account's live
      // limits never leak here.
      const hydrated =
        this._hydratedPlanLimits?.accountId === accountId
          ? this._hydratedPlanLimits.limits
          : null;
      this.planLimits = account.planLimits ?? hydrated ?? null;
      // Only some API callers pass a base URL, so it has to follow the account.
      if (account.serverUrl) this.serverUrl = account.serverUrl;
      this.status = this.token ? 'authenticated' : 'anonymous';
    },

    // Signing in is what makes an account active, so saving the record of the
    // account just signed in also selects it.
    async persistActiveAccount(patch, { onlyIfActive = false } = {}) {
      await upsertAccount(patch);
      if (onlyIfActive && this.activeAccountId !== patch.id) return;
      await this.activateAccount(patch.id);
    },

    async forgetAccount(accountId) {
      const wasActive = this.activeAccountId === accountId;
      await removeAccountRecord(accountId);
      // Per-account slots only: the device registration is install-level and
      // belongs to the accounts that remain.
      await clearAllAccountStorage(accountId);
      const remaining = listAccounts();
      this.accounts = remaining;
      if (!wasActive) return;
      if (remaining.length) {
        await this.activateAccount(remaining[0].id);
        return;
      }
      this.activeAccountId = null;
      this.activeOrgId = null;
      this.activeWorkspaceId = null;
      this.token = null;
      this.profile = null;
      this.subscription = null;
      this.planLimits = null;
      this._hydratedPlanLimits = null;
      this.status = 'anonymous';
    },

    removeAccount(accountId) {
      return this.forgetAccount(accountId);
    },

    setSeedStatus(status) {
      this.seedStatus = status;
    },

    setSeedProgress(progress) {
      this.seedProgress = progress;
    },

    setSeedError(message) {
      this.seedError = message || '';
    },
  },
});
