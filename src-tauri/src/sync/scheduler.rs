use std::collections::HashSet;
use std::path::PathBuf;
use std::sync::atomic::{AtomicBool, AtomicU64, Ordering};
use std::sync::{Mutex, OnceLock};
use std::time::{Duration, Instant};

use serde::Serialize;
use tauri::{AppHandle, Emitter, Manager};

#[cfg(desktop)]
use notify::{RecommendedWatcher, RecursiveMode, Watcher};

use super::assets::sync_cloud_assets;
use super::bootstrap::{bootstrap_from_snapshots, heal_gaps, seed_cloud_workspace};
use super::cloud::{
    local_cloud_flags, sync_cloud_pull, sync_cloud_push, CloudFail, SyncError, SyncStatus,
    DEFAULT_API_URL,
};
use super::local::LOCAL_FOLDER_KEY;
use crate::db;
use crate::shared::{current_app_key, data_pool, stable_sync_folder_identity, AppError, AppState};

/// Full-cycle cadence (mirrors the JS engine 30s pull timer).
const TICK_INTERVAL: Duration = Duration::from_secs(30);
/// WS-notify kicks coalesce here before a tick runs.
const KICK_DEBOUNCE: Duration = Duration::from_millis(200);
/// Dirty pushes coalesce here so a keystroke burst becomes one request.
const DIRTY_COALESCE: Duration = Duration::from_millis(600);
/// Pushes closer than this after a successful push are skipped unless forced
/// (mirrors JS `CLOUD_PUSH_MIN_INTERVAL_MS`).
const PUSH_MIN_INTERVAL: Duration = Duration::from_secs(30);
/// A note's local `note_content` log is folded back into one row once it grows
/// past this many rows (the meta doc hit 1.8M rows before a manual compaction).
/// Hundreds, not thousands: a single document's log stays small without
/// compacting on every edit.
const MAX_NOTE_UPDATES_BEFORE_COMPACTION: i64 = 500;
/// Consecutive seed failures before seeding stops for this identity
/// (dead-letter). Identity change, Stop, and seed success reset the count;
/// plain `sync_start` re-runs (boot/auth/manual sync) deliberately do not,
/// or the cap would never hold. Prevents the every-tick retry loop a
/// persistent 409/400 used to cause.
const SEED_MAX_FAILURES: u32 = 10;

/// Exponential backoff budget for transports: 1s floor, doubling per
/// consecutive failure, 60s cap. `record_success` resets to the floor.
/// The scheduler parks pushes for the current delay on 429/5xx; 401 stops
/// pushing via the auth gate below; offline skips silently (typed `Offline`).
#[derive(Default)]
pub struct RetryBudget {
    consecutive: u32,
}

impl RetryBudget {
    pub fn new() -> Self {
        Self::default()
    }

    pub fn delay_ms(&self, attempt: u32) -> u64 {
        1_000u64
            .saturating_mul(2_u64.pow(attempt.saturating_sub(1).min(6)))
            .min(60_000)
    }

    pub fn record_failure(&mut self) {
        self.consecutive = self.consecutive.saturating_add(1);
    }

    pub fn record_success(&mut self) {
        self.consecutive = 0;
    }

    fn current_delay_ms(&self) -> u64 {
        self.delay_ms(self.consecutive.max(1))
    }
}

/// Cloud identity + folder target, owned by JS (account store) and passed in
/// on every command; the scheduler only caches the latest copy in memory.
#[derive(Clone, Default)]
struct StoredConfig {
    workspace_id: String,
    server_url: String,
    token: String,
    folder_id: Option<String>,
    /// Active transport name from JS (`"folder"` or `"remote"`); `None` means
    /// unknown and is treated as cloud-enabled.
    transport: Option<String>,
    /// Human device label (e.g. "Pixel 9, Android") from JS; empty when the
    /// client did not send one. Sent as `x-device-label` on push so the server
    /// can show a real name in the admin instead of the hardcoded fallback.
    device_label: String,
}

/// Folder-only transport means the Rust tick must not touch the cloud.
fn cloud_enabled(transport: Option<&str>) -> bool {
    transport != Some("folder")
}

/// Status to report when the folder transport's local cycle fails: a
/// non-complete status for folder-only transports, so sync does not look
/// healthy while nothing transfers (finding F3). Cloud transports surface
/// their own errors through the cloud arms.
fn folder_failed_status(transport: Option<&str>) -> Option<&'static str> {
    if cloud_enabled(transport) {
        None
    } else {
        Some("folder-failed")
    }
}

#[derive(Clone, Copy, PartialEq)]
enum KickKind {
    Kick,
    Dirty,
    Shutdown,
}

struct SchedState {
    config: Option<StoredConfig>,
    backoff_until: Option<Instant>,
    seed_failures: u32,
    seed_backoff_until: Option<Instant>,
    retry: RetryBudget,
    /// Server 401/403: stop pushing until the identity inputs change.
    no_push_auth: bool,
    last_push_at: Option<Instant>,
    running: bool,
    tx: Option<tokio::sync::mpsc::UnboundedSender<KickKind>>,
}

impl SchedState {
    fn new() -> Self {
        Self {
            config: None,
            backoff_until: None,
            seed_failures: 0,
            seed_backoff_until: None,
            retry: RetryBudget::new(),
            no_push_auth: false,
            last_push_at: None,
            running: false,
            tx: None,
        }
    }
}

static SCHED: OnceLock<Mutex<SchedState>> = OnceLock::new();

fn sched() -> &'static Mutex<SchedState> {
    SCHED.get_or_init(|| Mutex::new(SchedState::new()))
}

/// Guards so the seed/bootstrap network probes stop repeating once they have
/// actually taken effect. Both stay clear after a skip/empty result (matching
/// the JS authority, which re-probes on every pull) and reset on `sync_stop`.
static SEED_ATTEMPTED: AtomicBool = AtomicBool::new(false);
static BOOTSTRAP_ATTEMPTED: AtomicBool = AtomicBool::new(false);
/// Set when the server rejects an owner-only sync call (`/sync/initialize/claim`
/// or `/sync/snapshot-promote`) with `not_workspace_owner` (role is not `owner`):
/// both are owner-only by policy, so every retry is futile for this identity.
/// Cleared wherever the seed/bootstrap flags clear.
static OWNER_ONLY_FORBIDDEN: AtomicBool = AtomicBool::new(false);

pub(crate) fn owner_only_forbidden() -> bool {
    OWNER_ONLY_FORBIDDEN.load(Ordering::Relaxed)
}

pub(crate) fn note_owner_only_forbidden() {
    OWNER_ONLY_FORBIDDEN.store(true, Ordering::Relaxed);
}

