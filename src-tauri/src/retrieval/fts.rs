use crate::retrieval::model::{SearchDoc, SearchQueryParams, SearchResult};
use rusqlite::{params, Connection};

/// In-memory FTS5 + trigram index for note search.
///
/// Maps each FTS rowid to a note id via `doc_ids`. All state lives in an
/// in-memory SQLite connection; the persistent encrypted snapshot lives in KV
/// (see `snapshot.rs`).
pub(crate) struct FtsIndex {
    conn: Connection,
}

/// One ranked row of the index, before deduplication by note.
struct Candidate {
    rowid: i64,
    score: f64,
    note_id: String,
    updated_at: i64,
    title: String,
    labels: String,
    folder_id: Option<String>,
    snippet: Option<String>,
}

impl FtsIndex {
    pub(crate) fn new() -> rusqlite::Result<Self> {
        let conn = Connection::open_in_memory()?;
        conn.execute_batch(
            "CREATE VIRTUAL TABLE docs_fts USING fts5(
                title, labels, body,
                tokenize='unicode61 remove_diacritics 2'
            );
            CREATE VIRTUAL TABLE docs_tri USING fts5(
                body,
                tokenize='trigram'
            );
            CREATE TABLE doc_ids(
                rowid INTEGER PRIMARY KEY,
                note_id TEXT UNIQUE,
                title TEXT NOT NULL DEFAULT '',
                labels TEXT NOT NULL DEFAULT '',
                folder_id TEXT,
                updated_at INTEGER NOT NULL DEFAULT 0
            );",
        )?;
        Ok(Self { conn })
    }

    /// Replace a doc's index entries. Locked notes are never indexed: any
    /// previous row is removed and nothing is inserted.
    pub(crate) fn upsert(&mut self, doc: &SearchDoc) -> rusqlite::Result<()> {
        let tx = self.conn.transaction()?;
        if doc.locked {
            tx.execute(
                "DELETE FROM docs_fts WHERE rowid IN (SELECT rowid FROM doc_ids WHERE note_id = ?1)",
                params![doc.id],
            )?;
            tx.execute(
                "DELETE FROM docs_tri WHERE rowid IN (SELECT rowid FROM doc_ids WHERE note_id = ?1)",
                params![doc.id],
            )?;
            tx.execute("DELETE FROM doc_ids WHERE note_id = ?1", params![doc.id])?;
            return tx.commit();
        }
        // Remove any previous row for this note id first.
        tx.execute(
            "DELETE FROM docs_fts WHERE rowid IN (SELECT rowid FROM doc_ids WHERE note_id = ?1)",
            params![doc.id],
        )?;
        tx.execute(
            "DELETE FROM docs_tri WHERE rowid IN (SELECT rowid FROM doc_ids WHERE note_id = ?1)",
            params![doc.id],
        )?;
        tx.execute("DELETE FROM doc_ids WHERE note_id = ?1", params![doc.id])?;

        let labels = doc.labels.join(" ");
        let rowid: i64 =
            tx.query_row("SELECT COALESCE(MAX(rowid), 0) + 1 FROM doc_ids", [], |r| {
                r.get(0)
            })?;
        tx.execute(
            "INSERT INTO docs_fts(rowid, title, labels, body) VALUES (?1, ?2, ?3, ?4)",
            params![rowid, doc.title, labels, doc.body],
        )?;
        // No body column here: `docs_fts` already holds it, and a second copy
        // of every note is exactly the memory this index must not spend.
        tx.execute(
            "INSERT INTO doc_ids(rowid, note_id, title, labels, folder_id, updated_at)
             VALUES (?1, ?2, ?3, ?4, ?5, ?6)",
            params![
                rowid,
                doc.id,
                doc.title,
                labels,
                doc.folder_id,
                doc.updated_at,
            ],
        )?;
        tx.execute(
            "INSERT INTO docs_tri(rowid, body) VALUES (?1, ?2)",
            params![rowid, doc.body],
        )?;
        tx.commit()?;
        Ok(())
    }

    pub(crate) fn remove(&self, note_id: &str) -> rusqlite::Result<()> {
        self.conn.execute(
            "DELETE FROM docs_fts WHERE rowid IN (SELECT rowid FROM doc_ids WHERE note_id = ?1)",
            params![note_id],
        )?;
        self.conn.execute(
            "DELETE FROM docs_tri WHERE rowid IN (SELECT rowid FROM doc_ids WHERE note_id = ?1)",
            params![note_id],
        )?;
        self.conn
            .execute("DELETE FROM doc_ids WHERE note_id = ?1", params![note_id])?;
        Ok(())
    }

    pub(crate) fn clear(&self) -> rusqlite::Result<()> {
        self.conn
            .execute_batch("DELETE FROM docs_fts; DELETE FROM docs_tri; DELETE FROM doc_ids;")?;
        Ok(())
    }

    /// Full-text search with trigram fallback, filters, scoring and snippet.
    /// The 500-char snippet cap is enforced here, not just by the FTS helper's
    /// token count.
    pub(crate) fn query(
        &self,
        params: &SearchQueryParams,
        locked_ids: &std::collections::HashSet<String>,
    ) -> rusqlite::Result<Vec<SearchResult>> {
        let limit = params.limit.clamp(1, 100);

        // A typed query is data, never FTS5 syntax: only word characters
        // reach the parser, so a quote, a bare operator or a dotted filename
        // cannot turn a search into a parse error.
        let tokens: Vec<String> = params
            .query
            .split_whitespace()
            .filter_map(fts_token)
            .collect();
        let fts_match = if tokens.is_empty() {
            String::new()
        } else {
            let last = tokens.last().expect("non-empty tokens");
            let mut parts: Vec<String> = tokens[..tokens.len() - 1]
                .iter()
                .map(|t| format!("\"{t}\""))
                .collect();
            parts.push(format!("\"{last}*\""));
            parts.join(" OR ")
        };

        let mut best: std::collections::HashMap<i64, Candidate> = std::collections::HashMap::new();

        let passes_filters =
            |note_id: &str, labels: &str, folder_id: &Option<String>, updated_at: i64| {
                if locked_ids.contains(note_id) {
                    return false;
                }
                if let Some(label) = &params.label {
                    if !labels.split_whitespace().any(|l| l == label) {
                        return false;
                    }
                }
                for wanted in &params.labels {
                    if !labels.split_whitespace().any(|l| l == wanted) {
                        return false;
                    }
                }
                if let Some(folder) = &params.folder_id {
                    if folder_id.as_deref() != Some(folder.as_str()) {
                        return false;
                    }
                }
                if let Some(after) = params.updated_after {
                    if updated_at < after {
                        return false;
                    }
                }
                if let Some(before) = params.updated_before {
                    if updated_at > before {
                        return false;
                    }
                }
                true
            };

        if !fts_match.is_empty() {
            let mut stmt = self.conn.prepare(
                "SELECT d.rowid, (-bm25(docs_fts, 8.0, 4.0, 1.0)) AS score,
                        n.note_id, n.updated_at, n.title, n.labels, n.folder_id,
                        snippet(docs_fts, 2, '', '', '…', 12) AS snippet
                 FROM docs_fts d
                 JOIN doc_ids n ON n.rowid = d.rowid
                 WHERE docs_fts MATCH ?1
                 ORDER BY score ASC, n.updated_at DESC",
            )?;
            let rows = stmt.query_map(params![&fts_match], |row| {
                Ok(Candidate {
                    rowid: row.get(0)?,
                    score: row.get(1)?,
                    note_id: row.get(2)?,
                    updated_at: row.get(3)?,
                    title: row.get(4)?,
                    labels: row.get(5)?,
                    folder_id: row.get(6)?,
                    snippet: Some(row.get(7)?),
                })
            })?;
            for row in rows {
                let candidate = row?;
                if !passes_filters(
                    &candidate.note_id,
                    &candidate.labels,
                    &candidate.folder_id,
                    candidate.updated_at,
                ) {
                    continue;
                }
                match best.get_mut(&candidate.rowid) {
                    Some(existing) if existing.score >= candidate.score => {}
                    Some(existing) => *existing = candidate,
                    None => {
                        best.insert(candidate.rowid, candidate);
                    }
                }
            }
        }

        // Trigram-only candidates for infix matches (e.g. Cyrillic `ость` in
        // `полость`), scored at half weight. Only rows FTS did not already
        // match are kept.
        // Quotes are doubled so the trigram table sees the same literal text.
        let tri_match = format!("\"{}\"", params.query.replace('"', "\"\""));
        let mut stmt = self.conn.prepare(
            "SELECT t.rowid, 1.0 AS score, n.note_id, n.updated_at, n.title, n.labels,
                    n.folder_id
             FROM docs_tri t
             JOIN doc_ids n ON n.rowid = t.rowid
             WHERE docs_tri MATCH ?1",
        )?;
        let tri_rows = stmt.query_map(params![&tri_match], |row| {
            Ok(Candidate {
                rowid: row.get(0)?,
                score: row.get::<_, f64>(1)? * 0.5,
                note_id: row.get(2)?,
                updated_at: row.get(3)?,
                title: row.get(4)?,
                labels: row.get(5)?,
                folder_id: row.get(6)?,
                snippet: None,
            })
        })?;
        for row in tri_rows {
            let candidate = row?;
            if !passes_filters(
                &candidate.note_id,
                &candidate.labels,
                &candidate.folder_id,
                candidate.updated_at,
            ) {
                continue;
            }
            best.entry(candidate.rowid).or_insert(candidate);
        }

        let mut results: Vec<SearchResult> = Vec::with_capacity(best.len());
        for candidate in best.into_values() {
            let snippet = match candidate.snippet {
                Some(snippet) if !snippet.is_empty() => snippet,
                _ => {
                    // The body lives once, in the FTS row: read it only for a
                    // hit whose snippet came from the trigram table.
                    self.body_for_rowid(candidate.rowid)
                        .map(|body| make_snippet(&body, &params.query))
                        .unwrap_or_default()
                }
            };
            results.push(SearchResult {
                id: candidate.note_id,
                title: candidate.title,
                labels: candidate
                    .labels
                    .split_whitespace()
                    .map(|s| s.to_string())
                    .collect(),
                folder_id: candidate.folder_id,
                snippet: cap_snippet(snippet),
                score: candidate.score,
                updated_at: candidate.updated_at,
            });
        }

        results.sort_by(|a, b| {
            b.score
                .partial_cmp(&a.score)
                .unwrap_or(std::cmp::Ordering::Equal)
                .then(b.updated_at.cmp(&a.updated_at))
        });
        results.truncate(limit);
        Ok(results)
    }

    /// The whole indexed note, rebuilt from its row: metadata from `doc_ids`,
    /// body from `docs_fts`. This is what `get_note` serves, so no second map
    /// of documents is kept in RAM.
    pub(crate) fn note_doc(&self, note_id: &str) -> rusqlite::Result<Option<SearchDoc>> {
        let row = self.conn.query_row(
            "SELECT n.note_id, n.title, n.labels, n.folder_id, n.updated_at, f.body
             FROM doc_ids n
             JOIN docs_fts f ON f.rowid = n.rowid
             WHERE n.note_id = ?1",
            params![note_id],
            |row| {
                Ok(SearchDoc {
                    id: row.get(0)?,
                    title: row.get(1)?,
                    labels: row
                        .get::<_, String>(2)?
                        .split_whitespace()
                        .map(|s| s.to_string())
                        .collect(),
                    folder_id: row.get(3)?,
                    updated_at: row.get(4)?,
                    body: row.get(5)?,
                    locked: false,
                })
            },
        );
        match row {
            Ok(doc) => Ok(Some(doc)),
            Err(rusqlite::Error::QueryReturnedNoRows) => Ok(None),
            Err(err) => Err(err),
        }
    }

    /// The body of one indexed note, for `get_chunks`.
    pub(crate) fn note_body(&self, note_id: &str) -> rusqlite::Result<Option<String>> {
        Ok(self.note_doc(note_id)?.map(|doc| doc.body))
    }

    /// The body of the note behind one FTS rowid. `doc_ids` deliberately does
    /// not keep a body: it would be a second copy of every note in RAM.
    fn body_for_rowid(&self, rowid: i64) -> Option<String> {
        self.conn
            .query_row(
                "SELECT body FROM docs_fts WHERE rowid = ?1",
                params![rowid],
                |row| row.get::<_, String>(0),
            )
            .ok()
    }
}

