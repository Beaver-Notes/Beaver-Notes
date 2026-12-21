use std::{
    borrow::Cow,
    fs,
    io::{BufReader, Read, Seek, SeekFrom},
    path::{Path, PathBuf},
};

use http::StatusCode;

#[cfg(desktop)]
use serde_json::json;
use tauri::{App, AppHandle, Emitter, Listener, Manager, Wry};

#[cfg(desktop)]
use tauri::WindowEvent;

use crate::{commands, shared::*};

#[cfg(desktop)]
use crate::menu;

#[cfg(desktop)]
const LEGACY_DATA_FILES: &[&str] = &["config.json", "data.json"];

/// Progress payload for the `migration-progress` Tauri event; `done`/`total`
/// count files (store JSON + assets), the renderer maps phases onto its bar.
#[derive(Clone, serde::Serialize)]
pub(crate) struct MigrationProgress {
    pub(crate) phase: String,
    pub(crate) done: u64,
    pub(crate) total: u64,
}

fn emit_migration_progress(app: &AppHandle, phase: &str, done: u64, total: u64) {
    let _ = app.emit(
        "migration-progress",
        MigrationProgress {
            phase: phase.to_string(),
            done,
            total,
        },
    );
}

fn count_files(dir: &std::path::Path) -> u64 {
    let mut n = 0u64;
    if let Ok(rd) = fs::read_dir(dir) {
        for entry in rd.flatten() {
            let p = entry.path();
            if p.is_dir() {
                n += count_files(&p);
            } else {
                n += 1;
            }
        }
    }
    n
}

/// iOS hands Files-app documents over as security-scoped `file://` URLs: the
/// grant only exists while `startAccessingSecurityScopedResource` is held, and
/// the import dialog reads the file later through `fs_read_json`/`fs_read_file`
/// once the event is long gone. So claim the scope here, copy the bytes into
/// the app container while it is held, and hand the frontend the container
/// path. Same staging step as the Share Extension's `copyIntoContainer`.
#[cfg(target_os = "ios")]
fn stage_security_scoped_file(app: &AppHandle, state: &AppState, path: &str) -> Option<String> {
    use objc2_foundation::{NSString, NSURL};

    let url = NSURL::fileURLWithPath(&NSString::from_str(path));
    if !unsafe { url.startAccessingSecurityScopedResource() } {
        crate::rs_log!("[file-open] no security scope for {path}");
        return None;
    }
    let staged = copy_into_open_dir(app, state, path);
    unsafe { url.stopAccessingSecurityScopedResource() };
    staged
}

#[cfg(target_os = "ios")]
fn copy_into_open_dir(app: &AppHandle, state: &AppState, path: &str) -> Option<String> {
    let dir = state.files.external_open_dir();
    let name = Path::new(path).file_name()?.to_string_lossy().to_string();
    let dest = dir.join(format!("{}-{}", now_millis(), name));
    if let Err(e) = assert_path_access(app, state, &dest, "stage file open") {
        crate::rs_log!("[file-open] {e}");
        return None;
    }
    if let Err(e) = fs::create_dir_all(&dir) {
        crate::rs_log!("[file-open] {}: {e}", dir.display());
        return None;
    }
    let raw = match fs::read(path) {
        Ok(raw) => raw,
        Err(e) => {
            crate::rs_log!("[file-open] read {path}: {e}");
            return None;
        }
    };
    // Owner-only bytes: this is plaintext note content staged in the container.
    if let Err(e) = write_private_bytes(&dest, &raw) {
        crate::rs_log!("[file-open] {}: {e}", dest.display());
        return None;
    }
    Some(dest.to_string_lossy().to_string())
}

#[cfg(not(target_os = "ios"))]
fn stage_security_scoped_file(_app: &AppHandle, _state: &AppState, _path: &str) -> Option<String> {
    None
}

pub(crate) fn queue_or_emit_file_open(app: &AppHandle, state: &AppState, path: String) {
    // Outside iOS this is None, so the original path flows through untouched.
    let path = stage_security_scoped_file(app, state, &path).unwrap_or(path);
    grant_trusted_path(state, Path::new(&path));
    // Cold launch: the webview exists but no JS listener is mounted yet, so
    // emit_to succeeds and the event is dropped. Queue until app_ready flushes
    // it, the same way deep links are handled.
    if !state
        .files
        .frontend_ready
        .load(std::sync::atomic::Ordering::SeqCst)
    {
        if let Ok(mut pending) = state.files.pending_open_files.lock() {
            pending.push(path);
        }
        return;
    }
    if app
        .emit_to(MAIN_WINDOW_LABEL, "file-opened", path.clone())
        .is_err()
    {
        if let Ok(mut pending) = state.files.pending_open_files.lock() {
            pending.push(path);
        }
    }
}

/// One dispatcher for files-app/custom-scheme openings, shared by the
/// RunEvent::Opened handler in lib.rs and the iOS document-open delegate
/// below (same whitelist as argv + desktop single-instance paths).
#[cfg(any(target_os = "macos", target_os = "ios"))]
pub(crate) fn route_opened_url(app: &AppHandle, state: &AppState, url_str: &str) {
    if url_str.starts_with("beaver-notes://") {
        crate::emit_deep_link(app, url_str);
        return;
    }
    let path = tauri::Url::parse(url_str)
        .ok()
        .and_then(|url| url.to_file_path().ok());
    if let Some(path) = path {
        let path = path.to_string_lossy().to_string();
        let lower = path.to_lowercase();
        if [".bea", ".md", ".mdx", ".markdown", ".txt", ".html"]
            .iter()
            .any(|ext| lower.ends_with(ext))
        {
            queue_or_emit_file_open(app, state, path);
        }
    }
}

/// The tao iOS backend never implements `application:open:options:` (the
/// CFBundleDocumentTypes/Files-app callback — it only handles custom-scheme
/// and universal-link URLs), so tapping a .bea in Files is silently dropped.
static OPENED_APP: std::sync::OnceLock<AppHandle> = std::sync::OnceLock::new();

/// Register the missing delegate method on tao's already-created "AppDelegate"
/// class (tao's create_delegate_class runs during builder.build(), before
/// UIApplicationMain), so cold and warm Files-app document opens reach the
/// same route_opened_url dispatch as RunEvent::Opened. class_addMethod keeps
/// the no-op if a future tao ships its own implementation.
#[cfg(target_os = "ios")]
pub(crate) fn install_document_open_delegate(app: &AppHandle) {
    use objc2::ffi::class_addMethod;
    use objc2::runtime::{AnyClass, Bool, Imp};
    use objc2::{class, sel};
    use std::mem::transmute;

    if OPENED_APP.set(app.clone()).is_err() {
        return;
    }
    type OpenImp = unsafe extern "C-unwind" fn(
        *const objc2::runtime::AnyObject,
        objc2::runtime::Sel,
        *mut objc2::runtime::AnyObject,
        *mut objc2::runtime::AnyObject,
        *mut objc2::runtime::AnyObject,
    ) -> Bool;
    unsafe {
        let cls = class!(AppDelegate) as *const AnyClass as *mut AnyClass;
        let imp: Imp = transmute(document_open_imp as OpenImp);
        class_addMethod(
            cls,
            sel!(application:open:options:),
            imp,
            c"B@:@@@".as_ptr(),
        );
    }
}

