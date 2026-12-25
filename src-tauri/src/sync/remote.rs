use serde::{de::DeserializeOwned, Serialize};

use super::cloud::{CloudFail, SyncError};
use crate::shared::AppError;

const TIMEOUT_SECS: u64 = 60;

/// Shared cloud HTTP client: base URL + bearer token, typed `CloudFail`
/// mapping, and helpers for the JSON and raw-byte endpoints the asset/seed/
/// bootstrap paths build on.
pub(crate) struct CloudClient {
    client: reqwest::Client,
    base: String,
    token: String,
}

impl CloudClient {
    pub(crate) fn new(server_url: &str, token: &str) -> Result<Self, AppError> {
        let client = reqwest::Client::builder()
            .use_rustls_tls()
            .timeout(std::time::Duration::from_secs(TIMEOUT_SECS))
            .build()
            .map_err(|e| AppError::Other(format!("sync: http client: {e}")))?;
        Ok(Self {
            client,
            base: server_url.trim_end_matches('/').to_string(),
            token: token.to_string(),
        })
    }

    fn url(&self, path: &str) -> String {
        format!("{}{}", self.base, path)
    }

    pub(crate) async fn get_json<T: DeserializeOwned>(&self, path: &str) -> Result<T, CloudFail> {
        let resp = self
            .client
            .get(self.url(path))
            .bearer_auth(&self.token)
            .header(reqwest::header::ACCEPT, "application/json")
            .send()
            .await
            .map_err(|e| map_reqwest_error(&e))?;
        decode_json(resp).await
    }

    /// Like [`get_json`], but a 404 is `Ok(None)` instead of an error.
    pub(crate) async fn get_json_opt<T: DeserializeOwned>(
        &self,
        path: &str,
    ) -> Result<Option<T>, CloudFail> {
        let resp = self
            .client
            .get(self.url(path))
            .bearer_auth(&self.token)
            .header(reqwest::header::ACCEPT, "application/json")
            .send()
            .await
            .map_err(|e| map_reqwest_error(&e))?;
        decode_json_opt(resp).await
    }

    pub(crate) async fn post_json<B: Serialize, T: DeserializeOwned>(
        &self,
        path: &str,
        body: &B,
    ) -> Result<T, CloudFail> {
        let payload = serde_json::to_string(body)
            .map_err(|e| CloudFail::Fatal(AppError::Serialization(e.to_string())))?;
        let resp = self
            .client
            .post(self.url(path))
            .bearer_auth(&self.token)
            .header(reqwest::header::CONTENT_TYPE, "application/json")
            .header(reqwest::header::ACCEPT, "application/json")
            .body(payload)
            .send()
            .await
            .map_err(|e| map_reqwest_error(&e))?;
        decode_json(resp).await
    }

    /// JSON `PUT` with bearer auth; only the status matters (the vault
    /// key-params publish ignores its response body, like the JS client).
    pub(crate) async fn put_json<B: Serialize>(
        &self,
        path: &str,
        body: &B,
    ) -> Result<(), CloudFail> {
        let payload = serde_json::to_string(body)
            .map_err(|e| CloudFail::Fatal(AppError::Serialization(e.to_string())))?;
        let resp = self
            .client
            .put(self.url(path))
            .bearer_auth(&self.token)
            .header(reqwest::header::CONTENT_TYPE, "application/json")
            .header(reqwest::header::ACCEPT, "application/json")
            .body(payload)
            .send()
            .await
            .map_err(|e| map_reqwest_error(&e))?;
        ensure_success(&resp)
    }

    pub(crate) async fn put_bytes(&self, path: &str, bytes: Vec<u8>) -> Result<(), CloudFail> {
        let (status, _) = self.put_bytes_with_status(path, bytes, None).await?;
        if !status.is_success() {
            return Err(status_fail(&self.url(path), status));
        }
        Ok(())
    }

