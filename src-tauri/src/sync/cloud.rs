use std::collections::{HashMap, HashSet};

use base64::{engine::general_purpose::STANDARD as BASE64, Engine as _};
use serde::{Deserialize, Serialize};
use tauri::{AppHandle, Manager};

use super::local::{get_or_create_device_id, parse_commit_filename};
use super::merge::refresh_vector;
use crate::db::{self, DbPool};
use crate::shared::{
    aead_decrypt_bytes, aead_decrypt_json, aead_encrypt_bytes, current_app_key, data_pool,
    decrypt_yjs_blob, write_barrier, AppError, AppState, SyncEnvelope, PROTOCOL_VERSION,
    SHARED_PAYLOAD_VERSION, SYNC_PAYLOAD_VERSION,
};

/// Server caps mirrored from the JS cloud path (`remote-yjs.js`):
/// `/yjs/push-batch` rejects more than 50 items or ~5MB per request.
pub(crate) const MAX_BATCH_ITEMS: usize = 50;
pub(crate) const MAX_BATCH_BODY_BYTES: usize = 5 * 1024 * 1024;
/// Per-note pull page size, mirroring JS `pullUpdates` (`limit = 500`).
const PULL_LIMIT: i64 = 500;
const PULL_MAX_PAGES: usize = 20;
const PUSH_TIMEOUT_SECS: u64 = 60;
/// Mirrors JS `DEFAULT_API_URL` (`lib/api/client.js`); the JS account store
/// passes its own `serverUrl`, this is only the fallback.
pub(crate) const DEFAULT_API_URL: &str = "https://api.beavernotes.com";
/// Informational device label header; the `X-Device-Id` identity header below
/// carries the same kv-persisted id Task 2 writes into `~~` filenames.
const DEVICE_LABEL: &str = "Beaver Notes (Rust)";
/// `Meta` doc id, applied before note updates like the JS pull path.
pub(crate) const META_DOC_ID: &str = "meta";

/// Typed sync failure. Gates surface these as `sync:status` strings
/// (see `status_str`); only unexpected failures become `AppError`.
#[derive(Debug, Clone, Serialize, specta::Type)]
#[serde(rename_all = "camelCase")]
pub(crate) enum SyncError {
    Locked,
    DecryptFailed,
    Offline,
    ICloudPending,
    Throttled,
    /// A single update is larger than the server's per-chunk body cap. The row
    /// was never stored, so its push cursor must not move: this is a gate, not a
    /// skip, and it is retried after the note shrinks.
    ItemTooLarge,
    /// The server answered 403: the credential is fine, this device simply may
    /// not sync this workspace (a viewer, or no longer a member). Kept separate
    /// from `Unauthorized` so the banner never asks a permitted user to sign in.
    Forbidden,
    /// The server answered 403 `sso_required`: the account or workspace requires
    /// single sign-on, so re-authenticating with a password/passkey cannot help.
    SsoRequired,
    /// The server answered 402: the workspace's owner has no cloud storage on
    /// their plan. Retrying can never succeed, so this must not become a
    /// throttle loop; the user has to upgrade.
    PlanUpgradeRequired,
    /// The server answered 507: the workspace (or account) is over its storage
    /// quota. It is a 5xx, so the catch-all read it as a throttle and told the
    /// user "Server is busy — retrying shortly" while retrying forever; the
    /// owner has to free space or upgrade.
    StorageFull,
    /// The server answered 409 `sync_not_initialized`: journal writes are
    /// refused until the owner device finishes seeding this workspace.
    /// Transient on member devices (the owner's first tick resolves it);
    /// retrying next tick is correct, a fatal banner is not.
    NotInitialized,
}

impl SyncError {
    pub(crate) fn status_str(&self) -> &'static str {
        match self {
            SyncError::Locked => "unlock-required",
            SyncError::DecryptFailed => "decrypt-failed",
            SyncError::Offline => "offline",
            SyncError::ICloudPending => "pending-icloud",
            SyncError::Throttled => "throttled",
            SyncError::ItemTooLarge => "item-too-large",
            SyncError::Forbidden => "forbidden",
            SyncError::SsoRequired => "sso-required",
            SyncError::PlanUpgradeRequired => "plan-upgrade-required",
            SyncError::StorageFull => "storage-full",
            SyncError::NotInitialized => "not-initialized",
        }
    }
}

impl std::fmt::Display for SyncError {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.write_str(self.status_str())
    }
}

impl From<SyncError> for AppError {
    fn from(e: SyncError) -> Self {
        AppError::Other(format!("sync: {}", e.status_str()))
    }
}

/// Cloud cycle failure: typed gates, auth signal (stop pushing until the
/// identity inputs change), or an unexpected fatal error.
pub(crate) enum CloudFail {
    Typed(SyncError),
    Unauthorized,
    Fatal(AppError),
}

impl From<AppError> for CloudFail {
    fn from(e: AppError) -> Self {
        CloudFail::Fatal(e)
    }
}

/// Status payload returned by `sync_tick` and emitted as `sync:status`.
/// Field shapes mirror the JS engine emits (`engine.js`).
#[derive(Clone, Default, Serialize, specta::Type)]
#[serde(rename_all = "camelCase")]
pub(crate) struct SyncStatus {
    pub(crate) status: String,
    pub(crate) pushed: u64,
    pub(crate) pulled: u64,
    pub(crate) pending_icloud: u64,
    pub(crate) note_ids: Vec<String>,
}

impl SyncStatus {
    pub(crate) fn with_status(status: &str) -> Self {
        Self {
            status: status.to_string(),
            ..Default::default()
        }
    }
}

pub(crate) struct PullOutcome {
    pub(crate) pulled: u64,
    pub(crate) applied: Vec<String>,
    /// Notes whose pull cursor was behind a compacted snapshot; the caller must
    /// bootstrap those snapshots (journal rows they missed were reclaimed).
    pub(crate) stale_notes: Vec<String>,
    /// Coverage checkpoint of the snapshot each stale note must settle to
    /// after a successful bootstrap (prevents a perpetual re-bootstrap loop).
    pub(crate) stale_coverage: HashMap<String, serde_json::Value>,
}

pub(crate) struct PushOutcome {
    pub(crate) pushed: u64,
    pub(crate) unauthorized: bool,
    /// Note ids from the chunks the server accepted, in first-seen order and
    /// deduplicated. Empty when nothing was sent.
    pub(crate) note_ids: Vec<String>,
}

impl PushOutcome {
    /// Whether a `sync:pushed` event should fire: at least one update pushed
    /// and a concrete note id to report.
    pub(crate) fn has_pushed(&self) -> bool {
        self.pushed > 0 && !self.note_ids.is_empty()
    }
}

/// Split per-item byte sizes into `(start, end)` ranges honouring the 50-item /
/// 5MB server caps. A single item larger than the byte budget is isolated in its
/// own range (it cannot be split further), so the push path can report that one
/// item instead of aborting the whole cycle (finding C6).
pub(crate) fn chunk_sizes(sizes: &[usize]) -> Vec<(usize, usize)> {
    let mut chunks = Vec::new();
    let mut start = 0usize;
    let mut bytes = 0usize;
    for (i, &size) in sizes.iter().enumerate() {
        if i > start && (bytes + size > MAX_BATCH_BODY_BYTES || i - start >= MAX_BATCH_ITEMS) {
            chunks.push((start, i));
            start = i;
            bytes = 0;
        }
        bytes += size;
    }
    if start < sizes.len() {
        chunks.push((start, sizes.len()));
    }
    chunks
}

/// True when bytes are a decodable v1 yjs update. Authentic-but-corrupt
/// payloads (decrypt fine, fail to parse) are treated as failed rows so their
/// note's checkpoint is held rather than silently marked covered (finding C11).
fn is_decodable_update(bytes: &[u8]) -> bool {
    !bytes.is_empty() && y_octo::Update::decode_v1(bytes).is_ok()
}

/// Dirty rows plus the per-note high-water marks advanced on ack.
type DirtyBatch = (Vec<PushItem>, HashMap<String, (i64, u64)>);

fn ckpt_key(note_id: &str) -> String {
    format!("sync:cloud:ckpt:{note_id}")
}

pub(crate) fn hold_key(note_id: &str) -> String {
    format!("sync:hold:{note_id}")
}

pub(crate) fn gap_key(note_id: &str) -> String {
    format!("sync:cloud:gap:{note_id}")
}

/// Move a note's server checkpoint past the page that was just pulled.
///
/// Holding the checkpoint behind a single undecryptable row freezes every later
/// row of that doc — the meta doc stayed 24 rows behind and the workspace never
/// hydrated. So an undecryptable row is skipped, and the note is marked as
/// having a gap: `breach` lets a later key registration rewind and re-pull, and
/// `gap` makes the scheduler heal the doc from a compaction snapshot.
fn settle_checkpoint(
    pool: &DbPool,
    note: &str,
    cp: &serde_json::Value,
    fully: bool,
) -> Result<(), CloudFail> {
    db::db_set(pool, &ckpt_key(note), &cp.to_string(), None)?;
    clear_hold(pool, note);
    if !fully {
        let _ = db::db_set(pool, &breach_key(note), "1", None);
        let _ = db::db_set(pool, &gap_key(note), "1", None);
        crate::rs_log!(
            "[sync::cloud] note {note}: skipped undecryptable row(s); gap recorded, snapshot heal queued"
        );
    } else {
        // Do NOT clear the gap/breach here: `fully` only describes this page,
        // so a clean later page would erase the heal owed for rows an earlier
        // page had to skip. `heal_gaps` clears the gap once it actually applies
        // (F33b).
    }
    Ok(())
}

fn clear_hold(pool: &DbPool, note: &str) {
    let _ = db::db_delete(pool, &hold_key(note));
    let _ = db::db_delete(pool, &breach_key(note));
}

fn keyids_key(note_id: &str) -> String {
    format!("sync:keyids:{note_id}")
}

fn breach_key(note_id: &str) -> String {
    format!("sync:breach:{note_id}")
}

// Tombstone recording the fingerprint a one-time recovery reset already fired
// for, so re-registered identical rings cannot re-arm the recovery branch.
fn fired_key(note_id: &str) -> String {
    format!("sync:ringfired:{note_id}")
}

/// Stable fingerprint of a note's shared-key ring, sorted so any permutation
/// hashes to the same value: a re-registration of an unchanged ring must not
/// reset a checkpoint.
fn ring_fingerprint(ring: &[[u8; 32]]) -> String {
    use sha2::{Digest, Sha256};
    let mut sorted: Vec<&[u8; 32]> = ring.iter().collect();
    sorted.sort_unstable();
    let mut hasher = Sha256::new();
    for key in sorted {
        hasher.update(key);
    }
    hex::encode(hasher.finalize())
}

fn seal_key_fingerprint(key: &[u8; 32]) -> String {
    use sha2::{Digest, Sha256};
    hex::encode(Sha256::digest(key))
}

fn sealkey_key(note_id: &str) -> String {
    format!("sync:cloud:sealkey:{note_id}")
}

/// Called when a note's shared-key ring is (re)registered (`sync_register_shared_key`):
/// a ring that differs from the last known fingerprint — or a first registration
/// arriving after a hold breach advanced this note past undecryptable rows —
/// deletes the note's server checkpoint (and hold state) so the next pull
/// re-fetches the rows that were skipped while no key could decrypt them.
/// The server rows are never deleted; they re-deliver once the missing key is
/// registered.
pub(crate) fn reset_checkpoint_on_ring_change(
    pool: &DbPool,
    note: &str,
    ring: &[[u8; 32]],
) -> Result<(), AppError> {
    let fingerprint = ring_fingerprint(ring);
    let stored = db::db_get(pool, &keyids_key(note), None)?;
    db::db_set(pool, &keyids_key(note), &fingerprint, None)?;
    // Rows this device already pushed were sealed with one ring key. Peers
    // try every ring key when decrypting, so a head change alone is harmless
    // (the sealed key is still in the ring). Only when the sealed-with key
    // has left the ring (evicted past the cap / replaced outright) can peers
    // fail to open our rows — then rewind so the next push re-seals them.
    // Head comparison churned here: the two registration paths hand the same
    // set in different orders, flip-flopping the head every sweep.
    let sealed_orphaned = match db::db_get(pool, &sealkey_key(note), None)? {
        Some(sealed) => !ring.iter().any(|k| seal_key_fingerprint(k) == sealed),
        None => false,
    };
    if !sealed_orphaned && stored.as_deref() == Some(fingerprint.as_str()) {
        // Unchanged ring: no reset, ever. A breach marker alone must not re-fire
        // this — two registration paths hand slightly different rings for the
        // same note, and a breach-triggered reset per sweep turned every
        // workspace load into a re-pull loop that churned note docs empty.
        return Ok(());
    }
    if stored.is_none() && !sealed_orphaned {
        // First-ever registration. Routine: nothing to recover, and a reset here
        // would re-pull the workspace every boot. EXCEPT the recovery case: this
        // device already held rows it could not open (a hold breach advanced the
        // checkpoint), and the ring just landed its first key. Without a rewind
        // the already-advanced checkpoint never re-delivers those rows (PR-3
        // skipped them permanently). Capped by the ringfired tombstone so a
        // still-undecryptable breach cannot re-arm this on every sweep.
        let breached = db::db_get(pool, &breach_key(note), None)?.is_some();
        let already_fired =
            db::db_get(pool, &fired_key(note), None)?.as_deref() == Some(fingerprint.as_str());
        if !breached || already_fired {
            return Ok(());
        }
    }
    let _ = db::db_set(pool, &fired_key(note), &fingerprint, None);
    for key in [ckpt_key(note), hold_key(note), breach_key(note)] {
        let _ = db::db_delete(pool, &key);
    }
    // Rows this device already pushed are sealed under the ring this change
    // replaced, so peers holding only the new ring cannot open them. Rewind the
    // push cursor: the next push re-seals every locally authored row under the
    // new ring head (rows pulled from peers stay `remote:` and are skipped).
    // `wseq_key` is deliberately NOT reset — the server dedupes rows on
    // (note, device, clock), so reusing sequence numbers would make the rewrite
    // a silent no-op.
    let _ = db::db_delete(pool, &pushed_key(note));
    // The cached snapshot was sealed with the key this change replaced, so it
    // can never be opened again and bootstrap retries it forever. Drop it; the
    // re-pull rebuilds the doc and the compactor re-snapshots under the new key.
    let _ = db::yjs_drop_snapshot(pool, note);
    // A snapshot that failed under the old ring is not dead under the new one:
    // clear the marker so the next pass can open it (otherwise an equal
    // timestamp blocks it forever).
    let _ = db::db_delete(pool, &super::bootstrap::dead_key(note));
    crate::rs_log!("[sync::cloud] note {note}: shared keys changed, checkpoint + push rewound");
    Ok(())
}

fn pushed_key(note_id: &str) -> String {
    format!("sync:cloud:pushed:{note_id}")
}

fn wseq_key(note_id: &str) -> String {
    format!("sync:cloud:wseq:{note_id}")
}

/// Local-state probe for the scheduler's cloud seed/bootstrap decision.
/// Returns `(has_notes, has_checkpoints)`:
/// - `has_notes`: at least one non-meta `note_content` row exists locally
///   (something this device could seed the cloud with).
/// - `has_checkpoints`: this device stored a server pull checkpoint, i.e. it
///   has already pulled this workspace and does not need snapshot bootstrap.
pub(crate) fn local_cloud_flags(pool: &DbPool) -> Result<(bool, bool), AppError> {
    let conn = pool.get().map_err(|e| AppError::Other(e.to_string()))?;
    let notes: i64 = conn
        .query_row(
            "SELECT COUNT(*) FROM note_content WHERE note_id != ?1",
            rusqlite::params![META_DOC_ID],
            |row| row.get(0),
        )
        .map_err(|e| AppError::Other(e.to_string()))?;
    let checkpoints: i64 = conn
        .query_row(
            "SELECT COUNT(*) FROM kv WHERE key LIKE 'sync:cloud:ckpt:%'",
            [],
            |row| row.get(0),
        )
        .map_err(|e| AppError::Other(e.to_string()))?;
    Ok((notes > 0, checkpoints > 0))
}

/// JS `PUSH_VALID_NOTE_ID_RE` (`/^[a-zA-Z0-9_-]{1,256}$/`): skip anything
/// else rather than have the server reject the whole batch.
pub(crate) fn valid_note_id(id: &str) -> bool {
    !id.is_empty()
        && id.len() <= 256
        && id
            .bytes()
            .all(|b| b.is_ascii_alphanumeric() || b == b'-' || b == b'_')
}

/// JS `estimateNoteSize` (`remote-yjs.js`): noteId + per-update
/// key/base64-data/metadata overhead. Only needs to be close enough to keep
/// chunks under the 5MB cap.
fn estimate_item_size(note_id: &str, key: &str, data_b64: &str) -> usize {
    note_id.len() + 64 + key.len() + data_b64.len() + 64
}

fn http_client() -> Result<reqwest::Client, AppError> {
    reqwest::Client::builder()
        .use_rustls_tls()
        .timeout(std::time::Duration::from_secs(PUSH_TIMEOUT_SECS))
        .build()
        .map_err(|e| AppError::Other(format!("sync: http client: {e}")))
}

fn device_id_header() -> reqwest::header::HeaderName {
    reqwest::header::HeaderName::from_static("x-device-id")
}

fn device_label_header() -> reqwest::header::HeaderName {
    reqwest::header::HeaderName::from_static("x-device-label")
}

#[derive(Deserialize)]
struct PushResp {
    #[serde(default)]
    accepted: i64,
    #[serde(default)]
    duplicate: i64,
    checkpoints: Option<HashMap<String, serde_json::Value>>,
    checkpoint: Option<serde_json::Value>,
}

#[derive(Deserialize)]
struct SyncStateResp {
    status: String,
    documents: Option<Vec<StateDoc>>,
}

