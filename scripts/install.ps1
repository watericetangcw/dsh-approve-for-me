# dsh-approve-for-me installer (Windows PowerShell 5.1+ / PowerShell 7+).
#
# Patches <DSH_HOME>\profiles\web\package.json (with a backup) so the
# dsh-approve-for-me bundle is linked and ordered correctly, then runs
# npm (or pnpm) install. Idempotent: running it again is a no-op when the
# profile is already configured.
#
# Usage (fetched from the repository):
#   irm https://raw.githubusercontent.com/watericetangcw/dsh-approve-for-me/main/scripts/install.ps1 | iex
#
# Usage (from a repository checkout - uses local sources, no network):
#   .\scripts\install.ps1

$ErrorActionPreference = 'Stop'

$RepoUrl = 'https://github.com/watericetangcw/dsh-approve-for-me'
$PkgName = 'dsh-approve-for-me'

function Write-Info { Write-Host "[dsh-approve-for-me] $args" -ForegroundColor Green }
function Write-Warn { Write-Host "[dsh-approve-for-me] $args" -ForegroundColor Yellow }
function Write-Fail { Write-Host "[dsh-approve-for-me] $args" -ForegroundColor Red; throw "[dsh-approve-for-me] $args" }

function Install-DshApproveForMe {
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

  # --- pick the bundle source ---
  # A local checkout (this script's repository or the current directory) wins;
  # otherwise clone the repository into the DSH cache.
  $Src = $null
  $Candidates = @()
  if ($PSScriptRoot) { $Candidates += (Resolve-Path -LiteralPath (Join-Path $PSScriptRoot '..')).Path }
  $Candidates += (Get-Location).Path
  foreach ($Candidate in ($Candidates | Select-Object -Unique)) {
    $CandidateJson = Join-Path $Candidate 'package.json'
    if (Test-Path -LiteralPath $CandidateJson -PathType Leaf) {
      try {
        $Meta = Get-Content -LiteralPath $CandidateJson -Raw | ConvertFrom-Json
        if ($Meta.name -eq $PkgName) { $Src = $Candidate; break }
      } catch {
        # not a readable package.json; keep looking
      }
    }
  }

  if (-not $Src) {
    $CacheDir = Join-Path $DshHome "bundles\$PkgName"
    if (Test-Path -LiteralPath (Join-Path $CacheDir 'package.json') -PathType Leaf) {
      $Src = $CacheDir
      Write-Info "reusing cached bundle source: $Src"
    } else {
      if (-not (Get-Command git -ErrorAction SilentlyContinue)) {
        Write-Fail 'git is required to fetch the bundle (or run this script from a repository checkout)'
      }
      New-Item -ItemType Directory -Force -Path (Split-Path $CacheDir -Parent) | Out-Null
      Write-Info "cloning $RepoUrl into $CacheDir"
      & git clone --depth 1 $RepoUrl $CacheDir
      if ($LASTEXITCODE -ne 0) { Write-Fail "git clone failed: $RepoUrl" }
      $Src = $CacheDir
    }
  } else {
    Write-Info "using local bundle source: $Src"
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
    $PatchOutput = & node $Transform $JsonFile install $Src
    if ($LASTEXITCODE -ne 0) { Write-Fail "failed to patch $JsonFile" }
    $PatchOutput | ForEach-Object { Write-Host $_ }
    if ($PatchOutput -match 'STATUS:nochange') {
      Write-Warn "already installed - nothing to do. Restart 'dsh web' if you rebuilt the bundle."
      return
    }
  } finally {
    Remove-Item -LiteralPath $Transform -Force -ErrorAction SilentlyContinue
  }

  # --- install dependencies ---
  Push-Location $ProfileDir
  try {
    if (Test-Path -LiteralPath 'pnpm-lock.yaml' -PathType Leaf) {
      if (-not (Get-Command pnpm -ErrorAction SilentlyContinue)) {
        Write-Fail 'pnpm-lock.yaml exists but pnpm is not installed'
      }
      Write-Info "running: pnpm install (in $ProfileDir)"
      & pnpm install
      if ($LASTEXITCODE -ne 0) { Write-Fail 'pnpm install failed (the original file was backed up; see the message above)' }
    } else {
      Write-Info "running: npm install (in $ProfileDir)"
      & npm install --no-audit --no-fund
      if ($LASTEXITCODE -ne 0) { Write-Fail 'npm install failed (the original file was backed up; see the message above)' }
    }
  } finally {
    Pop-Location
  }

  Write-Host ''
  Write-Info 'installed. Next steps:'
  Write-Info '  1. Restart the web profile: stop and start "dsh web".'
  Write-Info '  2. Refresh the browser page once.'
  Write-Host ''
  Write-Info 'To remove the bundle later:'
  Write-Info '  irm https://raw.githubusercontent.com/watericetangcw/dsh-approve-for-me/main/scripts/uninstall.ps1 | iex'
}

Install-DshApproveForMe
