import { useStorage } from '@/lib/storage';
import { useWorkspaceStore } from '@/store/workspace';
import { getActiveAccountId } from '@/lib/accounts-index';
import { logger } from '@/utils/logger';
import {
  buildVaultWrappedKeys,
  getCachedWorkspaceKey,
  getCachedWorkspacePreviousKeys,
  getWorkspaceKeyRecord,
  getWorkspaceMembers,
  getWorkspacePublicKeys,
  recoverWorkspaceKeyFromRecord,
  rotateWorkspaceKey,
  setCachedWorkspaceKey,
  unwrapWorkspaceKeysFromVault,
} from '@/lib/api/workspaces';
import {
  buildNoteKeyPayload,
  generateNoteKeyHex,
  getCachedNoteKey,
  recoverNoteKeyFromEnvelopes,
  wrapNoteKeyForRecipient,
} from '@/utils/crypto/note-key';
import { importCollabKey } from '@/utils/crypto/collab';
import { decryptName, encryptName } from '@/utils/crypto/comment-crypto';
import { loadOrCreateIdentity } from '@/utils/crypto/identity';
import { getCollaborationKey } from '@/lib/api/collaboration';
import { getWorkspaceDoc } from '@/lib/yjs/meta-doc';
import { listNoteOwnKeyIds } from '@/utils/sync/note-own-key-registry';

// Client-driven workspace-key rotation after a member removal.
//
// The server only stores opaque envelopes and raises a marker
// (`keyRotationNeeded`); a client that still holds the workspace key must mint
// the next generation, re-wrap it for every remaining member device and re-seal
// the workspace name + vault copy. The removed member is never in the recipient
// list because it is built from the current member list.
//
// Rotation is serialized per workspace and is idempotent to retry: a failed
// attempt stores nothing, and a conflict means someone else already rotated, so
// we refresh the record and retry once against the winner's generation.
const rotationsInFlight = new Map();

// Durable local retry queue (SQLite data store, no localStorage mirror):
//   { sweep: true, workspaceId }   -> rotate per-note keys of a rotated workspace
//   { noteId, workspaceId }        -> retry one note whose rotation failed
// The sweep is kept until the workspace is active again, because only then is
// its note list available locally.
const QUEUE_KEY = 'wsKeyRotationQueue';
const MAX_NOTE_RETRY_ATTEMPTS = 10;
let queueChain = Promise.resolve();
let flushInFlight = null;

function dedupeKeys(keys) {
  const out = [];
  for (const key of keys) {
    if (typeof key === 'string' && key && !out.includes(key)) out.push(key);
  }
  return out;
}

function sanitizeEntry(entry) {
  if (!entry || typeof entry !== 'object') return null;
  const attempts = Number(entry.attempts) || 0;
  const updatedAt = Number(entry.updatedAt) || 0;
  const accountId = typeof entry.accountId === 'string' ? entry.accountId : '';
  if (entry.sweep === true) {
    if (typeof entry.workspaceId !== 'string' || !entry.workspaceId) return null;
    return { sweep: true, workspaceId: entry.workspaceId, accountId, attempts, updatedAt };
  }
  if (typeof entry.noteId !== 'string' || !entry.noteId) return null;
  return {
    noteId: entry.noteId,
    workspaceId: typeof entry.workspaceId === 'string' ? entry.workspaceId : '',
    accountId,
    attempts,
    updatedAt,
  };
}

async function readQueue() {
  try {
    const raw = await useStorage().get(QUEUE_KEY, []);
    return Array.isArray(raw) ? raw.map(sanitizeEntry).filter(Boolean) : [];
  } catch {
    return [];
  }
}

async function writeQueue(queue) {
  try {
    if (queue.length) await useStorage().set(QUEUE_KEY, queue);
    else await useStorage().delete(QUEUE_KEY);
  } catch (err) {
    logger.warn('[workspace-rotation] could not persist the retry queue:', err?.message || err);
  }
}

// Read-modify-write serialized so a sweep enqueue cannot clobber a note retry
// (or its removal) written by a concurrent flush.
function mutateQueue(mutator) {
  const run = queueChain.then(async () => {
    const queue = await readQueue();
    const next = mutator(queue.map((entry) => ({ ...entry }))) ?? queue;
    await writeQueue(next);
    return next;
  });
  queueChain = run.then(
    () => undefined,
    () => undefined
  );
  return run;
}

