import { describe, it, expect, vi, beforeEach } from 'vitest';

// Client-driven workspace-key rotation: the server stores opaque envelopes and
// only raises a marker, so these tests pin the client half end to end with the
// network/crypto edges mocked and the orchestration real.

const OLD = '11'.repeat(32);
const NEW = '22'.repeat(32);
const WINNER = '33'.repeat(32);

const state = vi.hoisted(() => ({
  storage: new Map(),
  activeId: 'ws-1',
  cachedKey: '11'.repeat(32),
  cachedPrevious: [],
  vaultUnlocked: true,
  workspaceDocNotes: ['n1', 'n2'],
  ownKeyIds: ['n1'],
}));

const api = vi.hoisted(() => ({
  rotateWorkspaceKey: vi.fn(),
  getWorkspacePublicKeys: vi.fn(),
  getWorkspaceMembers: vi.fn(),
  getWorkspaceKeyRecord: vi.fn(),
  recoverWorkspaceKeyFromRecord: vi.fn(),
  setCachedWorkspaceKey: vi.fn(),
  buildVaultWrappedKeys: vi.fn(),
  unwrapWorkspaceKeysFromVault: vi.fn(),
}));

const noteApi = vi.hoisted(() => ({
  rotateNoteKeyForRemaining: vi.fn(),
  verifyRecoveredNoteKey: vi.fn(),
  generateNoteKeyHex: vi.fn(),
  wrapNoteKeyForRecipient: vi.fn(),
  getCachedNoteKey: vi.fn(),
  recoverNoteKeyFromEnvelopes: vi.fn(),
}));

vi.mock('@/lib/storage', () => ({
  useStorage: () => ({
    get: async (key, def) => state.storage.get(key) ?? def,
    set: async (key, value) => {
      state.storage.set(key, JSON.parse(JSON.stringify(value)));
    },
    delete: async (key) => {
      state.storage.delete(key);
    },
  }),
}));

vi.mock('@/store/workspace', () => ({
  useWorkspaceStore: () => ({ get activeId() { return state.activeId; } }),
}));

vi.mock('@/lib/api/workspaces', () => ({
  getCachedWorkspaceKey: vi.fn(() => state.cachedKey),
  getCachedWorkspacePreviousKeys: vi.fn(() => state.cachedPrevious),
  rotateWorkspaceKey: (...args) => api.rotateWorkspaceKey(...args),
  getWorkspacePublicKeys: (...args) => api.getWorkspacePublicKeys(...args),
  getWorkspaceMembers: (...args) => api.getWorkspaceMembers(...args),
  getWorkspaceKeyRecord: (...args) => api.getWorkspaceKeyRecord(...args),
  recoverWorkspaceKeyFromRecord: (...args) => api.recoverWorkspaceKeyFromRecord(...args),
  setCachedWorkspaceKey: (...args) => api.setCachedWorkspaceKey(...args),
  buildVaultWrappedKeys: (...args) => api.buildVaultWrappedKeys(...args),
  unwrapWorkspaceKeysFromVault: async (...args) =>
    state.vaultUnlocked ? api.unwrapWorkspaceKeysFromVault(...args) : null,
}));

vi.mock('@/utils/crypto/note-key', () => ({
  generateNoteKeyHex: (...args) => noteApi.generateNoteKeyHex(...args),
  buildNoteKeyPayload: (current, previous = []) =>
    JSON.stringify({ v: 1, cur: current, prev: previous.filter(Boolean) }),
  wrapNoteKeyForRecipient: (...args) => noteApi.wrapNoteKeyForRecipient(...args),
  getCachedNoteKey: (...args) => noteApi.getCachedNoteKey(...args),
  recoverNoteKeyFromEnvelopes: (...args) => noteApi.recoverNoteKeyFromEnvelopes(...args),
}));

vi.mock('@/utils/crypto/collab', () => ({
  importCollabKey: async (hex) => ({ hex }),
}));

vi.mock('@/utils/crypto/comment-crypto', () => ({
  decryptName: async (key, sealed) => (sealed === 'old-name' ? 'Team' : `plain(${sealed})`),
  encryptName: async (key, plain) => `enc(${key.hex},${plain})`,
}));

vi.mock('@/utils/crypto/identity', () => ({
  loadOrCreateIdentity: async () => ({ privateKeyHex: 'sk' }),
}));

vi.mock('@/lib/api/collaboration', () => ({
  getCollaborationKey: vi.fn(async () => ({ wrappedKeys: [], noteHasKey: false })),
}));

vi.mock('@/lib/yjs/meta-doc', () => ({
  getWorkspaceDoc: () => ({
    getMap: () => ({ keys: () => state.workspaceDocNotes }),
  }),
}));

