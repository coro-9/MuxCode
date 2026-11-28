#Requires -Version 5.1
# generate-sbom.ps1 - CycloneDX SBOM of the full workspace dependency closure.
param([string]$OutputDirectory = '')
Set-StrictMode -Version Latest
$ErrorActionPreference = 'Stop'
$root = Split-Path -Parent (Split-Path -Parent $PSScriptRoot)
if (-not $OutputDirectory) { $OutputDirectory = Join-Path "$root" 'release\muxcode-v0.1.0-beta.13.18-review' }
$resolvedOutput = [IO.Path]::GetFullPath($OutputDirectory)
$releaseRoot = [IO.Path]::GetFullPath((Join-Path $root 'release')).TrimEnd('\') + '\'
if (-not $resolvedOutput.StartsWith($releaseRoot, [StringComparison]::OrdinalIgnoreCase)) { throw 'SBOM output must stay inside release' }
New-Item -ItemType Directory -Force -Path $resolvedOutput | Out-Null
$sbom = Join-Path $resolvedOutput 'SBOM.cdx.json'
Push-Location "$root"
try {
  # No '--omit dev': Electron is the build/runtime shell and is carried as a
  # devDependency, so omitting dev would drop a material product component
  # (F2). '--output-reproducible' keeps the file deterministic.
  $generator = Join-Path $PSScriptRoot 'generate-sbom.mjs'
  & node $generator (Join-Path $root 'package-lock.json') $sbom --output-reproducible
  if ($LASTEXITCODE -ne 0) { exit $LASTEXITCODE }
} finally { Pop-Location }
# F2: post-generation validation runs in Node (validate-sbom.mjs), not in
# PS 5.1 ConvertFrom-Json, which cannot parse lockfile-v3's empty-string
# root key in package-lock.json. EAP is scoped to Continue for the native
# call only (D2 pattern); $LASTEXITCODE stays authoritative and no
# preference is globally weakened. No ConvertFrom-Json touches
# package-lock.json anywhere after this repair.
$validator = Join-Path "$PSScriptRoot" 'validate-sbom.mjs'
$lockFile = Join-Path "$root" 'package-lock.json'
$savedEAP = $ErrorActionPreference
$ErrorActionPreference = 'Continue'
try {
  # ER-01: pass the repo root so the validator asserts the release product
  # identity (metadata.component + apps/desktop + lockfile versions all equal
  # the canonical manifest version), not only electron/react/react-dom.
  & node $validator $lockFile $sbom $root
} finally {
  $ErrorActionPreference = $savedEAP
}
if ($LASTEXITCODE -ne 0) { exit $LASTEXITCODE }
Write-Host 'sbom OK'
