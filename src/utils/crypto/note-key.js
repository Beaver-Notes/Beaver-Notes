import { createMlKem768 } from 'mlkem';
import { importCollabKey, isValidCollabKey } from './collab.js';
import { speed } from '@/utils/speed';

// Cache unwrapped note keys: avoids repeated ML-KEM decap plus unwrap.
const unwrappedKeyCache = new Map();
// Older generations of a rotated note key, recovered from a keyring envelope.
// Registered with the Rust session alongside the current key so pre-rotation
// history stays decryptable on a fresh device.
const previousKeysCache = new Map();

export function clearUnwrappedKeyCache(noteId) {
  if (noteId) {
    unwrappedKeyCache.delete(noteId);
    previousKeysCache.delete(noteId);
  } else {
    unwrappedKeyCache.clear();
    previousKeysCache.clear();
  }
}

/** Already-unwrapped note key, or null. Lets hot paths (commit snapshots) skip the ML-KEM unwrap. */
export function getCachedNoteKey(noteId) {
  return noteId ? (unwrappedKeyCache.get(noteId) ?? null) : null;
}

/** Older generations of the note key recovered from a keyring envelope (may be empty). */
export function getPreviousNoteKeys(noteId) {
  return noteId ? (previousKeysCache.get(noteId) ?? []) : [];
}

/** Record the current key plus any previous generations for a note. */
export function rememberNoteKeyring(noteId, currentHex, previousHexes = []) {
  if (!noteId || !currentHex) return;
  unwrappedKeyCache.set(noteId, currentHex);
  if (previousHexes.length) previousKeysCache.set(noteId, previousHexes);
  else previousKeysCache.delete(noteId);
}

/** A fresh 32-byte note key as hex. */
export async function generateNoteKeyHex() {
  return bytesToHex(crypto.getRandomValues(new Uint8Array(32)));
}

/**
 * A wrapped note-key envelope holds either a bare 64-hex key (legacy) or, after
 * a rotation, a keyring `{v:1, cur, prev:[...]}` so a fresh device of a
 * remaining collaborator can still read pre-rotation history.
 */
export function buildNoteKeyPayload(currentHex, previousHexes = []) {
  return JSON.stringify({ v: 1, cur: currentHex, prev: previousHexes.filter(Boolean) });
}

export function parseNoteKeyPayload(payload) {
  if (typeof payload !== 'string' || !payload) return null;
  if (isValidCollabKey(payload)) return { current: payload, previous: [] };
  try {
    const obj = JSON.parse(payload);
    if (obj && typeof obj === 'object' && isValidCollabKey(obj.cur)) {
      const previous = Array.isArray(obj.prev) ? obj.prev.filter(isValidCollabKey) : [];
      return { current: obj.cur, previous };
    }
  } catch {
    // Not a keyring payload.
  }
  return null;
}

async function bytesToHex(buf) { return Array.from(buf, (b) => b.toString(16).padStart(2, '0')).join(''); }
function hexToBytes(hex) { const b = new Uint8Array(hex.length / 2); for (let i = 0; i < hex.length; i += 2) b[i / 2] = parseInt(hex.substring(i, i + 2), 16); return b; }

export async function wrapNoteKeyForRecipient(publicKeyHex, noteKeyHex) {
  const instance = await createMlKem768();
  const [kemCt, sharedSecret] = await instance.encap(hexToBytes(publicKeyHex));
  const key = await importCollabKey(await bytesToHex(sharedSecret));
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const ciphertext = await crypto.subtle.encrypt({ name: 'AES-GCM', iv, tagLength: 128 }, key, new TextEncoder().encode(noteKeyHex));
  return JSON.stringify({
    kemCt: await bytesToHex(kemCt),
    iv: await bytesToHex(iv),
    ct: await bytesToHex(new Uint8Array(ciphertext)),
  });
}

export async function unwrapNoteKey(privateKeyHex, envelopeStr) {
  const env = typeof envelopeStr === 'string' ? JSON.parse(envelopeStr) : envelopeStr;
  const instance = await createMlKem768();
  const sharedSecret = await instance.decap(hexToBytes(env.kemCt), hexToBytes(privateKeyHex));
  const key = await importCollabKey(await bytesToHex(sharedSecret));
  const plaintext = await crypto.subtle.decrypt(
    { name: 'AES-GCM', iv: hexToBytes(env.iv), tagLength: 128 },
    key,
    hexToBytes(env.ct)
  );
  return new TextDecoder().decode(plaintext);
}

/** Injected API fns keep this pure and testable. Returns key hex or null, never rotates on ambiguity. */
/**
 * Try each envelope with the local private key; cache the first valid unwrap.
 *
 * SC-1-04: envelopes are unauthenticated, so a collaborator can wrap a
 * self-chosen key to this device. `verify(candidateHex, noteId)` (optional,
 * injected) must prove a candidate against the note's durable content before
 * it is adopted: returning `false` rejects the envelope; `true` adopts;
 * `null`/`undefined` means "nothing to verify against" and keeps the
 * pre-verification behavior (e.g. a note with no commits yet).
 */
