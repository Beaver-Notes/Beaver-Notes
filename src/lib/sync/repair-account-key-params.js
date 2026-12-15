import { logger } from '@/utils/logger';

async function readRemoteCopy() {
  const [{ useAccountStore }, { getApiClient }] = await Promise.all([
    import('@/store/account'),
    import('@/lib/api/client'),
  ]);
  const accountStore = useAccountStore();
  if (!accountStore.isAuthenticated) return { state: 'locked' };
  const client = getApiClient({ baseUrl: accountStore.serverUrl });
  try {
    const remote = await client.getAccountVaultKeyParams();
    return { state: remote?.keyParams ? 'present' : 'absent' };
  } catch (e) {
    if (e?.status === 404) return { state: 'absent' };
    throw e;
  }
}

/**
 * A local-first account created before this build has no account-scope key
 * params row: its next device has nothing to join from and "Change vault key"
 * has nothing to rewrap (C-44). This device holds the vault key, so publish
 * that key for the account — only when the account copy is absent, so a second
 * launch writes nothing and a row that belongs to another vault is never
 * overwritten.
 *
 * The account copy is read through the API client, never through
 * `fetchCloudKeyParams`: that one writes the account blob over this device's
 * `keyParams.json`, so a stale account copy would replace a newer local key —
 * the very damage this repair exists to avoid.
 */
export async function repairAccountKeyParams() {
  const [{ isKeyLoaded }, { useAccountStore }, { publishCloudKeyParams }] =
    await Promise.all([
      import('@/utils/crypto/encryption.js'),
      import('@/store/account'),
      import('@/utils/sync/vault-key-params.js'),
    ]);
  if (!useAccountStore().isAuthenticated || !isKeyLoaded()) {
    return { repaired: false, reason: 'locked' };
  }

  let remote;
  try {
    remote = await readRemoteCopy();
  } catch (err) {
    // An error is not an absence: publishing on one could overwrite a copy
    // that exists. Leave it for the next launch, with a trace.
    logger.warn('[app] account key params check failed:', err);
    return { repaired: false, reason: 'error' };
  }
  if (remote.state === 'locked') return { repaired: false, reason: 'locked' };
  if (remote.state === 'present') {
    // The account already has a copy. A stale one is never rewritten from
    // here: only the user can confirm that from Settings.
    return { repaired: false, reason: 'present' };
  }

  const published = await publishCloudKeyParams({ force: true }).catch(
    () => false,
  );
  if (!published) {
    logger.warn('[app] account key params repair did not publish');
    return { repaired: false, reason: 'failed' };
  }
  logger.info('[app] account key params restored from this device');
  return { repaired: true, reason: 'published' };
}
