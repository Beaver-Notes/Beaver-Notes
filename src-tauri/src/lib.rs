#![allow(dead_code)]
#![allow(
    clippy::manual_checked_ops,
    clippy::while_let_loop,
    clippy::too_many_arguments,
    clippy::unnecessary_filter_map
)]
mod bootstrap;
mod commands;
mod db;
#[cfg(feature = "webdriver-debug")]
mod e2e_bridge;
mod log_bridge;
mod retrieval;
mod settings_boot;
pub mod specta_setup;

#[cfg(desktop)]
use tauri_plugin_window_state::StateFlags;

#[cfg(desktop)]
mod menu;
mod secure_blob;
mod shared;
mod sync;

use tauri::{Emitter, Listener, Manager, RunEvent};

use crate::{
    bootstrap::{focus_main_window, queue_or_emit_file_open},
    shared::{clear_asset_cache, clear_external_open_dir, AppState},
};

fn parse_deep_link_payload(payload: &str) -> Vec<String> {
    match serde_json::from_str::<serde_json::Value>(payload) {
        Ok(serde_json::Value::Array(items)) => items
            .into_iter()
            .filter_map(|item| item.as_str().map(str::to_string))
            .collect(),
        Ok(serde_json::Value::String(url)) => vec![url],
        _ if payload.starts_with("beaver-notes://") => vec![payload.to_string()],
        _ => Vec::new(),
    }
}

pub(crate) fn emit_deep_link(app: &tauri::AppHandle, url: &str) {
    if url.starts_with("beaver-notes://") {
        let state = app.state::<AppState>();
        if state
            .files
            .frontend_ready
            .load(std::sync::atomic::Ordering::SeqCst)
        {
            let _ = app.emit("deep-link://received", url.to_string());
        } else if let Ok(mut pending) = state.files.pending_deep_links.lock() {
            pending.push(url.to_string());
        }
    }
}

/// WebKitGTK's web process spins inside fontconfig and never loads a page when
/// `/etc/fonts/fonts.conf` merges the runtime's fonts with the host's
/// `/run/host/fonts` and then re-reads the config through `<rescan>`; the window
/// stays blank with only the native menu drawn (#471). Hand WebKit a plain
/// directory list instead: no `conf.d`, no `<rescan>`.
const LINUX_FONTS_CONF: &str = r#"<?xml version="1.0"?>
<!DOCTYPE fontconfig SYSTEM "urn:fontconfig:fonts.dtd">
<fontconfig>
  <dir>/usr/share/fonts</dir>
  <dir>/run/host/fonts</dir>
  <cachedir>/tmp/fccache-beaver-notes</cachedir>
</fontconfig>
"#;

/// Writes [`LINUX_FONTS_CONF`] next to the app data and points fontconfig at it.
/// Must run before GTK initialises, i.e. before `tauri::Builder`, since the
/// variable is read once when the web process starts.
#[cfg(target_os = "linux")]
fn prepare_linux_fontconfig() {
    let Ok(dir) = crate::shared::app_data_dir() else {
        return;
    };
    let path = dir.join("fonts.conf");
    if std::fs::read_to_string(&path).unwrap_or_default() != LINUX_FONTS_CONF {
        if let Err(err) =
            std::fs::create_dir_all(&dir).and_then(|()| std::fs::write(&path, LINUX_FONTS_CONF))
        {
            crate::rs_log!("[startup] fonts.conf not written: {err}");
            return;
        }
    }
    std::env::set_var("FONTCONFIG_FILE", &path);
}

