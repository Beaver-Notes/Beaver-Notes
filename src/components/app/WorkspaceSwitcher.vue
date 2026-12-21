<template>
  <div v-if="isAuthenticated">
    <ui-popover
      v-model="popoverOpen"
      :sheet="sheetMode"
      :placement="expanded ? 'bottom-start' : 'right-start'"
    >
      <template #trigger>
        <!-- Expanded: full-width pill trigger -->
        <div
          v-if="expanded"
          ref="triggerEl"
          data-testid="workspace-switcher-trigger"
          class="transition-colors duration-150 rounded-xl flex items-center h-10 mobile:h-11 w-full gap-2 cursor-pointer"
        >
          <span
            class="w-6 h-6 rounded-md flex items-center justify-center text-sm leading-none"
            :style="{
              backgroundColor: `${activeColor || '#64748b'}20`,
              color: activeColor || '#64748b',
            }"
          >
            <span v-if="activeEmoji">{{ activeEmoji }}</span>
            <v-remixicon v-else name="riFolderLine" size="14" />
          </span>
          <span
            class="text-sm font-medium truncate flex-1 min-w-0 text-neutral-700 dark:text-neutral-300"
          >
            {{ activeName }}
          </span>
          <v-remixicon
            name="riExpandUpDownLine"
            size="14"
            class="shrink-0 text-neutral-400"
          />
        </div>

        <!-- Collapsed: compact avatar trigger -->
        <button
          v-else
          v-tooltip:right="'Workspaces'"
          aria-label="Workspaces"
          data-testid="workspace-switcher-trigger"
          class="w-9 h-9 foldable:!w-12 foldable:!h-12 rounded-xl foldable:!rounded-full foldable:!border foldable:!border-neutral-200/80 foldable:!bg-white/95 foldable:!shadow-[var(--shadow-md)] foldable:!backdrop-blur-xl dark:foldable:!border-neutral-800 dark:foldable:!bg-neutral-900/95 flex items-center justify-center hover:bg-neutral-200/50 dark:hover:bg-neutral-700/50 text-neutral-400 hover:text-neutral-700 dark:hover:text-neutral-200 transition-colors"
        >
          <span
            class="w-9 h-9 foldable:!w-8 foldable:!h-8 rounded-xl foldable:!rounded-full flex items-center justify-center text-sm leading-none"
            :style="{
              backgroundColor: `${activeColor || '#64748b'}20`,
              color: activeColor || '#64748b',
            }"
          >
            <span v-if="activeEmoji">{{ activeEmoji }}</span>
            <v-remixicon v-else name="riFolderLine" size="14" />
          </span>
        </button>
      </template>

      <div class="min-w-[240px] py-1">
        <div v-if="showSearch" class="px-2.5 pb-2 pt-1">
          <input
            v-model="searchQuery"
            type="search"
            class="w-full rounded-lg border border-neutral-200 bg-transparent px-2.5 py-1.5 text-sm text-neutral-800 outline-hidden placeholder:text-neutral-400 focus-visible:ring-2 focus-visible:ring-secondary dark:border-neutral-700 dark:text-neutral-100"
            placeholder="Search workspaces and accounts"
            aria-label="Search workspaces and accounts"
            data-testid="workspace-switcher-search"
          />
        </div>

        <template v-if="recentWorkspaces.length || recentAccounts.length">
          <div
            class="flex items-center gap-1.5 px-2.5 pb-1 text-xs font-semibold font-bold text-neutral-500 dark:text-neutral-400 select-none"
          >
            <v-remixicon name="riHistoryLine" size="12" class="shrink-0" />
            <span>Recent</span>
          </div>
          <div
            data-testid="workspace-recent-group"
            role="group"
            aria-label="Recent workspaces and accounts"
          >
            <button
              v-for="ws in recentWorkspaces"
              :key="`recent-${ws.id}`"
              type="button"
              data-testid="workspace-recent-option"
              :aria-current="ws.id === activeId ? 'true' : undefined"
              class="flex w-full items-center gap-2.5 rounded-lg px-2.5 py-1.5 mobile:py-3.5 text-left transition-colors text-sm"
              :class="
                ws.id === activeId
                  ? 'bg-primary/10'
                  : 'hover:bg-neutral-100 dark:hover:bg-neutral-800'
              "
              @click="switchWorkspace(ws.id)"
            >
              <span
                class="shrink-0 w-6 h-6 rounded-md flex items-center justify-center text-sm leading-none"
                :style="{
                  backgroundColor: `${ws.color || '#64748b'}20`,
                  color: ws.color || '#64748b',
                }"
              >
                <span v-if="ws.emoji">{{ ws.emoji }}</span>
                <v-remixicon v-else name="riFolderLine" size="14" />
              </span>
              <span
                class="truncate flex-1 min-w-0"
                :class="
                  ws.id === activeId
                    ? 'text-primary font-medium'
                    : 'text-neutral-700 dark:text-neutral-300'
                "
              >
                {{ ws.name }}
              </span>
              <span
                v-if="ws.local"
                class="shrink-0 text-xs leading-none px-1.5 py-1 rounded-full bg-neutral-200 dark:bg-neutral-700 text-neutral-500 dark:text-neutral-400 font-medium"
              >
                Local
              </span>
              <v-remixicon
                v-if="ws.id === activeId"
                name="riCheckLine"
                size="14"
                class="shrink-0 text-primary"
              />
            </button>
            <button
              v-for="acct in recentAccounts"
              :key="`recent-account-${acct.id}`"
              type="button"
              data-testid="workspace-recent-account-option"
              class="flex w-full items-center gap-2.5 rounded-lg px-2.5 py-1.5 mobile:py-3.5 text-left transition-colors text-sm text-neutral-700 hover:bg-neutral-100 dark:text-neutral-300 dark:hover:bg-neutral-800"
              @click="switchToAccount(acct.id)"
            >
              <ui-user-avatar
                :name="accountLabel(acct)"
                :src="accountAvatarUrls[acct.id] || ''"
                :size="24"
                class="shrink-0"
              />
              <span class="truncate flex-1 min-w-0">{{ accountLabel(acct) }}</span>
              <span class="shrink-0 rounded-full bg-neutral-100 px-1.5 py-0.5 text-[10px] font-medium text-neutral-500 dark:bg-neutral-800 dark:text-neutral-400">
                Account
              </span>
            </button>
          </div>
          <div class="my-1 px-2 border-t border-neutral-200 dark:border-neutral-700" />
        </template>

        <div
          class="px-2.5 pb-1.5 text-xs font-semibold font-bold text-neutral-500 dark:text-neutral-400 select-none"
        >
          Accounts
        </div>

        <div v-for="acct in filteredAccounts" :key="acct.id">
          <button
            type="button"
            :data-testid="
              acct.id === activeAccountId
                ? 'account-option-active'
                : 'account-option'
            "
            :aria-current="acct.id === activeAccountId ? 'true' : undefined"
            class="flex w-full items-center gap-2.5 rounded-lg px-2.5 py-1.5 mobile:py-3.5 text-left hover:bg-neutral-100 dark:hover:bg-neutral-800 transition-colors text-sm"
            @click="switchToAccount(acct.id)"
          >
            <ui-user-avatar
              :name="accountLabel(acct)"
              :src="accountAvatarUrls[acct.id] || ''"
              :size="24"
              class="shrink-0"
            />

            <span
              class="truncate flex-1 min-w-0"
              :class="
                acct.id === activeAccountId
                  ? 'text-primary font-medium'
                  : 'text-neutral-700 dark:text-neutral-300'
              "
            >
              {{ accountLabel(acct) }}
            </span>

            <span
              v-if="paidFeaturesEnabled && accountPlan(acct)"
              class="shrink-0 text-xs leading-none px-1.5 py-1 rounded-full bg-neutral-200 dark:bg-neutral-700 text-neutral-500 dark:text-neutral-400 font-medium"
            >
              {{ accountPlanLabel(acct) }}
            </span>

            <v-remixicon
              v-if="acct.id === activeAccountId"
              name="riCheckLine"
              size="14"
              class="shrink-0 text-primary"
            />
          </button>

          <!-- Only the active account has a live workspace list; another
               account's workspaces appear after one switch. Personal/free
               workspaces stay a plain Personal group; team/enterprise
               workspaces are grouped under their organisation. -->
          <div
            v-if="acct.id === activeAccountId"
            class="pl-3"
            role="group"
            :aria-label="`Workspaces for ${accountLabel(acct)}`"
          >
            <div
              class="flex items-center gap-1.5 px-2.5 pb-0.5 pt-1.5 text-[11px] font-semibold uppercase tracking-wide text-neutral-400 dark:text-neutral-500 select-none"
              data-testid="workspace-list-heading"
            >
              <v-remixicon name="riFolderLine" size="12" class="shrink-0" />
              <span>Workspaces</span>
            </div>
            <div
              v-for="group in filteredWorkspaceGroups"
              :key="group.key"
              :data-testid="
                group.kind === 'org'
                  ? 'workspace-group-org'
                  : group.kind === 'workspace'
                    ? 'workspace-group-workspace'
                    : 'workspace-group-personal'
              "
              :aria-label="group.ariaLabel"
              role="group"
            >
              <div
                v-if="group.label"
                class="flex items-center gap-1.5 px-2.5 pb-0.5 pt-1.5 text-[11px] font-semibold uppercase tracking-wide text-neutral-400 dark:text-neutral-500 select-none"
                data-testid="workspace-group-header"
              >
                <v-remixicon
                  :name="
                    group.team
                      ? 'riBuildingLine'
                      : group.kind === 'workspace'
                        ? 'riFolderLine'
                        : 'riUserLine'
                  "
                  size="12"
                  class="shrink-0"
                />
                <span class="truncate flex-1 min-w-0">{{ group.label }}</span>
                <span
                  v-if="group.team && group.plan"
                  data-testid="workspace-group-plan"
                  class="shrink-0 text-[10px] font-medium normal-case tracking-normal leading-none px-1.5 py-1 rounded-full bg-neutral-200 dark:bg-neutral-700 text-neutral-500 dark:text-neutral-300"
                >
                  {{ planWithScope(group.plan) }}
                </span>
              </div>

              <div v-for="ws in group.workspaces" :key="ws.id">
                <button
                  type="button"
                  :data-testid="
                    ws.id === activeId
                      ? 'workspace-option-active'
                      : 'workspace-option'
                  "
                  :aria-current="ws.id === activeId ? 'true' : undefined"
                  class="flex w-full items-center gap-2.5 rounded-lg px-2.5 py-1.5 mobile:py-3.5 text-left transition-colors text-sm"
                  :class="
                    ws.id === activeId
                      ? 'bg-primary/10'
                      : 'hover:bg-neutral-100 dark:hover:bg-neutral-800'
                  "
                  @click="switchWorkspace(ws.id)"
                >
                  <span
                    class="shrink-0 w-6 h-6 rounded-md flex items-center justify-center text-sm leading-none"
                    :style="{
                      backgroundColor: `${ws.color || '#64748b'}20`,
                      color: ws.color || '#64748b',
                    }"
                  >
                    <span v-if="ws.emoji">{{ ws.emoji }}</span>
                    <v-remixicon v-else name="riFolderLine" size="14" />
                  </span>

                  <span
                    class="truncate flex-1 min-w-0"
                    :class="
                      ws.id === activeId
                        ? 'text-primary font-medium'
                        : 'text-neutral-700 dark:text-neutral-300'
                    "
                  >
                    {{ ws.name }}
                  </span>

                  <span
                    v-if="ws.local"
                    class="shrink-0 text-xs leading-none px-1.5 py-1 rounded-full bg-neutral-200 dark:bg-neutral-700 text-neutral-500 dark:text-neutral-400 font-medium"
                  >
                    Local
                  </span>

                  <v-remixicon
                    v-if="ws.id === activeId"
                    name="riCheckLine"
                    size="14"
                    class="shrink-0 text-primary"
                  />
                </button>
              </div>
            </div>
          </div>
        </div>

        <p
          v-if="searchQuery.trim() && !filteredAccounts.length"
          class="px-2.5 py-3 text-sm text-neutral-400 text-center"
          data-testid="workspace-switcher-no-results"
        >
          No matches
        </p>

        <template v-if="paidFeaturesEnabled && archived.length">
          <div
            class="px-2.5 pb-1.5 pt-2 text-xs font-semibold font-bold text-neutral-500 dark:text-neutral-400 select-none"
          >
            Deleted (restorable 10 days)
          </div>
          <div
            v-for="ws in archived"
            :key="ws.id"
            class="flex items-center gap-2.5 rounded-lg px-2.5 py-1.5 mobile:py-3.5 text-sm text-neutral-500 dark:text-neutral-400"
          >
            <span
              class="shrink-0 w-6 h-6 rounded-md flex items-center justify-center bg-neutral-100 dark:bg-neutral-800"
            >
              <v-remixicon name="riDeleteBin6Line" size="14" />
            </span>
            <span class="truncate flex-1 min-w-0">{{ ws.name }}</span>
            <button
              class="p-1.5 rounded-lg hover:bg-neutral-200 dark:hover:bg-neutral-700 motion-press"
              :aria-label="`Restore ${ws.name}`"
              :title="archivedUntil(ws)"
              @click="restoreArchived(ws)"
            >
              <v-remixicon name="riArrowGoBackLine" size="14" />
            </button>
          </div>
        </template>

        <template v-if="paidFeaturesEnabled && pendingRequests.length">
          <div
            class="px-2.5 pb-1.5 pt-2 text-xs font-semibold font-bold text-neutral-500 dark:text-neutral-400 select-none"
          >
            Awaiting approval
          </div>
          <div
            v-for="req in pendingRequests"
            :key="req.id"
            class="flex items-center gap-2.5 rounded-lg px-2.5 py-1.5 text-sm text-neutral-500 dark:text-neutral-400"
          >
            <span
              class="shrink-0 w-6 h-6 rounded-md flex items-center justify-center bg-amber-100 dark:bg-amber-900/30 text-amber-500"
            >
              <v-remixicon name="riTimeLine" size="14" />
            </span>
            <span class="truncate flex-1 min-w-0">Awaiting owner approval</span>
          </div>
        </template>

        <div class="border-t border-neutral-200 dark:border-neutral-700 my-1 px-2" />

        <button
          v-if="canCreateWorkspace"
          class="flex w-full items-center gap-2.5 rounded-lg px-2.5 py-1.5 mobile:py-3.5 text-left text-neutral-500 dark:text-neutral-400 hover:bg-neutral-100 dark:hover:bg-neutral-800 transition-colors text-sm"
          @click="promptCreate"
        >
          <span
            class="shrink-0 w-6 h-6 rounded-md flex items-center justify-center bg-neutral-100 dark:bg-neutral-800"
          >
            <v-remixicon name="riAddLine" size="14" />
          </span>
          <span>New Workspace</span>
        </button>

        <button
          v-if="paidFeaturesEnabled && isPaid"
          type="button"
          class="flex w-full items-center gap-2.5 rounded-lg px-2.5 py-1.5 mobile:py-3.5 text-left text-neutral-500 dark:text-neutral-400 hover:bg-neutral-100 dark:hover:bg-neutral-800 transition-colors text-sm"
          @click="promptJoin"
        >
          <span
            class="shrink-0 w-6 h-6 rounded-md flex items-center justify-center bg-neutral-100 dark:bg-neutral-800"
          >
            <v-remixicon name="riLoginBoxLine" size="14" />
          </span>
          <span>Join Workspace</span>
        </button>

        <button
          v-if="activeAccount && paidFeaturesEnabled"
          type="button"
          data-testid="open-workspace-settings"
          class="flex w-full items-center gap-2.5 rounded-lg px-2.5 py-1.5 mobile:py-3.5 text-left text-neutral-500 dark:text-neutral-400 hover:bg-neutral-100 dark:hover:bg-neutral-800 transition-colors text-sm"
          @click="openWorkspaceSettings"
        >
          <span
            class="shrink-0 w-6 h-6 rounded-md flex items-center justify-center bg-neutral-100 dark:bg-neutral-800"
          >
            <v-remixicon name="riSettings3Line" size="14" />
          </span>
          <span>Workspace settings</span>
        </button>

        <button
          v-if="paidFeaturesEnabled"
          data-testid="add-account"
          class="flex w-full items-center gap-2.5 rounded-lg px-2.5 py-1.5 mobile:py-3.5 text-left text-neutral-500 dark:text-neutral-400 hover:bg-neutral-100 dark:hover:bg-neutral-800 transition-colors text-sm"
          @click="addAccount"
        >
          <span
            class="shrink-0 w-6 h-6 rounded-md flex items-center justify-center bg-neutral-100 dark:bg-neutral-800"
          >
            <v-remixicon name="riUserAddLine" size="14" />
          </span>
          <span>Add account</span>
        </button>

        <button
          v-if="activeAccount"
          data-testid="account-signout"
          class="flex w-full items-center gap-2.5 rounded-lg px-2.5 py-1.5 mobile:py-3.5 text-left text-neutral-500 dark:text-neutral-400 hover:bg-neutral-100 dark:hover:bg-neutral-800 transition-colors text-sm"
          @click="promptSignOut"
        >
          <span
            class="shrink-0 w-6 h-6 rounded-md flex items-center justify-center bg-neutral-100 dark:bg-neutral-800"
          >
            <v-remixicon name="riLogoutBoxRLine" size="14" />
          </span>
          <span>Sign out</span>
        </button>
      </div>
    </ui-popover>

    <WorkspaceFormDialog
      v-model:show="formDialogShow"
      mode="create"
      :submit-handler="handleFormConfirm"
      @close="() => (formDialogShow = false)"
    />
  </div>
