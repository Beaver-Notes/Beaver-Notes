use std::collections::{HashMap, HashSet};

use serde::{Deserialize, Serialize};
use serde_json::Value;
use specta::Type;
use tauri::{AppHandle, State};

use crate::db::{db_set, DbPool};
use crate::retrieval::{
    load_snapshot, retrieval_clear, save_snapshot, FtsIndex, SearchDoc, SearchQueryParams,
    SearchResult,
};
use crate::shared::{AppError, AppState, current_app_key, data_pool, kv_encryption_key, RawJson};

/// KV key under which the id -> updated_at signature map is persisted.
const SIGNATURES_KEY: &str = "_index:signatures";

/// Lock guard shared by all four commands: fail closed before touching the
/// index or disk.
fn require_key(state: &AppState) -> Result<[u8; 32], AppError> {
    current_app_key(state)?.ok_or(AppError::EncryptionLocked)
}

/// Persist the v2 search snapshot plus the plain JSON signature map under the
/// same encrypted KV key, so JS signature reconciliation survives restarts.
fn persist_snapshot(
    pool: &DbPool,
    state: &AppState,
    docs: &[SearchDoc],
    signatures: &HashMap<String, i64>,
) -> Result<(), AppError> {
    save_snapshot(pool, state, docs)?;
    let enc_key = kv_encryption_key(state)?.ok_or(AppError::EncryptionLocked)?;
    let json = serde_json::to_string(signatures)
        .map_err(|e| AppError::Other(format!("signatures serialize: {e}")))?;
    db_set(pool, SIGNATURES_KEY, &json, Some(enc_key))
}

/// Read-only search. Never mutates state. Returns an empty vec when the vault
/// is unlocked but the index was never built (or was cleared by lock).
pub(crate) fn search_query_inner(
    state: &AppState,
    params: SearchQueryParams,
) -> Result<Vec<SearchResult>, AppError> {
    require_key(state)?;
    let rs = state
        .retrieval
        .lock()
        .expect("retrieval state lock must not be poisoned");
    match &rs.index {
        Some(index) => index
            .query(&params, &HashSet::new())
            .map_err(|e| AppError::Other(e.to_string())),
        None => Ok(vec![]),
    }
}

#[tauri::command]
#[specta::specta]
pub(crate) fn search_query(
    state: State<'_, AppState>,
    params: SearchQueryParams,
) -> Result<Vec<SearchResult>, AppError> {
    search_query_inner(state.inner(), params)
}

/// Clear + rebuild the in-memory index from `docs`; when `docs` is empty fall
/// back to the persisted snapshot (cold start). Locked docs are dropped from
/// the index and never cached in `docs`/`signatures`. Idempotent: always
/// re-persists snapshot + signatures.
pub(crate) fn rebuild_inner(
    pool: DbPool,
    state: &AppState,
    docs: Vec<SearchDoc>,
) -> Result<(), AppError> {
    require_key(state)?;
    retrieval_clear(state);

    let mut index = FtsIndex::new().map_err(|e| AppError::Other(e.to_string()))?;
    let mut kept: Vec<SearchDoc> = Vec::new();
    let mut signatures: HashMap<String, i64> = HashMap::new();

    let source = if docs.is_empty() {
        match load_snapshot(&pool, state)? {
            Some(docs) => docs,
            None => Vec::new(),
        }
    } else {
        docs
    };

    for doc in source {
        if doc.locked {
            // A locked note is not searchable: drop it from the index and
            // never cache it in docs/signatures.
            let _ = index.remove(&doc.id);
            continue;
        }
        index
            .upsert(&doc)
            .map_err(|e| AppError::Other(e.to_string()))?;
        signatures.insert(doc.id.clone(), doc.updated_at);
        kept.push(doc);
    }

    let mut rs = state
        .retrieval
        .lock()
        .expect("retrieval state lock must not be poisoned");
    rs.index = Some(index);
    rs.docs = kept.into_iter().map(|doc| (doc.id.clone(), doc)).collect();
    rs.signatures = signatures.clone();
    let docs: Vec<SearchDoc> = rs.docs.values().cloned().collect();
    let signatures = rs.signatures.clone();
    drop(rs);

    persist_snapshot(&pool, state, &docs, &signatures)
}

