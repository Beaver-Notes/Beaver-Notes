// Pure presentation helpers for workspace audit logs. The server returns raw
// action ids plus optional metadata and actor fields; the settings page should
// never show a bare snake_case event id.

const CATEGORIES = {
  members: { key: 'members', label: 'Members', icon: 'riTeamLine', tone: 'violet' },
  security: { key: 'security', label: 'Security', icon: 'riShieldKeyholeLine', tone: 'amber' },
  auth: { key: 'auth', label: 'Authentication', icon: 'riLoginBoxLine', tone: 'sky' },
  workspace: { key: 'workspace', label: 'Workspace', icon: 'riBuilding2Line', tone: 'indigo' },
  notes: { key: 'notes', label: 'Notes', icon: 'riFileEditLine', tone: 'emerald' },
  sync: { key: 'sync', label: 'Sync', icon: 'riRefreshLine', tone: 'cyan' },
  billing: { key: 'billing', label: 'Billing', icon: 'riBankCardLine', tone: 'rose' },
  organisation: { key: 'organisation', label: 'Organisation', icon: 'riBuildingLine', tone: 'purple' },
  system: { key: 'system', label: 'System', icon: 'riSettings3Line', tone: 'slate' },
};

const SEVERITIES = {
  info: { key: 'info', label: 'Info', icon: 'riInformationLine', tone: 'slate' },
  success: { key: 'success', label: 'Success', icon: 'riCheckboxCircleLine', tone: 'emerald' },
  warning: { key: 'warning', label: 'Warning', icon: 'riAlertLine', tone: 'amber' },
  critical: { key: 'critical', label: 'Critical', icon: 'riErrorWarningLine', tone: 'rose' },
};

const ROLE_LABELS = {
  owner: 'Owner',
  admin: 'Admin',
  editor: 'Editor',
  viewer: 'Viewer',
  member: 'Member',
  guest: 'Guest',
};

const AVATAR_TONES = ['sky', 'emerald', 'violet', 'amber', 'rose', 'indigo'];
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const WORKSPACE_CIPHERTEXT_RE = /^[0-9a-f]{32,}$/i;

function toDate(value) {
  if (value instanceof Date) return Number.isFinite(value.getTime()) ? value : null;
  if (typeof value === 'number') {
    const date = new Date(value);
    return Number.isFinite(date.getTime()) ? date : null;
  }
  if (typeof value === 'string' && value.trim()) {
    const date = new Date(value);
    return Number.isFinite(date.getTime()) ? date : null;
  }
  return null;
}

function readMetadata(log) {
  const raw = log?.metadata;
  if (raw && typeof raw === 'object' && !Array.isArray(raw)) return raw;
  if (typeof raw === 'string' && raw.trim().startsWith('{')) {
    try {
      const parsed = JSON.parse(raw);
      return parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? parsed : {};
    } catch {
      return {};
    }
  }
  return {};
}

// Everyday Activity endpoints return flattened rows (event + top-level role,
// targetUsername, workspaceId) instead of the audit log's sealed metadata bag.
function activityMeta(log) {
  const meta = { ...readMetadata(log) };
  if (!log || typeof log !== 'object') return meta;
  for (const key of [
    'workspaceId',
    'workspaceName',
    'role',
    'previousRole',
    'previous_role',
    'newRole',
    'new_role',
    'targetUsername',
    'target_username',
    'targetName',
    'target',
    'actorUsername',
    'actor_username',
    'actorName',
    'protocol',
    'slug',
    'method',
    'plan',
    'reason',
    'field',
    'before',
    'after',
    'value',
    'newValue',
  ]) {
    if (meta[key] !== undefined && meta[key] !== null && meta[key] !== '') continue;
    const value = log[key];
    if (value !== undefined && value !== null && value !== '') meta[key] = value;
  }
  if (!Array.isArray(meta.changes) && Array.isArray(log.changes)) meta.changes = log.changes;
  if (!meta.changes && log.changes && typeof log.changes === 'object') meta.changes = log.changes;
  if (!meta.workspaceId && log.workspace_id) meta.workspaceId = log.workspace_id;
  if (!meta.actorUsername && log.actor_username) meta.actorUsername = log.actor_username;
  if (!meta.targetUsername && log.target_username) meta.targetUsername = log.target_username;
  return meta;
}