/// The token as FTS5 may see it: word characters only. Everything else
/// (quotes, `*`, `:`, `^`, `-`, `.`, parentheses) is dropped, so a query can
/// never be parsed as FTS5 syntax. `None` when nothing is left.
fn fts_token(raw: &str) -> Option<String> {
    let cleaned: String = raw
        .chars()
        .filter(|c| c.is_alphanumeric() || *c == '_')
        .collect();
    if cleaned.is_empty() {
        None
    } else {
        Some(cleaned)
    }
}

/// Fallback snippet when FTS snippet is empty: take the first occurrence of
/// the query (case-insensitive) and a surrounding window, capped at 500 chars.
fn make_snippet(body: &str, query: &str) -> String {
    let q = query.trim();
    if q.is_empty() {
        return cap_snippet(body.to_string());
    }
    // Lowercasing can change byte length (`İ` lowers to two chars), so the match
    // offset in the lowered copy must be turned into a char index before it is
    // used against `body`: slicing `body` by a byte offset from `lower` can land
    // inside a multi-byte char and panic the command.
    let lower = body.to_lowercase();
    let q_lower = q.to_lowercase();
    let byte_pos = lower.find(&q_lower).unwrap_or(0);
    let char_pos = lower[..byte_pos].chars().count();
    let chars: Vec<char> = body.chars().collect();
    let start = char_pos.saturating_sub(80);
    let end = (char_pos + q_lower.chars().count() + 120).min(chars.len());
    cap_snippet(chars[start..end].iter().collect())
}

