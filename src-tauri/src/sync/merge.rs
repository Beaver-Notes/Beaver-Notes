use base64::{engine::general_purpose::STANDARD as BASE64, Engine as _};
use tauri::{AppHandle, Manager};
use yrs::{
    updates::{decoder::Decode, encoder::Encode},
    Doc, ReadTxn, StateVector, Transact, Update,
};

use super::cloud::CloudFail;
use crate::db::{self, DbPool};
use crate::shared::{current_app_key, data_pool, AppError, AppState};

pub fn merge_updates(updates: &[Vec<u8>]) -> Vec<u8> {
    let doc = Doc::new();
    let mut txn = doc.transact_mut();
    for raw in updates {
        if let Ok(u) = Update::decode_v1(raw) {
            let _ = txn.apply_update(u);
        }
    }
    txn.encode_state_as_update_v1(&StateVector::default())
}

pub fn encode_vector(updates: &[Vec<u8>]) -> Vec<u8> {
    let doc = Doc::new();
    let mut txn = doc.transact_mut();
    for raw in updates {
        if let Ok(u) = Update::decode_v1(raw) {
            let _ = txn.apply_update(u);
        }
    }
    txn.state_vector().encode_v1()
}

pub(crate) fn covered_by_vector(candidates: &[Vec<u8>], stored_vector: &[u8]) -> bool {
    // ponytail: pure clock-range comparison — never apply-to-empty-doc. Structs
    // with unmet dependencies park in the txn pending queue and never reach
    // the state vector, so the old check called diff updates with novel clocks
    // "covered" and skipped them forever (this killed meta sync: every
    // workspace-doc diff landed fully in pending). A candidate is novel when
    // it overlaps stored clocks (extends) OR starts beyond the stored tip
    // (lower bound exceeds stored — catches non-overlapping diffs, which
    // extends() alone misses).
    //
    // A state vector cannot express a deletion: a delete-set-only update has
    // an empty one, so it read as covered while the cursor advanced past it
    // (IR-01). Deletions are idempotent, so any update that deletes is novel.
    let stored = StateVector::decode_v1(stored_vector).unwrap_or_default();
    for raw in candidates {
        match Update::decode_v1(raw) {
            Ok(u) => {
                if !u.delete_set().is_empty() {
                    return false;
                }
                if u.extends(&stored) {
                    return false;
                }
                let lower = u.state_vector_lower();
                if lower.iter().any(|(c, k)| stored.get(c) < *k) {
                    return false;
                }
            }
            // Undecodable bytes must NOT be treated as covered: an
            // authentic-but-corrupt candidate would otherwise be skipped and
            // its checkpoint advanced, losing it permanently (finding C11).
            Err(_) => return false,
        }
    }
    true
}

fn vector_key(note_id: &str) -> String {
    format!("sync:vec:{note_id}")
}

/// Best-effort one-line summary of a coverage decision, for logs. Never fails.
/// Shows stored vs incoming client clocks plus how many candidate updates
/// decoded — a covered-skip with failed=1/decoded=0 is the vacuous-truth hole.
pub(crate) fn describe_coverage(candidates: &[Vec<u8>], stored_vector: &[u8]) -> String {
    let stored = StateVector::decode_v1(stored_vector).unwrap_or_default();
    let mut stored_parts: Vec<String> = stored.iter().map(|(c, k)| format!("{c}:{k}")).collect();
    stored_parts.sort();
    let doc = Doc::new();
    let mut txn = doc.transact_mut();
    let (mut n_ok, mut n_err) = (0, 0);
    let (mut n_empty, mut n_apply_err) = (0, 0);
    let mut first_apply_err = String::new();
    for raw in candidates {
        match Update::decode_v1(raw) {
            Ok(u) => {
                n_ok += 1;
                if u.is_empty() {
                    n_empty += 1;
                }
                if let Err(e) = txn.apply_update(u) {
                    n_apply_err += 1;
                    if first_apply_err.is_empty() {
                        first_apply_err = e.to_string();
                    }
                }
            }
            Err(_) => n_err += 1,
        }
    }
    let mut incoming: Vec<String> = txn
        .state_vector()
        .iter()
        .map(|(c, k)| format!("{c}:{k}"))
        .collect();
    incoming.sort();
    format!(
        "stored=[{}] incoming=[{}] decoded={n_ok} failed={n_err} empty={n_empty} apply_err={n_apply_err} {first_apply_err}",
        stored_parts.join(","),
        incoming.join(",")
    )
}

