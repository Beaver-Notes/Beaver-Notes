import { beforeEach, describe, expect, it, vi } from 'vitest';
import { createPinia, setActivePinia } from 'pinia';

// Adding an account moves the app to the arriving account's workspace. Notes
// made before the account existed live in a local-only workspace, and a new
// account ADOPTS that workspace (the device renames it to the id the server
// minted) instead of receiving a copy of its notes. This pins the adoption and
// the settings marker that has to survive the pool swap; the move offer for an
// account that already existed is pinned by workspace-twin.spec.js.
const {
  blobs,
  noteData,
  localWorkspace,
  docNoteIds,
  getSnapshotsSpy,
  appendBatchSpy,
  seedSpy,
  localNotesCopiedSpy,
  markCopiedSpy,
  archiveSpy,
  adoptSpy,
  confirmSpy,
  fetchWorkspacesSpy,
  switchLocalWorkspaceSpy,
  cloudRegistered,
  requireRegistration,
} = vi.hoisted(() => ({
  blobs: new Map(),
  noteData: {},
  localWorkspace: { value: null },
  docNoteIds: { value: [] },
  getSnapshotsSpy: vi.fn(async () => ({})),
  appendBatchSpy: vi.fn(async () => 0),
  seedSpy: vi.fn(async () => ({ seededNotes: 0 })),
  localNotesCopiedSpy: vi.fn(async () => false),
  markCopiedSpy: vi.fn(async () => {}),
  archiveSpy: vi.fn(async () => {}),
  // Adoption is a native rename: the active workspace becomes the account's
  // id and stops being local-only, which is what makes the copy unnecessary.
  adoptSpy: vi.fn(async ({ targetId }) => {
    localWorkspace.value = { id: targetId, cloudSync: true };
    return { id: targetId, name: 'Default', cloudSync: true, workspaceType: 'personal' };
  }),
  confirmSpy: vi.fn(),
  // Cloud workspaces only become switchable once the native registry knows
  // them. The app registers them through fetchWorkspaces(); a switch before
  // that fails with "Workspace not found", which is what we simulate here.
  cloudRegistered: { value: false },
  requireRegistration: { value: false },
  fetchWorkspacesSpy: vi.fn(async () => {
    cloudRegistered.value = true;
  }),
  switchLocalWorkspaceSpy: vi.fn(async (id) => {
    if (requireRegistration.value && !cloudRegistered.value) {
      throw new Error(`Workspace not found: ${id}`);
    }
    localWorkspace.value = { id, cloudSync: true };
  }),
}));

vi.mock('@/lib/native/security', () => ({
  isEncryptionAvailable: vi.fn(async () => true),
  encryptString: vi.fn(async (s) => `cipher:${s}`),
  decryptString: vi.fn(async (s) => s.replace(/^cipher:/, '')),
  storeSecureBlob: vi.fn(async (key, value) => {
    blobs.set(key, value);
  }),
  fetchSecureBlob: vi.fn(async (key) => blobs.get(key) ?? null),
  clearSecureBlob: vi.fn(async (key) => {
    blobs.delete(key);
  }),
}));

vi.mock('@/lib/api/auth', () => ({
  logout: vi.fn(async () => ({})),
  passwordLogin: vi.fn(async () => ({
    token: 'tok',
    user: { id: 'n1', email: 'new@test.test' },
    subscription: { plan: 'pro' },
  })),
  // Registration replies often carry only the session token and the created
  // organization, with the user id living in the profile fetched afterwards.
  // A server that accepts a client workspace id answers with that id as the
  // account's workspace, which is what makes adoption verifiable.
  passwordRegister: vi.fn(async (email, password, options) => ({
    token: 'tok',
    organization: { id: 'o1', workspaces: [{ id: 'w-new', name: 'Untitled Workspace' }] },
    workspace: options?.workspaceId ? { id: options.workspaceId, role: 'owner' } : { id: 'w-new', role: 'owner' },
  })),
}));
vi.mock('@/lib/api/account', () => ({
  getAccount: vi.fn(async () => ({
    profile: { id: 'n1', email: 'new@test.test', kemPublicKey: 'pk' },
    subscription: { plan: 'pro' },
    organizations: [{ id: 'o1', workspaces: [{ id: 'w-new', name: 'New Team' }] }],
    devices: [],
  })),
}));
vi.mock('@/utils/sync/sync-repository.js', () => ({ getSyncDeviceId: vi.fn(async () => 'dev-1') }));
vi.mock('@/composable/useNoteYjs.js', () => ({ flushAllNoteYjsPending: vi.fn(async () => {}) }));
vi.mock('@/lib/sync/ws-sync.js', () => ({
  getWsSync: () => ({ stop: vi.fn(), start: vi.fn() }),
}));
vi.mock('@/lib/yjs/workspace-doc.js', () => ({ flushPendingMetaUpdates: vi.fn(async () => {}) }));
vi.mock('@/lib/yjs/meta-doc.js', () => ({
  destroyWorkspaceDoc: vi.fn(),
  getWorkspaceDoc: () => ({
    getMap: () => new Map(docNoteIds.value.map((id) => [id, {}])),
  }),
}));
vi.mock('@/store/note', () => ({
  useNoteStore: () => ({ data: noteData, syncInProgress: false }),
  clearNoteContentSignatures: vi.fn(),
}));
vi.mock('@/store/comment', () => ({ useCommentStore: () => ({ reset: vi.fn() }) }));
vi.mock('@/store/collaborator', () => ({ useCollaboratorStore: () => ({ reset: vi.fn() }) }));
vi.mock('@/store/workspace', () => ({
  useWorkspaceStore: () => ({
    activeId: null,
    reset: vi.fn(),
    retrieve: vi.fn(async () => {}),
  }),
}));
vi.mock('@/store/folder', () => ({ useFolderStore: () => ({ data: {} }) }));
vi.mock('@/store/label', () => ({ useLabelStore: () => ({ data: [], colors: {} }) }));
vi.mock('@/utils/note/search.js', () => ({ clearSearchIndex: vi.fn() }));
vi.mock('@/utils/sync/rust-shim.js', () => ({
  stopRustSync: vi.fn(async () => {}),
  startRustSync: vi.fn(async () => {}),
  kickRustSync: vi.fn(),
  isRustSyncActive: () => false,
}));

