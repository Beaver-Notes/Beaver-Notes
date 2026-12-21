import { ref, toRaw } from 'vue';
import { nanoid } from 'nanoid';
import { path } from '@/lib/tauri-bridge';
import { getAppDirectory } from '@/lib/native/app';
import { removePath } from '@/lib/native/fs';
import { deleteUpdates } from '@/lib/native/yjs.js';
import { hydrateNote, extractTextFromContent } from '@/utils/note/serializer.js';
import { noteDateEpoch } from '@/utils/note/timestamps.js';
import { buildNotePreview } from '@/utils/note/cardPreview.js';
import { isEncryptedContent, ensureKeyReadyForWrite } from '@/utils/crypto/encryption.js';
import { useFolderStore } from '../folder';
import { useUndoStore } from '../undo';
import { commands } from '@/lib/tauri/bindings';
import {
  deleteNoteFromSpotlight,
  indexNoteForSpotlight,
  reindexAllNotes,
} from '@/utils/platform/spotlightSync.js';
import { noteToSearchDoc } from '@/utils/note/search.js';
import {
  contentHasBody,
  loadLinkEdges,
  outgoingLinkTargets,
  rebuildLinkIndexForNote,
  removeNoteFromLinkIndex,
  rebuildLinkIndexFromAll,
  getLinkIndexJSON,
  loadLinkIndex,
} from './backlinks';
import {
  syncNoteMeta,
  removeNoteMeta,
  transactWorkspace,
} from '@/lib/yjs/workspace-doc';
import {
  markPendingNoteMeta,
  clearPendingNoteMeta,
} from '@/lib/yjs/shared';

export interface CardPreviewBlock {
  kind: string;
  text?: string;
  src?: string;
  alt?: string;
  rows?: { text: string; isHeader: boolean }[][];
  label?: string;
  tone?: string;
  checked?: boolean;
}

export interface CardPreview {
  version: number;
  blocks: CardPreviewBlock[];
  hasMore: boolean;
  mediaCount: number;
  visibleMediaCount: number;
}

export interface NoteData {
  id: string;
  title: string;
  content: any;
  labels: string[];
  createdAt: number;
  updatedAt: number;
  isBookmarked: boolean;
  isArchived: boolean;
  isLocked: boolean;
  isFullWidth: boolean;
  showWordCount?: boolean;
  wordCountLimit?: number | null;
  folderId: string | null;
  preview?: string;
  searchText?: string;
  cardPreview?: CardPreview;
  dir?: 'auto' | 'ltr' | 'rtl';
  access?: NoteAccess;
}

/**
 * Present only on notes shared with this account by invitation. The account is
 * a collaborator on this one note, not a member of the workspace holding it, so
 * the note is stored in the active workspace's meta doc and the owning
 * workspace id travels with the note instead of in a separate side map.
 */
export interface NoteAccess {
  role: 'editor' | 'viewer';
  workspaceId: string;
  by?: string;
}

export interface NoteState {
  data: Record<string, NoteData>;
  syncInProgress: boolean;
}

const _skipUndo = { value: false };

export function setSkipUndo(value: boolean): void {
  _skipUndo.value = value;
}

// WeakRef keeps only object identity: a strong ref here pinned one stale full
// document per note until sign-out. Primitive contents (legacy strings) use a
// boxed wrapper so value comparison keeps working.
const contentSignature: Map<string, WeakRef<object> | { primitive: unknown }> = new Map();

/**
 * Drop the content signatures. They hold note plaintext, so they are torn down
 * with the store on sign-out rather than outliving it.
 */
export function clearNoteContentSignatures(): void {
  contentSignature.clear();
  lastIndexState.clear();
}

const indexSignature: Map<string, string> = new Map();

// Derived-data deferral. preview/searchText/link-index are derived views of
// content: rebuilding them inside the 300ms persist loop costs three
// full-document walks plus a MiniSearch re-tokenization on every typing
// burst. The durable content write lives in the yjs flush, so derived data
// lands on idle time instead — and is flushed synchronously on
// pagehide/visibilitychange so app close never loses it.
const DERIVED_DEFER_MS = 1500;
const derivedPending = new Map<string, NoteStoreThis>();
let derivedTimer: ReturnType<typeof setTimeout> | null = null;
let derivedHooksInstalled = false;

