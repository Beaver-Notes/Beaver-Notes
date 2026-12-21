<template>
  <div class="general mb-14 w-full max-w-xl space-y-6" data-testid="organisation-page">
    <div
      v-if="!loaded"
      class="rounded-2xl border border-neutral-200 bg-white px-4 py-6 text-center text-sm text-neutral-500 dark:border-neutral-800 dark:bg-neutral-900 dark:text-neutral-400"
      role="status"
      data-testid="organisation-loading"
    >
      Loading organisation…
    </div>

    <div
      v-else-if="!organisations.length"
      class="rounded-2xl border border-dashed border-neutral-200 px-4 py-8 text-center dark:border-neutral-800"
      data-testid="organisation-unavailable"
    >
      <p class="text-sm text-neutral-500 dark:text-neutral-400">
        {{ tr.empty || 'You are not in an organisation, or this organisation has only one workspace.' }}
      </p>
    </div>

    <template v-else>
      <div
        v-if="organisations.length > 1"
        class="rounded-2xl border border-neutral-200 bg-white px-4 py-3 dark:border-neutral-800 dark:bg-neutral-900"
      >
        <p class="mb-1 text-[11px] font-medium uppercase tracking-wide text-neutral-400 dark:text-neutral-500">
          {{ tr.selectOrganisation || 'Selected organisation' }}
        </p>
        <ui-select
          :model-value="selectedId"
          class="w-full"
          :aria-label="tr.selectOrganisation || 'Select organisation'"
          @update:model-value="selectOrganisation"
        >
          <option v-for="org in organisations" :key="org.id" :value="org.id">
            {{ orgLabel(org) }}
          </option>
        </ui-select>
      </div>

      <div v-if="selected" class="space-y-1 px-1">
        <identity-header
          :emoji="selected.emoji || '🏢'"
          :name="orgLabel(selected)"
          :can-edit="false"
          :can-rename="false"
          :can-edit-image="canManageSettings"
          :image-url="orgImageUrl"
          :image-busy="orgImageBusy"
          heading-test-id="organisation-name-heading"
          @image-change="handleOrgImageChange"
          @image-remove="removeOrgImage"
          @image-error="orgImageUrl = ''"
        />
        <p v-if="orgImageError" class="text-xs text-red-500" role="alert" data-testid="org-image-error">
          {{ orgImageError }}
        </p>
      </div>

      <settings-group :title="tr.organisation || 'Organisation'">
        <settings-row :label="tr.organisationName || 'Name'">
          <div
            v-if="canManageSettings && selected && !orgNameManagedHint"
            class="flex flex-col items-end gap-1"
            data-testid="org-name-field"
          >
            <div class="flex items-center gap-2">
              <ui-input
                v-model="orgNameDraft"
                class="w-56"
                :placeholder="tr.namePlaceholder || 'Name your organisation'"
                :aria-label="tr.organisationName || 'Organisation name'"
                @keydown.enter="saveOrganizationName"
              />
              <ui-button
                v-if="orgNameDirty"
                variant="primary"
                :disabled="renamingOrg"
                @click="saveOrganizationName"
              >
                {{ renamingOrg ? (tr.saving || 'Saving…') : (tr.save || 'Save') }}
              </ui-button>
            </div>
            <p v-if="orgNameError" class="text-xs text-red-500" role="alert">{{ orgNameError }}</p>
          </div>
          <span v-else class="max-w-[14rem] truncate text-sm text-neutral-600 dark:text-neutral-400">
            {{ selected ? orgLabel(selected) : '—' }}
          </span>
          <p
            v-if="orgNameManagedHint"
            class="mt-1 text-xs text-neutral-500 dark:text-neutral-400"
            data-testid="org-name-managed"
          >
            {{ orgNameManagedHint }}
          </p>
        </settings-row>
        <settings-row :label="tr.yourRole || 'Your role'">
          <span class="text-sm text-neutral-600 dark:text-neutral-400">
            {{ selected ? roleLabel(selected.role) : '—' }}
          </span>
        </settings-row>
        <settings-row
          v-if="selected && selected.role !== 'owner'"
          :label="tr.leave || 'Leave organisation'"
          :description="
            tr.leaveDescription ||
            'Leaves its workspaces for every member; the notes they hold on this device stay, but stop syncing.'
          "
        >
          <ui-button variant="danger" @click="confirmLeave">
            {{ tr.leave || 'Leave' }}
          </ui-button>
        </settings-row>
      </settings-group>

      <settings-group
        v-if="selected && subscription && canViewBilling"
        :title="tr.planBilling || 'Plan & billing'"
        data-testid="organisation-plan"
      >
        <settings-row :label="tr.plan || 'Plan'" :description="planDescription">
          <span class="text-sm text-neutral-600 dark:text-neutral-400">
            {{ planLabel }}
          </span>
        </settings-row>
        <settings-row
          :label="tr.storage || 'Organisation storage'"
          :description="
            tr.storageDescription ||
            'Pooled across this organisation and all its workspaces; workspace storage counts toward this quota rather than a separate allowance.'
          "
        >
          <span class="text-sm text-neutral-600 dark:text-neutral-400">
            {{ storageLabel }}
          </span>
        </settings-row>
      </settings-group>

      <settings-group
        v-if="selected"
        :title="tr.workspaces || 'Workspaces'"
        :badge="String(workspaceRows.length)"
      >
        <settings-row
          label="Limit workspace creation to owners & admins"
          description="When on, only organisation owners and admins can create workspaces."
          control-id="org-limit-workspace-creation"
          data-testid="org-workspace-creation-limit"
        >
          <div class="flex flex-col items-end gap-1">
            <ui-switch
              id="org-limit-workspace-creation"
              :model-value="creationLimited"
              :disabled="!canManageSettings || creationPolicy.loading || creationPolicy.saving || !creationPolicy.loaded"
              aria-label="Limit workspace creation to owners & admins"
              data-testid="org-workspace-creation-toggle"
              @update:model-value="toggleCreationLimit"
            />
            <p
              v-if="creationPolicy.conflict"
              class="max-w-xs rounded-xl border border-amber-200 bg-amber-50 px-3 py-2 text-xs text-amber-800 dark:border-amber-900/60 dark:bg-amber-950/30 dark:text-amber-200"
              role="alert"
              data-testid="org-workspace-creation-conflict"
            >
              This setting changed since you loaded it. Reload the latest version before saving.
              <button
                type="button"
                class="ml-1 font-medium underline underline-offset-2"
                data-testid="org-workspace-creation-reload"
                @click="loadCreationPolicy"
              >
                Reload latest
              </button>
            </p>
            <p
              v-else-if="creationPolicy.error"
              class="text-xs text-red-500"
              role="alert"
              data-testid="org-workspace-creation-error"
            >
              {{ creationPolicy.error }}
            </p>
            <p
              v-else-if="creationPolicy.saved"
              class="text-xs text-green-600 dark:text-green-400"
              role="status"
              data-testid="org-workspace-creation-saved"
            >
              Saved.
            </p>
            <p
              v-if="!canManageSettings"
              class="text-[11px] text-neutral-500 dark:text-neutral-400"
            >
              Only organisation owners and admins can change this setting.
            </p>
          </div>
        </settings-row>
        <div
          v-for="ws in workspaceRows"
          :key="ws.id"
          class="flex flex-wrap items-center gap-3 px-4 py-3"
          data-testid="organisation-workspace-row"
        >
          <span
            class="grid h-8 w-8 shrink-0 place-items-center rounded-lg text-base leading-none"
            :style="{ background: (ws.color || '#e5e7eb') + '55' }"
            aria-hidden="true"
          >{{ ws.emoji || '📁' }}</span>
          <div class="min-w-0 flex-1">
            <p class="truncate text-sm font-medium text-neutral-800 dark:text-neutral-200">
              {{ ws.label }}
            </p>
            <p v-if="ws.memberCount !== null" class="text-xs text-neutral-500 dark:text-neutral-400">
              {{ ws.memberCount }} {{ ws.memberCount === 1 ? 'person' : 'people' }}
            </p>
            <span
              v-if="ws.isDefault"
              class="mt-1 inline-flex rounded-full bg-primary/10 px-2 py-0.5 text-[11px] font-medium text-primary"
              data-testid="default-workspace-badge"
            >
              {{ tr.defaultWorkspace || 'Default workspace' }}
            </span>
          </div>
          <ui-button
            variant="secondary"
            class="motion-press"
            :data-testid="`open-org-workspace-${ws.id}`"
            @click="openWorkspace(ws.id)"
          >
            {{ tr.open || 'Open' }}
          </ui-button>
          <div class="flex shrink-0 flex-col items-end gap-1">
            <ui-button
              v-if="canManageWorkspaces"
              variant="secondary"
              class="motion-press"
              :disabled="defaultWorkspaceBusy(ws.id)"
              :data-testid="`org-workspace-default-${ws.id}`"
              @click="toggleDefaultWorkspace(ws)"
            >
              {{
                defaultWorkspaceBusy(ws.id)
                  ? (tr.saving || 'Saving…')
                  : ws.isDefault
                    ? (tr.removeDefault || 'Remove default')
                    : (tr.makeDefault || 'Make default')
              }}
            </ui-button>
            <p
              v-if="workspaceDefaultState.errors[ws.id]"
              class="max-w-[14rem] text-right text-xs text-red-500"
              role="alert"
              :data-testid="`org-workspace-default-error-${ws.id}`"
            >
              {{ workspaceDefaultState.errors[ws.id] }}
            </p>
            <p
              v-else-if="workspaceDefaultState.conflicts[ws.id]"
              class="max-w-[14rem] text-right text-xs text-amber-700 dark:text-amber-300"
              role="alert"
              :data-testid="`org-workspace-default-conflict-${ws.id}`"
            >
              {{ tr.defaultConflict || 'This setting changed since you loaded it.' }}
              <button
                type="button"
                class="font-medium underline underline-offset-2"
                :data-testid="`org-workspace-default-reload-${ws.id}`"
                @click="reloadDefaultWorkspaces"
              >
                {{ tr.reloadLatest || 'Reload latest' }}
              </button>
            </p>
          </div>
        </div>
        <p
          v-if="canManageWorkspaces && workspaceRows.length"
          class="px-4 pb-3 text-xs leading-relaxed text-neutral-500 dark:text-neutral-400"
          data-testid="org-default-workspace-hint"
        >
          {{
            tr.defaultWorkspaceHint ||
            'Default workspaces add new organisation members automatically. Turning one off removes non-owner members from that workspace.'
          }}
        </p>
        <p
          v-if="!workspaceRows.length"
          class="px-4 py-6 text-sm text-neutral-500 dark:text-neutral-400"
        >
          {{ tr.noWorkspaces || 'This organisation has no workspaces yet.' }}
        </p>
      </settings-group>

      <settings-group
        v-if="canManagePeople"
        :title="tr.people || 'People'"
        :badge="String(members.length)"
      >
        <div
          v-if="canManagePeople"
          class="space-y-2 border-b border-neutral-200 px-4 py-3 dark:border-neutral-800"
        >
          <div class="flex flex-wrap items-center justify-between gap-2">
            <p class="text-xs leading-relaxed text-neutral-500 dark:text-neutral-400">
              {{ tr.inviteHint || 'Create an invite token for someone you want to add to this organisation.' }}
            </p>
            <ui-button
              variant="primary"
              class="motion-press"
              data-testid="org-create-invite"
              :disabled="inviting"
              @click="sendInvite"
            >
              {{ inviting ? (tr.creating || 'Creating…') : (tr.createInvite || 'Create invite link') }}
            </ui-button>
          </div>
          <ui-input
            v-model="inviteEmail"
            type="email"
            class="w-full"
            :placeholder="tr.inviteEmailPlaceholder || 'Email (optional)'"
            :aria-label="tr.inviteEmail || 'Invite email'"
            data-testid="org-invite-email"
          />
          <div
            v-if="canAssignTemporary"
            class="flex flex-wrap items-end gap-2"
          >
            <ui-select
              v-model="inviteRoleDraft"
              class="w-44"
              :aria-label="tr.inviteRole || 'Invite role'"
              data-testid="org-invite-role"
            >
              <option value="member">{{ roleLabel('member') }}</option>
              <option value="temporary_member">{{ roleLabel('temporary_member') }}</option>
            </ui-select>
            <div v-if="inviteRoleDraft === 'temporary_member'" class="flex items-center gap-2">
              <ui-input
                v-model.number="inviteDurationDays"
                type="number"
                min="1"
                max="365"
                class="w-24"
                :aria-label="tr.inviteDuration || 'Temporary access in days'"
                data-testid="org-invite-duration"
              />
              <span class="text-xs text-neutral-500 dark:text-neutral-400">
                {{ tr.daysAfterAcceptance || 'days after acceptance (1–365)' }}
              </span>
            </div>
          </div>
          <p
            v-if="canAssignTemporary && inviteRoleDraft === 'temporary_member'"
            class="text-xs leading-relaxed text-neutral-500 dark:text-neutral-400"
            data-testid="org-invite-temporary-hint"
          >
            {{ tr.temporaryInviteHint || 'Access starts when the invite is accepted and expires automatically. Pending invites stay pending until then.' }}
          </p>
          <p
            v-if="inviteApprovalHint"
            data-testid="org-invite-approval-policy-hint"
            class="text-xs text-amber-700 dark:text-amber-300"
          >
            {{ inviteApprovalHint }}
          </p>
          <p v-if="inviteError" class="text-xs text-red-500" role="alert">
            {{ inviteError }}
          </p>
          <div
            v-if="createdInviteResult"
            class="rounded-xl border border-neutral-200 bg-neutral-50 px-3 py-2.5 dark:border-neutral-700 dark:bg-neutral-800/60"
            data-testid="org-created-invite"
          >
            <p class="text-xs font-medium text-neutral-700 dark:text-neutral-300">
              {{ createdInviteResult.inviteUrl ? (tr.inviteLink || 'Invite link') : (tr.inviteToken || 'Invite token') }}
            </p>
            <div class="mt-1 flex flex-wrap items-center gap-2">
              <code
                class="min-w-0 flex-1 break-all rounded bg-neutral-100 px-2 py-1 text-xs text-neutral-800 dark:bg-neutral-900 dark:text-neutral-200"
                data-testid="org-created-invite-value"
              >{{ createdInviteValue }}</code>
              <ui-button variant="secondary" data-testid="org-copy-invite" @click="copyCreatedInvite">
                {{ tr.copy || 'Copy' }}
              </ui-button>
            </div>
            <p class="mt-1 text-xs text-neutral-500 dark:text-neutral-400">
              {{ createdInviteHint }}
            </p>
          </div>
        </div>

        <div
          v-for="member in members"
          :key="member.accountId"
          class="flex flex-wrap items-center gap-3 px-4 py-3.5"
          data-testid="organisation-person"
        >
          <ui-user-avatar
            :name="memberLabel(member)"
            :src="accountAvatarUrls[member.accountId] || ''"
            :size="32"
          />
          <div class="min-w-0 flex-1">
            <p class="truncate text-sm font-medium text-neutral-800 dark:text-neutral-200">
              {{ memberLabel(member) }}
              <span v-if="member.accountId === currentUserId" class="text-neutral-400">
                {{ tr.you || '(you)' }}
              </span>
            </p>
            <p
              class="mt-0.5 text-xs text-neutral-500 dark:text-neutral-400"
              data-testid="person-subtitle"
            >
              {{ memberSubtitle(member) }}
            </p>
          </div>
          <div class="flex shrink-0 items-center gap-1.5">
            <ui-select
              v-if="showRoleSelect(member)"
              :model-value="rowRole(member)"
              class="w-36"
              :aria-label="`${tr.memberRole || 'Organisation role for'} ${memberLabel(member)}`"
              :data-testid="`org-role-${member.accountId}`"
              @update:model-value="(role) => onRoleSelect(member, role)"
            >
              <template v-if="isOrgOwner">
                <option value="member">{{ roleLabel('member') }}</option>
                <option value="admin">{{ roleLabel('admin') }}</option>
                <option
                  v-if="isOrgEnterprise || member.role === 'membership_admin'"
                  value="membership_admin"
                  :disabled="!isOrgEnterprise"
                >
                  {{ roleLabel('membership_admin') }}
                </option>
                <option value="temporary_member">{{ roleLabel('temporary_member') }}</option>
              </template>
              <template v-else>
                <option v-if="member.role !== 'temporary_member'" :value="member.role">
                  {{ orgRoleLabel(member.role) }}
                </option>
                <option value="temporary_member">{{ roleLabel('temporary_member') }}</option>
              </template>
            </ui-select>
            <ui-button
              v-if="canManageMemberAccess(member)"
              variant="secondary"
              :data-testid="`edit-access-${member.accountId}`"
              @click="openAccessSheet(member)"
            >
              {{ tr.editAccess || 'Edit access' }}
            </ui-button>
            <ui-button
              v-if="canManageTargetMember(member) && member.accountId !== currentUserId"
              icon
              variant="danger"
              :aria-label="`${tr.remove || 'Remove'} ${memberLabel(member)}`"
              :data-testid="`remove-person-${member.accountId}`"
              @click="confirmRemove(member)"
            >
              <v-remixicon name="riDeleteBin6Line" />
            </ui-button>
          </div>
          <div
            v-if="canEditTemporaryExpiry(member)"
            class="flex w-full flex-wrap items-end gap-2 rounded-lg bg-neutral-50 px-2 py-2 dark:bg-neutral-800/60"
            data-testid="temp-expiry-editor"
          >
            <div class="flex flex-col gap-1">
              <label
                class="text-[11px] text-neutral-500 dark:text-neutral-400"
                :for="`temp-expiry-${member.accountId}`"
              >
                {{ tr.temporaryExpires || 'Access expires (max 1 year)' }}
              </label>
              <input
                :id="`temp-expiry-${member.accountId}`"
                v-model="tempExpiryDrafts[member.accountId]"
                type="date"
                class="h-9 rounded-lg border border-neutral-200 bg-white px-2 text-sm text-neutral-800 dark:border-neutral-700 dark:bg-neutral-900 dark:text-neutral-100"
                :max="maxTempExpiryDate"
                :data-testid="`temp-expiry-${member.accountId}`"
              />
            </div>
            <span
              v-if="rowRole(member) === 'temporary_member'"
              class="pb-2 text-xs text-neutral-500 dark:text-neutral-400"
              :data-testid="`temp-expiry-label-${member.accountId}`"
            >
              {{ tempExpiryLabel(member) }}
            </span>
            <ui-button
              variant="primary"
              :disabled="!!tempSaving[member.accountId]"
              :data-testid="`temp-save-${member.accountId}`"
              @click="saveTemporaryMember(member)"
            >
              {{
                tempSaving[member.accountId]
                  ? (tr.saving || 'Saving…')
                  : (tr.save || 'Save')
              }}
            </ui-button>
            <p
              v-if="tempErrors[member.accountId]"
              class="w-full text-xs text-red-500"
              role="alert"
              :data-testid="`temp-error-${member.accountId}`"
            >
              {{ tempErrors[member.accountId] }}
            </p>
          </div>
        </div>
        <p
          v-if="!members.length"
          class="px-4 py-6 text-sm text-neutral-500 dark:text-neutral-400"
        >
          {{ tr.membersEmpty || 'This organisation has no other members yet.' }}
        </p>

        <div
          v-for="invite in pendingInvites"
          :key="invite._key || invite.id"
          class="flex items-center justify-between gap-3 px-4 py-2.5"
          data-testid="org-invite-row"
        >
          <div class="min-w-0">
            <p class="truncate text-sm text-neutral-700 dark:text-neutral-300">
              {{ wsRoleLabel(invite.role) }}, {{ tr.invited || 'Invited' }}
            </p>
            <p v-if="invite.requireApproval" class="text-xs text-neutral-500 dark:text-neutral-400">
              {{ tr.needsApproval || 'Needs approval' }}
            </p>
            <p
              v-if="inviteExpiryLabel(invite)"
              class="text-xs text-neutral-500 dark:text-neutral-400"
              data-testid="org-invite-expiry"
            >
              {{ inviteExpiryLabel(invite) }}
            </p>
            <p
              v-if="!inviteTokenFor(invite)"
              class="text-xs text-neutral-500 dark:text-neutral-400"
              data-testid="org-invite-revoke-unavailable"
            >
              {{ tr.inviteTokenUnavailable || 'Invite token not available — it is only shown once, when created.' }}
            </p>
          </div>
          <ui-button
            v-if="inviteTokenFor(invite)"
            variant="secondary"
            data-testid="org-invite-revoke"
            @click="confirmRevoke(invite)"
          >
            {{ tr.revoke || 'Revoke' }}
          </ui-button>
        </div>
      </settings-group>

      <settings-group
        v-if="isOrgOwner && selected"
        :title="tr.adminRoles || 'Admin roles'"
        data-testid="organisation-admin-roles"
      >
        <div class="space-y-2 px-4 py-3">
          <p
            v-if="!isOrgEnterprise"
            class="text-xs leading-relaxed text-neutral-500 dark:text-neutral-400"
            data-testid="admin-roles-upsell"
          >
            {{ tr.adminRolesEnterprise || 'Scoped admin roles are available on the Enterprise plan.' }}
          </p>
          <template v-else>
            <p class="text-xs leading-relaxed text-neutral-500 dark:text-neutral-400">
              {{ tr.adminRolesHint || 'Scoped roles let members manage only the areas you choose. Only organisation owners can assign them.' }}
            </p>
            <p v-if="adminRolesState.loading" class="text-xs text-neutral-500" data-testid="admin-roles-loading">
              {{ tr.loading || 'Loading…' }}
            </p>
            <p
              v-else-if="adminRolesState.error"
              class="text-xs text-red-500"
              role="alert"
              data-testid="admin-roles-error"
            >
              {{ adminRolesState.error }}
              <button
                type="button"
                class="ml-1 font-medium underline underline-offset-2"
                data-testid="admin-roles-retry"
                @click="loadAdminRoles"
              >
                {{ tr.retry || 'Try again' }}
              </button>
            </p>
            <template v-else>
              <p
                v-if="!adminRolesState.roles.length"
                class="text-xs text-neutral-500 dark:text-neutral-400"
                data-testid="admin-roles-empty"
              >
                {{ tr.adminRolesEmpty || 'No admin roles yet.' }}
              </p>
              <div
                v-for="role in adminRolesState.roles"
                :key="role.id || role.slug"
                class="flex items-start justify-between gap-3 rounded-xl border border-neutral-200 px-3 py-2 dark:border-neutral-800"
                :data-testid="`admin-role-${role.id || role.slug}`"
              >
                <div class="min-w-0">
                  <p class="flex flex-wrap items-center gap-1.5 text-sm font-medium text-neutral-800 dark:text-neutral-200">
                    {{ role.name }}
                    <span
                      class="rounded bg-neutral-100 px-1.5 py-0.5 text-[11px] font-normal text-neutral-500 dark:bg-neutral-800 dark:text-neutral-400"
                      :data-testid="`admin-role-kind-${role.id || role.slug}`"
                    >
                      {{ role.builtin ? (tr.readyMade || 'Ready-made') : (tr.custom || 'Custom') }}
                    </span>
                  </p>
                  <p class="mt-0.5 text-xs text-neutral-500 dark:text-neutral-400">
                    {{ rolePermissionLabels(role) }}
                  </p>
                </div>
                <div v-if="!role.builtin" class="flex shrink-0 items-center gap-1">
                  <ui-button
                    variant="secondary"
                    :data-testid="`admin-role-edit-${role.id}`"
                    @click="editAdminRole(role)"
                  >
                    {{ tr.edit || 'Edit' }}
                  </ui-button>
                  <ui-button
                    variant="danger"
                    :data-testid="`admin-role-delete-${role.id}`"
                    @click="confirmDeleteAdminRole(role)"
                  >
                    {{ tr.delete || 'Delete' }}
                  </ui-button>
                </div>
              </div>

              <div
                v-if="adminRolesState.formOpen"
                class="space-y-2 rounded-xl border border-neutral-200 p-3 dark:border-neutral-800"
                data-testid="admin-role-form"
              >
                <ui-input
                  v-model="adminRoleDraft.name"
                  :placeholder="tr.adminRoleName || 'Role name'"
                  :aria-label="tr.adminRoleName || 'Role name'"
                  data-testid="admin-role-name"
                />
                <div class="flex flex-wrap gap-x-3 gap-y-1.5">
                  <label
                    v-for="permission in permissionOptions"
                    :key="permission.value"
                    class="inline-flex items-center gap-1.5 text-xs text-neutral-700 dark:text-neutral-300"
                  >
                    <input
                      v-model="adminRoleDraft.permissions"
                      type="checkbox"
                      class="h-4 w-4 rounded border-neutral-300 accent-primary"
                      :value="permission.value"
                      :data-testid="`admin-role-perm-${permission.value}`"
                    />
                    {{ permission.label }}
                  </label>
                </div>
                <p
                  v-if="adminRolesState.formError"
                  class="text-xs text-red-500"
                  role="alert"
                  data-testid="admin-role-form-error"
                >
                  {{ adminRolesState.formError }}
                </p>
                <div class="flex flex-wrap items-center gap-2">
                  <ui-button
                    variant="primary"
                    :disabled="adminRolesState.saving"
                    data-testid="admin-role-save"
                    @click="saveAdminRole"
                  >
                    {{
                      adminRolesState.saving
                        ? (tr.saving || 'Saving…')
                        : adminRolesState.editingId
                          ? (tr.update || 'Update')
                          : (tr.create || 'Create')
                    }}
                  </ui-button>
                  <ui-button
                    variant="secondary"
                    :disabled="adminRolesState.saving"
                    data-testid="admin-role-cancel"
                    @click="cancelAdminRoleForm"
                  >
                    {{ tr.cancel || 'Cancel' }}
                  </ui-button>
                </div>
              </div>
              <ui-button
                v-else
                variant="secondary"
                data-testid="admin-role-add"
                @click="openCreateAdminRole"
              >
                {{ tr.newAdminRole || 'New admin role' }}
              </ui-button>
            </template>
          </template>
        </div>
      </settings-group>

      <settings-group v-if="selected" :title="tr.rules || 'Rules'">
        <rules-group
          mode="organization"
          :org-id="selected.id"
          :workspace-count="workspaceRows.length"
          :can-edit="canEditRules"
        />
      </settings-group>

      <activity-group
        v-if="canViewActivity"
        scope="organization"
        :title="tr.activity || 'Activity'"
        :logs="activityLogs"
        :loading="activityLoading"
        :loaded="activityLoaded"
        :error="activityError"
        :workspaces="activityWorkspaces"
        :can-export="canViewActivity"
        :notice="activityNotice"
        hint="What happened across this organisation's workspaces. Sync events and note content are never logged."
        idle-text="Load activity to review actions across all workspaces."
        empty-text="No activity has been recorded across this organisation's workspaces yet."
        loading-text="Loading organisation activity…"
        load-failed-text="Could not load organisation activity."
        @load="loadActivity"
      />

      <settings-group
        v-if="ssoAvailable && selected && canManageSso"
        :title="tr.sso || 'Single sign-on'"
        data-testid="organisation-sso"
      >
        <div class="space-y-1.5 px-4 py-3">
          <div class="flex items-start justify-between gap-3">
            <p class="text-xs leading-relaxed text-neutral-500 dark:text-neutral-400">
              {{ tr.ssoHint || 'Single sign-on configuration for this organisation.' }}
            </p>
            <ui-button variant="secondary" data-testid="sso-add-toggle" @click="ssoToggleForm">
              {{ sso.showForm ? (tr.cancel || 'Cancel') : (tr.addSso || 'Add SSO') }}
            </ui-button>
          </div>
          <p
            v-if="ssoPolicyHint"
            class="text-xs font-medium text-amber-700 dark:text-amber-300"
            data-testid="sso-policy-hint"
          >
            {{ ssoPolicyHint }}
          </p>
        </div>

        <div v-if="sso.loading" class="px-4 py-3 text-xs text-neutral-500">
          {{ tr.ssoLoading || 'Loading…' }}
        </div>
        <div
          v-else-if="sso.configs.length === 0 && !sso.showForm"
          class="px-4 py-4 text-sm text-neutral-500 dark:text-neutral-400"
        >
          {{ tr.noSso || 'No SSO configurations yet.' }}
        </div>
        <div
          v-for="cfg in sso.configs"
          :key="cfg.id"
          class="flex items-start justify-between gap-3 px-4 py-3"
        >
          <div class="min-w-0 space-y-0.5">
            <div class="flex flex-wrap items-center gap-2">
              <span class="break-all text-sm font-medium text-neutral-800 dark:text-neutral-200">{{ cfg.slug }}</span>
              <span class="rounded bg-neutral-200 px-1.5 py-0.5 text-xs font-semibold text-neutral-600 dark:bg-neutral-700 dark:text-neutral-300">{{ cfg.protocol }}</span>
            </div>
            <p class="break-all text-xs text-neutral-500 dark:text-neutral-400">
              {{ fmt('loginUrl', { url: ssoLoginUrl(cfg) }) }}
            </p>
            <p v-if="cfg.allowedEmailDomains" class="break-words text-xs text-neutral-500 dark:text-neutral-400">
              {{ fmt('allowedDomains', { domains: cfg.allowedEmailDomains }) }}
            </p>
          </div>
          <div class="flex shrink-0 items-center gap-1">
            <ui-button icon :aria-label="tr.edit || 'Edit'" @click="ssoEditConfig(cfg)">
              <v-remixicon name="riEditLine" />
            </ui-button>
            <ui-button icon variant="danger" :aria-label="tr.delete || 'Delete'" @click="ssoRemoveConfig(cfg)">
              <v-remixicon name="riDeleteBin6Line" />
            </ui-button>
          </div>
        </div>

        <div v-if="sso.showForm" class="space-y-3 px-4 py-4" data-testid="sso-form">
          <p class="text-sm font-medium text-neutral-800 dark:text-neutral-200">
            {{ sso.editingId ? (tr.editSso || 'Edit SSO Configuration') : (tr.newSso || 'New SSO Configuration') }}
          </p>
          <div class="grid grid-cols-1 gap-3 sm:grid-cols-2">
            <ui-select v-model="sso.form.protocol" :label="tr.protocol || 'Protocol'">
              <option value="saml">SAML 2.0</option>
              <option value="oidc">OpenID Connect</option>
            </ui-select>
            <ui-input v-model="sso.form.slug" :label="tr.slug || 'Slug'" placeholder="my-company" />
          </div>
          <ui-input v-model="sso.form.allowedEmailDomains" :label="tr.allowedDomainsLabel || 'Allowed email domains (comma-separated)'" placeholder="example.com, company.org" />
          <template v-if="sso.form.protocol === 'saml'">
            <ui-input v-model="sso.form.idpEntityId" label="IdP Entity ID" placeholder="https://idp.example.com/metadata" />
            <ui-input v-model="sso.form.idpSsoUrl" label="IdP SSO URL" placeholder="https://idp.example.com/sso/saml" />
            <ui-input v-model="sso.form.idpCert" label="IdP Certificate (PEM)" type="textarea" :rows="3" :placeholder="sso.editingId && sso.hasIdpCert ? 'Saved — leave blank to keep' : ''" />
            <p v-if="sso.editingId && sso.hasIdpCert" class="text-xs text-neutral-500 dark:text-neutral-400" data-testid="sso-idp-cert-saved">
              An IdP certificate is saved. Leave this field blank to keep it.
            </p>
            <ui-input v-model="sso.form.spCert" label="SP Certificate (PEM, optional)" type="textarea" :rows="3" />
            <ui-input v-model="sso.form.spPrivateKey" label="SP Private Key (PEM, optional)" type="textarea" :rows="3" :placeholder="sso.editingId && sso.hasSpPrivateKey ? 'Saved — leave blank to keep' : ''" />
            <p v-if="sso.editingId && sso.hasSpPrivateKey" class="text-xs text-neutral-500 dark:text-neutral-400" data-testid="sso-sp-private-key-saved">
              An SP private key is saved. Leave this field blank to keep it.
            </p>
          </template>
          <template v-if="sso.form.protocol === 'oidc'">
            <ui-input v-model="sso.form.oidcIssuer" label="OIDC Issuer URL" placeholder="https://accounts.example.com" />
            <ui-input v-model="sso.form.oidcClientId" label="Client ID" />
            <ui-input v-model="sso.form.oidcClientSecret" label="Client Secret" type="password" />
          </template>
          <div class="flex flex-wrap items-center gap-3">
            <ui-button variant="primary" :disabled="sso.saving" @click="ssoSaveConfig">
              {{ sso.saving ? (tr.saving || 'Saving…') : (sso.editingId ? (tr.update || 'Update') : (tr.create || 'Create')) }}
            </ui-button>
            <ui-button variant="secondary" @click="ssoCancelForm">{{ tr.cancel || 'Cancel' }}</ui-button>
            <p v-if="sso.formError" class="text-xs text-red-500">{{ sso.formError }}</p>
          </div>
        </div>
      </settings-group>

      <settings-group
        v-if="canManageScim && selected"
        :title="tr.scim || 'SCIM provisioning'"
        data-testid="organisation-scim"
      >
        <div class="space-y-2 px-4 py-3">
          <p class="text-xs leading-relaxed text-neutral-500 dark:text-neutral-400">
            {{
              tr.scimHint ||
              'Connect a corporate identity provider to provision Users and Groups. Groups are IdP-authoritative and shown as Synced. Deprovisioning removes workspace access and logs out active sessions.'
            }}
          </p>
          <p class="text-xs text-neutral-500 dark:text-neutral-400">
            {{ tr.scimBaseUrl || 'SCIM base URL' }}:
            <code
              class="break-all rounded bg-neutral-100 px-1.5 py-0.5 text-xs text-neutral-800 dark:bg-neutral-800 dark:text-neutral-200"
              data-testid="scim-base-url"
            >{{ scimBaseUrl }}</code>
          </p>
          <p class="text-xs text-neutral-500 dark:text-neutral-400">
            {{ tr.scimScope || 'Supports Users and Groups. Guests are not managed through SCIM.' }}
          </p>
          <div class="flex flex-wrap items-end gap-2">
            <ui-input
              v-model="scim.name"
              class="min-w-0 flex-1"
              :placeholder="tr.scimTokenName || 'Token name'"
              :aria-label="tr.scimTokenName || 'Token name'"
              data-testid="scim-token-name"
            />
            <ui-button
              variant="primary"
              :disabled="scim.saving || !String(scim.name || '').trim()"
              data-testid="scim-token-create"
              @click="createScimToken"
            >
              {{
                scim.saving
                  ? (tr.creating || 'Creating…')
                  : (tr.generateScimToken || 'Generate token')
              }}
            </ui-button>
          </div>
          <p
            v-if="scim.error"
            class="text-xs text-red-500"
            role="alert"
            data-testid="scim-error"
          >
            {{ scim.error }}
            <button
              v-if="!scim.loaded"
              type="button"
              class="ml-1 font-medium underline underline-offset-2"
              data-testid="scim-retry"
              @click="loadScimTokens"
            >
              {{ tr.retry || 'Try again' }}
            </button>
          </p>
          <div
            v-if="scim.createdToken"
            class="rounded-xl border border-neutral-200 bg-neutral-50 px-3 py-2.5 dark:border-neutral-700 dark:bg-neutral-800/60"
            data-testid="scim-created-token"
          >
            <p class="text-xs font-medium text-neutral-700 dark:text-neutral-300">
              {{ tr.scimTokenOnce || 'Bearer token (shown once)' }}, {{ scim.createdToken.name }}
            </p>
            <div class="mt-1 flex flex-wrap items-center gap-2">
              <code
                class="min-w-0 flex-1 break-all rounded bg-neutral-100 px-2 py-1 text-xs text-neutral-800 dark:bg-neutral-900 dark:text-neutral-200"
                data-testid="scim-created-token-value"
              >{{ scim.createdToken.token }}</code>
              <ui-button
                variant="secondary"
                data-testid="scim-token-copy"
                @click="copyScimToken"
              >
                {{
                  scim.copied
                    ? (tr.copied || 'Copied')
                    : (tr.copy || 'Copy')
                }}
              </ui-button>
            </div>
            <p class="mt-1 text-xs text-neutral-500 dark:text-neutral-400">
              {{ tr.scimTokenOnceHint || 'Copy this token now. It cannot be shown again.' }}
            </p>
          </div>
          <p v-if="scim.loading" class="text-xs text-neutral-500" data-testid="scim-loading">
            {{ tr.loading || 'Loading…' }}
          </p>
          <p
            v-else-if="scim.loaded && !scim.tokens.length"
            class="text-xs text-neutral-500 dark:text-neutral-400"
            data-testid="scim-empty"
          >
            {{ tr.scimNoTokens || 'No SCIM tokens yet.' }}
          </p>
          <div
            v-for="tokenRow in scim.tokens"
            :key="scimTokenId(tokenRow)"
            class="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-neutral-200 px-3 py-2 dark:border-neutral-800"
            data-testid="scim-token-row"
          >
            <div class="min-w-0">
              <p class="truncate text-sm font-medium text-neutral-800 dark:text-neutral-200">
                {{ tokenRow.name || (tr.unnamedToken || 'Unnamed token') }}
              </p>
              <p class="text-xs text-neutral-500 dark:text-neutral-400">
                {{ tr.created || 'Created' }} {{ formatDate(tokenRow.createdAt) }},
                {{ tr.lastUsed || 'Last used' }}
                {{ tokenRow.lastUsedAt ? formatDate(tokenRow.lastUsedAt) : (tr.neverUsed || 'Never') }}
              </p>
            </div>
            <ui-button
              variant="danger"
              :disabled="scim.revokingId === scimTokenId(tokenRow)"
              :data-testid="`scim-token-revoke-${scimTokenId(tokenRow)}`"
              @click="confirmRevokeScimToken(tokenRow)"
            >
              {{ tr.revoke || 'Revoke' }}
            </ui-button>
          </div>
        </div>
      </settings-group>

    </template>

    <div
      v-if="accessSheetOpen"
      class="fixed inset-0 z-[70] flex items-center justify-center bg-black/30 p-4"
      role="dialog"
      aria-modal="true"
      aria-labelledby="access-sheet-title"
      data-testid="access-sheet"
      @click.self="closeAccessSheet"
    >
      <div class="w-full max-w-md rounded-2xl border border-neutral-200 bg-white p-5 shadow-2xl dark:border-neutral-800 dark:bg-neutral-900">
        <h2 id="access-sheet-title" class="mb-3 text-lg font-semibold text-neutral-900 dark:text-neutral-100">
          {{ tr.accessFor || 'Edit access' }}, {{ memberLabel(accessMember) }}
        </h2>
        <ui-input
          v-model="accessSearch"
          class="mb-3"
          prepend-icon="riSearchLine"
          :placeholder="tr.searchWorkspaces || 'Search workspaces'"
          :aria-label="tr.searchWorkspaces || 'Search workspaces'"
          data-testid="access-search"
        />
        <ul class="max-h-64 space-y-1 overflow-auto">
          <li
            v-for="ws in filteredAccessWorkspaces"
            :key="ws.id"
            class="flex items-center gap-3 rounded-lg px-2 py-2"
            data-testid="access-workspace-row"
          >
            <input
              :id="`access-ws-${ws.id}`"
              type="checkbox"
              class="h-4 w-4 rounded border-neutral-300 accent-primary"
              :checked="!!accessDraft[ws.id]"
              :aria-label="ws.label"
              @change="toggleAccessWorkspace(ws.id, $event.target.checked)"
            />
            <label :for="`access-ws-${ws.id}`" class="min-w-0 flex-1 truncate text-sm text-neutral-800 dark:text-neutral-200">
              {{ ws.label }}
            </label>
            <ui-select
              class="w-28"
              :model-value="accessDraft[ws.id] || 'editor'"
              :disabled="!accessDraft[ws.id]"
              :aria-label="`Role for ${ws.label}`"
              @update:model-value="(role) => setAccessRole(ws.id, role)"
            >
              <option value="viewer">{{ wsRoleLabel('viewer') }}</option>
              <option value="editor">{{ wsRoleLabel('editor') }}</option>
              <option value="admin">{{ wsRoleLabel('admin') }}</option>
              <option v-if="isOrgOwner" value="owner">{{ wsRoleLabel('owner') }}</option>
            </ui-select>
          </li>
          <li
            v-if="!filteredAccessWorkspaces.length"
            class="px-2 py-3 text-center text-xs text-neutral-500"
          >
            {{ tr.noWorkspacesFound || 'No workspaces match.' }}
          </li>
        </ul>
        <div
          v-if="canAssignAdminRoles && adminRolesState.roles.length"
          class="mt-3 space-y-1.5"
          data-testid="access-admin-roles"
        >
          <p class="text-xs font-medium text-neutral-700 dark:text-neutral-300">
            {{ tr.adminRoles || 'Admin roles' }}
          </p>
          <div class="flex flex-wrap gap-x-3 gap-y-1.5">
            <label
              v-for="role in adminRolesState.roles"
              :key="role.id || role.slug"
              class="inline-flex items-center gap-1.5 text-xs text-neutral-700 dark:text-neutral-300"
            >
              <input
                type="checkbox"
                class="h-4 w-4 rounded border-neutral-300 accent-primary"
                :checked="accessAdminRoleDraft.includes(adminRoleKey(role))"
                :data-testid="`access-admin-role-${adminRoleKey(role)}`"
                @change="toggleAccessAdminRole(adminRoleKey(role), $event.target.checked)"
              />
              {{ role.name }}
            </label>
          </div>
        </div>
        <p class="mt-3 text-xs text-neutral-500 dark:text-neutral-400">
          Changes apply directly to this member's workspace access. Removing access revokes their membership and key envelopes; the workspace encryption key is not rotated. Adding access grants the workspace and wraps its key for them on refresh.
        </p>
        <p v-if="accessError" class="mt-2 text-xs text-red-500" role="alert" data-testid="access-error">
          {{ accessError }}
        </p>
        <div class="mt-4 flex justify-end gap-2">
          <ui-button variant="secondary" :disabled="accessSaving" @click="closeAccessSheet">
            {{ tr.cancel || 'Cancel' }}
          </ui-button>
          <ui-button variant="primary" :disabled="accessSaving" data-testid="access-save" @click="saveAccessSheet">
            {{ accessSaving ? (tr.saving || 'Saving…') : (tr.save || 'Save') }}
          </ui-button>
        </div>
      </div>
    </div>
  </div>
