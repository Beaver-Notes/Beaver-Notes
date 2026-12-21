use tauri::{AppHandle, State};

use crate::shared::*;

#[tauri::command]
#[specta::specta]
pub(crate) fn workspace_list(
    app: AppHandle,
    state: State<'_, AppState>,
) -> Result<Vec<WorkspaceInfo>, AppError> {
    visible_workspaces(&app, &state)
}

#[tauri::command]
#[specta::specta]
pub(crate) fn sync_parent_folder_get(
    app: AppHandle,
    state: State<'_, AppState>,
) -> Result<Option<String>, AppError> {
    get_install_sync_parent_folder(&app, &state)
}

#[tauri::command]
#[specta::specta]
pub(crate) fn sync_parent_folder_set(
    app: AppHandle,
    state: State<'_, AppState>,
    value: Option<String>,
) -> Result<(), AppError> {
    set_install_sync_parent_folder(&app, &state, value)
}

#[tauri::command]
#[specta::specta]
pub(crate) fn workspace_get_active(
    app: AppHandle,
    state: State<'_, AppState>,
) -> Result<WorkspaceInfo, AppError> {
    let id = current_workspace_id(&app, &state)?;
    let registry = load_workspace_registry(&app, &state)?;
    let ws = registry
        .into_iter()
        .find(|w| w.id == id)
        .unwrap_or(WorkspaceInfo {
            id: id.clone(),
            name: DEFAULT_WORKSPACE_NAME.to_string(),
            created_at: String::new(),
            workspace_type: "personal".into(),
            org_id: None,
            owner_id: None,
            cloud_sync: false,
            archived_at: None,
        });
    Ok(ws)
}

/// Create a new workspace and switch to it.
#[tauri::command]
#[specta::specta]
pub(crate) fn workspace_create(
    app: AppHandle,
    state: State<'_, AppState>,
    name: String,
    copy_settings: Option<bool>,
) -> Result<WorkspaceInfo, AppError> {
    let slug = slugify(&name);
    let id = unique_id(&app, &state, &slug)?;

    let ws_dir = workspace_root(&app, &state)?.join(&id);
    std::fs::create_dir_all(&ws_dir)?;

    let data_path = ws_dir.join("data.db");
    let _pool = crate::db::open_pool(&data_path)?;

    let settings_path = ws_dir.join("settings.db");
    let new_settings_pool = crate::db::open_pool(&settings_path)?;

    // Locked vault → rows unreadable; skip silently like the other best-efforts.
    if copy_settings.unwrap_or(false) {
        if let Ok(current_pool) = settings_pool(&app, &state) {
            let kv_key = kv_encryption_key(&state).ok().flatten();
            if let Ok(all_settings) = crate::db::db_all(&current_pool, kv_key) {
                let kept: serde_json::Map<String, serde_json::Value> = all_settings
                    .into_iter()
                    .filter(|(key, _)| !is_sync_routing_setting(key))
                    .collect();
                let _ = crate::db::db_replace_all(&new_settings_pool, kept, kv_key);
            }
        }
    }

    let now = chrono::Utc::now().to_rfc3339();
    let ws = WorkspaceInfo {
        id: id.clone(),
        name,
        created_at: now,
        workspace_type: "personal".into(),
        org_id: None,
        owner_id: None,
        cloud_sync: false,
        archived_at: None,
    };

    let mut registry = load_workspace_registry(&app, &state)?;
    registry.push(ws.clone());
    save_workspace_registry(&app, &state, &registry)?;

    activate_workspace_pools(&app, &state, &id)?;
    crate::settings_boot::apply_stored_ui_settings(&app, state.inner());

    Ok(ws)
}

