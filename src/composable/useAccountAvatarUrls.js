import { reactive, watch } from 'vue';
import { getAccountImageObjectUrl } from '@/lib/api/images';
import { getActiveAccountId } from '@/lib/accounts-index';
import { useAccountStore } from '@/store/account';

// Resolve cached, authenticated profile-image object URLs for a changing list
// of account ids. Rows pass the result to UserAvatar and keep their initials
// while the URL is empty. Requests are scoped to the active account's session
// and deduplicated by the image cache; a stale response never overwrites a
// newer list.
export function useAccountAvatarUrls(getIds, { baseUrl } = {}) {
  const accountStore = useAccountStore();
  const urls = reactive({});
  let sequence = 0;

  function resolveBaseUrl() {
    if (typeof baseUrl === 'function') return baseUrl();
    if (baseUrl && typeof baseUrl === 'object' && 'value' in baseUrl) return baseUrl.value;
    return baseUrl ?? accountStore.serverUrl;
  }

  function scopeAccountId() {
    return (
      accountStore.activeAccountId ||
      accountStore.activeAccount?.id ||
      accountStore.profile?.id ||
      getActiveAccountId() ||
      undefined
    );
  }

  async function load() {
    const ids = [
      ...new Set(
        (getIds() || [])
          .map((id) => (id ? String(id) : ''))
          .filter(Boolean),
      ),
    ];
    const run = ++sequence;
    const accountId = scopeAccountId();
    const serverUrl = resolveBaseUrl();
    await Promise.all(
      ids.map(async (id) => {
        try {
          const url = await getAccountImageObjectUrl(id, {
            baseUrl: serverUrl,
            accountId,
          });
          if (run === sequence) urls[id] = url || '';
        } catch {
          if (run === sequence) urls[id] = '';
        }
      }),
    );
  }

  watch(
    () =>
      (getIds() || [])
        .map((id) => (id ? String(id) : ''))
        .join('|'),
    () => {
      void load();
    },
    { immediate: true },
  );
  watch(
    () => resolveBaseUrl(),
    () => {
      void load();
    },
  );

  return { urls, load };
}