function derivedFlushOne(id: string): void {
  // Read BEFORE deleting: deleting first left `store` undefined for every
  // flush, so derived data (preview/searchText/link-index/saveNote/meta)
  // silently never updated for notes over the threshold.
  const store = derivedPending.get(id) ?? undefined;
  derivedPending.delete(id);
  const note = store?.data[id];
  if (!store || !note || note.isLocked || isEncryptedContent(note.content)) return;
  const rawContent = toRaw(note.content);
  const { cardPreview, preview } = buildNotePreview({
    content: rawContent,
    preview: note.preview,
    searchText: note.searchText,
    hidden: false,
  });
  note.preview = preview;
  note.cardPreview = cardPreview as CardPreview;
  note.searchText = extractTextFromContent(rawContent) || note.searchText;
  if (rebuildLinkIndexForNote(id, rawContent)) scheduleLinkWrite(id);
  void saveNote(id, note);
  syncNoteMeta(note);
}

// The link graph is rows in `note_links` (one per edge), so a save rewrites
// only the note it saved. It used to be one encrypted kv blob written only on
// load, which is why a link made in a session never reached the next launch.
const LINK_WRITE_DEBOUNCE_MS = 400;
const pendingLinkWrites = new Map<string, ReturnType<typeof setTimeout>>();

async function writeNoteLinks(noteId: string): Promise<void> {
  try {
    await commands.linksReplace(noteId, outgoingLinkTargets(noteId));
  } catch (error) {
    console.warn('[links] failed to write edges for', noteId, error);
  }
}

/** Write every note whose edges changed while the timer was pending. */
export function flushLinkWrites(): void {
  for (const [noteId, timer] of pendingLinkWrites) {
    clearTimeout(timer);
    void writeNoteLinks(noteId);
  }
  pendingLinkWrites.clear();
}

function scheduleLinkWrite(noteId: string): void {
  const pending = pendingLinkWrites.get(noteId);
  if (pending) clearTimeout(pending);
  pendingLinkWrites.set(
    noteId,
    setTimeout(() => {
      pendingLinkWrites.delete(noteId);
      void writeNoteLinks(noteId);
    }, LINK_WRITE_DEBOUNCE_MS),
  );
}

export function flushDerivedUpdates(): void {
  // The link graph is derived too: a pagehide flush must not leave an edge
  // behind the debounce.
  flushLinkWrites();
  if (derivedTimer) {
    clearTimeout(derivedTimer);
    derivedTimer = null;
  }
  for (const id of derivedPending.keys()) {
    try {
      derivedFlushOne(id);
    } catch (err) {
      console.error('[store] derived flush failed for', id, err);
      derivedPending.delete(id);
    }
  }
}

function scheduleDerivedUpdate(id: string, store: NoteStoreThis): void {
  derivedPending.set(id, store);
  if (derivedTimer) return;
  derivedTimer = setTimeout(flushDerivedUpdates, DERIVED_DEFER_MS);
  if (!derivedHooksInstalled && typeof window !== 'undefined') {
    derivedHooksInstalled = true;
    const flushAll = () => flushDerivedUpdates();
    window.addEventListener('pagehide', flushAll);
    document.addEventListener('visibilitychange', () => {
      if (document.visibilityState === 'hidden') flushAll();
    });
  }
}

// Last state pushed into MiniSearch per note id. `syncSearchIndex` records it
// on every upsert (it never skips); the meta-doc projection loop consults it
// to drop its redundant re-index — the projection re-fires for every typing
// burst although searchText is not a meta field, so without this each burst
// re-tokenized large notes ~150ms after saveNote had just done the same work.
const lastIndexState: Map<string, string> = new Map();

// Incremental folder counts avoid O(n) rebuild. Version counter busts Pinia getter cache.
const folderCounts: Map<string | null, number> = new Map();
const folderCountsVersion = ref(0);

function bumpFolderCounts() {
  folderCountsVersion.value++;
}

