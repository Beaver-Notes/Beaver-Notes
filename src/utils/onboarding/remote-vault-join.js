import {
  unwrapWorkspaceKeysFromVault,
  setCachedWorkspaceKey,
} from '@/lib/api/workspaces';

export async function detectRemoteVaultJoin({
  fetchCloudKeyParams,
  hasRemoteVaultKeyParams,
}) {
  const fetched = await fetchCloudKeyParams({ force: true });
  if (fetched) return true;
  return hasRemoteVaultKeyParams();
}

export async function completeRemoteVaultJoin({
  workspaceId,
  passphrase,
  proofBlob,
  paramsBlob,
  challenge,
  deriveProof,
  verify,
  adopt,
}) {
  const proof = await deriveProof(passphrase, workspaceId, proofBlob, challenge);
  await verify(workspaceId, proof, challenge);
  return adopt(passphrase, paramsBlob);
}

/** After vault adoption: decrypt vault_wrapped_keys with session AEK and seed key cache. Skips fetch plus unwrap. Best-effort, false on missing/fail. */
export async function adoptWorkspaceKeysFromVault(workspaceRecord) {
  if (!workspaceRecord?.id || !workspaceRecord?.vaultWrappedKeys) return false;
  const recovered = await unwrapWorkspaceKeysFromVault(workspaceRecord.vaultWrappedKeys);
  if (!recovered?.workspaceKeyHex) return false;
  if (Array.isArray(recovered.previousWorkspaceKeys)) {
    setCachedWorkspaceKey(
      workspaceRecord.id,
      recovered.workspaceKeyHex,
      recovered.previousWorkspaceKeys
    );
  } else {
    setCachedWorkspaceKey(workspaceRecord.id, recovered.workspaceKeyHex);
  }
  return true;
}

/**
 * After an account-scope vault join there is no workspace-scope proof: a
 * workspace key travels only in its record's vault-wrapped envelope. Adopt the
 * active workspace's copy and register it with the Rust session, or the sync
 * engine downloads the workspace's snapshots but can never open one (it reports
 * "snapshot ... is waiting on its key" and a fresh device stays empty).
 */
export async function adoptActiveWorkspaceKeysFromVault({ cloud, activeId } = {}) {
  const list = cloud?.workspaces?.value || cloud?.workspaces || [];
  const target =
    list.find((ws) => ws?.id && ws.id === activeId && ws.vaultWrappedKeys) ||
    list.find((ws) => ws?.id && ws.vaultWrappedKeys);
  if (!target) return false;
  const adopted = await adoptWorkspaceKeysFromVault(target);
  if (!adopted) return false;
  try {
    const { ensureMetaRoomKey } = await import('@/lib/yjs/workspace-doc');
    await ensureMetaRoomKey(target.id);
  } catch {
    // The key stays cached; the workspace page registers it when it opens.
  }
  return true;
}
