import { describe, expect, it } from 'vitest';
import {
  RULE_DEFINITIONS,
  buildOrgRulesPayload,
  isOrgManagedRule,
  orgRuleState,
  ruleValueFromPolicy,
} from '../rules';

describe('rules helpers', () => {
  it('maps locked org values to enabled/disabled and unlocked/missing to workspace managed', () => {
    const policy = {
      'collaboration.allowPublicLinks': true,
      'security.allowExport': false,
      'security.requireSso': false,
    };
    const locked = {
      'collaboration.allowPublicLinks': true,
      'security.allowExport': true,
    };
    expect(orgRuleState(policy, locked, 'collaboration.allowPublicLinks')).toBe(
      'enabled_for_everyone',
    );
    expect(orgRuleState(policy, locked, 'security.allowExport')).toBe(
      'disabled_for_everyone',
    );
    expect(orgRuleState(policy, locked, 'security.requireSso')).toBe(
      'workspace_managed',
    );
    expect(orgRuleState(policy, locked, 'collaboration.membersCanInvite')).toBe(
      'workspace_managed',
    );
  });

  it('builds org payload preserving unrelated keys and applying three-state choices', () => {
    const result = buildOrgRulesPayload(
      {
        'branding.organizationName': 'Acme',
        'collaboration.allowPublicLinks': true,
        'security.allowExport': false,
      },
      { 'collaboration.allowPublicLinks': true },
      {
        'collaboration.allowPublicLinks': 'workspace_managed',
        'security.allowExport': 'disabled_for_everyone',
        'collaboration.membersCanInvite': 'enabled_for_everyone',
      },
    );
    expect(result.policy['branding.organizationName']).toBe('Acme');
    expect(result.policy).not.toHaveProperty('collaboration.allowPublicLinks');
    expect(result.locked).not.toHaveProperty('collaboration.allowPublicLinks');
    expect(result.policy['security.allowExport']).toBe(false);
    expect(result.locked['security.allowExport']).toBe(true);
    expect(result.policy['collaboration.membersCanInvite']).toBe(true);
    expect(result.locked['collaboration.membersCanInvite']).toBe(true);
  });

  it('recognizes org-managed effective rules and reads workspace defaults', () => {
    const effective = {
      'collaboration.allowPublicLinks': {
        value: false,
        locked: true,
        source: 'organization',
      },
      'security.allowExport': {
        value: true,
        locked: false,
        source: 'organization',
      },
    };
    expect(isOrgManagedRule(effective, 'collaboration.allowPublicLinks')).toBe(true);
    expect(isOrgManagedRule(effective, 'security.allowExport')).toBe(false);
    expect(ruleValueFromPolicy({}, 'collaboration.allowPublicLinks', true)).toBe(true);
    expect(RULE_DEFINITIONS.map((rule) => rule.key)).toContain(
      'collaboration.membersCanInvite',
    );
    expect(RULE_DEFINITIONS.map((rule) => rule.key)).toContain(
      'collaboration.allowGuests',
    );
  });

  it('maps the three-state guest rule and strips it when workspace managed', () => {
    const lockedOn = { 'collaboration.allowGuests': true };
    expect(
      orgRuleState({ 'collaboration.allowGuests': false }, lockedOn, 'collaboration.allowGuests'),
    ).toBe('disabled_for_everyone');
    expect(
      orgRuleState({ 'collaboration.allowGuests': true }, lockedOn, 'collaboration.allowGuests'),
    ).toBe('enabled_for_everyone');
    expect(
      orgRuleState({ 'collaboration.allowGuests': false }, {}, 'collaboration.allowGuests'),
    ).toBe('workspace_managed');

    const disabled = buildOrgRulesPayload(
      { 'collaboration.allowGuests': true, 'branding.organizationName': 'Acme' },
      { 'collaboration.allowGuests': true },
      { 'collaboration.allowGuests': 'disabled_for_everyone' },
    );
    expect(disabled.policy['collaboration.allowGuests']).toBe(false);
    expect(disabled.locked['collaboration.allowGuests']).toBe(true);
    expect(disabled.policy['branding.organizationName']).toBe('Acme');

    const workspaceManaged = buildOrgRulesPayload(
      { 'collaboration.allowGuests': false },
      { 'collaboration.allowGuests': true },
      { 'collaboration.allowGuests': 'workspace_managed' },
    );
    expect(workspaceManaged.policy).not.toHaveProperty('collaboration.allowGuests');
    expect(workspaceManaged.locked).not.toHaveProperty('collaboration.allowGuests');
  });
});