/// Register a backend (cloud) workspace in the local registry so local mirrors
/// of shared workspaces participate in removal reconciliation. Creates the
/// directory + DBs on first registration; never changes the active workspace.
#[tauri::command]
#[specta::specta]
pub(crate) fn workspace_register_cloud(
    app: AppHandle,
    state: State<'_, AppState>,
    id: String,
    name: String,
    org_id: Option<String>,
    owner_id: Option<String>,
    workspace_type: Option<String>,
    created_at: Option<String>,
) -> Result<WorkspaceInfo, AppError> {
    validate_workspace_id(&id)?;

    let ws_root = workspace_root(&app, &state)?;
    let ws_dir = ws_root.join(&id);
    if !is_path_inside(&ws_root, &ws_dir) {
        return Err(AppError::Other("Invalid workspace id".into()));
    }
    if !ws_dir.exists() {
        std::fs::create_dir_all(&ws_dir)?;
        let data_path = ws_dir.join("data.db");
        let _data_pool = crate::db::open_pool(&data_path)?;
        let settings_path = ws_dir.join("settings.db");
        let _settings_pool = crate::db::open_pool(&settings_path)?;
    }

    let now = created_at.unwrap_or_else(|| chrono::Utc::now().to_rfc3339());
    let ws = WorkspaceInfo {
        id: id.clone(),
        name,
        created_at: now,
        workspace_type: workspace_type.unwrap_or_else(|| "shared".into()),
        org_id,
        owner_id,
        cloud_sync: true,
        archived_at: None,
    };

    let mut registry = load_workspace_registry(&app, &state)?;
    if let Some(existing) = registry.iter_mut().find(|w| w.id == id) {
        *existing = ws.clone();
    } else {
        registry.push(ws.clone());
    }
    save_workspace_registry(&app, &state, &registry)?;

    Ok(ws)
}

/// Adopt a local-only workspace as the account's cloud workspace, in place.
///
/// The account gets the workspace it already has instead of a copy of its
/// notes: the directory is renamed to the id the server just minted for it, the
/// registry row takes that id and becomes cloud-synced, and the pools reopen at
/// the new path. Nothing is copied, so there is no second copy to diverge from
/// it and no "delete the local copy?" question afterwards.
///
/// The id must change because the server owns cloud ids (a local `default` would
/// collide with every other install adopting one), and because folder transport
/// keys its commits by note id rather than by workspace id, renaming does not
/// disturb a sync folder.
#[tauri::command]
#[specta::specta]
pub(crate) fn workspace_adopt_cloud(
    app: AppHandle,
    state: State<'_, AppState>,
    id: String,
    target_id: String,
    org_id: Option<String>,
    owner_id: Option<String>,
    name: Option<String>,
) -> Result<WorkspaceInfo, AppError> {
    // The default workspace is a legitimate adoption source: it is what a fresh
    // install holds, and it has no directory validation of its own.
    if id != DEFAULT_WORKSPACE_ID {
        validate_workspace_id(&id)?;
    }
    validate_workspace_id(&target_id)?;
    if target_id == id {
        return Err(AppError::Other("Adoption needs a new workspace id".into()));
    }

    let root = workspace_root(&app, &state)?;
    let from = root.join(&id);
    let to = root.join(&target_id);
    if !is_path_inside(&root, &from) || !is_path_inside(&root, &to) {
        return Err(AppError::Other("Invalid workspace id".into()));
    }
    if to.exists() {
        return Err(AppError::Other(format!(
            "Workspace directory already exists: {target_id}"
        )));
    }
    if !from.exists() {
        return Err(AppError::Other(format!(
            "Workspace directory missing: {id}"
        )));
    }

    // Read the row before touching the directory: a registry that does not know
    // this workspace must fail with its files still where they are.
    let mut registry = load_workspace_registry(&app, &state)?;
    let index = registry
        .iter()
        .position(|w| w.id == id)
        .ok_or_else(|| AppError::Other(format!("Workspace not found: {id}")))?;
    if registry[index].archived_at.is_some() {
        return Err(AppError::Other(
            "Workspace was deleted; restore it first".into(),
        ));
    }

    let was_active = current_workspace_id(&app, &state)? == id;
    // The scheduler caches the leaving workspace's identity, and the pools hold
    // open handles into a directory that is about to move (see `workspace_create`).
    crate::sync::scheduler::stop_for_workspace_change();
    if was_active {
        close_active_pools(&state)?;
    }
    std::fs::rename(&from, &to)?;

    let previous = registry[index].clone();
    let info = WorkspaceInfo {
        id: target_id.clone(),
        name: name.unwrap_or_else(|| previous.name.clone()),
        created_at: previous.created_at.clone(),
        workspace_type: if org_id.is_some() {
            "shared".into()
        } else {
            "personal".into()
        },
        org_id,
        owner_id,
        cloud_sync: true,
        archived_at: None,
    };
    registry[index] = info.clone();
    if let Err(err) = save_workspace_registry(&app, &state, &registry) {
        // The row on disk still names the source id: keep the directory there.
        if let Err(rename_err) = std::fs::rename(&to, &from) {
            crate::rs_log!("[workspace] adoption rename could not be undone: {rename_err}");
        }
        return Err(err);
    }
    if was_active {
        // The old pools were closed for the rename. Activation opens the moved
        // stores under the new id, swaps both pools, records the new active id
        // last, and restores the previous active id and pools if it fails.
        if let Err(err) = activate_workspace_pools(&app, &state, &target_id) {
            // That leaves the source id active, so put its directory and row back.
            if let Err(rename_err) = std::fs::rename(&to, &from) {
                crate::rs_log!("[workspace] adoption rename could not be undone: {rename_err}");
            }
            let mut restored = registry;
            restored[index] = previous;
            if let Err(registry_err) = save_workspace_registry(&app, &state, &restored) {
                crate::rs_log!(
                    "[workspace] adoption registry could not be restored: {registry_err}"
                );
            }
            return Err(err);
        }
        crate::settings_boot::apply_stored_ui_settings(&app, state.inner());
    }

    Ok(info)
}

