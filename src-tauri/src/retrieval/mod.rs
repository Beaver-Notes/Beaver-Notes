mod fts;
mod model;
mod snapshot;

use std::collections::HashMap;

use crate::shared::AppState;

pub(crate) use fts::FtsIndex;
pub(crate) use model::{SearchDoc, SearchQueryParams, SearchResult};
pub(crate) use snapshot::{load_snapshot, save_snapshot};

/// In-memory search state: the live FTS index plus the doc and signature
/// snapshots used to rebuild it. Cleared on lock so a locked vault can never
/// serve search results.
pub(crate) struct RetrievalState {
    pub(crate) index: Option<FtsIndex>,
    pub(crate) docs: HashMap<String, SearchDoc>,
    pub(crate) signatures: HashMap<String, i64>,
}

impl Default for RetrievalState {
    fn default() -> Self {
        Self {
            index: None,
            docs: HashMap::new(),
            signatures: HashMap::new(),
        }
    }
}

/// Drop the in-memory index, docs and signature cache so a locked vault can
/// never serve search queries. The persistent KV snapshot is untouched; JS
/// rebuilds from it after unlock.
pub(crate) fn retrieval_clear(state: &AppState) {
    let mut rs = state
        .retrieval
        .lock()
        .expect("retrieval state lock must not be poisoned");
    rs.index = None;
    rs.docs.clear();
    rs.signatures.clear();
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::shared::AppState;

    #[test]
    fn retrieval_clear_empties_index_docs_and_signatures() {
        let state = AppState::new(
            std::env::temp_dir().join("beaver-retrieval-test-cache"),
            std::env::temp_dir().join("beaver-retrieval-test-open"),
            None,
        );
        {
            let mut rs = state
                .retrieval
                .lock()
                .expect("retrieval state lock must not be poisoned");
            rs.index = Some(FtsIndex::new().expect("in-memory FTS index must open"));
            rs.docs.insert(
                "note-1".into(),
                SearchDoc {
                    id: "note-1".into(),
                    title: "Untitled".into(),
                    body: "hello world".into(),
                    labels: vec![],
                    folder_id: None,
                    updated_at: 1,
                    locked: false,
                },
            );
            rs.signatures.insert("note-1".into(), 42);
        }
        retrieval_clear(&state);

        let rs = state.retrieval.lock().expect("retrieval state lock must not be poisoned");
        assert!(rs.index.is_none(), "locked vault must not retain an index");
        assert!(rs.docs.is_empty(), "locked vault must not retain docs");
        assert!(
            rs.signatures.is_empty(),
            "locked vault must not retain signatures"
        );
    }
}
