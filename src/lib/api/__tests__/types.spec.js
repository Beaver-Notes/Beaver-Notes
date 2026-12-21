import { describe, expect, it } from 'vitest';
import {
  normalizeProfile,
  normalizeSubscription,
  normalizeAccountResponse,
  normalizeSyncTransport,
  normalizeWorkspace,
  resolveSyncTransport,
  canUseCloudSync,
  isPaidPlan,
  PLAN_NAMES,
  SYNC_TRANSPORT,
  planFeatures,
} from '@/lib/api/types';

describe('normalizeProfile', () => {
  it('preserves kemPublicKey when present in the source payload', () => {
    const profile = normalizeProfile({
      id: 'u_123',
      username: 'daniel',
      emailHash: 'hash',
      email: 'daniel@example.com',
      createdAt: '2026-01-01T00:00:00Z',
      kemPublicKey: 'abc',
    });
    expect(profile.kemPublicKey).toBe('abc');
  });

  it('defaults kemPublicKey to null when absent', () => {
    const profile = normalizeProfile({ id: 'u_123' });
    expect(profile.kemPublicKey).toBeNull();
  });
});

describe('normalizeWorkspace', () => {
  it('carries the server rotation marker and defaults it to false', () => {
    expect(normalizeWorkspace({ id: 'w1', keyRotationNeeded: true }).keyRotationNeeded).toBe(true);
    expect(normalizeWorkspace({ id: 'w1' }).keyRotationNeeded).toBe(false);
    // Only a literal true arms a rotation.
    expect(normalizeWorkspace({ id: 'w1', keyRotationNeeded: 'yes' }).keyRotationNeeded).toBe(false);
  });
});

describe('resolveSyncTransport', () => {
  // A stored choice the plan cannot run must fall back: after a plan ended, a
  // stored "remote" left the caller with no transport at all and pointed the
  // engine at a cloud transport the server refuses with a 402 (SY-15).
  it('runs folder sync on a free plan whatever was stored', () => {
    expect(resolveSyncTransport(false)).toBe(SYNC_TRANSPORT.FOLDER);
  });

  it('runs cloud sync on a paid plan', () => {
    expect(resolveSyncTransport(true)).toBe(SYNC_TRANSPORT.REMOTE);
  });
});

describe('normalizeSyncTransport', () => {
  it('keeps folder and remote as-is', () => {
    expect(normalizeSyncTransport(SYNC_TRANSPORT.FOLDER)).toBe(SYNC_TRANSPORT.FOLDER);
    expect(normalizeSyncTransport(SYNC_TRANSPORT.REMOTE)).toBe(SYNC_TRANSPORT.REMOTE);
  });

  it('maps the removed "both" option to remote for legacy installs', () => {
    expect(normalizeSyncTransport('both')).toBe(SYNC_TRANSPORT.REMOTE);
  });

  it('falls back to folder for unknown or empty values', () => {
    expect(normalizeSyncTransport(null)).toBe(SYNC_TRANSPORT.FOLDER);
    expect(normalizeSyncTransport('')).toBe(SYNC_TRANSPORT.FOLDER);
    expect(normalizeSyncTransport('nonsense')).toBe(SYNC_TRANSPORT.FOLDER);
    expect(normalizeSyncTransport(undefined)).toBe(SYNC_TRANSPORT.FOLDER);
  });

  });

describe('planFeatures', () => {
  it('gives every plan a non-empty differentiator', () => {
    for (const plan of Object.values(PLAN_NAMES)) {
      expect(planFeatures(plan)).toBeTruthy();
    }
  });

  it('falls back to the free line for an unknown plan', () => {
    expect(planFeatures('nonsense')).toBe(planFeatures(PLAN_NAMES.FREE));
  });
});

describe('normalizeSubscription fail-closed', () => {
  it('defaults missing/empty object to free/inactive', () => {
    expect(normalizeSubscription({})).toMatchObject({ plan: PLAN_NAMES.FREE, status: 'inactive' });
    expect(normalizeSubscription({ plan: '', status: '' })).toMatchObject({ plan: PLAN_NAMES.FREE, status: 'inactive' });
  });

  it('returns null for non-object shapes (undefined/null/error)', () => {
    expect(normalizeSubscription(null)).toBeNull();
    expect(normalizeSubscription(undefined)).toBeNull();
    expect(normalizeSubscription('error')).toBeNull();
    expect(normalizeSubscription(42)).toBeNull();
  });

  it('preserves explicit paid plan but defaults missing status to inactive', () => {
    expect(normalizeSubscription({ plan: 'pro' })).toMatchObject({ plan: 'pro', status: 'inactive' });
    expect(normalizeSubscription({ plan: 'team', status: 'active' })).toMatchObject({ plan: 'team', status: 'active' });
  });

  it('canUseCloudSync false for missing/error/undefined shapes', () => {
    expect(canUseCloudSync(null)).toBe(false);
    expect(canUseCloudSync(undefined)).toBe(false);
    expect(canUseCloudSync(normalizeSubscription({}))).toBe(false);
    expect(canUseCloudSync(normalizeSubscription(null))).toBe(false);
    expect(canUseCloudSync({ plan: 'free', status: 'inactive' })).toBe(false);
    expect(isPaidPlan('free')).toBe(false);
    expect(isPaidPlan(undefined)).toBe(false);
    expect(isPaidPlan(null)).toBe(false);
  });

  it('canUseCloudSync true only for paid plan', () => {
    expect(canUseCloudSync({ plan: 'pro', status: 'active' })).toBe(true);
    expect(canUseCloudSync({ plan: 'team', status: 'active' })).toBe(true);
  });

  it('never mirrors sealed org ciphertext into the display name', () => {
    const res = normalizeAccountResponse({
      user: { id: 'u1' },
      organizations: [{ id: 'o1', name: 'sealed', nameEncrypted: 'sealed', slug: 'acme' }],
      subscription: {},
      devices: [],
    });
    expect(res.organizations[0]).toMatchObject({
      id: 'o1',
      name: null,
      nameEncrypted: 'sealed',
      slug: 'acme',
    });
  });

  it('normalizeAccountResponse with missing subscription is fail-closed', () => {
    const res = normalizeAccountResponse({ user: { id: 'u1' }, subscription: undefined, devices: [] });
    expect(res.subscription).toBeNull();
    expect(canUseCloudSync(res.subscription)).toBe(false);
    const res2 = normalizeAccountResponse({ user: { id: 'u1' }, subscription: {}, devices: [] });
    expect(res2.subscription.plan).toBe(PLAN_NAMES.FREE);
    expect(canUseCloudSync(res2.subscription)).toBe(false);
  });
});
