<template>
  <nav
    class="w-full"
    role="navigation"
    :aria-label="translations.app?.mainNavigation || 'Main navigation'"
    data-selection-keep
  >
    <div class="flex flex-col items-center gap-2">
      <!-- Phone: pills (recording, ...) teleport here so they share this stack
           and can never overlap the bar or the + button. On a foldable they go
           to #app-rail-status instead (see AppRail). -->
      <div
        v-if="!rail"
        id="app-navbar-status"
        class="flex flex-col items-center gap-2 empty:hidden"
      />

      <div
        :class="
          rail
            ? 'flex flex-col items-center gap-2'
            : 'flex w-full max-w-[32rem] items-center gap-3'
        "
      >
        <!-- Capsule: shares one surface with pills, toolbar and rail -->
        <div
          :class="[
            'border backdrop-blur-xl',
            rail
              ? 'w-14 rounded-[1.75rem] border-neutral-200/80 bg-white/95 p-1.5 shadow-[var(--shadow-md)] dark:border-neutral-800 dark:bg-neutral-900/95'
              : 'h-15 flex-1 rounded-full border-neutral-200 bg-white p-1.5 shadow-lg dark:border-neutral-800 dark:bg-neutral-900',
          ]"
        >
          <!-- Default navigation -->
          <div
            v-if="!showAddMenu && !selectionBar.hasSelection"
            class="relative"
            :class="
              rail
                ? 'flex flex-col'
                : 'grid grid-cols-[repeat(var(--n),minmax(0,1fr))]'
            "
            :style="{ '--i': activeIndex, '--n': navItems.length }"
          >
            <span
              aria-hidden="true"
              class="pointer-events-none absolute left-0 top-0 rounded-full bg-primary/15 ring-1 ring-primary/20 transition-[transform,opacity] duration-300 ease-[var(--ease-snappy)]"
              :class="[
                rail
                  ? 'h-[calc(100%/var(--n))] w-full'
                  : 'h-full w-[calc(100%/var(--n))]',
                activeIndex < 0 ? 'opacity-0' : 'opacity-100',
              ]"
              :style="{
                transform: rail
                  ? 'translateY(calc(var(--i) * 100%))'
                  : 'translateX(calc(var(--i) * 100%))',
              }"
            />
            <button
              v-for="nav in navItems"
              :key="nav.name"
              v-tooltip:[tipSide]="
                `${nav.name} (${nav.shortcut.replace('mod', keyBinding)})`
              "
              :aria-label="nav.name"
              :aria-current="isActivePath(nav.path) ? 'page' : undefined"
              :data-testid="getNavTestId(nav.path)"
              class="relative z-10 grid place-items-center rounded-full text-neutral-500 transition-[color,transform,scale] duration-200 ease-[var(--ease-snappy)] active:scale-95 dark:text-neutral-400"
              :class="[
                rail ? 'size-11' : 'h-12',
                { '!text-primary': isActivePath(nav.path) },
              ]"
              @click="handleNavigation(nav)"
            >
              <v-remixicon :name="nav.icon" :size="rail ? 20 : 22" />
            </button>
          </div>

          <!-- Add menu -->
          <div
            v-else-if="showAddMenu && !selectionBar.hasSelection"
            :class="rail ? 'flex flex-col' : 'grid grid-cols-2 gap-1.5'"
          >
            <button
              v-tooltip:[tipSide]="newNoteLabel"
              :aria-label="newNoteLabel"
              data-testid="add-note-menu-item"
              class="flex items-center justify-center gap-2 rounded-full text-sm font-medium text-neutral-500 transition-colors hover:bg-primary/10 hover:text-primary dark:text-neutral-400"
              :class="rail ? 'size-11' : 'h-12'"
              @click="addNoteAndClose"
            >
              <v-remixicon name="riFileAddLine" size="22" />
              <span v-if="!rail">{{ newNoteLabel }}</span>
            </button>
            <button
              v-tooltip:[tipSide]="newFolderLabel"
              :aria-label="newFolderLabel"
              data-testid="add-folder-menu-item"
              class="flex items-center justify-center gap-2 rounded-full text-sm font-medium text-neutral-500 transition-colors hover:bg-primary/10 hover:text-primary dark:text-neutral-400"
              :class="rail ? 'size-11' : 'h-12'"
              @click="addFolderAndClose"
            >
              <v-remixicon name="riFolderAddLine" size="22" />
              <span v-if="!rail">{{ newFolderLabel }}</span>
            </button>
          </div>

          <!-- Selection actions -->
          <div
            v-else
            class="flex items-center"
            :class="{ 'flex-col': rail }"
          >
            <span
              class="select-none text-sm font-medium tabular-nums"
              :class="rail ? 'grid size-11 place-items-center' : 'pl-3 pr-1'"
            >
              {{ selectionBar.selectedCount }}{{ rail ? '' : ` ${selectedLabel}` }}
            </span>
            <span v-if="!rail" class="flex-1" />

            <button
              v-for="action in selectionActions"
              :key="action.key"
              v-tooltip:[tipSide]="action.label"
              :aria-label="action.label"
              class="grid shrink-0 place-items-center rounded-full transition-colors duration-200"
              :class="[
                rail ? 'size-11' : 'size-11',
                action.danger
                  ? 'text-red-500 hover:bg-red-500/10'
                  : 'text-neutral-500 hover:bg-black/5 hover:text-neutral-800 dark:text-neutral-400 dark:hover:bg-white/10 dark:hover:text-white',
              ]"
              @click="action.run()"
            >
              <v-remixicon :name="action.icon" size="20" />
            </button>

            <span
              aria-hidden="true"
              class="bg-neutral-200 dark:bg-neutral-700"
              :class="rail ? 'my-1 h-px w-6' : 'mx-1 h-5 w-px'"
            />
            <button
              v-tooltip:[tipSide]="closeLabel"
              :aria-label="closeLabel"
              class="grid shrink-0 place-items-center rounded-full text-neutral-500 transition-colors duration-200 hover:bg-black/5 hover:text-neutral-800 dark:text-neutral-400 dark:hover:bg-white/10 dark:hover:text-white"
              :class="rail ? 'size-11' : 'size-11'"
              @click="handleClearSelection"
            >
              <v-remixicon name="riCloseLine" size="20" />
            </button>
          </div>
        </div>

        <!-- Primary action: hidden while selecting so the bar gets the row -->
        <button
          v-if="!selectionBar.hasSelection"
          v-tooltip:[tipSide]="
            showAddMenu ? closeLabel : `${addLabel} (${keyBinding}+N)`
          "
          :aria-label="showAddMenu ? closeLabel : `${addLabel} (${keyBinding}+N)`"
          :aria-expanded="showAddMenu ? 'true' : 'false'"
          data-testid="add-notes-menu-button"
          class="grid shrink-0 place-items-center rounded-full bg-primary text-white shadow-lg transition-[transform,scale,filter] duration-200 ease-[var(--ease-snappy)] hover:brightness-95 active:scale-95"
          :class="rail ? 'size-12' : 'size-15'"
          @click="toggleAddMenu"
        >
          <v-remixicon
            name="riAddFill"
            size="24"
            class="transition-transform duration-300 ease-[var(--ease-snappy)]"
            :class="{ 'rotate-45': showAddMenu }"
          />
        </button>
      </div>
    </div>
  </nav>
