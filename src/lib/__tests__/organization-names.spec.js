import { beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({
  cached: new Map(),
  getOrganizationPublicKeys: vi.fn(),
  addOrganizationKeys: vi.fn(),
  updateOrganization: vi.fn(),
  getCachedOrgKey: vi.fn((id) => mocks.cached.get(id) ?? null),
  rememberOrgKey: vi.fn((id, hex) => {
    mocks.cached.set(id, hex);
  }),
  generateOrgKeyHex: vi.fn(async () => 'new-key'),
  wrapOrgKeyFor: vi.fn(async (kem, hex) => `wrap:${kem}:${hex}`),
  unwrapOrgKey: vi.fn(async (_sk, env) => (env === 'good-env' ? 'org-key-hex' : null)),
  encryptOrgName: vi.fn(async () => 'encrypted-name'),
  decryptOrgName: vi.fn(async (_hex, enc) => {
    if (enc === 'bad-name') throw new Error('bad ciphertext');
    return 'Acme HQ';
  }),
}));

vi.mock('@/lib/api/organizations', () => ({
  getOrganizationPublicKeys: mocks.getOrganizationPublicKeys,
  addOrganizationKeys: mocks.addOrganizationKeys,
  updateOrganization: mocks.updateOrganization,
}));
vi.mock('@/utils/crypto/org-key', () => ({
  getCachedOrgKey: mocks.getCachedOrgKey,
  rememberOrgKey: mocks.rememberOrgKey,
  generateOrgKeyHex: mocks.generateOrgKeyHex,
  wrapOrgKeyFor: mocks.wrapOrgKeyFor,
  unwrapOrgKey: mocks.unwrapOrgKey,
  encryptOrgName: mocks.encryptOrgName,
  decryptOrgName: mocks.decryptOrgName,
}));

import {
  autoWrapMissingOrganizationKeys,
  resolveOrganizationNames,
} from '../organization-names.js';

const IDENTITY = { publicKeyHex: 'me-kem', privateKeyHex: 'me-sk' };

describe('organization name resolution', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.cached.clear();
  });

  it('decrypts a sealed name through the wrapped org key and caches the key', async () => {
    const org = { id: 'o1', nameEncrypted: 'sealed', wrappedKey: 'good-env' };

    const [resolved] = await resolveOrganizationNames([org], IDENTITY);

    expect(mocks.unwrapOrgKey).toHaveBeenCalledWith('me-sk', 'good-env');
    expect(resolved.name).toBe('Acme HQ');
    expect(mocks.rememberOrgKey).toHaveBeenCalledWith('o1', 'org-key-hex');
  });

  it('preserves the fallback record when no wrappedKey exists', async () => {
    const org = { id: 'o1', nameEncrypted: 'sealed', slug: 'acme' };

    const [resolved] = await resolveOrganizationNames([org], IDENTITY);

    expect(mocks.unwrapOrgKey).not.toHaveBeenCalled();
    expect(resolved).toBe(org);
    expect(resolved.name).toBeUndefined();
  });

  it('keeps fallback when the ciphertext cannot be decrypted', async () => {
    const org = { id: 'o1', nameEncrypted: 'bad-name', wrappedKey: 'good-env' };

    const [resolved] = await resolveOrganizationNames([org], IDENTITY);

    expect(resolved).toEqual(org);
  });
});

describe('add-only org key auto-wrap', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.cached.clear();
    mocks.addOrganizationKeys.mockResolvedValue({ provisioned: true, stored: 1 });
  });

  it('wraps the existing local org key only for members missing an envelope', async () => {
    mocks.cached.set('o1', 'org-key-hex');
    mocks.getOrganizationPublicKeys.mockResolvedValue({
      members: [
        { userId: 'me', role: 'owner', kemPublicKey: 'me-kem', hasEnvelope: true },
        { userId: 'm1', role: 'member', kemPublicKey: 'm1-kem', hasEnvelope: false },
        { userId: 'm2', role: 'member', kemPublicKey: 'm2-kem', hasEnvelope: true },
        { userId: 'm3', role: 'member', kemPublicKey: null, hasEnvelope: false },
      ],
    });

    const count = await autoWrapMissingOrganizationKeys(
      [{ id: 'o1', role: 'owner' }],
      IDENTITY,
      { baseUrl: 'https://api.test', userId: 'me' }
    );

    expect(count).toBe(1);
    expect(mocks.wrapOrgKeyFor).toHaveBeenCalledTimes(1);
    expect(mocks.wrapOrgKeyFor).toHaveBeenCalledWith('m1-kem', 'org-key-hex');
    expect(mocks.addOrganizationKeys).toHaveBeenCalledWith(
      'o1',
      [{ userId: 'm1', wrappedKey: 'wrap:m1-kem:org-key-hex' }],
      { baseUrl: 'https://api.test' }
    );
    expect(mocks.generateOrgKeyHex).not.toHaveBeenCalled();
    expect(mocks.updateOrganization).not.toHaveBeenCalled();
  });

  it('does nothing when this account holds no local org key (never mints)', async () => {
    const count = await autoWrapMissingOrganizationKeys(
      [{ id: 'o1', role: 'owner' }],
      IDENTITY,
      { baseUrl: 'https://api.test', userId: 'me' }
    );

    expect(count).toBe(0);
    expect(mocks.getOrganizationPublicKeys).not.toHaveBeenCalled();
    expect(mocks.addOrganizationKeys).not.toHaveBeenCalled();
    expect(mocks.generateOrgKeyHex).not.toHaveBeenCalled();
  });

  it('skips non-admin members even if a key is cached', async () => {
    mocks.cached.set('o1', 'org-key-hex');

    const count = await autoWrapMissingOrganizationKeys(
      [{ id: 'o1', role: 'member' }],
      IDENTITY,
      { baseUrl: 'https://api.test', userId: 'me' }
    );

    expect(count).toBe(0);
    expect(mocks.getOrganizationPublicKeys).not.toHaveBeenCalled();
    expect(mocks.addOrganizationKeys).not.toHaveBeenCalled();
  });

  it('does not call the add-only endpoint when every member has an envelope', async () => {
    mocks.cached.set('o1', 'org-key-hex');
    mocks.getOrganizationPublicKeys.mockResolvedValue({
      members: [
        { userId: 'me', role: 'admin', kemPublicKey: 'me-kem', hasEnvelope: true },
        { userId: 'm1', role: 'member', kemPublicKey: 'm1-kem', hasEnvelope: true },
      ],
    });

    const count = await autoWrapMissingOrganizationKeys(
      [{ id: 'o1', role: 'admin' }],
      IDENTITY,
      { baseUrl: 'https://api.test', userId: 'me' }
    );

    expect(count).toBe(0);
    expect(mocks.addOrganizationKeys).not.toHaveBeenCalled();
  });
});
