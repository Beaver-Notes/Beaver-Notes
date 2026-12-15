use std::{collections::HashMap, path::Path};

use r2d2::Pool;
use r2d2_sqlite::SqliteConnectionManager;
use rayon::prelude::*;
use rusqlite::{params, OptionalExtension};
use serde_json::{Map, Value};
use y_octo::{merge_updates_v1, Doc, StateVector, Update};

use crate::shared::{
    decrypt_yjs_blob, encrypt_yjs_blob, is_encrypted_yjs_blob, ActivityEntry, AppError,
};

pub(crate) type DbPool = Pool<SqliteConnectionManager>;

pub(crate) const SCHEMA_VERSION: i64 = 8;

// ponytail: fixed per-note cap; a note edited for years would otherwise grow
// this table without bound. 200 entries is far more than any UI scroll-back
// needs; if product ever wants full history, page it out to a separate store
// instead of raising the constant.
pub(crate) const ACTIVITY_LOG_MAX_PER_NOTE: usize = 200;

fn migrate(conn: &rusqlite::Connection, from: i64) -> Result<(), AppError> {
    if from < 1 {
        conn.execute_batch(
            "CREATE TABLE IF NOT EXISTS kv (
              key   TEXT PRIMARY KEY NOT NULL,
              value TEXT NOT NULL
            );
            CREATE TABLE IF NOT EXISTS note_content (
              id         INTEGER PRIMARY KEY AUTOINCREMENT,
              note_id    TEXT NOT NULL,
              data       BLOB NOT NULL,
              device     TEXT NOT NULL DEFAULT '',
              created_at INTEGER NOT NULL
            );
            CREATE INDEX IF NOT EXISTS idx_note_content_note_id
              ON note_content(note_id);
            CREATE TABLE IF NOT EXISTS yjs_snapshots (
              note_id    TEXT PRIMARY KEY NOT NULL,
              data       BLOB NOT NULL,
              updated_at INTEGER NOT NULL
            );
            CREATE INDEX IF NOT EXISTS idx_kv_notes_prefix
              ON kv(key);",
        )
        .map_err(|e| AppError::Other(e.to_string()))?;
    }

    // Explicit note-deletion tombstones drive cloud asset pruning. The old
    // device-local liveness inference (`SELECT DISTINCT note_id FROM
    // note_content`) is unsafe against the account-global asset listing: a
    // note this device has not pulled yet looked "dead" and its peer-uploaded
    // assets got deleted. Workspace-scoped asset keys plus these explicit
    // records are the only thing allowed to trigger a remote delete.
    if from < 2 {
        conn.execute_batch(
            "CREATE TABLE IF NOT EXISTS deleted_notes (
              note_id      TEXT NOT NULL,
              workspace_id TEXT NOT NULL DEFAULT '',
              deleted_at   INTEGER NOT NULL,
              PRIMARY KEY (note_id, workspace_id)
            );",
        )
        .map_err(|e| AppError::Other(e.to_string()))?;
    }

    // Snapshot freshness watermark. `created_at`/`updated_at` are wall-clock
    // milliseconds, so an append in the same millisecond as a snapshot write
    // was masked by the cached snapshot indefinitely. `src_rowid` records the
    // highest `note_content.id` a snapshot covers; `note_content.id` is
    // AUTOINCREMENT and monotonic, so any later append is always detected
    // (finding C3). Existing rows default to 0 and are rebuilt once.
    if from < 3 {
        // Guard on the column itself: a database bricked by the pre-atomic
        // migration code (the v3 ALTER committed while `user_version` stayed
        // stale) re-enters here on every open, where the unconditional ALTER
        // failed with "duplicate column name: src_rowid" and the database
        // never opened again. Skipping an already-present column makes the
        // step idempotent, so such a database self-heals — `open_pool` stamps
        // the current user_version in this same transaction.
        let has_src_rowid: bool = conn
            .query_row(
                "SELECT COUNT(*) FROM pragma_table_info('yjs_snapshots')
                 WHERE name = 'src_rowid'",
                [],
                |row| row.get::<_, i64>(0),
            )
            .map(|count| count > 0)
            .unwrap_or(false);
        if !has_src_rowid {
            conn.execute_batch(
                "ALTER TABLE yjs_snapshots ADD COLUMN src_rowid INTEGER NOT NULL DEFAULT 0;",
            )
            .map_err(|e| AppError::Other(e.to_string()))?;
        }
    }

    // Durable per-note edit/activity log. Plaintext columns: the workspace DB
    // is already encrypted at rest; entries are not secret beyond what the note
    // body already protects (plan §2.2).
    if from < 4 {
        conn.execute_batch(
            "CREATE TABLE IF NOT EXISTS activity_log (
              id          TEXT PRIMARY KEY NOT NULL,
              note_id     TEXT NOT NULL,
              actor_id    TEXT,
              actor_label TEXT NOT NULL DEFAULT '',
              kind        TEXT NOT NULL,
              summary     TEXT NOT NULL DEFAULT '',
              at          INTEGER NOT NULL,
              anchor_hint TEXT
            );
            CREATE INDEX IF NOT EXISTS idx_activity_log_note_at
              ON activity_log(note_id, at DESC);",
        )
        .map_err(|e| AppError::Other(e.to_string()))?;
    }

    // Durable per-note routing state: which workspace owns each note held in
    // this db, and whether the note is shared with other accounts. The crypto
    // session used to be the only record of both, and `encryption_lock` wipes
    // it, so a tick between unlock and the JS re-registration saw an empty skip
    // set and an empty expected set: it pushed a shared-with-me note into the
    // caller's own workspace, and re-sealed a shared note with the account items
    // key so no peer could open it. Note ids and workspace ids are already
    // plaintext here (note_content.note_id, WS room names), so this leaks
    // nothing new; it is routing state, not key material. The collaboration key
    // itself is never stored here.
    if from < 5 {
        conn.execute_batch(
            "CREATE TABLE IF NOT EXISTS note_owners (
              note_id     TEXT PRIMARY KEY NOT NULL,
              workspace_id TEXT NOT NULL DEFAULT '',
              shared      INTEGER NOT NULL DEFAULT 0
            );
            CREATE INDEX IF NOT EXISTS idx_note_owners_workspace
              ON note_owners(workspace_id);",
        )
        .map_err(|e| AppError::Other(e.to_string()))?;
    }

    // Which app items key last committed a re-encryption into this database.
    // A vault join or key rotation commits one SQLite transaction *per
    // workspace database* with no cross-file transaction, so a failure part way
    // leaves earlier databases on the new key while the manifest still names
    // the old one. Nothing detected that: the next launch opened with the old
    // key and the already-migrated notes simply read as empty, with no error
    // and no retry that converges. A key id is not secret (it is already in the
    // manifest file on disk), so one plaintext row is enough to turn that
    // silent data loss into a clear mismatch at unlock.
    if from < 6 {
        conn.execute_batch(
            "CREATE TABLE IF NOT EXISTS db_key_marker (
              id     INTEGER PRIMARY KEY CHECK (id = 1),
              key_id TEXT NOT NULL
            );",
        )
        .map_err(|e| AppError::Other(e.to_string()))?;
    }

    // Monotonic per-note content counter. The chunk index must prove it is
    // still current on every open; row ids drift (compaction rewrites the
    // rows) and the state vector costs a full document rebuild (1s+ on big
    // notes). This counter moves only when the stored state changes.
    if from < 7 {
        conn.execute_batch(
            "CREATE TABLE IF NOT EXISTS note_versions (
              note_id TEXT PRIMARY KEY NOT NULL,
              version INTEGER NOT NULL DEFAULT 0
            );",
        )
        .map_err(|e| AppError::Other(e.to_string()))?;
    }

    // One row per link edge. The graph used to be a single kv blob rewritten
    // whole on any change, so a save cost the entire vault's edges; with rows a
    // save rewrites only the note it just saved, and backlinks are a query.
    // Ids only, plaintext like note_content.note_id and note_owners: they are
    // random, and an edge says nothing the note bodies do not already hold.
    if from < 8 {
        conn.execute_batch(
            "CREATE TABLE IF NOT EXISTS note_links (
              source_id TEXT NOT NULL,
              target_id TEXT NOT NULL,
              PRIMARY KEY (source_id, target_id)
            );
            CREATE INDEX IF NOT EXISTS idx_note_links_target
              ON note_links(target_id);",
        )
        .map_err(|e| AppError::Other(e.to_string()))?;
    }

    Ok(())
}

/// Record `key_id` as the key that last rewrote this database's payloads.
/// Written inside the same transaction as `reencrypt_payloads_for_key` so the
/// marker can never disagree with the rows it describes.
/// True when a workspace's data.db holds at least one note. Read-only: listing
/// workspaces must never create or migrate an inactive workspace.
pub(crate) fn workspace_has_notes(path: &Path) -> bool {
    if !path.exists() {
        return true; // no DB yet: keep the row rather than hide user data
    }
    let Ok(conn) =
        rusqlite::Connection::open_with_flags(path, rusqlite::OpenFlags::SQLITE_OPEN_READ_ONLY)
    else {
        return true; // unreadable: keep it visible
    };
    ["yjs_snapshots", "note_content"].iter().any(|table| {
        conn.query_row(
            &format!("SELECT EXISTS(SELECT 1 FROM {table} LIMIT 1)"),
            [],
            |row| row.get::<_, i64>(0),
        )
        .map(|has| has == 1)
        .unwrap_or(false)
    })
}

pub(crate) fn db_key_marker_set(
    conn: &rusqlite::Transaction<'_>,
    key_id: &str,
) -> Result<(), AppError> {
    conn.execute(
        "INSERT INTO db_key_marker (id, key_id) VALUES (1, ?1)
         ON CONFLICT(id) DO UPDATE SET key_id = excluded.key_id",
        params![key_id],
    )
    .map(|_| ())
    .map_err(|e| AppError::Other(e.to_string()))
}

/// The key id recorded by the last successful key migration, or `None` when
/// this database has never been migrated.
pub(crate) fn db_key_marker(pool: &DbPool) -> Result<Option<String>, AppError> {
    let conn = pool.get().map_err(|e| AppError::Other(e.to_string()))?;
    conn.query_row("SELECT key_id FROM db_key_marker WHERE id = 1", [], |r| {
        r.get::<_, String>(0)
    })
    .optional()
    .map_err(|e| AppError::Other(e.to_string()))
}

