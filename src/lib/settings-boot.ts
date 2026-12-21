import { useSettingsStore } from '@/store/settings';

export const BOOT_SETTINGS_TIMEOUT_MS = 1500;
const PROOF_TIMEOUT_MS = 1500;

type BootSettings = Pick<ReturnType<typeof useSettingsStore>, 'ready' | 'load'>;

function withTimeout<T>(promise: Promise<T>, ms: number, fallback: T): Promise<T> {
  return new Promise((resolve) => {
    const timer = setTimeout(() => resolve(fallback), ms);
    promise.then(
      (value) => {
        clearTimeout(timer);
        resolve(value);
      },
      () => {
        clearTimeout(timer);
        resolve(fallback);
      }
    );
  });
}

// Wait for the initial settings load, but never longer than the boot budget:
// the app mounts with defaults if native storage stalls, and the store still
// applies the arriving snapshot when the read resolves later.
export async function waitForSettingsBoot(
  settings: BootSettings = useSettingsStore(),
  timeoutMs: number = BOOT_SETTINGS_TIMEOUT_MS
): Promise<void> {
  if (settings.ready) return;
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    await Promise.race([
      Promise.resolve()
        .then(() => settings.load())
        .catch((err) => {
          console.warn('[settings] initial load failed:', err?.message || err);
        }),
      new Promise<void>((resolve) => {
        timer = setTimeout(resolve, timeoutMs);
      }),
    ]);
  } finally {
    if (timer !== undefined) clearTimeout(timer);
  }
}

// Existing vault data is proof that setup already ran, even when the settings
// flag is missing or unreadable (C-65/C-49). Yjs meta is the modern source;
// legacy KV notes/folders cover not-yet-migrated vaults.
export async function hasExistingWorkspaceData(): Promise<boolean> {
  const isLocked = (e: unknown) => {
    const errorObject =
      typeof e === 'object' && e !== null ? (e as { message?: unknown }) : null;
    const msg = String(errorObject?.message || e || '');
    return (
      msg.includes('EncryptionLocked') ||
      msg.includes('App encryption is locked')
    );
  };
  try {
    const { getSnapshot } = await import('@/lib/native/yjs.js');
    const snap = await withTimeout(getSnapshot('meta'), 2000, '');
    if (snap?.length) return true;
  } catch (e) {
    if (isLocked(e)) return true;
  }
  try {
    const { useStorage } = await import('@/lib/storage');
    const legacy = useStorage('data');
    const value = await withTimeout(
      Promise.all([legacy.get('notes', {}), legacy.get('folders', {})]),
      2000,
      [{}, {}] as [Record<string, unknown>, Record<string, unknown>]
    );
    const [notesData, foldersData] = value;
    return (
      Object.keys(notesData || {}).length > 0 ||
      Object.keys(foldersData || {}).length > 0
    );
  } catch (e) {
    if (isLocked(e)) return true;
    return false;
  }
}

async function hasConfiguredVaultProof(): Promise<boolean> {
  try {
    const { encryptionIsConfigured } = await import(
      '@/utils/crypto/encryption'
    );
    return await withTimeout(
      encryptionIsConfigured().catch(() => false),
      PROOF_TIMEOUT_MS,
      false
    );
  } catch {
    return false;
  }
}

async function hasAccountProof(): Promise<boolean> {
  try {
    const { listAccounts } = await import('@/lib/accounts-index');
    return listAccounts().length > 0;
  } catch {
    return false;
  }
}

// Routing must never treat an unready store's default `false` as completed,
// but existing vault/account/workspace data still proves setup already ran.
export async function hasOnboardingProof({
  includeWorkspaceData = true,
}: { includeWorkspaceData?: boolean } = {}): Promise<boolean> {
  const settings = useSettingsStore();
  if (settings.ready && settings.values.onboardingCompleted) return true;
  if (await hasConfiguredVaultProof()) return true;
  if (await hasAccountProof()) return true;
  if (includeWorkspaceData && (await hasExistingWorkspaceData())) return true;
  return false;
}
