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
                body TEXT NOT NULL DEFAULT '',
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
        let rowid: i64 = tx
            .query_row("SELECT COALESCE(MAX(rowid), 0) + 1 FROM doc_ids", [], |r| r.get(0))?;
        tx.execute(
            "INSERT INTO docs_fts(rowid, title, labels, body) VALUES (?1, ?2, ?3, ?4)",
            params![rowid, doc.title, labels, doc.body],
        )?;
        tx.execute(
            "INSERT INTO doc_ids(rowid, note_id, title, body, labels, folder_id, updated_at)
             VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7)",
            params![
                rowid,
                doc.id,
                doc.title,
                doc.body,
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
        self.conn.execute_batch(
            "DELETE FROM docs_fts; DELETE FROM docs_tri; DELETE FROM doc_ids;",
        )?;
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
        let limit = params.limit.max(1).min(100);

        let tokens: Vec<&str> = params.query.split_whitespace().collect();
        let fts_match = if tokens.is_empty() {
            String::new()
        } else {
            let escaped: Vec<String> = tokens
                .iter()
                .map(|t| escape_fts(t))
                .collect();
            let last = escaped.last().unwrap();
            let mut parts: Vec<String> = escaped
                .iter()
                .take(escaped.len().saturating_sub(1))
                .map(|t| format!("\"{t}\""))
                .collect();
            parts.push(format!("\"{last}*\""));
            parts.join(" OR ")
        };


        let mut fts_rows: Vec<(
            i64,     // rowid
            f64,     // score
            String,  // note_id
            i64,     // updated_at
            String,  // title
            String,  // body
            String,  // labels (space-joined)
            Option<String>, // folder_id
            String,  // snippet
        )> = Vec::new();
        if !fts_match.is_empty() {
            let mut stmt = self.conn.prepare(
                "SELECT d.rowid, (-bm25(docs_fts, 8.0, 4.0, 1.0)) AS score,
                        n.note_id, n.updated_at, n.title, n.body, n.labels, n.folder_id,
                        snippet(docs_fts, 2, '', '', '…', 12) AS snippet
                 FROM docs_fts d
                 JOIN doc_ids n ON n.rowid = d.rowid
                 WHERE docs_fts MATCH ?1
                 ORDER BY score ASC, n.updated_at DESC",
            )?;
            let fetched: Vec<_> = stmt
                .query_map(params![&fts_match], |row| {
                    Ok((
                        row.get::<_, i64>(0)?,
                        row.get::<_, f64>(1)?,
                        row.get::<_, String>(2)?,   // note_id
                        row.get::<_, i64>(3)?,      // updated_at
                        row.get::<_, String>(4)?,   // title
                        row.get::<_, String>(5)?,   // body
                        row.get::<_, String>(6)?,   // labels
                        row.get::<_, Option<String>>(7)?, // folder_id
                        row.get::<_, String>(8)?,   // snippet
                    ))
                })?
                .collect::<rusqlite::Result<Vec<_>>>()?;
            fts_rows.extend(fetched);
        }

        // Trigram-only candidates for infix matches (e.g. Cyrillic `ость` in
        // `полость`), scored at half weight.
        let tri_match = format!("\"{}\"", params.query);
        let mut stmt = self.conn.prepare(
            "SELECT t.rowid, 1.0 AS score, n.note_id, n.updated_at, n.title, n.body, n.labels,
                    n.folder_id, ''
             FROM docs_tri t
             JOIN doc_ids n ON n.rowid = t.rowid
             WHERE docs_tri MATCH ?1",
        )?;
        let tri_rows = stmt.query_map(params![&tri_match], |row| {
            Ok((
                row.get::<_, i64>(0)?,
                row.get::<_, f64>(1)? * 0.5,
                row.get::<_, String>(2)?,   // note_id
                row.get::<_, i64>(3)?,      // updated_at
                row.get::<_, String>(4)?,   // title
                row.get::<_, String>(5)?,   // body
                row.get::<_, String>(6)?,   // labels
                row.get::<_, Option<String>>(7)?, // folder_id
                String::new(),              // snippet
            ))
        })?.collect::<rusqlite::Result<Vec<_>>>()?;

        // Deduplicate by rowid keeping best score, apply exclusions & filters.
        // FTS matches take priority; trigram only contributes candidates that
        // FTS did not already match ("trigram-only" per spec).
        let mut best: std::collections::HashMap<
            i64,
            (
                String, // note_id
                f64,    // score
                i64,    // updated_at
                String, // title
                String, // body
                String, // labels (space-joined)
                Option<String>, // folder_id
                String, // snippet
            ),
        > = std::collections::HashMap::new();

        let passes_filters = |note_id: &str, labels: &str, folder_id: &Option<String>| {
            if locked_ids.contains(note_id) {
                return false;
            }
            if let Some(label) = &params.label {
                if !labels.split_whitespace().any(|l| l == label) {
                    return false;
                }
            }
            if let Some(folder) = &params.folder_id {
                if folder_id.as_deref() != Some(folder.as_str()) {
                    return false;
                }
            }
            true
        };

        for (rowid, score, note_id, updated_at, title, body, labels, folder_id, snippet) in
            fts_rows
        {
            if !passes_filters(&note_id, &labels, &folder_id) {
                continue;
            }
            let entry = best.get_mut(&rowid);
            match entry {
                Some((_, s, _, _, _, _, _, _)) if *s < score => {
                    *s = score;
                }
                None => {
                    best.insert(
                        rowid,
                        (note_id, score, updated_at, title, body, labels, folder_id, snippet),
                    );
                }
                _ => {}
            }
        }

        // Trigram-only candidates: add only if FTS did not already match this rowid.
        for (rowid, score, note_id, updated_at, title, body, labels, folder_id, _snippet) in
            tri_rows
        {
            if !passes_filters(&note_id, &labels, &folder_id) {
                continue;
            }
            best.entry(rowid).or_insert((
                note_id,
                score,
                updated_at,
                title,
                body,
                labels,
                folder_id,
                String::new(),
            ));
        }

        let mut results: Vec<SearchResult> = best
            .into_values()
            .map(|(id, score, updated_at, title, body, labels, folder_id, snippet)| {
                let snippet = cap_snippet(if snippet.is_empty() {
                    make_snippet(&body, &params.query)
                } else {
                    snippet
                });
                SearchResult {
                    id,
                    title,
                    labels: labels
                        .split_whitespace()
                        .map(|s| s.to_string())
                        .collect(),
                    folder_id,
                    snippet,
                    score,
                    updated_at,
                }
            })
            .collect();
        results.sort_by(|a, b| {
            b.score
                .partial_cmp(&a.score)
                .unwrap_or(std::cmp::Ordering::Equal)
                .then(b.updated_at.cmp(&a.updated_at))
        });
        results.truncate(limit);
        Ok(results)
    }

}