function incrementFolderCount(folderId: string | null) {
  const key = folderId ?? null;
  folderCounts.set(key, (folderCounts.get(key) || 0) + 1);
  bumpFolderCounts();
}

function decrementFolderCount(folderId: string | null) {
  const key = folderId ?? null;
  const count = folderCounts.get(key) || 0;
  if (count <= 1) {
    folderCounts.delete(key);
  } else {
    folderCounts.set(key, count - 1);
  }
  bumpFolderCounts();
}

function initFolderCounts(data: Record<string, NoteData>) {
  folderCounts.clear();
  for (const note of Object.values(data)) {
    incrementFolderCount(note.folderId);
  }
  bumpFolderCounts();
}

/** Rebuild after Yjs hydration, which writes data directly. */
export function rebuildFolderCounts(this: NoteStoreThis) {
  initFolderCounts(this.data);
}



export function notes(state: NoteState) {
  return Object.values(state.data);
}

export function getById(state: NoteState) {
  return (id: string) => state.data[id];
}

export function getByFolder(state: NoteState) {
  return (folderId: string | null = null) =>
    Object.values(state.data).filter((note) => note.folderId === folderId);
}

export function getNotesCountByFolder(state: NoteState) {
  return (folderId: string | null = null) => {
    let count = 0;
    for (const note of Object.values(state.data)) {
      if (note.folderId === folderId) count++;
    }
    return count;
  };
}

// Bumped only when a change can move a note between lists. `patchLocal`
// replaces `data[id]` with a new object, so anything holding the old reference
// (the home list's query results, for one) keeps the old flags: archiving a note
// left it on the home page until the next query. A listener on this counter
// re-reads instead, and it stays O(1) per change — the content writes that run
// per keystroke do not touch it.
const LIST_FIELDS = new Set([
  'isArchived',
  'isBookmarked',
  'folderId',
  'labels',
  'title',
]);
const listRevision = ref(0);

function bumpListRevision() {
  listRevision.value += 1;
}

/** Revision of every field the note lists are built from. */
export function notesListRevision(): number {
  return listRevision.value;
}

/** Precomputed folder counts, maintained incrementally. Avoids O(n) rebuild. */
export function notesCountByFolder(_state: NoteState): Map<string | null, number> {
  // Read version counter so getter re-evaluates on count change.
  void folderCountsVersion.value;
  return new Map(folderCounts);
}


export function getFolderContents(state: NoteState) {
  return (folderId: string | null = null) => {
    const notes = Object.values(state.data)
      .filter((note) => note.folderId === folderId)
      .sort(
        (a, b) =>
          (noteDateEpoch(b.updatedAt) ?? 0) - (noteDateEpoch(a.updatedAt) ?? 0),
      );

    const folders = useFolderStore()
      .getByParent(folderId)
      .sort((a, b) => a.name.localeCompare(b.name));

    return { folders, notes };
  };
}

export interface NoteStoreThis {
  data: Record<string, NoteData>;
  patchLocal(id: string, data?: Record<string, any>): NoteData | null;
  persist(id: string): Promise<NoteData | null>;
  persistMeta(id: string): Promise<NoteData | null>;
  delete(id: string): Promise<string>;
  addMany?(notes: NoteData[]): Promise<void>;
}

