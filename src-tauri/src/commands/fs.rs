use reqwest::Url;
use std::{
    collections::HashMap,
    fs,
    io::Write,
    net::{IpAddr, ToSocketAddrs},
    path::{Path, PathBuf},
    sync::{Mutex, OnceLock},
};

use base64::{engine::general_purpose::STANDARD as BASE64, Engine as _};
use serde_json::Value;
use tauri::{AppHandle, Manager, State};

use crate::shared::{RawJson, *};

const DOWNLOAD_CHUNK_SIZE: usize = 64 * 1024; // 64 KB

/// Import a .bea note natively: walk the JSON on the Rust side and write each
/// base64 asset to disk as it is read. The renderer never sees the payloads,
/// and neither the file nor its assets are ever held whole: one asset is in
/// memory at a time, so a multi-hundred-megabyte note imports in a few MB.
#[tauri::command]
#[specta::specta]
pub(crate) async fn import_bea(app: AppHandle, path: String) -> Result<RawJson, AppError> {
    tokio::task::spawn_blocking(move || {
        let state = app.state::<AppState>();
        let source = PathBuf::from(path);
        assert_path_access(&app, &state, &source, "import source")?;

        // Sanity bound on the file, not on memory: the walk below keeps one
        // asset in memory at a time, so this only stops a file no vault can
        // produce before anything is parsed.
        let size = fs::metadata(&source)?.len();
        if size > MAX_IMPORT_BYTES {
            return Err(AppError::Other(format!(
                "The import file is too large ({size} bytes; the limit is {MAX_IMPORT_BYTES})."
            )));
        }

        // Pass 1: the note's metadata, with `assets` skipped by the parser.
        let data = read_bea_meta(&source)?;
        let note_id = data
            .get("id")
            .and_then(Value::as_str)
            .unwrap_or_default()
            .to_string();

        // Pass 2: walk `data.assets` again and write each asset as it arrives.
        let app_dir = app_storage_dir(&app, &state)?;
        let assets_dir = app_dir.join("assets").join(&note_id);
        let _barrier = write_barrier();
        let key = current_app_key(&state)?;
        write_bea_assets(&source, &assets_dir, key.as_ref())?;

        // Only note metadata crosses the bridge — never the base64 payloads.
        Ok(RawJson(Value::Object(data)))
    })
    .await
    .map_err(|e| AppError::Other(e.to_string()))?
}

/// Sanity bound on the import file. The walk keeps one asset in memory, so this
/// is about a corrupt or hostile file, not about a real export's size.
const MAX_IMPORT_BYTES: u64 = 4 * 1024 * 1024 * 1024;
/// Most assets one import writes; beyond this the walk stops writing.
const MAX_IMPORTED_ASSETS: usize = 2000;
/// One base64 payload, checked before it is decoded. It is the only allocation
/// that still scales with one asset, and it sits well above the 64 MB per file
/// the JS importer used to allow, so a real attachment still imports; it only
/// stops a corrupt or hostile file from asking for unbounded memory.
const MAX_ASSET_BASE64: usize = 128 * 1024 * 1024;

/// `data`, minus its `assets`, which the parser skips instead of building:
/// `IgnoredAny` scans the value in the reader (`serde_json`'s `ignore_value`),
/// so this pass costs one note's metadata, not the file.
fn read_bea_meta(source: &Path) -> Result<serde_json::Map<String, Value>, AppError> {
    #[derive(serde::Deserialize)]
    struct Data {
        #[serde(default)]
        id: Option<Value>,
        #[serde(default)]
        content: Option<Value>,
        /// Skipped, never built: the whole point of this pass.
        #[serde(default, rename = "assets")]
        assets: Option<serde::de::IgnoredAny>,
        #[serde(flatten)]
        rest: serde_json::Map<String, Value>,
    }
    #[derive(serde::Deserialize)]
    struct Root {
        #[serde(default)]
        data: Option<Data>,
    }

    let file = fs::File::open(source)?;
    let root: Root = serde_json::from_reader(std::io::BufReader::new(file))?;
    let data = root
        .data
        .ok_or_else(|| AppError::Other("Invalid file format or empty file.".into()))?;
    let content = data.content.ok_or_else(|| {
        AppError::Other("Missing essential note fields in the imported file.".into())
    })?;
    if !content.is_object() {
        return Err(AppError::Other(
            "Missing essential note fields in the imported file.".into(),
        ));
    }
    if data.assets.is_none() {
        return Err(AppError::Other(
            "Missing essential note fields in the imported file.".into(),
        ));
    }

    // SC-4-01: only nanoid-shaped ids may drive storage paths. Exported .bea
    // files always carry one; reject anything else rather than inventing a new
    // id (which would desync asset refs from the note).
    let id = data.id.as_ref().and_then(Value::as_str).unwrap_or_default();
    if !is_safe_imported_note_id(id) {
        return Err(AppError::Other("Invalid note id in imported file.".into()));
    }

    let mut out = data.rest;
    out.insert("id".into(), Value::String(id.to_string()));
    out.insert("content".into(), content);
    out.insert(
        "assets".into(),
        serde_json::json!({ "notesAssets": {}, "fileAssets": {} }),
    );
    Ok(out)
}

