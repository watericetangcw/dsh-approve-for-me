#!/usr/bin/env bash
# dsh-approve-for-me installer (Linux / macOS).
#
# Patches <DSH_HOME>/profiles/web/package.json (with a backup) so the
# dsh-approve-for-me bundle is linked and ordered correctly, then runs
# npm (or pnpm) install. Idempotent: running it again is a no-op when the
# profile is already configured.
#
# Usage (fetched from the repository):
#   curl -fsSL https://raw.githubusercontent.com/watericetangcw/dsh-approve-for-me/main/scripts/install.sh | bash
#
# Usage (from a repository checkout - uses local sources, no network):
#   ./scripts/install.sh
set -euo pipefail

REPO_URL="https://github.com/watericetangcw/dsh-approve-for-me"
PKG_NAME="dsh-approve-for-me"

info() { printf '\033[1;32m[dsh-approve-for-me]\033[0m %s\n' "$*"; }
warn() { printf '\033[1;33m[dsh-approve-for-me]\033[0m %s\n' "$*"; }
die()  { printf '\033[1;31m[dsh-approve-for-me]\033[0m %s\n' "$*" >&2; exit 1; }

# --- locate the web profile --------------------------------------------------
DSH_HOME="${DSH_HOME:-$HOME/.dsh}"
PROFILE_DIR="$DSH_HOME/profiles/web"
JSON_FILE="$PROFILE_DIR/package.json"
info "DSH_HOME = $DSH_HOME"
info "target   = $JSON_FILE"

[ -f "$JSON_FILE" ] || die "profile package.json not found: $JSON_FILE (create a DSH web profile first, or point DSH_HOME at the right place)"

command -v node >/dev/null 2>&1 || die "node is required (DeepSeek Harness runs on Node.js)"

# --- pick the bundle source --------------------------------------------------
# A local checkout (this script's repository or the current directory) wins;
# otherwise clone the repository into the DSH cache.
SRC=""
for candidate in "$(cd "$(dirname "${BASH_SOURCE[0]:-.}")/.." 2>/dev/null && pwd)" "$(pwd)"; do
  if [ -f "$candidate/package.json" ] && node -e "process.exit(require(process.argv[1]).name === '$PKG_NAME' ? 0 : 1)" "$candidate/package.json" >/dev/null 2>&1; then
    SRC="$candidate"
    break
  fi
done

if [ -z "$SRC" ]; then
  CACHE_DIR="$DSH_HOME/bundles/$PKG_NAME"
  if [ -f "$CACHE_DIR/package.json" ]; then
    SRC="$CACHE_DIR"
    info "reusing cached bundle source: $SRC"
  else
    command -v git >/dev/null 2>&1 || die "git is required to fetch the bundle (or run this script from a repository checkout)"
    mkdir -p "$(dirname "$CACHE_DIR")"
    info "cloning $REPO_URL into $CACHE_DIR"
    git clone --depth 1 "$REPO_URL" "$CACHE_DIR"
    SRC="$CACHE_DIR"
  fi
else
  info "using local bundle source: $SRC"
fi

# Git Bash on Windows reports MSYS paths (/d/...); npm needs drive-letter form.
if command -v cygpath >/dev/null 2>&1; then
  SRC="$(cygpath -m "$SRC")"
fi

# --- patch the profile package.json ------------------------------------------
TRANSFORM="$(mktemp)"
trap 'rm -f "$TRANSFORM"' EXIT
cat > "$TRANSFORM" <<'EOF'
// dsh-approve-for-me profile patcher (shared by install/uninstall scripts).
// Usage: node <this-file> <package.json> <install|uninstall> [<bundle-src>]
// Prints STATUS:changed / STATUS:nochange as its first line.
const fs = require('fs')

const jsonPath = process.argv[2]
const mode = process.argv[3]
const src = process.argv[4]
const PKG = 'dsh-approve-for-me'
const ANCHOR_BASE = '@deepseek-ai/dsh-base'
const ANCHOR_APP = '@deepseek-ai/dsh-web-app'

