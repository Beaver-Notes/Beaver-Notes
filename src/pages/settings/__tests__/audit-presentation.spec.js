import { describe, expect, it } from 'vitest';
import {
  auditLogsToCsv,
  buildAuditChanges,
  formatAuditRelativeTime,
  groupAuditLogs,
  humanizeAuditAction,
  presentAuditLog,
} from '@/utils/audit-presentation';

const localDate = (y, m, d, h = 12, min = 0, sec = 0) =>
  new Date(y, m - 1, d, h, min, sec);

describe('audit log presentation', () => {
  it('turns enriched actor and target metadata into a readable sentence', () => {
    const item = presentAuditLog(
      {
        id: 'log-1',
        action: 'member_role_changed',
        actorUsername: 'maya',
        createdAt: localDate(2026, 12, 18, 11, 55).toISOString(),
        metadata: { targetUsername: 'alice', role: 'editor' },
      },
      { now: localDate(2026, 12, 18, 12, 0), locale: 'en-US' },
    );

    expect(item.sentence).toBe('Maya changed role of Alice to Editor');
    expect(item.initials).toBe('M');
    expect(item.category.label).toBe('Members');
    expect(item.severity.label).toBe('Warning');
    expect(item.relativeTime).toBe('5 min ago');
    expect(item.exactTime).toContain('2026');
    expect(item.details).toEqual([]);
  });

  it('falls back to System and keeps role in details when the actor is missing', () => {
    const item = presentAuditLog(
      {
        id: 'log-2',
        action: 'member_added',
        createdAt: localDate(2026, 12, 18, 11, 0).toISOString(),
        metadata: { role: 'editor' },
      },
      { now: localDate(2026, 12, 18, 12, 0), locale: 'en-US' },
    );

    expect(item.sentence).toBe('System created an invite');
    expect(item.initials).toBe('S');
    expect(item.category.label).toBe('Members');
    expect(item.severity.label).toBe('Success');
    expect(item.details).toContain('Role: Editor');
  });

  it('supports actor objects, JSON metadata and member de-duplication', () => {
    const item = presentAuditLog(
      {
        action: 'workspace_key_provisioned',
        actor: { displayName: 'Maya Chen' },
        createdAt: localDate(2026, 12, 18, 11, 0).toISOString(),
        metadata: JSON.stringify({ targetUserIds: ['a', 'b'] }),
      },
      { now: localDate(2026, 12, 18, 12, 0), locale: 'en-US' },
    );

    expect(item.sentence).toBe('Maya Chen provisioned workspace keys for 2 members');
    expect(item.initials).toBe('MC');
    expect(item.category.label).toBe('Security');
    expect(item.details).toEqual([]);
  });

  it('never exposes a raw UUID as the member target', () => {
    const item = presentAuditLog(
      {
        action: 'member_removed',
        actorName: 'maya',
        metadata: { targetUserId: '00000000-0000-4000-8000-000000000001' },
      },
      { now: localDate(2026, 12, 18, 12, 0), locale: 'en-US' },
    );

    expect(item.sentence).toBe('Maya removed a member from the workspace');
    expect(item.sentence).not.toContain('00000000');
    expect(item.severity.label).toBe('Critical');
  });

  it('humanizes unknown actions instead of showing snake_case', () => {
    const item = presentAuditLog({ action: 'custom_audit_check' });

    expect(humanizeAuditAction('custom_audit_check')).toBe('Custom audit check');
    expect(item.sentence).toBe('System performed custom audit check');
    expect(item.category.label).toBe('System');
    expect(item.severity.label).toBe('Info');
    expect(item.sentence).not.toContain('_');
  });

  it('formats relative time and keeps grouping by local calendar day', () => {
    const now = localDate(2026, 12, 18, 12, 0);
    const logs = [
      { id: 'today', action: 'login', actorName: 'maya', createdAt: localDate(2026, 12, 18, 11, 55).toISOString() },
      { id: 'yesterday', action: 'note_edited', actorName: 'maya', createdAt: localDate(2026, 12, 17, 14, 0).toISOString() },
      { id: 'older', action: 'workspace_created', actorName: 'maya', createdAt: localDate(2026, 12, 15, 9, 0).toISOString() },
      { id: 'invalid', action: 'login', createdAt: 'not-a-date' },
    ];

    const groups = groupAuditLogs(logs, { now, locale: 'en-US' });

    expect(groups.map((group) => group.label)).toEqual(['Today', 'Yesterday', 'Tue, Dec 15', 'Unknown date']);
    expect(groups[0].logs[0].relativeTime).toBe('5 min ago');
    expect(groups[1].logs[0].relativeTime).toBe('22 h ago');
    expect(groups[0].logs[0].exactTime).toContain('Dec 18, 2026');
    expect(groups[3].logs[0].relativeTime).toBe('Unknown time');
    expect(formatAuditRelativeTime(localDate(2026, 12, 18, 11, 59, 50), { now, locale: 'en-US' })).toBe('just now');
    expect(formatAuditRelativeTime(localDate(2026, 12, 13, 12, 0), { now, locale: 'en-US' })).toBe('5 d ago');
    expect(formatAuditRelativeTime(localDate(2026, 11, 20, 12, 0), { now, locale: 'en-US' })).toBe('Nov 20');
  });

  it('builds explicit before/after changes and exports CSV without note content', () => {
    const changes = buildAuditChanges({
      previousRole: 'viewer',
      role: 'editor',
      before: 'Disabled',
      after: 'Enabled',
      field: 'Export',
      noteTitle: 'Secret note title',
      noteContent: 'Secret body',
    });
    expect(changes).toEqual([
      { label: 'Role', before: 'Viewer', after: 'Editor' },
      { label: 'Export', before: 'Disabled', after: 'Enabled' },
    ]);
    expect(JSON.stringify(changes)).not.toContain('Secret');

    const item = presentAuditLog(
      {
        id: 'log-9',
        workspaceId: 'w1',
        action: 'member_role_changed',
        actorUsername: 'maya',
        createdAt: localDate(2026, 12, 18, 11, 55).toISOString(),
        metadata: { targetUsername: 'alice', previousRole: 'viewer', role: 'editor' },
      },
      { now: localDate(2026, 12, 18, 12, 0), locale: 'en-US' },
    );
    expect(item.workspaceId).toBe('w1');
    const csv = auditLogsToCsv([item]);
    expect(csv).toContain('Time,Actor,Action');
    expect(csv).toContain('Maya');
    expect(csv).toContain('Role: Viewer → Editor');
    expect(csv).not.toContain('Secret');
  });

  it('presents everyday activity rows with event names and top-level role fields', () => {
    const item = presentAuditLog(
      {
        event: 'member.role_changed',
        actorUsername: 'maya',
        targetUsername: 'grace',
        previousRole: 'viewer',
        role: 'editor',
        workspaceId: 'w1',
        createdAt: localDate(2026, 12, 18, 11, 55).toISOString(),
      },
      { now: localDate(2026, 12, 18, 12, 0), locale: 'en-US' },
    );
    expect(item.sentence).toBe('Maya changed role of Grace to Editor');
    expect(item.changes).toEqual([{ label: 'Role', before: 'Viewer', after: 'Editor' }]);
    expect(item.workspaceId).toBe('w1');
  });

  it('resolves workspace labels by id and never presents or exports ciphertext names', () => {
    const ciphertext = 'ab'.repeat(32);
    const item = presentAuditLog(
      {
        action: 'member_role_changed',
        event: 'member.role_changed',
        workspaceId: 'w1',
        workspaceName: ciphertext,
        actorUsername: 'maya',
        targetUsername: 'grace',
        previousRole: 'viewer',
        role: 'editor',
        changes: { role: { before: 'viewer', after: 'editor' } },
        createdAt: localDate(2026, 12, 18, 11, 55).toISOString(),
      },
      {
        now: localDate(2026, 12, 18, 12, 0),
        locale: 'en-US',
        workspaces: [{ id: 'w1', label: 'Design' }],
      },
    );
    expect(item.workspaceId).toBe('w1');
    expect(item.workspaceName).toBe('Design');
    expect(item.sentence).toBe('Maya changed role of Grace to Editor');
    expect(item.details).toEqual(['Workspace: Design']);
    expect(item.changes).toEqual([{ label: 'Role', before: 'Viewer', after: 'Editor' }]);
    expect(JSON.stringify(item)).not.toContain(ciphertext);

    const unknown = presentAuditLog({
      event: 'member.added',
      workspaceId: 'w-missing',
      workspaceName: ciphertext,
      actorUsername: 'maya',
      targetUsername: 'grace',
      role: 'editor',
    });
    expect(unknown.workspaceName).toBeNull();
    expect(JSON.stringify(unknown)).not.toContain(ciphertext);
    expect(auditLogsToCsv([unknown])).not.toContain(ciphertext);
    expect(auditLogsToCsv([item])).toContain('Design');
  });
});