export async function recoverNoteKeyFromEnvelopes(envelopes, identity, noteId, _log = console, verify = null) {
  const ring = await recoverNoteKeyringFromEnvelopes(envelopes, identity, noteId, _log, verify);
  return ring?.current ?? null;
}

/**
 * Keyring-aware variant: returns `{ current, previous }` (or null) so callers
 * that keep their own ring cache (workspace keys) get the previous generations
 * too, while `recoverNoteKeyFromEnvelopes` stays the single-key API.
 */
export async function recoverNoteKeyringFromEnvelopes(envelopes, identity, noteId, _log = console, verify = null) {
  for (const env of envelopes || []) {
    const wrappedKey = env?.wrappedKey ?? env;
    if (!wrappedKey) continue;
    try {
      const k = await unwrapNoteKey(identity.privateKeyHex, wrappedKey);
      const parsed = parseNoteKeyPayload(k);
      if (parsed) {
        if (typeof verify === 'function') {
          let ok;
          try {
            ok = await verify(parsed.current, noteId);
          } catch {
            ok = false;
          }
          if (ok === false) {
            _log.warn?.(
              '[note-key] recovered key failed verification against durable content, rejecting envelope:',
              noteId,
            );
            continue;
          }
        }
        if (noteId) rememberNoteKeyring(noteId, parsed.current, parsed.previous);
        return parsed;
      }
    } catch {
      // Envelope not for this device: try next.
    }
  }
  return null;
}

export async function provisionNoteKey({ getKey, listPublicKeys, storeRecipients, identity, noteId, log = console }) {
  if (noteId && unwrappedKeyCache.has(noteId)) {
    return unwrappedKeyCache.get(noteId);
  }

  let raw;
  try {
    raw = await getKey();
  } catch (err) {
    log.warn?.('[provisionNoteKey] getKey failed:', err);
    return null;
  }

  // Contract drift: a legacy `key` shape, or a response missing `noteHasKey`
  // entirely, means the note may already have a key. Never rotate on ambiguity.
  if (raw?.key !== undefined && raw?.wrappedKey === undefined) {
    log.warn?.('[provisionNoteKey] legacy key shape; refusing to rotate an existing note key');
    return null;
  }
  if (raw?.noteHasKey === undefined) {
    log.warn?.('[provisionNoteKey] ambiguous note-key shape (missing noteHasKey); refusing to rotate');
    return null;
  }

  // Note already has key: recover caller envelope if any.
  if (raw?.noteHasKey === true) {
    if (raw?.wrappedKey) {
      try {
        const noteKeyHex = await unwrapNoteKey(identity.privateKeyHex, raw.wrappedKey);
        if (noteKeyHex && isValidCollabKey(noteKeyHex)) {
          if (noteId) unwrappedKeyCache.set(noteId, noteKeyHex);
          return noteKeyHex;
        }
      } catch (err) {
        log.warn?.('[provisionNoteKey] failed to unwrap note key envelope:', err);
      }
    }
    // No usable envelope: owner must re-wrap, never provision/rotate.
    return null;
  }

  // Fresh note: provision key for every keypair collaborator.
  try {
    const tListKeys = speed('provision:listPublicKeys');
    const publicKeys = await listPublicKeys();
    tListKeys?.end();
    const keypairCollabs = Array.isArray(publicKeys?.collaborators)
      ? publicKeys.collaborators.filter((c) => c?.kemPublicKey)
      : [];
    if (keypairCollabs.length === 0) return null;

    const noteKeyHex = await bytesToHex(crypto.getRandomValues(new Uint8Array(32)));
    const tWrapRecipients = speed('provision:wrapRecipients');
    const wrappedResults = await Promise.all(
      keypairCollabs.map(async (c) => {
        const wrappedKey = await wrapNoteKeyForRecipient(c.kemPublicKey, noteKeyHex);
        return { userId: c.userId, deviceId: c.deviceId || 'default', wrappedKey };
      })
    );
    tWrapRecipients?.end();
    const recipients = wrappedResults;
    const tStoreRecipients = speed('provision:storeRecipients');
    const stored = await storeRecipients(recipients);
    tStoreRecipients?.end();

    // Concurrent provisioning: another client won the race; recover the winner's key.
    if (stored?.existing) {
      try {
        const winner = await getKey();
        const winnerKey = await recoverNoteKeyFromEnvelopes(
          winner?.wrappedKeys || (winner?.wrappedKey ? [winner] : []),
          identity,
          noteId,
          log
        );
        if (winnerKey) return winnerKey;
      } catch (err) {
        log.warn?.('[provisionNoteKey] failed to recover concurrently-provisioned note key:', err);
      }
      return null;
    }

    if (noteId) unwrappedKeyCache.set(noteId, noteKeyHex);
    return noteKeyHex;
  } catch (err) {
    log.warn?.('[provisionNoteKey] note-key provisioning failed:', err);
    return null;
  }
}
