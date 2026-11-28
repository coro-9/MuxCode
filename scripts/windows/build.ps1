#Requires -Version 5.1
Set-StrictMode -Version Latest
$ErrorActionPreference = 'Stop'
# build.ps1 — production build (typecheck + workspace builds).
$root = Split-Path -Parent (Split-Path -Parent $PSScriptRoot)
Push-Location "$root"
try {
  & npm run build --workspaces --if-present
  if ($LASTEXITCODE -ne 0) { exit $LASTEXITCODE }
} finally { Pop-Location }
Write-Host 'build OK'