vi.mock('@/utils/sync/note-own-key-registry', () => ({
  listNoteOwnKeyIds: async () => state.ownKeyIds,
}));

vi.mock('@/composable/useNoteSharing', () => ({
  useNoteSharing: () => ({
    rotateNoteKeyForRemaining: (...args) => noteApi.rotateNoteKeyForRemaining(...args),
  }),
  verifyRecoveredNoteKey: (...args) => noteApi.verifyRecoveredNoteKey(...args),
}));

import {
  autoRotateWorkspaceKeys,
  flushWorkspaceRotationQueue,
  resetWorkspaceKeyRotationState,
  rotateWorkspaceKeyIfNeeded,
} from '../workspace-key-rotation.js';

function workspace(overrides = {}) {
  return {
    id: 'ws-1',
    name: 'Team',
    nameEncrypted: 'old-name',
    role: 'owner',
    keyRotationNeeded: true,
    wrappedKeys: [{ deviceId: 'd-self', wrappedKey: 'env' }],
    vaultWrappedKeys: 'vault-old',
    ...overrides,
  };
}

function members() {
  return [
    { userId: 'self', role: 'owner' },
    { userId: 'bob', role: 'editor' },
  ];
}

function publicKeys() {
  return [
    { userId: 'self', deviceId: 'd-self', kemPublicKey: 'pk-self', hasEnvelope: true },
    { userId: 'bob', deviceId: 'd-bob', kemPublicKey: 'pk-bob', hasEnvelope: true },
    // Stale row for a removed member: never a recipient.
    { userId: 'removed', deviceId: 'd-removed', kemPublicKey: 'pk-removed', hasEnvelope: true },
  ];
}

beforeEach(() => {
  vi.clearAllMocks();
  state.storage.clear();
  state.activeId = 'ws-1';
  state.cachedKey = OLD;
  state.cachedPrevious = [];
  state.vaultUnlocked = true;
  state.workspaceDocNotes = ['n1', 'n2'];
  state.ownKeyIds = ['n1'];
  resetWorkspaceKeyRotationState();

  api.rotateWorkspaceKey.mockResolvedValue({ stored: 2, generation: 2 });
  api.getWorkspacePublicKeys.mockResolvedValue(publicKeys());
  api.getWorkspaceMembers.mockResolvedValue({ members: members() });
  api.unwrapWorkspaceKeysFromVault.mockResolvedValue({
    workspaceKeyHex: OLD,
    previousWorkspaceKeys: [],
  });
  api.recoverWorkspaceKeyFromRecord.mockResolvedValue(null);
  api.getWorkspaceKeyRecord.mockResolvedValue(null);
  api.buildVaultWrappedKeys.mockImplementation(
    async (current, previous = []) => `vault(${current}|${previous.join(',')})`
  );

  noteApi.generateNoteKeyHex.mockResolvedValue(NEW);
  noteApi.wrapNoteKeyForRecipient.mockImplementation(
    async (publicKey, payload) => `wrapped(${publicKey}|${payload})`
  );
  noteApi.getCachedNoteKey.mockImplementation((noteId) =>
    noteId === 'n1' ? 'note-old-key' : null
  );
  noteApi.rotateNoteKeyForRemaining.mockResolvedValue('note-new-key');
});

