import {
  getEncryptionState,
  submitEncryptionPassword,
  changeEncryptionPassphrase,
  encryptNotePayload,
  decryptNotePayload,
  reconcileSyncKeyParams,
  adoptKeyParams,
  hasRemoteKeyParams,
  localKeyParamsJson,
  remoteParamsDiffer,
  generateRecoveryCode as generateRecoveryCodeNative,
  recoverWithCode,
  revokeRecoveryCode as revokeRecoveryCodeNative,
  recordFailure,
  resetFailures,
} from '@/lib/native/security.js';
import {
  clearSecureBlob,
  loadSecureBlob,
  persistSecureBlobInBackground,
} from './safeStorageBlob.js';
import { getInternalSetting, setInternalSetting } from '@/lib/settings-internal';
import { backend } from '@/lib/tauri-bridge';
import { errorMessage } from '@/lib/tauri/errors';
import { logger } from '@/utils/logger';

const state = {
  enabled: false,
  loaded: false,
  // A vault key was set on this device, but the manifest that carries the salt
  // and the wrapped key is gone: the notes are still on disk and unreadable.
  setupMissing: false,
  // The manifest carries a recovery wrap while a code exists (unlocked or not).
  recoveryCodeSet: false,
};
let _restoreInFlight = null;
const BLOB_KEY = 'encryptionPassphraseBlob';

async function refreshState() {
  const next = await getEncryptionState();
  state.enabled = !!next?.enabled;
  state.loaded = !!next?.unlocked;
  state.setupMissing = !!next?.setupMissing;
  state.recoveryCodeSet = !!next?.recoveryCodeSet;
  return next;
}

/** True while the vault has a recovery code that has not been revoked. */
export async function hasRecoveryCode() {
  try {
    const next = await refreshState();
    return !!next?.enabled && !!next?.recoveryCodeSet;
  } catch (e) {
    logger.warn('[encryption] recovery code status failed:', e);
    return false;
  }
}

export function isEncryptionEnabled() {
  return state.enabled;
}

/**
 * True when this device holds a vault whose setup file is missing: the app must
 * stay at the gate and say so, because opening normally shows an empty
 * workspace while the encrypted notes sit on disk behind it.
 */
export function isVaultSetupMissing() {
  return state.setupMissing;
}

export function isKeyLoaded() {
  return state.loaded;
}

export async function ensureKeyReadyForWrite() {
  const next = await refreshState();
  if (!next?.enabled) {
    // Never auto-mint a fresh vault when the sync folder already carries one
    // the user hasn't declined to join: that forks a divergent vault and the
    // device can never read the shared notes.
    if (await remoteVaultJoinPending().catch(() => false)) {
      throw new Error(
        'This sync folder has an encrypted vault. Join it (or decline) before editing notes.'
      );
    }
    // Never mint a vault key here. A minted key is one nobody typed and never
    // sees: its only copy is the keyring blob, so when the keyring is gone the
    // notes it encrypted are unreachable and the gate asks for 64 characters
    // that cannot be produced. Refuse the write and let onboarding / the gate
    // ask for the key instead.
    throw new Error('Set a vault key before writing notes.');
  }
  if (next?.unlocked) return true;

  throw new Error(
    'Encryption key is locked. Unlock the app before editing notes.'
  );
}

/**
 * Publish/adopt folder key params for the currently selected sync path.
 * Rust reconcile publishes local params when the folder has none; adopting the
 * folder owner's params happens via the join flow (passphrase supplied there).
 * Safe on every folder change / unlock; no-op when the app is locked.
 */
export async function reconcileFolderVault() {
  if (!state.loaded) return false;
  try {
    await reconcileSyncKeyParams();
    return true;
  } catch (e) {
    logger.warn('[encryption] folder key-params reconcile failed:', e);
    return false;
  }
}