#[derive(Deserialize)]
struct StateDoc {
    #[serde(rename = "noteId")]
    note_id: Option<String>,
}

#[derive(Deserialize)]
struct PullResp {
    notes: Option<HashMap<String, PullPage>>,
}

#[derive(Deserialize, Clone)]
struct PullPage {
    updates: Option<Vec<RemoteUpdate>>,
    #[serde(rename = "hasMore", default)]
    has_more: bool,
    #[serde(rename = "nextCheckpoint", default)]
    next_checkpoint: serde_json::Value,
    #[serde(default)]
    stale: bool,
    #[serde(rename = "snapshotCovered", default)]
    snapshot_covered: Option<serde_json::Value>,
}

#[derive(Deserialize, Clone)]
struct RemoteUpdate {
    key: String,
    data: String,
}

struct PushItem {
    note_id: String,
    /// `note_content.id` this item came from: the push cursor only advances
    /// over rows covered by an accepted chunk, which needs the row id (a
    /// per-note sequence alone cannot tell two chunks apart).
    row_id: i64,
    key: String,
    data: String,
    device: String,
    ts: u64,
    seq: u64,
    size: usize,
}

fn is_offline(err: &reqwest::Error) -> bool {
    err.is_connect() || err.is_timeout()
}

fn status_snapshot(status: reqwest::StatusCode) -> String {
    format!("sync: cloud request failed with status {status}")
}

/// Fail-closed envelope decrypt mirroring Task 2 (`local.rs`) and the JS
/// `decryptJSON` gate: only v4/v5/v6 envelopes with an AAD of `{note}-{ts}`.
/// v5 seals with the account items key, v6 with the note's shared key.
/// `shared_keys` is the note's key ring newest-first: any generation may open a
/// v6 row (so pre-rotation history stays readable), but an unknown key ring
/// fails closed.
/// Returns `(note_id, device, sequence, update_bytes)` after strict
/// filename-vs-payload identity checks (mirrors the JS pull validation).
fn decrypt_remote_update(
    app_key: &[u8; 32],
    shared_keys: &[[u8; 32]],
    raw: &[u8],
    file_note: &str,
    file_device: &str,
    ts: u64,
    file_seq: u64,
) -> Option<(String, String, u64, Vec<u8>)> {
    let env: serde_json::Value = serde_json::from_slice(raw).ok()?;
    let v = env.get("v")?.as_u64()? as u8;
    let aad = format!("{file_note}-{ts}");
    // v5 seals with the account items key, v6 with the note's shared
    // collaboration key. The version field picks the key family; a v6 row may
    // have been sealed by any key in the note's ring, so try each newest-first.
    let (note, device, meta_ts, meta_seq, update) =
        if v == SYNC_PAYLOAD_VERSION || v == SHARED_PAYLOAD_VERSION {
            let iv = env.get("iv")?.as_str()?;
            let enc = env.get("enc")?.as_str()?;
            let update = if v == SHARED_PAYLOAD_VERSION {
                shared_keys
                    .iter()
                    .find_map(|key| aead_decrypt_bytes(key, iv, enc, &aad).ok())?
            } else {
                aead_decrypt_bytes(app_key, iv, enc, &aad).ok()?
            };
            let meta = env.get("meta")?;
            (
                meta.get("noteId")
                    .and_then(|n| n.as_str())
                    .filter(|n| !n.is_empty())
                    .unwrap_or(file_note)
                    .to_string(),
                meta.get("device")?.as_str()?.to_string(),
                meta.get("ts")?.as_i64()?,
                meta.get("sequence").and_then(|s| s.as_i64()),
                update,
            )
        } else if v == PROTOCOL_VERSION {
            let legacy = SyncEnvelope {
                v,
                iv: env.get("iv")?.as_str()?.to_string(),
                enc: env.get("enc")?.as_str()?.to_string(),
            };
            let value = aead_decrypt_json(app_key, &legacy, &aad).ok()?;
            let bytes: Vec<u8> = value
                .get("update")?
                .as_array()?
                .iter()
                .filter_map(|n| n.as_u64().map(|u| u as u8))
                .collect();
            (
                value
                    .get("noteId")
                    .and_then(|n| n.as_str())
                    .filter(|n| !n.is_empty())
                    .unwrap_or(file_note)
                    .to_string(),
                value.get("device")?.as_str()?.to_string(),
                value.get("ts")?.as_i64()?,
                value.get("sequence").and_then(|s| s.as_i64()),
                bytes,
            )
        } else {
            return None;
        };
    if note != file_note || device != file_device {
        return None;
    }
    if meta_ts < 0 || meta_ts as u64 != ts {
        return None;
    }
    let seq = match meta_seq {
        Some(s) if s >= 0 => s as u64,
        Some(_) => return None,
        None => file_seq,
    };
    Some((note, device, seq, update))
}

fn collect_dirty(
    pool: &DbPool,
    app_key: &[u8; 32],
    shared_keys: &HashMap<String, Vec<[u8; 32]>>,
    expected_shared: &HashSet<String>,
    device: &str,
    now_ms: u64,
) -> Result<DirtyBatch, AppError> {
    collect_dirty_filtered(
        pool,
        app_key,
        shared_keys,
        expected_shared,
        None,
        device,
        now_ms,
        None,
        &HashSet::new(),
    )
}

/// Durable "this workspace has peers" mark, written by the client on every
/// workspace-list fetch (`wsShared:<id>` in the encrypted data store). A shared
/// workspace's note content and attachments must never be sealed under the
/// account items key: peers on other accounts could not decrypt that envelope.
pub(crate) fn shared_workspace_flag(
    pool: &DbPool,
    app_key: &[u8; 32],
    workspace_id: Option<&str>,
) -> Result<bool, AppError> {
    let Some(ws) = workspace_id.filter(|w| !w.trim().is_empty()) else {
        return Ok(false);
    };
    let row_key = format!("wsShared:{ws}");
    let Some(raw) = db::db_get(pool, &row_key, Some(*app_key))? else {
        return Ok(false);
    };
    let Ok(envelope) = serde_json::from_str::<serde_json::Value>(&raw) else {
        return Ok(false);
    };
    // The data store seals each row with the app key, so the mark is only
    // readable after the same decrypt the storage command performs. Comparing
    // the raw row made this silently false, which let shared workspaces seal
    // v5 (items-key) payloads no other member can open.
    let plain =
        crate::commands::storage::decrypt_store_row_with_key(&row_key, envelope, &Some(*app_key))
            .unwrap_or(serde_json::Value::Null);
    Ok(matches!(plain, serde_json::Value::Bool(true)))
}

/// `only_note` restricts collection to one note (the shared-with-me single-note
/// path). `skip_notes` excludes notes owned by another workspace: the
/// active-workspace push must never copy a shared-with-me note into the
/// caller's own workspace, whose member branch would silently accept it.
#[allow(clippy::too_many_arguments)]
fn collect_dirty_filtered(
    pool: &DbPool,
    app_key: &[u8; 32],
    shared_keys: &HashMap<String, Vec<[u8; 32]>>,
    expected_shared: &HashSet<String>,
    workspace_id: Option<&str>,
    device: &str,
    now_ms: u64,
    only_note: Option<&str>,
    skip_notes: &HashSet<String>,
) -> Result<DirtyBatch, AppError> {
    // Durable "this workspace has peers" mark, written by the client on every
    // workspace-list fetch (`wsShared:<id>` in the encrypted data store). A
    // shared workspace's notes must never be sealed under the account items
    // key: peers on other accounts could not decrypt that envelope.
    let shared_workspace = shared_workspace_flag(pool, app_key, workspace_id)?;
    let notes: Vec<String> = {
        let conn = pool.get().map_err(|e| AppError::Other(e.to_string()))?;
        let mut stmt = conn
            .prepare("SELECT DISTINCT note_id FROM note_content")
            .map_err(|e| AppError::Other(e.to_string()))?;
        let rows = stmt
            .query_map([], |row| row.get(0))
            .map_err(|e| AppError::Other(e.to_string()))?;
        let notes: Result<Vec<String>, _> = rows.collect();
        notes.map_err(|e| AppError::Other(e.to_string()))?
    };
    let notes: Vec<String> = notes
        .into_iter()
        .filter(|n| match only_note {
            Some(only) => n.as_str() == only,
            None => !skip_notes.contains(n),
        })
        .collect();
    let mut items = Vec::new();
    // Highest row id seen per note (even for skipped rows): on ack the cursor
    // advances past them, so deterministic skips never block the queue.
    let mut attempted: HashMap<String, (i64, u64)> = HashMap::new();
    for note in notes {
        if !valid_note_id(&note) {
            continue;
        }
        let since: i64 = db::db_get(pool, &pushed_key(&note), None)?
            .and_then(|s| s.parse().ok())
            .unwrap_or(0);
        let rows: Vec<(i64, Vec<u8>, String)> = {
            let conn = pool.get().map_err(|e| AppError::Other(e.to_string()))?;
            let mut stmt = conn
                .prepare(
                    "SELECT id, data, device FROM note_content WHERE note_id = ?1 AND id > ?2 ORDER BY id ASC",
                )
                .map_err(|e| AppError::Other(e.to_string()))?;
            let mapped = stmt
                .query_map(rusqlite::params![note, since], |row| {
                    Ok((row.get(0)?, row.get(1)?, row.get(2)?))
                })
                .map_err(|e| AppError::Other(e.to_string()))?;
            let rows: Result<Vec<(i64, Vec<u8>, String)>, _> = mapped.collect();
            rows.map_err(|e| AppError::Other(e.to_string()))?
        };
        if rows.is_empty() {
            continue;
        }
        // A note the client already knows is shared, but whose collaboration
        // key is not registered yet, must not be sealed with the account items
        // key: peers (other accounts) could never decrypt that envelope. Defer
        // every row (`continue` before the cursor is recorded) so the push
        // cursor stays behind them and `sync_register_shared_key`'s kick
        // re-attempts the push once the key lands. Personal (unmarked) notes
        // keep the exact v5 items-key behaviour.
        let shared = shared_keys
            .get(&note)
            .and_then(|keys| keys.first().copied());
        // Meta's ring head *is* this workspace's key. A note in a shared
        // workspace that never had a per-note ring registered (created while
        // the JS key cache was still empty, say) must still sync: sealing it
        // with the workspace key keeps it readable by every member, whereas
        // deferring left the note stuck on this device forever.
        let workspace_key = shared_keys
            .get(META_DOC_ID)
            .and_then(|keys| keys.first().copied());
        let seal = shared.or(workspace_key);
        if seal.is_none() && (expected_shared.contains(&note) || shared_workspace) {
            crate::rs_log!("[sync::cloud] deferring shared note with no registered key: {note}");
            continue;
        }
        let wseq: u64 = db::db_get(pool, &wseq_key(&note), None)?
            .and_then(|s| s.parse().ok())
            .unwrap_or(0);
        // Highest sequence that will exist after this push; persisted on ack
        // so replays reuse the same (device, sequence) idempotency keys.
        attempted.insert(
            note.clone(),
            (
                rows.last().map(|r| r.0).unwrap_or(since),
                wseq.wrapping_add(rows.len() as u64),
            ),
        );
        // Shared notes (collaboration note key / workspace meta key) seal with
        // the collaborator-shared key and v6; personal notes keep the items key
        // and v5. Only the *server* envelope changes; rows stay items-key at rest.
        // A rotated note seals with the newest key in its ring.
        let (seal_key, version) = match seal {
            Some(k) => (k, SHARED_PAYLOAD_VERSION),
            None => (*app_key, SYNC_PAYLOAD_VERSION),
        };
        // Remember the key these rows were sealed with: if it ever leaves
        // the ring entirely, peers holding the current ring cannot open
        // them and a re-push must trigger (see `reset_checkpoint_on_ring_change`).
        let _ = db::db_set(
            pool,
            &sealkey_key(&note),
            &seal_key_fingerprint(&seal_key),
            None,
        );
        for (idx, (_, stored, row_device)) in rows.iter().enumerate() {
            // A row a pull wrote carries the authoring device behind this prefix.
            // Re-sealing it under our own device id with a fresh sequence would
            // make the server accept it as a new commit and fan it back out, so
            // the two devices would echo the same update at each other forever.
            // The cursor still advances past it via `attempted` above.
            if row_device.starts_with("remote:") {
                continue;
            }
            let update = match decrypt_yjs_blob(app_key, stored) {
                Ok(u) => u,
                Err(e) => {
                    crate::rs_log!("[sync::cloud] skipping undecryptable row: {e}");
                    continue;
                }
            };
            if update.is_empty() {
                continue;
            }
            let seq = wseq.wrapping_add(idx as u64 + 1);
            let aad = format!("{note}-{now_ms}");
            let (iv, enc) = aead_encrypt_bytes(&seal_key, &update, &aad)?;
            let envelope = serde_json::json!({
                "v": version,
                "meta": { "device": device, "ts": now_ms as i64, "sequence": seq as i64, "noteId": note },
                "iv": iv,
                "enc": enc,
            });
            let data = BASE64.encode(serde_json::to_string(&envelope)?.as_bytes());
            let file_key = format!("{note}~~{device}~~{now_ms}~~{seq}.yjs.json");
            let size = estimate_item_size(&note, &file_key, &data);
            items.push(PushItem {
                note_id: note.clone(),
                row_id: rows[idx].0,
                key: file_key,
                data,
                device: device.to_string(),
                ts: now_ms,
                seq,
                size,
            });
        }
    }
    Ok((items, attempted))
}

/// Push-side sealing writer: resolve the items key and collect the sealed
/// envelopes under the key-migration read barrier (finding C2). The barrier
/// spans the key read + encryption so a concurrent vault join/rotation cannot
/// swap the key in between. `WriterKey::resolve` is called once, here, and the
/// `db.rs` writers below take no further barrier (no nested read guard).
#[allow(clippy::too_many_arguments)]
fn collect_dirty_guarded(
    pool: &DbPool,
    key: WriterKey,
    shared_keys: &HashMap<String, Vec<[u8; 32]>>,
    expected_shared: &HashSet<String>,
    workspace_id: Option<&str>,
    device: &str,
    now_ms: u64,
    only_note: Option<&str>,
    skip_notes: &HashSet<String>,
) -> Result<DirtyBatch, AppError> {
    let _barrier = write_barrier();
    let app_key = key.resolve()?;
    let batch = collect_dirty_filtered(
        pool,
        &app_key,
        shared_keys,
        expected_shared,
        workspace_id,
        device,
        now_ms,
        only_note,
        skip_notes,
    )?;
    // The first workspace to push a note owns it from then on: bind before the
    // rows leave the device so a later boot into another workspace cannot offer
    // the same note to a second workspace (F30). `meta` is the workspace's own
    // list doc — every workspace has one under the same id, so it is never
    // owned by a single workspace; binding it dropped the other workspaces'
    // pushes entirely.
    if let Some(ws) = workspace_id {
        for note in batch.1.keys() {
            if note == META_DOC_ID {
                continue;
            }
            let _ = crate::db::note_owner_set(pool, note, ws);
        }
    }
    Ok(batch)
}

struct PushReport {
    pushed: u64,
    unauthorized: bool,
    note_ids: Vec<String>,
    /// Per-note `(max row id, max wseq)` covered by *acked* chunks only. Fed to
    /// `store_push_acks`; unlike the batch-wide high-water mark, a rejected
    /// chunk can never move the cursor past rows it did not deliver.
    attempted: HashMap<String, (i64, u64)>,
    /// Per-note coverage checkpoints acknowledged by the server for our own
    /// pushed rows. Merged into `sync:cloud:ckpt:<note>` so a later snapshot
    /// can safely tell the server which journal rows it supersedes.
    checkpoints: HashMap<String, serde_json::Value>,
}

/// Append chunk note ids in first-seen order, deduplicated across chunks
/// (one note's updates can span multiple batches).
fn record_pushed_ids(note_ids: &mut Vec<String>, order: &[String]) {
    for note in order {
        if !note_ids.contains(note) {
            note_ids.push(note.clone());
        }
    }
}

/// Note ids the server acked for one chunk. Per-note `checkpoints` when
/// present; otherwise, if the response accepted every update in the chunk
/// (`accepted + duplicate >= item_count`), the whole chunk is acked so cursors
/// still advance for multi-note chunks without a checkpoints map (finding C7).
/// The singular `checkpoint` fallback covers the one-note response shape.
fn chunk_acks(order: &[String], item_count: usize, resp: &PushResp) -> HashSet<String> {
    let mut acked: HashSet<String> = HashSet::new();
    match &resp.checkpoints {
        Some(map) if !map.is_empty() => acked.extend(map.keys().cloned()),
        _ => {
            let accepted = resp.accepted.max(0) + resp.duplicate.max(0);
            if accepted >= item_count as i64 {
                acked.extend(order.iter().cloned());
            } else if order.len() == 1 && resp.checkpoint.is_some() {
                acked.insert(order[0].clone());
            }
        }
    }
    acked
}

/// Note ids to report for a chunk: the server's per-note acks (intersected
/// with what was sent) when it returned any, else the whole chunk.
fn accepted_chunk_ids(order: &[String], acked: &HashSet<String>) -> Vec<String> {
    if acked.is_empty() {
        // ponytail: no per-note ack, so which notes the server accepted is
        // unknown; report the whole chunk (superset). Upgrade to exact ids if
        // the server ever omits checkpoints while accepting only some of a batch.
        order.to_vec()
    } else {
        order
            .iter()
            .filter(|note| acked.contains(*note))
            .cloned()
            .collect()
    }
}

/// Per-note high-water marks for a single chunk: the max row id and max
/// sequence among the chunk's items, per note. `note_content.id` is the cursor
/// unit, so a note spanning chunks is resolved chunk by chunk.
fn chunk_high_water(chunk: &[PushItem]) -> HashMap<String, (i64, u64, usize)> {
    let mut per_note: HashMap<String, (i64, u64, usize)> = HashMap::new();
    for item in chunk {
        let e = per_note
            .entry(item.note_id.clone())
            .or_insert((item.row_id, item.seq, 0));
        e.0 = e.0.max(item.row_id);
        e.1 = e.1.max(item.seq);
        e.2 += 1;
    }
    per_note
}

