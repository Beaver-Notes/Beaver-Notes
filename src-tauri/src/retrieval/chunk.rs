//! Passage-level view of a note body, for citations.
//!
//! The index ranks whole notes (`fts.rs`), so a hit says "this note matches"
//! and not "this paragraph matches". An assistant needs the passage: a cited
//! quote, and a small payload instead of a whole note. Chunks are derived from
//! the note body at query time (and on demand), never stored apart from it, so
//! this adds no copy of the corpus to RAM and no new on-disk format.
//!
//! Offsets are **char** offsets into the flattened body (`searchText`), the
//! same unit the 500-char snippet cap uses.

/// Target size of one passage, in chars. Small enough to be a citation,
/// large enough to carry a whole idea.
pub(crate) const CHUNK_TARGET_CHARS: usize = 800;

/// A passage of a note body.
#[derive(Debug, Clone, PartialEq, Eq)]
pub(crate) struct Chunk {
    /// Zero-based position of the passage in the note.
    pub(crate) index: usize,
    /// Char offset of `text` in the flattened body.
    pub(crate) offset: usize,
    pub(crate) text: String,
}

/// Split a note body into passages of about [`CHUNK_TARGET_CHARS`] chars.
///
/// Breaks at the last whitespace inside the target window, else at the target
/// (a run with no whitespace, e.g. CJK, still splits instead of producing one
/// huge passage). Empty bodies have no passages.
pub(crate) fn chunks(body: &str) -> Vec<Chunk> {
    let chars: Vec<char> = body.chars().collect();
    let mut out: Vec<Chunk> = Vec::new();
    let mut start = 0usize;

    if chars.is_empty() {
        return out;
    }

    // Skip leading whitespace so a passage never starts with it.
    while start < chars.len() && chars[start].is_whitespace() {
        start += 1;
    }

    let mut i = start;
    let mut last_break: Option<usize> = None;
    while i < chars.len() {
        if chars[i].is_whitespace() {
            last_break = Some(i);
        }
        if i.saturating_sub(start) + 1 >= CHUNK_TARGET_CHARS {
            let end = match last_break {
                Some(b) if b > start => b,
                _ => i + 1,
            };
            push_passage(&mut out, &chars, start, end);
            start = end;
            while start < chars.len() && chars[start].is_whitespace() {
                start += 1;
            }
            i = start;
            last_break = None;
            continue;
        }
        i += 1;
    }

    push_passage(&mut out, &chars, start, chars.len());
    out
}

/// Trim a `[start, end)` char window and record it as the next passage.
fn push_passage(out: &mut Vec<Chunk>, chars: &[char], start: usize, end: usize) {
    let end = end.min(chars.len());
    if start >= end {
        return;
    }
    let mut from = start;
    let mut to = end;
    while from < to && chars[from].is_whitespace() {
        from += 1;
    }
    while to > from && chars[to - 1].is_whitespace() {
        to -= 1;
    }
    if from >= to {
        return;
    }
    out.push(Chunk {
        index: out.len(),
        offset: from,
        text: chars[from..to].iter().collect(),
    });
}

/// The passage of `body` that best matches `query`: most query terms found,
/// then earliest occurrence. Falls back to the first passage (so a title-only
/// match still has a quote), and to `None` for an empty body.
pub(crate) fn best_chunk(body: &str, query: &str) -> Option<Chunk> {
    let all = chunks(body);
    if all.is_empty() {
        return None;
    }

    let terms: Vec<String> = query
        .split_whitespace()
        .map(|t| t.to_lowercase())
        .filter(|t| !t.is_empty())
        .collect();

    if terms.is_empty() {
        return Some(all[0].clone());
    }

    let mut best = all[0].clone();
    let mut best_score = 0usize;
    for chunk in &all {
        let lowered = chunk.text.to_lowercase();
        let score: usize = terms.iter().map(|t| lowered.matches(t).count()).sum();
        if score > best_score {
            best_score = score;
            best = chunk.clone();
        }
    }
    Some(best)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn empty_body_has_no_chunks() {
        assert!(chunks("").is_empty());
        assert!(chunks("   \n\t ").is_empty());
        assert!(best_chunk("", "anything").is_none());
    }

    #[test]
    fn short_body_is_one_chunk() {
        let body = "A short note about the budget.";
        let all = chunks(body);
        assert_eq!(all.len(), 1);
        assert_eq!(all[0].index, 0);
        assert_eq!(all[0].offset, 0);
        assert_eq!(all[0].text, body);
    }

    #[test]
    fn long_body_splits_into_target_sized_chunks() {
        let word = "lorem ";
        let body = word.repeat(2000); // 12 000 chars
        let all = chunks(&body);
        assert!(all.len() > 1, "a long body splits");
        for chunk in &all {
            assert!(
                chunk.text.chars().count() <= CHUNK_TARGET_CHARS,
                "a passage stays near the target: {}",
                chunk.text.chars().count()
            );
            assert!(!chunk.text.is_empty());
        }
    }

    #[test]
    fn offsets_point_at_the_passage_in_the_body() {
        let body = "alpha beta gamma delta epsilon ".repeat(200);
        let all = chunks(&body);
        let chars: Vec<char> = body.chars().collect();
        for chunk in &all {
            let start = chunk.offset;
            let end = start + chunk.text.chars().count();
            let slice: String = chars[start..end].iter().collect();
            assert_eq!(
                slice, chunk.text,
                "chunk {} must sit at its offset",
                chunk.index
            );
        }
    }

    #[test]
    fn run_without_whitespace_is_kept_whole() {
        let body = "会議で決定した事項".repeat(200); // 1800 chars, no spaces
        let all = chunks(&body);
        assert!(all.len() >= 2, "an unbroken run splits at the target");
        assert!(all[0].text.chars().count() <= CHUNK_TARGET_CHARS);
        assert_eq!(all[1].offset, all[0].text.chars().count());
    }

    #[test]
    fn best_chunk_prefers_the_matching_passage() {
        let body = format!(
            "{}pricing decision for the enterprise tier{}",
            "filler text about weather and trains ".repeat(40),
            " more filler about nothing in particular".repeat(40)
        );
        let chunk = best_chunk(&body, "pricing enterprise").expect("chunk");
        assert!(
            chunk.text.contains("pricing decision"),
            "the matching passage is picked: {}",
            chunk.text
        );

        // A title-only match has no passage term: fall back to the first one.
        let first = best_chunk(&body, "unrelatedword").expect("chunk");
        assert_eq!(first.index, 0);
    }
}
