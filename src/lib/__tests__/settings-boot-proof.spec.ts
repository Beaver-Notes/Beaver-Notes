import { beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({
  ready: false,
  onboardingCompleted: false,
  load: vi.fn(),
  encryptionConfigured: false,
  accounts: [] as Array<{ id: string }>,
  metaSnapshot: '',
  legacyNotes: {} as Record<string, { id: string }>,
  legacyFolders: {} as Record<string, unknown>,
}));

vi.mock('@/store/settings', () => ({
  useSettingsStore: () => ({
    get ready() {
      return mocks.ready;
    },
    get values() {
      return { onboardingCompleted: mocks.onboardingCompleted };
    },
    load: mocks.load,
  }),
}));
vi.mock('@/utils/crypto/encryption', () => ({
  encryptionIsConfigured: vi.fn(async () => mocks.encryptionConfigured),
}));
vi.mock('@/lib/accounts-index', () => ({
  listAccounts: vi.fn(() => mocks.accounts),
}));
vi.mock('@/lib/native/yjs.js', () => ({
  getSnapshot: vi.fn(async () => mocks.metaSnapshot),
}));
vi.mock('@/lib/storage', () => ({
  useStorage: () => ({
    get: vi.fn(async (key: string, fallback: unknown) =>
      key === 'notes' ? mocks.legacyNotes : key === 'folders' ? mocks.legacyFolders : fallback
    ),
  }),
}));

import {
  BOOT_SETTINGS_TIMEOUT_MS,
  hasExistingWorkspaceData,
  hasOnboardingProof,
  waitForSettingsBoot,
} from '@/lib/settings-boot';
import { encryptionIsConfigured } from '@/utils/crypto/encryption';

beforeEach(() => {
  vi.clearAllMocks();
  mocks.ready = false;
  mocks.onboardingCompleted = false;
  mocks.encryptionConfigured = false;
  mocks.accounts = [];
  mocks.metaSnapshot = '';
  mocks.legacyNotes = {};
  mocks.legacyFolders = {};
});

describe('settings boot and onboarding proof', () => {
  it('waits boundedly for a stalled settings load and returns after 1500 ms', async () => {
    vi.useFakeTimers();
    mocks.load.mockReturnValue(new Promise(() => {}));
    let settled = false;
    const wait = waitForSettingsBoot().then(() => {
      settled = true;
    });
    await vi.advanceTimersByTimeAsync(BOOT_SETTINGS_TIMEOUT_MS - 1);
    expect(settled).toBe(false);
    expect(mocks.load).toHaveBeenCalledTimes(1);
    await vi.advanceTimersByTimeAsync(1);
    await wait;
    expect(settled).toBe(true);
    vi.useRealTimers();
  });

  it('does not treat an unready default false as completed', async () => {
    await expect(hasOnboardingProof()).resolves.toBe(false);
  });

  it('accepts ready stored completion alone without consulting vault or other native proofs', async () => {
    mocks.ready = true;
    mocks.onboardingCompleted = true;
    // Every native proof is false: only the stored flag can make this pass.
    mocks.encryptionConfigured = false;
    mocks.accounts = [];
    mocks.metaSnapshot = '';
    mocks.legacyNotes = {};
    mocks.legacyFolders = {};

    await expect(hasOnboardingProof()).resolves.toBe(true);
    expect(encryptionIsConfigured).not.toHaveBeenCalled();
  });

  it('keeps vault-configured proof even when the settings flag is unready', async () => {
    mocks.encryptionConfigured = true;

    await expect(hasOnboardingProof()).resolves.toBe(true);
  });

  it('keeps account and existing-workspace-data proof', async () => {
    mocks.accounts = [{ id: 'a1' }];
    await expect(hasOnboardingProof()).resolves.toBe(true);

    mocks.accounts = [];
    mocks.metaSnapshot = 'snapshot-bytes';
    await expect(hasExistingWorkspaceData()).resolves.toBe(true);
    await expect(hasOnboardingProof()).resolves.toBe(true);

    mocks.metaSnapshot = '';
    mocks.legacyNotes = { n1: { id: 'n1' } };
    await expect(hasExistingWorkspaceData()).resolves.toBe(true);
  });

  it('does not invent completion from empty data', async () => {
    await expect(
      hasOnboardingProof({ includeWorkspaceData: false })
    ).resolves.toBe(false);
  });
});