/// Writes `data.assets` as the parser reaches each entry: every payload is
/// decoded, sealed and renamed before the next one is read. Returns how many
/// assets were written.
fn write_bea_assets(
    source: &Path,
    assets_dir: &Path,
    key: Option<&[u8; 32]>,
) -> Result<usize, AppError> {
    use serde::de::DeserializeSeed as _;

    let file = fs::File::open(source)?;
    let mut deserializer = serde_json::Deserializer::from_reader(std::io::BufReader::new(file));
    let mut sink = AssetSink {
        assets_dir: assets_dir.to_path_buf(),
        key: key.copied(),
        dir_ready: false,
        written: 0,
        groups: 0,
    };
    RootSeed { sink: &mut sink }.deserialize(&mut deserializer)?;
    if sink.groups == 0 {
        return Err(AppError::Other(
            "Invalid assets structure in the imported note.".into(),
        ));
    }
    Ok(sink.written)
}

/// Where one import's assets go, and what it has written so far.
struct AssetSink {
    assets_dir: PathBuf,
    /// App key captured once, before the walk: a key migration must not land
    /// between two assets of the same import.
    key: Option<[u8; 32]>,
    dir_ready: bool,
    written: usize,
    groups: usize,
}

impl AssetSink {
    fn write(&mut self, name: &str, base64: &str) -> Result<(), AppError> {
        if self.written >= MAX_IMPORTED_ASSETS || !is_safe_imported_asset_key(name) {
            return Ok(());
        }
        if base64.len() > MAX_ASSET_BASE64 {
            return Err(AppError::Other(format!(
                "Asset {name} is too large ({} base64 bytes; the limit is {MAX_ASSET_BASE64}).",
                base64.len()
            )));
        }
        let safe_name = sanitize_imported_filename(name);
        let target = self.assets_dir.join(&safe_name);
        if !target.starts_with(&self.assets_dir) {
            return Ok(());
        }
        if !self.dir_ready {
            fs::create_dir_all(&self.assets_dir)?;
            self.dir_ready = true;
        }
        // Decode natively (never crosses into the WebView) and write to a temp
        // file, then stream-encrypt into the final asset path.
        let decoded = BASE64
            .decode(base64)
            .map_err(|e| AppError::Other(format!("Invalid asset base64: {e}")))?;
        let temp = self.assets_dir.join(format!(".{safe_name}.import.tmp"));
        fs::write(&temp, &decoded)?;
        drop(decoded);
        match self.key {
            Some(ref k) if !source_is_encrypted(&temp)? => {
                let final_temp = self.assets_dir.join(format!(".{safe_name}.enc.tmp"));
                encrypt_asset_streaming(&temp, &final_temp, k)?;
                let _ = fs::remove_file(&temp);
                fs::rename(&final_temp, &target)?;
            }
            _ => fs::rename(&temp, &target)?,
        }
        self.written += 1;
        Ok(())
    }
}

/// One seed per level of `{ data: { assets: { <group>: { <name>: "<base64>" } } } }`,
/// so each string can be handed to [`AssetSink`] as it is parsed instead of
/// being collected into a map first.
struct RootSeed<'s> {
    sink: &'s mut AssetSink,
}

impl<'de> serde::de::DeserializeSeed<'de> for RootSeed<'_> {
    type Value = ();
    fn deserialize<D: serde::Deserializer<'de>>(self, deserializer: D) -> Result<(), D::Error> {
        deserializer.deserialize_map(self)
    }
}

impl<'de> serde::de::Visitor<'de> for RootSeed<'_> {
    type Value = ();
    fn expecting(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.write_str("a .bea envelope")
    }
    fn visit_map<A: serde::de::MapAccess<'de>>(self, mut map: A) -> Result<(), A::Error> {
        let sink = self.sink;
        while let Some(key) = map.next_key::<String>()? {
            if key == "data" {
                map.next_value_seed(DataSeed { sink: &mut *sink })?;
            } else {
                map.next_value::<serde::de::IgnoredAny>()?;
            }
        }
        Ok(())
    }
}

struct DataSeed<'s> {
    sink: &'s mut AssetSink,
}

impl<'de> serde::de::DeserializeSeed<'de> for DataSeed<'_> {
    type Value = ();
    fn deserialize<D: serde::Deserializer<'de>>(self, deserializer: D) -> Result<(), D::Error> {
        deserializer.deserialize_map(self)
    }
}

impl<'de> serde::de::Visitor<'de> for DataSeed<'_> {
    type Value = ();
    fn expecting(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.write_str("note data")
    }
    fn visit_map<A: serde::de::MapAccess<'de>>(self, mut map: A) -> Result<(), A::Error> {
        let sink = self.sink;
        while let Some(key) = map.next_key::<String>()? {
            if key == "assets" {
                map.next_value_seed(AssetsSeed { sink: &mut *sink })?;
            } else {
                map.next_value::<serde::de::IgnoredAny>()?;
            }
        }
        Ok(())
    }
}

