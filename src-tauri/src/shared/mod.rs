use std::{
    borrow::Cow,
    collections::{HashMap, HashSet},
    fs,
    path::{Path, PathBuf},
    sync::{Arc, Mutex, OnceLock, RwLock},
    time::{Duration, SystemTime},
};

use http::{
    header::{
        ACCEPT_RANGES, ACCESS_CONTROL_ALLOW_ORIGIN, CONTENT_LENGTH, CONTENT_RANGE, CONTENT_TYPE,
    },
    Response, StatusCode,
};
use serde::{Deserialize, Serialize};
use serde_json::Value;
use sha2::{Digest, Sha256};
use specta_typescript::Any;
use zeroize::Zeroize;

use tauri::{AppHandle, Manager, WebviewWindow};
use tauri_plugin_dialog::FilePath;
use tauri_plugin_updater::Update;

use crate::db::DbPool;
use crate::retrieval::RetrievalState;
use crate::secure_blob::SecureBlobCache;

mod cache;
pub(crate) use cache::*;

// `security.rs` reads `crypto::keys::populate_key_ring_from_active` from another
// module, so this has to be reachable crate-wide (it was private and the tree
// stopped compiling).
pub(crate) mod crypto;
pub(crate) use crypto::*;

mod error;
pub(crate) use error::*;

pub(crate) mod speed_log;

mod state;
pub(crate) use state::*;

pub(crate) const MAIN_WINDOW_LABEL: &str = "main";
pub(crate) const SETTINGS_STORE: &str = "settings.json";
pub(crate) const DATA_STORE: &str = "data.json";
pub(crate) const AUTH_STORE: &str = "auth.json";
pub(crate) const SAFE_STORAGE_SERVICE: &str = "com.beavernotes.beaver-notes";
/// The vault key as the app stores it. This one blob is the only durable proof
/// that a vault key was set on this device: the manifest can be lost while the
/// notes it encrypted stay on disk, and the app must say so instead of starting
/// over an empty workspace.
pub(crate) const VAULT_KEY_BLOB: &str = "encryptionPassphraseBlob";
pub(crate) const ALLOWED_BLOB_KEYS: &[&str] = &[
    VAULT_KEY_BLOB,
    "beaverAccountSession",
    "beaverAccountProfile",
    "beaverAccountDeviceId",
    "e2eIdentityKeypair",
    // Rotating refresh token. Without this every store/clear call is rejected,
    // so the token never reaches the OS keychain and can never be discarded.
    "accountRefreshTokenBlob",
    // The install-level account list: one store for the whole install, unlike
    // the per-account keys above and below.
    "accountsIndex",
];
/// Per-account keys of the form `<prefix><accountId>`. Stays a bound list — never
/// an arbitrary key — so a caller cannot invent its own storage slot.
pub(crate) const ALLOWED_BLOB_PREFIXES: &[&str] = &[
    "accountSession:",
    "accountRefreshToken:",
    "accountProfile:",
    "e2eIdentityKeypair:",
];
pub(crate) const WARN_THRESHOLD: u32 = 5;
/// Consecutive failed passphrase attempts before unlock is rate-limited, and
/// the base lockout duration; each further failure extends by
/// `LOCKOUT_BASE_SECS`, capped at `LOCKOUT_MAX_SECS`.
pub(crate) const LOCKOUT_THRESHOLD: u32 = 5;
pub(crate) const LOCKOUT_BASE_SECS: u64 = 30;
pub(crate) const LOCKOUT_MAX_SECS: u64 = 300;
pub(crate) const ASSET_CACHE_TTL: Duration = Duration::from_secs(60 * 60);
pub(crate) const ASSET_CACHE_MAX_FILES: usize = 75;
pub(crate) const SYNC_PASSWORD_CHECK: &str = "BeaverNotes-sync-manifest-v3";
pub(crate) const SYNC_ENCRYPTION_SCOPE: &str = "sync";

pub(crate) static HELP_URL: &str = "https://docs.beavernotes.com/";

/// Wrapper around `serde_json::Value` that specta exports as TypeScript `any`.
/// This avoids the infinite-loop bug in specta-typescript when trying to render
/// the recursive `serde_json::Value` enum definition.
#[derive(Clone, Debug, Serialize, specta::Type)]
pub(crate) struct RawJson(#[specta(type = Any)] pub serde_json::Value);

impl<'de> serde::Deserialize<'de> for RawJson {
    fn deserialize<D>(deserializer: D) -> Result<Self, D::Error>
    where
        D: serde::Deserializer<'de>,
    {
        serde_json::Value::deserialize(deserializer).map(Self)
    }
}

impl std::ops::Deref for RawJson {
    type Target = serde_json::Value;
    fn deref(&self) -> &Self::Target {
        &self.0
    }
}

impl std::ops::DerefMut for RawJson {
    fn deref_mut(&mut self) -> &mut Self::Target {
        &mut self.0
    }
}

impl From<serde_json::Value> for RawJson {
    fn from(v: serde_json::Value) -> Self {
        Self(v)
    }
}

#[derive(Clone, Serialize, specta::Type)]
#[serde(rename_all = "camelCase")]
pub(crate) struct AppInfo {
    pub(crate) name: String,
    pub(crate) version: String,
}

#[derive(Clone, Serialize, specta::Type)]
#[serde(rename_all = "camelCase")]
pub(crate) struct FileStat {
    pub(crate) is_file: bool,
    pub(crate) is_directory: bool,
    pub(crate) size: f64,
    pub(crate) mtime_ms: f64,
    pub(crate) ctime_ms: f64,
}

#[derive(Clone, Serialize, specta::Type)]
#[serde(rename_all = "camelCase")]
pub(crate) struct FailureResult {
    pub(crate) fail_count: u32,
    pub(crate) warn: bool,
    /// True when the unlock is currently rate-limited (lockout active).
    pub(crate) locked: bool,
    /// Seconds remaining in the current lockout (0 when not locked).
    pub(crate) lockout_seconds: f64,
}

#[derive(Clone, Default, Serialize, specta::Type)]
#[serde(rename_all = "camelCase")]
pub(crate) struct LegacyMigrationStatus {
    pub(crate) legacy_dir: Option<String>,
    pub(crate) app_dir: Option<String>,
    pub(crate) has_legacy_data: bool,
    pub(crate) already_migrated: bool,
    pub(crate) target_has_data: bool,
}

#[derive(Clone, Default, Serialize, specta::Type)]
#[serde(rename_all = "camelCase")]
pub(crate) struct LegacyMigrationResult {
    pub(crate) legacy_dir: Option<String>,
    pub(crate) app_dir: Option<String>,
    pub(crate) merged_store_files: Vec<String>,
    pub(crate) copied_asset_dirs: Vec<String>,
    pub(crate) marker_written: bool,
}

#[derive(Clone, Default, Serialize, specta::Type, Deserialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct OpenDialogOptions {
    pub(crate) title: Option<String>,
    pub(crate) default_path: Option<String>,
    pub(crate) directory: Option<bool>,
    pub(crate) multiple: Option<bool>,
    pub(crate) properties: Option<Vec<String>>,
    pub(crate) filters: Option<Vec<DialogFilter>>,
}

#[derive(Clone, Default, Serialize, specta::Type, Deserialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct DialogFilter {
    pub(crate) name: String,
    pub(crate) extensions: Vec<String>,
}

#[derive(Clone, Serialize, specta::Type)]
#[serde(rename_all = "camelCase")]
pub(crate) struct DialogResult {
    pub(crate) canceled: bool,
    pub(crate) file_paths: Vec<String>,
}

#[derive(Clone, Default, Serialize, specta::Type, Deserialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct MessageDialogOptions {
    pub(crate) title: Option<String>,
    pub(crate) message: String,
    #[serde(rename = "type")]
    pub(crate) kind: Option<String>,
    pub(crate) buttons: Option<Vec<String>>,
}

#[derive(Clone, Default, Serialize, specta::Type, Deserialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct SaveDialogOptions {
    pub(crate) title: Option<String>,
    pub(crate) default_path: Option<String>,
    pub(crate) filters: Option<Vec<DialogFilter>>,
}

#[derive(Clone, Serialize, specta::Type)]
#[serde(rename_all = "camelCase")]
pub(crate) struct SaveDialogResult {
    pub(crate) canceled: bool,
    pub(crate) file_path: Option<String>,
}

#[derive(Clone, Debug, Serialize, specta::Type, Deserialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct BannerData {
    pub(crate) content: String,
    pub(crate) primary_text: String,
    pub(crate) secondary_text: String,
    pub(crate) version: String,
}

#[derive(Clone, Serialize, specta::Type)]
#[serde(rename_all = "camelCase")]
pub(crate) struct CheckResult {
    pub(crate) success: bool,
    pub(crate) available: bool,
    pub(crate) version: Option<String>,
    pub(crate) error: Option<String>,
}

#[derive(Clone, Default, Serialize, specta::Type)]
#[serde(rename_all = "camelCase")]
pub(crate) struct UpdateInfo {
    pub(crate) is_checking: bool,
    pub(crate) is_downloading: bool,
    pub(crate) current_version: Option<String>,
    pub(crate) available_version: Option<String>,
    pub(crate) auto_update_enabled: bool,
    pub(crate) is_busy: bool,
}

#[derive(Default)]
pub(crate) struct UpdaterState {
    pub(crate) is_checking: bool,
    pub(crate) is_downloading: bool,
    pub(crate) auto_update_enabled: bool,
    pub(crate) current_version: Option<String>,
    pub(crate) available_version: Option<String>,
    pub(crate) pending_banner_data: Option<BannerData>,
    pub(crate) downloaded_update: Option<Update>,
    pub(crate) downloaded_bytes: Option<Vec<u8>>,
}

pub(crate) struct DbState {
    pub(crate) data: Mutex<Option<DbPool>>,
    pub(crate) settings: Mutex<Option<DbPool>>,
}

impl DbState {
    pub(crate) fn new() -> Self {
        Self {
            data: Mutex::new(None),
            settings: Mutex::new(None),
        }
    }
}

/// App-encryption session behind one RwLock in AppState: key ring, key id, KEK, data key, active flag mutate atomically (no TOCTOU).
/// Key material zeroized on drop/reset, never lingers after lock/shutdown.
#[derive(Default, Debug)]
pub(crate) struct CryptoSession {
    /// Items data key (decrypted). Present only while the app is unlocked.
    pub(crate) app_data_key: Option<[u8; 32]>,
    /// Per-note collaboration key ring (the current shared note key first, then
    /// any previous keys still needed to decrypt older v6 rows), by note id.
    /// Only set after the JS layer resolves a key that every collaborator
    /// shares, so the durable cloud path encrypts shared note content with a key
    /// peers can decrypt instead of the account-scoped items key. Sealing always
    /// uses index 0; decryption tries each entry newest-first (fail closed).
    /// Removing a collaborator rotates the key and archives the old one here.
    /// In-memory only, cleared on lock.
    pub(crate) shared_note_keys: HashMap<String, Vec<[u8; 32]>>,
    /// Notes the client has told us are shared (cross-account collaborators)
    /// but whose collaboration key has not been registered yet. The durable
    /// cloud path must not silently seal these with the account items key:
    /// that envelope would be undecryptable by every peer. They are deferred
    /// until `sync_register_shared_key` moves the note into `shared_note_keys`.
    /// `sync_expect_shared_note` sets/clears the mark; cleared on lock. Kept
    /// separate from `shared_note_keys` so no consumer can mistake a mark for a
    /// usable key.
    pub(crate) expected_shared_notes: HashSet<String>,
    /// Notes the client holds a note-invitation to in a workspace it is *not* a
    /// member of, mapped to the note's owning workspace id. The active-workspace
    /// push must skip these: their rows live in the active workspace's db but
    /// they belong to another workspace, so pushing them under the active id
    /// would copy them into the caller's own workspace. They sync only through
    /// the note-scoped `sync_cloud_note` command. Set by
    /// `sync_register_shared_note_location`; cleared on lock.
    pub(crate) foreign_shared_notes: HashMap<String, String>,
    /// Items key ring (current plus previous) by key id: lazy rotation keeps old data decryptable.
    pub(crate) items_keys: HashMap<String, [u8; 32]>,
    /// ID of the current items key (empty when locked / unconfigured).
    pub(crate) current_items_key_id: String,
    /// Cached KEK; enables rotation without re-prompting. Present only unlocked.
    pub(crate) master_key_cache: Option<[u8; 32]>,
    /// Whether app encryption is enabled (a manifest exists).
    pub(crate) active: bool,
}