pub(crate) fn open_pool(path: &Path) -> Result<DbPool, AppError> {
    let _t = crate::shared::speed_log::scope("db.open_pool");
    std::fs::create_dir_all(path.parent().unwrap_or(path))?;
    let manager = SqliteConnectionManager::file(path).with_flags(
        rusqlite::OpenFlags::SQLITE_OPEN_READ_WRITE | rusqlite::OpenFlags::SQLITE_OPEN_CREATE,
    );
    let pool = Pool::builder()
        .max_size(4)
        .build(manager)
        .map_err(|e| AppError::Other(e.to_string()))?;
    let mut conn = pool.get().map_err(|e| AppError::Other(e.to_string()))?;
    conn.execute_batch(
        "PRAGMA journal_mode=WAL;
        PRAGMA case_sensitive_like = OFF;
        PRAGMA synchronous=NORMAL;
        PRAGMA busy_timeout = 5000;
        PRAGMA journal_size_limit = 8388608;
        PRAGMA auto_vacuum = 2;",
    )
    .map_err(|e| AppError::Other(e.to_string()))?;

    // Read before `migrate` runs: a file this open created has no tables yet,
    // which is what separates it from an existing database below.
    let had_tables: bool = conn
        .query_row(
            "SELECT COUNT(*) FROM sqlite_master WHERE type = 'table'",
            [],
            |row| row.get::<_, i64>(0),
        )
        .unwrap_or(0)
        > 0;

    let current: i64 = conn
        .query_row("PRAGMA user_version", [], |row| row.get(0))
        .unwrap_or(0);
    // A file written by a newer build is refused, not opened: an older layout
    // reading a newer one writes with its own semantics and corrupts it, and a
    // downgrade is the usual way that happens (a release beside a beta). Nothing
    // here may touch a version this build does not know.
    if current > SCHEMA_VERSION {
        return Err(AppError::Other(format!(
            "This notes store was written by a newer Beaver Notes (schema {current}, this build knows {SCHEMA_VERSION}). Update the app instead of opening it with an older version."
        )));
    }

    if current < SCHEMA_VERSION {
        // Finding 9: these steps used to commit separately, so a crash between
        // the last DDL and the version write left the database at the old
        // version with the new schema — the next boot re-ran a non-idempotent
        // step (v3's `ADD COLUMN src_rowid`) and the database never opened
        // again. SQLite DDL and user_version are transactional: run both in one
        // immediate transaction so the upgrade lands all-or-nothing.
        let tx = conn
            .transaction_with_behavior(rusqlite::TransactionBehavior::Immediate)
            .map_err(|e| AppError::Other(e.to_string()))?;
        migrate(&tx, current)
            .map_err(|e| AppError::Other(format!("migration v{current}→{SCHEMA_VERSION}: {e}")))?;
        tx.execute_batch(&format!("PRAGMA user_version = {SCHEMA_VERSION}"))
            .map_err(|e| AppError::Other(e.to_string()))?;
        tx.commit().map_err(|e| AppError::Other(e.to_string()))?;
    }

    // `PRAGMA auto_vacuum` cannot flip a header that still says NONE — sqlite
    // only rewrites it during a full VACUUM — so a database created before the
    // pragma existed kept every page `yjs_compact` freed on the freelist and
    // the file only ever grew (one workspace reached 1.2 GB holding 3 live
    // rows). Rewrite the file once, then leave a kv marker so no later launch
    // pays for it again; a database that fails or crashes mid-VACUUM simply
    // gets converted on the next open instead of being skipped forever.
    if had_tables {
        let converted: bool = conn
            .query_row(
                "SELECT COUNT(*) FROM kv WHERE key = 'db:auto_vacuum_converted'",
                [],
                |row| row.get::<_, i64>(0),
            )
            .unwrap_or(0)
            > 0;
        if !converted {
            conn.execute_batch("VACUUM")
                .map_err(|e| AppError::Other(e.to_string()))?;
            conn.execute(
                "INSERT OR REPLACE INTO kv (key, value) VALUES ('db:auto_vacuum_converted', '1')",
                [],
            )
            .map_err(|e| AppError::Other(e.to_string()))?;
        }
    }

    Ok(pool)
}

/// Re-encrypt a stored blob from `old_key` to `new_key`. Returns `None` for
/// plaintext rows and for rows that no longer decrypt with `old_key` (already
/// migrated, or foreign), so a retry after a partial failure converges.
fn reencrypt_blob(old_key: &[u8; 32], new_key: &[u8; 32], stored: &[u8]) -> Option<Vec<u8>> {
    if !is_encrypted_yjs_blob(stored) {
        return None;
    }
    let plain = decrypt_yjs_blob(old_key, stored).ok()?;
    encrypt_yjs_blob(new_key, &plain).ok()
}

/// Rows are read in key-ordered batches so peak memory stays bounded no matter
/// how large the database is, while the whole pass still runs in one IMMEDIATE
/// transaction: `synchronous = NORMAL` makes that a single fsync, and an
/// immediate transaction takes the write lock up front instead of losing the
/// lock-upgrade race against a concurrent writer (sync append, autosave).
/// `key_id` labels the new key and is recorded in `db_key_marker` inside the
/// same transaction. Pass `None` only for flows that are not a vault join or
/// rotation (backup import re-encrypts a staged copy, whose marker the
/// importing app owns).
pub(crate) fn reencrypt_payloads_for_key(
    pool: &DbPool,
    old_key: &[u8; 32],
    new_key: &[u8; 32],
    key_id: Option<&str>,
) -> Result<u64, AppError> {
    if old_key == new_key {
        return Ok(0);
    }
    const BATCH: i64 = 1000;
    let err = |e: rusqlite::Error| AppError::Other(e.to_string());
    let mut conn = pool.get().map_err(|e| AppError::Other(e.to_string()))?;
    let tx = conn
        .transaction_with_behavior(rusqlite::TransactionBehavior::Immediate)
        .map_err(err)?;
    let mut migrated = 0u64;

    let mut last_rowid = i64::MIN;
    loop {
        let rows: Vec<(i64, Vec<u8>)> = {
            let mut stmt = tx
                .prepare("SELECT rowid, value FROM kv WHERE rowid > ?1 ORDER BY rowid LIMIT ?2")
                .map_err(err)?;
            let mapped = stmt
                .query_map(params![last_rowid, BATCH], |r| {
                    Ok((r.get::<_, i64>(0)?, kv_bytes(r, 1)?))
                })
                .map_err(err)?;
            mapped.collect::<rusqlite::Result<Vec<_>>>().map_err(err)?
        };
        if rows.is_empty() {
            break;
        }
        last_rowid = rows[rows.len() - 1].0;
        let mut update = tx
            .prepare("UPDATE kv SET value = ?1 WHERE rowid = ?2")
            .map_err(err)?;
        for (rowid, stored) in &rows {
            if let Some(next) = reencrypt_blob(old_key, new_key, stored) {
                update.execute(params![next, rowid]).map_err(err)?;
                migrated += 1;
            }
        }
    }

    let mut last_id = i64::MIN;
    loop {
        let rows: Vec<(i64, Vec<u8>)> = {
            let mut stmt = tx
                .prepare("SELECT id, data FROM note_content WHERE id > ?1 ORDER BY id LIMIT ?2")
                .map_err(err)?;
            let mapped = stmt
                .query_map(params![last_id, BATCH], |r| {
                    Ok((r.get::<_, i64>(0)?, r.get::<_, Vec<u8>>(1)?))
                })
                .map_err(err)?;
            mapped.collect::<rusqlite::Result<Vec<_>>>().map_err(err)?
        };
        if rows.is_empty() {
            break;
        }
        last_id = rows[rows.len() - 1].0;
        let mut update = tx
            .prepare("UPDATE note_content SET data = ?1 WHERE id = ?2")
            .map_err(err)?;
        for (id, stored) in &rows {
            if let Some(next) = reencrypt_blob(old_key, new_key, stored) {
                update.execute(params![next, id]).map_err(err)?;
                migrated += 1;
            }
        }
    }

    let mut last_note_id = String::new();
    loop {
        let rows: Vec<(String, Vec<u8>)> = {
            let mut stmt = tx
                .prepare(
                    "SELECT note_id, data FROM yjs_snapshots \
                     WHERE note_id > ?1 ORDER BY note_id LIMIT ?2",
                )
                .map_err(err)?;
            let mapped = stmt
                .query_map(params![last_note_id, BATCH], |r| {
                    Ok((r.get::<_, String>(0)?, r.get::<_, Vec<u8>>(1)?))
                })
                .map_err(err)?;
            mapped.collect::<rusqlite::Result<Vec<_>>>().map_err(err)?
        };
        if rows.is_empty() {
            break;
        }
        last_note_id = rows[rows.len() - 1].0.clone();
        let mut update = tx
            .prepare("UPDATE yjs_snapshots SET data = ?1 WHERE note_id = ?2")
            .map_err(err)?;
        for (note_id, stored) in &rows {
            if let Some(next) = reencrypt_blob(old_key, new_key, stored) {
                update.execute(params![next, note_id]).map_err(err)?;
                migrated += 1;
            }
        }
    }

    if let Some(key_id) = key_id {
        db_key_marker_set(&tx, key_id)?;
    }

    tx.commit().map_err(err)?;
    Ok(migrated)
}

fn seal_kv_value(value: &str, enc_key: Option<[u8; 32]>) -> Result<Vec<u8>, AppError> {
    match enc_key {
        Some(k) => encrypt_yjs_blob(&k, value.as_bytes()),
        None => Ok(value.as_bytes().to_vec()),
    }
}

fn open_kv_value(stored: Vec<u8>, enc_key: Option<[u8; 32]>) -> Result<String, AppError> {
    let plain = match enc_key {
        Some(k) => decrypt_yjs_blob(&k, &stored)?,
        None if is_encrypted_yjs_blob(&stored) => return Err(AppError::EncryptionLocked),
        None => stored,
    };
    String::from_utf8(plain)
        .map_err(|e| AppError::Other(format!("kv value is not valid utf-8: {e}")))
}

pub(crate) fn kv_bytes(row: &rusqlite::Row, idx: usize) -> rusqlite::Result<Vec<u8>> {
    if let Ok(b) = row.get::<_, Vec<u8>>(idx) {
        return Ok(b);
    }
    let s = row.get::<_, String>(idx)?;
    Ok(s.into_bytes())
}

/// Every kv key starting with `prefix` (used to find notes that missed updates).
pub(crate) fn kv_keys_with_prefix(pool: &DbPool, prefix: &str) -> Result<Vec<String>, AppError> {
    let conn = pool.get().map_err(|e| AppError::Other(e.to_string()))?;
    let mut stmt = conn
        .prepare("SELECT key FROM kv WHERE key LIKE ?1")
        .map_err(|e| AppError::Other(e.to_string()))?;
    let rows = stmt
        .query_map(params![format!("{prefix}%")], |row| row.get::<_, String>(0))
        .map_err(|e| AppError::Other(e.to_string()))?;
    rows.collect::<Result<Vec<String>, _>>()
        .map_err(|e| AppError::Other(e.to_string()))
}

pub(crate) fn db_get(
    pool: &DbPool,
    key: &str,
    enc_key: Option<[u8; 32]>,
) -> Result<Option<String>, AppError> {
    let _t = crate::shared::speed_log::scope("db.db_get");
    let conn = pool.get().map_err(|e| AppError::Other(e.to_string()))?;
    let stored: Option<Vec<u8>> = conn
        .query_row("SELECT value FROM kv WHERE key = ?1", params![key], |row| {
            kv_bytes(row, 0)
        })
        .optional()
        .map_err(|e| AppError::Other(e.to_string()))?;
    stored.map(|s| open_kv_value(s, enc_key)).transpose()
}

/// Replace one note's outgoing link rows in a single transaction, so a save
/// leaves either the old edges or the new ones — never half of each.
pub(crate) fn links_replace(
    pool: &DbPool,
    source_id: &str,
    targets: &[String],
) -> Result<(), AppError> {
    let mut conn = pool.get().map_err(|e| AppError::Other(e.to_string()))?;
    let tx = conn
        .transaction()
        .map_err(|e| AppError::Other(e.to_string()))?;
    tx.execute(
        "DELETE FROM note_links WHERE source_id = ?1",
        params![source_id],
    )
    .map_err(|e| AppError::Other(e.to_string()))?;
    {
        let mut stmt = tx
            .prepare("INSERT OR IGNORE INTO note_links (source_id, target_id) VALUES (?1, ?2)")
            .map_err(|e| AppError::Other(e.to_string()))?;
        for target in targets {
            // A note linking itself, or an empty id, is not an edge.
            if target.is_empty() || target == source_id {
                continue;
            }
            stmt.execute(params![source_id, target])
                .map_err(|e| AppError::Other(e.to_string()))?;
        }
    }
    tx.commit().map_err(|e| AppError::Other(e.to_string()))
}

/// Every edge, for hydrating the in-memory link index at startup.
pub(crate) fn links_all(pool: &DbPool) -> Result<Vec<(String, String)>, AppError> {
    let conn = pool.get().map_err(|e| AppError::Other(e.to_string()))?;
    let mut stmt = conn
        .prepare("SELECT source_id, target_id FROM note_links")
        .map_err(|e| AppError::Other(e.to_string()))?;
    let rows = stmt
        .query_map([], |row| {
            Ok((row.get::<_, String>(0)?, row.get::<_, String>(1)?))
        })
        .map_err(|e| AppError::Other(e.to_string()))?;
    rows.collect::<Result<Vec<_>, _>>()
        .map_err(|e| AppError::Other(e.to_string()))
}

pub(crate) fn db_set(
    pool: &DbPool,
    key: &str,
    value: &str,
    enc_key: Option<[u8; 32]>,
) -> Result<(), AppError> {
    let _t = crate::shared::speed_log::scope("db.db_set");
    let stored = seal_kv_value(value, enc_key)?;
    let conn = pool.get().map_err(|e| AppError::Other(e.to_string()))?;
    conn.execute(
        "INSERT OR REPLACE INTO kv (key, value) VALUES (?1, ?2)",
        params![key, stored],
    )
    .map_err(|e| AppError::Other(e.to_string()))?;
    Ok(())
}

