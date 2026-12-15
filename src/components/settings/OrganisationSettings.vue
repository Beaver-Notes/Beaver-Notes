<template>
  <div class="space-y-6">
    <!-- The organisation was a server-only concept: `/organizations`, its
         members, invites, plan and seats all existed and no page read them.
         It is a section of the workspace now, not a page of its own: an
         organisation is the thing a team's workspaces belong to, and a person
         with their own workspace does not have one to manage. -->
    <settings-group :title="tr.organisation || 'Organisation'">
      <div v-if="organisations.length === 0" class="px-4 py-8 text-center">
        <p class="text-sm text-neutral-500 dark:text-neutral-400">
          {{
            tr.empty ||
            'You are not in an organisation. An organisation pools a plan and its workspaces across its members.'
          }}
        </p>
      </div>

      <template v-else>
        <div v-if="organisations.length > 1" class="px-3 py-2.5 border-b border-neutral-200 dark:border-neutral-800">
          <ui-select v-model="selectedId" class="w-full">
            <option v-for="org in organisations" :key="org.id" :value="org.id">
              {{ orgLabel(org) }}
            </option>
          </ui-select>
        </div>

        <settings-row :label="tr.organisationName || 'Name'">
          <span class="max-w-[14rem] truncate text-sm text-neutral-600 dark:text-neutral-400">
            {{ selected ? orgLabel(selected) : '—' }}
          </span>
        </settings-row>
        <settings-row :label="tr.yourRole || 'Your role'">
          <span class="text-sm text-neutral-600 dark:text-neutral-400">
            {{ selected ? roleLabel(selected.role, translations) : '—' }}
          </span>
        </settings-row>
        <settings-row
          v-if="subscription"
          :label="tr.plan || 'Plan'"
          :description="storageLabel"
        >
          <span class="text-sm text-neutral-600 dark:text-neutral-400">
            {{ subscription.plan || '—' }}
          </span>
        </settings-row>
        <!-- Inline, not a dialog: inviting is one field, and a modal for a
             single input hides the members it is about to change. -->
        <div
          v-if="canManage"
          class="px-4 py-3 border-b border-neutral-200 last:border-b-0 dark:border-neutral-800"
        >
          <p class="text-sm font-medium text-neutral-800 dark:text-neutral-200">
            {{ tr.invite || 'Invite a member' }}
          </p>
          <p class="mt-0.5 text-xs text-neutral-500 dark:text-neutral-400">
            {{
              tr.inviteDescription ||
              'They need an account with a vault key on this server.'
            }}
          </p>
          <div class="mt-2 flex flex-col gap-2 sm:flex-row">
            <ui-input
              v-model="inviteEmail"
              type="email"
              class="flex-1"
              :placeholder="tr.emailPlaceholder || 'name@example.com'"
              @keyup.enter="sendInvite"
            />
            <ui-button
              variant="secondary"
              :disabled="inviting || !inviteEmail.trim()"
              @click="sendInvite"
            >
              {{ inviting ? tr.inviting || 'Inviting…' : tr.invite || 'Invite' }}
            </ui-button>
          </div>
          <p v-if="inviteError" class="mt-1 text-xs text-red-500" role="alert">
            {{ inviteError }}
          </p>
        </div>
        <settings-row
          v-if="selected && selected.role !== 'owner'"
          :label="tr.leave || 'Leave this organisation'"
          :description="
            tr.leaveDescription ||
            'Leaves its workspaces for every member; the notes they hold on this device stay, but stop syncing.'
          "
        >
          <ui-button variant="danger" @click="confirmLeave">
            {{ tr.leave || 'Leave' }}
          </ui-button>
        </settings-row>
      </template>
    </settings-group>

    <settings-group
      v-if="selected"
      :title="tr.members || 'Members'"
      :badge="String(members.length)"
    >
      <div v-if="members.length === 0" class="px-4 py-6 text-center">
        <p class="text-sm text-neutral-500 dark:text-neutral-400">
          {{ tr.membersEmpty || 'This organisation has no other members yet.' }}
        </p>
      </div>
      <div
        v-for="member in members"
        :key="member.accountId"
        class="flex items-center justify-between gap-3 px-4 py-2.5 border-b border-neutral-200 last:border-b-0 dark:border-neutral-800"
      >
        <div class="min-w-0">
          <p class="text-sm text-neutral-800 dark:text-neutral-200 truncate">
            {{ shortId(member.accountId) }}
            <span v-if="member.accountId === currentUserId" class="text-neutral-400">
              {{ tr.you || '(you)' }}
            </span>
          </p>
          <p class="text-xs text-neutral-500 dark:text-neutral-400">
            {{ roleLabel(member.role, translations) }}
          </p>
        </div>
        <ui-select
          v-if="canManage && member.role !== 'owner'"
          :model-value="member.role"
          class="w-32 shrink-0"
          @update:model-value="(role) => changeRole(member, role)"
        >
          <option value="member">{{ roleLabel('member', translations) }}</option>
          <option value="admin">{{ roleLabel('admin', translations) }}</option>
        </ui-select>
        <ui-button
          v-if="canManage && member.role !== 'owner' && member.accountId !== currentUserId"
          variant="danger"
          @click="confirmRemove(member)"
        >
          {{ tr.remove || 'Remove' }}
        </ui-button>
      </div>
    </settings-group>

    <settings-group
      v-if="canManage"
      :title="tr.invites || 'Invites'"
      :badge="String(invites.length)"
    >
      <div v-if="invites.length === 0" class="px-4 py-6 text-center">
        <p class="text-sm text-neutral-500 dark:text-neutral-400">
          {{ tr.invitesEmpty || 'No open invites.' }}
        </p>
      </div>
      <div
        v-for="invite in invites"
        :key="invite.id"
        class="flex items-center justify-between gap-3 px-4 py-2.5 border-b border-neutral-200 last:border-b-0 dark:border-neutral-800"
      >
        <div class="min-w-0">
          <p class="text-sm text-neutral-800 dark:text-neutral-200">
            {{ roleLabel(invite.role, translations) }}
            <span v-if="invite.maxUses" class="text-neutral-400">
              · {{ invite.usedCount || 0 }}/{{ invite.maxUses }}
            </span>
          </p>
          <p class="text-xs text-neutral-500 dark:text-neutral-400">
            {{ invite.requireApproval ? tr.needsApproval || 'Needs approval' : '' }}
          </p>
        </div>
        <ui-button variant="danger" @click="confirmRevoke(invite)">
          {{ tr.revoke || 'Revoke' }}
        </ui-button>
      </div>
    </settings-group>
  </div>