let raw
try {
  raw = fs.readFileSync(jsonPath, 'utf8').replace(/^\uFEFF/, '')
} catch (e) {
  console.error('[dsh-approve-for-me] cannot read ' + jsonPath + ': ' + e.message)
  process.exit(2)
}

let doc
try {
  doc = JSON.parse(raw)
} catch (e) {
  console.error('[dsh-approve-for-me] ' + jsonPath + ' is not valid JSON: ' + e.message)
  process.exit(3)
}

if (doc === null || typeof doc !== 'object' || Array.isArray(doc)) {
  console.error('[dsh-approve-for-me] ' + jsonPath + ' is not a JSON object')
  process.exit(4)
}

doc.dependencies = doc.dependencies || {}
doc.dsh = doc.dsh || {}
doc.dsh.profile = doc.dsh.profile || {}
if (!Array.isArray(doc.dsh.profile.bundles)) {
  console.error('[dsh-approve-for-me] no dsh.profile.bundles array found; is this a DSH web profile package.json?')
  process.exit(5)
}

if (mode === 'uninstall') {
  delete doc.dependencies[PKG]
  doc.dsh.profile.bundles = doc.dsh.profile.bundles.filter(function (b) { return b !== PKG })
  if (Object.keys(doc.dependencies).length === 0) delete doc.dependencies
} else if (mode === 'install') {
  doc.dependencies[PKG] = 'file:' + String(src).replace(/\\/g, '/')
  const bundles = doc.dsh.profile.bundles
  const existing = bundles.indexOf(PKG)
  if (existing !== -1) bundles.splice(existing, 1)
  let at = bundles.length
  const app = bundles.indexOf(ANCHOR_APP)
  if (app !== -1) at = app
  else {
    const base = bundles.indexOf(ANCHOR_BASE)
    if (base !== -1) at = base + 1
  }
  bundles.splice(at, 0, PKG)
} else {
  console.error('[dsh-approve-for-me] unknown mode: ' + mode)
  process.exit(6)
}

const next = JSON.stringify(doc, null, 2) + '\n'
if (next === raw) {
  console.log('STATUS:nochange')
  console.log('[dsh-approve-for-me] ' + jsonPath + ' is already up to date, no changes made')
  process.exit(0)
}

const backup = jsonPath + '.afm.bak'
if (!fs.existsSync(backup)) {
  fs.copyFileSync(jsonPath, backup)
  console.log('[dsh-approve-for-me] backup written to ' + backup)
}
fs.writeFileSync(jsonPath, next)
console.log('STATUS:changed')
console.log('[dsh-approve-for-me] updated ' + jsonPath)
EOF

PATCH_OUTPUT="$(node "$TRANSFORM" "$JSON_FILE" install "$SRC")" || die "failed to patch $JSON_FILE"
printf '%s\n' "$PATCH_OUTPUT"
if printf '%s' "$PATCH_OUTPUT" | grep -q 'STATUS:nochange'; then
  warn "already installed - nothing to do. Restart 'dsh web' if you rebuilt the bundle."
  exit 0
fi

# --- install dependencies -----------------------------------------------------
cd "$PROFILE_DIR"
if [ -f pnpm-lock.yaml ]; then
  command -v pnpm >/dev/null 2>&1 || die "pnpm-lock.yaml exists but pnpm is not installed"
  info "running: pnpm install (in $PROFILE_DIR)"
  pnpm install || die "pnpm install failed (the original file was backed up; see the message above)"
else
  info "running: npm install (in $PROFILE_DIR)"
  npm install --no-audit --no-fund || die "npm install failed (the original file was backed up; see the message above)"
fi

printf '\n\033[1;32m[dsh-approve-for-me]\033[0m installed. Next steps:\n'
printf '  1. Restart the web profile: stop and start "dsh web".\n'
printf '  2. Refresh the browser page once.\n'
printf '\nTo remove the bundle later:\n'
printf '  curl -fsSL https://raw.githubusercontent.com/watericetangcw/dsh-approve-for-me/main/scripts/uninstall.sh | bash\n'
