<template>
  <aside
    class="relative z-50 flex flex-col h-full shrink-0 no-print transition-[width] duration-200 ease-[var(--ease-standard)] bg-white dark:bg-neutral-900 ltr:border-r rtl:border-l border-neutral-200/40 dark:border-neutral-800/40 select-none pt-[var(--app-safe-area-top)]"
    :class="expanded ? 'w-64' : 'w-16'"
  >
    <div
      class="pt-5 px-3 mb-3 shrink-0"
      :class="expanded ? 'flex items-center gap-1' : ''"
    >
      <WorkspaceSwitcher :expanded="expanded" />
      <button
        v-tooltip:right="expanded ? 'Collapse sidebar' : 'Expand sidebar'"
        :aria-label="expanded ? 'Collapse sidebar' : 'Expand sidebar'"
        class="w-9 h-9 mt-1 flex items-center justify-center rounded-xl hover:bg-neutral-200/50 dark:hover:bg-neutral-700/50 text-neutral-400 hover:text-neutral-700 dark:hover:text-neutral-200 transition-colors"
        :class="expanded ? 'ltr:ml-auto rtl:mr-auto' : ''"
        @click="toggleExpanded"
      >
        <v-remixicon
          name="riSideBarLine"
          size="20"
          class="transition-transform duration-200 ease-[var(--ease-standard)]"
          :class="expanded ? 'rotate-180' : ''"
        />
      </button>
    </div>

    <div
      v-if="showWorkspacePresence"
      class="px-3 pb-3 shrink-0"
      :class="expanded ? 'flex' : 'flex justify-center'"
    >
      <PresenceAvatars
        :peers="workspacePresence.peers.value"
        :max-visible="4"
      />
    </div>

    <div class="px-3 mb-4 shrink-0">
      <button
        v-tooltip:right="
          !expanded
            ? `${translations.sidebar.addNotes} (${keyBinding}+N)`
            : undefined
        "
        :aria-label="translations.sidebar.addNotes"
        data-testid="add-note-button"
        class="relative text-white bg-primary dark:bg-primary/50 hover:bg-primary/90 dark:hover:bg-primary/60 rounded-xl flex items-center h-10 w-full overflow-hidden transition-colors"
        :class="expanded ? 'px-3' : 'justify-center'"
        @click="addNote"
      >
        <span
          class="absolute inset-y-0 flex items-center justify-center transition-[transform,translate,background-color] duration-200 ease-[var(--ease-standard)]"
          :class="
            expanded
              ? 'ltr:left-3 rtl:right-3 translate-x-0'
              : 'left-1/2 -translate-x-1/2'
          "
        >
          <v-remixicon
            name="riAddFill"
            size="20"
            class="transition-transform duration-200 ease-[var(--ease-snappy)] shrink-0"
          />
        </span>
        <transition name="fade-fast">
          <span
            v-if="expanded"
            class="ltr:ml-8 rtl:mr-8 text-sm font-medium whitespace-nowrap truncate"
          >
            {{ translations.sidebar.addNotes }}
          </span>
        </transition>
      </button>
    </div>

    <div class="px-3 mb-4">
      <button
        v-tooltip:right="
          !expanded
            ? `${
                translations.sidebar.newFolder || 'New Folder'
              } (${keyBinding}+Shift+F)`
            : undefined
        "
        :aria-label="translations.sidebar.newFolder || 'New Folder'"
        class="relative w-full rounded-xl flex items-center h-9 overflow-hidden transition-colors"
        :class="[
          'text-neutral-500 dark:text-neutral-400 hover:bg-neutral-200/50 dark:hover:bg-neutral-700/50 hover:text-neutral-900 dark:hover:text-neutral-100',
        ]"
        @click="openCreateFolderModal"
      >
        <span
          class="absolute inset-y-0 flex items-center justify-center transition-[transform,translate,background-color] duration-200 ease-[var(--ease-standard)]"
          :class="
            expanded
              ? 'ltr:left-3 rtl:right-3 translate-x-0'
              : 'left-1/2 -translate-x-1/2'
          "
        >
          <v-remixicon name="riFolderAddLine" size="20" class="shrink-0" />
        </span>
        <transition name="fade-fast">
          <span
            v-if="expanded"
            class="ltr:ml-9 rtl:mr-9 text-sm font-medium whitespace-nowrap truncate"
          >
            {{ translations.sidebar.newFolder || 'New Folder' }}
          </span>
        </transition>
      </button>
    </div>

    <nav class="flex flex-col gap-1 px-3 shrink-0 relative">
      <div
        class="absolute ltr:left-0 rtl:right-0 w-1 bg-primary ltr:rounded-r-full rtl:rounded-l-full transition-[top,height,opacity] duration-200 ease-[var(--ease-snappy)]"
        :style="pillStyle"
      />

      <button
        ref="homeBtn"
        v-tooltip:right="
          !expanded
            ? `${translations.sidebar.notes} (${keyBinding}+Shift+N)`
            : undefined
        "
        :aria-label="translations.sidebar.notes"
        data-testid="nav-notes-button"
        class="relative w-full rounded-xl flex items-center h-9 overflow-hidden transition-colors"
        :class="[
          isAllNotesActive
            ? 'text-primary bg-primary/10'
            : 'text-neutral-500 dark:text-neutral-400 hover:bg-neutral-200/50 dark:hover:bg-neutral-700/50 hover:text-neutral-900 dark:hover:text-neutral-100',
        ]"
        @click="goHome"
      >
        <span
          class="absolute inset-y-0 flex items-center justify-center transition-[transform,translate,background-color] duration-200 ease-[var(--ease-standard)]"
          :class="
            expanded
              ? 'ltr:left-3 rtl:right-3 translate-x-0'
              : 'left-1/2 -translate-x-1/2'
          "
        >
          <v-remixicon
            name="riBookletLine"
            size="20"
            class="shrink-0 transition-transform duration-200"
            :class="{ 'scale-105': isAllNotesActive }"
          />
        </span>
        <transition name="fade-fast">
          <span
            v-if="expanded"
            class="ltr:ml-9 rtl:mr-9 text-sm font-medium whitespace-nowrap truncate"
          >
            {{ translations.sidebar.notes || 'All Notes' }}
          </span>
        </transition>
      </button>

      <button
        ref="archiveBtn"
        v-tooltip:right="
          !expanded
            ? `${translations.sidebar.archive} (${keyBinding}+Shift+A)`
            : undefined
        "
        :aria-label="translations.sidebar.archive"
        data-testid="nav-archive-button"
        class="relative w-full rounded-xl flex items-center h-9 overflow-hidden transition-colors"
        :class="[
          isArchiveActive
            ? 'text-primary bg-primary/10'
            : 'text-neutral-500 dark:text-neutral-400 hover:bg-neutral-200/50 dark:hover:bg-neutral-700/50 hover:text-neutral-900 dark:hover:text-neutral-100',
        ]"
        @click="goArchive"
      >
        <span
          class="absolute inset-y-0 flex items-center justify-center transition-[transform,translate,background-color] duration-200 ease-[var(--ease-standard)]"
          :class="
            expanded
              ? 'ltr:left-3 rtl:right-3 translate-x-0'
              : 'left-1/2 -translate-x-1/2'
          "
        >
          <v-remixicon
            name="riArchiveDrawerLine"
            size="20"
            class="shrink-0 transition-transform duration-200"
            :class="{ 'scale-105': isArchiveActive }"
          />
        </span>
        <transition name="fade-fast">
          <span
            v-if="expanded"
            class="ltr:ml-9 rtl:mr-9 text-sm font-medium whitespace-nowrap truncate"
          >
            {{ translations.sidebar.archive || 'Archive' }}
          </span>
        </transition>
      </button>
    </nav>

    <transition name="fade-fast">
      <div
        v-show="expanded"
        class="mt-5 px-3 flex-1 min-h-0 overflow-y-auto scrollbar-none flex flex-col"
      >
        <div
          class="text-xs font-semibold text-neutral-500 dark:text-neutral-400 mb-2 px-3 select-none shrink-0"
        >
          {{ translations.sidebar.recent || 'Recent' }}
        </div>
        <div v-if="recentItems.length > 0" class="flex flex-col gap-0.5">
          <button
            v-for="item in recentItems"
            :key="`${item.type}-${item.id}`"
            class="flex items-center gap-2 w-full min-w-0 px-3 py-1.5 rounded-xl hover:bg-neutral-200/50 dark:hover:bg-neutral-700/50 transition-colors text-left group"
            :title="item.title"
            @click="
              item.type === 'folder' ? openFolder(item.id) : openNote(item.id)
            "
          >
            <span
              v-if="item.type === 'folder' && item.icon"
              size="14"
              class="select-none shrink-0"
            >
              {{ item.icon }}
            </span>
            <v-remixicon
              v-if="!(item.type === 'folder' && item.icon)"
              :name="item.type === 'folder' ? 'riFolder5Fill' : 'riArticleLine'"
              size="14"
              class="text-neutral-400 shrink-0 transition-transform duration-200 group-hover:scale-105"
              :style="{
                color: item.type === 'folder' ? item.color : undefined,
              }"
            />
            <span
              class="text-sm truncate flex-1 min-w-0 text-neutral-600 dark:text-neutral-400"
            >
              {{ item.title }}
            </span>
            <span
              class="text-xs text-neutral-400 dark:text-neutral-500 shrink-0 tabular-nums"
            >
              {{ formatRelativeTime(item.updatedAt) }}
            </span>
          </button>
        </div>
        <div v-else class="px-3 py-1.5">
          <p class="text-xs text-neutral-400/80 italic">
            {{ translations.tray?.noRecentItems || 'No recent items' }}
          </p>
        </div>
      </div>
    </transition>

    <div v-if="!expanded" class="grow" />

    <div
      class="flex flex-col items-center gap-1 px-3 pb-4 pt-3 border-t border-neutral-200/50 dark:border-neutral-800/50 shrink-0 relative"
    >
      <div
        class="absolute ltr:left-0 rtl:right-0 w-1 bg-primary ltr:rounded-r-full rtl:rounded-l-full transition-[top,height,opacity] duration-200 ease-[var(--ease-snappy)]"
        :style="footerPillStyle"
      />

      <button
        v-tooltip:right="
          !expanded
            ? syncStateText ||
              `${translations.sidebar.toggleSync} (${keyBinding}+Shift+Y)`
            : undefined
        "
        :aria-label="syncStateText || translations.sidebar.toggleSync"
        class="relative w-full rounded-xl hover:bg-neutral-200/50 dark:hover:bg-neutral-700/50 flex items-center h-9 text-neutral-500 dark:text-neutral-400 overflow-hidden transition-colors"
        :class="[
          { '!text-primary': spinning || syncProgressStore.isSyncing },
          {
            '!text-red-600 dark:!text-red-400':
              syncAttentionIcon === 'riAlertLine' && !spinning,
          },
        ]"
        v-if="paidFeaturesEnabled"
        @click="syncButtonAction"
      >
        <span
          class="absolute inset-y-0 flex items-center justify-center transition-[transform,translate,background-color] duration-200 ease-[var(--ease-standard)]"
          :class="
            expanded
              ? 'ltr:left-3 rtl:right-3 translate-x-0'
              : 'left-1/2 -translate-x-1/2'
          "
        >
          <svg
            v-if="paidFeaturesEnabled && syncProgressStore.hasProgress"
            width="20"
            height="20"
            viewBox="0 0 20 20"
            class="shrink-0 -rotate-90"
            role="progressbar"
            :aria-valuemin="0"
            :aria-valuemax="100"
            :aria-valuenow="syncProgressStore.progress"
            :aria-label="syncProgressStore.phaseMessage"
          >
            <circle
              cx="10"
              cy="10"
              r="8"
              fill="none"
              stroke-width="2.5"
              class="stroke-neutral-200 dark:stroke-neutral-700"
            />
            <circle
              cx="10"
              cy="10"
              r="8"
              fill="none"
              stroke-width="2.5"
              stroke-linecap="round"
              class="stroke-primary transition-all duration-300"
              :stroke-dasharray="donutDash"
            />
          </svg>
          <v-remixicon
            v-else-if="syncAttentionIcon"
            :name="syncAttentionIcon"
            size="20"
            class="shrink-0 transition-transform duration-200"
          />
          <v-remixicon
            v-else
            name="riLoopRightLine"
            size="20"
            :class="{
              'animate-spin': spinning || syncProgressStore.isSyncing,
            }"
            class="shrink-0 transition-transform duration-200"
          />
        </span>
        <transition name="fade-fast">
          <span
            v-if="expanded"
            class="ltr:ml-9 rtl:mr-9 text-sm text-neutral-600 dark:text-neutral-400 whitespace-nowrap truncate"
          >
            {{ syncStateText || translations.sidebar.sync || 'Sync' }}
          </span>
        </transition>
      </button>

      <button
        v-tooltip:right="
          !expanded
            ? `${translations.sidebar.toggleDarkTheme} (${keyBinding}+Shift+L)`
            : undefined
        "
        :aria-label="translations.sidebar.toggleDarkTheme"
        class="relative w-full rounded-xl hover:bg-neutral-200/50 dark:hover:bg-neutral-700/50 flex items-center h-9 text-neutral-500 dark:text-neutral-400 overflow-hidden transition-colors"
        @click="theme.setTheme(theme.isDark() ? 'light' : 'dark')"
      >
        <span
          class="absolute inset-y-0 flex items-center justify-center transition-[transform,translate,background-color] duration-200 ease-[var(--ease-standard)]"
          :class="
            expanded
              ? 'ltr:left-3 rtl:right-3 translate-x-0'
              : 'left-1/2 -translate-x-1/2'
          "
        >
          <v-remixicon
            size="20"
            :class="theme.isDark() ? 'text-primary' : ''"
            :name="theme.isDark() ? 'riSunLine' : 'riMoonClearLine'"
            class="shrink-0 transition-transform duration-200"
          />
        </span>
        <transition name="fade-fast">
          <span
            v-if="expanded"
            class="ltr:ml-9 rtl:mr-9 text-sm text-neutral-600 dark:text-neutral-400 whitespace-nowrap truncate"
          >
            {{
              theme.isDark()
                ? translations.appearance.light || 'Light'
                : translations.appearance.dark || 'Dark'
            }}
          </span>
        </transition>
      </button>

      <router-link
        ref="settingsBtn"
        v-tooltip:right="
          !expanded
            ? `${translations.settings.title} (${keyBinding}+,)`
            : undefined
        "
        :aria-label="translations.settings.title"
        to="/settings"
        class="relative w-full rounded-xl hover:bg-neutral-200/50 dark:hover:bg-neutral-700/50 flex items-center h-9 overflow-hidden transition-colors"
        active-class="text-primary bg-primary/10"
        :class="[
          !isSettingsActive
            ? 'text-neutral-500 dark:text-neutral-400 hover:text-neutral-900 dark:hover:text-neutral-100'
            : '',
        ]"
      >
        <span
          class="absolute inset-y-0 flex items-center justify-center transition-[transform,translate,background-color] duration-200 ease-[var(--ease-standard)]"
          :class="
            expanded
              ? 'ltr:left-3 rtl:right-3 translate-x-0'
              : 'left-1/2 -translate-x-1/2'
          "
        >
          <v-remixicon
            name="riSettingsLine"
            size="20"
            class="shrink-0 transition-transform duration-200"
          />
        </span>
        <transition name="fade-fast">
          <span
            v-if="expanded"
            class="ltr:ml-9 rtl:mr-9 text-sm text-neutral-600 dark:text-neutral-400 whitespace-nowrap truncate"
          >
            {{ translations.settings.title }}
          </span>
        </transition>
      </router-link>
    </div>

    <ui-customize-modal
      v-model="showCreateFolderModal"
      kind="folder"
      :folder="null"
      :parent-id="currentFolderId"
      @saved="onFolderCreated"
    />
  </aside>