/// Serializes whole sync cycles. The 30s loop, a manual `sync_tick`, and a
/// dirty push can otherwise overlap and race the same cursors/rows; whichever
/// starts first wins and the rest no-op until it finishes.
static CYCLE_RUNNING: AtomicBool = AtomicBool::new(false);

/// A sync folder the OS refused this session. Retrying it every tick just
/// repeats the same denial; a folder change or a manual sync clears it.
static FOLDER_BLOCKED: AtomicBool = AtomicBool::new(false);

fn is_fs_access_error(err: &AppError) -> bool {
    matches!(err, AppError::Other(message) if message.starts_with("[fs-access]"))
}

/// Bumped whenever the scheduler is stopped. An in-flight tick captures the
/// value at entry and aborts at the next safe checkpoint; a running operation
/// is never dropped mid-write.
static CANCEL_EPOCH: AtomicU64 = AtomicU64::new(0);

fn cancel_epoch() -> u64 {
    CANCEL_EPOCH.load(Ordering::Acquire)
}

fn cancelled(epoch: u64) -> bool {
    cancel_epoch() != epoch
}

/// Notes with a compaction task in flight. A note still in here is skipped by
/// the next pass, so two compactions of one note never overlap.
static COMPACTING: OnceLock<Mutex<HashSet<String>>> = OnceLock::new();

fn compacting() -> &'static Mutex<HashSet<String>> {
    COMPACTING.get_or_init(|| Mutex::new(HashSet::new()))
}

/// Test-only lock serializing the handful of unit tests that mutate the
/// process-global [`CYCLE_RUNNING`] flag directly (`local_cycle_guard_*`,
/// `backup_import_refuses_*`). Without it, parallel `cargo test` threads see
/// each other's held guard and the guard assertions turn flaky. Production
/// never touches this.
#[cfg(test)]
pub(crate) static CYCLE_TEST_LOCK: Mutex<()> = Mutex::new(());

/// Clears [`CYCLE_RUNNING`] on every exit path, including panics.
pub(crate) struct CycleGuard;

impl Drop for CycleGuard {
    fn drop(&mut self) {
        CYCLE_RUNNING.store(false, Ordering::Release);
    }
}

/// `Some(guard)` when this call acquired the cycle; `None` when another cycle
/// is already running. Shared by the 30s loop, `run_tick`, dirty pushes and the
/// folder-only `sync:localCycle` command so none can overlap (findings F8/F12).
pub(crate) fn begin_cycle() -> Option<CycleGuard> {
    if CYCLE_RUNNING.swap(true, Ordering::AcqRel) {
        None
    } else {
        Some(CycleGuard)
    }
}

/// Watches the active folder transport's commits directory and kicks the
/// scheduler on any change, so a peer's writes are noticed in well under the
/// 30s tick. Recreated when the sync folder changes; dropped on `sync_stop`.
/// Our own commit writes also fire this, but a follow-up tick is a no-op once
/// the push cursor has advanced.
#[cfg(desktop)]
static FOLDER_WATCH: OnceLock<Mutex<Option<(PathBuf, RecommendedWatcher)>>> = OnceLock::new();

#[cfg(desktop)]
fn folder_watch() -> &'static Mutex<Option<(PathBuf, RecommendedWatcher)>> {
    FOLDER_WATCH.get_or_init(|| Mutex::new(None))
}

#[cfg(desktop)]
fn commits_dir_for(folder_id: &str) -> PathBuf {
    let base = PathBuf::from(folder_id);
    if base.file_name().and_then(|n| n.to_str()) == Some("commits") {
        base
    } else {
        base.join("BeaverNotesSync").join("commits")
    }
}

#[cfg(desktop)]
fn refresh_folder_watcher(
    tx: &tokio::sync::mpsc::UnboundedSender<KickKind>,
    folder_id: Option<&str>,
) {
    let desired = folder_id
        .filter(|f| !f.trim().is_empty() && !f.starts_with("scoped:"))
        .map(commits_dir_for);
    let mut slot = folder_watch().lock().unwrap_or_else(|e| e.into_inner());
    if slot.as_ref().map(|(p, _)| p.clone()) == desired {
        return;
    }
    *slot = None;
    let Some(dir) = desired else {
        return;
    };
    if let Err(e) = std::fs::create_dir_all(&dir) {
        crate::rs_log!("[sync] folder watch dir unavailable {}: {e}", dir.display());
        return;
    }
    let tx = tx.clone();
    match notify::recommended_watcher(move |res: notify::Result<notify::Event>| {
        if res.is_ok() {
            let _ = tx.send(KickKind::Kick);
        }
    }) {
        Ok(mut watcher) => match watcher.watch(&dir, RecursiveMode::NonRecursive) {
            Ok(()) => {
                crate::rs_log!("[sync] watching folder for changes: {}", dir.display());
                *slot = Some((dir, watcher));
            }
            Err(e) => crate::rs_log!("[sync] folder watch failed {}: {e}", dir.display()),
        },
        Err(e) => crate::rs_log!("[sync] watcher init failed: {e}"),
    }
}

#[cfg(not(desktop))]
fn refresh_folder_watcher(
    _tx: &tokio::sync::mpsc::UnboundedSender<KickKind>,
    _folder_id: Option<&str>,
) {
}

#[cfg(desktop)]
fn drop_folder_watcher() {
    if let Ok(mut slot) = folder_watch().lock() {
        *slot = None;
    }
}

#[cfg(not(desktop))]
fn drop_folder_watcher() {}

fn emit_status(app: &AppHandle, status: &str) {
    let _ = app.emit("sync:status", serde_json::json!({ "status": status }));
}

/// Progress payload keys MUST match the JS listener in
/// `src/store/sync-progress.js` (`{ phase, processed, total }`), not the
/// plan's `{ phase, done, total }`.
fn emit_progress(app: &AppHandle, phase: &str, processed: u64, total: u64) {
    let _ = app.emit(
        "sync:progress",
        serde_json::json!({ "phase": phase, "processed": processed, "total": total }),
    );
}

fn emit_applied(app: &AppHandle, note_ids: &[String]) {
    let _ = app.emit("sync:applied", serde_json::json!({ "noteIds": note_ids }));
}

/// Best-effort: reports ids from chunks genuinely pushed this call, even when a
/// later chunk 401/403s and the cycle ends `authorization-failed`. A future JS
/// hook must not read this as "cycle succeeded".
fn emit_pushed(app: &AppHandle, note_ids: &[String]) {
    let _ = app.emit("sync:pushed", serde_json::json!({ "noteIds": note_ids }));
}

fn emit_error(app: &AppHandle, message: &str) {
    let _ = app.emit("sync:error", serde_json::json!({ "message": message }));
}