export async function retrieve(this: NoteStoreThis): Promise<Record<string, NoteData>> {
  try {
    // Data already from Yjs workspace doc, no KV reads.

    initFolderCounts(this.data);

    let coldStart = false;
    let indexChanged = false;

    // Try to load and reconcile persisted indexes
    try {
      const snapshotResult = await commands.indexLoad();
      if (snapshotResult.status === 'ok' && snapshotResult.data) {
        const snapshot = snapshotResult.data;
        // The link graph is rows now (`note_links`), hydrated whole. A vault
        // written by the previous version carries it in one kv blob, adopted
        // once here; the blob is still written below, so a vault that dies
        // mid-migration retries on the next launch instead of losing edges.
        const edges = await commands.linksAll();
        if (edges.status === 'ok' && edges.data.length) {
          loadLinkEdges(edges.data);
        } else if (snapshot.linksJson) {
          loadLinkIndex(snapshot.linksJson);
          const legacy = JSON.parse(snapshot.linksJson) || {};
          for (const sourceId of Object.keys(legacy.outgoingIndex ?? {})) {
            void commands.linksReplace(sourceId, outgoingLinkTargets(sourceId));
          }
        }
        const signatures = JSON.parse(snapshot.signaturesJson || '{}');

        // Incremental patch: update only changed notes
        for (const note of Object.values(this.data)) {
          if (!note?.id) continue;
          if (note.isLocked || isEncryptedContent(note.content)) {
            // A persisted snapshot can still hold a note that was locked later.
            void commands.retrievalRemove(note.id);
            lastIndexState.delete(note.id);
            indexChanged = true;
            continue;
          }
          const noteUpdatedAt = noteDateEpoch(note.updatedAt) ?? 0;
          const signatureUpdatedAt = noteDateEpoch(signatures[note.id]) ?? 0;
          if (!signatureUpdatedAt || noteUpdatedAt > signatureUpdatedAt) {
            // Only touch the indexes when the note carries its content (or a
            // full extracted searchText) in memory. Notes whose content lives
            // only in their Yjs doc would otherwise overwrite their complete
            // persisted index entry with empty/truncated text.
            if (note.content || note.searchText) {
              void commands.retrievalUpsert(noteToSearchDoc(note));
              // Only a document can be re-indexed for links. For a note whose
              // content lives in its Yjs doc the store holds an empty mirror at
              // load, and rebuilding from it dropped every backlink the
              // persisted index had for that note — a restart emptied the graph.
              if (contentHasBody(note.content)) {
                if (rebuildLinkIndexForNote(note.id, note.content)) {
                  scheduleLinkWrite(note.id);
                }
              }
            }
            signatures[note.id] = noteUpdatedAt;
            indexChanged = true;
          }
        }
        // Remove deleted notes from indexes
        for (const id of Object.keys(signatures)) {
          if (!this.data[id]) {
            lastIndexState.delete(id);
            void commands.retrievalRemove(id);
            removeNoteFromLinkIndex(id);
            void commands.linksReplace(id, []);
            delete signatures[id];
            indexChanged = true;
          }
        }
        // Persist updated links + signatures only when something changed.
        // The search snapshot is owned by Rust (_fts:snapshot) via retrievalRebuild/upsert.
        if (indexChanged) {
          await commands.indexSave(
            '',
            getLinkIndexJSON(),
            JSON.stringify(signatures)
          );
        }
      } else {
        coldStart = true;
      }
    } catch (indexError) {
      // Corrupt persisted index: fall back to rebuild.
      console.error(
        'Persisted index invalid; falling back to full rebuild:',
        indexError
      );
      coldStart = true;
    }

    // Skip Spotlight reindex when nothing changed
    if (coldStart) {
      // No persisted index snapshot (first launch / rebuilt storage): pull
      // full text out of the per-note Yjs docs in one batch, build SearchDocs,
      // and populate the Rust index so subsequent launches load instantly.
      try {
        const { ensureSearchTextFromSnapshots } = await import(
          '@/lib/yjs/meta-store.js'
        );
        await ensureSearchTextFromSnapshots(this.data);
      } catch (err) {
        console.error('Search-text backfill failed:', err);
      }
      const docs = [];
      for (const note of Object.values(this.data)) {
        if (!note?.id) continue;
        if (note.isLocked || isEncryptedContent(note.content)) continue;
        docs.push(noteToSearchDoc(note));
      }
      rebuildLinkIndexFromAll(this.data);
      try {
        await commands.retrievalRebuild(docs);
      } catch (err) {
        console.error('Rebuilding search index failed:', err);
      }
      try {
        const signatures: Record<string, number> = {};
        for (const note of Object.values(this.data)) {
          if (note?.id) signatures[note.id] = note.updatedAt || Date.now();
        }
        await commands.indexSave(
          '',
          getLinkIndexJSON(),
          JSON.stringify(signatures)
        );
      } catch (err) {
        console.error('Persisting search index failed:', err);
      }
    }

    if (coldStart || indexChanged) {
      reindexAllNotes(this.data).catch((err) =>
        console.warn('[spotlight] reindex failed:', err?.message || err)
      );
    }
    return this.data;
  } catch (error) {
    console.error('Error retrieving notes:', error);
    throw error;
  }
}