struct AssetsSeed<'s> {
    sink: &'s mut AssetSink,
}

impl<'de> serde::de::DeserializeSeed<'de> for AssetsSeed<'_> {
    type Value = ();
    fn deserialize<D: serde::Deserializer<'de>>(self, deserializer: D) -> Result<(), D::Error> {
        deserializer.deserialize_map(self)
    }
}

impl<'de> serde::de::Visitor<'de> for AssetsSeed<'_> {
    type Value = ();
    fn expecting(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.write_str("an assets object")
    }
    fn visit_map<A: serde::de::MapAccess<'de>>(self, mut map: A) -> Result<(), A::Error> {
        let sink = self.sink;
        while let Some(group) = map.next_key::<String>()? {
            match group.as_str() {
                "notesAssets" | "fileAssets" => {
                    sink.groups += 1;
                    map.next_value_seed(GroupSeed { sink: &mut *sink })?;
                }
                // Any other group is skipped, not collected.
                _ => {
                    map.next_value::<serde::de::IgnoredAny>()?;
                }
            }
        }
        Ok(())
    }
}

struct GroupSeed<'s> {
    sink: &'s mut AssetSink,
}

impl<'de> serde::de::DeserializeSeed<'de> for GroupSeed<'_> {
    type Value = ();
    fn deserialize<D: serde::Deserializer<'de>>(self, deserializer: D) -> Result<(), D::Error> {
        deserializer.deserialize_map(self)
    }
}

impl<'de> serde::de::Visitor<'de> for GroupSeed<'_> {
    type Value = ();
    fn expecting(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.write_str("an asset map")
    }
    fn visit_map<A: serde::de::MapAccess<'de>>(self, mut map: A) -> Result<(), A::Error> {
        while let Some(name) = map.next_key::<String>()? {
            // One payload in memory at a time: it is decoded, written and
            // dropped before the next key is read.
            let value: Value = map.next_value()?;
            if let Some(base64) = value.as_str() {
                self.sink
                    .write(&name, base64)
                    .map_err(serde::de::Error::custom)?;
            }
        }
        Ok(())
    }
}

fn is_safe_imported_note_id(id: &str) -> bool {
    if id.is_empty() || id.len() > 64 {
        return false;
    }
    if matches!(id, "__proto__" | "constructor" | "prototype") {
        return false;
    }
    id.bytes()
        .all(|b| b.is_ascii_alphanumeric() || b == b'_' || b == b'-')
}

fn is_safe_imported_asset_key(key: &str) -> bool {
    let value = key.trim();
    if value.is_empty() || value.len() > 255 {
        return false;
    }
    if value.chars().any(|c| c.is_control()) {
        return false;
    }
    if value.starts_with('/') || value.starts_with('\\') {
        return false;
    }
    let bytes = value.as_bytes();
    if bytes.len() >= 2 && bytes[1] == b':' && bytes[0].is_ascii_alphabetic() {
        return false;
    }
    !value
        .split(['/', '\\'])
        .any(|seg| seg.is_empty() || seg == "." || seg == "..")
}

fn sanitize_imported_filename(name: &str) -> String {
    let cleaned: String = name
        .chars()
        .map(|c| {
            if matches!(c, '/' | '\\' | ':' | '*' | '?' | '"' | '<' | '>' | '|') {
                '-'
            } else {
                c
            }
        })
        .collect();
    let cleaned = cleaned.trim();
    if cleaned.is_empty() {
        "Untitled".to_string()
    } else {
        cleaned.to_string()
    }
}

#[tauri::command]
#[specta::specta]
pub(crate) async fn fs_copy(app: AppHandle, path: String, dest: String) -> Result<(), AppError> {
    // Recursive copy plus per-file AES is I/O heavy: run off main thread.
    let app = app.clone();
    tokio::task::spawn_blocking(move || {
        let state = app.state::<AppState>();
        // Hold the migration read barrier across the key fetch and the sealed
        // write so a concurrent key migration cannot swap the key in between.
        let _barrier = write_barrier();
        let src_path = PathBuf::from(path);
        let dest_path = PathBuf::from(dest);
        assert_path_access(&app, &state, &src_path, "copy source")?;
        assert_path_access(&app, &state, &dest_path, "copy destination")?;

        if src_path.is_dir() {
            copy_dir_recursive(&app, &state, &src_path, &dest_path)?;
            return Ok(());
        }

        let mut final_dest = dest_path.clone();
        if final_dest.exists() && final_dest.is_dir() {
            final_dest = final_dest.join(src_path.file_name().unwrap_or_default());
        }
        if let Some(parent) = final_dest.parent() {
            fs::create_dir_all(parent)?;
        }
        // Asset destinations are encrypted with the items key. For a plaintext
        // file source, stream the encryption (constant memory) instead of
        // reading the whole file into RAM; already-encrypted bodies are copied
        // verbatim, matching `encrypt_asset` idempotency.
        if is_local_asset_path(&app, &final_dest) && !source_is_encrypted(&src_path)? {
            let key = current_app_key(&state)?.ok_or(AppError::EncryptionLocked)?;
            let temp = final_dest.with_file_name(format!(
                ".{}.tmp",
                final_dest
                    .file_name()
                    .and_then(|n| n.to_str())
                    .unwrap_or("asset")
            ));
            encrypt_asset_streaming(&src_path, &temp, &key)?;
            fs::rename(&temp, &final_dest)?;
        } else {
            fs::copy(&src_path, &final_dest)?;
        }
        Ok(())
    })
    .await
    .map_err(|e| AppError::Other(e.to_string()))?
}