function enqueueNoteRotationRetry(noteId, workspaceId) {
  if (!noteId) return Promise.resolve();
  return mutateQueue((queue) => {
    const existing = queue.find((entry) => !entry.sweep && entry.noteId === noteId);
    if (existing) {
      existing.attempts += 1;
      existing.updatedAt = Date.now();
      if (workspaceId) existing.workspaceId = workspaceId;
      return queue;
    }
    queue.push({
      noteId,
      workspaceId: workspaceId || '',
      accountId: getActiveAccountId() || '',
      attempts: 1,
      updatedAt: Date.now(),
    });
    return queue;
  });
}

function enqueueWorkspaceNoteSweep(workspaceId) {
  if (!workspaceId) return Promise.resolve();
  return mutateQueue((queue) => {
    if (queue.some((entry) => entry.sweep && entry.workspaceId === workspaceId)) {
      return queue;
    }
    queue.push({
      sweep: true,
      workspaceId,
      accountId: getActiveAccountId() || '',
      attempts: 0,
      updatedAt: Date.now(),
    });
    return queue;
  });
}

function removeQueueEntries(predicate) {
  return mutateQueue((queue) => queue.filter((entry) => !predicate(entry)));
}

export function resetWorkspaceKeyRotationState() {
  rotationsInFlight.clear();
  queueChain = Promise.resolve();
  flushInFlight = null;
}

function serializeRotation(workspaceId, task) {
  const running = rotationsInFlight.get(workspaceId);
  if (running) return running;
  const run = Promise.resolve()
    .then(task)
    .finally(() => {
      if (rotationsInFlight.get(workspaceId) === run) rotationsInFlight.delete(workspaceId);
    });
  rotationsInFlight.set(workspaceId, run);
  return run;
}

/**
 * Rotate every workspace the server flagged, one at a time. Fire-and-forget
 * from the workspace fetch: failures leave the marker set and retry next sync.
 */
export async function autoRotateWorkspaceKeys(workspaces, { activeId = null, baseUrl } = {}) {
  for (const ws of Array.isArray(workspaces) ? workspaces : []) {
    if (!ws?.id || ws.keyRotationNeeded !== true) continue;
    try {
      await rotateWorkspaceKeyIfNeeded(ws, { baseUrl, isActive: ws.id === activeId });
    } catch (err) {
      logger.warn(
        `[workspace-rotation] rotation failed for ${ws.id}:`,
        err?.message || err
      );
    }
  }
  void flushWorkspaceRotationQueue({ baseUrl });
}

export function rotateWorkspaceKeyIfNeeded(
  ws,
  { baseUrl, isActive = false, log = logger } = {}
) {
  if (!ws?.id || ws.keyRotationNeeded !== true) {
    return Promise.resolve({ rotated: false, reason: 'not-needed' });
  }
  return serializeRotation(ws.id, () =>
    performRotation(ws, { baseUrl, isActive, log })
  );
}