impl CryptoSession {
    /// `encryption_lock`: drop every key and every routing mark. Named so the
    /// lock path and its tests exercise the same statement.
    pub(crate) fn reset(&mut self) {
        *self = Self::default();
    }
}

impl Drop for CryptoSession {
    fn drop(&mut self) {
        if let Some(key) = self.app_data_key.as_mut() {
            key.zeroize();
        }
        for key in self.items_keys.values_mut() {
            key.zeroize();
        }
        for keys in self.shared_note_keys.values_mut() {
            for key in keys.iter_mut() {
                key.zeroize();
            }
        }
        if let Some(key) = self.master_key_cache.as_mut() {
            key.zeroize();
        }
        self.current_items_key_id.zeroize();
    }
}

pub(crate) struct AppState {
    pub(crate) db: DbState,
    pub(crate) ui: UiState,
    pub(crate) security: SecurityState,
    pub(crate) crypto: CryptoState,
    pub(crate) cache: CacheState,
    pub(crate) files: FileState,
    pub(crate) retrieval: Mutex<RetrievalState>,
    pub(crate) updater: Arc<Mutex<UpdaterState>>,
    pub(crate) settings_cache: RwLock<HashMap<String, Option<String>>>,
}

impl AppState {
    pub(crate) fn new(
        cache_dir: PathBuf,
        external_open_dir: PathBuf,
        portable_storage_dir: Option<PathBuf>,
    ) -> Self {
        Self {
            db: DbState::new(),
            ui: UiState::new(),
            security: SecurityState::new(),
            crypto: CryptoState::new(),
            cache: CacheState::new(),
            files: FileState::new(cache_dir, external_open_dir, portable_storage_dir),
            retrieval: Mutex::new(RetrievalState::default()),
            updater: Arc::new(Mutex::new(UpdaterState {
                auto_update_enabled: true,
                ..Default::default()
            })),
            settings_cache: RwLock::new(HashMap::new()),
        }
    }
}

/// Resolved data directory override, shared by every on-disk artifact so a
/// redirected install never splits notes from encryption keys.
static DATA_DIR_OVERRIDE: OnceLock<PathBuf> = OnceLock::new();

/// Parse `--user-data-dir <path>` and `--user-data-dir=<path>`. Relative
/// paths resolve against `base` (the exe directory for a Scoop install).
pub(crate) fn parse_data_dir_flag(args: &[String], base: &Path) -> Option<PathBuf> {
    for (i, arg) in args.iter().enumerate() {
        if let Some(value) = arg.strip_prefix("--user-data-dir=") {
            if !value.is_empty() {
                let p = PathBuf::from(value);
                return Some(if p.is_relative() { base.join(p) } else { p });
            }
        } else if arg == "--user-data-dir" {
            if let Some(value) = args.get(i + 1).filter(|v| !v.is_empty()) {
                let p = PathBuf::from(value);
                return Some(if p.is_relative() { base.join(p) } else { p });
            }
        }
    }
    None
}

/// Initialize once, before any crypto or blob access. Flag wins; the env var
/// stays as a fallback for existing test/dev rigs.
pub(crate) fn init_data_dir_override(args: &[String], exe_dir: &Path) {
    let resolved = parse_data_dir_flag(args, exe_dir).or_else(|| {
        std::env::var("BEAVER_NOTES_DATA_DIR")
            .ok()
            .filter(|v| !v.is_empty())
            .map(|v| {
                let p = PathBuf::from(v);
                if p.is_relative() {
                    std::env::current_dir().map(|cwd| cwd.join(&p)).unwrap_or(p)
                } else {
                    p
                }
            })
    });
    if let Some(p) = resolved {
        if let Err(err) = fs::create_dir_all(&p) {
            crate::rs_log!("[data-dir] cannot create {}: {err}", p.display());
        }
        // Reported, not swallowed: a rejected override silently keeps the default
        // directory, which looks exactly like the flag not being given at all.
        if DATA_DIR_OVERRIDE.set(p).is_err() {
            crate::rs_log!("[data-dir] override already set; a later --user-data-dir is ignored");
        }
    }
}

pub(crate) fn data_dir_override() -> Option<&'static PathBuf> {
    DATA_DIR_OVERRIDE.get()
}

pub(crate) fn app_storage_dir(app: &AppHandle, state: &AppState) -> Result<PathBuf, AppError> {
    if let Some(dir) = data_dir_override() {
        return Ok(dir.clone());
    }
    if let Some(ref portable_dir) = state.files.portable_storage_dir {
        return Ok(portable_dir.clone());
    }
    app.path()
        .app_data_dir()
        .map_err(|e| AppError::Other(e.to_string()))
}

#[derive(Clone, Serialize, specta::Type, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub(crate) enum InstallationSource {
    Standalone,
    Scoop,
    Brew,
    Linux,
    AppStore,
}

pub(crate) fn current_installation_source() -> InstallationSource {
    #[cfg(mobile)]
    {
        InstallationSource::AppStore
    }

    #[cfg(all(not(mobile), target_os = "macos"))]
    {
        let is_brew = std::env::current_exe()
            .ok()
            .and_then(|p| std::fs::canonicalize(&p).ok())
            .is_some_and(|p| p.to_string_lossy().to_lowercase().contains("/cellar/"));
        if is_brew {
            InstallationSource::Brew
        } else {
            InstallationSource::Standalone
        }
    }

    #[cfg(all(not(mobile), target_os = "windows"))]
    {
        let is_scoop = std::env::current_exe()
            .ok()
            .is_some_and(|p| p.to_string_lossy().to_lowercase().contains("scoop"));
        if is_scoop {
            InstallationSource::Scoop
        } else {
            InstallationSource::Standalone
        }
    }

    #[cfg(not(any(mobile, target_os = "macos", target_os = "windows")))]
    {
        // The AppImage runtime sets APPIMAGE to the file it was launched from.
        // An AppImage is not owned by any package manager and the updater plugin
        // can replace it in place, so it updates itself; deb/rpm/Flatpak installs
        // are left to their package manager.
        if std::env::var_os("APPIMAGE").is_some() {
            InstallationSource::Standalone
        } else {
            InstallationSource::Linux
        }
    }
}

pub(crate) fn to_error<E: std::fmt::Display>(error: E) -> String {
    error.to_string()
}

fn normalize_for_compare(path: &Path) -> PathBuf {
    #[cfg(target_os = "windows")]
    {
        PathBuf::from(path.to_string_lossy().to_lowercase())
    }
    #[cfg(not(target_os = "windows"))]
    {
        path.to_path_buf()
    }
}

fn normalize_path_lexical(path: &Path) -> PathBuf {
    use std::path::Component;

    let mut normalized = PathBuf::new();
    let mut root_end = 0usize;

    for component in path.components() {
        match component {
            Component::Prefix(prefix) => {
                normalized.push(prefix.as_os_str());
                root_end = normalized.components().count();
            }
            Component::RootDir => {
                normalized.push(Component::RootDir.as_os_str());
                root_end = normalized.components().count();
            }
            Component::CurDir => {}
            Component::ParentDir => {
                // Pop only normal path segments; never pop past the path root.
                let component_count = normalized.components().count();
                if component_count > root_end {
                    normalized.pop();
                }
            }
            Component::Normal(part) => normalized.push(part),
        }
    }

    normalized
}

pub(crate) fn is_path_inside(root: &Path, candidate: &Path) -> bool {
    // Strict mode: only absolute paths participate in access checks.
    if !root.is_absolute() || !candidate.is_absolute() {
        return false;
    }

    let root = normalize_path_lexical(&normalize_for_compare(root));
    let candidate = normalize_path_lexical(&normalize_for_compare(candidate));

    candidate == root || candidate.starts_with(&root)
}

fn is_path_allowed_strict(allowed_roots: &[PathBuf], input: &Path) -> bool {
    // Pass 1: lexical normalization blocks ".." traversal without fs state.
    if !allowed_roots.iter().any(|root| is_path_inside(root, input)) {
        return false;
    }

    // Pass 2: best-effort canonicalization to prevent symlink escape.
    if input.exists() {
        let Ok(real) = fs::canonicalize(input) else {
            return false;
        };

        return allowed_roots.iter().any(|root| {
            let root_real = fs::canonicalize(root).unwrap_or_else(|_| root.clone());
            is_path_inside(&root_real, &real)
        });
    }

    let Some(parent) = input.parent() else {
        return false;
    };

    if !parent.exists() {
        return true;
    }

    let Ok(real_parent) = fs::canonicalize(parent) else {
        return false;
    };
    let Some(file_name) = input.file_name() else {
        return false;
    };
    let rebuilt = real_parent.join(file_name);

    allowed_roots.iter().any(|root| {
        let root_real = fs::canonicalize(root).unwrap_or_else(|_| root.clone());
        is_path_inside(&root_real, &rebuilt)
    })
}

#[cfg(test)]
mod data_dir_override_tests {
    use super::*;

    #[test]
    fn parses_separate_and_equals_flag_forms() {
        let base = PathBuf::from("/opt/beaver");
        assert_eq!(
            parse_data_dir_flag(
                &["prog".into(), "--user-data-dir".into(), "./data".into()],
                &base
            ),
            Some(base.join("data"))
        );
        assert_eq!(
            parse_data_dir_flag(&["prog".into(), "--user-data-dir=./data".into()], &base),
            Some(base.join("data"))
        );
        assert_eq!(parse_data_dir_flag(&["prog".into()], &base), None);
        assert_eq!(
            parse_data_dir_flag(&["prog".into(), "--other".into()], &base),
            None
        );
    }

    #[test]
    fn ignores_empty_flag_values() {
        let base = PathBuf::from("/opt/beaver");
        assert_eq!(
            parse_data_dir_flag(&["prog".into(), "--user-data-dir=".into()], &base),
            None
        );
        assert_eq!(
            parse_data_dir_flag(&["prog".into(), "--user-data-dir".into()], &base),
            None
        );
    }

    /// IR-03: the registry is rewritten on every workspace switch, so a write
    /// that cannot finish must leave the previous file byte-identical.
    #[test]
    fn atomic_write_keeps_the_previous_file_when_it_fails() {
        let root = std::env::temp_dir().join(format!("beaver-notes-atomic-{}", std::process::id()));
        let _ = fs::remove_dir_all(&root);
        fs::create_dir_all(&root).expect("root");
        let path = root.join("workspaces.json");
        write_file_atomically(&path, b"{\"first\":1}").expect("first write");

        // A directory where the temp file goes makes the write fail; the target
        // is only replaced by the rename, so its previous bytes survive.
        let staging = root.join(".workspaces.json.tmp");
        fs::create_dir_all(&staging).expect("staging");
        assert!(write_file_atomically(&path, b"{\"second\":2}").is_err());
        assert_eq!(fs::read(&path).expect("read back"), b"{\"first\":1}");

        fs::remove_dir_all(&staging).expect("clear staging");
        write_file_atomically(&path, b"{\"second\":2}").expect("second write");
        assert_eq!(fs::read(&path).expect("read back"), b"{\"second\":2}");

        let _ = fs::remove_dir_all(&root);
    }
}

