//! The search snapshot: one encrypted KV row per note (v3).
//!
//! v2 held the whole corpus in a single row, so every edit re-serialised and
//! re-encrypted every note body. v3 writes one row per note instead: an edit
//! costs one small encrypted row, and the corpus is only read as a whole on the
//! cold-start rebuild. The v2 row is still read once, migrated to v3 rows, and
//! then deleted, so an upgrade needs no user action and a rollback only has to
//! drop the v3 rows.

use crate::db::{db_delete, db_get, db_set, kv_keys_with_prefix, DbPool};
use crate::retrieval::model::{SearchDoc, SnapshotV2, SnapshotV3};
use crate::shared::{kv_encryption_key, AppError, AppState};

/// KV key of the retired v2 whole-corpus snapshot (read for one migration).
const LEGACY_SNAPSHOT_KEY: &str = "_fts:snapshot";

/// KV key of the v3 manifest. Small on purpose: a version and a count, never
/// the corpus, so writing it stays cheap.
const MANIFEST_KEY: &str = "_fts:manifest";

/// Prefix of the per-note v3 rows; the note id follows it.
const DOC_KEY_PREFIX: &str = "_fts:doc:";

fn doc_key(id: &str) -> String {
    format!("{DOC_KEY_PREFIX}{id}")
}

fn serialize(doc: &SearchDoc) -> Result<String, AppError> {
    serde_json::to_string(doc).map_err(|e| AppError::Other(format!("snapshot doc serialize: {e}")))
}

/// Persist one note's row, encrypted when unlocked. `kv_encryption_key` errors
/// propagate — fail closed, never write plaintext while locked.
pub(crate) fn save_doc(pool: &DbPool, state: &AppState, doc: &SearchDoc) -> Result<(), AppError> {
    let enc_key = kv_encryption_key(state)?;
    let json = serialize(doc)?;
    db_set(pool, &doc_key(&doc.id), &json, enc_key)
}

/// Drop one note's row (deleted note, or a note that became locked).
pub(crate) fn delete_doc(pool: &DbPool, id: &str) -> Result<(), AppError> {
    db_delete(pool, &doc_key(id))
}

/// Write the whole corpus as v3 rows (cold-start rebuild) and prune the rows of
/// notes that are gone. The manifest is written last, so a crash mid-pass leaves
/// the previous manifest and the next boot rebuilds from the rows.
pub(crate) fn save_all(
    pool: &DbPool,
    state: &AppState,
    docs: &[SearchDoc],
) -> Result<(), AppError> {
    let enc_key = kv_encryption_key(state)?;
    let mut kept: std::collections::HashSet<String> = std::collections::HashSet::new();

    for doc in docs {
        let key = doc_key(&doc.id);
        db_set(pool, &key, &serialize(doc)?, enc_key)?;
        kept.insert(key);
    }

    for key in kv_keys_with_prefix(pool, DOC_KEY_PREFIX)? {
        if !kept.contains(&key) {
            db_delete(pool, &key)?;
        }
    }

    save_manifest(pool, state, docs.len())
}

fn save_manifest(pool: &DbPool, state: &AppState, docs: usize) -> Result<(), AppError> {
    let enc_key = kv_encryption_key(state)?;
    let manifest = SnapshotV3 {
        v: SnapshotV3::VERSION,
        docs: docs as u64,
    };
    let json = serde_json::to_string(&manifest)
        .map_err(|e| AppError::Other(format!("snapshot manifest serialize: {e}")))?;
    db_set(pool, MANIFEST_KEY, &json, enc_key)
}

