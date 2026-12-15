export const OFFICIAL_SERVER_ORIGIN = 'https://api.beavernotes.com';

// A build that is not a release: `vite dev`, or the duo rig, which opts in with
// `VITE_SYNC_UI=1` (scripts/build-duo-instance.sh sets it).
export const IS_TEST_BUILD =
  (typeof import.meta !== 'undefined' &&
    (import.meta.env.DEV || import.meta.env.VITE_SYNC_UI === '1')) === true;

export const LOCAL_SYNC_API_URL = 'http://localhost:4000';

export function isOfficialServer(url) {
  try {
    return new URL(String(url || '')).origin === OFFICIAL_SERVER_ORIGIN;
  } catch {
    return false;
  }
}
