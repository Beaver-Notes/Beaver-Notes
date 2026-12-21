import { describe, expect, it, vi, beforeEach } from 'vitest';

vi.mock('@/lib/native/security.js', () => ({
  adoptKeyParams: vi.fn(),
  hasRemoteKeyParams: vi.fn(),
  getEncryptionState: vi.fn(() => Promise.resolve({ enabled: true, unlocked: true })),
  submitEncryptionPassword: vi.fn(),
  changeEncryptionPassphrase: vi.fn(),
  reconcileSyncKeyParams: vi.fn(() => Promise.resolve()),
  syncEncryptPayload: vi.fn(),
  syncDecryptPayload: vi.fn(),
  syncKeyReady: vi.fn(),
  localKeyParamsJson: vi.fn(() => Promise.resolve(null)),
  remoteParamsDiffer: vi.fn(() => Promise.resolve(true)),
  recordFailure: vi.fn(() => Promise.resolve({ failCount: 1, warn: false, locked: false })),
  resetFailures: vi.fn(() => Promise.resolve()),
  revokeRecoveryCode: vi.fn(() => Promise.resolve(true)),
}));

vi.mock('@/utils/crypto/safeStorageBlob.js', () => ({
  clearSecureBlob: vi.fn(() => Promise.resolve()),
  loadSecureBlob: vi.fn(() => Promise.resolve(null)),
  persistSecureBlobInBackground: vi.fn(),
}));

vi.mock('@/utils/sync/vault-key-params.js', () => ({
  fetchCloudKeyParams: vi.fn(() => Promise.resolve(null)),
  cloudKeyParamsAbsent: vi.fn(() => false),
  publishCloudKeyParams: vi.fn(() => Promise.resolve(true)),
}));

vi.mock('@/lib/tauri/scoped-storage.js', () => ({
  kickSyncDir: vi.fn(),
}));

vi.mock('@/utils/sync/path.js', () => ({
  getSyncPath: vi.fn(() => Promise.resolve('')),
  setSyncPath: vi.fn(),
}));

vi.mock('@/lib/native/fs', () => ({
  readFile: vi.fn(() => Promise.resolve(null)),
}));

const nativeMocks = vi.hoisted(() => ({
  invoke: vi.fn(async () => undefined),
  getInternal: vi.fn(async () => null),
  setInternal: vi.fn(async (_key, value) => value),
}));

vi.mock('@/lib/settings-internal', () => ({
  getInternalSetting: (...a) => nativeMocks.getInternal(...a),
  setInternalSetting: (...a) => nativeMocks.setInternal(...a),
}));

vi.mock('@/lib/tauri-bridge', () => ({
  path: { join: (...parts) => parts.join('/') },
  backend: { invoke: (...a) => nativeMocks.invoke(...a) },
}));

import {
  changePassphrase,
  adoptVaultKey,
  ensureKeyReadyForWrite,
  hasRemoteVaultKeyParams,
  setupEncryption,
  verifyPassphrase,
  revokeRecoveryCode,
} from '@/utils/crypto/encryption.js';
import {
  adoptKeyParams,
  changeEncryptionPassphrase,
  hasRemoteKeyParams,
  getEncryptionState,
  submitEncryptionPassword,
  recordFailure,
  resetFailures,
} from '@/lib/native/security.js';
import {
  clearSecureBlob,
  persistSecureBlobInBackground,
} from '@/utils/crypto/safeStorageBlob.js';
import { getSyncPath } from '@/utils/sync/path.js';
import {
  fetchCloudKeyParams,
  cloudKeyParamsAbsent,
  publishCloudKeyParams,
} from '@/utils/sync/vault-key-params.js';

