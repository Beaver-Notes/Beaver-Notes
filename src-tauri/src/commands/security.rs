use std::{
    fs,
    path::PathBuf,
    time::{Duration, SystemTime},
};

use base64::{engine::general_purpose::STANDARD as BASE64, Engine as _};
use bcrypt::{hash, verify, DEFAULT_COST};
use serde::{Deserialize, Serialize};
use serde_json::Value;
use tauri::{AppHandle, Emitter, Manager, State};

use crate::retrieval::retrieval_clear;
use crate::shared::{RawJson, *};
use rand::RngCore;
use rayon::prelude::*;

#[derive(Serialize, specta::Type)]
#[serde(rename_all = "camelCase")]
pub(crate) struct RecoveryCodeResult {
    pub(crate) code: String,
}

#[derive(Serialize, specta::Type, Clone)]
#[serde(rename_all = "camelCase")]
pub(crate) struct AssetMigrationResult {
    pub(crate) total: u32,
    pub(crate) processed: u32,
    pub(crate) failed_paths: Vec<String>,
}

#[derive(Serialize, specta::Type, Clone)]
#[serde(rename_all = "camelCase")]
pub(crate) struct AssetMigrationProgressPayload {
    pub(crate) processed: u32,
    pub(crate) total: u32,
    pub(crate) current: String,
}

#[derive(Serialize, specta::Type)]
#[serde(rename_all = "camelCase")]
pub(crate) struct EncryptionStateResult {
    pub(crate) enabled: bool,
    pub(crate) unlocked: bool,
    pub(crate) app_enabled: bool,
    pub(crate) app_unlocked: bool,
    /// True when a vault key was set on this device but its setup file is gone:
    /// the notes it encrypted are still on disk and cannot be opened.
    pub(crate) setup_missing: bool,
    /// True while the manifest holds a recovery wrap: a code was generated and
    /// has not been revoked. Settings hides Revoke until this is true.
    pub(crate) recovery_code_set: bool,
}

#[derive(Serialize, specta::Type)]
#[serde(rename_all = "camelCase")]
pub(crate) struct EncryptionSubmitResult {
    pub(crate) ok: bool,
    pub(crate) error: Option<String>,
    pub(crate) state: EncryptionStateResult,
}

fn is_ignored_asset_entry(name: &str) -> bool {
    name.is_empty() || name.starts_with('.') || name == "Thumbs.db"
}

fn collect_asset_files(root: &PathBuf, files: &mut Vec<PathBuf>) -> Result<(), AppError> {
    let entries = match fs::read_dir(root) {
        Ok(entries) => entries,
        Err(_) => return Ok(()),
    };

    for entry in entries {
        let entry = entry?;
        let path = entry.path();
        let name = entry.file_name().to_string_lossy().to_string();
        if is_ignored_asset_entry(&name) {
            continue;
        }
        if path.is_dir() {
            collect_asset_files(&path, files)?;
        } else if path.is_file() {
            files.push(path);
        }
    }

    Ok(())
}

#[tauri::command]
#[specta::specta]
pub(crate) async fn asset_crypto_migrate_dir(
    app: AppHandle,
    state: State<'_, AppState>,
) -> Result<AssetMigrationResult, AppError> {
    let app_dir = app_storage_dir(&app, state.inner())?;
    assert_path_access(&app, state.inner(), &app_dir, "migrate asset encryption")?;

    let mut files = Vec::new();
    collect_asset_files(&app_dir.join("assets"), &mut files)?;

    let total = files.len() as u32;
    let mut processed: u32 = 0;
    let mut failed_paths = Vec::new();
    let mut failed_reasons = Vec::new();
    let batch_size = 64usize;

    let state_inner = state.inner();

    for chunk in files.chunks(batch_size) {
        for path in chunk {
            let current = path.to_string_lossy().to_string();
            let result: Result<(), AppError> = (|| {
                let raw = fs::read(path)?;
                // Decrypt (possibly stale key), then re-encrypt with current.
                let plain = decrypt_asset(&app, state_inner, path, &raw)?;
                let payload = encrypt_asset(&app, state_inner, path, &plain)?;
                // Finding 12: the only non-atomic asset write in the codebase —
                // a crash mid-write truncated the file at its only path.
                crate::sync::local::atomic_write(path, &payload)?;
                Ok(())
            })();
            match result {
                Ok(()) => processed += 1,
                Err(e) => {
                    crate::rs_log!("[asset-migration] FAILED: {} | error: {}", current, e);
                    // Key not loaded fails every file: abort early.
                    if matches!(e, AppError::EncryptionLocked) {
                        return Err(AppError::Other(format!(
                            "App encryption key is not loaded. Unlock it before migrating assets. (First failure: {})",
                            current
                        )));
                    }
                    failed_paths.push(current.clone());
                    failed_reasons.push(e);
                }
            }
            let _ = app.emit(
                "asset-migration-progress",
                AssetMigrationProgressPayload {
                    processed,
                    total,
                    current,
                },
            );
        }
        tokio::task::yield_now().await;
    }

    if !failed_paths.is_empty() {
        let sample = failed_reasons
            .iter()
            .take(3)
            .map(|e| e.to_string())
            .collect::<Vec<_>>()
            .join("; ");
        return Err(AppError::Other(format!(
            "Failed to migrate {} of {} asset file(s). Sample errors: {}.",
            failed_paths.len(),
            total,
            sample
        )));
    }

    Ok(AssetMigrationResult {
        total,
        processed,
        failed_paths,
    })
}

#[tauri::command]
#[specta::specta]
pub(crate) fn encryption_get_state(
    app: AppHandle,
    state: State<AppState>,
) -> Result<EncryptionStateResult, AppError> {
    let manifest_path = app_encryption_manifest_path(&app, state.inner())?;
    let enabled = manifest_path.exists();
    let unlocked = current_app_key(state.inner())?.is_some();
    // A vault key was stored on this device but the manifest is gone: the
    // notes it encrypted are still on disk, unreadable. Report it so the app
    // stops at the gate instead of opening an empty workspace over them.
    let setup_missing = vault_setup_missing_core(enabled, vault_key_is_stored(state.inner()));
    let recovery_code_set = enabled
        && load_encryption_manifest(&manifest_path)
            .ok()
            .flatten()
            .is_some_and(|manifest| manifest.recovery_kek.is_some());

    Ok(EncryptionStateResult {
        enabled,
        unlocked,
        app_enabled: enabled,
        app_unlocked: unlocked,
        setup_missing,
        recovery_code_set,
    })
}

/// True when this device holds a vault key: a vault was created or joined here.
fn vault_key_is_stored(state: &AppState) -> bool {
    state
        .cache
        .secure_blobs
        .has_blob_on_disk(state, VAULT_KEY_BLOB)
}

/// A vault key was stored here (its blob is on disk) yet the manifest that
/// carries the salt and the wrapped key is gone: the vault exists but its setup
/// is missing, so starting as if nothing was ever encrypted would hide the notes.
fn vault_setup_missing_core(manifest_exists: bool, vault_key_stored: bool) -> bool {
    !manifest_exists && vault_key_stored
}

/// Creating a vault is refused while a vault key is stored here: a fresh key
/// minted over the notes of a vault whose setup file is gone would orphan them.
fn may_create_vault(vault_key_stored: bool) -> bool {
    !vault_key_stored
}

