import { useStorage } from '@/lib/storage';

// Notes this device knows are sealed under their own per-note key (shared
// outside the workspace), not the workspace key. Kept in the SQLite data
// store so the workspace-rotation note sweep survives a restart; the set is
// only a hint, the sweep re-checks the server's collaborator list before it
// rotates anything.
const OWN_KEY_IDS = 'noteOwnKeyIds';
const memory = new Set();
let loaded = false;

async function load() {
  if (loaded) return;
  loaded = true;
  try {
    const raw = await useStorage().get(OWN_KEY_IDS, []);
    if (Array.isArray(raw)) {
      for (const id of raw) if (typeof id === 'string' && id) memory.add(id);
    }
  } catch {
    // Storage unavailable: the in-memory set still covers this session.
  }
}

export async function markNoteOwnKey(noteId) {
  if (!noteId) return;
  await load();
  if (memory.has(noteId)) return;
  memory.add(noteId);
  try {
    await useStorage().set(OWN_KEY_IDS, [...memory]);
  } catch {
    // Best-effort: a lost marker only means the next sweep misses this note.
  }
}

export async function listNoteOwnKeyIds() {
  await load();
  return [...memory];
}