/// Enforce the 500-char snippet cap inside `query` (chars, not bytes; no
/// panic on multi-byte characters at the boundary).
fn cap_snippet(s: String) -> String {
    s.chars().take(500).collect()
}

impl Default for FtsIndex {
    fn default() -> Self {
        Self::new().expect("in-memory FTS index must open")
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::collections::HashSet;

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

    fn idx() -> (FtsIndex, HashSet<String>) {
        let mut idx = FtsIndex::new().unwrap();
        let mut locked = HashSet::new();
        locked.insert("locked-1".to_string());
        idx.upsert(&doc("a", "budget review", "Quarterly meeting notes", false))
            .unwrap();
        idx.upsert(&doc("b", "Meeting planning", "budget discussion", false))
            .unwrap();
        idx.upsert(&doc("locked-1", "Secret", "classified body text", true))
            .unwrap();
        idx.upsert(&doc("c", "Travel", "полость и свет", false))
            .unwrap();
        (idx, locked)
    }

    #[test]
    fn title_term_outranks_body_term() {
        let (idx, locked) = idx();
        let title_hits: Vec<SearchResult> = idx
            .query(
                &SearchQueryParams {
                    query: "budget".into(),
                    label: None,
                    folder_id: None,
                    limit: 10,
                    ..Default::default()
                },
                &locked,
            )
            .unwrap();
        // "budget" in title of doc a (weight 8) vs body of doc b (weight 1): title outranks.
        // bm25 raw: lower = more relevant; we negate so higher score = more
        // relevant, hence desc sort puts title match first.
        assert_eq!(title_hits[0].id, "a");
        assert!(title_hits[0].score > title_hits[1].score);
    }

    #[test]
    fn trigram_matches_infix_cyrillic() {
        let (idx, locked) = idx();
        let hits = idx
            .query(
                &SearchQueryParams {
                    query: "ость".into(),
                    label: None,
                    folder_id: None,
                    limit: 10,
                    ..Default::default()
                },
                &locked,
            )
            .unwrap();
        assert!(!hits.is_empty(), "trigram should match `ость` in `полость`");
    }

    #[test]
    fn locked_docs_excluded() {
        let (idx, locked) = idx();
        let hits = idx
            .query(
                &SearchQueryParams {
                    query: "classified".into(),
                    label: None,
                    folder_id: None,
                    limit: 10,
                    ..Default::default()
                },
                &locked,
            )
            .unwrap();
        assert!(!hits.iter().any(|r| r.id == "locked-1"));
    }

    #[test]
    fn label_and_folder_filters_honored() {
        let mut idx = FtsIndex::new().unwrap();
        idx.upsert(&doc("x", "Work note", "content", false))
            .unwrap();
        // add a labeled doc via a second index with label
        let mut d = doc("y", "Labeled", "content", false);
        d.labels = vec!["urgent".into()];
        d.folder_id = Some("f1".into());
        idx.upsert(&d).unwrap();
        let hits = idx
            .query(
                &SearchQueryParams {
                    query: "content".into(),
                    label: Some("urgent".into()),
                    folder_id: None,
                    limit: 10,
                    ..Default::default()
                },
                &HashSet::new(),
            )
            .unwrap();
        assert_eq!(hits.len(), 1);
        assert_eq!(hits[0].id, "y");

        let hits = idx
            .query(
                &SearchQueryParams {
                    query: "content".into(),
                    label: None,
                    folder_id: Some("f1".into()),
                    limit: 10,
                    ..Default::default()
                },
                &HashSet::new(),
            )
            .unwrap();
        assert_eq!(hits.len(), 1);
    }

    #[test]
    fn labels_all_of_and_date_range_filters_apply() {
        let mut idx = FtsIndex::new().unwrap();
        let mut both = doc("both", "Plan", "content of the plan", false);
        both.labels = vec!["urgent".into(), "work".into()];
        both.updated_at = 1_000;
        idx.upsert(&both).unwrap();
        let mut work = doc("work", "Roadmap", "content of the roadmap", false);
        work.labels = vec!["work".into()];
        work.updated_at = 5_000;
        idx.upsert(&work).unwrap();

        let ids = |params: SearchQueryParams| -> Vec<String> {
            let mut ids: Vec<String> = idx
                .query(&params, &HashSet::new())
                .unwrap()
                .into_iter()
                .map(|r| r.id)
                .collect();
            ids.sort();
            ids
        };

        // All-of: every listed label must be on the note.
        let mut p = SearchQueryParams::text("content", 10);
        p.labels = vec!["urgent".into(), "work".into()];
        assert_eq!(ids(p), vec!["both"]);

        let mut p = SearchQueryParams::text("content", 10);
        p.labels = vec!["urgent".into(), "missing".into()];
        assert!(ids(p).is_empty(), "a label nobody has matches nothing");

        // Date bounds are inclusive on both sides.
        let mut p = SearchQueryParams::text("content", 10);
        p.updated_after = Some(2_000);
        assert_eq!(ids(p), vec!["work"]);
        let mut p = SearchQueryParams::text("content", 10);
        p.updated_before = Some(2_000);
        assert_eq!(ids(p), vec!["both"]);
        let mut p = SearchQueryParams::text("content", 10);
        p.updated_after = Some(1_000);
        p.updated_before = Some(5_000);
        assert_eq!(ids(p), vec!["both", "work"]);
    }

    #[test]
    fn punctuation_in_a_query_is_never_an_fts_syntax_error() {
        let (idx, locked) = idx();
        // Whatever a user types must be a search, not an FTS5 parse error: a
        // stray quote, a bare operator or a dotted filename used to fail here.
        for query in [
            "a.b",
            "duo-test.pdf",
            "what?",
            "c++",
            "he\"llo",
            "(",
            ")",
            "*",
            "AND",
            "OR",
            "NOT",
            "NEAR(a b)",
            "^start",
            "-minus",
            "bud:get",
            "Ünïcode",
            "рок-н-ролл",
            "100%",
        ] {
            let hits = idx.query(&SearchQueryParams::text(query, 10), &locked);
            assert!(
                hits.is_ok(),
                "query {query:?} must not be an FTS error: {:?}",
                hits.err()
            );
        }
    }

    #[test]
    fn trigram_only_hit_still_gets_a_snippet_from_the_single_body_copy() {
        let (idx, locked) = idx();
        // `ость` matches only through the trigram table, so its snippet cannot
        // come from `snippet(docs_fts)`: it is rebuilt from the body of the one
        // FTS row, which is why no second body column is needed.
        let hits = idx
            .query(&SearchQueryParams::text("ость", 10), &locked)
            .unwrap();
        assert!(!hits.is_empty());
        assert!(
            hits[0].snippet.contains("ость"),
            "a trigram-only hit carries its passage: {}",
            hits[0].snippet
        );
    }

    #[test]
    fn snippet_non_empty_and_under_500_chars() {
        let (idx, locked) = idx();
        let hits = idx
            .query(
                &SearchQueryParams {
                    query: "budget".into(),
                    label: None,
                    folder_id: None,
                    limit: 10,
                    ..Default::default()
                },
                &locked,
            )
            .unwrap();
        assert!(!hits.is_empty());
        for h in &hits {
            assert!(!h.snippet.is_empty(), "snippet must be non-empty");
            assert!(h.snippet.len() <= 500, "snippet must respect 500-char cap");
        }
    }

    #[test]
    fn make_snippet_does_not_panic_on_expanding_case_folding() {
        // `İ` lowercases to two chars, so the match offset in the lowered copy
        // (8) is not a char boundary in the body, where `会` starts at 7.
        let body = "İ abc 会議";
        let snippet = make_snippet(body, "会議");
        assert!(
            snippet.contains("会議"),
            "the snippet must keep the matched term: {snippet}"
        );
    }

    #[test]
    fn clear_empties_results() {
        let (idx, locked) = idx();
        idx.clear().unwrap();
        let hits = idx
            .query(
                &SearchQueryParams {
                    query: "budget".into(),
                    label: None,
                    folder_id: None,
                    limit: 10,
                    ..Default::default()
                },
                &locked,
            )
            .unwrap();
        assert!(hits.is_empty());
    }

    #[test]
    fn upsert_locked_over_indexed_removes_from_index() {
        let mut idx = FtsIndex::new().unwrap();
        let no_locked = HashSet::new();
        idx.upsert(&doc("d", "Secret note", "classified body text", false))
            .unwrap();
        let found = idx
            .query(
                &SearchQueryParams {
                    query: "classified".into(),
                    label: None,
                    folder_id: None,
                    limit: 10,
                    ..Default::default()
                },
                &no_locked,
            )
            .unwrap();
        assert_eq!(
            found.iter().map(|r| r.id.as_str()).collect::<Vec<_>>(),
            vec!["d"]
        );
        // Re-upsert the same note id as locked: previous row removed, nothing inserted.
        idx.upsert(&doc("d", "Secret note", "classified body text", true))
            .unwrap();
        // Not findable even with the locked filter disabled -> actually removed from the index.
        let gone = idx
            .query(
                &SearchQueryParams {
                    query: "classified".into(),
                    label: None,
                    folder_id: None,
                    limit: 10,
                    ..Default::default()
                },
                &no_locked,
            )
            .unwrap();
        assert!(
            gone.is_empty(),
            "a locked upsert must remove the doc from the index, not just filter it at query time"
        );
    }

    /// Benchmark: 5k docs, 100 queries via FtsIndex; prints p50/p95 query time
    /// and index build time. Ignored by default so it does not affect the
    /// 334-test baseline; run with `cargo test --lib -- --ignored bench_fts`.
    #[test]
    #[ignore]
    fn bench_fts() {
        use std::time::Instant;

        const WORDS: &[&str] = &[
            "alpha",
            "beta",
            "gamma",
            "delta",
            "epsilon",
            "zeta",
            "eta",
            "theta",
            "iota",
            "kappa",
            "lambda",
            "mu",
            "nu",
            "xi",
            "omicron",
            "pi",
            "rho",
            "sigma",
            "tau",
            "upsilon",
            "phi",
            "chi",
            "psi",
            "omega",
            "apple",
            "banana",
            "cherry",
            "date",
            "elderberry",
            "fig",
            "grape",
            "honeydew",
            "kiwi",
            "lemon",
            "mango",
            "nectarine",
            "orange",
            "papaya",
            "quince",
            "raspberry",
            "strawberry",
            "tangerine",
            "ugli",
            "vanilla",
            "watermelon",
            "xigua",
            "yam",
            "zucchini",
        ];
        const LABELS: &[&str] = &[
            "work",
            "personal",
            "todo",
            "idea",
            "meeting",
            "research",
            "draft",
            "urgent",
            "archive",
            "reference",
        ];

        let mut seed: u32 = 0xC0FFEE;
        fn next(seed: &mut u32) -> u32 {
            *seed = seed.wrapping_mul(1664525).wrapping_add(1013904223);
            *seed
        }
        fn pick<'a>(arr: &'a [&str], seed: &mut u32) -> &'a str {
            arr[next(seed) as usize % arr.len()]
        }