</template>

<script>
import { ref, computed, onMounted, onUnmounted, nextTick, watch } from 'vue';
import { useRouter, useRoute } from 'vue-router';
import { useTheme } from '@/composable/theme';
import { useNoteStore } from '@/store/note';
import { useFolderStore } from '@/store/folder';
import emitter from 'tiny-emitter/instance';
import { kickRustSync, startRustSync } from '@/utils/sync/rust-shim.js';
import { logger } from '@/utils/logger';
import { bindGlobalShortcuts } from '@/utils/ui/globalShortcuts.js';
import { useAppShellActions } from '@/composable/useAppShellActions';
import { isMacOSRuntime } from '@/lib/tauri/runtime';
import { useSounds } from '@/composable/useSounds';
import WorkspaceSwitcher from './WorkspaceSwitcher.vue';
import { useSyncProgressStore } from '@/store/sync-progress';
import { useSidebar } from '@/composable/useSidebar';
import { useAccountStore } from '@/store/account';
import { useWorkspacePresence } from '@/composable/useWorkspacePresence';
import PresenceAvatars from '@/components/note/PresenceAvatars.vue';
import { noteDateEpoch } from '@/utils/note/timestamps.js';
import { PAID_FEATURES_ENABLED } from '@/utils/paid-features';

export default {
  components: { WorkspaceSwitcher, PresenceAvatars },
  setup() {
    const { play } = useSounds();
    const router = useRouter();
    const route = useRoute();
    const spinning = ref(false);
    const syncProgressStore = useSyncProgressStore();
    const syncStateText = computed(() =>
      syncProgressStore.isSyncing
        ? syncProgressStore.phaseMessage
        : (syncProgressStore.attention?.text ?? ''),
    );
    const syncAttentionIcon = computed(() =>
      !syncProgressStore.isSyncing && syncProgressStore.attention
        ? syncProgressStore.attention.tone === 'action'
          ? 'riAlertLine'
          : 'riCloudLine'
        : '',
    );
    const donutDash = computed(() => {
      const circumference = 2 * Math.PI * 8;
      return `${(syncProgressStore.progress / 100) * circumference} ${circumference}`;
    });
    const theme = useTheme();
    const noteStore = useNoteStore();
    const folderStore = useFolderStore();
    const accountStore = useAccountStore();
    const workspacePresence = useWorkspacePresence();
    const showWorkspacePresence = computed(
      () => accountStore.isAuthenticated && workspacePresence.peers.value.size > 0,
    );

    // DOM Element pointers to calculate indicator pill transitions cleanly
    const homeBtn = ref(null);
    const archiveBtn = ref(null);

    const settingsBtn = ref(null);

    const pillTop = ref(0);
    const pillHeight = ref(0);
    const footerPillTop = ref(0);
    const footerPillHeight = ref(0);
    const pillsReady = ref(false);

    const {
      translations,
      navItems,
      addNote,
      addFolder,
      openSettings,
      openLastEdited,
      handleNavigation,
      createShortcutMap,
    } = useAppShellActions();

    const showCreateFolderModal = ref(false);
    const currentFolderId = computed(() =>
      route.name === 'Folder' ? (route.params.id ?? null) : null,
    );

    function openCreateFolderModal() {
      showCreateFolderModal.value = true;
    }

    function onFolderCreated() {
      showCreateFolderModal.value = false;
    }

    const isMacOS = isMacOSRuntime();
    const keyBinding = isMacOS ? 'Cmd' : 'Ctrl';

    onMounted(() => {
      if (typeof window !== 'undefined') {
        window.addNote = addNote;
      }

      calculatePillPositions();
    });

    const { expanded, toggleExpanded } = useSidebar();

    // Fixed path structural matches for nested routes (`/settings/labels` won't drop parent highlight)
    const isAllNotesActive = computed(
      () =>
        (route.path === '/' || route.name === 'Home') &&
        route.query.archived !== 'true',
    );
    const isArchiveActive = computed(() => route.query.archived === 'true');

    const isSettingsActive = computed(() => route.path.startsWith('/settings'));

    const pillStyle = computed(() => ({
      top: `${pillTop.value}px`,
      height: `${pillHeight.value}px`,
      opacity: pillsReady.value && pillHeight.value > 0 ? 1 : 0,
    }));

    const footerPillStyle = computed(() => ({
      top: `${footerPillTop.value}px`,
      height: `${footerPillHeight.value}px`,
      opacity: pillsReady.value && footerPillHeight.value > 0 ? 1 : 0,
    }));

    function calculatePillPositions() {
      let activeNavEl = null;
      if (isAllNotesActive.value) activeNavEl = homeBtn.value;
      else if (isArchiveActive.value) activeNavEl = archiveBtn.value;

      if (activeNavEl && activeNavEl.$el ? activeNavEl.$el : activeNavEl) {
        const el = activeNavEl.$el || activeNavEl;
        pillTop.value = el.offsetTop + 6; // slightly centered
        pillHeight.value = el.offsetHeight - 12;
      } else {
        pillHeight.value = 0;
      }

      if (isSettingsActive.value && settingsBtn.value) {
        const el = settingsBtn.value.$el || settingsBtn.value;
        footerPillTop.value = el.offsetTop + 6;
        footerPillHeight.value = el.offsetHeight - 12;
      } else {
        footerPillHeight.value = 0;
      }

      pillsReady.value = true;
    }

    watch(
      () => route.fullPath,
      () => {
        nextTick(() => calculatePillPositions());
      },
    );

    function goHome() {
      router.push('/');
    }
    function goArchive() {
      router.push('/?archived=true');
    }

    function openNote(noteId) {
      router.push(`/note/${noteId}`);
    }

    function openFolder(folderId) {
      router.push(`/folder/${folderId}`);
    }

    // Sync is a property of the workspace, so its controls live on the
    // workspace page; General no longer carries a sync section to jump to.
    function openSyncSettings() {
      router.push(PAID_FEATURES_ENABLED ? '/settings/workspace' : '/settings');
    }

    const recentItems = computed(() => {
      const cutoff = Date.now() - 30 * 24 * 60 * 60 * 1000;
      const items = [];

      for (const note of noteStore.notes) {
        const updatedAt = noteDateEpoch(note.updatedAt);
        if (!note.isArchived && updatedAt !== null && updatedAt > cutoff) {
          items.push({
            id: note.id,
            updatedAt,
            title: note.title || 'Untitled',
            type: 'note',
          });
        }
      }

      for (const folder of folderStore.folders) {
        const updatedAt = noteDateEpoch(folder.updatedAt);
        if (!folder.isArchived && updatedAt !== null && updatedAt > cutoff) {
          items.push({
            id: folder.id,
            updatedAt,
            title: folder.name || 'Untitled',
            type: 'folder',
            icon: folder.icon || '',
            color: folder.color || '',
          });
        }
      }

      items.sort((a, b) => b.updatedAt - a.updatedAt);
      if (items.length > 8) items.length = 8;
      return items;
    });

    function formatRelativeTime(timestamp) {
      // Same shapes as a card's date: seconds, microseconds, a numeric string
      // or unset. Un-normalized, `Date.now() - timestamp` reports "2619w" for
      // seconds and thousands of weeks for microseconds (C-70).
      const epoch = noteDateEpoch(timestamp);
      if (epoch === null) return '';
      const diffMs = Date.now() - epoch;
      const diffMinutes = Math.floor(diffMs / 60000);

      if (diffMinutes < 1) return 'now';
      if (diffMinutes < 60) return `${diffMinutes}m`;
      const diffHours = Math.floor(diffMinutes / 60);
      if (diffHours < 24) return `${diffHours}h`;
      const diffDays = Math.floor(diffHours / 24);
      if (diffDays < 7) return `${diffDays}d`;
      return `${Math.floor(diffDays / 7)}w`;
    }

    const enableDarkTheme = () => theme.setTheme('dark');
    const enableLightTheme = () => theme.setTheme('light');

    emitter.on('new-note', addNote);
    emitter.on('new-folder', addFolder);
    emitter.on('open-settings', openSettings);
    emitter.on('dark', enableDarkTheme);
    emitter.on('light', enableLightTheme);

    let _unregSidebarShortcuts;
    onMounted(() => {
      _unregSidebarShortcuts = bindGlobalShortcuts(
        createShortcutMap({
          'mod+shift+f': () => {
            if (route.name === 'Note') return false;
            openCreateFolderModal();
          },
          'mod+shift+l': () =>
            theme.setTheme(theme.isDark() ? 'light' : 'dark'),
          'mod+shift+y': () => manualSync(),
        }),
      );
    });
    onUnmounted(() => _unregSidebarShortcuts?.());

    onUnmounted(() => {
      emitter.off('new-note', addNote);
      emitter.off('new-folder', addFolder);
      emitter.off('open-settings', openSettings);
      emitter.off('dark', enableDarkTheme);
      emitter.off('light', enableLightTheme);
      workspacePresence.destroy();

      if (typeof window !== 'undefined' && window.addNote) {
        delete window.addNote;
      }
    });

    async function manualSync() {
      if (spinning.value || syncProgressStore.isSyncing) return;
      let accepted = kickRustSync();
      if (!accepted) {
        // Scheduler isn't running (stopped or failed to start): bring it up.
        try {
          await startRustSync();
          accepted = kickRustSync();
        } catch (err) {
          logger.warn('[sidebar] sync unavailable:', err?.message);
        }
      }
      if (!accepted) {
        logger.warn('[sidebar] sync kick was not accepted');
        return;
      }
      spinning.value = true;
      play('sync');
      setTimeout(() => {
        spinning.value = false;
      }, 1000);
    }

    function syncButtonAction() {
      if (syncAttentionIcon.value === 'riAlertLine') {
        openSyncSettings();
      } else {
        manualSync();
      }
    }

    return {
      expanded,
      toggleExpanded,
      isAllNotesActive,
      isArchiveActive,

      isSettingsActive,
      pillStyle,
      footerPillStyle,
      homeBtn,
      archiveBtn,

      settingsBtn,
      recentItems,
      formatRelativeTime,
      openFolder,
      goHome,
      goArchive,

      openNote,
      openSyncSettings,
      translations,
      theme,
      spinning,
      paidFeaturesEnabled: PAID_FEATURES_ENABLED,
      syncProgressStore,
      syncStateText,
      syncAttentionIcon,
      donutDash,
      addNote,
      addFolder,
      syncButtonAction,
      keyBinding,
      folderStore,
      showCreateFolderModal,
      currentFolderId,
      openCreateFolderModal,
      onFolderCreated,
      showWorkspacePresence,
      workspacePresence,
    };
  },
};
</script>