/// A relaunch child is spawned while the old process still owns the
/// single-instance socket/mutex and data-directory lock. It blocks here until
/// the old process exits and closes the stdin pipe, then continues normally.
#[cfg(desktop)]
fn wait_for_relaunch_signal() {
    if std::env::var_os("BEAVER_RELAUNCH_WAIT_STDIN").is_none() {
        return;
    }
    std::env::remove_var("BEAVER_RELAUNCH_WAIT_STDIN");
    let mut byte = [0u8; 1];
    let _ = std::io::Read::read(&mut std::io::stdin(), &mut byte);
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    #[cfg(desktop)]
    wait_for_relaunch_signal();
    install_rustls_provider();

    #[cfg(target_os = "linux")]
    prepare_linux_fontconfig();

    let cache_dir = std::env::temp_dir().join("beaver-notes-asset-cache");
    let external_open_dir = std::env::temp_dir().join("beaver-notes-open");

    let exe_dir = std::env::current_exe()
        .ok()
        .and_then(|exe| exe.parent().map(|d| d.to_path_buf()))
        .unwrap_or_else(|| std::env::current_dir().unwrap_or_default());
    crate::shared::init_data_dir_override(&std::env::args().collect::<Vec<_>>(), &exe_dir);

    let portable_storage_dir = exe_dir.join(".portable").exists().then(|| {
        let data = exe_dir.join("data");
        let _ = std::fs::create_dir_all(&data);
        data
    });

    let state = AppState::new(cache_dir, external_open_dir, portable_storage_dir);
    let context = tauri::generate_context!();
    let mut updater = tauri_plugin_updater::Builder::new();
    if let Ok(pubkey) = std::env::var("TAURI_UPDATER_PUBKEY") {
        if !pubkey.trim().is_empty() {
            updater = updater.pubkey(pubkey);
        }
    }
    let mut builder = tauri::Builder::default()
        .plugin(tauri_plugin_fs::init())
        .plugin(tauri_plugin_scoped_storage::init())
        .plugin(tauri_plugin_dialog::init())
        .plugin(tauri_plugin_opener::init())
        .plugin(tauri_plugin_notification::init())
        .plugin(tauri_plugin_store::Builder::default().build())
        .plugin(updater.build())
        .plugin(tauri_plugin_os::init())
        .plugin(tauri_plugin_clipboard_manager::init())
        .plugin(tauri_plugin_audio_recorder::init())
        .plugin(tauri_plugin_biometry::init())
        .plugin(tauri_plugin_passkey::init())
        .manage(state);

    // Local-AI is Apple-only (see Cargo.toml): the image-menu OCR probe
    // try/catches getCapabilities, so Android degrades to unavailable.
    #[cfg(not(target_os = "android"))]
    {
        builder = builder.plugin(tauri_plugin_device_ai_apis::init());
    }

    #[cfg(mobile)]
    {
        builder = builder
            .plugin(tauri_plugin_safe_area_insets_css::init())
            .plugin(tauri_plugin_haptics::init())
            .plugin(tauri_plugin_secure_keystore::init())
            .plugin(tauri_plugin_pdf_render::init())
            .plugin(tauri_plugin_sharesheet::init())
            .plugin(tauri_plugin_iap::init());
    }

    #[cfg(desktop)]
    {
        // Window geometry (issue #480): persists size/position/maximized state in
        // `.window-state.json` under the app config dir, restores it when the
        // window is created, and saves it on every move/resize plus once more on
        // `RunEvent::Exit` — a native quit (Cmd+Q, app menu) fires no
        // `CloseRequested`, so an exit save is the only reliable one. VISIBLE,
        // DECORATIONS and FULLSCREEN are deliberately not tracked: the app always
        // opens as a visible decorated window, however it was last closed.
        let state_flags = StateFlags::SIZE | StateFlags::POSITION | StateFlags::MAXIMIZED;
        builder = builder.plugin(
            tauri_plugin_window_state::Builder::default()
                .with_state_flags(state_flags)
                // Only the main window is long-lived; PDF preview windows are
                // opened per document and would only litter the state file.
                .with_filter(|label| label == crate::shared::MAIN_WINDOW_LABEL)
                .build(),
        );
        builder = builder.plugin(tauri_plugin_single_instance::init(|app, args, _cwd| {
            focus_main_window(app);
            let state = app.state::<AppState>();
            for arg in args {
                let lower = arg.to_lowercase();
                if lower.starts_with("beaver-notes://") {
                    emit_deep_link(app, &arg);
                } else if lower.ends_with(".bea")
                    || lower.ends_with(".md")
                    || lower.ends_with(".mdx")
                    || lower.ends_with(".markdown")
                    || lower.ends_with(".txt")
                    || lower.ends_with(".html")
                {
                    queue_or_emit_file_open(app, state.inner(), arg);
                }
            }
        }));
        builder = builder.plugin(tauri_plugin_deep_link::init());
    }

    #[cfg(not(target_os = "android"))]
    {
        builder = builder.plugin(tauri_plugin_spotsearch::init());
    }
    builder = builder.plugin(tauri_plugin_app_icon::init());

    #[cfg(feature = "webdriver-debug")]
    {
        // Started in .setup below, where an AppHandle is available.
    }

    #[cfg(feature = "debug")]
    {
        builder = builder.plugin(tauri_plugin_debug_bridge::init());
    }

    #[cfg(target_os = "ios")]
    {
        builder = builder.plugin(tauri_plugin_swipe_back_ios::init());
    }

    let mut builder =
        bootstrap::register_asset_protocols(builder).invoke_handler(tauri::generate_handler![
            #[cfg(not(target_os = "android"))]
            tauri_plugin_spotsearch::commands::enable_indexing,
            #[cfg(not(target_os = "android"))]
            tauri_plugin_spotsearch::commands::index_items,
            #[cfg(not(target_os = "android"))]
            tauri_plugin_spotsearch::commands::delete_items,
            #[cfg(not(target_os = "android"))]
            tauri_plugin_spotsearch::commands::delete_domain,
            tauri_plugin_app_icon::commands::is_supported,
            tauri_plugin_app_icon::commands::get_name,
            tauri_plugin_app_icon::commands::change,
            tauri_plugin_app_icon::commands::reset,
            commands::activity::activity_append,
            commands::activity::activity_list,
            commands::activity::activity_clear,
            commands::app::app_info,
            commands::app::app_directory,
            commands::app::migration_status,
            commands::app::migration_run,
            commands::app::migration_probe_path,
            commands::app::migration_run_with_path,
            commands::app::migration_read_legacy_data,
            commands::app::migration_write_legacy_data,
            log_bridge::push_js_logs,
            log_bridge::log_file_path,
            commands::app::migration_read_legacy_preferences,
            commands::app::show_notification,
            commands::backup::backup_export,
            commands::backup::backup_import,
            commands::app::set_spellcheck,
            commands::app::set_zoom,
            commands::app::get_zoom,
            commands::app::set_reduced_motion,
            commands::app::get_reduced_motion,
            commands::app::set_high_contrast,
            commands::app::get_high_contrast,
            commands::app::change_menu_visibility,
            commands::app::update_menu,
            commands::app::app_ready,
            commands::app::helper_relaunch,
            commands::app::helper_quit,
            commands::app::helper_get_path,
            commands::app::helper_is_dark_theme,
            commands::app::show_edit_context_menu,
            commands::external::open_file_external,
            commands::fs::fs_copy,
            commands::fs::import_bea,
            commands::fs::fs_output_json,
            commands::fs::fs_read_json,
            commands::fs::fs_ensure_dir,
            commands::fs::fs_path_exists,
            commands::fs::fs_remove,
            commands::fs::fs_write_file,
            commands::fs::fs_append_file,
            commands::fs::fs_mkdir,
            commands::fs::fs_read_file,
            commands::fs::fs_read_file_binary,
            commands::fs::fs_readdir,
            commands::fs::fs_stat,
            commands::fs::fs_file_icon,
            commands::fs::fs_unlink,
            commands::fs::fs_read_data,
            commands::fs::fs_is_file,
            commands::fs::fs_access,
            commands::fs::fs_download_url,
            commands::storage::storage_get_store,
            commands::storage::storage_replace,
            commands::storage::storage_get,
            commands::storage::storage_set,
            commands::storage::storage_delete,
            commands::storage::storage_has,
            commands::storage::storage_clear,
            commands::storage::storage_reencrypt_legacy_rows,
            commands::storage::storage_repair_settings,
            commands::debug::debug_dump_state,
            commands::security::safe_storage_is_available,
            commands::security::safe_storage_get_backend_info,
            commands::security::safe_storage_encrypt,
            commands::security::safe_storage_decrypt,
            commands::security::safe_storage_store_blob,
            commands::security::safe_storage_fetch_blob,
            commands::security::safe_storage_clear_blob,
            commands::security::safe_storage_set_device_password,
            commands::security::asset_crypto_set_passphrase,
            commands::security::asset_crypto_clear_passphrase,
            commands::security::asset_crypto_migrate_dir,
            commands::security::encryption_get_state,
            commands::security::encryption_submit_password,
            commands::security::encryption_change_passphrase,
            commands::security::encryption_enable,
            commands::security::encryption_unlock,
            commands::security::encryption_lock,
            commands::security::encryption_rotate_key,
            commands::security::encryption_encrypt_note_payload,
            commands::security::encryption_decrypt_note_payload,
            commands::security::sync_encrypt_payload,
            commands::security::sync_decrypt_payload,
            commands::security::sync_encrypt_batch,
            commands::security::sync_key_ready,
            commands::security::sync_register_shared_key,
            commands::security::sync_register_shared_keys,
            commands::security::sync_expect_shared_note,
            commands::security::sync_expected_shared_notes,
            commands::security::sync_clear_shared_keys,
            commands::security::sync_register_shared_note_location,
            commands::security::encryption_reconcile_key_params,
            commands::security::encryption_adopt_key_params,
            commands::security::encryption_has_remote_key_params,
            commands::security::encryption_local_key_params_json,
            commands::security::encryption_remote_params_differ,
            commands::security::encryption_generate_recovery_code,
            commands::security::encryption_revoke_recovery_code,
            commands::security::encryption_recover_with_code,
            commands::security::passwd_hash,
            commands::security::passwd_compare,
            commands::security::passwd_record_failure,
            commands::security::passwd_reset_failures,
            commands::security::encryption_decrypt_asset_stream,
            commands::security::encryption_encrypt_asset_stream,
            commands::security::encryption_cache_decrypted_note,
            commands::security::encryption_get_cached_decrypted_note,
            commands::security::encryption_clear_decrypted_caches,
            commands::security::decrypt_legacy_cryptojs_note,
            commands::security::derive_argon2_key,
            commands::security::vault_derive_proof,
            commands::security::vault_key_persist_mark_failed,
            commands::security::vault_key_persist_failed_at,
            commands::security::clear_vault_key_persist_failed,
            commands::dialogs::dialog_open,
            commands::dialogs::dialog_message,
            commands::dialogs::dialog_save,
            commands::dialogs::get_system_fonts,
            commands::updates::get_installation_source,
            commands::updates::check_for_updates,
            commands::updates::download_update,
            commands::updates::install_update,
            commands::updates::toggle_auto_update,
            commands::updates::get_auto_update_status,
            commands::updates::is_update_downloading,
            commands::updates::get_update_info,
            commands::imports::import_evernote,
            commands::imports::import_apple_notes,
            commands::pdf::render_pdf,
            commands::yjs::yjs_append,
            commands::yjs::yjs_append_batch,
            commands::yjs::yjs_get_updates,
            commands::yjs::yjs_get_state_vector,
            commands::yjs::yjs_content_version,
            commands::yjs::yjs_get_snapshot,
            commands::yjs::yjs_get_snapshots,
            commands::yjs::yjs_compact,
            commands::yjs::yjs_compact_batch,
            commands::yjs::yjs_delete,
            sync::local::sync_local_cycle,
            sync::local::sync_device_id,
            sync::merge::sync_compact_note,
            sync::scheduler::sync_tick,
            sync::scheduler::sync_start,
            sync::scheduler::sync_stop,
            sync::scheduler::sync_kick,
            sync::scheduler::sync_kick_dirty,
            sync::scheduler::sync_cloud_note,
            commands::index::index_save,
            commands::index::index_load,
            commands::index::links_replace,
            commands::index::links_all,
            commands::retrieval::search_query,
            commands::retrieval::retrieval_upsert,
            commands::retrieval::retrieval_remove,
            commands::retrieval::retrieval_rebuild,
            commands::retrieval::mcp_dispatch,
            commands::share::fetch_page_html,
            commands::share::get_pending_shares,
            commands::share::clear_pending_shares,
            commands::share::sync_folders_to_extension,
            commands::share::sync_workspaces_to_extension,
            commands::share::sync_notes_to_extension,
            commands::share::sync_extension_lists_timestamp,
            commands::share::read_shared_file,
            commands::workspace::workspace_list,
            commands::workspace::sync_parent_folder_get,
            commands::workspace::sync_parent_folder_set,
            commands::workspace::workspace_get_active,
            commands::workspace::workspace_create,
            commands::workspace::workspace_register_cloud,
            commands::workspace::workspace_adopt_cloud,
            commands::workspace::workspace_compare,
            commands::workspace::workspace_read_snapshots,
            commands::workspace::workspace_switch,
            commands::workspace::workspace_rename,
            commands::workspace::workspace_detach,
            commands::workspace::workspace_delete,
            commands::workspace::workspace_archive,
            commands::workspace::workspace_archived_list,
            commands::workspace::workspace_restore,
            commands::workspace::workspace_notes_copied,
            commands::workspace::workspace_mark_notes_copied,
            commands::workspace::workspace_notes_merged,
            commands::workspace::workspace_deleted_note_ids,
            commands::workspace::workspace_mark_notes_merged,
        ]);

    // WebKit only reports a killed renderer through this delegate. Without it the
    // window survives, `window.eval` still returns Ok, and nothing logs why.
    #[cfg(target_os = "macos")]
    {
        builder = builder.on_web_content_process_terminate(|_webview| {
            crate::rs_log!("[webview] WEB CONTENT PROCESS TERMINATED (web-content-terminated)");
        });
    }

    let mut builder = builder.setup(move |app| {
        crate::log_bridge::init(app.handle());
        #[cfg(feature = "webdriver-debug")]
        crate::e2e_bridge::start(app.handle().clone());
        #[cfg(target_os = "android")]
        crate::shared::set_android_app_handle(app.handle().clone());

        bootstrap::setup_app(app)?;
        // The restored geometry may name a display that is gone (C-73).
        #[cfg(desktop)]
        crate::bootstrap::clamp_main_window_to_monitors(app.handle());

        #[cfg(target_os = "ios")]
        {
            crate::commands::splash::show_splash(app.handle());
            crate::commands::splash::watch_first_paint(app.handle());
        }

        // Listen for deep links when the app is already running (from tauri-plugin-deep-link)
        let handle = app.handle().clone();
        app.listen("deep-link://new-url", move |event| {
            for url in parse_deep_link_payload(event.payload()) {
                emit_deep_link(&handle, &url);
            }
        });

        Ok(())
    });

    #[cfg(desktop)]
    {
        builder = builder.on_menu_event(menu::handle_menu_event);
    }

    let app = builder
        .build(context)
        .expect("error while building tauri application");

    app.run(|app, event| match event {
        RunEvent::Exit => {
            // Quit does not go through the workspace-change hook; stop the
            // scheduler here rather than leaving it to process teardown.
            crate::sync::scheduler::stop_for_workspace_change();
            let state = app.state::<AppState>();
            if let Ok(open_files) = state.files.external_open_files.lock() {
                for (original, temp) in open_files.iter() {
                    let _ = crate::commands::external::sync_external_temp_file(app, original, temp);
                }
            }
            clear_asset_cache(state.inner());
            clear_external_open_dir(state.inner());
        }
        #[cfg(any(target_os = "macos", target_os = "ios"))]
        RunEvent::Opened { urls } => {
            let state = app.state::<AppState>();
            for url in urls {
                crate::bootstrap::route_opened_url(app, state.inner(), url.as_ref());
            }
        }
        #[cfg(target_os = "macos")]
        RunEvent::Reopen { .. } => {
            focus_main_window(app);
        }
        _ => {}
    });
}