async function performRotation(ws, { baseUrl, isActive, log }) {
  let currentKey = getCachedWorkspaceKey(ws.id);
  // The server only lets a member who holds an envelope rotate.
  const hasEnvelope = Boolean(ws.wrappedKeys?.length || ws.wrappedKey);
  if (!hasEnvelope) return { rotated: false, reason: 'no-envelope' };
  // Re-read the record's envelope before rotating: the persisted cache can be
  // a generation behind after another device rotated, and using it as "current"
  // would archive the wrong key and strand rows sealed under the real one.
  const identity = await loadOrCreateIdentity().catch(() => null);
  if (identity?.privateKeyHex) {
    const recovered = await recoverWorkspaceKeyFromRecord(ws, identity).catch(() => null);
    if (recovered) currentKey = recovered;
  }
  if (!currentKey) return { rotated: false, reason: 'no-workspace-key' };
  // A vault copy exists and the vault is locked: the new copy cannot be built,
  // and the server refuses the rotation anyway. Keep the marker for later.
  if (
    ws.vaultWrappedKeys &&
    !(await unwrapWorkspaceKeysFromVault(ws.vaultWrappedKeys).catch(() => null))
  ) {
    return { rotated: false, reason: 'vault-locked' };
  }

  for (let attempt = 0; attempt < 2; attempt += 1) {
    const built = await buildRotation(ws, currentKey, { baseUrl });
    if (!built.ok) {
      return {
        rotated: false,
        reason: built.reason,
        missingUserIds: built.missingUserIds,
      };
    }
    try {
      const accountId = getActiveAccountId();
      const res = await rotateWorkspaceKey(ws.id, built.body, { baseUrl });
      // The user may have switched accounts while the KEM wraps/request ran:
      // never seed the new account's key cache with the old one's material.
      if (accountId && getActiveAccountId() !== accountId) {
        return { rotated: false, reason: 'account-changed' };
      }
      await applyRotation(ws, built, { isActive });
      return { rotated: true, generation: res?.generation ?? null };
    } catch (err) {
      const code = err?.code || err?.body?.error;
      if (code === 'rotation_conflict' && attempt === 0) {
        const refreshed = await refreshAfterConflict(ws, { baseUrl, log });
        if (refreshed.stop) return { rotated: false, reason: refreshed.reason };
        currentKey = refreshed.currentKey;
        continue;
      }
      if (code === 'rotation_incomplete') {
        return {
          rotated: false,
          reason: 'incomplete',
          missingUserIds: err?.body?.missingUserIds,
        };
      }
      if (code === 'vault_key_required') {
        return { rotated: false, reason: 'vault-locked' };
      }
      // Unknown failure (timeout, network, 5xx): the request may have landed
      // after the response was lost. Re-read the record so the cache cannot
      // stay on the pre-rotation key forever; never retry in this pass.
      await reconcileRecord(ws, { baseUrl }).catch(() => {});
      throw err;
    }
  }
  return { rotated: false, reason: 'conflict' };
}

async function buildRotation(ws, currentKey, { baseUrl }) {
  const [collaborators, membersRaw] = await Promise.all([
    getWorkspacePublicKeys(ws.id, { baseUrl }),
    getWorkspaceMembers(ws.id, { baseUrl }),
  ]);
  const members = Array.isArray(membersRaw) ? membersRaw : membersRaw?.members ?? [];
  const memberIds = [
    ...new Set(
      members
        .map((member) => member?.userId || member?.user_id || member?.accountId)
        .filter(Boolean)
    ),
  ];
  if (memberIds.length === 0) return { ok: false, reason: 'no-members' };

  // One entry per (user, device) that has a registered public key. Devices
  // whose keypair row is gone (kemPublicKey null) cannot be wrapped.
  const devicesByUser = new Map();
  const seenSlots = new Set();
  for (const collaborator of collaborators || []) {
    if (!collaborator?.userId || !collaborator.kemPublicKey) continue;
    const deviceId = collaborator.deviceId || 'default';
    const slot = `${collaborator.userId}:${deviceId}`;
    if (seenSlots.has(slot)) continue;
    seenSlots.add(slot);
    const devices = devicesByUser.get(collaborator.userId) || [];
    devices.push({ deviceId, kemPublicKey: collaborator.kemPublicKey });
    devicesByUser.set(collaborator.userId, devices);
  }
  // Safety: every remaining member must have at least one device we can wrap
  // for, or the rotation would strand them (the server rejects it too).
  const missingUserIds = memberIds.filter(
    (userId) => !(devicesByUser.get(userId)?.length)
  );
  if (missingUserIds.length) {
    return { ok: false, reason: 'missing-device-key', missingUserIds };
  }

  const previous = dedupeKeys([
    currentKey,
    ...getCachedWorkspacePreviousKeys(ws.id),
  ]);
  const newKey = await generateNoteKeyHex();
  const payload = buildNoteKeyPayload(newKey, previous);

  const recipients = [];
  for (const userId of memberIds) {
    for (const device of devicesByUser.get(userId)) {
      recipients.push({
        userId,
        deviceId: device.deviceId,
        wrappedKey: await wrapNoteKeyForRecipient(device.kemPublicKey, payload),
      });
    }
  }
  if (recipients.length === 0) return { ok: false, reason: 'no-recipients' };

  // Re-encrypt the name under the new key. The old key must actually decrypt
  // the stored name first: falling back to a display placeholder would rename
  // the workspace for everyone.
  let nameEncrypted;
  try {
    const plain = ws.nameEncrypted
      ? await decryptName(await importCollabKey(currentKey), ws.nameEncrypted)
      : ws.name || 'Untitled Workspace';
    nameEncrypted = await encryptName(await importCollabKey(newKey), plain);
  } catch {
    return { ok: false, reason: 'name-unreadable' };
  }

  let vaultWrappedKeys;
  try {
    vaultWrappedKeys = await buildVaultWrappedKeys(newKey, previous);
  } catch {
    // No vault copy to keep in step and no unlocked AEK: rotate without one.
    if (ws.vaultWrappedKeys) return { ok: false, reason: 'vault-locked' };
  }

  return {
    ok: true,
    newKey,
    previous,
    nameEncrypted,
    body: {
      recipients,
      nameEncrypted,
      ...(vaultWrappedKeys ? { vaultWrappedKeys } : {}),
    },
  };
}

