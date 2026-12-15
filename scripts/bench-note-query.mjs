// Task 8 benchmark: Rust FTS5 retrieval over 5k docs / 100 queries.
//
// Thin wrapper that invokes the #[test] #[ignore] `bench_fts` benchmark in
// src-tauri/src/retrieval/fts.rs and prints its output (p50/p95 query time
// and index build time). The JS MiniSearch benchmark was removed with
// minisearch; these numbers are NOT directly comparable to the P1 baseline
// because the workload now runs in Rust (FTS5 + trigram) instead of JS.
//
// Run: node scripts/bench-note-query.mjs

import { execSync } from 'node:child_process';

const repoRoot = new URL('..', import.meta.url);
const srcTauri = new URL('src-tauri', repoRoot).pathname;

try {
  const out = execSync('cargo test --lib -- --ignored bench_fts --nocapture', {
    cwd: srcTauri,
    stdio: ['ignore', 'pipe', 'pipe'],
    encoding: 'utf8',
  });
  process.stdout.write(out);
} catch (err) {
  // execSync throws on non-zero exit; still print captured output so the
  // bench numbers are visible, then surface the error.
  if (err.stdout) process.stdout.write(String(err.stdout));
  if (err.stderr) process.stderr.write(String(err.stderr));
  throw err;
}