/// Fold the per-chunk acks into the cursors `store_push_acks` persists. Only
/// rows covered by an acked chunk advance, so a later 401/403 chunk cannot be
/// skipped by an earlier accepted one. A note whose every item was accepted in
/// this batch may jump to `global_attempted` instead, so rows `collect_dirty`
/// deliberately skipped (undecodable / empty) never pin the queue.
fn acked_cursors(
    items: &[PushItem],
    global_attempted: &HashMap<String, (i64, u64)>,
    chunk_attempts: &[(std::ops::Range<usize>, HashSet<String>)],
) -> HashMap<String, (i64, u64)> {
    let mut total: HashMap<&str, usize> = HashMap::new();
    for item in items {
        *total.entry(item.note_id.as_str()).or_insert(0) += 1;
    }
    let mut cursors: HashMap<String, (i64, u64)> = HashMap::new();
    let mut accepted: HashMap<String, usize> = HashMap::new();
    for (range, acked) in chunk_attempts {
        for (note, (row, seq, count)) in chunk_high_water(&items[range.clone()]) {
            if !acked.contains(&note) {
                continue;
            }
            let e = cursors.entry(note.clone()).or_insert((row, seq));
            e.0 = e.0.max(row);
            e.1 = e.1.max(seq);
            *accepted.entry(note).or_insert(0) += count;
        }
    }
    for (note, total_count) in &total {
        if accepted.get(*note).copied().unwrap_or(0) >= *total_count {
            if let Some(&(row, seq)) = global_attempted.get(*note) {
                cursors.insert((*note).to_string(), (row, seq));
            }
        }
    }
    // Notes with no pushable items at all (every row was undecodable or empty)
    // never enter `total`, so the loop above can't move their cursor. Advance
    // them to the batch-wide high-water mark collected in `collect_dirty`, or
    // the same rows would be re-collected and re-skipped every tick forever
    // (finding C4). Deferred shared notes are absent from `global_attempted`
    // entirely, so they keep their cursor held as C1 requires.
    for (note, &(row, seq)) in global_attempted {
        if total.contains_key(note.as_str()) {
            continue;
        }
        cursors.insert(note.clone(), (row, seq));
    }
    cursors
}

/// Merge a server push-response checkpoint into a note's device map. The push
/// response carries the single highest `{ deviceId, ts, sequence }` row the
/// server stored for this batch; the pull checkpoint uses
/// `{ deviceId: { ts, sequence } }`.
fn merge_pushed_checkpoint(
    target: &mut HashMap<String, serde_json::Value>,
    note: &str,
    cp: &serde_json::Value,
) {
    let mut map = target
        .remove(note)
        .and_then(|v| v.as_object().cloned())
        .unwrap_or_default();
    let mut merge_one = |device: &str, ts: i64, sequence: i64| {
        if device.is_empty() || ts < 0 || sequence < 0 {
            return;
        }
        let replace = match map.get(device) {
            Some(existing) => {
                let old_ts = existing.get("ts").and_then(|v| v.as_i64()).unwrap_or(-1);
                let old_seq = existing
                    .get("sequence")
                    .and_then(|v| v.as_i64())
                    .unwrap_or(-1);
                ts > old_ts || (ts == old_ts && sequence > old_seq)
            }
            None => true,
        };
        if replace {
            map.insert(
                device.to_string(),
                serde_json::json!({ "ts": ts, "sequence": sequence }),
            );
        }
    };
    if let Some(device) = cp.get("deviceId").and_then(|v| v.as_str()) {
        let ts = cp.get("ts").and_then(|v| v.as_i64()).unwrap_or(-1);
        let sequence = cp.get("sequence").and_then(|v| v.as_i64()).unwrap_or(-1);
        merge_one(device, ts, sequence);
    } else if let Some(obj) = cp.as_object() {
        for (device, value) in obj {
            let ts = value.get("ts").and_then(|v| v.as_i64()).unwrap_or(-1);
            let sequence = value.get("sequence").and_then(|v| v.as_i64()).unwrap_or(-1);
            merge_one(device, ts, sequence);
        }
    }
    if !map.is_empty() {
        target.insert(note.to_string(), serde_json::Value::Object(map));
    }
}

async fn push_items(
    client: &reqwest::Client,
    base: &str,
    workspace_id: &str,
    token: &str,
    device: &str,
    items: &[PushItem],
    global_attempted: &HashMap<String, (i64, u64)>,
) -> Result<PushReport, CloudFail> {
    let mut report = PushReport {
        pushed: 0,
        unauthorized: false,
        note_ids: Vec::new(),
        attempted: HashMap::new(),
        checkpoints: HashMap::new(),
    };
    if items.is_empty() {
        return Ok(report);
    }
    let sizes: Vec<usize> = items.iter().map(|i| i.size).collect();
    let url = format!("{base}/yjs/push-batch");
    let mut chunk_attempts: Vec<(std::ops::Range<usize>, HashSet<String>)> = Vec::new();
    for (start, end) in chunk_sizes(&sizes) {
        let chunk = &items[start..end];
        let mut order: Vec<String> = Vec::new();
        let mut by_note: HashMap<&str, Vec<serde_json::Value>> = HashMap::new();
        for item in chunk {
            by_note
                .entry(item.note_id.as_str())
                .or_insert_with(|| {
                    order.push(item.note_id.clone());
                    Vec::new()
                })
                .push(serde_json::json!({
                    "key": item.key,
                    "data": item.data,
                    "deviceId": item.device,
                    "ts": item.ts,
                    "sequence": item.seq,
                }));
        }
        let notes: Vec<serde_json::Value> = order
            .iter()
            .map(|n| serde_json::json!({ "noteId": n, "updates": by_note[n.as_str()] }))
            .collect();
        let body = serde_json::json!({ "workspaceId": workspace_id, "notes": notes }).to_string();
        // Real device model from JS when available (e.g. "Pixel 9, Android");
        // empty before sync_start runs or on the script-driven test paths.
        let label = super::scheduler::active_device_label();
        let label = if label.is_empty() {
            DEVICE_LABEL
        } else {
            label.as_str()
        };
        let resp = client
            .post(&url)
            .header(reqwest::header::AUTHORIZATION, format!("Bearer {token}"))
            .header(device_id_header(), device)
            .header(device_label_header(), label)
            .header(
                reqwest::header::HeaderName::from_static("x-sync-init-gate"),
                "1",
            )
            .header(reqwest::header::CONTENT_TYPE, "application/json")
            .header(reqwest::header::ACCEPT, "application/json")
            .body(body)
            .send()
            .await
            .map_err(|e| {
                if is_offline(&e) {
                    CloudFail::Typed(SyncError::Offline)
                } else {
                    CloudFail::Fatal(AppError::Other(format!("sync: push request: {e}")))
                }
            })?;
        let status = resp.status();
        // Pre-seed push refusal: 503 with `sync_not_initialized` (older servers
        // used 409). Transient: retry next tick, never a fatal banner.
        if status == reqwest::StatusCode::SERVICE_UNAVAILABLE
            || status == reqwest::StatusCode::CONFLICT
        {
            let body = resp.text().await.unwrap_or_default();
            if super::remote::is_not_initialized_body(&body) {
                return Err(CloudFail::Typed(SyncError::NotInitialized));
            }
            if status == reqwest::StatusCode::SERVICE_UNAVAILABLE {
                return Err(CloudFail::Typed(SyncError::Throttled));
            }
            return Err(CloudFail::Fatal(AppError::Other(status_snapshot(status))));
        }
        if status == reqwest::StatusCode::TOO_MANY_REQUESTS || status.is_server_error() {
            return Err(CloudFail::Typed(SyncError::Throttled));
        }
        if status == reqwest::StatusCode::UNAUTHORIZED || status == reqwest::StatusCode::FORBIDDEN {
            report.unauthorized = true;
            // Persist only what earlier chunks actually acked; this chunk and
            // every later one are left for the next tick.
            report.attempted = acked_cursors(items, global_attempted, &chunk_attempts);
            return Ok(report);
        }
        // A 413 means this chunk exceeds the server body cap. Byte-aware chunking
        // isolates an oversized single item, so a single-item 413 is that one row
        // and nothing else in the chunk can be at fault.
        //
        // The row was not stored, so it must NOT be acked: acking it would let
        // `acked_cursors` fold it into the high-water mark and `store_push_acks`
        // move the push cursor past it, silently dropping that note's update
        // forever with no retry and no error. It surfaces as a typed gate instead;
        // the server dedupes on `(device, sequence)`, so re-sending is safe.
        // A multi-item 413 is left unacked and retried below.
        if status == reqwest::StatusCode::PAYLOAD_TOO_LARGE {
            crate::rs_log!(
                "[sync::cloud] push chunk rejected 413 ({} item(s), note ids {:?}); {}",
                chunk.len(),
                order,
                if chunk.len() == 1 {
                    "holding cursor, reporting item-too-large"
                } else {
                    "leaving unacked for retry"
                }
            );
            if chunk.len() == 1 {
                return Err(CloudFail::Typed(SyncError::ItemTooLarge));
            }
            continue;
        }
        // 402 means the workspace's owner has no cloud storage on their plan.
        // Retrying can never succeed, so keep it out of the throttle loop and
        // out of the generic Fatal path: it is a gate the user must clear.
        if status == reqwest::StatusCode::PAYMENT_REQUIRED {
            crate::rs_log!("[sync::cloud] push rejected 402 (plan upgrade required)");
            return Err(CloudFail::Typed(SyncError::PlanUpgradeRequired));
        }
        if !status.is_success() {
            return Err(CloudFail::Fatal(AppError::Other(status_snapshot(status))));
        }
        let parsed: PushResp =
            serde_json::from_str(&resp.text().await.map_err(|e| {
                CloudFail::Fatal(AppError::Other(format!("sync: push response: {e}")))
            })?)
            .map_err(|e| CloudFail::Fatal(AppError::Other(format!("sync: push decode: {e}"))))?;
        if let Some(cps) = parsed.checkpoints.as_ref() {
            for (note, cp) in cps {
                merge_pushed_checkpoint(&mut report.checkpoints, note, cp);
            }
        } else if order.len() == 1 {
            if let Some(cp) = parsed.checkpoint.as_ref() {
                merge_pushed_checkpoint(&mut report.checkpoints, &order[0], cp);
            }
        }
        report.pushed += (parsed.accepted.max(0) + parsed.duplicate.max(0)) as u64;
        let acked = chunk_acks(&order, chunk.len(), &parsed);
        record_pushed_ids(&mut report.note_ids, &accepted_chunk_ids(&order, &acked));
        chunk_attempts.push((start..end, acked));
    }
    report.attempted = acked_cursors(items, global_attempted, &chunk_attempts);
    Ok(report)
}

/// Persist the per-note `(row id, wseq)` cursors produced by `acked_cursors`.
/// Only rows covered by an accepted chunk are included, so a rejected chunk's
/// rows replay next tick and the server dedupes on `(device, sequence)`.
fn store_push_acks(pool: &DbPool, attempted: &HashMap<String, (i64, u64)>) -> Result<(), AppError> {
    for (note, (max_row, max_seq)) in attempted {
        db::db_set(pool, &pushed_key(note), &max_row.to_string(), None)?;
        db::db_set(pool, &wseq_key(note), &max_seq.to_string(), None)?;
    }
    Ok(())
}

fn store_push_checkpoints(
    pool: &DbPool,
    checkpoints: &HashMap<String, serde_json::Value>,
) -> Result<(), AppError> {
    for (note, incoming) in checkpoints {
        let mut current = load_server_checkpoint(pool, note)
            .and_then(|v| v.as_object().cloned())
            .unwrap_or_default();
        if let Some(obj) = incoming.as_object() {
            for (device, value) in obj {
                let ts = value.get("ts").and_then(|v| v.as_i64()).unwrap_or(-1);
                let sequence = value.get("sequence").and_then(|v| v.as_i64()).unwrap_or(-1);
                if device.is_empty() || ts < 0 || sequence < 0 {
                    continue;
                }
                let replace = match current.get(device) {
                    Some(existing) => {
                        let old_ts = existing.get("ts").and_then(|v| v.as_i64()).unwrap_or(-1);
                        let old_seq = existing
                            .get("sequence")
                            .and_then(|v| v.as_i64())
                            .unwrap_or(-1);
                        ts > old_ts || (ts == old_ts && sequence > old_seq)
                    }
                    None => true,
                };
                if replace {
                    current.insert(
                        device.clone(),
                        serde_json::json!({ "ts": ts, "sequence": sequence }),
                    );
                }
            }
        }
        if !current.is_empty() {
            db::db_set(
                pool,
                &ckpt_key(note),
                &serde_json::Value::Object(current).to_string(),
                None,
            )?;
        }
    }
    Ok(())
}

pub(crate) fn load_server_checkpoint(pool: &DbPool, note_id: &str) -> Option<serde_json::Value> {
    db::db_get(pool, &ckpt_key(note_id), None)
        .ok()
        .flatten()
        .and_then(|s| serde_json::from_str(&s).ok())
}

/// Build a server-style `{ device: { ts, sequence } }` checkpoint from the
/// delivered update filenames, taking the highest `(ts, sequence)` per device.
/// Used when a pull page delivers updates but omits `next_checkpoint`, so the
/// note can still advance instead of pinning forever (finding C8).
fn checkpoint_from_updates(updates: &[RemoteUpdate]) -> Option<serde_json::Value> {
    let mut map: HashMap<String, (u64, u64)> = HashMap::new();
    for update in updates {
        let Some((_note, device, ts, seq)) = parse_commit_filename(&update.key) else {
            continue;
        };
        let e = map.entry(device).or_insert((ts, seq));
        if (ts, seq) > *e {
            *e = (ts, seq);
        }
    }
    if map.is_empty() {
        return None;
    }
    let obj: serde_json::Map<String, serde_json::Value> = map
        .into_iter()
        .map(|(device, (ts, seq))| {
            (
                device,
                serde_json::json!({ "ts": ts as i64, "sequence": seq as i64 }),
            )
        })
        .collect();
    Some(serde_json::Value::Object(obj))
}

async fn pull_all(
    client: &reqwest::Client,
    base: &str,
    workspace_id: &str,
    token: &str,
    pool: &DbPool,
    only_note: Option<&str>,
) -> Result<
    (
        Vec<(String, RemoteUpdate)>,
        HashMap<String, serde_json::Value>,
        Vec<String>,
        HashMap<String, serde_json::Value>,
    ),
    CloudFail,