</template>

<script setup>
import { computed, onMounted, reactive, ref } from 'vue';
import { useRouter } from 'vue-router';
import { useAccountStore } from '@/store/account';
import { useWorkspaceStore } from '@/store/workspace';
import { useTranslations } from '@/composable/useTranslations';
import { useDialog } from '@/lib/dialog';
import { useClipboard } from '@/composable/clipboard';
import { useAccountAvatarUrls } from '@/composable/useAccountAvatarUrls';
import { roleLabel } from '@/utils/roleLabel';
import SettingsGroup from '@/components/settings/SettingsGroup.vue';
import SettingsRow from '@/components/settings/SettingsRow.vue';
import RulesGroup from '@/components/settings/RulesGroup.vue';
import ActivityGroup from '@/components/settings/ActivityGroup.vue';
import IdentityHeader from '@/components/settings/IdentityHeader.vue';
import {
  fetchScopePolicy,
  policyState,
  saveScopePolicy,
} from '@/store/policy';
import {
  getEffectivePolicyValue,
  isRevisionConflict,
  managedPolicyHint,
  policyRestrictionHint,
} from '@/lib/policy-cache';
import {
  getOrganizations,
  getOrganizationMembers,
  getOrganizationInvites,
  getOrganizationSubscription,
  inviteToOrganization,
  revokeOrganizationInvite,
  changeOrganizationMemberRole,
  removeOrganizationMember,
  leaveOrganization,
  getOrganizationWorkspaceAccess,
  grantOrganizationWorkspaceAccess,
  revokeOrganizationWorkspaceAccess,
  getOrganizationActivity,
  setOrganizationWorkspaceDefault,
  getOrganizationAdminRoles,
  createOrganizationAdminRole,
  updateOrganizationAdminRole,
  deleteOrganizationAdminRole,
  setOrganizationMemberAdminRoles,
  listOrganizationScimTokens,
  createOrganizationScimToken,
  deleteOrganizationScimToken,
} from '@/lib/api/organizations';
import {
  listOrganizationSsoConfigs,
  createOrganizationSsoConfig,
  updateOrganizationSsoConfig,
  deleteOrganizationSsoConfig,
} from '@/lib/api/sso';
import {
  getOrganizationImageObjectUrl,
  uploadOrganizationImage,
  deleteOrganizationImage,
} from '@/lib/api/images';
import { prepareImage } from '@/utils/images/prepareImage';
import {
  isOrgAdmin,
  isOrgMembershipAdmin,
  isOrgPeopleAdmin,
  hasOrgManagementAccess,
  orgDisplayName,
  orgHasPermission,
  orgWorkspaceIds,
  isRegularOrgMemberRole,
  ORG_ADMIN_ROLE_PERMISSIONS,
  ORG_BUILTIN_ADMIN_ROLE_PERMISSIONS,
} from '@/utils/organisation';