pub(crate) fn db_has(pool: &DbPool, key: &str) -> Result<bool, AppError> {
    let conn = pool.get().map_err(|e| AppError::Other(e.to_string()))?;
    let count: i64 = conn
        .query_row(
            "SELECT COUNT(*) FROM kv WHERE key = ?1",
            params![key],
            |row| row.get(0),
        )
        .map_err(|e| AppError::Other(e.to_string()))?;
    Ok(count > 0)
}

pub(crate) fn db_delete(pool: &DbPool, key: &str) -> Result<(), AppError> {
    let conn = pool.get().map_err(|e| AppError::Other(e.to_string()))?;
    conn.execute("DELETE FROM kv WHERE key = ?1", params![key])
        .map_err(|e| AppError::Other(e.to_string()))?;
    Ok(())
}

/// Delete every transport push cursor so the next sync cycle re-publishes all
/// locally stored rows under the active key. Invoked from the key-migration
/// path (vault join / rotation): rows migrated to the adopted key were
/// considered already published by the old cursor, so peers holding only the
/// new key never received them. It is one-shot by construction — only a key
/// change runs the migration. Pull state (`:ckpt:` checkpoints and `:seen:`
/// consume markers) is deliberately left intact to avoid a re-pull.
pub(crate) fn reset_transport_push_cursors(pool: &DbPool) -> Result<u64, AppError> {
    let conn = pool.get().map_err(|e| AppError::Other(e.to_string()))?;
    let deleted = conn
        .execute(
            "DELETE FROM kv WHERE key LIKE 'sync:local:pushed:%' \
                OR key LIKE 'sync:local:wseq:%' \
                OR key LIKE 'sync:cloud:pushed:%' \
                OR key LIKE 'sync:cloud:wseq:%'",
            [],
        )
        .map_err(|e| AppError::Other(e.to_string()))?;
    Ok(deleted as u64)
}

/// Delete the local (folder) push cursors so the next cycle publishes every
/// stored row again. The cursors key on the note alone, not on the target, so a
/// switch to a different sync folder would otherwise hand the new folder only
/// the changes made after the switch. Cloud cursors are left alone: the cloud
/// already holds those rows and re-pushing them costs traffic.
pub(crate) fn reset_local_push_cursors(pool: &DbPool) -> Result<u64, AppError> {
    let conn = pool.get().map_err(|e| AppError::Other(e.to_string()))?;
    let deleted = conn
        .execute(
            "DELETE FROM kv WHERE key LIKE 'sync:local:pushed:%' \
                OR key LIKE 'sync:local:wseq:%'",
            [],
        )
        .map_err(|e| AppError::Other(e.to_string()))?;
    Ok(deleted as u64)
}

pub(crate) fn db_clear(pool: &DbPool) -> Result<(), AppError> {
    let conn = pool.get().map_err(|e| AppError::Other(e.to_string()))?;

    conn.execute("DELETE FROM kv", [])
        .map_err(|e| AppError::Other(e.to_string()))?;
    let _ = conn.execute("DELETE FROM note_content", []);
    let _ = conn.execute("DELETE FROM yjs_snapshots", []);
    let _ = conn.execute("DELETE FROM deleted_notes", []);
    let _ = conn.execute("DELETE FROM activity_log", []);
    let _ = conn.execute("DELETE FROM note_owners", []);
    let _ = conn.execute("DELETE FROM db_key_marker", []);
    Ok(())
}

/// Record the workspace that owns `note_id`. An empty `workspace_id` forgets the
/// note, which makes it eligible for the active-workspace push again. The first
/// workspace to see a note keeps it: a later push from another workspace must
/// not move it (that is how one library used to appear in every workspace).
pub(crate) fn note_owner_set(
    pool: &DbPool,
    note_id: &str,
    workspace_id: &str,
) -> Result<(), AppError> {
    if workspace_id.trim().is_empty() {
        return note_owner_forget(pool, note_id);
    }
    let conn = pool.get().map_err(|e| AppError::Other(e.to_string()))?;
    conn.execute(
        "INSERT INTO note_owners (note_id, workspace_id) VALUES (?1, ?2)
         ON CONFLICT(note_id) DO NOTHING",
        params![note_id, workspace_id],
    )
    .map_err(|e| AppError::Other(e.to_string()))?;
    Ok(())
}

/// Workspace bound to `note_id`, if any. Callers use it to refuse publishing a
/// note under a workspace that does not own it.
pub(crate) fn note_owner_get(pool: &DbPool, note_id: &str) -> Option<String> {
    let conn = pool.get().ok()?;
    conn.query_row(
        "SELECT workspace_id FROM note_owners WHERE note_id = ?1",
        params![note_id],
        |row| row.get::<_, String>(0),
    )
    .ok()
}

pub(crate) fn note_owner_forget(pool: &DbPool, note_id: &str) -> Result<(), AppError> {
    let conn = pool.get().map_err(|e| AppError::Other(e.to_string()))?;
    conn.execute(
        "DELETE FROM note_owners WHERE note_id = ?1",
        params![note_id],
    )
    .map_err(|e| AppError::Other(e.to_string()))?;
    Ok(())
}

/// Notes held in this db that belong to a workspace other than `workspace_id`.
/// The active-workspace push must exclude these: their rows live here but they
/// are owned elsewhere, so pushing them under the active id copies them into
/// the caller's own workspace.
pub(crate) fn foreign_note_owners(
    pool: &DbPool,
    workspace_id: &str,
) -> Result<HashMap<String, String>, AppError> {
    let conn = pool.get().map_err(|e| AppError::Other(e.to_string()))?;
    let mut stmt = conn
        .prepare("SELECT note_id, workspace_id FROM note_owners WHERE note_id != 'meta' AND workspace_id != '' AND workspace_id != ?1")
        .map_err(|e| AppError::Other(e.to_string()))?;
    let rows = stmt
        .query_map(params![workspace_id], |row| Ok((row.get(0)?, row.get(1)?)))
        .map_err(|e| AppError::Other(e.to_string()))?;
    let out: Result<HashMap<String, String>, _> = rows.collect();
    out.map_err(|e| AppError::Other(e.to_string()))
}

/// Notes shared with other accounts whose collaboration key is not registered
/// yet. The push defers these instead of sealing them with the account items key,
/// which no peer could decrypt.
pub(crate) fn expected_shared_notes(
    pool: &DbPool,
) -> Result<std::collections::HashSet<String>, AppError> {
    let conn = pool.get().map_err(|e| AppError::Other(e.to_string()))?;
    let mut stmt = conn
        .prepare("SELECT note_id FROM note_owners WHERE shared = 1")
        .map_err(|e| AppError::Other(e.to_string()))?;
    let rows = stmt
        .query_map([], |row| row.get(0))
        .map_err(|e| AppError::Other(e.to_string()))?;
    let out: Result<std::collections::HashSet<String>, _> = rows.collect();
    out.map_err(|e| AppError::Other(e.to_string()))
}

/// Mark or unmark `note_id` as shared with other accounts. Does not touch
/// `workspace_id`, so this is safe to call for a note whose owner is unknown.
pub(crate) fn note_share_expect(
    pool: &DbPool,
    note_id: &str,
    expected: bool,
) -> Result<(), AppError> {
    let conn = pool.get().map_err(|e| AppError::Other(e.to_string()))?;
    conn.execute(
        "INSERT INTO note_owners (note_id, shared) VALUES (?1, ?2)
         ON CONFLICT(note_id) DO UPDATE SET shared = excluded.shared",
        params![note_id, if expected { 1 } else { 0 }],
    )
    .map_err(|e| AppError::Other(e.to_string()))?;
    Ok(())
}

pub(crate) fn db_all(
    pool: &DbPool,
    enc_key: Option<[u8; 32]>,
) -> Result<Map<String, Value>, AppError> {
    let _t = crate::shared::speed_log::scope("db.db_all");
    let conn = pool.get().map_err(|e| AppError::Other(e.to_string()))?;
    let mut stmt = conn
        .prepare("SELECT key, value FROM kv")
        .map_err(|e| AppError::Other(e.to_string()))?;
    let rows = stmt
        .query_map([], |row| {
            let key: String = row.get(0)?;
            let stored = kv_bytes(row, 1)?;
            Ok((key, stored))
        })
        .map_err(|e| AppError::Other(e.to_string()))?;

    let mut map = Map::new();
    for row in rows {
        let (key, stored) = row.map_err(|e| AppError::Other(e.to_string()))?;
        let raw = open_kv_value(stored, enc_key)?;
        let value = serde_json::from_str(&raw).unwrap_or(Value::String(raw));
        map.insert(key, value);
    }
    Ok(map)
}

pub(crate) fn db_replace_all(
    pool: &DbPool,
    data: Map<String, Value>,
    enc_key: Option<[u8; 32]>,
) -> Result<(), AppError> {
    let mut conn = pool.get().map_err(|e| AppError::Other(e.to_string()))?;
    let tx = conn
        .transaction()
        .map_err(|e| AppError::Other(e.to_string()))?;
    tx.execute("DELETE FROM kv", [])
        .map_err(|e| AppError::Other(e.to_string()))?;

    {
        let mut stmt = tx
            .prepare("INSERT OR REPLACE INTO kv (key, value) VALUES (?1, ?2)")
            .map_err(|e| AppError::Other(e.to_string()))?;
        for (key, value) in data {
            let serialized = serde_json::to_string(&value)?;
            let stored = seal_kv_value(&serialized, enc_key)?;
            stmt.execute(params![key, stored])
                .map_err(|e| AppError::Other(e.to_string()))?;
        }
    }

    tx.commit().map_err(|e| AppError::Other(e.to_string()))
}

pub(crate) fn db_apply_diff(
    pool: &DbPool,
    upserts: &Map<String, Value>,
    deletes: &[String],
    enc_key: Option<[u8; 32]>,
) -> Result<(), AppError> {
    let _t = crate::shared::speed_log::scope("db.db_apply_diff");
    let mut conn = pool.get().map_err(|e| AppError::Other(e.to_string()))?;
    let tx = conn
        .transaction()
        .map_err(|e| AppError::Other(e.to_string()))?;

    if !deletes.is_empty() {
        let placeholders = deletes.iter().map(|_| "?").collect::<Vec<_>>().join(",");
        let sql = format!("DELETE FROM kv WHERE key IN ({placeholders})");
        let params: Vec<&dyn rusqlite::types::ToSql> = deletes
            .iter()
            .map(|k| k as &dyn rusqlite::types::ToSql)
            .collect();
        tx.execute(&sql, params.as_slice())
            .map_err(|e| AppError::Other(e.to_string()))?;
    }

    if !upserts.is_empty() {
        let mut stmt = tx
            .prepare("INSERT OR REPLACE INTO kv (key, value) VALUES (?1, ?2)")
            .map_err(|e| AppError::Other(e.to_string()))?;
        for (key, value) in upserts {
            let serialized = serde_json::to_string(value)?;
            let stored = seal_kv_value(&serialized, enc_key)?;
            stmt.execute(params![key, stored])
                .map_err(|e| AppError::Other(e.to_string()))?;
        }
    }

    tx.commit().map_err(|e| AppError::Other(e.to_string()))
}

pub(crate) fn yjs_append(
    pool: &DbPool,
    note_id: &str,
    blob: &[u8],
    device: &str,
    key: Option<[u8; 32]>,
) -> Result<(), AppError> {
    let _t = crate::shared::speed_log::scope("db.yjs_append");
    let stored = match key {
        Some(k) => encrypt_yjs_blob(&k, blob)?,
        None => blob.to_vec(),
    };
    let conn = pool.get().map_err(|e| AppError::Other(e.to_string()))?;
    let mut conn = conn;
    // The row insert and the version bump share one transaction: a lost bump
    // would let the chunk index look current while the content moved on.
    let tx = conn
        .transaction()
        .map_err(|e| AppError::Other(e.to_string()))?;
    tx.execute(
        "INSERT INTO note_content (note_id, data, device, created_at) VALUES (?1, ?2, ?3, ?4)",
        rusqlite::params![
            note_id,
            stored,
            device,
            chrono::Utc::now().timestamp_millis()
        ],
    )
    .map_err(|e| AppError::Other(e.to_string()))?;
    bump_content_version(&tx, note_id)?;
    tx.commit().map_err(|e| AppError::Other(e.to_string()))?;
    Ok(())
}