</template>

<script>
import { ref, computed, onMounted, nextTick, watch } from 'vue';
import { useRouter } from 'vue-router';
import emitter from 'tiny-emitter/instance';
import {
  useWorkspaceStore,
  saveLocalWorkspaceDecoration,
} from '@/store/workspace';
import { useAccountStore } from '@/store/account';
import { getTranslations } from '@/utils/i18n/getTranslations';
import { normalizeInviteToken } from '@/lib/api/collaboration';
import { useDialog } from '@/lib/dialog';
import { useCloudWorkspaces } from '@/composable/useCloudWorkspaces';
import { getActiveAccountId, listAccounts } from '@/lib/accounts-index';
import { getOrganizations } from '@/lib/api/organizations';
import { useAccountAvatarUrls } from '@/composable/useAccountAvatarUrls';
import UserAvatar from '@/components/ui/UserAvatar.vue';
import {
  listArchivedWorkspaces,
  renameLocalWorkspace,
  restoreLocalWorkspace,
} from '@/lib/native/workspaces';
import { signOutAccount, switchAccount } from '@/composable/useAccountAuth';
import { isPhoneRuntime } from '@/lib/tauri/runtime';
import { foldState } from '@/lib/foldable';
import { PAID_FEATURES_ENABLED } from '@/utils/paid-features';
import { policyState } from '@/store/policy';
import {
  canCreateWorkspaceInOrg,
} from '@/utils/organisation';
import WorkspaceFormDialog from './WorkspaceFormDialog.vue';