pub(crate) fn snapshot_covers_rows(snapshot: &[u8], rows: &[Vec<u8>]) -> bool {
    let rows_sv = {
        let doc = Doc::new();
        let mut txn = doc.transact_mut();
        for raw in rows {
            match Update::decode_v1(raw) {
                Ok(u) => {
                    if txn.apply_update(u).is_err() {
                        return false;
                    }
                }
                Err(_) => return false,
            }
        }
        txn.state_vector()
    };
    let snap_sv = {
        let doc = Doc::new();
        let mut txn = doc.transact_mut();
        match Update::decode_v1(snapshot) {
            Ok(u) => {
                if txn.apply_update(u).is_err() {
                    return false;
                }
            }
            Err(_) => return false,
        }
        txn.state_vector()
    };
    // The clock comparison below cannot see a delete set, so a snapshot built
    // before a row's deletion used to be accepted as covering that row: the
    // replacement then erased the deletion and every peer got the deleted text
    // back (IR-01). The snapshot must carry every deletion the rows carry —
    // `db_replace_all`-style callers drop the rows, so nothing else holds it.
    let snap_deletes = match Update::decode_v1(snapshot) {
        Ok(u) => u.delete_set().clone(),
        Err(_) => return false,
    };
    for raw in rows {
        match Update::decode_v1(raw) {
            Ok(u) => {
                if !u.delete_set().diff(&snap_deletes).is_empty() {
                    return false;
                }
            }
            Err(_) => return false,
        }
    }
    rows_sv
        .iter()
        .all(|(client, clock)| snap_sv.get(client) >= *clock)
}

pub(crate) fn load_vector(pool: &DbPool, note_id: &str) -> Option<Vec<u8>> {
    db::db_get(pool, &vector_key(note_id), None)
        .ok()
        .flatten()
        .and_then(|s| BASE64.decode(s.trim()).ok())
}

pub(crate) fn store_vector(pool: &DbPool, note_id: &str, vector: &[u8]) -> Result<(), AppError> {
    db::db_set(pool, &vector_key(note_id), &BASE64.encode(vector), None)
}

pub(crate) fn refresh_vector(
    pool: &DbPool,
    note_id: &str,
    key: Option<[u8; 32]>,
) -> Result<(), AppError> {
    let rows = db::yjs_get_updates(pool, note_id, key)?;
    let blobs: Vec<Vec<u8>> = rows.into_iter().map(|(_, b)| b).collect();
    store_vector(pool, note_id, &encode_vector(&blobs))
}