/// Per-tick telemetry (payload keys mirror the camelCase `sync:status`
/// convention): wall-clock cycle time plus what the tick moved.
fn emit_telemetry(app: &AppHandle, cycle_ms: u128, pushed: u64, pulled: u64, pending_icloud: u64) {
    let _ = app.emit(
        "sync:telemetry",
        serde_json::json!({
            "cycleMs": cycle_ms,
            "pushed": pushed,
            "pulled": pulled,
            "pendingIcloud": pending_icloud,
        }),
    );
}

/// Fail-closed server URLs only (mirrors the JS account store gate).
fn resolve_server_url(input: Option<String>) -> Result<String, AppError> {
    let raw = input
        .unwrap_or_default()
        .trim()
        .trim_end_matches('/')
        .to_string();
    if raw.is_empty() {
        return Ok(DEFAULT_API_URL.to_string());
    }
    // Schemes are case-insensitive (RFC 3986) and mobile keyboards
    // autocapitalize the first character, so `Http://host` must be accepted.
    let scheme = raw.to_ascii_lowercase();
    if scheme.starts_with("http://") || scheme.starts_with("https://") {
        Ok(raw)
    } else {
        Err(AppError::Other(
            "sync: refusing non-http(s) server URL".into(),
        ))
    }
}

/// `true` only for a vault that exists but is not unlocked. Pre-vault (still in
/// onboarding, no manifest yet) is not "locked": there is nothing to unlock,
/// and telling the user so sends them to a Settings action that cannot exist.
fn should_report_locked(active: bool, key_loaded: bool) -> bool {
    active && !key_loaded
}

fn is_locked(app: &AppHandle) -> bool {
    let state = app.state::<AppState>();
    current_app_key(state.inner()).ok().flatten().is_none()
}

fn sched_lock() -> Result<std::sync::MutexGuard<'static, SchedState>, AppError> {
    sched().lock().map_err(|e| AppError::Other(e.to_string()))
}

fn is_running() -> bool {
    sched().lock().map(|s| s.running).unwrap_or(false)
}

fn note_backoff() {
    if let Ok(mut s) = sched().lock() {
        s.retry.record_failure();
        let delay = s.retry.current_delay_ms();
        s.backoff_until = Some(Instant::now() + Duration::from_millis(delay));
    }
}

fn note_success() {
    if let Ok(mut s) = sched().lock() {
        s.retry.record_success();
        s.backoff_until = None;
    }
}

fn reset_seed_budget(state: &mut SchedState) {
    state.seed_failures = 0;
    state.seed_backoff_until = None;
}

/// Record a seed failure: exponential backoff (shared `RetryBudget` delays)
/// and a dead-letter cap. Returns the consecutive-failure count.
fn note_seed_failed() -> u32 {
    match sched().lock() {
        Ok(mut s) => {
            s.seed_failures = s.seed_failures.saturating_add(1);
            let delay = s.retry.delay_ms(s.seed_failures.max(1));
            s.seed_backoff_until = Some(Instant::now() + Duration::from_millis(delay));
            s.seed_failures
        }
        Err(_) => 0,
    }
}

fn note_seed_succeeded() {
    if let Ok(mut s) = sched().lock() {
        reset_seed_budget(&mut s);
    }
}

fn seed_retry_allowed() -> bool {
    match sched().lock() {
        Ok(s) => {
            s.seed_failures < SEED_MAX_FAILURES
                && s.seed_backoff_until
                    .map(|until| Instant::now() >= until)
                    .unwrap_or(true)
        }
        Err(_) => true,
    }
}

fn note_pushed() {
    if let Ok(mut s) = sched().lock() {
        s.last_push_at = Some(Instant::now());
    }
}

fn note_auth_blocked() {
    if let Ok(mut s) = sched().lock() {
        s.no_push_auth = true;
    }
}

/// Budget gate for pushes: parked on 429 backoff or 401 stop-push.
fn push_allowed() -> bool {
    sched()
        .lock()
        .map(|s| {
            !s.no_push_auth
                && s.backoff_until
                    .map(|until| Instant::now() >= until)
                    .unwrap_or(true)
        })
        .unwrap_or(true)
}

fn push_due(force: bool) -> bool {
    if force || push_allowed() {
        return force
            || sched()
                .lock()
                .map(|s| {
                    s.last_push_at
                        .map(|at| at.elapsed() >= PUSH_MIN_INTERVAL)
                        .unwrap_or(true)
                })
                .unwrap_or(true);
    }
    false
}

/// Seed only when this device has local notes and no seed has taken effect
/// this session.
fn should_seed(has_notes: bool) -> bool {
    has_notes && !SEED_ATTEMPTED.load(Ordering::Relaxed) && seed_retry_allowed()
}

/// Bootstrap until snapshots have actually been applied. An empty probe (no
/// docs yet) must not close the guard, else a workspace seeded later in the
/// session would never be picked up.
fn should_bootstrap(has_checkpoints: bool) -> bool {
    !has_checkpoints && !BOOTSTRAP_ATTEMPTED.load(Ordering::Relaxed)
}

/// Cheap DB read feeding `should_seed`/`should_bootstrap`; `None` (pool or
/// local state unavailable) skips both. Failures are logged, never silently
/// dropped.
fn local_cloud_state(app: &AppHandle) -> Option<(bool, bool)> {
    let state = app.state::<AppState>();
    let pool = match data_pool(app, state.inner()) {
        Ok(pool) => pool,
        Err(e) => {
            crate::rs_log!("[sync] seed/bootstrap probe: data pool unavailable: {e}");
            return None;
        }
    };
    match local_cloud_flags(&pool) {
        Ok(flags) => Some(flags),
        Err(e) => {
            crate::rs_log!("[sync] seed/bootstrap probe: local state read failed: {e}");
            None
        }
    }
}

/// Fold a cloud failure into the tick exactly like the pull/push arms:
/// Throttled → backoff + status, Unauthorized/Fatal → emit + abort. A dead
/// session is an expected condition, not a success, so it aborts the tick like
/// any other error instead of retrying silently.
fn absorb_cloud_fail(
    app: &AppHandle,
    fail: CloudFail,
    status: &mut &'static str,
) -> Result<(), AppError> {
    match fail {
        CloudFail::Typed(t) => {
            if matches!(t, SyncError::Throttled) {
                note_backoff();
            }
            *status = t.status_str();
            Ok(())
        }
        CloudFail::Unauthorized => {
            note_auth_blocked();
            *status = "authorization-failed";
            let e = cloud_fail_to_app(CloudFail::Unauthorized);
            emit_error(app, &e.to_string());
            Err(e)
        }
        CloudFail::Fatal(e) => {
            emit_error(app, &e.to_string());
            Err(e)
        }
    }
}

