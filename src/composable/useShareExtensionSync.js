import { watch } from 'vue';
import { invokeCommand } from '@/lib/tauri/commands';
import { isIOSRuntime } from '@/lib/tauri/runtime.js';
import { useFolderStore } from '@/store/folder';
import { useNoteStore } from '@/store/note';
import { useWorkspaceStore } from '@/store/workspace';

// These App Group keys are read by the iOS share extension, and iOS is the only
// platform with a backend for them (`sync_*_to_extension` is a no-op elsewhere).
// Firing the watchers everywhere made Windows log a rejected invoke on every
// store change (#479).
const hasShareExtension = () => isIOSRuntime();

// A rejected invoke here is cosmetic (the sheet just shows stale lists), so log
// it once per payload instead of surfacing it as an unhandled rejection.
function pushToExtension(channel, payload) {
  if (!hasShareExtension()) return;
  void invokeCommand(channel, payload).catch((error) => {
    console.warn(`[share-extension] ${channel} failed:`, error?.message || error);
  });
}

export function useShareExtensionSync() {
  const folderStore = useFolderStore();
  const noteStore = useNoteStore();
  const workspaceStore = useWorkspaceStore();

  // Freshness marker for the sheet Where footer (App Group key
  // shareListsUpdatedAt, read by AppGroupBridge.listsFooter). Folders + notes
  // only — workspaces are display-only context.
  const touchListsTimestamp = () => {
    // Both key variants: the running binary may predate the current
    // `updated_at` param name (it demanded `updatedAt`). Tauri ignores
    // unknown args, so exactly one lands on either revision.
    const now = Date.now();
    pushToExtension('sync_extension_lists_timestamp', { updated_at: now, updatedAt: now });
  };

  watch(
    () => Object.values(folderStore.data)
      .filter((f) => !f.parentId && !f.isArchived)
      .map((f) => ({ id: f.id, name: f.name, icon: f.icon })),
    (folders) => { pushToExtension('sync_folders_to_extension', { folders }); touchListsTimestamp(); },
    { immediate: true, deep: false }
  );

  watch(
    () => workspaceStore.workspaces.map((w) => ({ id: w.id, name: w.name })),
    (workspaces) => { pushToExtension('sync_workspaces_to_extension', { workspaces }); },
    { immediate: true, deep: false }
  );

  watch(
    () => Object.values(noteStore.data || {})
      // A note without an id has nothing to sync and would fail the command's
      // arg deserialization for the whole batch (issue #479).
      .filter((n) => n && typeof n.id === 'string' && n.id && !n.isArchived)
      .sort((a, b) => (b.updatedAt || 0) - (a.updatedAt || 0))
      .slice(0, 50)
      .map((n) => ({ id: n.id, title: n.title || '', updatedAt: n.updatedAt || 0, updated_at: n.updatedAt || 0 })),
    (notes) => { pushToExtension('sync_notes_to_extension', { notes }); touchListsTimestamp(); },
    { immediate: true, deep: false }
  );
}