#[cfg(target_os = "ios")]
unsafe extern "C-unwind" fn document_open_imp(
    _this: *const objc2::runtime::AnyObject,
    _sel: objc2::runtime::Sel,
    _application: *mut objc2::runtime::AnyObject,
    urls: *mut objc2::runtime::AnyObject,
    _options: *mut objc2::runtime::AnyObject,
) -> objc2::runtime::Bool {
    use objc2::msg_send;
    use objc2::rc::Retained;
    use objc2::runtime::{AnyObject, Bool};
    use objc2_foundation::NSString;

    let Some(app) = OPENED_APP.get() else {
        return Bool::NO;
    };
    if urls.is_null() {
        return Bool::YES;
    }
    let urls = &*urls;
    let count: usize = unsafe { msg_send![urls, count] };
    for i in 0..count {
        let url: Retained<AnyObject> = unsafe { msg_send![urls, objectAtIndexedSubscript: i] };
        let s: Option<Retained<NSString>> = unsafe { msg_send![&url, absoluteString] };
        let Some(s) = s else { continue };
        let state = app.state::<AppState>();
        route_opened_url(app, state.inner(), &s.to_string());
    }
    Bool::YES
}

/// Core Spotlight selections are delivered to
/// application:continueUserActivity:restorationHandler: with the item's
/// identifier in userInfo[kCSSearchableItemActivityIdentifier]. tao's delegate
/// only handles NSUserActivityTypeBrowsingWeb, so replace that one method to
/// route "notes" items to the same deep-link path as custom-scheme URLs.
#[cfg(target_os = "macos")]
static SPOTLIGHT_APP: std::sync::OnceLock<AppHandle> = std::sync::OnceLock::new();
/// Original tao implementation, called for non-Spotlight activities (Handoff).
#[cfg(target_os = "macos")]
static ORIGINAL_CONTINUE_IMP: std::sync::OnceLock<objc2::runtime::Imp> = std::sync::OnceLock::new();

#[cfg(target_os = "macos")]
pub(crate) fn install_spotlight_open_delegate(app: &AppHandle) {
    use objc2::ffi::class_replaceMethod;
    use objc2::runtime::{AnyClass, Imp};
    use objc2::{class, sel};
    use std::mem::transmute;

    if SPOTLIGHT_APP.set(app.clone()).is_err() {
        return;
    }
    type ContinueImp = unsafe extern "C-unwind" fn(
        *const objc2::runtime::AnyObject,
        objc2::runtime::Sel,
        *mut objc2::runtime::AnyObject,
        *mut objc2::runtime::AnyObject,
        *mut objc2::runtime::AnyObject,
    ) -> objc2::runtime::Bool;
    unsafe {
        let cls = class!(TaoAppDelegateParent) as *const AnyClass as *mut AnyClass;
        let imp: Imp = transmute(spotlight_continue_activity_imp as ContinueImp);
        if let Some(original) = class_replaceMethod(
            cls,
            sel!(application:continueUserActivity:restorationHandler:),
            imp,
            c"B@:@@@".as_ptr(),
        ) {
            let _ = ORIGINAL_CONTINUE_IMP.set(original);
        }
    }
}

#[cfg(target_os = "macos")]
unsafe extern "C-unwind" fn spotlight_continue_activity_imp(
    _this: *const objc2::runtime::AnyObject,
    _sel: objc2::runtime::Sel,
    _application: *mut objc2::runtime::AnyObject,
    activity: *mut objc2::runtime::AnyObject,
    _restoration_handler: *mut objc2::runtime::AnyObject,
) -> objc2::runtime::Bool {
    use objc2::msg_send;
    use objc2::rc::Retained;
    use objc2::runtime::{AnyObject, Bool};
    use objc2_foundation::NSString;

    let Some(app) = SPOTLIGHT_APP.get() else {
        return Bool::NO;
    };
    if activity.is_null() {
        return Bool::NO;
    }
    let activity_type: Option<Retained<NSString>> = msg_send![activity, activityType];
    let is_spotlight = activity_type
        .as_ref()
        .map(|s| s.to_string() == "com.apple.corespotlightitem")
        .unwrap_or(false);
    if !is_spotlight {
        // Preserve tao's Handoff / web-browsing behaviour.
        type ContinueImp = unsafe extern "C-unwind" fn(
            *const objc2::runtime::AnyObject,
            objc2::runtime::Sel,
            *mut objc2::runtime::AnyObject,
            *mut objc2::runtime::AnyObject,
            *mut objc2::runtime::AnyObject,
        ) -> Bool;
        if let Some(original) = ORIGINAL_CONTINUE_IMP.get() {
            let original: ContinueImp = std::mem::transmute(*original);
            return original(_this, _sel, _application, activity, _restoration_handler);
        }
        return Bool::NO;
    }
    let user_info: Option<Retained<AnyObject>> = msg_send![activity, userInfo];
    let Some(user_info) = user_info else {
        return Bool::NO;
    };
    let key = NSString::from_str("kCSSearchableItemActivityIdentifier");
    let id: Option<Retained<NSString>> = msg_send![&*user_info, objectForKey: &*key];
    let Some(id) = id else {
        return Bool::NO;
    };
    let url = format!("beaver-notes://note/{}", id);
    crate::emit_deep_link(app, &url);
    Bool::YES
}

fn bootstrap_file_open_from_argv(app: &AppHandle, state: &AppState) {
    for arg in std::env::args().skip(1) {
        let lower = arg.to_lowercase();
        if lower.ends_with(".bea")
            || lower.ends_with(".md")
            || lower.ends_with(".mdx")
            || lower.ends_with(".txt")
            || lower.ends_with(".html")
        {
            queue_or_emit_file_open(app, state, arg);
        }
    }
}

pub(crate) fn focus_main_window(app: &AppHandle) {
    #[cfg(desktop)]
    if let Some(window) = app.get_webview_window(MAIN_WINDOW_LABEL) {
        if window.is_minimized().unwrap_or(false) {
            let _ = window.unminimize();
        }
        let _ = window.show();
        let _ = window.set_focus();
    }
}

/// Clamp a window's saved geometry to one monitor's area.
///
/// Returns `((x, y), (width, height))` inside `origin + area`. A state file
/// written on a larger or differently placed display can name an x at the old
/// display's width, or a size bigger than the current one: the window is then
/// created off every screen and the app looks like it has no window at all
/// (C-73 — the state read `x: 1512, width: 1512, height: 1896` on a 1512-wide
/// display, and the only way back was editing the settings store).
pub(crate) fn clamp_window_geometry(
    (x, y): (i32, i32),
    (width, height): (u32, u32),
    (origin_x, origin_y): (i32, i32),
    (area_width, area_height): (u32, u32),
) -> ((i32, i32), (u32, u32)) {
    let width = width.clamp(1, area_width.max(1));
    let height = height.clamp(1, area_height.max(1));
    let max_x = origin_x + (area_width as i32 - width as i32).max(0);
    let max_y = origin_y + (area_height as i32 - height as i32).max(0);
    (
        (x.clamp(origin_x, max_x), y.clamp(origin_y, max_y)),
        (width, height),
    )
}

/// Put the restored main window back on a display.
///
/// The window-state plugin restores size and position before this runs, and it
/// knows nothing about the displays that exist now. Only clamped values are
/// applied, so a sensible saved geometry is left exactly as it was.
#[cfg(desktop)]
pub(crate) fn clamp_main_window_to_monitors(app: &AppHandle) {
    let Some(window) = app.get_webview_window(MAIN_WINDOW_LABEL) else {
        return;
    };
    let monitor = window
        .current_monitor()
        .ok()
        .flatten()
        .or_else(|| window.primary_monitor().ok().flatten());
    let Some(monitor) = monitor else {
        return;
    };
    let (Ok(size), Ok(position)) = (window.outer_size(), window.outer_position()) else {
        return;
    };
    let monitor_size = monitor.size();
    let monitor_position = monitor.position();
    let ((x, y), (width, height)) = clamp_window_geometry(
        (position.x, position.y),
        (size.width, size.height),
        (monitor_position.x, monitor_position.y),
        (monitor_size.width, monitor_size.height),
    );
    if width != size.width || height != size.height {
        let _ = window.set_size(tauri::PhysicalSize::new(width, height));
    }
    if x != position.x || y != position.y {
        let _ = window.set_position(tauri::PhysicalPosition::new(x, y));
    }
}