describe('changePassphrase', () => {
  beforeEach(() => vi.clearAllMocks());

  it('rewraps through the native command and stores the new passphrase', async () => {
    changeEncryptionPassphrase.mockResolvedValue({
      ok: true,
      state: { enabled: true, unlocked: true },
    });

    const res = await changePassphrase('old-pass', 'new-pass');

    expect(changeEncryptionPassphrase).toHaveBeenCalledWith('old-pass', 'new-pass');
    expect(persistSecureBlobInBackground).toHaveBeenCalledWith(
      'encryptionPassphraseBlob',
      'new-pass',
      'encryption'
    );
    await vi.waitFor(() =>
      expect(publishCloudKeyParams).toHaveBeenCalledWith({ force: true })
    );
    expect(res.ok).toBe(true);
    expect(res.cloudKeyPublished).toBe(true);
  });

  it('still succeeds when the account copy could not be published', async () => {
    changeEncryptionPassphrase.mockResolvedValue({
      ok: true,
      state: { enabled: true, unlocked: true },
    });
    publishCloudKeyParams.mockResolvedValueOnce(false);

    const res = await changePassphrase('old-pass', 'new-pass');

    expect(res.ok).toBe(true);
    expect(res.cloudKeyPublished).toBe(false);
  });

  it('surfaces backend errors without persisting the new passphrase', async () => {
    changeEncryptionPassphrase.mockResolvedValue({ ok: false, error: 'Wrong password.' });

    const res = await changePassphrase('old-pass', 'new-pass');

    expect(res.ok).toBe(false);
    expect(res.error).toBe('Wrong password.');
    expect(persistSecureBlobInBackground).not.toHaveBeenCalled();
    expect(publishCloudKeyParams).not.toHaveBeenCalled();
  });

  it('clears the stale keyring blob and marks the failure when the new passphrase cannot be stored', async () => {
    changeEncryptionPassphrase.mockResolvedValue({
      ok: true,
      state: { enabled: true, unlocked: true },
    });
    persistSecureBlobInBackground.mockResolvedValueOnce(false);

    const res = await changePassphrase('old-pass', 'new-pass');

    // The passphrase change itself succeeded; only remembering it failed.
    expect(res.ok).toBe(true);
    expect(clearSecureBlob).toHaveBeenCalledWith('encryptionPassphraseBlob');
    expect(nativeMocks.invoke).toHaveBeenCalledWith('vault_key_persist_mark_failed');
  });

  it('keeps the stored blob and marks nothing when the new passphrase is stored', async () => {
    changeEncryptionPassphrase.mockResolvedValue({
      ok: true,
      state: { enabled: true, unlocked: true },
    });
    persistSecureBlobInBackground.mockResolvedValueOnce(true);

    const res = await changePassphrase('old-pass', 'new-pass');

    expect(res.ok).toBe(true);
    expect(clearSecureBlob).not.toHaveBeenCalled();
    expect(nativeMocks.invoke).not.toHaveBeenCalledWith('vault_key_persist_mark_failed');
  });
});

describe('adoptVaultKey', () => {
  beforeEach(() => vi.clearAllMocks());

  it('returns ok on success and reflects the backend state', async () => {
    adoptKeyParams.mockResolvedValue({ ok: true, state: { enabled: true, unlocked: true } });
    const res = await adoptVaultKey('the-vault-passphrase');
    expect(adoptKeyParams).toHaveBeenCalledWith('the-vault-passphrase');
    expect(res.ok).toBe(true);
  });

  it('surfaces backend errors', async () => {
    adoptKeyParams.mockResolvedValue({ ok: false, error: 'WrongPassword' });
    const res = await adoptVaultKey('wrong');
    expect(res.ok).toBe(false);
    expect(res.error).toBe('WrongPassword');
  });

  it('flattens a structured AppError into a readable string', async () => {
    adoptKeyParams.mockResolvedValue({
      ok: false,
      error: { kind: 'WrongPassword', message: 'Wrong password.' },
    });
    const res = await adoptVaultKey('wrong');
    expect(res.error).toBe('Wrong password.');
  });

  it('flattens a rejected AppError instead of printing [object Object]', async () => {
    adoptKeyParams.mockRejectedValue({
      kind: 'WrongPassword',
      message: 'Wrong password.',
    });
    const res = await adoptVaultKey('the-vault-passphrase');
    expect(res.ok).toBe(false);
    expect(res.error).toBe('Wrong password.');
  });

  it('rejects empty passphrases without calling the backend', async () => {
    const res = await adoptVaultKey('   ');
    expect(adoptKeyParams).not.toHaveBeenCalled();
    expect(res.ok).toBe(false);
  });
});

