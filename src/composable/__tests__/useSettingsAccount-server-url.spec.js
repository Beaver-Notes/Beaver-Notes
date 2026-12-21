import { beforeEach, describe, expect, it, vi } from 'vitest';
import { ref } from 'vue';
import { createPinia, setActivePinia } from 'pinia';

const h = vi.hoisted(() => ({
  readSettingRow: vi.fn(),
  writeSettingRow: vi.fn(),
  ws: { stop: vi.fn(), start: vi.fn() },
}));

vi.mock('@/lib/settings-storage', () => ({
  readSettingRow: h.readSettingRow,
  writeSettingRow: h.writeSettingRow,
}));

vi.mock('@/lib/sync/ws-sync.js', () => ({
  getWsSync: () => h.ws,
}));

vi.mock('@/composable/useAccountAuth', () => ({
  useAccountAuth: () => ({
    refreshProfile: vi.fn(async () => {}),
    triggerSeed: vi.fn(),
  }),
}));

import { useAccountStore } from '@/store/account';
import { useSettingsStore } from '@/store/settings';
import { useSettingsAccount } from '../useSettingsAccount.js';

const OLD_URL = 'https://old.example.test';
const NEW_URL = 'https://new.example.test';

function mockStored(url = OLD_URL) {
  h.readSettingRow.mockImplementation(async (key) => {
    if (key === 'beaverAccountServerUrl') return { found: true, value: url };
    return { found: false, value: undefined };
  });
}

function tick() {
  return new Promise((resolve) => setTimeout(resolve, 0));
}

function makeView() {
  return useSettingsAccount({
    dialog: { alert: vi.fn(), confirm: vi.fn(), prompt: vi.fn() },
    translations: ref({ account: {}, dialog: {} }),
  });
}

beforeEach(() => {
  setActivePinia(createPinia());
  localStorage.clear();
  vi.clearAllMocks();
  mockStored();
  h.writeSettingRow.mockResolvedValue(undefined);
});

describe('useSettingsAccount server URL save', () => {
  it('leaves runtime and editor unchanged and shows the error when persistence rejects', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const settings = useSettingsStore();
    await settings.load();
    const account = useAccountStore();
    expect(account.serverUrl).toBe(OLD_URL);

    const view = makeView();
    view.showServerUrlEditor.value = true;
    view.draftServerUrl.value = `${NEW_URL}/`;
    h.writeSettingRow.mockRejectedValueOnce(new Error('disk full'));

    await expect(view.saveServerUrl()).resolves.toBeUndefined();

    expect(h.writeSettingRow).toHaveBeenCalledTimes(1);
    expect(h.writeSettingRow).toHaveBeenCalledWith(
      'beaverAccountServerUrl',
      NEW_URL
    );
    // SQLite rejected the write: nothing in memory or the editor moved.
    expect(settings.values.beaverAccountServerUrl).toBe(OLD_URL);
    expect(account.serverUrl).toBe(OLD_URL);
    expect(account.error).toContain('disk full');
    expect(view.showServerUrlEditor.value).toBe(true);
    expect(view.draftServerUrl.value).toBe(`${NEW_URL}/`);
    expect(h.ws.stop).not.toHaveBeenCalled();
    expect(h.ws.start).not.toHaveBeenCalled();
    warn.mockRestore();
  });

  it('does not move runtime or close the editor before persistence resolves', async () => {
    const settings = useSettingsStore();
    await settings.load();
    const account = useAccountStore();
    const view = makeView();
    view.showServerUrlEditor.value = true;
    view.draftServerUrl.value = NEW_URL;

    let finishWrite;
    h.writeSettingRow.mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          finishWrite = resolve;
        })
    );

    const saving = view.saveServerUrl();
    await tick();

    expect(h.writeSettingRow).toHaveBeenCalledWith(
      'beaverAccountServerUrl',
      NEW_URL
    );
    expect(account.serverUrl).toBe(OLD_URL);
    expect(settings.values.beaverAccountServerUrl).toBe(OLD_URL);
    expect(view.showServerUrlEditor.value).toBe(true);
    expect(h.ws.stop).not.toHaveBeenCalled();

    finishWrite();
    await saving;

    expect(settings.values.beaverAccountServerUrl).toBe(NEW_URL);
    expect(account.serverUrl).toBe(NEW_URL);
    expect(view.showServerUrlEditor.value).toBe(false);
    await vi.waitFor(() =>
      expect(h.ws.start).toHaveBeenCalledWith({ userInitiated: true })
    );
    expect(h.ws.stop).toHaveBeenCalledTimes(1);
  });

  it('refuses an invalid URL without writing or mutating runtime', async () => {
    const settings = useSettingsStore();
    await settings.load();
    const account = useAccountStore();
    const view = makeView();
    view.showServerUrlEditor.value = true;
    view.draftServerUrl.value = 'ftp://not-allowed.example';

    await view.saveServerUrl();

    expect(h.writeSettingRow).not.toHaveBeenCalled();
    expect(account.serverUrl).toBe(OLD_URL);
    expect(account.error).toMatch(/http:\/\/ or https:\/\//);
    expect(view.showServerUrlEditor.value).toBe(true);
  });
});
