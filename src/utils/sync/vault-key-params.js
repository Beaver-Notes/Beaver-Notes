import { getSyncPath } from './path.js';
import { path, backend } from '@/lib/tauri-bridge';
import { ensureDir, pathExists, writeFile } from '@/lib/native/fs';
import { getAppDirectory } from '@/lib/native/app';
import { useAccountStore } from '@/store/account';
import { activeSyncMode } from '@/lib/sync-mode';
import { canUseCloudSync } from '@/lib/api/types';
import { getApiClient } from '@/lib/api/client';
import { base64ToBuf } from '@/utils/crypto/codec.js';
import { useWorkspaceStore } from '@/store/workspace.ts';

const KEY_PARAMS_SUBDIR = 'BeaverNotesSync';
let fetchedCloudKeyParams = null;
let cloudKeyParamsMissing = false;

function keyParamsPath(syncPath) {
  return path.join(syncPath, KEY_PARAMS_SUBDIR, 'keyParams.json');
}

async function localKeyParamsPath() {
  const syncPath = await getSyncPath();
  if (syncPath) return keyParamsPath(syncPath);
  const appDirectory = await getAppDirectory().catch(() => '');
  return appDirectory ? keyParamsPath(appDirectory) : null;
}

function decodeKeyParams(raw) {
  if (!raw) return null;
  if (typeof raw === 'string' && raw.trim().startsWith('{')) return raw;
  try {
    const decoded = new TextDecoder().decode(base64ToBuf(raw));
    return decoded.trim().startsWith('{') ? decoded : raw;
  } catch {
    return raw;
  }
}

function isValidKeyParamsShape(decoded) {
  try {
    const p = JSON.parse(decoded);
    return p && typeof p === 'object'
      && typeof p.version === 'number'
      && (p.wrappedKey || p.wrapped_key || p.saltHex || p.salt_hex);
  } catch {
    return false;
  }
}

export async function deriveVaultPassphraseProof(passphrase, workspaceId, keyParamsBlob, _challenge) {
  // Derivation lives in Rust: BLAKE3 over the Argon2id KEK, domain-separated
  // by workspace + key params. The proof is stable across publish and verify
  // so the server can store it hashed and compare later. The per-request
  // `challenge` is kept in the signature for call-site compatibility but is a
  // Freshness token checked separately, never part of proof.
  return backend.invoke('vault:deriveProof', { passphrase, workspaceId, keyParamsBlob });
}

export function getFetchedCloudKeyParams() {
  return fetchedCloudKeyParams;
}

export function cloudKeyParamsReachable({ force = false } = {}) {
  const accountStore = useAccountStore();
  // Plan-derived: a legacy folder row left after an upgrade must not hide the
  // account's cloud vault from a paid workspace.
  const wantsCloud = activeSyncMode(accountStore) === 'cloud';
  return Boolean(
    accountStore.isAuthenticated &&
      canUseCloudSync(accountStore.activeOrg?.subscription ?? accountStore.subscription) &&
      (force || wantsCloud)
  );
}