vi.mock('@/composable/useCloudWorkspaces', async (importOriginal) => {
  const actual = await importOriginal();
  return {
    ...actual,
    useCloudWorkspaces: () => ({
      ...actual.useCloudWorkspaces(),
      teardownLiveWorkspaceState: vi.fn(async () => {}),
      fetchWorkspaces: fetchWorkspacesSpy,
    }),
  };
});
vi.mock('@/lib/native/workspaces', () => ({
  // The pool swap makes the account workspace the active one.
  switchLocalWorkspace: switchLocalWorkspaceSpy,
  listLocalWorkspaces: vi.fn(async () => []),
  getActiveLocalWorkspace: vi.fn(async () => localWorkspace.value),
  localNotesCopied: localNotesCopiedSpy,
  markLocalNotesCopied: markCopiedSpy,
  archiveLocalWorkspace: archiveSpy,
  adoptLocalWorkspace: adoptSpy,
}));
vi.mock('@/lib/dialog', () => ({
  useDialog: () => ({ confirm: confirmSpy, alert: vi.fn() }),
}));
vi.mock('@/composable/useAppShell', () => ({ runWorkspaceInit: vi.fn(async () => {}) }));
vi.mock('@/utils/crypto/identity', () => ({
  loadOrCreateIdentity: vi.fn(async () => ({ publicKeyHex: 'pk', privateKeyHex: 'sk' })),
  publishIdentity: vi.fn(async () => ({ ok: true })),
}));
vi.mock('@/utils/sync/shared-keys', () => ({ clearSharedSyncKeys: vi.fn(async () => {}) }));
vi.mock('@/lib/native/yjs', () => ({
  getSnapshots: getSnapshotsSpy,
  appendBatch: appendBatchSpy,
}));
vi.mock('@/lib/yjs/helpers', () => ({ getDeviceId: () => 'dev-1' }));
vi.mock('@/lib/yjs/meta-store', () => ({
  seedWorkspaceDocFromData: seedSpy,
  writeStoresFromWorkspace: vi.fn(async () => {}),
}));

// Model the native settings pool per workspace. workspace_switch points Rust at
// a fresh settings.db, so reads after the swap see the arriving workspace's
// rows. The real Pinia settings store reads/writes through the storage adapter.
const { settingsPools, activePool } = vi.hoisted(() => ({
  settingsPools: { value: {} },
  activePool: { value: 'default' },
}));
vi.mock('@/lib/native/storage', () => ({
  getStoredValue: vi.fn(async (_name, key, def) => {
    const pool = settingsPools.value[activePool.value] || {};
    return key in pool ? pool[key] : def;
  }),
  setStoredValue: vi.fn(async (_name, key, value) => {
    const pool = (settingsPools.value[activePool.value] ||= {});
    pool[key] = value;
  }),
}));

vi.mock('@/lib/native/workspaces', async (importOriginal) => {
  const actual = await importOriginal();
  return {
    ...actual,
    switchLocalWorkspace: async (id) => {
      await switchLocalWorkspaceSpy(id);
      activePool.value = id;
    },
    getActiveLocalWorkspace: vi.fn(async () => localWorkspace.value),
    localNotesCopied: localNotesCopiedSpy,
    markLocalNotesCopied: markCopiedSpy,
    archiveLocalWorkspace: archiveSpy,
    adoptLocalWorkspace: adoptSpy,
  };
});

import { useAccountAuth } from '@/composable/useAccountAuth';
import { useSettingsStore } from '@/store/settings';
import { clearIndex } from '@/lib/accounts-index';