/// Bump the note's content version. Must run in the same transaction as the
/// write that changed the stored state.
fn bump_content_version(conn: &rusqlite::Connection, note_id: &str) -> Result<(), AppError> {
    conn.execute(
        "INSERT INTO note_versions (note_id, version) VALUES (?1, 1)
         ON CONFLICT(note_id) DO UPDATE SET version = version + 1",
        rusqlite::params![note_id],
    )
    .map_err(|e| AppError::Other(e.to_string()))?;
    Ok(())
}

/// The note's content version: a counter that moves exactly when the stored
/// state changes. It proves "unchanged since the chunk index was built"
/// without decoding the content blob, so a big note opens in milliseconds
/// instead of rebuilding its whole document to read a state vector.
pub(crate) fn yjs_content_version(pool: &DbPool, note_id: &str) -> Result<i64, AppError> {
    let conn = pool.get().map_err(|e| AppError::Other(e.to_string()))?;
    match conn.query_row(
        "SELECT version FROM note_versions WHERE note_id = ?1",
        rusqlite::params![note_id],
        |row| row.get::<_, i64>(0),
    ) {
        Ok(version) => Ok(version),
        Err(rusqlite::Error::QueryReturnedNoRows) => Ok(0),
        Err(e) => Err(AppError::Other(e.to_string())),
    }
}

pub(crate) fn yjs_get_updates(
    pool: &DbPool,
    note_id: &str,
    key: Option<[u8; 32]>,
) -> Result<Vec<(i64, Vec<u8>)>, AppError> {
    let _t = crate::shared::speed_log::scope("db.yjs_get_updates");
    let conn = pool.get().map_err(|e| AppError::Other(e.to_string()))?;
    let mut stmt = conn
        .prepare("SELECT id, data FROM note_content WHERE note_id = ?1 ORDER BY id ASC")
        .map_err(|e| AppError::Other(e.to_string()))?;
    let rows = stmt
        .query_map(rusqlite::params![note_id], |row| {
            let id: i64 = row.get(0)?;
            let blob: Vec<u8> = row.get(1)?;
            Ok((id, blob))
        })
        .map_err(|e| AppError::Other(e.to_string()))?;
    let mut result = Vec::new();
    for row in rows {
        let (id, blob) = match row {
            Ok(v) => v,
            Err(e) => {
                crate::rs_log!("[yjs_get_updates] skipping corrupt row: {e}");
                continue;
            }
        };
        match key {
            Some(k) => match decrypt_yjs_blob(&k, &blob) {
                Ok(d) => result.push((id, d)),
                Err(e) => {
                    crate::rs_log!("[yjs_get_updates] skipping undecryptable row {id}: {e}");
                }
            },
            None if is_encrypted_yjs_blob(&blob) => {
                return Err(AppError::EncryptionLocked);
            }
            None => result.push((id, blob)),
        }
    }
    Ok(result)
}

/// Drop the cached local snapshot for `note_id`. A snapshot is sealed with the
/// key that was current when it was written (items key or a shared key), so
/// after a key change it can never be opened again and bootstrap would retry it
/// forever; the pull rebuilds the doc from rows and the compactor writes a
/// fresh snapshot under the current key.
pub(crate) fn yjs_drop_snapshot(pool: &DbPool, note_id: &str) -> Result<(), AppError> {
    let conn = pool.get().map_err(|e| AppError::Other(e.to_string()))?;
    conn.execute(
        "DELETE FROM yjs_snapshots WHERE note_id = ?1",
        rusqlite::params![note_id],
    )
    .map_err(|e| AppError::Other(e.to_string()))?;
    Ok(())
}

pub(crate) fn yjs_get_snapshot(
    pool: &DbPool,
    note_id: &str,
    key: Option<[u8; 32]>,
) -> Result<Vec<u8>, AppError> {
    let _t = crate::shared::speed_log::scope("db.yjs_get_snapshot");
    if let Some((cached, cached_src_rowid)) = read_snapshot(pool, note_id)? {
        if !cached.is_empty() && !snapshot_is_stale(pool, note_id, cached_src_rowid)? {
            return match key {
                Some(k) => Ok(decrypt_yjs_blob(&k, &cached)?),
                None if is_encrypted_yjs_blob(&cached) => Err(AppError::EncryptionLocked),
                None => Ok(cached),
            };
        }
    }
    let rows = yjs_get_updates(pool, note_id, key)?;
    if rows.is_empty() {
        return Ok(Vec::new());
    }

    if key.is_none() && rows.iter().any(|(_, blob)| is_encrypted_yjs_blob(blob)) {
        return Err(AppError::EncryptionLocked);
    }
    // Highest row id the rebuilt snapshot covers; `rows` is id-ascending.
    let src_rowid = rows.last().map(|(id, _)| *id).unwrap_or(0);
    let blobs: Vec<&[u8]> = rows.iter().map(|(_, b)| b.as_slice()).collect();
    let merged_update = merge_updates_v1(&blobs).map_err(|e| AppError::Other(e.to_string()))?;
    let snapshot = merged_update
        .encode_v1()
        .map_err(|e| AppError::Other(e.to_string()))?;

    write_snapshot(pool, note_id, &snapshot, src_rowid, key)?;
    Ok(snapshot)
}

pub(crate) fn yjs_get_state_vector(
    pool: &DbPool,
    note_id: &str,
    key: Option<[u8; 32]>,
) -> Result<Option<std::collections::HashMap<String, i64>>, AppError> {
    let _t = crate::shared::speed_log::scope("db.yjs_get_state_vector");
    let rows = yjs_get_updates(pool, note_id, key)?;
    if rows.is_empty() {
        return Ok(None);
    }
    let mut doc = Doc::new();
    for (_, blob) in rows {
        let update = Update::decode_v1(&blob).map_err(|e| AppError::Other(e.to_string()))?;
        doc.apply_update(update)
            .map_err(|e| AppError::Other(e.to_string()))?;
    }
    let sv = doc.get_state_vector();
    let mut map = std::collections::HashMap::new();
    for (client, clock) in sv.iter() {
        map.insert(client.to_string(), *clock as i64);
    }
    Ok(Some(map))
}

pub(crate) fn yjs_get_snapshots(
    pool: &DbPool,
    note_ids: &[String],
    key: Option<[u8; 32]>,
) -> Result<HashMap<String, Vec<u8>>, AppError> {
    let _t = crate::shared::speed_log::scope("db.yjs_get_snapshots");
    let mut result = HashMap::new();
    if note_ids.is_empty() {
        return Ok(result);
    }
    let placeholders = note_ids.iter().map(|_| "?").collect::<Vec<_>>().join(",");
    let conn = pool.get().map_err(|e| AppError::Other(e.to_string()))?;

    let mut stmt = conn
        .prepare(&format!(
            "SELECT note_id, data, src_rowid FROM yjs_snapshots WHERE note_id IN ({placeholders})"
        ))
        .map_err(|e| AppError::Other(e.to_string()))?;
    let rows = stmt
        .query_map(rusqlite::params_from_iter(note_ids.iter()), |row| {
            Ok((
                row.get::<_, String>(0)?,
                row.get::<_, Vec<u8>>(1)?,
                row.get::<_, i64>(2)?,
            ))
        })
        .map_err(|e| AppError::Other(e.to_string()))?;
    let snapshots = rows
        .collect::<Result<Vec<_>, _>>()
        .map_err(|e| AppError::Other(e.to_string()))?;

    let stale_query = format!(
        "SELECT DISTINCT nc.note_id FROM note_content nc \
         LEFT JOIN yjs_snapshots ys ON nc.note_id = ys.note_id \
         WHERE nc.note_id IN ({placeholders}) \
           AND (ys.note_id IS NULL OR nc.id > ys.src_rowid)"
    );
    let mut stmt = conn
        .prepare(&stale_query)
        .map_err(|e| AppError::Other(e.to_string()))?;
    let rows = stmt
        .query_map(rusqlite::params_from_iter(note_ids.iter()), |row| {
            row.get::<_, String>(0)
        })
        .map_err(|e| AppError::Other(e.to_string()))?;
    let stale_notes: std::collections::HashSet<String> = rows
        .collect::<Result<Vec<_>, _>>()
        .map_err(|e| AppError::Other(e.to_string()))?
        .into_iter()
        .collect();

    let decrypted: Vec<(String, Vec<u8>)> = snapshots
        .par_iter()
        .filter(|(note_id, data, _updated_at)| {
            !data.is_empty()
                && !stale_notes.contains(note_id)
                && (key.is_some() || !is_encrypted_yjs_blob(data))
        })
        .map(|(note_id, data, _)| {
            let bytes = match key {
                Some(k) => decrypt_yjs_blob(&k, data)?,
                None => data.clone(),
            };
            Ok((note_id.clone(), bytes))
        })
        .collect::<Result<Vec<_>, AppError>>()?;
    for (note_id, bytes) in decrypted {
        result.insert(note_id, bytes);
    }

    for id in note_ids {
        if result.contains_key(id) {
            continue;
        }
        match yjs_get_snapshot(pool, id, key) {
            Ok(snapshot) if !snapshot.is_empty() => {
                result.insert(id.clone(), snapshot);
            }
            Ok(_) => {}
            Err(AppError::EncryptionLocked) => {
                crate::rs_log!("[yjs_get_snapshots] skipping locked note {id}");
            }
            Err(e) => return Err(e),
        }
    }
    Ok(result)
}

/// Read a note's rows inside an already-open transaction. Mirrors
/// `yjs_get_updates` (undecodable rows are skipped with a log; encrypted rows
/// with no key fail closed), but runs on the caller's connection so a
/// compaction sees a consistent snapshot while holding the write lock.
fn read_updates_in_tx(
    tx: &rusqlite::Transaction,
    note_id: &str,
    key: Option<[u8; 32]>,
) -> Result<Vec<(i64, Vec<u8>)>, AppError> {
    let mut stmt = tx
        .prepare("SELECT id, data FROM note_content WHERE note_id = ?1 ORDER BY id ASC")
        .map_err(|e| AppError::Other(e.to_string()))?;
    let rows = stmt
        .query_map(rusqlite::params![note_id], |row| {
            Ok((row.get::<_, i64>(0)?, row.get::<_, Vec<u8>>(1)?))
        })
        .map_err(|e| AppError::Other(e.to_string()))?;
    let mut result = Vec::new();
    for row in rows {
        let (id, blob) = match row {
            Ok(v) => v,
            Err(e) => {
                crate::rs_log!("[yjs_compact] skipping corrupt row: {e}");
                continue;
            }
        };
        match key {
            Some(k) => match decrypt_yjs_blob(&k, &blob) {
                Ok(d) => result.push((id, d)),
                Err(e) => {
                    crate::rs_log!("[yjs_compact] skipping undecryptable row {id}: {e}");
                }
            },
            None if is_encrypted_yjs_blob(&blob) => return Err(AppError::EncryptionLocked),
            None => result.push((id, blob)),
        }
    }
    Ok(result)
}

/// Write the merged snapshot row inside the caller's transaction, so the
/// snapshot and the compacted `note_content` row commit (or roll back) together.
fn write_snapshot_in_tx(
    tx: &rusqlite::Transaction,
    note_id: &str,
    data: &[u8],
    src_rowid: i64,
    key: Option<[u8; 32]>,
) -> Result<(), AppError> {
    let stored = match key {
        Some(k) => encrypt_yjs_blob(&k, data)?,
        None => data.to_vec(),
    };
    tx.execute(
        "INSERT INTO yjs_snapshots (note_id, data, updated_at, src_rowid) VALUES (?1, ?2, ?3, ?4)
         ON CONFLICT(note_id) DO UPDATE SET data = ?2, updated_at = ?3, src_rowid = ?4",
        rusqlite::params![
            note_id,
            stored,
            chrono::Utc::now().timestamp_millis(),
            src_rowid
        ],
    )
    .map_err(|e| AppError::Other(e.to_string()))?;
    Ok(())
}