/// Fold a note's whole local update log into one merged row. Shared by the
/// manual `sync_compact_note` command and the scheduler's threshold pass; a
/// locked vault fails with `EncryptionLocked` and the caller retries later.
pub(crate) async fn compact_note(app: AppHandle, note_id: String) -> Result<(), AppError> {
    let state = app.state::<AppState>();
    let pool = data_pool(&app, state.inner())?;
    let key = {
        let session = state.crypto.session.read()?;
        if !session.active {
            return Err(AppError::EncryptionLocked);
        }
        current_app_key(state.inner())?.ok_or(AppError::EncryptionLocked)?
    };
    let shared = crate::shared::shared_note_keys(state.inner()).unwrap_or_default();
    let upload_pool = pool.clone();
    let upload_note_in_closure = note_id.clone();
    let upload = tokio::task::spawn_blocking(move || -> Result<MergedUpload, AppError> {
        // Capture coverage BEFORE reading rows and before any async upload:
        // rows pulled/pushed after this point are not in the snapshot. If a
        // gap/hold marker exists, send no coverage at all so the server keeps
        // every journal row until the gap heals.
        let has_gap = crate::db::db_get(
            &upload_pool,
            &super::cloud::gap_key(&upload_note_in_closure),
            None,
        )
        .ok()
        .flatten()
        .is_some()
            || crate::db::db_get(
                &upload_pool,
                &super::cloud::hold_key(&upload_note_in_closure),
                None,
            )
            .ok()
            .flatten()
            .is_some();
        let covered = if has_gap {
            serde_json::json!({})
        } else {
            super::cloud::load_server_checkpoint(&upload_pool, &upload_note_in_closure)
                .unwrap_or_else(|| serde_json::json!({}))
        };
        let rows = db::yjs_get_updates(&upload_pool, &upload_note_in_closure, Some(key))?;
        if rows.is_empty() {
            return Ok(None);
        }
        // The stored snapshot has to lead the merge: the log rows are usually
        // incremental diffs, and applying them to an empty doc parks every
        // struct in the yrs pending queue, so without the base the merged
        // update would encode an empty state and the compaction would throw
        // the note's history away.
        let mut blobs: Vec<Vec<u8>> = Vec::with_capacity(rows.len() + 1);
        let base = db::yjs_get_snapshot(&upload_pool, &upload_note_in_closure, Some(key))?;
        if !base.is_empty() {
            blobs.push(base);
        }
        blobs.extend(rows.into_iter().map(|(_, b)| b));
        let merged = merge_updates(&blobs);
        db::yjs_compact(&upload_pool, &upload_note_in_closure, &merged, Some(key))?;
        let _ = store_vector(
            &upload_pool,
            &upload_note_in_closure,
            &encode_vector(std::slice::from_ref(&merged)),
        );
        // `yjs_compact` deleted the old rows, but the pages they occupied only
        // reach the filesystem if auto_vacuum is on and this reclaim runs; it
        // takes no exclusive lock, so it belongs here rather than in a VACUUM.
        // A database still carrying auto_vacuum=NONE in its header makes it a
        // no-op.
        let conn = upload_pool
            .get()
            .map_err(|e| AppError::Other(e.to_string()))?;
        conn.execute_batch("PRAGMA incremental_vacuum")
            .map_err(|e| AppError::Other(e.to_string()))?;
        // Sealing is post-compaction bookkeeping, so it never fails the
        // compaction either: a note that cannot be sealed simply uploads
        // nothing and keeps its server rows for the next pass.
        let upload = match seal_compaction_snapshot(
            &upload_pool,
            &key,
            &shared,
            &upload_note_in_closure,
            &merged,
        ) {
            Ok(sealed) => Some((
                sealed,
                last_generation(&upload_pool, &upload_note_in_closure),
                covered,
            )),
            Err(e) => {
                crate::rs_log!(
                    "[sync::merge] snapshot seal failed for {upload_note_in_closure}: {e}"
                );
                None
            }
        };
        Ok(upload)
    })
    .await
    .map_err(|e| AppError::Other(e.to_string()))??;

    // The upload must not fail the compaction: the local merge is the
    // safety-critical half, and a server that never records the generation only
    // leaves the update rows for a later pass. Detached for the same reason the
    // scheduler compacts off-tick — no network I/O inside the DB closure, and no
    // caller waiting on it.
    if let Some(((sealed, snapshot_ts), last_generation, covered)) = upload {
        let upload_pool = pool.clone();
        let upload_note = note_id.clone();
        tauri::async_runtime::spawn(async move {
            upload_compaction_snapshot(
                upload_pool,
                upload_note,
                last_generation.saturating_add(1),
                snapshot_ts,
                sealed,
                covered,
            )
            .await;
        });
    }
    Ok(())
}

