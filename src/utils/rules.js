// Shared rule definitions and org-policy <-> three-state mapping for the
// Workspace and Organisation Rules groups. A rule is either left to each
// workspace (unlocked, absent) or fixed for every workspace (locked value).

import { managedPolicyScope } from '@/lib/policy-cache';

export const RULE_DEFINITIONS = Object.freeze([
  {
    key: 'collaboration.allowPublicLinks',
    label: 'Public links',
    description: 'Anyone with a link can read a shared note.',
  },
  {
    key: 'collaboration.allowGuests',
    label: 'Guests',
    description:
      'People outside the organisation can be invited to individual notes.',
  },
  {
    key: 'security.allowExport',
    label: 'Export',
    description: 'Members can export notes from this workspace.',
  },
  {
    key: 'security.requireSso',
    label: 'Require SSO',
    description: 'Members must sign in with single sign-on. Needs SSO configured first.',
  },
  {
    key: 'collaboration.membersCanInvite',
    label: 'Members can invite',
    description: 'Editors can invite new people. Off means invites go through an owner.',
  },
  {
    key: 'collaboration.requireInviteApproval',
    label: 'Require invite approval',
    description: 'New invites need an owner’s approval before anyone can join.',
  },
]);

export const ORG_RULE_STATES = Object.freeze([
  { value: 'workspace_managed', label: 'Workspace managed' },
  { value: 'enabled_for_everyone', label: 'Enabled for everyone' },
  { value: 'disabled_for_everyone', label: 'Disabled for everyone' },
]);

export function orgRuleState(policy = {}, locked = {}, key) {
  const hasKey = Object.prototype.hasOwnProperty.call(policy || {}, key);
  const isLocked = locked?.[key] === true;
  if (!hasKey || !isLocked) return 'workspace_managed';
  return policy[key] === true ? 'enabled_for_everyone' : 'disabled_for_everyone';
}

function withOrgRuleState(policy, locked, key, state) {
  const nextPolicy = { ...policy };
  const nextLocked = { ...locked };
  if (state === 'enabled_for_everyone' || state === 'disabled_for_everyone') {
    nextPolicy[key] = state === 'enabled_for_everyone';
    nextLocked[key] = true;
  } else {
    delete nextPolicy[key];
    delete nextLocked[key];
  }
  return { policy: nextPolicy, locked: nextLocked };
}

export function buildOrgRulesPayload(policy, locked, states = {}) {
  let next = { policy: { ...policy }, locked: { ...locked } };
  for (const rule of RULE_DEFINITIONS) {
    const state = states[rule.key];
    if (!state) continue;
    next = withOrgRuleState(next.policy, next.locked, rule.key, state);
  }
  return next;
}

export function isOrgManagedRule(effective, key) {
  const entry = effective?.[key];
  if (!entry || typeof entry !== 'object') return false;
  // Org locks are the only organisation decisions that override a workspace.
  // An unlocked org default is still a workspace-managed choice.
  return entry.locked === true && managedPolicyScope(effective, key) === 'organization';
}

export function ruleValueFromPolicy(policy, key, fallback) {
  if (policy && Object.prototype.hasOwnProperty.call(policy, key)) {
    return policy[key];
  }
  return fallback;
}