pub(crate) fn legacy_store_dir(app: &AppHandle) -> Option<PathBuf> {
    #[cfg(target_os = "macos")]
    {
        return app
            .path()
            .home_dir()
            .ok()
            .map(|home| home.join("Library/Application Support/Beaver Notes"));
    }

    #[cfg(target_os = "windows")]
    {
        return app
            .path()
            .app_data_dir()
            .ok()
            .and_then(|dir| dir.parent().map(|parent| parent.join("Beaver Notes")));
    }

    #[cfg(target_os = "linux")]
    {
        const LEGACY_FLATPAK_ID: &str = "com.beavernotes.beavernotes";
        if let Some(home) = app.path().home_dir().ok() {
            let flatpak_path = home
                .join(".var/app")
                .join(LEGACY_FLATPAK_ID)
                .join("config/Beaver Notes");
            if flatpak_path.exists() {
                return Some(flatpak_path);
            }
        }

        return app
            .path()
            .config_dir()
            .ok()
            .map(|config| config.join("Beaver Notes"));
    }

    #[allow(unreachable_code)]
    None
}

#[cfg(desktop)]
fn import_json_file_into_pool(path: &Path, pool: &crate::db::DbPool) -> Result<bool, AppError> {
    if !path.exists() {
        crate::rs_log!(
            "[migration] import_json_file_into_pool: source missing: {}",
            path.display()
        );
        return Ok(false);
    }
    let text = fs::read_to_string(path)?;
    let json: serde_json::Value = serde_json::from_str(&text)?;
    let Some(map) = json.as_object() else {
        crate::rs_log!(
            "[migration] import_json_file_into_pool: not a JSON object: {}",
            path.display()
        );
        return Ok(false);
    };
    crate::rs_log!(
        "[migration] import_json_file_into_pool: {} top-level keys: {:?}",
        path.display(),
        map.keys().collect::<Vec<_>>()
    );
    for (key, value) in map {
        if !crate::db::db_has(pool, key)? {
            // Legacy import runs pre-vault: source data is plaintext anyway.
            crate::db::db_set(pool, key, &serde_json::to_string(value)?, None)?;
        }
    }

    // Notes/folders convert to Yjs in frontend, not KV rows. Only scalar keys (labels, etc.) land here.
    match crate::db::db_all(pool, None) {
        Ok(rows) => {
            let notes = rows.keys().filter(|k| k.starts_with("notes.")).count();
            let folders = rows.keys().filter(|k| k.starts_with("folders.")).count();
            crate::rs_log!(
                "[migration] import_json_file_into_pool: {} done — KV now has {} notes, {} folders (both expected to be 0), {} total rows",
                path.display(),
                notes,
                folders,
                rows.len()
            );
        }
        Err(e) => {
            crate::rs_log!(
                "[migration] import_json_file_into_pool: post-import summary failed: {e}"
            )
        }
    }
    Ok(true)
}

#[cfg(desktop)]
fn copy_directory_missing(
    app: &AppHandle,
    state: &AppState,
    source: &Path,
    target: &Path,
    done: &mut u64,
    total: u64,
) -> Result<(), AppError> {
    fs::create_dir_all(target)?;

    let mut last_pct = u64::MAX;
    for entry in fs::read_dir(source)? {
        let entry = entry?;
        let source_path = entry.path();
        let target_path = target.join(entry.file_name());

        // SC-2-07: entry.file_type() never follows symlinks; copying a link's
        // target would harvest arbitrary files into app storage. Skip rather
        // than abort a user's migration over one odd entry.
        if entry.file_type().map(|t| t.is_symlink()).unwrap_or(false) {
            crate::rs_log!(
                "[migration] skipping symlink in legacy assets: {}",
                source_path.display()
            );
            continue;
        }

        if source_path.is_dir() {
            copy_directory_missing(app, state, &source_path, &target_path, done, total)?;
        } else if !target_path.exists() {
            let raw = fs::read(&source_path)?;
            let payload = encrypt_asset(app, state, &target_path, &raw)?;
            fs::write(&target_path, payload)?;
            *done += 1;
            // Emit at most once per percentage point so large trees don't flood the channel.
            let pct = if total > 0 {
                (*done * 100) / total
            } else {
                100
            };
            if pct != last_pct {
                last_pct = pct;
                emit_migration_progress(app, "copy", *done, total);
            }
        }
    }

    Ok(())
}

#[cfg(desktop)]
pub(crate) fn dir_has_any_legacy_content(path: &Path) -> bool {
    LEGACY_DATA_FILES
        .iter()
        .any(|name| path.join(name).exists())
        || [SETTINGS_STORE, AUTH_STORE]
            .iter()
            .any(|name| path.join(name).exists())
        || ["notes-assets", "file-assets", "assets"]
            .iter()
            .any(|name| path.join(name).exists())
}

/// (offer the import, already imported). The import marker is written only
/// after the frontend seeded the workspace list: a copy-only marker must not
/// close the import forever, while an install from before the marker split
/// still has `.legacy-store-migrated` and stays "imported".
#[cfg(any(desktop, test))]
fn legacy_import_flags(has_legacy_data: bool, imported: bool) -> (bool, bool) {
    (has_legacy_data && !imported, imported)
}

#[cfg(desktop)]
pub(crate) fn get_legacy_migration_status(
    app: &AppHandle,
    state: &AppState,
) -> Result<LegacyMigrationStatus, AppError> {
    let app_dir = crate::shared::app_storage_dir(app, state)?;
    let imported = app_dir.join(".legacy-store-migrated");
    let legacy_dir = legacy_store_dir(app);
    let has_legacy_data = legacy_dir
        .as_ref()
        .map(|dir| dir.exists() && dir_has_any_legacy_content(dir))
        .unwrap_or(false);
    let target_has_data = dir_has_any_legacy_content(&app_dir);
    // One import per install: the marker is written by the frontend when the
    // workspace list is seeded. Offering it again lets a new, empty workspace
    // re-import every old note (a full duplicate of the user's library).
    let (has_legacy_data, already_migrated) =
        legacy_import_flags(has_legacy_data, imported.exists());

    Ok(LegacyMigrationStatus {
        legacy_dir: legacy_dir.map(|path| path.to_string_lossy().to_string()),
        app_dir: Some(app_dir.to_string_lossy().to_string()),
        has_legacy_data,
        already_migrated,
        target_has_data,
    })
}