#[cfg(test)]
mod path_access_tests {
    use super::*;

    #[test]
    #[cfg(unix)]
    fn lexical_is_path_inside_unix() {
        let root = PathBuf::from("/a/b");
        assert!(is_path_inside(&root, &PathBuf::from("/a/b/c")));
        assert!(!is_path_inside(&root, &PathBuf::from("/a/b/../c")));
        assert!(!is_path_inside(&root, &PathBuf::from("/a/b/../../etc")));
        assert!(is_path_inside(&root, &PathBuf::from("/a/b/./c")));
    }

    #[test]
    #[cfg(windows)]
    fn lexical_is_path_inside_windows() {
        let root = PathBuf::from(r"C:\a\b");
        assert!(is_path_inside(&root, &PathBuf::from(r"C:\a\b\c")));
        assert!(!is_path_inside(&root, &PathBuf::from(r"C:\a\b\..\c")));
        assert!(!is_path_inside(&root, &PathBuf::from(r"C:\a\b\..\..\etc")));
        assert!(is_path_inside(&root, &PathBuf::from(r"C:\a\b\.\c")));
    }

    #[test]
    #[cfg(unix)]
    fn canonical_blocks_symlink_escape_when_target_exists() {
        use std::os::unix::fs::symlink;

        let unique = format!(
            "beaver-notes-path-test-{}",
            SystemTime::now()
                .duration_since(SystemTime::UNIX_EPOCH)
                .unwrap_or_default()
                .as_nanos()
        );

        let base = std::env::temp_dir().join(unique);
        let allowed = base.join("allowed");
        let outside = base.join("outside");
        let link = allowed.join("link");

        fs::create_dir_all(&allowed).unwrap();
        fs::create_dir_all(&outside).unwrap();

        let ok_path = allowed.join("ok.txt");
        fs::write(&ok_path, b"ok").unwrap();

        let secret_path = outside.join("secret.txt");
        fs::write(&secret_path, b"nope").unwrap();

        symlink(&outside, &link).unwrap();

        let allowed_roots = vec![allowed.clone()];
        assert!(is_path_allowed_strict(&allowed_roots, &ok_path));

        let escaped = link.join("secret.txt");
        assert!(!is_path_allowed_strict(&allowed_roots, &escaped));

        let _ = fs::remove_dir_all(&base);
    }

    fn unique_test_base(tag: &str) -> PathBuf {
        let unique = format!(
            "beaver-notes-{}-{}-{}",
            tag,
            std::process::id(),
            SystemTime::now()
                .duration_since(SystemTime::UNIX_EPOCH)
                .unwrap_or_default()
                .as_nanos()
        );
        std::env::temp_dir().join(unique)
    }

    #[test]
    #[cfg(unix)]
    fn temp_root_only_admits_app_namespaced_entries() {
        let base = unique_test_base("temp-guard");
        let temp_root = base.join("T");
        let app_dir = temp_root.join("beaver-notes-asset-cache");
        let other_app = temp_root.join("firefox-cache");
        fs::create_dir_all(&app_dir).unwrap();
        fs::create_dir_all(&other_app).unwrap();

        assert!(is_allowed_temp_path(&temp_root, &app_dir.join("blob.bin")));
        assert!(is_allowed_temp_path(
            &temp_root,
            &temp_root.join("beaver_import_1")
        ));
        // Leading-dot scratch names (e.g. .beaver-backup-asset-probe-*) count.
        assert!(is_allowed_temp_path(
            &temp_root,
            &temp_root.join(".beaver-backup-asset-probe-1-2")
        ));
        // The temp root itself is never allowed: fs_remove would wipe it.
        assert!(!is_allowed_temp_path(&temp_root, &temp_root));
        // Other apps' temp entries stay out of reach.
        assert!(!is_allowed_temp_path(&temp_root, &other_app));
        assert!(!is_allowed_temp_path(&temp_root, &temp_root.join("passwd")));
        // And anything outside temp is not a temp path at all.
        assert!(!is_allowed_temp_path(&temp_root, &base.join("elsewhere")));

        let _ = fs::remove_dir_all(&base);
    }

    #[test]
    fn settings_path_gate_accepts_only_approved_roots() {
        let root = if cfg!(windows) {
            r"C:\Users\u"
        } else {
            "/Users/u"
        };
        let path = |rest: &str| PathBuf::from(root).join(rest);
        let granted = vec![path("dialog-picked"), path("granted-parent")];
        let app_dir = Some(path("Library").join("Application Support").join("app"));

        // Dialog-granted root and anything inside it pass.
        assert!(is_within_approved_roots(
            &granted,
            app_dir.as_deref(),
            &path("dialog-picked").join("vault")
        ));
        // The app's own storage passes.
        assert!(is_within_approved_roots(
            &granted,
            app_dir.as_deref(),
            &path("Library")
                .join("Application Support")
                .join("app")
                .join("assets")
                .join("a.png")
        ));
        // Home dir, unrelated system dirs and anything ungranted is rejected.
        let usr_local = if cfg!(windows) {
            r"C:\usr\local"
        } else {
            "/usr/local"
        };
        let etc = if cfg!(windows) { r"C:\etc" } else { "/etc" };
        assert!(!is_within_approved_roots(
            &granted,
            app_dir.as_deref(),
            &PathBuf::from(root)
        ));
        assert!(!is_within_approved_roots(
            &granted,
            app_dir.as_deref(),
            Path::new(usr_local)
        ));
        assert!(!is_within_approved_roots(
            &granted,
            app_dir.as_deref(),
            Path::new(etc)
        ));
        // Prefix confusion must not grant: dialog-picked-evilsync is
        // a sibling, not a descendant.
        assert!(!is_within_approved_roots(
            &granted,
            app_dir.as_deref(),
            &path("dialog-picked-evilsync")
        ));
    }

    #[test]
    fn portal_root_uses_runtime_dir() {
        let root = document_portal_root_from_runtime("/run/user/1000");
        assert_eq!(root, PathBuf::from("/run/user/1000/doc"));
    }

    #[test]
    fn sync_folder_identity_ignores_portal_runtime_root_change() {
        assert_eq!(
            stable_sync_folder_identity_with_root(
                "/run/user/1000/doc/abc123/notes",
                Some(Path::new("/run/user/1000/doc")),
            ),
            "portal:abc123"
        );
        assert_eq!(
            stable_sync_folder_identity_with_root(
                "/run/user/2000/doc/abc123/notes",
                Some(Path::new("/run/user/2000/doc")),
            ),
            "portal:abc123"
        );
        assert_eq!(
            stable_sync_folder_identity_with_root("/home/u/notes", None),
            "/home/u/notes"
        );
    }
}

pub(crate) fn now_millis() -> u128 {
    SystemTime::now()
        .duration_since(SystemTime::UNIX_EPOCH)
        .unwrap_or_default()
        .as_millis()
}

pub(crate) fn allowed_store_name(name: &str) -> Result<&'static str, AppError> {
    match name {
        "data" => Ok(DATA_STORE),
        "settings" => Ok(SETTINGS_STORE),
        DATA_STORE => Ok(DATA_STORE),
        SETTINGS_STORE => Ok(SETTINGS_STORE),
        _ => Err(AppError::Other(format!(
            r#"[storage] blocked access to unknown store: "{name}""#
        ))),
    }
}

/// Owned clone of the active workspace data pool (cheap Arc clone), lazily
/// initialized from the active workspace.
pub(crate) fn data_pool(app: &AppHandle, state: &AppState) -> Result<DbPool, AppError> {
    {
        let guard = state.db.data.lock()?;
        if let Some(pool) = guard.as_ref() {
            return Ok(pool.clone());
        }
    }
    let workspace_id = read_active_workspace_from_json(app, state)?;
    let path = workspace_data_path(app, state, &workspace_id)?;
    let pool = crate::db::open_pool(&path)?;
    let mut guard = state.db.data.lock()?;
    if let Some(v) = guard.as_ref() {
        return Ok(v.clone());
    }
    *guard = Some(pool.clone());
    Ok(pool)
}

pub(crate) fn swap_data_pool(
    app: &AppHandle,
    state: &AppState,
    workspace_id: &str,
) -> Result<(), AppError> {
    let path = workspace_data_path(app, state, workspace_id)?;
    let pool = crate::db::open_pool(&path)?;
    let mut guard = state.db.data.lock()?;
    *guard = Some(pool);
    Ok(())
}

/// Diagnostic/quarantine metadata written into the fresh store after a corrupt
/// `settings.db` is quarantined. Its value is the path of the kept old file.
/// It is never used to restore preferences: the renderer's localStorage mirror
/// was removed, so after recovery the renderer starts from defaults in memory
/// and preferences are intentionally reset. The corrupt file is kept
/// byte-for-byte beside the fresh one, never overwritten (C-65).
pub(crate) const SETTINGS_RECOVERY_MARKER: &str = "__beaver_settings_recovered__";

fn is_corrupt_settings_error(message: &str) -> bool {
    let m = message.to_ascii_lowercase();
    m.contains("file is not a database")
        || m.contains("database disk image is malformed")
        || m.contains("sqlite_corrupt")
}

fn quarantine_settings_store(path: &Path) -> Result<PathBuf, AppError> {
    let stamp = now_millis();
    let name = path
        .file_name()
        .and_then(|n| n.to_str())
        .unwrap_or("settings.db");
    let mut backup = path.with_file_name(format!("{name}.corrupt-{stamp}"));
    let mut n = 1_u32;
    while backup.exists() {
        backup = path.with_file_name(format!("{name}.corrupt-{stamp}-{n}"));
        n += 1;
    }
    fs::rename(path, &backup)?;
    // Sidecars belong to the old database: leaving them next to the fresh
    // file would make SQLite try to recover a WAL that belongs to other bytes.
    for suffix in ["-wal", "-shm", "-journal"] {
        let mut sidecar = path.as_os_str().to_os_string();
        sidecar.push(suffix);
        let sidecar = PathBuf::from(sidecar);
        if sidecar.exists() {
            let mut kept = backup.as_os_str().to_os_string();
            kept.push(suffix);
            let _ = fs::rename(&sidecar, PathBuf::from(kept));
        }
    }
    Ok(backup)
}

/// Open a settings store, replacing it only when SQLite says the file itself
/// is corrupt. A healthy store is untouched; a store refused for another
/// reason (newer schema, permissions, disk error) is returned as that error
/// and left exactly where it is (AP-10/C-65).
fn open_settings_pool_recovering_corruption(
    path: &Path,
) -> Result<(DbPool, Option<PathBuf>), AppError> {
    match crate::db::open_pool(path) {
        Ok(pool) => Ok((pool, None)),
        Err(err) if is_corrupt_settings_error(&err.to_string()) => {
            let backup = quarantine_settings_store(path)?;
            let pool = crate::db::open_pool(path)?;
            let backup_text = backup.to_string_lossy().to_string();
            crate::db::db_set(
                &pool,
                SETTINGS_RECOVERY_MARKER,
                &serde_json::to_string(&backup_text)?,
                None,
            )?;
            crate::rs_log!(
                "[storage] settings store was corrupt; kept the old file at {} and opened a fresh one",
                backup.display()
            );
            Ok((pool, Some(backup)))
        }
        Err(err) => Err(err),
    }
}

