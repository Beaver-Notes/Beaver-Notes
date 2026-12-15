#!/usr/bin/env bash
# Build one isolated duo instance from this tree and install it beside the others.
#
#   bash scripts/build-duo-instance.sh E
#
# `tauri build` runs `vite build` in production mode, which does NOT read
# `.env.development`: without the VITE_* variables below the bundle falls back
# to https://api.beavernotes.com (src/lib/api/client.js:41-44), so a duo
# instance built this way registers and syncs against the real server instead of
# the local test API. That happened once (2026-12-10): an instance signed up on
# production and had to be deleted. Hence the local-only guard: this wrapper
# refuses any sync URL that is not loopback.
#
# The bundle needs the eval bridge too (BEAVER_E2E_PORT drives it), so the
# `webdriver-debug` feature is always on; `tauri/custom-protocol` matches how
# the other instances were built.
set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "$0")" && pwd)"
ROOT="$(cd "$SCRIPT_DIR/.." && pwd)"
DUO="$ROOT/.duo"
PB=/usr/libexec/PlistBuddy

L=${1:-}
case "$L" in
  A|B|C|D|E) ;;
  *) echo "usage: bash scripts/build-duo-instance.sh <A|B|C|D|E>" >&2; exit 2 ;;
esac
LOW=$(printf '%s' "$L" | tr 'A-Z' 'a-z')

SYNC_URL="${BEAVER_SYNC_URL:-http://localhost:4000}"
WS_URL="${BEAVER_SYNC_WS_URL:-ws://localhost:8080}"
case "$SYNC_URL" in
  http://localhost:*|http://127.0.0.1:*) ;;
  *)
    echo "refusing to build a duo instance against $SYNC_URL" >&2
    echo "a duo instance must talk to the local test API (http://localhost:4000)" >&2
    exit 1
    ;;
esac

port() { case "$1" in A) echo 53891 ;; B) echo 53890 ;; C) echo 53892 ;; D) echo 53893 ;; E) echo 53894 ;; esac; }
E2E_PORT=$(port "$L")

cd "$ROOT"
VITE_BEAVER_SYNC_API_URL="$SYNC_URL" \
VITE_BEAVER_SYNC_WS_URL="$WS_URL" \
VITE_SYNC_UI=1 \
  npx tauri build --debug \
    --features "tauri/custom-protocol webdriver-debug" \
    --config ".duo/tauri.space-$LOW.json"

BUILT="src-tauri/target/debug/bundle/macos/Beaver Notes $L.app"
APP="$DUO/instances/Beaver Notes $L.app"
[[ -d "$BUILT" ]] || { echo "missing $BUILT" >&2; exit 1; }

rm -rf "$APP"
cp -R "$BUILT" "$APP"
mkdir -p "$DUO/session-$LOW" "$DUO/tmp-$LOW"
chmod +x "$APP/Contents/MacOS/beaver-notes"

# `tauri build` writes a fresh Info.plist, so the environment is added again:
# a window opened by `open` inherits no shell environment, and this is the only
# way an instance gets its own data directory and bridge port.
$PB -c "Delete :LSEnvironment" "$APP/Contents/Info.plist" 2>/dev/null || true
$PB -c "Add :LSEnvironment dict" "$APP/Contents/Info.plist"
$PB -c "Add :LSEnvironment:BEAVER_NOTES_DATA_DIR string $DUO/session-$LOW" "$APP/Contents/Info.plist"
$PB -c "Add :LSEnvironment:BEAVER_E2E_PORT string $E2E_PORT" "$APP/Contents/Info.plist"
$PB -c "Add :LSEnvironment:TMPDIR string $DUO/tmp-$LOW" "$APP/Contents/Info.plist"
codesign --force --deep --sign - "$APP" >/dev/null 2>&1

echo "built $L → $APP (api $SYNC_URL, e2e $E2E_PORT, data $DUO/session-$LOW)"