export async function fetchCloudKeyParams({
  force = false,
  timeoutMs,
  write = false,
} = {}) {
  fetchedCloudKeyParams = null;
  cloudKeyParamsMissing = false;
  if (!cloudKeyParamsReachable({ force })) return null;
  const workspaceStore = useWorkspaceStore();
  // The account-scope row needs no workspace, and onboarding reads it before
  // any workspace is active. Only the legacy per-workspace fallback needs one:
  // an early return here hid an existing vault and minted a second (C-34).
  const workspaceId = workspaceStore.activeId;

  // Ensure session token is available before making authenticated requests
  const { loadSessionToken } = await import('@/lib/account-storage');
  const deadline = Date.now() + (timeoutMs ?? 1000);
  let token = await loadSessionToken();
  while (!token && Date.now() < deadline) {
    await new Promise((r) => setTimeout(r, 100));
    token = await loadSessionToken();
  }
  if (!token) {
    console.warn('[vault-key-params] session token not available, skipping fetch');
    return null;
  }

  const accountStore = useAccountStore();
  const client = getApiClient({ baseUrl: accountStore.serverUrl });

  // Phase 2: one vault key per ACCOUNT. The account-scoped row is the source of
  // truth, so the fetched params do not depend on which workspace is active and
  // switching/joining a workspace never re-derives or re-prompts. A 404 falls
  // back to the legacy per-workspace scope (older server or an account that has
  // not published yet — the server adopts account params from exactly these).
  let result = null;
  try {
    result = await client.getAccountVaultKeyParams();
  } catch (e) {
    if (e?.status !== 404) throw e;
  }
  let raw = result?.keyParams;
  if (!raw && workspaceId) {
    try {
      const legacy = await client.getVaultKeyParams(workspaceId);
      raw = legacy?.keyParams;
    } catch (e) {
      if (e?.status !== 404) throw e;
    }
  }
  if (!raw) {
    cloudKeyParamsMissing = true;
    return null;
  }

  const p = await localKeyParamsPath();
  if (!p) return null;
  const decoded = decodeKeyParams(raw);
  if (!decoded || !isValidKeyParamsShape(decoded)) return null;
  // Never replace this device's key params with the account's copy by
  // default: the account copy can be older than this device's key (a change
  // whose publish failed), and overwriting would strand the device on the old
  // key. A joining device has no local copy and writes it; an explicit
  // `write` opts in.
  // An error here is not an absence: when the check itself fails, keep the
  // local file rather than overwrite one that may exist.
  const exists = await pathExists(p).catch(() => true);
  if (write || !exists) {
    await ensureDir(p.slice(0, p.lastIndexOf('/'))).catch(() => {});
    await writeFile(p, decoded);
  }
  fetchedCloudKeyParams = { proofBlob: raw, paramsBlob: decoded };
  return true;
}

/**
 * True when the last {@link fetchCloudKeyParams} reached the server and the
 * workspace had no key params (clean 404). False when the fetch never ran or
 * failed for any other reason, so callers can safely mint+publish without
 * risking an overwrite of the vault owner's keys.
 */
export function cloudKeyParamsAbsent() {
  return cloudKeyParamsMissing;
}

/**
 * Publish this device's local key params so other devices can adopt them.
 * Only meaningful for the vault owner at setup: previously only the Rust seed
 * path published, so a brand-new workspace with no notes never propagated its
 * password. Call only after {@link cloudKeyParamsAbsent} confirmed a 404.
 */
export async function publishCloudKeyParams({ force = false } = {}) {
  // `force` skips the transport half of the gate only: the account copy is what
  // lets this account's next device join the vault at all, and it is published
  // under the caller's own row, so a paid account on folder transport still
  // has to publish it (the server keeps an existing copy, 409).
  if (!cloudKeyParamsReachable({ force })) {
    // Silent no-ops here hid C-44 for a whole session: the account copy is the
    // one a fresh device joins from, so never skip it without a trace.
    console.warn(
      '[vault-key-params] account key params not published: cloud sync is not reachable (auth, plan or transport)'
    );
    return false;
  }

  const [{ localKeyParamsJson }, { getApiClient }] = await Promise.all([
    import('@/lib/native/security.js'),
    import('@/lib/api/client'),
  ]);
  const json = await localKeyParamsJson().catch(() => null);
  if (!json) {
    console.warn(
      '[vault-key-params] account key params not published: no local key params to send'
    );
    return false;
  }

  // Account scope: the row is the caller's own and the blob is opaque, so no
  // workspace challenge/proof is needed (the server refuses to rewrite an
  // existing different account vault with 409).
  const accountStore = useAccountStore();
  const client = getApiClient({ baseUrl: accountStore.serverUrl });
  await client.publishAccountVaultKeyParams({ keyParams: json });
  return true;
}