describe('workspace key rotation', () => {
  it('wraps every remaining member device and never the removed user', async () => {
    const ws = workspace();

    const result = await rotateWorkspaceKeyIfNeeded(ws, { baseUrl: 'https://api.test' });

    expect(result.rotated).toBe(true);
    expect(api.rotateWorkspaceKey).toHaveBeenCalledTimes(1);
    const [workspaceId, body, options] = api.rotateWorkspaceKey.mock.calls[0];
    expect(workspaceId).toBe('ws-1');
    expect(options).toEqual({ baseUrl: 'https://api.test' });
    expect(body.recipients.map((r) => `${r.userId}:${r.deviceId}`)).toEqual([
      'self:d-self',
      'bob:d-bob',
    ]);
    expect(body.recipients.some((r) => r.userId === 'removed')).toBe(false);
    // Every envelope carries the new current key plus the archived old one.
    const expectedRing = JSON.stringify({ v: 1, cur: NEW, prev: [OLD] });
    for (const recipient of body.recipients) {
      expect(recipient.wrappedKey).toBe(`wrapped(${recipient.userId === 'self' ? 'pk-self' : 'pk-bob'}|${expectedRing})`);
    }
    // Name and vault copy are re-sealed under the new key.
    expect(body.nameEncrypted).toBe(`enc(${NEW},Team)`);
    expect(body.vaultWrappedKeys).toBe(`vault(${NEW}|${OLD})`);
    // Cache and marker follow the successful rotation.
    expect(api.setCachedWorkspaceKey).toHaveBeenCalledWith('ws-1', NEW, [OLD]);
    expect(ws.keyRotationNeeded).toBe(false);
    expect(ws.nameEncrypted).toBe(`enc(${NEW},Team)`);
    expect(ws.vaultWrappedKeys).toBe(`vault(${NEW}|${OLD})`);
  });

  it('keeps the marker and the cache when the server reports rotation_incomplete', async () => {
    const ws = workspace();
    api.rotateWorkspaceKey.mockRejectedValue(
      Object.assign(new Error('incomplete'), {
        code: 'rotation_incomplete',
        body: { missingUserIds: ['bob'] },
      })
    );

    const result = await rotateWorkspaceKeyIfNeeded(ws);

    expect(result).toMatchObject({ rotated: false, reason: 'incomplete', missingUserIds: ['bob'] });
    expect(ws.keyRotationNeeded).toBe(true);
    expect(api.setCachedWorkspaceKey).not.toHaveBeenCalled();
  });

  it('refreshes a stale cached key from the record before rotating', async () => {
    const ws = workspace();
    // Another device rotated after this one persisted its cache.
    api.recoverWorkspaceKeyFromRecord.mockResolvedValue(WINNER);

    await rotateWorkspaceKeyIfNeeded(ws);

    const payload = JSON.parse(noteApi.wrapNoteKeyForRecipient.mock.calls[0][1]);
    expect(payload.prev).toEqual([WINNER]);
    expect(payload.prev).not.toContain(OLD);
  });

  it('keeps the marker when the rotation request itself fails', async () => {
    const ws = workspace();
    api.rotateWorkspaceKey.mockRejectedValue(new Error('network down'));

    await expect(rotateWorkspaceKeyIfNeeded(ws)).rejects.toThrow('network down');

    expect(ws.keyRotationNeeded).toBe(true);
    expect(api.setCachedWorkspaceKey).not.toHaveBeenCalled();
  });

  it('re-reads the record after an uncertain failure so a lost response cannot leave a stale key', async () => {
    const ws = workspace();
    api.rotateWorkspaceKey.mockRejectedValue(new Error('timeout'));
    api.getWorkspaceKeyRecord.mockResolvedValue({
      id: 'ws-1',
      keyRotationNeeded: false,
      wrappedKeys: [{ deviceId: 'd-self', wrappedKey: 'env-new' }],
    });
    api.recoverWorkspaceKeyFromRecord.mockResolvedValue(WINNER);

    await expect(rotateWorkspaceKeyIfNeeded(ws)).rejects.toThrow('timeout');

    // Pre-check recovery, then the reconciliation read after the failure.
    expect(api.recoverWorkspaceKeyFromRecord).toHaveBeenCalledTimes(2);
    expect(ws.keyRotationNeeded).toBe(false);
  });

  it('does not rotate when a remaining member has no registered device public key', async () => {
    const ws = workspace();
    api.getWorkspacePublicKeys.mockResolvedValue([
      { userId: 'self', deviceId: 'd-self', kemPublicKey: 'pk-self' },
    ]);

    const result = await rotateWorkspaceKeyIfNeeded(ws);

    expect(result).toMatchObject({ rotated: false, reason: 'missing-device-key' });
    expect(result.missingUserIds).toEqual(['bob']);
    expect(api.rotateWorkspaceKey).not.toHaveBeenCalled();
    expect(ws.keyRotationNeeded).toBe(true);
  });

  it('skips a workspace with a vault copy while the vault is locked', async () => {
    state.vaultUnlocked = false;
    const ws = workspace();

    const result = await rotateWorkspaceKeyIfNeeded(ws);

    expect(result).toMatchObject({ rotated: false, reason: 'vault-locked' });
    expect(api.rotateWorkspaceKey).not.toHaveBeenCalled();
    expect(ws.keyRotationNeeded).toBe(true);
  });

  it('retries once after a rotation_conflict, on the winner generation', async () => {
    const ws = workspace();
    api.rotateWorkspaceKey
      .mockRejectedValueOnce(
        Object.assign(new Error('conflict'), { code: 'rotation_conflict' })
      )
      .mockResolvedValueOnce({ stored: 2, generation: 3 });
    api.getWorkspaceKeyRecord.mockResolvedValue({
      id: 'ws-1',
      keyRotationNeeded: true,
      nameEncrypted: 'winner-name',
      vaultWrappedKeys: 'vault-winner',
      wrappedKeys: [{ deviceId: 'd-self', wrappedKey: 'env-winner' }],
    });
    state.cachedPrevious = [];
    api.recoverWorkspaceKeyFromRecord.mockResolvedValue(WINNER);
    noteApi.generateNoteKeyHex.mockResolvedValue('44'.repeat(32));

    const result = await rotateWorkspaceKeyIfNeeded(ws);

    expect(result.rotated).toBe(true);
    expect(api.rotateWorkspaceKey).toHaveBeenCalledTimes(2);
    const payloads = noteApi.wrapNoteKeyForRecipient.mock.calls.map(([, payload]) =>
      JSON.parse(payload)
    );
    expect(payloads.at(-1).prev).toEqual([WINNER]);
  });

  it('stops after a conflict when the winner already cleared the marker', async () => {
    const ws = workspace();
    api.rotateWorkspaceKey.mockRejectedValue(
      Object.assign(new Error('conflict'), { code: 'rotation_conflict' })
    );
    api.getWorkspaceKeyRecord.mockResolvedValue({ id: 'ws-1', keyRotationNeeded: false });

    const result = await rotateWorkspaceKeyIfNeeded(ws);

    expect(result).toMatchObject({ rotated: false, reason: 'conflict-resolved' });
    expect(api.rotateWorkspaceKey).toHaveBeenCalledTimes(1);
    expect(ws.keyRotationNeeded).toBe(false);
  });

  it('auto-rotation only touches flagged workspaces', async () => {
    const flagged = workspace();
    const clean = workspace({ id: 'ws-2', keyRotationNeeded: false });
    api.getWorkspacePublicKeys.mockResolvedValue(publicKeys());
    api.getWorkspaceMembers.mockResolvedValue({ members: members() });

    await autoRotateWorkspaceKeys([flagged, clean], {
      activeId: 'ws-1',
      // Keep the fire-and-forget queue flush on the mocked API instead of
      // falling back to the account server URL and doing real DNS.
      baseUrl: 'https://api.test',
    });

    expect(api.rotateWorkspaceKey).toHaveBeenCalledTimes(1);
    expect(api.rotateWorkspaceKey.mock.calls[0][0]).toBe('ws-1');
  });
});

