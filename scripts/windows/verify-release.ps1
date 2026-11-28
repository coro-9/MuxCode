#Requires -Version 5.1
Set-StrictMode -Version Latest
$ErrorActionPreference = 'Stop'
# verify-release.ps1 — FINAL VERIFICATION GATE. Nonzero exit on any required
# failure. Writes evidence/release/final-verification.{txt,json}.
$root = Split-Path -Parent (Split-Path -Parent $PSScriptRoot)
$ev = Join-Path "$root" 'evidence\release'
New-Item -ItemType Directory -Force -Path "$ev" | Out-Null
$results = @()
function Step([string]$Name, [scriptblock]$Body, [bool]$Required = $true) {
  # Script scope: bare accumulation would strand each result in a
  # function-local copy, leaving the final gate with nothing to fail on.
  try { & $Body; $script:results += [pscustomobject]@{ name = $Name; status = 'PASS'; required = $Required } }
  catch {
    $script:results += [pscustomobject]@{ name = $Name; status = "FAIL: $($_.Exception.Message)"; required = $Required }
    if ($Required) { throw }
  }
}
Push-Location "$root"
try {
  Step 'install' { & npm ci --no-audit --no-fund; if ($LASTEXITCODE -ne 0) { throw "exit $LASTEXITCODE" } }
  # Deterministic contract publication: internal-package declarations are
  # rebuilt in dependency order BEFORE any typecheck consumes them, so the
  # desktop typecheck can never observe stale dist output (contract-sync
  # campaign: 45 cascading diagnostics from exactly this ordering defect).
  Step 'build:packages' { & node (Join-Path $root 'scripts/build-packages.mjs'); if ($LASTEXITCODE -ne 0) { throw "exit $LASTEXITCODE" } }
  Step 'typecheck' { & npm run typecheck --workspaces --if-present; if ($LASTEXITCODE -ne 0) { throw "exit $LASTEXITCODE" } }
  Step 'unit+contract' { & npm run test --workspaces --if-present; if ($LASTEXITCODE -ne 0) { throw "exit $LASTEXITCODE" } }
  Step 'build' { & npm run build --workspaces --if-present; if ($LASTEXITCODE -ne 0) { throw "exit $LASTEXITCODE" } }
  Step 'verify:contracts' { & node (Join-Path $root 'scripts/check-public-contracts.mjs'); if ($LASTEXITCODE -ne 0) { throw "exit $LASTEXITCODE" } }
  Step 'secret-scan' {
    # PS 5.1 has no Select-String -Recurse (PS 7+ only): enumerate first, then scan.
    # First-party sources only: vendor dirs (node_modules), generated output
    # (dist, apps\desktop\out), and binary artifacts are outside this bounded
    # heuristic scan. This is NOT a selected-byte/history/private-state scan
    # and cannot establish that publication inputs are free of credentials.
    $binaryExtensions = @('*.exe','*.zip','*.asar','*.nupkg','*.pak','*.dll','*.node','*.bin','*.dat','*.ico','*.png','*.jpg','*.jpeg','*.gif','*.ttf','*.otf','*.woff','*.woff2','*.eot','*.pdf')
    $scanRoots = @('apps', 'packages', 'scripts', 'docs', 'evidence', 'release') | ForEach-Object { Join-Path "$root" $_ }
    $files = Get-ChildItem -Path $scanRoots -Recurse -File -Force -Exclude $binaryExtensions -ErrorAction SilentlyContinue |
      Where-Object { $_.FullName -notmatch '\\(node_modules|dist|\.git)(\\|$)' -and $_.FullName -notmatch 'apps\\desktop\\out(\\|$)' }
    $hits = $files | Select-String -Pattern 'sk-[A-Za-z0-9-_]{16,}|BEGIN (RSA )?PRIVATE KEY|ghp_[A-Za-z0-9]{20,}' -ErrorAction SilentlyContinue
    if ($hits) { throw "secret-like patterns: $(@($hits).Count)" }
  }
  Step 'desktop-tests' { & (Join-Path "$PSScriptRoot" 'desktop-tests.ps1'); if ($LASTEXITCODE -ne 0) { throw "exit $LASTEXITCODE" } }
} finally { Pop-Location }
# Windows-only rows that cannot run elsewhere are recorded, never faked:
$results += [pscustomobject]@{ name = 'installer-matrix'; status = 'NOT EXECUTED (needs clean Windows)'; required = $false }
$results += [pscustomobject]@{ name = 'electron-e2e'; status = 'NOT EXECUTED (needs Windows)'; required = $false }
$summary = ($results | ForEach-Object { "$($_.name): $($_.status)" }) -join "`n"
$summary | Set-Content (Join-Path "$ev" 'final-verification.txt')
@{ date = (Get-Date).ToUniversalTime().ToString('o'); results = $results } |
  ConvertTo-Json -Depth 4 | Set-Content (Join-Path "$ev" 'final-verification.json')
$failed = @($results | Where-Object { $_.required -and $_.status -ne 'PASS' })
if ($failed.Count -gt 0) { Write-Error 'verify-release FAILED'; exit 1 }
Write-Host 'verify-release OK (Windows-only rows marked NOT EXECUTED)'
