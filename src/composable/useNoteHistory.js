import { ref, computed } from 'vue';
import { COMMIT_PAGE_SIZE, listCommitPage, getCommitSnapshot } from '@/lib/api/history';

export function useNoteHistory() {
  const commits = ref([]);
  const loading = ref(false);
  const loadingMore = ref(false);
  const hasMore = ref(false);
  // True when the plan window, not the note, ends the list: the panel must say
  // so instead of showing a false "no more versions".
  const historyLimited = ref(false);
  const error = ref(null);
  const selectedCommit = ref(null);
  const selectedCommitIndex = ref(-1);
  const timeFilter = ref('all');
  // Monotonic request token: the latest loadCommits call owns the state.
  let requestToken = 0;

  const filteredCommits = computed(() => {
    if (timeFilter.value === 'all') return commits.value;
    const now = new Date();
    const cutoff = new Date();
    if (timeFilter.value === 'today') {
      cutoff.setHours(0, 0, 0, 0);
    } else if (timeFilter.value === 'week') {
      cutoff.setDate(now.getDate() - 7);
    }
    return commits.value.filter(
      (c) => new Date(c.createdAt).getTime() >= cutoff.getTime()
    );
  });

  async function loadCommits(noteId) {
    // A slow request for the note the user just left must not overwrite the
    // history of the note they are on now: only the newest call may commit.
    const token = ++requestToken;
    loading.value = true;
    error.value = null;
    hasMore.value = false;
    try {
      const page = await listCommitPage(noteId, { limit: COMMIT_PAGE_SIZE });
      if (token !== requestToken) return;
      commits.value = page.commits;
      hasMore.value = page.hasMore;
      historyLimited.value = page.historyLimited;
    } catch (err) {
      if (token !== requestToken) return;
      error.value = err.message || 'Failed to load history';
    } finally {
      if (token === requestToken) loading.value = false;
    }
  }

  /**
   * Append the page below the oldest version already loaded. The cursor is that
   * row's own `createdAt` plus its id, so a page boundary that falls inside one
   * millisecond still neither repeats nor skips a version.
   */
  async function loadMoreCommits(noteId) {
    if (loadingMore.value || !hasMore.value) return;
    const token = requestToken;
    const cursor = commits.value[commits.value.length - 1];
    const before = Date.parse(cursor?.createdAt);
    if (!cursor?.hash || !Number.isFinite(before)) return;
    loadingMore.value = true;
    error.value = null;
    try {
      const page = await listCommitPage(noteId, {
        limit: COMMIT_PAGE_SIZE,
        before,
        beforeId: cursor.hash,
      });
      if (token !== requestToken) return;
      commits.value = [...commits.value, ...page.commits];
      hasMore.value = page.hasMore;
      historyLimited.value = page.historyLimited;
    } catch (err) {
      if (token !== requestToken) return;
      error.value = err.message || 'Failed to load history';
    } finally {
      if (token === requestToken) loadingMore.value = false;
    }
  }

  async function loadSnapshot(commitHash, noteId = '') {
    loading.value = true;
    error.value = null;
    try {
      selectedCommit.value = await getCommitSnapshot(commitHash, noteId);
    } catch (err) {
      error.value = err.message || 'Failed to load snapshot';
    } finally {
      loading.value = false;
    }
  }

  function selectCommit(index) {
    selectedCommitIndex.value = index;
  }

  function setFilter(value) {
    timeFilter.value = value;
  }

  function clearSelection() {
    selectedCommit.value = null;
    selectedCommitIndex.value = -1;
  }

  return {
    commits,
    loading,
    loadingMore,
    hasMore,
    historyLimited,
    error,
    selectedCommit,
    selectedCommitIndex,
    timeFilter,
    filteredCommits,
    loadCommits,
    loadMoreCommits,
    loadSnapshot,
    selectCommit,
    setFilter,
    clearSelection,
  };
}