    /// Same request as [`put_bytes`], but returns the raw status for any
    /// non-gate response (e.g. 413) instead of collapsing it to an error.
    /// Gate statuses (401/403/429/5xx) and connect/timeout still error.
    pub(crate) async fn put_bytes_with_status(
        &self,
        path: &str,
        bytes: Vec<u8>,
        workspace_id: Option<&str>,
    ) -> Result<(reqwest::StatusCode, Vec<u8>), CloudFail> {
        let mut req = self
            .client
            .put(self.url(path))
            .bearer_auth(&self.token)
            .header(reqwest::header::CONTENT_TYPE, "application/octet-stream");
        if let Some(ws) = workspace_id {
            req = req.header("x-workspace-id", ws);
        }
        let resp = req
            .body(bytes)
            .send()
            .await
            .map_err(|e| map_reqwest_error(&e))?;
        let status = resp.status();
        if status == reqwest::StatusCode::FORBIDDEN {
            let body = resp.text().await.unwrap_or_default();
            if is_sso_required_body(&body) {
                return Err(CloudFail::Typed(SyncError::SsoRequired));
            }
            return Err(CloudFail::Typed(SyncError::Forbidden));
        }
        if let Some(fail) = map_status(status) {
            return Err(fail);
        }
        let body = if status.is_success() {
            resp.bytes().await.map(|b| b.to_vec()).unwrap_or_default()
        } else {
            Vec::new()
        };
        Ok((status, body))
    }

    pub(crate) async fn get_bytes(&self, path: &str) -> Result<Option<Vec<u8>>, CloudFail> {
        let resp = self
            .client
            .get(self.url(path))
            .bearer_auth(&self.token)
            .send()
            .await
            .map_err(|e| map_reqwest_error(&e))?;
        decode_bytes(resp).await
    }

    /// Authenticated `DELETE`; a 404 is already-gone and therefore `Ok`.
    pub(crate) async fn delete(&self, path: &str) -> Result<(), CloudFail> {
        let resp = self
            .client
            .delete(self.url(path))
            .bearer_auth(&self.token)
            .send()
            .await
            .map_err(|e| map_reqwest_error(&e))?;
        let status = resp.status();
        if status == reqwest::StatusCode::NOT_FOUND {
            return Ok(());
        }
        if status == reqwest::StatusCode::FORBIDDEN {
            let body = resp.text().await.unwrap_or_default();
            if is_sso_required_body(&body) {
                return Err(CloudFail::Typed(SyncError::SsoRequired));
            }
            return Err(CloudFail::Typed(SyncError::Forbidden));
        }
        if let Some(fail) = map_status(status) {
            return Err(fail);
        }
        if !status.is_success() {
            return Err(status_fail(resp.url().as_str(), status));
        }
        Ok(())
    }

    /// Presigned S3-style PUT: absolute URL, no bearer header.
    pub(crate) async fn put_presigned(&self, url: &str, bytes: Vec<u8>) -> Result<(), CloudFail> {
        let resp = self
            .client
            .put(url)
            .header(reqwest::header::CONTENT_TYPE, "application/octet-stream")
            .body(bytes)
            .send()
            .await
            .map_err(|e| map_reqwest_error(&e))?;
        ensure_success(&resp)
    }

    /// Presigned S3-style GET: absolute URL, no bearer header.
    pub(crate) async fn get_presigned(&self, url: &str) -> Result<Option<Vec<u8>>, CloudFail> {
        let resp = self
            .client
            .get(url)
            .send()
            .await
            .map_err(|e| map_reqwest_error(&e))?;
        decode_bytes(resp).await
    }
}

/// 401/403 arrive as a bare `Unauthorized` with no endpoint and no server
/// message, which makes every auth failure look identical in the log. The
/// server already returns a distinguishing `error` string, so read the body
/// before discarding the response and name both.
/// Claim and snapshot-promote are owner-only on the server; a non-owner's 403
/// is permanent for this identity, so arm the session skip instead of
/// re-asking on every seed attempt and every compaction.
fn is_owner_only_rejection(url: &str, body: &str) -> bool {
    (url.contains("/snapshot-promote") || url.contains("/sync/initialize/claim"))
        && body.contains("not_workspace_owner")
}

fn is_sso_required_body(body: &str) -> bool {
    body.contains("\"sso_required\"")
}