function nonEmpty(value) {
  return typeof value === 'string' ? value.trim() : '';
}

function safeWorkspaceName(value) {
  const name = nonEmpty(value);
  if (!name || WORKSPACE_CIPHERTEXT_RE.test(name)) return '';
  return name;
}

function stylizePersonName(name) {
  if (!name || name.includes('@')) return name;
  if (name === name.toLowerCase() && /^[a-z0-9._-]+$/.test(name)) {
    return name.charAt(0).toUpperCase() + name.slice(1);
  }
  return name;
}

function personName(value) {
  if (typeof value === 'string') {
    const name = value.trim();
    return name && !UUID_RE.test(name) ? stylizePersonName(name) : '';
  }
  if (value && typeof value === 'object') {
    const name =
      nonEmpty(value.displayName) ||
      nonEmpty(value.name) ||
      nonEmpty(value.username) ||
      nonEmpty(value.email) ||
      nonEmpty(value.label);
    return stylizePersonName(name);
  }
  return '';
}

function actorLabel(log, meta) {
  const names = [
    log?.actor,
    log?.actorName,
    log?.actorUsername,
    log?.actorLabel,
    log?.userName,
    log?.changedBy,
    log?.createdBy,
    log?.performedBy,
    log?.username,
    meta.actor,
    meta.actorName,
    meta.actorUsername,
    meta.actorLabel,
    meta.changedBy,
    meta.createdBy,
  ];
  for (const value of names) {
    const name = personName(value);
    if (name) return name;
  }
  return 'System';
}

function targetLabel(log, meta) {
  const names = [
    meta.targetUsername,
    meta.targetName,
    meta.target,
    log?.targetUsername,
    log?.targetName,
    log?.target,
    meta.targetEmail,
    log?.targetEmail,
  ];
  for (const value of names) {
    const name = personName(value);
    if (name) return name;
  }
  return '';
}

function roleName(role) {
  const raw = nonEmpty(String(role ?? ''));
  if (!raw) return '';
  const lower = raw.toLowerCase();
  return ROLE_LABELS[lower] || raw.charAt(0).toUpperCase() + raw.slice(1);
}

function titleCase(value) {
  const raw = nonEmpty(String(value ?? ''));
  if (!raw) return '';
  return raw
    .replace(/[_.-]+/g, ' ')
    .replace(/\b\w/g, (letter) => letter.toUpperCase());
}

function lowerFirst(value) {
  const raw = String(value || '').trim();
  if (!raw) return '';
  return raw.charAt(0).toLowerCase() + raw.slice(1);
}

export function humanizeAuditAction(action) {
  const raw = String(action || '')
    .replace(/[_.-]+/g, ' ')
    .replace(/([a-z0-9])([A-Z])/g, '$1 $2')
    .replace(/\s+/g, ' ')
    .trim();
  if (!raw) return 'Activity';
  return raw.charAt(0).toUpperCase() + raw.slice(1);
}

function categoryFromAction(action) {
  if (/member|role|invite|join|team/.test(action)) return CATEGORIES.members;
  if (/vault|key|sso|totp|2fa|recovery|security|verified/.test(action)) return CATEGORIES.security;
  if (/login|logout|sign|auth|password|session|register|email/.test(action)) return CATEGORIES.auth;
  if (/note|doc|yjs|claim/.test(action)) return CATEGORIES.notes;
  if (/sync|push|pull|purge/.test(action)) return CATEGORIES.sync;
  if (/billing|plan|subscription|invoice|payment|checkout|seat/.test(action)) return CATEGORIES.billing;
  if (/org/.test(action)) return CATEGORIES.organisation;
  if (/workspace|webhook/.test(action)) return CATEGORIES.workspace;
  return CATEGORIES.system;
}

