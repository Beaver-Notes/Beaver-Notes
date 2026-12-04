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
    // Corrupt or legacy JSON is discarded, not surfaced as an error: the
    // index is simply rebuilt on the next upsert cycle.
    let doc: serde_json::Value = match serde_json::from_str(&stored) {
        Ok(v) => v,
        Err(_) => return Ok(None),
    };
    let v = doc.get("v").and_then(|v| v.as_u64()).unwrap_or(0);
    if v != SnapshotV2::VERSION as u64 {
        // v1 / absent v: legacy MiniSearch JSON — discard.
        return Ok(None);
    }
    let snapshot: SnapshotV2 = match serde_json::from_value(doc) {
        Ok(v) => v,
        Err(_) => return Ok(None),
    };
    Ok(Some(snapshot.docs))
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::db::{db_set, DbPool};
    use crate::retrieval::model::{SearchDoc, SnapshotV2};
    use crate::shared::{AppState, DbState, kv_encryption_key};
    use r2d2::Pool;
    use r2d2_sqlite::SqliteConnectionManager;
    use std::path::PathBuf;
    use std::sync::atomic::{AtomicUsize, Ordering};
    use std::sync::Mutex;

    static NEXT_DB: AtomicUsize = AtomicUsize::new(0);

    fn test_state_and_pool() -> (AppState, Pool<SqliteConnectionManager>, PathBuf) {
        let path = std::env::temp_dir().join(format!(
            "fts_snapshot_test_{}.db",
            NEXT_DB.fetch_add(1, Ordering::Relaxed)
        ));
        let manager = SqliteConnectionManager::file(&path);
        let pool = Pool::new(manager).unwrap();
        pool.get()
            .unwrap()
            .execute_batch(
                "CREATE TABLE kv (key TEXT PRIMARY KEY NOT NULL, value TEXT NOT NULL)",
            )
            .unwrap();
        let mut state = AppState::new(PathBuf::from("/tmp"), PathBuf::from("/tmp"), None);
        state.db.data = Mutex::new(Some(pool.clone()));
        state
            .crypto
            .session
            .write()
            .unwrap()
            .app_data_key = Some([42u8; 32]);
        state.crypto.session.write().unwrap().active = true;
        (state, pool, path)
    }

    fn enc_key(state: &AppState) -> [u8; 32] {
        kv_encryption_key(state).unwrap().unwrap()
    }

    #[test]
    fn load_snapshot_discards_corrupt_json_with_key_present() {
        let (state, pool, path) = test_state_and_pool();
        let key = enc_key(&state);
        db_set(&pool, SNAPSHOT_KEY, "{ not valid json", Some(key)).unwrap();
        assert!(
            load_snapshot(&pool, &state).unwrap().is_none(),
            "corrupt JSON under the snapshot key must yield Ok(None), not an error"
        );
        let _ = std::fs::remove_file(&path);
    }

    #[test]
    fn load_snapshot_accepts_valid_v2_snapshot() {
        let (state, pool, path) = test_state_and_pool();
        let key = enc_key(&state);
        let docs = vec![SearchDoc {
            id: "x".into(),
            title: "t".into(),
            body: "b".into(),
            labels: vec![],
            folder_id: None,
            updated_at: 1,
            locked: false,
        }];
        let json = serde_json::to_string(&SnapshotV2 {
            v: SnapshotV2::VERSION,
            docs: docs.clone(),
        })
        .unwrap();
        db_set(&pool, SNAPSHOT_KEY, &json, Some(key)).unwrap();
        let loaded = load_snapshot(&pool, &state).unwrap().unwrap();
        assert_eq!(
            serde_json::to_string(&loaded).unwrap(),
            serde_json::to_string(&docs).unwrap(),
            "valid v2 snapshot must round-trip through load_snapshot"
        );
        let _ = std::fs::remove_file(&path);
    }
}