<style scoped>
.font-display {
  font-family: var(--font-display);
}
.sidebar-item {
  color: var(--ink-soft);
}
.sidebar-item:hover,
.sidebar-recent-row:hover {
  background-color: var(--surface-muted);
  color: var(--ink);
}
.sidebar-item.is-active {
  background-color: var(--accent-soft);
  color: var(--accent-ink);
}
.sidebar-item.is-busy {
  color: var(--accent-ink);
}
.sidebar-item.is-error {
  color: #b91c1c;
}
:global(.dark) .sidebar-item.is-error {
  color: #fca5a5;
}
.sidebar-eyebrow {
  font-size: 0.6875rem;
  font-weight: 600;
  letter-spacing: 0.09em;
  text-transform: uppercase;
  color: var(--ink-faint);
  line-height: 1.2;
}
.brand-lockup,
.brand-mark-button,
.sidebar-icon-button {
  transition:
    background-color var(--motion-fast) var(--ease-standard),
    color var(--motion-fast) var(--ease-standard);
}
.sidebar-item:focus-visible,
.sidebar-create:focus-visible,
.sidebar-icon-button:focus-visible,
.brand-mark-button:focus-visible,
.brand-lockup:focus-visible,
.sidebar-recent-row:focus-visible {
  outline: none !important;
  box-shadow: inset 0 0 0 2px var(--focus-ring) !important;
}
.scrollbar-none {
  scrollbar-width: none;
}
.scrollbar-none::-webkit-scrollbar {
  display: none;
}

.fade-fast-enter-active,
.fade-fast-leave-active {
  transition: opacity 0.2s var(--ease-standard);
}
.fade-fast-enter-from,
.fade-fast-leave-to {
  opacity: 0;
}

@media print {
  .no-print {
    display: none !important;
  }
}
</style>
