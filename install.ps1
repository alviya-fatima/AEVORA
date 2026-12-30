# AEVORA installer for Windows PowerShell (installs the legacy zero-dependency
# TypeScript TUI from legacy/aevora-ts; see README.md for the new Python stack).
#
# Usage (one line):
#   irm https://raw.githubusercontent.com/alviya-fatima/AEVORA/main/install.ps1 | iex
#
# Environment overrides:
#   AEVORA_REPO    GitHub repo, default: alviya-fatima/AEVORA
#   AEVORA_REF     Git ref (branch/tag), default: main
#   AEVORA_HOME    Install folder, default: %LOCALAPPDATA%\AEVORA
#
$ErrorActionPreference = "Stop"

$Repo = if ($env:AEVORA_REPO) { $env:AEVORA_REPO } else { "alviya-fatima/AEVORA" }
$Ref  = if ($env:AEVORA_REF)  { $env:AEVORA_REF }  else { "main" }
$InstallDir = if ($env:AEVORA_HOME) { $env:AEVORA_HOME } else { Join-Path $env:LOCALAPPDATA "AEVORA" }

function Info($msg) { Write-Host "==> $msg" -ForegroundColor Cyan }
function Fail($msg) { Write-Host "error: $msg" -ForegroundColor Red; exit 1 }

if (-not (Get-Command node -ErrorAction SilentlyContinue)) {
  Fail "Node.js is required. Install Node 18+ from https://nodejs.org and retry."
}
if (-not (Get-Command npm -ErrorAction SilentlyContinue)) {
  Fail "npm is required. It ships with Node.js."
}
$major = [int](node -p "process.versions.node.split('.')[0]")
if ($major -lt 18) { Fail "Node.js 18+ is required (found $(node -v))." }

Info "Installing AEVORA from $Repo@$Ref"
Info "Install location: $InstallDir"

if (Test-Path $InstallDir) { Remove-Item -Recurse -Force $InstallDir }
New-Item -ItemType Directory -Path $InstallDir | Out-Null

$zip = Join-Path ([System.IO.Path]::GetTempPath()) ("aevora-" + [System.Guid]::NewGuid().ToString("N") + ".zip")
try {
  Invoke-WebRequest -Uri "https://codeload.github.com/$Repo/zip/refs/heads/$Ref" -OutFile $zip -UseBasicParsing
  Expand-Archive -Path $zip -DestinationPath $InstallDir -Force
} catch {
  Fail "could not download/extract AEVORA: $($_.Exception.Message)"
} finally {
  Remove-Item -Force $zip -ErrorAction SilentlyContinue
}

$src = Get-ChildItem -Path $InstallDir -Directory -Recurse -Filter "aevora-ts" |
  Where-Object { Test-Path (Join-Path $_.FullName "package.json") } |
  Select-Object -First 1
if (-not $src) {
  $src = Get-ChildItem -Path $InstallDir -Directory |
    Where-Object { Test-Path (Join-Path $_.FullName "package.json") } |
    Select-Object -First 1
}
if (-not $src -and (Test-Path (Join-Path $InstallDir "package.json"))) {
  $src = Get-Item $InstallDir
}
if (-not $src) { Fail "could not find extracted source in $InstallDir" }

Push-Location $src.FullName
try {
  if (-not (Test-Path (Join-Path $src.FullName "dist/index.js"))) {
    Info "Building from source"
    npm install --no-audit --no-fund
    if ($LASTEXITCODE -ne 0) { Fail "npm install failed." }
    npm run build
    if ($LASTEXITCODE -ne 0) { Fail "build failed." }
  }
  Info "Linking 'aevora' globally"
  npm install -g .
  if ($LASTEXITCODE -ne 0) { Fail "global install failed." }
} finally {
  Pop-Location
}

$prefix = (npm prefix -g).Trim()
Write-Host ""
Info "Installed! Open a new terminal and run:"
Write-Host "    aevora --version" -ForegroundColor Green
Write-Host "    aevora" -ForegroundColor Green
Write-Host ""
Write-Host "Official website & guide: https://alviya-fatima.github.io/AEVORA/" -ForegroundColor Cyan
Write-Host "The first time you run aevora it opens the site automatically (voice needs no account)." -ForegroundColor DarkGray

if (-not (Get-Command aevora -ErrorAction SilentlyContinue)) {
  Write-Host ""
  Write-Host "If 'aevora' is not found, add this folder to your PATH:" -ForegroundColor Yellow
  Write-Host "    $prefix"
}