fn copy_dir_recursive(
    app: &AppHandle,
    state: &State<'_, AppState>,
    src: &Path,
    dest: &Path,
) -> Result<(), AppError> {
    fs::create_dir_all(dest)?;
    for entry in fs::read_dir(src)? {
        let entry = entry?;
        let src_path = entry.path();
        let dest_path = dest.join(entry.file_name());
        if src_path.is_dir() {
            copy_dir_recursive(app, state, &src_path, &dest_path)?;
        } else {
            let raw = fs::read(&src_path)?;
            let payload = encrypt_asset(app, state, &dest_path, &raw)?;
            fs::write(dest_path, payload)?;
        }
    }
    Ok(())
}

/// True when the file already carries an encrypted-asset magic header, so a
/// copy must not encrypt it a second time.
fn source_is_encrypted(path: &Path) -> Result<bool, AppError> {
    use std::io::Read;
    let size = fs::metadata(path)?.len();
    let mut magic = [0u8; 4];
    let mut file = fs::File::open(path)?;
    if file.read_exact(&mut magic).is_err() {
        return Ok(false);
    }
    Ok(is_encrypted_asset_header(&magic, size))
}

#[tauri::command]
#[specta::specta]
pub(crate) fn fs_output_json(
    app: AppHandle,
    state: State<AppState>,
    path: String,
    data: RawJson,
) -> Result<(), AppError> {
    let path = PathBuf::from(path);
    assert_path_access(&app, &state, &path, "write json")?;
    if let Some(parent) = path.parent() {
        fs::create_dir_all(parent)?;
    }
    let serialized = serde_json::to_vec_pretty(&*data)?;
    fs::write(path, serialized)?;
    Ok(())
}

#[tauri::command]
#[specta::specta]
pub(crate) fn fs_read_json(
    app: AppHandle,
    state: State<AppState>,
    path: String,
) -> Result<RawJson, AppError> {
    let path = PathBuf::from(path);
    assert_path_access(&app, &state, &path, "read json")?;
    let raw = fs::read_to_string(path)?;
    Ok(serde_json::from_str::<Value>(&raw)?.into())
}

#[tauri::command]
#[specta::specta]
pub(crate) fn fs_ensure_dir(
    app: AppHandle,
    state: State<AppState>,
    path: String,
) -> Result<(), AppError> {
    let path = PathBuf::from(path);
    assert_path_access(&app, &state, &path, "ensure directory")?;
    fs::create_dir_all(path)?;
    Ok(())
}

#[tauri::command]
#[specta::specta]
pub(crate) fn fs_path_exists(
    app: AppHandle,
    state: State<AppState>,
    path: String,
) -> Result<bool, AppError> {
    let path = PathBuf::from(path);
    assert_path_access(&app, &state, &path, "check path exists")?;
    Ok(path.exists())
}

#[tauri::command]
#[specta::specta]
pub(crate) fn fs_remove(
    app: AppHandle,
    state: State<AppState>,
    path: String,
) -> Result<(), AppError> {
    let path = PathBuf::from(path);
    assert_path_access(&app, &state, &path, "remove path")?;
    if path.is_dir() {
        fs::remove_dir_all(path)?;
    } else {
        fs::remove_file(path)?;
    }
    Ok(())
}

#[tauri::command]
#[specta::specta]
pub(crate) async fn fs_write_file(
    app: AppHandle,
    path: String,
    data: String,
    mode: Option<u32>,
) -> Result<(), AppError> {
    let app = app.clone();
    tokio::task::spawn_blocking(move || {
        let _t = crate::shared::speed_log::scope("fs.fs_write_file");
        let state = app.state::<AppState>();
        let data = BASE64.decode(data)?;
        let path = PathBuf::from(path);
        assert_path_access(&app, &state, &path, "write file")?;
        if let Some(parent) = path.parent() {
            fs::create_dir_all(parent)?;
        }
        // Hold the migration read barrier across the key fetch and the sealed
        // write so a concurrent key migration cannot swap the key in between.
        let _barrier = write_barrier();
        let payload = encrypt_asset(&app, &state, &path, &data)?;
        // Write to a hidden sibling then rename, so a crash or short write can
        // never leave a truncated asset at the live path.
        let tmp = path.with_file_name(format!(
            ".{}.tmp-{}",
            path.file_name().and_then(|n| n.to_str()).unwrap_or("file"),
            std::process::id()
        ));
        let result: Result<(), AppError> = (|| {
            let mut file = fs::File::create(&tmp)?;
            file.write_all(&payload)?;
            file.sync_all()?;
            drop(file);
            #[cfg(unix)]
            if let Some(mode) = mode {
                use std::os::unix::fs::PermissionsExt;
                fs::set_permissions(&tmp, fs::Permissions::from_mode(mode))?;
            }
            fs::rename(&tmp, &path)?;
            Ok(())
        })();
        if result.is_err() {
            let _ = fs::remove_file(&tmp);
        }
        result
    })
    .await
    .map_err(|e| AppError::Other(e.to_string()))?
}

