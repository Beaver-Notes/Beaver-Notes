// Task 4 benchmark: 5k-note search baseline.
//
// Self-contained Node ESM script. It imports the real worktree source
// (src/utils/note/*.js) — not a copy — and exercises runNoteQuery against a
// freshly built MiniSearch index over 5,000 deterministic synthetic notes.
//
// The source modules use the "@/" Vite alias and pull in the Tauri crypto
// layer, which cannot resolve in plain Node. A tiny inline loader (registered
// via node:module `register`) maps "@/" to ./src and stubs the pure
// `isEncryptedContent` helper so only the real search code path runs. No flags,
// no network, no new dependencies, no benchmarking library.
//
// Run: node scripts/bench-note-query.mjs

import { register } from 'node:module';
import { pathToFileURL } from 'node:url';

const repoRoot = new URL('..', import.meta.url); // file://<worktree>/

const loaderCode = `export async function resolve(specifier, context, nextResolve) {
  if (specifier === '@/utils/crypto/encryption.js') {
    // Stub the pure helper only; the Tauri binding layer cannot run in Node.
    const code = 'export const isEncryptedContent = (v) => !!v && typeof v === \\'object\\' && v.ae === 6;';
    return { url: 'data:text/javascript;charset=utf-8,' + encodeURIComponent(code), shortCircuit: true };
  }
  if (specifier === '@/utils/speed.js') {
    // Stub speed: plain Node has no window global, so end() must be a no-op and
    // let search.js actually run MiniSearch instead of throwing into the substring pass.
    return { url: 'data:text/javascript;charset=utf-8,export const speed = () => ({ end: () => {} });', shortCircuit: true };
  }
  if (specifier.startsWith('@/')) {
    let target = specifier.replace('@/', 'src/');
    if (!target.includes('.')) target += '.js';
    return { url: new URL(target, ${JSON.stringify(repoRoot.href)}).href, shortCircuit: true };
  }
  return nextResolve(specifier, context);
}`;
await register(
  'data:text/javascript;charset=utf-8,' + encodeURIComponent(loaderCode),
  pathToFileURL('./').href,
);

const { runNoteQuery } = await import('../src/utils/note/note-query.js');
const { buildSearchIndex } = await import('../src/utils/note/search.js');

// ---------------------------------------------------------------------------
// Deterministic note generation (seeded LCG, no Math.random).
// ---------------------------------------------------------------------------
const WORDS = [
  'alpha','beta','gamma','delta','epsilon','zeta','eta','theta','iota','kappa',
  'lambda','mu','nu','xi','omicron','pi','rho','sigma','tau','upsilon',
  'phi','chi','psi','omega','apple','banana','cherry','date','elderberry',
  'fig','grape','honeydew','kiwi','lemon','mango','nectarine','orange','papaya','quince',
  'raspberry','strawberry','tangerine','ugli','vanilla','watermelon','xigua','yam','zucchini',
  'meeting','notes','project','idea','task','review','plan','summary','research','draft',
];
const LABELS = ['work','personal','todo','idea','meeting','research','draft','urgent','archive','reference'];

let seed = 0xC0FFEE;
const next = () => {
  seed = (seed * 1664525 + 1013904223) >>> 0;
  return seed;
};
const pick = (arr) => arr[next() % arr.length];

const NOTE_COUNT = 5000;
const notes = {};
const vocab = new Set();
for (let i = 0; i < NOTE_COUNT; i++) {
  const titleWords = [];
  for (let j = 0; j < (next() % 6 + 3); j++) titleWords.push(pick(WORDS));
  const title = titleWords.join(' ');
  const bodyWords = [];
  for (let j = 0; j < (next() % 40 + 10); j++) {
    const w = pick(WORDS);
    bodyWords.push(w);
    vocab.add(w);
  }
  const searchText = bodyWords.join(' ');
  const noteLabels = [];
  for (let j = 0; j < (next() % 4); j++) noteLabels.push(pick(LABELS));
  notes['note-' + i] = {
    id: 'note-' + i,
    title,
    searchText,
    labels: noteLabels,
    updatedAt: 1700000000000 + (next() % 1000000000),
    isLocked: false,
  };
}
const wordList = [...vocab];

// ---------------------------------------------------------------------------
// 100 representative queries: prefix / infix / #label / empty.
// ---------------------------------------------------------------------------
const makeQueries = () => {
  const queries = [];
  // prefix: leading slice of a real word
  for (let i = 0; i < 25; i++) {
    const w = pick(wordList);
    queries.push({ kind: 'prefix', q: w.slice(0, 3) });
  }
  // infix: middle slice of a real word (MiniSearch prefix index misses; substring pass covers)
  for (let i = 0; i < 25; i++) {
    const w = pick(wordList);
    if (w.length < 4) continue; // skip too-short words; always slice the middle
    queries.push({ kind: 'infix', q: w.slice(1, w.length - 1) });
  }
  // #label
  for (let i = 0; i < 25; i++) queries.push({ kind: 'label', q: '#' + pick(LABELS) });
  // empty
  for (let i = 0; i < 25; i++) queries.push({ kind: 'empty', q: '' });
  return queries;
};

// nearest-rank percentile: p-th value at rank ceil(p/100 * n).
const percentile = (sorted, p) => {
  const n = sorted.length;
  const rank = Math.ceil((p / 100) * n);
  return sorted[Math.max(0, Math.min(n - 1, rank - 1))];
};

const stats = (label, times) => {
  const sorted = [...times].sort((a, b) => a - b);
  return {
    label,
    count: times.length,
    p50: percentile(sorted, 50),
    p95: percentile(sorted, 95),
    min: sorted[0],
    max: sorted[sorted.length - 1],
  };
};

// ---------------------------------------------------------------------------
// Build the index through the real search.js code path, timed.
// ---------------------------------------------------------------------------
const t0 = performance.now();
buildSearchIndex(notes);
const indexBuildMs = performance.now() - t0;

// ---------------------------------------------------------------------------
// Warm up, then measure each query once.
// ---------------------------------------------------------------------------
const queries = makeQueries();
for (const { q } of queries) runNoteQuery(Object.values(notes), q);

const byKind = { prefix: [], infix: [], label: [], empty: [] };
const all = [];
for (const { kind, q } of queries) {
  const s = performance.now();
  runNoteQuery(Object.values(notes), q);
  const ms = performance.now() - s;
  byKind[kind].push(ms);
  all.push(ms);
}

const overall = stats('overall', all);
console.log(`notes: ${NOTE_COUNT}`);
console.log(`indexBuildMs: ${indexBuildMs.toFixed(3)}`);
console.log(`queries: ${all.length} (prefix: ${byKind.prefix.length}, infix: ${byKind.infix.length}, label: ${byKind.label.length}, empty: ${byKind.empty.length})`);
console.log(`queryMs p50: ${overall.p50.toFixed(3)}`);
console.log(`queryMs p95: ${overall.p95.toFixed(3)}`);
console.log(`queryMs min: ${overall.min.toFixed(3)} max: ${overall.max.toFixed(3)}`);
for (const kind of ['prefix', 'infix', 'label', 'empty']) {
  const s = stats(kind, byKind[kind]);
  console.log(`queryMs ${kind} p50: ${s.p50.toFixed(3)} p95: ${s.p95.toFixed(3)} count: ${s.count}`);
}