function resolveAction(rawAction, { target, role, meta, log }) {
  const action = String(rawAction || '').trim().toLowerCase().replace(/[\s.-]+/g, '_');
  const targetPhrase = target || 'a member';
  const make = (category, severity, actionText, options = {}) => ({
    category,
    severity,
    actionText,
    usedRole: Boolean(options.usedRole),
    usedMethod: Boolean(options.usedMethod),
    usedUserCount: Boolean(options.usedUserCount),
  });

  // Members, roles and invitations
  if (
    /^(member_role_changed|member_role_updated|member_role_change|role_changed|role_updated|role_change|workspace_member_role_changed|member_changed_role)$/.test(action) ||
    (/role|permission/.test(action) && /(chang|updat)/.test(action))
  ) {
    return make(
      CATEGORIES.members,
      SEVERITIES.warning,
      target
        ? `changed role of ${target} to ${role || 'a new role'}`
        : `changed a member's role${role ? ` to ${role}` : ''}`,
      { usedRole: Boolean(role) },
    );
  }
  if (action === 'member_added') {
    if (target) {
      return make(
        CATEGORIES.members,
        SEVERITIES.success,
        `added ${target}${role ? ` as ${role}` : ''}`,
        { usedRole: Boolean(role) },
      );
    }
    return make(
      CATEGORIES.members,
      SEVERITIES.success,
      'created an invite',
      { usedRole: false },
    );
  }
  if (/^(member_invited|invite_created|invitation_created|workspace_invite_created|org_invite_created|organisation_invite_created|organization_invite_created)$/.test(action)) {
    return make(
      action.startsWith('org') || action.startsWith('organisation') || action.startsWith('organization')
        ? CATEGORIES.organisation
        : CATEGORIES.members,
      SEVERITIES.success,
      `created an invite${target ? ` for ${target}` : ''}`,
    );
  }
  if (/^(invite_revoked|invitation_revoked|invite_deleted|org_invite_revoked|organisation_invite_revoked|organization_invite_revoked)$/.test(action)) {
    return make(
      CATEGORIES.members,
      SEVERITIES.warning,
      `revoked an invite${target ? ` for ${target}` : ''}`,
    );
  }
  if (/^(invite_accepted|invitation_accepted|invite_used)$/.test(action)) {
    return make(CATEGORIES.members, SEVERITIES.success, 'accepted an invite');
  }
  if (/^(member_removed|member_removed_from_workspace|workspace_member_removed)$/.test(action)) {
    return make(CATEGORIES.members, SEVERITIES.critical, `removed ${targetPhrase} from the workspace`);
  }
  if (/^(member_join_approved|join_request_approved|member_approved)$/.test(action)) {
    return make(
      CATEGORIES.members,
      SEVERITIES.success,
      target ? `approved ${target}'s request to join` : 'approved a request to join',
    );
  }
  if (/^(member_join_denied|join_request_denied|member_denied)$/.test(action)) {
    return make(
      CATEGORIES.members,
      SEVERITIES.warning,
      target ? `denied ${target}'s request to join` : 'denied a request to join',
    );
  }
  if (/^(member_join_requested|join_request_created|join_requested)$/.test(action)) {
    return make(CATEGORIES.members, SEVERITIES.info, 'requested to join the workspace');
  }
  if (/^(org_member_added|organisation_member_added|organization_member_added)$/.test(action)) {
    return make(
      CATEGORIES.organisation,
      SEVERITIES.success,
      `added ${targetPhrase} to the organisation`,
    );
  }
  if (/^(org_member_removed|organisation_member_removed|organization_member_removed)$/.test(action)) {
    return make(
      CATEGORIES.organisation,
      SEVERITIES.critical,
      `removed ${targetPhrase} from the organisation`,
    );
  }

  if (/^(member_joined|member_join|workspace_member_joined)$/.test(action)) {
    return make(CATEGORIES.members, SEVERITIES.success, 'joined the workspace');
  }
  if (/^(workspace_access_granted|member_access_granted|workspace_member_granted|org_workspace_access_granted)$/.test(action)) {
    return make(
      CATEGORIES.members,
      SEVERITIES.success,
      target
        ? `granted ${target} access to the workspace${role ? ` as ${role}` : ''}`
        : `granted a member access to the workspace${role ? ` as ${role}` : ''}`,
      { usedRole: Boolean(role) },
    );
  }
  if (/^(workspace_access_revoked|member_access_revoked|workspace_member_revoked|org_workspace_access_revoked)$/.test(action)) {
    return make(
      CATEGORIES.members,
      SEVERITIES.warning,
      target ? `removed ${target} from the workspace` : 'removed a member from the workspace',
    );
  }
  if (/^(workspace_default_granted|member_access_defaulted)$/.test(action)) {
    return make(CATEGORIES.members, SEVERITIES.info, 'updated organisation workspace access');
  }
  if (/^(invite_resent|workspace_invite_resent|org_invite_resent|invitation_resent)$/.test(action)) {
    return make(
      CATEGORIES.members,
      SEVERITIES.info,
      target ? `resent the invite to ${target}` : 'resent an invite',
    );
  }
  if (/^(workspace_invite_revoked|workspace_invite_cancelled)$/.test(action)) {
    return make(
      CATEGORIES.members,
      SEVERITIES.warning,
      target ? `revoked the invite for ${target}` : 'revoked an invite',
    );
  }
  if (/^(account_image_updated|profile_image_updated|image_updated)$/.test(action)) {
    return make(CATEGORIES.workspace, SEVERITIES.info, 'updated the profile image');
  }
  if (/^(workspace_image_updated|workspace_image_removed)$/.test(action)) {
    return make(
      CATEGORIES.workspace,
      SEVERITIES.info,
      action.endsWith('removed') ? 'removed the workspace image' : 'updated the workspace image',
    );
  }
  if (/^(org|organisation|organization)_image_(updated|removed)$/.test(action)) {
    return make(
      CATEGORIES.organisation,
      SEVERITIES.info,
      action.endsWith('removed') ? 'removed the organisation image' : 'updated the organisation image',
    );
  }
  if (action === 'workspace_policy_updated') {
    return make(CATEGORIES.workspace, SEVERITIES.info, 'updated workspace rules');
  }

  // Authentication, sessions and account security
  if (action === 'login' || action === 'login_password' || action === 'login_mfa_totp' || action === 'login_mfa_recovery' || action === 'login_mfa_required') {
    let text = 'signed in';
    let severity = SEVERITIES.success;
    if (action === 'login_mfa_totp') text = 'signed in with two-factor authentication';
    else if (action === 'login_mfa_recovery') text = 'signed in with an account recovery code';
    else if (action === 'login_mfa_required') {
      text = 'was prompted for two-factor authentication';
      severity = SEVERITIES.warning;
    } else if (meta.method) text = `signed in with ${lowerFirst(titleCase(meta.method))}`;
    return make(CATEGORIES.auth, severity, text, {
      usedMethod: action === 'login' && Boolean(meta.method),
    });
  }
  if (action === 'login_sso' || action === 'sso_login') {
    return make(CATEGORIES.auth, SEVERITIES.success, 'signed in with SSO');
  }
  if (action === 'logout' || action === 'signed_out') {
    return make(CATEGORIES.auth, SEVERITIES.info, 'signed out');
  }
  if (action === 'register' || action === 'account_created') {
    return make(CATEGORIES.auth, SEVERITIES.success, 'created an account');
  }
  if (action === 'password_changed' || action === 'account_password_changed') {
    return make(CATEGORIES.auth, SEVERITIES.success, 'changed their account password');
  }
  if (action === 'password_reset_requested') {
    return make(CATEGORIES.auth, SEVERITIES.warning, 'requested an account password reset');
  }
  if (action === 'password_reset_complete' || action === 'password_reset_completed') {
    return make(CATEGORIES.auth, SEVERITIES.success, 'completed an account password reset');
  }
  if (action === 'account_recovered') {
    return make(CATEGORIES.security, SEVERITIES.warning, 'recovered their account');
  }
  if (action === 'recovery_code_generated') {
    return make(CATEGORIES.security, SEVERITIES.success, 'generated an account recovery code');
  }
  if (action === 'email_verified') {
    return make(CATEGORIES.auth, SEVERITIES.success, 'verified their email address');
  }
  if (action === 'verification_email_requested') {
    return make(CATEGORIES.auth, SEVERITIES.info, 'requested a verification email');
  }
  if (action === 'totp_setup_initiated') {
    return make(CATEGORIES.security, SEVERITIES.info, 'started setting up two-factor authentication');
  }
  if (action === 'totp_enabled') {
    return make(CATEGORIES.security, SEVERITIES.success, 'enabled two-factor authentication');
  }
  if (action === 'totp_disabled') {
    return make(CATEGORIES.security, SEVERITIES.warning, 'disabled two-factor authentication');
  }
  if (action === 'session_refreshed' || action === 'token_refreshed') {
    return make(CATEGORIES.auth, SEVERITIES.info, 'refreshed a session');
  }
  if (action === 'session_revoked' || action === 'device_session_revoked') {
    return make(CATEGORIES.auth, SEVERITIES.critical, 'revoked a session');
  }
  if (action === 'revoke_legacy_tokens') {
    return make(CATEGORIES.auth, SEVERITIES.warning, 'revoked legacy sessions');
  }
  if (action === 'device_removed' || action === 'session_device_removed') {
    return make(CATEGORIES.auth, SEVERITIES.critical, `removed ${target || 'a device'}`);
  }

  // Vault, encryption keys and SSO
  if (action === 'account_vault_key_params_published') {
    return make(CATEGORIES.security, SEVERITIES.info, 'published account vault key parameters');
  }
  if (action === 'vault_key_params_published') {
    return make(CATEGORIES.security, SEVERITIES.info, 'published workspace vault key parameters');
  }
  if (action === 'workspace_vault_keys_published') {
    return make(CATEGORIES.security, SEVERITIES.info, 'published vault-wrapped workspace keys');
  }
  if (action === 'vault_key_params_removed' || action === 'account_vault_key_params_removed') {
    return make(CATEGORIES.security, SEVERITIES.warning, 'removed vault key parameters');
  }
  if (action === 'vault_passphrase_verified') {
    return make(CATEGORIES.security, SEVERITIES.info, 'verified the vault key');
  }
  if (action === 'workspace_key_provisioned') {
    const ids = Array.isArray(meta.targetUserIds) ? meta.targetUserIds : [];
    const count = ids.length;
    return make(
      CATEGORIES.security,
      SEVERITIES.success,
      `provisioned workspace keys${count ? ` for ${count} member${count === 1 ? '' : 's'}` : ''}`,
      { usedUserCount: true },
    );
  }
  if (action === 'kem_keypair_updated') {
    return make(CATEGORIES.security, SEVERITIES.info, 'updated the encryption key pair');
  }
  if (action.includes('sso')) {
    if (/delete|remove|revoke/.test(action)) {
      return make(CATEGORIES.security, SEVERITIES.critical, 'deleted an SSO configuration');
    }
    if (/create|add|new/.test(action)) {
      return make(CATEGORIES.security, SEVERITIES.success, 'created an SSO configuration');
    }
    if (/update|edit|change/.test(action)) {
      return make(CATEGORIES.security, SEVERITIES.info, 'updated an SSO configuration');
    }
  }

  // Workspace and integrations
  if (action === 'workspace_created') {
    return make(CATEGORIES.workspace, SEVERITIES.success, 'created a workspace');
  }
  if (action === 'workspace_renamed') {
    return make(CATEGORIES.workspace, SEVERITIES.info, 'renamed the workspace');
  }
  if (action === 'workspace_decorated') {
    return make(CATEGORIES.workspace, SEVERITIES.info, 'updated the workspace icon or color');
  }
  if (action === 'workspace_updated') {
    return make(CATEGORIES.workspace, SEVERITIES.info, 'updated workspace settings');
  }
  if (action === 'workspace_deleted') {
    return make(CATEGORIES.workspace, SEVERITIES.critical, 'deleted a workspace');
  }
  if (action === 'webhook_subscription_created') {
    return make(CATEGORIES.workspace, SEVERITIES.success, 'created a webhook subscription');
  }
  if (action === 'webhook_subscription_deleted') {
    return make(CATEGORIES.workspace, SEVERITIES.critical, 'deleted a webhook subscription');
  }

  // Notes and sync
  if (action === 'note_edited' || action === 'note_updated') {
    return make(CATEGORIES.notes, SEVERITIES.info, 'edited a note');
  }
  if (action === 'yjs_push_batch') {
    return make(CATEGORIES.sync, SEVERITIES.info, 'synced note changes');
  }
  if (action === 'yjs_note_deleted' || action === 'note_deleted') {
    return make(CATEGORIES.notes, SEVERITIES.critical, 'deleted a note from sync');
  }
  if (action === 'note_preclaim_purged') {
    return make(CATEGORIES.notes, SEVERITIES.warning, 'cleaned up unclaimed notes');
  }
  if (action === 'note_claim_attempt') {
    const denied = meta.granted === false || log?.granted === false;
    return make(
      CATEGORIES.notes,
      denied ? SEVERITIES.warning : SEVERITIES.info,
      denied ? 'was denied while claiming a note' : 'claimed a note',
    );
  }
  if (action === 'sync_state_reset') {
    return make(CATEGORIES.sync, SEVERITIES.warning, 'reset workspace sync state');
  }

  // Billing and organisation administration
  if (/plan_upgraded|subscription_upgraded|plan_activated/.test(action)) {
    return make(CATEGORIES.billing, SEVERITIES.success, 'upgraded the organisation plan');
  }
  if (/plan_downgraded|subscription_downgraded|subscription_cancel/.test(action)) {
    return make(CATEGORIES.billing, SEVERITIES.warning, 'downgraded the organisation plan');
  }
  if (/invoice_paid|payment_succeeded|payment_completed/.test(action)) {
    return make(CATEGORIES.billing, SEVERITIES.success, 'paid an invoice');
  }
  if (/payment_failed|invoice_failed/.test(action)) {
    return make(CATEGORIES.billing, SEVERITIES.critical, 'had a payment fail');
  }
  if (/billing|plan_|subscription_|invoice|payment|checkout|seat/.test(action)) {
    return make(CATEGORIES.billing, SEVERITIES.info, `updated billing: ${lowerFirst(humanizeAuditAction(action))}`);
  }
  if (/^(org|organisation|organization)_/.test(action)) {
    return make(CATEGORIES.organisation, SEVERITIES.info, `updated the organisation: ${lowerFirst(humanizeAuditAction(action))}`);
  }

  const humanized = humanizeAuditAction(rawAction);
  return make(
    categoryFromAction(action),
    SEVERITIES.info,
    humanized === 'Activity' ? 'recorded activity' : `performed ${lowerFirst(humanized)}`,
  );
}