        const NOTE_COUNT: usize = 5000;
        let mut docs: Vec<SearchDoc> = Vec::with_capacity(NOTE_COUNT);
        let mut vocab = std::collections::HashSet::new();
        for i in 0..NOTE_COUNT {
            let nwords = (next(&mut seed) % 6) + 3;
            let title: String = (0..nwords)
                .map(|_| pick(WORDS, &mut seed))
                .collect::<Vec<_>>()
                .join(" ");
            let nbody = (next(&mut seed) % 40) + 10;
            let mut body_words = Vec::new();
            for _ in 0..nbody {
                let w = pick(WORDS, &mut seed);
                body_words.push(w);
                vocab.insert(w.to_string());
            }
            let body = body_words.join(" ");
            let labels: Vec<String> = (0..(next(&mut seed) % 4))
                .map(|_| pick(LABELS, &mut seed).to_string())
                .collect();
            docs.push(SearchDoc {
                id: format!("note-{}", i),
                title,
                body,
                labels,
                folder_id: None,
                updated_at: 1_700_000_000_000i64 + (next(&mut seed) % 1_000_000_000) as i64,
                locked: false,
            });
        }
        let word_list: Vec<&str> = vocab.iter().map(|s| s.as_str()).collect();

        let mut queries = Vec::with_capacity(100);
        for _ in 0..25 {
            queries.push(
                pick(&word_list, &mut seed)
                    .chars()
                    .take(3)
                    .collect::<String>(),
            );
        }
        for _ in 0..25 {
            let w = pick(&word_list, &mut seed);
            if w.len() >= 4 {
                queries.push(w.chars().skip(1).take(w.len() - 2).collect::<String>());
            } else {
                queries.push(w.to_string());
            }
        }
        for _ in 0..25 {
            queries.push(format!("#{}", pick(LABELS, &mut seed)));
        }
        for _ in 0..25 {
            queries.push(String::new());
        }

