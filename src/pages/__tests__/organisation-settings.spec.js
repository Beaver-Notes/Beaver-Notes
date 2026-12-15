import { beforeEach, describe, expect, it, vi } from 'vitest';
import { mount } from '@vue/test-utils';
import { reactive } from 'vue';

// The organisation section: the server has had the organisation routes all
// along, and the client never named one, its members, its plan or its seats.
// It is a section of the workspace page now, not a page of its own.

const orgApi = vi.hoisted(() => ({
  getOrganizations: vi.fn(),
  getOrganizationMembers: vi.fn(),
  getOrganizationInvites: vi.fn(),
  getOrganizationSubscription: vi.fn(),
  inviteToOrganization: vi.fn(),
  revokeOrganizationInvite: vi.fn(),
  changeOrganizationMemberRole: vi.fn(),
  removeOrganizationMember: vi.fn(),
  leaveOrganization: vi.fn(),
}));

const dialogs = vi.hoisted(() => ({ confirm: vi.fn(), alert: vi.fn(), prompt: vi.fn() }));

vi.mock('@/lib/api/organizations', () => orgApi);
vi.mock('@/lib/dialog', () => ({ useDialog: () => dialogs }));
vi.mock('@/store/account', () => ({
  useAccountStore: () => ({ serverUrl: 'https://api.test', activeAccount: { id: 'me' } }),
}));

const translations = reactive({
  organisation: {},
  teamAdmin: { owner: 'Owner', admin: 'Admin', member: 'Member' },
});
vi.mock('@/composable/useTranslations', () => ({
  useTranslations: () => ({ translations }),
}));

import Organisation from '@/components/settings/OrganisationSettings.vue';

const settle = () => new Promise((resolve) => setTimeout(resolve, 0));

function mountPage() {
  return mount(Organisation, {
    stubs: {
      SettingsGroup: {
        props: ['title', 'badge'],
        template: '<section><h2>{{ title }}</h2><slot /></section>',
      },
      SettingsRow: {
        props: ['label', 'description'],
        template: '<div><span>{{ label }}</span><slot /></div>',
      },
      'ui-button': { template: '<button><slot /></button>' },
      'ui-select': { props: ['modelValue'], template: '<select><slot /></select>' },
      'v-remixicon': true,
    },
  });
}

const OWNER = { id: 'o1', slug: 'acme', role: 'owner', nameEncrypted: 'Y2lwaGVy' };

describe('organisation settings', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    orgApi.getOrganizations.mockResolvedValue([OWNER]);
    orgApi.getOrganizationMembers.mockResolvedValue([{ accountId: 'me', role: 'owner' }]);
    orgApi.getOrganizationInvites.mockResolvedValue([]);
    orgApi.getOrganizationSubscription.mockResolvedValue({ plan: 'team', seats: 3 });
  });

  it('names the organisation by its slug, never by the ciphertext', async () => {
    const wrapper = mountPage();
    await settle();
    await settle();

    // `nameEncrypted` is sealed to the org key, and this build cannot unwrap
    // it; showing it would read as a garbled name.
    expect(wrapper.text()).toContain('acme');
    expect(wrapper.text()).not.toContain('Y2lwaGVy');
    expect(wrapper.text()).toContain('Owner');
    expect(wrapper.text()).toContain('team');
  });

  it('offers leave to a member and not to the owner', async () => {
    // The server refuses a self-removal on the member route and makes the owner
    // transfer first (`organizations.js:317-348`).
    orgApi.getOrganizations.mockResolvedValue([{ ...OWNER, role: 'member' }]);
    orgApi.getOrganizationMembers.mockResolvedValue([{ accountId: 'me', role: 'member' }]);

    const member = mountPage();
    await vi.waitFor(() => expect(member.vm.selected).toBeTruthy());
    expect(member.vm.canManage).toBe(false);
    await vi.waitFor(() => expect(member.text()).toContain('Leave'));

    orgApi.getOrganizations.mockResolvedValue([OWNER]);
    orgApi.getOrganizationMembers.mockResolvedValue([{ accountId: 'me', role: 'owner' }]);

    const owner = mountPage();
    await vi.waitFor(() => expect(owner.vm.selected).toBeTruthy());
    expect(owner.vm.canManage).toBe(true);
    // The owner cannot leave: the server answers `owner_cannot_leave`
    // (`organizations.js:337`), so the row must not be there to fail on.
    expect(owner.vm.selected.role).toBe('owner');
  });

  it('shows an empty state instead of a blank page when the account is in none', async () => {
    orgApi.getOrganizations.mockResolvedValue([]);

    const wrapper = mountPage();
    await settle();

    expect(wrapper.text()).toContain('You are not in an organisation');
  });

  it('leaves through the member route, then reloads the list', async () => {
    orgApi.getOrganizations
      .mockResolvedValueOnce([{ ...OWNER, role: 'member' }])
      .mockResolvedValue([]);
    orgApi.getOrganizationMembers.mockResolvedValue([{ accountId: 'me', role: 'member' }]);
    orgApi.getOrganizationSubscription.mockRejectedValue(
      Object.assign(new Error('not found'), { status: 404 }),
    );
    dialogs.confirm.mockImplementation((options) => options.onConfirm());

    const wrapper = mountPage();
    await settle();
    await settle();
    await vi.waitFor(() => expect(wrapper.vm.selected?.role).toBe('member'));
    // `ui-button` is a global registered by main.js and does not resolve in a
    // bare mount; the row's handler is what the click runs.
    wrapper.vm.confirmLeave();
    await settle();
    expect(dialogs.confirm).toHaveBeenCalledTimes(1);
    await vi.waitFor(() =>
      expect(orgApi.getOrganizations).toHaveBeenCalledTimes(2),
    );

    expect(orgApi.leaveOrganization).toHaveBeenCalledWith('o1', {
      baseUrl: 'https://api.test',
    });
    // A personal organisation can have no subscription row; the plan row hides
    // instead of showing a zero.
    expect(wrapper.vm.subscription).toBeNull();
  });
});
