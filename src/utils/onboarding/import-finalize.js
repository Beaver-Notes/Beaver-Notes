/** Post-import finalization for legacy and generic importers. Non-fatal safety nets, lazy deps stay out of onboarding chunk. */

export async function buildImportedSearchIndex(notesOverride) {
  const { useNoteStore } = await import('@/store/note');
  const { noteToSearchDoc } = await import('@/utils/note/search.js');
  const {
    rebuildLinkIndexFromAll,
    getLinkIndexJSON,
  } = await import('@/store/note/backlinks.ts');
  const { commands } = await import('@/lib/tauri/bindings');

  // Source from the caller-provided notes (frontend-led import) or the
  // in-memory note store; never read KV, which no longer holds note content.
  const notes =
    notesOverride ||
    Object.fromEntries(
      Object.entries(useNoteStore().data).filter(([id, n]) => n?.id === id)
    );
  const docs = [];
  for (const n of Object.values(notes)) {
    if (!n?.id || n.isLocked) continue;
    docs.push(noteToSearchDoc(n));
  }
  // Merge, never rebuild: `retrievalRebuild` treats its list as the whole
  // corpus and prunes every other note's row, so an import into a vault that
  // already had notes indexed would drop them out of search until each was
  // edited again. An upsert writes exactly the imported notes and leaves the
  // rest alone; they go in small batches so a large import is not one IPC call
  // per note.
  const MERGE_BATCH = 32;
  for (let i = 0; i < docs.length; i += MERGE_BATCH) {
    await Promise.all(
      docs
        .slice(i, i + MERGE_BATCH)
        .map((doc) => commands.retrievalUpsert(doc))
    );
  }
  rebuildLinkIndexFromAll(notes);

  const signatures = {};
  for (const n of Object.values(notes)) {
    if (n?.id) signatures[n.id] = n.updatedAt;
  }
  await commands.indexSave('', getLinkIndexJSON(), JSON.stringify(signatures));
}

export async function secureImportedAssets() {
  const { migrateAssetEncryption } = await import('@/lib/native/security.js');
  await migrateAssetEncryption();
}