/// Compact every note whose local update log grew past
/// [`MAX_NOTE_UPDATES_BEFORE_COMPACTION`] rows. Deliberately spawned off the
/// tick: compaction rewrites a note's whole log under an IMMEDIATE write
/// transaction, and awaiting it inline would hold the cycle open and block the
/// sync loop's own writes. A locked vault is skipped silently and retried on a
/// later tick; a failed compaction (validation refusal, transient DB error) just
/// leaves the note over threshold for the next pass — never a user-facing error.
fn queue_compaction(app: &AppHandle) {
    if is_locked(app) {
        return;
    }
    let state = app.state::<AppState>();
    let Ok(pool) = data_pool(app, state.inner()) else {
        return;
    };
    let Ok(note_ids) = super::assets::live_note_ids(&pool) else {
        return;
    };
    let app = app.clone();
    tauri::async_runtime::spawn(async move {
        for note_id in note_ids {
            if db::yjs_row_count(&pool, &note_id).unwrap_or(0) <= MAX_NOTE_UPDATES_BEFORE_COMPACTION
            {
                continue;
            }
            let first = compacting()
                .lock()
                .unwrap_or_else(|e| e.into_inner())
                .insert(note_id.clone());
            if !first {
                continue;
            }
            let _ = super::merge::compact_note(app.clone(), note_id.clone()).await;
            if let Ok(mut set) = compacting().lock() {
                set.remove(&note_id);
            }
        }
    });
}

async fn run_tick(app: &AppHandle, force: bool) -> Result<SyncStatus, AppError> {
    let Some(_cycle) = begin_cycle() else {
        return Ok(SyncStatus::with_status("syncing"));
    };
    let start = Instant::now();
    let epoch = cancel_epoch();
    let out = run_tick_inner(app, force, epoch).await;
    if let Ok(s) = &out {
        emit_telemetry(
            app,
            start.elapsed().as_millis(),
            s.pushed,
            s.pulled,
            s.pending_icloud,
        );
    }
    queue_compaction(app);
    out
}

