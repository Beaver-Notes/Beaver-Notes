import { beforeEach, describe, expect, it, vi } from 'vitest';
import { defineComponent, h, ref } from 'vue';
import { mount } from '@vue/test-utils';
import { useNotesBrowser } from '@/composable/useNotesBrowser';

const { undoMock, toastMock } = vi.hoisted(() => ({
  undoMock: {
    startBatch: vi.fn(),
    commitBatch: vi.fn(),
  },
  toastMock: {
    push: vi.fn(),
  },
}));

vi.mock('@/store/undo', () => ({ useUndoStore: () => undoMock }));
vi.mock('@/store/ui-toast', () => ({ useToastStore: () => toastMock }));
vi.mock('@/lib/mousetrap', () => ({
  default: { bind: vi.fn(), reset: vi.fn() },
}));
vi.mock('@/utils/ui/keyboardNavigation.js', () => ({
  default: class {
    on() {}
    destroy() {}
  },
}));
vi.mock('@/composable/selection', async () => {
  const { ref: vueRef, computed } = await import('vue');
  return {
    patchSelectionSet: vi.fn(),
    useSelection: () => {
      const selectedItems = vueRef(new Set());
      const selectionMode = vueRef(false);
      const clearSelection = () => {
        selectedItems.value = new Set();
        selectionMode.value = false;
      };
      return {
        selectedItems,
        isSelecting: vueRef(false),
        selectionStart: vueRef({ x: 0, y: 0 }),
        selectionEnd: vueRef({ x: 0, y: 0 }),
        selectionBoxStyle: computed(() => ({})),
        handleItemClick: vi.fn(),
        selectionMode,
        enterSelectionMode: vi.fn(),
        clearSelection,
        selectAllItems: vi.fn(),
      };
    },
  };
});
vi.mock('@/composable/dragAndDrop', async () => {
  const { ref: vueRef } = await import('vue');
  const noop = vi.fn();
  return {
    useDragAndDrop: () => ({
      dragOverFolderId: vueRef(null),
      handleNoteDragStart: noop,
      handleFolderDragStart: noop,
      handleDragEnd: noop,
      handleDragOver: noop,
      handleDragLeave: noop,
      handleDrop: noop,
      startTouchDrag: noop,
      updateTouchDrag: noop,
      finishTouchDrag: noop,
      cancelTouchDrag: noop,
    }),
  };
});
vi.mock('@/utils/ui/notes-browser-touch', () => {
  const noop = vi.fn();
  return {
    useNotesBrowserTouch: () => ({
      handleItemTouchStart: noop,
      handleItemTouchMove: noop,
      handleItemTouchEnd: noop,
      handleItemTouchCancel: noop,
      cleanupTouch: noop,
    }),
  };
});

function setup() {
  const notesById = new Map([
    ['failed-note', { id: 'failed-note' }],
    ['deleted-note', { id: 'deleted-note' }],
  ]);
  const foldersById = new Map([['failed-folder', { id: 'failed-folder' }]]);
  const noteStore = {
    getById: vi.fn((id) => notesById.get(id)),
    delete: vi.fn(async (id) => {
      if (id === 'failed-note') throw new Error('disk write failed');
      notesById.delete(id);
    }),
  };
  const folderStore = {
    getById: vi.fn((id) => foldersById.get(id)),
    delete: vi.fn(async () => {
      throw new Error('folder transaction failed');
    }),
  };
  let confirmOptions;
  const dialog = {
    confirm: vi.fn((options) => {
      confirmOptions = options;
    }),
  };
  const controller = {};
  const wrapper = mount(defineComponent({
    setup() {
      Object.assign(controller, useNotesBrowser({
        state: { query: '', activeLabel: '', sortBy: 'createdAt', sortOrder: 'asc' },
        route: { query: {} },
        router: { push: vi.fn() },
        noteStore,
        folderStore,
        dialog,
        translations: ref({
          card: {
            deleteItem: 'Delete this item?',
            deleteItems: 'Delete {count} items?',
            deleteAction: 'This cannot be undone',
            delete: 'Delete',
            bulkDeleteFailed: "Couldn't delete {count} items. They remain selected so you can retry.",
          },
          dialog: { cancel: 'Cancel' },
        }),
        notes: ref({ all: [], shared: [], bookmarked: [], archived: [] }),
        folders: ref({ all: [] }),
      }));
      return () => h('div');
    },
  }));

  return { wrapper, controller, noteStore, folderStore, dialog, getConfirmOptions: () => confirmOptions };
}

beforeEach(() => {
  vi.clearAllMocks();
});

describe('useNotesBrowser bulk delete failures', () => {
  it('keeps failed items selected and reports partial deletion failures', async () => {
    const { wrapper, controller, noteStore, folderStore, dialog, getConfirmOptions } = setup();
    controller.selectedItems.value = new Set([
      'note-failed-note',
      'note-deleted-note',
      'folder-failed-folder',
    ]);

    controller.bulkDelete();
    await getConfirmOptions().onConfirm();

    expect(noteStore.delete).toHaveBeenCalledWith('failed-note');
    expect(noteStore.delete).toHaveBeenCalledWith('deleted-note');
    expect(folderStore.delete).toHaveBeenCalledWith('failed-folder', { deleteContents: true });
    expect(controller.selectedItems.value).toEqual(new Set([
      'note-failed-note',
      'folder-failed-folder',
    ]));
    expect(undoMock.startBatch).toHaveBeenCalledOnce();
    expect(undoMock.commitBatch).toHaveBeenCalledOnce();
    expect(toastMock.push).toHaveBeenCalledWith(expect.objectContaining({
      kind: 'danger',
      title: expect.stringContaining('2'),
    }));
    expect(dialog.confirm).toHaveBeenCalledOnce();

    wrapper.unmount();
  });
});
