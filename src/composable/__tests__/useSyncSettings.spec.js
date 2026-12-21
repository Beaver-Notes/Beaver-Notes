import { beforeEach, describe, expect, it, vi } from 'vitest';
import { reactive, ref } from 'vue';

const h = vi.hoisted(() => ({
  account: null,
  workspace: null,
  settings: null,
  syncProgress: null,
  dialog: null,
  parentFolderPath: null,
  ensureParentFolderLoaded: vi.fn(),
  openDialog: vi.fn(),
  setSyncParentFolder: vi.fn(),
  openPaywall: vi.fn(),
  push: vi.fn(),
}));

vi.mock('@/store/account', () => ({
  useAccountStore: () => h.account,
}));
vi.mock('@/store/workspace', () => ({
  useWorkspaceStore: () => h.workspace,
}));
vi.mock('@/store/settings', () => ({
  useSettingsStore: () => h.settings,
}));
vi.mock('@/store/sync-progress', () => ({
  useSyncProgressStore: () => h.syncProgress,
}));
vi.mock('@/lib/dialog', () => ({
  useDialog: () => h.dialog,
}));
vi.mock('@/lib/native/dialog', () => ({
  openDialog: h.openDialog,
}));
vi.mock('@/utils/paywall', () => ({
  usePaywall: () => ({ open: h.openPaywall }),
}));
vi.mock('@/utils/paid-features', () => ({ PAID_FEATURES_ENABLED: true }));
vi.mock('@/lib/sync-preference', () => ({
  setSyncParentFolder: h.setSyncParentFolder,
  ensureSyncParentFolderLoaded: h.ensureParentFolderLoaded,
  get syncParentFolderPath() {
    return h.parentFolderPath;
  },
}));
vi.mock('vue-router', () => ({
  useRouter: () => ({ push: h.push }),
}));

import { useSyncSettings } from '../useSyncSettings';

beforeEach(() => {
  vi.clearAllMocks();
  h.account = reactive({
    isAuthenticated: true,
    isPaidPlan: false,
    subscription: { plan: 'free' },
    activeAccountId: 'acct-a',
    activeAccount: { organizations: [] },
    activeOrg: null,
  });
  h.workspace = reactive({
    workspaces: [{ id: 'ws-personal', name: 'Mine', orgId: null }],
    activeId: 'ws-personal',
  });
  h.settings = reactive({
    values: { syncParentFolderPath: '', syncTransport: 'folder' },
  });
  h.syncProgress = reactive({ attention: null, dismissError: vi.fn() });
  h.dialog = { alert: vi.fn(), confirm: vi.fn() };
  h.parentFolderPath = ref('');
  h.ensureParentFolderLoaded.mockResolvedValue('');
  h.openDialog.mockResolvedValue({ canceled: false, filePaths: ['/picked/folder'] });
  h.setSyncParentFolder.mockResolvedValue('/picked/folder');
});

describe('useSyncSettings', () => {
  it('groups a mixed Free account into personal folder and managed org cloud', () => {
    h.account.activeAccount.organizations = [
      {
        id: 'org-1',
        name: 'Northstar Studio',
        subscription: { plan: 'team' },
        workspaces: [{ id: 'ws-org' }],
      },
    ];
    h.workspace.workspaces.push({ id: 'ws-org', name: 'Studio', orgId: 'org-1' });

    const state = useSyncSettings();

    expect(state.groups.value).toHaveLength(2);
    expect(state.groups.value[0]).toMatchObject({
      kind: 'personal',
      mode: 'folder',
    });
    expect(state.groups.value[1]).toMatchObject({
      kind: 'organisation',
      mode: 'cloud',
      managed: true,
      managedBy: 'Northstar Studio',
    });
    expect(state.allCloud.value).toBe(false);
  });

  it('pauses a downgraded cloud account until the user chooses', () => {
    h.settings.values.syncTransport = 'cloud';

    const state = useSyncSettings();

    expect(state.downgraded.value).toBe(true);
    expect(state.showDowngradeBanner.value).toBe(true);
    expect(state.groups.value[0]).toMatchObject({ mode: 'cloud', paused: true });

    state.keepLocalOnly();

    expect(state.showDowngradeBanner.value).toBe(false);
    expect(h.syncProgress.dismissError).toHaveBeenCalled();
    expect(state.groups.value[0]).toMatchObject({ mode: 'folder', paused: false });
  });

  it('only writes the parent folder after the confirmation', async () => {
    const state = useSyncSettings();

    state.chooseParentFolder();
    await vi.waitFor(() => expect(h.openDialog).toHaveBeenCalled());
    await vi.waitFor(() => expect(h.dialog.confirm).toHaveBeenCalled());

    expect(h.setSyncParentFolder).not.toHaveBeenCalled();
    const options = h.dialog.confirm.mock.calls[0][0];
    await expect(options.onConfirm()).resolves.toBe(true);

    expect(h.setSyncParentFolder).toHaveBeenCalledWith('/picked/folder', {
      accountId: 'acct-a',
    });
  });

  it('does nothing when the folder picker is cancelled', async () => {
    h.openDialog.mockResolvedValue({ canceled: true, filePaths: [] });
    const state = useSyncSettings();

    state.chooseParentFolder();
    await vi.waitFor(() => expect(h.openDialog).toHaveBeenCalled());

    expect(h.dialog.confirm).not.toHaveBeenCalled();
    expect(h.setSyncParentFolder).not.toHaveBeenCalled();
  });

  it('keeps the stored path and reports a shared folder refusal', async () => {
    h.setSyncParentFolder.mockRejectedValue(new Error('belongs to another account'));
    const state = useSyncSettings();

    state.chooseParentFolder();
    await vi.waitFor(() => expect(h.dialog.confirm).toHaveBeenCalled());
    const options = h.dialog.confirm.mock.calls[0][0];

    await expect(options.onConfirm()).resolves.toBe(false);
    expect(h.dialog.alert).toHaveBeenCalledWith(
      expect.objectContaining({ title: 'Folder not usable' }),
    );
  });

  it('opens the paywall on renew', () => {
    const state = useSyncSettings();
    state.renew();
    expect(h.openPaywall).toHaveBeenCalledWith('sync');
    expect(h.push).not.toHaveBeenCalled();
  });
});
