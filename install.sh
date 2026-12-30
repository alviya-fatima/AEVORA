#!/usr/bin/env bash
#
# AEVORA one-line installer (macOS / Linux / Windows Git Bash).
#
# Usage (remote):
#   curl -fsSL https://raw.githubusercontent.com/alviya-fatima/AEVORA/main/install.sh | bash
#
# Usage (from a clone):
#   ./install.sh
#
# Environment overrides:
#   AEVORA_REPO    GitHub repo, default: alviya-fatima/AEVORA
#   AEVORA_REF     Git ref (branch/tag), default: main
#   AEVORA_HOME    Install folder, default: $HOME/.aevora
#
set -euo pipefail

REPO="${AEVORA_REPO:-alviya-fatima/AEVORA}"
REF="${AEVORA_REF:-main}"
INSTALL_DIR="${AEVORA_HOME:-$HOME/.aevora}"

info() { printf '\033[36m==>\033[0m %s\n' "$*"; }
fail() { printf '\033[31merror:\033[0m %s\n' "$*" >&2; exit 1; }

command -v node >/dev/null 2>&1 || fail "Node.js is required. Install Node 18+ from https://nodejs.org and retry."
command -v npm  >/dev/null 2>&1 || fail "npm is required. It ships with Node.js."
command -v curl >/dev/null 2>&1 || fail "curl is required for the remote install."
command -v tar  >/dev/null 2>&1 || fail "tar is required for the remote install."

NODE_MAJOR="$(node -p 'process.versions.node.split(".")[0]')"
[ "$NODE_MAJOR" -ge 18 ] || fail "Node.js 18+ is required (found $(node -v))."

# Resolve source: local checkout if available, else a persistent install folder.
SCRIPT_SOURCE="${BASH_SOURCE[0]:-}"
SRC_DIR=""
if [ -n "$SCRIPT_SOURCE" ] && [ -f "$SCRIPT_SOURCE" ]; then
  CANDIDATE="$(cd "$(dirname "$SCRIPT_SOURCE")" && pwd)"
  if [ -f "$CANDIDATE/package.json" ]; then
    SRC_DIR="$CANDIDATE"
  elif [ -f "$CANDIDATE/legacy/aevora-ts/package.json" ]; then
    SRC_DIR="$CANDIDATE/legacy/aevora-ts"
  fi
fi

if [ -z "$SRC_DIR" ]; then
  info "Downloading $REPO@$REF"
  info "Install location: $INSTALL_DIR"
  rm -rf "$INSTALL_DIR"
  mkdir -p "$INSTALL_DIR"
  TARBALL="$(mktemp)"
  trap 'rm -f "$TARBALL"' EXIT
  curl -fsSL "https://codeload.github.com/$REPO/tar.gz/$REF" -o "$TARBALL" \
    || fail "could not download https://codeload.github.com/$REPO/tar.gz/$REF"
  tar -xzf "$TARBALL" -C "$INSTALL_DIR" --strip-components=1 \
    || fail "could not extract downloaded archive"
  if [ -f "$INSTALL_DIR/legacy/aevora-ts/package.json" ]; then
    SRC_DIR="$INSTALL_DIR/legacy/aevora-ts"
  else
    SRC_DIR="$INSTALL_DIR"
  fi
fi

info "Installing from $SRC_DIR"
if [ ! -f "$SRC_DIR/dist/index.js" ]; then
  info "Building from source"
  ( cd "$SRC_DIR" && npm install --no-audit --no-fund >/dev/null )
  ( cd "$SRC_DIR" && npm run build >/dev/null )
fi

info "Linking 'aevora' globally"
( cd "$SRC_DIR" && npm install -g . >/dev/null )

printf '\n'
info "Installed! Open a new terminal and run:"
printf '    aevora --version\n'
printf '    aevora\n'
printf '\nOfficial website & guide: https://alviya-fatima.github.io/AEVORA/\n'
printf 'The first time you run aevora it opens the site automatically (voice needs no account).\n'

GLOBAL_PREFIX="$(npm prefix -g 2>/dev/null || true)"
if ! command -v aevora >/dev/null 2>&1 && [ -n "$GLOBAL_PREFIX" ]; then
  printf '\nIf "aevora" is not found, add this to PATH:\n    %s/bin\n' "$GLOBAL_PREFIX"
fi
