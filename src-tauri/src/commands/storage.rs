use serde_json::{Map, Value};
use tauri::{AppHandle, Manager, State};

use crate::db::DbPool;
use crate::shared::{RawJson, *};
use crate::sync::scheduler::begin_cycle;

fn key_segments(key: &str) -> Vec<&str> {
    key.split('.')
        .filter(|segment| !segment.is_empty())
        .collect()
}

/// Fetch the data-store key and key id. Must be called while holding the
/// key-migration read barrier (`write_barrier`), so a concurrent migration
/// cannot swap the key between the fetch and the write it seals.
fn keyed_write(state: &AppState) -> Result<(Option<[u8; 32]>, String), AppError> {
    let app_key = current_app_key(state)?;
    let key_id = state
        .crypto
        .session
        .read()
        .map_err(AppError::from)?
        .current_items_key_id
        .clone();
    Ok((app_key, key_id))
}

// Nested-value helpers

fn get_nested_value<'a>(value: &'a Value, segments: &[&str]) -> Option<&'a Value> {
    let mut current = value;
    for segment in segments {
        current = current.as_object()?.get(*segment)?;
    }
    Some(current)
}

fn set_nested_value(current: &mut Value, segments: &[&str], new_value: Value) {
    if segments.is_empty() {
        *current = new_value;
        return;
    }

    if !current.is_object() {
        *current = Value::Object(Map::new());
    }

    let mut node = current;
    for segment in &segments[..segments.len() - 1] {
        let object = node.as_object_mut().expect("object expected");
        node = object
            .entry((*segment).to_string())
            .or_insert_with(|| Value::Object(Map::new()));
        if !node.is_object() {
            *node = Value::Object(Map::new());
        }
    }

    let object = node.as_object_mut().expect("object expected");
    object.insert(segments[segments.len() - 1].to_string(), new_value);
}

fn delete_nested_value(current: &mut Value, segments: &[&str]) -> bool {
    if segments.is_empty() {
        return false;
    }

    let Some(object) = current.as_object_mut() else {
        return false;
    };

    if segments.len() == 1 {
        return object.remove(segments[0]).is_some();
    }

    let segment = segments[0];
    let mut should_remove_child = false;
    let removed = if let Some(child) = object.get_mut(segment) {
        let removed = delete_nested_value(child, &segments[1..]);
        should_remove_child = matches!(child, Value::Object(map) if map.is_empty());
        removed
    } else {
        false
    };

    if should_remove_child {
        object.remove(segment);
    }

    removed
}

fn nested_store_value(entries: Map<String, Value>) -> Value {
    let mut root = Value::Object(Map::new());
    for (key, value) in entries {
        let segments = key_segments(&key);
        if segments.is_empty() {
            continue;
        }
        set_nested_value(&mut root, &segments, value);
    }
    root
}

fn flatten_store_value(root: Value) -> Map<String, Value> {
    let mut output = Map::new();
    let Value::Object(entries) = root else {
        return output;
    };

    for (key, value) in entries {
        // Collection namespaces live as individual flat rows: explode them.
        if COLLECTION_NAMESPACES.contains(&key.as_str()) {
            if let Value::Object(items) = value {
                for (id, item) in items {
                    output.insert(format!("{key}.{id}"), item);
                }
                continue;
            }
        }
        output.insert(key, value);
    }

    output
}

pub(crate) fn storage_aad(row_key: &str) -> String {
    format!("beaver-notes:data-store:{row_key}")
}

/// True when a stored value is still a sealed envelope (`ae: 4`) instead of a
/// decrypted plaintext value. A row still in this shape after a load is one the
/// loaded key cannot open, so a write has to carry its bytes through untouched
/// (C-01/IR-04).
pub(crate) fn is_enveloped_store_row(value: &Value) -> bool {
    matches!(
        value,
        Value::Object(map) if map.get("ae").and_then(Value::as_u64) == Some(4)
    )
}

pub(crate) fn encrypt_store_row_with_key(
    row_key: &str,
    value: Value,
    key: &[u8; 32],
    key_id: &str,
) -> Result<Value, AppError> {
    let _t = crate::shared::speed_log::scope("storage.encrypt_store_row_with_key");
    let envelope = encrypt_json_for_storage(
        key,
        &value,
        &storage_aad(row_key),
        if key_id.is_empty() {
            None
        } else {
            Some(key_id)
        },
    )?;
    Ok(serde_json::to_value(envelope)?)
}

/// Core store-load logic, parameterised by key material so it is callable from
/// both sync (state-bearing) and async (`spawn_blocking`) paths.
fn load_store_root_inner(
    pool: &crate::db::DbPool,
    name: &str,
    app_key: &Option<[u8; 32]>,
    key_id: &str,
) -> Result<Value, AppError> {
    // Settings are always plaintext so boot can read onboardingCompleted before unlock.
    // Only data store is sealed with the content key.
    let is_data = name == DATA_STORE;
    let db_key = if is_data { *app_key } else { None };
    let flat = crate::db::db_all(pool, db_key)?;

    if name != DATA_STORE {
        return Ok(nested_store_value(flat));
    }

    let mut needs_migration = false;
    let mut plain = Map::new();
    let mut decrypted_ok = 0usize;
    let mut decrypted_failed = 0usize;
    // Rows sealed with a key this device does not hold. Their ciphertext is
    // returned untouched and the migration below never re-seals it: sealing
    // ciphertext again replaces the only copy with bytes no key can open, and
    // the notes are gone for good (C-01/IR-04).
    let mut unreadable: std::collections::HashSet<String> = std::collections::HashSet::new();

    for (row_key, value) in flat {
        let is_enveloped = is_enveloped_store_row(&value);

        let decrypted = if let Some(ref key) = app_key {
            match decrypt_json_from_storage(key, &value, &storage_aad(&row_key)) {
                Ok(Some(dec)) => {
                    decrypted_ok += 1;
                    dec
                }
                // No envelope: plaintext, already the value.
                Ok(None) => value.clone(),
                Err(e) => {
                    decrypted_failed += 1;
                    unreadable.insert(row_key.clone());
                    crate::rs_log!(
                        "[storage] load_store_root_inner: {row_key} is sealed with a key this device does not hold: {e} — keeping its ciphertext"
                    );
                    value.clone()
                }
            }
        } else {
            value.clone()
        };

        if !is_enveloped {
            needs_migration = true;
        }

        plain.insert(row_key, decrypted);
    }

    if app_key.is_some() && name == DATA_STORE {
        crate::rs_log!(
            "[storage] load_store_root_inner: store={name} rows={} decrypted_ok={} decrypted_failed={}",
            plain.len(),
            decrypted_ok,
            decrypted_failed
        );
    }

    if needs_migration && is_data && unreadable.is_empty() {
        let mut encrypted = Map::new();
        for (row_key, value) in plain.clone() {
            if let Some(ref key) = app_key {
                encrypted.insert(
                    row_key.clone(),
                    encrypt_store_row_with_key(&row_key, value, key, key_id)?,
                );
            }
        }
        crate::db::db_replace_all(pool, encrypted, *app_key)?;
    } else if needs_migration && is_data {
        // The rewrite replaces every row, so it cannot run while one of them
        // holds a key this device does not: the row is left exactly as it is
        // and the migration retries once the right key is loaded.
        crate::rs_log!(
            "[storage] migration deferred: {} row(s) are sealed with another key",
            unreadable.len()
        );
    }

    Ok(nested_store_value(plain))
}