/// Owned clone of the active workspace settings pool (see `data_pool`).
///
/// A corrupt `settings.db` is quarantined and a fresh store opened; the old
/// bytes stay beside it. `SETTINGS_RECOVERY_MARKER` records that backup path
/// as diagnostic/quarantine metadata only. The renderer has no localStorage
/// settings mirror: it loads the empty store as in-memory defaults without
/// writing them back, so preferences (including `onboardingCompleted`) are
/// intentionally reset. Vault/account/existing-notes proof still keeps the
/// boot on the app over a working vault instead of sending the user to
/// onboarding (AP-10).
pub(crate) fn settings_pool(app: &AppHandle, state: &AppState) -> Result<DbPool, AppError> {
    {
        let guard = state.db.settings.lock()?;
        if let Some(pool) = guard.as_ref() {
            return Ok(pool.clone());
        }
    }
    let workspace_id = read_active_workspace_from_json(app, state)?;
    let path = workspace_settings_path(app, state, &workspace_id)?;
    let (pool, _recovered) = open_settings_pool_recovering_corruption(&path)?;
    let mut guard = state.db.settings.lock()?;
    if let Some(v) = guard.as_ref() {
        return Ok(v.clone());
    }
    *guard = Some(pool.clone());
    Ok(pool)
}

pub(crate) fn swap_settings_pool(
    app: &AppHandle,
    state: &AppState,
    workspace_id: &str,
) -> Result<(), AppError> {
    let path = workspace_settings_path(app, state, workspace_id)?;
    let (pool, _recovered) = open_settings_pool_recovering_corruption(&path)?;
    let mut guard = state.db.settings.lock()?;
    *guard = Some(pool);
    Ok(())
}

/// Drop this process's handles on the active workspace's pools. Their directory
/// is about to be renamed (workspace adoption), and a moved directory with live
/// handles is the one case where the pools would keep reading the old path.
/// Other threads may still hold Arc clones; on the same filesystem their handles
/// follow the inode, and every later `data_pool()` opens the new path.
pub(crate) fn close_active_pools(state: &AppState) -> Result<(), AppError> {
    *state.db.data.lock()? = None;
    *state.db.settings.lock()? = None;
    Ok(())
}

/// Make an existing workspace the active one, leaving the app on the previous
/// workspace if any step before the commit fails.
///
/// Both target stores are opened before the scheduler stops or a live pool is
/// touched, both pools are swapped together, and `workspaces.json` is written
/// last. Saving the id before the swap let the renderer keep writing into the
/// old pools while native already reported the new workspace; a failed open or
/// swap likewise left the scheduler or pools split across two workspaces.
pub(crate) fn activate_workspace_pools(
    app: &AppHandle,
    state: &AppState,
    workspace_id: &str,
) -> Result<(), AppError> {
    let storage_dir = app_storage_dir(app, state)?;
    activate_workspace_pools_at(
        &storage_dir,
        state,
        workspace_id,
        crate::sync::scheduler::stop_for_workspace_change,
    )
}

fn activate_workspace_pools_at(
    storage_dir: &Path,
    state: &AppState,
    workspace_id: &str,
    stop_scheduler: impl FnOnce(),
) -> Result<(), AppError> {
    if workspace_id != DEFAULT_WORKSPACE_ID {
        crate::commands::workspace::validate_workspace_id(workspace_id)?;
    }
    let ws_root = storage_dir.join(WORKSPACES_DIR);
    let ws_dir = ws_root.join(workspace_id);
    if !is_path_inside(&ws_root, &ws_dir) || ws_dir == ws_root {
        return Err(AppError::Other("Invalid workspace id".into()));
    }
    if !ws_dir.is_dir() {
        return Err(AppError::Other(format!(
            "Workspace directory missing: {workspace_id}"
        )));
    }

    let registry_path = storage_dir.join(WORKSPACES_JSON);
    let previous_id = read_workspaces_json_at(&registry_path)?.active_workspace;

    // Open both target stores before stopping anything: a missing, corrupt or
    // too-new target leaves the previous workspace running untouched.
    let data_pool = crate::db::open_pool(&ws_dir.join("data.db"))?;
    let (settings_pool, _recovered) =
        open_settings_pool_recovering_corruption(&ws_dir.join("settings.db"))?;

    // The scheduler caches the leaving workspace's identity, so it stops before
    // either pool names the target (finding C10).
    stop_scheduler();

    // Swap both live pools under their locks: if either lock is unavailable
    // neither pool changes.
    let mut data_guard = state.db.data.lock()?;
    let mut settings_guard = state.db.settings.lock()?;
    let previous_data = std::mem::replace(&mut *data_guard, Some(data_pool));
    let previous_settings = std::mem::replace(&mut *settings_guard, Some(settings_pool));
    drop(data_guard);
    drop(settings_guard);

    // Commit point: the target becomes active only once both stores are live.
    if let Err(err) = save_active_workspace_id_at(&registry_path, workspace_id) {
        let data_restored = match state.db.data.lock() {
            Ok(mut guard) => {
                *guard = previous_data;
                true
            }
            Err(_) => false,
        };
        let settings_restored = match state.db.settings.lock() {
            Ok(mut guard) => {
                *guard = previous_settings;
                true
            }
            Err(_) => false,
        };
        if !data_restored || !settings_restored {
            crate::rs_log!(
                "[workspace] could not restore the previous pools after activating {workspace_id} failed: {err}"
            );
        }
        if let Err(rollback_err) = save_active_workspace_id_at(&registry_path, &previous_id) {
            crate::rs_log!(
                "[workspace] could not restore active workspace id {previous_id}: {rollback_err}"
            );
        }
        return Err(err);
    }
    Ok(())
}

pub(crate) const DEFAULT_WORKSPACE_ID: &str = "default";
pub(crate) const DEFAULT_WORKSPACE_NAME: &str = "Default";
pub(crate) const WORKSPACES_DIR: &str = "workspaces";
pub(crate) const WORKSPACES_JSON: &str = "workspaces.json";
/// Deleted local workspaces are moved here, not erased, so the user can restore
/// them for a while after the copy into an account workspace.
pub(crate) const WORKSPACES_ARCHIVE_DIR: &str = "workspaces-archive";
pub(crate) const WORKSPACE_ARCHIVE_RETENTION_DAYS: i64 = 10;

#[derive(Clone, Debug, serde::Serialize, serde::Deserialize, specta::Type)]
#[serde(rename_all = "camelCase")]
pub(crate) struct WorkspaceInfo {
    pub(crate) id: String,
    pub(crate) name: String,
    pub(crate) created_at: String,
    #[serde(default = "default_workspace_type")]
    pub(crate) workspace_type: String, // "personal" | "shared"
    #[serde(default)]
    pub(crate) org_id: Option<String>,
    #[serde(default)]
    pub(crate) owner_id: Option<String>,
    #[serde(default)]
    pub(crate) cloud_sync: bool,
    /// Set when the workspace was deleted but its files are still restorable.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub(crate) archived_at: Option<String>,
}

/// One durable edit-log row (see `db::activity_append`). `summary` is a short
/// human snippet of the affected text, not the document body.
#[derive(Clone, Debug, serde::Serialize, serde::Deserialize, specta::Type)]
#[serde(rename_all = "camelCase")]
pub(crate) struct ActivityEntry {
    pub(crate) id: String,
    pub(crate) note_id: String,
    pub(crate) actor_id: Option<String>,
    pub(crate) actor_label: String,
    pub(crate) kind: String,
    pub(crate) summary: String,
    pub(crate) at: i64,
    pub(crate) anchor_hint: Option<String>,
}

/// Internal shape of workspaces.json
#[derive(Clone, Debug, serde::Serialize, specta::Type, serde::Deserialize)]
#[serde(rename_all = "camelCase")]
struct WorkspacesJson {
    #[serde(default = "default_workspace_id")]
    active_workspace: String,
    #[serde(default)]
    workspaces: Vec<WorkspaceInfo>,
    /// Local workspaces whose notes were already copied into an account
    /// workspace. Install-level on purpose: switching workspaces swaps the
    /// settings store, so the marker has to live outside it.
    #[serde(default)]
    notes_copied: Vec<String>,
    /// Local workspaces whose copy into an account was already repaired, or
    /// offered once and answered. Per workspace id, not one flag for the
    /// install: a device with two twins has to be able to repair the second
    /// after the first, and a pair that was answered must never be asked again
    /// (the merge runs once, then never).
    #[serde(default)]
    notes_merged: Vec<String>,
    /// Account/device sync parent folder. Install-level on purpose: switching
    /// workspaces swaps the settings store, but the folder choice must not.
    /// `None` means never set (fall back to the legacy settings row);
    /// `Some("")` means explicitly cleared.
    #[serde(default)]
    sync_parent_folder: Option<String>,
}

fn default_workspace_id() -> String {
    DEFAULT_WORKSPACE_ID.to_string()
}

fn default_workspace_type() -> String {
    "personal".to_string()
}

pub(crate) fn workspaces_json_path(app: &AppHandle, state: &AppState) -> Result<PathBuf, AppError> {
    Ok(app_storage_dir(app, state)?.join(WORKSPACES_JSON))
}

pub(crate) fn workspace_root(app: &AppHandle, state: &AppState) -> Result<PathBuf, AppError> {
    Ok(app_storage_dir(app, state)?.join(WORKSPACES_DIR))
}

pub(crate) fn workspace_data_path(
    app: &AppHandle,
    state: &AppState,
    workspace_id: &str,
) -> Result<PathBuf, AppError> {
    Ok(workspace_root(app, state)?
        .join(workspace_id)
        .join("data.db"))
}

pub(crate) fn workspace_settings_path(
    app: &AppHandle,
    state: &AppState,
    workspace_id: &str,
) -> Result<PathBuf, AppError> {
    Ok(workspace_root(app, state)?
        .join(workspace_id)
        .join("settings.db"))
}

fn read_workspaces_json_at(path: &Path) -> Result<WorkspacesJson, AppError> {
    if !path.exists() {
        return Ok(WorkspacesJson {
            active_workspace: default_workspace_id(),
            workspaces: vec![],
            notes_copied: vec![],
            notes_merged: vec![],
            sync_parent_folder: None,
        });
    }
    let text = fs::read_to_string(path)?;
    let data: WorkspacesJson = serde_json::from_str(&text)?;
    Ok(data)
}

fn read_workspaces_json(app: &AppHandle, state: &AppState) -> Result<WorkspacesJson, AppError> {
    read_workspaces_json_at(&workspaces_json_path(app, state)?)
}

fn write_workspaces_json_at(path: &Path, data: &WorkspacesJson) -> Result<(), AppError> {
    let json = serde_json::to_string_pretty(data)?;
    // Temp file + rename: this file is the index every workspace is opened
    // from and it is rewritten on every switch (`save_active_workspace_id`), so a
    // truncating write that dies part way leaves the app with no workspace list
    // to open at all (IR-03).
    write_file_atomically(path, format!("{json}\n").as_bytes())
}

fn write_workspaces_json(
    app: &AppHandle,
    state: &AppState,
    data: &WorkspacesJson,
) -> Result<(), AppError> {
    write_workspaces_json_at(&workspaces_json_path(app, state)?, data)
}

/// Write `bytes` to `path` through a temp file in the same directory and a
/// rename, so a crash mid-write leaves the previous file intact instead of a
/// truncated one. Used for the two files the app cannot boot without: the
/// workspace registry (`workspaces.json`) and the encryption manifest.
pub(crate) fn write_file_atomically(path: &Path, bytes: &[u8]) -> Result<(), AppError> {
    if let Some(parent) = path.parent() {
        fs::create_dir_all(parent)?;
    }
    let Some(name) = path.file_name().and_then(|n| n.to_str()) else {
        fs::write(path, bytes)?;
        return Ok(());
    };
    let tmp = path.with_file_name(format!(".{name}.tmp"));
    fs::write(&tmp, bytes)?;
    fs::rename(&tmp, path)?;
    Ok(())
}

pub(crate) fn current_workspace_id(app: &AppHandle, state: &AppState) -> Result<String, AppError> {
    let data = read_workspaces_json(app, state)?;
    Ok(data.active_workspace)
}

