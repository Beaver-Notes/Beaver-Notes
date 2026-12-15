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
///
/// Every filter is optional and defaults to "no filter", so a caller that only
/// sends `query` (the app, an older client) keeps working. `labels` is an
/// all-of filter: a hit must carry every label listed. `updatedAfter` /
/// `updatedBefore` are inclusive `updated_at` bounds in milliseconds.
#[derive(Debug, Clone, Default, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub(crate) struct SearchQueryParams {
    pub(crate) query: String,
    pub(crate) label: Option<String>,
    #[serde(default)]
    pub(crate) labels: Vec<String>,
    pub(crate) folder_id: Option<String>,
    #[serde(default)]
    pub(crate) updated_after: Option<i64>,
    #[serde(default)]
    pub(crate) updated_before: Option<i64>,
    pub(crate) limit: usize,
}

impl SearchQueryParams {
    /// A plain text query at the given limit, with no filters.
    pub(crate) fn text(query: impl Into<String>, limit: usize) -> Self {
        Self {
            query: query.into(),
            limit,
            ..Self::default()
        }
    }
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
/// accepted; v1 / absent `v` (legacy MiniSearch JSON) is discarded. v2 held the
/// whole corpus in this one row; it is now read once, migrated to v3 rows, and
/// deleted (`snapshot.rs`).
#[derive(Debug, Clone, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub(crate) struct SnapshotV2 {
    pub(crate) v: u8,
    pub(crate) docs: Vec<SearchDoc>,
}

impl SnapshotV2 {
    pub(crate) const VERSION: u8 = 2;
}

/// v3 manifest: one encrypted row per note is the snapshot now, and this
/// manifest only records the layout and how many rows it expects.
#[derive(Debug, Clone, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub(crate) struct SnapshotV3 {
    pub(crate) v: u8,
    pub(crate) docs: u64,
}

impl SnapshotV3 {
    pub(crate) const VERSION: u8 = 3;
}
