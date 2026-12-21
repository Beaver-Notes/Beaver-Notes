import { getActiveAccountId } from '@/lib/accounts-index';

// Share an identical in-flight read between components/initializers that mount
// together. Entries are removed as soon as the request settles, so a sequential
// caller still fetches fresh data; callers with their own AbortSignal bypass it.
export function createRequestCoalescer() {
  const inflight = new Map();
  return function coalesce(key, start) {
    const scoped = `${getActiveAccountId() || ''}|${key}`;
    if (inflight.has(scoped)) return inflight.get(scoped);
    const promise = Promise.resolve().then(start);
    inflight.set(scoped, promise);
    const clear = () => {
      if (inflight.get(scoped) === promise) inflight.delete(scoped);
    };
    promise.then(clear, clear);
    return promise;
  };
}