const HEX_CIPHERTEXT_RE = /^[0-9a-f]{32,}$/i;
const ORG_ROLE_PERMISSION_LABELS = Object.freeze({
  'people.manage': 'People',
  'policies.manage': 'Rules & policies',
  'sso.manage': 'Single sign-on',
  'activity.view': 'Activity log',
  'billing.view': 'Plan & billing',
  'settings.manage': 'Organisation settings',
  'workspaces.manage': 'Workspaces',
});

const accountStore = useAccountStore();
const workspaceStore = useWorkspaceStore();
const router = useRouter();
const { translations } = useTranslations();
const dialog = useDialog();
const tr = computed(() => translations.value?.organisation || {});
const currentUserId = computed(
  () => accountStore.activeAccount?.id || accountStore.profile?.id || null,
);

function fmt(key, params) {
  const raw = tr.value[key] ?? key;
  return Object.entries(params || {}).reduce(
    (text, [name, value]) => text.replace(`{${name}}`, String(value)),
    raw,
  );
}

const organisations = ref([]);
const selectedId = ref(null);
const loaded = ref(false);
const members = ref([]);
const invites = ref([]);
const subscription = ref(null);
const workspaceRoles = ref({});
const orgAccessWorkspaces = ref([]);
const orgImageUrl = ref('');
const orgImageBusy = ref(false);
const orgImageError = ref('');
const { urls: accountAvatarUrls } = useAccountAvatarUrls(
  () => members.value.map((member) => member?.accountId),
  { baseUrl: () => accountStore.serverUrl },
);
const { copyToClipboard } = useClipboard();