/// Upsert one doc into the index, docs map and signatures map; locked docs are
/// removed from the index and never cached. Creates an empty index when the
/// vault has not been rebuilt yet.
pub(crate) fn upsert_inner(
    pool: DbPool,
    state: &AppState,
    doc: SearchDoc,
) -> Result<(), AppError> {
    require_key(state)?;
    let mut rs = state
        .retrieval
        .lock()
        .expect("retrieval state lock must not be poisoned");
    let index = match rs.index.as_mut() {
        Some(index) => index,
        None => {
            let new_index = FtsIndex::new().map_err(|e| AppError::Other(e.to_string()))?;
            rs.index = Some(new_index);
            rs.index.as_mut().expect("just inserted")
        }
    };

    if doc.locked {
        index
            .remove(&doc.id)
            .map_err(|e| AppError::Other(e.to_string()))?;
    } else {
        index
            .upsert(&doc)
            .map_err(|e| AppError::Other(e.to_string()))?;
        rs.docs.insert(doc.id.clone(), doc.clone());
        rs.signatures.insert(doc.id.clone(), doc.updated_at);
    }

    let docs: Vec<SearchDoc> = rs.docs.values().cloned().collect();
    let signatures = rs.signatures.clone();
    drop(rs);

    persist_snapshot(&pool, state, &docs, &signatures)
}

#[tauri::command]
#[specta::specta]
pub(crate) async fn retrieval_upsert(
    app: AppHandle,
    state: State<'_, AppState>,
    doc: SearchDoc,
) -> Result<(), AppError> {
    let pool = data_pool(&app, &state)?;
    upsert_inner(pool, state.inner(), doc)
}

/// Remove one doc from the index, docs map and signatures map; re-persist.
pub(crate) fn remove_inner(
    pool: DbPool,
    state: &AppState,
    id: String,
) -> Result<(), AppError> {
    require_key(state)?;
    let mut rs = state
        .retrieval
        .lock()
        .expect("retrieval state lock must not be poisoned");
    if let Some(index) = rs.index.as_mut() {
        index
            .remove(&id)
            .map_err(|e| AppError::Other(e.to_string()))?;
    }
    rs.docs.remove(&id);
    rs.signatures.remove(&id);
    let docs: Vec<SearchDoc> = rs.docs.values().cloned().collect();
    let signatures = rs.signatures.clone();
    drop(rs);

    persist_snapshot(&pool, state, &docs, &signatures)
}

#[tauri::command]
#[specta::specta]
pub(crate) async fn retrieval_remove(
    app: AppHandle,
    state: State<'_, AppState>,
    id: String,
) -> Result<(), AppError> {
    let pool = data_pool(&app, &state)?;
    remove_inner(pool, state.inner(), id)
}

#[tauri::command]
#[specta::specta]
pub(crate) async fn retrieval_rebuild(
    app: AppHandle,
    state: State<'_, AppState>,
    docs: Vec<SearchDoc>,
) -> Result<(), AppError> {
    let pool = data_pool(&app, &state)?;
    rebuild_inner(pool, state.inner(), docs)
}

/// JSON-RPC 2.0 error envelope.
#[derive(Debug, Clone, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub(crate) struct JsonRpcError {
    code: i32,
    message: String,
}

/// JSON-RPC 2.0 response envelope. Exactly one of `result`/`error` is set.
#[derive(Debug, Clone, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub(crate) struct JsonRpcResponse {
    jsonrpc: String,
    id: RawJson,
    #[serde(skip_serializing_if = "Option::is_none")]
    result: Option<RawJson>,
    #[serde(skip_serializing_if = "Option::is_none")]
    error: Option<JsonRpcError>,
}