/// Seal a merged state into the snapshot envelope the server is expected to
/// hand back: `bootstrap_from_snapshots` decrypts exactly this shape, so an
/// unsealed object would be unreadable to every other device. Same key
/// choice and AAD the seeding path uses (`bootstrap.rs`).
fn seal_compaction_snapshot(
    pool: &DbPool,
    key: &[u8; 32],
    shared: &std::collections::HashMap<String, Vec<[u8; 32]>>,
    note_id: &str,
    merged: &[u8],
) -> Result<(Vec<u8>, u64), AppError> {
    let ts = chrono::Utc::now().timestamp_millis().max(0) as u64;
    let device = super::local::get_or_create_device_id(pool)?;
    let (seal, version) = super::bootstrap::snapshot_seal(key, shared, note_id);
    let sealed = super::bootstrap::seed_snapshot_envelope_versioned(
        &seal, version, &device, note_id, ts, merged,
    )?;
    Ok((sealed, ts))
}

fn generation_key(note_id: &str) -> String {
    format!("sync:gen:{note_id}")
}

/// Last generation this client published for a note; 0 when it never has.
/// The server derives its own next generation as `recorded + 1`
/// (Beaver-Sync `jobs/yjs-gc.js:141`), so the client numbers from the same
/// local record rather than a counter the two sides could disagree about: a
/// mismatched generation publishes a key the GC never matches.
fn last_generation(pool: &DbPool, note_id: &str) -> i64 {
    db::db_get(pool, &generation_key(note_id), None)
        .ok()
        .flatten()
        .and_then(|s| s.trim().parse::<i64>().ok())
        .unwrap_or(0)
}

fn store_generation(pool: &DbPool, note_id: &str, generation: i64) {
    let _ = db::db_set(
        pool,
        &generation_key(note_id),
        &generation.to_string(),
        None,
    );
}

/// Snapshot bytes with their row timestamp, and the merged clock, for an
/// upload that has a snapshot to send.
type MergedUpload = Option<((Vec<u8>, u64), i64, serde_json::Value)>;

fn fail_str(e: &CloudFail) -> String {
    match e {
        CloudFail::Typed(t) => t.status_str().to_string(),
        CloudFail::Unauthorized => "unauthorized".to_string(),
        CloudFail::Fatal(err) => err.to_string(),
    }
}

/// Tell the server a compaction happened, so its GC job can retire the
/// update rows the merged snapshot supersedes and net the storage quota
/// down. A single promote call (`routes/sync-state.js` /snapshot-promote)
/// records the per-note snapshot generation on a live workspace; the old
/// claim -> snapshot -> complete chain only matched a never-initialized
/// workspace and 409'd on an already-initialized one, so no generation
/// was ever recorded and the GC refund never fired. Best-effort by
/// design: every failure is logged and swallowed. Promote is owner-only
/// on the server, so a non-owner device logs the 403 once and then skips
/// (`OWNER_ONLY_FORBIDDEN` in scheduler.rs) until the identity changes.
/// The compaction promote can fire in the same boot as the scheduler start. A
/// missing config there used to skip the promote silently; wait for it briefly
/// instead, since it lands within a second of launch.
async fn wait_cloud_identity() -> Option<(String, String, String)> {
    for _ in 0..20 {
        if let Some(id) = super::scheduler::cloud_identity() {
            return Some(id);
        }
        tokio::time::sleep(std::time::Duration::from_millis(250)).await;
    }
    None
}