describe('hasRemoteVaultKeyParams', () => {
  it('delegates to the native command', async () => {
    hasRemoteKeyParams.mockResolvedValue(true);
    await expect(hasRemoteVaultKeyParams()).resolves.toBe(true);
    expect(hasRemoteKeyParams).toHaveBeenCalled();
  });

  it('kicks off scoped-folder downloads before reading so evicted vaults are seen', async () => {
    const { getSyncPath } = await import('@/utils/sync/path.js');
    const { readFile } = await import('@/lib/native/fs');
    const { kickSyncDir } = await import('@/lib/tauri/scoped-storage.js');
    getSyncPath.mockResolvedValue('scoped:abc');
    readFile.mockResolvedValue('{"version":3}');

    await expect(hasRemoteVaultKeyParams()).resolves.toBe(true);
    expect(kickSyncDir).toHaveBeenCalledWith('scoped:abc');
    expect(hasRemoteKeyParams).not.toHaveBeenCalled();
  });
});

describe('cloud key params on encryption lifecycle', () => {
  beforeEach(async () => {
    vi.clearAllMocks();
    cloudKeyParamsAbsent.mockReturnValue(false);
    // clearAllMocks keeps implementations, so an earlier scoped-folder test
    // would otherwise leave a fake keyParams.json visible here.
    const fs = await import('@/lib/native/fs');
    const syncPath = await import('@/utils/sync/path.js');
    fs.readFile.mockResolvedValue(null);
    syncPath.getSyncPath.mockResolvedValue('');
    hasRemoteKeyParams.mockResolvedValue(false);
  });

  // setup/verify must fetch server params (so reconcile adopts the vault
  // owner's keys). Publishing only happens after a clean 404 (server
  // confirmed it has no params): anything else could overwrite the vault
  // owner's keys with this device's fresh key.
  it('fetches server key params and does not publish after setupEncryption when the fetch was inconclusive', async () => {
    submitEncryptionPassword.mockResolvedValue({ ok: true, state: { enabled: true, unlocked: true } });
    const res = await setupEncryption('a-passphrase');
    expect(res.ok).toBe(true);
    await vi.waitFor(() => expect(fetchCloudKeyParams).toHaveBeenCalled());
    expect(publishCloudKeyParams).not.toHaveBeenCalled();
  });

  it('publishes after setupEncryption only when the server confirmed no params exist (clean 404)', async () => {
    submitEncryptionPassword.mockResolvedValue({ ok: true, state: { enabled: true, unlocked: true } });
    cloudKeyParamsAbsent.mockReturnValue(true);
    const res = await setupEncryption('a-passphrase');
    expect(res.ok).toBe(true);
    await vi.waitFor(() => expect(publishCloudKeyParams).toHaveBeenCalled());
  });

  it('fetches server key params and never publishes after verifyPassphrase', async () => {
    submitEncryptionPassword.mockResolvedValue({ ok: true, state: { enabled: true, unlocked: true } });
    cloudKeyParamsAbsent.mockReturnValue(true);
    const res = await verifyPassphrase('a-passphrase');
    expect(res.ok).toBe(true);
    await vi.waitFor(() => expect(fetchCloudKeyParams).toHaveBeenCalled());
    expect(publishCloudKeyParams).not.toHaveBeenCalled();
  });

  // Minting a fresh vault while the folder already holds one leaves the device
  // on a different vault than its own sync folder, which the settings page then
  // reports as "Vault detected" for a vault the user created themselves.
  it('refuses to mint a vault when the folder already has an unjoined one', async () => {
    hasRemoteKeyParams.mockResolvedValue(true);
    submitEncryptionPassword.mockResolvedValue({ ok: true, state: { enabled: true, unlocked: true } });

    const res = await setupEncryption('a-passphrase');

    expect(res.ok).toBe(false);
    expect(res.code).toBe('vault_join_required');
    expect(submitEncryptionPassword).not.toHaveBeenCalled();
  });
});