async fn run_tick_inner(app: &AppHandle, force: bool, epoch: u64) -> Result<SyncStatus, AppError> {
    emit_status(app, "syncing");
    let cfg = sched().lock().map(|s| s.config.clone()).unwrap_or(None);
    let Some(cfg) = cfg else {
        emit_status(app, "idle");
        return Ok(SyncStatus::with_status("idle"));
    };
    // Onboarding has not created a vault yet (no manifest): sync has nothing
    // it could move, and reporting "unlock-required" would point the user at a
    // vault that does not exist. Stay quiet until the password step lands.
    let vault = {
        let state = app.state::<AppState>();
        state
            .crypto
            .session
            .read()
            .map(|s| (s.active, s.app_data_key.is_some()))
            // Fail closed: an unreadable session is treated as a locked vault.
            .unwrap_or((true, false))
    };
    if !vault.0 {
        emit_status(app, "idle");
        return Ok(SyncStatus::with_status("idle"));
    }
    // Gate: locked session → typed status, no push.
    if should_report_locked(vault.0, vault.1) {
        emit_status(app, SyncError::Locked.status_str());
        return Ok(SyncStatus::with_status(SyncError::Locked.status_str()));
    }

    let mut pushed = 0u64;
    let mut pulled = 0u64;
    let mut pending_icloud = 0u64;
    let mut applied: Vec<String> = Vec::new();
    let mut status = "complete";

    // Local folder first (Task 2 driver, reused as a command).
    if let Some(folder) = cfg.folder_id.clone() {
        if FOLDER_BLOCKED.load(Ordering::Acquire) && !force {
            crate::rs_log!(
                "[sync] local folder still blocked; waiting for a folder change or manual sync"
            );
        } else {
            match super::sync_local_cycle_unlocked(app.clone(), folder.clone()).await {
                Ok(stats) => {
                    FOLDER_BLOCKED.store(false, Ordering::Release);
                    pushed += stats.pushed;
                    pulled += stats.pulled;
                    pending_icloud += stats.pending_icloud;
                    applied.extend(stats.pulled_notes);
                }
                Err(AppError::EncryptionLocked) => {
                    crate::rs_log!(
                        "[sync] local cycle locked: no app key loaded (transport={:?}, folder={})",
                        cfg.transport,
                        folder
                    );
                    emit_status(app, SyncError::Locked.status_str());
                    return Ok(SyncStatus::with_status(SyncError::Locked.status_str()));
                }
                Err(e) => {
                    if is_fs_access_error(&e) {
                        FOLDER_BLOCKED.store(true, Ordering::Release);
                    }
                    crate::rs_log!("[sync] local cycle failed: {e}; continuing with cloud");
                    // A folder-transport failure must not end the tick `complete`,
                    // or sync looks healthy while nothing transfers (finding F3).
                    if let Some(failed) = folder_failed_status(cfg.transport.as_deref()) {
                        emit_error(app, &format!("sync: folder cycle failed: {e}"));
                        status = failed;
                    }
                }
            }
        }
    }

    // Report the folder pull's notes here, before the cloud phase: a cloud
    // failure returns from this function, and Rust never reports these ids
    // again (the cursor advanced and the rows are in the vector), so a peer
    // note would stay invisible in the renderer until the app restarted.
    if !applied.is_empty() {
        emit_applied(app, &applied);
    }

    if cancelled(epoch) {
        emit_status(app, "idle");
        return Ok(SyncStatus::with_status("idle"));
    }

    if cloud_enabled(cfg.transport.as_deref())
        && !cfg.workspace_id.trim().is_empty()
        && !cfg.token.is_empty()
    {
        let (has_notes, has_checkpoints) = local_cloud_state(app).unwrap_or_else(|| {
            crate::rs_log!("[sync] seed/bootstrap guards defaulted (no local cloud state)");
            (false, false)
        });

        // Seed an empty cloud workspace from this device. `seed_cloud_workspace`
        // re-probes server state and no-ops when the workspace already exists or
        // another device won initialization. The probe — not local checkpoints —
        // decides: journal pushes/pulls can leave checkpoints while the server
        // workspace is still uninitialized, and gating on them skipped the seed
        // forever. An already-initialized probe latches via `Gate::Done`.
        if should_seed(has_notes) {
            emit_progress(app, "seed", 0, 0);
            match seed_cloud_workspace(app, &cfg.workspace_id, &cfg.server_url, &cfg.token).await {
                Ok(true) => {
                    note_seed_succeeded();
                    SEED_ATTEMPTED.store(true, Ordering::Relaxed);
                    // Do not latch BOOTSTRAP_ATTEMPTED here: Gate::Done also
                    // returns Ok(true) on a second device joining an already
                    // initialized workspace, and that device still needs the
                    // seeded snapshots bootstrapped. The bootstrap pass itself
                    // is a no-op on the origin device (cached snapshots valid).
                    crate::rs_log!("[sync] cloud workspace seeded/initialized");
                }
                Ok(false) => {
                    // Not (yet) seedable: a new workspace can 404 before it
                    // reports `empty`. Leave the guard clear so a later tick
                    // retries; the re-probe claims/publishes nothing once
                    // initialized.
                    crate::rs_log!("[sync] cloud seed skipped: workspace not seedable yet");
                }
                Err(fail) => {
                    // ponytail: temporary — Typed failures reach
                    // absorb_cloud_fail without logging, so a permanently
                    // failing seed retries silently forever. Drop once seeding
                    // failures surface through sync status alone.
                    let why = match &fail {
                        CloudFail::Typed(t) => t.status_str().to_string(),
                        CloudFail::Unauthorized => "unauthorized".to_string(),
                        CloudFail::Fatal(e) => e.to_string(),
                    };
                    crate::rs_log!("[sync] seed failed: {}", why);
                    let failures = note_seed_failed();
                    if failures >= SEED_MAX_FAILURES {
                        crate::rs_log!(
                            "[sync] seed giving up after {failures} consecutive failures (dead-letter; manual retry resets)"
                        );
                    }
                    absorb_cloud_fail(app, fail, &mut status)?
                }
            }
        }

        // Fresh device: pull the server's seeded snapshots before the regular
        // incremental pull. The DB probe keeps this off the steady-state path;
        // the attempt flag stops re-probing when the server has nothing yet.
        if should_bootstrap(has_checkpoints) && status == "complete" {
            emit_progress(app, "bootstrap", 0, 0);
            match bootstrap_from_snapshots(
                app,
                &cfg.workspace_id,
                &cfg.server_url,
                &cfg.token,
                &HashSet::new(),
            )
            .await
            {
                Ok((ids, complete)) => {
                    if !ids.is_empty() {
                        crate::rs_log!("[sync] bootstrap applied {} snapshots", ids.len());
                        pulled += ids.len() as u64;
                        // Surface them to the renderer like any applied note.
                        applied.extend(ids.iter().cloned());
                        let n = ids.len() as u64;
                        emit_progress(app, "bootstrap", n, n);
                    }
                    // Latch only on a complete pass; a partial one leaves the
                    // guard clear so the failed notes retry next tick.
                    if complete {
                        BOOTSTRAP_ATTEMPTED.store(true, Ordering::Relaxed);
                    } else {
                        crate::rs_log!(
                            "[sync] bootstrap incomplete; will retry remaining snapshots"
                        );
                    }
                }
                Err(fail) => absorb_cloud_fail(app, fail, &mut status)?,
            }
        }

        // A note that skipped an undecryptable row has a gap: only a snapshot
        // can bring the missing state back.
        if status == "complete" {
            match heal_gaps(app, &cfg.workspace_id, &cfg.server_url, &cfg.token).await {
                Ok(ids) if !ids.is_empty() => {
                    pulled += ids.len() as u64;
                    applied.extend(ids);
                }
                Ok(_) => {}
                Err(fail) => absorb_cloud_fail(app, fail, &mut status)?,
            }
        }

        emit_progress(app, "pull", 0, 0);
        match sync_cloud_pull(app, &cfg.workspace_id, &cfg.server_url, &cfg.token).await {
            Ok(out) => {
                pulled += out.pulled;
                // The renderer only learns about pulled content through this
                // event, and the pre-cloud emit above has already run. Without
                // this an open editor (and the note list) keeps the old body
                // until something else reloads it (F24).
                if !out.applied.is_empty() {
                    emit_applied(app, &out.applied);
                }
                applied.extend(out.applied);
                emit_progress(app, "pull", out.pulled, out.pulled);
            }
            Err(CloudFail::Typed(t)) => {
                if matches!(t, SyncError::Throttled) {
                    note_backoff();
                }
                status = t.status_str();
            }
            Err(CloudFail::Unauthorized) => {
                note_auth_blocked();
                status = "authorization-failed";
            }
            Err(CloudFail::Fatal(e)) => {
                emit_error(app, &e.to_string());
                return Err(e);
            }
        }
        if cancelled(epoch) {
            emit_status(app, "idle");
            return Ok(SyncStatus::with_status("idle"));
        }
        // Push rides the same gate: a failed pull (locked/decrypt/offline)
        // never pushes, matching the JS engine's abort-on-pull-error.
        if status == "complete" && push_due(force) {
            match sync_cloud_push(app, &cfg.workspace_id, &cfg.server_url, &cfg.token).await {
                Ok(out) => {
                    note_pushed();
                    pushed += out.pushed;
                    if out.has_pushed() {
                        emit_pushed(app, &out.note_ids);
                    }
                    if out.unauthorized {
                        note_auth_blocked();
                        status = "authorization-failed";
                    }
                }
                Err(CloudFail::Typed(t)) => {
                    if matches!(t, SyncError::Throttled) {
                        note_backoff();
                    }
                    status = t.status_str();
                }
                Err(CloudFail::Unauthorized) => {
                    note_auth_blocked();
                    status = "authorization-failed";
                }
                Err(CloudFail::Fatal(e)) => {
                    emit_error(app, &e.to_string());
                    return Err(e);
                }
            }
        }

        // NOTE(Phase B): version-history commit recording (`POST /commits`,
        // `cloud.js:1574-1611`) is intentionally not ported. It requires
        // `captureNoteSnapshot` → Tiptap `generateHTML` +
        // `yXmlFragmentToProsemirrorJSON` (`commit-snapshot.js`), which have no
        // Rust equivalent. Commit recording and history restore stay JS-side
        // until Phase B deletes the JS engine.

        if cancelled(epoch) {
            emit_status(app, "idle");
            return Ok(SyncStatus::with_status("idle"));
        }
        // Assets last, only on a fully successful cycle. Failure maps exactly
        // like the pull/push arms above.
        if status == "complete" {
            emit_progress(app, "assets", 0, 0);
            match sync_cloud_assets(app, &cfg.workspace_id, &cfg.server_url, &cfg.token).await {
                Ok(transferred) => {
                    crate::rs_log!("[sync] cloud assets synced: {transferred}");
                    emit_progress(app, "assets", transferred, transferred);
                }
                Err(fail) => absorb_cloud_fail(app, fail, &mut status)?,
            }
        }
    }

    if status == "complete" && pending_icloud > 0 {
        status = SyncError::ICloudPending.status_str();
    }
    if status == "complete" {
        note_success();
    }
    emit_status(app, status);
    Ok(SyncStatus {
        status: status.to_string(),
        pushed,
        pulled,
        pending_icloud,
        note_ids: applied,
    })
}

