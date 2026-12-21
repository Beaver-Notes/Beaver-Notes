<template>
  <div class="general mb-14 w-full max-w-xl space-y-6">
    <!-- Direction B: the switcher is the page. The identity header names the
         workspace you are in (tile, editable name, one line of facts); the list
         below is every workspace in reach with a tick on the open one; "New
         workspace" is its last row. Delete is advanced, never beside the name. -->
    <identity-header
      :emoji="workspace?.emoji || ''"
      :color="workspace?.color || ''"
      :name="workspaceName"
      :subtitle="scopeLine"
      :can-edit="canCustomizeWorkspace"
      :can-rename="workspaceNameEditable"
      :can-edit-image="canEditWorkspaceImage"
      :image-url="workspaceImageUrl"
      :image-busy="workspaceImageBusy"
      :error="nameError"
      :name-label="tr.renameWorkspace || 'Rename workspace'"
      :tile-label="tr.customize || 'Change icon and colour'"
      @customize="openCustomizeDialog"
      @rename="renameWorkspace"
      @image-change="handleWorkspaceImageChange"
      @image-remove="removeWorkspaceImage"
      @image-error="handleWorkspaceImageError"
    />
    <p
      v-if="workspaceNameManagedHint"
      data-testid="workspace-name-managed"
      class="px-1 text-xs text-neutral-500 dark:text-neutral-400"
    >
      {{ workspaceNameManagedHint }}
    </p>
    <p
      v-if="workspaceImageError"
      data-testid="workspace-image-error"
      class="px-1 text-xs text-red-500"
      role="alert"
    >
      {{ workspaceImageError }}
    </p>

    <div class="overflow-hidden rounded-2xl border border-neutral-200 bg-white shadow-sm dark:border-neutral-800 dark:bg-neutral-900">
      <div class="px-4 pb-2 pt-3">
        <div class="flex items-center justify-between">
          <p class="text-[13px] font-semibold uppercase tracking-[0.03em] text-neutral-500 dark:text-neutral-400">
            {{ tr.yourWorkspaces || 'Your workspaces' }}
          </p>
          <span v-if="workspaceList.length > 1" class="text-xs text-neutral-400">
            {{ workspaceList.length }}
          </span>
        </div>
        <p class="mt-0.5 text-xs leading-relaxed text-neutral-500 dark:text-neutral-400">
          {{ tr.workspacesHint || 'Each workspace has its own notes and members. Switch between them here.' }}
        </p>
      </div>
      <button
        v-for="ws in workspaceList"
        :key="ws.id"
        type="button"
        class="motion-press flex w-full items-center gap-3 border-t border-neutral-100 px-4 py-3 text-left transition-colors hover:bg-neutral-50 dark:border-neutral-800 dark:hover:bg-neutral-800/50"
        :class="{ 'bg-primary/5': ws.id === workspaceStore.activeId }"
        :aria-current="ws.id === workspaceStore.activeId ? 'true' : undefined"
        @click="switchWorkspace(ws.id)"
      >
        <span
          class="grid h-9 w-9 shrink-0 place-items-center rounded-[10px] text-lg leading-none"
          :style="{ background: (ws.color || '#e5e7eb') + '55' }"
          aria-hidden="true"
        >{{ ws.emoji || '📁' }}</span>
        <span class="min-w-0 flex-1">
          <span
            class="block truncate text-[15px]"
            :class="ws.id === workspaceStore.activeId ? 'font-semibold text-neutral-900 dark:text-neutral-100' : 'font-medium text-neutral-700 dark:text-neutral-300'"
            :title="ws.name || tr.untitledWorkspace || 'Untitled workspace'"
          >{{ ws.name || tr.untitledWorkspace || 'Untitled workspace' }}</span>
          <span class="mt-0.5 block text-xs text-neutral-500 dark:text-neutral-400">
            {{ wsLabel(ws) }}
          </span>
        </span>
        <v-remixicon
          v-if="ws.id === workspaceStore.activeId"
          name="riCheckLine"
          size="18"
          class="shrink-0 text-primary"
        />
      </button>
      <button
        v-if="canCreateWorkspace"
        type="button"
        class="motion-press flex w-full items-center gap-3 border-t border-neutral-100 px-4 py-3 text-left transition-colors hover:bg-neutral-50 dark:border-neutral-800 dark:hover:bg-neutral-800/50"
        @click="createShow = true"
      >
        <span class="grid h-9 w-9 shrink-0 place-items-center rounded-[10px] bg-neutral-100 text-lg text-neutral-500 dark:bg-neutral-800 dark:text-neutral-400" aria-hidden="true">＋</span>
        <span class="text-[15px] font-medium text-neutral-500 dark:text-neutral-400">
          {{ tr.newWorkspace || 'New workspace' }}
        </span>
      </button>
    </div>

    <WorkspaceFormDialog
      v-model:show="customizeShow"
      mode="edit"
      :workspace="workspace"
      :submit-handler="saveWorkspaceCustomize"
    />
    <WorkspaceFormDialog
      v-model:show="createShow"
      mode="create"
      :submit-handler="createWorkspace"
    />

    <!-- Destructive, one row, behind a disclosure: never a peer of the name. -->
    <details v-if="canDeleteWorkspace" class="overflow-hidden rounded-2xl border border-neutral-200 bg-white shadow-sm dark:border-neutral-800 dark:bg-neutral-900">
      <summary class="flex cursor-pointer list-none items-center justify-between px-4 py-3 text-[15px] font-semibold text-neutral-800 dark:text-neutral-200">
        {{ tr.advanced || 'Advanced' }}
        <span class="text-xs text-neutral-400" aria-hidden="true">›</span>
      </summary>
      <settings-row
        :label="tr.deleteWorkspace || 'Delete workspace'"
        :description="tr.deleteWorkspaceDescription || 'Deletes this workspace and its notes for every member, on the server and on this device. It cannot be undone.'"
      >
        <ui-button variant="danger" @click="confirmDeleteWorkspace">
          {{ tr.delete || 'Delete' }}
        </ui-button>
      </settings-row>
    </details>

    <template v-if="plansLoaded && flags.dashboard">
      <!-- Pending join requests: first thing an admin sees -->
      <section v-if="joinRequests.length" class="space-y-2" aria-labelledby="pending-requests-heading">
        <div class="flex items-center gap-2 px-1">
          <h3 id="pending-requests-heading" class="text-sm font-semibold text-neutral-600 dark:text-neutral-300">
            {{ tr.pendingRequests || 'Pending requests' }}
          </h3>
          <span class="inline-flex items-center gap-1 text-[11px] font-medium uppercase tracking-wide text-neutral-400 dark:text-neutral-500">
            <v-remixicon name="riBuilding2Line" size="12" aria-hidden="true" />
            {{ tr.workspaceScope || 'Workspace scope' }}
          </span>
        </div>
        <div class="space-y-2 rounded-2xl border border-primary/30 bg-primary/5 p-2">
          <p class="px-2 text-xs font-medium text-primary">
            {{ tr.needsAttention || 'Needs your attention' }}
          </p>
          <div
            v-for="req in joinRequests"
            :key="`${req.type}:${req.id}`"
            class="flex flex-col gap-3 rounded-xl border border-neutral-200/70 bg-white px-3 py-3 dark:border-neutral-800 dark:bg-neutral-950/60 sm:flex-row sm:items-center"
          >
            <div class="flex min-w-0 flex-1 items-center gap-3">
              <ui-user-avatar :name="requestUserLabel(req)" :src="accountAvatarUrls[req.accountId] || ''" :size="32" />
              <div class="min-w-0">
                <p class="text-sm font-medium text-neutral-800 dark:text-neutral-200 truncate">
                  {{ requestUserLabel(req) }}
                </p>
                <p class="mt-0.5 text-xs text-neutral-500 dark:text-neutral-400">
                  {{ requestLabel(req) }}
                </p>
              </div>
            </div>
            <div class="flex flex-col gap-2 sm:flex-row">
              <ui-button
                variant="primary"
                class="motion-press max-md:h-11"
                @click="handleApproveRequest(req)"
              >
                {{ tr.approve || 'Approve' }}
              </ui-button>
              <ui-button
                variant="secondary"
                class="motion-press max-md:h-11"
                @click="handleDenyRequest(req)"
              >
                {{ tr.deny || 'Deny' }}
              </ui-button>
            </div>
          </div>
        </div>
      </section>

      <!-- Workspace members (distinct from organisation membership below) -->
      <settings-group
        :title="tr.workspaceMembers || 'Workspace members'"
        :badge="String(members.length)"
      >
        <div class="p-3 space-y-2">
            <div class="space-y-1.5">
              <p class="text-xs leading-relaxed text-neutral-500 dark:text-neutral-400">
                {{ tr.workspaceMembersHint || 'People who can access this workspace and its notes.' }}
              </p>
            </div>
            <div
              v-if="showAddFromOrganisation"
              class="flex flex-col gap-2 sm:flex-row sm:items-center"
              data-testid="add-from-organisation"
            >
              <ui-select
                v-model="addFromOrgId"
                class="min-w-0 flex-1"
                :aria-label="tr.addFromOrganisation || 'Add from organisation'"
                data-testid="add-from-org-member"
              >
                <option value="">{{ tr.addFromOrganisation || 'Add from organisation' }}</option>
                <option
                  v-for="person in addableOrgMembers"
                  :key="person.accountId"
                  :value="person.accountId"
                >
                  {{ person.username || tr.member || 'Member' }}
                </option>
              </ui-select>
              <ui-select v-model="addFromOrgRole" class="sm:w-32" :aria-label="tr.inviteRole || 'Invite role'">
                <option value="editor">{{ tr.editor || 'Editor' }}</option>
                <option value="viewer">{{ tr.viewer || 'Viewer' }}</option>
                <option value="admin">{{ tr.admin || 'Admin' }}</option>
              </ui-select>
              <ui-button
                variant="primary"
                class="motion-press"
                data-testid="add-from-org-button"
                :disabled="addingMember || !addFromOrgId"
                @click="handleAddFromOrganisation"
              >
                {{ addingMember ? (tr.inviting || 'Inviting…') : (tr.add || 'Add') }}
              </ui-button>
              <p
                v-if="!addableOrgMembers.length"
                class="w-full text-xs text-neutral-500 dark:text-neutral-400"
              >
                {{ tr.everyoneInOrganisation || 'Everyone in the organisation is already in this workspace.' }}
              </p>
            </div>
            <div
              v-else-if="showEmailInvite"
              class="flex flex-col gap-2 sm:flex-row sm:items-center"
            >
              <ui-input
                v-model="inviteInput"
                class="flex-1"
                :placeholder="tr.emailOrUsername || 'Email or username'"
                :aria-label="tr.emailOrUsername || 'Email or username to invite'"
                @keydown.enter="handleAddMember"
              />
              <ui-select v-model="inviteRole" class="sm:w-32" :aria-label="tr.inviteRole || 'Invite role'">
                <option value="editor">{{ tr.editor || 'Editor' }}</option>
                <option value="viewer">{{ tr.viewer || 'Viewer' }}</option>
                <option value="admin">{{ tr.admin || 'Admin' }}</option>
              </ui-select>
              <ui-button
                variant="primary"
                class="motion-press"
                :disabled="addingMember"
                :title="!isEmailVerified ? verifyTooltip : undefined"
                @click="handleAddMember"
              >
                {{ addingMember ? (tr.inviting || 'Inviting…') : (tr.invite || 'Invite') }}
              </ui-button>
            </div>
            <div v-if="showEmailInvite" class="flex flex-wrap items-center gap-x-3 gap-y-1">
              <button
                type="button"
                class="motion-press inline-flex items-center gap-1 rounded text-xs font-medium text-primary dark:text-primary-light hover:underline focus-visible:outline-hidden focus-visible:ring-2 focus-visible:ring-secondary disabled:opacity-50"
                :class="inviteLinkCopied ? 'motion-copy-sweep' : ''"
                :disabled="addingMember || publicLinksDisabled"
                :title="
                  publicLinksDisabled
                    ? publicLinksDisabledHint
                    : !isEmailVerified
                      ? verifyTooltip
                      : (tr.copyInviteLink || 'Copy invite link')
                "
                :aria-label="tr.copyInviteLink || 'Copy invite link'"
                @click="handleCopyInviteLink"
              >
                <v-remixicon
                  :name="inviteLinkCopied ? 'riCheckLine' : 'riFileCopyLine'"
                  size="14"
                  class="inline-block align-[-2px]"
                />
                {{ inviteLinkCopied ? (tr.copied || 'Link copied') : (tr.copyInviteLink || 'Copy invite link') }}
              </button>
              <p v-if="!isEmailVerified" class="text-xs text-amber-600 dark:text-amber-400">
                {{ tr.verifyEmailToInvite || 'Please verify your email to invite members.' }}
              </p>
              <p
                v-if="publicLinksDisabledHint"
                data-testid="workspace-public-links-policy-hint"
                class="w-full text-xs text-amber-700 dark:text-amber-300"
              >
                {{ publicLinksDisabledHint }}
              </p>
              <p
                v-if="inviteApprovalHint"
                data-testid="workspace-invite-approval-policy-hint"
                class="w-full text-xs text-amber-700 dark:text-amber-300"
              >
                {{ inviteApprovalHint }}
              </p>
              <p v-if="inviteSuccess" class="w-full text-xs text-green-600 dark:text-green-400" role="status">
                {{ inviteSuccess }}
              </p>
            </div>
          </div>

          <div
            v-for="m in members"
            :key="m.userId"
            :data-testid="`workspace-member-row-${m.userId}`"
            class="motion-spring-enter flex items-center gap-3 px-4 py-3.5 transition-colors hover:bg-neutral-50 motion-reduce:transition-none dark:hover:bg-neutral-900"
          >
            <ui-user-avatar :name="memberLabel(m)" :src="accountAvatarUrls[m.userId] || ''" :size="32" />
            <div class="min-w-0 flex-1">
              <p
                class="text-sm font-medium text-neutral-800 dark:text-neutral-200 truncate"
              >
                {{ memberLabel(m) }}
              </p>
              <p class="mt-0.5 text-xs text-neutral-500 dark:text-neutral-400 truncate">
                {{ fmt('roleLabel', { role: displayRole(m.role), count: m.deviceCount }) }}
              </p>
            </div>
            <!-- Role selection is a plain inline select; the raw id stays a
                 tooltip / fallback detail. The owner's own row stays a pill. -->
            <ui-select
              v-if="m.userId !== currentUserId && canManageMember(m)"
              class="w-28 shrink-0"
              :model-value="m.role"
              :aria-label="fmt('roleFor', { user: memberLabel(m) })"
              @change="handleChangeRole(m.userId, $event)"
            >
              <option v-if="isWorkspaceOwner" value="owner">{{ tr.owner || 'Owner' }}</option>
              <option value="admin">{{ tr.admin || 'Admin' }}</option>
              <option value="editor">{{ tr.editor || 'Editor' }}</option>
              <option value="viewer">{{ tr.viewer || 'Viewer' }}</option>
            </ui-select>
            <span
              v-else
              class="shrink-0 rounded-full bg-neutral-100 px-2.5 py-1 text-xs font-medium text-neutral-600 dark:bg-neutral-800 dark:text-neutral-300"
            >{{ displayRole(m.role) }}</span>
            <ui-button
              v-if="canManageMember(m)"
              icon
              variant="danger"
              class="motion-press"
              :aria-label="fmt('removeUser', { user: memberLabel(m) })"
              @click="handleRemoveMember(m)"
            >
              <v-remixicon name="riDeleteBin6Line" />
            </ui-button>
          </div>
          <div
            v-for="invite in workspaceInvites"
            :key="invite.id || invite.accountId || invite.username"
            class="flex flex-wrap items-center gap-3 border-t border-neutral-100 px-4 py-3.5 dark:border-neutral-800"
            data-testid="workspace-invite-row"
          >
            <ui-user-avatar :name="inviteLabel(invite)" :size="32" />
            <div class="min-w-0 flex-1">
              <p class="truncate text-sm font-medium text-neutral-800 dark:text-neutral-200">
                {{ inviteLabel(invite) }}
              </p>
              <p class="mt-0.5 text-xs text-neutral-500 dark:text-neutral-400">
                {{ displayRole(invite.role || 'editor') }}, {{ inviteExpiryLabel(invite.expiresAt) }}, {{ inviteStatusLabel(invite.status) }}
              </p>
            </div>
            <div v-if="inviteActionable(invite)" class="flex shrink-0 items-center gap-1.5">
              <ui-button
                variant="secondary"
                class="motion-press max-md:min-h-11"
                data-testid="workspace-invite-resend"
                :disabled="inviteBusyId === invite.id"
                @click="handleResendInvite(invite)"
              >
                {{ tr.resend || 'Resend' }}
              </ui-button>
              <ui-button
                variant="secondary"
                class="motion-press max-md:min-h-11"
                data-testid="workspace-invite-revoke"
                :disabled="inviteBusyId === invite.id"
                @click="handleRevokeInvite(invite)"
              >
                {{ tr.revoke || 'Revoke' }}
              </ui-button>
            </div>
          </div>
          <p
            v-if="!members.length && !workspaceInvites.length"
            class="px-4 py-6 text-sm text-neutral-500 dark:text-neutral-400"
          >
            {{ tr.noMembers || 'No members yet.' }}
          </p>
          <p v-if="error" class="px-4 py-3">
            <span class="text-sm text-red-500" role="alert">{{ error }}</span>
          </p>
      </settings-group>

      <!-- Devices & Sessions -->
      <settings-group :title="tr.devicesAndSessions || 'Devices & Sessions'">
        <div class="flex items-center justify-between gap-3 px-4 py-3.5">
          <p class="min-w-0 flex-1 text-xs text-neutral-500 dark:text-neutral-400">
            {{ devicesSummary }}
          </p>
          <ui-button variant="secondary" @click="toggleDevices">
            {{ showDevices ? (tr.hide || 'Hide') : (tr.review || 'Review') }}
          </ui-button>
        </div>
        <template v-if="showDevices">
          <div class="flex items-center justify-end px-4 pt-3">
            <ui-button variant="secondary" @click="handleLoadDevices">{{ tr.refresh || 'Refresh' }}</ui-button>
          </div>
          <div
            v-for="s in sessions"
            :key="s.idHash"
            class="motion-spring-enter flex items-center gap-3 px-4 py-3.5 transition-colors hover:bg-neutral-50 motion-reduce:transition-none dark:hover:bg-neutral-900"
          >
            <div class="min-w-0 flex-1">
              <p class="text-sm font-medium text-neutral-800 dark:text-neutral-200 truncate">
                {{ sessionLabel(s) }}
                <span
                  v-if="s.deviceId && s.deviceId === thisDeviceId"
                  class="ml-1 rounded-full bg-primary/10 px-1.5 py-0.5 text-[11px] font-normal text-primary"
                >{{ tr.thisDevice || 'This device' }}</span>
              </p>
              <p class="mt-0.5 text-xs text-neutral-500 dark:text-neutral-400">
                {{ platformLabel(s) }}, {{ seenLabel(s.lastSeenAt) }}
              </p>
            </div>
            <ui-button
              icon
              variant="danger"
              class="motion-press"
              :aria-label="fmt('revokeSession', { id: sessionLabel(s) })"
              @click="handleRevoke(s)"
            >
              <v-remixicon name="riShieldKeyholeLine" />
            </ui-button>
          </div>
          <div
            v-for="d in devices"
            :key="d.deviceId"
            class="motion-spring-enter flex items-center gap-3 px-4 py-3.5 transition-colors hover:bg-neutral-50 motion-reduce:transition-none dark:hover:bg-neutral-900"
          >
            <div class="min-w-0 flex-1">
              <p class="text-sm font-medium text-neutral-800 dark:text-neutral-200 truncate">
                {{ deviceName(d) }}
                <span
                  v-if="d.deviceId === thisDeviceId"
                  class="ml-1 rounded-full bg-primary/10 px-1.5 py-0.5 text-[11px] font-normal text-primary"
                >{{ tr.thisDevice || 'This device' }}</span>
              </p>
              <p class="mt-0.5 text-xs text-neutral-500 dark:text-neutral-400">
                {{ platformLabel(d) }}, {{ seenLabel(d.lastSeen) }}
              </p>
            </div>
          </div>
          <p v-if="devices.length === 0 && sessions.length === 0" class="px-4 py-3">
            <span class="text-xs text-neutral-500 dark:text-neutral-400">{{ tr.noDevices || 'No devices or active sessions.' }}</span>
          </p>
        </template>
      </settings-group>

    </template>

    <settings-group v-if="workspace && !workspace.local" :title="tr.rules || 'Rules'">
      <rules-group
        mode="workspace"
        :workspace-id="workspace.id"
        :org-id="workspaceOrg?.id || workspace.orgId || ''"
        :org-name="workspaceOrgName"
        :can-edit="canEditWorkspacePolicy"
      />
    </settings-group>

    <activity-group
      v-if="isWorkspaceAdmin"
      :title="tr.workspaceActivity || 'Activity'"
      scope="workspace"
      :logs="admin.auditLogs.value || []"
      :can-export="isWorkspaceAdmin"
      :loading="auditLoading"
      :loaded="auditLoaded"
      :error="auditError"
      hint="What happened in this workspace recently. Sync events and note content are never logged."
      idle-text="Load workspace activity to browse recent changes."
      empty-text="No activity has been recorded for this workspace yet."
      loading-text="Loading workspace activity…"
      load-failed-text="Could not load workspace activity."
      @load="handleLoadAudit"
    />
    <!-- Dev-only data switch (break-ui). `isDevData` is `import.meta.env.DEV`,
         so this control never renders in a production build. -->
    <div
      v-if="isDevData"
      class="fixed bottom-4 left-1/2 z-[60] flex -translate-x-1/2 gap-1 rounded-full border border-neutral-300 bg-neutral-100 p-1 shadow-sm [font-family:system-ui] text-xs dark:border-neutral-700 dark:bg-neutral-800"
      role="group"
      aria-label="Demo data"
    >
      <button
        v-for="m in devModes"
        :key="m"
        type="button"
        class="rounded-full px-2.5 py-1"
        :class="devDataMode === m
          ? 'bg-white text-neutral-900 shadow dark:bg-neutral-950 dark:text-neutral-100'
          : 'text-neutral-600 dark:text-neutral-300'"
        @click="setDevData(m)"
      >{{ m }}</button>
    </div>
  </div>