#[tauri::command]
#[specta::specta]
pub(crate) async fn encryption_submit_password(
    app: AppHandle,
    state: State<'_, AppState>,
    password: String,
    create_if_missing: Option<bool>,
) -> Result<EncryptionSubmitResult, AppError> {
    let _t = crate::shared::speed_log::scope("security.encryption_submit_password");
    let create_if_missing = create_if_missing.unwrap_or(true);

    assert_not_locked(state.inner())?;

    let manifest_path = app_encryption_manifest_path(&app, state.inner())?;
    if manifest_path.exists() {
        let mut manifest = load_encryption_manifest(&manifest_path)?
            .ok_or_else(|| AppError::Other("Encryption manifest is missing.".into()))?;
        // KDF (Argon2id, ~200ms) off the main thread; manifest cloned so the
        // owned copy moves into the closure while the original stays available
        // for populate_key_ring() after the await.
        let manifest_for_task = manifest.clone();
        let password_for_task = password.clone();
        let (key, kek) = tokio::task::spawn_blocking(move || {
            unlock_key_from_manifest(
                &manifest_for_task,
                &password_for_task,
                APP_ENCRYPTION_SCOPE,
                APP_PASSWORD_CHECK,
            )
        })
        .await
        .map_err(to_error)??;
        // A key migration that died part way leaves some workspace databases
        // sealed under a key this manifest does not name. Unlocking anyway
        // reads those notes as empty with no error and no converging retry, so
        // refuse here too: `encryption_unlock` already does (C-02), and this
        // is the same vault reached from onboarding.
        let workspaces = workspace_root(&app, state.inner())?;
        verify_db_key_markers(&workspaces, &manifest.current_key_id)?;
        if ensure_previous_keys_recoverable(&mut manifest, &key, &kek)? {
            write_encryption_manifest(&manifest_path, &manifest)?;
        }
        populate_key_ring(state.inner(), &manifest, &kek)?;
        let mut s = state.crypto.session.write()?;
        s.app_data_key = Some(key);
        s.active = true;
    } else if create_if_missing {
        if !may_create_vault(vault_key_is_stored(state.inner())) {
            return Err(AppError::Other(
                "A vault key is stored on this device but its setup file is missing. \
                 Restore the setup file before creating a new vault."
                    .into(),
            ));
        }
        let password_for_task = password.clone();
        let (manifest, key, kek) = tokio::task::spawn_blocking(move || {
            create_encryption_manifest(APP_ENCRYPTION_SCOPE, APP_PASSWORD_CHECK, &password_for_task)
        })
        .await
        .map_err(to_error)??;
        // No code is minted here. Codes are minted only on request, in
        // Settings → Security, which asks for the vault key first.
        write_encryption_manifest(&manifest_path, &manifest)?;
        populate_key_ring(state.inner(), &manifest, &kek)?;
        let mut s = state.crypto.session.write()?;
        s.app_data_key = Some(key);
        s.active = true;
    } else {
        return Ok(EncryptionSubmitResult {
            ok: false,
            error: Some("Encryption is not enabled.".to_string()),
            state: encryption_get_state(app, state)?,
        });
    }

    {
        let mut f = state.security.failure_count.lock()?;
        *f = 0;
        *state.security.lockout_until.lock()? = None;
    }
    Ok(EncryptionSubmitResult {
        ok: true,
        error: None,
        state: encryption_get_state(app, state)?,
    })
}

#[tauri::command]
#[specta::specta]
pub(crate) async fn encryption_change_passphrase(
    app: AppHandle,
    state: State<'_, AppState>,
    current_password: String,
    new_password: String,
) -> Result<EncryptionSubmitResult, AppError> {
    let _t = crate::shared::speed_log::scope("security.encryption_change_passphrase");
    assert_not_locked(state.inner())?;

    let manifest_path = app_encryption_manifest_path(&app, state.inner())?;
    let manifest = load_encryption_manifest(&manifest_path)?
        .ok_or_else(|| AppError::Other("Encryption manifest is missing.".into()))?;
    let manifest_for_task = manifest.clone();
    let current_for_task = current_password.clone();
    let new_for_task = new_password.clone();
    let (mut rewrapped, data_key, new_kek) = tokio::task::spawn_blocking(move || {
        rewrap_encryption_manifest(&manifest_for_task, &current_for_task, &new_for_task)
    })
    .await
    .map_err(to_error)??;

    // A vault rotated before the recovery links existed is repaired here,
    // under the new KEK, before either copy of the manifest is rewritten.
    ensure_previous_keys_recoverable(&mut rewrapped, &data_key, &new_kek)?;
    let params = key_params_from_manifest(&rewrapped)?;
    write_rewrapped_key_params(&app, state.inner(), &params, &current_password, &data_key)?;
    write_encryption_manifest(&manifest_path, &rewrapped)?;
    populate_key_ring(state.inner(), &rewrapped, &new_kek)?;
    {
        let mut s = state.crypto.session.write()?;
        s.app_data_key = Some(data_key);
        s.active = true;
    }
    {
        let mut f = state.security.failure_count.lock()?;
        *f = 0;
        *state.security.lockout_until.lock()? = None;
    }
    Ok(EncryptionSubmitResult {
        ok: true,
        error: None,
        state: encryption_get_state(app, state)?,
    })
}

#[tauri::command]
#[specta::specta]
pub(crate) async fn encryption_enable(
    app: AppHandle,
    state: State<'_, AppState>,
    password: String,
) -> Result<(), AppError> {
    let password_for_task = password.clone();
    let (manifest, key, kek) = tokio::task::spawn_blocking(move || {
        create_encryption_manifest(APP_ENCRYPTION_SCOPE, APP_PASSWORD_CHECK, &password_for_task)
    })
    .await
    .map_err(to_error)??;
    let manifest_path = app_encryption_manifest_path(&app, state.inner())?;
    write_encryption_manifest(&manifest_path, &manifest)?;
    populate_key_ring(state.inner(), &manifest, &kek)?;
    let mut s = state.crypto.session.write()?;
    s.app_data_key = Some(key);
    s.active = true;
    Ok(())
}

#[tauri::command]
#[specta::specta]
pub(crate) async fn encryption_unlock(
    app: AppHandle,
    state: State<'_, AppState>,
    password: String,
) -> Result<(), AppError> {
    let _t = crate::shared::speed_log::scope("security.encryption_unlock");
    assert_not_locked(state.inner())?;
    let manifest_path = app_encryption_manifest_path(&app, state.inner())?;
    let mut manifest = load_encryption_manifest(&manifest_path)?
        .ok_or_else(|| AppError::Other("Encryption is not enabled.".into()))?;
    let manifest_for_task = manifest.clone();
    let password_for_task = password.clone();
    let (key, kek) = tokio::task::spawn_blocking(move || {
        unlock_key_from_manifest(
            &manifest_for_task,
            &password_for_task,
            APP_ENCRYPTION_SCOPE,
            APP_PASSWORD_CHECK,
        )
    })
    .await
    .map_err(to_error)??;
    // A key migration that died part way leaves some workspace databases sealed
    // under a key this manifest does not name. Unlocking anyway would read those
    // notes as empty with no error and no converging retry, so refuse instead.
    let workspaces = workspace_root(&app, state.inner())?;
    verify_db_key_markers(&workspaces, &manifest.current_key_id)?;
    if ensure_previous_keys_recoverable(&mut manifest, &key, &kek)? {
        write_encryption_manifest(&manifest_path, &manifest)?;
    }
    populate_key_ring(state.inner(), &manifest, &kek)?;
    let mut s = state.crypto.session.write()?;
    s.app_data_key = Some(key);
    s.active = true;
    {
        let mut f = state.security.failure_count.lock()?;
        *f = 0;
        *state.security.lockout_until.lock()? = None;
    }
    Ok(())
}

