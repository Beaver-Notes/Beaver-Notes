import { getCurrentWindow } from '@tauri-apps/api/window';
import { isTauri } from '@tauri-apps/api/core';
import { isAndroidRuntime } from '@/lib/tauri/runtime';

const closeFnList = [];

// Android back-gesture handler. The native AppPlugin forwards every back press
// here once a JS listener is registered — until then it does its own
// canGoBack/exit dance. Route the gesture inside the SPA: when the app was
// opened straight into the last-edited note (openLastEdited restore), the
// WebView history holds only that note, so the native default would exit to
// the launcher — send the user to the note list instead.
let backButtonBound = false;
let restoreNavGuard = null;

export function bindBackButton() {
  if (backButtonBound) return;
  if (!isTauri() || !isAndroidRuntime()) return;
  backButtonBound = true;
  import('@tauri-apps/api/app')
    .then(({ onBackButtonPress }) =>
      onBackButtonPress(({ canGoBack }) => {
        // The boot restore parks the user on a note with an empty history
        // underneath. While that guard is armed, a back press means "leave the
        // restored note" — navigate once, then disarm.
        if (restoreNavGuard) {
          const guard = restoreNavGuard;
          restoreNavGuard = null;
          guard();
          return;
        }
        if (canGoBack) {
          window.history.back();
          return;
        }
        // No history and no guard: the native default would exit, but with a
        // JS listener registered the native side no longer runs it — exit
        // through the app plugin so the gesture still closes the app.
        import('@tauri-apps/api/app')
          .then(({ exit }) => exit(0))
          .catch(() => {});
      }),
    )
    .catch((error) => {
      // A failed registration must not break anything — back keeps the native
      // default behavior.
      console.warn('[back-button] listener registration failed:', error);
    });
}

export function armBackButtonRestoreGuard(fn) {
  restoreNavGuard = fn;
}

export function addCloseHandler(fn) {
  if (!closeFnList.includes(fn)) {
    closeFnList.push(fn);
  }
  // Unsubscribe: page-scoped handlers (one per note visit) must remove
  // themselves on unmount or every quit replays one stale persist per
  // note visited this session.
  return () => {
    const index = closeFnList.indexOf(fn);
    if (index !== -1) closeFnList.splice(index, 1);
  };
}

export function bindCloseHandlers() {
  if (typeof window === 'undefined' || window.__beaverCloseFnsBound) return;

  window.__beaverCloseFnsBound = true;
  window.addEventListener('beforeunload', () => {
    closeFnList.forEach((fn) => {
      try {
        fn();
      } catch (error) {
        console.error(error);
      }
    });
  });
  // Tauri quit: a native window close does not reliably fire `beforeunload`
  // (only JS-initiated navigations do). onCloseRequested runs before the
  // window is destroyed, so quit-time flushes get one deterministic hook.
  // Non-Tauri environments (tests) skip this.
  try {
    getCurrentWindow().onCloseRequested(() => {
      closeFnList.forEach((fn) => {
        try {
          fn();
        } catch (error) {
          console.error(error);
        }
      });
    });
  } catch {
    // No Tauri window in this context — the beforeunload path covers it.
  }
}