/// One note that one side of a workspace pair has and the other does not.
#[derive(Clone, Debug, serde::Serialize, serde::Deserialize, specta::Type)]
#[serde(rename_all = "camelCase")]
pub(crate) struct WorkspaceNoteRef {
    pub(crate) id: String,
    pub(crate) title: String,
}

/// How two workspaces of one device differ, for the repair of a workspace that
/// was copied into an account before adoption existed.
#[derive(Clone, Debug, serde::Serialize, serde::Deserialize, specta::Type)]
#[serde(rename_all = "camelCase")]
pub(crate) struct WorkspaceDivergence {
    pub(crate) local_id: String,
    pub(crate) cloud_id: String,
    /// Note ids (with titles where the meta doc decodes) held only by the local
    /// workspace: the ones a repair would move into the account's workspace.
    pub(crate) local_only: Vec<WorkspaceNoteRef>,
    /// Held only by the account's workspace. Never removed by a repair; listed so
    /// the choice is made on what is actually there.
    pub(crate) cloud_only: Vec<WorkspaceNoteRef>,
    pub(crate) shared: usize,
}

/// Note ids and titles held by one workspace, read without switching to it.
///
/// The meta doc is the projection the app itself reads (`notes` map); a
/// workspace whose doc cannot be decoded (locked vault, a workspace sealed under
/// a key this device does not hold) still reports the ids its `note_content`
/// holds, with empty titles, so a repair never mistakes "unreadable" for "empty".
fn meta_text(any: y_octo::Any) -> String {
    match any {
        y_octo::Any::String(value) => value,
        other => other.to_string(),
    }
}

fn workspace_notes_from_snapshot(snapshot: &[u8]) -> Vec<WorkspaceNoteRef> {
    let mut notes = Vec::new();
    if snapshot.is_empty() {
        return notes;
    }
    if let Ok(update) = y_octo::Update::decode_v1(snapshot) {
        let mut doc = y_octo::Doc::new();
        if doc.apply_update(update).is_ok() {
            if let Ok(notes_map) = doc.get_map("notes") {
                for (note_key, entry) in notes_map.iter() {
                    let map = entry.to_map();
                    let id = map
                        .as_ref()
                        .and_then(|m| m.get("id"))
                        .and_then(|v| v.to_any())
                        .map(meta_text)
                        .unwrap_or_else(|| note_key.to_string());
                    let title = map
                        .as_ref()
                        .and_then(|m| m.get("title"))
                        .and_then(|v| v.to_any())
                        .map(meta_text)
                        .unwrap_or_default();
                    notes.push(WorkspaceNoteRef { id, title });
                }
            }
        }
    }
    notes
}

fn workspace_notes_for(
    state: &AppState,
    path: &std::path::Path,
    key: Option<[u8; 32]>,
) -> Result<Vec<WorkspaceNoteRef>, AppError> {
    let mut notes: Vec<WorkspaceNoteRef> = Vec::new();
    if path.exists() {
        let pool = crate::db::open_pool(path)?;
        let snapshot = crate::db::yjs_get_snapshot(&pool, "meta", key).unwrap_or_default();
        notes = workspace_notes_from_snapshot(&snapshot);
        if notes.is_empty() {
            // Fallback: ids only. A doc that fails to decode must not read as an
            // empty workspace.
            let conn = pool.get().map_err(|e| AppError::Other(e.to_string()))?;
            let mut stmt = conn
                .prepare("SELECT DISTINCT note_id FROM note_content")
                .map_err(|e| AppError::Other(e.to_string()))?;
            let rows = stmt
                .query_map([], |row| row.get::<_, String>(0))
                .map_err(|e| AppError::Other(e.to_string()))?;
            for row in rows {
                let id = row.map_err(|e| AppError::Other(e.to_string()))?;
                if id == "meta" {
                    continue;
                }
                notes.push(WorkspaceNoteRef {
                    id,
                    title: String::new(),
                });
            }
        }
    }
    let _ = state;
    Ok(notes)
}