fn pick_pool(name: &str, app: &AppHandle, state: &AppState) -> Result<crate::db::DbPool, AppError> {
    pick_normalized_pool(allowed_store_name(name)?, app, state)
}

fn pick_normalized_pool(
    store_name: &'static str,
    app: &AppHandle,
    state: &AppState,
) -> Result<crate::db::DbPool, AppError> {
    match store_name {
        SETTINGS_STORE => Ok(settings_pool(app, state)?),
        DATA_STORE => Ok(data_pool(app, state)?),
        _ => Err(AppError::Other(format!(
            r#"[storage] blocked access to unknown store: "{store_name}""#
        ))),
    }
}

// Flat-addressable key maps 1:1 to a KV row: single segment or notes.<id>/folders.<id>.
// Flat rows skip the whole-store load.

/// Collection namespaces whose entries are stored as individual flat rows
/// (e.g. "notes.abc123"). Requests for the bare key (`storage_get("notes")`)
/// fall through to `load_store_root` to see all rows reassembled.
const COLLECTION_NAMESPACES: &[&str] = &["notes", "folders"];

// Prefixes the sync engine owns in the kv table: cloud/folder push cursors, pull
// checkpoints and the per-note merge vectors. They are read with enc_key = None, so
// anything the UI writes through storage_set lands under a different representation
// than the sync layer expects. The commands are registered for the webview, so the
// boundary is enforced here rather than trusted to callers.
const RESERVED_KEY_PREFIXES: &[&str] = &["sync:"];

fn is_reserved_key(key: &str) -> bool {
    RESERVED_KEY_PREFIXES.iter().any(|p| key.starts_with(p))
}

fn flat_db_key(segments: &[&str]) -> Option<String> {
    match segments {
        // Single non-collection key ("deletedIds", …) stored as-is; bare
        // collection keys ("notes", …) fall through to load_store_root.
        [key] if !COLLECTION_NAMESPACES.contains(key) => Some((*key).to_string()),
        // "notes.<id>", "folders.<id>" → flat rows
        ["notes", id] | ["folders", id] => Some(format!("{}.{}", segments[0], id)),
        _ => None,
    }
}

/// Decrypt one KV row with pre-extracted key material so the work runs inside
/// `spawn_blocking` without touching `AppState`. Plaintext passthrough when
/// the key is absent (mirrors `decrypt_store_row`).
pub(crate) fn decrypt_store_row_with_key(
    row_key: &str,
    value: Value,
    app_key: &Option<[u8; 32]>,
) -> Result<Value, AppError> {
    let _t = crate::shared::speed_log::scope("storage.decrypt_store_row");
    let Some(key) = app_key else {
        return Ok(value);
    };
    Ok(decrypt_json_from_storage(key, &value, &storage_aad(row_key))?.unwrap_or(value))
}

// Pure workers (state-free) for spawn_blocking: commands extract key material and pool first.
// SQLite I/O and per-row AES stay off the Tauri event loop.

/// One-time pass: whole-row-encrypt legacy notes.*/folders.* rows left with plaintext titles/metadata.
/// Idempotent, skips encrypted rows, handles mixed reads transparently.
pub(crate) fn reencrypt_legacy_store_rows(
    pool: crate::db::DbPool,
    key: [u8; 32],
    key_id: String,
) -> Result<usize, AppError> {
    let mut count = 0;
    for (row_key, value) in crate::db::db_all(&pool, Some(key))? {
        if !row_key.starts_with("notes.") && !row_key.starts_with("folders.") {
            continue;
        }
        if decrypt_json_from_storage(&key, &value, &storage_aad(&row_key))?.is_some() {
            continue;
        }
        let encrypted = encrypt_store_row_with_key(&row_key, value, &key, &key_id)?;
        crate::db::db_set(
            &pool,
            &row_key,
            &serde_json::to_string(&encrypted)?,
            Some(key),
        )?;
        count += 1;
    }
    Ok(count)
}

fn storage_get_value(
    pool: crate::db::DbPool,
    name: String,
    key: String,
    def: Value,
    app_key: Option<[u8; 32]>,
    key_id: String,
) -> Result<Value, AppError> {
    let segments = key_segments(&key);
    if segments.is_empty() {
        return Ok(def);
    }
    // Settings always plaintext: never seal/unseal with content key.
    let is_data = name == DATA_STORE;
    let db_key = if is_data { app_key } else { None };
    let decrypt_key = if is_data { app_key } else { None };

    if let Some(flat_key) = flat_db_key(&segments) {
        let raw = crate::db::db_get(&pool, &flat_key, db_key)?;
        let value = raw
            .and_then(|r| serde_json::from_str::<Value>(&r).ok())
            .map(|v| {
                if !is_data {
                    return v;
                }
                match decrypt_store_row_with_key(&flat_key, v.clone(), &decrypt_key) {
                    Ok(decrypted) => decrypted,
                    Err(e) => {
                        // The row exists and holds ciphertext this device
                        // cannot open: answer the default, and the write
                        // guard below refuses to replace it (C-01/IR-04).
                        crate::rs_log!(
                            "[storage] {flat_key} is sealed with a key this device does not hold: {e} — answering the default"
                        );
                        def.clone()
                    }
                }
            })
            .unwrap_or(def);
        return Ok(value);
    }

    let root = load_store_root_inner(&pool, &name, &app_key, &key_id)?;
    Ok(get_nested_value(&root, &segments).cloned().unwrap_or(def))
}

