use serde::{Deserialize, Serialize};
use specta::Type;

/// A note indexed for full-text search. `locked` marks notes whose content is
/// currently encrypted-at-rest and must be excluded from results.
#[derive(Debug, Clone, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub(crate) struct SearchDoc {
    pub(crate) id: String,
    pub(crate) title: String,
    pub(crate) body: String,
    pub(crate) labels: Vec<String>,
    pub(crate) folder_id: Option<String>,
    pub(crate) updated_at: i64,
    pub(crate) locked: bool,
}

/// Parameters for a full-text search query.
#[derive(Debug, Clone, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub(crate) struct SearchQueryParams {
    pub(crate) query: String,
    pub(crate) label: Option<String>,
    pub(crate) folder_id: Option<String>,
    pub(crate) limit: usize,
}

/// A single search result.
#[derive(Debug, Clone, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub(crate) struct SearchResult {
    pub(crate) id: String,
    pub(crate) title: String,
    pub(crate) labels: Vec<String>,
    pub(crate) folder_id: Option<String>,
    pub(crate) snippet: String,
    pub(crate) score: f64,
    pub(crate) updated_at: i64,
}

/// Snapshot envelope written to / read from the KV store. Only `v == 2` is
/// accepted; v1 / absent `v` (legacy MiniSearch JSON) is discarded.
#[derive(Debug, Clone, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub(crate) struct SnapshotV2 {
    pub(crate) v: u8,
    pub(crate) docs: Vec<SearchDoc>,
}

impl SnapshotV2 {
    pub(crate) const VERSION: u8 = 2;
}