</template>

<script>
import { ref, computed, onMounted, watch } from 'vue';
import { useAccountAvatarUrls } from '@/composable/useAccountAvatarUrls';
import { useRouter } from 'vue-router';
import { useAccountStore } from '@/store/account';
import { useWorkspaceStore, saveLocalWorkspaceDecoration } from '@/store/workspace';
import { renameLocalWorkspace } from '@/lib/native/workspaces';
import { useCloudWorkspaces } from '@/composable/useCloudWorkspaces';
import WorkspaceFormDialog from '@/components/app/WorkspaceFormDialog.vue';
import { useTeamAdmin } from '@/composable/useTeamAdmin';
import { getPlans } from '@/lib/api/plans';
import {
  getOrganizationMembers,
  grantOrganizationWorkspaceAccess,
} from '@/lib/api/organizations';
import {
  getWorkspaceImageObjectUrl,
  uploadWorkspaceImage,
  deleteWorkspaceImage,
} from '@/lib/api/images';
import { prepareImage } from '@/utils/images/prepareImage';
import { useTranslations } from '@/composable/useTranslations';
import { useDialog } from '@/lib/dialog';
import { useClipboard } from '@/composable/clipboard';
import { roleLabel } from '@/utils/roleLabel';
import SettingsGroup from '@/components/settings/SettingsGroup.vue';
import SettingsRow from '@/components/settings/SettingsRow.vue';
import { useSyncControl } from '@/composable/useSyncControl';
import RulesGroup from '@/components/settings/RulesGroup.vue';
import ActivityGroup from '@/components/settings/ActivityGroup.vue';
import { policyState } from '@/store/policy';
import {
  getEffectivePolicyValue,
  managedPolicyHint,
  policyRestrictionHint,
} from '@/lib/policy-cache';
import IdentityHeader from '@/components/settings/IdentityHeader.vue';
import { deviceDisplayName, devicePlatform } from '@/utils/device/device-label';
import { getSyncDeviceId } from '@/utils/sync/sync-repository';
import { triggerInteractionHaptic } from '@/lib/native/haptics';
import { PAID_FEATURES_ENABLED } from '@/utils/paid-features';
import {
  canCreateWorkspaceInOrg,
  isOrgPeopleAdmin,
  orgDisplayName,
  workspaceOrganisation,
} from '@/utils/organisation';