#[tauri::command]
#[specta::specta]
pub(crate) fn encryption_lock(state: State<AppState>) -> Result<(), AppError> {
    // A locked vault must never serve search results: drop the in-memory
    // index, docs and signatures before the vault is sealed. The persistent
    // KV snapshot is untouched; JS rebuilds the index from it after unlock.
    retrieval_clear(state.inner());
    let mut s = state.crypto.session.write()?;
    s.reset();
    Ok(())
}

#[tauri::command]
#[specta::specta]
pub(crate) fn encryption_encrypt_note_payload(
    state: State<AppState>,
    plain_bytes: Vec<u8>,
) -> Result<RawJson, AppError> {
    let key = current_app_key(state.inner())?.ok_or(AppError::EncryptionLocked)?;
    let key_id = state.crypto.session.read()?.current_items_key_id.clone();
    let (iv, enc) = aead_encrypt_bytes(&key, &plain_bytes, NOTE_AAD)?;
    let mut result = serde_json::json!({
        "ae": NOTE_RAW_VERSION,
        "iv": iv,
        "cipher": enc,
    });
    if !key_id.is_empty() {
        result["kid"] = Value::String(key_id);
    }
    Ok(result.into())
}

#[tauri::command]
#[specta::specta]
pub(crate) fn encryption_decrypt_note_payload(
    state: State<AppState>,
    payload: RawJson,
) -> Result<Option<Vec<u8>>, AppError> {
    let ae = payload.get("ae").and_then(Value::as_u64).unwrap_or(0) as u8;

    // Legacy v3 JSON envelope: decrypt and re-serialise to raw bytes.
    if ae == 3 {
        let kid = payload
            .get("kid")
            .and_then(Value::as_str)
            .unwrap_or("")
            .to_string();
        let key = match key_for_id(state.inner(), &kid)? {
            Some(key) => key,
            None => return Ok(None),
        };
        let envelope = SyncEnvelope {
            v: PROTOCOL_VERSION,
            iv: payload
                .get("iv")
                .and_then(Value::as_str)
                .ok_or_else(|| AppError::Other("Encrypted note iv missing.".into()))?
                .to_string(),
            enc: payload
                .get("cipher")
                .and_then(Value::as_str)
                .ok_or_else(|| AppError::Other("Encrypted note cipher missing.".into()))?
                .to_string(),
        };
        let value = aead_decrypt_json(&key, &envelope, NOTE_AAD)
            .map_err(|_| AppError::Other("Failed to decrypt note content.".into()))?;
        let bytes = serde_json::to_vec(&value)?;
        return Ok(Some(bytes));
    }

    // v6+ raw-byte envelope: encrypted payload is raw UTF-8 bytes.
    if ae >= NOTE_RAW_VERSION {
        let kid = payload
            .get("kid")
            .and_then(Value::as_str)
            .unwrap_or("")
            .to_string();
        let key = match key_for_id(state.inner(), &kid)? {
            Some(key) => key,
            None => return Ok(None),
        };
        let iv_str = payload
            .get("iv")
            .and_then(Value::as_str)
            .ok_or_else(|| AppError::Other("Encrypted note iv missing.".into()))?;
        let cipher_str = payload
            .get("cipher")
            .and_then(Value::as_str)
            .ok_or_else(|| AppError::Other("Encrypted note cipher missing.".into()))?;
        let bytes = aead_decrypt_bytes(&key, iv_str, cipher_str, NOTE_AAD)
            .map_err(|_| AppError::Other("Failed to decrypt note content.".into()))?;
        return Ok(Some(bytes));
    }

    // Unknown version: pass through for forward-compat.
    Ok(Some(serde_json::to_vec(&*payload)?))
}

#[derive(Serialize, specta::Type)]
#[serde(rename_all = "camelCase")]
pub(crate) struct SyncDecryptedPayload {
    pub(crate) meta: SyncMeta,
    pub(crate) update: String,
}

#[derive(Serialize, Deserialize, specta::Type)]
#[serde(rename_all = "camelCase")]
pub(crate) struct SyncMeta {
    pub(crate) device: String,
    pub(crate) ts: i64,
    #[serde(default)]
    pub(crate) sequence: Option<i64>,
    pub(crate) note_id: String,
}

/// Serialize a v5 sync envelope (`{v, meta, iv, enc}`) with `v` first.
///
/// serde_json's `Value` map is a BTreeMap (no `preserve_order`), so a `json!`
/// object emits keys alphabetically (`{"enc":...`). That hides the envelope
/// from the JS-parity byte-prefix detector (`isEncryptedEnvelopeBytes` /
/// `is_encrypted_asset_envelope`) and makes `download_missing` write
/// ciphertext to the asset's plaintext destination. Struct field order is
/// stable, so every v5 producer must serialize through here.
#[derive(Serialize)]
struct V5Envelope<'a, M> {
    v: u8,
    meta: &'a M,
    iv: &'a str,
    enc: &'a str,
}

/// Serialize a sync envelope with an explicit version, `v` first. Callers that
/// seal with a shared collaboration key pass `SHARED_PAYLOAD_VERSION` (6).
pub(crate) fn serialize_sync_envelope<M: Serialize>(
    version: u8,
    meta: &M,
    iv: &str,
    enc: &str,
) -> Result<String, AppError> {
    Ok(serde_json::to_string(&V5Envelope {
        v: version,
        meta,
        iv,
        enc,
    })?)
}

pub(crate) fn serialize_v5_envelope<M: Serialize>(
    meta: &M,
    iv: &str,
    enc: &str,
) -> Result<String, AppError> {
    serialize_sync_envelope(SYNC_PAYLOAD_VERSION, meta, iv, enc)
}

/// Encrypt sync payload (commit/snapshot/genesis) with items key (XChaCha20-Poly1305). AAD binds identity, blocks swapping.
/// Update is base64 raw bytes, never JSON number arrays. Meta inside envelope.
#[tauri::command]
#[specta::specta]
pub(crate) async fn sync_encrypt_payload(
    _app: AppHandle,
    state: State<'_, AppState>,
    meta: String,
    data: String,
    aad: String,
) -> Result<String, AppError> {
    let key = current_app_key(state.inner())?
        .ok_or_else(|| AppError::Other("Encryption is enabled but locked.".into()))?;
    tokio::task::spawn_blocking(move || {
        let _t = crate::shared::speed_log::scope("security.sync_encrypt_payload");
        let bytes = BASE64.decode(data)?;
        let (iv, enc) = aead_encrypt_bytes(&key, &bytes, &aad)?;
        let meta: SyncMeta = serde_json::from_str(&meta)?;
        serialize_v5_envelope(&meta, &iv, &enc)
    })
    .await
    .map_err(|e| AppError::Other(e.to_string()))?
}