describe('note sweep retries durably', () => {
  it('re-enqueues a failed note rotation and clears it on the next flush', async () => {
    const ws = workspace({ vaultWrappedKeys: null });
    noteApi.rotateNoteKeyForRemaining.mockRejectedValueOnce(new Error('offline'));

    await rotateWorkspaceKeyIfNeeded(ws, { baseUrl: 'https://api.test' });
    // Let the queued sweep persist before flushing.
    await vi.waitFor(() => expect(state.storage.get('wsKeyRotationQueue')).toBeTruthy());

    await flushWorkspaceRotationQueue({ baseUrl: 'https://api.test' });

    // The sweep tried n1 (own key), failed, and left a durable note retry.
    const queued = state.storage.get('wsKeyRotationQueue');
    expect(queued).toEqual([
      expect.objectContaining({ noteId: 'n1', workspaceId: 'ws-1', attempts: 1 }),
    ]);

    // Simulate a restart: in-memory state is gone, the SQLite queue is not.
    resetWorkspaceKeyRotationState();
    await flushWorkspaceRotationQueue({ baseUrl: 'https://api.test' });

    expect(state.storage.get('wsKeyRotationQueue')).toBeUndefined();
    expect(noteApi.rotateNoteKeyForRemaining).toHaveBeenCalledTimes(2);
    expect(noteApi.rotateNoteKeyForRemaining).toHaveBeenLastCalledWith(
      'n1',
      'note-old-key',
      { takeover: true }
    );
  });

  it('keeps a note retry when the previous key cannot be recovered', async () => {
    noteApi.getCachedNoteKey.mockReturnValue(null);
    noteApi.recoverNoteKeyFromEnvelopes.mockResolvedValue(null);
    // Seed a pending sweep; the note key cannot be recovered for this device.
    noteApi.rotateNoteKeyForRemaining.mockRejectedValueOnce(new Error('offline'));
    state.storage.set('wsKeyRotationQueue', [
      { sweep: true, workspaceId: 'ws-1', attempts: 0, updatedAt: 1 },
    ]);
    await flushWorkspaceRotationQueue({ baseUrl: 'https://api.test' });

    expect(state.storage.get('wsKeyRotationQueue')).toEqual([
      expect.objectContaining({ noteId: 'n1', attempts: 1 }),
    ]);
    expect(noteApi.rotateNoteKeyForRemaining).not.toHaveBeenCalled();
  });
});