fn jsonrpc(id: Value, result: Value) -> JsonRpcResponse {
    JsonRpcResponse {
        jsonrpc: "2.0".into(),
        id: RawJson(id),
        result: Some(RawJson(result)),
        error: None,
    }
}

fn jsonrpc_error(id: Value, code: i32, message: impl Into<String>) -> JsonRpcResponse {
    JsonRpcResponse {
        jsonrpc: "2.0".into(),
        id: RawJson(id),
        result: None,
        error: Some(JsonRpcError {
            code,
            message: message.into(),
        }),
    }
}

/// Maximum `limit` the MCP `search_notes` tool accepts.
const MCP_SEARCH_NOTES_LIMIT: usize = 100;

/// MCP tool names in the allow-list.
const MCP_TOOL_SEARCH_NOTES: &str = "search_notes";
const MCP_TOOL_GET_NOTE: &str = "get_note";

pub(crate) fn mcp_dispatch_inner(
    state: &AppState,
    method: String,
    params: RawJson,
) -> Result<JsonRpcResponse, AppError> {
    let value = params.0;
    let id = value.get("id").cloned().unwrap_or(Value::Null);

    match method.as_str() {
        "tools/list" => Ok(jsonrpc(
            id,
            serde_json::json!({
                "tools": [
                    {
                        "name": MCP_TOOL_SEARCH_NOTES,
                        "description": "Search indexed notes by prefix query.",
                        "inputSchema": {
                            "type": "object",
                            "properties": {
                                "query": { "type": "string" },
                                "limit": { "type": "integer", "maximum": 100 }
                            },
                            "required": ["query"]
                        }
                    },
                    {
                        "name": MCP_TOOL_GET_NOTE,
                        "description": "Get a single indexed note by id.",
                        "inputSchema": {
                            "type": "object",
                            "properties": {
                                "id": { "type": "string" }
                            },
                            "required": ["id"]
                        }
                    },
                ]
            }),
        )),
        "tools/call" => {
            let name = value
                .get("name")
                .and_then(|v| v.as_str())
                .ok_or_else(|| AppError::Other("missing tool name".into()))?;
            let arguments = value.get("arguments").cloned().unwrap_or(Value::Null);
            match name {
                MCP_TOOL_SEARCH_NOTES => mcp_search_notes(state, id, arguments),
                MCP_TOOL_GET_NOTE => mcp_get_note(state, id, arguments),
                _ => Ok(jsonrpc_error(id, -32601, "method not found")),
            }
        }
        _ => Ok(jsonrpc_error(id, -32601, "method not found")),
    }
}

fn mcp_search_notes(
    state: &AppState,
    id: Value,
    arguments: Value,
) -> Result<JsonRpcResponse, AppError> {
    require_key(state)?;
    let query = arguments
        .get("query")
        .and_then(|v| v.as_str())
        .ok_or_else(|| AppError::Other("missing query".into()))?;
    let limit = arguments
        .get("limit")
        .and_then(|v| v.as_u64())
        .unwrap_or(10)
        .clamp(1, MCP_SEARCH_NOTES_LIMIT as u64) as usize;

    let rs = state
        .retrieval
        .lock()
        .expect("retrieval state lock must not be poisoned");
    let results = match &rs.index {
        Some(index) => {
            let params = SearchQueryParams {
                query: query.into(),
                label: None,
                folder_id: None,
                limit,
            };
            index
                .query(&params, &HashSet::new())
                .map_err(|e| AppError::Other(e.to_string()))?
        }
        None => vec![],
    };
    drop(rs);

    Ok(jsonrpc(id, serde_json::json!({ "content": results })))
}

fn mcp_get_note(
    state: &AppState,
    id: Value,
    arguments: Value,
) -> Result<JsonRpcResponse, AppError> {
    require_key(state)?;
    let note_id = arguments
        .get("id")
        .and_then(|v| v.as_str())
        .ok_or_else(|| AppError::Other("missing id".into()))?;

    let rs = state
        .retrieval
        .lock()
        .expect("retrieval state lock must not be poisoned");
    if rs.index.is_none() {
        drop(rs);
        return Ok(jsonrpc_error(id, -32602, "index not built"));
    }
    let doc = rs.docs.get(note_id).cloned();
    drop(rs);

    match doc {
        Some(doc) => Ok(jsonrpc(id, serde_json::json!({ "content": doc }))),
        None => Ok(jsonrpc_error(id, -32602, "note not found")),
    }
}

