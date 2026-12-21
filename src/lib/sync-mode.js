import { PAID_PLANS, PLAN_NAMES } from '@/lib/api/types';

// What a workspace syncs through. Plan-derived, never a stored user choice:
// the server entitlement gate stays the final authority.
export const SYNC_MODE = Object.freeze({
  FOLDER: 'folder',
  CLOUD: 'cloud',
});

const ORGANISATION_PAYERS = new Set([
  'organisation',
  'organization',
  'org',
  'team',
  'enterprise',
]);

// A non-free plan is paid. An unknown non-empty plan counts as paid so a new
// server plan can never fall back to folder and ingest a local vault.
export function isPaidSyncPlan(plan) {
  const value = typeof plan === 'string' ? plan.trim().toLowerCase() : '';
  if (!value || value === PLAN_NAMES.FREE) return false;
  return PAID_PLANS.includes(value) || value !== PLAN_NAMES.FREE;
}

/**
 * The one UI resolver.
 *
 * Organisation/Team payer wins for workspaces inside it: a Free personal
 * account that is a member of an org workspace syncs that workspace through
 * Beaver Sync, never a local folder. Personal Free is folder-only; personal
 * Starter/Pro is cloud.
 */
export function resolveSyncMode({
  payer,
  accountPlan,
  orgPlan,
  workspacePlan,
} = {}) {
  const who = typeof payer === 'string' ? payer.trim().toLowerCase() : '';
  if (ORGANISATION_PAYERS.has(who)) return SYNC_MODE.CLOUD;
  if (isPaidSyncPlan(orgPlan)) return SYNC_MODE.CLOUD;
  if (isPaidSyncPlan(workspacePlan)) return SYNC_MODE.CLOUD;
  if (isPaidSyncPlan(accountPlan)) return SYNC_MODE.CLOUD;
  return SYNC_MODE.FOLDER;
}

// The mode for the workspace the app is on right now, from the account store.
export function activeSyncMode(accountStore) {
  const org = accountStore?.activeOrg || null;
  if (accountStore?.isPaidPlan) return SYNC_MODE.CLOUD;
  return resolveSyncMode({
    payer: org ? 'organisation' : 'personal',
    accountPlan: accountStore?.subscription?.plan,
    orgPlan: org?.subscription?.plan,
    workspacePlan: accountStore?.plan,
  });
}

function organisationFor(workspace, organisations) {
  if (!workspace) return null;
  const orgs = Array.isArray(organisations) ? organisations : [];
  if (workspace.orgId) {
    const direct = orgs.find((org) => org?.id === workspace.orgId);
    if (direct) return direct;
  }
  return (
    orgs.find((org) =>
      (org?.workspaces || []).some((row) => row?.id === workspace.id),
    ) || null
  );
}

function organisationName(org) {
  const name = typeof org?.name === 'string' ? org.name.trim() : '';
  if (name) return name;
  const slug = typeof org?.slug === 'string' ? org.slug.trim() : '';
  return slug || 'Organisation';
}

/**
 * Effective mode per workspace group for General -> Sync.
 *
 * One group per payer: the personal workspaces and one per organisation. A
 * group is `paused` instead of switched when its plan is no longer active:
 * the transport is never converted behind the user's back.
 */
export function buildSyncGroups({
  workspaces = [],
  organisations = [],
  accountPlan,
  personalPaused = false,
} = {}) {
  const list = Array.isArray(workspaces) ? workspaces.filter((w) => w?.id) : [];
  const groups = new Map();

  const personal = () => ({
    id: 'personal',
    kind: 'personal',
    name: 'Personal',
    mode: personalPaused ? SYNC_MODE.CLOUD : resolveSyncMode({
      payer: 'personal',
      accountPlan,
    }),
    managed: false,
    managedBy: '',
    paused: personalPaused,
    pauseReason: personalPaused ? 'downgrade' : '',
    workspaceIds: [],
  });

  for (const workspace of list) {
    const org = organisationFor(workspace, organisations);
    const key = org?.id || 'personal';
    if (!groups.has(key)) {
      if (org) {
        const orgPlan = org.subscription?.plan;
        const paused = !isPaidSyncPlan(orgPlan);
        groups.set(key, {
          id: org.id,
          kind: 'organisation',
          name: organisationName(org),
          mode: SYNC_MODE.CLOUD,
          managed: true,
          managedBy: organisationName(org),
          paused,
          pauseReason: paused ? 'organisation-inactive' : '',
          workspaceIds: [],
        });
      } else {
        groups.set(key, personal());
      }
    }
    groups.get(key).workspaceIds.push(workspace.id);
  }

  // No workspace list yet (local-only or signed-out): still answer for the
  // account so the section is not blank while the registry loads.
  if (!groups.size) groups.set('personal', personal());

  return [...groups.values()].sort((a, b) => {
    if (a.kind !== b.kind) return a.kind === 'personal' ? -1 : 1;
    return a.name.localeCompare(b.name);
  });
}

// True when every group is plain cloud sync: the UI can collapse to one line.
export function isUniformCloudSync(groups) {
  const list = Array.isArray(groups) ? groups : [];
  return (
    list.length > 0 &&
    list.every((group) => group.mode === SYNC_MODE.CLOUD && !group.paused)
  );
}