/// Note bodies held by a workspace that is *not* the active one, base64-gzipped
/// exactly as `yjs_get_snapshots` returns them for the active workspace.
///
/// The repair of a copied workspace has to read the local original's notes while
/// the account's workspace is the one open; switching to it first would tear the
/// live editor down under an open dialog, and moving the directory is the wrong
/// tool for a read.
#[tauri::command]
#[specta::specta]
pub(crate) async fn workspace_read_snapshots(
    app: AppHandle,
    state: State<'_, AppState>,
    id: String,
    note_ids: Vec<String>,
) -> Result<std::collections::HashMap<String, String>, AppError> {
    if id != DEFAULT_WORKSPACE_ID {
        validate_workspace_id(&id)?;
    }
    let root = workspace_root(&app, &state)?;
    let path = root.join(&id).join("data.db");
    if !is_path_inside(&root, &path) {
        return Err(AppError::Other("Invalid workspace id".into()));
    }
    if !path.exists() || note_ids.is_empty() {
        return Ok(std::collections::HashMap::new());
    }
    let key = current_app_key(&state)?;
    let blobs = tokio::task::spawn_blocking(move || {
        let pool = crate::db::open_pool(&path)?;
        crate::db::yjs_get_snapshots(&pool, &note_ids, key)
    })
    .await
    .map_err(|e| AppError::Other(e.to_string()))??;

    use base64::Engine as _;
    Ok(blobs
        .into_iter()
        .map(|(note_id, blob)| {
            let gzipped = crate::commands::yjs::gzip_snapshot(&blob).unwrap_or(blob);
            (
                note_id,
                base64::engine::general_purpose::STANDARD.encode(gzipped),
            )
        })
        .collect())
}

/// Compare a device's local workspace with an account workspace it was copied
/// into, so the repair can be shown before anything is moved.
#[tauri::command]
#[specta::specta]
pub(crate) fn workspace_compare(
    app: AppHandle,
    state: State<'_, AppState>,
    local_id: String,
    cloud_id: String,
) -> Result<WorkspaceDivergence, AppError> {
    if local_id != DEFAULT_WORKSPACE_ID {
        validate_workspace_id(&local_id)?;
    }
    validate_workspace_id(&cloud_id)?;
    let root = workspace_root(&app, &state)?;
    let key = current_app_key(&state)?;

    let local = workspace_notes_for(&state, &root.join(&local_id).join("data.db"), key)?;
    let cloud = workspace_notes_for(&state, &root.join(&cloud_id).join("data.db"), key)?;
    let (local_only, cloud_only, shared) = diff_note_refs(&local, &cloud);

    Ok(WorkspaceDivergence {
        local_id,
        cloud_id,
        local_only,
        cloud_only,
        shared,
    })
}

/// What one side holds and the other does not, by id. A note counts as shared
/// when both sides have it, whatever its title: titles are user text and differ
/// for innocent reasons, ids are the identity a repair works on.
fn diff_note_refs(
    local: &[WorkspaceNoteRef],
    cloud: &[WorkspaceNoteRef],
) -> (Vec<WorkspaceNoteRef>, Vec<WorkspaceNoteRef>, usize) {
    let cloud_ids: std::collections::HashSet<&str> = cloud.iter().map(|n| n.id.as_str()).collect();
    let local_ids: std::collections::HashSet<&str> = local.iter().map(|n| n.id.as_str()).collect();

    let local_only = local
        .iter()
        .filter(|n| !cloud_ids.contains(n.id.as_str()))
        .cloned()
        .collect();
    let cloud_only = cloud
        .iter()
        .filter(|n| !local_ids.contains(n.id.as_str()))
        .cloned()
        .collect();
    let shared = local
        .iter()
        .filter(|n| cloud_ids.contains(n.id.as_str()))
        .count();
    (local_only, cloud_only, shared)
}

