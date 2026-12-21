import { describe, it, expect, vi, beforeEach } from 'vitest';
import { ref } from 'vue';
import * as Y from 'yjs';

const ctl = vi.hoisted(() => ({
  status: { hasLegacyData: false, alreadyMigrated: false, legacyDir: '/legacy' },
  legacyRaw: null,
  snapshots: {},
  convertedIds: [],
  convertedNoteIds: [],
  deletedIds: null,
  seedCalls: [],
  seedShouldReject: false,
  written: [],
}));

vi.mock('@/composable/useTranslations', () => ({
  useTranslations: () => ({ translations: ref({}) }),
}));

vi.mock('@/composable/theme', () => ({
  useTheme: () => ({ loadTheme: vi.fn(), isDark: () => false }),
}));

vi.mock('@/store/account', () => ({
  useAccountStore: () => ({
    get isAuthenticated() {
      return false;
    },
    get isPaidPlan() {
      return false;
    },
    serverUrl: 'https://api.test',
    status: 'anonymous',
    subscription: null,
    profile: null,
  }),
}));

vi.mock('@/lib/dialog', () => ({
  useDialog: () => ({ confirm: vi.fn() }),
}));

vi.mock('@/utils/onboarding/index.js', () => ({
  applyOnboardingSyncPreferences: vi.fn(async () => {}),
  getOnboardingMigrationStatus: vi.fn(async () => ctl.status),
  markOnboardingCompleted: vi.fn(async () => {}),
  probeCustomMigrationPath: vi.fn(async () => ({ hasLegacyData: false })),
  runOnboardingMigration: vi.fn(async () => {}),
  runOnboardingMigrationFromPath: vi.fn(async () => {}),
  ENTRANCE_DELAYS: { logo: 0, text: 0, cta: 0 },
}));

vi.mock('@/utils/onboarding/import-finalize.js', () => ({
  buildImportedSearchIndex: vi.fn(async () => {}),
  secureImportedAssets: vi.fn(async () => {}),
}));

vi.mock('@/utils/crypto/encryption.js', () => ({
  setupEncryption: vi.fn(async () => ({ ok: true })),
  encryptionIsConfigured: vi.fn(async () => false),
  verifyPassphrase: vi.fn(async () => ({ ok: true })),
  hasRemoteVaultKeyParams: vi.fn(async () => false),
  adoptVaultKey: vi.fn(async () => ({ ok: true })),
  isKeyLoaded: vi.fn(() => false),
  publishLocalKeyParamsToFolder: vi.fn(async () => {}),
  setDeclinedVaultJoin: vi.fn(async () => {}),
}));

vi.mock('@/utils/onboarding/sync-policy.js', () => ({
  getOnboardingSyncLocation: vi.fn(() => 'local'),
}));

vi.mock('@/utils/sync/rust-shim.js', () => ({
  kickRustSync: vi.fn(() => true),
}));

vi.mock('@/utils/migration/legacyElectron.js', () => ({
  detectLegacyLockedNotes: vi.fn(async () => ({ hasLocked: false, count: 0 })),
  validateLegacyLockedPassword: vi.fn(async () => ({ ok: true, count: 0 })),
}));

vi.mock('@/utils/onboarding/platforms.js', () => ({
  ALL_PLATFORMS: [],
  ONBOARDING_IMPORT_SOURCE_MAP: {},
  PLATFORM_LABELS: {},
  getMigrationSourceCopy: vi.fn(() => null),
  getMigrationWhatGetsCopied: vi.fn(() => null),
  isPlatformVisible: vi.fn(() => true),
}));

vi.mock('@/lib/tauri/runtime', () => ({
  isMacOSRuntime: () => false,
}));

vi.mock('@/lib/native/dialog', () => ({
  openDialog: vi.fn(async () => ({ canceled: true })),
}));

vi.mock('@/lib/native/app', () => ({
  readLegacyData: vi.fn(async () => ctl.legacyRaw),
  getAppDirectory: vi.fn(async () => '/app'),
}));