describe('adding an account to an install with local notes', () => {
  let signIn = null;

  beforeEach(async () => {
    setActivePinia(createPinia());
    localStorage.clear();
    blobs.clear();
    vi.clearAllMocks();
    for (const key of Object.keys(noteData)) delete noteData[key];
    localWorkspace.value = { id: 'default', cloudSync: false };
    docNoteIds.value = [];
    getSnapshotsSpy.mockResolvedValue({ n1: 'AAAA' });
    localNotesCopiedSpy.mockResolvedValue(false);
    markCopiedSpy.mockResolvedValue(undefined);
    archiveSpy.mockResolvedValue(undefined);
    confirmSpy.mockReset();
    cloudRegistered.value = false;
    requireRegistration.value = false;
    // Fresh install: onboarding was completed in the local workspace, so the
    // native settings pool for 'default' holds the marker and the JS mirror
    // shows it. The arriving cloud workspace has an empty settings pool.
    settingsPools.value = { default: { onboardingCompleted: true } };
    activePool.value = 'default';
    await useSettingsStore().load();
    localStorage.setItem('onboardingCompleted', 'true');
    await clearIndex();
    signIn = useAccountAuth().signInWithPassword;
  });

  it('hands the workspace to a new account instead of copying its notes', async () => {
    noteData.n1 = { id: 'n1', title: 'Before the account' };
    confirmSpy.mockImplementation(async (options) => {
      await options.onConfirm();
    });

    await useAccountAuth().signUpWithPassword('new@test.test', 'password123456');

    // Adoption: the register call names the workspace, and the device renames
    // its own workspace to that id. Nothing is copied and nothing is asked.
    expect(adoptSpy).toHaveBeenCalledTimes(1);
    const call = adoptSpy.mock.calls[0][0];
    expect(call.id).toBe('default');
    expect(call.targetId).toMatch(/^[0-9a-f-]{36}$/);
    expect(appendBatchSpy).not.toHaveBeenCalled();
    expect(seedSpy).not.toHaveBeenCalled();
    expect(confirmSpy).not.toHaveBeenCalled();
  });

  it('gates settings through the native adoption rename and reloads after', async () => {
    const settings = useSettingsStore();
    const calls = [];
    vi.spyOn(settings, 'beginWorkspaceChange').mockImplementation(async () => {
      calls.push('begin');
    });
    vi.spyOn(settings, 'endWorkspaceChange').mockImplementation(async () => {
      calls.push('end');
    });
    const adoptImpl = adoptSpy.getMockImplementation();
    adoptSpy.mockImplementationOnce(async (args) => {
      calls.push('adopt');
      return adoptImpl(args);
    });

    await useAccountAuth().signUpWithPassword('new@test.test', 'password123456');

    expect(calls.slice(0, 3)).toEqual(['begin', 'adopt', 'end']);
  });

  it('keeps the workspace local when the server did not adopt its id', async () => {
    noteData.n1 = { id: 'n1', title: 'Before the account' };
    const { passwordRegister } = await import('@/lib/api/auth');
    // An older server ignores the field and mints an id of its own. Renaming to
    // the client's id would put the notes in a workspace no account can reach.
    passwordRegister.mockResolvedValueOnce({
      token: 'tok',
      organization: { id: 'o1' },
      workspace: { id: 'w-minted', role: 'owner' },
    });
    confirmSpy.mockImplementation(async (options) => {
      await options.onCancel();
    });

    await useAccountAuth().signUpWithPassword('new@test.test', 'password123456');

    expect(adoptSpy).not.toHaveBeenCalled();
    // No rename, and nothing copied behind the user's back: the account moved to
    // the workspace the server minted, and the move offer is the only way across.
    expect(appendBatchSpy).not.toHaveBeenCalled();
    expect(seedSpy).not.toHaveBeenCalled();
  });

  it('registers the cloud workspace before switching into it', async () => {
    noteData.n1 = { id: 'n1', title: 'Before the account' };
    // A freshly created account's cloud workspace is not in the native
    // registry until fetchWorkspaces() runs. Simulate the real native guard:
    // switching before registration throws "Workspace not found".
    requireRegistration.value = true;
    confirmSpy.mockImplementation(async (options) => {
      await options.onConfirm();
    });

    await useAccountAuth().signUpWithPassword('new@test.test', 'password123456');

    expect(fetchWorkspacesSpy).toHaveBeenCalled();
    expect(appendBatchSpy).not.toHaveBeenCalled();
    expect(seedSpy).not.toHaveBeenCalled();
  });

  it('carries onboardingCompleted into the arriving workspace so a restart goes straight to Home', async () => {
    // The switch swaps the settings pool for the arriving workspace's own
    // settings.db, which starts empty. The install-wide marker has to survive
    // it, or the next restart opens onboarding over an intact vault.
    await signIn('new@test.test', 'password');

    // The native settings pool of the arriving cloud workspace must hold the
    // marker; otherwise getSetting('onboardingCompleted') returns false on
    // restart and the router sends the user back through onboarding.
    expect(settingsPools.value['w-new']?.onboardingCompleted).toBe(true);
  });
});
