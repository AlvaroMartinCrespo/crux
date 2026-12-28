#!/usr/bin/env sh
# CRUX installer for macOS and Linux.
# Usage: ./install.sh
# Remote: curl -fsSL https://raw.githubusercontent.com/AlvaroMartinCrespo/crux/main/install.sh | sh
set -eu

RAW_BASE="https://raw.githubusercontent.com/AlvaroMartinCrespo/crux/main"

if ! command -v node >/dev/null 2>&1; then
  echo "[crux] Error: Node.js was not found." >&2
  echo "Install Node.js 22.22.2+, 24.15.0+ or 26+ and run this installer again." >&2
  echo "macOS: brew install node@24 | Linux: use nvm, fnm or your package manager." >&2
  exit 1
fi

SCRIPT_DIR=""
if [ -f "$0" ]; then
  SCRIPT_DIR=$(CDPATH= cd -- "$(dirname -- "$0")" && pwd)
fi

if [ -n "$SCRIPT_DIR" ] \
  && [ -f "$SCRIPT_DIR/scripts/install.mjs" ] \
  && [ -f "$SCRIPT_DIR/package.json" ]; then
  exec node "$SCRIPT_DIR/scripts/install.mjs" "$@"
fi

TMP_DIR=$(mktemp -d 2>/dev/null || mktemp -d -t crux-install)
cleanup() {
  rm -rf "$TMP_DIR"
}
trap cleanup EXIT INT TERM

if command -v curl >/dev/null 2>&1; then
  curl -fsSL "$RAW_BASE/scripts/install.mjs" -o "$TMP_DIR/install.mjs"
elif command -v wget >/dev/null 2>&1; then
  wget -qO "$TMP_DIR/install.mjs" "$RAW_BASE/scripts/install.mjs"
else
  echo "[crux] Error: curl or wget is required for the remote installer." >&2
  exit 1
fi

node "$TMP_DIR/install.mjs" "$@"
