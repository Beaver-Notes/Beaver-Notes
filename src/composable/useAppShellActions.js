import { computed } from 'vue';
import { useRouter, useRoute } from 'vue-router';
import emitter from 'tiny-emitter/instance';
import { useTranslations } from '@/composable/useTranslations';
import { useNoteStore } from '@/store/note';
import { useFolderStore } from '@/store/folder';
import { useSettingsStore } from '@/store/settings';
import { useNoteSharing } from '@/composable/useNoteSharing';
import { useUndoStore } from '@/store/undo';
import { isEditableTarget } from '@/utils/ui/globalShortcuts';
import { logger } from '@/utils/logger';

export function useAppShellActions({ includeSettingsNav = false } = {}) {
  const route = useRoute();
  const router = useRouter();
  const settingsStore = useSettingsStore();
  const noteStore = useNoteStore();
  const folderStore = useFolderStore();
  const { translations } = useTranslations();

  const currentFolderId = computed(() =>
    route.name === 'Folder' ? route.params.id ?? null : null
  );

  const navItems = computed(() => {
    const items = [
      {
        name: translations.value.sidebar.notes,
        path: '/',
        icon: 'riBookletLine',
        shortcut: 'mod+Shift+N',
      },
      {
        name: translations.value.sidebar.archive,
        path: '/?archived=true',
        icon: 'riArchiveDrawerLine',
        shortcut: 'mod+Shift+A',
      },
    ];

    if (includeSettingsNav) {
      items.push({
        name: translations.value.settings.title,
        path: '/settings',
        icon: 'riSettingsLine',
        shortcut: 'mod+,',
      });
    }

    return items;
  });

  function openSettings() {
    router.push('/settings');
  }

  async function openLastEdited() {
    const noteId = localStorage.getItem('lastNoteEdit');
    if (!noteId) return;
    const noteWorkspace = localStorage.getItem('lastNoteWorkspace') || '';
    const { useWorkspaceStore } = await import('@/store/workspace.ts');
    const activeWorkspace = useWorkspaceStore().activeId || '';
    if (noteWorkspace && activeWorkspace && noteWorkspace !== activeWorkspace) return;
    if (!noteStore.getById(noteId)) return;
    router.push(`/note/${noteId}`);
  }

  async function addNote() {
    try {
      const folderId =
        currentFolderId.value && (await folderStore.exists(currentFolderId.value))
          ? currentFolderId.value
          : null;

      // Awaited: add() rethrows on failure, and the navigation/key
      // provisioning below must only run for a note that actually exists.
      const { id } = await noteStore.add({ folderId });
      // The key must exist before anyone can be invited, or the invitee never
      // becomes a key holder. Fire-and-forget: creation must not block on it.
      void useNoteSharing()
        .ensureNoteKey(id)
        .catch((err) => {
          logger.warn('[app-shell] note key provisioning failed:', err?.message || err);
        });
      if (settingsStore.values.openAfterCreation) {
        const target = `/note/${id}`;
        if (router.currentRoute.value.path !== target) {
          router.push(target);
        }
      }
    } catch (err) {
      // No Vue boundary on the mitt/native-menu path: a silent catch here
      // would be a "new note" click that does nothing with no trace.
      logger.error('[app-shell] add note failed:', err?.message || err);
    }
  }

  async function addFolder() {
    const parentId =
      currentFolderId.value && (await folderStore.exists(currentFolderId.value))
        ? currentFolderId.value
        : null;

    await folderStore.add({ parentId });
  }

  function handleNavigation(nav) {
    router.push(nav.path);
    emitter.emit('clear-label');
  }

  function createShortcutMap(extraShortcuts = {}) {
    return {
      'mod+n': addNote,
      'mod+,': openSettings,
      'mod+shift+f': () => {
        if (route.name === 'Note') return false;
        return addFolder();
      },
      'mod+shift+w': openLastEdited,
      'mod+shift+n': () => router.push('/'),
      'mod+shift+a': () => router.push('/?archived=true'),
      // The pill's Undo has a keyboard twin. A text field or the note editor
      // keeps its own Cmd+Z, so this only restores a list action (a delete, a
      // move, an archive) when nothing editable has focus, and answers false
      // so the browser's own undo still runs there.
      'mod+z': () => {
        if (isEditableTarget(document.activeElement)) return false;
        const undoStore = useUndoStore();
        if (!undoStore.stack.length) return false;
        void undoStore.undo();
        return true;
      },
      ...extraShortcuts,
    };
  }

  return {
    translations,
    navItems,
    currentFolderId,
    addNote,
    addFolder,
    openSettings,
    openLastEdited,
    handleNavigation,
    createShortcutMap,
  };
}
