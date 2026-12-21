import { describe, expect, it } from 'vitest';
import { roleLabel } from '../roleLabel';

describe('roleLabel', () => {
  it('labels membership_admin with a readable default', () => {
    expect(roleLabel('membership_admin')).toBe('Membership admin');
    expect(roleLabel('membership_admin', { teamAdmin: {} })).toBe(
      'Membership admin',
    );
  });

  it('prefers a localised label when present', () => {
    expect(
      roleLabel('membership_admin', {
        teamAdmin: { membership_admin: 'Administrateur des membres' },
      }),
    ).toBe('Administrateur des membres');
  });

  it('labels temporary members with a readable default and locale', () => {
    expect(roleLabel('temporary_member')).toBe('Temporary member');
    expect(
      roleLabel('temporary_member', {
        teamAdmin: { temporary_member: 'Membre temporaire' },
      }),
    ).toBe('Membre temporaire');
  });
});