function buildDetails(meta, spec) {
  const details = [];
  const add = (label, value) => {
    if (value === undefined || value === null) return;
    const text = String(value).trim();
    if (text) details.push(`${label}: ${text}`);
  };
  if (!spec.usedRole) add('Role', roleName(meta.role || meta.newRole || meta.new_role));
  if (!spec.usedMethod) add('Method', titleCase(meta.method));
  add('Plan', titleCase(meta.plan));
  if (meta.seats !== undefined && meta.seats !== null && meta.seats !== '') add('Seats', meta.seats);
  if (meta.noteCount !== undefined && meta.noteCount !== null) add('Notes', meta.noteCount);
  if (!spec.usedUserCount && Array.isArray(meta.targetUserIds) && meta.targetUserIds.length) {
    add('Members', meta.targetUserIds.length);
  }
  if (meta.accepted !== undefined && meta.accepted !== null) add('Changes', meta.accepted);
  if (meta.purged !== undefined && meta.purged !== null) add('Purged', meta.purged);
  add('Protocol', nonEmpty(meta.protocol) ? String(meta.protocol).toUpperCase() : '');
  add('Slug', nonEmpty(meta.slug));
  add('Workspace', nonEmpty(meta.workspaceName));
  add('Device', nonEmpty(meta.deviceLabel) || nonEmpty(meta.deviceName));
  add('Reason', nonEmpty(meta.reason));
  return details.slice(0, 4);
}