> {
    // A shared-with-me note syncs by known id and must not consult
    // `/sync/state`, which is workspace-member scoped. The full path fetches the
    // server-known note list first, mirroring JS `getRemoteState` before
    // `pullUpdates`; a 404/403 is a brand-new or inaccessible workspace, so the
    // pull is skipped this tick rather than failed.
    let docs: Vec<String> = if let Some(note) = only_note {
        vec![note.to_string()]
    } else {
        let state_url = format!(
            "{base}/sync/state?workspaceId={}",
            urlencoding::encode(workspace_id)
        );
        let resp = client
            .get(&state_url)
            .header(reqwest::header::AUTHORIZATION, format!("Bearer {token}"))
            .header(reqwest::header::ACCEPT, "application/json")
            .send()
            .await
            .map_err(|e| {
                if is_offline(&e) {
                    CloudFail::Typed(SyncError::Offline)
                } else {
                    CloudFail::Fatal(AppError::Other(format!("sync: state request: {e}")))
                }
            })?;
        let status = resp.status();
        if status == reqwest::StatusCode::TOO_MANY_REQUESTS || status.is_server_error() {
            return Err(CloudFail::Typed(SyncError::Throttled));
        }
        if status == reqwest::StatusCode::UNAUTHORIZED {
            return Err(CloudFail::Unauthorized);
        }
        // 403 here means the workspace is no longer reachable (removed from the
        // team): the branch below already treats it as empty state, and the 401
        // check that used to sit above was shadowing it.
        if status == reqwest::StatusCode::NOT_FOUND || status == reqwest::StatusCode::FORBIDDEN {
            return Ok((Vec::new(), HashMap::new(), Vec::new(), HashMap::new()));
        }
        if !status.is_success() {
            return Err(CloudFail::Fatal(AppError::Other(status_snapshot(status))));
        }
        let state: SyncStateResp = serde_json::from_str(&resp.text().await.map_err(|e| {
            CloudFail::Fatal(AppError::Other(format!("sync: state response: {e}")))
        })?)
        .map_err(|_| {
            CloudFail::Fatal(AppError::Other(
                "sync: remote sync state payload is malformed".into(),
            ))
        })?;
        if !["empty", "initializing", "initialized", "recovering"].contains(&state.status.as_str())
            || state.documents.is_none()
        {
            return Err(CloudFail::Fatal(AppError::Other(
                "sync: remote sync state payload is malformed".into(),
            )));
        }
        let mut docs: Vec<String> = state
            .documents
            .unwrap_or_default()
            .into_iter()
            .filter_map(|d| d.note_id)
            .filter(|n| !n.is_empty())
            .collect();
        docs.sort();
        docs.dedup();
        docs
    };
    if docs.is_empty() {
        return Ok((Vec::new(), HashMap::new(), Vec::new(), HashMap::new()));
    }

    let mut checkpoints: HashMap<String, serde_json::Value> = HashMap::new();
    for note in &docs {
        if let Some(cp) = load_server_checkpoint(pool, note) {
            checkpoints.insert(note.clone(), cp);
        }
    }
    let mut raw: Vec<(String, RemoteUpdate)> = Vec::new();
    let mut pending: HashMap<String, serde_json::Value> = HashMap::new();
    let mut stale: Vec<String> = Vec::new();
    let mut stale_coverage: HashMap<String, serde_json::Value> = HashMap::new();
    let mut current = docs;
    let pull_url = format!("{base}/yjs/pull-batch");
    for _ in 0..PULL_MAX_PAGES {
        if current.is_empty() {
            break;
        }
        // The pull-batch array stays under the same 50-item discipline as push.
        let mut pages: Vec<(String, PullPage)> = Vec::new();
        for group in current.chunks(MAX_BATCH_ITEMS) {
            let notes: Vec<serde_json::Value> = group
                .iter()
                .map(|n| {
                    serde_json::json!({
                        "noteId": n,
                        "checkpoint": checkpoints.get(n).cloned().unwrap_or(serde_json::Value::Null),
                        "limit": PULL_LIMIT,
                    })
                })
                .collect();
            let body =
                serde_json::json!({ "workspaceId": workspace_id, "notes": notes }).to_string();
            let resp = client
                .post(&pull_url)
                .header(reqwest::header::AUTHORIZATION, format!("Bearer {token}"))
                .header(reqwest::header::CONTENT_TYPE, "application/json")
                .header(reqwest::header::ACCEPT, "application/json")
                .body(body)
                .send()
                .await
                .map_err(|e| {
                    if is_offline(&e) {
                        CloudFail::Typed(SyncError::Offline)
                    } else {
                        CloudFail::Fatal(AppError::Other(format!("sync: pull request: {e}")))
                    }
                })?;
            let status = resp.status();
            if status == reqwest::StatusCode::TOO_MANY_REQUESTS || status.is_server_error() {
                return Err(CloudFail::Typed(SyncError::Throttled));
            }
            if status == reqwest::StatusCode::UNAUTHORIZED {
                return Err(CloudFail::Unauthorized);
            }
            if status == reqwest::StatusCode::FORBIDDEN {
                let text = resp.text().await.unwrap_or_default();
                if text.contains("\"sso_required\"") {
                    return Err(CloudFail::Typed(SyncError::SsoRequired));
                }
                return Err(CloudFail::Typed(SyncError::Forbidden));
            }
            if !status.is_success() {
                return Err(CloudFail::Fatal(AppError::Other(status_snapshot(status))));
            }
            let parsed: PullResp = serde_json::from_str(&resp.text().await.map_err(|e| {
                CloudFail::Fatal(AppError::Other(format!("sync: pull response: {e}")))
            })?)
            .map_err(|e| CloudFail::Fatal(AppError::Other(format!("sync: pull decode: {e}"))))?;
            let notes_map = parsed.notes.unwrap_or_default();
            for note in group {
                if let Some(page) = notes_map.get(note) {
                    pages.push((note.clone(), page.clone()));
                }
            }
        }
        let mut next_round = Vec::new();
        for (note, page) in pages {
            let updates = page.updates.unwrap_or_default();
            let got_updates = !updates.is_empty();
            let server_cp = page
                .next_checkpoint
                .as_object()
                .filter(|o| !o.is_empty())
                .map(|_| page.next_checkpoint.clone());
            // A response that delivers updates but omits `next_checkpoint` must
            // not pin the note: derive a checkpoint from the delivered updates'
            // device/ts/sequence keys so the request cursor still advances
            // (finding C8). Otherwise the same page is re-fetched forever.
            let fallback_cp = if got_updates && server_cp.is_none() {
                checkpoint_from_updates(&updates)
            } else {
                None
            };
            for update in updates {
                raw.push((note.clone(), update));
            }
            if page.stale {
                stale.push(note.clone());
                if let Some(cov) = page.snapshot_covered.clone() {
                    if cov.as_object().is_some_and(|o| !o.is_empty()) {
                        stale_coverage.insert(note.clone(), cov);
                    }
                }
            } else if got_updates {
                // Advance the request cursor only on updates (mirrors JS):
                // an empty checkpoint poisons future pulls.
                if let Some(cp) = server_cp.or(fallback_cp) {
                    pending.insert(note.clone(), cp.clone());
                    checkpoints.insert(note.clone(), cp);
                }
            }
            if page.has_more {
                next_round.push(note);
            }
        }
        current = next_round;
        if current.is_empty() {
            break;
        }
    }
    Ok((raw, pending, stale, stale_coverage))
}

/// True when every envelope candidate for `note` decoded. A note with any
/// dropped (undecryptable) update must not advance its server checkpoint, so
/// the server re-delivers the missing updates.
fn fully_decoded_counts(
    raw_count: &HashMap<String, usize>,
    decoded_count: &HashMap<String, usize>,
    note: &str,
) -> bool {
    let total = raw_count.get(note).copied().unwrap_or(0);
    total > 0 && decoded_count.get(note).copied().unwrap_or(0) == total
}

/// Refuse pulled batches that would collapse a note's stored content.
/// Observed failure mode: a broken / metadata-only server answering a pull
/// with a state that deletes locally-known content; the append then persists
/// the wipe and the next compaction makes it durable. A batch that reduces a
/// large document's `content` fragment to under a fifth of its live nodes is
/// treated as corruption, not collaboration: its updates are dropped, its
/// checkpoint is NOT settled (the server re-delivers), and the event is
/// logged loudly. Small docs skip the check (cheap to rebuild, low stakes).
/// The guard fails open: an unmeasurable state is never blocked here.
const GUARD_MIN_CONTENT_NODES: u32 = 300;

/// Decoded pull rows and the note ids dropped as destructive.
type DestructivePull = (Vec<(String, Vec<u8>, String)>, HashSet<String>);

fn filter_destructive_pull(
    pool: &DbPool,
    decoded: &[(String, Vec<u8>, String)],
    app_key: &[u8; 32],
) -> DestructivePull {
    use yrs::{
        updates::decoder::Decode as _, Doc as YrsDoc, Transact as _, Update as YrsUpdate,
        XmlFragment as _,
    };
    let mut order: Vec<String> = Vec::new();
    let mut per_note: HashMap<String, Vec<usize>> = HashMap::new();
    for (i, (note, _, _)) in decoded.iter().enumerate() {
        if !per_note.contains_key(note) {
            order.push(note.clone());
        }
        per_note.entry(note.clone()).or_default().push(i);
    }
    let mut refused: HashSet<String> = HashSet::new();
    for note in order {
        let idxs = match per_note.get(&note) {
            Some(v) => v,
            None => continue,
        };
        let rows = match crate::db::yjs_get_updates(pool, &note, Some(*app_key)) {
            Ok(rows) => rows,
            Err(_) => continue, // fail-open: unmeasurable state is not blocked
        };
        if rows.is_empty() {
            continue;
        }
        let doc = YrsDoc::new();
        {
            let mut t = doc.transact_mut();
            for (_, blob) in &rows {
                if let Ok(u) = YrsUpdate::decode_v1(blob) {
                    let _ = t.apply_update(u);
                }
            }
        }
        let frag = doc.get_or_insert_xml_fragment("content");
        let before = {
            let t = doc.transact();
            frag.len(&t)
        };
        if before < GUARD_MIN_CONTENT_NODES {
            continue;
        }
        {
            let mut t = doc.transact_mut();
            for &i in idxs {
                if let Ok(u) = YrsUpdate::decode_v1(&decoded[i].1) {
                    let _ = t.apply_update(u);
                }
            }
        }
        let after = {
            let t = doc.transact();
            frag.len(&t)
        };
        if (after as usize) * 5 < before as usize {
            crate::rs_log!(
                "[sync::cloud] DESTRUCTIVE PULL refused for {note}: content {before} -> {after} nodes"
            );
            refused.insert(note);
        }
    }
    if refused.is_empty() {
        return (decoded.to_vec(), refused);
    }
    (
        decoded
            .iter()
            .filter(|(n, _, _)| !refused.contains(n))
            .cloned()
            .collect(),
        refused,
    )
}

fn decode_append_store(
    pool: &DbPool,
    app_key: &[u8; 32],
    shared_keys: &HashMap<String, Vec<[u8; 32]>>,
    raw: Vec<(String, RemoteUpdate)>,
    pending: HashMap<String, serde_json::Value>,
    stale: Vec<String>,
) -> Result<(Vec<String>, u64), CloudFail> {
    // Per-note decode; fail-closed per item (plaintext or unknown envelopes
    // never reach SQLite).
    let mut decoded: Vec<(String, Vec<u8>, String)> = Vec::new();
    let mut raw_count: HashMap<String, usize> = HashMap::new();
    let mut decoded_count: HashMap<String, usize> = HashMap::new();
    for (note_id, update) in &raw {
        // Snapshot keys and anything off-format are skipped, never applied.
        if update.key.contains("~~snapshot~~") {
            continue;
        }
        let Some((file_note, file_device, ts, seq)) = parse_commit_filename(&update.key) else {
            // A single unparseable row must not wedge the whole workspace
            // (finding C5): count it so the note's checkpoint is held, skip it,
            // and keep applying the rest of the pull.
            *raw_count.entry(note_id.clone()).or_insert(0) += 1;
            crate::rs_log!(
                "[sync::cloud] skipping row with unparseable commit key: {}",
                update.key
            );
            continue;
        };
        if file_device == "snapshot" {
            continue;
        }
        // Count only real update candidates (snapshots excluded), so a
        // snapshot-only delivery never looks like a decrypt failure.
        *raw_count.entry(note_id.clone()).or_insert(0) += 1;
        let data = match BASE64.decode(update.data.trim()) {
            Ok(b) => b,
            Err(_) => {
                crate::rs_log!(
                    "[sync::cloud] skipping row with invalid base64 for {note_id}; checkpoint held"
                );
                continue;
            }
        };
        // v6 rows need the note's shared key; without it we skip and hold the
        // checkpoint so the server re-delivers once the key is registered. The
        // push path falls back to the workspace key (meta ring head) for a note
        // in a shared workspace that never registered its own ring, so the pull
        // path must make the same fallback: otherwise the engine cannot read
        // rows it just sealed that way. Both rings are offered together, since
        // rows written before a per-note ring existed are under the other one.
        let combined: Vec<[u8; 32]> = shared_keys
            .get(note_id)
            .into_iter()
            .flatten()
            .chain(shared_keys.get(META_DOC_ID).into_iter().flatten())
            .copied()
            .collect();
        let shared = combined.as_slice();
        let Some((note, device, _seq, bytes)) =
            decrypt_remote_update(app_key, shared, &data, &file_note, &file_device, ts, seq)
        else {
            continue;
        };
        if note != *note_id {
            crate::rs_log!(
                "[sync::cloud] skipping row whose payload note id ({note}) differs from its batch key ({note_id}); checkpoint held"
            );
            continue;
        }
        // An authentic-but-corrupt update (decrypts but is not a valid yjs
        // update) must not count as decoded, or its checkpoint advances and the
        // update is skipped forever (finding C11).
        if !is_decodable_update(&bytes) {
            crate::rs_log!(
                "[sync::cloud] skipping undecodable yjs update for {note_id}; checkpoint held"
            );
            continue;
        }
        *decoded_count.entry(note.clone()).or_insert(0) += 1;
        decoded.push((note, bytes, device));
    }
    // Per-note failures are non-fatal: surface them in the log, apply whatever
    // did decode, and — below — never advance that note's checkpoint, so the
    // server re-delivers the dropped updates and the rest of the workspace
    // still syncs.
    for (note, total) in &raw_count {
        let decoded_n = decoded_count.get(note).copied().unwrap_or(0);
        if decoded_n < *total {
            crate::rs_log!(
                "[sync::cloud] note {note}: {}/{} updates undecryptable, checkpoint held",
                total - decoded_n,
                total
            );
        }
    }
    let fully_decoded =
        |note: &str| -> bool { fully_decoded_counts(&raw_count, &decoded_count, note) };
    if decoded.is_empty() {
        // Nothing decoded this cycle: advance checkpoints only for fully
        // decoded notes, or for notes held past the limit so a device whose
        // keys are missing does not wedge on the same page forever.
        for (note, cp) in &pending {
            settle_checkpoint(pool, note, cp, fully_decoded(note))?;
        }
        for note in &stale {
            let _ = db::db_delete(pool, &ckpt_key(note));
        }
        return Ok((Vec::new(), 0));
    }
    if decoded.is_empty() {
        for (note, cp) in &pending {
            settle_checkpoint(pool, note, cp, fully_decoded(note))?;
        }
        for note in &stale {
            let _ = db::db_delete(pool, &ckpt_key(note));
        }
        return Ok((Vec::new(), 0));
    }
    // No state-vector "already covered" skip here: after two devices edit the
    // same open note concurrently, the stored vector could mark a peer's
    // concurrent update as covered and drop it while the checkpoint advanced
    // (observed: server had both rows, receiving device never stored the
    // peer's). Yjs integration is idempotent, so append every delivered row;
    // the compactor folds duplicates back down and the server checkpoint is
    // still the only cursor.
    // Content-loss guard: refuse a pull that would erase a large note's
    // stored content (server-state corruption signature). Refused notes keep
    // their checkpoints unset so the server re-delivers instead of the loss
    // becoming durable.
    let (mut decoded, refused) = filter_destructive_pull(pool, &decoded, app_key);
    let mut pending = pending;
    if !refused.is_empty() {
        for note in &refused {
            pending.remove(note);
        }
    }
    // Meta-before-note, mirroring the JS pull apply order.
    decoded.sort_by_key(|(n, _, _)| usize::from(n != META_DOC_ID));
    let pulled = decoded.len() as u64;
    let note_ids: Vec<String> = {
        let mut ids: Vec<String> = decoded.iter().map(|(n, _, _)| n.clone()).collect();
        ids.sort();
        ids.dedup();
        ids
    };
    let (ids, updates, devices): (Vec<String>, Vec<Vec<u8>>, Vec<String>) = {
        let mut a = Vec::with_capacity(decoded.len());
        let mut b = Vec::with_capacity(decoded.len());
        let mut c = Vec::with_capacity(decoded.len());
        for (n, u, d) in decoded {
            a.push(n);
            b.push(u);
            // Rows a pull writes are the remote device's own commits. Tagging
            // them here (rather than skipping the write) keeps the local doc
            // whole while marking them out of the push path.
            c.push(format!("remote:{d}"));
        }
        (a, b, c)
    };
    db::yjs_append_batch(pool, &ids, &updates, &devices, Some(*app_key))?;
    // A pulled note body is now locally live. The asset pass runs later in this
    // same tick and reads it, so this kick is belt-and-braces; it guarantees a
    // reference-driven attachment download is never left to the 30s interval
    // (mirrors `sync_register_shared_key`'s kick for a freshly registered key).
    super::scheduler::kick_if_running();
    // Store per-note vectors after append so the next pull (and compaction)
    // can diff instead of replaying. Best-effort: cursors stay authoritative.
    for note in &note_ids {
        if let Err(e) = refresh_vector(pool, note, Some(*app_key)) {
            crate::rs_log!("[sync::cloud] vector refresh skipped: {e}");
        }
    }
    // Checkpoints only after a successful decode + append, and only for notes
    // whose every candidate decrypted — a dropped update must be re-delivered,
    // not skipped.
    for (note, cp) in &pending {
        settle_checkpoint(pool, note, cp, fully_decoded(note))?;
    }
    for note in &stale {
        let _ = db::db_delete(pool, &ckpt_key(note));
    }
    Ok((note_ids, pulled))
}

/// Pull-side append writer: resolve the items key and decode/append under the
/// key-migration read barrier (finding C2), so the key read and the sealed
/// `yjs_append_batch` write are one guarded span.
fn decode_append_store_guarded(
    pool: &DbPool,
    key: WriterKey,
    shared_keys: &HashMap<String, Vec<[u8; 32]>>,
    raw: Vec<(String, RemoteUpdate)>,
    pending: HashMap<String, serde_json::Value>,
    stale: Vec<String>,
) -> Result<(Vec<String>, u64), CloudFail> {
    let _barrier = write_barrier();
    let app_key = key.resolve().map_err(CloudFail::Fatal)?;
    decode_append_store(pool, &app_key, shared_keys, raw, pending, stale)
}

async fn blocking<T, F>(f: F) -> Result<T, CloudFail>
where
    F: FnOnce() -> Result<T, AppError> + Send + 'static,
    T: Send + 'static,
{
    tokio::task::spawn_blocking(f)
        .await
        .map_err(|e| CloudFail::Fatal(AppError::Other(e.to_string())))?
        .map_err(CloudFail::Fatal)
}

pub(crate) fn unlock_gate(app: &AppHandle) -> Result<([u8; 32], DbPool), CloudFail> {
    let state = app.state::<AppState>();
    let pool = data_pool(app, state.inner()).map_err(CloudFail::Fatal)?;
    let key = current_app_key(state.inner())
        .map_err(|_| CloudFail::Typed(SyncError::Locked))?
        .ok_or(CloudFail::Typed(SyncError::Locked))?;
    Ok((key, pool))
}

/// Source of a sync writer's items key. It is resolved **under the
/// key-migration read barrier**, immediately before the sealed write, so a
/// concurrent vault join/rotation cannot swap the key between the read and the
/// ciphertext write (finding C2). App paths read the session; the
/// script/test paths carry an explicit key.
pub(crate) enum WriterKey {
    Explicit([u8; 32]),
    Session(AppHandle),
}

impl WriterKey {
    /// Resolve the items key. The caller must already hold `write_barrier()`.
    pub(crate) fn resolve(&self) -> Result<[u8; 32], AppError> {
        match self {
            WriterKey::Explicit(k) => Ok(*k),
            WriterKey::Session(app) => {
                current_app_key(app.state::<AppState>().inner())?.ok_or(AppError::EncryptionLocked)
            }
        }
    }
}

/// Pool plus a fail-fast locked check for a sealing writer. The sealing key
/// itself is read by the writer closure under the migration barrier
/// (`WriterKey::Session`), never here.
pub(crate) fn writer_gate(app: &AppHandle) -> Result<DbPool, CloudFail> {
    let state = app.state::<AppState>();
    let pool = data_pool(app, state.inner()).map_err(CloudFail::Fatal)?;
    if current_app_key(state.inner())
        .map_err(|_| CloudFail::Typed(SyncError::Locked))?
        .is_none()
    {
        return Err(CloudFail::Typed(SyncError::Locked));
    }
    Ok(pool)
}