pub(crate) fn load_workspace_registry(
    app: &AppHandle,
    state: &AppState,
) -> Result<Vec<WorkspaceInfo>, AppError> {
    let data = read_workspaces_json(app, state)?;
    Ok(data.workspaces)
}

pub(crate) fn get_install_sync_parent_folder(
    app: &AppHandle,
    state: &AppState,
) -> Result<Option<String>, AppError> {
    Ok(read_workspaces_json(app, state)?.sync_parent_folder)
}

pub(crate) fn set_install_sync_parent_folder(
    app: &AppHandle,
    state: &AppState,
    value: Option<String>,
) -> Result<(), AppError> {
    let mut data = read_workspaces_json(app, state)?;
    data.sync_parent_folder = value;
    write_workspaces_json(app, state, &data)
}

pub(crate) fn save_workspace_registry(
    app: &AppHandle,
    state: &AppState,
    list: &[WorkspaceInfo],
) -> Result<(), AppError> {
    let mut data = read_workspaces_json(app, state)?;
    data.workspaces = list.to_vec();
    write_workspaces_json(app, state, &data)
}

fn save_active_workspace_id_at(path: &Path, id: &str) -> Result<(), AppError> {
    let mut data = read_workspaces_json_at(path)?;
    data.active_workspace = id.to_string();
    write_workspaces_json_at(path, &data)
}

pub(crate) fn save_active_workspace_id(
    app: &AppHandle,
    state: &AppState,
    id: &str,
) -> Result<(), AppError> {
    save_active_workspace_id_at(&workspaces_json_path(app, state)?, id)
}

pub(crate) fn read_active_workspace_from_json(
    app: &AppHandle,
    state: &AppState,
) -> Result<String, AppError> {
    current_workspace_id(app, state)
}

/// Whether notes from this local workspace were already copied into an account
/// workspace. The copy runs once: a second account must not receive them too.
pub(crate) fn local_notes_copied(
    app: &AppHandle,
    state: &AppState,
    workspace_id: &str,
) -> Result<bool, AppError> {
    Ok(read_workspaces_json(app, state)?
        .notes_copied
        .iter()
        .any(|id| id == workspace_id))
}

/// Whether this local workspace's copy into an account was already repaired, or
/// the repair offered and answered.
pub(crate) fn local_notes_merged(
    app: &AppHandle,
    state: &AppState,
    workspace_id: &str,
) -> Result<bool, AppError> {
    Ok(read_workspaces_json(app, state)?
        .notes_merged
        .iter()
        .any(|id| id == workspace_id))
}

pub(crate) fn mark_local_notes_merged(
    app: &AppHandle,
    state: &AppState,
    workspace_id: &str,
) -> Result<(), AppError> {
    let mut data = read_workspaces_json(app, state)?;
    if data.notes_merged.iter().any(|id| id == workspace_id) {
        return Ok(());
    }
    data.notes_merged.push(workspace_id.to_string());
    write_workspaces_json(app, state, &data)
}

pub(crate) fn mark_local_notes_copied(
    app: &AppHandle,
    state: &AppState,
    workspace_id: &str,
) -> Result<(), AppError> {
    let mut data = read_workspaces_json(app, state)?;
    if data.notes_copied.iter().any(|id| id == workspace_id) {
        return Ok(());
    }
    data.notes_copied.push(workspace_id.to_string());
    write_workspaces_json(app, state, &data)
}

pub(crate) fn get_settings_value(app: &AppHandle, state: &AppState, key: &str) -> Option<Value> {
    let pool = settings_pool(app, state).ok()?;
    let enc_key = kv_encryption_key(state).ok().flatten();
    let raw = crate::db::db_get(&pool, key, enc_key).ok()??;
    serde_json::from_str(&raw).ok()
}

fn cache_key_for(settings_key: &str) -> &str {
    match settings_key {
        "defaultPath" => "defaultPath",
        "default-path" => "defaultPath",
        _ => settings_key,
    }
}

pub(crate) fn get_cached_settings_value(
    app: &AppHandle,
    state: &AppState,
    key: &str,
) -> Option<String> {
    let ck = cache_key_for(key).to_string();
    if let Some(cached) = state.settings_cache.read().ok()?.get(&ck).cloned() {
        return cached;
    }
    let value = get_settings_value(app, state, key)?;
    let s = value.as_str()?.to_string();
    let mut cache = state.settings_cache.write().ok()?;
    cache.insert(ck, Some(s.clone()));
    Some(s)
}

pub(crate) fn invalidate_settings_cache(state: &AppState) {
    if let Ok(mut cache) = state.settings_cache.write() {
        cache.clear();
    }
}

pub(crate) fn app_encryption_manifest_path(
    app: &AppHandle,
    state: &AppState,
) -> Result<PathBuf, AppError> {
    Ok(app_storage_dir(app, state)?.join("app-crypto/manifest.v2.json"))
}

pub(crate) fn path_for_name(
    app: &AppHandle,
    state: &AppState,
    name: &str,
) -> Result<PathBuf, AppError> {
    match name {
        "userData" => app_storage_dir(app, state),
        "appData" => app
            .path()
            .data_dir()
            .map_err(|e| AppError::Other(e.to_string())),
        "desktop" => {
            #[cfg(desktop)]
            {
                app.path()
                    .desktop_dir()
                    .map_err(|e| AppError::Other(e.to_string()))
            }
            #[cfg(not(desktop))]
            {
                app.path()
                    .document_dir()
                    .or_else(|_| app.path().app_data_dir())
                    .map_err(|e| AppError::Other(e.to_string()))
            }
        }
        "documents" => app
            .path()
            .document_dir()
            .map_err(|e| AppError::Other(e.to_string())),
        "temp" => app
            .path()
            .temp_dir()
            .map_err(|e| AppError::Other(e.to_string())),
        _ => Err(AppError::Other(format!("Unsupported path name: {name}"))),
    }
}

fn asset_roots(app_dir: &Path) -> [PathBuf; 1] {
    [app_dir.join("assets")]
}

pub(crate) fn is_local_asset_path(app: &AppHandle, target_path: &Path) -> bool {
    let state = app.state::<AppState>();
    let Ok(app_dir) = app_storage_dir(app, state.inner()) else {
        return false;
    };
    asset_roots(&app_dir)
        .iter()
        .any(|root| is_path_inside(root, target_path))
}

/// Path part of a `{scheme}://…` asset URL, without the URL's authority.
///
/// macOS resolves `assets://<noteId>/<file>` with the note id as the authority,
/// which is what a stored ref looks like. Windows and Android reach the same
/// handler through `http://<scheme>.localhost/<path>`, which wry reverts to
/// `{scheme}://localhost/<path>`. That synthetic `localhost` host must not
/// become the first path segment, or every asset misses by one directory there
/// (issue #479).
pub(crate) fn asset_relative_path_from_url(url: &str, scheme: &str) -> Result<String, AppError> {
    let prefix = format!("{scheme}://");
    let Some(rest) = url.strip_prefix(prefix.as_str()) else {
        return Err(AppError::Other(format!(
            "Invalid {scheme} protocol URL: {url}"
        )));
    };

    let relative = rest
        .split('#')
        .next()
        .unwrap_or_default()
        .split('?')
        .next()
        .unwrap_or_default()
        .trim();
    let decoded = urlencoding::decode(relative)
        .map_err(|e| AppError::Other(e.to_string()))?
        .to_string();

    if let Some(path) = decoded.strip_prefix("localhost/") {
        return Ok(path.to_string());
    }
    if decoded == "localhost" {
        return Ok(String::new());
    }
    Ok(decoded)
}

pub(crate) fn resolve_asset_path_from_protocol_url(
    app: &AppHandle,
    url: &str,
    scheme: &str,
) -> Result<PathBuf, AppError> {
    let decoded = asset_relative_path_from_url(url, scheme)?;

    // Strict: decoded asset paths must be relative (no absolute paths).
    if Path::new(&decoded).is_absolute() {
        return Err(AppError::Other(format!(
            "Asset path must be relative: {url}"
        )));
    }
    #[cfg(target_os = "windows")]
    {
        if decoded.starts_with("\\\\") {
            return Err(AppError::Other(format!(
                "Asset path must be relative: {url}"
            )));
        }
    }

    let root_name = match scheme {
        "assets" | "file-assets" => "assets",
        _ => {
            return Err(AppError::Other(format!(
                "Unsupported asset scheme: {scheme}"
            )));
        }
    };
    let state = app.state::<AppState>();
    let base = app_storage_dir(app, state.inner())?.join(root_name);
    let resolved = base.join(decoded);
    if !is_path_inside(&base, &resolved) {
        return Err(AppError::Other(format!(
            "Asset path escapes base directory: {url}"
        )));
    }
    // The check above is lexical, which blocks `..` but not a symlink planted
    // inside `assets/` that points out of it. The real path is checked too when
    // the file exists; a missing one is left to fail in `serve_asset`.
    if resolved.exists() {
        let real = fs::canonicalize(&resolved)?;
        let base_real = fs::canonicalize(&base).unwrap_or_else(|_| base.clone());
        if !is_path_inside(&base_real, &real) {
            return Err(AppError::Other(format!(
                "Asset path escapes base directory: {url}"
            )));
        }
    }
    Ok(resolved)
}

pub(crate) fn resolve_asset_path_from_uri(app: &AppHandle, uri: &str) -> Result<PathBuf, AppError> {
    if uri.starts_with("assets://") {
        return resolve_asset_path_from_protocol_url(app, uri, "assets");
    }
    if uri.starts_with("file-assets://") {
        return resolve_asset_path_from_protocol_url(app, uri, "file-assets");
    }
    Ok(PathBuf::from(uri))
}

pub(crate) fn document_portal_root_from_runtime(runtime: &str) -> PathBuf {
    PathBuf::from(runtime).join("doc")
}

pub(crate) fn document_portal_root() -> Option<PathBuf> {
    std::env::var("XDG_RUNTIME_DIR")
        .ok()
        .map(|runtime| document_portal_root_from_runtime(&runtime))
}

/// Portal document IDs stay stable across Flatpak restarts even when the
/// runtime directory path changes. Collapse those paths to the ID so a
/// re-export does not look like a different sync destination.
pub(crate) fn stable_sync_folder_identity_with_root(
    path: &str,
    portal_root: Option<&Path>,
) -> String {
    let trimmed = path.trim();
    if let Some(root) = portal_root {
        if let Ok(relative) = Path::new(trimmed).strip_prefix(root) {
            if let Some(id) = relative
                .components()
                .next()
                .and_then(|component| component.as_os_str().to_str())
            {
                if !id.is_empty() && !id.contains('/') {
                    return format!("portal:{id}");
                }
            }
        }
    }
    trimmed.to_string()
}

pub(crate) fn stable_sync_folder_identity(path: &str) -> String {
    stable_sync_folder_identity_with_root(path, document_portal_root().as_deref())
}

pub(crate) fn grant_trusted_path(state: &AppState, path: &Path) {
    if let Ok(mut granted) = state.security.granted_paths.lock() {
        granted.insert(path.to_path_buf());
    }
}

pub(crate) fn grant_dialog_paths(state: &AppState, paths: &[PathBuf]) {
    #[cfg(target_os = "linux")]
    if let Some(root) = document_portal_root() {
        grant_trusted_path(state, &root);
    }
    for path in paths {
        grant_trusted_path(state, path);
        if let Ok(canonical) = fs::canonicalize(path) {
            grant_trusted_path(state, &canonical);
            if let Some(parent) = canonical.parent() {
                grant_trusted_path(state, parent);
            }
        }
        if let Some(parent) = path.parent() {
            grant_trusted_path(state, parent);
        }
    }
}