// LEGACY-MIGRATION: copies the Electron store and assets while the frontend
// owns the import marker. Remove when the legacy import window closes.
#[cfg(desktop)]
fn run_migration_core(
    app: &AppHandle,
    state: &AppState,
    old_dir: PathBuf,
) -> Result<LegacyMigrationResult, AppError> {
    // SC-2-10: migration reads the legacy dir's data files and copies its
    // asset trees into the app dir; require dialog/boot-granted access like
    // every other path-consuming command.
    crate::shared::assert_path_access(app, state, &old_dir, "legacy migration")?;
    let new_dir = crate::shared::app_storage_dir(app, state)?;
    // The copy is not the import: the frontend writes `.legacy-store-migrated`
    // once the workspace list is seeded, so an interrupted import is retried.
    let marker = new_dir.join(".legacy-store-copied");

    crate::rs_log!("[migration] run_migration_core: start");
    crate::rs_log!("[migration]   legacy dir: {}", old_dir.display());
    crate::rs_log!("[migration]   target dir: {}", new_dir.display());
    crate::rs_log!("[migration]   legacy exists: {}", old_dir.exists());
    crate::rs_log!(
        "[migration]   legacy files: config.json={}, data.json={}",
        old_dir.join("config.json").exists(),
        old_dir.join("data.json").exists()
    );

    fs::create_dir_all(&new_dir)?;

    let mut merged_store_files = Vec::new();
    let data_pool = data_pool(app, state)?;

    // Count files for progress total. Legacy config/data notes/folders convert straight to Yjs in frontend.
    crate::rs_log!(
        "[migration]   skipping legacy notes/folders import (config.json/data.json) — the data KV store stays empty of note rows"
    );
    let mut copy_total = 1; // SETTINGS_STORE
    for folder in ["notes-assets", "file-assets"] {
        let old = old_dir.join(folder);
        if old.exists() {
            copy_total += count_files(&old);
        }
    }
    let old_assets = old_dir.join("assets");
    if old_assets.exists() {
        for entry in fs::read_dir(&old_assets)? {
            let entry = entry?;
            let name = entry.file_name();
            let name_str = name.to_string_lossy();
            if name_str == "notes-assets" || name_str == "file-assets" {
                continue;
            }
            let src = entry.path();
            copy_total += if src.is_dir() { count_files(&src) } else { 1 };
        }
    }
    let mut copy_done = 0u64;

    let settings_pool = settings_pool(app, state)?;
    let old_settings = old_dir.join(SETTINGS_STORE);
    if import_json_file_into_pool(&old_settings, &settings_pool)? {
        merged_store_files.push(SETTINGS_STORE.to_string());
    }
    copy_done += 1;
    emit_migration_progress(app, "copy", copy_done, copy_total);

    let mut copied_asset_dirs = Vec::new();
    for folder in ["notes-assets", "file-assets"] {
        let old = old_dir.join(folder);
        if old.exists() {
            // Copy into the consolidated `assets/` directory
            let dest = new_dir.join("assets");
            copy_directory_missing(app, state, &old, &dest, &mut copy_done, copy_total)?;
            copied_asset_dirs.push(folder.to_string());
        }
    }
    // Copy consolidated assets dir, skip nested notes-assets/file-assets (already handled, avoids duplicates).
    if old_assets.exists() {
        let dest_assets = new_dir.join("assets");
        fs::create_dir_all(&dest_assets)?;
        for entry in fs::read_dir(&old_assets)? {
            let entry = entry?;
            let name = entry.file_name();
            let name_str = name.to_string_lossy();
            if name_str == "notes-assets" || name_str == "file-assets" {
                continue;
            }
            let src = entry.path();
            let dst = dest_assets.join(&name);
            if src.is_dir() {
                copy_directory_missing(app, state, &src, &dst, &mut copy_done, copy_total)?;
            } else if !dst.exists() {
                let raw = fs::read(&src)?;
                let payload = encrypt_asset(app, state, &dst, &raw)?;
                fs::write(&dst, payload)?;
                copy_done += 1;
                emit_migration_progress(app, "copy", copy_done, copy_total);
            }
        }
        copied_asset_dirs.push("assets".to_string());
    }

    // Non-destructive while migration tested: never remove legacy Electron dir here.

    // Final KV summary before marker: data store has no legacy note rows (frontend converts to Yjs).
    match crate::db::db_all(&data_pool, None) {
        Ok(rows) => {
            let notes = rows.keys().filter(|k| k.starts_with("notes.")).count();
            let folders = rows.keys().filter(|k| k.starts_with("folders.")).count();
            crate::rs_log!(
                "[migration] run_migration_core: DONE — data store has {} notes, {} folders (both expected to be 0), {} total rows",
                notes,
                folders,
                rows.len()
            );
        }
        Err(e) => crate::rs_log!("[migration] run_migration_core: post-import summary failed: {e}"),
    }
    crate::rs_log!(
        "[migration] run_migration_core: writing marker {} — files merged: {:?}, asset dirs: {:?}",
        marker.display(),
        merged_store_files,
        copied_asset_dirs
    );

    fs::write(&marker, b"ok")?;

    Ok(LegacyMigrationResult {
        legacy_dir: Some(old_dir.to_string_lossy().to_string()),
        app_dir: Some(new_dir.to_string_lossy().to_string()),
        merged_store_files,
        copied_asset_dirs,
        marker_written: true,
    })
}

#[cfg(desktop)]
pub(crate) fn run_legacy_store_data_migration(
    app: &AppHandle,
    state: &AppState,
) -> Result<LegacyMigrationResult, AppError> {
    let old_dir = legacy_store_dir(app)
        .filter(|dir| dir.exists() && dir_has_any_legacy_content(dir))
        .ok_or_else(|| AppError::Other("No legacy Electron data found".into()))?;
    run_migration_core(app, state, old_dir)
}

#[cfg(desktop)]
pub(crate) fn get_legacy_migration_status_for_custom_path(
    app: &AppHandle,
    state: &AppState,
    path: &str,
) -> Result<LegacyMigrationStatus, AppError> {
    let legacy_path = PathBuf::from(path);
    let app_dir = crate::shared::app_storage_dir(app, state)?;
    let imported = app_dir.join(".legacy-store-migrated");
    let has_legacy_data = legacy_path.exists() && dir_has_any_legacy_content(&legacy_path);
    let target_has_data = dir_has_any_legacy_content(&app_dir);
    Ok(LegacyMigrationStatus {
        legacy_dir: Some(path.to_string()),
        app_dir: Some(app_dir.to_string_lossy().to_string()),
        // The user picked this folder explicitly and it is the only recovery
        // path for an interrupted import, so an earlier import must not hide
        // it; the completed marker is still reported.
        has_legacy_data,
        already_migrated: imported.exists(),
        target_has_data,
    })
}

#[cfg(desktop)]
pub(crate) fn run_legacy_store_data_migration_from_path(
    app: &AppHandle,
    state: &AppState,
    path: &str,
) -> Result<LegacyMigrationResult, AppError> {
    let old_dir = PathBuf::from(path);
    if !old_dir.exists() || !dir_has_any_legacy_content(&old_dir) {
        return Err(AppError::Other(format!(
            "No recognisable Beaver Notes data found at: {}",
            path
        )));
    }
    run_migration_core(app, state, old_dir)
}

pub(crate) fn register_asset_protocols(builder: tauri::Builder<Wry>) -> tauri::Builder<Wry> {
    register_asset_protocol(register_asset_protocol(builder, "assets"), "file-assets")
}

fn register_asset_protocol(
    builder: tauri::Builder<Wry>,
    scheme: &'static str,
) -> tauri::Builder<Wry> {
    builder.register_asynchronous_uri_scheme_protocol(scheme, move |ctx, request, responder| {
        let app = ctx.app_handle().clone();
        let path = match resolve_asset_path_from_protocol_url(
            &app,
            request.uri().to_string().as_str(),
            scheme,
        ) {
            Ok(path) => path,
            Err(_) => {
                responder.respond(protocol_response(
                    StatusCode::BAD_REQUEST,
                    Path::new("asset.bin"),
                    Vec::new(),
                ));
                return;
            }
        };
        let (asset_cache_dir, transient_passphrase) = {
            let state = app.state::<AppState>();
            let transient_passphrase = state
                .security
                .transient_passphrase
                .lock()
                .ok()
                .map(|value| value.clone())
                .filter(|value| !value.is_empty());
            (state.files.asset_cache_dir(), transient_passphrase)
        };
        let range = request
            .headers()
            .get(http::header::RANGE)
            .and_then(|value| value.to_str().ok())
            .map(str::to_string);
        std::thread::spawn(move || {
            let response = serve_asset(
                &app,
                &asset_cache_dir,
                transient_passphrase.as_deref(),
                &path,
                range.as_deref(),
            );
            responder.respond(response);
        });
    })
}

/// Max bytes for a non-range request, so a full read cannot blow the process
/// heap. Range requests only ever read their slice.
const MAX_FULL_READ: u64 = 16 * 1024 * 1024; // 16 MiB