fn storage_set_value(
    pool: crate::db::DbPool,
    name: String,
    key: String,
    value: Value,
    app_key: Option<[u8; 32]>,
    key_id: String,
) -> Result<(), AppError> {
    let segments = key_segments(&key);
    if segments.is_empty() {
        return Ok(());
    }
    if is_reserved_key(&key) {
        return Err(AppError::Other(format!(
            "storage key '{key}' is a reserved sync namespace and cannot be written"
        )));
    }
    let is_data = name == DATA_STORE;
    let db_key = if is_data { app_key } else { None };

    if let Some(flat_key) = flat_db_key(&segments) {
        if is_data {
            // Replacing a row this device cannot open destroys the only copy of
            // ciphertext a key it does not hold can read (C-01/IR-04). Refuse
            // instead: a failed save the caller can see beats silent loss.
            if let Some(existing) = crate::db::db_get(&pool, &flat_key, db_key)? {
                if let Ok(existing_value) = serde_json::from_str::<Value>(&existing) {
                    if is_enveloped_store_row(&existing_value)
                        && decrypt_store_row_with_key(&flat_key, existing_value, &app_key).is_err()
                    {
                        return Err(AppError::Crypto(format!(
                            "storage key '{flat_key}' is sealed with a key this device does not hold and cannot be overwritten"
                        )));
                    }
                }
            }
        }
        let payload = if is_data {
            match &app_key {
                Some(k) => encrypt_store_row_with_key(&flat_key, value, k, &key_id)?,
                None => value,
            }
        } else {
            value
        };
        let serialized = serde_json::to_string(&payload)?;
        crate::db::db_set(&pool, &flat_key, &serialized, db_key)?;
        return Ok(());
    }

    let mut root = load_store_root_inner(&pool, &name, &app_key, &key_id)?;
    set_nested_value(&mut root, &segments, value);
    let mut flattened = flatten_store_value(root);
    if is_data {
        let mut encrypted = Map::new();
        for (row_key, value) in flattened {
            // A value that still carries an envelope could not be decrypted on
            // load, so it is written back byte for byte: re-sealing it would
            // replace the only copy a key this device does not hold can read
            // (C-01/IR-04). `db_replace_all` rewrites every row, so the
            // untouched ciphertext has to travel with the rest.
            let payload = if is_enveloped_store_row(&value) {
                value
            } else {
                match &app_key {
                    Some(k) => encrypt_store_row_with_key(&row_key, value, k, &key_id)?,
                    None => value,
                }
            };
            encrypted.insert(row_key, payload);
        }
        flattened = encrypted;
    }
    crate::db::db_replace_all(&pool, flattened, db_key)?;
    Ok(())
}

// Normalizes here too so the write path cannot diverge from cache invalidation.
fn storage_set_and_invalidate(
    state: &AppState,
    pool: crate::db::DbPool,
    name: String,
    key: String,
    value: Value,
    app_key: Option<[u8; 32]>,
    key_id: String,
) -> Result<(), AppError> {
    let store_name = allowed_store_name(&name)?;
    let is_settings = store_name == SETTINGS_STORE;
    storage_set_value(pool, store_name.to_string(), key, value, app_key, key_id)?;
    if is_settings {
        invalidate_settings_cache(state);
    }
    Ok(())
}

fn storage_delete_value(
    pool: crate::db::DbPool,
    name: String,
    key: String,
    app_key: Option<[u8; 32]>,
    key_id: String,
) -> Result<(), AppError> {
    let segments = key_segments(&key);
    if segments.is_empty() {
        return Ok(());
    }
    if is_reserved_key(&key) {
        return Err(AppError::Other(format!(
            "storage key '{key}' is a reserved sync namespace and cannot be deleted"
        )));
    }
    let is_data = name == DATA_STORE;
    let db_key = if is_data { app_key } else { None };

    if let Some(flat_key) = flat_db_key(&segments) {
        crate::db::db_delete(&pool, &flat_key)?;
        return Ok(());
    }

    let mut root = load_store_root_inner(&pool, &name, &app_key, &key_id)?;
    let _ = delete_nested_value(&mut root, &segments);
    let mut flattened = flatten_store_value(root);
    if is_data {
        let mut encrypted = Map::new();
        for (row_key, value) in flattened {
            // Same rule as the nested write: a row that is still an envelope
            // could not be decrypted, so its ciphertext is kept exactly.
            let payload = if is_enveloped_store_row(&value) {
                value
            } else {
                match &app_key {
                    Some(k) => encrypt_store_row_with_key(&row_key, value, k, &key_id)?,
                    None => value,
                }
            };
            encrypted.insert(row_key, payload);
        }
        flattened = encrypted;
    }
    crate::db::db_replace_all(&pool, flattened, db_key)?;
    Ok(())
}

fn storage_has_value(
    pool: crate::db::DbPool,
    name: String,
    key: String,
    app_key: Option<[u8; 32]>,
    key_id: String,
) -> Result<bool, AppError> {
    let segments = key_segments(&key);
    if segments.is_empty() {
        return Ok(false);
    }

    if let Some(flat_key) = flat_db_key(&segments) {
        return crate::db::db_has(&pool, &flat_key);
    }

    let root = load_store_root_inner(&pool, &name, &app_key, &key_id)?;
    Ok(get_nested_value(&root, &segments).is_some())
}

fn storage_replace_value(
    pool: crate::db::DbPool,
    name: String,
    data: Value,
    app_key: Option<[u8; 32]>,
    key_id: String,
) -> Result<(), AppError> {
    let is_data = name == DATA_STORE;
    let db_key = if is_data { app_key } else { None };
    let incoming = flatten_store_value(data);
    let existing = crate::db::db_all(&pool, db_key)?;

    let mut upserts = Map::new();
    let mut delete_keys: Vec<String> = Vec::new();

    if is_data {
        for (key, plain_value) in &incoming {
            let changed = match existing.get(key) {
                Some(existing_envelope) => {
                    let decrypted_existing = match &app_key {
                        Some(k) => {
                            decrypt_json_from_storage(k, existing_envelope, &storage_aad(key))?
                                .unwrap_or_else(|| existing_envelope.clone())
                        }
                        None => existing_envelope.clone(),
                    };
                    &decrypted_existing != plain_value
                }
                None => true,
            };
            if changed {
                if let Some(k) = &app_key {
                    upserts.insert(
                        key.clone(),
                        encrypt_store_row_with_key(key, plain_value.clone(), k, &key_id)?,
                    );
                }
            }
        }
    } else {
        for (key, value) in &incoming {
            let changed = match existing.get(key) {
                Some(existing_value) => existing_value != value,
                None => true,
            };
            if changed {
                upserts.insert(key.clone(), value.clone());
            }
        }
    }

    for key in existing.keys() {
        if !incoming.contains_key(key) {
            delete_keys.push(key.clone());
        }
    }

    if !upserts.is_empty() || !delete_keys.is_empty() {
        crate::db::db_apply_diff(&pool, &upserts, &delete_keys, db_key)?;
    }
    Ok(())
}