export default {
  components: { SettingsGroup, WorkspaceFormDialog, IdentityHeader, RulesGroup, ActivityGroup },
  setup() {
    const accountStore = useAccountStore();
    const workspaceStore = useWorkspaceStore();
    const router = useRouter();
    const { translations } = useTranslations();
    const dialog = useDialog();
    const tr = computed(() => translations.value?.teamAdmin || {});
    function fmt(key, params) {
      const raw = tr.value[key] ?? key;
      if (!params) return raw;
      return Object.entries(params).reduce((s, [k, v]) => s.replace(`{${k}}`, String(v)), raw);
    }
    // Same as fmt, but with an English fallback that still carries the name.
    function copy(key, fallback, params) {
      const raw = tr.value[key] || fallback;
      if (!params) return raw;
      return Object.entries(params).reduce((s, [k, v]) => s.replace(`{${k}}`, String(v)), raw);
    }
    // Never show an admin a bare account UUID, and never a member's email: the
    // server no longer sends it. Prefer the username, keep the raw id only as a
    // tooltip / fallback detail.
    function memberLabel(m) {
      if (m?.userId && m.userId === currentUserId.value) return tr.value.you || 'You';
      return m?.username || tr.value.unknownMember || 'Member';
    }
    function requestUserLabel(req) {
      return req?.username || tr.value.unknownMember || 'Member';
    }
    function displayRole(role) {
      return roleLabel(role, translations.value);
    }
    function isWorkspaceAdminRole(role) {
      return role === 'owner' || role === 'admin';
    }
    function sessionLabel(s) {
      return s ? deviceDisplayName(s) || tr.value.unknownDevice || 'Unknown device' : 'Unknown device';
    }
    // Presence is only claimed where the server actually bumps a timestamp on
    // activity (auth sessions); device rows show relative last-seen instead of
    // pretending an Online/Offline verdict, and raw ids stay in tooltips.
    function deviceName(d) {
      return d ? deviceDisplayName(d) || tr.value.unknownDevice || 'Unknown device' : 'Unknown device';
    }
    function platformLabel(row) {
      const platform = devicePlatform(row);
      return platform ? platform[0].toUpperCase() + platform.slice(1) : '';
    }
    // Relative "last seen" — minutes/hours/days, then the raw timestamp.
    function seenLabel(lastSeen) {
      const t = lastSeen ? new Date(lastSeen).getTime() : NaN;
      if (!Number.isFinite(t)) return tr.value.never || 'never';
      const diff = Date.now() - t;
      if (diff < 60 * 1000) return tr.value.seenJustNow || 'just now';
      if (diff < 60 * 60 * 1000) {
        const n = Math.floor(diff / (60 * 1000));
        return (tr.value.seenMinutes || '{n} min ago').replace('{n}', n);
      }
      if (diff < 24 * 60 * 60 * 1000) {
        const n = Math.floor(diff / (60 * 60 * 1000));
        return (tr.value.seenHours || '{n} h ago').replace('{n}', n);
      }
      if (diff < 7 * 24 * 60 * 60 * 1000) {
        const n = Math.floor(diff / (24 * 60 * 60 * 1000));
        return (tr.value.seenDays || '{n} d ago').replace('{n}', n);
      }
      return new Date(t).toLocaleDateString();
    }
    // The id this very install reports to the sync server, for the
    // "This device" badge (async — resolved in onMounted).
    const thisDeviceId = ref(null);

    const workspaceId = computed(
      () => workspaceStore.activeId || accountStore.activeWorkspaceId || null
    );
    const currentUserId = computed(
      () => accountStore.activeAccount?.id || accountStore.profile?.id || null
    );
    const isEmailVerified = computed(() => {
      const v = accountStore.profile?.emailVerified;
      return v === true || v === null || v === undefined;
    });
    const verifyTooltip = computed(() => tr.value.verifyTooltip || 'Please verify your email to invite members.');

    const plan = ref('free');
    const flags = ref({ dashboard: false, audit: false });
    const plansLoaded = ref(false);

    const admin = useTeamAdmin(() => workspaceId.value);
    const { urls: accountAvatarUrls } = useAccountAvatarUrls(
      () => [
        ...(admin.members.value || []).map((member) => member?.userId),
        ...(admin.joinRequests.value || []).map((request) => request?.accountId),
      ],
      { baseUrl: () => accountStore.serverUrl },
    );
    const auditLoading = ref(false);
    const auditLoaded = ref(false);
    const auditError = ref('');

    // Dev-only data switch (break-ui). The segmented control, every fixture
    // value and its wiring live inside this `import.meta.env.DEV` block: Vite
    // replaces the flag with `false` and strips all of it from production
    // builds, leaving only the inert stubs below. Fixture values enter through
    // the same refs the API loaders write (admin.*, plan, flags, sso), so the
    // template never knows the difference.
    const isDevData = import.meta.env.DEV;
    const devModes = ['Demo', 'Worst case', 'Empty', 'One', '1,000 rows'];
    const devDataMode = ref(null); // active fixture label; null = live API data
    let applyDevFixture = () => {};
    let setDevData = () => {};
    if (import.meta.env.DEV) {
      const DEV_PARAM = {
        Demo: 'demo',
        'Worst case': 'worst',
        Empty: 'empty',
        One: 'one',
        '1,000 rows': 'huge',
      };
      const DEV_LABEL = Object.fromEntries(
        Object.entries(DEV_PARAM).map(([label, param]) => [param, label]),
      );

      function devReadLabel() {
        const query = window.location.hash.split('?')[1] || '';
        return DEV_LABEL[new URLSearchParams(query).get('data')] || null;
      }

      function devWriteLabel(label) {
        const base = window.location.hash.split('?')[0];
        // replaceState, not `location.hash =`: this is a hash-mode router, so
        // assigning the hash navigates. App.vue keys the route component on
        // `fullPath` (useAppShell.js:513), so a new query string destroys and
        // remounts the whole settings page — the fixture click looked slow.
        window.history.replaceState(
          null,
          '',
          label ? `${base}?data=${DEV_PARAM[label]}` : base,
        );
      }

      const devUuid = (n) => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
      const devAnonId = '9f8e7d6c-5b4a-4c3d-8e2f-1a0b9c8d7e6f';
      // Longest a device/session label can be: the server slices the
      // x-device-label request header to 128 chars, and the header is
      // free-form client data (Beaver-Sync src/middleware/auth.js:52).
      const devLongLabel =
        'Samsung Galaxy S25 Ultra SM-S938B — Diensthandy Aleksandra Wiśniewska-Kowalczyk, München HQ';
      const devNow = Date.now();
      const devIso = (msAgo) => new Date(devNow - msAgo).toISOString();

      // Plan figures come straight from Beaver-Sync src/lib/plans.js: team is
      // 100GB + 25GB×seats (125GB at the default seat), enterprise quota is
      // literally Number.MAX_SAFE_INTEGER and historyDays is null ("—").
      const devPlanKind = {
        plan: 'team',
        flags: { dashboard: true, audit: true },
        quotaBytes: 125 * 1024 ** 3,
        historyDays: 365,
      };
      const devPlanWorst = {
        plan: 'enterprise',
        flags: { dashboard: true, audit: true },
        quotaBytes: Number.MAX_SAFE_INTEGER,
        historyDays: null,
      };

      const devMember = (n, username, role, deviceCount, extra = {}) => ({
        userId: devUuid(n),
        username,
        role,
        deviceCount,
        lastSeen: null,
        createdAt: devIso(8e8),
        ...extra,
      });

      const devDemoRows = (ownerId) => ({
        members: [
          { userId: ownerId, username: 'jamie', role: 'owner', deviceCount: 1, lastSeen: null, createdAt: devIso(9e8) },
          devMember(3, 'alice', 'admin', 2, { lastSeen: devIso(6e5) }),
          devMember(4, 'bob-the-builder', 'editor', 5, { lastSeen: devIso(36e5) }),
        ],
        requests: [
          { type: 'workspace', id: 'req-1', workspaceId: 'ws-1', accountId: devUuid(1), username: 'ines', role: 'viewer', createdAt: devIso(36e5) },
          { type: 'note', id: 'req-2', noteId: 'note-1', accountId: devUuid(2), username: 'carl', role: 'editor', createdAt: devIso(72e5) },
        ],
        devices: [
          { userId: devUuid(3), deviceId: 'dev-a', label: 'Safari on macOS', lastSeen: devIso(6e5), createdAt: devIso(8e8) },
          { userId: devUuid(4), deviceId: 'dev-b', label: 'Chrome on Windows', lastSeen: devIso(36e5), createdAt: devIso(7e8) },
        ],
        sessions: [
          { userId: devUuid(3), idHash: 'hash-a', deviceLabel: 'Safari on macOS', deviceId: 'dev-a', ipSubnet: '192.168.1.0/24', lastSeenAt: devIso(6e5), revoked: false, createdAt: devIso(8e8) },
          { userId: devUuid(4), idHash: 'hash-b', deviceLabel: 'Chrome on Windows', deviceId: 'dev-b', ipSubnet: '10.0.0.0/8', lastSeenAt: devIso(36e5), revoked: false, createdAt: devIso(7e8) },
        ],
        logs: [
          { id: 'log-1', createdAt: devIso(9e5), action: 'member_added' },
          { id: 'log-2', createdAt: devIso(18e5), action: 'login' },
          { id: 'log-3', createdAt: devIso(27e5), action: 'note_edited' },
        ],
        configs: [
          { id: 'sso-1', protocol: 'saml', slug: 'acme', allowedEmailDomains: 'example.com' },
        ],
      });

      // One worst-case dataset, failures spread across rows: long hyphenated
      // username (schema max 32, /^[a-zA-Z0-9_-]{3,32}$/ — account.js:20),
      // null username falling back to a bare UUID, the 3-char minimum name,
      // every deviceCount from 0 up, and label/session worst cases below.
      const devWorstRows = (ownerId) => ({
        members: [
          { userId: ownerId, username: 'a-wisniewska-kowalczyk', role: 'owner', deviceCount: 1, lastSeen: null, createdAt: devIso(9e8) },
          devMember(2, null, 'admin', 47, { userId: devAnonId }),
          devMember(3, 'jay', 'viewer', 0),
          devMember(4, 'bartholomew-fitzgerald', 'editor', 12),
          devMember(5, 'sean-obrien-osulleabhain', 'editor', 3),
          devMember(6, 'wang-xiuying', 'viewer', 1),
          devMember(7, 'dana', 'admin', 2),
          devMember(8, 'northwind-onboarding-lead', 'editor', 9),
        ],
        requests: [
          { type: 'workspace', id: 'req-1', workspaceId: 'ws-1', accountId: devUuid(1), username: 'a-wisniewska-kowalczyk', role: 'admin', createdAt: devIso(36e5) },
          { type: 'note', id: 'req-2', noteId: 'note-1', accountId: devAnonId, username: null, role: 'editor', createdAt: devIso(72e5) },
          { type: 'workspace', id: 'req-3', workspaceId: 'ws-1', accountId: devUuid(9), username: 'jay', role: 'viewer', createdAt: devIso(108e5) },
        ],
        devices: [
          { userId: devUuid(4), deviceId: 'dev-c', label: 'Dell U2723QE — Docking-Station Berlin HQ, Etage 3, Platz 17', lastSeen: devIso(1728e5), createdAt: devIso(8e8) },
          { userId: devUuid(2), deviceId: 'dev-d', label: devLongLabel, lastSeen: null, createdAt: devIso(7e8) },
        ],
        sessions: [
          { userId: devUuid(2), idHash: 'hash-x', deviceLabel: devLongLabel, deviceId: 'dev-d', ipSubnet: '2001:db8:85a3:0:0:8a2e:370:7334', lastSeenAt: devIso(45e3), revoked: false, createdAt: devIso(8e8) },
          { userId: devUuid(3), idHash: 'hash-y', deviceLabel: 'J', deviceId: null, ipSubnet: null, lastSeenAt: null, revoked: false, createdAt: devIso(7e8) },
          { userId: devUuid(5), idHash: 'hash-z', deviceLabel: 'Safari on macOS', deviceId: 'dev-e', ipSubnet: '192.168.1.0/24', lastSeenAt: devIso(7776e5), revoked: false, createdAt: devIso(6e8) },
        ],
        logs: [
          { id: 'log-1', createdAt: devIso(6e4), action: 'account_vault_key_params_published' },
          { id: 'log-2', createdAt: devIso(12e4), action: 'workspace_key_provisioned' },
          { id: 'log-3', createdAt: devIso(18e4), action: 'yjs_push_batch' },
          { id: 'log-4', createdAt: devIso(24e4), action: 'verification_email_requested' },
          { id: 'log-5', createdAt: devIso(3e5), action: 'member_removed' },
          { id: 'log-6', createdAt: devIso(36e4), action: 'password_reset_complete' },
          { id: 'log-7', createdAt: devIso(42e4), action: 'note_preclaim_purged' },
          { id: 'log-8', createdAt: devIso(48e4), action: 'kem_keypair_updated' },
        ],
        // slug: /^[a-z0-9-]+$/ with no max length (sso-admin.js:131);
        // allowedEmailDomains is an unbounded comma-separated string.
        configs: [
          {
            id: 'sso-1',
            protocol: 'saml',
            slug: 'northwind-industries-holdings-sso',
            idpEntityId: 'https://idp.northwind-industries-holdings.example.com/metadata/enterprise/saml/v2',
            allowedEmailDomains:
              'northwind-industries-holdings.example.com, sub.department.region.example.co.uk, internal.northwind-industries-holdings.example.com',
          },
        ],
      });

      // 1,284 members: no seat cap is armed until billing provisions seats
      // (Beaver-Sync organizations.js:495-501) and the admin members endpoint
      // is unpaginated (admin.js:65), so this is a reachable upper bound.
      const devHugeMembers = (ownerId) => {
        const roles = ['admin', 'editor', 'viewer'];
        const rows = [{
          userId: ownerId,
          username: 'a-wisniewska-kowalczyk',
          role: 'owner',
          deviceCount: 1,
          lastSeen: null,
          createdAt: devIso(9e8),
        }];
        for (let i = 1; i < 1284; i += 1) {
          rows.push(devMember(
            i + 10,
            i % 100 === 7 ? `a-wisniewska-kowalczyk-${i}` : `member-${String(i).padStart(4, '0')}`,
            roles[i % 3],
            i % 7,
            { lastSeen: i % 5 === 0 ? null : devIso(i * 6e4) },
          ));
        }
        return rows;
      };

      function devFixture(label, ownerId, thisDeviceId) {
        const isWorst = label === 'Worst case' || label === '1,000 rows';
        const plan = isWorst ? devPlanWorst : devPlanKind;
        const demo = devDemoRows(ownerId);
        const worst = devWorstRows(ownerId);
        let rows;
        if (label === 'Empty') {
          rows = { members: [], requests: [], devices: [], sessions: [], logs: [], configs: [] };
        } else if (label === 'One') {
          rows = Object.fromEntries(
            Object.entries(demo).map(([key, list]) => [key, list.slice(0, 1)]),
          );
        } else if (label === '1,000 rows') {
          rows = { ...worst, members: devHugeMembers(ownerId) };
        } else if (label === 'Worst case') {
          rows = worst;
        } else {
          rows = demo;
        }
        const sessions = rows.sessions.map((s, i) =>
          (i === 0 && thisDeviceId ? { ...s, deviceId: thisDeviceId } : s),
        );
        return { ...plan, ...rows, sessions };
      }

      applyDevFixture = () => {
        const label = devDataMode.value;
        if (!label) return;
        const fx = devFixture(label, currentUserId.value || devUuid(1), thisDeviceId.value);
        admin.members.value = fx.members;
        admin.devices.value = fx.devices;
        admin.sessions.value = fx.sessions;
        admin.auditLogs.value = fx.logs;
        admin.joinRequests.value = fx.requests;
        plan.value = fx.plan;
        flags.value = fx.flags;
        plansLoaded.value = true;
        admin.error.value = '';
      };

      setDevData = (label) => {
        devDataMode.value = label;
        devWriteLabel(label);
        applyDevFixture();
      };

      devDataMode.value = devReadLabel();
    }

    const inviteInput = ref('');
    const inviteRole = ref('editor');
    const addingMember = ref(false);
    const inviteSuccess = ref('');
    const inviteLinkCopied = ref(false);
    const { copyToClipboard } = useClipboard();

    const orgMembers = ref([]);
    const addFromOrgId = ref('');
    const addFromOrgRole = ref('editor');
    const addableOrgMembers = computed(() => {
      const memberIds = new Set(
        (admin.members.value || []).map((member) => member.userId),
      );
      return (orgMembers.value || []).filter(
        (person) => person?.accountId && !memberIds.has(person.accountId),
      );
    });
    async function loadOrgMembers() {
      const orgId = workspaceOrg.value?.id || workspace.value?.orgId || null;
      if (!orgId || !isOrgWorkspace.value) {
        orgMembers.value = [];
        return;
      }
      try {
        orgMembers.value =
          (await getOrganizationMembers(orgId, {
            baseUrl: accountStore.serverUrl,
          })) || [];
      } catch {
        orgMembers.value = [];
      }
    }
    async function refreshCloudAfterAccessChange() {
      try {
        const { useCloudWorkspaces } = await import('@/composable/useCloudWorkspaces');
        const cloud = useCloudWorkspaces();
        await cloud.fetchWorkspaces?.();
        await cloud.autoProvisionPendingKeys?.();
      } catch (err) {
        console.warn('[team-admin] cloud refresh after access change failed:', err?.message || err);
      }
    }
    async function handleAddFromOrganisation() {
      inviteSuccess.value = '';
      const person = addableOrgMembers.value.find(
        (entry) => entry.accountId === addFromOrgId.value,
      );
      if (!person) {
        admin.error.value = tr.value.selectOrganisationMember || 'Select an organisation member.';
        return;
      }
      const orgId = workspaceOrg.value?.id || workspace.value?.orgId || null;
      const directGrant = canManageOrgAccess.value && !!orgId && !!workspaceId.value;
      if (!directGrant && !person.username) {
        admin.error.value =
          tr.value.memberMissingUsername ||
          'This member has no username yet. Invite them from their account.';
        return;
      }
      addingMember.value = true;
      try {
        if (directGrant) {
          await grantOrganizationWorkspaceAccess(
            orgId,
            workspaceId.value,
            person.accountId,
            addFromOrgRole.value,
            { baseUrl: accountStore.serverUrl },
          );
          inviteSuccess.value = copy(
            'accessGranted',
            'Access granted to {name}.',
            { name: person.username || tr.value.member || 'Member' },
          );
          await refreshCloudAfterAccessChange();
          await admin.loadMembers();
          await loadOrgMembers();
        } else {
          await admin.addMemberByEmail(person.username, addFromOrgRole.value, {
            requireApproval: inviteApprovalRequired.value,
          });
          inviteSuccess.value = copy(
            'invitationSent',
            'Invitation sent to {email}.',
            { email: person.username },
          );
          await admin.loadMembers();
          if (admin.loadInvites) await admin.loadInvites();
        }
        addFromOrgId.value = '';
      } catch (err) {
        admin.error.value = err?.message || 'Failed to add member.';
      } finally {
        addingMember.value = false;
      }
    }

    // Workspace identity is local data: shown on every plan, from the store
    // the switcher already keeps in sync. A restored session may not have its
    // list yet; resolve the active id against the rows we do have.
    const workspace = computed(() => {
      const active = workspaceStore.activeWorkspace;
      if (active) return active;
      const rows = workspaceStore.workspaces || [];
      return rows.find((ws) => ws.id === workspaceStore.activeId) || rows[0] || null;
    });
    const workspaceName = computed(
      () => workspace.value?.name || tr.value.untitledWorkspace || 'Untitled workspace',
    );

    const workspaceOrg = computed(() =>
      workspaceOrganisation(
        accountStore.activeAccount?.organizations || [],
        workspace.value,
        accountStore.activeAccount?.workspaces || [],
      ),
    );
    const isOrgWorkspace = computed(
      () => !workspace.value?.local && (!!workspace.value?.orgId || !!workspaceOrg.value),
    );
    const workspaceOrgName = computed(() =>
      orgDisplayName(workspaceOrg.value || { id: workspace.value?.orgId }, 'organisation'),
    );
    const canManageOrgAccess = computed(
      () => isOrgWorkspace.value && isOrgPeopleAdmin(workspaceOrg.value),
    );
    const workspaceRole = computed(() =>
      workspace.value?.local
        ? 'owner'
        : String(workspace.value?.role || '').toLowerCase(),
    );
    const isWorkspaceAdmin = computed(
      () => isWorkspaceAdminRole(workspaceRole.value),
    );
    const isWorkspaceOwner = computed(() => workspaceRole.value === 'owner');
    function canManageMember(member) {
      if (!isWorkspaceAdmin.value) return false;
      return isWorkspaceOwner.value || member?.role !== 'owner';
    }
    const membersCanInvite = computed(
      () =>
        getEffectivePolicyValue(
          policyState.effective,
          'collaboration.membersCanInvite',
        ) === true,
    );
    const canInviteMembers = computed(
      () =>
        isWorkspaceAdmin.value ||
        (workspaceRole.value === 'editor' && membersCanInvite.value),
    );
    const showAddFromOrganisation = computed(
      () => isOrgWorkspace.value && isWorkspaceAdmin.value,
    );
    const showEmailInvite = computed(
      () => !showAddFromOrganisation.value && canInviteMembers.value,
    );
    const workspaceRoleLabel = computed(() => {
      const ws = workspace.value;
      if (!ws) return '—';
      if (ws.local) return tr.value.localWorkspace || 'On this device';
      return ws.role ? displayRole(ws.role) : '—';
    });
    // Same rule as the switcher: the device holder owns a local workspace.
    const canCustomizeWorkspace = computed(() => {
      const ws = workspace.value;
      if (!ws) return false;
      return ws.local || ws.role === 'owner' || ws.role === 'admin';
    });
    const workspaceNameManagedHint = computed(() =>
      managedPolicyHint(policyState.effective, 'branding.workspaceName'),
    );
    const workspaceNameEditable = computed(
      () => canCustomizeWorkspace.value && !workspaceNameManagedHint.value,
    );
    const inviteApprovalRequired = computed(
      () =>
        getEffectivePolicyValue(
          policyState.effective,
          'collaboration.requireInviteApproval',
        ) === true,
    );
    const inviteApprovalHint = computed(() =>
      inviteApprovalRequired.value
        ? policyRestrictionHint(
            policyState.effective,
            'collaboration.requireInviteApproval',
            'Invites require approval.',
          )
        : '',
    );
    const publicLinksDisabled = computed(
      () =>
        getEffectivePolicyValue(
          policyState.effective,
          'collaboration.allowPublicLinks',
        ) === false,
    );
    const publicLinksDisabledHint = computed(() =>
      publicLinksDisabled.value
        ? policyRestrictionHint(
            policyState.effective,
            'collaboration.allowPublicLinks',
            'Public links are disabled.',
          )
        : '',
    );
    const canEditWorkspacePolicy = computed(() => {
      const ws = workspace.value;
      if (!ws || ws.local) return false;
      if (ws.role !== 'owner' && ws.role !== 'admin') return false;
      const currentPlan = String(plan.value || '').toLowerCase();
      return currentPlan === 'team' || currentPlan === 'enterprise';
    });
    // Renaming, decorating and deleting a workspace live here rather than in the
    // switcher: a switcher row is a destination, and mixing "open this" with
    // "destroy this" made one mis-click cost a workspace.
    const customizeShow = ref(false);
    const nameError = ref('');
    const workspaceImageUrl = ref('');
    const workspaceImageBusy = ref(false);
    const workspaceImageError = ref('');
    const canEditWorkspaceImage = computed(
      () => canCustomizeWorkspace.value && !workspace.value?.local && !!workspace.value?.id,
    );
    async function loadWorkspaceImage({ force = false } = {}) {
      const ws = workspace.value;
      if (!ws?.id || ws.local) {
        workspaceImageUrl.value = '';
        return;
      }
      try {
        const url = await getWorkspaceImageObjectUrl(ws.id, {
          baseUrl: accountStore.serverUrl,
          accountId: currentUserId.value,
          force,
        });
        workspaceImageUrl.value = url || '';
      } catch {
        workspaceImageUrl.value = '';
      }
    }
    async function applyWorkspaceImageFile(file) {
      const ws = workspace.value;
      if (!ws?.id || ws.local || !file) return;
      workspaceImageBusy.value = true;
      workspaceImageError.value = '';
      try {
        const { blob } = await prepareImage(file);
        await uploadWorkspaceImage(ws.id, blob, { baseUrl: accountStore.serverUrl });
        await loadWorkspaceImage({ force: true });
      } catch (err) {
        workspaceImageError.value = err?.message || 'Could not update the workspace image.';
      } finally {
        workspaceImageBusy.value = false;
      }
    }
    function handleWorkspaceImageChange(file) {
      void applyWorkspaceImageFile(file);
    }
    function handleWorkspaceImageError() {
      workspaceImageUrl.value = '';
    }
    async function removeWorkspaceImage() {
      const ws = workspace.value;
      if (!ws?.id || ws.local || workspaceImageBusy.value) return;
      workspaceImageBusy.value = true;
      workspaceImageError.value = '';
      try {
        await deleteWorkspaceImage(ws.id, { baseUrl: accountStore.serverUrl });
        await loadWorkspaceImage({ force: true });
      } catch (err) {
        workspaceImageError.value = err?.message || 'Could not remove the workspace image.';
      } finally {
        workspaceImageBusy.value = false;
      }
    }
    function openCustomizeDialog() {
      customizeShow.value = true;
    }
    // One line under the open row of the switcher: what that workspace is and
    // where its notes live.
    function wsLabel(ws) {
      if (!ws) return '';
      if (ws.local) return tr.value.onThisDevice || 'On this device';
      if (ws.orgId) return tr.value.teamWorkspace || 'Team workspace';
      return tr.value.personalWorkspace || 'Personal workspace';
    }
    // One sentence for the header: which workspace, whether it is synced, and
    // who else is in it. Unknown facts are omitted, never shown as dashes.
    const { lastSyncLabel } = useSyncControl();
    const scopeLine = computed(() => {
      const ws = workspace.value;
      if (!ws) return '';
      const parts = [wsLabel(ws), lastSyncLabel.value];
      const count = admin.members.value?.length ?? 0;
      if (count === 1) parts.push(tr.value.justYou || 'Just you');
      else if (count > 1) {
        parts.push(
          (tr.value.workspaceMemberCount || '{n} workspace members').replace('{n}', String(count)),
        );
      }
      return parts.filter(Boolean).join(', ');
    });
    // The inline heading edit calls this: a rename keeps the icon and colour.
    async function renameWorkspace(name) {
      const ws = workspace.value;
      if (!ws || workspaceNameManagedHint.value) return;
      nameError.value = '';
      try {
        await saveWorkspaceCustomize({ name, emoji: ws.emoji, color: ws.color });
      } catch (err) {
        nameError.value = err?.message || tr.value.nameRequired || 'Workspace name is required.';
      }
    }
    // Same rule the switcher used for its create button: a team plan can create
    // team workspaces; a paid plan with no cloud workspace can create its one
    // personal workspace.
    const workspaceList = computed(() => workspaceStore.workspaces || []);
    const activeCreationOrg = computed(() => {
      const orgs = accountStore.activeAccount?.organizations || [];
      const orgId =
        workspaceOrg.value?.id ||
        workspace.value?.orgId ||
        accountStore.activeOrgId ||
        accountStore.activeOrg?.id ||
        null;
      if (!orgId) return null;
      const direct = orgs.find((org) => org?.id === orgId);
      if (direct) return direct;
      if (workspaceOrg.value?.id === orgId) return workspaceOrg.value;
      if (accountStore.activeOrg?.id === orgId) return accountStore.activeOrg;
      return null;
    });
    const workspaceCreationBlockedByOrg = computed(() => {
      const org = activeCreationOrg.value;
      return !!org && !canCreateWorkspaceInOrg(org, policyState.effective);
    });
    const canCreateWorkspace = computed(() => {
      if (!accountStore.isAuthenticated) return false;
      if (!PAID_FEATURES_ENABLED) return false;
      if (workspaceCreationBlockedByOrg.value) return false;
      if (accountStore.planLimits?.flags?.teamWorkspaces === true) return true;
      if (!accountStore.isPaidPlan) return false;
      if (workspaceStore.loading) return false;
      return workspaceList.value.filter((ws) => !ws.local).length === 0;
    });
    const createShow = ref(false);
    async function createWorkspace({ name, emoji, color }) {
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
      if (created) {
        await switchWorkspace(created.id);
      }
      createShow.value = false;
    }
    // Local workspaces live in the Rust registry, which has no emoji/color
    // columns, so their decoration stays in the local decoration store.
    async function saveWorkspaceCustomize({ name, emoji, color }) {
      const ws = workspace.value;
      if (!ws) throw new Error('No active workspace.');
      const nextName = workspaceNameManagedHint.value
        ? (ws.name || '')
        : String(name || '').trim();
      if (!nextName) throw new Error(tr.value.nameRequired || 'Workspace name is required.');
      if (ws.local) {
        await renameLocalWorkspace(ws.id, nextName);
        saveLocalWorkspaceDecoration(ws.id, { emoji, color });
        ws.name = nextName;
        ws.emoji = emoji;
        ws.color = color;
        return;
      }
      const cloud = useCloudWorkspaces();
      await cloud.updateWorkspaceDecoration(ws.id, { emoji, color });
      if (nextName !== ws.name) await workspaceStore.rename(ws.id, nextName);
      ws.emoji = emoji;
      ws.color = color;
    }
    // Only the owner of a cloud workspace may delete it: the server refuses
    // everyone else (DELETE /workspaces/:id → 403 not_workspace_owner). A local
    // workspace is deleted from the switcher's kept-copies list instead.
    const canDeleteWorkspace = computed(() => {
      const ws = workspace.value;
      return !ws?.local && ws?.role === 'owner';
    });
    function confirmDeleteWorkspace() {
      const ws = workspace.value;
      if (!ws) return;
      const wasActive = ws.id === workspaceStore.activeId;
      dialog.confirm({
        title: `Delete ${ws.name}?`,
        body: 'This deletes the workspace and its notes for every member, on the server and on this device. It cannot be undone.',
        okText: 'Delete workspace',
        cancelText: translations.value?.dialog?.cancel || 'Cancel',
        icon: 'riDeleteBin6Line',
        okVariant: 'danger',
        onConfirm: async () => {
          try {
            const cloud = useCloudWorkspaces();
            await cloud.deleteWorkspace(ws.id);
            if (wasActive) {
              const { switchAccount } = await import('@/composable/useAccountAuth');
              const next = cloud.workspaces.value[0]?.id;
              // A delete of the active workspace leaves the data pool pointing
              // at a directory the native side just removed, so switch before
              // anything reads it.
              await switchAccount({ accountId: accountStore.activeAccountId, workspaceId: next });
            }
            await workspaceStore.retrieve();
            router.replace('/settings');
          } catch (err) {
            dialog.alert({
              title: 'Delete failed',
              description: err?.message || 'The workspace could not be deleted.',
            });
          }
        },
      });
    }
    const devicesSummary = computed(() => {
      const d = admin.devices.value?.length || 0;
      const s = admin.sessions.value?.length || 0;
      if (!d && !s) return tr.value.noDevices || 'No devices or active sessions.';
      return copy('devicesSessionsCounts', 'Devices: {devices}, Sessions: {sessions}', {
        devices: d,
        sessions: s,
      });
    });

    const showDevices = ref(false);
    function toggleDevices() {
      showDevices.value = !showDevices.value;
    }

    async function loadPlans() {
      if (devDataMode.value) { applyDevFixture(); return; }
      try {
        const plans = await getPlans({
          baseUrl: accountStore.serverUrl,
          orgId: accountStore.activeOrg?.id ?? accountStore.activeOrgId ?? null,
          workspaceId: workspaceId.value ?? null,
        });
        plan.value = plans?.plan || 'free';
        flags.value = plans?.flags || flags.value;
      } catch { /* plans optional */ } finally {
        plansLoaded.value = true;
      }
    }

    async function handleAddMember() {
      inviteSuccess.value = '';
      addingMember.value = true;
      try {
        const email = inviteInput.value.trim();
        await admin.addMemberByEmail(inviteInput.value, inviteRole.value, {
          requireApproval: inviteApprovalRequired.value,
        });
        inviteSuccess.value = fmt('invitationSent', { email });
        inviteInput.value = '';
        await admin.loadMembers();
        if (admin.loadInvites) await admin.loadInvites();
      } catch (err) {
        admin.error.value = err?.message || 'Failed to invite member.';
      } finally {
        addingMember.value = false;
      }
    }

    // Adds the member (like Invite) but copies the shareable workspace link
    // instead of relying on an email delivery — the recipient opens the
    // `beaver-notes://join-ws/<token>` deep link to join.
    async function handleCopyInviteLink() {
      inviteSuccess.value = '';
      if (publicLinksDisabled.value) {
        admin.error.value = publicLinksDisabledHint.value;
        return;
      }
      const identifier = inviteInput.value.trim();
      if (!identifier) {
        admin.error.value = tr.value.enterIdentifier || 'Enter an email or username.';
        return;
      }
      addingMember.value = true;
      try {
        const res = await admin.generateInviteLink(inviteInput.value, inviteRole.value, {
          requireApproval: inviteApprovalRequired.value,
        });
        if (!res?.inviteUrl) throw new Error('No invite link returned.');
        await copyToClipboard(res.inviteUrl);
        inviteLinkCopied.value = true;
        inviteSuccess.value = copy('inviteLinkCopied', 'Invite link copied.');
        inviteInput.value = '';
        await admin.loadMembers();
        if (admin.loadInvites) await admin.loadInvites();
        setTimeout(() => { inviteLinkCopied.value = false; }, 2000);
      } catch (err) {
        admin.error.value = err?.message || 'Failed to create invite link.';
      } finally {
        addingMember.value = false;
      }
    }

    function requestLabel(req) {
      const kind = req.type === 'note'
        ? (tr.value.noteLink || 'Note link')
        : (tr.value.workspace || 'Workspace');
      return `${kind}, ${displayRole(req.role || 'editor')}`;
    }

    async function handleApproveRequest(req) {
      try {
        await admin.approveJoinRequest(req);
      } catch (err) {
        admin.error.value = err?.message || 'Failed to approve request.';
      }
    }

    async function handleDenyRequest(req) {
      try {
        await admin.denyJoinRequest(req);
      } catch (err) {
        admin.error.value = err?.message || 'Failed to deny request.';
      }
    }

    const inviteBusyId = ref(null);
    const workspaceInvites = computed(
      () => admin.workspaceInvites?.value || admin.invites?.value || [],
    );
    function inviteLabel(invite) {
      return invite?.username || tr.value.member || 'Member';
    }
    function inviteStatusLabel(status) {
      const value = String(status || 'pending').toLowerCase();
      return value.charAt(0).toUpperCase() + value.slice(1);
    }
    function inviteExpiryLabel(expiresAt) {
      if (!expiresAt) return tr.value.noExpiry || 'No expiry';
      const time = Date.parse(expiresAt);
      if (!Number.isFinite(time)) return tr.value.noExpiry || 'No expiry';
      return `${tr.value.expires || 'Expires'} ${new Date(time).toLocaleDateString()}`;
    }
    function inviteActionable(invite) {
      const status = String(invite?.status || 'pending').toLowerCase();
      return status === 'pending' || status === 'expired' || status === 'active';
    }
    async function handleResendInvite(invite) {
      if (!invite?.id || inviteBusyId.value) return;
      inviteBusyId.value = invite.id;
      admin.error.value = '';
      try {
        if (admin.resendInvite) {
          await admin.resendInvite(invite.id);
        } else admin.error.value = 'Resend is not available.';
      } catch (err) {
        admin.error.value = err?.message || 'Failed to resend invite.';
      } finally {
        inviteBusyId.value = null;
      }
    }
    async function handleRevokeInvite(invite) {
      if (!invite?.id || inviteBusyId.value) return;
      inviteBusyId.value = invite.id;
      admin.error.value = '';
      try {
        if (admin.revokeInvite) {
          await admin.revokeInvite(invite.id);
        } else admin.error.value = 'Revoke is not available.';
      } catch (err) {
        admin.error.value = err?.message || 'Failed to revoke invite.';
      } finally {
        inviteBusyId.value = null;
      }
    }

    async function handleChangeRole(userId, role) {
      const target = (admin.members.value || []).find(
        (member) => member.userId === userId,
      );
      if (!isWorkspaceOwner.value && (target?.role === 'owner' || role === 'owner')) {
        admin.error.value =
          tr.value.ownerOnly || 'Only a workspace owner can manage owner roles.';
        return;
      }
      try {
        await admin.changeRole(userId, role);
      } catch (err) {
        admin.error.value = err?.message || 'Failed to change role.';
      }
    }

    function handleRemoveMember(member) {
      if (!isWorkspaceOwner.value && member?.role === 'owner') {
        admin.error.value =
          tr.value.ownerOnly || 'Only a workspace owner can remove an owner.';
        return;
      }
      const label = memberLabel(member);
      dialog.confirm({
        title: copy('removeMemberTitle', 'Remove {user}?', { user: label }),
        body: copy(
          'removeMemberBody',
          '{user} loses access to this workspace and its shared notes.',
          { user: label },
        ),
        icon: 'riDeleteBin6Line',
        okText: tr.value.remove || 'Remove',
        cancelText: translations.value?.dialog?.cancel || 'Cancel',
        okVariant: 'danger',
        onConfirm: async () => {
          triggerInteractionHaptic('danger');
          try {
            await admin.removeMember(member.userId);
          } catch (err) {
            admin.error.value = err?.message || 'Failed to remove member.';
          }
        },
      });
    }

    function handleRevoke(session) {
      const label = sessionLabel(session);
      dialog.confirm({
        title: copy('revokeSessionTitle', 'Revoke session for {device}?', { device: label }),
        body: copy(
          'revokeSessionBody',
          '{device} is signed out. They can sign in again on that device.',
          { device: label },
        ),
        icon: 'riShieldKeyholeLine',
        okText: tr.value.revoke || 'Revoke',
        cancelText: translations.value?.dialog?.cancel || 'Cancel',
        okVariant: 'danger',
        onConfirm: async () => {
          triggerInteractionHaptic('danger');
          try {
            await admin.revoke(session.idHash);
          } catch (err) {
            admin.error.value = err?.message || 'Failed to revoke session.';
          }
        },
      });
    }

    async function handleLoadDevices() {
      try {
        await admin.loadDevices();
      } catch (err) {
        admin.error.value = err?.message || 'Failed to load devices.';
      }
    }

    async function handleLoadAudit() {
      if (auditLoading.value) return;
      auditError.value = '';
      auditLoading.value = true;
      try {
        if (devDataMode.value) {
          applyDevFixture();
        } else {
          await admin.loadAudit();
        }
        auditLoaded.value = true;
      } catch (err) {
        auditError.value = err?.message || tr.value.auditLoadFailed || 'Failed to load audit logs.';
        // `useTeamAdmin.error` is shared with members/devices; keep audit
        // failures inside the audit section instead of leaking there.
        admin.error.value = '';
      } finally {
        auditLoading.value = false;
      }
    }

    async function refreshAdmin() {
      if (devDataMode.value) { applyDevFixture(); return; }
      if (!workspaceId.value) return;
      const tasks = [
        admin.loadMembers(),
        admin.loadDevices(),
        admin.loadJoinRequests(),
      ];
      if (isWorkspaceAdmin.value && admin.loadInvites) tasks.push(admin.loadInvites());
      await Promise.allSettled(tasks);
    }

    onMounted(async () => {
      await loadPlans();
      if (flags.value.dashboard) {
        await refreshAdmin();
      }
      await loadOrgMembers();
      await loadWorkspaceImage();
      try {
        thisDeviceId.value = await getSyncDeviceId();
      } catch { /* badge only — absence hides it */ }
      // Re-apply so the fixture's first session can carry the real device id
      // and the "This device" badge has something to match against.
      if (devDataMode.value) applyDevFixture();
    });

    watch(workspaceId, () => {
      if (flags.value.dashboard) {
        refreshAdmin();
      }
      auditLoaded.value = false;
      auditError.value = '';
      if (admin.auditLogs) admin.auditLogs.value = [];
      workspaceImageError.value = '';
      loadOrgMembers();
      loadWorkspaceImage();
    });

    return {
      workspaceStore,
      workspace,
      workspaceName,
      workspaceRoleLabel,
      canCustomizeWorkspace,
      workspaceNameEditable,
      workspaceNameManagedHint,
      inviteApprovalRequired,
      inviteApprovalHint,
      publicLinksDisabled,
      publicLinksDisabledHint,
      canEditWorkspacePolicy,
      canManageOrgAccess,
      canEditWorkspaceImage,
      workspaceImageUrl,
      workspaceImageBusy,
      workspaceImageError,
      handleWorkspaceImageChange,
      handleWorkspaceImageError,
      removeWorkspaceImage,
      workspaceOrg,
      workspaceOrgName,
      isOrgWorkspace,
      isWorkspaceAdmin,
      isWorkspaceOwner,
      canManageMember,
      accountAvatarUrls,
      membersCanInvite,
      canInviteMembers,
      showAddFromOrganisation,
      showEmailInvite,
      addFromOrgId,
      addFromOrgRole,
      addableOrgMembers,
      handleAddFromOrganisation,
      scopeLine,
      plan,
      flags,
      customizeShow,
      openCustomizeDialog,
      saveWorkspaceCustomize,
      nameError,
      workspaceList,
      wsLabel,
      renameWorkspace,
      canCreateWorkspace,
      createShow,
      createWorkspace,
      canDeleteWorkspace,
      confirmDeleteWorkspace,
      devicesSummary,
      thisDeviceId,
      deviceName,
      platformLabel,
      seenLabel,
      showDevices,
      toggleDevices,
      plansLoaded,
      currentUserId,
      isEmailVerified,
      verifyTooltip,
      tr,
      fmt,
      memberLabel,
      requestUserLabel,
      sessionLabel,
      displayRole,
      admin,
      inviteInput,
      inviteRole,
      addingMember,
      inviteSuccess,
      inviteLinkCopied,
      members: admin.members,
      devices: admin.devices,
      sessions: admin.sessions,
      auditLogs: admin.auditLogs,
      joinRequests: admin.joinRequests,
      workspaceInvites,
      inviteBusyId,
      inviteLabel,
      inviteExpiryLabel,
      inviteStatusLabel,
      inviteActionable,
      handleResendInvite,
      handleRevokeInvite,
      error: admin.error,
      requestLabel,
      handleApproveRequest,
      handleDenyRequest,
      handleAddMember,
      handleCopyInviteLink,
      handleChangeRole,
      handleRemoveMember,
      handleRevoke,
      handleLoadDevices,
      handleLoadAudit,
      auditLoading,
      auditLoaded,
      auditError,
      isDevData,
      devModes,
      devDataMode,
      setDevData,
    };
  },
};
</script>
