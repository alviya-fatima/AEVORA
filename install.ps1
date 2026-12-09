# AEVORA installer for Windows PowerShell.
#
# Usage (one line):
#   irm https://raw.githubusercontent.com/alviya-fatima/AEVORA/main/install.ps1 | iex
#
# Or just use npm directly:
#   npm install -g github:alviya-fatima/AEVORA
#
# Environment overrides:
#   AEVORA_REPO    GitHub repo, default: alviya-fatima/AEVORA
#   AEVORA_REF     Git ref (branch/tag/sha), default: main
#
$ErrorActionPreference = "Stop"

$Repo = if ($env:AEVORA_REPO) { $env:AEVORA_REPO } else { "alviya-fatima/AEVORA" }
$Ref  = if ($env:AEVORA_REF)  { $env:AEVORA_REF }  else { "main" }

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
npm install -g "github:$Repo#$Ref"
if ($LASTEXITCODE -ne 0) { Fail "npm install failed." }

$prefix = (npm prefix -g).Trim()
Info "Installed! The 'aevora' command is now available."
Write-Host "    aevora --version" -ForegroundColor Green
Write-Host "    aevora" -ForegroundColor Green

if (-not (Get-Command aevora -ErrorAction SilentlyContinue)) {
  Write-Host ""
  Write-Host "If 'aevora' is not found, add this folder to your PATH:" -ForegroundColor Yellow
  Write-Host "    $prefix"
}