function initialsFor(name) {
  const raw = String(name || '').trim().replace(/^@/, '');
  if (!raw) return '?';
  const words = raw.split(/\s+/).filter(Boolean);
  const firstChar = [...words[0]][0] || '?';
  if (words.length === 1) return firstChar.toUpperCase();
  const lastChar = [...words[words.length - 1]][0] || '';
  return `${firstChar}${lastChar}`.toUpperCase();
}

function avatarTone(name) {
  let hash = 0;
  for (const char of String(name || '').toLowerCase()) {
    hash = (hash * 31 + char.codePointAt(0)) >>> 0;
  }
  return AVATAR_TONES[hash % AVATAR_TONES.length];
}

function pad2(value) {
  return String(value).padStart(2, '0');
}

function dayKey(date) {
  return `${date.getFullYear()}-${pad2(date.getMonth() + 1)}-${pad2(date.getDate())}`;
}

function dayBucket(timestamp, nowDate, locale) {
  if (timestamp === null || timestamp === undefined) {
    return { key: 'unknown', label: 'Unknown date' };
  }
  const date = new Date(timestamp);
  if (!Number.isFinite(date.getTime())) return { key: 'unknown', label: 'Unknown date' };
  const startOfDay = (value) =>
    new Date(value.getFullYear(), value.getMonth(), value.getDate()).getTime();
  const dayDiff = Math.round((startOfDay(nowDate) - startOfDay(date)) / 86400000);
  if (dayDiff === 0) return { key: 'today', label: 'Today' };
  if (dayDiff === 1) return { key: 'yesterday', label: 'Yesterday' };
  const sameYear = date.getFullYear() === nowDate.getFullYear();
  const label = date.toLocaleDateString(locale, {
    weekday: 'short',
    month: 'short',
    day: 'numeric',
    ...(sameYear ? {} : { year: 'numeric' }),
  });
  return { key: `day-${dayKey(date)}`, label };
}