// Commands

/// SC-2-01: the renderer may only persist a path-valued setting when the path
/// was approved outside the renderer — picked in a system dialog (granted this
/// session), restored from a previous session's grant at boot, or inside the
/// app's own storage. Otherwise a compromised renderer could mint an arbitrary
/// fs root via `syncPath`/`defaultPath` and read/write/delete the home dir
/// through the `fs_*` commands.
fn ensure_settings_path_approved(
    app: &AppHandle,
    state: &AppState,
    key: &str,
    raw: &str,
) -> Result<(), AppError> {
    let trimmed = raw.trim();
    if trimmed.is_empty() {
        // Clearing the setting never grants anything.
        return Ok(());
    }
    let path = std::path::Path::new(trimmed);
    if !path.is_absolute() {
        return Err(AppError::Other(format!(
            "[storage] rejected {key}: not an absolute path"
        )));
    }
    let canonical = std::fs::canonicalize(path).map_err(|e| {
        AppError::Other(format!(
            "[storage] rejected {key}: cannot canonicalize: {e}"
        ))
    })?;
    if !canonical.is_dir() {
        return Err(AppError::Other(format!(
            "[storage] rejected {key}: not a directory"
        )));
    }
    if canonical == std::path::Path::new("/") {
        return Err(AppError::Other(format!(
            "[storage] rejected {key}: filesystem root not allowed"
        )));
    }
    if !is_approved_root_path(app, state, &canonical) {
        return Err(AppError::Other(format!(
            "[storage] rejected {key}: directory not granted via a system dialog; choose the folder in Settings"
        )));
    }
    Ok(())
}

/// Full store as nested JSON, only startup/sync (loads everything). Content not encrypted at KV layer.
/// Yjs blobs encrypted in note_content/yjs_snapshots. DB read plus decrypt on blocking thread.
#[tauri::command]
#[specta::specta]
pub(crate) async fn storage_get_store(
    app: AppHandle,
    name: String,
    state: State<'_, AppState>,
) -> Result<RawJson, AppError> {
    let pool = pick_pool(&name, &app, &state)?;
    let app = app.clone();
    let root = tokio::task::spawn_blocking(move || {
        let state = app.state::<AppState>();
        let _barrier = write_barrier();
        let (app_key, key_id) = keyed_write(state.inner())?;
        load_store_root_inner(&pool, &name, &app_key, &key_id)
    })
    .await
    .map_err(|e| AppError::Other(e.to_string()))??;
    Ok(root.into())
}

/// Replace entire store (sync/import). Only changed rows re-encrypted and written, avoids AES-GCM and I/O. Blocking thread.
#[tauri::command]
#[specta::specta]
pub(crate) async fn storage_replace(
    app: AppHandle,
    name: String,
    data: RawJson,
    state: State<'_, AppState>,
) -> Result<(), AppError> {
    let store_name = allowed_store_name(&name)?;
    if store_name == SETTINGS_STORE {
        let flat = flatten_store_value(data.0.clone());
        for k in [
            "syncPath",
            "syncParentFolderPath",
            "defaultPath",
            "default-path",
        ] {
            if let Some(v) = flat.get(k).and_then(|x| x.as_str()) {
                let state = app.state::<AppState>();
                ensure_settings_path_approved(&app, state.inner(), k, v)?;
            }
        }
    }
    let pool = pick_normalized_pool(store_name, &app, &state)?;
    let is_settings = store_name == SETTINGS_STORE;
    let app = app.clone();

    tokio::task::spawn_blocking(move || {
        let state = app.state::<AppState>();
        let _barrier = write_barrier();
        let (app_key, key_id) = keyed_write(state.inner())?;
        storage_replace_value(pool, store_name.to_string(), data.0, app_key, key_id)
    })
    .await
    .map_err(|e| AppError::Other(e.to_string()))??;

    if is_settings {
        invalidate_settings_cache(state.inner());
    }
    Ok(())
}

/// Get one value by dot-separated key: single-row lookup for flat keys, else full-store load (legacy).
/// Runs off main thread: collection fallback reads and decrypts entire KV table.
#[tauri::command]
#[specta::specta]
pub(crate) async fn storage_get(
    app: AppHandle,
    name: String,
    key: String,
    def: RawJson,
    state: State<'_, AppState>,
) -> Result<RawJson, AppError> {
    let pool = pick_pool(&name, &app, &state)?;
    let app = app.clone();

    let value = tokio::task::spawn_blocking(move || {
        let state = app.state::<AppState>();
        let _barrier = write_barrier();
        let (app_key, key_id) = keyed_write(state.inner())?;
        storage_get_value(pool, name, key, def.0, app_key, key_id)
    })
    .await
    .map_err(|e| AppError::Other(e.to_string()))??;
    Ok(value.into())
}

/// Whole-row-encrypt legacy plaintext `notes.*` / `folders.*` rows.
/// Idempotent; call after the app key is loaded.
#[tauri::command]
#[specta::specta]
pub(crate) async fn storage_reencrypt_legacy_rows(
    app: AppHandle,
    state: State<'_, AppState>,
) -> Result<usize, AppError> {
    let pool = pick_pool(DATA_STORE, &app, &state)?;
    let app = app.clone();

    tokio::task::spawn_blocking(move || {
        let state = app.state::<AppState>();
        let _barrier = write_barrier();
        let (app_key, key_id) = keyed_write(state.inner())?;
        reencrypt_legacy_store_rows(
            pool,
            app_key.ok_or_else(|| AppError::Other("App encryption is locked.".into()))?,
            key_id,
        )
    })
    .await
    .map_err(|e| AppError::Other(e.to_string()))?
}

