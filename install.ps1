# CRUX installer for Windows PowerShell.
# Local clone:  powershell -NoProfile -ExecutionPolicy Bypass -File .\install.ps1
# Remote:       irm https://raw.githubusercontent.com/AlvaroMartinCrespo/crux/main/install.ps1 | iex
$ErrorActionPreference = "Stop"
$RawBase = "https://raw.githubusercontent.com/AlvaroMartinCrespo/crux/main"

if (-not (Get-Command node -ErrorAction SilentlyContinue)) {
  throw "Node.js was not found. Install Node.js 22.22.2+, 24.15.0+ or 26+ (for example with winget install OpenJS.NodeJS.LTS) and run this installer again."
}

$LocalInstaller = $null
if ($PSScriptRoot) {
  $Candidate = Join-Path $PSScriptRoot "scripts\install.mjs"
  if (Test-Path $Candidate) {
    $LocalInstaller = $Candidate
  }
}

if ($LocalInstaller) {
  & node $LocalInstaller @args
  if ($LASTEXITCODE -ne 0) {
    throw "CRUX installer exited with code $LASTEXITCODE."
  }
  return
}

$TempDir = Join-Path ([System.IO.Path]::GetTempPath()) ("crux-install-" + [Guid]::NewGuid().ToString("N"))
New-Item -ItemType Directory -Path $TempDir | Out-Null
try {
  $Installer = Join-Path $TempDir "install.mjs"
  Invoke-WebRequest -UseBasicParsing -Uri "$RawBase/scripts/install.mjs" -OutFile $Installer
  & node $Installer @args
  if ($LASTEXITCODE -ne 0) {
    throw "CRUX installer exited with code $LASTEXITCODE."
  }
} finally {
  Remove-Item -Recurse -Force $TempDir -ErrorAction SilentlyContinue
}