</template>

<script>
import { computed, onMounted, onUnmounted, ref, watch } from 'vue';
import emitter from 'tiny-emitter/instance';
import { useRoute } from 'vue-router';
import { bindGlobalShortcuts } from '@/utils/ui/globalShortcuts.js';
import { useAppShellActions } from '@/composable/useAppShellActions';
import { useSelectionBar } from '@/composable/useSelectionBar';
import { isMacOSRuntime } from '@/lib/tauri/runtime';
import { isFoldableRailDevice } from '@/lib/foldable';
import { useDialog } from '@/lib/dialog';

export default {
  setup() {
    const route = useRoute();
    const {
      translations,
      navItems,
      addNote,
      addFolder,
      openSettings,
      openLastEdited,
      handleNavigation,
      createShortcutMap,
    } = useAppShellActions({ includeSettingsNav: true });
    const keyBinding = isMacOSRuntime() ? 'Cmd' : 'Ctrl';
    // Foldable: the bar stacks in the app rail's bottom slot instead of floating
    // at the bottom of the screen.
    const rail = computed(() => isFoldableRailDevice());
    // Rail sits on the right edge, so tooltips open to the left; the phone bar
    // sits at the bottom, so they open upwards.
    const tipSide = computed(() => (rail.value ? 'left' : 'top'));
    const showAddMenu = ref(false);
    const selectionBar = useSelectionBar();

    if (typeof window !== 'undefined') {
      window.addNote = addNote;
    }

    /* ---- labels ---- */
    const t = (fn, fallback) => computed(() => fn(translations.value || {}) || fallback);
    const newNoteLabel = t((x) => x.sidebar?.addNotes, 'New note');
    const newFolderLabel = t((x) => x.sidebar?.newFolder, 'New folder');
    const addLabel = newNoteLabel;
    const closeLabel = t((x) => x.index?.close, 'Close');
    const selectedLabel = t((x) => x.card?.selected, 'selected');

    /* ---- active tab: pure index, the pill is positioned with CSS only ---- */
    function getActiveNavPath() {
      if (route.path.startsWith('/settings')) return '/settings';
      if (route.query.archived === 'true') return '/?archived=true';
      return '/';
    }
    function isActivePath(path) {
      return getActiveNavPath() === path;
    }
    const activeIndex = computed(() =>
      navItems.value.findIndex((n) => isActivePath(n.path)),
    );

    function getNavTestId(path) {
      if (path === '/') return 'nav-notes-button';
      if (path === '/?archived=true') return 'nav-archive-button';
      return null;
    }

    /* ---- selection ---- */
    function handleMoveSelection() {
      const performed = selectionBar.moveSelection();
      if (performed) return;
      const tr = translations.value || {};
      useDialog().alert({
        title: tr.dialog?.notice || 'Notice',
        body:
          tr.card?.noActionAvailable ||
          'No items selected. Please go to your notes first.',
        okText: tr.dialog?.close || 'Close',
      });
    }

    const selectionActions = computed(() => {
      const card = translations.value?.card || {};
      const archive = selectionBar.shouldArchive;
      return [
        selectionBar.showCustomize && {
          key: 'customize',
          icon: 'riPaletteLine',
          label: card.customize || 'Customize',
          run: () => selectionBar.customizeSelection(),
        },
        {
          key: 'archive',
          icon: archive ? 'riArchiveDrawerLine' : 'riInboxUnarchiveLine',
          label: archive
            ? card.archive || 'Archive'
            : card.unarchive || 'Unarchive',
          run: () => selectionBar.toggleArchive(),
        },
        {
          key: 'move',
          icon: 'riFolderTransferLine',
          label: card.moveToFolder || 'Move',
          run: handleMoveSelection,
        },
        {
          key: 'delete',
          icon: 'riDeleteBin6Line',
          label: card.delete || 'Delete',
          danger: true,
          run: () => selectionBar.deleteSelection(),
        },
      ].filter(Boolean);
    });

    function handleClearSelection() {
      selectionBar.clearSelection();
    }

    /* ---- add menu ---- */
    function toggleAddMenu() {
      showAddMenu.value = !showAddMenu.value;
    }
    function addNoteAndClose() {
      showAddMenu.value = false;
      addNote();
    }
    function addFolderAndClose() {
      showAddMenu.value = false;
      addFolder();
    }
    function onDocumentClick(event) {
      if (!showAddMenu.value) return;
      if (event.target.closest('[data-selection-keep]')) return;
      showAddMenu.value = false;
    }

    /* ---- lifecycle ---- */
    let unregisterShortcuts;
    onMounted(() => {
      unregisterShortcuts = bindGlobalShortcuts(createShortcutMap());
      document.addEventListener('click', onDocumentClick, true);
    });
    onUnmounted(() => {
      unregisterShortcuts?.();
      document.removeEventListener('click', onDocumentClick, true);
      emitter.off('new-note', addNote);
      emitter.off('new-folder', addFolder);
      emitter.off('open-settings', openSettings);
    });

    // Selection is only valid on browse pages; clear it anywhere else so stale
    // handlers can't be invoked (notes index, archive, folder detail).
    watch(
      () => route.fullPath,
      (newPath) => {
        const isBrowserPage =
          newPath === '/' ||
          newPath === '/?archived=true' ||
          newPath.startsWith('/folder/');
        if (!isBrowserPage && selectionBar.hasSelection) {
          selectionBar.clearSelection();
        }
      },
      { flush: 'post' },
    );

    return {
      rail,
      tipSide,
      keyBinding,
      translations,
      navItems,
      activeIndex,
      isActivePath,
      getNavTestId,
      handleNavigation,
      showAddMenu,
      toggleAddMenu,
      addNoteAndClose,
      addFolderAndClose,
      selectionBar,
      selectionActions,
      handleClearSelection,
      newNoteLabel,
      newFolderLabel,
      addLabel,
      closeLabel,
      selectedLabel,
      openLastEdited,
    };
  },
};
</script>