        let mut idx = FtsIndex::new().unwrap();
        let build_start = Instant::now();
        for doc in &docs {
            idx.upsert(doc).unwrap();
        }
        let build_ms = build_start.elapsed().as_secs_f64() * 1000.0;

        let locked = std::collections::HashSet::new();
        let mut times = Vec::with_capacity(queries.len());
        for q in &queries {
            let start = Instant::now();
            let _ = idx.query(
                &SearchQueryParams {
                    query: q.clone(),
                    label: None,
                    folder_id: None,
                    limit: 50,
                    ..Default::default()
                },
                &locked,
            );
            times.push(start.elapsed().as_secs_f64() * 1000.0);
        }
        times.sort_by(|a, b| a.partial_cmp(b).unwrap_or(std::cmp::Ordering::Equal));
        let pct = |sorted: &[f64], p: f64| {
            let n = sorted.len();
            let rank = ((p / 100.0) * n as f64).ceil() as usize;
            sorted[rank.clamp(1, n) - 1]
        };
        println!("notes: {}", NOTE_COUNT);
        println!("queries: {}", queries.len());
        println!("indexBuildMs: {:.3}", build_ms);
        println!("queryMs p50: {:.3}", pct(&times, 50.0));
        println!("queryMs p95: {:.3}", pct(&times, 95.0));
        println!(
            "queryMs min: {:.3} max: {:.3}",
            times[0],
            times[times.len() - 1]
        );
    }
}