export async function setupEncryption(passphrase) {
  // The key is always the user's: minting one here would create a vault whose
  // key only the keyring knows, and losing the keyring would lose the notes.
  if (!passphrase?.trim()) {
    return { ok: false, error: 'Enter a vault key.' };
  }

  try {
    // A sync folder that already carries a vault must be joined, not replaced:
    // minting here leaves this device on a fresh vault while the folder keeps
    // the older one, and the app then reports "vault detected" for its own
    // folder. Declining the join (setDeclinedVaultJoin) clears this.
    if (await remoteVaultJoinPending().catch(() => false)) {
      return {
        ok: false,
        code: 'vault_join_required',
        error:
          'This sync folder already has an encrypted vault. Join it with its vault key, or decline it, before creating a new one.',
      };
    }
    const result = await submitEncryptionPassword(passphrase);
    if (!result?.ok) {
      return {
        ok: false,
        error: result?.error || 'Unable to enable encryption.',
      };
    }
    persistSecureBlobInBackground(BLOB_KEY, passphrase, 'encryption');
    state.enabled = !!result?.state?.enabled;
    state.loaded = !!result?.state?.unlocked;
    // Fetch server key params FIRST so reconcile adopts the vault owner's keys
    // instead of overwriting the server with this device's own.
    const { fetchCloudKeyParams, cloudKeyParamsAbsent, publishCloudKeyParams } =
      await import('@/utils/sync/vault-key-params.js');
    await fetchCloudKeyParams().catch(() => null);
    // Adopt server keys now, else writes use fresh local key until first reconcile.
    await reconcileSyncKeyParams(passphrase).catch((e) =>
      logger.warn('[encryption] sync key-params reconcile failed:', e)
    );
    // Publish only when the server confirmed it has NO params (a clean 404).
    // An unreachable/unloaded/glitched fetch leaves `cloudKeyParamsAbsent()`
    // false, so we never overwrite the vault owner's keys. Rust publishes on
    // seed, but a workspace with no notes never seeds, so a fresh owner would
    // otherwise never propagate the password to a second device.
    if (cloudKeyParamsAbsent()) {
      try {
        // Account-scoped: publish once per account, independent of the active
        // workspace, so a second workspace never prompts for a vault key.
        await publishCloudKeyParams();
      } catch (e) {
        // Another device published a DIFFERENT vault for this workspace while
        // this one was still being set up. Publishing here would replace its
        // key and orphan that vault, so the server refuses (409). Surface it so
        // the user is routed to the join flow with the existing vault key.
        if (e?.status === 409) {
          return {
            ok: false,
            error:
              e?.data?.message ||
              'A vault already exists for this workspace. Import it with its vault key instead.',
          };
        }
        logger.warn('[encryption] sync key-params publish failed:', e);
      }
    }
    return { ok: true };
  } catch (err) {
    logger.error('[encryption] setup failed:', err);
    return { ok: false, error: errorMessage(err) || 'Unable to unlock this vault.' };
  }
}

/**
 * Turn a failed unlock into the gate's result: the vault-key wording, the native
 * failure counter (the counter `assert_not_locked` reads) and the lockout message
 * once the attempts run out. The native command rejects for a wrong key rather
 * than returning `ok: false`, so both paths land here.
 */
async function wrongKeyResult(message) {
  const text = message || '';
  // The native side names this failure "Wrong password."; in this app the only
  // password that opens notes is the vault key, so never show a word the user
  // was told not to need.
  if (!/password/i.test(text)) {
    // Not a rejected key (IPC gone, a native error): nothing to count.
    return { ok: false, error: text || 'Wrong vault key.' };
  }
  // Every wrong key is counted natively; the same counter is what makes
  // `assert_not_locked` refuse later attempts, so the gate cannot be used as a
  // fast guessing oracle.
  const throttle = await recordFailure().catch(() => null);
  if (throttle?.locked) {
    const seconds = Math.max(1, Math.ceil(throttle.lockoutSeconds || 0));
    return {
      ok: false,
      error: `Too many incorrect attempts. Try again in ${seconds} second(s).`,
      locked: true,
      lockoutSeconds: throttle.lockoutSeconds,
    };
  }
  return {
    ok: false,
    error: throttle?.warn ? `Wrong vault key. ${throttle.failCount} failed attempts.` : 'Wrong vault key.',
    locked: false,
  };
}