pub(crate) fn sync_roots_from_settings(app: &AppHandle, state: &AppState) {
    // The document portal root is a stable runtime path. Granting it once at
    // startup means a previously chosen portal document remains reachable
    // after reboot, even before its per-document symlink is re-exported.
    #[cfg(target_os = "linux")]
    if let Some(root) = document_portal_root() {
        grant_trusted_path(state, &root);
    }
    for key in [
        "syncPath",
        "syncParentFolderPath",
        "defaultPath",
        "default-path",
    ] {
        if let Some(value) = get_cached_settings_value(app, state, key) {
            let trimmed = value.trim();
            if trimmed.is_empty() {
                continue;
            }
            let path = Path::new(trimmed);
            if !path.is_absolute() {
                continue;
            }
            let Ok(canonical) = fs::canonicalize(path) else {
                continue;
            };
            if !canonical.is_dir() {
                continue;
            }
            if canonical == Path::new("/") {
                continue;
            }
            grant_trusted_path(state, &canonical);
        }
    }
    // The install-level parent is chosen through a system dialog and stored by
    // native code, so it is trusted by construction. Grant it at boot or the
    // first sync after restart loops on fs-access for a path the user already
    // approved.
    if let Ok(Some(parent)) = get_install_sync_parent_folder(app, state) {
        let trimmed = parent.trim();
        if !trimmed.is_empty() {
            let path = Path::new(trimmed);
            if path.is_absolute() && path != Path::new("/") && path.is_dir() {
                grant_trusted_path(state, path);
                if let Ok(canonical) = fs::canonicalize(path) {
                    if canonical != Path::new("/") && canonical.is_dir() {
                        grant_trusted_path(state, &canonical);
                    }
                }
            }
        }
    }
}

/// Core of the SC-2-01 gate, kept free of `AppHandle` so tests can exercise
/// it: a settings path value may only designate an fs root when it was
/// approved outside the renderer — granted by a system dialog (this session
/// or restored at boot via `sync_roots_from_settings`), or inside the app's
/// own storage dir.
pub(crate) fn is_within_approved_roots(
    granted: &[PathBuf],
    app_dir: Option<&Path>,
    candidate: &Path,
) -> bool {
    if let Some(app_dir) = app_dir {
        if is_path_inside(app_dir, candidate) {
            return true;
        }
    }
    granted.iter().any(|root| is_path_inside(root, candidate))
}

pub(crate) fn is_approved_root_path(app: &AppHandle, state: &AppState, candidate: &Path) -> bool {
    let app_dir = app_storage_dir(app, state).ok();
    let granted = state
        .security
        .granted_paths
        .lock()
        .map(|paths| paths.iter().cloned().collect::<Vec<_>>())
        .unwrap_or_default();
    is_within_approved_roots(&granted, app_dir.as_deref(), candidate)
}

/// SC-2-08: the system temp dir is not a blanket fs root. Only the app's own
/// `beaver*`-named entries under it are reachable (the capability file's
/// `$TEMP/beaver-notes*/**` intent), and the temp root itself never passes, so
/// `fs_remove` cannot wipe other apps' scratch state.
fn is_allowed_temp_path(temp_root: &Path, input: &Path) -> bool {
    if !is_path_inside(temp_root, input) || input == temp_root {
        return false;
    }
    let Ok(relative) = input.strip_prefix(temp_root) else {
        return false;
    };
    let Some(first) = relative.components().next() else {
        return false;
    };
    let name = first.as_os_str().to_string_lossy();
    name.trim_start_matches('.')
        .to_ascii_lowercase()
        .starts_with("beaver")
}

/// SC-2-03: encrypt/decrypt-in-place asset commands may only touch the app's
/// own asset store — never arbitrary user files.
pub(crate) fn assert_asset_store_path(
    app: &AppHandle,
    state: &AppState,
    input: &Path,
    operation: &str,
) -> Result<(), AppError> {
    assert_path_access(app, state, input, operation)?;
    let assets = app_storage_dir(app, state)?.join("assets");
    let canonical = fs::canonicalize(input)
        .map_err(|e| AppError::Other(format!("[assets] {operation}: cannot canonicalize: {e}")))?;
    let assets_canonical = fs::canonicalize(&assets).unwrap_or(assets);
    if !is_path_inside(&assets_canonical, &canonical) {
        return Err(AppError::Other(format!(
            "[assets] Blocked {operation}: path is outside the app asset store"
        )));
    }
    Ok(())
}

pub(crate) fn assert_path_access(
    app: &AppHandle,
    state: &AppState,
    input: &Path,
    operation: &str,
) -> Result<(), AppError> {
    // Settings-derived roots are granted at boot (sync_roots_from_settings) or
    // when a dialog approves the folder, so they arrive via granted_paths;
    // writing a settings value can never mint a root (SC-2-01).
    let mut allowed_roots = vec![app_storage_dir(app, state)?];

    if let Ok(granted) = state.security.granted_paths.lock() {
        allowed_roots.extend(granted.iter().cloned());
    }

    let temp_root = app
        .path()
        .temp_dir()
        .map_err(|e| AppError::Other(e.to_string()))?;

    if is_path_allowed_strict(&allowed_roots, input) {
        return Ok(());
    }
    if is_allowed_temp_path(&temp_root, input) && is_path_allowed_strict(&[temp_root], input) {
        return Ok(());
    }

    Err(AppError::Other(format!(
        r#"[fs-access] Blocked {operation}: "{path}". Re-select the folder/file from a system dialog to grant access."#,
        path = input.display()
    )))
}

pub(crate) fn to_file_stat(metadata: fs::Metadata) -> FileStat {
    let modified = metadata
        .modified()
        .ok()
        .and_then(|t| t.duration_since(SystemTime::UNIX_EPOCH).ok())
        .map(|d| d.as_millis())
        .unwrap_or_default();
    let created = metadata
        .created()
        .ok()
        .and_then(|t| t.duration_since(SystemTime::UNIX_EPOCH).ok())
        .map(|d| d.as_millis())
        .unwrap_or_default();
    FileStat {
        is_file: metadata.is_file(),
        is_directory: metadata.is_dir(),
        size: metadata.len() as f64,
        mtime_ms: modified as f64,
        ctime_ms: created as f64,
    }
}

pub(crate) fn content_type_for_path(path: &Path) -> &'static str {
    match path
        .extension()
        .and_then(|ext| ext.to_str())
        .unwrap_or_default()
        .to_ascii_lowercase()
        .as_str()
    {
        "png" => "image/png",
        "jpg" | "jpeg" => "image/jpeg",
        "gif" => "image/gif",
        "webp" => "image/webp",
        "svg" => "image/svg+xml",
        "pdf" => "application/pdf",
        "mp3" => "audio/mpeg",
        "wav" => "audio/wav",
        "ogg" => "audio/ogg",
        "m4a" => "audio/mp4",
        "aac" => "audio/aac",
        "mp4" => "video/mp4",
        "webm" => "video/webm",
        "json" => "application/json",
        "html" => "text/html; charset=utf-8",
        "md" | "txt" => "text/plain; charset=utf-8",
        _ => "application/octet-stream",
    }
}

fn prune_asset_cache_dir(asset_cache_dir: &Path) {
    let Ok(entries) = fs::read_dir(asset_cache_dir) else {
        return;
    };
    let mut files = entries
        .flatten()
        .filter_map(|entry| {
            let path = entry.path();
            let metadata = entry.metadata().ok()?;
            Some((path, metadata.modified().ok()?))
        })
        .collect::<Vec<_>>();

    files.sort_by_key(|(_, modified)| std::cmp::Reverse(*modified));
    let now = SystemTime::now();
    for (index, (path, modified)) in files.into_iter().enumerate() {
        let too_old = now.duration_since(modified).unwrap_or_default() > ASSET_CACHE_TTL;
        let over_limit = index >= ASSET_CACHE_MAX_FILES;
        if too_old || over_limit {
            let _ = fs::remove_file(path);
        }
    }
}

pub(crate) fn clear_asset_cache(state: &AppState) {
    let _ = fs::remove_dir_all(state.files.asset_cache_dir());
}

pub(crate) fn clear_external_open_dir(state: &AppState) {
    let _ = fs::remove_dir_all(state.files.external_open_dir());
}

/// Write decrypted bytes so only the owner can read them (0o600 on unix).
/// Callers stage plaintext to the app cache or the external-open dir, both
/// wiped on exit; restrictive perms close the gap while the app is running.
pub(crate) fn write_private_bytes(path: &Path, bytes: &[u8]) -> std::io::Result<()> {
    fs::write(path, bytes)?;
    restrict_private(path)
}

/// Restrict an existing file to owner-only access (0o600 on unix).
pub(crate) fn restrict_private(path: &Path) -> std::io::Result<()> {
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        fs::set_permissions(path, fs::Permissions::from_mode(0o600))?;
    }
    #[cfg(not(unix))]
    {
        let _ = path;
    }
    Ok(())
}

pub(crate) fn decrypted_cache_path(
    asset_cache_dir: &Path,
    source: &Path,
    metadata: &fs::Metadata,
) -> Result<PathBuf, AppError> {
    fs::create_dir_all(asset_cache_dir)?;
    let cache_key = format!(
        "{}:{}:{}",
        source.display(),
        metadata
            .modified()?
            .duration_since(SystemTime::UNIX_EPOCH)
            .map_err(|e| AppError::Other(e.to_string()))?
            .as_millis(),
        metadata.len()
    );
    let mut hasher = Sha256::new();
    hasher.update(cache_key.as_bytes());
    let hash = hex::encode(hasher.finalize());
    Ok(asset_cache_dir.join(format!(
        "{}{}",
        hash,
        source
            .extension()
            .and_then(|s| s.to_str())
            .map(|ext| format!(".{ext}"))
            .unwrap_or_default()
    )))
}

pub(crate) fn cached_or_decrypted_asset(
    app: &AppHandle,
    asset_cache_dir: &Path,
    transient_passphrase: Option<&str>,
    path: &Path,
) -> Result<PathBuf, AppError> {
    let _t = crate::shared::speed_log::scope("assets.cached_or_decrypted_asset");
    let metadata = fs::metadata(path)?;
    let file_size = metadata.len();

    let mut magic = [0u8; 4];
    fs::File::open(path).and_then(|mut f| std::io::Read::read_exact(&mut f, &mut magic))?;

    if !is_encrypted_asset_header(&magic, file_size) {
        return Ok(path.to_path_buf());
    }

    let cache_path = decrypted_cache_path(asset_cache_dir, path, &metadata)?;
    if cache_path.exists() {
        return Ok(cache_path);
    }
    let app_state = app.state::<AppState>();
    let key = if let Some(passphrase) = transient_passphrase.filter(|v| !v.is_empty()) {
        // Transient passphrase path (e.g. asset migration before the main app
        // key is restored into state).
        let manifest_path = app_encryption_manifest_path(app, app_state.inner())?;
        let manifest = load_encryption_manifest(&manifest_path)?
            .ok_or_else(|| AppError::Other("App encryption manifest is missing.".into()))?;
        let (key, _kek) = unlock_key_from_manifest(
            &manifest,
            passphrase,
            APP_ENCRYPTION_SCOPE,
            APP_PASSWORD_CHECK,
        )?;
        key
    } else {
        current_app_key(app_state.inner())?.ok_or_else(|| {
            AppError::Other(
                "App encryption is locked. Unlock before opening encrypted assets.".into(),
            )
        })?
    };
    decrypt_asset_streaming(path, &cache_path, &key)?;
    prune_asset_cache_dir(asset_cache_dir);
    Ok(cache_path)
}

pub(crate) fn dialog_file_paths_to_strings(paths: Vec<FilePath>) -> Vec<String> {
    paths
        .into_iter()
        .filter_map(|path| match path {
            FilePath::Path(path) => Some(path.to_string_lossy().to_string()),
            FilePath::Url(url) => Some(url.to_string()),
        })
        .collect()
}

