#Requires -Version 5.1
Set-StrictMode -Version Latest
$ErrorActionPreference = 'Stop'
# test.ps1 — full test ladder on Windows (unit, contract, renderer, E2E-fake).
$root = Split-Path -Parent (Split-Path -Parent $PSScriptRoot)
$logDir = Join-Path "$root" 'evidence\unit'
New-Item -ItemType Directory -Force -Path "$logDir" | Out-Null
Push-Location "$root"
try {
  & npm run test --workspaces --if-present 2>&1 | Tee-Object (Join-Path "$logDir" 'windows-test.log')
  if ($LASTEXITCODE -ne 0) { exit $LASTEXITCODE }
} finally { Pop-Location }
Write-Host 'test OK'