/// Decrypt sync payload: DECRYPT_FAILED on auth failure (wrong passphrase, tampered AAD), KEY_LOCKED if absent.
/// Update returns base64 raw bytes; v4 JSON number arrays decoded for compat.
#[tauri::command]
#[specta::specta]
pub(crate) async fn sync_decrypt_payload(
    _app: AppHandle,
    state: State<'_, AppState>,
    enc: String,
    aad: String,
) -> Result<SyncDecryptedPayload, AppError> {
    let key = match current_app_key(state.inner())? {
        Some(key) => key,
        None => return Err(AppError::Other("KEY_LOCKED".into())),
    };
    tokio::task::spawn_blocking(move || {
        let _t = crate::shared::speed_log::scope("security.sync_decrypt_payload");
        let envelope: Value = serde_json::from_str(&enc)?;
        let v = envelope.get("v").and_then(Value::as_u64).unwrap_or(0) as u8;
        let iv = envelope
            .get("iv")
            .and_then(Value::as_str)
            .unwrap_or_default()
            .to_string();
        let enc_str = envelope
            .get("enc")
            .and_then(Value::as_str)
            .unwrap_or_default()
            .to_string();

        if v == SYNC_PAYLOAD_VERSION {
            let bytes = aead_decrypt_bytes(&key, &iv, &enc_str, &aad)
                .map_err(|_| AppError::Other("DECRYPT_FAILED".into()))?;
            let meta: SyncMeta =
                serde_json::from_value(envelope.get("meta").cloned().unwrap_or(Value::Null))
                    .map_err(|_| AppError::Other("DECRYPT_FAILED".into()))?;
            Ok(SyncDecryptedPayload {
                meta,
                update: BASE64.encode(bytes),
            })
        } else if v == PROTOCOL_VERSION {
            let legacy = SyncEnvelope {
                v,
                iv,
                enc: enc_str,
            };
            let value = aead_decrypt_json(&key, &legacy, &aad)
                .map_err(|_| AppError::Other("DECRYPT_FAILED".into()))?;
            let meta: SyncMeta = serde_json::from_value(value.clone())
                .map_err(|_| AppError::Other("DECRYPT_FAILED".into()))?;
            let update_arr = value
                .get("update")
                .and_then(Value::as_array)
                .cloned()
                .unwrap_or_default();
            let bytes: Vec<u8> = update_arr
                .iter()
                .filter_map(|n| n.as_u64().map(|u| u as u8))
                .collect();
            Ok(SyncDecryptedPayload {
                meta,
                update: BASE64.encode(bytes),
            })
        } else {
            Err(AppError::Other(format!(
                "Unsupported envelope version: {}",
                v
            )))
        }
    })
    .await
    .map_err(|e| AppError::Other(e.to_string()))?
}

/// Batch-encrypt sync payloads in parallel. All items must succeed; any
/// failure errors the whole batch.
#[tauri::command]
#[specta::specta]
pub(crate) async fn sync_encrypt_batch(
    _app: AppHandle,
    state: State<'_, AppState>,
    metas: Vec<String>,
    data_b64s: Vec<String>,
    aads: Vec<String>,
) -> Result<Vec<String>, AppError> {
    let key = current_app_key(state.inner())?
        .ok_or_else(|| AppError::Other("Encryption is enabled but locked.".into()))?;

    tokio::task::spawn_blocking(move || {
        let _t = crate::shared::speed_log::scope("security.sync_encrypt_batch");

        let results: Result<Vec<String>, AppError> = metas
            .par_iter()
            .zip(data_b64s.par_iter())
            .zip(aads.par_iter())
            .map(|((meta, data), aad)| {
                let bytes = BASE64.decode(data)?;
                let (iv, enc) = aead_encrypt_bytes(&key, &bytes, aad)?;
                let meta: SyncMeta = serde_json::from_str(meta)?;
                serialize_v5_envelope(&meta, &iv, &enc)
            })
            .collect();

        results
    })
    .await
    .map_err(|e| AppError::Other(e.to_string()))?
}

#[tauri::command]
#[specta::specta]
pub(crate) fn sync_key_ready(state: State<AppState>) -> bool {
    state
        .crypto
        .session
        .read()
        .map(|s| s.active && s.app_data_key.is_some())
        .unwrap_or(false)
}

/// Register the collaboration key the durable sync path should seal a note
/// under: the per-note shared key for a note, or the workspace key for the
/// `meta` doc. The server and Rust never see plaintext; only this device's
/// session holds the raw key, so it is in-memory and dropped on lock.
///
/// `previous_keys` carries older generations recovered from a rotated note's
/// envelope keyring (a fresh device after a collaborator was removed). The
/// existing current key for the note is archived automatically, so a rotation
/// that registers a genuinely new key keeps the old one decryptable.
#[tauri::command]
#[specta::specta]
pub(crate) fn sync_register_shared_key(
    app: AppHandle,
    state: State<AppState>,
    note_id: String,
    key_hex: String,
    previous_keys: Option<Vec<String>>,
) -> Result<(), AppError> {
    let mut pool = None;
    register_shared_key_entry(
        &app,
        &state,
        &mut pool,
        &note_id,
        &key_hex,
        previous_keys.as_deref(),
    )?;
    // Nudge the running scheduler: assets of this note that were skipped while
    // the key was unregistered can now be decrypted.
    crate::sync::scheduler::kick_if_running();
    Ok(())
}

/// One entry of [`sync_register_shared_keys`].
#[derive(Serialize, Deserialize, specta::Type)]
#[serde(rename_all = "camelCase")]
pub(crate) struct SharedKeyEntry {
    pub(crate) note_id: String,
    pub(crate) key_hex: String,
}

/// Batched transport for the JS workspace sweep: registers every entry with
/// the exact per-note logic of [`sync_register_shared_key`] and answers with
/// one result per entry — never all-or-nothing, one bad key must not fail its
/// neighbours. Retry and dedupe stay JS-side. The pool opens once for the
/// whole batch and the scheduler is kicked once at the end.
#[tauri::command]
#[specta::specta]
pub(crate) fn sync_register_shared_keys(
    app: AppHandle,
    state: State<AppState>,
    entries: Vec<SharedKeyEntry>,
) -> Vec<Result<(), AppError>> {
    let mut pool: Option<crate::db::DbPool> = None;
    let results = entries
        .iter()
        .map(|entry| {
            register_shared_key_entry(
                &app,
                &state,
                &mut pool,
                &entry.note_id,
                &entry.key_hex,
                None,
            )
        })
        .collect();
    crate::sync::scheduler::kick_if_running();
    results
}

/// Shared per-note body: validate the id and hex, merge the key into the
/// note's ring, then release the note's held checkpoint. `pool` is filled on
/// first use so a batch pays for the lookup once; the scheduler kick stays
/// with the caller (once per command).
fn register_shared_key_entry(
    app: &AppHandle,
    state: &State<AppState>,
    pool: &mut Option<crate::db::DbPool>,
    note_id: &str,
    key_hex: &str,
    previous_keys: Option<&[String]>,
) -> Result<(), AppError> {
    if note_id.is_empty() {
        return Err(AppError::Other("note id required".into()));
    }
    let key = decode_shared_key(key_hex)?;
    let previous = decode_shared_keys(previous_keys)?;
    let mut session = state.crypto.session.write().map_err(AppError::from)?;
    // The real key is now known: drop the "expected shared, no key" mark so the
    // note seals v6 instead of being deferred.
    session.expected_shared_notes.remove(note_id);
    let merged = merge_shared_note_keys(
        session.shared_note_keys.get(note_id).map(|k| k.as_slice()),
        key,
        &previous,
    );
    session
        .shared_note_keys
        .insert(note_id.to_string(), merged.clone());
    drop(session);
    // A ring change — or a first landing after a hold breach — releases the
    // note's held checkpoint so rows that were skipped while no key could
    // decrypt them are re-pulled. Must run before the kick.
    if pool.is_none() {
        *pool = Some(crate::shared::data_pool(app, state)?);
    }
    crate::sync::cloud::reset_checkpoint_on_ring_change(
        pool.as_ref().expect("pool opened above"),
        note_id,
        &merged,
    )?;
    Ok(())
}

/// Decode one 32-byte hex shared key.
fn decode_shared_key(key_hex: &str) -> Result<[u8; 32], AppError> {
    let bytes = hex::decode(key_hex.trim())
        .map_err(|_| AppError::Crypto("shared key must be hex".into()))?;
    if bytes.len() != 32 {
        return Err(AppError::Crypto("shared key must be 32 bytes".into()));
    }
    let mut key = [0u8; 32];
    key.copy_from_slice(&bytes);
    Ok(key)
}