const adminRolesState = reactive({
  roles: [],
  loading: false,
  loaded: false,
  error: '',
  saving: false,
  formOpen: false,
  editingId: null,
  formError: '',
});
const adminRoleDraft = reactive({ name: '', permissions: [] });
const workspaceDefaultState = reactive({
  busy: {},
  errors: {},
  conflicts: {},
  overrides: {},
});
const pendingRoleDrafts = reactive({});
const tempExpiryDrafts = reactive({});
const tempErrors = reactive({});
const tempSaving = reactive({});
const scim = reactive({
  tokens: [],
  loading: false,
  loaded: false,
  error: '',
  saving: false,
  name: '',
  createdToken: null,
  copied: false,
  revokingId: null,
});
const accessAdminRoleDraft = ref([]);
const accessAdminRoleBaseline = ref([]);
const inviteRoleDraft = ref('member');
const inviteEmail = ref('');
const inviteDurationDays = ref(30);

const selected = computed(
  () => organisations.value.find((org) => org.id === selectedId.value) || null,
);
const adminRoleDefinitions = computed(() => adminRolesState.roles || []);
function hasOrgPerm(permission) {
  return orgHasPermission(selected.value, permission, adminRoleDefinitions.value);
}
// Owner/admin keep every setting; scoped enterprise roles grant one area each.
const canManageSettings = computed(
  () => isOrgAdmin(selected.value) || hasOrgPerm('settings.manage'),
);
const canManage = computed(() => canManageSettings.value);
const canViewBilling = computed(
  () => isOrgAdmin(selected.value) || hasOrgPerm('billing.view'),
);
const canViewRules = computed(
  () => isOrgAdmin(selected.value) || hasOrgPerm('policies.manage'),
);
const canEditRules = canViewRules;
const canViewActivity = computed(
  () => isOrgAdmin(selected.value) || hasOrgPerm('activity.view'),
);
const canManageWorkspaces = computed(
  () => isOrgAdmin(selected.value) || hasOrgPerm('workspaces.manage'),
);
const canManagePeople = computed(
  () => isOrgPeopleAdmin(selected.value) || hasOrgPerm('people.manage'),
);
const canManageSso = computed(
  () =>
    ssoAvailable.value &&
    (isOrgAdmin(selected.value) || hasOrgPerm('sso.manage')),
);
const canAssignAdminRoles = computed(
  () => isOrgOwner.value && isOrgEnterprise.value,
);
const canAssignTemporary = computed(() => isOrgAdmin(selected.value));
const canManageScim = computed(
  () => isOrgAdmin(selected.value) && isOrgEnterprise.value,
);
const isOrgOwner = computed(
  () => String(selected.value?.role || '').toLowerCase() === 'owner',
);
const isMembershipAdmin = computed(() => isOrgMembershipAdmin(selected.value));
function canAssignTemporaryRole(member) {
  if (!canAssignTemporary.value || !member) return false;
  if (member.role === 'owner') return false;
  if (member.accountId === currentUserId.value) return false;
  return true;
}
function showRoleSelect(member) {
  if (isOrgOwner.value) return member?.role !== 'owner';
  return canAssignTemporaryRole(member);
}
function canEditTemporaryExpiry(member) {
  if (!canAssignTemporaryRole(member)) return false;
  return showTempExpiry(member);
}
const memberHasWorkspaceOwner = (member) =>
  Object.values(workspaceRoles.value?.[member?.accountId] || {}).includes('owner');
function canManageTargetMember(member) {
  if (!member) return false;
  if (isOrgOwner.value) return member.role !== 'owner';
  if (isOrgAdmin(selected.value)) return member.role !== 'owner';
  if (canManagePeople.value) return isRegularOrgMemberRole(member.role);
  return false;
}
function canManageMemberAccess(member) {
  if (!canManageTargetMember(member)) return false;
  if (!isOrgOwner.value && memberHasWorkspaceOwner(member)) return false;
  return true;
}
const accountOrganisations = computed(
  () => accountStore.activeAccount?.organizations || [],
);
const accountWorkspaces = computed(
  () => accountStore.activeAccount?.workspaces || [],
);

function orgLabel(org) {
  return orgDisplayName(org, tr.value.unnamed || 'Organisation');
}

function workspaceLabel(ws, index = 0) {
  const name = typeof ws?.name === 'string' ? ws.name.trim() : '';
  const encrypted =
    typeof ws?.nameEncrypted === 'string' ? ws.nameEncrypted.trim() : '';
  if (name && name !== encrypted && !HEX_CIPHERTEXT_RE.test(name)) return name;
  return `${tr.value.workspace || 'Workspace'} ${index + 1}`;
}

const workspaceRows = computed(() => {
  const org = selected.value;
  if (!org?.id) return [];
  const allowed = orgWorkspaceIds(
    org,
    accountWorkspaces.value,
    workspaceStore.workspaces || [],
  );
  for (const row of orgAccessWorkspaces.value || []) {
    if (row?.id) allowed.add(row.id);
  }
  const merged = new Map();
  const accountOrg = accountOrganisations.value.find((entry) => entry.id === org.id);
  for (const row of [
    ...(org.workspaces || []),
    ...(accountOrg?.workspaces || []),
    ...(orgAccessWorkspaces.value || []),
    ...(workspaceStore.workspaces || []),
  ]) {
    if (!row?.id) continue;
    if (row.local) continue;
    if (!allowed.has(row.id)) continue;
    merged.set(row.id, { ...merged.get(row.id), ...row });
  }
  return [...merged.values()].map((ws, index) => ({
    id: ws.id,
    label: workspaceLabel(ws, index),
    emoji: ws.emoji || '',
    color: ws.color || '',
    memberCount: Number.isFinite(Number(ws.memberCount)) && ws.memberCount !== null
      ? Number(ws.memberCount)
      : null,
    isDefault:
      workspaceDefaultState.overrides[ws.id] !== undefined
        ? workspaceDefaultState.overrides[ws.id] === true
        : ws.isDefault === true,
  }));
});