// Appends raw (plaintext) bytes. Used to stage large browser File/Blob inputs in
// bounded chunks so a whole multi-hundred-MB asset never buffers in the WebView.
// Unlike fs_write_file this never encrypts; callers stage plaintext and then
// stream-encrypt via fs_copy into the assets directory.
#[tauri::command]
#[specta::specta]
pub(crate) async fn fs_append_file(
    app: AppHandle,
    path: String,
    data: String,
) -> Result<(), AppError> {
    let app = app.clone();
    tokio::task::spawn_blocking(move || {
        let state = app.state::<AppState>();
        let data = BASE64.decode(data)?;
        let path = PathBuf::from(path);
        assert_path_access(&app, &state, &path, "append file")?;
        if let Some(parent) = path.parent() {
            fs::create_dir_all(parent)?;
        }
        // This call stages plaintext; the follow-up `fs_copy` seals it. Take the
        // read barrier anyway so staged bytes cannot land between the migration
        // swap and the sealing copy that reads the key.
        let _barrier = write_barrier();
        let mut file = fs::OpenOptions::new()
            .create(true)
            .append(true)
            .open(&path)?;
        file.write_all(&data)?;
        file.flush()?;
        Ok(())
    })
    .await
    .map_err(|e| AppError::Other(e.to_string()))?
}

#[tauri::command]
#[specta::specta]
pub(crate) fn fs_mkdir(
    app: AppHandle,
    state: State<AppState>,
    path: String,
    mode: Option<u32>,
) -> Result<(), AppError> {
    let path = PathBuf::from(path);
    assert_path_access(&app, &state, &path, "mkdir")?;
    fs::create_dir_all(&path)?;
    #[cfg(unix)]
    if let Some(mode) = mode {
        use std::os::unix::fs::PermissionsExt;
        fs::set_permissions(path, fs::Permissions::from_mode(mode))?;
    }
    Ok(())
}

#[tauri::command]
#[specta::specta]
pub(crate) fn fs_read_file(
    app: AppHandle,
    state: State<AppState>,
    path: String,
) -> Result<String, AppError> {
    let path = PathBuf::from(path);
    assert_path_access(&app, &state, &path, "read file")?;
    Ok(fs::read_to_string(path)?)
}

#[tauri::command]
#[specta::specta]
pub(crate) async fn fs_read_file_binary(app: AppHandle, path: String) -> Result<String, AppError> {
    let app = app.clone();
    tokio::task::spawn_blocking(move || {
        let state = app.state::<AppState>();
        let path = PathBuf::from(path);
        assert_path_access(&app, &state, &path, "read file binary")?;
        Ok(BASE64.encode(fs::read(path)?))
    })
    .await
    .map_err(|e| AppError::Other(e.to_string()))?
}

#[tauri::command]
#[specta::specta]
pub(crate) fn fs_readdir(
    app: AppHandle,
    state: State<AppState>,
    path: String,
) -> Result<Vec<String>, AppError> {
    let path = PathBuf::from(path);
    assert_path_access(&app, &state, &path, "read directory")?;
    let mut entries = fs::read_dir(path)?
        .flatten()
        .map(|entry| entry.file_name().to_string_lossy().to_string())
        .collect::<Vec<_>>();
    entries.sort();
    Ok(entries)
}

#[tauri::command]
#[specta::specta]
pub(crate) fn fs_stat(
    app: AppHandle,
    state: State<AppState>,
    path: String,
) -> Result<FileStat, AppError> {
    let path = PathBuf::from(path);
    assert_path_access(&app, &state, &path, "stat")?;
    Ok(to_file_stat(fs::metadata(path)?))
}

static FILE_ICON_CACHE: OnceLock<Mutex<HashMap<String, String>>> = OnceLock::new();

// Linux resolves icons via GTK and must run on the main thread.
#[cfg(target_os = "linux")]
fn fetch_file_icon(app: &AppHandle, path: &Path, size: u16) -> Option<file_icon_provider::Icon> {
    let (tx, rx) = std::sync::mpsc::channel();
    let path = path.to_path_buf();
    if app
        .run_on_main_thread(move || {
            let _ = tx.send(file_icon_provider::get_file_icon(path, size).ok());
        })
        .is_err()
    {
        return None;
    }
    rx.recv().ok().flatten()
}

#[cfg(any(target_os = "macos", target_os = "windows"))]
fn fetch_file_icon(_app: &AppHandle, path: &Path, size: u16) -> Option<file_icon_provider::Icon> {
    file_icon_provider::get_file_icon(path, size).ok()
}

