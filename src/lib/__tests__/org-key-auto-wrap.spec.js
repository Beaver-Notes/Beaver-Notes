import { beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({
  account: {
    isAuthenticated: true,
    serverUrl: 'https://api.test',
    profile: { id: 'me' },
    activeAccountId: 'me',
    activeAccount: { id: 'me', organizations: [{ id: 'o1' }] },
  },
  getOrganizations: vi.fn(),
  loadOrCreateIdentity: vi.fn(),
  autoWrap: vi.fn(),
}));

vi.mock('@/store/account', () => ({ useAccountStore: () => mocks.account }));
vi.mock('@/lib/api/organizations', () => ({ getOrganizations: mocks.getOrganizations }));
vi.mock('@/utils/crypto/identity', () => ({
  loadOrCreateIdentity: mocks.loadOrCreateIdentity,
}));
vi.mock('@/lib/organization-names', () => ({
  autoWrapMissingOrganizationKeys: mocks.autoWrap,
}));

import { autoWrapOrganizationKeysForActiveAccount } from '../org-key-auto-wrap.js';

describe('org key auto-wrap account helper', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.account.activeAccount = { id: 'me', organizations: [{ id: 'o1' }] };
    mocks.getOrganizations.mockResolvedValue([{ id: 'o1', role: 'owner' }]);
    mocks.loadOrCreateIdentity.mockResolvedValue({ publicKeyHex: 'me-kem' });
    mocks.autoWrap.mockResolvedValue(1);
  });

  it('resolves /organizations and delegates add-only wrapping for admins with orgs', async () => {
    const count = await autoWrapOrganizationKeysForActiveAccount();

    expect(count).toBe(1);
    expect(mocks.getOrganizations).toHaveBeenCalledWith({ baseUrl: 'https://api.test' });
    expect(mocks.autoWrap).toHaveBeenCalledWith(
      [{ id: 'o1', role: 'owner' }],
      { publicKeyHex: 'me-kem' },
      { baseUrl: 'https://api.test', userId: 'me' }
    );
  });

  it('is a no-op when the account belongs to no organisation', async () => {
    mocks.account.activeAccount = { id: 'me', organizations: [] };

    const count = await autoWrapOrganizationKeysForActiveAccount();

    expect(count).toBe(0);
    expect(mocks.getOrganizations).not.toHaveBeenCalled();
    expect(mocks.autoWrap).not.toHaveBeenCalled();
  });

  it('fails closed when the identity is unavailable', async () => {
    mocks.loadOrCreateIdentity.mockResolvedValue(null);

    const count = await autoWrapOrganizationKeysForActiveAccount();

    expect(count).toBe(0);
    expect(mocks.getOrganizations).not.toHaveBeenCalled();
    expect(mocks.autoWrap).not.toHaveBeenCalled();
  });
});