const orgNameDraft = ref('');
const orgNameError = ref('');
const renamingOrg = ref(false);
const orgNameDirty = computed(
  () =>
    !!selected.value &&
    orgNameDraft.value.trim() !== (selected.value.name || ''),
);
const orgNameManagedHint = computed(() =>
  managedPolicyHint(policyState.effective, 'branding.organizationName'),
);

function syncOrgNameDraft() {
  orgNameDraft.value = selected.value?.name || '';
  orgNameError.value = '';
}

async function saveOrganizationName() {
  const org = selected.value;
  if (!org || renamingOrg.value) return;
  orgNameError.value = '';
  renamingOrg.value = true;
  try {
    const { loadOrCreateIdentity } = await import('@/utils/crypto/identity');
    const identity = await loadOrCreateIdentity();
    const { renameOrganization } = await import('@/lib/organization-names');
    const updated = await renameOrganization(org, orgNameDraft.value, identity, {
      baseUrl: accountStore.serverUrl,
      userId: currentUserId.value,
    });
    organisations.value = organisations.value.map((entry) =>
      entry.id === org.id ? { ...entry, ...updated } : entry,
    );
    orgNameDraft.value = updated.name || orgNameDraft.value.trim();
  } catch (err) {
    orgNameError.value =
      err?.message || tr.value.renameFailed || 'The organisation could not be renamed.';
  } finally {
    renamingOrg.value = false;
  }
}

function wsRoleLabel(role) {
  return roleLabel(role, translations.value);
}
const ORG_ROLE_FALLBACKS = {
  owner: 'Owner',
  admin: 'Admin',
  membership_admin: 'Membership admin',
  temporary_member: 'Temporary member',
  member: 'Member',
};

function deleteReactiveKeys(obj) {
  for (const key of Object.keys(obj)) delete obj[key];
}

function toDateInputValue(value) {
  const date = value instanceof Date ? value : new Date(value);
  if (Number.isNaN(date.getTime())) return '';
  const month = String(date.getMonth() + 1).padStart(2, '0');
  const day = String(date.getDate()).padStart(2, '0');
  return `${date.getFullYear()}-${month}-${day}`;
}

function addDays(date, days) {
  const next = new Date(date);
  next.setDate(next.getDate() + days);
  return next;
}

function formatExpiryDate(value) {
  if (!value) return '';
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return String(value);
  return toDateInputValue(date);
}

function isPastDate(value) {
  if (!value) return false;
  const time = new Date(value).getTime();
  return Number.isFinite(time) && time < Date.now();
}

function inviteExpiryLabel(invite) {
  if (!invite) return '';
  if (invite.expiresAt) {
    const when = formatExpiryDate(invite.expiresAt);
    return `${isPastDate(invite.expiresAt) ? (tr.value.expired || 'Expired') : (tr.value.expires || 'Expires')} ${when}`;
  }
  if (invite.durationDays) {
    return `${tr.value.temporaryDuration || 'Access lasts'} ${invite.durationDays} ${tr.value.days || 'days'} ${tr.value.afterAcceptance || 'after acceptance'}`;
  }
  return '';
}

function rowRole(member) {
  const id = member?.accountId;
  return (id && pendingRoleDrafts[id]) || member?.role || 'member';
}

function showTempExpiry(member) {
  if (!member) return false;
  return (
    rowRole(member) === 'temporary_member' ||
    member.role === 'temporary_member' ||
    Boolean(member.expiresAt)
  );
}

function tempExpiryLabel(member) {
  const id = member?.accountId;
  const draft = id ? tempExpiryDrafts[id] : undefined;
  const value =
    draft !== undefined
      ? draft
      : member?.expiresAt
        ? toDateInputValue(member.expiresAt)
        : '';
  if (!value) return tr.value.noExpiry || 'No expiry';
  const expiry = draft !== undefined ? `${value}T23:59:59` : member.expiresAt;
  const prefix = isPastDate(expiry)
    ? (tr.value.expired || 'Expired')
    : (tr.value.expires || 'Expires');
  return `${prefix} ${formatExpiryDate(expiry)}`;
}

function seedTempDrafts(list = []) {
  deleteReactiveKeys(pendingRoleDrafts);
  deleteReactiveKeys(tempExpiryDrafts);
  deleteReactiveKeys(tempErrors);
  deleteReactiveKeys(tempSaving);
  for (const member of list || []) {
    if (!member?.accountId) continue;
    tempExpiryDrafts[member.accountId] = member.expiresAt
      ? toDateInputValue(member.expiresAt)
      : '';
  }
}
function orgRoleLabel(role) {
  const key = String(role || '').toLowerCase();
  if (!key) return '';
  return (
    translations.value?.teamAdmin?.[key] ||
    ORG_ROLE_FALLBACKS[key] ||
    roleLabel(role, translations.value)
  );
}

function memberLabel(member) {
  return member?.username || tr.value.member || 'Member';
}

function memberWorkspaceAssignments(member) {
  const roles = workspaceRoles.value?.[member?.accountId] || {};
  return workspaceRows.value
    .filter((ws) => roles[ws.id])
    .map((ws) => `${ws.label} (${wsRoleLabel(roles[ws.id])})`);
}

function memberSubtitle(member) {
  const orgRole = orgRoleLabel(member?.role);
  if (member?.role === 'owner') {
    return `${orgRole}, ${tr.value.allWorkspaces || 'All workspaces'}`;
  }
  const assigned = memberWorkspaceAssignments(member);
  if (assigned.length) return `${orgRole}, ${assigned.join(', ')}`;
  return orgRole;
}

const orgPlan = computed(() => {
  const org = selected.value;
  const accountOrg = accountOrganisations.value.find((entry) => entry.id === org?.id);
  const plan =
    subscription.value?.plan ||
    org?.subscription?.plan ||
    accountOrg?.subscription?.plan ||
    '';
  return String(plan).toLowerCase();
});
const ssoAvailable = computed(() =>
  ['team', 'enterprise'].includes(orgPlan.value),
);
const isOrgEnterprise = computed(() => orgPlan.value === 'enterprise');
const permissionOptions = computed(() =>
  ORG_ADMIN_ROLE_PERMISSIONS.map((value) => ({
    value,
    label: ORG_ROLE_PERMISSION_LABELS[value] || value,
  })),
);
const maxTempExpiryDate = computed(() => {
  const date = new Date();
  date.setFullYear(date.getFullYear() + 1);
  return toDateInputValue(date);
});
const scimBaseUrl = computed(() => {
  const org = selected.value;
  if (!org?.id) return '';
  const base = String(
    accountStore.serverUrl ||
      (typeof window !== 'undefined' ? window.location.origin : ''),
  ).replace(/\/+$/, '');
  return `${base}/scim/v2/${org.id}`;
});

const planScopeLabel = computed(() => {
  const plan = String(subscription.value?.plan || '').toLowerCase();
  if (plan === 'enterprise') return 'Organisation';
  if (plan === 'team') return 'Workspace';
  if (['free', 'starter', 'pro', 'personal'].includes(plan)) return 'Account';
  return '';
});

const planLabel = computed(() => {
  const plan = subscription.value?.plan;
  if (!plan) return '—';
  const name = plan.charAt(0).toUpperCase() + plan.slice(1);
  return planScopeLabel.value ? `${name}, ${planScopeLabel.value}` : name;
});

const planDescription = computed(() => {
  const seats = Number(subscription.value?.seats) || 0;
  const base =
    tr.value.planDescription ||
    'Shared by every member and workspace in this organisation.';
  if (!seats) return base;
  return `${base} ${seats} seat${seats === 1 ? '' : 's'}.`;
});

const storageLabel = computed(() => {
  const sub = subscription.value;
  if (!sub) return '';
  const used = `${((sub.storageUsedBytes || 0) / 1024 ** 3).toFixed(1)} GB used`;
  const quotaBytes = sub.storageQuotaBytes;
  if (!quotaBytes || quotaBytes >= Number.MAX_SAFE_INTEGER) return used;
  const quotaGb = quotaBytes / 1024 ** 3;
  const quota = `${Number.isInteger(quotaGb) ? quotaGb.toFixed(0) : quotaGb.toFixed(1)} GB`;
  return `${used} of ${quota}`;
});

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

async function loadOrganisations() {
  try {
    const raw = (await getOrganizations({ baseUrl: accountStore.serverUrl })) || [];
    let identity = null;
    try {
      const { loadOrCreateIdentity } = await import('@/utils/crypto/identity');
      identity = await loadOrCreateIdentity();
    } catch {
      // Names fall back to slug without an identity.
    }
    const { resolveOrganizationNames } = await import('@/lib/organization-names');
    const resolved = await resolveOrganizationNames(raw, identity);
    const merged = resolved.map((org) => {
      const accountOrg = accountOrganisations.value.find((entry) => entry.id === org.id);
      return {
        ...accountOrg,
        ...org,
        workspaces: accountOrg?.workspaces || org.workspaces || [],
        subscription: org.subscription || accountOrg?.subscription,
      };
    });
    organisations.value = merged.filter(
      (org) =>
        hasOrgManagementAccess(org) &&
        orgWorkspaceIds(org, accountWorkspaces.value, workspaceStore.workspaces || [])
          .size > 1,
    );
    const previousSelectedId = selectedId.value;
    if (
      !selectedId.value ||
      !organisations.value.some((org) => org.id === selectedId.value)
    ) {
      const activeOrgId = accountStore.activeOrgId;
      selectedId.value =
        organisations.value.find((org) => org.id === activeOrgId)?.id ||
        organisations.value[0]?.id ||
        null;
    }
    if (selectedId.value !== previousSelectedId) resetCreatedInvite();
    syncOrgNameDraft();
    loaded.value = true;
    await loadSelected();
  } catch (err) {
    organisations.value = [];
    console.warn('[organisation] list failed:', err?.message || err);
  } finally {
    loaded.value = true;
  }
}

async function loadWorkspaceAccess() {
  const org = selected.value;
  if (!org?.id) {
    orgAccessWorkspaces.value = [];
    workspaceRoles.value = {};
    return;
  }
  try {
    const access = await getOrganizationWorkspaceAccess(org.id, {
      baseUrl: accountStore.serverUrl,
    });
    orgAccessWorkspaces.value = Array.isArray(access?.workspaces) ? access.workspaces : [];
    const next = {};
    for (const row of Array.isArray(access?.members) ? access.members : []) {
      const accountId = row?.accountId;
      if (!accountId) continue;
      if (row.adminRoleIds || row.adminRoles) {
        const member = members.value.find((entry) => entry.accountId === accountId);
        if (member && !member.adminRoleIds && !member.adminRoles) {
          member.adminRoleIds = Array.isArray(row.adminRoleIds)
            ? row.adminRoleIds
            : (Array.isArray(row.adminRoles) ? row.adminRoles : []);
        }
      }
      const roles = row?.roles && typeof row.roles === 'object' ? row.roles : {};
      const assigned = {};
      for (const [workspaceId, role] of Object.entries(roles)) {
        if (role) assigned[workspaceId] = role;
      }
      next[accountId] = assigned;
    }
    workspaceRoles.value = next;
  } catch (err) {
    console.warn('[organisation] workspace access failed:', err?.message || err);
    workspaceRoles.value = {};
  }
}

async function loadOrgImage({ force = false } = {}) {
  const org = selected.value;
  if (!org?.id || !accountStore.isAuthenticated && !accountStore.profile?.id) {
    orgImageUrl.value = '';
    return;
  }
  try {
    const url = await getOrganizationImageObjectUrl(org.id, {
      baseUrl: accountStore.serverUrl,
      accountId: currentUserId.value,
      force,
    });
    orgImageUrl.value = url || '';
  } catch {
    orgImageUrl.value = '';
  }
}

async function applyOrgImageFile(file) {
  const org = selected.value;
  if (!org?.id || !file) return;
  orgImageBusy.value = true;
  orgImageError.value = '';
  try {
    const { blob } = await prepareImage(file);
    await uploadOrganizationImage(org.id, blob, {
      baseUrl: accountStore.serverUrl,
    });
    await loadOrgImage({ force: true });
  } catch (err) {
    orgImageError.value = err?.message || 'Could not update the organisation image.';
  } finally {
    orgImageBusy.value = false;
  }
}

function handleOrgImageChange(file) {
  void applyOrgImageFile(file);
}

async function removeOrgImage() {
  const org = selected.value;
  if (!org?.id || orgImageBusy.value) return;
  orgImageBusy.value = true;
  orgImageError.value = '';
  try {
    await deleteOrganizationImage(org.id, {
      baseUrl: accountStore.serverUrl,
    });
    await loadOrgImage({ force: true });
  } catch (err) {
    orgImageError.value = err?.message || 'Could not remove the organisation image.';
  } finally {
    orgImageBusy.value = false;
  }
}

async function refreshCloudAfterAccessChange() {
  try {
    const { useCloudWorkspaces } = await import('@/composable/useCloudWorkspaces');
    const cloud = useCloudWorkspaces();
    await cloud.fetchWorkspaces?.();
    await cloud.autoProvisionPendingKeys?.();
  } catch (err) {
    console.warn('[organisation] cloud refresh after access change failed:', err?.message || err);
  }
  try {
    await workspaceStore.retrieve?.();
  } catch {
    // Best-effort local list refresh; access already changed server-side.
  }
}