export async function add(this: NoteStoreThis, note: Partial<NoteData> & Record<string, any> = {}): Promise<NoteData> {
  try {
    await ensureKeyReadyForWrite();
    const folderId = await resolveFolderId(note.folderId);
    const id = note.id || nanoid();
    const newNote = {
      id,
      title: '',
      content: { type: 'doc', content: [] },
      labels: [],
      createdAt: Date.now(),
      updatedAt: Date.now(),
      isBookmarked: false,
      isArchived: false,
      isLocked: false,
      isFullWidth: false,
      showWordCount: false,
      wordCountLimit: null,
      dir: 'auto' as const,
      ...note,
      folderId,
    } as NoteData;

    this.data[id] = hydrateNote(newNote);
    incrementFolderCount(this.data[id].folderId);
    // Guard against meta-doc observer eviction while the meta write is in
    // flight: the note is in Pinia before it exists in the Yjs doc.
    markPendingNoteMeta(id);
    try {
      await saveNote(id, this.data[id]);
      // Content lives in Yjs: write at creation so editor finds it immediately.
      const { writeNoteContentToYjs } = await import('@/utils/note/contentToYjs.js');
      await writeNoteContentToYjs(id, this.data[id].content);
      rebuildLinkIndexForNote(id, this.data[id].content);
      syncNoteMeta(this.data[id]);
    } finally {
      clearPendingNoteMeta(id);
    }

    return this.data[id];
  } catch (error) {
    console.error('Error adding note:', error);
    throw error;
  }
}

export async function addMany(this: NoteStoreThis, notes: NoteData[]): Promise<void> {
  if (!notes.length) return;

  await ensureKeyReadyForWrite();

  for (const note of notes) {
    this.data[note.id] = hydrateNote(note);
    incrementFolderCount(this.data[note.id].folderId);
    markPendingNoteMeta(note.id);
  }

  // Content must be durable before the meta lands: committing meta first and
  // then failing the content write strands the card (and the pending guard was
  // cleared in `finally`, so the observer could evict/repair it away).
  const { writeNotesContentToYjs } = await import('@/utils/note/contentToYjs.js');
  await writeNotesContentToYjs(notes);

  transactWorkspace(() => {
    for (const note of notes) {
      syncNoteMeta(this.data[note.id]);
    }
  });

  // Only now is it safe to drop the guard: meta exists for every note.
  for (const note of notes) {
    clearPendingNoteMeta(note.id);
  }

  // Index the new notes in Rust incrementally; locked/encrypted notes are excluded.
  for (const note of notes) {
    if (!note?.id || note.isLocked || isEncryptedContent(note.content)) continue;
    void commands.retrievalUpsert(noteToSearchDoc(note));
  }
  rebuildLinkIndexFromAll(this.data);
  reindexAllNotes(this.data).catch((err) =>
    console.warn('[spotlight] reindex failed:', err?.message || err)
  );

  // Persist links + signatures for next startup. The search snapshot is owned
  // by Rust (_fts:snapshot) via retrievalRebuild/upsert.
  const signatures: Record<string, number> = {};
  for (const note of Object.values(this.data)) {
    if (note?.id) signatures[note.id] = note.updatedAt;
  }
  await commands.indexSave('', getLinkIndexJSON(), JSON.stringify(signatures));
}

export async function update(this: NoteStoreThis, id: string, data: Record<string, any> = {}): Promise<NoteData> {
  try {
    if (data.folderId !== undefined && data.folderId !== null) {
      const folderStore = useFolderStore();
      if (!(await folderStore.exists(data.folderId))) {
        throw new Error('Specified folder does not exist');
      }
    }

    const prevBm = this.data[id]?.isBookmarked;
    const prevArch = this.data[id]?.isArchived;

    this.patchLocal(id, data);
    await this.persist(id);
    syncNoteMeta(this.data[id]);

    if (
      prevBm !== undefined &&
      data.isBookmarked !== undefined &&
      prevBm !== data.isBookmarked
    ) {
      useUndoStore().push({
        type: 'toggle-bookmark',
        notes: [{ id, prev: prevBm }],
      });
    }

    if (
      prevArch !== undefined &&
      data.isArchived !== undefined &&
      prevArch !== data.isArchived
    ) {
      useUndoStore().push({
        type: 'toggle-archive',
        notes: [{ id, prev: prevArch }],
        folders: [],
      });
    }

    return this.data[id];
  } catch (error) {
    console.error('Error updating note:', error);
    throw error;
  }
}