fn unconfigured(workspace_id: &str, token: &str) -> bool {
    workspace_id.trim().is_empty() || token.is_empty()
}

/// Cloud pull with an explicit pool + key (no AppHandle): the script-drivable
/// core of `sync_cloud_pull`. Live-server tests use this; the app uses the gate.
/// No shared keys: a single-account/items-key pull (live vault-join harness).
pub(crate) async fn sync_cloud_pull_with(
    pool: &DbPool,
    key: &[u8; 32],
    workspace_id: &str,
    server_url: &str,
    token: &str,
) -> Result<PullOutcome, CloudFail> {
    sync_cloud_pull_with_keys(
        pool,
        WriterKey::Explicit(*key),
        &HashMap::new(),
        workspace_id,
        server_url,
        token,
    )
    .await
}

/// Cloud pull with the note→shared-key map from the app session, so v6
/// envelopes addressed to a collaborator key decrypt instead of being skipped.
pub(crate) async fn sync_cloud_pull_with_keys(
    pool: &DbPool,
    key: WriterKey,
    shared_keys: &HashMap<String, Vec<[u8; 32]>>,
    workspace_id: &str,
    server_url: &str,
    token: &str,
) -> Result<PullOutcome, CloudFail> {
    sync_cloud_pull_impl(
        pool,
        key,
        shared_keys,
        workspace_id,
        None,
        server_url,
        token,
    )
    .await
}

/// Single-note pull for the shared-with-me path: exactly one note under the
/// note's owning workspace id, skipping the member-scoped `/sync/state` list.
#[allow(clippy::too_many_arguments)]
pub(crate) async fn sync_cloud_pull_note_with_keys(
    pool: &DbPool,
    key: WriterKey,
    shared_keys: &HashMap<String, Vec<[u8; 32]>>,
    workspace_id: &str,
    note_id: &str,
    server_url: &str,
    token: &str,
) -> Result<PullOutcome, CloudFail> {
    sync_cloud_pull_impl(
        pool,
        key,
        shared_keys,
        workspace_id,
        Some(note_id),
        server_url,
        token,
    )
    .await
}

#[allow(clippy::too_many_arguments)]
async fn sync_cloud_pull_impl(
    pool: &DbPool,
    key: WriterKey,
    shared_keys: &HashMap<String, Vec<[u8; 32]>>,
    workspace_id: &str,
    only_note: Option<&str>,
    server_url: &str,
    token: &str,
) -> Result<PullOutcome, CloudFail> {
    if unconfigured(workspace_id, token) {
        return Ok(PullOutcome {
            pulled: 0,
            applied: Vec::new(),
            stale_notes: Vec::new(),
            stale_coverage: HashMap::new(),
        });
    }
    let client = http_client().map_err(CloudFail::Fatal)?;
    let base = server_url.trim_end_matches('/');
    let (raw, pending, stale, stale_coverage) =
        pull_all(&client, base, workspace_id, token, pool, only_note).await?;
    let stale_notes = stale.clone();
    let pool2 = pool.clone();
    let shared = shared_keys.clone();
    let (applied, pulled) = tokio::task::spawn_blocking(move || {
        decode_append_store_guarded(&pool2, key, &shared, raw, pending, stale)
    })
    .await
    .map_err(|e| CloudFail::Fatal(AppError::Other(e.to_string())))??;
    Ok(PullOutcome {
        pulled,
        applied,
        stale_notes,
        stale_coverage,
    })
}

/// A workspace's journal may only be pulled once initialization finished.
/// Pre-seed rows (legacy/pre-fix) are sealed with a key the adopting device
/// may not hold yet; pulling them advanced checkpoints past undecryptable
/// rows and wedged the device. Only `initialized` is safe; `empty`,
/// `initializing`, `recovering`, and unknown statuses wait for snapshot
/// bootstrap to deliver the seeded state instead.
fn pull_status_allows(status: Option<&str>) -> bool {
    status == Some("initialized")
}

/// Cloud pull: fetch unseen updates, decrypt fail-closed, append via
/// `yjs_append_batch`, store server checkpoints only on success.
pub(crate) async fn sync_cloud_pull(
    app: &AppHandle,
    workspace_id: &str,
    server_url: &str,
    token: &str,
) -> Result<PullOutcome, CloudFail> {
    if unconfigured(workspace_id, token) {
        return Ok(PullOutcome {
            pulled: 0,
            applied: Vec::new(),
            stale_notes: Vec::new(),
            stale_coverage: HashMap::new(),
        });
    }
    // Fail fast while locked; the sealing key is read under the migration
    // barrier by the apply closure (`WriterKey::Session`).
    let pool = writer_gate(app)?;
    // Second-device-before-seed gap: a device that adopts a workspace whose
    // owner has not finished seeding must not pull journal rows yet. Rows
    // undecryptable at that stage advance checkpoints past them and wedge
    // the device (gap/heal loops). The seed gate (`Gate::Done`) and snapshot
    // bootstrap handle the transition; pull resumes once initialized.
    let probe = super::remote::CloudClient::new(server_url, token).map_err(CloudFail::Fatal)?;
    let state_path = format!(
        "/sync/state?workspaceId={}",
        urlencoding::encode(workspace_id)
    );
    match probe.get_json_opt::<serde_json::Value>(&state_path).await {
        Ok(Some(state)) => {
            let status = state.get("status").and_then(|s| s.as_str());
            let has_documents = state
                .get("documents")
                .and_then(|d| d.as_array())
                .is_some_and(|d| !d.is_empty());
            if !pull_status_allows(status) && !(status == Some("empty") && has_documents) {
                crate::rs_log!(
                    "[sync:cloud] pull skipped: workspace not initialized (status={})",
                    status.unwrap_or("missing")
                );
                return Ok(PullOutcome {
                    pulled: 0,
                    applied: Vec::new(),
                    stale_notes: Vec::new(),
                    stale_coverage: HashMap::new(),
                });
            }
        }
        Ok(None) => {
            crate::rs_log!("[sync::cloud] pull skipped: workspace state missing");
            return Ok(PullOutcome {
                pulled: 0,
                applied: Vec::new(),
                stale_notes: Vec::new(),
                stale_coverage: HashMap::new(),
            });
        }
        Err(e) => return Err(e),
    }
    let shared = crate::shared::shared_note_keys(app.state::<AppState>().inner())
        .map_err(CloudFail::Fatal)?;
    let mut outcome = sync_cloud_pull_with_keys(
        &pool,
        WriterKey::Session(app.clone()),
        &shared,
        workspace_id,
        server_url,
        token,
    )
    .await?;
    if !outcome.stale_notes.is_empty() {
        let force: HashSet<String> = outcome.stale_notes.iter().cloned().collect();
        match super::bootstrap::bootstrap_from_snapshots(
            app,
            workspace_id,
            server_url,
            token,
            &force,
        )
        .await
        {
            Ok((ids, _complete)) => {
                for id in ids {
                    if !outcome.applied.contains(&id) {
                        outcome.applied.push(id);
                        outcome.pulled += 1;
                    }
                }
                // Settle each stale note to the snapshot coverage so the next
                // tick does not flag it stale again and re-download the same
                // snapshot forever.
                if !outcome.stale_coverage.is_empty() {
                    let pool = pool.clone();
                    let coverage = outcome.stale_coverage.clone();
                    let _ = tokio::task::spawn_blocking(move || -> Result<(), AppError> {
                        for (note, cp) in coverage {
                            db::db_set(&pool, &ckpt_key(&note), &cp.to_string(), None)?;
                        }
                        Ok(())
                    })
                    .await;
                }
            }
            Err(e) => {
                crate::rs_log!("[sync::cloud] stale snapshot bootstrap failed");
                return Err(e);
            }
        }
    }
    Ok(outcome)
}

/// Cloud push with an explicit pool + key + device (no AppHandle): the
/// script-drivable core of `sync_cloud_push`. `now_ms` is a parameter so live
/// tests can pin it; the app passes wall-clock time.
pub(crate) async fn sync_cloud_push_with(
    pool: &DbPool,
    key: &[u8; 32],
    device: &str,
    now_ms: u64,
    workspace_id: &str,
    server_url: &str,
    token: &str,
) -> Result<PushOutcome, CloudFail> {
    sync_cloud_push_with_keys(
        pool,
        WriterKey::Explicit(*key),
        &HashMap::new(),
        &HashSet::new(),
        device,
        now_ms,
        workspace_id,
        server_url,
        token,
    )
    .await
}

/// Cloud push with the note→shared-key map from the app session. Shared notes
/// seal under their collaboration key (v6); personal notes stay items-key (v5).
/// Notes in `expected_shared` with no registered key are deferred (finding C1).
pub(crate) async fn sync_cloud_push_with_keys(
    pool: &DbPool,
    key: WriterKey,
    shared_keys: &HashMap<String, Vec<[u8; 32]>>,
    expected_shared: &HashSet<String>,
    device: &str,
    now_ms: u64,
    workspace_id: &str,
    server_url: &str,
    token: &str,
) -> Result<PushOutcome, CloudFail> {
    sync_cloud_push_impl(
        pool,
        key,
        shared_keys,
        expected_shared,
        device,
        now_ms,
        workspace_id,
        server_url,
        token,
        None,
        &HashSet::new(),
    )
    .await
}

/// Single-note push for the shared-with-me path: exactly one note under the
/// note's owning workspace id.
#[allow(clippy::too_many_arguments)]
pub(crate) async fn sync_cloud_push_note_with_keys(
    pool: &DbPool,
    key: WriterKey,
    shared_keys: &HashMap<String, Vec<[u8; 32]>>,
    expected_shared: &HashSet<String>,
    device: &str,
    now_ms: u64,
    workspace_id: &str,
    note_id: &str,
    server_url: &str,
    token: &str,
) -> Result<PushOutcome, CloudFail> {
    sync_cloud_push_impl(
        pool,
        key,
        shared_keys,
        expected_shared,
        device,
        now_ms,
        workspace_id,
        server_url,
        token,
        Some(note_id),
        &HashSet::new(),
    )
    .await
}

#[allow(clippy::too_many_arguments)]
async fn sync_cloud_push_impl(
    pool: &DbPool,
    key: WriterKey,
    shared_keys: &HashMap<String, Vec<[u8; 32]>>,
    expected_shared: &HashSet<String>,
    device: &str,
    now_ms: u64,
    workspace_id: &str,
    server_url: &str,
    token: &str,
    only_note: Option<&str>,
    skip_notes: &HashSet<String>,
) -> Result<PushOutcome, CloudFail> {
    if unconfigured(workspace_id, token) {
        return Ok(PushOutcome {
            pushed: 0,
            unauthorized: false,
            note_ids: Vec::new(),
        });
    }
    let (items, attempted) = {
        let pool = pool.clone();
        let device = device.to_string();
        let shared = shared_keys.clone();
        let expected = expected_shared.clone();
        let workspace = workspace_id.to_string();
        let only_note = only_note.map(|s| s.to_string());
        let skip_notes = skip_notes.clone();
        blocking(move || {
            collect_dirty_guarded(
                &pool,
                key,
                &shared,
                &expected,
                Some(workspace.as_str()),
                &device,
                now_ms,
                only_note.as_deref(),
                &skip_notes,
            )
        })
        .await?
    };
    let client = http_client().map_err(CloudFail::Fatal)?;
    let base = server_url.trim_end_matches('/').to_string();
    let report = push_items(
        &client,
        &base,
        workspace_id,
        token,
        device,
        &items,
        &attempted,
    )
    .await?;
    if !report.attempted.is_empty() || !report.checkpoints.is_empty() {
        let attempted = report.attempted;
        let checkpoints = report.checkpoints;
        let pool = pool.clone();
        blocking(move || -> Result<(), AppError> {
            if !attempted.is_empty() {
                store_push_acks(&pool, &attempted)?;
            }
            if !checkpoints.is_empty() {
                store_push_checkpoints(&pool, &checkpoints)?;
            }
            Ok(())
        })
        .await?;
    }
    Ok(PushOutcome {
        pushed: report.pushed,
        unauthorized: report.unauthorized,
        note_ids: report.note_ids,
    })
}

/// Cloud push: dirty rows since the kv cursor → envelope encrypt → chunked
/// `push-batch` (50 items / 5MB) → advance cursors only on ack. Idempotent
/// replay: unacked rows reuse the same (device, sequence) keys.
/// Notes the active-workspace push must not collect: notes owned by a
/// *different* workspace (shared-with-me). Their content syncs through
/// `sync_cloud_note` instead. A note whose owning workspace is the one being
/// pushed is never skipped, so a member who also holds an invitation row still
/// syncs it normally.
///
/// Ownership is read from the durable `note_owners` table, not from the crypto
/// session: `encryption_lock` wipes the session, and a tick between unlock and
/// the JS re-registration would otherwise see an empty skip set and copy a
/// shared-with-me note into the caller's own workspace. The session map is still
/// unioned in so an in-flight registration is never ignored.
fn push_skip_set(
    state: &AppState,
    pool: &crate::db::DbPool,
    workspace_id: &str,
) -> Result<HashSet<String>, CloudFail> {
    let mut owners =
        crate::db::foreign_note_owners(pool, workspace_id).map_err(CloudFail::Fatal)?;
    owners.extend(
        crate::shared::foreign_shared_notes(state)
            .map_err(CloudFail::Fatal)?
            .into_iter()
            .filter(|(_, owner)| owner != workspace_id),
    );
    Ok(owners.into_keys().collect())
}

/// Notes shared with other accounts that still have no registered collaboration
/// key. Same durability rule as `push_skip_set`: the session map is a cache,
/// `note_owners` is the record, because sealing one of these with the account
/// items key produces an envelope no peer can open.
fn expected_shared_set(
    state: &AppState,
    pool: &crate::db::DbPool,
) -> Result<HashSet<String>, CloudFail> {
    let mut notes = crate::db::expected_shared_notes(pool).map_err(CloudFail::Fatal)?;
    notes.extend(crate::shared::expected_shared_notes(state).map_err(CloudFail::Fatal)?);
    Ok(notes)
}

pub(crate) async fn sync_cloud_push(
    app: &AppHandle,
    workspace_id: &str,
    server_url: &str,
    token: &str,
) -> Result<PushOutcome, CloudFail> {
    if unconfigured(workspace_id, token) {
        return Ok(PushOutcome {
            pushed: 0,
            unauthorized: false,
            note_ids: Vec::new(),
        });
    }
    // Fail fast while locked; the sealing key is read under the migration
    // barrier by the collect closure (`WriterKey::Session`).
    let pool = writer_gate(app)?;
    let shared = crate::shared::shared_note_keys(app.state::<AppState>().inner())
        .map_err(CloudFail::Fatal)?;
    let expected = expected_shared_set(app.state::<AppState>().inner(), &pool)?;
    let skip = push_skip_set(app.state::<AppState>().inner(), &pool, workspace_id)?;
    let device = blocking({
        let pool = pool.clone();
        move || get_or_create_device_id(&pool)
    })
    .await?;
    let now_ms = chrono::Utc::now().timestamp_millis().max(0) as u64;
    sync_cloud_push_impl(
        &pool,
        WriterKey::Session(app.clone()),
        &shared,
        &expected,
        &device,
        now_ms,
        workspace_id,
        server_url,
        token,
        None,
        &skip,
    )
    .await
}

/// Pull then push exactly one shared-with-me note under its owning workspace
/// id. The background loop stays scoped to the active workspace; this is the
/// note-scoped path an invited non-member uses. Both phases use the session
/// shared-key ring, so the note seals/opens under its collaboration key.
#[allow(clippy::too_many_arguments)]
pub(crate) async fn sync_cloud_note(
    app: &AppHandle,
    note_id: &str,
    workspace_id: &str,
    server_url: &str,
    token: &str,
) -> Result<(PullOutcome, PushOutcome), CloudFail> {
    if unconfigured(workspace_id, token) || note_id.trim().is_empty() {
        return Ok((
            PullOutcome {
                pulled: 0,
                applied: Vec::new(),
                stale_notes: Vec::new(),
                stale_coverage: HashMap::new(),
            },
            PushOutcome {
                pushed: 0,
                unauthorized: false,
                note_ids: Vec::new(),
            },
        ));
    }
    let pool = writer_gate(app)?;
    let shared = crate::shared::shared_note_keys(app.state::<AppState>().inner())
        .map_err(CloudFail::Fatal)?;
    let expected = expected_shared_set(app.state::<AppState>().inner(), &pool)?;
    let device = blocking({
        let pool = pool.clone();
        move || get_or_create_device_id(&pool)
    })
    .await?;
    let now_ms = chrono::Utc::now().timestamp_millis().max(0) as u64;
    let pull = sync_cloud_pull_note_with_keys(
        &pool,
        WriterKey::Session(app.clone()),
        &shared,
        workspace_id,
        note_id,
        server_url,
        token,
    )
    .await?;
    let push = sync_cloud_push_note_with_keys(
        &pool,
        WriterKey::Session(app.clone()),
        &shared,
        &expected,
        &device,
        now_ms,
        workspace_id,
        note_id,
        server_url,
        token,
    )
    .await?;
    Ok((pull, push))
}

#[cfg(test)]
mod tests {
    /// A one-shot HTTP server that answers every request with `status`.
    /// Returns the base URL. The listener is bound and listening before the
    /// caller connects, so no sleep or retry loop is needed.
    fn one_shot_server(status_line: &'static str) -> (String, std::thread::JoinHandle<()>) {
        let listener = std::net::TcpListener::bind("127.0.0.1:0").expect("bind");
        let addr = listener.local_addr().expect("addr");
        let handle = std::thread::spawn(move || {
            let body = "{}";
            if let Ok((mut stream, _)) = listener.accept() {
                use std::io::Read;
                let mut buf = [0u8; 4096];
                let _ = stream.read(&mut buf);
                let response = format!(
                    "HTTP/1.1 {status_line}\r\nContent-Type: application/json\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{body}",
                    body.len()
                );
                use std::io::Write;
                let _ = stream.write_all(response.as_bytes());
            }
        });
        (format!("http://{addr}"), handle)
    }