/// Load the corpus. v3 rows when the manifest is present; else a v2 snapshot,
/// migrated to v3 rows here and then deleted; else `None` (nothing indexed yet).
/// A corrupt or unknown-version row is skipped, never fatal: the index is simply
/// rebuilt on the next upsert cycle.
pub(crate) fn load_snapshot(
    pool: &DbPool,
    state: &AppState,
) -> Result<Option<Vec<SearchDoc>>, AppError> {
    let enc_key = kv_encryption_key(state)?;

    if let Some(docs) = load_v3(pool, enc_key)? {
        return Ok(Some(docs));
    }

    let Some(legacy) = load_v2(pool, enc_key)? else {
        return Ok(None);
    };

    // Migration: every row first, then the v2 row. A crash in between leaves
    // the v2 row in place, which migrates again — the pass is idempotent.
    for doc in &legacy {
        save_doc(pool, state, doc)?;
    }
    save_manifest(pool, state, legacy.len())?;
    db_delete(pool, LEGACY_SNAPSHOT_KEY)?;
    Ok(Some(legacy))
}

fn load_v3(pool: &DbPool, enc_key: Option<[u8; 32]>) -> Result<Option<Vec<SearchDoc>>, AppError> {
    let Some(raw) = db_get(pool, MANIFEST_KEY, enc_key)? else {
        return Ok(None);
    };
    let Ok(manifest) = serde_json::from_str::<SnapshotV3>(&raw) else {
        return Ok(None);
    };
    if manifest.v != SnapshotV3::VERSION {
        return Ok(None);
    }

    let mut docs: Vec<SearchDoc> = Vec::with_capacity(manifest.docs as usize);
    for key in kv_keys_with_prefix(pool, DOC_KEY_PREFIX)? {
        let Some(raw) = db_get(pool, &key, enc_key)? else {
            continue;
        };
        if let Ok(doc) = serde_json::from_str::<SearchDoc>(&raw) {
            docs.push(doc);
        }
    }
    Ok(Some(docs))
}