/// Retired Electron-era app-password key. Current builds neither read nor write
/// it, but an upgraded install can still hold it as plaintext in `settings.db`.
pub(crate) const LEGACY_SECRET_SETTINGS_KEYS: &[&str] = &["sharedKey"];

/// One-time: move retired plaintext credentials in `settings.db` onto the
/// encrypted KV path used by `autoUpdateEnabled` (`BNY1`
/// blob). The value is re-written, never deleted. Idempotent: already-sealed
/// and empty rows are skipped, so a retry cannot lose or re-encrypt a value.
pub(crate) fn seal_legacy_settings_secrets(
    pool: crate::db::DbPool,
    key: [u8; 32],
) -> Result<usize, AppError> {
    let conn = pool.get().map_err(|e| AppError::Other(e.to_string()))?;
    let mut stmt = conn
        .prepare("SELECT key, value FROM kv")
        .map_err(|e| AppError::Other(e.to_string()))?;
    let rows = stmt
        .query_map([], |row| {
            let k: String = row.get(0)?;
            let v = {
                if let Ok(b) = row.get::<_, Vec<u8>>(1) {
                    b
                } else {
                    row.get::<_, String>(1)?.into_bytes()
                }
            };
            Ok((k, v))
        })
        .map_err(|e| AppError::Other(e.to_string()))?
        .collect::<Result<Vec<(String, Vec<u8>)>, _>>()
        .map_err(|e| AppError::Other(e.to_string()))?;
    drop(stmt);
    drop(conn);

    let mut sealed = 0;
    for (k, stored) in rows {
        if !LEGACY_SECRET_SETTINGS_KEYS.contains(&k.as_str()) || is_encrypted_yjs_blob(&stored) {
            continue;
        }
        let Ok(text) = String::from_utf8(stored) else {
            continue;
        };
        // Empty JSON string / empty value carries no secret; leave it untouched.
        if text.is_empty() || text == "\"\"" {
            continue;
        }
        crate::db::db_set(&pool, &k, &text, Some(key))?;
        sealed += 1;
    }
    if sealed > 0 {
        crate::rs_log!("[storage] seal_legacy_settings_secrets: sealed {sealed} legacy secret(s)");
    }
    Ok(sealed)
}

/// One-time repair: settings.db rows that were sealed with the content key
/// (added by the kv-sealing refactor) are decrypted and rewritten plaintext
/// so boot can read `onboardingCompleted` before unlock. Idempotent. Legacy
/// secret keys are skipped: a credential must stay sealed.
pub(crate) fn repair_sealed_settings(
    pool: crate::db::DbPool,
    key: [u8; 32],
) -> Result<usize, AppError> {
    let conn = pool.get().map_err(|e| AppError::Other(e.to_string()))?;
    let mut stmt = conn
        .prepare("SELECT key, value FROM kv")
        .map_err(|e| AppError::Other(e.to_string()))?;
    let rows = stmt
        .query_map([], |row| {
            let k: String = row.get(0)?;
            let v = {
                if let Ok(b) = row.get::<_, Vec<u8>>(1) {
                    b
                } else {
                    row.get::<_, String>(1)?.into_bytes()
                }
            };
            Ok((k, v))
        })
        .map_err(|e| AppError::Other(e.to_string()))?
        .collect::<Result<Vec<(String, Vec<u8>)>, _>>()
        .map_err(|e| AppError::Other(e.to_string()))?;
    drop(stmt);
    drop(conn);
    let mut fixed = 0;
    for (k, stored) in rows {
        if !crate::shared::is_encrypted_yjs_blob(&stored) {
            continue;
        }
        // Never unseal a retired credential: repair is for non-secret rows.
        if LEGACY_SECRET_SETTINGS_KEYS.contains(&k.as_str()) {
            continue;
        }
        // Decrypt with the content key, then rewrite plaintext (enc_key=None).
        let plain = crate::shared::decrypt_yjs_blob(&key, &stored)?;
        let text = String::from_utf8(plain).map_err(|e| AppError::Other(e.to_string()))?;
        crate::db::db_set(&pool, &k, &text, None)?;
        fixed += 1;
    }
    if fixed > 0 {
        crate::rs_log!("[storage] repair_sealed_settings: fixed {fixed} rows");
    }
    Ok(fixed)
}

#[tauri::command]
#[specta::specta]
pub(crate) async fn storage_repair_settings(
    app: AppHandle,
    state: State<'_, AppState>,
) -> Result<usize, AppError> {
    let pool = pick_pool(SETTINGS_STORE, &app, &state)?;
    let app = app.clone();
    tokio::task::spawn_blocking(move || {
        let state = app.state::<AppState>();
        let _barrier = write_barrier();
        let (app_key, _) = keyed_write(state.inner())?;
        let key = app_key.ok_or_else(|| AppError::Other("App encryption is locked.".into()))?;
        let fixed = repair_sealed_settings(pool.clone(), key)?;
        let sealed = seal_legacy_settings_secrets(pool, key)?;
        Ok(fixed + sealed)
    })
    .await
    .map_err(|e| AppError::Other(e.to_string()))?
}

/// Set one value by dot-separated key: single INSERT OR REPLACE for
/// flat-addressable keys, otherwise the load-modify-rewrite path.
#[tauri::command]
#[specta::specta]
pub(crate) async fn storage_set(
    app: AppHandle,
    name: String,
    key: String,
    value: RawJson,
    state: State<'_, AppState>,
) -> Result<(), AppError> {
    let store_name = allowed_store_name(&name)?;
    if store_name == SETTINGS_STORE
        && matches!(
            key.as_str(),
            "syncPath" | "syncParentFolderPath" | "defaultPath" | "default-path"
        )
    {
        if let Some(s) = value.0.as_str() {
            ensure_settings_path_approved(&app, state.inner(), &key, s)?;
        }
    }
    let pool = pick_normalized_pool(store_name, &app, &state)?;
    let app = app.clone();

    tokio::task::spawn_blocking(move || {
        let state = app.state::<AppState>();
        let _barrier = write_barrier();
        let (app_key, key_id) = keyed_write(state.inner())?;
        storage_set_and_invalidate(state.inner(), pool, name, key, value.0, app_key, key_id)
    })
    .await
    .map_err(|e| AppError::Other(e.to_string()))??;
    Ok(())
}