    /// A single item the server rejects with 413 must NOT advance the push
    /// cursor: the row was never stored, so a cursor past it drops the note's
    /// remaining updates forever. It has to surface as a typed gate instead.
    #[tokio::test]
    async fn push_413_single_item_reports_a_gate_and_holds_the_cursor() {
        use std::collections::HashMap;

        let (base, server) = one_shot_server("413 Payload Too Large");
        let client = reqwest::Client::new();
        let items = vec![super::PushItem {
            note_id: "big".to_string(),
            row_id: 77,
            key: "k".to_string(),
            data: "x".to_string(),
            device: "d".to_string(),
            ts: 0,
            seq: 5,
            // Bigger than the 5 MB body cap, so chunking isolates it alone.
            size: 6 * 1024 * 1024,
        }];
        let global: HashMap<String, (i64, u64)> =
            [("big".to_string(), (77, 5))].into_iter().collect();

        let result = super::push_items(&client, &base, "ws", "tok", "dev", &items, &global).await;
        let _ = server.join();

        // CloudFail has no Debug, so match rather than unwrap_or_default.
        match result {
            Err(super::CloudFail::Typed(t)) => assert_eq!(
                t.status_str(),
                "item-too-large",
                "an oversized item must be a named gate the UI can explain, not a silent skip"
            ),
            Err(_) => panic!("a 413 must be a typed gate, not a fatal error"),
            Ok(_) => panic!("a 413 must not report success: nothing was stored"),
        }
    }

    #[test]
    fn chunk_caps_match_server_limits() {
        assert_eq!(super::chunk_sizes(&[1024; 101]).len(), 3); // 50-item cap
        assert_eq!(super::chunk_sizes(&[3 * 1024 * 1024; 2]).len(), 2); // 5MB cap
                                                                        // A single >5MB item is isolated so a 413 can be reported for that one
                                                                        // item instead of wedging the whole push (finding C6).
        assert_eq!(
            super::chunk_sizes(&[6 * 1024 * 1024, 1024]),
            vec![(0, 1), (1, 2)]
        );
        assert_eq!(super::chunk_sizes(&[]), Vec::<(usize, usize)>::new());
    }

    #[test]
    fn record_pushed_ids_dedupes_across_chunks() {
        let mut ids: Vec<String> = Vec::new();
        super::record_pushed_ids(&mut ids, &["n1".into(), "n2".into()]);
        super::record_pushed_ids(&mut ids, &["n2".into(), "n3".into()]);
        assert_eq!(ids, vec!["n1", "n2", "n3"]);
    }

    #[test]
    fn accepted_chunk_ids_prefers_acked_and_falls_back() {
        use std::collections::HashSet;
        let order: Vec<String> = vec!["A".into(), "B".into()];
        // Server acked only A: report A, not B.
        let acked: HashSet<String> = ["A".to_string()].into_iter().collect();
        assert_eq!(super::accepted_chunk_ids(&order, &acked), vec!["A"]);
        // No per-note ack: fall back to the whole chunk.
        let none: HashSet<String> = HashSet::new();
        assert_eq!(super::accepted_chunk_ids(&order, &none), vec!["A", "B"]);
    }

    #[test]
    fn accepted_without_checkpoints_acks_the_whole_chunk() {
        use std::collections::{HashMap, HashSet};
        let order: Vec<String> = vec!["A".into(), "B".into()];
        // accepted == item count with no checkpoints map: ack the whole chunk
        // so cursors still advance (finding C7).
        let full = super::PushResp {
            accepted: 2,
            duplicate: 0,
            checkpoints: None,
            checkpoint: None,
        };
        let expected: HashSet<String> = ["A".to_string(), "B".to_string()].into_iter().collect();
        assert_eq!(super::chunk_acks(&order, 2, &full), expected);

        // Partial acceptance with no map must NOT ack.
        let partial = super::PushResp {
            accepted: 1,
            duplicate: 0,
            checkpoints: None,
            checkpoint: None,
        };
        assert!(super::chunk_acks(&order, 2, &partial).is_empty());

        // A real per-note checkpoints map still wins.
        let map: HashMap<String, serde_json::Value> = [(
            "A".to_string(),
            serde_json::json!({"d": {"ts": 1, "sequence": 1}}),
        )]
        .into_iter()
        .collect();
        let with_map = super::PushResp {
            accepted: 2,
            duplicate: 0,
            checkpoints: Some(map),
            checkpoint: None,
        };
        assert_eq!(
            super::chunk_acks(&order, 2, &with_map),
            ["A".to_string()].into_iter().collect()
        );

        // Single-note singular checkpoint fallback.
        let single = super::PushResp {
            accepted: 1,
            duplicate: 0,
            checkpoints: None,
            checkpoint: Some(serde_json::json!({"ts": 1})),
        };
        assert!(super::chunk_acks(&["A".to_string()], 1, &single).contains("A"));
    }

    #[test]
    fn checkpoint_from_updates_takes_per_device_high_water() {
        let updates = vec![
            super::RemoteUpdate {
                key: "n~~devA~~1000~~1.yjs.json".into(),
                data: String::new(),
            },
            super::RemoteUpdate {
                key: "n~~devA~~1000~~3.yjs.json".into(),
                data: String::new(),
            },
            super::RemoteUpdate {
                key: "n~~devB~~900~~2.yjs.json".into(),
                data: String::new(),
            },
        ];
        let cp = super::checkpoint_from_updates(&updates).expect("derived checkpoint");
        assert_eq!(cp["devA"]["ts"], 1000);
        assert_eq!(cp["devA"]["sequence"], 3);
        assert_eq!(cp["devB"]["ts"], 900);
        assert_eq!(cp["devB"]["sequence"], 2);
        // Unparseable and snapshot keys contribute nothing.
        assert!(super::checkpoint_from_updates(&[
            super::RemoteUpdate {
                key: "junk".into(),
                data: String::new(),
            },
            super::RemoteUpdate {
                key: "n~~snapshot~~devA~~5.yjs.json".into(),
                data: String::new(),
            },
        ])
        .is_none());
    }

    #[test]
    fn cursor_advances_for_note_with_no_pushable_rows() {
        use std::collections::{HashMap, HashSet};
        let (pool, root) = unique_temp_db("beaver-skip-rows-cursor");
        let app_key = [5u8; 32];
        let foreign = [6u8; 32];
        // Row encrypted under a key this push cannot open: collect_dirty skips
        // it but records the note's high-water mark in `attempted`.
        crate::db::yjs_append(&pool, "bad", b"bytes", "dev", Some(foreign)).expect("append");
        let (items, attempted) = super::collect_dirty(
            &pool,
            &app_key,
            &HashMap::new(),
            &HashSet::new(),
            "dev",
            5000,
        )
        .expect("collect");
        assert!(items.is_empty(), "no pushable items expected");
        assert!(attempted.contains_key("bad"), "high-water recorded");
        let cursors = super::acked_cursors(&items, &attempted, &[]);
        super::store_push_acks(&pool, &cursors).expect("acks");
        assert!(
            crate::db::db_get(&pool, &super::pushed_key("bad"), None)
                .unwrap()
                .is_some(),
            "cursor must advance past un-pushable rows (finding C4)"
        );
        let _ = std::fs::remove_dir_all(&root);
    }

    /// The active-workspace push must never collect a note owned by another
    /// workspace (a shared-with-me note in the active db), and the note-scoped
    /// path must collect exactly the one note it names.
    #[test]
    fn collect_dirty_skips_foreign_notes_and_only_note_restricts() {
        use std::collections::{HashMap, HashSet};
        let (pool, root) = unique_temp_db("beaver-foreign-skip");
        let app_key = [5u8; 32];
        crate::db::yjs_append(&pool, "mine", &valid_update("a"), "dev", Some(app_key))
            .expect("append mine");
        crate::db::yjs_append(&pool, "foreign", &valid_update("b"), "dev", Some(app_key))
            .expect("append foreign");

        let skip: HashSet<String> = ["foreign".to_string()].into_iter().collect();
        let (items, _) = super::collect_dirty_filtered(
            &pool,
            &app_key,
            &HashMap::new(),
            &HashSet::new(),
            None,
            "dev",
            5000,
            None,
            &skip,
        )
        .expect("collect active");
        let ids: Vec<String> = items.iter().map(|i| i.note_id.clone()).collect();
        assert_eq!(
            ids,
            vec!["mine".to_string()],
            "a foreign-owned note must be excluded from the active push"
        );

        let (items, _) = super::collect_dirty_filtered(
            &pool,
            &app_key,
            &HashMap::new(),
            &HashSet::new(),
            None,
            "dev",
            5000,
            Some("foreign"),
            &HashSet::new(),
        )
        .expect("collect one");
        let ids: Vec<String> = items.iter().map(|i| i.note_id.clone()).collect();
        assert_eq!(
            ids,
            vec!["foreign".to_string()],
            "only_note pins the shared note"
        );

        let _ = std::fs::remove_dir_all(&root);
    }

    /// The active-workspace push must still exclude a shared-with-me note after
    /// `encryption_lock` wiped the crypto session. Ownership is a durable fact
    /// about the note, so the window between unlock and the JS re-registration
    /// cannot open.
    #[test]
    fn active_push_still_skips_foreign_note_after_lock() {
        use crate::shared::AppState;
        let (pool, root) = unique_temp_db("beaver-owner-durable");
        let state = AppState::new(root.clone(), root.clone(), None);

        // A note invited into this workspace but owned by another one. This is
        // what JS registration records.
        crate::db::note_owner_set(&pool, "foreign", "ws-other").expect("record owner");
        crate::db::yjs_append(&pool, "mine", &valid_update("a"), "dev", None).expect("append mine");
        crate::db::yjs_append(&pool, "foreign", &valid_update("b"), "dev", None)
            .expect("append foreign");
        {
            let mut s = state.crypto.session.write().unwrap();
            s.foreign_shared_notes
                .insert("foreign".to_string(), "ws-other".to_string());
        }

        // `encryption_lock`.
        state.crypto.session.write().unwrap().reset();

        let skip = super::push_skip_set(&state, &pool, "ws-mine").unwrap_or_default();
        let (items, _) = super::collect_dirty_filtered(
            &pool,
            &[5u8; 32],
            &std::collections::HashMap::new(),
            &std::collections::HashSet::new(),
            None,
            "dev",
            5000,
            None,
            &skip,
        )
        .expect("collect");
        let ids: Vec<String> = items.iter().map(|i| i.note_id.clone()).collect();
        assert!(
            !ids.contains(&"foreign".to_string()),
            "a note owned by another workspace must never be pushed into the caller's \
             own workspace, even straight after a lock: got {ids:?}"
        );
        assert!(ids.contains(&"mine".to_string()), "own note still pushed");

        let _ = std::fs::remove_dir_all(&root);
    }

    /// A note shared with other accounts must not be re-sealed with the account
    /// items key after a lock, which would produce an envelope no peer can open.
    /// The collaboration key itself is zeroized on lock by design, so the push
    /// must defer instead.
    #[test]
    fn push_defers_shared_note_after_lock_instead_of_resealing_v5() {
        use crate::shared::AppState;
        let (pool, root) = unique_temp_db("beaver-shared-durable");
        let state = AppState::new(root.clone(), root.clone(), None);
        let app_key = [5u8; 32];

        crate::db::yjs_append(&pool, "shared", &valid_update("a"), "dev", Some(app_key))
            .expect("append shared");
        crate::db::note_share_expect(&pool, "shared", true).expect("mark shared");
        {
            let mut s = state.crypto.session.write().unwrap();
            s.expected_shared_notes.insert("shared".to_string());
        }

        // `encryption_lock` zeroes the key ring and every mark.
        state.crypto.session.write().unwrap().reset();
        assert!(
            state
                .crypto
                .session
                .read()
                .unwrap()
                .shared_note_keys
                .is_empty(),
            "precondition: lock clears the key ring"
        );

        let expected = super::expected_shared_set(&state, &pool).unwrap_or_default();
        let (items, attempted) = super::collect_dirty_filtered(
            &pool,
            &app_key,
            &std::collections::HashMap::new(),
            &expected,
            None,
            "dev",
            5000,
            None,
            &std::collections::HashSet::new(),
        )
        .expect("collect");
        assert!(
            items.is_empty(),
            "a shared note with no key must be deferred, not sealed v5: got {:?}",
            items.iter().map(|i| i.note_id.clone()).collect::<Vec<_>>()
        );
        assert!(
            !attempted.contains_key("shared"),
            "the push cursor must stay behind the deferred note"
        );

        let _ = std::fs::remove_dir_all(&root);
    }

    #[test]
    fn decode_append_store_skips_bad_rows_instead_of_failing() {
        use std::collections::HashMap;
        let (pool, root) = unique_temp_db("beaver-bad-row");
        let key = [5u8; 32];
        let good = v5_envelope(&key, "good", 1000, &valid_update("hello"));
        let raw = vec![
            (
                "bad".to_string(),
                super::RemoteUpdate {
                    key: "bad~~d~~1000~~1.yjs.json".into(),
                    data: "!!!not-base64!!!".into(),
                },
            ),
            (
                "good".to_string(),
                super::RemoteUpdate {
                    key: "good~~d~~1000~~1.yjs.json".into(),
                    data: b64(&good),
                },
            ),
            (
                "bad2".to_string(),
                super::RemoteUpdate {
                    key: "not-a-commit-key".into(),
                    data: b64(&good),
                },
            ),
        ];
        let mut pending = HashMap::new();
        pending.insert(
            "bad".to_string(),
            serde_json::json!({"d": {"ts": 1000, "sequence": 1}}),
        );
        let (applied, pulled) = match super::decode_append_store(
            &pool,
            &key,
            &HashMap::new(),
            raw,
            pending,
            Vec::new(),
        ) {
            Ok(v) => v,
            Err(_) => panic!("one bad row must not fail the whole pull (finding C5)"),
        };
        assert!(applied.contains(&"good".to_string()));
        assert_eq!(pulled, 1);
        assert_eq!(
            crate::db::db_get(&pool, &super::ckpt_key("bad"), None)
                .unwrap()
                .as_deref(),
            Some("{\"d\":{\"sequence\":1,\"ts\":1000}}"),
            "the malformed row is skipped instead of freezing the doc"
        );
        assert!(
            crate::db::db_get(&pool, &super::gap_key("bad"), None)
                .unwrap()
                .is_some(),
            "the skipped row must leave a gap marker for the snapshot heal"
        );
        let _ = std::fs::remove_dir_all(&root);
    }

    /// C11: an authentic-but-corrupt update (decrypts fine, not a valid yjs
    /// update) is skipped, but its note is marked as gapped so a later snapshot
    /// restores the state: holding the checkpoint froze every later row.
    #[test]
    fn decode_append_store_holds_checkpoint_for_corrupt_update() {
        use std::collections::HashMap;
        let (pool, root) = unique_temp_db("beaver-corrupt-update");
        let key = [5u8; 32];
        let envelope = v5_envelope(&key, "n1", 1000, b"authentic but corrupt");
        let raw = vec![(
            "n1".to_string(),
            super::RemoteUpdate {
                key: "n1~~d~~1000~~1.yjs.json".into(),
                data: b64(&envelope),
            },
        )];
        let mut pending = HashMap::new();
        pending.insert(
            "n1".to_string(),
            serde_json::json!({"d": {"ts": 1000, "sequence": 1}}),
        );
        let result =
            super::decode_append_store(&pool, &key, &HashMap::new(), raw, pending, Vec::new());
        assert!(result.is_ok());
        assert!(
            crate::db::db_get(&pool, &super::ckpt_key("n1"), None)
                .unwrap()
                .is_some(),
            "the checkpoint advances so later rows are not blocked"
        );
        assert!(
            crate::db::db_get(&pool, &super::gap_key("n1"), None)
                .unwrap()
                .is_some(),
            "a corrupt-but-authentic update must leave a gap marker (finding C11)"
        );
        let _ = std::fs::remove_dir_all(&root);
    }

    #[test]
    fn acked_cursors_do_not_jump_over_rejected_chunks() {
        use std::collections::{HashMap, HashSet};
        let item = |note: &str, row_id: i64, seq: u64| super::PushItem {
            note_id: note.to_string(),
            row_id,
            key: String::new(),
            data: String::new(),
            device: "d".to_string(),
            ts: 0,
            seq,
            size: 0,
        };
        // Note A spans two chunks; its batch-wide high-water mark is row 4.
        let items = vec![
            item("A", 1, 11),
            item("A", 2, 12),
            item("A", 3, 13),
            item("A", 4, 14),
        ];
        let global: HashMap<String, (i64, u64)> =
            [("A".to_string(), (4, 14))].into_iter().collect();

        // Chunk 0 (rows 1-2) accepted; chunk 1 (rows 3-4) rejected with a 401.
        let rejected = vec![
            (0..2, ["A".to_string()].into_iter().collect::<HashSet<_>>()),
            (2..4, HashSet::new()),
        ];
        let cursors = super::acked_cursors(&items, &global, &rejected);
        assert_eq!(
            cursors.get("A"),
            Some(&(2, 12)),
            "cursor must stop at the last acked chunk, never jump to the global high-water mark"
        );

        // Every chunk accepted: the note may advance to the global mark so
        // deliberately-skipped trailing rows do not pin the queue.
        let all = vec![
            (0..2, ["A".to_string()].into_iter().collect::<HashSet<_>>()),
            (2..4, ["A".to_string()].into_iter().collect::<HashSet<_>>()),
        ];
        let cursors = super::acked_cursors(&items, &global, &all);
        assert_eq!(cursors.get("A"), Some(&(4, 14)));
    }