/// Decode an optional list of previous 32-byte hex shared keys.
fn decode_shared_keys(keys: Option<&[String]>) -> Result<Vec<[u8; 32]>, AppError> {
    let mut out = Vec::new();
    for key_hex in keys.unwrap_or(&[]) {
        let key = decode_shared_key(key_hex)?;
        if !out.contains(&key) {
            out.push(key);
        }
    }
    Ok(out)
}

/// Mark (or unmark) a note as expected to be shared with cross-account
/// collaborators. The durable cloud path defers sealing a marked note with the
/// account items key until [`sync_register_shared_key`] lands, so a push that
/// races key resolution can never strand peers on an items-key envelope.
/// `expected = false` restores the exact v5 items-key behaviour for a note
/// confirmed personal.
#[tauri::command]
#[specta::specta]
pub(crate) fn sync_expect_shared_note(
    app: AppHandle,
    state: State<AppState>,
    note_id: String,
    expected: bool,
) -> Result<(), AppError> {
    if note_id.is_empty() {
        return Err(AppError::Other("note id required".into()));
    }
    // Persist before the session: the mark must outlive `encryption_lock`, or a
    // push right after unlock re-seals the note with the account items key and no
    // peer can open it.
    let pool = crate::shared::data_pool(&app, state.inner())?;
    crate::db::note_share_expect(&pool, &note_id, expected)?;
    let mut session = state.crypto.session.write().map_err(AppError::from)?;
    if expected {
        session.expected_shared_notes.insert(note_id);
    } else {
        session.expected_shared_notes.remove(&note_id);
    }
    drop(session);
    if expected {
        // A mark does not change ciphertext; no kick needed. Unmarking does:
        // rows deferred under the mark become eligible for the next push.
        return Ok(());
    }
    crate::sync::scheduler::kick_if_running();
    Ok(())
}

/// Durable "expected shared" marks this device still defers because no
/// collaboration key has been registered. The shared-notes reconcile compares
/// them with the server's collaborator lists so abandoned shares stop
/// deferring (and logging "deferring shared note…") forever.
#[tauri::command]
#[specta::specta]
pub(crate) fn sync_expected_shared_notes(
    app: AppHandle,
    state: State<AppState>,
) -> Result<Vec<String>, AppError> {
    let pool = crate::shared::data_pool(&app, state.inner())?;
    let mut ids: Vec<String> = crate::db::expected_shared_notes(&pool)?
        .into_iter()
        .collect();
    ids.sort();
    Ok(ids)
}

/// Forget every registered collaboration key (account/workspace switch, lock).
#[tauri::command]
#[specta::specta]
pub(crate) fn sync_clear_shared_keys(state: State<AppState>) -> Result<(), AppError> {
    let mut session = state.crypto.session.write().map_err(AppError::from)?;
    session.shared_note_keys.clear();
    // Drop the expected-shared marks too: they belong to the same session and a
    // stale mark joined to a cleared key set would defer a note forever.
    session.expected_shared_notes.clear();
    // The foreign-note map belongs to the same session: a stale entry would keep
    // a now-personal note out of the active-workspace push forever.
    session.foreign_shared_notes.clear();
    Ok(())
}

/// Record that a note belongs to a workspace the caller is *not* a member of
/// (a shared-with-me invitation), so the active-workspace push skips it instead
/// of copying it into the caller's own workspace. The note syncs through the
/// note-scoped `sync_cloud_note` command under `workspace_id`. Pass an empty
/// `workspace_id` to forget the note (it becomes a normal local note again).
#[tauri::command]
#[specta::specta]
pub(crate) fn sync_register_shared_note_location(
    app: AppHandle,
    state: State<AppState>,
    note_id: String,
    workspace_id: String,
) -> Result<(), AppError> {
    if note_id.is_empty() {
        return Err(AppError::Other("note id required".into()));
    }
    // Persist before touching the session. The session map is a cache that
    // `encryption_lock` wipes; `note_owners` is the durable record the push skip
    // set reads, so it must not depend on a lock/unlock window. A failed write
    // surfaces to JS as a rejection rather than silently losing the mark.
    let pool = crate::shared::data_pool(&app, state.inner())?;
    crate::db::note_owner_set(&pool, &note_id, &workspace_id)?;
    let forgetting = workspace_id.trim().is_empty();
    let mut session = state.crypto.session.write().map_err(AppError::from)?;
    if forgetting {
        session.foreign_shared_notes.remove(&note_id);
    } else {
        session.foreign_shared_notes.insert(note_id, workspace_id);
    }
    drop(session);
    // Forgetting the note makes it eligible for the active push again, so nudge
    // the scheduler. Marking a foreign note only suppresses a push, which needs
    // no kick.
    if forgetting {
        crate::sync::scheduler::kick_if_running();
    }
    Ok(())
}

/// Rotate the items key: archive the current key, generate a fresh one,
/// persist. Old notes stay decryptable via the in-memory ring loaded from
/// `previous_keys`. Requires an unlocked app (KEK cached).
#[tauri::command]
#[specta::specta]
pub(crate) fn encryption_rotate_key(
    app: AppHandle,
    state: State<AppState>,
) -> Result<(), AppError> {
    rotate_items_key(&app, state.inner())?;
    Ok(())
}

/// Generate a recovery code (64 hex chars, shown exactly once) that unlocks
/// the app without the passphrase. Requires an unlocked app.
#[tauri::command]
#[specta::specta]
pub(crate) fn encryption_generate_recovery_code(
    app: AppHandle,
    state: State<AppState>,
) -> Result<RecoveryCodeResult, AppError> {
    let manifest_path = app_encryption_manifest_path(&app, state.inner())?;
    let mut manifest = load_encryption_manifest(&manifest_path)?
        .ok_or_else(|| AppError::Other("Encryption is not enabled.".into()))?;

    let data_key =
        current_app_key(state.inner())?.ok_or_else(|| AppError::Other("App is locked.".into()))?;

    let code = generate_recovery_code(&mut manifest, &data_key)?;
    write_encryption_manifest(&manifest_path, &manifest)?;
    Ok(RecoveryCodeResult { code })
}

/// Drop the stored recovery wrap, so the code minted for this vault (and any
/// earlier one) can no longer unlock it. The vault key still works; a fresh
/// code can be generated afterwards. Requires an unlocked app.
#[tauri::command]
#[specta::specta]
pub(crate) fn encryption_revoke_recovery_code(
    app: AppHandle,
    state: State<AppState>,
) -> Result<bool, AppError> {
    let manifest_path = app_encryption_manifest_path(&app, state.inner())?;
    let mut manifest = load_encryption_manifest(&manifest_path)?
        .ok_or_else(|| AppError::Other("Encryption is not enabled.".into()))?;
    current_app_key(state.inner())?.ok_or_else(|| AppError::Other("App is locked.".into()))?;

    let revoked = revoke_recovery_code(&mut manifest);
    if revoked {
        write_encryption_manifest(&manifest_path, &manifest)?;
    }
    Ok(revoked)
}