async function loadSelected() {
  const org = selected.value;
  members.value = [];
  invites.value = [];
  subscription.value = null;
  workspaceRoles.value = {};
  orgAccessWorkspaces.value = [];
  orgImageUrl.value = '';
  orgImageError.value = '';
  resetActivity();
  sso.configs = [];
  resetCreationPolicy();
  resetAdminRoles();
  resetScim();
  resetWorkspaceDefaults();
  seedTempDrafts([]);
  if (!org) return;
  const baseUrl = accountStore.serverUrl;
  try {
    members.value = (await getOrganizationMembers(org.id, { baseUrl })) || [];
  } catch (err) {
    console.warn('[organisation] members failed:', err?.message || err);
  }
  const selfMember = members.value.find(
    (member) => member?.accountId === currentUserId.value,
  );
  if (selfMember && Array.isArray(selfMember.adminRoleIds)) {
    org.adminRoleIds = [...selfMember.adminRoleIds];
  }
  seedTempDrafts(members.value);
  try {
    subscription.value = await getOrganizationSubscription(org.id, { baseUrl });
  } catch {
    // Personal/no-subscription organisations hide the plan group.
  }
  if (canManagePeople.value) {
    await loadInvites();
    await loadWorkspaceAccess();
  }
  await loadCreationPolicy();
  await loadOrgImage();
  if (canManageSso.value) await loadSsoConfigs();
  if (canAssignAdminRoles.value) await loadAdminRoles();
  if (canManageScim.value) await loadScimTokens();
}

async function loadInvites() {
  const org = selected.value;
  if (!org?.id) {
    invites.value = [];
    return;
  }
  try {
    invites.value = (await getOrganizationInvites(org.id, {
      baseUrl: accountStore.serverUrl,
    })) || [];
  } catch (err) {
    console.warn('[organisation] invites failed:', err?.message || err);
  }
}

function selectOrganisation(orgId) {
  if (!orgId || orgId === selectedId.value) return;
  selectedId.value = orgId;
  resetCreatedInvite();
  syncOrgNameDraft();
  void loadSelected();
}

const inviting = ref(false);
const inviteError = ref('');
const createdInviteResult = ref(null);
const createdInvites = ref({});

const createdInviteValue = computed(
  () => createdInviteResult.value?.inviteUrl || createdInviteResult.value?.token || '',
);
const createdInviteHint = computed(() =>
  createdInviteResult.value?.inviteUrl
    ? tr.value.inviteLinkHint || 'Share this link with the person you want to invite.'
    : tr.value.inviteTokenHint ||
      'This token is shown once. Share it with the person you want to invite; anyone with it can join this organisation.',
);
const pendingInvites = computed(() => {
  const byKey = new Map();
  for (const invite of invites.value || []) {
    if (!invite) continue;
    const key =
      invite.id ||
      `${invite.role || ''}:${invite.expiresAt || ''}:${invite.createdAt || ''}`;
    byKey.set(key, { ...invite, _key: key });
  }
  for (const [id, entry] of Object.entries(createdInvites.value)) {
    if (!entry?.invite || byKey.has(id)) continue;
    byKey.set(id, { ...entry.invite, id: entry.invite.id || id, _key: id });
  }
  return [...byKey.values()];
});

function inviteTokenFor(invite) {
  const key = invite?.id || invite?._key;
  return (key && createdInvites.value[key]?.token) || '';
}

function resetCreatedInvite() {
  createdInviteResult.value = null;
  createdInvites.value = {};
  inviteError.value = '';
  inviteRoleDraft.value = 'member';
  inviteDurationDays.value = 30;
}

async function copyCreatedInvite() {
  if (!createdInviteValue.value) return;
  try {
    await copyToClipboard(createdInviteValue.value);
  } catch {
    // Selecting the visible token still works when clipboard access is denied.
  }
}

async function sendInvite() {
  const org = selected.value;
  if (!org || inviting.value) return;
  const role = canAssignTemporary.value ? inviteRoleDraft.value : 'member';
  let durationDays;
  if (role === 'temporary_member') {
    const days = Number(inviteDurationDays.value);
    if (!Number.isInteger(days) || days < 1 || days > 365) {
      inviteError.value =
        tr.value.inviteDurationError ||
        'Temporary access must last between 1 and 365 days.';
      return;
    }
    durationDays = days;
  }
  const payload = {
    role,
    requireApproval: inviteApprovalRequired.value,
  };
  const email = inviteEmail.value.trim();
  if (email) payload.email = email;
  if (role === 'temporary_member') payload.durationDays = durationDays;
  inviting.value = true;
  inviteError.value = '';
  try {
    const created = await inviteToOrganization(
      org.id,
      payload,
      { baseUrl: accountStore.serverUrl },
    );
    const token = created?.token || '';
    const inviteUrl = created?.inviteUrl || '';
    if (!token && !inviteUrl) {
      throw new Error('The server did not return an invite token.');
    }
    const inviteSource = created?.invite || created;
    const invite =
      inviteSource && (inviteSource.id || inviteSource.role)
        ? {
            id: inviteSource.id,
            role: inviteSource.role,
            requireApproval: inviteSource.requireApproval,
            maxUses: inviteSource.maxUses,
            usedCount: inviteSource.usedCount,
            expiresAt: inviteSource.expiresAt,
            createdAt: inviteSource.createdAt,
            durationDays: inviteSource.durationDays,
          }
        : null;
    createdInviteResult.value = { invite, token, inviteUrl };
    if (invite?.id) {
      createdInvites.value = {
        ...createdInvites.value,
        [invite.id]: { invite, token, inviteUrl },
      };
    }
    await loadInvites();
  } catch (err) {
    inviteError.value =
      err?.message || tr.value.inviteFailed || 'Could not create an invite.';
  } finally {
    inviting.value = false;
  }
}

function confirmRevoke(invite) {
  const org = selected.value;
  const token = inviteTokenFor(invite);
  if (!org || !token) return;
  dialog.confirm({
    title: tr.value.revokeTitle || 'Revoke this invite?',
    body:
      tr.value.revokeBody ||
      'The link stops working. Anyone who already joined keeps their membership.',
    okText: tr.value.revoke || 'Revoke',
    okVariant: 'danger',
    onConfirm: async () => {
      try {
        await revokeOrganizationInvite(org.id, token, {
          baseUrl: accountStore.serverUrl,
        });
        const key = invite?.id || invite?._key;
        if (key) {
          const next = { ...createdInvites.value };
          delete next[key];
          createdInvites.value = next;
          if (createdInviteResult.value?.invite?.id === key) {
            createdInviteResult.value = null;
          }
        }
        await loadInvites();
      } catch (err) {
        dialog.alert({
          title: tr.value.revokeFailed || 'Could not revoke',
          body: err?.message || 'Nothing was changed.',
        });
      }
    },
  });
}

function changeRole(member, role) {
  const org = selected.value;
  if (!org || !role || role === member.role) return;
  if (!isOrgOwner.value) return;
  if (role === 'temporary_member') {
    stageTemporaryRole(member);
    return;
  }
  if (role === 'membership_admin' && !isOrgEnterprise.value) {
    dialog.alert({
      title: tr.value.roleFailed || 'Could not change the role',
      body: 'Membership admin is available only on the Enterprise plan.',
    });
    return;
  }
  dialog.confirm({
    title: tr.value.roleTitle || 'Change this role?',
    body:
      tr.value.roleBody ||
      'An admin manages members and invites; a member only reads and writes the workspaces they were given.',
    okText: tr.value.change || 'Change',
    onConfirm: async () => {
      try {
        await changeOrganizationMemberRole(org.id, member.accountId, role, {
          baseUrl: accountStore.serverUrl,
        });
        await loadSelected();
      } catch (err) {
        dialog.alert({
          title: tr.value.roleFailed || 'Could not change the role',
          body: err?.message || 'Nothing was changed.',
        });
      }
    },
  });
}

function stageTemporaryRole(member) {
  const id = member?.accountId;
  if (!canAssignTemporaryRole(member)) return;
  pendingRoleDrafts[id] = 'temporary_member';
  tempErrors[id] = '';
  tempExpiryDrafts[id] = member.expiresAt
    ? toDateInputValue(member.expiresAt)
    : toDateInputValue(addDays(new Date(), 30));
}

function clearTempDraft(id) {
  if (!id) return;
  delete pendingRoleDrafts[id];
  delete tempErrors[id];
  delete tempExpiryDrafts[id];
}

function onRoleSelect(member, role) {
  if (!member || !role) return;
  if (role === 'temporary_member') {
    stageTemporaryRole(member);
    return;
  }
  if (!isOrgOwner.value) {
    if (role === member.role) clearTempDraft(member.accountId);
    return;
  }
  clearTempDraft(member.accountId);
  if (role !== member.role) changeRole(member, role);
}

async function saveTemporaryMember(member) {
  const org = selected.value;
  const id = member?.accountId;
  if (!org?.id || !member || !id || !canAssignTemporaryRole(member) || tempSaving[id]) return;
  const role =
    rowRole(member) === 'temporary_member' ? 'temporary_member' : member.role;
  const value = String(tempExpiryDrafts[id] ?? '').trim();
  if (!value) {
    tempErrors[id] = tr.value.expiryRequired || 'Choose an expiry date.';
    return;
  }
  if (value > maxTempExpiryDate.value) {
    tempErrors[id] =
      tr.value.expiryMax || 'Temporary access can last at most one year.';
    return;
  }
  const expiry = new Date(`${value}T23:59:59`);
  if (Number.isNaN(expiry.getTime())) {
    tempErrors[id] = tr.value.expiryInvalid || 'Enter a valid expiry date.';
    return;
  }
  if (expiry.getTime() < Date.now()) {
    tempErrors[id] =
      tr.value.expiryFuture || 'Choose an expiry date in the future.';
    return;
  }
  tempSaving[id] = true;
  tempErrors[id] = '';
  try {
    await changeOrganizationMemberRole(org.id, id, role, {
      baseUrl: accountStore.serverUrl,
      expiresAt: expiry.toISOString(),
    });
    await loadSelected();
  } catch (err) {
    tempErrors[id] =
      err?.message || tr.value.tempSaveFailed || 'Could not save temporary access.';
  } finally {
    tempSaving[id] = false;
  }
}

function confirmRemove(member) {
  const org = selected.value;
  if (!org) return;
  dialog.confirm({
    title: tr.value.removeTitle || 'Remove this member?',
    body:
      tr.value.removeBody ||
      'Removes them from every workspace in this organisation and deletes their key envelopes. They keep the notes already on their device, but nothing more syncs.',
    okText: tr.value.remove || 'Remove',
    okVariant: 'danger',
    onConfirm: async () => {
      try {
        await removeOrganizationMember(org.id, member.accountId, {
          baseUrl: accountStore.serverUrl,
        });
        await loadSelected();
      } catch (err) {
        dialog.alert({
          title: tr.value.removeFailed || 'Could not remove the member',
          body: err?.message || 'Nothing was changed.',
        });
      }
    },
  });
}

function confirmLeave() {
  const org = selected.value;
  if (!org) return;
  dialog.confirm({
    title: tr.value.leaveTitle || 'Leave this organisation?',
    body:
      tr.value.leaveBody ||
      'You lose its workspaces and your key envelopes for them. The notes already on this device stay, but stop syncing.',
    okText: tr.value.leave || 'Leave',
    okVariant: 'danger',
    onConfirm: async () => {
      try {
        await leaveOrganization(org.id, { baseUrl: accountStore.serverUrl });
        await loadOrganisations();
      } catch (err) {
        dialog.alert({
          title: tr.value.leaveFailed || 'Could not leave',
          body: err?.message || 'Nothing was changed.',
        });
      }
    },
  });
}

async function openWorkspace(workspaceId) {
  try {
    const { switchAccount } = await import('@/composable/useAccountAuth');
    await switchAccount({
      accountId: accountStore.activeAccountId || accountStore.activeAccount?.id,
      workspaceId,
    });
    router.push('/settings/workspace');
  } catch (err) {
    dialog.alert({
      title: tr.value.openFailed || 'Could not open workspace',
      body: err?.message || 'Nothing was changed.',
    });
  }
}

// Access sheet
const accessSheetOpen = ref(false);
const accessMember = ref(null);
const accessSearch = ref('');
const accessDraft = reactive({});
const accessSaving = ref(false);
const accessError = ref('');

const filteredAccessWorkspaces = computed(() => {
  const query = accessSearch.value.trim().toLowerCase();
  if (!query) return workspaceRows.value;
  return workspaceRows.value.filter((ws) =>
    ws.label.toLowerCase().includes(query),
  );
});

function assignedAdminRoleIds(member) {
  const raw =
    member?.adminRoleIds ??
    member?.assignedAdminRoleIds ??
    member?.adminRoles ??
    [];
  if (!Array.isArray(raw)) return [];
  return raw
    .map((entry) =>
      typeof entry === 'string' ? entry : entry?.id || entry?.slug || '',
    )
    .filter(Boolean);
}

function adminRoleKey(role) {
  return role?.id || role?.slug || '';
}

function toggleAccessAdminRole(roleId, checked) {
  const next = new Set(accessAdminRoleDraft.value);
  if (checked) next.add(roleId);
  else next.delete(roleId);
  accessAdminRoleDraft.value = [...next];
}