/// Switch the active workspace. The frontend must reload stores after this.
#[tauri::command]
#[specta::specta]
pub(crate) fn workspace_switch(
    app: AppHandle,
    state: State<'_, AppState>,
    id: String,
) -> Result<(), AppError> {
    // The default workspace is a real registered directory, so it can be
    // switched to; `validate_workspace_id` only blocks creating or deleting it
    // (the constant itself needs no path checks).
    if id != DEFAULT_WORKSPACE_ID {
        validate_workspace_id(&id)?;
    }
    let registry = load_workspace_registry(&app, &state)?;
    let ws = registry
        .iter()
        .find(|w| w.id == id)
        .ok_or_else(|| AppError::Other(format!("Workspace not found: {id}")))?;
    if ws.archived_at.is_some() {
        return Err(AppError::Other(format!(
            "Workspace was deleted; restore it first: {id}"
        )));
    }
    let ws_root = workspace_root(&app, &state)?;
    let ws_dir = ws_root.join(&id);
    if !is_path_inside(&ws_root, &ws_dir) {
        return Err(AppError::Other("Invalid workspace id".into()));
    }
    if !ws_dir.exists() {
        return Err(AppError::Other(format!(
            "Workspace directory missing: {id}"
        )));
    }
    activate_workspace_pools(&app, &state, &id)?;
    crate::settings_boot::apply_stored_ui_settings(&app, state.inner());
    Ok(())
}

#[tauri::command]
#[specta::specta]
pub(crate) fn workspace_rename(
    app: AppHandle,
    state: State<'_, AppState>,
    id: String,
    name: String,
) -> Result<(), AppError> {
    let mut registry = load_workspace_registry(&app, &state)?;
    let ws = registry
        .iter_mut()
        .find(|w| w.id == id)
        .ok_or_else(|| AppError::Other(format!("Workspace not found: {id}")))?;
    ws.name = name;
    save_workspace_registry(&app, &state, &registry)?;
    Ok(())
}

/// Detach a workspace from cloud sync without touching its data. Used when a
/// workspace is missing from a server list: a list miss is not proof of
/// deletion, so the directory and notes are preserved. The workspace stays in
/// the registry and becomes readable as a local-only workspace; it re-attaches
/// automatically if the backend lists it again.
#[tauri::command]
#[specta::specta]
pub(crate) fn workspace_detach(
    app: AppHandle,
    state: State<'_, AppState>,
    id: String,
) -> Result<(), AppError> {
    validate_workspace_id(&id)?;
    let mut registry = load_workspace_registry(&app, &state)?;
    if let Some(ws) = registry.iter_mut().find(|w| w.id == id) {
        ws.cloud_sync = false;
    }
    save_workspace_registry(&app, &state, &registry)?;
    Ok(())
}

/// Delete a workspace (never the active or default one); removes its directory.
#[tauri::command]
#[specta::specta]
pub(crate) fn workspace_delete(
    app: AppHandle,
    state: State<'_, AppState>,
    id: String,
) -> Result<(), AppError> {
    validate_workspace_id(&id)?;
    if id == DEFAULT_WORKSPACE_ID {
        return Err(AppError::Other(
            "Cannot delete the default workspace".into(),
        ));
    }
    let active_id = current_workspace_id(&app, &state)?;
    if id == active_id {
        return Err(AppError::Other(
            "Cannot delete the currently active workspace".into(),
        ));
    }

    let ws_root = workspace_root(&app, &state)?;
    let ws_dir = ws_root.join(&id);
    if !is_path_inside(&ws_root, &ws_dir) {
        return Err(AppError::Other("Invalid workspace id".into()));
    }
    if ws_dir.exists() {
        std::fs::remove_dir_all(&ws_dir)?;
    }

    let mut registry = load_workspace_registry(&app, &state)?;
    registry.retain(|w| w.id != id);
    save_workspace_registry(&app, &state, &registry)?;
    Ok(())
}

/// Delete a local workspace but keep its files for `WORKSPACE_ARCHIVE_RETENTION_DAYS`,
/// so the user can undo the "delete the local copy" answer after a copy into an
/// account workspace. The registry row stays behind hidden: the default
/// workspace is re-created at boot when its row disappears.
#[tauri::command]
#[specta::specta]
pub(crate) fn workspace_archive(
    app: AppHandle,
    state: State<'_, AppState>,
    id: String,
) -> Result<(), AppError> {
    if id != DEFAULT_WORKSPACE_ID {
        validate_workspace_id(&id)?;
    }
    let active_id = current_workspace_id(&app, &state)?;
    if id == active_id {
        return Err(AppError::Other(
            "Cannot delete the currently active workspace".into(),
        ));
    }

    let mut registry = load_workspace_registry(&app, &state)?;
    let ws = registry
        .iter_mut()
        .find(|w| w.id == id)
        .ok_or_else(|| AppError::Other(format!("Workspace not found: {id}")))?;
    if ws.cloud_sync {
        return Err(AppError::Other(
            "Only a local workspace can be deleted".into(),
        ));
    }
    if ws.archived_at.is_some() {
        return Err(AppError::Other("Workspace is already deleted".into()));
    }

    let ws_root = workspace_root(&app, &state)?;
    let ws_dir = ws_root.join(&id);
    if !is_path_inside(&ws_root, &ws_dir) {
        return Err(AppError::Other("Invalid workspace id".into()));
    }
    let archive_root = archive_root(&app, &state)?;
    let archive_dir = archive_root.join(&id);
    if archive_dir.exists() {
        return Err(AppError::Other(
            "A kept copy of this workspace already exists".into(),
        ));
    }
    std::fs::create_dir_all(&archive_root)?;
    if ws_dir.exists() {
        std::fs::rename(&ws_dir, &archive_dir)?;
    }

    ws.archived_at = Some(chrono::Utc::now().to_rfc3339());
    save_workspace_registry(&app, &state, &registry)?;
    Ok(())
}

