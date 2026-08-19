# dsh-approve-for-me uninstaller (Windows PowerShell 5.1+ / PowerShell 7+).
#
# Removes the dependency and the bundle entry from
# <DSH_HOME>\profiles\web\package.json (the backup created during install is
# kept), then runs npm (or pnpm) install. Idempotent.
#
# Usage (fetched from the repository):
#   irm https://raw.githubusercontent.com/watericetangcw/dsh-approve-for-me/main/scripts/uninstall.ps1 | iex
#
# Usage (from a repository checkout):
#   .\scripts\uninstall.ps1

$ErrorActionPreference = 'Stop'

$PkgName = 'dsh-approve-for-me'

function Write-Info { Write-Host "[dsh-approve-for-me] $args" -ForegroundColor Green }
function Write-Warn { Write-Host "[dsh-approve-for-me] $args" -ForegroundColor Yellow }
function Write-Fail { Write-Host "[dsh-approve-for-me] $args" -ForegroundColor Red; throw "[dsh-approve-for-me] $args" }

function Uninstall-DshApproveForMe {
  # --- locate the web profile ---
  $DshHome = if ($env:DSH_HOME) { $env:DSH_HOME } else { Join-Path $HOME '.dsh' }
  $ProfileDir = Join-Path $DshHome 'profiles\web'
  $JsonFile = Join-Path $ProfileDir 'package.json'
  Write-Info "DSH_HOME = $DshHome"
  Write-Info "target   = $JsonFile"

  if (-not (Test-Path -LiteralPath $JsonFile -PathType Leaf)) {
    Write-Fail "profile package.json not found: $JsonFile (create a DSH web profile first, or point DSH_HOME at the right place)"
  }

  if (-not (Get-Command node -ErrorAction SilentlyContinue)) {
    Write-Fail 'node is required (DeepSeek Harness runs on Node.js)'
  }

  # --- patch the profile package.json ---
  $Transform = Join-Path $env:TEMP ("dsh-approve-for-me-{0}.js" -f [guid]::NewGuid().ToString('N'))
  try {
    @'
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
'@ | Set-Content -LiteralPath $Transform -Encoding UTF8
    $PatchOutput = & node $Transform $JsonFile uninstall
    if ($LASTEXITCODE -ne 0) { Write-Fail "failed to patch $JsonFile" }
    $PatchOutput | ForEach-Object { Write-Host $_ }
    if ($PatchOutput -match 'STATUS:nochange') {
      Write-Warn 'dsh-approve-for-me was not installed - nothing to remove.'
      return
    }
  } finally {
    Remove-Item -LiteralPath $Transform -Force -ErrorAction SilentlyContinue
  }

  # --- reinstall dependencies ---
  Push-Location $ProfileDir
  try {
    if (Test-Path -LiteralPath 'pnpm-lock.yaml' -PathType Leaf) {
      if (-not (Get-Command pnpm -ErrorAction SilentlyContinue)) {
        Write-Fail 'pnpm-lock.yaml exists but pnpm is not installed'
      }
      Write-Info "running: pnpm install (in $ProfileDir)"
      & pnpm install
      if ($LASTEXITCODE -ne 0) { Write-Fail 'pnpm install failed' }
    } else {
      Write-Info "running: npm install (in $ProfileDir)"
      & npm install --no-audit --no-fund
      if ($LASTEXITCODE -ne 0) { Write-Fail 'npm install failed' }
    }
  } finally {
    Pop-Location
  }

  Write-Host ''
  Write-Info 'removed. Next steps:'
  Write-Info '  1. Restart the web profile: stop and start "dsh web".'
  Write-Info '  2. Refresh the browser page once.'
  Write-Host ''
  Write-Info "A backup from the install step is kept at $JsonFile.afm.bak if you ever need to restore it."
}

Uninstall-DshApproveForMe