/// Immediate-on-dirty push: cloud goes through the budget gate; folder-only
/// transport lands commit files via a local cycle instead (no cloud to push
/// to). Failures stay silent here — the next tick surfaces persistent
/// problems.
async fn run_dirty_push(app: &AppHandle) {
    // Share the cycle guard with full ticks so a dirty push never overlaps the
    // loop's tick or a manual one.
    let Some(_cycle) = begin_cycle() else {
        return;
    };
    let cfg = sched().lock().map(|s| s.config.clone()).unwrap_or(None);
    let Some(cfg) = cfg else { return };
    if !cloud_enabled(cfg.transport.as_deref()) {
        // ponytail: full local cycle, not push-only — the dir listing is the
        // pull, and cursors make the no-op case cheap. This is what makes
        // folder sync realtime; the peer's folder watcher picks up the files.
        let Some(folder) = cfg.folder_id.filter(|f| !f.trim().is_empty()) else {
            return;
        };
        if is_locked(app) {
            return;
        }
        match super::sync_local_cycle_unlocked(app.clone(), folder).await {
            Ok(stats) if !stats.pulled_notes.is_empty() => emit_applied(app, &stats.pulled_notes),
            Ok(_) | Err(_) => {}
        }
        return;
    }
    if cfg.workspace_id.trim().is_empty() || cfg.token.is_empty() {
        return;
    }
    if is_locked(app) || !push_allowed() {
        return;
    }
    match sync_cloud_push(app, &cfg.workspace_id, &cfg.server_url, &cfg.token).await {
        Ok(out) => {
            note_pushed();
            note_success();
            if out.has_pushed() {
                emit_pushed(app, &out.note_ids);
            }
            if out.unauthorized {
                note_auth_blocked();
            }
        }
        Err(CloudFail::Typed(SyncError::Throttled)) => note_backoff(),
        Err(CloudFail::Unauthorized) => note_auth_blocked(),
        Err(_) => {}
    }
}

/// Swallow coalesced kicks; a shutdown poisons the drain and stops the loop.
fn drain_shutdown(rx: &mut tokio::sync::mpsc::UnboundedReceiver<KickKind>) -> bool {
    let mut shutdown = false;
    while let Ok(msg) = rx.try_recv() {
        if matches!(msg, KickKind::Shutdown) {
            shutdown = true;
        }
    }
    shutdown
}

fn spawn_loop(app: AppHandle, mut rx: tokio::sync::mpsc::UnboundedReceiver<KickKind>) {
    tauri::async_runtime::spawn(async move {
        run_tick(&app, false).await.ok();
        let mut interval = tokio::time::interval(TICK_INTERVAL);
        // The tick above covers startup; consume the immediate interval
        // firing so the cadence starts a full 30s out.
        interval.tick().await;
        loop {
            tokio::select! {
                _ = interval.tick() => {
                    if !is_running() {
                        break;
                    }
                    run_tick(&app, false).await.ok();
                }
                msg = rx.recv() => {
                    match msg {
                        None | Some(KickKind::Shutdown) => break,
                        Some(KickKind::Kick) => {
                            tokio::time::sleep(KICK_DEBOUNCE).await;
                            if drain_shutdown(&mut rx) || !is_running() {
                                break;
                            }
                            run_tick(&app, true).await.ok();
                        }
                        Some(KickKind::Dirty) => {
                            tokio::time::sleep(DIRTY_COALESCE).await;
                            if drain_shutdown(&mut rx) || !is_running() {
                                break;
                            }
                            run_dirty_push(&app).await;
                        }
                    }
                }
            }
        }
        if let Ok(mut s) = sched().lock() {
            s.running = false;
            s.tx = None;
        }
    });
}

/// Store the latest JS-owned config (clearing the 401 stop-push and backoff
/// when the identity inputs change) and return the loop sender, spawning the
/// loop on first use.
fn ensure_loop(
    app: &AppHandle,
    workspace_id: String,
    server_url: Option<String>,
    token: String,
    folder_id: Option<String>,
    transport: Option<String>,
    device_label: Option<String>,
) -> Result<tokio::sync::mpsc::UnboundedSender<KickKind>, AppError> {
    let cfg = StoredConfig {
        workspace_id,
        server_url: resolve_server_url(server_url)?,
        token,
        folder_id: folder_id.filter(|s| !s.trim().is_empty()),
        transport: transport.filter(|s| !s.trim().is_empty()),
        device_label: device_label.unwrap_or_default(),
    };
    let mut state = sched_lock()?;
    let identity_changed = state
        .config
        .as_ref()
        .map(|c| {
            c.workspace_id != cfg.workspace_id
                || c.server_url != cfg.server_url
                || c.token != cfg.token
        })
        .unwrap_or(true);
    if identity_changed {
        state.no_push_auth = false;
        state.backoff_until = None;
        reset_seed_budget(&mut state);
        // New workspace/account: allow seed/bootstrap to probe once again.
        SEED_ATTEMPTED.store(false, Ordering::Relaxed);
        BOOTSTRAP_ATTEMPTED.store(false, Ordering::Relaxed);
        // New identity may be the owner: allow owner-only calls again.
        OWNER_ONLY_FORBIDDEN.store(false, Ordering::Relaxed);
    }
    // NOTE: no unconditional seed-budget reset here. `sync_start` re-runs on
    // boot/auth/manual sync; resetting would defeat the dead-letter cap.
    // Manual recovery is Stop (clears the budget) then Sync now.
    let folder_changed = state.config.as_ref().and_then(|c| c.folder_id.clone()) != cfg.folder_id;
    if folder_changed {
        FOLDER_BLOCKED.store(false, Ordering::Release);
    }
    state.config = Some(cfg);
    let folder = state.config.as_ref().and_then(|c| c.folder_id.clone());
    // The local push cursors key on the note alone, so they only say "published
    // somewhere". A different folder is a different destination and has to be
    // handed the whole backlog once; the folder they were last used with is
    // remembered in the workspace pool so a restart (or a switch made while the
    // app was closed) still re-publishes. Cloud cursors are left alone.
    if let Some(current) = folder.clone() {
        let app_state = app.state::<AppState>();
        match data_pool(app, app_state.inner()) {
            Ok(pool) => {
                let last = db::db_get(&pool, LOCAL_FOLDER_KEY, None).ok().flatten();
                let last_identity = last.as_deref().map(stable_sync_folder_identity);
                let current_identity = stable_sync_folder_identity(current.as_str());
                if last_identity.as_deref() != Some(current_identity.as_str()) {
                    match crate::db::reset_local_push_cursors(&pool) {
                        Ok(n) => {
                            let _ = db::db_set(&pool, LOCAL_FOLDER_KEY, &current, None);
                            crate::rs_log!(
                                "[sync] local sync folder changed: re-publishing {n} push cursor(s)"
                            );
                        }
                        Err(e) => {
                            crate::rs_log!("[sync] local sync folder reset failed: {e}")
                        }
                    }
                }
            }
            Err(e) => crate::rs_log!("[sync] local sync folder check skipped: {e}"),
        }
    }
    if let Some(tx) = state.tx.clone() {
        refresh_folder_watcher(&tx, folder.as_deref());
        return Ok(tx);
    }
    let (tx, rx) = tokio::sync::mpsc::unbounded_channel();
    state.tx = Some(tx.clone());
    state.running = true;
    spawn_loop(app.clone(), rx);
    refresh_folder_watcher(&tx, folder.as_deref());
    Ok(tx)
}

