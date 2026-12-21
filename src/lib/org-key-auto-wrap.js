import { useAccountStore } from '@/store/account';
import { getOrganizations } from '@/lib/api/organizations';
import { loadOrCreateIdentity } from '@/utils/crypto/identity';
import { autoWrapMissingOrganizationKeys } from '@/lib/organization-names';

let inFlight = null;

/**
 * Auto-wrap existing org-key envelopes for missing members when the active
 * account is an org admin holding the local org key. Triggered from workspace
 * refreshes (boot/foreground/join). Add-only; never mints an org key.
 */
export function autoWrapOrganizationKeysForActiveAccount() {
  if (inFlight) return inFlight;
  inFlight = (async () => {
    try {
      const accountStore = useAccountStore();
      const account = accountStore.activeAccount;
      const userId =
        accountStore.profile?.id || accountStore.activeAccountId || account?.id || null;
      if (!accountStore.isAuthenticated || !userId) return 0;
      if (!Array.isArray(account?.organizations) || account.organizations.length === 0) {
        return 0;
      }
      const identity = await loadOrCreateIdentity().catch(() => null);
      if (!identity?.publicKeyHex) return 0;
      const baseUrl = accountStore.serverUrl;
      const organisations = await getOrganizations({ baseUrl });
      return await autoWrapMissingOrganizationKeys(organisations, identity, {
        baseUrl,
        userId,
      });
    } catch {
      return 0;
    } finally {
      inFlight = null;
    }
  })();
  return inFlight;
}