// Re-read one workspace record and recover the key it now carries. Used after
// a conflict and after an uncertain failure: both mean the local cache may be a
// generation behind (or ahead) of the server.
async function reconcileRecord(ws, { baseUrl }) {
  const fresh = await getWorkspaceKeyRecord(ws.id, { baseUrl }).catch(() => null);
  if (!fresh) return { recovered: null, needed: ws.keyRotationNeeded === true };
  if (fresh.nameEncrypted) ws.nameEncrypted = fresh.nameEncrypted;
  if (fresh.vaultWrappedKeys) ws.vaultWrappedKeys = fresh.vaultWrappedKeys;
  ws.wrappedKey = fresh.wrappedKey ?? null;
  ws.wrappedKeys = Array.isArray(fresh.wrappedKeys) ? fresh.wrappedKeys : null;
  ws.keyRotationNeeded = fresh.keyRotationNeeded === true;

  const identity = await loadOrCreateIdentity().catch(() => null);
  const recovered = identity?.privateKeyHex
    ? await recoverWorkspaceKeyFromRecord(fresh, identity).catch(() => null)
    : null;
  return { recovered, needed: ws.keyRotationNeeded };
}

async function refreshAfterConflict(ws, { baseUrl, log }) {
  const { recovered, needed } = await reconcileRecord(ws, { baseUrl });
  // Someone else already rotated (possibly us, with the response lost).
  if (!needed) return { stop: true, reason: 'conflict-resolved' };
  if (!recovered) return { stop: true, reason: 'conflict-no-key' };
  log?.info?.(
    `[workspace-rotation] conflict for ${ws.id}; retrying once on the winner's key`
  );
  return { stop: false, currentKey: recovered };
}

async function applyRotation(ws, built, { isActive }) {
  setCachedWorkspaceKey(ws.id, built.newKey, built.previous);
  ws.keyRotationNeeded = false;
  ws.nameEncrypted = built.nameEncrypted;
  if (built.body.vaultWrappedKeys) ws.vaultWrappedKeys = built.body.vaultWrappedKeys;

  if (isActive) {
    try {
      const [
        { setActiveWsKey, registerSharedSyncKey, registerWsKeyForNotes },
        { setRoomKey, buildMetaRoomName },
      ] = await Promise.all([
        import('@/utils/sync/shared-keys'),
        import('@/lib/sync/ws-sync'),
      ]);
      setActiveWsKey(built.newKey);
      await registerSharedSyncKey('meta', built.newKey, built.previous);
      await registerWsKeyForNotes(
        getWorkspaceDoc().getMap('notes').keys(),
        built.newKey,
        built.previous
      );
      await setRoomKey(buildMetaRoomName(ws.id), built.newKey);
    } catch (err) {
      logger.warn(
        `[workspace-rotation] could not register the rotated key for ${ws.id}:`,
        err?.message || err
      );
    }
  }
  // The per-note sweep is durable: it runs now if this workspace is active,
  // otherwise the next activation flushes it.
  await enqueueWorkspaceNoteSweep(ws.id);
}

/**
 * Flush the durable retry queue. Runs on workspace fetch (the sync touch):
 * note retries are workspace-independent; a sweep waits until its workspace is
 * the active one so its note list is available.
 */