fn load_v2(pool: &DbPool, enc_key: Option<[u8; 32]>) -> Result<Option<Vec<SearchDoc>>, AppError> {
    let Some(stored) = db_get(pool, LEGACY_SNAPSHOT_KEY, enc_key)? else {
        return Ok(None);
    };
    let Ok(doc) = serde_json::from_str::<serde_json::Value>(&stored) else {
        return Ok(None);
    };
    if doc.get("v").and_then(|v| v.as_u64()) != Some(SnapshotV2::VERSION as u64) {
        // v1 / absent v: legacy MiniSearch JSON — discard.
        return Ok(None);
    }
    match serde_json::from_value::<SnapshotV2>(doc) {
        Ok(snapshot) => Ok(Some(snapshot.docs)),
        Err(_) => Ok(None),
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::retrieval::model::SnapshotV2;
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
            .execute_batch("CREATE TABLE kv (key TEXT PRIMARY KEY NOT NULL, value TEXT NOT NULL)")
            .unwrap();
        let mut state = AppState::new(PathBuf::from("/tmp"), PathBuf::from("/tmp"), None);
        state.db.data = Mutex::new(Some(pool.clone()));
        state.crypto.session.write().unwrap().app_data_key = Some([42u8; 32]);
        state.crypto.session.write().unwrap().active = true;
        (state, pool, path)
    }

    fn enc_key(state: &AppState) -> [u8; 32] {
        kv_encryption_key(state).unwrap().unwrap()
    }

    fn doc(id: &str, title: &str) -> SearchDoc {
        SearchDoc {
            id: id.into(),
            title: title.into(),
            body: format!("body of {id}"),
            labels: vec![],
            folder_id: None,
            updated_at: 1,
            locked: false,
        }
    }

    #[test]
    fn load_snapshot_accepts_a_fresh_v3_corpus() {
        let (state, pool, path) = test_state_and_pool();
        let docs = vec![doc("a", "A"), doc("b", "B")];
        save_all(&pool, &state, &docs).unwrap();

        let loaded = load_snapshot(&pool, &state).unwrap().unwrap();
        assert_eq!(loaded.len(), 2, "both rows come back");
        assert!(loaded.iter().any(|d| d.id == "a"));
        assert!(loaded.iter().any(|d| d.id == "b"));

        let _ = std::fs::remove_file(&path);
    }

    #[test]
    fn one_save_writes_one_row_and_leaves_the_rest_alone() {
        let (state, pool, path) = test_state_and_pool();
        save_all(&pool, &state, &[doc("a", "A"), doc("b", "B")]).unwrap();

        // One edit: one row, and the other note is untouched.
        save_doc(&pool, &state, &doc("a", "A2")).unwrap();
        let rows = kv_keys_with_prefix(&pool, DOC_KEY_PREFIX).unwrap();
        assert_eq!(rows.len(), 2, "one row per note, not one row for both");

        let loaded = load_snapshot(&pool, &state).unwrap().unwrap();
        let a = loaded.iter().find(|d| d.id == "a").expect("a");
        assert_eq!(a.title, "A2", "the edit landed");
        let b = loaded.iter().find(|d| d.id == "b").expect("b");
        assert_eq!(b.title, "B", "the other note is untouched");

        delete_doc(&pool, "a").unwrap();
        let loaded = load_snapshot(&pool, &state).unwrap().unwrap();
        assert_eq!(loaded.len(), 1, "delete drops one row");

        let _ = std::fs::remove_file(&path);
    }

    #[test]
    fn save_all_prunes_rows_of_notes_that_are_gone() {
        let (state, pool, path) = test_state_and_pool();
        save_all(&pool, &state, &[doc("a", "A"), doc("b", "B")]).unwrap();
        save_all(&pool, &state, &[doc("a", "A")]).unwrap();

        let rows = kv_keys_with_prefix(&pool, DOC_KEY_PREFIX).unwrap();
        assert_eq!(rows.len(), 1, "the stale row is pruned");
        let loaded = load_snapshot(&pool, &state).unwrap().unwrap();
        assert_eq!(loaded.len(), 1);
        assert_eq!(loaded[0].id, "a");

        let _ = std::fs::remove_file(&path);
    }

    #[test]
    fn v2_snapshot_migrates_to_v3_and_the_v2_row_is_dropped() {
        let (state, pool, path) = test_state_and_pool();
        let key = enc_key(&state);
        let legacy = SnapshotV2 {
            v: SnapshotV2::VERSION,
            docs: vec![doc("a", "A"), doc("b", "B")],
        };
        db_set(
            &pool,
            LEGACY_SNAPSHOT_KEY,
            &serde_json::to_string(&legacy).unwrap(),
            Some(key),
        )
        .unwrap();

        let loaded = load_snapshot(&pool, &state).unwrap().unwrap();
        assert_eq!(loaded.len(), 2, "the v2 corpus is carried over");
        assert!(
            db_get(&pool, LEGACY_SNAPSHOT_KEY, Some(key))
                .unwrap()
                .is_none(),
            "the v2 row is dropped once the v3 rows exist"
        );
        assert_eq!(
            kv_keys_with_prefix(&pool, DOC_KEY_PREFIX).unwrap().len(),
            2,
            "one v3 row per note"
        );

        // Idempotent: a second load reads the v3 rows, not the v2 row.
        let again = load_snapshot(&pool, &state).unwrap().unwrap();
        assert_eq!(again.len(), 2);

        let _ = std::fs::remove_file(&path);
    }

    #[test]
    fn load_snapshot_skips_corrupt_rows_with_key_present() {
        let (state, pool, path) = test_state_and_pool();
        let key = enc_key(&state);
        save_all(&pool, &state, &[doc("a", "A")]).unwrap();
        // A corrupt note row is skipped, not fatal.
        db_set(&pool, &doc_key("broken"), "{ not valid json", Some(key)).unwrap();

        let loaded = load_snapshot(&pool, &state).unwrap().unwrap();
        assert_eq!(loaded.len(), 1, "the valid row still loads");
        assert_eq!(loaded[0].id, "a");

        let _ = std::fs::remove_file(&path);
    }

    #[test]
    fn load_snapshot_discards_a_legacy_v1_snapshot() {
        let (state, pool, path) = test_state_and_pool();
        let key = enc_key(&state);
        db_set(
            &pool,
            LEGACY_SNAPSHOT_KEY,
            "{\"docs\":{\"a\":{\"id\":\"a\"}}}",
            Some(key),
        )
        .unwrap();
        assert!(load_snapshot(&pool, &state).unwrap().is_none());

        let _ = std::fs::remove_file(&path);
    }
}