async fn upload_compaction_snapshot(
    pool: DbPool,
    note_id: String,
    generation: i64,
    snapshot_ts: u64,
    sealed: Vec<u8>,
    covered: serde_json::Value,
) {
    if super::scheduler::owner_only_forbidden() {
        return;
    }
    let Some((workspace_id, server_url, token)) = wait_cloud_identity().await else {
        crate::rs_log!(
            "[sync::merge] snapshot upload skipped for {note_id}: cloud identity unavailable"
        );
        return;
    };
    // A snapshot belongs to the workspace that owns the note. Promoting it under
    // whatever workspace the scheduler happens to point at leaks an Alpha note
    // into Beta and always 403s when this account is only an editor there.
    if let Some(owner) = crate::db::note_owner_get(&pool, &note_id) {
        if owner != workspace_id {
            crate::rs_log!(
                "[sync::merge] snapshot upload skipped for {note_id}: owned by another workspace"
            );
            return;
        }
    }
    let Ok(client) = super::remote::CloudClient::new(&server_url, &token) else {
        crate::rs_log!(
            "[sync::merge] snapshot upload skipped for {note_id}: http client unavailable"
        );
        return;
    };
    let promoted: serde_json::Value = match client
        .post_json(
            "/sync/snapshot-promote",
            &serde_json::json!({
                "workspaceId": workspace_id,
                "noteId": note_id,
                "generation": generation,
                "snapshotTs": snapshot_ts,
                "covered": covered,
                "data": BASE64.encode(&sealed),
            }),
        )
        .await
    {
        Ok(promoted) => promoted,
        Err(e) => {
            crate::rs_log!(
                "[sync::merge] snapshot promote failed for {note_id} (generation {generation}): {}",
                fail_str(&e)
            );
            return;
        }
    };
    // Persist the server's authoritative generation. The server may
    // already be ahead when another device compacted first, so storing
    // the recorded value (not the requested one) keeps the next
    // compaction advancing from the true server state.
    let recorded = promoted
        .get("generation")
        .and_then(|g| g.as_i64())
        .unwrap_or(generation);
    store_generation(&pool, &note_id, recorded);
}

#[tauri::command]
#[specta::specta]
pub(crate) async fn sync_compact_note(app: AppHandle, note_id: String) -> Result<(), AppError> {
    compact_note(app, note_id).await
}
#[cfg(test)]
mod tests {
    use yrs::updates::decoder::Decode;
    use yrs::updates::encoder::Encode;
    use yrs::{Doc, GetString, ReadTxn, StateVector, Text, Transact, Update};

    use super::{covered_by_vector, encode_vector, merge_updates, snapshot_covers_rows, BASE64};
    use base64::Engine as _;

    fn seed_update(text: &str) -> Vec<u8> {
        let doc = Doc::new();
        let t = doc.get_or_insert_text("t");
        let mut txn = doc.transact_mut();
        t.insert(&mut txn, 0, text);
        txn.encode_state_as_update_v1(&StateVector::default())
    }

    /// JS↔Rust wire contract: a yjs (JS) update must decode, integrate, and
    /// re-emit through yrs with zero clock loss or gain. Fixture generated by
    /// yjs 13.x with a Text/Map/XmlFragment note doc; regen it with node if
    /// the doc shape changes.
    #[test]
    fn interop_js_update_survives_yrs_merge() {
        let raw = include_str!("fixtures/js_update.b64");
        let js_update = BASE64.decode(raw.trim()).expect("fixture is valid base64");
        assert!(!js_update.is_empty());

        let js_vector = encode_vector(std::slice::from_ref(&js_update));
        let merged = merge_updates(std::slice::from_ref(&js_update));
        assert!(!merged.is_empty());
        assert!(covered_by_vector(std::slice::from_ref(&merged), &js_vector));
        assert!(covered_by_vector(
            std::slice::from_ref(&js_update),
            &encode_vector(std::slice::from_ref(&merged))
        ));

        let title = "Contract title ✓ unicode — naïve café".as_bytes();
        assert!(merged.windows(title.len()).any(|w| w == title));
    }

    #[test]
    fn merge_is_idempotent_and_vector_grows() {
        let a = seed_update("hello");
        let merged_once = merge_updates(&[a.clone(), a.clone()]);
        let merged_twice = merge_updates(&[merged_once.clone(), a.clone()]);
        assert_eq!(merged_once, merged_twice);
        assert!(!encode_vector(&[merged_once]).is_empty());
    }

    #[test]
    fn corrupt_items_skipped_not_fatal() {
        let a = seed_update("hello");
        let merged = merge_updates(&[b"definitely not a yjs update".to_vec(), a.clone()]);
        assert_eq!(merged, merge_updates(std::slice::from_ref(&a)));

        assert!(StateVector::decode_v1(&encode_vector(&[a])).is_ok());
    }