async fn log_auth_failure(resp: reqwest::Response) -> bool {
    let url = resp.url().as_str().to_string();
    let body = resp
        .text()
        .await
        .map(|t| t.chars().take(200).collect::<String>())
        .unwrap_or_else(|e| format!("<body unreadable: {e}>"));
    crate::rs_log!("[sync::remote] auth rejected at {url}: {body}");
    if is_owner_only_rejection(&url, &body) {
        super::scheduler::note_owner_only_forbidden();
    }
    is_sso_required_body(&body)
}

async fn decode_json<T: DeserializeOwned>(resp: reqwest::Response) -> Result<T, CloudFail> {
    let status = resp.status();
    if status == reqwest::StatusCode::UNAUTHORIZED || status == reqwest::StatusCode::FORBIDDEN {
        let sso_required = log_auth_failure(resp).await;
        if status == reqwest::StatusCode::FORBIDDEN && sso_required {
            return Err(CloudFail::Typed(SyncError::SsoRequired));
        }
        // Let map_status decide: 401 is a dead session, 403 is a permission no.
        return Err(map_status(status).unwrap_or(CloudFail::Unauthorized));
    }
    // 503 `sync_not_initialized` (pre-seed push refusal) is a transient gate,
    // not a fatal error. Older servers used 409; accept both.
    if status == reqwest::StatusCode::SERVICE_UNAVAILABLE {
        let url = resp.url().to_string();
        let body = resp.text().await.unwrap_or_default();
        if is_not_initialized_body(&body) {
            return Err(CloudFail::Typed(SyncError::NotInitialized));
        }
        return Err(
            map_status(status).unwrap_or_else(|| status_fail_with_body(&url, status, &body))
        );
    }
    if let Some(fail) = map_status(status) {
        return Err(fail);
    }
    if !status.is_success() {
        if status == reqwest::StatusCode::CONFLICT {
            let url = resp.url().to_string();
            let body = resp.text().await.unwrap_or_default();
            if is_not_initialized_body(&body) {
                return Err(CloudFail::Typed(SyncError::NotInitialized));
            }
            return Err(status_fail_with_body(&url, status, &body));
        }
        return Err(fail_from_response(resp, status).await);
    }
    let text = resp.text().await.map_err(|e| map_reqwest_error(&e))?;
    serde_json::from_str(&text)
        .map_err(|e| CloudFail::Fatal(AppError::Serialization(e.to_string())))
}

async fn decode_json_opt<T: DeserializeOwned>(
    resp: reqwest::Response,
) -> Result<Option<T>, CloudFail> {
    let status = resp.status();
    if status == reqwest::StatusCode::FORBIDDEN {
        let body = resp.text().await.unwrap_or_default();
        if is_sso_required_body(&body) {
            return Err(CloudFail::Typed(SyncError::SsoRequired));
        }
        return Err(CloudFail::Typed(SyncError::Forbidden));
    }
    if let Some(fail) = map_status(status) {
        return Err(fail);
    }
    if status == reqwest::StatusCode::NOT_FOUND {
        return Ok(None);
    }
    if !status.is_success() {
        return Err(fail_from_response(resp, status).await);
    }
    let text = resp.text().await.map_err(|e| map_reqwest_error(&e))?;
    serde_json::from_str(&text)
        .map(Some)
        .map_err(|e| CloudFail::Fatal(AppError::Serialization(e.to_string())))
}

async fn decode_bytes(resp: reqwest::Response) -> Result<Option<Vec<u8>>, CloudFail> {
    let status = resp.status();
    if status == reqwest::StatusCode::FORBIDDEN {
        let body = resp.text().await.unwrap_or_default();
        if is_sso_required_body(&body) {
            return Err(CloudFail::Typed(SyncError::SsoRequired));
        }
        return Err(CloudFail::Typed(SyncError::Forbidden));
    }
    if let Some(fail) = map_status(status) {
        return Err(fail);
    }
    if status == reqwest::StatusCode::NOT_FOUND {
        return Ok(None);
    }
    if !status.is_success() {
        return Err(status_fail(resp.url().as_str(), status));
    }
    let bytes = resp.bytes().await.map_err(|e| map_reqwest_error(&e))?;
    Ok(Some(bytes.to_vec()))
}