/// Delete one value by dot-separated key: single DELETE for flat-addressable
/// keys, otherwise the load-modify-rewrite path.
#[tauri::command]
#[specta::specta]
pub(crate) async fn storage_delete(
    app: AppHandle,
    name: String,
    key: String,
    state: State<'_, AppState>,
) -> Result<(), AppError> {
    let store_name = allowed_store_name(&name)?;
    let pool = pick_normalized_pool(store_name, &app, &state)?;
    let is_settings = store_name == SETTINGS_STORE;
    let app = app.clone();

    tokio::task::spawn_blocking(move || {
        let state = app.state::<AppState>();
        let _barrier = write_barrier();
        let (app_key, key_id) = keyed_write(state.inner())?;
        storage_delete_value(pool, store_name.to_string(), key, app_key, key_id)
    })
    .await
    .map_err(|e| AppError::Other(e.to_string()))??;

    if is_settings {
        invalidate_settings_cache(state.inner());
    }
    Ok(())
}

/// Whether a key exists (COUNT for flat-addressable keys, otherwise fallback).
#[tauri::command]
#[specta::specta]
pub(crate) async fn storage_has(
    app: AppHandle,
    name: String,
    key: String,
    state: State<'_, AppState>,
) -> Result<bool, AppError> {
    let pool = pick_pool(&name, &app, &state)?;
    let app = app.clone();

    tokio::task::spawn_blocking(move || {
        let state = app.state::<AppState>();
        let _barrier = write_barrier();
        let (app_key, key_id) = keyed_write(state.inner())?;
        storage_has_value(pool, name, key, app_key, key_id)
    })
    .await
    .map_err(|e| AppError::Other(e.to_string()))?
}

#[tauri::command]
#[specta::specta]
pub(crate) async fn storage_clear(
    app: AppHandle,
    name: String,
    state: State<'_, AppState>,
) -> Result<(), AppError> {
    // db_clear wipes every kv row, which includes all sync:cloud:*, sync:local:* and
    // sync:vec:* cursors. Wiping them mid-cycle leaves an in-flight tick persisting a
    // checkpoint for a store whose rows are gone, so take the same two guards every
    // sibling storage command takes.
    let pool = pick_pool(&name, &app, &state)?;
    tokio::task::spawn_blocking(move || clear_store(pool))
        .await
        .map_err(|e| AppError::Other(e.to_string()))?
}