/// The active cloud workspace id, when the scheduler has been configured.
/// Used to stamp local note-deletion tombstones so asset pruning stays
/// workspace-scoped; `None` (offline / not yet configured) records an
/// unknown-workspace tombstone that still prunes safely by unique note id.
pub(crate) fn active_workspace_id() -> Option<String> {
    sched().lock().ok().and_then(|s| {
        s.config
            .as_ref()
            .map(|c| c.workspace_id.clone())
            .filter(|w| !w.trim().is_empty())
    })
}

/// Human device label for `x-device-label` on push. Empty when JS did not
/// send one; the push path falls back to the hardcoded engine label then.
pub(crate) fn active_device_label() -> String {
    sched()
        .lock()
        .ok()
        .and_then(|s| s.config.as_ref().map(|c| c.device_label.clone()))
        .unwrap_or_default()
}

/// Cloud identity the scheduler was configured with — (workspace id, server
/// url, bearer token) — or `None` when sync has not been started. Lets work
/// outside the tick (the post-compaction snapshot upload) authenticate with
/// the same credentials instead of holding a second copy of them.
pub(crate) fn cloud_identity() -> Option<(String, String, String)> {
    sched().lock().ok().and_then(|s| {
        let c = s.config.as_ref()?;
        if c.workspace_id.trim().is_empty() || c.token.is_empty() {
            return None;
        }
        Some((
            c.workspace_id.clone(),
            c.server_url.clone(),
            c.token.clone(),
        ))
    })
}

/// Request a tick from the already-running scheduler (no-op when it has not
/// been started). Used after registering a shared note key so assets that were
/// skipped while the key was missing download on the next pass instead of
/// waiting for the 30s interval.
pub(crate) fn kick_if_running() {
    if let Ok(s) = sched().lock() {
        if let Some(tx) = &s.tx {
            let _ = tx.send(KickKind::Kick);
        }
    }
}

/// One full sync cycle: local folder (Task 2) + cloud pull/push, emitting
/// `sync:status` and `sync:applied { noteIds }`.
#[tauri::command]
#[specta::specta]
pub(crate) async fn sync_tick(app: AppHandle) -> Result<SyncStatus, AppError> {
    run_tick(&app, false).await
}

/// Start (or reconfigure) the background scheduler: immediate tick, then a
/// 30s interval plus debounced kick channels.
#[tauri::command]
#[specta::specta]
pub(crate) async fn sync_start(
    app: AppHandle,
    workspace_id: String,
    server_url: Option<String>,
    token: String,
    folder_id: Option<String>,
    transport: Option<String>,
    device_label: Option<String>,
) -> Result<SyncStatusPayload, AppError> {
    ensure_loop(
        &app,
        workspace_id,
        server_url,
        token,
        folder_id,
        transport,
        device_label,
    )?;
    Ok(SyncStatusPayload {
        status: "started".to_string(),
    })
}

#[tauri::command]
#[specta::specta]
pub(crate) async fn sync_stop() -> Result<(), AppError> {
    CANCEL_EPOCH.fetch_add(1, Ordering::AcqRel);
    let tx = sched().lock().map(|s| s.tx.clone()).unwrap_or(None);
    if let Ok(mut s) = sched().lock() {
        s.running = false;
        reset_seed_budget(&mut s);
    }
    SEED_ATTEMPTED.store(false, Ordering::Relaxed);
    BOOTSTRAP_ATTEMPTED.store(false, Ordering::Relaxed);
    OWNER_ONLY_FORBIDDEN.store(false, Ordering::Relaxed);
    drop_folder_watcher();
    if let Some(tx) = tx {
        let _ = tx.send(KickKind::Shutdown);
    }
    Ok(())
}

/// Stop the scheduler when the active workspace is about to change. Clears the
/// cached config so no later tick can push/pull the old workspace's identity
/// against the newly swapped data pool (finding C10); the JS side re-issues
/// `sync_start` with the new workspace's identity, which spawns a fresh loop.
pub(crate) fn stop_for_workspace_change() {
    CANCEL_EPOCH.fetch_add(1, Ordering::AcqRel);
    let tx = sched().lock().map(|s| s.tx.clone()).unwrap_or(None);
    if let Ok(mut s) = sched().lock() {
        s.running = false;
        s.config = None;
        reset_seed_budget(&mut s);
    }
    SEED_ATTEMPTED.store(false, Ordering::Relaxed);
    BOOTSTRAP_ATTEMPTED.store(false, Ordering::Relaxed);
    OWNER_ONLY_FORBIDDEN.store(false, Ordering::Relaxed);
    drop_folder_watcher();
    if let Some(tx) = tx {
        let _ = tx.send(KickKind::Shutdown);
    }
}

/// WS-notify path: coalesced (500ms) full tick, force-pushing past the idle
/// throttle floor.
#[tauri::command]
#[specta::specta]
pub(crate) async fn sync_kick(
    app: AppHandle,
    workspace_id: String,
    server_url: Option<String>,
    token: String,
    folder_id: Option<String>,
    transport: Option<String>,
    device_label: Option<String>,
) -> Result<(), AppError> {
    let tx = ensure_loop(
        &app,
        workspace_id,
        server_url,
        token,
        folder_id,
        transport,
        device_label,
    )?;
    let _ = tx.send(KickKind::Kick);
    Ok(())
}

/// Immediate-on-dirty cloud push without waiting for the tick: coalesced
/// ~1500ms and budget-gated (locked/offline/backoff/401 → skipped).
#[tauri::command]
#[specta::specta]
pub(crate) async fn sync_kick_dirty(
    app: AppHandle,
    workspace_id: String,
    server_url: Option<String>,
    token: String,
    folder_id: Option<String>,
    transport: Option<String>,
    device_label: Option<String>,
) -> Result<(), AppError> {
    let tx = ensure_loop(
        &app,
        workspace_id,
        server_url,
        token,
        folder_id,
        transport,
        device_label,
    )?;
    let _ = tx.send(KickKind::Dirty);
    Ok(())
}