fn ensure_success(resp: &reqwest::Response) -> Result<(), CloudFail> {
    let status = resp.status();
    if status == reqwest::StatusCode::UNAUTHORIZED || status == reqwest::StatusCode::FORBIDDEN {
        // The vault key-params publish is the only authed call routed here, and
        // `map_status` used to collapse it to a bare `Unauthorized` with no
        // endpoint named - so a dead session looked identical to any other 401.
        // Name the url, and let map_status keep 401 dead-session and 403
        // permission apart, while `is_conflict`'s "status 409" match still holds.
        crate::rs_log!("[sync::remote] auth rejected at {} ({status})", resp.url());
        return Err(map_status(status).unwrap_or(CloudFail::Unauthorized));
    }
    if let Some(fail) = map_status(status) {
        return Err(fail);
    }
    if !status.is_success() {
        return Err(status_fail(resp.url().as_str(), status));
    }
    Ok(())
}

/// Names the endpoint in the error: without the url a 409 from the
/// initialization handshake is indistinguishable from any other 409, and the
/// sync banner then reports a bare status with no hint which call failed.
fn status_fail(url: &str, status: reqwest::StatusCode) -> CloudFail {
    CloudFail::Fatal(AppError::Other(format!(
        "sync: {url} failed with status {status}"
    )))
}

/// `status_fail` plus the server's structured error when it sent one (e.g.
/// `note_workspace_mismatch` with `conflictingNoteIds`): the banner details
/// then say *which* notes conflict instead of a bare 409.
fn status_fail_with_body(url: &str, status: reqwest::StatusCode, body: &str) -> CloudFail {
    let base = format!("sync: {url} failed with status {status}");
    let suffix = serde_json::from_str::<serde_json::Value>(body)
        .ok()
        .and_then(|v| {
            let error = v.get("error")?.as_str()?;
            let mut s = format!(" ({error}");
            if let Some(ids) = v.get("conflictingNoteIds").and_then(|x| x.as_array()) {
                if !ids.is_empty() {
                    let shown: Vec<&str> = ids.iter().filter_map(|x| x.as_str()).take(5).collect();
                    s.push_str(&format!(
                        "; {} note(s) belong to another workspace: {}",
                        ids.len(),
                        shown.join(", ")
                    ));
                }
            }
            s.push(')');
            Some(s)
        })
        .unwrap_or_default();
    CloudFail::Fatal(AppError::Other(format!("{base}{suffix}")))
}

async fn fail_from_response(resp: reqwest::Response, status: reqwest::StatusCode) -> CloudFail {
    let url = resp.url().to_string();
    let body = resp.text().await.unwrap_or_default();
    status_fail_with_body(&url, status, &body)
}

pub(crate) fn is_not_initialized_body(body: &str) -> bool {
    serde_json::from_str::<serde_json::Value>(body)
        .ok()
        .and_then(|v| v.get("error").and_then(|e| e.as_str()).map(str::to_string))
        .as_deref()
        == Some("sync_not_initialized")
}

pub(crate) fn map_status(status: reqwest::StatusCode) -> Option<CloudFail> {
    if status == reqwest::StatusCode::UNAUTHORIZED {
        Some(CloudFail::Unauthorized)
    } else if status == reqwest::StatusCode::FORBIDDEN {
        // 403 answers "may this device do this", not "is this credential alive".
        // Collapsing it into `Unauthorized` made viewers and expelled members
        // read "Session expired. Sign in again." for a permission failure.
        Some(CloudFail::Typed(SyncError::Forbidden))
    } else if status == reqwest::StatusCode::INSUFFICIENT_STORAGE {
        // 507 is the plan's storage quota, not backpressure: it is a 5xx, so the
        // catch-all used to report "Server is busy — retrying shortly" and retry
        // an upload that can never succeed.
        Some(CloudFail::Typed(SyncError::StorageFull))
    } else if status == reqwest::StatusCode::TOO_MANY_REQUESTS || status.is_server_error() {
        Some(CloudFail::Typed(SyncError::Throttled))
    } else {
        None
    }
}

