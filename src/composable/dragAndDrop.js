import { onScopeDispose, ref } from 'vue';

import { useFolderStore } from '@/store/folder';
import { useNoteStore } from '@/store/note';
import {
  createFullSizeCardGhost,
  createAnimatedStackGhost,
} from '@/utils/ui/ghost.js';
import {
  createDragAutoScroller,
  scrollContainerOf,
} from '@/utils/ui/scroll.js';

export function useDragAndDrop({ selectedItems, clearSelection }) {
  const noteStore = useNoteStore();
  const folderStore = useFolderStore();
  const dragOverFolderId = ref(null);
  const draggedNoteId = ref(null);
  const draggedFolderId = ref(null);
  const dragType = ref(null);
  const isDragging = ref(false);
  const touchDragPayload = ref(null);

  let touchGhost = null;
  let dragAutoScroll = null;

  function onWindowDragOver(event) {
    dragAutoScroll?.update(event.clientY);
  }

  function startDragAutoScroll(anchor) {
    if (!anchor) return;
    dragAutoScroll = createDragAutoScroller(scrollContainerOf(anchor));
    window.addEventListener('dragover', onWindowDragOver);
  }

  function stopDragAutoScroll() {
    window.removeEventListener('dragover', onWindowDragOver);
    dragAutoScroll?.stop();
    dragAutoScroll = null;
  }

  onScopeDispose(stopDragAutoScroll);

  function getIdsForDrag(kind, id) {
    const key = `${kind}-${id}`;
    if (selectedItems.value.has(key)) {
      return Array.from(selectedItems.value)
        .filter((k) => k.startsWith(`${kind}-`))
        .map((k) => k.slice(kind.length + 1));
    }
    return [id];
  }

  function handleNoteDragStart(event, noteId) {
    // A drag that starts with selected text is a selection gesture (e.g.
    // bottom-to-top select), not a card move — let the native selection win.
    if (window.getSelection()?.toString()) {
      event.preventDefault();
      return;
    }
    // A drag that STARTS on card text (title, preview) is the beginning of a
    // selection gesture, not a card move — desktop selection must always win
    // there, otherwise dragstart fires at the drag threshold and cancels the
    // in-progress selection. Card moves still work from card chrome.
    if (
      event.target?.closest?.(
        '[data-preview-shell], [data-testid="note-card-title"]',
      )
    ) {
      event.preventDefault();
      return;
    }
    isDragging.value = true;
    const sourceElement = document.querySelector(
      `[data-item-id="note-${noteId}"]`,
    );
    sourceElement?.setAttribute('data-dragging', '');
    startDragAutoScroll(sourceElement);
    const noteIds = getIdsForDrag('note', noteId);

    const selectedElements = noteIds
      .map((id) => document.querySelector(`[data-item-id="note-${id}"]`))
      .filter(Boolean);

    const ghost =
      selectedElements.length > 1
        ? createAnimatedStackGhost(selectedElements, 'note')
        : selectedElements.length === 1 && sourceElement
          ? createFullSizeCardGhost(sourceElement, 1, 'note')
          : null;

    if (ghost) {
      const r = ghost.getBoundingClientRect();
      event.dataTransfer.setDragImage(ghost, r.width / 2, r.height / 2);
      requestAnimationFrame(() => {
        if (ghost.parentNode) ghost.remove();
      });
    }

    event.dataTransfer.setData(
      'application/json',
      JSON.stringify({
        type: noteIds.length > 1 ? 'notes' : 'note',
        id: noteId,
        ids: noteIds,
      }),
    );

    draggedNoteId.value = noteId;
    dragType.value = 'note';
    event.dataTransfer.effectAllowed = 'move';
  }

  function handleFolderDragStart(event, folderId) {
    isDragging.value = true;
    const sourceElement = document.querySelector(
      `[data-item-id="folder-${folderId}"]`,
    );
    sourceElement?.setAttribute('data-dragging', '');
    startDragAutoScroll(sourceElement);
    const folderIds = getIdsForDrag('folder', folderId);

    const selectedElements = folderIds
      .map((id) => document.querySelector(`[data-item-id="folder-${id}"]`))
      .filter(Boolean);

    const ghost =
      selectedElements.length > 1
        ? createAnimatedStackGhost(selectedElements, 'folder')
        : createFullSizeCardGhost(
            event.target.closest('[data-item-id]'),
            selectedElements.length,
            'folder',
          );

    const r = ghost.getBoundingClientRect();
    event.dataTransfer.setDragImage(ghost, r.width / 2, r.height / 2);
    event.dataTransfer.setData(
      'application/json',
      JSON.stringify({
        type: folderIds.length > 1 ? 'folders' : 'folder',
        id: folderId,
        ids: folderIds,
      }),
    );

    draggedFolderId.value = folderId;
    dragType.value = 'folder';
    event.dataTransfer.effectAllowed = 'move';
    requestAnimationFrame(() => {
      if (ghost.parentNode) ghost.remove();
    });
  }

  function handleDragEnd() {
    stopDragAutoScroll();
    document
      .querySelectorAll('[data-dragging]')
      .forEach((el) => el.removeAttribute('data-dragging'));
    isDragging.value = false;
    dragOverFolderId.value = null;
    draggedNoteId.value = null;
    draggedFolderId.value = null;
    dragType.value = null;
  }

  function handleDragOver(event, folderId) {
    event.preventDefault();

    const dragData = event.dataTransfer.types.includes('application/json');
    if (!dragData) return;

    if (dragType.value === 'folder' && draggedFolderId.value) {
      if (
        folderStore.wouldCreateCircularReference(
          draggedFolderId.value,
          folderId,
        )
      ) {
        event.dataTransfer.dropEffect = 'none';
        return;
      }
    }

    dragOverFolderId.value = folderId;
    event.dataTransfer.dropEffect = 'move';
  }

  function handleDragLeave(event) {
    if (!event.currentTarget.contains(event.relatedTarget)) {
      dragOverFolderId.value = null;
    }
  }

  async function handleDrop(event, targetFolderId) {
    event.preventDefault();

    try {
      const dragData = JSON.parse(
        event.dataTransfer.getData('application/json'),
      );
      const didMove = await movePayloadToFolder(dragData, targetFolderId);
      if (didMove) {
        clearSelection?.();
      }
    } catch (error) {
      console.error('Error handling drop:', error);
    }

    handleDragEnd();
  }

  async function movePayloadToFolder(payload, targetFolderId) {
    if (!payload || targetFolderId === undefined) return false;
    const { useUndoStore } = await import('@/store/undo');
    const undo = useUndoStore();
    if (payload.type === 'notes' || payload.type === 'note') {
      const noteIds = payload.ids || [payload.id];
      undo.startBatch();
      try {
        await noteStore.moveToFolder(noteIds, targetFolderId);
      } finally {
        undo.commitBatch();
      }
      return true;
    }
    if (payload.type === 'folders' || payload.type === 'folder') {
      const folderIds = payload.ids || [payload.id];
      const valid = folderIds.filter(
        (fid) => !folderStore.wouldCreateCircularReference(fid, targetFolderId),
      );
      if (!valid.length) return false;
      undo.startBatch();
      try {
        for (const fid of valid)
          await folderStore.update(fid, { parentId: targetFolderId });
      } finally {
        undo.commitBatch();
      }
      return true;
    }
    return false;
  }

  function createTouchPayload(kind, id) {
    const ids = getIdsForDrag(kind, id);
    return {
      type: ids.length > 1 ? `${kind}s` : kind,
      id,
      ids,
    };
  }

  function positionTouchGhost(touch) {
    if (!touchGhost) return;

    const rect = touchGhost.getBoundingClientRect();
    const x = touch.clientX - rect.width / 2;
    const y = touch.clientY - rect.height / 2;

    touchGhost.style.position = 'fixed';
    touchGhost.style.top = '0';
    touchGhost.style.left = '0';
    touchGhost.style.margin = '0';
    touchGhost.style.pointerEvents = 'none';
    touchGhost.style.opacity = '1';
    touchGhost.style.transform = `translate(${Math.round(x)}px, ${Math.round(
      y,
    )}px) scale(0.94)`;
  }

  function startTouchDrag(kind, id, touch, sourceElement) {
    isDragging.value = true;

    const payload = createTouchPayload(kind, id);
    touchDragPayload.value = payload;

    const selectedElements = payload.ids
      .map((itemId) =>
        document.querySelector(`[data-item-id="${kind}-${itemId}"]`),
      )
      .filter(Boolean);

    if (sourceElement) {
      sourceElement.setAttribute('data-dragging', '');
    }

    touchGhost =
      selectedElements.length > 1
        ? createAnimatedStackGhost(selectedElements, kind)
        : createFullSizeCardGhost(
            sourceElement,
            selectedElements.length || 1,
            kind,
          );

    dragType.value = kind;
    if (kind === 'note') draggedNoteId.value = id;
    if (kind === 'folder') draggedFolderId.value = id;

    positionTouchGhost(touch);
    startDragAutoScroll(sourceElement);
    dragAutoScroll?.update(touch.clientY);
  }

  function updateTouchDrag(touch) {
    if (!touchDragPayload.value) return;

    positionTouchGhost(touch);

    // Edge auto-scroll so off-screen folders are reachable
    dragAutoScroll?.update(touch.clientY);

    const target = document
      .elementFromPoint(touch.clientX, touch.clientY)
      ?.closest?.('[data-item-id^="folder-"]');
    const folderId =
      target?.getAttribute('data-item-id')?.replace(/^folder-/, '') || null;

    if (
      dragType.value === 'folder' &&
      draggedFolderId.value &&
      folderId &&
      folderStore.wouldCreateCircularReference(draggedFolderId.value, folderId)
    ) {
      dragOverFolderId.value = null;
      return;
    }

    dragOverFolderId.value = folderId;
  }

  async function finishTouchDrag() {
    const payload = touchDragPayload.value;
    const targetFolderId = dragOverFolderId.value;

    destroyTouchDragGhost();
    touchDragPayload.value = null;

    if (payload && targetFolderId) {
      await movePayloadToFolder(payload, targetFolderId);
    }

    handleDragEnd();
    return Boolean(payload && targetFolderId);
  }

  function destroyTouchDragGhost() {
    if (touchGhost?.parentNode) {
      touchGhost.parentNode.removeChild(touchGhost);
    }
    touchGhost = null;
  }

  function cancelTouchDrag() {
    destroyTouchDragGhost();
    touchDragPayload.value = null;
    handleDragEnd();
  }

  return {
    dragOverFolderId,
    draggedNoteId,
    draggedFolderId,
    dragType,
    isDragging,
    handleNoteDragStart,
    handleFolderDragStart,
    handleDragEnd,
    handleDragOver,
    handleDragLeave,
    handleDrop,
    movePayloadToFolder,
    startTouchDrag,
    updateTouchDrag,
    finishTouchDrag,
    cancelTouchDrag,
  };
}