export function patchLocal(this: NoteStoreThis, id: string, data: Record<string, any> = {}): NoteData | null {
  if (!this.data[id]) return null;

  const prevFolderId = this.data[id].folderId;
  const movesList = Object.keys(data).some((key) => LIST_FIELDS.has(key));
  this.data[id] = hydrateNote({
    ...this.data[id],
    ...data,
    updatedAt: data.updatedAt ?? Date.now(),
  });

  if (data.folderId !== undefined && data.folderId !== prevFolderId) {
    decrementFolderCount(prevFolderId);
    incrementFolderCount(data.folderId);
  }

  if (movesList) bumpListRevision();

  return this.data[id];
}

export async function persist(this: NoteStoreThis, id: string): Promise<NoteData | null> {
  if (!this.data[id]) return null;

  await ensureKeyReadyForWrite();

  const note = this.data[id];
  const sig = contentSignature.get(id);
  const prevContent = sig instanceof WeakRef ? sig.deref() : sig?.primitive;
  const contentChanged = note.content !== prevContent;

  // Derived data (preview/searchText/link-index/search/spotlight) is a view
  // of content: rebuilding it inside the 300ms persist burst costs three
  // full-document walks plus a MiniSearch re-tokenization on every burst —
  // for every note size, not just huge ones. Route all content changes
  // through the deferred flush (trailing 1.5s debounce, flushed on
  // pagehide/visibilitychange). Title/label-only changes stay on the
  // immediate path below.
  if (contentChanged && !note.isLocked && !isEncryptedContent(note.content)) {
    scheduleDerivedUpdate(id, this);
  }

  if (!contentChanged) {
    const indexKey = `${note.title}\0${(note.searchText || '').length}\0${(note.labels || []).join()}`;
    if (indexKey !== indexSignature.get(id)) {
      await saveNote(id, note);
    }
  }

  // patchLocal replaces the note object instead of mutating it, so `note` above is
  // a detached snapshot: an edit landing during the await would push the snapshot's
  // stale title into the shared meta doc and overwrite the newer edit. Re-read the
  // live note for the meta write.
  const live = this.data[id] ?? note;
  syncNoteMeta(live);

  // Signatures stay keyed to what was actually written above, so an edit that raced
  // this persist is still seen as dirty by the next one. WeakRef: identity only —
  // the proxy identity still matches because Vue returns the same proxy per target.
  const sigContent = note.content;
  contentSignature.set(
    id,
    sigContent && typeof sigContent === 'object'
      ? new WeakRef(sigContent as object)
      : ({ primitive: sigContent } as unknown as WeakRef<object>),
  );
  indexSignature.set(id, `${note.title}\0${(note.searchText || '').length}\0${(note.labels || []).join()}`);

  scheduleSharedNotePush(id);

  return live;
}

export async function persistMeta(this: NoteStoreThis, id: string): Promise<NoteData | null> {
  if (!this.data[id]) return null;
  await ensureKeyReadyForWrite();
  const note = this.data[id];

  // Content unchanged: skip preview/searchText walks, MiniSearch/Spotlight, link reindex.

  syncNoteMeta(note);
  scheduleSharedNotePush(id);
  return note;
}