    #[test]
    fn checkpoint_held_when_a_note_partially_decrypts() {
        use std::collections::HashMap;
        let raw: HashMap<String, usize> = [("n1".to_string(), 3), ("n2".to_string(), 1)]
            .into_iter()
            .collect();
        // n1 dropped one update, n2 decoded fully.
        let decoded: HashMap<String, usize> = [("n1".to_string(), 2), ("n2".to_string(), 1)]
            .into_iter()
            .collect();
        assert!(!super::fully_decoded_counts(&raw, &decoded, "n1"));
        assert!(super::fully_decoded_counts(&raw, &decoded, "n2"));
        assert!(!super::fully_decoded_counts(&raw, &decoded, "absent"));
        let none: HashMap<String, usize> = HashMap::new();
        assert!(!super::fully_decoded_counts(&raw, &none, "n1"));
    }

    #[test]
    fn pushed_event_requires_count_and_ids() {
        let mk = |pushed: u64, ids: Vec<String>| super::PushOutcome {
            pushed,
            unauthorized: false,
            note_ids: ids,
        };
        assert!(mk(1, vec!["n1".into()]).has_pushed());
        assert!(!mk(0, vec!["n1".into()]).has_pushed());
        assert!(!mk(1, Vec::new()).has_pushed());
        assert!(!mk(0, Vec::new()).has_pushed());
    }

    #[test]
    fn local_cloud_flags_detect_notes_and_checkpoints() {
        use std::{fs, path::PathBuf, time::SystemTime};

        fn unique_temp_dir(prefix: &str) -> PathBuf {
            let ts = SystemTime::now()
                .duration_since(SystemTime::UNIX_EPOCH)
                .expect("clock ok")
                .as_nanos();
            std::env::temp_dir().join(format!("{prefix}-{ts}-{}", std::process::id()))
        }

        let root = unique_temp_dir("beaver-notes-cloud-flags");
        let _ = fs::create_dir_all(&root);
        let pool = crate::db::open_pool(&root.join("data.db")).expect("pool");

        assert_eq!(super::local_cloud_flags(&pool).unwrap(), (false, false));

        // The `meta` doc alone is not a local note.
        crate::db::yjs_append(&pool, super::META_DOC_ID, b"x", "dev", None).expect("append meta");
        assert_eq!(super::local_cloud_flags(&pool).unwrap(), (false, false));

        crate::db::yjs_append(&pool, "n1", b"x", "dev", None).expect("append note");
        crate::db::db_set(&pool, "sync:cloud:ckpt:n1", "{}", None).expect("ckpt");
        assert_eq!(super::local_cloud_flags(&pool).unwrap(), (true, true));

        let _ = fs::remove_dir_all(&root);
    }

    fn v6_envelope(seal_key: &[u8; 32], note: &str, ts: u64, update: &[u8]) -> Vec<u8> {
        let aad = format!("{note}-{ts}");
        let (iv, enc) = crate::shared::aead_encrypt_bytes(seal_key, update, &aad).unwrap();
        serde_json::to_vec(&serde_json::json!({
            "v": crate::shared::SHARED_PAYLOAD_VERSION,
            "meta": { "device": "d", "ts": ts as i64, "sequence": 1, "noteId": note },
            "iv": iv,
            "enc": enc,
        }))
        .unwrap()
    }

    fn v5_envelope(seal_key: &[u8; 32], note: &str, ts: u64, update: &[u8]) -> Vec<u8> {
        let aad = format!("{note}-{ts}");
        let (iv, enc) = crate::shared::aead_encrypt_bytes(seal_key, update, &aad).unwrap();
        serde_json::to_vec(&serde_json::json!({
            "v": crate::shared::SYNC_PAYLOAD_VERSION,
            "meta": { "device": "d", "ts": ts as i64, "sequence": 1, "noteId": note },
            "iv": iv,
            "enc": enc,
        }))
        .unwrap()
    }

    fn b64(bytes: &[u8]) -> String {
        use base64::Engine as _;
        super::BASE64.encode(bytes)
    }

    fn valid_update(text: &str) -> Vec<u8> {
        use yrs::{Doc, ReadTxn, StateVector, Text, Transact};
        let doc = Doc::new();
        let t = doc.get_or_insert_text("t");
        let mut txn = doc.transact_mut();
        t.insert(&mut txn, 0, text);
        txn.encode_state_as_update_v1(&StateVector::default())
    }

    #[test]
    fn v6_shared_key_decrypts_across_accounts_but_not_without_it() {
        let account_a = [1u8; 32];
        let account_b = [2u8; 32];
        let shared = [9u8; 32];
        let note = "n-shared";
        let update = b"cross-account update".to_vec();
        let raw = v6_envelope(&shared, note, 1000, &update);

        // A different account's items key cannot open v6, but the shared key can.
        assert!(super::decrypt_remote_update(&account_b, &[], &raw, note, "d", 1000, 1).is_none());
        assert!(super::decrypt_remote_update(&account_a, &[], &raw, note, "d", 1000, 1).is_none());
        let out = super::decrypt_remote_update(&account_b, &[shared], &raw, note, "d", 1000, 1)
            .expect("shared key must decrypt a peer's v6 update");
        assert_eq!(out.3, update);
    }

    /// L8: after a collaborator is removed and the note key rotated, older v6
    /// rows sealed with the previous key must still decrypt while new content
    /// seals under the newest key. An unknown key ring fails closed.
    #[test]
    fn shared_key_ring_decrypts_older_generation_and_seals_newest() {
        let app = [3u8; 32];
        let old = [7u8; 32];
        let new = [8u8; 32];
        let note = "n-rotated";
        let old_raw = v6_envelope(&old, note, 1000, b"pre-rotation");
        let new_raw = v6_envelope(&new, note, 1001, b"post-rotation");

        // Newest-first ring opens both rows.
        assert_eq!(
            super::decrypt_remote_update(&app, &[new, old], &old_raw, note, "d", 1000, 1)
                .expect("previous key must still open pre-rotation history")
                .3,
            b"pre-rotation".to_vec()
        );
        assert_eq!(
            super::decrypt_remote_update(&app, &[new, old], &new_raw, note, "d", 1001, 1)
                .expect("current key opens post-rotation content")
                .3,
            b"post-rotation".to_vec()
        );
        // Dropping the previous generation makes the old row unreadable: the
        // fail-closed property is real, not a fallback to the items key.
        assert!(super::decrypt_remote_update(&app, &[new], &old_raw, note, "d", 1000, 1).is_none());
        assert!(
            super::decrypt_remote_update(&app, &[[9u8; 32]], &new_raw, note, "d", 1001, 1)
                .is_none()
        );
    }

    #[test]
    fn legacy_v5_items_key_rows_stay_readable() {
        let account = [3u8; 32];
        let other = [4u8; 32];
        let note = "n-legacy";
        let update = b"personal update".to_vec();
        let raw = v5_envelope(&account, note, 2000, &update);

        let out = super::decrypt_remote_update(&account, &[], &raw, note, "d", 2000, 1)
            .expect("v5 stays readable with the items key");
        assert_eq!(out.3, update);
        // Byte identity holds: the wrong items key fails closed.
        assert!(super::decrypt_remote_update(&other, &[], &raw, note, "d", 2000, 1).is_none());
    }

    #[test]
    fn collect_dirty_seals_registered_shared_note_as_v6() {
        use std::{fs, time::SystemTime};

        let ts = SystemTime::now()
            .duration_since(SystemTime::UNIX_EPOCH)
            .expect("clock ok")
            .as_nanos();
        let root =
            std::env::temp_dir().join(format!("beaver-shared-seal-{ts}-{}", std::process::id()));
        let _ = fs::create_dir_all(&root);
        let pool = crate::db::open_pool(&root.join("data.db")).expect("pool");

        let app_key = [5u8; 32];
        let shared = [6u8; 32];
        crate::db::yjs_append(&pool, "shared-note", b"update-a", "dev", Some(app_key))
            .expect("append shared");
        crate::db::yjs_append(&pool, "personal-note", b"update-b", "dev", Some(app_key))
            .expect("append personal");

        let shared_keys: std::collections::HashMap<String, Vec<[u8; 32]>> =
            [("shared-note".to_string(), vec![shared])]
                .into_iter()
                .collect();
        let (items, _) = super::collect_dirty(
            &pool,
            &app_key,
            &shared_keys,
            &std::collections::HashSet::new(),
            "dev",
            5000,
        )
        .expect("collect");

        let decode = |s: &str| {
            base64::Engine::decode(&base64::engine::general_purpose::STANDARD, s).expect("b64")
        };
        let version_for = |note: &str| -> u8 {
            let item = items.iter().find(|i| i.note_id == note).expect("item");
            let raw = decode(&item.data);
            let env: serde_json::Value = serde_json::from_slice(&raw).expect("json");
            env.get("v").and_then(|v| v.as_u64()).expect("v") as u8
        };
        assert_eq!(
            version_for("shared-note"),
            crate::shared::SHARED_PAYLOAD_VERSION
        );
        assert_eq!(
            version_for("personal-note"),
            crate::shared::SYNC_PAYLOAD_VERSION
        );

        // The shared-note envelope opens with the shared key, not the app key.
        let item = items.iter().find(|i| i.note_id == "shared-note").unwrap();
        let raw = decode(&item.data);
        let note = "shared-note";
        assert!(
            super::decrypt_remote_update(&app_key, &[shared], &raw, note, "dev", 5000, 1).is_some()
        );
        assert!(super::decrypt_remote_update(&app_key, &[], &raw, note, "dev", 5000, 1).is_none());

        let _ = fs::remove_dir_all(&root);
    }

    /// L8: a rotated note's ring seals new content with the newest key (index 0)
    /// even though an older key is retained for decrypting history.
    #[test]
    fn collect_dirty_seals_rotated_note_with_newest_key() {
        use std::collections::{HashMap, HashSet};

        let (pool, root) = unique_temp_db("beaver-rotate-seal");
        let app_key = [5u8; 32];
        let old = [6u8; 32];
        let new = [7u8; 32];
        crate::db::yjs_append(&pool, "shared-note", b"update-a", "dev", Some(app_key))
            .expect("append shared");

        let ring: HashMap<String, Vec<[u8; 32]>> = [("shared-note".to_string(), vec![new, old])]
            .into_iter()
            .collect();
        let (items, _) = super::collect_dirty(&pool, &app_key, &ring, &HashSet::new(), "dev", 6000)
            .expect("collect");
        let item = items
            .iter()
            .find(|i| i.note_id == "shared-note")
            .expect("item");
        let raw = base64::Engine::decode(&base64::engine::general_purpose::STANDARD, &item.data)
            .expect("b64");
        let note = "shared-note";
        assert!(
            super::decrypt_remote_update(&app_key, &[new], &raw, note, "dev", 6000, 1).is_some(),
            "new content must seal under the newest key"
        );
        assert!(
            super::decrypt_remote_update(&app_key, &[old], &raw, note, "dev", 6000, 1).is_none(),
            "older key must not open newly sealed content"
        );

        let _ = std::fs::remove_dir_all(&root);
    }

    fn unique_temp_db(prefix: &str) -> (crate::db::DbPool, std::path::PathBuf) {
        use std::time::SystemTime;
        let ts = SystemTime::now()
            .duration_since(SystemTime::UNIX_EPOCH)
            .expect("clock ok")
            .as_nanos();
        let root = std::env::temp_dir().join(format!("{prefix}-{ts}-{}", std::process::id()));
        let _ = std::fs::create_dir_all(&root);
        let pool = crate::db::open_pool(&root.join("data.db")).expect("pool");
        (pool, root)
    }

    fn seed_held_state(pool: &crate::db::DbPool, note: &str) {
        // Simulate a wedge: a hold marker the pull left behind, a checkpoint
        // PR-3 already advanced, and a live breach marker.
        crate::db::db_set(pool, &super::ckpt_key(note), "12345", None).expect("seed ckpt");
        crate::db::db_set(pool, &super::hold_key(note), "1", None).expect("seed hold");
        crate::db::db_set(pool, &super::breach_key(note), "1", None).expect("seed breach");
    }

    fn ring_reset_fired(pool: &crate::db::DbPool, note: &str) -> bool {
        crate::db::db_get(pool, &super::ckpt_key(note), None)
            .expect("ckpt get")
            .is_none()
            && crate::db::db_get(pool, &super::hold_key(note), None)
                .expect("hold get")
                .is_none()
    }

    #[test]
    fn reset_first_registration_recovers_breach_once() {
        let (pool, root) = unique_temp_db("beaver-ring-reset");
        let note = "wedged-note";
        let key: [u8; 32] = [7u8; 32];
        seed_held_state(&pool, note);

        super::reset_checkpoint_on_ring_change(&pool, note, &[key]).expect("register");
        assert!(
            ring_reset_fired(&pool, note),
            "first key after breach must rewind checkpoints"
        );
        assert!(
            crate::db::db_get(&pool, &super::breach_key(note), None)
                .expect("breach get")
                .is_none(),
            "breach marker consumed by the fire"
        );

        // The tombstone must cap recovery: re-plant a checkpoint and re-register
        // the SAME ring — the wedged note still has undecryptable rows, but the
        // recovery must not re-arm on every sweep.
        crate::db::db_set(&pool, &super::ckpt_key(note), "67890", None).expect("re-seed ckpt");
        super::reset_checkpoint_on_ring_change(&pool, note, &[key]).expect("re-register");
        assert!(
            crate::db::db_get(&pool, &super::ckpt_key(note), None)
                .expect("ckpt get")
                .is_some(),
            "same-ring re-registration must not rewind again"
        );
        let _ = std::fs::remove_dir_all(&root);
    }

    #[test]
    fn reset_first_registration_without_breach_does_nothing() {
        let (pool, root) = unique_temp_db("beaver-ring-quiet");
        let note = "calm-note";
        let key: [u8; 32] = [7u8; 32];
        // Held state without a breach marker: routine boot registration.
        crate::db::db_set(&pool, &super::ckpt_key(note), "12345", None).expect("seed ckpt");

        super::reset_checkpoint_on_ring_change(&pool, note, &[key]).expect("register");
        assert!(
            crate::db::db_get(&pool, &super::ckpt_key(note), None)
                .expect("ckpt get")
                .is_some(),
            "routine first registration must not rewind checkpoints"
        );
        let _ = std::fs::remove_dir_all(&root);
    }

    #[test]
    fn shared_workspace_flag_reads_the_durable_mark() {
        let (pool, root) = unique_temp_db("beaver-wsshared");
        let app_key: [u8; 32] = [3u8; 32];
        let seed = |key: &str, value: serde_json::Value| {
            let envelope = crate::commands::storage::encrypt_store_row_with_key(
                key, value, &app_key, "test-key",
            )
            .expect("seal flag");
            crate::db::db_set(&pool, key, &envelope.to_string(), Some(app_key)).expect("seed flag");
        };
        seed("wsShared:ws-a", serde_json::json!(true));
        seed("wsShared:ws-b", serde_json::json!(false));
        // A plaintext row is not what the data store writes, and it must not
        // read as a shared mark: accepting it was the bug that let shared
        // workspaces seal items-key payloads.
        crate::db::db_set(&pool, "wsShared:ws-c", "\"true\"", Some(app_key)).expect("seed raw");

        assert!(super::shared_workspace_flag(&pool, &app_key, Some("ws-a")).expect("read"));
        assert!(!super::shared_workspace_flag(&pool, &app_key, Some("ws-b")).expect("read"));
        assert!(!super::shared_workspace_flag(&pool, &app_key, Some("ws-c")).expect("read"));
        assert!(!super::shared_workspace_flag(&pool, &app_key, Some("ws-missing")).expect("read"));
        assert!(!super::shared_workspace_flag(&pool, &app_key, None).expect("read"));
        let _ = std::fs::remove_dir_all(&root);
    }

    #[test]
    fn reset_ring_change_still_rewinds_and_stabilizes() {
        let (pool, root) = unique_temp_db("beaver-ring-change");
        let note = "changing-note";
        let old_key: [u8; 32] = [7u8; 32];
        let new_key: [u8; 32] = [8u8; 32];
        let newer_key: [u8; 32] = [9u8; 32];
        seed_held_state(&pool, note);

        // First registration (recovery fire), then a real ring change.
        super::reset_checkpoint_on_ring_change(&pool, note, &[old_key]).expect("register old");
        assert!(ring_reset_fired(&pool, note));

        crate::db::db_set(&pool, &super::ckpt_key(note), "999", None).expect("re-seed ckpt");
        super::reset_checkpoint_on_ring_change(&pool, note, &[new_key]).expect("register new");
        assert!(
            ring_reset_fired(&pool, note),
            "a real ring change must rewind"
        );

        // A ring change also rewinds the push cursor so rows sealed under the
        // replaced ring are re-sealed and re-uploaded for peers. The write
        // sequence must survive: identities are (note, device, clock), so reset
        // it and the re-upload would collide with the existing rows and vanish.
        crate::db::db_set(&pool, &super::pushed_key(note), "42", None).expect("seed pushed");
        crate::db::db_set(&pool, &super::wseq_key(note), "7", None).expect("seed wseq");
        super::reset_checkpoint_on_ring_change(&pool, note, &[newer_key]).expect("register newer");
        assert!(
            crate::db::db_get(&pool, &super::pushed_key(note), None)
                .expect("pushed get")
                .is_none(),
            "a ring change must rewind the push cursor"
        );
        assert_eq!(
            crate::db::db_get(&pool, &super::wseq_key(note), None)
                .expect("wseq get")
                .as_deref(),
            Some("7"),
            "the push sequence must not be reused"
        );

        // Same ring again: stable, no further rewinds.
        crate::db::db_set(&pool, &super::ckpt_key(note), "999", None).expect("re-seed ckpt");
        super::reset_checkpoint_on_ring_change(&pool, note, &[newer_key]).expect("re-register");
        assert!(
            crate::db::db_get(&pool, &super::ckpt_key(note), None)
                .expect("ckpt get")
                .is_some(),
            "unchanged ring must leave the checkpoint alone"
        );
        let _ = std::fs::remove_dir_all(&root);
    }

