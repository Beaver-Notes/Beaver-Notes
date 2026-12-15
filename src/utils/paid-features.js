// Paid plans and collaboration are hidden from a release build (`DEV` is false
// in every `tauri build`). The duo rig is a release build too, so it opts in
// with `VITE_SYNC_UI=1` (scripts/build-duo-instance.sh sets it).
export const PAID_FEATURES_ENABLED =
  import.meta.env.DEV || import.meta.env.VITE_SYNC_UI === '1';