/// Escape FTS5 special chars in a token by wrapping in quotes (caller does
/// quoting); here we just double any embedded double-quote.
fn escape_fts(token: &str) -> String {
    token.replace('"', "\"\"")
}

/// Fallback snippet when FTS snippet is empty: take the first occurrence of
/// the query (case-insensitive) and a surrounding window, capped at 500 chars.
fn make_snippet(body: &str, query: &str) -> String {
    let q = query.trim();
    if q.is_empty() {
        return cap_snippet(body.to_string());
    }
    let lower = body.to_lowercase();
    let pos = lower.find(&q.to_lowercase()).unwrap_or(0);
    let start = pos.saturating_sub(80);
    let end = (pos + q.len() + 120).min(body.len());
    cap_snippet((&body[start..end]).to_string())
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
        idx.upsert(&doc("a", "budget review", "Quarterly meeting notes", false)).unwrap();
        idx.upsert(&doc("b", "Meeting planning", "budget discussion", false)).unwrap();
        idx.upsert(&doc("locked-1", "Secret", "classified body text", true)).unwrap();
        idx.upsert(&doc("c", "Travel", "полость и свет", false)).unwrap();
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
                },
                &locked,
            )
            .unwrap();
        assert!(!hits.iter().any(|r| r.id == "locked-1"));
    }

    #[test]
    fn label_and_folder_filters_honored() {
        let mut idx = FtsIndex::new().unwrap();
        idx.upsert(&doc(
            "x",
            "Work note",
            "content",
            false,
        ))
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
                },
                &HashSet::new(),
            )
            .unwrap();
        assert_eq!(hits.len(), 1);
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
                },
                &locked,
            )
            .unwrap();
        assert!(!hits.is_empty());
        for h in &hits {
            assert!(!h.snippet.is_empty(), "snippet must be non-empty");
            assert!(
                h.snippet.len() <= 500,
                "snippet must respect 500-char cap"
            );
        }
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
        idx.upsert(&doc("d", "Secret note", "classified body text", false)).unwrap();
        let found = idx
            .query(
                &SearchQueryParams {
                    query: "classified".into(),
                    label: None,
                    folder_id: None,
                    limit: 10,
                },
                &no_locked,
            )
            .unwrap();
        assert_eq!(
            found.iter().map(|r| r.id.as_str()).collect::<Vec<_>>(),
            vec!["d"]
        );
        // Re-upsert the same note id as locked: previous row removed, nothing inserted.
        idx.upsert(&doc("d", "Secret note", "classified body text", true)).unwrap();
        // Not findable even with the locked filter disabled -> actually removed from the index.
        let gone = idx
            .query(
                &SearchQueryParams {
                    query: "classified".into(),
                    label: None,
                    folder_id: None,
                    limit: 10,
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
            "alpha", "beta", "gamma", "delta", "epsilon", "zeta", "eta", "theta",
            "iota", "kappa", "lambda", "mu", "nu", "xi", "omicron", "pi", "rho",
            "sigma", "tau", "upsilon", "phi", "chi", "psi", "omega", "apple",
            "banana", "cherry", "date", "elderberry", "fig", "grape", "honeydew",
            "kiwi", "lemon", "mango", "nectarine", "orange", "papaya", "quince",
            "raspberry", "strawberry", "tangerine", "ugli", "vanilla",
            "watermelon", "xigua", "yam", "zucchini",
        ];
        const LABELS: &[&str] = &[
            "work", "personal", "todo", "idea", "meeting", "research", "draft",
            "urgent", "archive", "reference",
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
            let title: String = (0..nwords).map(|_| pick(WORDS, &mut seed)).collect::<Vec<_>>().join(" ");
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
            queries.push(pick(&word_list, &mut seed).chars().take(3).collect::<String>());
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
        println!("queryMs min: {:.3} max: {:.3}", times[0], times[times.len() - 1]);
    }
}