/// Recover the app encryption key with a previously-generated recovery code;
/// on success the app is unlocked as with the passphrase.
#[tauri::command]
#[specta::specta]
pub(crate) fn encryption_recover_with_code(
    app: AppHandle,
    state: State<AppState>,
    code: String,
) -> Result<EncryptionSubmitResult, AppError> {
    assert_not_locked(state.inner())?;
    let manifest_path = app_encryption_manifest_path(&app, state.inner())?;
    let manifest = load_encryption_manifest(&manifest_path)?
        .ok_or_else(|| AppError::Other("Encryption is not enabled.".into()))?;

    let data_key = recover_key_from_code(&manifest, &code)?;

    // Name the current key, or a write is stamped with an empty `kid`, and
    // refuse a store a partial migration left under another key (C-04).
    let workspaces = workspace_root(&app, state.inner())?;
    verify_db_key_markers(&workspaces, &manifest.current_key_id)?;
    // Fill the previous-key ring from the copies wrapped under the active
    // items key: the KEK ring needs the passphrase, so a note sealed with a
    // rotated key stayed unreadable after a recovery unlock.
    // The code may yield a retired key if it was minted before a rotation;
    // resolve the active key through the manifest's rotation links.
    let active_key =
        crate::shared::populate_key_ring_from_active(state.inner(), &manifest, &data_key)?;

    {
        let mut s = state.crypto.session.write()?;
        s.app_data_key = Some(active_key);
        s.current_items_key_id = manifest.current_key_id.clone();
        s.active = true;
    }
    {
        let mut f = state.security.failure_count.lock()?;
        *f = 0;
        *state.security.lockout_until.lock()? = None;
    }
    Ok(EncryptionSubmitResult {
        ok: true,
        error: None,
        state: encryption_get_state(app, state)?,
    })
}

/// Keep the local manifest and shared `keyParams.json` consistent so every
/// device derives the same items key. `passphrase` adopts a remote items key on
/// a joining device; it is never written out.
#[tauri::command]
#[specta::specta]
pub(crate) async fn encryption_reconcile_key_params(
    app: AppHandle,
    state: State<'_, AppState>,
    passphrase: Option<String>,
) -> Result<(), AppError> {
    if !state.crypto.session.read()?.active {
        return Ok(());
    }
    // Scoped-storage paths (iOS) are not real filesystem paths; raw file
    // access here would publish to a junk location every cycle. The JS side
    // handles scoped folders through dedicated commands instead.
    if let Some(path) =
        sync_key_params_path(&app, state.inner())?.and_then(|p| p.to_str().map(|s| s.to_string()))
    {
        if path.starts_with("scoped:") {
            return Ok(());
        }
    }
    let params = read_key_params(&app, state.inner())?;
    // Adoption may re-encrypt every local payload, so run it off the main
    // thread like the other heavy crypto commands in this module.
    let task_app = app.clone();
    tokio::task::spawn_blocking(move || {
        let state = task_app.state::<AppState>();
        match params {
            Some(params) => {
                let already_adopted = app_encryption_manifest_path(&task_app, state.inner())
                    .ok()
                    .and_then(|p| load_encryption_manifest(&p).ok().flatten())
                    .is_some_and(|m| {
                        m.wrapped_key.nonce == params.wrapped_items_key.nonce
                            && m.wrapped_key.cipher == params.wrapped_items_key.cipher
                    });
                if !already_adopted {
                    if let Some(pw) = passphrase {
                        adopt_key_params(&task_app, state.inner(), &params, &pw)?;
                    }
                    // No passphrase yet: a later sync (which supplies it from
                    // secure storage) will retry.
                }
            }
            None => {
                publish_key_params(&task_app, state.inner())?;
            }
        }
        Ok::<(), AppError>(())
    })
    .await
    .map_err(|e| AppError::Other(e.to_string()))??;
    Ok(())
}

/// Join vault by adopting shared key params. Works with inactive session (fresh device).
/// Wrong passphrase returns WrongPassword, touches no vault state.
#[tauri::command]
#[specta::specta]
pub(crate) async fn encryption_adopt_key_params(
    app: AppHandle,
    state: State<'_, AppState>,
    passphrase: String,
    key_params: Option<String>,
) -> Result<EncryptionSubmitResult, AppError> {
    assert_not_locked(state.inner())?;
    let params = match key_params {
        Some(raw) => {
            let json = if raw.trim_start().starts_with('{') {
                raw
            } else {
                String::from_utf8(BASE64.decode(raw.trim())?)
                    .map_err(|err| AppError::Other(err.to_string()))?
            };
            serde_json::from_str(&json)?
        }
        None => read_key_params(&app, state.inner())?.ok_or_else(|| {
            AppError::Other("No shared key params found in the sync source.".into())
        })?,
    };
    // Adoption re-encrypts every local payload (potentially hundreds of MB of
    // assets and rows), so keep it off the main thread.
    let task_app = app.clone();
    tokio::task::spawn_blocking(move || {
        let state = task_app.state::<AppState>();
        adopt_key_params(&task_app, state.inner(), &params, &passphrase)?;
        {
            let mut s = state.crypto.session.write()?;
            s.active = true;
        }
        {
            let mut f = state.security.failure_count.lock()?;
            *f = 0;
            *state.security.lockout_until.lock()? = None;
        }
        Ok::<(), AppError>(())
    })
    .await
    .map_err(|e| AppError::Other(e.to_string()))??;
    Ok(EncryptionSubmitResult {
        ok: true,
        error: None,
        state: encryption_get_state(app, state)?,
    })
}

/// True when the configured sync source holds key params differing from the
/// local manifest (or no local manifest exists).
#[tauri::command]
#[specta::specta]
pub(crate) fn encryption_has_remote_key_params(
    app: AppHandle,
    state: State<AppState>,
) -> Result<bool, AppError> {
    let Some(params) = read_key_params(&app, state.inner())? else {
        return Ok(false);
    };
    let local_manifest = app_encryption_manifest_path(&app, state.inner())
        .ok()
        .and_then(|p| load_encryption_manifest(&p).ok().flatten());
    Ok(remote_params_differ(&params, local_manifest.as_ref()))
}

/// Export this device's key params as JSON so a joining device that cannot
/// read the sync folder directly (iOS scoped storage) can compare or publish
/// them. None when this device has no local vault yet.
#[tauri::command]
#[specta::specta]
pub(crate) fn encryption_local_key_params_json(
    app: AppHandle,
    state: State<AppState>,
) -> Result<Option<String>, AppError> {
    let manifest = app_encryption_manifest_path(&app, state.inner())
        .ok()
        .and_then(|p| load_encryption_manifest(&p).ok().flatten());
    let Some(manifest) = manifest else {
        return Ok(None);
    };
    Ok(Some(serde_json::to_string(&key_params_from_manifest(
        &manifest,
    )?)?))
}

/// True when the given key-params JSON (read by the caller, e.g. through
/// scoped storage) belongs to a different vault than the local manifest.
#[tauri::command]
#[specta::specta]
pub(crate) fn encryption_remote_params_differ(
    app: AppHandle,
    state: State<AppState>,
    params_json: String,
) -> Result<bool, AppError> {
    let params: KeyParams = serde_json::from_str(&params_json)?;
    let local_manifest = app_encryption_manifest_path(&app, state.inner())
        .ok()
        .and_then(|p| load_encryption_manifest(&p).ok().flatten());
    Ok(remote_params_differ(&params, local_manifest.as_ref()))
}

#[derive(Serialize, specta::Type)]
#[serde(rename_all = "camelCase")]
pub(crate) struct SafeStorageBackendInfo {
    pub(crate) available: bool,
    pub(crate) backend: MasterKeyBackendKind,
    pub(crate) device_password_required: bool,
}

#[tauri::command]
#[specta::specta]
pub(crate) fn safe_storage_get_backend_info(
    _state: State<AppState>,
) -> Result<SafeStorageBackendInfo, AppError> {
    let backend = master_key_backend();
    Ok(SafeStorageBackendInfo {
        available: master_key_available(),
        backend,
        device_password_required: crate::shared::device_password_required(),
    })
}

