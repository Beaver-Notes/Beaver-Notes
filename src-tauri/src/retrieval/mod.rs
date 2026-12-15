mod chunk;
mod fts;
mod model;
mod snapshot;

use crate::shared::AppState;

pub(crate) use chunk::{best_chunk, chunks as note_chunks};
pub(crate) use fts::FtsIndex;
pub(crate) use model::{SearchDoc, SearchQueryParams, SearchResult};
pub(crate) use snapshot::{delete_doc, load_snapshot, save_all, save_doc};

/// In-memory search state: the live FTS index, which is also what serves
/// `get_note` and `get_chunks` (the body is read back from the FTS row). No
/// second map of documents is kept: that would be another copy of every note.
/// Cleared on lock so a locked vault can never serve search results.
#[derive(Default)]
pub(crate) struct RetrievalState {
    pub(crate) index: Option<FtsIndex>,
}

/// Drop the in-memory index so a locked vault can never serve search queries.
/// The persisted rows are untouched; the index is rebuilt from them after
/// unlock.
pub(crate) fn retrieval_clear(state: &AppState) {
    let mut rs = state
        .retrieval
        .lock()
        .expect("retrieval state lock must not be poisoned");
    rs.index = None;
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::shared::AppState;

    #[test]
    fn retrieval_clear_drops_the_index() {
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
            let mut index = FtsIndex::new().expect("in-memory FTS index must open");
            index
                .upsert(&SearchDoc {
                    id: "note-1".into(),
                    title: "Untitled".into(),
                    body: "hello world".into(),
                    labels: vec![],
                    folder_id: None,
                    updated_at: 1,
                    locked: false,
                })
                .expect("index the note");
            rs.index = Some(index);
        }
        retrieval_clear(&state);

        let rs = state
            .retrieval
            .lock()
            .expect("retrieval state lock must not be poisoned");
        assert!(rs.index.is_none(), "locked vault must not retain an index");
    }
}