export function flushWorkspaceRotationQueue({ baseUrl } = {}) {
  if (flushInFlight) return flushInFlight;
  flushInFlight = (async () => {
    const queue = await readQueue();
    if (queue.length === 0) return;
    const { useNoteSharing, verifyRecoveredNoteKey } = await import(
      '@/composable/useNoteSharing'
    );
    const sharing = useNoteSharing();
    const activeAccountId = getActiveAccountId() || '';
    for (const entry of queue) {
      // An entry belongs to the account that queued it: another account's
      // session must neither rotate its notes nor burn its retry budget.
      if (entry.accountId && entry.accountId !== activeAccountId) continue;
      if (entry.sweep) {
        await runSweep(entry, sharing, verifyRecoveredNoteKey, { baseUrl });
        continue;
      }
      const ok = await rotateOneNote(entry, sharing, verifyRecoveredNoteKey, { baseUrl });
      if (ok) {
        await removeQueueEntries((item) => !item.sweep && item.noteId === entry.noteId);
        continue;
      }
      let dropped = false;
      await mutateQueue((list) => {
        const item = list.find(
          (candidate) => !candidate.sweep && candidate.noteId === entry.noteId
        );
        if (!item) return list;
        item.attempts += 1;
        item.updatedAt = Date.now();
        if (item.attempts >= MAX_NOTE_RETRY_ATTEMPTS) {
          dropped = true;
          return list.filter((candidate) => candidate !== item);
        }
        return list;
      });
      if (dropped) {
        logger.warn(
          `[workspace-rotation] giving up on note ${entry.noteId} after ${MAX_NOTE_RETRY_ATTEMPTS} attempts`
        );
      }
    }
  })()
    .catch((err) =>
      logger.warn('[workspace-rotation] retry flush failed:', err?.message || err)
    )
    .finally(() => {
      flushInFlight = null;
    });
  return flushInFlight;
}

async function runSweep(entry, sharing, verify, { baseUrl }) {
  const activeId = useWorkspaceStore().activeId;
  if (!activeId || activeId !== entry.workspaceId) return;

  let noteIds = [];
  try {
    noteIds = [...getWorkspaceDoc().getMap('notes').keys()];
  } catch {
    return; // Doc not ready: keep the sweep for a later activation.
  }
  // An empty list can mean an empty workspace or a doc that has not loaded
  // yet. Keep the sweep and retry on the next activation instead of guessing;
  // a bounded attempt count stops it from living forever.
  if (noteIds.length === 0) {
    await mutateQueue((list) => {
      const item = list.find(
        (candidate) => candidate.sweep && candidate.workspaceId === entry.workspaceId
      );
      if (!item) return list;
      item.attempts += 1;
      item.updatedAt = Date.now();
      return item.attempts >= MAX_NOTE_RETRY_ATTEMPTS
        ? list.filter((candidate) => candidate !== item)
        : list;
    });
    return;
  }
  const ownKeyIds = new Set(await listNoteOwnKeyIds());
  // Only notes known to carry their own per-note envelopes: a workspace-sealed
  // note is already covered by the workspace rotation. A cached note key means
  // one was resolved this session even before the durable marker landed.
  // shortcut: no server endpoint lists a workspace's per-note envelopes, so
  // candidates come from this device's own-key markers; a note shared
  // externally only from another device is swept when that device rotates.
  const candidates = noteIds.filter(
    (noteId) => ownKeyIds.has(noteId) || getCachedNoteKey(noteId)
  );
  for (const noteId of candidates) {
    const ok = await rotateOneNote(
      { noteId, workspaceId: entry.workspaceId },
      sharing,
      verify,
      { baseUrl }
    );
    if (!ok) await enqueueNoteRotationRetry(noteId, entry.workspaceId);
  }
  await removeQueueEntries(
    (item) => item.sweep && item.workspaceId === entry.workspaceId
  );
}

async function rotateOneNote(entry, sharing, verify, { baseUrl }) {
  try {
    let previousKey = getCachedNoteKey(entry.noteId);
    if (!previousKey) {
      const raw = await getCollaborationKey(entry.noteId, { baseUrl });
      const identity = await loadOrCreateIdentity().catch(() => null);
      if (!identity?.privateKeyHex) return false;
      previousKey = await recoverNoteKeyFromEnvelopes(
        raw?.wrappedKeys,
        identity,
        entry.noteId,
        console,
        verify
      );
    }
    if (!previousKey) return false;
    await sharing.rotateNoteKeyForRemaining(entry.noteId, previousKey, {
      takeover: true,
    });
    return true;
  } catch (err) {
    logger.warn(
      `[workspace-rotation] note key rotation failed for ${entry.noteId}:`,
      err?.message || err
    );
    return false;
  }
}
