use crate::db::{db_get, db_set, DbPool};
use crate::shared::{AppError, AppState, kv_encryption_key};
use crate::retrieval::model::{SnapshotV2, SearchDoc};

/// KV key under which the search snapshot is stored.
const SNAPSHOT_KEY: &str = "_fts:snapshot";

/// Serialize docs as v2 JSON and persist them (encrypted when unlocked).
/// `kv_encryption_key` errors propagate — fail closed, never write plaintext
/// while locked.
pub(crate) fn save_snapshot(
    pool: &DbPool,
    state: &AppState,
    docs: &[SearchDoc],
) -> Result<(), AppError> {
    let enc_key = kv_encryption_key(state)?;
    let envelope = SnapshotV2 {
        v: SnapshotV2::VERSION,
        docs: docs.to_vec(),
    };
    let json = serde_json::to_string(&envelope)
        .map_err(|e| AppError::Other(format!("snapshot serialize: {e}")))?;
    db_set(pool, SNAPSHOT_KEY, &json, enc_key)
}

/// Load the snapshot from KV. Returns `None` when absent, v1/legacy (no `v`),
/// or corrupt JSON. `kv_encryption_key` errors propagate (fail closed).
pub(crate) fn load_snapshot(
    pool: &DbPool,
    state: &AppState,
) -> Result<Option<Vec<SearchDoc>>, AppError> {
    let enc_key = kv_encryption_key(state)?;
    let stored = match db_get(pool, SNAPSHOT_KEY, enc_key)? {
        Some(s) => s,
        None => return Ok(None),
    };
    let doc: serde_json::Value = serde_json::from_str(&stored)
        .map_err(|e| AppError::Other(format!("snapshot parse: {e}")))?;
    let v = doc.get("v").and_then(|v| v.as_u64()).unwrap_or(0);
    if v != SnapshotV2::VERSION as u64 {
        // v1 / absent v: legacy MiniSearch JSON — discard.
        return Ok(None);
    }
    let snapshot: SnapshotV2 = serde_json::from_value(doc)
        .map_err(|e| AppError::Other(format!("snapshot shape: {e}")))?;
    Ok(Some(snapshot.docs))
}