pub(crate) fn map_reqwest_error(err: &reqwest::Error) -> CloudFail {
    if err.is_connect() || err.is_timeout() {
        CloudFail::Typed(SyncError::Offline)
    } else {
        CloudFail::Fatal(AppError::Other(format!("sync: http: {err}")))
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use reqwest::StatusCode;

    #[test]
    fn maps_status_to_gates() {
        assert!(matches!(
            map_status(StatusCode::TOO_MANY_REQUESTS),
            Some(CloudFail::Typed(SyncError::Throttled))
        ));
        assert!(matches!(
            map_status(StatusCode::INTERNAL_SERVER_ERROR),
            Some(CloudFail::Typed(SyncError::Throttled))
        ));
        // 507 is a full quota, not backpressure: a retry cannot free space.
        assert!(matches!(
            map_status(StatusCode::INSUFFICIENT_STORAGE),
            Some(CloudFail::Typed(SyncError::StorageFull))
        ));
        assert!(matches!(
            map_status(StatusCode::UNAUTHORIZED),
            Some(CloudFail::Unauthorized)
        ));
        assert!(matches!(
            map_status(StatusCode::FORBIDDEN),
            Some(CloudFail::Typed(SyncError::Forbidden))
        ));
        assert!(map_status(StatusCode::OK).is_none());
        assert!(map_status(StatusCode::NOT_FOUND).is_none());
    }

    #[test]
    fn owner_only_rejection_matches_claim_and_promote_only() {
        let body = r#"{"error":"not_workspace_owner"}"#;
        assert!(is_owner_only_rejection(
            "http://localhost:4000/sync/initialize/claim",
            body
        ));
        assert!(is_owner_only_rejection(
            "http://localhost:4000/sync/snapshot-promote",
            body
        ));
        // A 403 from any other endpoint must not disable seeding for the session.
        assert!(!is_owner_only_rejection(
            "http://localhost:4000/yjs/push-batch",
            body
        ));
        // Same endpoints, different reason: not the owner-only rejection.
        assert!(!is_owner_only_rejection(
            "http://localhost:4000/sync/initialize/claim",
            r#"{"error":"workspace_write_forbidden"}"#
        ));
    }

    #[test]
    fn recognizes_sso_required_body() {
        assert!(is_sso_required_body(r#"{"error":"sso_required"}"#));
        assert!(!is_sso_required_body(r#"{"error":"not_workspace_owner"}"#));
        assert!(!is_sso_required_body(""));
    }

    #[test]
    fn status_fail_with_body_surfaces_server_error_and_conflicts() {
        let fail = status_fail_with_body(
            "http://localhost:4000/sync/initialize/complete",
            StatusCode::CONFLICT,
            r#"{"error":"note_workspace_mismatch","conflictingNoteIds":["n1","n2"]}"#,
        );
        match fail {
            CloudFail::Fatal(AppError::Other(msg)) => {
                assert!(msg.contains("status 409"), "{msg}");
                assert!(msg.contains("note_workspace_mismatch"), "{msg}");
                assert!(msg.contains("2 note(s)"), "{msg}");
                assert!(msg.contains("n1"), "{msg}");
            }
            _ => panic!("expected Fatal"),
        }
        // Non-JSON body: bare status, no suffix, no panic.
        let fail = status_fail_with_body("http://x/y", StatusCode::CONFLICT, "nope");
        match fail {
            CloudFail::Fatal(AppError::Other(msg)) => {
                assert_eq!(msg, "sync: http://x/y failed with status 409 Conflict");
            }
            _ => panic!("expected Fatal"),
        }
    }

    #[test]
    fn not_initialized_body_classifies_only_sync_not_initialized() {
        assert!(is_not_initialized_body(
            r#"{"error":"sync_not_initialized","status":"empty"}"#
        ));
        assert!(!is_not_initialized_body(
            r#"{"error":"note_workspace_mismatch"}"#
        ));
        assert!(!is_not_initialized_body(""));
        assert!(!is_not_initialized_body("sync_not_initialized"));
    }
}