fn install_rustls_provider() {
    let _ = rustls::crypto::ring::default_provider().install_default();
}

#[cfg(test)]
mod deep_link_payload_tests {
    use super::parse_deep_link_payload;

    #[test]
    fn reads_plugin_url_array_payload() {
        assert_eq!(
            parse_deep_link_payload(r#"["beaver-notes://join-ws/a","beaver-notes://join/b"]"#),
            vec![
                "beaver-notes://join-ws/a".to_string(),
                "beaver-notes://join/b".to_string()
            ]
        );
    }

    #[test]
    fn reads_json_string_and_rejects_other_payloads() {
        assert_eq!(
            parse_deep_link_payload(r#""beaver-notes://sso-complete?code=x""#),
            vec!["beaver-notes://sso-complete?code=x".to_string()]
        );
        assert!(parse_deep_link_payload("[]").is_empty());
        assert!(parse_deep_link_payload("not json").is_empty());
    }
}

#[cfg(test)]
mod linux_fontconfig_tests {
    use super::LINUX_FONTS_CONF;

    /// What keeps WebKit's web process out of the fontconfig loop is what the
    /// file leaves out: `conf.d` pulls in the flatpak snippets and `<rescan>`
    /// makes fontconfig re-read them (#471).
    #[test]
    fn fonts_conf_stays_a_plain_directory_list() {
        assert!(!LINUX_FONTS_CONF.contains("<rescan>"));
        assert!(!LINUX_FONTS_CONF.contains("conf.d"));
        assert!(LINUX_FONTS_CONF.contains("<dir>/usr/share/fonts</dir>"));
        assert!(LINUX_FONTS_CONF.contains("<dir>/run/host/fonts</dir>"));
        assert!(LINUX_FONTS_CONF.contains("<cachedir>"));
    }
}