export async function deleteNote(this: NoteStoreThis, id: string): Promise<string> {
  try {
    const snapshot = !_skipUndo.value && this.data[id]
      ? await snapshotNoteForUndo(this.data[id])
      : null;

    const lastEditedNote = localStorage.getItem('lastNoteEdit');
    if (lastEditedNote === id) localStorage.removeItem('lastNoteEdit');

    const folderId = this.data[id]?.folderId;
    delete this.data[id];
    if (folderId !== undefined) decrementFolderCount(folderId);
    contentSignature.delete(id);
    indexSignature.delete(id);
    removeNoteFromLinkIndex(id);
    // The rows are the graph: a deleted note must not keep edges behind.
    void commands.linksReplace(id, []);

    // Content lives per-note in Yjs: wipe it, Yjs delete is tombstone.
    // Await so undo restore cannot race an in-flight wipe.
    try {
      await deleteUpdates(id);
    } catch (error) {
      console.warn('[note] failed to delete Yjs updates for', id, error);
    }

    lastIndexState.delete(id);
    void commands.retrievalRemove(id);

    deleteNoteFromSpotlight(id);

    removeNoteMeta(id);

    // Best-effort cleanup of asset files on disk. For undoable deletes, stash
    // so CMD+Z can restore files; otherwise remove permanently.
    let assetsTrashDir: string | null = null;
    try {
      if (snapshot) {
        const { stashNoteAssets } = await import('@/utils/note/assetTrash.js');
        assetsTrashDir = await stashNoteAssets(id);
      } else {
        const appDirectory = await getAppDirectory();
        if (appDirectory) {
          const assetDir = path.join(appDirectory, 'assets', id);
          await removePath(assetDir);
        }
      }
    } catch (fileError) {
      console.warn('Error handling note asset files:', fileError);
    }

    if (snapshot) {
      const snapshotData = snapshot as unknown as Record<string, unknown>;
      if (assetsTrashDir) {
        snapshotData._undoAssetsTrashDir = assetsTrashDir;
      }
      useUndoStore().push({
        type: 'bulk-delete',
        items: [{ type: 'note', data: snapshotData }],
      });
    } else if (assetsTrashDir) {
      const { discardStashedAssets } = await import('@/utils/note/assetTrash.js');
      await discardStashedAssets(assetsTrashDir);
    }

    return id;
  } catch (error) {
    console.error('Error deleting note:', error);
    throw error;
  }
}

// No deletedIds tombstones: Yjs delete plus yjs_delete is tombstone. No-op for compat.
export async function cleanupDeletedIds(this: NoteStoreThis, _days = 30): Promise<string[]> {
  return [];
}


export async function moveToFolder(this: NoteStoreThis, noteIds: string[], folderId: string | null): Promise<NoteData[]> {
  try {
    const targetFolderId = folderId ?? null;
    if (targetFolderId !== null) {
      const folderStore = useFolderStore();
      if (!(await folderStore.exists(targetFolderId))) {
        throw new Error('Target folder does not exist');
      }
    }

    const undoNotes: { id: string; prevFolderId: string | null | undefined }[] = [];
    const updatePromises: Promise<NoteData | null>[] = [];
    for (const noteId of noteIds) {
      if (!this.data[noteId]) continue;
      if ((this.data[noteId].folderId ?? null) === targetFolderId) continue;
      undoNotes.push({
        id: noteId,
        prevFolderId: this.data[noteId].folderId,
      });
      this.patchLocal(noteId, { folderId: targetFolderId });
      updatePromises.push(this.persistMeta(noteId));
    }

    if (!undoNotes.length) return [];

    await Promise.all(updatePromises);

    useUndoStore().push({ type: 'move', notes: undoNotes, folders: [] });
    return undoNotes.map((n) => this.data[n.id]);
  } catch (error) {
    console.error('Error moving multiple notes to folder:', error);
    throw error;
  }
}

export async function normalizeInvalidFolderIds(this: NoteStoreThis): Promise<string[]> {
  const folderStore = useFolderStore();
  const invalid = Object.values(this.data).filter(
    (note) => note?.id && note.folderId && !folderStore.exists(note.folderId)
  );

  for (const note of invalid) {
    this.patchLocal(note.id, { folderId: null });
    await this.persistMeta(note.id);
  }

  return invalid.map((note) => note.id);
}

// Manual per-note extraction retry (card chip entry point). Delegates to the
// shared lib helper via dynamic import: retryExtraction statically imports
// this store, so a static import back would cycle.
export async function retryNoteExtraction(this: NoteStoreThis, id: string): Promise<boolean> {
  const { retrySingleExtraction } = await import('@/lib/share/retryExtraction');
  return retrySingleExtraction(id);
}