/// Deleted local workspaces whose files are still kept and can be restored.
#[tauri::command]
#[specta::specta]
pub(crate) fn workspace_archived_list(
    app: AppHandle,
    state: State<'_, AppState>,
) -> Result<Vec<WorkspaceInfo>, AppError> {
    let _ = purge_expired_archives(&app, &state);
    let root = archive_root(&app, &state)?;
    Ok(load_workspace_registry(&app, &state)?
        .into_iter()
        .filter(|w| w.archived_at.is_some() && root.join(&w.id).exists())
        .collect())
}

/// Put a deleted local workspace's files back. The user stays where they are.
#[tauri::command]
#[specta::specta]
pub(crate) fn workspace_restore(
    app: AppHandle,
    state: State<'_, AppState>,
    id: String,
) -> Result<(), AppError> {
    if id != DEFAULT_WORKSPACE_ID {
        validate_workspace_id(&id)?;
    }
    let mut registry = load_workspace_registry(&app, &state)?;
    let ws = registry
        .iter_mut()
        .find(|w| w.id == id)
        .ok_or_else(|| AppError::Other(format!("Workspace not found: {id}")))?;
    if ws.archived_at.is_none() {
        return Err(AppError::Other("Workspace is not deleted".into()));
    }

    let ws_root = workspace_root(&app, &state)?;
    let ws_dir = ws_root.join(&id);
    if !is_path_inside(&ws_root, &ws_dir) {
        return Err(AppError::Other("Invalid workspace id".into()));
    }
    let archive_dir = archive_root(&app, &state)?.join(&id);
    if !archive_dir.exists() {
        return Err(AppError::Other(
            "The kept copy of this workspace has expired".into(),
        ));
    }
    if ws_dir.exists() {
        return Err(AppError::Other(format!(
            "Workspace directory already exists: {id}"
        )));
    }
    std::fs::rename(&archive_dir, &ws_dir)?;

    ws.archived_at = None;
    save_workspace_registry(&app, &state, &registry)?;
    Ok(())
}

/// Workspaces whose notes were already copied into an account workspace. Read
/// once per sign-in so the same local notes never land in a second workspace.
#[tauri::command]
#[specta::specta]
pub(crate) fn workspace_notes_copied(
    app: AppHandle,
    state: State<'_, AppState>,
    id: String,
) -> Result<bool, AppError> {
    local_notes_copied(&app, &state, &id)
}

/// Whether this workspace's copy was already repaired, so the merge runs once.
#[tauri::command]
#[specta::specta]
pub(crate) fn workspace_deleted_note_ids(
    app: AppHandle,
    state: State<'_, AppState>,
    id: String,
) -> Result<Vec<String>, AppError> {
    let workspace_id = if id.trim().is_empty() {
        current_workspace_id(&app, &state)?
    } else {
        id
    };
    let pool = data_pool(&app, &state)?;
    crate::db::deleted_note_ids(&pool, &workspace_id)
}

#[tauri::command]
#[specta::specta]
pub(crate) fn workspace_notes_merged(
    app: AppHandle,
    state: State<'_, AppState>,
    id: String,
) -> Result<bool, AppError> {
    local_notes_merged(&app, &state, &id)
}

#[tauri::command]
#[specta::specta]
pub(crate) fn workspace_mark_notes_merged(
    app: AppHandle,
    state: State<'_, AppState>,
    id: String,
) -> Result<(), AppError> {
    mark_local_notes_merged(&app, &state, &id)
}

#[tauri::command]
#[specta::specta]
pub(crate) fn workspace_mark_notes_copied(
    app: AppHandle,
    state: State<'_, AppState>,
    id: String,
) -> Result<(), AppError> {
    mark_local_notes_copied(&app, &state, &id)
}