export async function verifyPassphrase(passphrase) {
  if (!passphrase?.trim()) {
    return { ok: false, error: 'Enter your vault key.' };
  }

  try {
    const result = await submitEncryptionPassword(passphrase, false);
    if (!result?.ok) {
      return await wrongKeyResult(errorMessage(result?.error));
    }
    // A correct key clears the count, so a user who mistyped a few times is
    // never locked out for it afterwards.
    await resetFailures().catch(() => {});
    const stored = await persistSecureBlobInBackground(BLOB_KEY, passphrase, 'encryption');
    state.enabled = !!result?.state?.enabled;
    state.loaded = !!result?.state?.unlocked;
    if (stored === false) {
      // The keyring refused the write (Flatpak with no secrets portal, a dead
      // keyring): this device will ask for the key at every launch. Record it
      // in native security state so Settings can nudge the user to store a
      // recovery code while unlocked.
      try {
        await backend.invoke('vault_key_persist_mark_failed');
      } catch {}
    }
    // Same sequence as setupEncryption: fetch server params, adopt with the
    // passphrase, never auto-publish (see setupEncryption).
    const { fetchCloudKeyParams } = await import('@/utils/sync/vault-key-params.js');
    await fetchCloudKeyParams().catch(() => null);
    await reconcileSyncKeyParams(passphrase).catch((e) =>
      logger.warn('[encryption] sync key-params reconcile failed:', e)
    );
    // false means the keyring refused the write: the gate warns the user
    // before this session ends, because the next launch will ask again.
    return { ok: true, stored: stored !== false };
  } catch (err) {
    const msg = err?.message || String(err);
    logger.error('[encryption] verify failed:', msg);
    // A rejected unlock lands here: count it and answer with the vault-key
    // wording, never the native one.
    return await wrongKeyResult(msg);
  }
}

export async function changePassphrase(currentPass, newPass) {
  if (!currentPass?.trim() || !newPass?.trim()) {
    return { ok: false, error: 'Enter your current and new vault key.' };
  }

  try {
    const result = await changeEncryptionPassphrase(currentPass, newPass);
    if (!result?.ok) {
      return {
        ok: false,
        error: errorMessage(result?.error) || 'Unable to change the vault key.',
      };
    }
    const stored = await persistSecureBlobInBackground(
      BLOB_KEY,
      newPass,
      'encryption'
    );
    if (stored === false) {
      // The keyring may still hold the OLD passphrase: the next launch would
      // try it and burn a wrong-unlock attempt. Drop it (best effort) so the
      // launch asks instead, then keep the native persist-failed state accurate.
      await clearSecureBlob(BLOB_KEY).catch(() => {});
      try {
        await backend.invoke('vault_key_persist_mark_failed');
      } catch {}
    }
    state.enabled = !!result?.state?.enabled;
    state.loaded = !!result?.state?.unlocked;
    // Publish the rewrapped params as-is. Fetching/reconciling here would
    // overwrite them with stale cloud params and strand the new passphrase.
    // `force` because the account-scope row is what lets this account's next
    // device join at all: on folder transport the unprefixed gate would skip
    // it and leave the cloud copy on the OLD wrapper (C-44).
    const { publishCloudKeyParams } = await import('@/utils/sync/vault-key-params.js');
    const published = await publishCloudKeyParams({ force: true }).catch((e) => {
      logger.warn('[encryption] sync key-params publish failed:', e);
      return false;
    });
    if (!published) {
      logger.warn('[encryption] sync key-params were not published to the account');
    }
    return { ok: true, cloudKeyPublished: published === true };
  } catch (err) {
    logger.error('[encryption] passphrase change failed:', err);
    return {
      ok: false,
      error: errorMessage(err) || 'Unable to change the vault key.',
    };
  }
}

export async function adoptVaultKey(passphrase, keyParams) {
  if (!passphrase?.trim()) {
    return { ok: false, error: 'Enter the vault key.' };
  }

  try {
    if (keyParams == null) {
      // Scoped folders (iOS) are invisible to the Rust side: hand the remote
      // params over explicitly instead of letting it read them.
      keyParams = await readScopedRemoteKeyParamsJson().catch(() => null);
    }
    const result = await (keyParams == null
      ? adoptKeyParams(passphrase)
      : adoptKeyParams(passphrase, keyParams));
    if (!result?.ok) {
      return { ok: false, error: errorMessage(result?.error) || 'Unable to join this vault.' };
    }
    state.enabled = !!result?.state?.enabled;
    state.loaded = !!result?.state?.unlocked;
    persistSecureBlobInBackground(BLOB_KEY, passphrase, 'encryption');
    setDeclinedVaultJoin('').catch(() => {});
    // Discard pre-adoption pending writes: encrypted with old key, never flush.
    try {
      const { clearPendingWrites } = await import('@/utils/sync/pending-writes.js');
      clearPendingWrites();
    } catch {}
    return { ok: true };
  } catch (err) {
    logger.error('[encryption] vault adopt failed:', err);
    return { ok: false, error: errorMessage(err) || 'Unable to join this vault.' };
  }
}