function openAccessSheet(member) {
  if (!canManageMemberAccess(member)) return;
  accessMember.value = member;
  accessSearch.value = '';
  accessError.value = '';
  for (const key of Object.keys(accessDraft)) delete accessDraft[key];
  const roles = workspaceRoles.value?.[member.accountId] || {};
  for (const ws of workspaceRows.value) {
    accessDraft[ws.id] = roles[ws.id] || '';
  }
  const assigned = assignedAdminRoleIds(member);
  accessAdminRoleDraft.value = [...assigned];
  accessAdminRoleBaseline.value = [...assigned];
  accessSheetOpen.value = true;
}

function closeAccessSheet() {
  accessSheetOpen.value = false;
  accessMember.value = null;
  accessError.value = '';
}

function toggleAccessWorkspace(workspaceId, checked) {
  accessDraft[workspaceId] = checked
    ? accessDraft[workspaceId] || 'editor'
    : '';
}

function setAccessRole(workspaceId, role) {
  if (!accessDraft[workspaceId]) return;
  if (role === 'owner' && !isOrgOwner.value) return;
  accessDraft[workspaceId] = role;
}

async function saveAccessSheet() {
  const member = accessMember.value;
  const org = selected.value;
  if (!member || !org || accessSaving.value) return;
  accessSaving.value = true;
  accessError.value = '';
  const errors = [];
  let workspaceChanged = false;
  let adminRolesChanged = false;
  for (const ws of workspaceRows.value) {
    const before = workspaceRoles.value?.[member.accountId]?.[ws.id] || '';
    const after = accessDraft[ws.id] || '';
    if (before === after) continue;
    if (!isOrgOwner.value && (before === 'owner' || after === 'owner')) {
      errors.push(
        `${ws.label}: ${tr.value.ownerOnly || 'Only an organisation owner can manage workspace owners.'}`,
      );
      continue;
    }
    try {
      if (!after) {
        await revokeOrganizationWorkspaceAccess(org.id, ws.id, member.accountId, {
          baseUrl: accountStore.serverUrl,
        });
      } else {
        await grantOrganizationWorkspaceAccess(org.id, ws.id, member.accountId, after, {
          baseUrl: accountStore.serverUrl,
        });
      }
      workspaceChanged = true;
    } catch (err) {
      errors.push(`${ws.label}: ${err?.message || 'Could not save access.'}`);
    }
  }
  if (canAssignAdminRoles.value) {
    const before = [...accessAdminRoleBaseline.value].sort().join('|');
    const after = [...accessAdminRoleDraft.value].sort().join('|');
    if (before !== after) {
      try {
        await setOrganizationMemberAdminRoles(
          org.id,
          member.accountId,
          accessAdminRoleDraft.value,
          { baseUrl: accountStore.serverUrl },
        );
        adminRolesChanged = true;
        member.adminRoleIds = [...accessAdminRoleDraft.value];
      } catch (err) {
        errors.push(err?.message || 'Could not save admin roles.');
      }
    }
  }
  if (workspaceChanged) {
    await loadWorkspaceAccess();
    await refreshCloudAfterAccessChange();
  }
  if (adminRolesChanged && !workspaceChanged) {
    await loadWorkspaceAccess().catch(() => {});
  }
  if (errors.length) {
    accessError.value = errors.join(' ');
    accessSaving.value = false;
    return;
  }
  accessSheetOpen.value = false;
  accessSaving.value = false;
}

// Activity
const activityLogs = ref([]);
const activityLoading = ref(false);
const activityLoaded = ref(false);
const activityError = ref('');
const activityPartial = ref(null);
const activityWorkspaces = computed(() =>
  workspaceRows.value.map((ws) => ({ id: ws.id, label: ws.label })),
);
const activityNotice = computed(() => {
  const failure = activityPartial.value;
  if (!failure) return '';
  const missing = failure.total - failure.included;
  const base = `Showing activity from ${failure.included} of ${failure.total} workspaces. ${missing} could not be loaded.`;
  return failure.message ? `${base} ${failure.message}` : base;
});

function resetActivity() {
  activityLogs.value = [];
  activityLoaded.value = false;
  activityError.value = '';
  activityPartial.value = null;
  activityLoading.value = false;
}

function workspaceNameFor(workspaceId) {
  return workspaceRows.value.find((ws) => ws.id === workspaceId)?.label || '';
}

function decorateLog(log, label) {
  if (!log || typeof log !== 'object' || !label) return log;
  let meta = {};
  if (log.metadata && typeof log.metadata === 'object' && !Array.isArray(log.metadata)) {
    meta = log.metadata;
  } else if (typeof log.metadata === 'string' && log.metadata.trim().startsWith('{')) {
    try {
      meta = JSON.parse(log.metadata) || {};
    } catch {
      meta = {};
    }
  }
  return { ...log, metadata: { ...meta, workspaceName: label } };
}

function safeWorkspaceFallback(value) {
  const name = typeof value === 'string' ? value.trim() : '';
  if (!name || HEX_CIPHERTEXT_RE.test(name)) return '';
  return name;
}

async function loadActivity() {
  const org = selected.value;
  if (!org || activityLoading.value) return;
  activityLoading.value = true;
  activityError.value = '';
  activityPartial.value = null;
  activityLogs.value = [];
  activityLoaded.value = false;
  try {
    const res = await getOrganizationActivity(org.id, {
      baseUrl: accountStore.serverUrl,
    });
    activityLogs.value = (Array.isArray(res?.activity) ? res.activity : []).map((log) => {
      const workspaceId = log?.workspaceId || log?.metadata?.workspaceId;
      const label =
        workspaceNameFor(workspaceId) ||
        safeWorkspaceFallback(log?.metadata?.workspaceName) ||
        safeWorkspaceFallback(log?.workspaceName);
      return decorateLog(log, label);
    });
    activityLoaded.value = true;
  } catch (err) {
    activityLogs.value = [];
    activityLoaded.value = false;
    activityError.value =
      err?.message || tr.value.activityLoadFailed || 'Failed to load organisation activity.';
  } finally {
    activityLoading.value = false;
  }
}

// Organisation workspace-creation restriction (workspace.limitCreationToOwners).
const creationPolicy = reactive({
  loading: false,
  saving: false,
  loaded: false,
  policy: {},
  locked: {},
  revision: 0,
  saved: false,
  conflict: false,
  error: '',
});
const creationLimited = computed(
  () => creationPolicy.policy['workspace.limitCreationToOwners'] === true,
);

function resetCreationPolicy() {
  creationPolicy.loading = false;
  creationPolicy.saving = false;
  creationPolicy.loaded = false;
  creationPolicy.policy = {};
  creationPolicy.locked = {};
  creationPolicy.revision = 0;
  creationPolicy.saved = false;
  creationPolicy.conflict = false;
  creationPolicy.error = '';
}

async function loadCreationPolicy() {
  const org = selected.value;
  if (!org?.id) return;
  const orgId = org.id;
  creationPolicy.loading = true;
  creationPolicy.error = '';
  creationPolicy.conflict = false;
  creationPolicy.saved = false;
  try {
    const data = await fetchScopePolicy('organization', orgId, {
      baseUrl: accountStore.serverUrl,
      accountId: accountStore.activeAccountId || accountStore.activeAccount?.id || currentUserId.value,
    });
    if (selected.value?.id !== orgId) return;
    creationPolicy.policy = { ...data?.policy };
    creationPolicy.locked = { ...data?.locked };
    creationPolicy.revision = Number.isFinite(data?.revision) ? data.revision : 0;
    creationPolicy.loaded = true;
  } catch (err) {
    if (selected.value?.id !== orgId) return;
    creationPolicy.error =
      err?.message || 'Could not load the workspace creation setting.';
  } finally {
    if (selected.value?.id === orgId) creationPolicy.loading = false;
  }
}

async function toggleCreationLimit(value) {
  const org = selected.value;
  if (!org?.id || !canManage.value || creationPolicy.saving || !creationPolicy.loaded) return;
  const nextValue = value === true;
  const orgId = org.id;
  creationPolicy.saving = true;
  creationPolicy.error = '';
  creationPolicy.conflict = false;
  creationPolicy.saved = false;
  try {
    const stored = policyState.org;
    const useStored =
      stored &&
      stored.revision >= creationPolicy.revision &&
      stored.policy &&
      Object.keys(stored.policy).length > 0;
    const basePolicy = useStored ? stored.policy : creationPolicy.policy;
    const baseLocked = useStored ? stored.locked : creationPolicy.locked;
    const baseRevision = useStored
      ? stored.revision
      : creationPolicy.revision;
    const policy = {
      ...basePolicy,
      'workspace.limitCreationToOwners': nextValue,
    };
    const locked = { ...baseLocked };
    const data = await saveScopePolicy('organization', orgId, {
      policy,
      locked,
      revision: baseRevision,
      baseUrl: accountStore.serverUrl,
      accountId: accountStore.activeAccountId || accountStore.activeAccount?.id || currentUserId.value,
      orgId,
      workspaceId: accountStore.activeWorkspaceId ?? null,
    });
    if (selected.value?.id !== orgId) return;
    creationPolicy.policy = { ...(data?.policy || policy) };
    creationPolicy.locked = { ...(data?.locked || locked) };
    creationPolicy.revision = Number.isFinite(data?.revision)
      ? data.revision
      : creationPolicy.revision + 1;
    creationPolicy.saved = true;
  } catch (err) {
    if (selected.value?.id !== orgId) return;
    if (isRevisionConflict(err)) creationPolicy.conflict = true;
    else {
      creationPolicy.error =
        err?.message || 'Could not save the workspace creation setting.';
    }
  } finally {
    if (selected.value?.id === orgId) creationPolicy.saving = false;
  }
}

// SSO is organisation-scoped on the server; never borrow a workspace id.
const ssoPolicyHint = computed(() => {
  const entry = policyState.effective?.['security.requireSso'];
  if (!entry || entry.value !== true) return '';
  const hint = managedPolicyHint(policyState.effective, 'security.requireSso');
  return hint
    ? `${hint}: single sign-on is required.`
    : 'Single sign-on is required.';
});
const sso = reactive({
  configs: [],
  loading: false,
  showForm: false,
  editingId: null,
  saving: false,
  formError: '',
  hasIdpCert: false,
  hasSpPrivateKey: false,
  form: {
    protocol: 'saml',
    slug: '',
    idpEntityId: '',
    idpSsoUrl: '',
    idpCert: '',
    spCert: '',
    spPrivateKey: '',
    oidcIssuer: '',
    oidcClientId: '',
    oidcClientSecret: '',
    allowedEmailDomains: '',
  },
});
function resetSsoForm() {
  sso.showForm = false;
  sso.editingId = null;
  sso.formError = '';
  sso.hasIdpCert = false;
  sso.hasSpPrivateKey = false;
  Object.assign(sso.form, {
    protocol: 'saml',
    slug: '',
    idpEntityId: '',
    idpSsoUrl: '',
    idpCert: '',
    spCert: '',
    spPrivateKey: '',
    oidcIssuer: '',
    oidcClientId: '',
    oidcClientSecret: '',
    allowedEmailDomains: '',
  });
}
async function loadSsoConfigs() {
  const orgId = selected.value?.id;
  if (!orgId) return;
  sso.loading = true;
  try {
    sso.configs =
      (await listOrganizationSsoConfigs(orgId, { baseUrl: accountStore.serverUrl })) || [];
  } catch (err) {
    console.error('[sso] load failed:', err);
  } finally {
    sso.loading = false;
  }
}
function ssoLoginUrl(cfg) {
  const host = accountStore.serverUrl || window.location.origin;
  return `${host}/auth/sso/${cfg.slug}/login`;
}
function ssoEditConfig(cfg) {
  sso.editingId = cfg.id;
  sso.hasIdpCert = Boolean(cfg.hasIdpCert);
  sso.hasSpPrivateKey = Boolean(cfg.hasSpPrivateKey);
  Object.assign(sso.form, {
    protocol: cfg.protocol,
    slug: cfg.slug,
    idpEntityId: cfg.idpEntityId || '',
    idpSsoUrl: cfg.idpSsoUrl || '',
    idpCert: '',
    spCert: '',
    spPrivateKey: '',
    oidcIssuer: cfg.oidcIssuer || '',
    oidcClientId: cfg.oidcClientId || '',
    oidcClientSecret: '',
    allowedEmailDomains: cfg.allowedEmailDomains || '',
  });
  sso.showForm = true;
}
function ssoCancelForm() {
  resetSsoForm();
}
function ssoToggleForm() {
  if (sso.showForm) {
    resetSsoForm();
    return;
  }
  resetSsoForm();
  sso.showForm = true;
}
async function ssoSaveConfig() {
  sso.formError = '';
  const orgId = selected.value?.id;
  if (!sso.form.slug) {
    sso.formError = 'Slug is required.';
    return;
  }
  if (!orgId) {
    sso.formError = 'No organisation is selected for SSO.';
    return;
  }
  sso.saving = true;
  try {
    const payload = { ...sso.form };
    Object.keys(payload).forEach((key) => {
      if (key === 'allowedEmailDomains' && sso.editingId) return;
      if (payload[key] === '' || payload[key] === null) delete payload[key];
    });
    if (sso.editingId) {
      await updateOrganizationSsoConfig(orgId, sso.editingId, payload, {
        baseUrl: accountStore.serverUrl,
      });
    } else {
      await createOrganizationSsoConfig(orgId, payload, {
        baseUrl: accountStore.serverUrl,
      });
    }
    resetSsoForm();
    await loadSsoConfigs();
  } catch (err) {
    sso.formError = err?.message || 'Failed to save SSO config.';
  } finally {
    sso.saving = false;
  }
}
function ssoRemoveConfig(cfg) {
  const orgId = selected.value?.id;
  if (!orgId) return;
  dialog.confirm({
    title: `Delete SSO config "${cfg.slug}"?`,
    body: 'Members will lose SSO login access.',
    icon: 'riDeleteBin6Line',
    okText: tr.value.delete || 'Delete',
    cancelText: translations.value?.dialog?.cancel || 'Cancel',
    okVariant: 'danger',
    onConfirm: async () => {
      try {
        await deleteOrganizationSsoConfig(orgId, cfg.id, {
          baseUrl: accountStore.serverUrl,
        });
        await loadSsoConfigs();
      } catch (err) {
        console.error('[sso] delete failed:', err);
      }
    },
  });
}