fn archive_root(app: &AppHandle, state: &AppState) -> Result<std::path::PathBuf, AppError> {
    Ok(app_storage_dir(app, state)?.join(WORKSPACES_ARCHIVE_DIR))
}

/// A deleted workspace is listed and switchable only while its files are kept.
fn visible_workspaces(app: &AppHandle, state: &AppState) -> Result<Vec<WorkspaceInfo>, AppError> {
    let _ = purge_expired_archives(app, state);
    let active = current_workspace_id(app, state).unwrap_or_default();
    let root = workspace_root(app, state)?;
    Ok(load_workspace_registry(app, state)?
        .into_iter()
        .filter(|w| w.archived_at.is_none())
        // Every install bootstraps an empty local "Default". Listing it on a
        // device that only uses cloud puts a dead row in the switcher; keep it
        // when it holds notes or is the workspace the user is looking at.
        .filter(|w| {
            w.cloud_sync
                || w.id == active
                || crate::db::workspace_has_notes(&root.join(&w.id).join("data.db"))
        })
        .collect())
}

/// True once a kept copy has outlived the restore window. An unreadable
/// timestamp counts as fresh: keeping data is safer than deleting it.
fn archive_expired(archived_at: &str, now: chrono::DateTime<chrono::Utc>) -> bool {
    match chrono::DateTime::parse_from_rfc3339(archived_at) {
        Ok(at) => {
            now.signed_duration_since(at.with_timezone(&chrono::Utc))
                >= chrono::Duration::days(WORKSPACE_ARCHIVE_RETENTION_DAYS)
        }
        Err(_) => false,
    }
}

/// Erase copies past the restore window. A failed delete keeps its row, so the
/// next run retries instead of orphaning the files.
fn purge_expired_archives(app: &AppHandle, state: &AppState) -> Result<(), AppError> {
    let registry = load_workspace_registry(app, state)?;
    if !registry.iter().any(|w| w.archived_at.is_some()) {
        return Ok(());
    }
    let now = chrono::Utc::now();
    let root = archive_root(app, state)?;
    let mut purged = Vec::new();
    for ws in &registry {
        let expired = ws
            .archived_at
            .as_deref()
            .is_some_and(|at| archive_expired(at, now));
        if !expired {
            continue;
        }
        let dir = root.join(&ws.id);
        if dir.exists() && std::fs::remove_dir_all(&dir).is_err() {
            continue;
        }
        purged.push(ws.id.clone());
    }
    if purged.is_empty() {
        return Ok(());
    }
    // The default workspace keeps its row: dropping it makes bootstrap create a
    // fresh, empty "Default" at the next launch.
    let mut registry = registry;
    registry.retain(|w| w.id == DEFAULT_WORKSPACE_ID || !purged.contains(&w.id));
    save_workspace_registry(app, state, &registry)
}

fn slugify(name: &str) -> String {
    let slug: String = name
        .chars()
        .map(|c| {
            if c.is_ascii_alphanumeric() {
                c.to_ascii_lowercase()
            } else {
                '-'
            }
        })
        .collect();
    // Collapse consecutive dashes and trim leading/trailing dashes
    let mut result = String::with_capacity(slug.len());
    let mut prev_dash = false;
    for c in slug.chars() {
        if c == '-' {
            if !prev_dash && !result.is_empty() {
                result.push(c);
            }
            prev_dash = true;
        } else {
            result.push(c);
            prev_dash = false;
        }
    }
    if result.is_empty() {
        "workspace".to_string()
    } else {
        result
    }
}

pub(crate) fn validate_workspace_id(id: &str) -> Result<(), AppError> {
    if id.is_empty() || id == DEFAULT_WORKSPACE_ID {
        return Err(AppError::Other("Invalid workspace id".into()));
    }
    if id.contains('/') || id.contains('\\') || id.contains('\0') {
        return Err(AppError::Other("Invalid workspace id".into()));
    }
    if id.contains("..") || id.starts_with('.') || id.ends_with('.') {
        return Err(AppError::Other("Invalid workspace id".into()));
    }
    if !id
        .chars()
        .all(|c| c.is_ascii_alphanumeric() || c == '-' || c == '_')
    {
        return Err(AppError::Other("Invalid workspace id".into()));
    }
    Ok(())
}