#[tauri::command]
#[specta::specta]
pub(crate) fn safe_storage_is_available(_state: State<AppState>) -> Result<bool, AppError> {
    // Honest probe: key producible now, not compile flag or fallback masking failure.
    Ok(master_key_available())
}

#[tauri::command]
#[specta::specta]
pub(crate) fn safe_storage_set_device_password(
    state: State<AppState>,
    password: String,
) -> Result<(), AppError> {
    assert_not_locked(state.inner())?;
    set_device_password(&password).inspect_err(|_| {
        let _ = passwd_record_failure(state.clone());
    })
}

#[tauri::command]
#[specta::specta]
pub(crate) fn safe_storage_encrypt(plain_text: String) -> Result<String, AppError> {
    safe_storage_encrypt_bytes(plain_text.as_bytes())
}

#[tauri::command]
#[specta::specta]
pub(crate) fn safe_storage_decrypt(encrypted_base64: String) -> Result<String, AppError> {
    let decrypted = safe_storage_decrypt_bytes(&encrypted_base64)?;
    String::from_utf8(decrypted).map_err(|e| AppError::Other(e.to_string()))
}

#[tauri::command]
#[specta::specta]
pub(crate) fn safe_storage_store_blob(
    state: State<AppState>,
    key: String,
    blob: String,
) -> Result<(), AppError> {
    allowed_blob_key(&key)?;
    let s = state.inner();
    s.cache
        .secure_blobs
        .store_blob(s, &key, blob.as_bytes().to_vec())
}

#[tauri::command]
#[specta::specta]
pub(crate) fn safe_storage_fetch_blob(
    state: State<AppState>,
    key: String,
) -> Result<Option<String>, AppError> {
    allowed_blob_key(&key)?;
    let s = state.inner();
    s.cache
        .secure_blobs
        .fetch_blob(s, &key)?
        .map(|bytes| String::from_utf8(bytes).map_err(|e| AppError::Other(e.to_string())))
        .transpose()
}

#[tauri::command]
#[specta::specta]
pub(crate) fn safe_storage_clear_blob(state: State<AppState>, key: String) -> Result<(), AppError> {
    allowed_blob_key(&key)?;
    let s = state.inner();
    s.cache.secure_blobs.clear_blob(s, &key)
}

#[tauri::command]
#[specta::specta]
pub(crate) fn asset_crypto_set_passphrase(
    state: State<AppState>,
    passphrase: String,
) -> Result<(), AppError> {
    state.security.set_transient_passphrase(passphrase);
    state.crypto.clear_asset_key_cache();
    Ok(())
}

#[tauri::command]
#[specta::specta]
pub(crate) fn asset_crypto_clear_passphrase(state: State<AppState>) -> Result<(), AppError> {
    state.security.clear_transient_passphrase();
    state.crypto.clear_asset_key_cache();
    Ok(())
}

#[tauri::command]
#[specta::specta]
pub(crate) async fn passwd_hash(password: String) -> Result<String, AppError> {
    let result = tokio::task::spawn_blocking(move || {
        hash(password, DEFAULT_COST).map_err(|e| AppError::Other(e.to_string()))
    })
    .await
    .map_err(to_error)??;
    Ok(result)
}

#[tauri::command]
#[specta::specta]
pub(crate) async fn passwd_compare(password: String, hash: String) -> Result<bool, AppError> {
    if hash.is_empty() {
        return Ok(false);
    }
    let result = tokio::task::spawn_blocking(move || {
        verify(password, &hash).map_err(|e| AppError::Other(e.to_string()))
    })
    .await
    .map_err(to_error)??;
    Ok(result)
}

#[tauri::command]
#[specta::specta]
pub(crate) fn passwd_record_failure(state: State<AppState>) -> Result<FailureResult, AppError> {
    let mut failures = state.security.failure_count.lock()?;
    *failures += 1;
    let mut lockout_guard = state.security.lockout_until.lock()?;
    let now = SystemTime::now();

    if *failures >= LOCKOUT_THRESHOLD {
        // Set or extend the lockout; never start a new lockout in the past.
        let base = lockout_guard.unwrap_or(now);
        let new_until =
            (if base > now { base } else { now }) + Duration::from_secs(LOCKOUT_BASE_SECS);
        let capped = now + Duration::from_secs(LOCKOUT_MAX_SECS);
        *lockout_guard = Some(new_until.min(capped));
    }

    let remaining = lockout_guard
        .map(|until| until.duration_since(now).map(|d| d.as_secs()).unwrap_or(0))
        .unwrap_or(0);
    Ok(FailureResult {
        fail_count: *failures,
        warn: *failures >= WARN_THRESHOLD,
        locked: remaining > 0,
        lockout_seconds: remaining as f64,
    })
}

#[tauri::command]
#[specta::specta]
pub(crate) fn passwd_reset_failures(state: State<AppState>) -> Result<(), AppError> {
    *state.security.failure_count.lock()? = 0;
    *state.security.lockout_until.lock()? = None;
    Ok(())
}

/// Returns `Err` with a lockout message when unlock attempts are rate-limited,
/// clearing an expired lockout so a fresh attempt can proceed.
fn assert_not_locked(state: &AppState) -> Result<(), AppError> {
    let mut lockout_guard = state.security.lockout_until.lock()?;
    match *lockout_guard {
        Some(until) if until > SystemTime::now() => {
            let secs = until
                .duration_since(SystemTime::now())
                .map(|d| d.as_secs())
                .unwrap_or(0);
            Err(AppError::Other(format!(
                "Too many incorrect attempts. Try again in {} second(s).",
                secs
            )))
        }
        Some(_) => {
            // Expired: clear and allow attempt.
            *lockout_guard = None;
            Ok(())
        }
        None => Ok(()),
    }
}

#[tauri::command]
#[specta::specta]
#[allow(deprecated)]
pub(crate) fn is_encrypted_asset(path: String) -> Result<bool, AppError> {
    let raw = fs::read(path)?;
    Ok(is_encrypted_asset_buffer(&raw))
}

#[tauri::command]
#[specta::specta]
#[allow(deprecated)]
pub(crate) async fn encryption_decrypt_asset_stream(
    app: AppHandle,
    state: State<'_, AppState>,
    path: String,
) -> Result<String, AppError> {
    let _t = crate::shared::speed_log::scope("security.encryption_decrypt_asset_stream");
    let path_buf = PathBuf::from(path.clone());
    let state_inner = state.inner();

    // SC-2-03: an unscoped read of any magic-prefixed file is an unscoped
    // read+write primitive; confine it to the app's own asset store.
    assert_asset_store_path(&app, state_inner, &path_buf, "asset decrypt")?;

    if let Some(cached) = get_cached_decrypted_asset(state_inner, &path) {
        let metadata = fs::metadata(&path_buf)?;
        let cache_path = crate::shared::decrypted_cache_path(
            &state_inner.files.asset_cache_dir(),
            &path_buf,
            &metadata,
        )?;
        crate::shared::write_private_bytes(&cache_path, &cached)?;
        return Ok(cache_path.to_string_lossy().to_string());
    }

    let raw = fs::read(&path_buf)?;
    let key = current_app_key(state_inner)?.ok_or(AppError::EncryptionLocked)?;

    if is_encrypted_asset_buffer(&raw) {
        let metadata = fs::metadata(&path_buf)?;
        let output_path = crate::shared::decrypted_cache_path(
            &state_inner.files.asset_cache_dir(),
            &path_buf,
            &metadata,
        )?;
        let magic = &raw[..4];
        if magic == ASSET_MAGIC || magic == ASSET_MAGIC_LEGACY_V2 {
            decrypt_asset_streaming(&path_buf, &output_path, &key)?;
        } else {
            let plain = decrypt_asset(&app, state_inner, &path_buf, &raw)?;
            crate::shared::write_private_bytes(&output_path, &plain)?;
            cache_decrypted_asset(state_inner, &path, &plain);
        }
        Ok(output_path.to_string_lossy().to_string())
    } else {
        Ok(path)
    }
}

