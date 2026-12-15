import { computed, ref, isRef } from 'vue';
import { logger } from '@/utils/logger';
import { displayName } from '@/utils/displayName';

const PEER_COLORS = [
  '#3B82F6', '#EF4444', '#10B981', '#F59E0B', '#8B5CF6',
  '#EC4899', '#06B6D4', '#F97316', '#6366F1', '#14B8A6',
];

const HEX_COLOR_RE = /^#(?:[0-9a-fA-F]{3,4}|[0-9a-fA-F]{6}|[0-9a-fA-F]{8})$/;

/**
 * Colors from remote awareness states reach inline style attributes
 * (live-collab highlights, collaboration cursors), so anything that is not a
 * strict hex color is rejected (SC-4-03) and the fallback is used instead.
 */
export function safePeerColor(color, fallback = '') {
  return HEX_COLOR_RE.test(String(color || '')) ? color : fallback;
}

export function getColorFromId(id) {
  if (!id) return PEER_COLORS[0];
  let hash = 0;
  for (let i = 0; i < id.length; i++) {
    hash = id.charCodeAt(i) + ((hash << 5) - hash);
  }
  return PEER_COLORS[Math.abs(hash) % PEER_COLORS.length];
}

function resolveAwareness(a) {
  if (!a) return null;
  if (typeof a === 'function') return a() || null;
  const v = isRef(a) ? a.value : a;
  if (v && typeof v.getStates === 'function') return v;
  return null;
}

/**
 * A read-through view of an awareness instance whose `getStates()` shows one
 * entry per account. Every reconnect leaves the old awareness state behind
 * until its timeout expires, so the same person could hold two client ids at
 * once and the collaboration caret rendered one label per client (C-31). The
 * avatars already collapse per account in {@link usePresence}; this is the same
 * rule for the carets, which are rendered by y-prosemirror from the raw states.
 *
 * Nothing is written back: the wrapper only filters what the cursor plugin
 * reads, and the local client's own state always survives.
 */
export function createDedupedRemoteAwareness(awareness, localUserId) {
  if (!awareness || typeof awareness.getStates !== 'function') return awareness;
  const localId = typeof localUserId === 'function' ? localUserId() : localUserId;

  function getStates() {
    const states = awareness.getStates();
    if (!states || states.size < 2) return states;
    const kept = new Map();
    const byUser = new Map();
    states.forEach((state, clientId) => {
      if (clientId === awareness.clientID) {
        kept.set(clientId, state);
        return;
      }
      const userId = state?.user?.id;
      // No account id (pre-login, closing session): nothing says these are the
      // same person, so they keep their own slot instead of hiding a peer.
      if (!userId || userId === 'anonymous' || userId === 'local') {
        kept.set(clientId, state);
        return;
      }
      // Own other device: that is sync, not collaboration, and the peers list
      // already excludes it, so its caret would be a ghost.
      if (localId && userId === localId) return;
      if (byUser.has(userId)) return;
      byUser.set(userId, clientId);
      kept.set(clientId, state);
    });
    return kept;
  }

  return new Proxy(awareness, {
    get(target, prop) {
      if (prop === 'getStates') return getStates;
      // Everything else (clientID, on/off, setLocalState…) is the real
      // instance, bound to it so its internal state is never read through the
      // proxy.
      const value = Reflect.get(target, prop, target);
      return typeof value === 'function' ? value.bind(target) : value;
    },
    set(target, prop, value) {
      target[prop] = value;
      return true;
    },
  });
}

export function usePresence(awarenessOrRef, localUserId, localUserName) {
  const peers = ref(new Map());
  // Id/name may arrive after mount (profile loads async): accept a getter so
  // a '' captured at setup can't permanently defeat self-exclusion.
  const resolveVal = (v) => (typeof v === 'function' ? v() : isRef(v) ? v.value : v);
  const getLocalId = () => resolveVal(localUserId);
  const getLocalName = () => resolveVal(localUserName);
  const localColor = computed(() => getColorFromId(getLocalId()));
  // Fall back to the id-based name so the caret label and the toolbar avatar
  // never claim a name the account does not have.
  const localName = computed(
    () => getLocalName() || displayName({ id: getLocalId() }),
  );
  const getAw = () => resolveAwareness(awarenessOrRef);

  // True when the peer's user id is our own account: same human, not a
  // collaborator. Anonymous/local-only has no stable id: never self-match,
  // so strangers are never hidden.
  function isSelfId(peerId) {
    if (!peerId || peerId === 'anonymous' || peerId === 'local') return false;
    const localId = getLocalId();
    if (!localId || localId === 'anonymous' || localId === 'local')
      return false;
    return peerId === localId;
  }

  function setLocalState(state) {
    const aw = getAw();
    if (!aw) return;
    aw.setLocalStateField('user', {
      id: getLocalId(),
      name: getLocalName(),
      color: localColor.value,
      ...state,
    });
  }

  function setCursor(anchor, head) {
    const aw = getAw();
    if (!aw) return;
    aw.setLocalStateField('cursor', { anchor, head });
  }

  function updatePeers() {
    const aw = getAw();
    if (!aw) return;
    const states = aw.getStates();
    const byUser = new Map();
    const seen = [];
    states.forEach((state, clientId) => {
      if (clientId === aw.clientID) return;
      const user = state?.user;
      if (!user) return;
      const hasAccountId =
        user.id && user.id !== 'anonymous' && user.id !== 'local';
      seen.push(`${clientId}=${user.id ?? '?'}:${user.name ?? '?'}`);
      // Only authenticated accounts are collaborators. Entries with no account
      // id are partial/stale awareness states (pre-login, dead reconnects) and
      // were the source of phantom "N users" counts.
      if (!hasAccountId) return;
      // Own other devices (same account, different client) are sync, not
      // collaboration: never count them as people.
      if (isSelfId(user.id)) return;
      // One avatar per human: stale reconnects share the user id, so the
      // second ghost entry collapses instead of inflating the count.
      const key = `u:${user.id}`;
      if (!byUser.has(key)) {
        byUser.set(key, {
          id: user.id,
          name: user.name || displayName({ id: user.id }),
          color: user.color || getColorFromId(user.id),
          cursor: state?.cursor || null,
        });
      }
    });
    // Debug aid for ghost reports: which remote states survived filtering.
    if (byUser.size > 0) {
      logger.debug('[presence] peers', { local: getLocalId(), remote: seen });
    }
    peers.value = byUser;
  }

  function init() {
    const aw = getAw();
    if (!aw) return;
    setLocalState({});
    aw.on('change', updatePeers);
    updatePeers();
  }

  function destroy() {
    const aw = getAw();
    if (aw) aw.off('change', updatePeers);
    peers.value = new Map();
  }

  return {
    peers,
    localColor,
    localName,
    setLocalState,
    setCursor,
    init,
    destroy,
  };
}