export default {
  components: {
    WorkspaceFormDialog,
    'ui-user-avatar': UserAvatar,
  },
  props: {
    expanded: { type: Boolean, default: false },
  },
  setup() {
    const translations = getTranslations();
    const workspaceStore = useWorkspaceStore();
    const accountStore = useAccountStore();
    const cloud = useCloudWorkspaces();
    const router = useRouter();
    const triggerEl = ref(null);
    const popoverOpen = ref(false);
    // Phones get a bottom sheet: a dropdown anchored to the top of a phone screen
    // has no room for the list, and its 36px rows are under the touch minimum.
    // The rail is a popover context, not a sheet one: a bottom sheet from a rail
    // button is a phone interaction on what may be a 951px canvas.
    const sheetMode = isPhoneRuntime() && !foldState.isFoldable;
    const formDialogShow = ref(false);
    const archived = ref([]);
    const resolvedOrgs = ref({});

    const workspaces = computed(() => workspaceStore.workspaces);
    const pendingRequests = computed(() => cloud.pendingRequests);
    const activeId = computed(() => workspaceStore.activeId);
    const activeWs = computed(
      () =>
        workspaces.value.find((w) => w.id === activeId.value) ??
        workspaces.value[0],
    );
    const activeName = computed(() => activeWs.value?.name ?? 'Default');
    const activeEmoji = computed(() => activeWs.value?.emoji ?? '');
    const activeColor = computed(() => activeWs.value?.color ?? '#64748b');
    const paidFeaturesEnabled = PAID_FEATURES_ENABLED;
    const isAuthenticated = computed(() => accountStore.isAuthenticated);
    const isPaid = computed(() => paidFeaturesEnabled && accountStore.isPaidPlan);
    const accounts = computed(() => listAccounts());
    const activeAccountId = computed(() => getActiveAccountId());
    const activeAccount = computed(
      () => accounts.value.find((a) => a.id === activeAccountId.value) ?? null,
    );
    const searchQuery = ref('');
    const showSearch = computed(
      () => workspaces.value.length > 8 || accounts.value.length > 3,
    );
    const MAX_RECENT = 5;
    const RECENT_WORKSPACE_PREFIX = 'beaver:switcher-recent:';
    const RECENT_ACCOUNTS_KEY = 'beaver:switcher-recent-accounts';
    function readStoredList(key) {
      try {
        if (typeof localStorage === 'undefined') return [];
        const raw = localStorage.getItem(key);
        if (!raw) return [];
        const parsed = JSON.parse(raw);
        if (!Array.isArray(parsed)) return [];
        return parsed.filter((id) => typeof id === 'string' && id).slice(0, MAX_RECENT);
      } catch {
        return [];
      }
    }
    function writeStoredList(key, list) {
      try {
        if (typeof localStorage === 'undefined') return;
        localStorage.setItem(key, JSON.stringify(list.slice(0, MAX_RECENT)));
      } catch {
        // Recent history is a convenience; storage failures keep it in memory.
      }
    }
    function recentWorkspaceKey(accountId) {
      return `${RECENT_WORKSPACE_PREFIX}${accountId || 'anonymous'}`;
    }
    function loadRecentWorkspaces(accountId) {
      return readStoredList(recentWorkspaceKey(accountId));
    }
    function persistRecentWorkspaces(accountId, list) {
      writeStoredList(recentWorkspaceKey(accountId), list);
    }
    const recentIds = ref(loadRecentWorkspaces(activeAccountId.value));
    const recentAccountIds = ref(
      readStoredList(RECENT_ACCOUNTS_KEY).filter((id) => id !== activeAccountId.value),
    );
    function matchesQuery(text, query) {
      return String(text || '').toLowerCase().includes(query);
    }
    const normalizedQuery = computed(() => searchQuery.value.trim().toLowerCase());
    const activeAccountMatchesQuery = computed(() => {
      const query = normalizedQuery.value;
      if (!query || !activeAccount.value) return false;
      return matchesQuery(accountLabel(activeAccount.value), query);
    });
    const filteredAccounts = computed(() => {
      const query = normalizedQuery.value;
      if (!query) return accounts.value;
      return accounts.value.filter((acct) => {
        if (matchesQuery(accountLabel(acct), query)) return true;
        if (acct.id !== activeAccountId.value) return false;
        return workspaceGroups.value.some(
          (group) =>
            matchesQuery(group.label, query) ||
            group.workspaces.some((ws) => matchesQuery(ws.name, query)),
        );
      });
    });
    const filteredWorkspaceGroups = computed(() => {
      const query = normalizedQuery.value;
      if (!query || activeAccountMatchesQuery.value) return workspaceGroups.value;
      return workspaceGroups.value
        .map((group) => {
          const groupMatches = matchesQuery(group.label, query);
          return {
            ...group,
            workspaces: groupMatches
              ? group.workspaces
              : group.workspaces.filter((ws) => matchesQuery(ws.name, query)),
          };
        })
        .filter((group) => group.workspaces.length > 0);
    });
    function workspaceGroupFor(ws) {
      return workspaceGroups.value.find((group) =>
        group.workspaces.some((entry) => entry.id === ws.id),
      );
    }
    function workspaceMatchesQuery(ws, query) {
      if (matchesQuery(ws.name, query)) return true;
      const group = workspaceGroupFor(ws);
      return !!group && (matchesQuery(group.label, query) || matchesQuery(group.ariaLabel, query));
    }
    const recentWorkspaces = computed(() => {
      const query = normalizedQuery.value;
      const seen = new Set();
      const list = [];
      for (const id of recentIds.value) {
        if (seen.has(id)) continue;
        const ws = workspaces.value.find((entry) => entry.id === id);
        if (!ws) continue;
        seen.add(id);
        list.push(ws);
      }
      if (!list.some((ws) => ws.id === activeId.value)) {
        const active = workspaces.value.find((ws) => ws.id === activeId.value);
        if (active) list.unshift(active);
      }
      return list
        .filter(
          (ws) =>
            !query ||
            activeAccountMatchesQuery.value ||
            workspaceMatchesQuery(ws, query),
        )
        .slice(0, MAX_RECENT);
    });
    const recentAccounts = computed(() => {
      const query = normalizedQuery.value;
      return recentAccountIds.value
        .filter((id) => id && id !== activeAccountId.value)
        .map((id) => accounts.value.find((acct) => acct.id === id))
        .filter(Boolean)
        .filter(
          (acct) =>
            !query ||
            activeAccountMatchesQuery.value ||
            matchesQuery(accountLabel(acct), query),
        )
        .slice(0, MAX_RECENT);
    });
    function recordRecent(id) {
      if (!id) return;
      recentIds.value = [id, ...recentIds.value.filter((entry) => entry !== id)].slice(0, MAX_RECENT);
      persistRecentWorkspaces(activeAccountId.value, recentIds.value);
    }
    function recordRecentAccount(id) {
      if (!id) return;
      const next = [id, ...recentAccountIds.value.filter((entry) => entry !== id)]
        .filter((entry) => entry !== activeAccountId.value)
        .slice(0, MAX_RECENT);
      recentAccountIds.value = next;
      writeStoredList(RECENT_ACCOUNTS_KEY, next);
    }
    watch(
      activeId,
      (id, previousId) => {
        // On mount keep the persisted order when the active workspace is
        // already in it; computed injects the active row when it is missing.
        if (previousId === undefined && recentIds.value.includes(id)) return;
        recordRecent(id);
      },
      { immediate: true },
    );
    watch(activeAccountId, (id) => {
      recentIds.value = loadRecentWorkspaces(id);
      recentAccountIds.value = readStoredList(RECENT_ACCOUNTS_KEY).filter(
        (entry) => entry !== id,
      );
      if (activeId.value) recordRecent(activeId.value);
    });
    const activeOrg = computed(() => {
      const orgs =
        accountStore.activeAccount?.organizations ||
        activeAccount.value?.organizations ||
        [];
      const orgId =
        accountStore.activeOrgId || accountStore.activeOrg?.id || null;
      if (orgId) {
        const direct = orgs.find((org) => org?.id === orgId);
        if (direct) return direct;
        if (accountStore.activeOrg?.id === orgId) return accountStore.activeOrg;
      }
      const ws = activeWs.value;
      if (!ws || ws.local) return null;
      if (ws.orgId) {
        return orgs.find((org) => org?.id === ws.orgId) || null;
      }
      return (
        orgs.find((org) =>
          (org?.workspaces || []).some((row) => row?.id === ws.id),
        ) || null
      );
    });

    // teamWorkspaces is the plan capability that permits creating extra
    // workspaces. Starter and pro get exactly one workspace, so they may still
    // create it when they currently have none and the count is known.
    const workspaceCreationBlockedByOrg = computed(() => {
      const org = activeOrg.value;
      return !!org && !canCreateWorkspaceInOrg(org, policyState.effective);
    });
    const canCreateWorkspace = computed(() => {
      if (!paidFeaturesEnabled) return false;
      if (workspaceCreationBlockedByOrg.value) return false;
      if (accountStore.planLimits?.flags?.teamWorkspaces === true) return true;
      if (!isPaid.value) return false;
      const list = workspaces.value.filter((w) => !w.local);
      if (!list || workspaceStore.loading) return false;
      return list.length === 0;
    });

    function accountLabel(acct) {
      return acct?.label || acct?.email || 'Account';
    }

    const { urls: accountAvatarUrls } = useAccountAvatarUrls(
      () => accounts.value.map((acct) => acct.id),
      { baseUrl: () => accountStore.serverUrl },
    );

    function accountInitial(acct) {
      return accountLabel(acct).trim().charAt(0) || '?';
    }

    // The plan badge reads the account record so every account in the list is
    // right, with the live workspace limits for the active one. A workspace-only
    // member's personal subscription can be Free while GET /plans resolves the
    // owning org's plan from the active workspace, so `planLimits` wins.
    function accountPlan(acct) {
      const livePlan =
        acct?.id === activeAccountId.value ? accountStore.planLimits?.plan : null;
      const plan = livePlan || acct?.planLimits?.plan || acct?.subscription?.plan;
      return typeof plan === 'string' ? plan : '';
    }

    const TEAM_PLANS = ['team', 'enterprise'];

    function displayPlan(plan) {
      return typeof plan === 'string' && plan
        ? plan.charAt(0).toUpperCase() + plan.slice(1)
        : '';
    }

    // The payer is part of the plan's meaning: Personal/Pro belong to the
    // account, Team to the workspace, Enterprise to the organisation.
    function planScope(plan) {
      const key = String(plan || '').toLowerCase();
      if (key === 'enterprise') return 'Organisation';
      if (key === 'team') return 'Workspace';
      if (['free', 'starter', 'pro', 'personal'].includes(key)) return 'Account';
      return '';
    }

    function planWithScope(plan) {
      const name = displayPlan(plan);
      if (!name) return '';
      const scope = planScope(plan);
      return scope ? `${name}, ${scope}` : name;
    }

    function accountPlanLabel(acct) {
      const plan = accountPlan(acct);
      if (!plan) return '';
      const scope = planScope(plan);
      return scope ? `${plan}, ${scope}` : plan;
    }

    // The account record may mirror sealed ciphertext into `name`; never show
    // that as a label. Prefer a readable name, then a real slug, then a neutral
    // scope label.
    function orgLabel(org) {
      if (!org) return 'Organisation';
      const name = typeof org.name === 'string' ? org.name.trim() : '';
      const encrypted =
        typeof org.nameEncrypted === 'string' ? org.nameEncrypted.trim() : '';
      if (name && name !== encrypted) return name;
      const slug = typeof org.slug === 'string' ? org.slug.trim() : '';
      if (slug && !/^org-[0-9a-f-]{16,}$/i.test(slug)) return slug;
      return 'Organisation';
    }

    function orgPlan(org, account) {
      const fromOrg = String(org?.subscription?.plan || '').toLowerCase();
      return fromOrg || String(accountPlan(account) || '').toLowerCase();
    }

    // Account records carry the sealed org name from `/account`; resolve the
    // readable name through `/organizations` + the caller's wrapped org key.
    // Without an envelope the org keeps its slug/neutral fallback.
    async function loadOrganizationNames() {
      const account = activeAccount.value;
      const orgs = account?.organizations || [];
      if (!accountStore.isAuthenticated || !orgs.length) {
        resolvedOrgs.value = {};
        return;
      }
      const accountId = activeAccountId.value;
      try {
        const [{ resolveOrganizationNames }, identityModule] =
          await Promise.all([
            import('@/lib/organization-names'),
            import('@/utils/crypto/identity'),
          ]);
        const identity = await identityModule
          .loadOrCreateIdentity()
          .catch(() => null);
        const raw = await getOrganizations({ baseUrl: accountStore.serverUrl });
        const resolved = await resolveOrganizationNames(raw || [], identity);
        if (activeAccountId.value !== accountId) return;
        const map = {};
        for (const org of resolved || []) {
          if (org?.id) map[org.id] = org;
        }
        resolvedOrgs.value = map;
      } catch {
        // Non-critical: keep the slug/neutral fallback already on screen.
      }
    }

    watch(
      () => [
        activeAccountId.value,
        (activeAccount.value?.organizations || [])
          .map((org) => `${org?.id || ''}:${org?.nameEncrypted || ''}:${org?.name || ''}`)
          .join('|'),
      ],
      () => {
        void loadOrganizationNames();
      },
    );

    const workspaceGroups = computed(() => {
      const account = activeAccount.value;
      const orgs = (account?.organizations || []).map((org) => {
        const resolved = org?.id ? resolvedOrgs.value[org.id] : null;
        return resolved ? { ...org, ...resolved } : org;
      });
      const orgById = new Map(
        orgs.filter((org) => org?.id).map((org) => [org.id, org]),
      );
      const cloudList = cloud.workspaces?.value || [];
      const cloudById = new Map(
        cloudList.filter((ws) => ws?.id).map((ws) => [ws.id, ws]),
      );
      const accountWorkspaces = account?.workspaces || [];

      function orgWorkspaceIds(org) {
        const ids = new Set();
        for (const row of org?.workspaces || []) {
          if (row?.id) ids.add(row.id);
        }
        for (const row of cloudList) {
          if (row?.orgId === org?.id && row?.id) ids.add(row.id);
        }
        for (const row of accountWorkspaces) {
          if (row?.orgId === org?.id && row?.id) ids.add(row.id);
        }
        for (const row of workspaces.value) {
          if (row?.local || !row?.id) continue;
          const rowOrgId =
            row.orgId ||
            cloudById.get(row.id)?.orgId ||
            accountWorkspaces.find((item) => item?.id === row.id)?.orgId ||
            null;
          if (rowOrgId === org?.id) ids.add(row.id);
        }
        return ids;
      }

      // A personal/Pro wrapper org is plumbing. Team is workspace-owned unless
      // governance actually spans workspaces; Enterprise always brings the
      // Organisation layer.
      function isGovernanceOrg(org) {
        const plan = orgPlan(org, account);
        if (plan === 'enterprise') return true;
        if (['free', 'starter', 'pro'].includes(plan)) return false;
        if (!TEAM_PLANS.includes(plan)) {
          return (Number(org?.memberCount) || 0) > 1;
        }
        if (orgs.length > 1) return true;
        return orgWorkspaceIds(org).size > 1;
      }

      function orgFor(ws) {
        if (ws?.local) return null;
        let orgId = ws?.orgId || cloudById.get(ws.id)?.orgId || null;
        if (!orgId) {
          const owner = orgs.find((org) =>
            (org?.workspaces || []).some((row) => row?.id === ws.id),
          );
          if (owner?.id) orgId = owner.id;
        }
        if (!orgId) {
          const row = accountWorkspaces.find((item) => item?.id === ws.id);
          if (row?.orgId) orgId = row.orgId;
        }
        if (!orgId) return null;
        return orgById.get(orgId) || { id: orgId };
      }

      const buckets = new Map();
      for (const ws of workspaces.value) {
        const org = orgFor(ws);
        const team = !!org && isGovernanceOrg(org);
        const plan = org ? orgPlan(org, account) : '';
        const workspaceOwned =
          !!org && !team && !['free', 'starter', 'pro'].includes(plan) && TEAM_PLANS.includes(plan);
        const key = team ? `org:${org.id}` : workspaceOwned ? 'workspace' : 'personal';
        let group = buckets.get(key);
        if (!group) {
          const kind = team ? 'org' : workspaceOwned ? 'workspace' : 'personal';
          const label = team ? orgLabel(org) : workspaceOwned ? '' : 'Personal';
          group = {
            key,
            kind,
            team,
            orgId: team ? org.id : null,
            label,
            ariaLabel: team
              ? `Organisation: ${label}`
              : workspaceOwned
                ? 'Workspace'
                : 'Personal workspaces',
            plan: team ? plan : '',
            workspaces: [],
          };
          buckets.set(key, group);
        }
        group.workspaces.push(ws);
      }
      return Array.from(buckets.values());
    });

    // Deleted local workspaces whose files are still kept: restoring is just a
    // move back, so the list is read on every open instead of being cached.
    async function loadArchived() {
      archived.value = (await listArchivedWorkspaces().catch(() => [])) || [];
    }

    function archivedUntil(ws) {
      const at = Date.parse(ws?.archivedAt || '');
      if (!Number.isFinite(at)) return '';
      const until = new Date(at + 10 * 24 * 60 * 60 * 1000);
      return `Restorable until ${until.toLocaleDateString()}`;
    }

    async function restoreArchived(ws) {
      try {
        await restoreLocalWorkspace(ws.id);
        await workspaceStore.retrieve();
        await loadArchived();
      } catch (err) {
        useDialog().alert({
          title: 'Restore failed',
          description: err?.message || 'The kept copy is no longer available.',
        });
      }
    }

    onMounted(async () => {
      await workspaceStore.retrieve();
      if (paidFeaturesEnabled && accountStore.isAuthenticated) {
        cloud.fetchMyPendingRequests().catch(() => {
          /* pending list is non-critical */
        });
        await loadArchived();
      }
      await loadOrganizationNames();
      await nextTick();
    });

    watch(popoverOpen, (open) => {
      if (paidFeaturesEnabled && open && accountStore.isAuthenticated)
        loadArchived();
      if (open && accountStore.isAuthenticated) void loadOrganizationNames();
    });

    // Switching is in place now: the leaving workspace is flushed and the
    // arriving one is initialised in the same window, so there is nothing to
    // warn about.
    async function switchWorkspace(id) {
      if (id === activeId.value) return;
      recordRecent(id);
      searchQuery.value = '';
      popoverOpen.value = false;
      await switchAccount({
        accountId: activeAccountId.value,
        workspaceId: id,
      });
    }

    async function switchToAccount(id) {
      if (id === activeAccountId.value) return;
      recordRecentAccount(id);
      searchQuery.value = '';
      popoverOpen.value = false;
      await switchAccount({ accountId: id });
    }

    async function addAccount() {
      if (!paidFeaturesEnabled) return;
      popoverOpen.value = false;
      router.push({ path: '/settings/account', query: { addAccount: '1' } });
    }

    function openWorkspaceSettings() {
      popoverOpen.value = false;
      router.push('/settings/workspace');
    }

    function promptSignOut() {
      const acct = activeAccount.value;
      if (!acct) return;
      popoverOpen.value = false;
      const dialog = useDialog();
      dialog.confirm({
        title: 'Sign out?',
        body: `${accountLabel(
          acct,
        )} stops syncing. Notes already on this device stay, and you can sign back in later.`,
        okText: 'Sign out',
        cancelText: 'Cancel',
        icon: 'riLogoutBoxRLine',
        onConfirm: () => signOutAccount(acct.id),
      });
    }

    function promptCreate() {
      // Stops a stale render from opening the dialog on a plan that cannot create workspaces.
      if (!canCreateWorkspace.value) return;
      formDialogShow.value = true;
    }

    // Awaited by WorkspaceFormDialog: it keeps the button loading until this
    // settles and shows any thrown error inline, so we deliberately let errors
    // propagate instead of swallowing them into a separate alert.
    async function handleFormConfirm({ name, emoji, color }) {
      if (workspaceCreationBlockedByOrg.value) {
        throw new Error(
          'Creating workspaces is restricted to organisation owners and admins.',
        );
      }
      if (!name.trim()) throw new Error('Workspace name is required.');
      const created = await workspaceStore.create(name.trim(), {
        copySettings: false,
        emoji,
        color,
      });
      // A new workspace is switched to in place and lands on its notes list.
      // Forcing the settings page here stranded mobile users in Settings with
      // no way back to the workspace they had just created (F25).
      if (created) {
        await switchAccount({
          accountId: activeAccountId.value,
          workspaceId: created.id,
        });
      }
    }

    function promptJoin() {
      if (!paidFeaturesEnabled) return;
      emitter.emit('show-dialog', 'prompt', {
        title: translations.workspace.joinWorkspace || 'Join Workspace',
        placeholder:
          translations.workspace.pasteInviteToken ||
          'Paste invite link or token',
        okText: translations.workspace.join || 'Join',
        password: false,
        async onConfirm(token) {
          const inviteToken = normalizeInviteToken(token);
          if (!inviteToken) return;
          try {
            const raw = await cloud.joinWorkspace(inviteToken);
            // A require-approval invite grants nothing yet: show the pending
            // state instead of opening the workspace as if the join succeeded.
            if (raw?.pending) {
              emitter.emit('show-dialog', 'alert', {
                title: 'Awaiting approval',
                description:
                  'Your request was sent. A workspace owner must approve you before you can join.',
              });
              return;
            }
            // The joined workspace shows up in the list without a reload.
            await workspaceStore.retrieve();
          } catch (err) {
            emitter.emit('show-dialog', 'alert', {
              title: 'Join Failed',
              description: err?.message || 'Invalid or expired invite token.',
            });
          }
        },
      });
    }

    return {
      translations,
      triggerEl,
      popoverOpen,
      sheetMode,
      workspaces,
      archived,
      pendingRequests,
      activeId,
      activeName,
      activeEmoji,
      activeColor,
      isAuthenticated,
      isPaid,
      paidFeaturesEnabled,
      accounts,
      filteredAccounts,
      searchQuery,
      showSearch,
      recentWorkspaces,
      recentAccounts,
      filteredWorkspaceGroups,
      activeAccountId,
      activeAccount,
      accountLabel,
      accountInitial,
      accountAvatarUrls,
      accountPlan,
      accountPlanLabel,
      planWithScope,
      workspaceGroups,
      canCreateWorkspace,
      archivedUntil,
      restoreArchived,
      switchWorkspace,
      switchToAccount,
      addAccount,
      openWorkspaceSettings,
      promptSignOut,
      promptCreate,
      promptJoin,
      formDialogShow,
      handleFormConfirm,
    };
  },
};
</script>