    /// C11: an authentic-but-corrupt candidate (bytes that decrypt fine but are
    /// not a valid yjs update) must not be treated as already covered, or the
    /// pull skips it and advances the checkpoint, losing it forever.
    #[test]
    fn undecodable_candidate_is_not_covered() {
        let stored = encode_vector(&[seed_update("hello")]);
        assert!(!covered_by_vector(
            &[b"authentic but corrupt bytes".to_vec()],
            &stored
        ));
        // A valid, already-covered update still reports covered.
        let update = seed_update("world");
        assert!(covered_by_vector(
            std::slice::from_ref(&update),
            &encode_vector(std::slice::from_ref(&update))
        ));
    }

    /// Regression: an incremental diff whose base structs are missing from an
    /// empty doc parks fully in the txn pending queue. The old apply-to-empty-
    /// doc check read that as "covered" and skipped novel clocks forever
    /// (this killed meta sync). Clock-range comparison must report NOT covered.
    #[test]
    fn incremental_diff_with_missing_base_is_not_covered() {
        let doc = Doc::new();
        let t = doc.get_or_insert_text("t");
        {
            let mut txn = doc.transact_mut();
            t.insert(&mut txn, 0, "hello");
        }
        let sv_after_hello = doc.transact().state_vector().encode_v1();
        {
            let mut txn = doc.transact_mut();
            t.insert(&mut txn, 5, " world");
        }
        let inc = doc
            .transact()
            .encode_state_as_update_v1(&StateVector::decode_v1(&sv_after_hello).unwrap());
        assert!(!covered_by_vector(
            std::slice::from_ref(&inc),
            &StateVector::default().encode_v1()
        ));
    }

    /// The base snapshot of one text, plus the update that deletes part of it.
    /// `remove_range` encodes a delete set without a new struct, exactly what a
    /// peer sends after deleting text — its state vector is empty.
    fn base_and_delete_only_update(text: &str, from: u32, to: u32) -> (Vec<u8>, Vec<u8>) {
        let doc = Doc::new();
        let t = doc.get_or_insert_text("t");
        {
            let mut txn = doc.transact_mut();
            t.insert(&mut txn, 0, text);
        }
        let base = doc
            .transact()
            .encode_state_as_update_v1(&StateVector::default());
        let delete_only = {
            let mut txn = doc.transact_mut();
            t.remove_range(&mut txn, from, to - from);
            txn.encode_update_v1()
        };
        (base, delete_only)
    }

    /// IR-01: a deletion has no state vector, so the clock-range filter called
    /// it "covered", skipped it and advanced the checkpoint — the peer kept the
    /// deleted text forever and nothing ever re-delivered the deletion.
    #[test]
    fn delete_only_update_is_never_covered() {
        let (base, delete_only) = base_and_delete_only_update("keep", 0, 1);
        assert!(!covered_by_vector(
            std::slice::from_ref(&delete_only),
            &encode_vector(std::slice::from_ref(&base))
        ));

        // The bytes are the deletion: a doc holding the base loses the text.
        let doc = Doc::new();
        let t = doc.get_or_insert_text("t");
        {
            let mut txn = doc.transact_mut();
            txn.apply_update(Update::decode_v1(&base).expect("base decodes"))
                .expect("base applies");
            txn.apply_update(Update::decode_v1(&delete_only).expect("delete decodes"))
                .expect("delete applies");
        }
        assert_eq!(t.get_string(&doc.transact()), "eep");
    }

    /// IR-01, second half: compaction replaces the rows with the snapshot, so a
    /// snapshot that predates a row's deletion must not be accepted as
    /// covering that row — the deletion would be erased from storage.
    #[test]
    fn snapshot_without_a_deletion_does_not_cover_the_rows() {
        let (base, delete_only) = base_and_delete_only_update("keep", 0, 1);
        assert!(!snapshot_covers_rows(
            &base,
            &[base.clone(), delete_only.clone()]
        ));

        // The merged snapshot carries the delete set and covers both rows.
        let merged = merge_updates(&[base.clone(), delete_only]);
        assert!(snapshot_covers_rows(&merged, std::slice::from_ref(&base)));
    }
}