/// The guarded body of [`storage_clear`], split out so the cycle guard is
/// testable without an `AppHandle`. db_clear wipes every kv row, which includes
/// all sync:cloud:*, sync:local:* and sync:vec:* cursors; wiping them mid-cycle
/// leaves an in-flight tick persisting a checkpoint for a store whose rows are
/// gone, so take the same two guards every sibling storage command takes.
fn clear_store(pool: DbPool) -> Result<(), AppError> {
    let Some(_cycle) = begin_cycle() else {
        return Err(AppError::Other("sync cycle already running".to_string()));
    };
    let _barrier = write_barrier();
    crate::db::db_clear(&pool)
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;
    use std::{fs, path::PathBuf, time::SystemTime};

    /// Regression: `storage_clear` wipes every kv row, which is where all the
    /// sync push cursors, pull checkpoints and merge vectors live. It must
    /// refuse while a sync cycle holds the guard, or a tick in flight persists a
    /// checkpoint for a store whose rows no longer exist.
    #[test]
    fn storage_clear_refuses_while_a_sync_cycle_is_running() {
        let root = unique_temp_dir("beaver-notes-storage-clear-cycle");
        let _ = fs::create_dir_all(&root);
        let pool = crate::db::open_pool(&root.join("data.db")).expect("pool");
        crate::db::db_set(&pool, "sync:cloud:pushed:n1", "7", None).expect("seed cursor");

        let guard = begin_cycle().expect("acquire the cycle guard");
        let err =
            clear_store(pool.clone()).expect_err("clearing during a sync cycle must be refused");
        assert!(
            err.to_string().contains("sync cycle already running"),
            "unexpected error: {err}"
        );
        assert_eq!(
            crate::db::db_get(&pool, "sync:cloud:pushed:n1", None).expect("read cursor"),
            Some("7".to_string()),
            "the refused clear must not have wiped the cursor"
        );
        drop(guard);

        clear_store(pool.clone()).expect("clear with no cycle running");
        assert!(
            crate::db::db_get(&pool, "sync:cloud:pushed:n1", None)
                .expect("read cursor")
                .is_none(),
            "an allowed clear wipes the cursor"
        );
        let _ = fs::remove_dir_all(&root);
    }

    #[test]
    fn storage_refuses_to_write_or_delete_the_sync_cursor_namespace() {
        let root = unique_temp_dir("beaver-notes-reserved-test");
        let _ = fs::create_dir_all(&root);
        let db_path = root.join("data.db");
        let pool = crate::db::open_pool(&db_path).expect("pool");

        // A real push cursor, as store_push_acks would write it.
        crate::db::db_set(&pool, "sync:cloud:pushed:n1", "7", None).expect("seed cursor");

        let err = storage_set_value(
            pool.clone(),
            DATA_STORE.to_string(),
            "sync:cloud:pushed:n1".to_string(),
            json!("999"),
            None,
            "kid1".to_string(),
        )
        .expect_err("writing a live push cursor through the storage command must be refused");
        assert!(
            err.to_string().contains("reserved"),
            "the refusal must name the namespace, got: {err}"
        );

        let err = storage_delete_value(
            pool.clone(),
            DATA_STORE.to_string(),
            "sync:vec:n1".to_string(),
            None,
            "kid1".to_string(),
        )
        .expect_err("deleting the merge vector through the storage command must be refused");
        assert!(
            err.to_string().contains("reserved"),
            "the refusal must name the namespace, got: {err}"
        );

        // Untouched: the cursor the sync engine owns is still there.
        let kept = crate::db::db_get(&pool, "sync:cloud:pushed:n1", None).expect("read");
        assert_eq!(
            kept.as_deref(),
            Some("7"),
            "the live cursor must be unchanged"
        );
    }

    #[test]
    fn settings_alias_write_invalidates_cache() {
        let root = unique_temp_dir("beaver-notes-settings-alias-cache");
        let _ = fs::create_dir_all(&root);
        let state = AppState::new(root.clone(), root.clone(), Some(root.clone()));
        let pool = crate::db::open_pool(&root.join("settings.db")).expect("pool");
        crate::db::db_set(&pool, "theme", "\"dark\"", None).expect("seed settings row");
        state
            .settings_cache
            .write()
            .expect("settings cache")
            .insert("theme".to_string(), Some("dark".to_string()));

        storage_set_and_invalidate(
            &state,
            pool.clone(),
            "settings".to_string(),
            "theme".to_string(),
            json!("light"),
            None,
            "kid1".to_string(),
        )
        .expect("write through the JS settings store alias");

        assert!(
            state
                .settings_cache
                .read()
                .expect("settings cache")
                .is_empty(),
            "a write through the JS \"settings\" alias must clear the settings read cache"
        );
        assert_eq!(
            crate::db::db_get(&pool, "theme", None)
                .expect("read settings row")
                .as_deref(),
            Some("\"light\""),
            "the alias write must land in the settings store"
        );
        let _ = fs::remove_dir_all(&root);
    }

    fn unique_temp_dir(prefix: &str) -> PathBuf {
        let ts = SystemTime::now()
            .duration_since(SystemTime::UNIX_EPOCH)
            .expect("clock ok")
            .as_nanos();
        std::env::temp_dir().join(format!("{prefix}-{ts}-{}", std::process::id()))
    }

    #[test]
    fn load_store_root_migrates_plaintext_data_store_rows() {
        let root = unique_temp_dir("beaver-notes-kv-test");
        let _ = fs::create_dir_all(&root);
        let db_path = root.join("data.db");
        let pool = crate::db::open_pool(&db_path).expect("pool");
        let state = AppState::new(root.clone(), root.clone(), Some(root.clone()));

        {
            let mut session = state.crypto.session.write().expect("session");
            session.app_data_key = Some([7u8; 32]);
            session.current_items_key_id = "kid1".to_string();
            session.active = true;
        }

        let mut plain = Map::new();
        plain.insert(
            "notes.note-1".to_string(),
            json!({
                "id": "note-1",
                "title": "Secret title",
                "labels": ["alpha"],
                "content": {"type": "doc", "content": []}
            }),
        );
        plain.insert("labels".to_string(), json!(["alpha"]));
        plain.insert("labelColors".to_string(), json!({"alpha": "#112233"}));

        crate::db::db_replace_all(&pool, plain, None).expect("seed plaintext");

        let app_key = current_app_key(&state).expect("app key");
        let key_id = state
            .crypto
            .session
            .read()
            .expect("session")
            .current_items_key_id
            .clone();
        let root_value =
            load_store_root_inner(&pool, DATA_STORE, &app_key, &key_id).expect("load root");
        let notes = root_value.get("notes").expect("notes root");
        assert!(notes.get("note-1").and_then(Value::as_object).is_some());
        assert_eq!(
            notes
                .get("note-1")
                .and_then(Value::as_object)
                .and_then(|m| m.get("title"))
                .and_then(Value::as_str),
            Some("Secret title")
        );

        let raw = crate::db::db_all(&pool, app_key).expect("raw store");
        let encrypted_note = raw
            .get("notes.note-1")
            .and_then(Value::as_object)
            .expect("encrypted note row");
        assert_eq!(encrypted_note.get("ae").and_then(Value::as_u64), Some(4));

        let _ = fs::remove_dir_all(&root);
    }

    #[test]
    fn store_row_round_trip_encrypts_and_decrypts() {
        let state = AppState::new(PathBuf::new(), PathBuf::new(), None);
        {
            let mut session = state.crypto.session.write().expect("session");
            session.app_data_key = Some([8u8; 32]);
            session.current_items_key_id = "kid2".to_string();
            session.active = true;
        }

        let value = json!({"id": "note-2", "title": "Round trip"});
        let app_key = current_app_key(&state).expect("app key");
        let encrypted = encrypt_store_row_with_key(
            "notes.note-2",
            value.clone(),
            app_key.as_ref().unwrap(),
            "kid2",
        )
        .expect("enc");
        assert_eq!(encrypted.get("ae").and_then(Value::as_u64), Some(4));

        let decrypted =
            decrypt_store_row_with_key("notes.note-2", encrypted, &app_key).expect("dec");
        assert_eq!(decrypted, value);
    }

    #[test]
    fn legacy_settings_secret_round_trips_through_encrypted_kv() {
        let root = unique_temp_dir("beaver-notes-secret-seal");
        let _ = fs::create_dir_all(&root);
        let pool = crate::db::open_pool(&root.join("settings.db")).expect("pool");

        // Electron-era shape: the retired app password as a plaintext JSON string.
        crate::db::db_set(&pool, "sharedKey", "\"old-master-password\"", None)
            .expect("seed plaintext secret");

        let key = [11u8; 32];
        assert_eq!(
            seal_legacy_settings_secrets(pool.clone(), key).expect("seal"),
            1
        );

        // The secret survives, but only through the encrypted path.
        assert_eq!(
            crate::db::db_get(&pool, "sharedKey", Some(key)).expect("decrypt"),
            Some("\"old-master-password\"".to_string())
        );
        // A plaintext read is now refused: the row is a sealed BNY1 blob.
        assert!(crate::db::db_get(&pool, "sharedKey", None).is_err());

        // Idempotent: nothing left to seal.
        assert_eq!(
            seal_legacy_settings_secrets(pool.clone(), key).expect("reseal"),
            0
        );

        let _ = fs::remove_dir_all(&root);
    }

    #[test]
    fn sealing_legacy_secrets_leaves_other_plaintext_readable() {
        let root = unique_temp_dir("beaver-notes-secret-seal-pref");
        let _ = fs::create_dir_all(&root);
        let pool = crate::db::open_pool(&root.join("settings.db")).expect("pool");

        crate::db::db_set(&pool, "theme", "\"dark\"", None).expect("seed pref");
        crate::db::db_set(&pool, "sharedKey", "\"\"", None).expect("seed empty legacy key");

        let key = [12u8; 32];
        assert_eq!(
            seal_legacy_settings_secrets(pool.clone(), key).expect("seal"),
            0
        );

        // Non-secret preference is untouched and still readable plaintext.
        assert_eq!(
            crate::db::db_get(&pool, "theme", None).expect("read pref"),
            Some("\"dark\"".to_string())
        );
        // An empty legacy credential carries no value: left as-is, never lost.
        assert_eq!(
            crate::db::db_get(&pool, "sharedKey", None).expect("read empty"),
            Some("\"\"".to_string())
        );

        let _ = fs::remove_dir_all(&root);
    }

    #[test]
    fn reencrypt_legacy_rows_encrypts_plaintext_metadata_and_is_idempotent() {
        let root = unique_temp_dir("beaver-notes-reencrypt");
        let _ = fs::create_dir_all(&root);
        let db_path = root.join("data.db");
        let pool = crate::db::open_pool(&db_path).expect("pool");

        // Legacy migration shape: content encrypted inline, metadata (and the
        // whole folder row) plaintext.
        let mut plain = Map::new();
        plain.insert(
            "notes.note-1".to_string(),
            json!({"id": "note-1", "title": "Secret title", "folderId": "f1"}),
        );
        plain.insert(
            "folders.f1".to_string(),
            json!({"id": "f1", "name": "Private"}),
        );
        crate::db::db_replace_all(&pool, plain, None).expect("seed");

        let key = [9u8; 32];
        let key_id = "kid3";

        let count =
            reencrypt_legacy_store_rows(pool.clone(), key, key_id.to_string()).expect("reencrypt");
        assert_eq!(count, 2);

        let raw = crate::db::db_all(&pool, Some(key)).expect("raw");
        for row_key in ["notes.note-1", "folders.f1"] {
            let row = raw.get(row_key).expect("row");
            assert_eq!(
                row.as_object()
                    .and_then(|o| o.get("ae"))
                    .and_then(Value::as_u64),
                Some(4),
                "{row_key} should be whole-row encrypted"
            );
            // The decrypted content is unchanged.
            let decrypted = decrypt_json_from_storage(&key, row, &storage_aad(row_key))
                .expect("decrypt")
                .expect("envelope");
            assert!(decrypted.get("title").is_some() || decrypted.get("name").is_some());
        }

        // Second pass is a no-op.
        let second = reencrypt_legacy_store_rows(pool.clone(), key, key_id.to_string())
            .expect("reencrypt 2");
        assert_eq!(second, 0);

        let _ = fs::remove_dir_all(&root);
    }

    /// C-01/IR-04: a row sealed with a key this device does not hold reads as
    /// the default (never `Null`, which a caller writes back), and a write over
    /// it is refused, so a read can never destroy its ciphertext.
    #[test]
    fn undecryptable_row_is_never_overwritten() {
        let root = unique_temp_dir("beaver-notes-storage-other-key");
        let _ = fs::create_dir_all(&root);
        let pool = crate::db::open_pool(&root.join("data.db")).expect("pool");

        let sealed = encrypt_store_row_with_key(
            "notes.note-9",
            serde_json::json!({"id": "note-9", "title": "Another vault"}),
            &[9u8; 32],
            "kid-a",
        )
        .expect("seal");
        let sealed_text = serde_json::to_string(&sealed).expect("serialize");
        crate::db::db_set(&pool, "notes.note-9", &sealed_text, None).expect("seed");

        let key_b = [3u8; 32];
        let read = storage_get_value(
            pool.clone(),
            DATA_STORE.to_string(),
            "notes.note-9".to_string(),
            Value::Null,
            Some(key_b),
            "kid-b".to_string(),
        )
        .expect("read");
        assert!(
            read.is_null(),
            "an unreadable row answers the default, not a guessed value"
        );

        let err = storage_set_value(
            pool.clone(),
            DATA_STORE.to_string(),
            "notes.note-9".to_string(),
            serde_json::json!({"id": "note-9", "title": "Rewritten"}),
            Some(key_b),
            "kid-b".to_string(),
        )
        .expect_err("the write must be refused, not replace the ciphertext");
        assert!(
            err.to_string().contains("does not hold"),
            "unexpected error: {err}"
        );

        let stored = crate::db::db_get(&pool, "notes.note-9", None).expect("get");
        assert_eq!(
            stored,
            Some(sealed_text),
            "the ciphertext must be untouched"
        );

        let _ = fs::remove_dir_all(&root);
    }

    /// C-01/IR-04, whole-store half: the legacy migration rewrites every row,
    /// so it must not run while one row is sealed with a key this device does
    /// not hold — re-sealing that row would replace the only ciphertext the
    /// right key can read. Once the right key loads, the migration runs.
    #[test]
    fn migration_never_reseals_an_undecryptable_row() {
        let root = unique_temp_dir("beaver-notes-storage-migration");
        let _ = fs::create_dir_all(&root);
        let pool = crate::db::open_pool(&root.join("data.db")).expect("pool");

        // A legacy plaintext row and a row sealed under another vault's key.
        let mut plain = Map::new();
        plain.insert("labels".to_string(), serde_json::json!(["alpha"]));
        crate::db::db_replace_all(&pool, plain, None).expect("seed plaintext");
        let sealed = encrypt_store_row_with_key(
            "notes.note-9",
            serde_json::json!({"id": "note-9", "title": "Another vault"}),
            &[9u8; 32],
            "kid-a",
        )
        .expect("seal");
        let sealed_text = serde_json::to_string(&sealed).expect("serialize");
        crate::db::db_set(&pool, "notes.note-9", &sealed_text, None).expect("seed sealed");

        let wrong = Some([3u8; 32]);
        load_store_root_inner(&pool, DATA_STORE, &wrong, "kid-b").expect("load with the wrong key");
        let stored = crate::db::db_get(&pool, "notes.note-9", None).expect("get");
        assert_eq!(
            stored,
            Some(sealed_text.clone()),
            "the migration must not re-seal a row it cannot open"
        );
        let legacy = crate::db::db_get(&pool, "labels", None).expect("get labels");
        assert_eq!(
            legacy.as_deref(),
            Some("[\"alpha\"]"),
            "the deferred migration must leave the plaintext rows as they are"
        );

        // With the right key the migration runs and the row still decrypts.
        load_store_root_inner(&pool, DATA_STORE, &Some([9u8; 32]), "kid-a")
            .expect("load with the right key");
        let migrated =
            crate::db::db_get(&pool, "labels", Some([9u8; 32])).expect("get migrated labels");
        let parsed: Value = serde_json::from_str(&migrated.expect("labels row")).expect("parse");
        assert!(
            parsed.get("ae").and_then(Value::as_u64) == Some(4),
            "the plaintext row is sealed once the right key loads"
        );

        let _ = fs::remove_dir_all(&root);
    }
}