</template>

<script>
import { computed, onMounted, ref, watch } from 'vue';
import { useAccountStore } from '@/store/account';
import { useTranslations } from '@/composable/useTranslations';
import { useDialog } from '@/lib/dialog';
import { roleLabel } from '@/utils/roleLabel';
import SettingsGroup from '@/components/settings/SettingsGroup.vue';
import SettingsRow from '@/components/settings/SettingsRow.vue';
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
} from '@/lib/api/organizations';

export default {
  name: 'OrganisationSettings',
  components: { SettingsGroup, SettingsRow },

  setup() {
    const accountStore = useAccountStore();
    const { translations } = useTranslations();
    const dialog = useDialog();
    const tr = computed(() => translations.value?.organisation || {});

    const organisations = ref([]);
    const selectedId = ref(null);
    const members = ref([]);
    const invites = ref([]);
    const subscription = ref(null);

    const selected = computed(
      () => organisations.value.find((org) => org.id === selectedId.value) || null
    );
    const canManage = computed(() => {
      const role = selected.value?.role;
      return role === 'owner' || role === 'admin';
    });
    const currentUserId = computed(
      () => accountStore.activeAccount?.id || accountStore.profile?.id || null
    );

    // The name is sealed to the org key and this build cannot unwrap that
    // envelope, so the slug (the server's own plaintext identifier) is what
    // names the organisation. Showing `nameEncrypted` would read as garbage.
    const orgLabel = (org) =>
      org.name || org.slug || tr.value.unnamed || 'Organisation';

    // A member's account id is all the server returns; show its head so two
    // accounts are distinguishable instead of one long uuid per row.
    const shortId = (id) => (typeof id === 'string' ? `${id.slice(0, 8)}…` : '—');

    const storageLabel = computed(() => {
      const sub = subscription.value;
      if (!sub) return '';
      const used = `${((sub.storageUsedBytes || 0) / 1024 ** 3).toFixed(1)} GB`;
      if (!sub.storageQuotaBytes) return used;
      return `${used} / ${((sub.storageQuotaBytes || 0) / 1024 ** 3).toFixed(0)} GB`;
    });

    async function loadOrganisations() {
      try {
        organisations.value =
          (await getOrganizations({ baseUrl: accountStore.serverUrl })) || [];
        if (!selectedId.value || !organisations.value.some((o) => o.id === selectedId.value)) {
          selectedId.value = organisations.value[0]?.id ?? null;
        }
      } catch (err) {
        organisations.value = [];
        console.warn('[organisation] list failed:', err?.message || err);
      }
    }

    async function loadSelected() {
      const org = selected.value;
      members.value = [];
      invites.value = [];
      subscription.value = null;
      if (!org) return;
      const baseUrl = accountStore.serverUrl;
      try {
        members.value = (await getOrganizationMembers(org.id, { baseUrl })) || [];
      } catch (err) {
        console.warn('[organisation] members failed:', err?.message || err);
      }
      try {
        subscription.value = await getOrganizationSubscription(org.id, { baseUrl });
      } catch {
        // A personal organisation can have no subscription row; the row hides.
      }
      if (canManage.value) {
        try {
          invites.value = (await getOrganizationInvites(org.id, { baseUrl })) || [];
        } catch (err) {
          console.warn('[organisation] invites failed:', err?.message || err);
        }
      }
    }

    // SEATS: the server refuses a client-supplied `seats` and a plan upgrade
    // needs payment (`PATCH /organizations/:id/subscription`, SC-3-01), so this
    // page only invites and reads the plan.
    const inviteEmail = ref('');
    const inviting = ref(false);
    const inviteError = ref('');

    async function sendInvite() {
      const org = selected.value;
      const address = String(inviteEmail.value || '').trim();
      if (!org || inviting.value || !address) return;
      inviting.value = true;
      inviteError.value = '';
      try {
        await inviteToOrganization(
          org.id,
          { email: address, role: 'member' },
          { baseUrl: accountStore.serverUrl }
        );
        inviteEmail.value = '';
        await loadSelected();
      } catch (err) {
        // Inline, next to the field: the invite is a form, and its refusal
        // belongs where the address was typed.
        inviteError.value =
          err?.message ||
          tr.value.inviteFailed ||
          'Could not invite that account.';
      } finally {
        inviting.value = false;
      }
    }

    function confirmRevoke(invite) {
      const org = selected.value;
      if (!org) return;
      dialog.confirm({
        title: tr.value.revokeTitle || 'Revoke this invite?',
        body:
          tr.value.revokeBody ||
          'The link stops working. Anyone who already joined keeps their membership.',
        okText: tr.value.revoke || 'Revoke',
        okVariant: 'danger',
        onConfirm: async () => {
          try {
            await revokeOrganizationInvite(org.id, invite.id, {
              baseUrl: accountStore.serverUrl,
            });
            await loadSelected();
          } catch (err) {
            dialog.alert({
              title: tr.value.revokeFailed || 'Could not revoke',
              description: err?.message || 'Nothing was changed.',
            });
          }
        },
      });
    }

    function changeRole(member, role) {
      const org = selected.value;
      if (!org || !role || role === member.role) return;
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
              description: err?.message || 'Nothing was changed.',
            });
          }
        },
      });
    }

    // Kicked out of a workspace is one thing; removed from the organisation is
    // the other, and it takes every workspace with it. The server deletes this
    // account's key envelopes for all of them (`revokeOrgAccess`,
    // `organizations.js:43`), so the notes here stop being readable.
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
              description: err?.message || 'Nothing was changed.',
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
              description: err?.message || 'Nothing was changed.',
            });
          }
        },
      });
    }

    watch(selectedId, () => {
      loadSelected();
    });

    onMounted(async () => {
      await loadOrganisations();
      await loadSelected();
    });

    return {
      tr,
      translations,
      organisations,
      selectedId,
      selected,
      members,
      invites,
      subscription,
      canManage,
      currentUserId,
      storageLabel,
      orgLabel,
      shortId,
      roleLabel,
      inviteEmail,
      inviting,
      inviteError,
      sendInvite,
      confirmRevoke,
      changeRole,
      confirmRemove,
      confirmLeave,
    };
  },
};
</script>