fn unique_id(app: &AppHandle, state: &AppState, slug: &str) -> Result<String, AppError> {
    let registry = load_workspace_registry(app, state)?;
    let existing: Vec<&str> = registry.iter().map(|w| w.id.as_str()).collect();
    if !existing.contains(&slug) {
        return Ok(slug.to_string());
    }
    for i in 2..1000 {
        let candidate = format!("{slug}-{i}");
        if !existing.contains(&candidate.as_str()) {
            return Ok(candidate);
        }
    }
    Err(AppError::Other(
        "Too many workspaces with similar names".into(),
    ))
}

/// Settings that choose where a workspace reads and writes synced data. They are
/// never copied between workspaces: an inherited folder makes the new workspace
/// ingest another account's notes and push them to its own cloud workspace.
fn is_sync_routing_setting(key: &str) -> bool {
    key == "syncPath"
        || key == "syncParentFolderPath"
        || key == "syncTransport"
        || key.starts_with("sync:")
}

#[cfg(test)]
mod tests {
    use super::{
        archive_expired, diff_note_refs, is_sync_routing_setting, workspace_notes_from_snapshot,
        WorkspaceNoteRef,
    };

    fn note(id: &str, title: &str) -> WorkspaceNoteRef {
        WorkspaceNoteRef {
            id: id.to_string(),
            title: title.to_string(),
        }
    }

    #[test]
    fn workspace_notes_decode_meta_strings_without_quotes() {
        let doc = y_octo::Doc::new();
        let mut notes_map = doc.get_or_create_map("notes").unwrap();
        let mut entry = doc.create_map().unwrap();
        entry
            .insert("id".to_string(), "_MKahVzXOFALtPs9WMGcN")
            .unwrap();
        entry
            .insert("title".to_string(), "E local preexisting note")
            .unwrap();
        notes_map.insert("fallback-key".to_string(), entry).unwrap();
        let snapshot = doc.encode_update_v1().unwrap();

        let notes = workspace_notes_from_snapshot(&snapshot);

        assert_eq!(notes.len(), 1);
        assert_eq!(notes[0].id, "_MKahVzXOFALtPs9WMGcN");
        assert_eq!(notes[0].title, "E local preexisting note");
    }

    #[test]
    fn divergence_is_by_id_and_never_by_title() {
        // The same note renamed on one side is still the same note: a repair
        // that moved it would duplicate it under a second title.
        let local = vec![note("n1", "Renamed here"), note("n2", "Only here")];
        let cloud = vec![note("n1", "Renamed there"), note("n3", "Only there")];

        let (local_only, cloud_only, shared) = diff_note_refs(&local, &cloud);

        assert_eq!(shared, 1);
        assert_eq!(
            local_only.iter().map(|n| n.id.as_str()).collect::<Vec<_>>(),
            vec!["n2"]
        );
        assert_eq!(
            cloud_only.iter().map(|n| n.id.as_str()).collect::<Vec<_>>(),
            vec!["n3"]
        );
    }

    #[test]
    fn an_identical_pair_reports_no_divergence() {
        let local = vec![note("n1", "A"), note("n2", "B")];
        let (local_only, cloud_only, shared) = diff_note_refs(&local, &local.clone());
        assert!(local_only.is_empty());
        assert!(cloud_only.is_empty());
        assert_eq!(shared, 2);
    }

    #[test]
    fn one_empty_side_reports_every_note_of_the_other() {
        let local = vec![note("n1", "A")];
        let (local_only, cloud_only, shared) = diff_note_refs(&local, &[]);
        assert_eq!(local_only.len(), 1);
        assert!(cloud_only.is_empty());
        assert_eq!(shared, 0);
    }

    #[test]
    fn kept_copy_expires_after_ten_days() {
        let now = chrono::DateTime::parse_from_rfc3339("2026-10-24T00:00:00Z")
            .unwrap()
            .with_timezone(&chrono::Utc);
        assert!(!archive_expired("2026-10-20T00:00:00Z", now));
        assert!(archive_expired("2026-10-13T23:00:00Z", now));
        // Unreadable dates keep the copy instead of deleting it.
        assert!(!archive_expired("not a date", now));
    }

    #[test]
    fn sync_routing_settings_are_not_copyable() {
        assert!(is_sync_routing_setting("syncPath"));
        assert!(is_sync_routing_setting("syncParentFolderPath"));
        assert!(is_sync_routing_setting("syncTransport"));
        assert!(is_sync_routing_setting("sync:local:folder"));
        assert!(!is_sync_routing_setting("theme"));
        assert!(!is_sync_routing_setting("selectedFont"));
        assert!(!is_sync_routing_setting("default-path"));
    }
}