/// Serve a cached-or-decrypted asset honoring HTTP byte ranges: no header =
/// full file, range = `206` slice so media never forces a whole decrypted asset
/// into memory, unsatisfiable = `416` with `Content-Range: bytes */N`.
fn serve_asset(
    app: &AppHandle,
    asset_cache_dir: &Path,
    transient_passphrase: Option<&str>,
    path: &Path,
    range: Option<&str>,
) -> http::Response<Cow<'static, [u8]>> {
    let _t = crate::shared::speed_log::scope("assets.serve_asset");
    let resolved = match cached_or_decrypted_asset(app, asset_cache_dir, transient_passphrase, path)
    {
        Ok(resolved) => resolved,
        Err(_) => return protocol_response(StatusCode::NOT_FOUND, path, Vec::new()),
    };
    let total = fs::metadata(&resolved).map(|meta| meta.len()).unwrap_or(0);
    match range
        .map(|value| parse_byte_range(value, total))
        .unwrap_or(Ok(None))
    {
        Ok(None) => {
            let to_read = total.min(MAX_FULL_READ);
            let read_result = (|| -> std::io::Result<Vec<u8>> {
                let file = fs::File::open(&resolved)?;
                let mut reader = BufReader::new(file);
                let mut buf = Vec::with_capacity(to_read as usize);
                reader.by_ref().take(to_read).read_to_end(&mut buf)?;
                Ok(buf)
            })();
            match read_result {
                Ok(bytes) => protocol_response_with_range(StatusCode::OK, &resolved, bytes, None),
                Err(_) => protocol_response(StatusCode::NOT_FOUND, path, Vec::new()),
            }
        }
        Ok(Some((start, end))) => {
            let len = (end - start + 1) as usize;
            let read = (|| -> std::io::Result<Vec<u8>> {
                let file = fs::File::open(&resolved)?;
                let mut reader = BufReader::new(file);
                reader.seek(SeekFrom::Start(start))?;
                let mut buf = Vec::with_capacity(len);
                reader.by_ref().take(len as u64).read_to_end(&mut buf)?;
                Ok(buf)
            })();
            match read {
                Ok(bytes) => protocol_response_with_range(
                    StatusCode::PARTIAL_CONTENT,
                    &resolved,
                    bytes,
                    Some(format!("bytes {}-{}/{}", start, end, total)),
                ),
                Err(_) => protocol_response(StatusCode::NOT_FOUND, path, Vec::new()),
            }
        }
        Err(()) => protocol_response_with_range(
            StatusCode::RANGE_NOT_SATISFIABLE,
            path,
            Vec::new(),
            Some(format!("bytes */{}", total)),
        ),
    }
}

/// Parse a single `Range: bytes=...` header: `Ok(None)` = no range,
/// `Ok(Some((start, end)))` = satisfiable (inclusive end), `Err(())` = unsatisfiable.
fn parse_byte_range(header: &str, total: u64) -> Result<Option<(u64, u64)>, ()> {
    if total == 0 {
        return Err(());
    }
    let spec = header.strip_prefix("bytes=").ok_or(())?;
    let (start, end) = spec.split_once('-').ok_or(())?;
    let range = if start.is_empty() {
        // Suffix range: last `end` bytes.
        let suffix_len: u64 = end.parse().map_err(|_| ())?;
        if suffix_len == 0 {
            return Err(());
        }
        (total.saturating_sub(suffix_len), total - 1)
    } else {
        let start: u64 = start.parse().map_err(|_| ())?;
        if start >= total {
            return Err(());
        }
        if end.is_empty() {
            (start, total - 1)
        } else {
            let end: u64 = end.parse().map_err(|_| ())?;
            if end < start {
                return Err(());
            }
            (start, end.min(total - 1))
        }
    };
    Ok(Some(range))
}

/// Move flat data.db/settings.db into `workspaces/default/` and seed workspaces.json.
// LEGACY-MIGRATION: flat data.db/settings.db into `workspaces/default/`. Remove
// when no install predates the workspace layout.
fn migrate_to_workspace_layout(app: &AppHandle, state: &AppState) -> Result<(), AppError> {
    let _t = crate::shared::speed_log::scope("bootstrap.migrate_to_workspace_layout");
    let app_dir = crate::shared::app_storage_dir(app, state)?;
    let ws_root = app_dir.join(crate::shared::WORKSPACES_DIR);
    let marker = app_dir.join(".workspace-migrated");

    // Already migrated: ensure default workspace registered.
    if marker.exists() || ws_root.exists() {
        ensure_default_workspace_in_registry(app, state)?;
        return Ok(());
    }

    let old_data_db = app_dir.join("data.db");
    let old_settings_db = app_dir.join("settings.db");
    let default_ws_dir = ws_root.join(crate::shared::DEFAULT_WORKSPACE_ID);

    fs::create_dir_all(&default_ws_dir)?;

    if old_data_db.exists() {
        fs::rename(&old_data_db, default_ws_dir.join("data.db"))?;
    }

    if old_settings_db.exists() {
        fs::rename(&old_settings_db, default_ws_dir.join("settings.db"))?;
    }

    // Create workspaces.json with the default workspace
    let now = chrono::Utc::now().to_rfc3339();
    let default_ws = crate::shared::WorkspaceInfo {
        id: crate::shared::DEFAULT_WORKSPACE_ID.to_string(),
        name: crate::shared::DEFAULT_WORKSPACE_NAME.to_string(),
        created_at: now,
        workspace_type: "personal".into(),
        org_id: None,
        owner_id: None,
        cloud_sync: false,
        archived_at: None,
    };
    let registry_json = serde_json::json!({
        "activeWorkspace": crate::shared::DEFAULT_WORKSPACE_ID,
        "workspaces": [default_ws],
    });
    let json_path = crate::shared::workspaces_json_path(app, state)?;
    let pretty = serde_json::to_string_pretty(&registry_json)?;
    fs::write(&json_path, format!("{pretty}\n"))?;

    fs::write(&marker, b"ok")?;
    Ok(())
}

/// Ensure the default workspace entry exists in workspaces.json.
fn ensure_default_workspace_in_registry(app: &AppHandle, state: &AppState) -> Result<(), AppError> {
    let json_path = crate::shared::workspaces_json_path(app, state)?;
    let has_json = json_path.exists();

    if !has_json {
        let now = chrono::Utc::now().to_rfc3339();
        let default_ws = crate::shared::WorkspaceInfo {
            id: crate::shared::DEFAULT_WORKSPACE_ID.to_string(),
            name: crate::shared::DEFAULT_WORKSPACE_NAME.to_string(),
            created_at: now,
            workspace_type: "personal".into(),
            org_id: None,
            owner_id: None,
            cloud_sync: false,
            archived_at: None,
        };
        let registry_json = serde_json::json!({
            "activeWorkspace": crate::shared::DEFAULT_WORKSPACE_ID,
            "workspaces": [default_ws],
        });
        let pretty = serde_json::to_string_pretty(&registry_json)?;
        fs::write(&json_path, format!("{pretty}\n"))?;
        return Ok(());
    }

    let registry = crate::shared::load_workspace_registry(app, state)?;
    if !registry
        .iter()
        .any(|w| w.id == crate::shared::DEFAULT_WORKSPACE_ID)
    {
        // An install that adopted its workspace into an account has no `default`
        // row. Recreating one would put an empty workspace on disk and steal the
        // active pointer with it, so the user's notes would look gone at the next
        // launch. The row comes back only when its directory is still there (a
        // registry that lost the row) or when nothing else is usable.
        let root = crate::shared::workspace_root(app, state)?;
        let default_dir_exists = root.join(crate::shared::DEFAULT_WORKSPACE_ID).exists();
        let any_usable = registry
            .iter()
            .any(|w| w.archived_at.is_none() && root.join(&w.id).exists());
        if !default_dir_exists && any_usable {
            return Ok(());
        }
        let now = chrono::Utc::now().to_rfc3339();
        let default_ws = crate::shared::WorkspaceInfo {
            id: crate::shared::DEFAULT_WORKSPACE_ID.to_string(),
            name: crate::shared::DEFAULT_WORKSPACE_NAME.to_string(),
            created_at: now,
            workspace_type: "personal".into(),
            org_id: None,
            owner_id: None,
            cloud_sync: false,
            archived_at: None,
        };
        let mut new_registry = registry;
        new_registry.push(default_ws);
        crate::shared::save_workspace_registry(app, state, &new_registry)?;
        crate::shared::save_active_workspace_id(app, state, crate::shared::DEFAULT_WORKSPACE_ID)?;
    }
    Ok(())
}