vi.mock('@/lib/native/fs', () => ({
  writeFile: vi.fn(async (path, data) => {
    ctl.written.push([path, data]);
  }),
}));

vi.mock('@/lib/tauri-bridge', () => ({
  backend: {
    isMobileRuntime: () => false,
    invoke: vi.fn(async () => undefined),
    listenPayload: vi.fn(async () => () => {}),
    listen: vi.fn(),
  },
  clipboard: {},
  addCloseHandler: vi.fn(),
  path: { join: (...p) => p.join('/') },
}));

vi.mock('@/utils/sync/vault-key-params.js', () => ({
  fetchCloudKeyParams: vi.fn(async () => null),
  getFetchedCloudKeyParams: vi.fn(() => null),
  deriveVaultPassphraseProof: vi.fn(async () => 'proof'),
}));

vi.mock('@/utils/onboarding/remote-vault-join.js', () => ({
  detectRemoteVaultJoin: vi.fn(async () => false),
  completeRemoteVaultJoin: vi.fn(async () => ({ ok: true })),
  adoptActiveWorkspaceKeysFromVault: vi.fn(async () => false),
}));

vi.mock('@/store/workspace.ts', () => ({
  useWorkspaceStore: () => ({ activeId: 'ws-1', workspaces: [], retrieve: vi.fn() }),
}));

vi.mock('@/composable/useCloudWorkspaces', () => ({
  useCloudWorkspaces: () => ({ workspaces: ref([]) }),
}));

vi.mock('@/lib/api/client', () => ({
  getApiClient: () => ({}),
}));

vi.mock('@/lib/account-storage', () => ({
  loadSessionToken: vi.fn(async () => 'token'),
}));

vi.mock('@/lib/yjs/meta-store.js', () => ({
  writeStoresFromWorkspace: vi.fn(async () => {}),
  seedWorkspaceDocFromData: vi.fn(async (...args) => {
    ctl.seedCalls.push(args);
    if (ctl.seedShouldReject) throw new Error('seed failed');
    return { seededNotes: Object.keys(args[0] || {}).length, seededFolders: 0 };
  }),
}));

vi.mock('@/lib/yjs/workspace-doc.js', () => ({
  loadWorkspaceDoc: vi.fn(async () => {}),
}));

vi.mock('@/lib/native/yjs.js', () => ({
  getSnapshots: vi.fn(async () => ctl.snapshots),
}));

vi.mock('@/utils/onboarding/legacyContentToYjs.js', () => ({
  convertLegacyNotesToYjs: vi.fn(async (notes, options) => {
    ctl.convertedIds = [...(options?.alreadyConvertedIds || [])];
    ctl.convertedNoteIds = notes.map((note) => note.id);
    ctl.deletedIds = options?.deletedIds ?? null;
    return { converted: notes.length, skipped: 0, failures: [], skippedNotes: [] };
  }),
  // The real empty-paragraph check is unit-tested in
  // legacyContentToYjs.spec.js; here any non-empty snapshot counts.
  hasRealContent: vi.fn((snapshot) => (snapshot?.length ?? 0) > 0),
  ensureLegacyNotesPreview: vi.fn(),
}));

vi.mock('@/utils/onboarding/import-preferences.js', () => ({
  importLegacyPreferences: vi.fn(async () => 0),
}));

vi.mock('@/lib/debug/bridge.js', () => ({
  dumpDebugState: vi.fn(async () => {}),
}));

import { useOnboardingFlow } from '../useOnboardingFlow.js';
import { seedWorkspaceDocFromData } from '@/lib/yjs/meta-store.js';
import { writeFile } from '@/lib/native/fs';

const MARKER = '/app/.legacy-store-migrated';

const makeFlow = () =>
  useOnboardingFlow({
    router: { replace: vi.fn(async () => {}) },
    clipboard: { writeText: vi.fn() },
    runImportSource: vi.fn(async () => {}),
  });

