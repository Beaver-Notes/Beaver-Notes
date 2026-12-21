// Resolving and renaming organisations by their sealed name (Option A).
//
// `nameEncrypted` is sealed to the org key; this account's copy of that key is
// the `wrappedKey` on its own organisation row (`GET /organizations`). An org
// with no envelope here (an invitee who joined before an envelope was wrapped
// for them) resolves to nothing and is shown by its slug, never by ciphertext.
import {
  getOrganizationPublicKeys,
  addOrganizationKeys,
  updateOrganization,
} from '@/lib/api/organizations';
import {
  getCachedOrgKey,
  rememberOrgKey,
  generateOrgKeyHex,
  wrapOrgKeyFor,
  unwrapOrgKey,
  encryptOrgName,
  decryptOrgName,
} from '@/utils/crypto/org-key';

/** The org key for this account, unwrapped from its own row if needed. */
async function organizationKeyFor(org, identity) {
  if (!org?.id) return null;
  const cached = getCachedOrgKey(org.id);
  if (cached) return cached;
  if (!org.wrappedKey || !identity?.privateKeyHex) return null;
  const hex = await unwrapOrgKey(identity.privateKeyHex, org.wrappedKey);
  if (hex) rememberOrgKey(org.id, hex);
  return hex;
}

/** Each organisation with `name` decrypted where this account can read it. */
export async function resolveOrganizationNames(organisations, identity) {
  return Promise.all(
    (organisations || []).map(async (org) => {
      const hex = await organizationKeyFor(org, identity);
      if (!hex || !org?.nameEncrypted) return org;
      try {
        return { ...org, name: await decryptOrgName(hex, org.nameEncrypted) };
      } catch {
        return org;
      }
    })
  );
}

const ORG_KEY_ADMIN_ROLES = new Set(['owner', 'admin']);

/**
 * Add-only auto-wrap for organisation members who lack an envelope.
 *
 * Runs only for an owner/admin who already holds the org key (cached or
 * unwrapped from their own envelope) and only for members the server reports as
 * `hasEnvelope === false` with a KEM public key. Never generates a key, never
 * overwrites/removes an existing envelope: `POST /organizations/:id/keys` is
 * add-only on the server. Best-effort; failures leave the next sync to retry.
 */
export async function autoWrapMissingOrganizationKeys(
  organisations,
  identity,
  { baseUrl, userId } = {}
) {
  if (!identity?.publicKeyHex) return 0;
  let requested = 0;
  for (const org of organisations || []) {
    if (!org?.id) continue;
    const role = String(org.role || '').toLowerCase();
    if (role && !ORG_KEY_ADMIN_ROLES.has(role)) continue;
    const orgKeyHex = await organizationKeyFor(org, identity);
    if (!orgKeyHex) continue;
    let keys;
    try {
      keys = await getOrganizationPublicKeys(org.id, { baseUrl });
    } catch {
      continue;
    }
    const members = Array.isArray(keys?.members) ? keys.members : [];
    if (!role) {
      const self = members.find(
        (m) =>
          (userId && m?.userId === userId) ||
          m?.kemPublicKey === identity.publicKeyHex
      );
      if (!self || !ORG_KEY_ADMIN_ROLES.has(String(self.role || '').toLowerCase())) {
        continue;
      }
    }
    const targets = members.filter(
      (m) =>
        m?.userId &&
        m?.hasEnvelope === false &&
        typeof m?.kemPublicKey === 'string' &&
        m.kemPublicKey
    );
    if (targets.length === 0) continue;
    const recipients = [];
    for (const target of targets) {
      recipients.push({
        userId: target.userId,
        wrappedKey: await wrapOrgKeyFor(target.kemPublicKey, orgKeyHex),
      });
    }
    try {
      await addOrganizationKeys(org.id, recipients, { baseUrl });
      requested += recipients.length;
    } catch {
      // Add-only server endpoint; an offline/failed pass retries on next sync.
    }
  }
  return requested;
}

/**
 * Rename an organisation. Returns the updated record, or throws with a message
 * fit for the UI when this account holds no copy of the org key.
 *
 * Nothing is minted here when another member already holds an envelope: a new
 * key would leave them holding a key that no longer opens the name. An org with
 * no envelopes at all is seeded: a key is minted, its name sealed, and the key
 * wrapped for every member who has a public key (this account included).
 */
export async function renameOrganization(org, name, identity, { baseUrl, userId } = {}) {
  const trimmed = String(name || '').trim();
  if (!org?.id) throw new Error('No organisation selected.');
  if (!trimmed) throw new Error('Organisation name is required.');
  if (trimmed.length > 80) throw new Error('Organisation name is too long.');

  let orgKeyHex = await organizationKeyFor(org, identity);
  let nameEncrypted;

  if (orgKeyHex) {
    nameEncrypted = await encryptOrgName(orgKeyHex, trimmed);
  } else {
    const keys = await getOrganizationPublicKeys(org.id, { baseUrl });
    const members = keys?.members || [];
    if (members.some((m) => m.hasEnvelope)) {
      throw new Error(
        'This organisation was named on another device whose key this one does not hold. Rename it from that device.'
      );
    }
    if (!identity?.publicKeyHex || !userId) {
      throw new Error('Cannot name this organisation: missing encryption identity.');
    }
    orgKeyHex = await generateOrgKeyHex();
    nameEncrypted = await encryptOrgName(orgKeyHex, trimmed);
    const recipients = [];
    for (const m of members) {
      if (!m?.userId) continue;
      const kem = m.userId === userId ? identity.publicKeyHex : m.kemPublicKey;
      if (!kem) continue;
      recipients.push({ userId: m.userId, wrappedKey: await wrapOrgKeyFor(kem, orgKeyHex) });
    }
    if (!recipients.some((r) => r.userId === userId)) {
      recipients.push({
        userId,
        wrappedKey: await wrapOrgKeyFor(identity.publicKeyHex, orgKeyHex),
      });
    }
    // Keys first: a name sealed under a key nobody else can read would be lost
    // to every other member.
    await addOrganizationKeys(org.id, recipients, { baseUrl });
    rememberOrgKey(org.id, orgKeyHex);
  }

  await updateOrganization(org.id, { nameEncrypted }, { baseUrl });
  return { ...org, name: trimmed, nameEncrypted, wrappedKey: org.wrappedKey || null };
}