/// Workspaces whose sync folder must be cleared because more than one workspace
/// claims the same path. The folder format carries no workspace identity, so a
/// shared path mixes one account's notes into another: clear it everywhere and
/// let the user re-pick, rather than guess which workspace owns it.
fn shared_sync_folders(entries: &[(String, String)]) -> Vec<(String, String)> {
    let mut counts: std::collections::HashMap<&str, usize> = std::collections::HashMap::new();
    for (_, path) in entries {
        *counts.entry(path.as_str()).or_default() += 1;
    }
    entries
        .iter()
        .filter(|(_, path)| counts.get(path.as_str()).copied().unwrap_or(0) > 1)
        .cloned()
        .collect()
}

/// One-time: drop a sync folder that two workspaces share. `workspace_create`
/// used to copy every setting, so a workspace made while another account had a
/// folder configured inherited it and pulled another account's notes in.
fn clear_inherited_sync_folders(app: &AppHandle, state: &AppState) -> Result<(), AppError> {
    let _t = crate::shared::speed_log::scope("bootstrap.clear_inherited_sync_folders");
    let app_dir = crate::shared::app_storage_dir(app, state)?;
    let marker = app_dir.join(".sync-folder-cleanup");
    if marker.exists() {
        return Ok(());
    }

    let ws_root = crate::shared::workspace_root(app, state)?;
    let registry = crate::shared::load_workspace_registry(app, state)?;
    let mut entries: Vec<(String, String)> = Vec::new();
    for ws in &registry {
        let settings_path = ws_root.join(&ws.id).join("settings.db");
        if !settings_path.exists() {
            continue;
        }
        let Ok(pool) = crate::db::open_pool(&settings_path) else {
            continue;
        };
        let Ok(Some(raw)) = crate::db::db_get(&pool, "syncPath", None) else {
            continue;
        };
        let path = serde_json::from_str::<String>(&raw).unwrap_or_default();
        if !path.trim().is_empty() {
            entries.push((ws.id.clone(), path));
        }
    }

    for (id, path) in shared_sync_folders(&entries) {
        eprintln!("[bootstrap] clearing shared sync folder {path} from workspace {id}");
        let settings_path = ws_root.join(&id).join("settings.db");
        if let Ok(pool) = crate::db::open_pool(&settings_path) {
            let _ = crate::db::db_delete(&pool, "syncPath");
            let _ = crate::db::db_delete(&pool, "syncTransport");
        }
    }

    fs::write(&marker, b"ok")?;
    Ok(())
}

/// Keep the data directory for this process's lifetime.
///
/// The single-instance plugin names its socket per bundle identifier, so a
/// differently-built copy (a test build beside the release, or a stale window
/// after an update) walks straight into the same SQLite files and the two write
/// them at once, which is how the settings store and then the workspaces got
/// corrupted. One exclusive lock per data directory keeps the second one out
/// (C-85).
#[cfg(desktop)]
static DATA_DIRECTORY_LOCK: std::sync::OnceLock<std::fs::File> = std::sync::OnceLock::new();

#[cfg(desktop)]
fn lock_data_directory(dir: &Path) -> Result<std::fs::File, AppError> {
    use fs2::FileExt;
    std::fs::create_dir_all(dir)?;
    let path = dir.join(".data-dir.lock");
    let file = std::fs::OpenOptions::new()
        .create(true)
        .read(true)
        .write(true)
        .truncate(false)
        .open(&path)?;
    file.try_lock_exclusive().map_err(|_| {
        AppError::Other(format!(
            "Another Beaver Notes window is already using this notes folder:\n\n{}\n\nClose it first: two windows writing the same store corrupt it.",
            dir.display()
        ))
    })?;
    Ok(file)
}

#[cfg(desktop)]
fn acquire_data_directory_lock(
    app: &AppHandle,
    state: &AppState,
) -> Result<std::fs::File, AppError> {
    lock_data_directory(&crate::shared::app_storage_dir(app, state)?)
}

pub(crate) fn setup_app(app: &mut App<Wry>) -> Result<(), AppError> {
    let _t = crate::shared::speed_log::scope("bootstrap.setup_app");
    let state = app.state::<AppState>();

    // Before the first store opens: one process per data directory.
    #[cfg(desktop)]
    {
        match acquire_data_directory_lock(app.handle(), state.inner()) {
            Ok(lock) => {
                let _ = DATA_DIRECTORY_LOCK.set(lock);
            }
            Err(err) => {
                // Not an Err: a panic would file a crash report for a window
                // that is simply already open, and a launch from Finder has no
                // terminal to read it in. The log line is what a report needs;
                // the copy then quits without touching a store (C-85).
                crate::rs_log!("[bootstrap] {err}");
                std::process::exit(1);
            }
        }
    }

    // Android: std::env::temp_dir() is not app-writable, so the run()-time
    // scratch dirs abort setup with EACCES. Relocate them under the sandbox
    // temp dir once the AppHandle exists; desktop keeps the run() values.
    #[cfg(target_os = "android")]
    {
        let base = app
            .path()
            .temp_dir()
            .map_err(|e| AppError::Other(e.to_string()))?;
        *state
            .files
            .asset_cache_dir
            .write()
            .unwrap_or_else(|e| e.into_inner()) = base.join("beaver-notes-asset-cache");
        *state
            .files
            .external_open_dir
            .write()
            .unwrap_or_else(|e| e.into_inner()) = base.join("beaver-notes-open");
    }

    // Workspace migration (must run BEFORE any settings_pool call)
    migrate_to_workspace_layout(app.handle(), state.inner())?;

    // A folder belongs to one workspace: drop an inherited duplicate before the
    // scheduler can read it and pull another account's notes in.
    clear_inherited_sync_folders(app.handle(), state.inner())?;

    // Retired separate app-password store: one workspace passphrase protects
    // everything now. Delete legacy `password.enc` on first launch; absence is fine.
    {
        let app_dir = crate::shared::app_storage_dir(app.handle(), state.inner())?;
        let legacy_password_file = app_dir.join("password.enc");
        if legacy_password_file.exists() {
            let _ = std::fs::remove_file(&legacy_password_file);
        }
    }

    sync_roots_from_settings(app.handle(), state.inner());
    // The previous Electron app's data lives outside the sandbox and is never
    // picked via a dialog, so trust it here — otherwise the onboarding import
    // trips the fs-access gate on the auto-detected legacy dir.
    if let Some(legacy) = legacy_store_dir(app.handle()) {
        if legacy.exists() {
            grant_trusted_path(&state, &legacy);
        }
    }
    grant_trusted_path(
        &state,
        &crate::shared::app_storage_dir(app.handle(), state.inner())?,
    );
    // SC-2-08: the whole system temp dir is deliberately NOT granted here —
    // assert_path_access admits only the app's own `beaver*` temp entries, so
    // fs_remove can never wipe the temp root or read other apps' files.
    fs::create_dir_all(state.files.asset_cache_dir())?;

    // Fold any legacy plaintext `master.key` into the secure chain, then delete; never fails startup.
    let _ = crate::shared::migrate_legacy_master_key();

    // Warm Keychain master key in background so first load hits cache, not 2.5s cold read.
    // Skipped on daemon-less Linux so frontend prompts for device password before ephemeral mint.
    if crate::shared::durable_store_available() {
        std::thread::spawn(|| {
            let _ = read_master_key();
        });
    }
    prewarm_crypto();

    *state
        .updater
        .lock()
        .map_err(|e| AppError::Other(e.to_string()))? = UpdaterState {
        auto_update_enabled: commands::updates::load_auto_update_enabled(app.handle())
            .unwrap_or(true),
        current_version: Some(app.package_info().version.to_string()),
        ..Default::default()
    };
    #[cfg(desktop)]
    {
        let menu = menu::build_app_menu(app.handle())?;
        app.set_menu(menu)
            .map_err(|e| AppError::Other(e.to_string()))?;
        // The native menu and zoom come from the active workspace's stored
        // preferences before the renderer boots and applies its own effects.
        crate::settings_boot::apply_stored_ui_settings(app.handle(), state.inner());
        // Rebuild in the interface language, preserving the context already
        // pushed by the frontend through `update_menu`.
        let app_handle = app.handle().clone();
        let listener_handle = app_handle.clone();
        listener_handle.listen("menu-language", move |event| {
            if let Err(err) = menu::rebuild_menu_for_language(&app_handle, event.payload().trim()) {
                eprintln!("[menu] failed to apply localized menu: {err}");
            }
        });
        if let Some(window) = app.get_webview_window(MAIN_WINDOW_LABEL) {
            let app_handle = app.handle().clone();
            window.on_window_event(move |event| {
                if let WindowEvent::ThemeChanged(theme) = event {
                    let _ = app_handle.emit_to(
                        MAIN_WINDOW_LABEL,
                        "system-theme-changed",
                        json!({
                            "dark": matches!(theme, tauri::Theme::Dark)
                        }),
                    );
                }
            });
            let _ = window.eval(
                r#"
              if (!window.__beaverContextMenuBound) {
              window.__beaverContextMenuBound = true;
              window.addEventListener('contextmenu', (event) => {
                const target = event.target;
                const editable = target && (
                  target.closest('[contenteditable="true"]') ||
                  ['INPUT', 'TEXTAREA'].includes(target.tagName)
                );
                if (!editable) return;
                event.preventDefault();
                if (window.__TAURI_INTERNALS__?.invoke) {
                  window.__TAURI_INTERNALS__.invoke('show_edit_context_menu', {
                    x: event.screenX,
                    y: event.screenY,
                  });
                }
              });
            }
          "#,
            );
        }
    }
    bootstrap_file_open_from_argv(app.handle(), state.inner());
    #[cfg(target_os = "linux")]
    watch_first_page_load(app.handle());
    #[cfg(target_os = "ios")]
    install_document_open_delegate(app.handle());
    #[cfg(target_os = "macos")]
    install_spotlight_open_delegate(app.handle());
    if let Ok(manifest_path) = app_encryption_manifest_path(app.handle(), state.inner()) {
        let mut s = state.inner().crypto.session.write()?;
        s.active = manifest_path.exists();
    }
    Ok(())
}