export function formatAuditRelativeTime(createdAt, { now = Date.now(), locale } = {}) {
  const date = toDate(createdAt);
  if (!date) return 'Unknown time';
  const nowDate = toDate(now) || new Date();
  const diff = nowDate.getTime() - date.getTime();
  if (diff < 0) {
    const future = Math.abs(diff);
    if (future < 60000) return 'just now';
    const minutes = Math.floor(future / 60000);
    if (minutes < 60) return `in ${minutes} min`;
    const hours = Math.floor(future / 3600000);
    if (hours < 24) return `in ${hours} h`;
    return date.toLocaleDateString(locale, { month: 'short', day: 'numeric' });
  }
  if (diff < 45000) return 'just now';
  if (diff < 3600000) return `${Math.max(1, Math.floor(diff / 60000))} min ago`;
  if (diff < 86400000) return `${Math.floor(diff / 3600000)} h ago`;
  if (diff < 7 * 86400000) return `${Math.floor(diff / 86400000)} d ago`;
  return date.toLocaleDateString(locale, {
    month: 'short',
    day: 'numeric',
    ...(date.getFullYear() === nowDate.getFullYear() ? {} : { year: 'numeric' }),
  });
}

function changeValue(value) {
  if (typeof value === 'string') return value.trim();
  if (typeof value === 'number' || typeof value === 'boolean') return String(value);
  return '';
}

