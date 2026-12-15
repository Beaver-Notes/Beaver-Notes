use std::collections::HashSet;

use serde::{Deserialize, Serialize};
use serde_json::Value;
use specta::Type;
use tauri::{AppHandle, State};

use crate::db::DbPool;
use crate::retrieval::{
    best_chunk, delete_doc, load_snapshot, note_chunks, retrieval_clear, save_all, save_doc,
    FtsIndex, SearchDoc, SearchQueryParams, SearchResult,
};
use crate::shared::{current_app_key, data_pool, AppError, AppState, RawJson};

/// Lock guard shared by all four commands: fail closed before touching the
/// index or disk.
fn require_key(state: &AppState) -> Result<[u8; 32], AppError> {
    current_app_key(state)?.ok_or(AppError::EncryptionLocked)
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
/// back to the persisted rows (cold start). Locked docs are dropped from the
/// index and never cached. Idempotent: always re-persists the corpus, one row
/// per note, and prunes rows for notes that are gone.
pub(crate) fn rebuild_inner(
    pool: DbPool,
    state: &AppState,
    docs: Vec<SearchDoc>,
) -> Result<(), AppError> {
    require_key(state)?;
    retrieval_clear(state);

    let mut index = FtsIndex::new().map_err(|e| AppError::Other(e.to_string()))?;
    let mut kept: Vec<SearchDoc> = Vec::new();

    let source = if docs.is_empty() {
        load_snapshot(&pool, state)?.unwrap_or_default()
    } else {
        docs
    };

    for doc in source {
        if doc.locked {
            // A locked note is not searchable: drop it from the index and
            // never cache it.
            let _ = index.remove(&doc.id);
            continue;
        }
        index
            .upsert(&doc)
            .map_err(|e| AppError::Other(e.to_string()))?;
        kept.push(doc);
    }

    // One row per note: a rebuild is the only pass that rewrites the corpus.
    // Persisted first, so a failed write leaves the in-memory index built from
    // the previous rows rather than claiming a corpus that is not on disk.
    save_all(&pool, state, &kept)?;

    let mut rs = state
        .retrieval
        .lock()
        .expect("retrieval state lock must not be poisoned");
    rs.index = Some(index);

    Ok(())
}

/// Upsert one doc into the index and docs map, and write its row; locked docs are
/// removed from the index and never cached. Creates an empty index when the
/// vault has not been rebuilt yet.
pub(crate) fn upsert_inner(pool: DbPool, state: &AppState, doc: SearchDoc) -> Result<(), AppError> {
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
        drop(rs);
        // A note that became locked must stop being served *and* stop being
        // persisted: its row is dropped, not rewritten as a locked doc.
        return delete_doc(&pool, &doc.id);
    }

    index
        .upsert(&doc)
        .map_err(|e| AppError::Other(e.to_string()))?;
    drop(rs);

    // One small encrypted row per edit, instead of the whole corpus.
    save_doc(&pool, state, &doc)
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

/// Remove one doc from the index and docs map, and drop its row.
pub(crate) fn remove_inner(pool: DbPool, state: &AppState, id: String) -> Result<(), AppError> {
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
    drop(rs);

    delete_doc(&pool, &id)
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

/// MCP `tools/call` result: a single text content block holding the payload as
/// JSON, which is the shape an MCP host reads and the JS adapter parses
/// (`result.content[0].text`). Returning the bare payload here made every tool
/// call fail in the adapter.
fn mcp_text_content(payload: Value) -> Value {
    serde_json::json!({
        "content": [{ "type": "text", "text": payload.to_string() }]
    })
}

/// Maximum `limit` the MCP `search_notes` tool accepts.
const MCP_SEARCH_NOTES_LIMIT: usize = 100;

/// Caps for the passage surface: a citation, never a whole note. The caller
/// cannot raise them, so a prompt can never be filled with one long note.
const MCP_CHUNK_TEXT_LIMIT: usize = 2000;
const MCP_CHUNKS_LIMIT: usize = 8;
const MCP_CHUNKS_DEFAULT: usize = 4;
const MCP_CHUNKS_TOTAL_CHARS: usize = 8000;

/// MCP tool names in the allow-list.
const MCP_TOOL_SEARCH_NOTES: &str = "search_notes";
const MCP_TOOL_GET_NOTE: &str = "get_note";
const MCP_TOOL_GET_CHUNKS: &str = "get_chunks";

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
                                "labels": {
                                    "type": "array",
                                    "items": { "type": "string" },
                                    "description": "Only notes carrying every one of these labels."
                                },
                                "folderId": { "type": "string" },
                                "updatedAfter": { "type": "integer" },
                                "updatedBefore": { "type": "integer" },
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
                    {
                        "name": MCP_TOOL_GET_CHUNKS,
                        "description": "Get passages of one indexed note, for a citation.",
                        "inputSchema": {
                            "type": "object",
                            "properties": {
                                "id": { "type": "string" },
                                "limit": { "type": "integer", "maximum": 8 }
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
                MCP_TOOL_GET_CHUNKS => mcp_get_chunks(state, id, arguments),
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
    // Filters are optional and additive: an older caller that only sends
    // `query` gets exactly the results it got before.
    let labels: Vec<String> = arguments
        .get("labels")
        .and_then(|v| v.as_array())
        .map(|list| {
            list.iter()
                .filter_map(|v| v.as_str().map(str::to_owned))
                .collect()
        })
        .unwrap_or_default();
    let folder_id = arguments
        .get("folderId")
        .and_then(|v| v.as_str())
        .map(str::to_owned);
    let updated_after = arguments.get("updatedAfter").and_then(|v| v.as_i64());
    let updated_before = arguments.get("updatedBefore").and_then(|v| v.as_i64());

    let rs = state
        .retrieval
        .lock()
        .expect("retrieval state lock must not be poisoned");
    let hits = match &rs.index {
        Some(index) => {
            let params = SearchQueryParams {
                query: query.into(),
                labels: labels.clone(),
                folder_id: folder_id.clone(),
                updated_after,
                updated_before,
                limit,
                ..Default::default()
            };
            let results = index
                .query(&params, &HashSet::new())
                .map_err(|e| AppError::Other(e.to_string()))?;
            // A hit names a note, but an assistant has to quote a passage: pick
            // the best-matching passage of each note here, from the body the
            // state already holds, so the payload carries a citation instead of
            // the whole note. Bounded by `limit` hits.
            results
                .iter()
                .map(|r| {
                    let body = index.note_body(&r.id).ok().flatten().unwrap_or_default();
                    let chunk = best_chunk(&body, query);
                    serde_json::json!({
                        "noteId": r.id,
                        "title": r.title,
                        "labels": r.labels,
                        "folderId": r.folder_id,
                        "snippet": r.snippet,
                        "score": r.score,
                        "updatedAt": r.updated_at,
                        "chunkIndex": chunk.as_ref().map(|c| c.index).unwrap_or(0),
                        "offset": chunk.as_ref().map(|c| c.offset).unwrap_or(0),
                        "text": chunk
                            .map(|c| cap_chars(c.text, MCP_CHUNK_TEXT_LIMIT))
                            .unwrap_or_default(),
                    })
                })
                .collect::<Vec<Value>>()
        }
        None => Vec::new(),
    };
    drop(rs);

    Ok(jsonrpc(
        id,
        mcp_text_content(serde_json::json!({ "hits": hits })),
    ))
}

/// The passages of one note, for a citation that needs more than the single
/// passage `search_notes` returns. Bounded: `limit` passages, each capped at
/// [`MCP_CHUNK_TEXT_LIMIT`] chars and all of them at
/// [`MCP_CHUNKS_TOTAL_CHARS`], so a caller cannot pull a whole note by
/// asking for "all chunks".
fn mcp_get_chunks(
    state: &AppState,
    id: Value,
    arguments: Value,
) -> Result<JsonRpcResponse, AppError> {
    require_key(state)?;
    let note_id = arguments
        .get("id")
        .and_then(|v| v.as_str())
        .ok_or_else(|| AppError::Other("missing id".into()))?;
    let limit = arguments
        .get("limit")
        .and_then(|v| v.as_u64())
        .unwrap_or(MCP_CHUNKS_DEFAULT as u64)
        .clamp(1, MCP_CHUNKS_LIMIT as u64) as usize;

    let rs = state
        .retrieval
        .lock()
        .expect("retrieval state lock must not be poisoned");
    let body = match &rs.index {
        Some(index) => index
            .note_body(note_id)
            .map_err(|e| AppError::Other(e.to_string()))?,
        None => {
            drop(rs);
            return Ok(jsonrpc_error(id, -32602, "index not built"));
        }
    };
    drop(rs);
    let Some(body) = body else {
        return Ok(jsonrpc_error(id, -32602, "note not found"));
    };

    let mut budget = MCP_CHUNKS_TOTAL_CHARS;
    let mut passages: Vec<Value> = Vec::new();
    for chunk in note_chunks(&body) {
        if passages.len() >= limit || budget == 0 {
            break;
        }
        let text = cap_chars(chunk.text, MCP_CHUNK_TEXT_LIMIT.min(budget));
        if text.is_empty() {
            break;
        }
        budget = budget.saturating_sub(text.chars().count());
        passages.push(serde_json::json!({
            "index": chunk.index,
            "offset": chunk.offset,
            "text": text,
        }));
    }

    Ok(jsonrpc(
        id,
        mcp_text_content(serde_json::json!({
            "noteId": note_id,
            "chunks": passages,
        })),
    ))
}

/// Cap a string at `limit` chars (not bytes: never splits a multi-byte char).
fn cap_chars(s: String, limit: usize) -> String {
    s.chars().take(limit).collect()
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
    let doc = match &rs.index {
        Some(index) => index
            .note_doc(note_id)
            .map_err(|e| AppError::Other(e.to_string()))?,
        None => {
            drop(rs);
            return Ok(jsonrpc_error(id, -32602, "index not built"));
        }
    };
    drop(rs);

    match doc {
        Some(doc) => Ok(jsonrpc(id, mcp_text_content(serde_json::to_value(doc)?))),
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
    use r2d2::Pool;
    use r2d2_sqlite::SqliteConnectionManager;
    use std::path::PathBuf;
    use std::sync::atomic::{AtomicUsize, Ordering};
    use std::sync::Mutex;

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
        state.crypto.session.write().unwrap().app_data_key = Some([42u8; 32]);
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
        SearchQueryParams::text(query, 10)
    }

    /// Read a `tools/call` result the way the JS adapter and an MCP host do:
    /// `result.content[0].text` parsed as JSON.
    fn mcp_payload(resp: &JsonRpcResponse) -> Value {
        let result = resp
            .result
            .as_ref()
            .expect("tools/call must return a result");
        let content = result
            .0
            .get("content")
            .expect("content key")
            .as_array()
            .expect("content array");
        assert_eq!(content.len(), 1, "one text content block");
        assert_eq!(
            content[0].get("type").and_then(Value::as_str),
            Some("text"),
            "content block must be a text block"
        );
        let text = content[0]
            .get("text")
            .and_then(Value::as_str)
            .expect("text must be a string");
        serde_json::from_str(text).expect("text must hold the JSON payload")
    }

    #[test]
    fn mcp_tools_call_returns_text_content_the_adapter_can_parse() {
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
                "id": 11,
                "name": "search_notes",
                "arguments": { "query": "alpha" }
            })),
        )
        .unwrap();
        let payload = mcp_payload(&resp);
        assert_eq!(
            payload
                .get("hits")
                .and_then(Value::as_array)
                .and_then(|h| h.first())
                .and_then(|h| h.get("noteId"))
                .and_then(Value::as_str),
            Some("n1"),
            "search_notes payload is {{hits: [...]}}"
        );

        let resp = mcp_dispatch_inner(
            &state,
            "tools/call".into(),
            RawJson(serde_json::json!({
                "id": 12,
                "name": "get_note",
                "arguments": { "id": "n1" }
            })),
        )
        .unwrap();
        let payload = mcp_payload(&resp);
        assert_eq!(
            payload.get("id").and_then(Value::as_str),
            Some("n1"),
            "get_note payload is the doc itself"
        );

        let _ = std::fs::remove_file(&path);
    }

    #[test]
    fn upsert_locked_after_indexed_stops_serving_the_doc() {
        let (state, pool, path) = test_state_and_pool();
        upsert_inner(
            pool.clone(),
            &state,
            doc("n1", "Secret", "classified body", false),
        )
        .unwrap();

        let resp = mcp_dispatch_inner(
            &state,
            "tools/call".into(),
            RawJson(serde_json::json!({
                "id": 13,
                "name": "get_note",
                "arguments": { "id": "n1" }
            })),
        )
        .unwrap();
        assert!(resp.error.is_none(), "the indexed doc is served first");

        // The note is locked after it was indexed: neither the query nor
        // get_note may serve it any more.
        upsert_inner(
            pool.clone(),
            &state,
            doc("n1", "Secret", "classified body", true),
        )
        .unwrap();

        let hits = search_query_inner(&state, params("classified")).unwrap();
        assert!(hits.is_empty(), "a locked note is not searchable");

        let resp = mcp_dispatch_inner(
            &state,
            "tools/call".into(),
            RawJson(serde_json::json!({
                "id": 14,
                "name": "get_note",
                "arguments": { "id": "n1" }
            })),
        )
        .unwrap();
        let err = resp.error.expect("a locked note must not be served");
        assert_eq!(err.code, -32602);
        assert_eq!(err.message, "note not found");

        let _ = std::fs::remove_file(&path);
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

        upsert_inner(
            pool.clone(),
            &state,
            doc("n2", "Second", "gamma delta", false),
        )
        .unwrap();
        let hits = search_query_inner(&state, params("gamma")).unwrap();
        assert_eq!(hits.len(), 1);
        assert_eq!(hits[0].id, "n2");

        remove_inner(pool.clone(), &state, "n1".into()).unwrap();
        let hits = search_query_inner(&state, params("alpha beta")).unwrap();
        assert!(hits.is_empty(), "removed doc must not be found");
        let hits = search_query_inner(&state, params("gamma")).unwrap();
        assert_eq!(hits.len(), 1);

        // The corpus survives a simulated JS restart: one row per note, and the
        // removed note's row is gone rather than lingering.
        let loaded = load_snapshot(&pool, &state).unwrap().unwrap();
        assert_eq!(loaded.len(), 1);
        assert_eq!(loaded[0].id, "n2");
        assert_eq!(loaded[0].updated_at, 1, "updated_at travels in the row");
        let _ = std::fs::remove_file(&path);
    }

    #[test]
    fn one_edit_rewrites_one_row_and_a_locked_note_drops_theirs() {
        let (state, pool, path) = test_state_and_pool();
        rebuild_inner(
            pool.clone(),
            &state,
            vec![
                doc("n1", "One", "body one", false),
                doc("n2", "Two", "body two", false),
            ],
        )
        .unwrap();
        let rows = crate::db::kv_keys_with_prefix(&pool, "_fts:doc:").unwrap();
        assert_eq!(rows.len(), 2, "one row per note");

        // An edit of one note leaves two rows: it rewrites its own row instead
        // of re-persisting the corpus.
        upsert_inner(
            pool.clone(),
            &state,
            doc("n1", "One edited", "body one edited", false),
        )
        .unwrap();
        let rows = crate::db::kv_keys_with_prefix(&pool, "_fts:doc:").unwrap();
        assert_eq!(rows.len(), 2, "an edit must not add or drop rows");
        let loaded = load_snapshot(&pool, &state).unwrap().unwrap();
        let edited = loaded.iter().find(|d| d.id == "n1").expect("n1");
        assert_eq!(edited.title, "One edited");

        // The note becomes locked: its row is dropped, the other survives.
        upsert_inner(pool.clone(), &state, doc("n1", "One", "body one", true)).unwrap();
        let rows = crate::db::kv_keys_with_prefix(&pool, "_fts:doc:").unwrap();
        assert_eq!(rows.len(), 1, "a locked note stops being persisted");
        assert!(rows[0].ends_with("n2"), "the untouched note keeps its row");

        let _ = std::fs::remove_file(&path);
    }

    #[test]
    fn locked_doc_never_indexed_or_cached() {
        let (state, pool, path) = test_state_and_pool();
        upsert_inner(
            pool.clone(),
            &state,
            doc("l1", "Secret", "classified", true),
        )
        .unwrap();
        let hits = search_query_inner(&state, params("classified")).unwrap();
        assert!(hits.is_empty());
        // Nothing serves it: not the query, not `get_note`.
        let resp = mcp_dispatch_inner(
            &state,
            "tools/call".into(),
            RawJson(serde_json::json!({
                "id": 40,
                "name": "get_note",
                "arguments": { "id": "l1" }
            })),
        )
        .unwrap();
        assert!(resp.error.is_some(), "a locked note is never served");
        assert!(
            load_snapshot(&pool, &state)
                .unwrap()
                .map(|docs| docs.is_empty())
                .unwrap_or(true),
            "a locked note is never persisted"
        );
        let _ = std::fs::remove_file(&path);
    }

    #[test]
    fn rebuild_empty_without_snapshot_persists_empty_snapshot() {
        let (state, pool, path) = test_state_and_pool();
        rebuild_inner(pool.clone(), &state, vec![]).unwrap();
        let rs = state.retrieval.lock().expect("lock not poisoned");
        assert!(rs.index.is_some(), "an empty index is still built");
        drop(rs);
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
        assert_eq!(names.len(), 3);
        assert!(names.contains(&"search_notes"));
        assert!(names.contains(&"get_note"));
        assert!(names.contains(&"get_chunks"));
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
        let payload = mcp_payload(&resp);
        assert!(
            payload
                .get("hits")
                .and_then(Value::as_array)
                .expect("hits array")
                .is_empty(),
            "an index with no docs returns no hits"
        );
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
        let payload = mcp_payload(&resp);
        let hits = payload
            .get("hits")
            .and_then(Value::as_array)
            .expect("hits array");
        assert_eq!(hits.len(), 1);
        assert_eq!(hits[0].get("noteId").and_then(|v| v.as_str()), Some("n2"));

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
        let payload = mcp_payload(&resp);
        assert!(
            payload
                .get("hits")
                .and_then(Value::as_array)
                .expect("hits array")
                .len()
                <= MCP_SEARCH_NOTES_LIMIT
        );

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
        let payload = mcp_payload(&resp);
        assert_eq!(payload.get("id").and_then(|v| v.as_str()), Some("n1"));
        assert_eq!(
            payload.get("title").and_then(|v| v.as_str()),
            Some("First note")
        );

        let _ = std::fs::remove_file(&path);
    }

    #[test]
    fn mcp_search_notes_cites_the_matching_passage() {
        let (state, pool, path) = test_state_and_pool();
        // The match sits in the third passage, so a note-level answer would
        // have to paste the whole note to find it.
        let body = format!(
            "{}the pricing decision for the enterprise tier{}",
            "filler about the weather and the trains ".repeat(40),
            " trailing filler about nothing at all".repeat(40)
        );
        rebuild_inner(
            pool.clone(),
            &state,
            vec![SearchDoc {
                id: "n1".into(),
                title: "Notes".into(),
                body,
                labels: vec![],
                folder_id: None,
                updated_at: 1,
                locked: false,
            }],
        )
        .unwrap();

        let resp = mcp_dispatch_inner(
            &state,
            "tools/call".into(),
            RawJson(serde_json::json!({
                "id": 20,
                "name": "search_notes",
                "arguments": { "query": "pricing" }
            })),
        )
        .unwrap();
        let payload = mcp_payload(&resp);
        let hit = payload
            .get("hits")
            .and_then(Value::as_array)
            .and_then(|h| h.first())
            .expect("one hit");
        assert_eq!(hit.get("noteId").and_then(Value::as_str), Some("n1"));
        assert!(
            hit.get("chunkIndex").and_then(Value::as_u64).unwrap_or(0) > 0,
            "the citation points at the passage, not the start of the note"
        );
        assert!(
            hit.get("text")
                .and_then(Value::as_str)
                .unwrap_or_default()
                .contains("pricing decision"),
            "the hit carries the matching passage"
        );

        let _ = std::fs::remove_file(&path);
    }

    #[test]
    fn mcp_search_notes_applies_labels_and_date_filters() {
        let (state, pool, path) = test_state_and_pool();
        let mut both = doc("both", "Plan", "content of the plan", false);
        both.labels = vec!["urgent".into(), "work".into()];
        both.updated_at = 1_000;
        let mut work = doc("work", "Roadmap", "content of the roadmap", false);
        work.labels = vec!["work".into()];
        work.updated_at = 5_000;
        rebuild_inner(pool.clone(), &state, vec![both, work]).unwrap();

        let ids = |arguments: Value| -> Vec<String> {
            let resp = mcp_dispatch_inner(
                &state,
                "tools/call".into(),
                RawJson(serde_json::json!({
                    "id": 30,
                    "name": "search_notes",
                    "arguments": arguments,
                })),
            )
            .unwrap();
            mcp_payload(&resp)
                .get("hits")
                .and_then(Value::as_array)
                .map(|hits| {
                    hits.iter()
                        .filter_map(|h| h.get("noteId").and_then(Value::as_str))
                        .map(str::to_owned)
                        .collect()
                })
                .unwrap_or_default()
        };

        assert_eq!(ids(serde_json::json!({ "query": "content" })).len(), 2);
        assert_eq!(
            ids(serde_json::json!({ "query": "content", "labels": ["work"] })).len(),
            2
        );
        assert_eq!(
            ids(serde_json::json!({ "query": "content", "labels": ["urgent"] })),
            vec!["both"]
        );
        assert_eq!(
            ids(serde_json::json!({ "query": "content", "updatedAfter": 2_000 })),
            vec!["work"]
        );
        assert_eq!(
            ids(serde_json::json!({ "query": "content", "updatedBefore": 2_000 })),
            vec!["both"]
        );

        let _ = std::fs::remove_file(&path);
    }

    #[test]
    fn mcp_get_chunks_is_bounded_and_reports_missing_notes() {
        let (state, pool, path) = test_state_and_pool();
        let body = "alpha beta gamma delta epsilon ".repeat(800); // ~20 passages
        rebuild_inner(
            pool.clone(),
            &state,
            vec![SearchDoc {
                id: "n1".into(),
                title: "Long note".into(),
                body,
                labels: vec![],
                folder_id: None,
                updated_at: 1,
                locked: false,
            }],
        )
        .unwrap();

        // Asking for a huge limit still returns at most the cap.
        let resp = mcp_dispatch_inner(
            &state,
            "tools/call".into(),
            RawJson(serde_json::json!({
                "id": 21,
                "name": "get_chunks",
                "arguments": { "id": "n1", "limit": 999 }
            })),
        )
        .unwrap();
        let payload = mcp_payload(&resp);
        assert_eq!(payload.get("noteId").and_then(Value::as_str), Some("n1"));
        let chunks = payload
            .get("chunks")
            .and_then(Value::as_array)
            .expect("chunks array");
        assert_eq!(chunks.len(), MCP_CHUNKS_LIMIT, "the cap holds");
        let total: usize = chunks
            .iter()
            .map(|c| {
                c.get("text")
                    .and_then(Value::as_str)
                    .unwrap_or_default()
                    .chars()
                    .count()
            })
            .sum();
        assert!(
            total <= MCP_CHUNKS_TOTAL_CHARS,
            "the passages stay inside the payload budget: {total}"
        );

        let resp = mcp_dispatch_inner(
            &state,
            "tools/call".into(),
            RawJson(serde_json::json!({
                "id": 22,
                "name": "get_chunks",
                "arguments": { "id": "missing" }
            })),
        )
        .unwrap();
        let err = resp.error.expect("a missing note must return an error");
        assert_eq!(err.code, -32602);
        assert_eq!(err.message, "note not found");

        let _ = std::fs::remove_file(&path);
    }
}