function nonEmptySnapshot() {
  const doc = new Y.Doc();
  const paragraph = new Y.XmlElement('paragraph');
  const text = new Y.XmlText();
  text.insert(0, 'already converted');
  paragraph.insert(0, [text]);
  doc.getXmlFragment('content').insert(0, [paragraph]);
  const update = Y.encodeStateAsUpdate(doc);
  doc.destroy();
  return update;
}

beforeEach(() => {
  ctl.status = { hasLegacyData: true, alreadyMigrated: false, legacyDir: '/legacy' };
  ctl.legacyRaw = JSON.stringify({
    notes: { n1: { id: 'n1', title: 'One' }, n2: { id: 'n2', title: 'Two' } },
  });
  ctl.snapshots = { n1: nonEmptySnapshot() };
  ctl.convertedIds = [];
  ctl.seedCalls = [];
  ctl.seedShouldReject = false;
  ctl.written = [];
  vi.clearAllMocks();
});

describe('legacy import resume', () => {
  it('retries after a failed seed, skips converted notes, and writes the import marker once', async () => {
    const flow = makeFlow();
    await flow.refreshStatus();
    await flow.selectImportSource('electron');

    // First run: the Rust copy succeeds, the workspace seed throws.
    ctl.seedShouldReject = true;
    await flow.runSelectedMigration();

    expect(flow.state.error).toBe('seed failed');
    expect(writeFile).not.toHaveBeenCalledWith(MARKER, expect.anything());
    expect(ctl.written).toHaveLength(0);

    // Second run (restart): Rust only wrote the copy marker, so the status
    // still offers the import; n1's doc already has content.
    ctl.seedShouldReject = false;
    ctl.status = { hasLegacyData: true, alreadyMigrated: false, legacyDir: '/legacy' };
    await flow.refreshStatus();
    await flow.runSelectedMigration();

    expect(ctl.convertedIds).toEqual(['n1']);
    expect(ctl.seedCalls).toHaveLength(2);
    expect(Object.keys(ctl.seedCalls[1][0])).toEqual(['n1', 'n2']);
    expect(ctl.seedCalls[1][7]).toEqual({ skipExistingNotes: true });

    const markerWrites = writeFile.mock.calls.filter(([path]) => path === MARKER);
    expect(markerWrites).toHaveLength(1);
    // Written only after the successful seed.
    const markerCall = writeFile.mock.calls.findIndex(([path]) => path === MARKER);
    expect(writeFile.mock.invocationCallOrder[markerCall]).toBeGreaterThan(
      seedWorkspaceDocFromData.mock.invocationCallOrder[1],
    );

    // Third run: a completed import is still one-shot.
    ctl.status = { hasLegacyData: false, alreadyMigrated: true, legacyDir: '/legacy' };
    await flow.refreshStatus();
    await flow.runSelectedMigration();
    expect(flow.state.error).toContain('already imported');
  });

  it('never converts or seeds a note the legacy app deleted', async () => {
    ctl.legacyRaw = JSON.stringify({
      notes: {
        n1: { id: 'n1', title: 'One' },
        n2: { id: 'n2', title: 'Two' },
        n3: { id: 'n3', title: 'Deleted in the legacy app' },
      },
      deletedIds: { n3: 1700000000000 },
    });
    const flow = makeFlow();
    await flow.refreshStatus();
    await flow.selectImportSource('electron');
    await flow.runSelectedMigration();

    expect(flow.state.error).toBe('');
    // n3 never reaches the converter (source filter), and the deleted set is
    // passed as a second guard.
    expect(ctl.convertedNoteIds).toEqual(['n1', 'n2']);
    expect(ctl.deletedIds).toEqual(new Set(['n3']));
    // The meta seed receives the deletions too, so it cannot recreate n3.
    expect(ctl.seedCalls[0][4]).toEqual({ n3: 1700000000000 });
    expect(ctl.seedCalls[0][7]).toEqual({ skipExistingNotes: true });
    expect(ctl.written.filter(([path]) => path === MARKER)).toHaveLength(1);
  });
});