/// Sync exactly one shared-with-me note under its owning workspace id. The
/// background loop stays scoped to the active workspace; this is the note-scoped
/// path an invited non-member uses. Emits `sync:applied` / `sync:pushed` like a
/// full tick so the client materialises the note.
#[tauri::command]
#[specta::specta]
pub(crate) async fn sync_cloud_note(
    app: AppHandle,
    note_id: String,
    workspace_id: String,
    server_url: Option<String>,
    token: String,
) -> Result<SyncStatus, AppError> {
    let url = server_url.unwrap_or_default();
    let (pull, push) = super::cloud::sync_cloud_note(&app, &note_id, &workspace_id, &url, &token)
        .await
        .map_err(cloud_fail_to_app)?;
    if !pull.applied.is_empty() {
        emit_applied(&app, &pull.applied);
    }
    if push.has_pushed() {
        emit_pushed(&app, &push.note_ids);
    }
    Ok(SyncStatus {
        status: "complete".to_string(),
        pushed: push.pushed,
        pulled: pull.pulled,
        pending_icloud: 0,
        note_ids: pull.applied,
    })
}

/// Surface a cloud failure as a command error without losing the typed gates.
fn cloud_fail_to_app(fail: CloudFail) -> AppError {
    match fail {
        CloudFail::Fatal(e) => e,
        CloudFail::Typed(e) => AppError::from(e),
        CloudFail::Unauthorized => AppError::Other("sync: unauthorized".into()),
    }
}

#[derive(Clone, Serialize, specta::Type)]
#[serde(rename_all = "camelCase")]
pub(crate) struct SyncStatusPayload {
    pub(crate) status: String,
}

#[cfg(test)]
mod tests {
    use super::cloud_enabled;

    #[test]
    fn cloud_enabled_only_skips_explicit_folder() {
        assert!(!cloud_enabled(Some("folder")));
        assert!(cloud_enabled(Some("cloud")));
        assert!(cloud_enabled(None));
    }

    /// Pre-vault onboarding must not report a locked vault: there is no
    /// manifest to unlock yet, so the banner would be a lie.
    #[test]
    fn locked_status_requires_an_existing_vault() {
        assert!(!super::should_report_locked(false, false));
        assert!(super::should_report_locked(true, false));
        assert!(!super::should_report_locked(true, true));
    }

    /// F3: a failed folder cycle must surface a non-complete status for a
    /// folder-only transport, and never override a cloud transport's own arms.
    #[test]
    fn folder_failure_yields_non_complete_status() {
        assert_eq!(
            super::folder_failed_status(Some("folder")),
            Some("folder-failed")
        );
        assert_eq!(super::folder_failed_status(Some("cloud")), None);
        assert_eq!(super::folder_failed_status(None), None);
    }

    #[test]
    fn backoff_grows_then_resets() {
        let mut b = super::RetryBudget::new();
        assert!(b.delay_ms(1) < b.delay_ms(4));
        b.record_success();
        assert_eq!(b.delay_ms(1), 1_000); // reset to floor
    }

    #[test]
    fn seed_and_bootstrap_guards() {
        super::SEED_ATTEMPTED.store(false, super::Ordering::Relaxed);
        super::BOOTSTRAP_ATTEMPTED.store(false, super::Ordering::Relaxed);
        assert!(super::should_seed(true));
        assert!(!super::should_seed(false));
        assert!(super::should_bootstrap(false));
        assert!(!super::should_bootstrap(true));

        super::SEED_ATTEMPTED.store(true, super::Ordering::Relaxed);
        super::BOOTSTRAP_ATTEMPTED.store(true, super::Ordering::Relaxed);
        assert!(!super::should_seed(true));
        assert!(!super::should_bootstrap(false));
    }

    #[test]
    fn seed_budget_backs_off_then_dead_letters() {
        super::note_seed_succeeded();
        super::SEED_ATTEMPTED.store(false, super::Ordering::Relaxed);
        assert!(super::should_seed(true));

        // First failure parks seeding for the backoff window.
        assert_eq!(super::note_seed_failed(), 1);
        assert!(!super::should_seed(true));

        // Below the cap, clearing the window (time passing) re-allows tries.
        if let Ok(mut s) = super::sched().lock() {
            s.seed_backoff_until = None;
        }
        assert!(super::should_seed(true));

        // At the cap, seeding dead-letters even outside the window.
        for _ in 0..(super::SEED_MAX_FAILURES - 1) {
            super::note_seed_failed();
            if let Ok(mut s) = super::sched().lock() {
                s.seed_backoff_until = None;
            }
        }
        assert!(!super::should_seed(true));

        // Success (or a manual retry reset) restores the budget.
        super::note_seed_succeeded();
        assert!(super::should_seed(true));
    }

    #[test]
    fn bootstrap_probe_stays_open_until_snapshots_apply() {
        use super::super::bootstrap::bootstrap_complete;
        // Partial passes must not latch the retry guard.
        assert!(!bootstrap_complete(0, 3));
        assert!(!bootstrap_complete(2, 3));
        // A complete pass (or nothing outstanding) latches.
        assert!(bootstrap_complete(3, 3));
        // Nothing needed means the probe is done.
        assert!(!bootstrap_complete(0, 0));
    }

    /// C10: a workspace switch must clear the cached config so the next tick
    /// cannot push/pull the old workspace against the newly swapped data pool.
    #[test]
    fn workspace_change_clears_cached_config() {
        {
            let mut s = super::sched().lock().expect("sched");
            s.config = Some(super::StoredConfig {
                workspace_id: "workspace-a".into(),
                server_url: "https://example.test".into(),
                token: "token".into(),
                folder_id: None,
                transport: None,
                device_label: String::new(),
            });
            s.running = true;
        }
        assert_eq!(super::active_workspace_id().as_deref(), Some("workspace-a"));
        let epoch = super::cancel_epoch();
        assert!(!super::cancelled(epoch));

        super::stop_for_workspace_change();

        assert!(
            super::cancelled(epoch),
            "an in-flight tick must see the stop at its next checkpoint"
        );
        assert!(
            super::active_workspace_id().is_none(),
            "cached workspace config must be cleared on a workspace change"
        );
        assert!(!super::is_running(), "the scheduler must stop for the swap");
    }

    #[test]
    fn fs_access_errors_are_recognised() {
        assert!(super::is_fs_access_error(&crate::shared::AppError::Other(
            "[fs-access] Blocked sync: /x".into()
        )));
        assert!(!super::is_fs_access_error(&crate::shared::AppError::Other(
            "offline".into()
        )));
    }

    #[test]
    fn shutdown_wins_over_pending_kicks() {
        let (tx, mut rx) = tokio::sync::mpsc::unbounded_channel();
        tx.send(super::KickKind::Kick).expect("kick");
        tx.send(super::KickKind::Shutdown).expect("shutdown");

        assert!(super::drain_shutdown(&mut rx));
        assert!(rx.try_recv().is_err(), "the queue must be drained");
    }
}
