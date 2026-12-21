#!/bin/sh

set -eu

# Xcode GUI builds often omit user-installed toolchains from PATH.
# Note: /usr/local/bin/node is x86_64 here and fails with "Bad CPU type" in
# build phases; do not prepend it ahead of the arm64 node on PATH.
export PATH="$HOME/.cargo/bin:/opt/homebrew/bin:$PATH"

# Xcode overrides TMPDIR for build phases, but `cargo tauri ios dev` writes
# the server-addr file to the terminal's TMPDIR. Restore it so xcode-script
# can find the file.
_SAVED_TMPDIR="${PROJECT_DIR:?}/../../.tmpdir"
if [ -f "$_SAVED_TMPDIR" ]; then
  export TMPDIR="$(cat "$_SAVED_TMPDIR")"
fi

if ! command -v cargo >/dev/null 2>&1; then
  echo "error: cargo not found. Install Rust with rustup or add ~/.cargo/bin to Xcode's PATH."
  exit 1
fi

cd "$(dirname "$0")/../src-tauri/gen/apple"

# Pin the Tauri dir explicitly: `tauri ios xcode-script` assumes it is launched
# from gen/apple and walks up two levels to find src-tauri. If that assumption
# ever breaks it can silently resolve a NEIGHBOUR project's tauri.conf.json
# (deep search, depth 3) and fail on a wrong-identifier `-server-addr` file.
export TAURI_APP_PATH="$(pwd)/../.."

set -- ios xcode-script -v \
  --platform "${PLATFORM_DISPLAY_NAME:?}" \
  --sdk-root "${SDKROOT:?}" \
  --framework-search-paths "${FRAMEWORK_SEARCH_PATHS:?}" \
  --header-search-paths "${HEADER_SEARCH_PATHS:?}" \
  --gcc-preprocessor-definitions "${GCC_PREPROCESSOR_DEFINITIONS:-}" \
  --configuration "${CONFIGURATION:?}"

if [ -n "${FORCE_COLOR:-}" ]; then
  set -- "$@" "${FORCE_COLOR}"
fi

set -- "$@" "${ARCHS:?}"

# Use the project's pinned CLI: a cargo-installed tauri-cli of another version
# speaks a different options-server protocol than the parent `yarn tauri`.
_TAURI_BIN="${PROJECT_DIR:?}/../../../node_modules/.bin/tauri"
if [ -x "$_TAURI_BIN" ]; then
  exec "$_TAURI_BIN" "$@"
fi

exec cargo tauri "$@"
