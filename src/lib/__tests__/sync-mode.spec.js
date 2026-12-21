import { describe, expect, it } from 'vitest';
import {
  SYNC_MODE,
  activeSyncMode,
  buildSyncGroups,
  isPaidSyncPlan,
  isUniformCloudSync,
  resolveSyncMode,
} from '../sync-mode';

describe('resolveSyncMode plan matrix', () => {
  it('keeps a Free personal workspace on the local folder', () => {
    expect(resolveSyncMode({ payer: 'personal', accountPlan: 'free' })).toBe(
      SYNC_MODE.FOLDER,
    );
    expect(resolveSyncMode({})).toBe(SYNC_MODE.FOLDER);
  });

  it('sends Starter and Pro personal workspaces to Beaver Sync', () => {
    for (const plan of ['starter', 'pro']) {
      expect(resolveSyncMode({ payer: 'personal', accountPlan: plan })).toBe(
        SYNC_MODE.CLOUD,
      );
    }
  });

  it('keeps a free member of an organisation workspace cloud-bound', () => {
    expect(
      resolveSyncMode({
        payer: 'organisation',
        accountPlan: 'free',
        orgPlan: 'enterprise',
      }),
    ).toBe(SYNC_MODE.CLOUD);
    // Even with the org plan lapsed, the workspace does not convert to folder.
    expect(
      resolveSyncMode({
        payer: 'organisation',
        accountPlan: 'free',
        orgPlan: 'free',
      }),
    ).toBe(SYNC_MODE.CLOUD);
  });

  it('treats a Team workspace plan as cloud', () => {
    expect(resolveSyncMode({ workspacePlan: 'team' })).toBe(SYNC_MODE.CLOUD);
    expect(resolveSyncMode({ orgPlan: 'team' })).toBe(SYNC_MODE.CLOUD);
  });

  it('fails closed for an unknown non-free plan', () => {
    expect(isPaidSyncPlan('future-plan')).toBe(true);
    expect(resolveSyncMode({ accountPlan: 'future-plan' })).toBe(SYNC_MODE.CLOUD);
    expect(isPaidSyncPlan('')).toBe(false);
    expect(isPaidSyncPlan('free')).toBe(false);
  });
});

describe('activeSyncMode', () => {
  it('derives from the active account and organisation', () => {
    expect(
      activeSyncMode({
        isPaidPlan: false,
        subscription: { plan: 'free' },
        activeOrg: null,
      }),
    ).toBe(SYNC_MODE.FOLDER);

    expect(
      activeSyncMode({
        isPaidPlan: false,
        subscription: { plan: 'free' },
        activeOrg: { subscription: { plan: 'team' } },
      }),
    ).toBe(SYNC_MODE.CLOUD);

    expect(activeSyncMode({ isPaidPlan: true })).toBe(SYNC_MODE.CLOUD);
  });
});

describe('buildSyncGroups', () => {
  const personal = { id: 'ws-personal', name: 'My notes', orgId: null };
  const orgWorkspace = { id: 'ws-org', name: 'Studio', orgId: 'org-1' };
  const organisation = {
    id: 'org-1',
    name: 'Northstar Studio',
    subscription: { plan: 'team' },
    workspaces: [{ id: 'ws-org' }],
  };

  it('shows both effective modes for a mixed Free account', () => {
    const groups = buildSyncGroups({
      workspaces: [personal, orgWorkspace],
      organisations: [organisation],
      accountPlan: 'free',
    });

    expect(groups).toHaveLength(2);
    expect(groups[0]).toMatchObject({
      kind: 'personal',
      mode: SYNC_MODE.FOLDER,
      managed: false,
    });
    expect(groups[1]).toMatchObject({
      kind: 'organisation',
      name: 'Northstar Studio',
      mode: SYNC_MODE.CLOUD,
      managed: true,
      paused: false,
    });
    expect(isUniformCloudSync(groups)).toBe(false);
  });

  it('collapses to uniform cloud for a paid personal account in an org', () => {
    const groups = buildSyncGroups({
      workspaces: [personal, orgWorkspace],
      organisations: [organisation],
      accountPlan: 'pro',
    });

    expect(groups.every((group) => group.mode === SYNC_MODE.CLOUD)).toBe(true);
    expect(isUniformCloudSync(groups)).toBe(true);
  });

  it('marks an org workspace paused when the organisation plan is inactive', () => {
    const lapsed = { ...organisation, subscription: { plan: 'free' } };
    const groups = buildSyncGroups({
      workspaces: [orgWorkspace],
      organisations: [lapsed],
      accountPlan: 'free',
    });

    expect(groups[0]).toMatchObject({
      kind: 'organisation',
      mode: SYNC_MODE.CLOUD,
      paused: true,
      pauseReason: 'organisation-inactive',
    });
  });

  it('pauses the personal group on downgrade instead of converting it', () => {
    const groups = buildSyncGroups({
      workspaces: [personal],
      accountPlan: 'free',
      personalPaused: true,
    });

    expect(groups[0]).toMatchObject({
      mode: SYNC_MODE.CLOUD,
      paused: true,
      pauseReason: 'downgrade',
    });
    expect(isUniformCloudSync(groups)).toBe(false);
  });

  it('still answers for the account before the workspace registry loads', () => {
    const groups = buildSyncGroups({ workspaces: [], accountPlan: 'free' });
    expect(groups).toHaveLength(1);
    expect(groups[0]).toMatchObject({ id: 'personal', mode: SYNC_MODE.FOLDER });
  });
});