/// System icon for a file, as base64 PNG. Cached by extension; the frontend
/// falls back to a generic icon when this errors (mobile, missing file).
#[tauri::command]
#[specta::specta]
pub(crate) fn fs_file_icon(
    app: AppHandle,
    state: State<AppState>,
    path: String,
    size: Option<u16>,
) -> Result<String, AppError> {
    let actual_path = resolve_asset_path_from_uri(&app, &path)?;
    assert_path_access(&app, &state, &actual_path, "read file icon")?;
    if !actual_path.is_file() {
        return Err(AppError::Other("File not found".into()));
    }
    let size = size.unwrap_or(96).clamp(16, 256);
    let ext = actual_path
        .extension()
        .and_then(|value| value.to_str())
        .unwrap_or_default()
        .to_lowercase();
    // Windows embeds a per-file icon in .exe: key those by path, the rest by extension.
    let key = if ext == "exe" {
        format!("exe:{}", actual_path.display())
    } else {
        format!("{ext}:{size}")
    };
    if let Some(hit) = FILE_ICON_CACHE
        .get_or_init(|| Mutex::new(HashMap::new()))
        .lock()
        .ok()
        .and_then(|cache| cache.get(&key).cloned())
    {
        return Ok(hit);
    }
    #[cfg(any(target_os = "macos", target_os = "windows", target_os = "linux"))]
    {
        let icon = fetch_file_icon(&app, &actual_path, size)
            .ok_or_else(|| AppError::Other("No system icon available".into()))?;
        let image = image::RgbaImage::from_raw(icon.width, icon.height, icon.pixels)
            .ok_or_else(|| AppError::Other("Invalid icon pixels".into()))?;
        let mut png = Vec::new();
        image::DynamicImage::ImageRgba8(image)
            .write_to(&mut std::io::Cursor::new(&mut png), image::ImageFormat::Png)
            .map_err(|e| AppError::Other(e.to_string()))?;
        let encoded = BASE64.encode(png);
        if let Ok(mut cache) = FILE_ICON_CACHE
            .get_or_init(|| Mutex::new(HashMap::new()))
            .lock()
        {
            cache.insert(key, encoded.clone());
        }
        Ok(encoded)
    }
    #[cfg(not(any(target_os = "macos", target_os = "windows", target_os = "linux")))]
    {
        Err(AppError::Other(
            "File icons are not supported on this platform".into(),
        ))
    }
}

#[tauri::command]
#[specta::specta]
pub(crate) fn fs_unlink(
    app: AppHandle,
    state: State<AppState>,
    path: String,
) -> Result<(), AppError> {
    let path = PathBuf::from(path);
    assert_path_access(&app, &state, &path, "unlink")?;
    fs::remove_file(path)?;
    Ok(())
}

#[tauri::command]
#[specta::specta]
pub(crate) async fn fs_read_data(
    app: AppHandle,
    path: String,
    skip_decryption: Option<bool>,
) -> Result<String, AppError> {
    let app = app.clone();
    tokio::task::spawn_blocking(move || {
        let state = app.state::<AppState>();
        let actual_path = resolve_asset_path_from_uri(&app, &path)?;
        assert_path_access(&app, &state, &actual_path, "read data")?;
        let raw = fs::read(&actual_path)?;
        let plain = if skip_decryption.unwrap_or(false) {
            raw
        } else {
            decrypt_asset(&app, &state, &actual_path, &raw)?
        };
        Ok(BASE64.encode(plain))
    })
    .await
    .map_err(|e| AppError::Other(e.to_string()))?
}

#[tauri::command]
#[specta::specta]
pub(crate) fn fs_is_file(
    app: AppHandle,
    state: State<AppState>,
    path: String,
) -> Result<bool, AppError> {
    let path = PathBuf::from(path);
    assert_path_access(&app, &state, &path, "is file")?;
    Ok(path.is_file())
}

#[tauri::command]
#[specta::specta]
pub(crate) fn fs_access(
    app: AppHandle,
    state: State<AppState>,
    path: String,
) -> Result<bool, AppError> {
    let path = PathBuf::from(path);
    assert_path_access(&app, &state, &path, "access check")?;
    Ok(path.exists())
}

