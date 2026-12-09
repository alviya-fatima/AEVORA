#!/usr/bin/env bash
#
# term-harness one-line installer.
#
# Usage (remote):
#   curl -fsSL https://raw.githubusercontent.com/alviya-fatima/term-harness/main/install.sh | bash
#
# Usage (from a clone):
#   ./install.sh
#
# Environment overrides:
#   HARNESS_REPO    GitHub repo, default: alviya-fatima/term-harness
#   HARNESS_REF     Git ref (branch/tag/sha), default: main
#   HARNESS_PREFIX  Optional npm global prefix (e.g. ~/.local)
#
set -euo pipefail

REPO="${HARNESS_REPO:-alviya-fatima/term-harness}"
REF="${HARNESS_REF:-main}"

info() { printf '\033[36m==>\033[0m %s\n' "$*"; }
fail() { printf '\033[31merror:\033[0m %s\n' "$*" >&2; exit 1; }

command -v node >/dev/null 2>&1 || fail "Node.js is required. Install Node 18+ from https://nodejs.org and retry."
command -v npm  >/dev/null 2>&1 || fail "npm is required. It ships with Node.js."
command -v curl >/dev/null 2>&1 || fail "curl is required for the remote install."

NODE_MAJOR="$(node -p 'process.versions.node.split(".")[0]')"
[ "$NODE_MAJOR" -ge 18 ] || fail "Node.js 18+ is required (found $(node -v))."

# Resolve the source directory: local checkout if available, otherwise download.
SCRIPT_SOURCE="${BASH_SOURCE[0]:-}"
SRC_DIR=""
CLEANUP_DIR=""
if [ -n "$SCRIPT_SOURCE" ] && [ -f "$SCRIPT_SOURCE" ]; then
  CANDIDATE="$(cd "$(dirname "$SCRIPT_SOURCE")" && pwd)"
  if [ -f "$CANDIDATE/package.json" ]; then
    SRC_DIR="$CANDIDATE"
  fi
fi

cleanup() { [ -n "$CLEANUP_DIR" ] && rm -rf "$CLEANUP_DIR"; }
trap cleanup EXIT

if [ -z "$SRC_DIR" ]; then
  info "Downloading $REPO@$REF"
  CLEANUP_DIR="$(mktemp -d)"
  TARBALL="$CLEANUP_DIR/src.tar.gz"
  curl -fsSL "https://codeload.github.com/$REPO/tar.gz/$REF" -o "$TARBALL" \
    || fail "could not download https://codeload.github.com/$REPO/tar.gz/$REF"
  tar -xzf "$TARBALL" -C "$CLEANUP_DIR"
  SRC_DIR="$(find "$CLEANUP_DIR" -maxdepth 1 -mindepth 1 -type d | head -n 1)"
  [ -n "$SRC_DIR" ] || fail "could not extract downloaded archive"
fi

info "Installing dependencies in $SRC_DIR"
( cd "$SRC_DIR" && npm install --no-audit --no-fund >/dev/null )

info "Building"
( cd "$SRC_DIR" && npm run build >/dev/null )

info "Linking term-harness globally"
if [ -n "${HARNESS_PREFIX:-}" ]; then
  ( cd "$SRC_DIR" && npm install -g . --prefix "$HARNESS_PREFIX" >/dev/null )
  BIN_HINT="$HARNESS_PREFIX/bin"
else
  ( cd "$SRC_DIR" && npm install -g . >/dev/null )
  BIN_HINT="$(npm bin -g 2>/dev/null || npm prefix -g)/bin"
fi

printf '\n'
info "Installed! Try it:"
printf '    term-harness --help\n'
printf '    harness --version\n\n'
[ -n "$BIN_HINT" ] && printf 'If the command is not found, add %s to your PATH.\n' "$BIN_HINT"