// Only explicit before/after metadata is shown. Note titles, bodies and raw
// free-form metadata are never copied into change details.
export function buildAuditChanges(meta = {}) {
  const changes = [];
  const add = (label, before, after) => {
    const from = changeValue(before);
    const to = changeValue(after);
    if (!label || (!from && !to)) return;
    if (from === to && from) return;
    changes.push({ label, before: from, after: to });
  };
  const previousRole =
    meta.previousRole ?? meta.previous_role ?? meta.oldRole ?? meta.old_role;
  const nextRole = meta.role ?? meta.newRole ?? meta.new_role ?? meta.currentRole;
  if (previousRole !== undefined && previousRole !== null && nextRole !== undefined && nextRole !== null) {
    add('Role', roleName(previousRole), roleName(nextRole));
  }
  const before = meta.before ?? meta.previousValue ?? meta.oldValue ?? meta.previous_value ?? meta.old_value;
  const after = meta.after ?? meta.value ?? meta.newValue ?? meta.new_value;
  if (before !== undefined && after !== undefined) {
    const field = nonEmpty(meta.field) || nonEmpty(meta.changeLabel) || 'Value';
    add(titleCase(field), before, after);
  }
  if (Array.isArray(meta.changes)) {
    for (const entry of meta.changes.slice(0, 4)) {
      if (!entry || typeof entry !== 'object') continue;
      const label = nonEmpty(entry.label) || nonEmpty(entry.field) || 'Change';
      add(label, entry.before ?? entry.previous ?? entry.from, entry.after ?? entry.next ?? entry.to);
    }
  } else if (meta.changes && typeof meta.changes === 'object') {
    const roleChange = meta.changes.role;
    if (roleChange && typeof roleChange === 'object' && !changes.some((c) => c.label === 'Role')) {
      add('Role', roleName(roleChange.before), roleName(roleChange.after));
    }
  }
  return changes.slice(0, 4);
}

