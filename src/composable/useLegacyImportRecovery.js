/**
 * Offer an explicit recovery import when the legacy store still holds notes the
 * workspace never imported (an install whose old copy marker closed the import
 * before the notes were seeded). Never imports on its own: the banner asks.
 */

import { computed, reactive } from 'vue';
import { getInternalSetting, setInternalSetting } from '@/lib/settings-internal';
import {
  getAppDirectory,
  getMigrationStatus,
  readLegacyData,
} from '@/lib/native/app';
import { readFile } from '@/lib/native/fs';
import { getWorkspaceDoc } from '@/lib/yjs/meta-doc.js';
import { unwrapLegacyData } from '@/utils/platform/legacyLock';
import { useTranslations } from '@/composable/useTranslations';
import { logger } from '@/utils/logger';
import { liveLegacyNoteEntries } from '@/utils/onboarding/legacyStoreImport';

export const LEGACY_RECOVERY_DISMISSED_KEY = 'legacyImportRecoveryDismissed';

/**
 * Legacy note keys that are neither deleted in the legacy app nor present in
 * the workspace meta. A note keyed differently from its own id counts as
 * present when either form is there, so recovery never duplicates it.
 */
export function missingLegacyNoteIds(legacyData, existingIds) {
  const existing =
    existingIds instanceof Set ? existingIds : new Set(existingIds || []);
  return liveLegacyNoteEntries(legacyData)
    .filter(({ key, id }) => !existing.has(key) && !existing.has(id))
    .map(({ key }) => key);
}

async function readLegacyStore() {
  const status = await getMigrationStatus();
  const legacyDir = status?.legacyDir;
  if (!legacyDir || !status?.alreadyMigrated) return null;
  const raw = await readLegacyData(legacyDir);
  if (!raw) return null;
  return unwrapLegacyData(JSON.parse(raw));
}

/**
 * Ids a past import already settled. Without this a note the user deleted in
 * this app (its legacy copy still exists) would look "never imported" forever.
 * Older installs have no manifest: their comparison falls back to the meta.
 */
async function readSettledIds() {
  try {
    const appDir = await getAppDirectory();
    if (!appDir) return new Set();
    const raw = await readFile(`${appDir}/.legacy-store-imported.json`);
    const ids = JSON.parse(raw);
    return new Set(Array.isArray(ids) ? ids : []);
  } catch {
    return new Set();
  }
}

export function useLegacyImportRecovery() {
  const { translations } = useTranslations();
  const banner = reactive({ show: false, busy: false, missing: 0, error: '' });

  const copy = computed(() => {
    const t = translations.value?.app || {};
    if (banner.busy) {
      return {
        content: t.legacyImportRecovering || 'Importing missing notes…',
        primaryText: t.importMissingNotes || 'Import missing notes',
        secondaryText: t.dismiss || 'Dismiss',
      };
    }
    const base =
      t.legacyNotesRecovery ||
      '{count} note(s) from your old Beaver Notes data were never imported.';
    return {
      content: banner.error
        ? banner.error
        : base.replace('{count}', String(banner.missing)),
      primaryText: t.importMissingNotes || 'Import missing notes',
      secondaryText: t.dismiss || 'Dismiss',
    };
  });

  const knownNoteIds = async () =>
    new Set([
      ...getWorkspaceDoc().getMap('notes').keys(),
      ...(await readSettledIds()),
    ]);

  const detect = async () => {
    banner.error = '';
    try {
      if (await getInternalSetting(LEGACY_RECOVERY_DISMISSED_KEY)) return;
      const legacyData = await readLegacyStore();
      if (!legacyData) return;
      const missing = missingLegacyNoteIds(legacyData, await knownNoteIds());
      banner.missing = missing.length;
      banner.show = missing.length > 0;
    } catch (err) {
      logger.warn(
        '[app] legacy import recovery check failed:',
        err?.message || err,
      );
    }
  };

  const dismiss = async () => {
    banner.show = false;
    try {
      await setInternalSetting(LEGACY_RECOVERY_DISMISSED_KEY, true);
    } catch (err) {
      logger.warn(
        '[app] legacy recovery dismissal write failed:',
        err?.message || err,
      );
    }
  };

  // Explicit, user-triggered repair: import only the notes the workspace meta
  // does not have, keeping every existing entry and skipping legacy deletions.
  const repair = async () => {
    if (banner.busy) return;
    banner.busy = true;
    banner.error = '';
    try {
      const legacyData = await readLegacyStore();
      if (!legacyData) {
        banner.show = false;
        return;
      }
      const existing = await knownNoteIds();
      const missing = new Set(missingLegacyNoteIds(legacyData, existing));
      const notes = Object.fromEntries(
        Object.entries(legacyData.notes || {}).filter(([key]) =>
          missing.has(key),
        ),
      );
      if (Object.keys(notes).length === 0) {
        banner.show = false;
        return;
      }
      const { importLegacyNotesIntoWorkspace } = await import(
        '@/utils/onboarding/legacyStoreImport.js'
      );
      await importLegacyNotesIntoWorkspace({ ...legacyData, notes });
      const { writeStoresFromWorkspace } = await import(
        '@/lib/yjs/workspace-doc'
      );
      await writeStoresFromWorkspace();
      banner.show = false;
    } catch (err) {
      banner.error = err?.message || String(err);
      logger.warn('[app] legacy import recovery failed:', err);
    } finally {
      banner.busy = false;
    }
  };

  return { banner, copy, detect, dismiss, repair };
}