    #[test]
    fn pull_status_allows_only_initialized() {
        // Regression anchor for the E→Duo wedge: a second device must not
        // pull journal rows before the owner's seed finished.
        assert!(super::pull_status_allows(Some("initialized")));
        assert!(!super::pull_status_allows(Some("empty")));
        assert!(!super::pull_status_allows(Some("initializing")));
        assert!(!super::pull_status_allows(Some("recovering")));
        assert!(!super::pull_status_allows(Some("")));
        assert!(!super::pull_status_allows(None));
    }

    #[test]
    fn reset_head_flip_alone_does_not_rewind_but_sealed_key_eviction_does() {
        let (pool, root) = unique_temp_db("beaver-ring-headflip");
        let note = "flipping-note";
        let old_key: [u8; 32] = [7u8; 32];
        let new_key: [u8; 32] = [8u8; 32];
        let evicted_key: [u8; 32] = [9u8; 32];

        // Register [new, old], then "seal" a push with old (the ring tail).
        super::reset_checkpoint_on_ring_change(&pool, note, &[new_key, old_key]).expect("register");
        crate::db::db_set(
            &pool,
            &super::sealkey_key(note),
            &super::seal_key_fingerprint(&old_key),
            None,
        )
        .expect("seed sealkey");

        // Same set, flipped head: peers try every ring key, so no rewind.
        crate::db::db_set(&pool, &super::ckpt_key(note), "999", None).expect("re-seed ckpt");
        super::reset_checkpoint_on_ring_change(&pool, note, &[old_key, new_key])
            .expect("re-register flipped");
        assert!(
            crate::db::db_get(&pool, &super::ckpt_key(note), None)
                .expect("ckpt get")
                .is_some(),
            "a head flip with the sealed key still in the ring must not rewind"
        );

        // Sealed-with key evicted from the ring entirely: rewind even though
        // the ring set is unchanged since the last registration.
        crate::db::db_set(
            &pool,
            &super::sealkey_key(note),
            &super::seal_key_fingerprint(&evicted_key),
            None,
        )
        .expect("reseal with evicted key");
        super::reset_checkpoint_on_ring_change(&pool, note, &[old_key, new_key])
            .expect("re-register same set");
        assert!(
            crate::db::db_get(&pool, &super::ckpt_key(note), None)
                .expect("ckpt get")
                .is_none(),
            "sealed key leaving the ring must rewind for re-sealing"
        );
        let _ = std::fs::remove_dir_all(&root);
    }

    /// C1: a note the client marks shared, but whose collaboration key is not
    /// registered yet, must not be sealed with the account items key and must
    /// not have its push cursor advanced. Registering the key resumes the push
    /// as v6.
    #[test]
    fn collect_dirty_defers_expected_shared_note_without_key() {
        use std::collections::{HashMap, HashSet};

        let (pool, root) = unique_temp_db("beaver-defer-shared");
        let app_key = [5u8; 32];
        let shared = [6u8; 32];
        crate::db::yjs_append(&pool, "shared-note", b"update-a", "dev", Some(app_key))
            .expect("append shared");
        crate::db::yjs_append(&pool, "personal-note", b"update-b", "dev", Some(app_key))
            .expect("append personal");

        let expected: HashSet<String> = ["shared-note".to_string()].into_iter().collect();
        let no_keys: HashMap<String, Vec<[u8; 32]>> = HashMap::new();

        // Marked shared, no key registered: the note is deferred entirely.
        let (items, attempted) =
            super::collect_dirty(&pool, &app_key, &no_keys, &expected, "dev", 5000)
                .expect("collect");
        assert!(
            !items.iter().any(|i| i.note_id == "shared-note"),
            "expected-shared note with no key must not be sealed"
        );
        assert!(
            !attempted.contains_key("shared-note"),
            "the push cursor must not advance past the deferred rows"
        );
        // Personal notes keep the exact v5 items-key behaviour.
        let personal = items
            .iter()
            .find(|i| i.note_id == "personal-note")
            .expect("personal note still pushed");
        let decode = |s: &str| {
            base64::Engine::decode(&base64::engine::general_purpose::STANDARD, s).unwrap()
        };
        let personal_env: serde_json::Value =
            serde_json::from_slice(&decode(&personal.data)).unwrap();
        assert_eq!(
            personal_env["v"].as_u64().unwrap(),
            crate::shared::SYNC_PAYLOAD_VERSION as u64
        );

        // Ack everything actually sent: only the personal cursor advances.
        let all: HashSet<String> = items.iter().map(|i| i.note_id.clone()).collect();
        let cursors = super::acked_cursors(&items, &attempted, &[(0..items.len(), all)]);
        super::store_push_acks(&pool, &cursors).expect("acks");
        assert!(
            crate::db::db_get(&pool, &super::pushed_key("personal-note"), None)
                .unwrap()
                .is_some()
        );
        assert!(
            crate::db::db_get(&pool, &super::pushed_key("shared-note"), None)
                .unwrap()
                .is_none()
        );

        // Registration resumes the push: now the note seals v6 and is eligible.
        let keys: HashMap<String, Vec<[u8; 32]>> = [("shared-note".to_string(), vec![shared])]
            .into_iter()
            .collect();
        let (items2, attempted2) =
            super::collect_dirty(&pool, &app_key, &keys, &expected, "dev", 5001).expect("collect");
        let item = items2
            .iter()
            .find(|i| i.note_id == "shared-note")
            .expect("sealed once the key lands");
        let env: serde_json::Value = serde_json::from_slice(&decode(&item.data)).unwrap();
        assert_eq!(
            env["v"].as_u64().unwrap(),
            crate::shared::SHARED_PAYLOAD_VERSION as u64
        );
        assert!(attempted2.contains_key("shared-note"));

        let _ = std::fs::remove_dir_all(&root);
    }

    /// C1: a personal (unmarked) note still seals v5 and round-trips with the
    /// items key, exactly as before the deferral.
    #[test]
    fn collect_dirty_seals_personal_note_v5_and_round_trips() {
        use std::collections::{HashMap, HashSet};

        let (pool, root) = unique_temp_db("beaver-personal-v5");
        let app_key = [5u8; 32];
        let update = b"personal payload".to_vec();
        crate::db::yjs_append(&pool, "personal-note", &update, "dev", Some(app_key))
            .expect("append personal");

        let (items, _) = super::collect_dirty(
            &pool,
            &app_key,
            &HashMap::new(),
            &HashSet::new(),
            "dev",
            7000,
        )
        .expect("collect");
        let item = items
            .iter()
            .find(|i| i.note_id == "personal-note")
            .expect("personal sealed");
        let raw = base64::Engine::decode(&base64::engine::general_purpose::STANDARD, &item.data)
            .expect("b64");
        let env: serde_json::Value = serde_json::from_slice(&raw).expect("json");
        assert_eq!(
            env["v"].as_u64().unwrap(),
            crate::shared::SYNC_PAYLOAD_VERSION as u64
        );
        // A peer with the items key round-trips; a different key fails closed.
        let (_, _, _, bytes) =
            super::decrypt_remote_update(&app_key, &[], &raw, "personal-note", "dev", 7000, 1)
                .expect("items key opens v5");
        assert_eq!(bytes, update);
        assert!(super::decrypt_remote_update(
            &[9u8; 32],
            &[],
            &raw,
            "personal-note",
            "dev",
            7000,
            1
        )
        .is_none());

        let _ = std::fs::remove_dir_all(&root);
    }

    /// C2: the push seal and the pull append are sealing writers that must
    /// block while a key migration holds the barrier, then proceed once it is
    /// released (primitive-level, like the migration guard test).
    #[test]
    fn sync_sealing_writers_block_while_migration_barrier_held() {
        use std::collections::{HashMap, HashSet};
        use std::sync::mpsc;
        use std::time::Duration;

        let (pool, root) = unique_temp_db("beaver-writer-barrier");
        let key = [5u8; 32];
        crate::db::yjs_append(&pool, "personal-note", b"update", "dev", Some(key)).expect("append");

        for writer in ["push-seal", "pull-append"] {
            let guard = crate::shared::begin_migration();
            let (tx, rx) = mpsc::channel();
            let pool = pool.clone();
            let handle = std::thread::spawn(move || {
                if writer == "push-seal" {
                    let _ = super::collect_dirty_guarded(
                        &pool,
                        super::WriterKey::Explicit([5u8; 32]),
                        &HashMap::new(),
                        &HashSet::new(),
                        None,
                        "dev",
                        5000,
                        None,
                        &HashSet::new(),
                    );
                } else {
                    let _ = super::decode_append_store_guarded(
                        &pool,
                        super::WriterKey::Explicit([5u8; 32]),
                        &HashMap::new(),
                        Vec::new(),
                        HashMap::new(),
                        Vec::new(),
                    );
                }
                tx.send(()).expect("send");
            });

            assert!(
                rx.recv_timeout(Duration::from_millis(75)).is_err(),
                "{writer} must block while the migration guard is held"
            );
            drop(guard);
            assert!(
                rx.recv_timeout(Duration::from_secs(5)).is_ok(),
                "{writer} must proceed once the migration guard is released"
            );
            handle.join().expect("join");
        }

        let _ = std::fs::remove_dir_all(&root);
    }

    /// Live-server harness: drives the real push/pull code against a running
    /// Beaver-Sync instance. Hermetic `cargo test` never runs these (`#[ignore]`;
    /// they also self-skip without env). Run via scripts/cloud-live/engine.sh:
    /// `cargo test -- --ignored live_`.
    mod live {
        use yrs::{
            updates::decoder::Decode, Doc, GetString, ReadTxn, StateVector, Text, Transact, Update,
        };

        use crate::sync::cloud::{sync_cloud_pull_with, sync_cloud_push_with, CloudFail};
        use crate::sync::local::get_or_create_device_id;

        fn unwrap<T>(r: Result<T, CloudFail>, what: &str) -> T {
            match r {
                Ok(v) => v,
                Err(CloudFail::Unauthorized) => panic!("{what}: unauthorized"),
                Err(CloudFail::Typed(e)) => panic!("{what}: {}", e.status_str()),
                Err(CloudFail::Fatal(e)) => panic!("{what}: fatal {e:?}"),
            }
        }

        fn cfg() -> Option<(String, String, String)> {
            let url = std::env::var("BEAVER_LIVE_URL").ok()?;
            let token = std::env::var("BEAVER_LIVE_TOKEN").ok()?;
            let ws = std::env::var("BEAVER_LIVE_WS").ok()?;
            if url.is_empty() || token.is_empty() || ws.is_empty() {
                return None;
            }
            Some((url, token, ws))
        }

        fn pool(tag: &str) -> (crate::db::DbPool, std::path::PathBuf) {
            // ponytail: temp-dir pools, no AppHandle; add shared-vault key setup if live tests ever need distinct keys.
            let dir = std::env::temp_dir().join(format!(
                "beaver-live-{tag}-{}-{}",
                std::process::id(),
                std::time::SystemTime::now()
                    .duration_since(std::time::UNIX_EPOCH)
                    .expect("clock ok")
                    .as_nanos()
            ));
            std::fs::create_dir_all(&dir).unwrap();
            let pool = crate::db::open_pool(&dir.join("data.db")).expect("pool");
            (pool, dir)
        }

        fn update(text: &str) -> Vec<u8> {
            let doc = Doc::new();
            let t = doc.get_or_insert_text("content");
            let mut txn = doc.transact_mut();
            t.insert(&mut txn, 0, text);
            txn.encode_state_as_update_v1(&StateVector::default())
        }

        fn read_text(pool: &crate::db::DbPool, key: &[u8; 32], note: &str) -> String {
            let doc = Doc::new();
            let t = doc.get_or_insert_text("content");
            let rows = crate::db::yjs_get_updates(pool, note, Some(*key)).expect("read rows");
            assert!(!rows.is_empty(), "expected rows for {note}");
            for (_, blob) in rows {
                let update = Update::decode_v1(&blob).expect("decode update");
                doc.transact_mut().apply_update(update).expect("apply");
            }
            let txn = doc.transact_mut();
            t.get_string(&txn)
        }

        fn now_ms() -> u64 {
            chrono::Utc::now().timestamp_millis().max(0) as u64
        }

        #[tokio::test]
        #[ignore]
        async fn live_push_pull_roundtrip() {
            let Some((url, token, ws)) = cfg() else {
                eprintln!("skip: set BEAVER_LIVE_URL/_TOKEN/_WS");
                return;
            };
            // Same vault key on both sides = two vault-joined devices.
            let key = [7u8; 32];
            // Unique per run: the workspace is reused, so a fixed note id
            // made every run pull the rows of the previous runs (measured:
            // "hello from ahello from a + bhello from ahello from a").
            let note = format!("liveprobe-{}", now_ms());
            let (pool_a, dir_a) = pool("a");
            let (pool_b, dir_b) = pool("b");
            let dev_a = unwrap(
                get_or_create_device_id(&pool_a).map_err(CloudFail::from),
                "device a",
            );
            let dev_b = unwrap(
                get_or_create_device_id(&pool_b).map_err(CloudFail::from),
                "device b",
            );
            assert_ne!(dev_a, dev_b);

            crate::db::yjs_append(&pool_a, &note, &update("hello from a"), "t", Some(key))
                .expect("append a");
            let push = unwrap(
                sync_cloud_push_with(&pool_a, &key, &dev_a, now_ms(), &ws, &url, &token).await,
                "push a",
            );
            assert!(push.pushed >= 1, "nothing pushed");
            assert!(push.note_ids.contains(&note));

            let pull = unwrap(
                sync_cloud_pull_with(&pool_b, &key, &ws, &url, &token).await,
                "pull b",
            );
            assert!(pull.applied.contains(&note));
            assert_eq!(read_text(&pool_b, &key, &note), "hello from a");

            // And back: B's edit must reach A.
            crate::db::yjs_append(&pool_b, &note, &update("hello from a + b"), "t", Some(key))
                .expect("append b");
            // NOTE: appending a full-state update supersedes; text converges to latest writer.
            let push_b = unwrap(
                sync_cloud_push_with(&pool_b, &key, &dev_b, now_ms(), &ws, &url, &token).await,
                "push b",
            );
            assert!(push_b.pushed >= 1);
            let pull_a = unwrap(
                sync_cloud_pull_with(&pool_a, &key, &ws, &url, &token).await,
                "pull a",
            );
            assert!(pull_a.applied.contains(&note));

            // Echo dynamics (same as folder transport): a row a pull wrote is
            // tagged `remote:<device>` and is never re-pushed, so the relay
            // cannot echo forever. The contract is quiescence, not per-round
            // emptiness: a device may re-receive its own row once (idempotent),
            // and the next pull stores the checkpoint that covers it.
            let echo = unwrap(
                sync_cloud_push_with(&pool_a, &key, &dev_a, now_ms(), &ws, &url, &token).await,
                "echo push",
            );
            assert_eq!(echo.pushed, 0, "a row a pull wrote must not be re-pushed");
            let _ = unwrap(
                sync_cloud_pull_with(&pool_b, &key, &ws, &url, &token).await,
                "pull b2",
            );
            let _ = unwrap(
                sync_cloud_pull_with(&pool_a, &key, &ws, &url, &token).await,
                "pull a2",
            );
            let quiet_a = unwrap(
                sync_cloud_push_with(&pool_a, &key, &dev_a, now_ms(), &ws, &url, &token).await,
                "quiet push a",
            );
            assert_eq!(quiet_a.pushed, 0);
            let quiet_b = unwrap(
                sync_cloud_push_with(&pool_b, &key, &dev_b, now_ms(), &ws, &url, &token).await,
                "quiet push b",
            );
            assert_eq!(quiet_b.pushed, 0);
            // Quiescence: both sides now pull nothing and push nothing, which
            // is the property that matters (no infinite relay).
            let final_a = unwrap(
                sync_cloud_pull_with(&pool_a, &key, &ws, &url, &token).await,
                "final pull a",
            );
            assert!(final_a.applied.is_empty(), "A must be quiet");
            let final_b = unwrap(
                sync_cloud_pull_with(&pool_b, &key, &ws, &url, &token).await,
                "final pull b",
            );
            assert!(final_b.applied.is_empty(), "B must be quiet");

            let _ = std::fs::remove_dir_all(&dir_a);
            let _ = std::fs::remove_dir_all(&dir_b);
        }

        #[tokio::test]
        #[ignore]
        async fn live_failed_push_keeps_cursor() {
            let Some((url, token, ws)) = cfg() else {
                eprintln!("skip: set BEAVER_LIVE_URL/_TOKEN/_WS");
                return;
            };
            let key = [7u8; 32];
            let note = format!("liveprobe2-{}", now_ms());
            let (pool_a, dir_a) = pool("c");
            let dev_a = unwrap(
                get_or_create_device_id(&pool_a).map_err(CloudFail::from),
                "device",
            );
            crate::db::yjs_append(
                &pool_a,
                &note,
                &update("unauthorized first"),
                "t",
                Some(key),
            )
            .expect("append");

            // Bad token: server 401/403 → unauthorized flag, cursor NOT advanced.
            let bad = unwrap(
                sync_cloud_push_with(&pool_a, &key, &dev_a, now_ms(), &ws, &url, "bogus-token")
                    .await,
                "bad-token push returns report",
            );
            assert!(bad.unauthorized, "expected unauthorized flag");
            assert_eq!(bad.pushed, 0);

            // Good token replays the same rows (idempotent device+sequence keys).
            let good = unwrap(
                sync_cloud_push_with(&pool_a, &key, &dev_a, now_ms(), &ws, &url, &token).await,
                "good push",
            );
            assert!(good.pushed >= 1);
            assert!(good.note_ids.contains(&note));

            let _ = std::fs::remove_dir_all(&dir_a);
        }
    }
}
