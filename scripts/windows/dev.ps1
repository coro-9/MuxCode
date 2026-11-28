#Requires -Version 5.1
Set-StrictMode -Version Latest
$ErrorActionPreference = 'Stop'
# dev.ps1 — typecheck + fast tests + launch dev shell (noninteractive-safe).
$root = Split-Path -Parent (Split-Path -Parent $PSScriptRoot)
Push-Location "$root"
try {
  & npm run typecheck --workspaces --if-present
  if ($LASTEXITCODE -ne 0) { exit $LASTEXITCODE }
  & npm run test --workspaces --if-present
  if ($LASTEXITCODE -ne 0) { exit $LASTEXITCODE }
} finally { Pop-Location }
Write-Host 'dev checks OK'