describe('ensureKeyReadyForWrite vault-join guard', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    getSyncPath.mockResolvedValue('');
    nativeMocks.getInternal.mockResolvedValue('');
  });

  // A minted vault key is one nobody typed and nobody sees: its only copy is
  // the keyring blob, so a dead keyring leaves the notes unreachable and the
  // gate asking for 64 characters that cannot be produced.
  it('never mints a vault key for a write', async () => {
    getEncryptionState.mockResolvedValue({ enabled: false, unlocked: false });
    hasRemoteKeyParams.mockResolvedValue(false);
    submitEncryptionPassword.mockResolvedValue({ ok: true, state: { enabled: true, unlocked: true } });

    await expect(ensureKeyReadyForWrite()).rejects.toThrow(/vault key/i);
    expect(submitEncryptionPassword).not.toHaveBeenCalled();
  });

  // The cloud seed can pull notes while the wizard still owes the user a vault
  // key choice. Minting there would publish a passphrase nobody typed and make
  // the vault step fail with "Wrong password." forever.
  it('refuses to auto-mint before onboarding completed', async () => {
    getEncryptionState.mockResolvedValue({ enabled: false, unlocked: false });
    hasRemoteKeyParams.mockResolvedValue(false);

    await expect(ensureKeyReadyForWrite()).rejects.toThrow(/vault key/i);
    expect(submitEncryptionPassword).not.toHaveBeenCalled();
  });

  it('blocks auto-mint when a remote vault waits to be joined', async () => {
    getEncryptionState.mockResolvedValue({ enabled: false, unlocked: false });
    hasRemoteKeyParams.mockResolvedValue(true);
    getSyncPath.mockResolvedValue('/sync');

    await expect(ensureKeyReadyForWrite()).rejects.toThrow(/vault/i);
    expect(submitEncryptionPassword).not.toHaveBeenCalled();
  });

  it('still refuses a mint after the remote vault was declined for this folder', async () => {
    getEncryptionState.mockResolvedValue({ enabled: false, unlocked: false });
    hasRemoteKeyParams.mockResolvedValue(true);
    getSyncPath.mockResolvedValue('/sync');
    nativeMocks.getInternal.mockResolvedValue('/sync');
    submitEncryptionPassword.mockResolvedValue({ ok: true, state: { enabled: true, unlocked: true } });

    await expect(ensureKeyReadyForWrite()).rejects.toThrow(/vault key/i);
    expect(submitEncryptionPassword).not.toHaveBeenCalled();
    expect(nativeMocks.getInternal).toHaveBeenCalledWith('vaultJoinDeclinedPath');
  });

  it('blocks when declined for a different folder', async () => {
    getEncryptionState.mockResolvedValue({ enabled: false, unlocked: false });
    hasRemoteKeyParams.mockResolvedValue(true);
    getSyncPath.mockResolvedValue('/sync');
    nativeMocks.getInternal.mockResolvedValue('/other');

    await expect(ensureKeyReadyForWrite()).rejects.toThrow(/vault/i);
    expect(submitEncryptionPassword).not.toHaveBeenCalled();
  });

  it('stores and reads the declined vault path through the typed internal row', async () => {
    const { getDeclinedVaultJoinPath, setDeclinedVaultJoin } = await import(
      '@/utils/crypto/encryption.js'
    );
    nativeMocks.getInternal.mockResolvedValue('/vault');

    await expect(getDeclinedVaultJoinPath()).resolves.toBe('/vault');
    expect(nativeMocks.getInternal).toHaveBeenCalledWith('vaultJoinDeclinedPath');

    await setDeclinedVaultJoin('/vault-2');
    expect(nativeMocks.setInternal).toHaveBeenCalledWith(
      'vaultJoinDeclinedPath',
      '/vault-2'
    );
    await setDeclinedVaultJoin(null);
    expect(nativeMocks.setInternal).toHaveBeenLastCalledWith(
      'vaultJoinDeclinedPath',
      ''
    );
  });
});