#[tauri::command]
#[specta::specta]
pub(crate) async fn encryption_encrypt_asset_stream(
    app: AppHandle,
    state: State<'_, AppState>,
    path: String,
) -> Result<(), AppError> {
    let _t = crate::shared::speed_log::scope("security.encryption_encrypt_asset_stream");
    let path_buf = PathBuf::from(path.clone());
    let state_inner = state.inner();

    // SC-2-03: in-place encryption overwrites the input with ciphertext under
    // the app key — on an arbitrary path that is unrecoverable file
    // destruction. Confine it to the app's own asset store.
    assert_asset_store_path(&app, state_inner, &path_buf, "asset encrypt")?;

    let key = current_app_key(state_inner)?.ok_or(AppError::EncryptionLocked)?;
    let temp_path = path_buf.with_extension("enc.tmp");
    encrypt_asset_streaming(&path_buf, &temp_path, &key)?;
    fs::rename(&temp_path, &path_buf)?;
    Ok(())
}

#[tauri::command]
#[specta::specta]
pub(crate) fn encryption_cache_decrypted_note(
    state: State<AppState>,
    note_id: String,
    content: Vec<u8>,
) -> Result<(), AppError> {
    crate::shared::cache_decrypted_note(state.inner(), &note_id, &content);
    Ok(())
}

#[tauri::command]
#[specta::specta]
pub(crate) fn encryption_get_cached_decrypted_note(
    state: State<AppState>,
    note_id: String,
) -> Option<Vec<u8>> {
    crate::shared::get_cached_decrypted_note(state.inner(), &note_id)
}

#[tauri::command]
#[specta::specta]
pub(crate) fn encryption_clear_decrypted_caches(state: State<AppState>) -> Result<(), AppError> {
    crate::shared::clear_decrypted_caches(state.inner());
    Ok(())
}

#[tauri::command]
#[specta::specta]
pub(crate) fn decrypt_legacy_cryptojs_note(
    ciphertext_b64: String,
    password: String,
) -> Result<String, AppError> {
    crate::shared::decrypt_legacy_cryptojs_note(&ciphertext_b64, &password)
}

#[tauri::command]
#[specta::specta]
pub(crate) async fn derive_argon2_key(
    passphrase: String,
    salt: Option<String>,
) -> Result<String, AppError> {
    let salt = match salt {
        Some(s) => hex::decode(&s)?,
        None => {
            let mut s = [0u8; 16];
            rand::thread_rng().fill_bytes(&mut s);
            s.to_vec()
        }
    };
    let passphrase_for_task = passphrase.clone();
    let result = tokio::task::spawn_blocking(move || {
        // Historical v3 notes derive under the legacy parameter set; pinned so
        // module-default bumps never break migration of existing notes.
        crate::shared::derive_kek_argon2id_legacy(&passphrase_for_task, &salt)
    })
    .await
    .map_err(to_error)??;
    Ok(hex::encode(result))
}

/// Fixed application-level salt for the vault-proof KEK. This is a domain
/// separator, not user data: decryption keys use per-vault random salts, this
/// derivation exists only so the auth verifier is bound to real key material.
const VAULT_PROOF_KEK_SALT: &[u8] = b"beaver-vault-kek:v2";

pub(crate) fn vault_proof_impl(pw: &str, ws: &str, blob: &str) -> String {
    let kek = crate::shared::derive_kek_argon2id(pw, VAULT_PROOF_KEK_SALT)
        .expect("argon2id derivation with fixed application salt and pinned params cannot fail");
    let mut hasher = blake3::Hasher::new();
    hasher.update(&kek);
    hasher.update(b"beaver-vault-proof:v2:");
    hasher.update(ws.as_bytes());
    hasher.update(b":");
    hasher.update(blob.as_bytes());
    BASE64.encode(hasher.finalize().as_bytes())
}

#[tauri::command]
#[specta::specta]
pub(crate) async fn vault_derive_proof(
    passphrase: String,
    workspace_id: String,
    key_params_blob: String,
) -> Result<String, AppError> {
    let proof = tokio::task::spawn_blocking(move || {
        vault_proof_impl(&passphrase, &workspace_id, &key_params_blob)
    })
    .await
    .map_err(to_error)?;
    Ok(proof)
}

#[tauri::command]
#[specta::specta]
pub(crate) fn vault_key_persist_mark_failed(state: State<AppState>) -> Result<u64, AppError> {
    state.inner().security.mark_vault_key_persist_failed()
}

#[tauri::command]
#[specta::specta]
pub(crate) fn vault_key_persist_failed_at(state: State<AppState>) -> Result<u64, AppError> {
    state.inner().security.vault_key_persist_failed_at()
}

#[tauri::command]
#[specta::specta]
pub(crate) fn clear_vault_key_persist_failed(state: State<AppState>) -> Result<(), AppError> {
    state.inner().security.clear_vault_key_persist_failed()
}

#[cfg(test)]
mod tests {
    use super::*;

    /// The JS asset producer path reaches `sync_encrypt_payload` (and batch),
    /// so its output must be recognized by the JS-parity byte-prefix detector.
    /// Full command exercise needs an `AppHandle`; this covers the serializer.
    #[test]
    fn v5_envelope_is_serialized_v_first() {
        let meta = SyncMeta {
            device: "device-1".into(),
            ts: 42,
            sequence: Some(0),
            note_id: "note-1".into(),
        };
        let raw = serialize_v5_envelope(&meta, "aabb", "QQ==").unwrap();
        assert!(raw.starts_with(r#"{"v":5,"meta":{"#));
        assert!(crate::sync::assets::is_encrypted_asset_envelope(
            raw.as_bytes()
        ));

        let value: Value = serde_json::from_str(&raw).unwrap();
        assert_eq!(value["v"], SYNC_PAYLOAD_VERSION);
        assert_eq!(value["meta"]["device"], "device-1");
        assert_eq!(value["meta"]["noteId"], "note-1");
        assert_eq!(value["meta"]["ts"], 42);
        assert_eq!(value["meta"]["sequence"], 0);
        assert_eq!(value["iv"], "aabb");
        assert_eq!(value["enc"], "QQ==");
    }

    /// Issue #478 follow-up: with the manifest deleted the app opened as a fresh
    /// vault over the encrypted notes still on disk. The gate needs the state to
    /// say the setup file is gone, not that nothing was ever encrypted.
    #[test]
    fn vault_setup_is_missing_only_without_a_manifest_and_with_a_stored_key() {
        assert!(vault_setup_missing_core(false, true));
        assert!(!vault_setup_missing_core(true, true));
        assert!(!vault_setup_missing_core(false, false));
        assert!(!vault_setup_missing_core(true, false));
    }

    /// A vault may be created only where no vault key is stored: a stored key
    /// with no manifest means the notes it encrypted are still on disk.
    #[test]
    fn a_vault_is_created_only_when_no_vault_key_is_stored() {
        assert!(may_create_vault(false));
        assert!(!may_create_vault(true));
    }
}
