/** Shared legacy-store import core: convert note bodies, seed workspace meta, mark done. */

import { logger } from '@/utils/logger';
import { getAppDirectory } from '@/lib/native/app';
import { writeFile } from '@/lib/native/fs';

/** Ids the legacy app already deleted: they must never be imported again. */
export function legacyDeletedIdSet(legacyData) {
  return new Set(Object.keys(legacyData?.deletedIds || {}));
}

/**
 * Legacy note entries still alive, as `{ key, id, note }`. A legacy store can
 * key a note under a different id than the note carries, so a deleted id
 * filters both.
 */
export function liveLegacyNoteEntries(legacyData) {
  const deleted = legacyDeletedIdSet(legacyData);
  return Object.entries(legacyData?.notes || {})
    .map(([key, note]) => ({ key, id: note?.id || key, note }))
    .filter(({ key, id }) => !deleted.has(key) && !deleted.has(id));
}

/** Converter entries (`{ ...note, id }`) for the notes still alive. */
export function liveLegacyNotes(legacyData) {
  return liveLegacyNoteEntries(legacyData).map(({ id, note }) => ({
    ...note,
    id,
  }));
}

/**
 * Import legacy note content and metadata into the workspace Y.Doc.
 * Deleted notes are skipped at the source; existing meta is never overwritten.
 */
// LEGACY-MIGRATION: one-shot Electron-store -> Yjs import. Remove when the
// legacy import window closes.
export async function importLegacyNotesIntoWorkspace(
  legacyData,
  { legacyPassword, onConvertProgress, onStatus } = {},
) {
  const deleted = legacyDeletedIdSet(legacyData);
  const noteList = liveLegacyNotes(legacyData);

  onStatus?.('Migrating note content…');
  const { convertLegacyNotesToYjs, hasRealContent } = await import(
    '@/utils/onboarding/legacyContentToYjs.js'
  );

  const { loadWorkspaceDoc } = await import('@/lib/yjs/workspace-doc.js');
  await loadWorkspaceDoc();
  const allNoteIds = noteList.map((n) => n.id).filter(Boolean);
  let alreadyConvertedIds = new Set();
  if (allNoteIds.length > 0) {
    const { getSnapshots } = await import('@/lib/native/yjs.js');
    const snapshots = await getSnapshots(allNoteIds).catch((e) => {
      logger.warn('[onboarding] snapshot fetch failed:', e);
      return {};
    });
    // A snapshot can exist but hold only the empty paragraph a stranded
    // repair wrote: that note still needs its legacy content converted.
    alreadyConvertedIds = new Set(
      allNoteIds.filter((id) => hasRealContent(snapshots?.[id])),
    );
  }

  const convertResult = await convertLegacyNotesToYjs(noteList, {
    onProgress: onConvertProgress,
    legacyPassword: legacyPassword || undefined,
    alreadyConvertedIds,
    deletedIds: deleted,
  });
  logger.warn(
    '[onboarding] note content conversion complete:',
    JSON.stringify(convertResult),
  );

  try {
    const { ensureLegacyNotesPreview } = await import(
      '@/utils/onboarding/legacyContentToYjs.js'
    );
    if (legacyData?.notes) ensureLegacyNotesPreview(legacyData.notes);
  } catch (e) {
    logger.warn('[onboarding] preview enrich failed:', e);
  }
  onStatus?.('Migrating workspace…');

  const excludeIds = new Set([
    ...(convertResult.failures || []),
    ...(convertResult.skippedNotes || [])
      .map((s) => s.id)
      .filter((id) => id !== undefined && id !== null),
  ]);
  const { seedWorkspaceDocFromData } = await import('@/lib/yjs/meta-store.js');
  const seedResult = await seedWorkspaceDocFromData(
    legacyData?.notes || {},
    legacyData?.folders || {},
    legacyData?.labels || [],
    legacyData?.labelColors || {},
    legacyData?.deletedIds || {},
    legacyData?.deletedFolderIds || {},
    excludeIds,
    // Resume: keep meta the user may have edited since a partial import.
    { skipExistingNotes: true },
  );
  logger.warn(
    '[onboarding] workspace doc seeded from parsed data:',
    JSON.stringify(seedResult),
  );

  const { getWorkspaceDoc } = await import('@/lib/yjs/meta-doc.js');
  await writeLegacyImportMarker(getWorkspaceDoc().getMap('notes').keys());
  return { convertResult, seedResult };
}

/**
 * `.legacy-store-migrated` closes the one-shot import (the Rust copy only
 * writes `.legacy-store-copied`); only a completed seed writes it. The settled
 * ids are recorded first: a note deleted later in this app must not look like
 * one that was never imported. A failed write just offers the idempotent retry
 * again.
 */
// LEGACY-MIGRATION: closes the one-shot import (`.legacy-store-migrated`; the
// Rust copy only writes `.legacy-store-copied`). Remove with the import.
export async function writeLegacyImportMarker(settledIds = []) {
  try {
    const appDir = await getAppDirectory();
    if (!appDir) return false;
    await writeFile(
      `${appDir}/.legacy-store-imported.json`,
      JSON.stringify([...settledIds]),
    );
    await writeFile(`${appDir}/.legacy-store-migrated`, 'ok');
    return true;
  } catch (err) {
    logger.warn('[onboarding] import marker write failed:', err);
    return false;
  }
}