/// True when the sync folder carries a vault the device hasn't joined or
/// declined: auto-minting a fresh vault here would fork a divergent one.
async function remoteVaultJoinPending() {
  if (!(await hasRemoteVaultKeyParams())) return false;
  const { getSyncPath } = await import('@/utils/sync/path.js');
  const syncPath = await getSyncPath().catch(() => '');
  const declined = await getDeclinedVaultJoinPath().catch(() => '');
  return !(syncPath && declined === syncPath);
}

export async function hasRemoteVaultKeyParams() {
  const remoteJson = await readScopedRemoteKeyParamsJson().catch(() => null);
  if (remoteJson === null) return hasRemoteKeyParams();
  // Scoped folder reachable: a vault exists there, but join only when it
  // differs from ours (or we have no local vault yet).
  const localJson = await localKeyParamsJson().catch(() => null);
  if (localJson == null) return true;
  return remoteParamsDiffer(remoteJson).catch(() => true);
}

/// Seed this device's key params into a scoped folder vault so a second
/// device can detect and join it. No-op everywhere else: desktop publish
/// happens in the Rust reconcile path. Never throws.
export async function publishLocalKeyParamsToFolder() {
  try {
    const { getSyncPath } = await import('@/utils/sync/path.js');
    const syncPath = await getSyncPath().catch(() => '');
    if (!syncPath?.startsWith('scoped:')) return false;
    const json = await localKeyParamsJson().catch(() => null);
    if (!json) return false;
    const [{ writeFile }, { path }] = await Promise.all([
      import('@/lib/native/fs'),
      import('@/lib/tauri-bridge'),
    ]);
    await writeFile(
      path.join(syncPath, 'BeaverNotesSync', 'keyParams.json'),
      json
    );
    return true;
  } catch {
    return false;
  }
}

/// Set when the keyring refused to persist the vault key. Truthy means this
/// device cannot remember the key, so the user should store a recovery code
/// (Settings → Security) while they can still unlock — the gap that locked
/// Flatpak users out of their notes in issue #478. The state lives natively
/// (security state commands), never in settings rows.
export async function vaultKeyPersistFailedAt() {
  try {
    const at = await backend.invoke('vault_key_persist_failed_at');
    return Number(at) || 0;
  } catch {
    return 0;
  }
}

export async function clearVaultKeyPersistFailed() {
  try {
    await backend.invoke('clear_vault_key_persist_failed');
  } catch {}
}

export async function getDeclinedVaultJoinPath() {
  try {
    return (await getInternalSetting('vaultJoinDeclinedPath')) || '';
  } catch {
    return '';
  }
}

export async function setDeclinedVaultJoin(syncPath) {
  try {
    await setInternalSetting('vaultJoinDeclinedPath', syncPath || '');
  } catch {}
}

async function readScopedRemoteKeyParamsJson() {
  const { getSyncPath } = await import('@/utils/sync/path.js');
  const syncPath = await getSyncPath().catch(() => '');
  if (!syncPath?.startsWith('scoped:')) return null;
  // Cloud storage evicts file bodies: kick off downloads so detection
  // sees the vault once files land. Fire-and-forget: the read below uses
  // whatever is local (a not-downloaded read looks like "no vault").
  try {
    const { kickSyncDir } = await import('@/lib/tauri/scoped-storage.js');
    kickSyncDir(syncPath);
  } catch {}
  const [{ readFile }, { path }] = await Promise.all([
    import('@/lib/native/fs'),
    import('@/lib/tauri-bridge'),
  ]);
  const text = (
    await readFile(path.join(syncPath, 'BeaverNotesSync', 'keyParams.json'))
  )?.trim();
  return text?.startsWith('{') ? text : null;
}