pub(crate) fn dialog_file_path_to_trusted_path(path: &FilePath) -> Option<PathBuf> {
    match path {
        FilePath::Path(path) => Some(path.clone()),
        FilePath::Url(url) => url.to_file_path().ok(),
    }
}

pub(crate) fn dialog_file_paths_to_trusted_paths(paths: &[FilePath]) -> Vec<PathBuf> {
    paths
        .iter()
        .filter_map(dialog_file_path_to_trusted_path)
        .collect()
}

pub(crate) fn configure_file_dialog<R: tauri::Runtime>(
    builder: tauri_plugin_dialog::FileDialogBuilder<R>,
    props: &OpenDialogOptions,
    window: Option<&WebviewWindow<R>>,
) -> tauri_plugin_dialog::FileDialogBuilder<R> {
    let mut builder = builder;
    if let Some(title) = &props.title {
        builder = builder.set_title(title);
    }
    if let Some(default_path) = &props.default_path {
        builder = builder.set_directory(default_path);
    }
    #[cfg(desktop)]
    if let Some(window) = window {
        builder = builder.set_parent(window);
    }
    if let Some(filters) = &props.filters {
        for filter in filters {
            let exts = filter
                .extensions
                .iter()
                .map(String::as_str)
                .collect::<Vec<_>>();
            builder = builder.add_filter(filter.name.clone(), &exts);
        }
    }
    builder
}

pub(crate) fn protocol_response(
    status: StatusCode,
    path: &Path,
    bytes: Vec<u8>,
) -> Response<Cow<'static, [u8]>> {
    protocol_response_with_range(status, path, bytes, None)
}

/// Custom-protocol asset response. With content_range set, body is byte range as 206 Partial Content.
/// Accept-Ranges bytes always advertised so renderer range-requests media without loading whole files.
pub(crate) fn protocol_response_with_range(
    status: StatusCode,
    path: &Path,
    bytes: Vec<u8>,
    content_range: Option<String>,
) -> Response<Cow<'static, [u8]>> {
    let mut builder = Response::builder()
        .status(status)
        .header(CONTENT_TYPE, content_type_for_path(path))
        .header(ACCESS_CONTROL_ALLOW_ORIGIN, "*")
        .header(ACCEPT_RANGES, "bytes")
        .header(CONTENT_LENGTH, bytes.len().to_string());
    if let Some(cr) = content_range {
        builder = builder.header(CONTENT_RANGE, cr);
    }
    builder.body(Cow::Owned(bytes)).unwrap_or_else(|_| {
        let empty: &'static [u8] = b"";
        let mut r = Response::new(Cow::Borrowed(empty));
        *r.status_mut() = StatusCode::INTERNAL_SERVER_ERROR;
        r
    })
}

#[cfg(test)]
mod asset_protocol_url_tests {
    use super::asset_relative_path_from_url;

    #[test]
    fn keeps_the_note_id_authority_of_a_stored_ref() {
        assert_eq!(
            asset_relative_path_from_url("assets://note-abc/photo%20one.png", "assets").unwrap(),
            "note-abc/photo one.png"
        );
        assert_eq!(
            asset_relative_path_from_url("file-assets://note-abc/paper.pdf#page=2", "file-assets")
                .unwrap(),
            "note-abc/paper.pdf"
        );
    }

    #[test]
    fn drops_the_synthetic_localhost_host_of_the_http_form() {
        // wry reverts http://assets.localhost/<path> to assets://localhost/<path>
        // on Windows and Android (issue #479).
        assert_eq!(
            asset_relative_path_from_url("assets://localhost/note-abc/photo.png", "assets")
                .unwrap(),
            "note-abc/photo.png"
        );
        assert_eq!(
            asset_relative_path_from_url(
                "file-assets://localhost/note-abc/a.pdf?v=1",
                "file-assets"
            )
            .unwrap(),
            "note-abc/a.pdf"
        );
        assert_eq!(
            asset_relative_path_from_url("assets://localhost", "assets").unwrap(),
            ""
        );
    }

    #[test]
    fn rejects_another_scheme() {
        assert!(asset_relative_path_from_url("file-assets://n/a.png", "assets").is_err());
    }
}

#[cfg(test)]
mod settings_recovery_tests {
    use super::{open_settings_pool_recovering_corruption, SETTINGS_RECOVERY_MARKER};
    use std::fs;
    use std::path::PathBuf;
    use std::time::{SystemTime, UNIX_EPOCH};

    fn unique_temp_dir(prefix: &str) -> PathBuf {
        let ts = SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .expect("clock ok")
            .as_nanos();
        let dir = std::env::temp_dir().join(format!("{prefix}-{ts}-{}", std::process::id()));
        fs::create_dir_all(&dir).expect("temp dir");
        dir
    }

    #[test]
    fn a_corrupt_settings_store_is_quarantined_kept_and_replaced() {
        let root = unique_temp_dir("beaver-settings-corrupt");
        let path = root.join("settings.db");
        let garbage = b"not a sqlite database at all\x00\x01\x02";
        fs::write(&path, garbage).expect("seed corrupt store");

        let (pool, backup) =
            open_settings_pool_recovering_corruption(&path).expect("recovery must succeed");
        let backup = backup.expect("a corrupt store must be quarantined");
        assert_eq!(fs::read(&backup).expect("kept bytes"), garbage);
        let marker = crate::db::db_get(&pool, SETTINGS_RECOVERY_MARKER, None)
            .expect("read marker")
            .expect("marker present");
        let recovered: String = serde_json::from_str(&marker).expect("json string");
        assert_eq!(recovered, backup.to_string_lossy());
        // The marker is quarantine metadata only: recovery intentionally does
        // not resurrect preferences into the fresh store.
        assert_eq!(
            crate::db::db_get(&pool, "theme", None).expect("read fresh settings"),
            None
        );

        crate::db::db_set(&pool, "theme", "\"dark\"", None).expect("fresh store writable");
        assert_eq!(
            crate::db::db_get(&pool, "theme", None).expect("read"),
            Some("\"dark\"".to_string())
        );
        drop(pool);
        let _ = fs::remove_dir_all(&root);
    }

    #[test]
    fn a_healthy_settings_store_is_never_quarantined() {
        let root = unique_temp_dir("beaver-settings-healthy");
        let path = root.join("settings.db");
        {
            let pool = crate::db::open_pool(&path).expect("open");
            crate::db::db_set(&pool, "theme", "\"dark\"", None).expect("seed");
        }

        let (pool, backup) =
            open_settings_pool_recovering_corruption(&path).expect("healthy store opens");
        assert!(backup.is_none());
        assert_eq!(
            crate::db::db_get(&pool, "theme", None).expect("read"),
            Some("\"dark\"".to_string())
        );
        assert_eq!(
            crate::db::db_get(&pool, SETTINGS_RECOVERY_MARKER, None).expect("read marker"),
            None
        );
        drop(pool);
        let _ = fs::remove_dir_all(&root);
    }

    #[test]
    fn a_newer_schema_is_refused_and_left_in_place() {
        let root = unique_temp_dir("beaver-settings-newer");
        let path = root.join("settings.db");
        {
            let conn = rusqlite::Connection::open(&path).expect("raw open");
            conn.execute_batch(
                "CREATE TABLE kv (key TEXT PRIMARY KEY NOT NULL, value TEXT NOT NULL);
                 PRAGMA user_version = 999;",
            )
            .expect("seed newer");
        }
        let err = open_settings_pool_recovering_corruption(&path)
            .expect_err("a newer store must not be replaced");
        assert!(err.to_string().contains("newer Beaver Notes"), "{err}");
        for entry in fs::read_dir(&root).expect("read dir") {
            let name = entry.expect("entry").file_name();
            assert!(
                !name.to_string_lossy().contains(".corrupt-"),
                "newer store was quarantined: {name:?}"
            );
        }
        let conn = rusqlite::Connection::open(&path).expect("still there");
        let version: i64 = conn
            .query_row("PRAGMA user_version", [], |row| row.get(0))
            .expect("version");
        assert_eq!(version, 999);
        let _ = fs::remove_dir_all(&root);
    }
}

#[cfg(test)]
mod workspace_registry_tests {
    use super::WorkspacesJson;

    #[test]
    fn merge_marker_is_per_workspace() {
        // A device with two twins must be able to repair the second after the
        // first, and a pair that was answered must never be asked again: the
        // marker is a list of ids, not one install-wide flag.
        let data: WorkspacesJson = serde_json::from_str(
            r#"{"activeWorkspace":"default","workspaces":[],"notesMerged":["a"]}"#,
        )
        .expect("shape");
        assert_eq!(data.notes_merged, vec!["a".to_string()]);
        assert!(!data.notes_merged.iter().any(|id| id == "b"));
    }

    #[test]
    fn a_registry_without_the_marker_reads_as_nothing_merged() {
        // A registry written by an older build must not be "already merged",
        // or the repair would never run for it.
        let data: WorkspacesJson =
            serde_json::from_str(r#"{"activeWorkspace":"default","workspaces":[]}"#)
                .expect("shape");
        assert!(data.notes_merged.is_empty());
    }
}

#[cfg(test)]
mod workspace_activation_tests {
    use super::*;
    use crate::settings_boot::{apply_ui_settings_with, UiSettingsEffects};
    use std::time::{SystemTime, UNIX_EPOCH};

    fn temp_root(tag: &str) -> PathBuf {
        let ts = SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .expect("clock ok")
            .as_nanos();
        let root = std::env::temp_dir().join(format!(
            "beaver-workspace-activation-{tag}-{ts}-{}",
            std::process::id()
        ));
        fs::create_dir_all(&root).expect("temp root");
        root
    }

    fn workspace_dir(storage: &Path, id: &str) -> PathBuf {
        storage.join(WORKSPACES_DIR).join(id)
    }

    fn seed_workspace(storage: &Path, id: &str, data: &[(&str, &str)], settings: &[(&str, &str)]) {
        let dir = workspace_dir(storage, id);
        fs::create_dir_all(&dir).expect("workspace dir");
        let data_pool = crate::db::open_pool(&dir.join("data.db")).expect("open data");
        for (key, raw) in data {
            crate::db::db_set(&data_pool, key, raw, None).expect("seed data row");
        }
        drop(data_pool);
        let settings_pool = crate::db::open_pool(&dir.join("settings.db")).expect("open settings");
        for (key, raw) in settings {
            crate::db::db_set(&settings_pool, key, raw, None).expect("seed settings row");
        }
        drop(settings_pool);
    }

    fn workspace_info(id: &str) -> WorkspaceInfo {
        WorkspaceInfo {
            id: id.to_string(),
            name: id.to_string(),
            created_at: String::new(),
            workspace_type: "personal".into(),
            org_id: None,
            owner_id: None,
            cloud_sync: false,
            archived_at: None,
        }
    }

    fn write_registry(storage: &Path, active: &str, ids: &[&str]) {
        let data = WorkspacesJson {
            active_workspace: active.to_string(),
            workspaces: ids.iter().map(|id| workspace_info(id)).collect(),
            notes_copied: vec![],
            notes_merged: vec![],
            sync_parent_folder: None,
        };
        write_workspaces_json_at(&storage.join(WORKSPACES_JSON), &data).expect("registry");
    }

    fn active_id(storage: &Path) -> String {
        read_workspaces_json_at(&storage.join(WORKSPACES_JSON))
            .expect("registry")
            .active_workspace
    }

    fn state_for(storage: &Path) -> AppState {
        AppState::new(
            storage.join("cache"),
            storage.join("external-open"),
            Some(storage.to_path_buf()),
        )
    }