#[tauri::command]
#[specta::specta]
pub(crate) async fn fs_download_url(
    app: AppHandle,
    state: State<'_, AppState>,
    url: String,
    dest: String,
) -> Result<u64, AppError> {
    let dest_path = PathBuf::from(&dest);
    assert_path_access(&app, &state, &dest_path, "download destination")?;

    let parsed = Url::parse(&url).map_err(|e| AppError::Other(format!("Invalid URL: {e}")))?;
    if parsed.scheme() != "https" {
        return Err(AppError::Other("Only https:// URLs are allowed".into()));
    }
    let host = parsed
        .host_str()
        .ok_or_else(|| AppError::Other("URL missing host".into()))?;
    let port = parsed.port_or_known_default().unwrap_or(443);
    if host.eq_ignore_ascii_case("localhost")
        || host.eq_ignore_ascii_case("metadata.google.internal")
        || host.eq_ignore_ascii_case("kubernetes.default.svc")
    {
        return Err(AppError::Other("Blocked host".into()));
    }

    let mut builder = reqwest::Client::builder()
        .use_rustls_tls()
        .redirect(reqwest::redirect::Policy::none())
        .timeout(std::time::Duration::from_secs(30));

    if let Ok(literal) = host.parse::<IpAddr>() {
        if is_private_ip(&literal) {
            return Err(AppError::Other("Blocked private IP".into()));
        }
    } else {
        // SC-2-09: checking only literal IPs misses DNS rebinding to
        // private/link-local targets. Resolve here, validate every answer,
        // and pin the addresses so reqwest cannot re-resolve to a private IP.
        let host_owned = host.to_string();
        let resolved = tokio::task::spawn_blocking(move || {
            (host_owned, port)
                .to_socket_addrs()
                .map(|addrs| addrs.collect::<Vec<_>>())
        })
        .await
        .map_err(|e| AppError::Other(e.to_string()))?
        .map_err(|e| AppError::Other(format!("DNS resolution failed: {e}")))?;
        if resolved.is_empty() {
            return Err(AppError::Other(
                "DNS resolution returned no addresses".into(),
            ));
        }
        for addr in &resolved {
            if is_private_ip(&addr.ip()) {
                return Err(AppError::Other("Blocked private IP".into()));
            }
        }
        for addr in resolved {
            builder = builder.resolve(host, addr);
        }
    }

    if parsed.username() != "" || parsed.password().is_some() {
        return Err(AppError::Other("URL must not contain credentials".into()));
    }

    if let Some(parent) = dest_path.parent() {
        fs::create_dir_all(parent)?;
    }

    let client = builder
        .build()
        .map_err(|e| AppError::Other(format!("Failed to create HTTP client: {e}")))?;

    let resp = client
        .get(&url)
        .send()
        .await
        .map_err(|e| AppError::Other(format!("Download request failed: {e}")))?;

    if !resp.status().is_success() {
        // SC-2-09: the status code is a blind oracle against internal https
        // endpoints; log it Rust-side and return a generic error to the
        // renderer.
        crate::rs_log!("[fs] download_url status {} for {}", resp.status(), host);
        return Err(AppError::Other(
            "Download failed: the request was refused by the remote host".into(),
        ));
    }

    const MAX_DOWNLOAD_BYTES: u64 = 50 * 1024 * 1024;
    let mut file = fs::File::create(&dest_path)?;
    let mut total: u64 = 0;
    let mut stream = resp.bytes_stream();

    use futures_util::StreamExt;
    while let Some(chunk_result) = stream.next().await {
        let chunk =
            chunk_result.map_err(|e| AppError::Other(format!("Download stream error: {e}")))?;
        total += chunk.len() as u64;
        if total > MAX_DOWNLOAD_BYTES {
            drop(file);
            let _ = fs::remove_file(&dest_path);
            return Err(AppError::Other("Download exceeds size limit".into()));
        }
        file.write_all(&chunk)?;
    }

    file.flush()?;
    Ok(total)
}