// Issue #478: on Flatpak the OS key storage can refuse the write, so the key
// is never remembered and the next launch asks for it again. The unlock path
// must report that, and Settings must be able to nudge the user to store a
// recovery code while they are still unlocked.
describe('verifyPassphrase key persistence', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    submitEncryptionPassword.mockResolvedValue({
      ok: true,
      state: { enabled: true, unlocked: true },
    });
  });

  it('reports stored:false and flags the device when the keyring refuses the write', async () => {
    persistSecureBlobInBackground.mockResolvedValue(false);

    const res = await verifyPassphrase('the-vault-key');

    expect(res.ok).toBe(true);
    expect(res.stored).toBe(false);
    expect(nativeMocks.invoke).toHaveBeenCalledWith('vault_key_persist_mark_failed');
    expect(nativeMocks.setInternal).not.toHaveBeenCalled();
  });

  it('does not raise the warning when the keyring accepted the write', async () => {
    persistSecureBlobInBackground.mockResolvedValue(true);

    const res = await verifyPassphrase('the-vault-key');

    expect(res.stored).toBe(true);
    expect(nativeMocks.invoke).not.toHaveBeenCalledWith(
      'vault_key_persist_mark_failed'
    );
  });

  it('reads and clears the persist-failure state through native security commands', async () => {
    const { vaultKeyPersistFailedAt, clearVaultKeyPersistFailed } = await import(
      '@/utils/crypto/encryption.js'
    );
    nativeMocks.invoke.mockImplementation(async (channel) =>
      channel === 'vault_key_persist_failed_at' ? 1234 : undefined
    );
    await expect(vaultKeyPersistFailedAt()).resolves.toBe(1234);
    expect(nativeMocks.invoke).toHaveBeenCalledWith('vault_key_persist_failed_at');

    await clearVaultKeyPersistFailed();
    expect(nativeMocks.invoke).toHaveBeenCalledWith('clear_vault_key_persist_failed');
    expect(nativeMocks.setInternal).not.toHaveBeenCalled();
    expect(nativeMocks.setInternal).not.toHaveBeenCalledWith(
      'vaultKeyPersistFailedAt',
      expect.anything()
    );
  });

  it('reports no keyring warning when the native state cannot be read', async () => {
    const { vaultKeyPersistFailedAt } = await import(
      '@/utils/crypto/encryption.js'
    );
    nativeMocks.invoke.mockRejectedValueOnce(new Error('ipc closed'));
    await expect(vaultKeyPersistFailedAt()).resolves.toBe(0);
  });
});