/// Replace every `note_content` row for a note with one encrypted snapshot,
/// inside the caller's write transaction.
fn replace_rows_in_tx(
    tx: &rusqlite::Transaction,
    note_id: &str,
    snapshot: &[u8],
    key: Option<[u8; 32]>,
) -> Result<(), AppError> {
    let stored = match key {
        Some(k) => encrypt_yjs_blob(&k, snapshot)?,
        None => snapshot.to_vec(),
    };
    tx.execute(
        "DELETE FROM note_content WHERE note_id = ?1",
        rusqlite::params![note_id],
    )
    .map_err(|e| AppError::Other(e.to_string()))?;
    tx.execute(
        "INSERT INTO note_content (note_id, data, device, created_at) VALUES (?1, ?2, '', ?3)",
        rusqlite::params![note_id, stored, chrono::Utc::now().timestamp_millis()],
    )
    .map_err(|e| AppError::Other(e.to_string()))?;
    // The snapshot now covers exactly the single replacement row; record its
    // monotonic row id so freshness never depends on wall-clock ms (C3).
    let src_rowid: i64 = tx
        .query_row(
            "SELECT COALESCE(MAX(id), 0) FROM note_content WHERE note_id = ?1",
            rusqlite::params![note_id],
            |r| r.get(0),
        )
        .map_err(|e| AppError::Other(e.to_string()))?;
    write_snapshot_in_tx(tx, note_id, snapshot, src_rowid, key)
}

/// Guard a compaction read against concurrent appends. The count check refuses
/// when any stored row failed to decode (an undecryptable row must never be
/// silently erased); the coverage check refuses when the snapshot predates a
/// row that landed after it was built. Callers run this *inside* the IMMEDIATE
/// transaction so no append can slip between validate and DELETE.
fn validate_compaction(
    rows: &[(i64, Vec<u8>)],
    stored_count: i64,
    note_id: &str,
    snapshot: &[u8],
) -> Result<(), AppError> {
    if rows.len() as i64 != stored_count {
        return Err(AppError::Other(format!(
            "yjs_compact: {note_id} stores {stored_count} rows but only {} decoded — refusing to compact",
            rows.len()
        )));
    }
    let blobs: Vec<Vec<u8>> = rows.iter().map(|(_, b)| b.clone()).collect();
    if !crate::sync::merge::snapshot_covers_rows(snapshot, &blobs) {
        return Err(AppError::Other(format!(
            "yjs_compact: {note_id} snapshot does not cover stored history — refusing to compact"
        )));
    }
    Ok(())
}

pub(crate) fn yjs_compact(
    pool: &DbPool,
    note_id: &str,
    snapshot: &[u8],
    key: Option<[u8; 32]>,
) -> Result<(), AppError> {
    let _t = crate::shared::speed_log::scope("db.yjs_compact");
    let mut conn = pool.get().map_err(|e| AppError::Other(e.to_string()))?;
    // IMMEDIATE takes the write lock up front: the read→validate→DELETE→INSERT
    // below is one atomic step, so an append (autosave / sync) can neither land
    // between validate and delete nor be erased without being re-inserted.
    let tx = conn
        .transaction_with_behavior(rusqlite::TransactionBehavior::Immediate)
        .map_err(|e| AppError::Other(e.to_string()))?;
    let stored_count: i64 = tx
        .query_row(
            "SELECT COUNT(*) FROM note_content WHERE note_id = ?1",
            rusqlite::params![note_id],
            |r| r.get(0),
        )
        .map_err(|e| AppError::Other(e.to_string()))?;
    if stored_count > 0 {
        let rows = read_updates_in_tx(&tx, note_id, key)?;
        validate_compaction(&rows, stored_count, note_id, snapshot)?;
    }
    replace_rows_in_tx(&tx, note_id, snapshot, key)?;
    tx.commit().map_err(|e| AppError::Other(e.to_string()))?;
    Ok(())
}

pub(crate) fn yjs_row_count(pool: &DbPool, note_id: &str) -> Result<i64, AppError> {
    let conn = pool.get().map_err(|e| AppError::Other(e.to_string()))?;
    conn.query_row(
        "SELECT COUNT(*) FROM note_content WHERE note_id = ?1",
        rusqlite::params![note_id],
        |r| r.get(0),
    )
    .map_err(|e| AppError::Other(e.to_string()))
}

pub(crate) fn yjs_compact_batch(
    pool: &DbPool,
    note_id: &str,
    key: Option<[u8; 32]>,
) -> Result<(), AppError> {
    let _t = crate::shared::speed_log::scope("db.yjs_compact_batch");
    let mut conn = pool.get().map_err(|e| AppError::Other(e.to_string()))?;
    // Same atomic read→validate→replace as `yjs_compact`: the rows are read
    // inside the IMMEDIATE transaction, so an append landing concurrently is
    // either included in the merge or blocked until this commits — never
    // deleted without being folded in.
    let tx = conn
        .transaction_with_behavior(rusqlite::TransactionBehavior::Immediate)
        .map_err(|e| AppError::Other(e.to_string()))?;
    let stored_count: i64 = tx
        .query_row(
            "SELECT COUNT(*) FROM note_content WHERE note_id = ?1",
            rusqlite::params![note_id],
            |r| r.get(0),
        )
        .map_err(|e| AppError::Other(e.to_string()))?;
    let rows = read_updates_in_tx(&tx, note_id, key)?;
    if rows.is_empty() {
        return Ok(());
    }
    let mut doc = Doc::new();
    for (_, blob) in &rows {
        let update = Update::decode_v1(blob).map_err(|e| AppError::Other(e.to_string()))?;
        doc.apply_update(update)
            .map_err(|e| AppError::Other(e.to_string()))?;
    }
    let snapshot = doc
        .encode_state_as_update_v1(&StateVector::default())
        .map_err(|e| AppError::Other(e.to_string()))?;
    validate_compaction(&rows, stored_count, note_id, &snapshot)?;
    replace_rows_in_tx(&tx, note_id, &snapshot, key)?;
    tx.commit().map_err(|e| AppError::Other(e.to_string()))?;
    Ok(())
}

pub(crate) fn yjs_append_batch(
    pool: &DbPool,
    note_ids: &[String],
    updates: &[Vec<u8>],
    devices: &[String],
    key: Option<[u8; 32]>,
) -> Result<usize, AppError> {
    let _t = crate::shared::speed_log::scope("db.yjs_append_batch");
    if note_ids.len() != updates.len() || note_ids.len() != devices.len() {
        return Err(AppError::Other(
            "yjs_append_batch: array length mismatch".into(),
        ));
    }
    let mut conn = pool.get().map_err(|e| AppError::Other(e.to_string()))?;
    let tx = conn
        .transaction()
        .map_err(|e| AppError::Other(e.to_string()))?;
    {
        let mut stmt = tx
            .prepare(
                "INSERT INTO note_content (note_id, data, device, created_at) VALUES (?1, ?2, ?3, ?4)",
            )
            .map_err(|e| AppError::Other(e.to_string()))?;
        let now = chrono::Utc::now().timestamp_millis();
        for i in 0..note_ids.len() {
            let stored = match key {
                Some(k) => encrypt_yjs_blob(&k, &updates[i])?,
                None => updates[i].clone(),
            };
            stmt.execute(rusqlite::params![note_ids[i], stored, devices[i], now,])
                .map_err(|e| AppError::Other(e.to_string()))?;
        }
    }
    // Same transaction as the inserts above: the version must move with them.
    for note_id in note_ids {
        bump_content_version(&tx, note_id)?;
    }
    tx.commit().map_err(|e| AppError::Other(e.to_string()))?;
    Ok(updates.len())
}

pub(crate) fn yjs_delete(pool: &DbPool, note_id: &str, workspace_id: &str) -> Result<(), AppError> {
    let conn = pool.get().map_err(|e| AppError::Other(e.to_string()))?;
    conn.execute(
        "DELETE FROM note_content WHERE note_id = ?1",
        rusqlite::params![note_id],
    )
    .map_err(|e| AppError::Other(e.to_string()))?;
    conn.execute(
        "DELETE FROM yjs_snapshots WHERE note_id = ?1",
        rusqlite::params![note_id],
    )
    .map_err(|e| AppError::Other(e.to_string()))?;
    // Drop the content version too: a note re-created under the same id must
    // not inherit a version a stale chunk manifest could still match.
    conn.execute(
        "DELETE FROM note_versions WHERE note_id = ?1",
        rusqlite::params![note_id],
    )
    .map_err(|e| AppError::Other(e.to_string()))?;
    // Durable tombstone: the cloud asset differ deletes ONLY keys recorded
    // here (never inference), then clears the record after a confirmed remote
    // delete. Recorded even when this device has no cloud identity yet, so an
    // offline delete still prunes once sync is configured.
    conn.execute(
        "INSERT OR REPLACE INTO deleted_notes (note_id, workspace_id, deleted_at) VALUES (?1, ?2, ?3)",
        rusqlite::params![note_id, workspace_id, chrono::Utc::now().timestamp_millis()],
    )
    .map_err(|e| AppError::Other(e.to_string()))?;
    Ok(())
}

/// Insert activity entries and keep only the newest `ACTIVITY_LOG_MAX_PER_NOTE`
/// rows per touched note. `INSERT OR IGNORE` makes the id the dedupe key, which
/// Phase 2 relies on when merging a collaborator's timeline with ours.
pub(crate) fn activity_append(pool: &DbPool, entries: &[ActivityEntry]) -> Result<(), AppError> {
    if entries.is_empty() {
        return Ok(());
    }
    let err = |e: rusqlite::Error| AppError::Other(e.to_string());
    let mut conn = pool.get().map_err(|e| AppError::Other(e.to_string()))?;
    let tx = conn.transaction().map_err(err)?;
    {
        let mut insert = tx
            .prepare(
                "INSERT OR IGNORE INTO activity_log
                   (id, note_id, actor_id, actor_label, kind, summary, at, anchor_hint)
                 VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8)",
            )
            .map_err(err)?;
        for e in entries {
            insert
                .execute(params![
                    e.id,
                    e.note_id,
                    e.actor_id,
                    e.actor_label,
                    e.kind,
                    e.summary,
                    e.at,
                    e.anchor_hint
                ])
                .map_err(err)?;
        }
    }
    {
        let mut prune = tx
            .prepare(
                "DELETE FROM activity_log WHERE note_id = ?1 AND id NOT IN (
                   SELECT id FROM activity_log WHERE note_id = ?1
                   ORDER BY at DESC, rowid DESC LIMIT ?2)",
            )
            .map_err(err)?;
        let mut pruned: Vec<&str> = Vec::new();
        for e in entries {
            if pruned.contains(&e.note_id.as_str()) {
                continue;
            }
            pruned.push(e.note_id.as_str());
            prune
                .execute(params![e.note_id, ACTIVITY_LOG_MAX_PER_NOTE as i64])
                .map_err(err)?;
        }
    }
    tx.commit().map_err(err)
}

/// Newest-first page of a note's activity. `before` (epoch ms) is an exclusive
/// cursor for older pages.
pub(crate) fn activity_list(
    pool: &DbPool,
    note_id: &str,
    limit: i64,
    before: Option<i64>,
) -> Result<Vec<ActivityEntry>, AppError> {
    let conn = pool.get().map_err(|e| AppError::Other(e.to_string()))?;
    let mut stmt = conn
        .prepare(
            "SELECT id, note_id, actor_id, actor_label, kind, summary, at, anchor_hint
             FROM activity_log
             WHERE note_id = ?1 AND (?2 IS NULL OR at < ?2)
             ORDER BY at DESC, rowid DESC
             LIMIT ?3",
        )
        .map_err(|e| AppError::Other(e.to_string()))?;
    let rows = stmt
        .query_map(params![note_id, before, limit], |row| {
            Ok(ActivityEntry {
                id: row.get(0)?,
                note_id: row.get(1)?,
                actor_id: row.get(2)?,
                actor_label: row.get(3)?,
                kind: row.get(4)?,
                summary: row.get(5)?,
                at: row.get(6)?,
                anchor_hint: row.get(7)?,
            })
        })
        .map_err(|e| AppError::Other(e.to_string()))?;
    let mut entries = Vec::new();
    for row in rows {
        entries.push(row.map_err(|e| AppError::Other(e.to_string()))?);
    }
    Ok(entries)
}

