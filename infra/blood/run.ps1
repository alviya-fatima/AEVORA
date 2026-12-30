param(
    [ValidateSet("all", "check", "test", "lint", "run")]
    [string]$Action = "all",
    [ValidateSet("vm", "native")]
    [string]$TestEngine = "vm"
)

$ErrorActionPreference = "Stop"

$compiler = $env:BLOOD_EXE
if (-not $compiler) {
    $command = Get-Command blood -ErrorAction SilentlyContinue
    if ($command) {
        $compiler = $command.Source
    }
}
if (-not $compiler) {
    $candidates = @(
        (Join-Path $env:LOCALAPPDATA "Programs\Blood\bin\blood.exe"),
        (Join-Path $env:USERPROFILE ".blood\bin\blood.exe")
    )
    foreach ($candidate in $candidates) {
        if (Test-Path -LiteralPath $candidate) {
            $compiler = $candidate
            break
        }
    }
}
if (-not $compiler) {
    throw "Blood compiler not found. Install it from https://github.com/anomalyco/blood/releases or set BLOOD_EXE."
}

Push-Location $PSScriptRoot
try {
    if ($Action -in @("all", "check")) {
        & $compiler check
        if ($LASTEXITCODE -ne 0) { exit $LASTEXITCODE }
    }
    if ($Action -in @("all", "test")) {
        & $compiler test --engine $TestEngine
        if ($LASTEXITCODE -ne 0) { exit $LASTEXITCODE }
    }
    if ($Action -in @("all", "lint")) {
        & $compiler lint
        if ($LASTEXITCODE -ne 0) { exit $LASTEXITCODE }
    }
    if ($Action -eq "run") {
        & $compiler run
        if ($LASTEXITCODE -ne 0) { exit $LASTEXITCODE }
    }
} finally {
    Pop-Location
}