// Issue #478 follow-up: the gate was an unthrottled oracle for the vault key.
describe('verifyPassphrase throttling', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    recordFailure.mockResolvedValue({ failCount: 1, warn: false, locked: false });
    resetFailures.mockResolvedValue(undefined);
  });

  it('counts a wrong key and clears the count on success', async () => {
    // The native command rejects for a wrong key: that is the path that counts.
    submitEncryptionPassword.mockRejectedValueOnce(new Error('Wrong password.'));
    const bad = await verifyPassphrase('nope');
    expect(bad.ok).toBe(false);
    expect(recordFailure).toHaveBeenCalledTimes(1);

    submitEncryptionPassword.mockResolvedValueOnce({
      ok: true,
      state: { enabled: true, unlocked: true },
    });
    const good = await verifyPassphrase('right');
    expect(good.ok).toBe(true);
    expect(resetFailures).toHaveBeenCalledTimes(1);
  });

  it('counts a wrong key reported as a failed result', async () => {
    submitEncryptionPassword.mockResolvedValueOnce({ ok: false, error: 'Wrong password.' });
    const bad = await verifyPassphrase('nope');
    expect(bad.ok).toBe(false);
    expect(recordFailure).toHaveBeenCalledTimes(1);
  });

  it('never reports the native wording as a password', async () => {
    submitEncryptionPassword.mockRejectedValue(new Error('Wrong password.'));
    const res = await verifyPassphrase('nope');
    expect(res.error).toBe('Wrong vault key.');
    expect(res.error).not.toMatch(/password/i);
  });

  it('does not count an error that is not a rejected key', async () => {
    submitEncryptionPassword.mockRejectedValue(new Error('ipc gone'));
    const res = await verifyPassphrase('nope');
    expect(res.error).toBe('ipc gone');
    expect(recordFailure).not.toHaveBeenCalled();
  });

  it('surfaces the lockout instead of asking again', async () => {
    submitEncryptionPassword.mockRejectedValue(new Error('Wrong password.'));
    recordFailure.mockResolvedValue({ failCount: 5, warn: true, locked: true, lockoutSeconds: 30 });
    const res = await verifyPassphrase('nope');
    expect(res.ok).toBe(false);
    expect(res.locked).toBe(true);
    expect(res.error).toContain('30 second');
  });

  it('warns before the lockout', async () => {
    submitEncryptionPassword.mockRejectedValue(new Error('Wrong password.'));
    recordFailure.mockResolvedValue({ failCount: 3, warn: true, locked: false });
    const res = await verifyPassphrase('nope');
    expect(res.error).toBe('Wrong vault key. 3 failed attempts.');
  });

  it('keeps working when the counter call fails', async () => {
    submitEncryptionPassword.mockRejectedValue(new Error('Wrong password.'));
    recordFailure.mockRejectedValue(new Error('ipc down'));
    const res = await verifyPassphrase('nope');
    expect(res.ok).toBe(false);
    expect(res.error).toBe('Wrong vault key.');
  });
});

describe('revokeRecoveryCode', () => {
  beforeEach(() => vi.clearAllMocks());

  it('reports whether a code was actually revoked', async () => {
    const { revokeRecoveryCode: native } = await import('@/lib/native/security.js');
    native.mockResolvedValueOnce(true);
    await expect(revokeRecoveryCode()).resolves.toBe(true);
    native.mockResolvedValueOnce(false);
    await expect(revokeRecoveryCode()).resolves.toBe(false);
  });
});

// Issue #478 follow-up: the manifest that carries the salt and the wrapped key
// can be lost while the notes it encrypted stay on disk. Startup has to hear
// about it, or it opens an empty workspace over them.
describe('vault setup missing', () => {
  beforeEach(() => vi.clearAllMocks());

  it('asks for the gate when a vault key is stored but its setup file is gone', async () => {
    const { getEncryptionState } = await import('@/lib/native/security.js');
    getEncryptionState.mockResolvedValue({
      enabled: false,
      unlocked: false,
      setupMissing: true,
    });
    const {
      encryptionIsConfigured,
      encryptionNeedsGate,
      isVaultSetupMissing,
    } = await import('@/utils/crypto/encryption.js');

    await expect(encryptionIsConfigured()).resolves.toBe(false);
    expect(isVaultSetupMissing()).toBe(true);
    await expect(encryptionNeedsGate()).resolves.toBe(true);
  });

  it('stays out of the way on a first run', async () => {
    const { getEncryptionState } = await import('@/lib/native/security.js');
    getEncryptionState.mockResolvedValue({
      enabled: false,
      unlocked: false,
      setupMissing: false,
    });
    const { encryptionNeedsGate, isVaultSetupMissing } = await import(
      '@/utils/crypto/encryption.js'
    );

    await expect(encryptionNeedsGate()).resolves.toBe(false);
    expect(isVaultSetupMissing()).toBe(false);
  });
});