/// Shared "a page has been shown" flag: set by the webview's load signal as
/// soon as it fires, read by the watchdog thread.
#[cfg(target_os = "linux")]
type PageLoadFlag = std::sync::Arc<std::sync::atomic::AtomicBool>;

/// WebKit parses and paints the page in processes of its own, with the host's
/// GPU stack. Where they cannot start (a virtual machine without GPU access, a
/// sandbox policy that blocks the renderer) no page is ever parsed: no script
/// runs, so neither `boot-guard.js` nor the frontend's `app-ready` can report
/// it, and the window stays blank with nothing logged (#471). This is the last
/// layer that can still speak: wait for a real load, reload once when it never
/// comes, then say why natively instead of leaving an empty window.
#[cfg(target_os = "linux")]
fn watch_first_page_load(app: &AppHandle) {
    use std::{sync::atomic::AtomicBool, time::Duration};

    // Long enough for a cold start on a slow disk, short enough that nobody
    // sits in front of a blank window for minutes.
    const FIRST_LOAD_GRACE: Duration = Duration::from_secs(12);
    const RELOAD_GRACE: Duration = Duration::from_secs(20);

    let loaded = PageLoadFlag::new(AtomicBool::new(false));
    let loaded_shared = loaded.clone();
    if !arm_page_load_probe(app, loaded_shared) {
        return;
    }

    let handle = app.clone();
    std::thread::spawn(move || {
        std::thread::sleep(FIRST_LOAD_GRACE);
        if page_rendered(&handle, &loaded) {
            return;
        }
        crate::rs_log!(
            "[startup] no page after {:?}; reloading once",
            FIRST_LOAD_GRACE
        );
        reload_main_webview(&handle);
        std::thread::sleep(RELOAD_GRACE);
        if page_rendered(&handle, &loaded) {
            return;
        }
        crate::rs_log!("[startup] page never rendered: WebKit could not start its renderer");
        report_blank_window(&handle);
    });
}

/// Any load event proves the renderer is alive; only `Finished` proves the page
/// ran to completion, and the point here is a blank window either way.
#[cfg(target_os = "linux")]
fn arm_page_load_probe(app: &AppHandle, loaded: PageLoadFlag) -> bool {
    use std::sync::atomic::Ordering;

    use webkit2gtk::WebViewExt as _;

    let Some(window) = app.get_webview_window(MAIN_WINDOW_LABEL) else {
        return false;
    };
    window
        .with_webview(move |webview| {
            webview
                .inner()
                .connect_load_changed(move |_, _| loaded.store(true, Ordering::SeqCst));
        })
        .is_ok()
}

/// True once the webview has shown a page. A missed load event is covered by
/// the page's own `<title>`: a parsed document has one, a renderer that never
/// started has none.
#[cfg(target_os = "linux")]
fn page_rendered(app: &AppHandle, loaded: &PageLoadFlag) -> bool {
    use std::{
        sync::{
            atomic::{AtomicBool, Ordering},
            mpsc, Arc,
        },
        time::Duration,
    };

    if loaded.load(Ordering::SeqCst) {
        return true;
    }
    if app
        .state::<AppState>()
        .files
        .frontend_ready
        .load(Ordering::SeqCst)
    {
        return true;
    }

    // `with_webview` takes a `'static` closure, so the answer travels back
    // through a flag rather than a borrowed local.
    let (tx, rx) = mpsc::channel();
    let has_title = Arc::new(AtomicBool::new(false));
    let titled = has_title.clone();
    let handle = app.clone();
    if app
        .run_on_main_thread(move || {
            if let Some(window) = handle.get_webview_window(MAIN_WINDOW_LABEL) {
                let _ = window.with_webview(move |webview| {
                    use webkit2gtk::WebViewExt as _;
                    titled.store(webview.inner().title().is_some(), Ordering::SeqCst);
                });
            }
            let _ = tx.send(has_title.load(Ordering::SeqCst));
        })
        .is_err()
    {
        // Cannot ask the window: never nag on a guess.
        return true;
    }
    matches!(rx.recv_timeout(Duration::from_secs(5)), Ok(true))
}

#[cfg(target_os = "linux")]
fn reload_main_webview(app: &AppHandle) {
    let handle = app.clone();
    let _ = app.run_on_main_thread(move || {
        if let Some(window) = handle.get_webview_window(MAIN_WINDOW_LABEL) {
            let _ = window.with_webview(|webview| {
                use webkit2gtk::WebViewExt as _;
                // A real navigation, not `location.reload()`: the page may
                // never have run a single line.
                webview.inner().reload();
            });
        }
    });
}