export async function tryRestoreKeyFromSafeStorage() {
  if (_restoreInFlight) return _restoreInFlight;
  _restoreInFlight = _doRestoreKey().finally(() => {
    _restoreInFlight = null;
  });
  return _restoreInFlight;
}

async function _doRestoreKey() {
  const next = await refreshState();

  if (next?.unlocked) return true;

  // State may report disabled before passphrase resubmitted: saved blob proves setup, try restore.
  let passphrase;
  try {
    passphrase = await loadSecureBlob(BLOB_KEY);
  } catch {
    // No blob or storage unavailable: encryption never set up.
    return false;
  }
  if (!passphrase) return false;

  const result = await verifyPassphrase(passphrase);
  if (!result.ok) {
    logger.warn(
      '[encryption] _doRestoreKey: verifyPassphrase failed:',
      result.error || 'Unknown error'
    );
    return false;
  }
  return true;
}

export async function encryptionIsConfigured() {
  const next = await refreshState();
  return !!next?.enabled;
}

/**
 * True when the gate has something to ask: a configured vault whose key is not
 * loaded here, or a vault whose setup file is missing. Startup callers defer
 * the workspace until the gate has been answered.
 */
export async function encryptionNeedsGate() {
  const next = await refreshState();
  return !!next?.enabled || !!next?.setupMissing;
}

export async function encryptContent(contentObj) {
  const plaintext = new TextEncoder().encode(JSON.stringify(contentObj));
  const envelope = await encryptNotePayload(Array.from(plaintext));
  return envelope;
}

export async function decryptContent(contentVal) {
  if (!contentVal) return contentVal;

  if (!isAppEncryptedEnvelope(contentVal)) {
    return contentVal;
  }

  const plainBytes = await decryptNotePayload(contentVal);
  if (plainBytes === null || plainBytes === undefined) return null;

  try {
    const jsonStr = new TextDecoder().decode(new Uint8Array(plainBytes));
    return JSON.parse(jsonStr);
  } catch (e) {
    logger.error(
      '[encryption] decryptContent: decrypted payload is not valid JSON',
      e
    );
    throw new Error('Decrypted note content is corrupted: JSON parse failed');
  }
}

/** True when contentVal is decryptable app-key envelope (ae:3 legacy, ae:6 raw). Runtime never holds legacy. */
export function isAppEncryptedEnvelope(contentVal) {
  if (!contentVal || typeof contentVal !== 'object') return false;
  return contentVal.ae === 3 || contentVal.ae === 6;
}

/**
 * Runtime detection of encrypted note content. Only the raw-byte envelope
 * (`ae:6`) appears at runtime; legacy `ae:1/2/3` exist only in import conversion.
 */
export function isEncryptedContent(contentVal) {
  if (!contentVal || typeof contentVal !== 'object') return false;
  return contentVal.ae === 6;
}

export { encryptContent as encryptPayload, decryptContent as decryptPayload };

export async function generateRecoveryCode() {
  const result = await generateRecoveryCodeNative();
  if (result?.code) state.recoveryCodeSet = true;
  return result?.code || null;
}

/**
 * Delete the stored recovery wrap. Every code minted for this vault stops
 * working immediately; the vault key is unaffected and a new code can be
 * generated. Returns true when a code was actually revoked.
 */
export async function revokeRecoveryCode() {
  try {
    const revoked = !!(await revokeRecoveryCodeNative());
    if (revoked) state.recoveryCodeSet = false;
    return revoked;
  } catch (e) {
    logger.warn('[encryption] revoke recovery code failed:', e);
    return false;
  }
}

export async function recoverWithRecoveryCode(code) {
  if (!code || code.length !== 64) {
    return { ok: false, error: 'Vault recovery code must be 64 hex characters.' };
  }
  try {
    const result = await recoverWithCode(code);
    if (result?.ok) {
      state.enabled = !!result?.state?.enabled;
      state.loaded = !!result?.state?.unlocked;
      return { ok: true };
    }
    return { ok: false, error: errorMessage(result?.error) || 'Vault recovery code is invalid.' };
  } catch (err) {
    return { ok: false, error: err?.message || String(err) };
  }
}

void refreshState().catch(() => {});