/// Drop every activity entry for one note (the confirm-guarded "Clear activity").
pub(crate) fn activity_clear(pool: &DbPool, note_id: &str) -> Result<(), AppError> {
    let conn = pool.get().map_err(|e| AppError::Other(e.to_string()))?;
    conn.execute(
        "DELETE FROM activity_log WHERE note_id = ?1",
        params![note_id],
    )
    .map_err(|e| AppError::Other(e.to_string()))?;
    Ok(())
}

/// Note ids deleted locally that the asset differ may prune for
/// `workspace_id`: records stamped with this workspace plus records with an
/// unknown (empty) workspace, which matches any workspace. Note ids are
/// globally unique, so an unknown-workspace tombstone cannot collide.
pub(crate) fn deleted_note_ids(pool: &DbPool, workspace_id: &str) -> Result<Vec<String>, AppError> {
    let conn = pool.get().map_err(|e| AppError::Other(e.to_string()))?;
    let mut stmt = conn
        .prepare("SELECT DISTINCT note_id FROM deleted_notes WHERE workspace_id = ?1 OR workspace_id = ''")
        .map_err(|e| AppError::Other(e.to_string()))?;
    let rows = stmt
        .query_map(rusqlite::params![workspace_id], |row| {
            row.get::<_, String>(0)
        })
        .map_err(|e| AppError::Other(e.to_string()))?;
    let mut ids = Vec::new();
    for row in rows {
        ids.push(row.map_err(|e| AppError::Other(e.to_string()))?);
    }
    Ok(ids)
}

/// Clear tombstones for `note_ids` after their remote assets were confirmed
/// deleted.
pub(crate) fn clear_deleted_notes(pool: &DbPool, note_ids: &[String]) -> Result<(), AppError> {
    if note_ids.is_empty() {
        return Ok(());
    }
    let conn = pool.get().map_err(|e| AppError::Other(e.to_string()))?;
    let mut stmt = conn
        .prepare("DELETE FROM deleted_notes WHERE note_id = ?1")
        .map_err(|e| AppError::Other(e.to_string()))?;
    for id in note_ids {
        stmt.execute(rusqlite::params![id])
            .map_err(|e| AppError::Other(e.to_string()))?;
    }
    Ok(())
}

fn read_snapshot(pool: &DbPool, note_id: &str) -> Result<Option<(Vec<u8>, i64)>, AppError> {
    let conn = pool.get().map_err(|e| AppError::Other(e.to_string()))?;
    let mut stmt = conn
        .prepare("SELECT data, src_rowid FROM yjs_snapshots WHERE note_id = ?1")
        .map_err(|e| AppError::Other(e.to_string()))?;
    let row = stmt
        .query_row(rusqlite::params![note_id], |r| {
            Ok((r.get::<_, Vec<u8>>(0)?, r.get::<_, i64>(1)?))
        })
        .optional()
        .map_err(|e| AppError::Other(e.to_string()))?;
    Ok(row)
}

/// A snapshot is stale when any stored row has an `id` greater than the row id
/// watermark it covers. Row ids are monotonic, so this detects an append even
/// in the same wall-clock millisecond as the snapshot write (finding C3).
fn snapshot_is_stale(
    pool: &DbPool,
    note_id: &str,
    snapshot_src_rowid: i64,
) -> Result<bool, AppError> {
    let conn = pool.get().map_err(|e| AppError::Other(e.to_string()))?;
    let newest: Option<i64> = conn
        .query_row(
            "SELECT MAX(id) FROM note_content WHERE note_id = ?1",
            rusqlite::params![note_id],
            |r| r.get::<_, Option<i64>>(0),
        )
        .map_err(|e| AppError::Other(e.to_string()))?;
    Ok(newest.is_some_and(|id| id > snapshot_src_rowid))
}