#[cfg(target_os = "linux")]
fn report_blank_window(app: &AppHandle) {
    use tauri_plugin_dialog::{DialogExt, MessageDialogKind};

    if let Some(window) = app.get_webview_window(MAIN_WINDOW_LABEL) {
        // The window switcher and taskbar still say something while the
        // webview shows nothing.
        let _ = window.set_title("Beaver Notes — the window could not be drawn");
    }
    // Point at the file the startup lines above were written to, so a report
    // can carry them. Empty until the log bridge opened, which happens first.
    let log_path = crate::log_bridge::log_file_path();
    let where_to_look = if log_path.is_empty() {
        "its log file".to_string()
    } else {
        log_path
    };
    let message = format!(
        "Beaver Notes could not start: the window stayed empty because the page \
         never loaded. This is a problem with the WebView this build runs on, not \
         with your notes.\n\nTry the non-Flatpak build from beavernotes.com, and \
         report this on GitHub with the file:\n{where_to_look}"
    );
    // Off the main thread on purpose: `blocking_show` must never run there.
    let _ = app
        .dialog()
        .message(message)
        .title("Beaver Notes")
        .kind(MessageDialogKind::Error)
        .blocking_show();
}

#[cfg(test)]
mod tests {
    use super::*;

    fn unique_temp_dir(prefix: &str) -> PathBuf {
        let ts = std::time::SystemTime::now()
            .duration_since(std::time::SystemTime::UNIX_EPOCH)
            .expect("clock ok")
            .as_nanos();
        std::env::temp_dir().join(format!("{prefix}-{ts}-{}", std::process::id()))
    }

    #[cfg(desktop)]
    #[test]
    fn a_locked_data_directory_refuses_the_second_process() {
        // C-85: the single-instance socket is per bundle id, so a second build
        // (or a stale window after an update) opens the same SQLite files.
        let dir = unique_temp_dir("beaver-notes-data-lock");
        let first = lock_data_directory(&dir).expect("first lock");
        assert!(dir.join(".data-dir.lock").exists());

        // A differently-built copy (a test build beside the release, a stale
        // window after an update) opens its own handle: it must be refused,
        // instead of walking into the same SQLite files.
        let second = lock_data_directory(&dir);
        let err = second.expect_err("second lock must be refused");
        assert!(err.to_string().contains(&dir.display().to_string()));

        // Released with the first process's handle: the folder opens again, so a
        // restart is never locked out by a stale file.
        drop(first);
        let again = lock_data_directory(&dir).expect("lock after release");
        drop(again);
        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn window_geometry_is_clamped_to_the_monitor() {
        // Saved on a 1512-wide display and restored on the same one, but at
        // x = 1512: the window sat entirely off the right edge (C-73).
        assert_eq!(
            clamp_window_geometry((1512, 66), (1512, 1896), (0, 0), (1512, 982)),
            ((0, 0), (1512, 982)),
        );
        // A geometry that already fits is left exactly as it is.
        assert_eq!(
            clamp_window_geometry((80, 80), (1200, 800), (0, 0), (1512, 982)),
            ((80, 80), (1200, 800)),
        );
        // A display to the left of the main one: negative origins are valid.
        assert_eq!(
            clamp_window_geometry((-1200, 100), (800, 600), (-1920, 0), (1920, 1080)),
            ((-1200, 100), (800, 600)),
        );
        // A window from a bigger display shrinks and moves inside this one.
        assert_eq!(
            clamp_window_geometry((3000, 1500), (2560, 1440), (0, 0), (1512, 982)),
            ((0, 0), (1512, 982)),
        );
    }

    #[test]
    fn duplicate_sync_folders_clear_every_sharer() {
        let e = |id: &str, path: &str| (id.to_string(), path.to_string());
        // Distinct folders: nothing to clear.
        assert!(shared_sync_folders(&[e("a", "/tmp/x"), e("b", "/tmp/y")]).is_empty());
        // Shared folder: both lose it — no owner guess (created_at proved
        // unreliable: an older workspace can inherit a newer one's folder).
        assert_eq!(
            shared_sync_folders(&[e("copy", "/tmp/x"), e("source", "/tmp/x")]),
            vec![
                ("copy".to_string(), "/tmp/x".to_string()),
                ("source".to_string(), "/tmp/x".to_string()),
            ]
        );
        // Three sharers: all three.
        assert_eq!(
            shared_sync_folders(&[e("a", "/tmp/x"), e("b", "/tmp/x"), e("c", "/tmp/x")]).len(),
            3
        );
    }

    #[test]
    fn range_absent_returns_none() {
        assert_eq!(parse_byte_range("", 100), Err(()));
        assert_eq!(parse_byte_range("garbage", 100), Err(()));
    }

    #[test]
    fn range_full_file() {
        assert_eq!(parse_byte_range("bytes=0-", 100), Ok(Some((0, 99))));
        assert_eq!(parse_byte_range("bytes=0-99", 100), Ok(Some((0, 99))));
    }

    #[test]
    fn range_middle_slice() {
        assert_eq!(parse_byte_range("bytes=10-20", 100), Ok(Some((10, 20))));
    }

    #[test]
    fn range_open_ended_clamps_to_length() {
        assert_eq!(parse_byte_range("bytes=90-999", 100), Ok(Some((90, 99))));
    }

    #[test]
    fn range_suffix() {
        assert_eq!(parse_byte_range("bytes=-25", 100), Ok(Some((75, 99))));
        assert_eq!(parse_byte_range("bytes=-0", 100), Err(()));
    }

    #[test]
    fn range_unsatisfiable() {
        assert_eq!(parse_byte_range("bytes=100-", 100), Err(()));
        assert_eq!(parse_byte_range("bytes=100-200", 100), Err(()));
        assert_eq!(parse_byte_range("bytes=20-10", 100), Err(()));
        assert_eq!(parse_byte_range("bytes=0-", 0), Err(()));
    }

    #[cfg(desktop)]
    #[test]
    fn boot_applies_stored_ui_settings_after_installing_the_menu() {
        // setup_app installs the menu (which re-shows it) and must then apply
        // the stored menu visibility/zoom. Pins the wiring without starting a
        // Tauri app.
        let source = include_str!("bootstrap.rs");
        let production = source
            .split("#[cfg(test)]\nmod tests")
            .next()
            .expect("production source before the test module");
        let setup = &production[production
            .find("pub(crate) fn setup_app")
            .expect("setup_app in bootstrap")..];
        let set_menu = setup
            .find("app.set_menu(menu)")
            .expect("boot installs the menu");
        let apply = setup
            .find("apply_stored_ui_settings(")
            .expect("boot applies the stored menu/zoom settings");
        assert!(
            set_menu < apply,
            "stored menu visibility must be applied after set_menu re-shows the menu"
        );
    }

    #[test]
    fn legacy_import_flags_keep_a_copy_only_install_importable() {
        // Rust copied the files but the frontend never finished the import:
        // offer it again.
        assert_eq!(legacy_import_flags(true, false), (true, false));
        // A completed import (or an install from before the marker split,
        // whose old copy wrote the same marker) is never offered again.
        assert_eq!(legacy_import_flags(true, true), (false, true));
        // Nothing to import.
        assert_eq!(legacy_import_flags(false, false), (false, false));
        assert_eq!(legacy_import_flags(false, true), (false, true));
    }

    #[cfg(desktop)]
    mod desktop_migration_tests {
        use super::*;

        #[test]
        fn import_json_ignores_notes_collection() {
            use std::io::Write;
            let root = unique_temp_dir("beaver-notes-nocoll");
            let _ = fs::create_dir_all(&root);
            let db_path = root.join("data.db");
            let pool = crate::db::open_pool(&db_path).expect("pool");

            let fixture = root.join("config.json");
            let mut f = fs::File::create(&fixture).expect("create");
            write!(
                f,
                r#"{{"notes": {{"n1": {{"id":"n1","title":"T"}}}}, "folders": {{"f1": {{"id":"f1"}}}}, "labels": ["a"]}}"#
            )
            .expect("write");

            let imported = import_json_file_into_pool(&fixture, &pool).expect("import");
            assert!(imported);
            let rows = crate::db::db_all(&pool, None).expect("rows");
            assert!(rows
                .keys()
                .all(|k| !k.starts_with("notes.") && !k.starts_with("folders.")));
            assert!(rows.contains_key("labels"));
            let _ = fs::remove_dir_all(&root);
        }
    }
}
