// SECURITY CREDENTIAL CACHE — not user preferences.
//
// Encrypted workspace keys are the E2E root for workspace notes. They are
// persisted under this dedicated localStorage namespace (as safeStorage
// ciphertext, or in the OS keyring blob), never in the settings store and
// never synced. The settings store must not import this module.
const PREFIX = 'beaver:workspace-key-cache:';
const DUO_SUFFIX =
  (typeof import.meta !== 'undefined' && import.meta.env?.VITE_DUO_SUFFIX) || '';

export const WORKSPACE_KEY_CREDENTIAL_CACHE_PREFIX = PREFIX;

export function workspaceKeyCredentialKey(name) {
  return `${PREFIX}${name}${DUO_SUFFIX}`;
}

export const WORKSPACE_KEYS_CREDENTIAL_MIRROR = workspaceKeyCredentialKey(
  'encrypted-v2'
);

// Pre-fix plaintext mirror key. Read once on cold start so the legacy keys can
// be migrated to safeStorage, then deleted; never written again.
export const LEGACY_PLAINTEXT_WORKSPACE_KEYS = 'workspace-keys';