fn write_snapshot(
    pool: &DbPool,
    note_id: &str,
    data: &[u8],
    src_rowid: i64,
    key: Option<[u8; 32]>,
) -> Result<(), AppError> {
    let stored = match key {
        Some(k) => encrypt_yjs_blob(&k, data)?,
        None => data.to_vec(),
    };
    let conn = pool.get().map_err(|e| AppError::Other(e.to_string()))?;
    conn.execute(
        "INSERT INTO yjs_snapshots (note_id, data, updated_at, src_rowid) VALUES (?1, ?2, ?3, ?4)
         ON CONFLICT(note_id) DO UPDATE SET data = ?2, updated_at = ?3, src_rowid = ?4",
        rusqlite::params![
            note_id,
            stored,
            chrono::Utc::now().timestamp_millis(),
            src_rowid
        ],
    )
    .map_err(|e| AppError::Other(e.to_string()))?;
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::{fs, path::PathBuf, time::SystemTime};

    fn unique_temp_dir(prefix: &str) -> PathBuf {
        let ts = SystemTime::now()
            .duration_since(SystemTime::UNIX_EPOCH)
            .expect("clock ok")
            .as_nanos();
        std::env::temp_dir().join(format!("{prefix}-{ts}-{}", std::process::id()))
    }

    #[test]
    fn open_pool_refuses_a_newer_schema() {
        // C-82: an older build opened a newer file and wrote it with its own
        // layout. A version this build does not know is refused instead.
        let root = unique_temp_dir("beaver-notes-db-newer");
        let _ = fs::create_dir_all(&root);
        let db_path = root.join("data.db");
        {
            let conn = rusqlite::Connection::open(&db_path).expect("open");
            conn.execute_batch(&format!(
                "CREATE TABLE kv (key TEXT PRIMARY KEY NOT NULL, value TEXT NOT NULL);
                 PRAGMA user_version = {};",
                SCHEMA_VERSION + 1
            ))
            .expect("seed");
        }

        let err = open_pool(&db_path).expect_err("a newer store must be refused");
        let message = err.to_string();
        assert!(message.contains("newer Beaver Notes"), "{message}");
        let _ = fs::remove_dir_all(&root);
    }

    #[test]
    fn open_pool_accepts_this_schema() {
        let root = unique_temp_dir("beaver-notes-db-current");
        let _ = fs::create_dir_all(&root);
        let db_path = root.join("data.db");
        open_pool(&db_path).expect("a store of this version opens");
        let _ = fs::remove_dir_all(&root);
    }

    #[test]
    fn open_pool_sets_busy_timeout() {
        let root = unique_temp_dir("beaver-notes-db-test");
        let _ = fs::create_dir_all(&root);
        let db_path = root.join("data.db");
        let pool = open_pool(&db_path).expect("pool");
        let conn = pool.get().expect("conn");
        let timeout: i64 = conn
            .query_row("PRAGMA busy_timeout", [], |row| row.get(0))
            .expect("pragma");
        assert_eq!(
            timeout, 5000,
            "busy_timeout must be set to avoid SQLITE_BUSY"
        );
        let _ = fs::remove_dir_all(&root);
    }

    /// Finding 9 residual: a database bricked by the pre-atomic migration code
    /// — the v3 `ADD COLUMN src_rowid` committed while `user_version` stayed at
    /// 2 — must self-heal on open instead of dying with "duplicate column
    /// name: src_rowid" forever.
    #[test]
    fn open_pool_self_heals_a_bricked_v3_migration() {
        let root = unique_temp_dir("beaver-notes-db-brick-v3");
        let _ = fs::create_dir_all(&root);
        let db_path = root.join("data.db");
        {
            let conn = rusqlite::Connection::open(&db_path).expect("open raw");
            conn.execute_batch(
                "CREATE TABLE kv (
                   key   TEXT PRIMARY KEY NOT NULL,
                   value TEXT NOT NULL
                 );
                 CREATE TABLE note_content (
                   id         INTEGER PRIMARY KEY AUTOINCREMENT,
                   note_id    TEXT NOT NULL,
                   data       BLOB NOT NULL,
                   device     TEXT NOT NULL DEFAULT '',
                   created_at INTEGER NOT NULL
                 );
                 CREATE TABLE yjs_snapshots (
                   note_id    TEXT PRIMARY KEY NOT NULL,
                   data       BLOB NOT NULL,
                   updated_at INTEGER NOT NULL,
                   src_rowid  INTEGER NOT NULL DEFAULT 0
                 );
                 CREATE TABLE deleted_notes (
                   note_id      TEXT NOT NULL,
                   workspace_id TEXT NOT NULL DEFAULT '',
                   deleted_at   INTEGER NOT NULL,
                   PRIMARY KEY (note_id, workspace_id)
                 );
                 INSERT INTO kv (key, value) VALUES ('note', '\"kept\"');
                 PRAGMA user_version = 2;",
            )
            .expect("bricked v3 schema");
        }

        let pool = open_pool(&db_path).expect("a bricked database must self-heal");
        let conn = pool.get().expect("conn");
        let version: i64 = conn
            .query_row("PRAGMA user_version", [], |row| row.get(0))
            .expect("user_version");
        assert_eq!(
            version, SCHEMA_VERSION,
            "the version stamp must land after the heal"
        );
        assert_eq!(
            db_get(&pool, "note", None).expect("get").as_deref(),
            Some("\"kept\""),
            "existing rows must survive the heal"
        );

        drop(pool);
        let _ = fs::remove_dir_all(&root);
    }

    #[test]
    fn workspace_has_notes_reads_without_writing() {
        let root = unique_temp_dir("beaver-notes-ws-notes");
        let _ = fs::create_dir_all(&root);
        let db_path = root.join("data.db");

        assert!(
            workspace_has_notes(&root.join("missing.db")),
            "a missing DB must keep the row visible"
        );

        let conn = rusqlite::Connection::open(&db_path).expect("open");
        conn.execute_batch(
            "CREATE TABLE yjs_snapshots (id TEXT); CREATE TABLE note_content (id TEXT);",
        )
        .expect("schema");
        assert!(
            !workspace_has_notes(&db_path),
            "an empty workspace is hidden"
        );

        conn.execute("INSERT INTO note_content (id) VALUES ('n1')", [])
            .expect("insert");
        assert!(workspace_has_notes(&db_path), "a note keeps the row");
        drop(conn);
        let _ = fs::remove_dir_all(&root);
    }

    fn test_pool(prefix: &str) -> (DbPool, PathBuf) {
        let root = unique_temp_dir(prefix);
        let _ = fs::create_dir_all(&root);
        let pool = open_pool(&root.join("data.db")).expect("pool");
        (pool, root)
    }

    #[test]
    fn reset_local_push_cursors_keeps_cloud_and_pull_state() {
        let (pool, root) = test_pool("beaver-notes-db-local-cursors");
        for key in [
            "sync:local:pushed:n1",
            "sync:local:wseq:n1",
            "sync:cloud:pushed:n1",
            "sync:local:ckpt:n1",
            "sync:local:seen:abc",
        ] {
            db_set(&pool, key, "7", None).expect("set");
        }

        assert_eq!(reset_local_push_cursors(&pool).expect("reset"), 2);
        assert!(db_get(&pool, "sync:local:pushed:n1", None)
            .expect("get")
            .is_none());
        assert!(db_get(&pool, "sync:local:wseq:n1", None)
            .expect("get")
            .is_none());
        assert!(db_get(&pool, "sync:cloud:pushed:n1", None)
            .expect("get")
            .is_some());
        assert!(db_get(&pool, "sync:local:ckpt:n1", None)
            .expect("get")
            .is_some());
        assert!(db_get(&pool, "sync:local:seen:abc", None)
            .expect("get")
            .is_some());
        let _ = fs::remove_dir_all(&root);
    }

    #[test]
    fn plaintext_row_readable_with_key() {
        let (pool, root) = test_pool("beaver-notes-db-plain-read");
        let original = b"plain yjs update bytes".to_vec();
        yjs_append(&pool, "n1", &original, "devA", None).expect("append");
        let rows = yjs_get_updates(&pool, "n1", Some([1u8; 32])).expect("read");
        assert_eq!(rows.len(), 1);
        assert_eq!(rows[0].1, original);
        let _ = fs::remove_dir_all(&root);
    }

    #[test]
    fn encrypted_row_roundtrips_and_fails_closed_without_key() {
        let (pool, root) = test_pool("beaver-notes-db-enc-roundtrip");
        let original = b"secret yjs update bytes".to_vec();
        yjs_append(&pool, "n1", &original, "devA", Some([2u8; 32])).expect("append");

        let conn = pool.get().expect("conn");
        let stored: Vec<u8> = conn
            .query_row(
                "SELECT data FROM note_content WHERE note_id = 'n1'",
                [],
                |r| r.get(0),
            )
            .expect("row");
        assert!(
            is_encrypted_yjs_blob(&stored),
            "row must carry BNY1 magic at rest"
        );

        let rows = yjs_get_updates(&pool, "n1", Some([2u8; 32])).expect("read");
        assert_eq!(rows.len(), 1);
        assert_eq!(rows[0].1, original);

        assert!(matches!(
            yjs_get_updates(&pool, "n1", None),
            Err(AppError::EncryptionLocked)
        ));
        let _ = fs::remove_dir_all(&root);
    }

    #[test]
    fn mixed_plaintext_and_encrypted_rows_coexist() {
        let (pool, root) = test_pool("beaver-notes-db-mixed");
        let first = b"pre-key local update".to_vec();
        let second = b"post-key synced update".to_vec();
        yjs_append(&pool, "n1", &first, "devB", None).expect("append plain");
        yjs_append(&pool, "n1", &second, "devB", Some([3u8; 32])).expect("append enc");

        let rows = yjs_get_updates(&pool, "n1", Some([3u8; 32])).expect("read");
        assert_eq!(rows.len(), 2, "both rows must survive a keyed read");
        assert_eq!(rows[0].1, first);
        assert_eq!(rows[1].1, second);
        let _ = fs::remove_dir_all(&root);
    }

    #[test]
    fn encrypted_rows_invalidate_cached_snapshot() {
        let (pool, root) = test_pool("beaver-notes-db-stale-enc");
        let key = [4u8; 32];
        write_snapshot(&pool, "meta", b"cached state", 0, Some(key)).expect("cache snapshot");
        let cached_rowid = latest_snapshot_src_rowid(&pool, "meta");

        yjs_append(&pool, "meta", b"second synced update", "devB", Some(key)).expect("append");

        assert!(
            snapshot_is_stale(&pool, "meta", cached_rowid).expect("stale"),
            "encrypted rows newer than the snapshot must mark it stale"
        );

        write_snapshot(&pool, "n2", b"cached state", 0, Some(key)).expect("cache snapshot 2");
        let cached_rowid2 = latest_snapshot_src_rowid(&pool, "n2");
        yjs_append(&pool, "n2", b"local update", "devA", None).expect("append plain");
        assert!(snapshot_is_stale(&pool, "n2", cached_rowid2).expect("stale plain"));
        let _ = fs::remove_dir_all(&root);
    }

    /// C3: an append in the *same wall-clock millisecond* as the snapshot write
    /// must not be masked by the cached snapshot. Freshness is a monotonic row
    /// id watermark, not `created_at > updated_at`.
    #[test]
    fn snapshot_freshness_detects_same_millisecond_append() {
        use crate::sync::merge::snapshot_covers_rows;
        let (pool, root) = test_pool("beaver-notes-db-same-ms");
        let key = [4u8; 32];
        yjs_append(&pool, "n1", &seed_update("a"), "devA", Some(key)).expect("append a");
        let first = yjs_get_snapshot(&pool, "n1", Some(key)).expect("snapshot 1");
        assert!(!first.is_empty());

        yjs_append(&pool, "n1", &seed_update("b"), "devA", Some(key)).expect("append b");
        // Align the second row onto the cached snapshot's millisecond so the old
        // `MAX(created_at) > updated_at` check reads it as fresh.
        let snap_ms = latest_snapshot_updated_at(&pool, "n1");
        {
            let conn = pool.get().expect("conn");
            conn.execute(
                "UPDATE note_content SET created_at = ?1 \
                 WHERE note_id = 'n1' \
                   AND id = (SELECT MAX(id) FROM note_content WHERE note_id = 'n1')",
                rusqlite::params![snap_ms],
            )
            .expect("align created_at");
        }

        let snapshot = yjs_get_snapshot(&pool, "n1", Some(key)).expect("snapshot 2");
        let rows: Vec<Vec<u8>> = yjs_get_updates(&pool, "n1", Some(key))
            .expect("rows")
            .into_iter()
            .map(|(_, b)| b)
            .collect();
        assert!(
            snapshot_covers_rows(&snapshot, &rows),
            "snapshot must include the same-millisecond append (finding C3)"
        );
        let _ = fs::remove_dir_all(&root);
    }

    #[test]
    fn kv_encrypted_roundtrip_and_fails_closed_without_key() {
        let (pool, root) = test_pool("beaver-notes-db-kv-enc");
        let key = [9u8; 32];
        db_set(&pool, "autoUpdateEnabled", "true", Some(key)).expect("set");

        let conn = pool.get().expect("conn");
        let stored: Vec<u8> = conn
            .query_row(
                "SELECT value FROM kv WHERE key = 'autoUpdateEnabled'",
                [],
                |r| r.get(0),
            )
            .expect("row");
        assert!(
            is_encrypted_yjs_blob(&stored),
            "kv value must carry BNY1 magic at rest"
        );

        assert_eq!(
            db_get(&pool, "autoUpdateEnabled", Some(key)).expect("get"),
            Some("true".to_string())
        );
        assert!(matches!(
            db_get(&pool, "autoUpdateEnabled", None),
            Err(AppError::EncryptionLocked)
        ));
        let _ = fs::remove_dir_all(&root);
    }

    #[test]
    fn kv_plaintext_rows_stay_readable() {
        let (pool, root) = test_pool("beaver-notes-db-kv-plain");
        db_set(&pool, "legacy", "{\"a\":1}", None).expect("set plain");
        assert_eq!(
            db_get(&pool, "legacy", None).expect("get"),
            Some("{\"a\":1}".to_string())
        );
        assert_eq!(
            db_get(&pool, "legacy", Some([8u8; 32])).expect("get keyed"),
            Some("{\"a\":1}".to_string())
        );

        let all = db_all(&pool, None).expect("all");
        assert_eq!(all.get("legacy"), Some(&serde_json::json!({"a": 1})));
        let _ = fs::remove_dir_all(&root);
    }

    #[test]
    fn kv_bulk_ops_roundtrip_encrypted() {
        let (pool, root) = test_pool("beaver-notes-db-kv-bulk");
        let key = [10u8; 32];

        let mut map = Map::new();
        map.insert("labels".to_string(), serde_json::json!(["red", "blue"]));
        map.insert(
            "labelColors".to_string(),
            serde_json::json!({"red": "#f00"}),
        );
        db_replace_all(&pool, map, Some(key)).expect("replace");

        let conn = pool.get().expect("conn");
        let mut stmt = conn.prepare("SELECT value FROM kv").expect("stmt");
        let values: Vec<Vec<u8>> = stmt
            .query_map([], |r| r.get(0))
            .expect("q")
            .map(|r| r.expect("row"))
            .collect();
        assert_eq!(values.len(), 2);
        assert!(
            values.iter().all(|v| is_encrypted_yjs_blob(v)),
            "every bulk-written row must be encrypted at rest"
        );
        drop(stmt);

        let all = db_all(&pool, Some(key)).expect("all");
        assert_eq!(all.get("labels"), Some(&serde_json::json!(["red", "blue"])));

        let mut upserts = Map::new();
        upserts.insert("labels".to_string(), serde_json::json!(["green"]));
        db_apply_diff(&pool, &upserts, &["labelColors".to_string()], Some(key)).expect("diff");

        let all = db_all(&pool, Some(key)).expect("all after diff");
        assert_eq!(all.get("labels"), Some(&serde_json::json!(["green"])));
        assert!(!all.contains_key("labelColors"));
        let _ = fs::remove_dir_all(&root);
    }

    fn latest_snapshot_updated_at(pool: &DbPool, note_id: &str) -> i64 {
        let conn = pool.get().expect("conn");
        conn.query_row(
            "SELECT updated_at FROM yjs_snapshots WHERE note_id = ?1",
            rusqlite::params![note_id],
            |r| r.get(0),
        )
        .expect("snapshot row")
    }

    fn latest_snapshot_src_rowid(pool: &DbPool, note_id: &str) -> i64 {
        let conn = pool.get().expect("conn");
        conn.query_row(
            "SELECT src_rowid FROM yjs_snapshots WHERE note_id = ?1",
            rusqlite::params![note_id],
            |r| r.get(0),
        )
        .expect("snapshot row")
    }

    fn seed_update(text: &str) -> Vec<u8> {
        use yrs::{Doc, ReadTxn, StateVector, Text, Transact};
        let doc = Doc::new();
        let t = doc.get_or_insert_text("t");
        let mut txn = doc.transact_mut();
        t.insert(&mut txn, 0, text);
        txn.encode_state_as_update_v1(&StateVector::default())
    }

    #[test]
    fn compact_refuses_non_covering_snapshot() {
        let (pool, root) = test_pool("beaver-notes-db-compact-guard");
        let a = seed_update("hello");
        let b = seed_update("world");
        yjs_append(&pool, "n1", &a, "devA", None).expect("append a");
        yjs_append(&pool, "n1", &b, "devB", None).expect("append b");

        assert!(
            yjs_compact(&pool, "n1", &a, None).is_err(),
            "partial snapshot must not replace full history"
        );
        let rows = yjs_get_updates(&pool, "n1", None).expect("read");
        assert_eq!(rows.len(), 2, "refused compact must leave rows untouched");
        let _ = fs::remove_dir_all(&root);
    }

    #[test]
    fn compact_accepts_covering_snapshot() {
        use yrs::updates::decoder::Decode;
        use yrs::{Doc, ReadTxn, StateVector, Transact};
        let (pool, root) = test_pool("beaver-notes-db-compact-ok");
        let a = seed_update("hello");
        let b = seed_update("world");
        yjs_append(&pool, "n1", &a, "devA", None).expect("append a");
        yjs_append(&pool, "n1", &b, "devB", None).expect("append b");

        let doc = Doc::new();
        let mut txn = doc.transact_mut();
        txn.apply_update(yrs::Update::decode_v1(&a).expect("decode a"))
            .expect("apply a");
        txn.apply_update(yrs::Update::decode_v1(&b).expect("decode b"))
            .expect("apply b");
        let full = txn.encode_state_as_update_v1(&StateVector::default());

        yjs_compact(&pool, "n1", &full, None).expect("covering compact");
        let rows = yjs_get_updates(&pool, "n1", None).expect("read");
        assert_eq!(rows.len(), 1, "covering compact folds history into one row");
        let _ = fs::remove_dir_all(&root);
    }

    /// The chunk index proves freshness with this counter, so it must move
    /// exactly when the stored content changes — and never when compaction
    /// folds the rows into an equivalent snapshot.
    #[test]
    fn content_version_tracks_appends_but_not_compaction() {
        use yrs::updates::decoder::Decode;
        use yrs::{Doc, ReadTxn, StateVector, Transact};
        let (pool, root) = test_pool("beaver-notes-db-content-version");
        assert_eq!(yjs_content_version(&pool, "n1").expect("unknown note"), 0);

        let a = seed_update("hello");
        yjs_append(&pool, "n1", &a, "devA", None).expect("append a");
        assert_eq!(yjs_content_version(&pool, "n1").expect("after append"), 1);

        let doc = Doc::new();
        let mut txn = doc.transact_mut();
        txn.apply_update(yrs::Update::decode_v1(&a).expect("decode a"))
            .expect("apply a");
        let full = txn.encode_state_as_update_v1(&StateVector::default());
        yjs_compact(&pool, "n1", &full, None).expect("covering compact");
        assert_eq!(
            yjs_content_version(&pool, "n1").expect("after compact"),
            1,
            "compaction preserves the content, so the version must not move"
        );

        let b = seed_update("world");
        yjs_append(&pool, "n1", &b, "devB", None).expect("append b");
        assert_eq!(
            yjs_content_version(&pool, "n1").expect("after second append"),
            2
        );

        // The batch append path bumps the version as well.
        let ids = vec!["n2".to_string()];
        let updates = vec![seed_update("batch")];
        let devices = vec!["devA".to_string()];
        yjs_append_batch(&pool, &ids, &updates, &devices, None).expect("batch append");
        assert_eq!(yjs_content_version(&pool, "n2").expect("batch note"), 1);
        let _ = fs::remove_dir_all(&root);
    }

    /// Regression: `yjs_compact_batch` used to skip undecodable rows while
    /// reading, then DELETE every row and re-insert only the survivors —
    /// silently erasing a row it could not decrypt. The in-transaction count
    /// guard must refuse instead.
    #[test]
    fn compact_batch_refuses_when_a_row_fails_to_decode() {
        let (pool, root) = test_pool("beaver-notes-db-compact-batch-guard");
        let key = [7u8; 32];
        let foreign = [8u8; 32];
        yjs_append(&pool, "n1", &seed_update("good"), "devA", Some(key)).expect("append good");
        yjs_append(&pool, "n1", b"foreign bytes", "devB", Some(foreign)).expect("append foreign");

        assert!(
            yjs_compact_batch(&pool, "n1", Some(key)).is_err(),
            "an undecodable row must abort batch compaction, never be erased"
        );
        assert_eq!(
            yjs_row_count(&pool, "n1").expect("count"),
            2,
            "refused compact must leave every row in place"
        );
        let _ = fs::remove_dir_all(&root);
    }

    #[test]
    fn reencrypt_payloads_for_key_roundtrips_encrypted_rows() {
        let (pool, root) = test_pool("beaver-notes-db-reencrypt");
        let old = [7u8; 32];
        let new = [9u8; 32];
        let note = b"note bytes".to_vec();
        let snap_plain = b"snapshot bytes".to_vec();

        yjs_append(&pool, "n1", &note, "devA", Some(old)).expect("append");
        {
            let conn = pool.get().expect("conn");
            conn.execute(
                "INSERT INTO kv (key, value) VALUES (?1, ?2)",
                rusqlite::params![
                    "ae:4:notes.demo",
                    seal_kv_value("{\"a\":1}", Some(old)).expect("seal")
                ],
            )
            .expect("kv insert");
            conn.execute(
                "INSERT INTO yjs_snapshots (note_id, data, updated_at) VALUES (?1, ?2, ?3)",
                rusqlite::params![
                    "n1",
                    encrypt_yjs_blob(&old, &snap_plain).expect("snap enc"),
                    1i64
                ],
            )
            .expect("snapshot insert");
        }

        let migrated = reencrypt_payloads_for_key(&pool, &old, &new, None).expect("migrate");
        assert_eq!(migrated, 3, "kv + note_content + yjs_snapshots");

        let rows = yjs_get_updates(&pool, "n1", Some(new)).expect("read new");
        assert_eq!(rows.len(), 1);
        assert_eq!(rows[0].1, note);

        let conn = pool.get().expect("conn");
        let kv: Vec<u8> = conn
            .query_row(
                "SELECT value FROM kv WHERE key = 'ae:4:notes.demo'",
                [],
                |r| r.get(0),
            )
            .expect("kv row");
        assert_eq!(open_kv_value(kv, Some(new)).expect("open new"), "{\"a\":1}");

        let snap: Vec<u8> = conn
            .query_row(
                "SELECT data FROM yjs_snapshots WHERE note_id = 'n1'",
                [],
                |r| r.get(0),
            )
            .expect("snap row");
        assert_eq!(decrypt_yjs_blob(&new, &snap).expect("snap new"), snap_plain);
        assert!(
            decrypt_yjs_blob(&old, &snap).is_err(),
            "old key must no longer decrypt migrated rows"
        );

        let _ = fs::remove_dir_all(&root);
    }

    #[test]
    fn reencrypt_payloads_for_key_skips_rows_from_other_keys() {
        let (pool, root) = test_pool("beaver-notes-db-reencrypt-skip");
        let old = [7u8; 32];
        let new = [9u8; 32];
        let foreign = [3u8; 32];
        let foreign_plain = b"foreign bytes".to_vec();

        yjs_append(&pool, "n1", b"old bytes", "devA", Some(old)).expect("append old");
        yjs_append(&pool, "n2", &foreign_plain, "devA", Some(foreign)).expect("append foreign");

        let migrated = reencrypt_payloads_for_key(&pool, &old, &new, None).expect("migrate");
        assert_eq!(
            migrated, 1,
            "only the row encrypted under old_key is rewritten"
        );

        let foreign_rows = yjs_get_updates(&pool, "n2", Some(foreign)).expect("read foreign");
        assert_eq!(foreign_rows.len(), 1, "foreign row must be left intact");
        assert_eq!(foreign_rows[0].1, foreign_plain);

        let old_rows = yjs_get_updates(&pool, "n1", Some(new)).expect("read new");
        assert_eq!(old_rows.len(), 1);

        let _ = fs::remove_dir_all(&root);
    }

    #[test]
    fn reencrypt_payloads_for_key_noop_when_keys_equal() {
        let (pool, root) = test_pool("beaver-notes-db-reencrypt-noop");
        let key = [5u8; 32];

        yjs_append(&pool, "n1", b"bytes", "devA", Some(key)).expect("append");

        assert_eq!(
            reencrypt_payloads_for_key(&pool, &key, &key, None).expect("migrate"),
            0
        );
        let rows = yjs_get_updates(&pool, "n1", Some(key)).expect("read");
        assert_eq!(rows.len(), 1);

        let _ = fs::remove_dir_all(&root);
    }

    fn activity_entry(id: &str, note: &str, at: i64) -> ActivityEntry {
        ActivityEntry {
            id: id.into(),
            note_id: note.into(),
            actor_id: Some("u1".into()),
            actor_label: "Alice".into(),
            kind: "insert".into(),
            summary: format!("text {id}"),
            at,
            anchor_hint: Some(format!("text {id}")),
        }
    }

    #[test]
    fn activity_list_returns_newest_first() {
        let (pool, root) = test_pool("beaver-notes-activity-order");
        activity_append(
            &pool,
            &[
                activity_entry("a", "n1", 100),
                activity_entry("b", "n1", 300),
                activity_entry("c", "n1", 200),
            ],
        )
        .expect("append");

        let rows = activity_list(&pool, "n1", 50, None).expect("list");
        let ids: Vec<&str> = rows.iter().map(|r| r.id.as_str()).collect();
        assert_eq!(ids, vec!["b", "c", "a"], "newest first");

        let _ = fs::remove_dir_all(&root);
    }

    #[test]
    fn activity_list_is_scoped_to_the_note() {
        let (pool, root) = test_pool("beaver-notes-activity-per-note");
        activity_append(
            &pool,
            &[activity_entry("a", "n1", 10), activity_entry("b", "n2", 20)],
        )
        .expect("append");

        let rows = activity_list(&pool, "n1", 50, None).expect("list n1");
        assert_eq!(rows.len(), 1);
        assert_eq!(rows[0].note_id, "n1");

        let _ = fs::remove_dir_all(&root);
    }

    #[test]
    fn activity_list_honours_limit_and_before_cursor() {
        let (pool, root) = test_pool("beaver-notes-activity-cursor");
        let entries: Vec<ActivityEntry> = (0..5)
            .map(|i| activity_entry(&format!("e{i}"), "n1", 100 + i as i64))
            .collect();
        activity_append(&pool, &entries).expect("append");

        let first_page = activity_list(&pool, "n1", 2, None).expect("page 1");
        assert_eq!(first_page.len(), 2);
        assert_eq!(first_page[0].id, "e4");
        assert_eq!(first_page[1].id, "e3");

        let second_page = activity_list(&pool, "n1", 2, Some(first_page[1].at)).expect("page 2");
        assert_eq!(second_page[0].id, "e2");

        let _ = fs::remove_dir_all(&root);
    }

    #[test]
    fn activity_append_dedupes_by_id() {
        let (pool, root) = test_pool("beaver-notes-activity-dedupe");
        activity_append(&pool, &[activity_entry("same", "n1", 10)]).expect("append");
        activity_append(&pool, &[activity_entry("same", "n1", 10)]).expect("append again");

        let rows = activity_list(&pool, "n1", 50, None).expect("list");
        assert_eq!(rows.len(), 1, "same id must merge, not duplicate");

        let _ = fs::remove_dir_all(&root);
    }

    #[test]
    fn activity_append_prunes_oldest_past_the_cap() {
        let (pool, root) = test_pool("beaver-notes-activity-cap");
        let total = ACTIVITY_LOG_MAX_PER_NOTE + 5;
        let entries: Vec<ActivityEntry> = (0..total)
            .map(|i| activity_entry(&format!("e{i:04}"), "n1", i as i64))
            .collect();
        activity_append(&pool, &entries).expect("append");

        let rows = activity_list(&pool, "n1", 10_000, None).expect("list");
        assert_eq!(rows.len(), ACTIVITY_LOG_MAX_PER_NOTE, "cap enforced");
        assert_eq!(rows[0].id, format!("e{:04}", total - 1), "newest kept");
        assert_eq!(
            rows.last().unwrap().id,
            format!("e{:04}", 5),
            "oldest dropped"
        );

        // Another note's rows are never pruned by this note's activity.
        activity_append(&pool, &[activity_entry("keep", "n2", 1)]).expect("append n2");
        let other = activity_list(&pool, "n2", 10_000, None).expect("list n2");
        assert_eq!(other.len(), 1);

        let _ = fs::remove_dir_all(&root);
    }

    #[test]
    fn link_edges_replace_per_note_and_survive_a_reopen() {
        let root = unique_temp_dir("beaver-notes-links");
        let _ = fs::create_dir_all(&root);
        let db_path = root.join("data.db");
        {
            let pool = open_pool(&db_path).expect("pool");
            links_replace(&pool, "src-a", &["t1".to_string(), "t2".to_string()]).expect("edges a");
            links_replace(&pool, "src-b", &["t2".to_string()]).expect("edges b");
            let mut all = links_all(&pool).expect("all");
            all.sort();
            assert_eq!(
                all,
                vec![
                    ("src-a".to_string(), "t1".to_string()),
                    ("src-a".to_string(), "t2".to_string()),
                    ("src-b".to_string(), "t2".to_string()),
                ]
            );

            // A save replaces only that note's edges; the other note keeps its own.
            links_replace(&pool, "src-a", &["t2".to_string()]).expect("replace a");
            let mut after = links_all(&pool).expect("all");
            after.sort();
            assert_eq!(
                after,
                vec![
                    ("src-a".to_string(), "t2".to_string()),
                    ("src-b".to_string(), "t2".to_string()),
                ]
            );

            // Emptying a note drops its edges, and a self-link is not an edge.
            links_replace(&pool, "src-a", &[]).expect("clear a");
            links_replace(&pool, "src-c", &["src-c".to_string()]).expect("self");
            let cleared = links_all(&pool).expect("all");
            assert_eq!(cleared, vec![("src-b".to_string(), "t2".to_string())]);
        }

        // Rows are durable: the old whole-graph blob was only written on load.
        let pool = open_pool(&db_path).expect("reopen");
        assert_eq!(
            links_all(&pool).expect("after reopen"),
            vec![("src-b".to_string(), "t2".to_string())]
        );
        let _ = fs::remove_dir_all(&root);
    }

    #[test]
    fn activity_clear_removes_only_that_note() {
        let (pool, root) = test_pool("beaver-notes-activity-clear");
        activity_append(
            &pool,
            &[activity_entry("a", "n1", 10), activity_entry("b", "n2", 20)],
        )
        .expect("append");

        activity_clear(&pool, "n1").expect("clear");

        assert!(activity_list(&pool, "n1", 50, None).expect("n1").is_empty());
        assert_eq!(
            activity_list(&pool, "n2", 50, None).expect("n2").len(),
            1,
            "other notes untouched"
        );

        let _ = fs::remove_dir_all(&root);
    }
}