// Scoped admin roles (owner-only, Enterprise)
function resetAdminRoles() {
  adminRolesState.roles = [];
  adminRolesState.loading = false;
  adminRolesState.loaded = false;
  adminRolesState.error = '';
  adminRolesState.saving = false;
  adminRolesState.formOpen = false;
  adminRolesState.editingId = null;
  adminRolesState.formError = '';
  adminRoleDraft.name = '';
  adminRoleDraft.permissions = [];
}

async function loadAdminRoles() {
  const org = selected.value;
  if (!org?.id || adminRolesState.loading) return;
  const orgId = org.id;
  adminRolesState.loading = true;
  adminRolesState.error = '';
  try {
    const roles = await getOrganizationAdminRoles(orgId, {
      baseUrl: accountStore.serverUrl,
    });
    if (selected.value?.id !== orgId) return;
    adminRolesState.roles = Array.isArray(roles) ? roles : [];
    adminRolesState.loaded = true;
  } catch (err) {
    if (selected.value?.id !== orgId) return;
    adminRolesState.error =
      err?.message || tr.value.adminRolesLoadFailed || 'Could not load admin roles.';
  } finally {
    if (selected.value?.id === orgId) adminRolesState.loading = false;
  }
}

function rolePermissionList(role) {
  const raw = role?.permissions;
  if (Array.isArray(raw)) {
    return raw.filter((entry) => typeof entry === 'string');
  }
  if (raw && typeof raw === 'object') {
    return Object.keys(raw).filter((key) => raw[key] === true);
  }
  const slug = String(role?.slug || role?.id || '')
    .toLowerCase()
    .replace(/^builtin[:_/-]/, '');
  return [...(ORG_BUILTIN_ADMIN_ROLE_PERMISSIONS[slug] || [])];
}

function rolePermissionLabels(role) {
  const permissions = rolePermissionList(role);
  if (!permissions.length) return tr.value.noPermissions || 'No permissions';
  return permissions
    .map((permission) => ORG_ROLE_PERMISSION_LABELS[permission] || permission)
    .join(', ');
}

function openCreateAdminRole() {
  adminRolesState.editingId = null;
  adminRolesState.formError = '';
  adminRoleDraft.name = '';
  adminRoleDraft.permissions = [];
  adminRolesState.formOpen = true;
}

function editAdminRole(role) {
  if (!role || role.builtin) return;
  adminRolesState.editingId = adminRoleKey(role);
  adminRolesState.formError = '';
  adminRoleDraft.name = role.name || '';
  adminRoleDraft.permissions = rolePermissionList(role);
  adminRolesState.formOpen = true;
}

function cancelAdminRoleForm() {
  adminRolesState.formOpen = false;
  adminRolesState.editingId = null;
  adminRolesState.formError = '';
  adminRoleDraft.name = '';
  adminRoleDraft.permissions = [];
}

async function saveAdminRole() {
  const org = selected.value;
  if (!org?.id || adminRolesState.saving || !canAssignAdminRoles.value) return;
  const name = String(adminRoleDraft.name || '').trim();
  const permissions = [...new Set(adminRoleDraft.permissions || [])];
  if (!name) {
    adminRolesState.formError = tr.value.adminRoleNameRequired || 'Enter a role name.';
    return;
  }
  if (!permissions.length) {
    adminRolesState.formError =
      tr.value.adminRolePermissionsRequired || 'Choose at least one permission.';
    return;
  }
  adminRolesState.saving = true;
  adminRolesState.formError = '';
  try {
    const options = { baseUrl: accountStore.serverUrl };
    if (adminRolesState.editingId) {
      await updateOrganizationAdminRole(
        org.id,
        adminRolesState.editingId,
        { name, permissions },
        options,
      );
    } else {
      await createOrganizationAdminRole(org.id, { name, permissions }, options);
    }
    cancelAdminRoleForm();
    await loadAdminRoles();
  } catch (err) {
    adminRolesState.formError =
      err?.message || tr.value.adminRoleSaveFailed || 'Could not save the admin role.';
  } finally {
    adminRolesState.saving = false;
  }
}

function confirmDeleteAdminRole(role) {
  const org = selected.value;
  if (!org?.id || !role || role.builtin || !canAssignAdminRoles.value) return;
  const roleId = adminRoleKey(role);
  if (!roleId) return;
  dialog.confirm({
    title: tr.value.deleteAdminRoleTitle
      ? fmt('deleteAdminRoleTitle', { name: role.name || roleId })
      : `Delete admin role "${role.name || roleId}"?`,
    body:
      tr.value.deleteAdminRoleBody ||
      'Members assigned to this role lose its permissions. Custom role definitions cannot be recovered.',
    okText: tr.value.delete || 'Delete',
    okVariant: 'danger',
    onConfirm: async () => {
      try {
        await deleteOrganizationAdminRole(org.id, roleId, {
          baseUrl: accountStore.serverUrl,
        });
        await loadAdminRoles();
      } catch (err) {
        dialog.alert({
          title: tr.value.adminRoleDeleteFailed || 'Could not delete the admin role',
          body: err?.message || 'Nothing was changed.',
        });
      }
    },
  });
}

// Default workspaces
function resetWorkspaceDefaults() {
  deleteReactiveKeys(workspaceDefaultState.busy);
  deleteReactiveKeys(workspaceDefaultState.errors);
  deleteReactiveKeys(workspaceDefaultState.conflicts);
  deleteReactiveKeys(workspaceDefaultState.overrides);
}

function defaultWorkspaceBusy(workspaceId) {
  return workspaceDefaultState.busy[workspaceId] === true;
}

async function toggleDefaultWorkspace(ws) {
  const org = selected.value;
  const workspaceId = ws?.id;
  if (!org?.id || !workspaceId || !canManageWorkspaces.value) return;
  if (defaultWorkspaceBusy(workspaceId)) return;
  const orgId = org.id;
  const previous = ws.isDefault === true;
  const next = !previous;
  workspaceDefaultState.busy[workspaceId] = true;
  delete workspaceDefaultState.errors[workspaceId];
  delete workspaceDefaultState.conflicts[workspaceId];
  workspaceDefaultState.overrides[workspaceId] = next;
  try {
    const response = await setOrganizationWorkspaceDefault(
      orgId,
      workspaceId,
      next,
      { baseUrl: accountStore.serverUrl },
    );
    if (selected.value?.id !== orgId) return;
    const payload =
      response?.workspace && typeof response.workspace === 'object'
        ? response.workspace
        : response;
    const finalValue =
      typeof payload?.isDefault === 'boolean' ? payload.isDefault : next;
    workspaceDefaultState.overrides[workspaceId] = finalValue;
    for (const row of selected.value?.workspaces || []) {
      if (row?.id === workspaceId) row.isDefault = finalValue;
    }
    for (const row of workspaceStore.workspaces || []) {
      if (row?.id === workspaceId) row.isDefault = finalValue;
    }
  } catch (err) {
    if (selected.value?.id !== orgId) return;
    workspaceDefaultState.overrides[workspaceId] = previous;
    if (isRevisionConflict(err)) {
      workspaceDefaultState.conflicts[workspaceId] = true;
    } else {
      workspaceDefaultState.errors[workspaceId] =
        err?.message || tr.value.defaultWorkspaceFailed || 'Could not update the default workspace.';
    }
  } finally {
    if (selected.value?.id === orgId) delete workspaceDefaultState.busy[workspaceId];
  }
}

async function reloadDefaultWorkspaces() {
  resetWorkspaceDefaults();
  await loadOrganisations();
}

// SCIM provisioning tokens (owner/admin, Enterprise)
function resetScim() {
  scim.tokens = [];
  scim.loading = false;
  scim.loaded = false;
  scim.error = '';
  scim.saving = false;
  scim.name = '';
  scim.createdToken = null;
  scim.copied = false;
  scim.revokingId = null;
}

function scimTokenId(tokenRow) {
  return (
    tokenRow?.id ||
    tokenRow?.tokenId ||
    tokenRow?.prefix ||
    tokenRow?.name ||
    ''
  );
}

function formatDate(value) {
  if (!value) return '—';
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return String(value);
  return date.toISOString().slice(0, 10);
}

async function loadScimTokens() {
  const org = selected.value;
  if (!org?.id) return;
  const orgId = org.id;
  scim.loading = true;
  scim.loaded = false;
  scim.error = '';
  try {
    const tokens = await listOrganizationScimTokens(orgId, {
      baseUrl: accountStore.serverUrl,
    });
    if (selected.value?.id !== orgId) return;
    scim.tokens = Array.isArray(tokens) ? tokens : [];
    scim.loaded = true;
  } catch (err) {
    if (selected.value?.id !== orgId) return;
    scim.error = err?.message || tr.value.scimLoadFailed || 'Could not load SCIM tokens.';
  } finally {
    if (selected.value?.id === orgId) scim.loading = false;
  }
}

async function createScimToken() {
  const org = selected.value;
  if (!org?.id || scim.saving || !canManageScim.value) return;
  const name = String(scim.name || '').trim();
  if (!name) {
    scim.error = tr.value.scimTokenNameRequired || 'Enter a token name.';
    return;
  }
  scim.saving = true;
  scim.error = '';
  scim.copied = false;
  try {
    const created = await createOrganizationScimToken(
      org.id,
      { name },
      { baseUrl: accountStore.serverUrl },
    );
    const source =
      created?.scimToken && typeof created.scimToken === 'object'
        ? created.scimToken
        : created;
    const rawToken =
      typeof source === 'string'
        ? source
        : source?.token || source?.rawToken || source?.value || '';
    if (typeof rawToken !== 'string' || !rawToken) {
      throw new Error('The server did not return a SCIM token.');
    }
    const meta = {
      ...(created && typeof created === 'object' ? created : {}),
      ...(source && typeof source === 'object' ? source : {}),
    };
    if (selected.value?.id !== org.id) return;
    scim.createdToken = {
      id: meta.id || meta.tokenId || null,
      name: meta.name || name,
      token: rawToken,
    };
    scim.name = '';
    await loadScimTokens();
    if (selected.value?.id === org.id && scim.createdToken) {
      const createdId = scim.createdToken.id;
      const present = scim.tokens.some((token) =>
        createdId
          ? scimTokenId(token) === createdId
          : token?.name === scim.createdToken.name);
      if (!present) {
        scim.tokens = [{
          id: createdId || undefined,
          name: scim.createdToken.name,
          createdAt: new Date().toISOString(),
          lastUsedAt: null,
        }, ...scim.tokens];
      }
    }
  } catch (err) {
    scim.error = err?.message || tr.value.scimCreateFailed || 'Could not create a SCIM token.';
  } finally {
    scim.saving = false;
  }
}

async function copyScimToken() {
  const raw = scim.createdToken?.token;
  if (!raw) return;
  try {
    await copyToClipboard(raw);
    scim.copied = true;
  } catch {
    scim.error = tr.value.scimCopyFailed || 'Could not copy the token. Copy it manually.';
  }
}

function confirmRevokeScimToken(tokenRow) {
  const org = selected.value;
  const tokenId = scimTokenId(tokenRow);
  if (!org?.id || !tokenId || !canManageScim.value) return;
  dialog.confirm({
    title: tokenRow?.name
      ? `Revoke SCIM token "${tokenRow.name}"?`
      : (tr.value.scimRevokeTitle || 'Revoke this SCIM token?'),
    body:
      tr.value.scimRevokeBody ||
      'The identity provider using this token stops provisioning users and groups immediately.',
    okText: tr.value.revoke || 'Revoke',
    okVariant: 'danger',
    onConfirm: async () => {
      scim.revokingId = tokenId;
      scim.error = '';
      try {
        await deleteOrganizationScimToken(org.id, tokenId, {
          baseUrl: accountStore.serverUrl,
        });
        if (
          scim.createdToken &&
          (scim.createdToken.id === tokenId ||
            (!scim.createdToken.id && scim.createdToken.name === tokenRow.name))
        ) {
          scim.createdToken = null;
        }
        await loadScimTokens();
      } catch (err) {
        scim.error =
          err?.message || tr.value.scimRevokeFailed || 'Could not revoke the SCIM token.';
      } finally {
        scim.revokingId = null;
      }
    },
  });
}

onMounted(async () => {
  await loadOrganisations();
});
</script>