fn is_private_ip(ip: &IpAddr) -> bool {
    match ip {
        IpAddr::V4(v4) => {
            v4.is_private()
                || v4.is_loopback()
                || v4.is_link_local()
                || v4.is_multicast()
                || v4.is_broadcast()
                || v4.is_unspecified()
                || v4.octets()[0] == 0
        }
        IpAddr::V6(v6) => {
            v6.is_loopback()
                || v6.is_unspecified()
                || v6.is_multicast()
                // fc00::/7 unique-local: std has no stable is_unique_local,
                // so match the prefix directly. fe80::/10 link-local completes
                // the arm to the V4 list's coverage (round-1 fix).
                || (v6.octets()[0] & 0xfe) == 0xfc
                // fe80::/10 link-local: std's helper is 1.84-only and the
                // crate's MSRV is 1.79, so match the first 10 bits directly.
                || (v6.segments()[0] & 0xffc0) == 0xfe80
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    /// SC-2-09: private/loopback/link-local/unique-local addresses must be
    /// rejected whether they arrive as literals or as resolved hostnames.
    #[test]
    fn blocks_private_and_local_addresses_in_both_families() {
        for literal in [
            "10.0.0.1",
            "192.168.1.4",
            "172.16.0.9",
            "127.0.0.1",
            "169.254.169.254",
            "0.0.0.0",
            "255.255.255.255",
            "224.0.0.1",
        ] {
            assert!(
                is_private_ip(&literal.parse().unwrap()),
                "v4 {literal} must be blocked"
            );
        }
        for literal in [
            "::1",
            "::",
            "fc00::1",
            "fd12:3456:789a::1",
            "fe80::1",
            "ff02::1",
        ] {
            assert!(
                is_private_ip(&literal.parse().unwrap()),
                "v6 {literal} must be blocked"
            );
        }
        // Public addresses must stay reachable.
        for literal in ["8.8.8.8", "1.1.1.1", "2606:4700:4700::1111"] {
            assert!(
                !is_private_ip(&literal.parse().unwrap()),
                "public {literal} must not be blocked"
            );
        }
    }

    /// A .bea with two asset groups, one unsafe key and one non-string value:
    /// "eA==" is "x".
    const BEA_BODY: &str = r#"{
      "version": 1,
      "data": {
        "id": "n1",
        "title": "Imported",
        "content": { "type": "doc", "content": [] },
        "isLocked": false,
        "assets": {
          "notesAssets": { "a.png": "eA==", "../evil.png": "eA==", "b.png": 5 },
          "fileAssets": {}
        },
        "labels": ["one"]
      }
    }"#;

    fn write_bea(name: &str, body: &str) -> std::path::PathBuf {
        let dir = std::env::temp_dir().join(format!("bea-{name}-{}", std::process::id()));
        let _ = fs::remove_dir_all(&dir);
        fs::create_dir_all(&dir).unwrap();
        let path = dir.join("note.bea");
        fs::write(&path, body).unwrap();
        path
    }

    fn clean_up(source: &Path) {
        if let Some(dir) = source.parent() {
            let _ = fs::remove_dir_all(dir);
        }
    }

    #[test]
    fn bea_metadata_is_read_without_its_assets() {
        let source = write_bea("meta", BEA_BODY);
        let data = read_bea_meta(&source).expect("metadata");

        assert_eq!(data.get("id").and_then(Value::as_str), Some("n1"));
        assert_eq!(data.get("title").and_then(Value::as_str), Some("Imported"));
        assert!(data.get("content").map(Value::is_object).unwrap_or(false));
        assert_eq!(data.get("labels"), Some(&serde_json::json!(["one"])));
        // The bridge only ever sees emptied groups, never the payloads.
        assert_eq!(
            data.get("assets"),
            Some(&serde_json::json!({ "notesAssets": {}, "fileAssets": {} }))
        );
        clean_up(&source);
    }

    /// The point of the walk: a heavy assets block must not reach the returned
    /// metadata, because it is skipped by the parser instead of collected.
    #[test]
    fn bea_metadata_pass_skips_a_heavy_assets_block() {
        let big = "QUJD".repeat(512 * 1024); // ~2 MB of base64
        let body = format!(
            r#"{{ "data": {{ "id": "n1", "content": {{ "type": "doc" }},
                 "assets": {{ "notesAssets": {{ "big.bin": "{big}" }}, "fileAssets": {{}} }} }} }}"#
        );
        let source = write_bea("heavy", &body);
        let data = read_bea_meta(&source).expect("metadata");

        assert_eq!(data.get("id").and_then(Value::as_str), Some("n1"));
        let carried = serde_json::to_string(&data).unwrap().len();
        assert!(
            carried < 4096,
            "the metadata pass must not carry the assets ({carried} bytes)"
        );
        clean_up(&source);
    }

    #[test]
    fn bea_assets_are_written_one_at_a_time() {
        let source = write_bea("assets", BEA_BODY);
        let dir = source.parent().unwrap().join("assets").join("n1");

        let written = write_bea_assets(&source, &dir, None).expect("assets");

        // Only the safe, string-valued key is written: "../evil.png" fails the
        // key check and `b.png` is not a string.
        assert_eq!(written, 1);
        assert_eq!(fs::read(dir.join("a.png")).unwrap(), b"x");
        assert!(!dir.join("evil.png").exists());
        clean_up(&source);
    }

    #[test]
    fn bea_assets_are_sealed_when_a_key_is_present() {
        let source = write_bea("sealed", BEA_BODY);
        let dir = source.parent().unwrap().join("assets").join("n1");
        let key = [7u8; 32];

        assert_eq!(
            write_bea_assets(&source, &dir, Some(&key)).expect("assets"),
            1
        );

        let written = fs::read(dir.join("a.png")).unwrap();
        assert_ne!(written, b"x", "a sealed asset must not be the plaintext");
        assert!(source_is_encrypted(&dir.join("a.png")).expect("header"));
        clean_up(&source);
    }

    #[test]
    fn bea_rejects_an_assets_object_without_a_group() {
        let source = write_bea(
            "nogroup",
            r#"{ "data": { "id": "n1", "content": { "type": "doc" }, "assets": { "other": {} } } }"#,
        );
        let dir = source.parent().unwrap().join("assets").join("n1");

        let err = write_bea_assets(&source, &dir, None).expect_err("no group");

        assert!(format!("{err}").contains("assets structure"));
        // Nothing was created for a file this one rejects.
        assert!(!dir.exists());
        clean_up(&source);
    }

    #[test]
    fn bea_rejects_an_unsafe_note_id() {
        let source = write_bea(
            "badid",
            r#"{ "data": { "id": "../etc", "content": { "type": "doc" }, "assets": { "notesAssets": {} } } }"#,
        );

        assert!(read_bea_meta(&source).is_err());

        clean_up(&source);
    }
}
