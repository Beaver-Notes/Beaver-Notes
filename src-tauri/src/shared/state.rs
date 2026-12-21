use std::{
    collections::{HashMap, HashSet},
    path::PathBuf,
    sync::{atomic::AtomicBool, Arc, Mutex, RwLock},
    time::SystemTime,
};

use zeroize::Zeroize;

use super::*;

/// UI presentation preferences, persisted across sessions via settings.
pub(crate) struct UiState {
    pub(crate) zoom_level: Mutex<f64>,
    pub(crate) reduced_motion: Mutex<bool>,
    pub(crate) high_contrast: Mutex<bool>,
}

impl UiState {
    pub(crate) fn new() -> Self {
        Self {
            zoom_level: Mutex::new(1.0),
            reduced_motion: Mutex::new(false),
            high_contrast: Mutex::new(false),
        }
    }
}

/// App-encryption security bookkeeping: lockout state and the transient
/// passphrase used during migration before the main key is restored.
pub(crate) struct SecurityState {
    pub(crate) failure_count: Mutex<u32>,
    /// When set, app-encryption unlock is rate-limited until this instant.
    pub(crate) lockout_until: Mutex<Option<SystemTime>>,
    pub(crate) granted_paths: Arc<Mutex<HashSet<PathBuf>>>,
    pub(crate) transient_passphrase: Mutex<String>,
    /// Epoch ms of the last OS keyring refusal to persist the vault key.
    /// Device-level and in-memory only: never written to a settings DB or sync.
    pub(crate) vault_key_persist_failed_at: Mutex<Option<u64>>,
}

impl SecurityState {
    pub(crate) fn new() -> Self {
        Self {
            failure_count: Mutex::new(0),
            lockout_until: Mutex::new(None),
            granted_paths: Arc::new(Mutex::new(HashSet::new())),
            transient_passphrase: Mutex::new(String::new()),
            vault_key_persist_failed_at: Mutex::new(None),
        }
    }

    /// Records the keyring refusal now and returns the stored epoch timestamp.
    pub(crate) fn mark_vault_key_persist_failed(&self) -> Result<u64, AppError> {
        // 0 means "no failure", so a timestamp sentinel must never be 0.
        let now = u64::try_from(super::now_millis())
            .unwrap_or(u64::MAX)
            .max(1);
        *self.vault_key_persist_failed_at.lock()? = Some(now);
        Ok(now)
    }

    /// The last keyring refusal timestamp, or 0 when there is no warning.
    pub(crate) fn vault_key_persist_failed_at(&self) -> Result<u64, AppError> {
        Ok(self.vault_key_persist_failed_at.lock()?.unwrap_or(0))
    }

    pub(crate) fn clear_vault_key_persist_failed(&self) -> Result<(), AppError> {
        *self.vault_key_persist_failed_at.lock()? = None;
        Ok(())
    }

    pub(crate) fn set_transient_passphrase(&self, passphrase: String) {
        let mut guard = self
            .transient_passphrase
            .lock()
            .unwrap_or_else(|e| e.into_inner());
        guard.zeroize();
        *guard = passphrase;
    }

    pub(crate) fn clear_transient_passphrase(&self) {
        let mut guard = self
            .transient_passphrase
            .lock()
            .unwrap_or_else(|e| e.into_inner());
        guard.zeroize();
    }
}

/// All app-encryption session state, behind one lock (see `CryptoSession`).
pub(crate) struct CryptoState {
    pub(crate) session: RwLock<CryptoSession>,
    pub(crate) asset_key_cache: Mutex<Option<[u8; 32]>>,
}

impl CryptoState {
    pub(crate) fn new() -> Self {
        Self {
            session: RwLock::new(CryptoSession::default()),
            asset_key_cache: Mutex::new(None),
        }
    }

    /// Zeroize and clear the cached asset key.
    pub(crate) fn clear_asset_key_cache(&self) {
        let mut guard = self
            .asset_key_cache
            .lock()
            .unwrap_or_else(|e| e.into_inner());
        if let Some(k) = guard.as_mut() {
            k.zeroize();
        }
        *guard = None;
    }
}

/// Decrypted byte caches for notes and assets, plus the secure blob cache.
pub(crate) struct CacheState {
    pub(crate) decrypted_notes_cache: Mutex<ByteLruCache>,
    pub(crate) decrypted_assets_cache: Mutex<ByteLruCache>,
    pub(crate) secure_blobs: SecureBlobCache,
}

impl CacheState {
    pub(crate) fn new() -> Self {
        Self {
            decrypted_notes_cache: Mutex::new(ByteLruCache::new(NOTE_CACHE_BYTES)),
            decrypted_assets_cache: Mutex::new(ByteLruCache::new(ASSET_CACHE_BYTES)),
            secure_blobs: SecureBlobCache::new(),
        }
    }
}

/// Filesystem paths and handles for external/open-file tracking.
pub(crate) struct FileState {
    pub(crate) pending_open_files: Arc<Mutex<Vec<String>>>,
    pub(crate) pending_deep_links: Arc<Mutex<Vec<String>>>,
    pub(crate) frontend_ready: AtomicBool,
    pub(crate) external_open_files: Arc<Mutex<HashMap<PathBuf, PathBuf>>>,
    /// Behind locks so setup can relocate them into the app sandbox on
    /// Android, where std::env::temp_dir() is not writable (EACCES abort).
    pub(crate) asset_cache_dir: RwLock<PathBuf>,
    pub(crate) external_open_dir: RwLock<PathBuf>,
    pub(crate) portable_storage_dir: Option<PathBuf>,
}

impl FileState {
    pub(crate) fn asset_cache_dir(&self) -> PathBuf {
        self.asset_cache_dir
            .read()
            .map(|dir| dir.clone())
            .unwrap_or_default()
    }

    pub(crate) fn external_open_dir(&self) -> PathBuf {
        self.external_open_dir
            .read()
            .map(|dir| dir.clone())
            .unwrap_or_default()
    }
}

impl FileState {
    pub(crate) fn new(
        asset_cache_dir: PathBuf,
        external_open_dir: PathBuf,
        portable_storage_dir: Option<PathBuf>,
    ) -> Self {
        Self {
            pending_open_files: Arc::new(Mutex::new(Vec::new())),
            pending_deep_links: Arc::new(Mutex::new(Vec::new())),
            frontend_ready: AtomicBool::new(false),
            external_open_files: Arc::new(Mutex::new(HashMap::new())),
            asset_cache_dir: RwLock::new(asset_cache_dir),
            external_open_dir: RwLock::new(external_open_dir),
            portable_storage_dir,
        }
    }
}