#[tauri::command]
#[specta::specta]
pub(crate) fn mcp_dispatch(
    state: State<'_, AppState>,
    method: String,
    params: RawJson,
) -> Result<JsonRpcResponse, AppError> {
    mcp_dispatch_inner(state.inner(), method, params)
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::db::db_get;
    use std::sync::Mutex;
    use r2d2::Pool;
    use r2d2_sqlite::SqliteConnectionManager;
    use std::path::PathBuf;
    use std::sync::atomic::{AtomicUsize, Ordering};

    static NEXT_DB: AtomicUsize = AtomicUsize::new(0);

    fn test_state_and_pool() -> (AppState, DbPool, PathBuf) {
        let path = std::env::temp_dir().join(format!(
            "retrieval_cmd_test_{}.db",
            NEXT_DB.fetch_add(1, Ordering::Relaxed)
        ));
        let manager = SqliteConnectionManager::file(&path);
        let pool = Pool::new(manager).unwrap();
        pool.get()
            .unwrap()
            .execute_batch(
                "DROP TABLE IF EXISTS kv; CREATE TABLE kv (key TEXT PRIMARY KEY NOT NULL, value TEXT NOT NULL)",
            )
            .unwrap();
        let mut state = AppState::new(PathBuf::from("/tmp"), PathBuf::from("/tmp"), None);
        state.db.data = Mutex::new(Some(pool.clone()));
        state
            .crypto
            .session
            .write()
            .unwrap()
            .app_data_key = Some([42u8; 32]);
        state.crypto.session.write().unwrap().active = true;
        (state, pool, path)
    }

    fn doc(id: &str, title: &str, body: &str, locked: bool) -> SearchDoc {
        SearchDoc {
            id: id.to_string(),
            title: title.to_string(),
            body: body.to_string(),
            labels: vec![],
            folder_id: None,
            updated_at: 1,
            locked,
        }
    }

    fn params(query: &str) -> SearchQueryParams {
        SearchQueryParams {
            query: query.into(),
            label: None,
            folder_id: None,
            limit: 10,
        }
    }

    #[test]
    fn search_query_rejects_when_locked() {
        let state = AppState::new(PathBuf::from("/tmp"), PathBuf::from("/tmp"), None);
        let err = search_query_inner(&state, params("hello")).unwrap_err();
        assert!(matches!(err, AppError::EncryptionLocked));
    }

    #[test]
    fn rebuild_upsert_remove_round_trip() {
        let (state, pool, path) = test_state_and_pool();

        rebuild_inner(
            pool.clone(),
            &state,
            vec![doc("n1", "First note", "alpha beta query term", false)],
        )
        .unwrap();

        let hits = search_query_inner(&state, params("query term")).unwrap();
        assert_eq!(hits.len(), 1);
        assert_eq!(hits[0].id, "n1");

        upsert_inner(pool.clone(), &state, doc("n2", "Second", "gamma delta", false)).unwrap();
        let hits = search_query_inner(&state, params("gamma")).unwrap();
        assert_eq!(hits.len(), 1);
        assert_eq!(hits[0].id, "n2");

        remove_inner(pool.clone(), &state, "n1".into()).unwrap();
        let hits = search_query_inner(&state, params("alpha beta")).unwrap();
        assert!(hits.is_empty(), "removed doc must not be found");
        let hits = search_query_inner(&state, params("gamma")).unwrap();
        assert_eq!(hits.len(), 1);

        // Persisted snapshot and signatures survive a simulated JS restart.
        let loaded = load_snapshot(&pool, &state).unwrap().unwrap();
        assert_eq!(loaded.len(), 1);
        assert_eq!(loaded[0].id, "n2");
        let key = kv_encryption_key(&state).unwrap().unwrap();
        let sigs_json = db_get(&pool, SIGNATURES_KEY, Some(key)).unwrap().unwrap();
        let sigs: HashMap<String, i64> = serde_json::from_str(&sigs_json).unwrap();
        assert_eq!(sigs.get("n2"), Some(&1));
        assert!(!sigs.contains_key("n1"));
        let _ = std::fs::remove_file(&path);
    }

    #[test]
    fn locked_doc_never_indexed_or_cached() {
        let (state, pool, path) = test_state_and_pool();
        upsert_inner(pool.clone(), &state, doc("l1", "Secret", "classified", true)).unwrap();
        let hits = search_query_inner(&state, params("classified")).unwrap();
        assert!(hits.is_empty());
        let rs = state.retrieval.lock().expect("lock not poisoned");
        assert!(!rs.docs.contains_key("l1"));
        assert!(!rs.signatures.contains_key("l1"));
        let _ = std::fs::remove_file(&path);
    }

    #[test]
    fn rebuild_empty_without_snapshot_persists_empty_snapshot() {
        let (state, pool, path) = test_state_and_pool();
        rebuild_inner(pool.clone(), &state, vec![]).unwrap();
        let rs = state.retrieval.lock().expect("lock not poisoned");
        assert!(rs.index.is_some());
        assert!(rs.docs.is_empty());
        assert!(rs.signatures.is_empty());
        let loaded = load_snapshot(&pool, &state).unwrap().unwrap();
        assert!(loaded.is_empty());
        let _ = std::fs::remove_file(&path);
    }

    #[test]
    fn mcp_tools_list_returns_both_tools() {
        let state = AppState::new(PathBuf::from("/tmp"), PathBuf::from("/tmp"), None);
        let resp = mcp_dispatch_inner(
            &state,
            "tools/list".into(),
            RawJson(serde_json::json!({ "id": 1 })),
        )
        .unwrap();
        let result = resp.result.expect("tools/list must return a result");
        let tools = result
            .0
            .get("tools")
            .expect("tools key")
            .as_array()
            .expect("tools array");
        let names: Vec<&str> = tools
            .iter()
            .filter_map(|t| t.get("name").and_then(|v| v.as_str()))
            .collect();
        assert_eq!(names.len(), 2);
        assert!(names.contains(&"search_notes"));
        assert!(names.contains(&"get_note"));
    }

    #[test]
    fn mcp_unknown_method_returns_error() {
        let state = AppState::new(PathBuf::from("/tmp"), PathBuf::from("/tmp"), None);
        let resp = mcp_dispatch_inner(
            &state,
            "tools/unknown".into(),
            RawJson(serde_json::json!({ "id": 2 })),
        )
        .unwrap();
        let err = resp.error.expect("unknown method must return an error");
        assert_eq!(err.code, -32601);
        assert_eq!(err.message, "method not found");
    }

    #[test]
    fn mcp_search_notes_locked_returns_error() {
        let state = AppState::new(PathBuf::from("/tmp"), PathBuf::from("/tmp"), None);
        let err = mcp_dispatch_inner(
            &state,
            "tools/call".into(),
            RawJson(serde_json::json!({
                "id": 3,
                "name": "search_notes",
                "arguments": { "query": "hello", "limit": 10 }
            })),
        )
        .unwrap_err();
        assert!(matches!(err, AppError::EncryptionLocked));
    }

    #[test]
    fn mcp_search_notes_empty_returns_empty() {
        let (state, _pool, _path) = test_state_and_pool();
        let resp = mcp_dispatch_inner(
            &state,
            "tools/call".into(),
            RawJson(serde_json::json!({
                "id": 4,
                "name": "search_notes",
                "arguments": { "query": "anything" }
            })),
        )
        .unwrap();
        let result = resp.result.expect("empty search must return a result");
        let content = result.0.get("content").expect("content key");
        assert!(content.as_array().expect("content array").is_empty());
    }

    #[test]
    fn mcp_search_notes_prefix_returns_results() {
        let (state, pool, path) = test_state_and_pool();
        rebuild_inner(
            pool.clone(),
            &state,
            vec![
                doc("n1", "First note", "alpha beta query term", false),
                doc("n2", "Second note", "gamma delta", false),
            ],
        )
        .unwrap();

        let resp = mcp_dispatch_inner(
            &state,
            "tools/call".into(),
            RawJson(serde_json::json!({
                "id": 5,
                "name": "search_notes",
                "arguments": { "query": "gamma", "limit": 100 }
            })),
        )
        .unwrap();
        let result = resp.result.expect("prefix search must return a result");
        let content = result.0.get("content").expect("content key");
        let hits = content.as_array().expect("content array");
        assert_eq!(hits.len(), 1);
        assert_eq!(hits[0].get("id").and_then(|v| v.as_str()), Some("n2"));

        // Limit is clamped to the max.
        let resp = mcp_dispatch_inner(
            &state,
            "tools/call".into(),
            RawJson(serde_json::json!({
                "id": 6,
                "name": "search_notes",
                "arguments": { "query": "alpha", "limit": 999 }
            })),
        )
        .unwrap();
        let result = resp.result.expect("clamped search must return a result");
        let content = result.0.get("content").expect("content key");
        assert!(content.as_array().expect("content array").len() <= MCP_SEARCH_NOTES_LIMIT);

        let _ = std::fs::remove_file(&path);
    }

    #[test]
    fn mcp_get_note_locked_returns_error() {
        let state = AppState::new(PathBuf::from("/tmp"), PathBuf::from("/tmp"), None);
        let err = mcp_dispatch_inner(
            &state,
            "tools/call".into(),
            RawJson(serde_json::json!({
                "id": 7,
                "name": "get_note",
                "arguments": { "id": "n1" }
            })),
        )
        .unwrap_err();
        assert!(matches!(err, AppError::EncryptionLocked));
    }

    #[test]
    fn mcp_get_note_no_index_returns_error() {
        let (state, _pool, _path) = test_state_and_pool();
        let resp = mcp_dispatch_inner(
            &state,
            "tools/call".into(),
            RawJson(serde_json::json!({
                "id": 8,
                "name": "get_note",
                "arguments": { "id": "n1" }
            })),
        )
        .unwrap();
        let err = resp.error.expect("no-index get_note must return an error");
        assert_eq!(err.code, -32602);
    }

    #[test]
    fn mcp_get_note_missing_returns_error() {
        let (state, pool, path) = test_state_and_pool();
        rebuild_inner(
            pool.clone(),
            &state,
            vec![doc("n1", "First note", "alpha beta query term", false)],
        )
        .unwrap();

        let resp = mcp_dispatch_inner(
            &state,
            "tools/call".into(),
            RawJson(serde_json::json!({
                "id": 9,
                "name": "get_note",
                "arguments": { "id": "missing" }
            })),
        )
        .unwrap();
        let err = resp.error.expect("missing note must return an error");
        assert_eq!(err.code, -32602);
        assert_eq!(err.message, "note not found");

        let _ = std::fs::remove_file(&path);
    }

    #[test]
    fn mcp_get_note_found_returns_doc() {
        let (state, pool, path) = test_state_and_pool();
        rebuild_inner(
            pool.clone(),
            &state,
            vec![doc("n1", "First note", "alpha beta query term", false)],
        )
        .unwrap();

        let resp = mcp_dispatch_inner(
            &state,
            "tools/call".into(),
            RawJson(serde_json::json!({
                "id": 10,
                "name": "get_note",
                "arguments": { "id": "n1" }
            })),
        )
        .unwrap();
        let result = resp.result.expect("found get_note must return a result");
        let content = result.0.get("content").expect("content key");
        assert_eq!(content.get("id").and_then(|v| v.as_str()), Some("n1"));
        assert_eq!(content.get("title").and_then(|v| v.as_str()), Some("First note"));

        let _ = std::fs::remove_file(&path);
    }
}