export function auditLogsToCsv(items) {
  const rows = (Array.isArray(items) ? items : []).map((item) => [
    item?.iso || item?.exactTime || '',
    item?.actor || '',
    item?.actionText || item?.sentence || '',
    item?.category?.label || '',
    item?.severity?.label || '',
    safeWorkspaceName(item?.workspaceName) || item?.workspaceId || '',
    (item?.changes || [])
      .map((change) => `${change.label}: ${change.before} → ${change.after}`)
      .join('; '),
  ]);
  const header = ['Time', 'Actor', 'Action', 'Category', 'Severity', 'Workspace', 'Changes'];
  const escape = (value) => {
    const text = String(value ?? '');
    return /[",\n\r]/.test(text) ? `"${text.replace(/"/g, '""')}"` : text;
  };
  return [header, ...rows].map((row) => row.map(escape).join(',')).join('\r\n');
}

export function presentAuditLog(log, { now = Date.now(), locale, workspaces = [] } = {}) {
  const nowDate = toDate(now) || new Date();
  const rawMeta = activityMeta(log);
  const workspaceId = nonEmpty(log?.workspaceId) || nonEmpty(rawMeta.workspaceId) || null;
  const workspaceLabel = Array.isArray(workspaces)
    ? nonEmpty(workspaces.find((ws) => ws?.id === workspaceId)?.label)
    : '';
  const workspaceName =
    workspaceLabel || safeWorkspaceName(rawMeta.workspaceName) || null;
  const meta = { ...rawMeta, workspaceName: workspaceName || '' };
  const action = nonEmpty(log?.action) || nonEmpty(log?.event);
  const actor = actorLabel(log, meta);
  const target = targetLabel(log, meta);
  const role = roleName(meta.role || meta.newRole || meta.new_role || log?.role);
  const spec = resolveAction(action, { actor, target, role, meta, log });
  const date = toDate(log?.createdAt);
  const timestamp = date ? date.getTime() : null;
  const bucket = dayBucket(timestamp, nowDate, locale);
  const initials = initialsFor(actor);
  const exactTime = date
    ? date.toLocaleString(locale, {
        year: 'numeric',
        month: 'short',
        day: 'numeric',
        hour: '2-digit',
        minute: '2-digit',
        second: '2-digit',
      })
    : 'Unknown time';
  const relativeTime = formatAuditRelativeTime(date, { now: nowDate, locale });
  const id = String(
    log?.id ??
      log?._id ??
      `${action || 'activity'}:${log?.createdAt ?? 'unknown'}:${actor}`,
  );

  return {
    id,
    rawAction: action || 'activity',
    category: spec.category,
    severity: spec.severity,
    actor,
    initials,
    avatarTone: avatarTone(actor),
    actionText: spec.actionText,
    sentence: `${actor} ${spec.actionText}`,
    details: buildDetails(meta, spec),
    changes: buildAuditChanges(meta),
    workspaceId,
    workspaceName,
    createdAt: log?.createdAt ?? null,
    timestamp,
    iso: date ? date.toISOString() : '',
    relativeTime,
    exactTime,
    dateKey: bucket.key,
    dateLabel: bucket.label,
  };
}

export function groupAuditLogs(logs, { now = Date.now(), locale } = {}) {
  const nowDate = toDate(now) || new Date();
  const items = (Array.isArray(logs) ? logs : [])
    .map((log) => presentAuditLog(log, { now: nowDate, locale }))
    .sort((a, b) => {
      if (a.timestamp === null && b.timestamp === null) return 0;
      if (a.timestamp === null) return 1;
      if (b.timestamp === null) return -1;
      return b.timestamp - a.timestamp;
    });
  const groups = [];
  const byKey = new Map();
  for (const item of items) {
    let group = byKey.get(item.dateKey);
    if (!group) {
      group = { key: item.dateKey, label: item.dateLabel, logs: [] };
      byKey.set(item.dateKey, group);
      groups.push(group);
    }
    group.logs.push(item);
  }
  return groups;
}
