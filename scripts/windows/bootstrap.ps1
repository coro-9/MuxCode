#Requires -Version 5.1
Set-StrictMode -Version Latest
$ErrorActionPreference = 'Stop'
# bootstrap.ps1 — idempotent dev toolchain check (no global machine changes).
$root = Split-Path -Parent (Split-Path -Parent $PSScriptRoot)
Write-Host "Workspace: $root"
$node = Get-Command node -ErrorAction SilentlyContinue
if (-not $node) { Write-Error 'Node.js 20+ is required on the DEV machine only (never an end-user prerequisite).'; exit 1 }
$ver = (& node --version).TrimStart('v')
if ([Version]$ver -lt [Version]'20.0.0') { Write-Error "Node 20+ required, found $ver"; exit 1 }
Push-Location "$root"
try {
  & npm install --no-audit --no-fund
  if ($LASTEXITCODE -ne 0) { exit $LASTEXITCODE }
} finally { Pop-Location }
Write-Host 'bootstrap OK'