export async function addLabel(this: NoteStoreThis, id: string, labelId: string): Promise<string | undefined> {
  try {
    if (!this.data[id]) {
      console.error('Note not found');
      return;
    }

    if (this.data[id].labels.includes(labelId)) return labelId;

    await ensureKeyReadyForWrite();

    this.data[id] = hydrateNote({
      ...this.data[id],
      labels: [...this.data[id].labels, labelId],
      updatedAt: Date.now(),
    });

    await saveNote(id, this.data[id]);
    syncNoteMeta(this.data[id]);
    scheduleSharedNotePush(id);

    return labelId;
  } catch (error) {
    console.error('Error adding label:', error);
    throw error;
  }
}

export async function removeLabel(this: NoteStoreThis, id: string, labelId: string): Promise<string | undefined> {
  try {
    if (!this.data[id]) {
      console.error('Note not found');
      return;
    }

    const idx = this.data[id].labels.indexOf(labelId);
    if (idx === -1) return;

    await ensureKeyReadyForWrite();

    const labels = [...this.data[id].labels];
    labels.splice(idx, 1);
    this.data[id] = hydrateNote({
      ...this.data[id],
      labels,
      updatedAt: Date.now(),
    });

    await saveNote(id, this.data[id]);
    syncNoteMeta(this.data[id]);
    scheduleSharedNotePush(id);

    return labelId;
  } catch (error) {
    console.error('Error removing label:', error);
    throw error;
  }
}


/** Sync note into local search index after storage write. Uses precomputed searchText, no serialisation. Stale index degrades to no results. */
function searchStateOf(note: NoteData): string {
  return `${note.title || ''}\0${note.searchText || ''}\0${(note.labels || []).join('\u0001')}`;
}

export async function syncSearchIndex(note: NoteData): Promise<void> {
  if (!note?.id) return;
  if (note.isLocked || isEncryptedContent(note.content)) {
    // A note that became locked stays findable unless its index entry is dropped.
    void commands.retrievalRemove(note.id);
    lastIndexState.delete(note.id);
    return;
  }
  lastIndexState.set(note.id, searchStateOf(note));
  void commands.retrievalUpsert(noteToSearchDoc(note));
}

/** True when the MiniSearch entry for this note already matches its current title/searchText/labels. */
export function isSearchIndexCurrent(note: NoteData): boolean {
  if (!note?.id) return false;
  return lastIndexState.get(note.id) === searchStateOf(note);
}

/**
 * Queue a note-scoped push for a note shared with this account. The Rust
 * workspace push skips notes this account only collaborates on and the shared
 * note fetch is one-shot, so without this the write stays on this device.
 * Fire-and-forget: a push that fails is a sync condition, not a failed save.
 * Imported lazily because the composable pulls this store back in.
 */
function scheduleSharedNotePush(id: string): void {
  void import('@/composable/useSharedNotes')
    .then((m) => m.scheduleSharedNotePush(id))
    .catch((error) => {
      console.warn('[note] failed to schedule shared note push:', error);
    });
}

export async function saveNote(id: string, noteData: NoteData): Promise<void> {
  await syncSearchIndex(noteData);
  indexNoteForSpotlight(noteData);
}

async function snapshotNoteForUndo(note: NoteData): Promise<NoteData> {
  const snapshot = JSON.parse(JSON.stringify(note)) as NoteData;
  if (!snapshot?.id) return Promise.resolve(snapshot);

  return import('@/lib/yjs/meta-store.js')
    .then(({ readNoteContents }) => readNoteContents([snapshot.id]))
    .then((contents) => {
      const content = (contents as Record<string, unknown>)?.[snapshot.id];
      if (content && typeof content === 'object') snapshot.content = content;
      return snapshot;
    })
    .catch((error) => {
      console.warn('[note] failed to snapshot content for undo', snapshot.id, error);
      return snapshot;
    });
}

async function resolveFolderId(folderId: string | null | undefined): Promise<string | null> {
  if (folderId === undefined || folderId === null) return null;
  return useFolderStore().exists(folderId) ? folderId : null;
}
