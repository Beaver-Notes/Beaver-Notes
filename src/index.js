import { createApp, watch } from 'vue';
import { createPinia } from 'pinia';
import App from './App.vue';
import router from './router';
import compsUi from './lib/comps-ui';
import { backend } from './lib/tauri-bridge';
import { isMacOSRuntime } from '@/lib/tauri/runtime';
import { foldState, initFoldState } from '@/lib/foldable';
import { initScribbleTargets } from '@/lib/native/scribble';
import { initPerfRecorder } from '@/lib/perf/recorder';
import { useSettingsStore } from '@/store/settings';
import { installRuntimeSettingsEffects } from '@/lib/settings-runtime';
import {
  BOOT_SETTINGS_TIMEOUT_MS,
  waitForSettingsBoot,
} from '@/lib/settings-boot';
import './assets/css/fonts.css';
import './assets/css/tailwind.css';
import './assets/css/style.css';

export { BOOT_SETTINGS_TIMEOUT_MS };

performance.mark('app:init');

// Always-on jank recorder: long tasks, frame stalls, transaction attribution.
// Dumps via window.__beaverPerf.summary() (e2e bridge or bug reports).
initPerfRecorder();

// Foldable geometry: publishes <html>.runtime-foldable and --fold-* variables.
initFoldState();
initScribbleTargets();

// ponytail: iOS WKWebView shows black if JS throws before mount, log and keep bg white
window.addEventListener('error', (e) => console.error('[app] global error:', e.message, e.error));
window.addEventListener('unhandledrejection', (e) => console.error('[app] unhandled rejection:', e.reason));

const isPhoneRuntime = backend.isPhoneRuntime();

function updateRuntimeClass() {
  const isLarge = window.innerWidth >= 768;
  const isIPad = backend.isIPadRuntime();
  // The native fold reading is hardware truth. The UA/viewport guess is only
  // the pre-hydration fallback: during a fold the viewport can briefly report
  // mixed old/new dimensions, which used to leave the Duo stuck in phone mode.
  const isFoldable = foldState.isFoldable || (backend.isFoldablePhoneRuntime?.() ?? false);
  // ponytail: candybar phones stay mobile even when rotated; only foldables can promote to tablet
  const isTablet = isIPad || (isFoldable && isLarge);
  const isPhone = isPhoneRuntime && !isTablet;

  document.documentElement.classList.toggle('runtime-mobile', isPhone);
  document.documentElement.classList.toggle('runtime-tablet', isTablet);
  // The rem-base bump for large iPad canvases is iPad-only. An unfolded Duo is
  // a tablet for layout but still a phone: scaling its rem base distorts the
  // foldable rail beside the pixel-sized nav controls.
  document.documentElement.classList.toggle('runtime-ipad', isIPad);

  // best-effort OS lock for candybar phones (native Android already portrait; this covers web/browser)
  if (isPhone && !isFoldable && !isIPad) {
    try { window.screen?.orientation?.lock?.('portrait')?.catch?.(() => {}); } catch {}
  } else if (isFoldable || isIPad) {
    try { window.screen?.orientation?.unlock?.(); } catch {}
  }

  return isPhone;
}

updateRuntimeClass();

// React to viewport changes: only relevant on phone UA.
// ponytail: matchMedia misses fold/unfold (resize without media-query flip); debounce ~150ms coalesces the fold animation frames
if (isPhoneRuntime) {
  let runtimeTimer = 0;
  const scheduleRuntimeUpdate = () => {
    window.clearTimeout(runtimeTimer);
    runtimeTimer = window.setTimeout(() => {
      updateRuntimeClass();
    }, 150);
  };
  window.matchMedia('(min-width: 768px)').addEventListener('change', () => {
    updateRuntimeClass();
  });
  window.addEventListener('resize', scheduleRuntimeUpdate);
  window.addEventListener('orientationchange', scheduleRuntimeUpdate);
  window.visualViewport?.addEventListener('resize', scheduleRuntimeUpdate);
  window.screen?.orientation?.addEventListener?.('change', scheduleRuntimeUpdate);
  // Every native fold answer is a new layout: republish the runtime classes
  // even when WebKit changed the viewport without firing a resize we saw.
  watch(
    () => foldState.revision,
    () => {
      window.clearTimeout(runtimeTimer);
      updateRuntimeClass();
    },
    { flush: 'post' },
  );
}

if (!isMacOSRuntime()) {
  document.documentElement.classList.add('custom-scrollbar');
}

async function boot() {
  const app = createApp(App);
  app.config.unwrapInjectedRef = true;
  app.config.errorHandler = (err, instance, info) => {
    console.error('[app] Vue error:', err, info);
  };

  const pinia = createPinia();
  app.use(pinia);
  const settings = useSettingsStore(pinia);
  // Effects must be registered before the store applies the loaded snapshot:
  // theme, fonts, accent, motion, contrast, spellcheck, phone zoom, language
  // and direction are all applied by the store, never by boot reads.
  installRuntimeSettingsEffects();

  // Never block first paint on native settings storage: after the bounded wait
  // the app mounts with defaults, and a late snapshot is applied by the store
  // when its load resolves.
  await waitForSettingsBoot(settings, BOOT_SETTINGS_TIMEOUT_MS);
  if (!settings.ready) {
    try {
      await settings.applyAll();
    } catch (err) {
      console.warn('[settings] default apply failed:', err?.message || err);
    }
  }

  try {
    app.use(router).use(compsUi).mount('#app');
  } catch (err) {
    console.error('[app] mount failed:', err);
    document.getElementById('app').innerHTML =
      '<div style="display:flex;align-items:center;justify-content:center;min-height:100dvh;padding:24px;text-align:center;font-family:system-ui;color:#171717;background:#ffffff"><div><p style="font-weight:600;margin-bottom:8px">Beaver Notes failed to start</p><p style="font-size:14px;color:#737373">' + String(err?.message || err) + '</p><button onclick="location.reload()" style="margin-top:16px;padding:8px 16px;border-radius:8px;background:#171717;color:#fff;border:0">Reload</button></div></div>';
  }

  performance.mark('app:mounted');

  // iOS-only: dismiss the native launch splash once the first frame is painted.
  if (backend.isIOSRuntime()) {
    requestAnimationFrame(() =>
      requestAnimationFrame(() => {
        backend.emit('splash:first-paint').catch(console.error);
      }),
    );
  }
}

export const bootPromise = boot();
