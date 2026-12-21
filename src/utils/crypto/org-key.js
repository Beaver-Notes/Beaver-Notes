// Organisation name encryption (Option A). An organisation is shared, so its
// name is sealed to its own org key (AES-GCM, as workspace names are), and that
// key reaches each member wrapped to their ML-KEM key. A member who is removed
// loses their envelope on the server (`revokeOrgAccess`), so a name cannot be
// read by someone who has left.
import { wrapNoteKeyForRecipient, unwrapNoteKey } from '@/utils/crypto/note-key';
import { encryptName, decryptName } from '@/utils/crypto/comment-crypto';
import { importCollabKey } from '@/utils/crypto/collab';
import { bytesToHex } from '@/utils/crypto/hex';

// Raw org keys (hex) by org id, for this session. Never persisted here: the
// envelope in the server record is the durable copy.
const orgKeyCache = new Map();

export function getCachedOrgKey(orgId) {
  return orgKeyCache.get(orgId) ?? null;
}
export function rememberOrgKey(orgId, hex) {
  if (orgId && typeof hex === 'string' && hex) orgKeyCache.set(orgId, hex);
}

export async function generateOrgKeyHex() {
  return bytesToHex(crypto.getRandomValues(new Uint8Array(32)));
}

export async function wrapOrgKeyFor(kemPublicKeyHex, orgKeyHex) {
  return wrapNoteKeyForRecipient(kemPublicKeyHex, orgKeyHex);
}

// The envelope is opaque to the server; it is the same sealed form workspace
// keys use, so the same primitive opens it.
export async function unwrapOrgKey(privateKeyHex, envelope) {
  if (!privateKeyHex || !envelope) return null;
  try {
    return (await unwrapNoteKey(privateKeyHex, envelope)) || null;
  } catch {
    return null;
  }
}

export async function encryptOrgName(orgKeyHex, name) {
  const key = await importCollabKey(orgKeyHex);
  return encryptName(key, name);
}

export async function decryptOrgName(orgKeyHex, nameEncrypted) {
  const key = await importCollabKey(orgKeyHex);
  return decryptName(key, nameEncrypted);
}