    fn open_into_state(state: &AppState, storage: &Path, id: &str) {
        let dir = workspace_dir(storage, id);
        let data = crate::db::open_pool(&dir.join("data.db")).expect("open data");
        let settings = crate::db::open_pool(&dir.join("settings.db")).expect("open settings");
        *state.db.data.lock().expect("data lock") = Some(data);
        *state.db.settings.lock().expect("settings lock") = Some(settings);
    }

    fn data_value(state: &AppState, key: &str) -> Option<String> {
        let pool = state.db.data.lock().ok()?.as_ref()?.clone();
        crate::db::db_get(&pool, key, None).ok().flatten()
    }

    fn settings_value(state: &AppState, key: &str) -> Option<String> {
        let pool = state.db.settings.lock().ok()?.as_ref()?.clone();
        crate::db::db_get(&pool, key, None).ok().flatten()
    }

    fn assert_alpha_still_active(state: &AppState, storage: &Path, case: &str) {
        assert_eq!(active_id(storage), "alpha", "{case}: active id changed");
        assert_eq!(
            data_value(state, "workspace_marker").as_deref(),
            Some("\"alpha\""),
            "{case}: data pool changed"
        );
        assert_eq!(
            settings_value(state, "theme").as_deref(),
            Some("\"light\""),
            "{case}: settings pool changed"
        );
    }

    #[derive(Default)]
    struct FakeEffects {
        menu_hidden: bool,
        zoom: f64,
    }

    impl UiSettingsEffects for FakeEffects {
        fn set_menu_hidden(&mut self, hidden: bool) {
            self.menu_hidden = hidden;
        }

        fn set_zoom(&mut self, level: f64) {
            self.zoom = level;
        }
    }

    #[test]
    fn switching_opens_target_pools_before_stopping_and_saves_active_id_last() {
        let root = temp_root("switch");
        let storage = root.join("storage");
        fs::create_dir_all(&storage).expect("storage");
        seed_workspace(
            &storage,
            "alpha",
            &[("workspace_marker", "\"alpha\"")],
            &[("theme", "\"light\"")],
        );
        seed_workspace(
            &storage,
            "beta",
            &[("workspace_marker", "\"beta\"")],
            &[("theme", "\"dark\"")],
        );
        write_registry(&storage, "alpha", &["alpha", "beta"]);
        let state = state_for(&storage);
        open_into_state(&state, &storage, "alpha");

        let stops = std::cell::Cell::new(0u32);
        activate_workspace_pools_at(&storage, &state, "beta", || {
            stops.set(stops.get() + 1);
            // Stop runs before either live pool or the persisted id moves.
            assert_eq!(
                data_value(&state, "workspace_marker").as_deref(),
                Some("\"alpha\"")
            );
            assert_eq!(
                settings_value(&state, "theme").as_deref(),
                Some("\"light\"")
            );
            assert_eq!(active_id(&storage), "alpha");
        })
        .expect("activation succeeds");

        assert_eq!(stops.get(), 1);
        assert_eq!(active_id(&storage), "beta");
        assert_eq!(
            data_value(&state, "workspace_marker").as_deref(),
            Some("\"beta\"")
        );
        assert_eq!(settings_value(&state, "theme").as_deref(), Some("\"dark\""));

        let _ = fs::remove_dir_all(&root);
    }

    #[test]
    fn invalid_or_unopenable_targets_leave_previous_active_id_and_pools() {
        let root = temp_root("failure");
        let storage = root.join("storage");
        fs::create_dir_all(&storage).expect("storage");
        seed_workspace(
            &storage,
            "alpha",
            &[("workspace_marker", "\"alpha\"")],
            &[("theme", "\"light\"")],
        );

        // Target with valid settings but a data store this build cannot open.
        seed_workspace(&storage, "bad-data", &[], &[("theme", "\"dark\"")]);
        fs::write(
            workspace_dir(&storage, "bad-data").join("data.db"),
            b"not a database",
        )
        .expect("corrupt data store");

        // Target with a valid data store and a settings schema this build refuses.
        seed_workspace(
            &storage,
            "bad-settings",
            &[("workspace_marker", "\"bad-settings\"")],
            &[],
        );
        {
            let conn = rusqlite::Connection::open(
                workspace_dir(&storage, "bad-settings").join("settings.db"),
            )
            .expect("raw settings open");
            conn.execute_batch("PRAGMA user_version = 999;")
                .expect("newer settings schema");
        }

        write_registry(&storage, "alpha", &["alpha"]);
        let state = state_for(&storage);
        open_into_state(&state, &storage, "alpha");

        let stops = std::cell::Cell::new(0u32);
        for target in [
            "",
            "../escape",
            "alpha/nested",
            "missing",
            DEFAULT_WORKSPACE_ID,
            "bad-data",
            "bad-settings",
        ] {
            let result = activate_workspace_pools_at(&storage, &state, target, || {
                stops.set(stops.get() + 1);
            });
            assert!(result.is_err(), "{target:?} must not activate");
            assert_eq!(stops.get(), 0, "{target:?} must fail before stopping");
            assert_alpha_still_active(&state, &storage, target);
        }
        assert!(!workspace_dir(&storage, "missing").exists());
        assert!(!workspace_dir(&storage, DEFAULT_WORKSPACE_ID).exists());

        let _ = fs::remove_dir_all(&root);
    }

    #[test]
    fn failed_active_id_save_restores_previous_pools_and_id() {
        let root = temp_root("rollback");
        let storage = root.join("storage");
        fs::create_dir_all(&storage).expect("storage");
        seed_workspace(
            &storage,
            "alpha",
            &[("workspace_marker", "\"alpha\"")],
            &[("theme", "\"light\"")],
        );
        seed_workspace(
            &storage,
            "beta",
            &[("workspace_marker", "\"beta\"")],
            &[("theme", "\"dark\"")],
        );
        write_registry(&storage, "alpha", &["alpha", "beta"]);
        let state = state_for(&storage);
        open_into_state(&state, &storage, "alpha");

        // A directory where the atomic registry temp file goes makes the active
        // id save fail after both target pools were already opened.
        let blocker = storage.join(format!(".{WORKSPACES_JSON}.tmp"));
        fs::create_dir_all(&blocker).expect("blocker");
        let stops = std::cell::Cell::new(0u32);
        let result = activate_workspace_pools_at(&storage, &state, "beta", || {
            stops.set(stops.get() + 1);
        });
        assert!(result.is_err(), "saving the active id must fail");
        assert_eq!(stops.get(), 1);
        assert_alpha_still_active(&state, &storage, "save failure");

        // Once the save can succeed, the same activation commits the target.
        fs::remove_dir_all(&blocker).expect("clear blocker");
        activate_workspace_pools_at(&storage, &state, "beta", || {}).expect("retry succeeds");
        assert_eq!(active_id(&storage), "beta");
        assert_eq!(
            data_value(&state, "workspace_marker").as_deref(),
            Some("\"beta\"")
        );
        assert_eq!(settings_value(&state, "theme").as_deref(), Some("\"dark\""));

        let _ = fs::remove_dir_all(&root);
    }

    #[test]
    fn failed_save_restores_pools_closed_before_an_adoption_rename() {
        let root = temp_root("closed-rollback");
        let storage = root.join("storage");
        fs::create_dir_all(&storage).expect("storage");
        seed_workspace(
            &storage,
            "alpha",
            &[("workspace_marker", "\"alpha\"")],
            &[("theme", "\"light\"")],
        );
        seed_workspace(
            &storage,
            "beta",
            &[("workspace_marker", "\"beta\"")],
            &[("theme", "\"dark\"")],
        );
        write_registry(&storage, "alpha", &["alpha", "beta"]);
        let state = state_for(&storage);

        let blocker = storage.join(format!(".{WORKSPACES_JSON}.tmp"));
        fs::create_dir_all(&blocker).expect("blocker");
        let result = activate_workspace_pools_at(&storage, &state, "beta", || {});
        assert!(result.is_err());
        assert_eq!(active_id(&storage), "alpha");
        assert!(state.db.data.lock().expect("data lock").is_none());
        assert!(state.db.settings.lock().expect("settings lock").is_none());

        let _ = fs::remove_dir_all(&root);
    }

    #[test]
    fn adoption_rename_then_activation_keeps_state_on_the_moved_workspace() {
        let root = temp_root("adopt");
        let storage = root.join("storage");
        fs::create_dir_all(&storage).expect("storage");
        seed_workspace(
            &storage,
            "local-id",
            &[("workspace_marker", "\"adopted-local\"")],
            &[("theme", "\"local-theme\"")],
        );
        write_registry(&storage, "local-id", &["local-id"]);
        let state = state_for(&storage);
        open_into_state(&state, &storage, "local-id");

        // Active adoption: close handles into the directory, rename it to the
        // server-issued id, retarget the registry row, then activate the target.
        let from = workspace_dir(&storage, "local-id");
        let to = workspace_dir(&storage, "server-id");
        *state.db.data.lock().expect("data lock") = None;
        *state.db.settings.lock().expect("settings lock") = None;
        fs::rename(&from, &to).expect("rename workspace dir");
        let mut registry =
            read_workspaces_json_at(&storage.join(WORKSPACES_JSON)).expect("registry");
        registry.workspaces[0] = workspace_info("server-id");
        registry.workspaces[0].cloud_sync = true;
        write_workspaces_json_at(&storage.join(WORKSPACES_JSON), &registry).expect("registry");

        let stops = std::cell::Cell::new(0u32);
        activate_workspace_pools_at(&storage, &state, "server-id", || {
            stops.set(stops.get() + 1);
        })
        .expect("renamed workspace activates");

        assert_eq!(stops.get(), 1);
        assert!(!from.exists());
        assert!(to.exists());
        assert_eq!(active_id(&storage), "server-id");
        let registry = read_workspaces_json_at(&storage.join(WORKSPACES_JSON)).expect("registry");
        assert_eq!(registry.workspaces[0].id, "server-id");
        assert_eq!(
            data_value(&state, "workspace_marker").as_deref(),
            Some("\"adopted-local\"")
        );
        assert_eq!(
            settings_value(&state, "theme").as_deref(),
            Some("\"local-theme\"")
        );

        let _ = fs::remove_dir_all(&root);
    }

    #[test]
    fn activation_leaves_target_stored_menu_and_zoom_for_native_apply() {
        let root = temp_root("ui");
        let storage = root.join("storage");
        fs::create_dir_all(&storage).expect("storage");
        seed_workspace(
            &storage,
            "alpha",
            &[("workspace_marker", "\"alpha\"")],
            &[("visibilityMenubar", "false"), ("zoomLevel", "\"1.00\"")],
        );
        seed_workspace(
            &storage,
            "beta",
            &[("workspace_marker", "\"beta\"")],
            &[("visibilityMenubar", "true"), ("zoomLevel", "\"1.50\"")],
        );
        write_registry(&storage, "alpha", &["alpha", "beta"]);
        let state = state_for(&storage);
        open_into_state(&state, &storage, "alpha");

        let apply_active = |state: &AppState, effects: &mut FakeEffects| {
            let pool = state
                .db
                .settings
                .lock()
                .expect("settings lock")
                .as_ref()
                .cloned()
                .expect("active settings pool");
            apply_ui_settings_with(
                |key| {
                    let raw = crate::db::db_get(&pool, key, None).ok()??;
                    serde_json::from_str(&raw).ok()
                },
                effects,
            );
        };

        let mut effects = FakeEffects {
            menu_hidden: true,
            zoom: 1.2,
        };
        apply_active(&state, &mut effects);
        assert!(!effects.menu_hidden);
        assert_eq!(effects.zoom, 1.0);

        activate_workspace_pools_at(&storage, &state, "beta", || {}).expect("activation");
        apply_active(&state, &mut effects);
        assert!(effects.menu_hidden);
        assert_eq!(effects.zoom, 1.5);

        let _ = fs::remove_dir_all(&root);
    }
}
