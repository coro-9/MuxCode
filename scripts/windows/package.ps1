#Requires -Version 5.1
Set-StrictMode -Version Latest
$ErrorActionPreference = 'Stop'
# package.ps1 — Electron Forge package/make on Windows; checksums + manifest.
$root = Split-Path -Parent (Split-Path -Parent $PSScriptRoot)
$candidateVersion = (Get-Content -LiteralPath (Join-Path $root 'package.json') -Raw | ConvertFrom-Json).version
# This release record lives at release/muxcode-v<version>/release-manifest.json.
# Its limitations link is relative to that manifest directory and references
# repository documentation; the document is not copied into the distributable.
function Get-ReleaseKnownLimitationsReference {
  param([string]$RepositoryRoot, [string]$ManifestDirectory)
  if (-not [System.IO.Path]::IsPathRooted($RepositoryRoot) -or -not [System.IO.Path]::IsPathRooted($ManifestDirectory)) {
    throw 'Known limitations requires absolute repository and manifest directories'
  }
  $repo = [System.IO.Path]::GetFullPath($RepositoryRoot).TrimEnd([char[]]'\/')
  $directory = [System.IO.Path]::GetFullPath($ManifestDirectory).TrimEnd([char[]]'\/')
  if ($directory -cne $ManifestDirectory.TrimEnd([char[]]'\/') -or
      [System.IO.Path]::GetDirectoryName($directory) -cne (Join-Path $repo 'release') -or
      [System.IO.Path]::GetFileName($directory) -cnotmatch '^muxcode-v[0-9](?:[A-Za-z0-9.-]*[A-Za-z0-9])?$') {
    throw 'Known limitations requires the canonical repository release/muxcode-v<version> layout'
  }
  $reference = '../../docs/KNOWN_LIMITATIONS.md'
  $target = [System.IO.Path]::GetFullPath((Join-Path $directory $reference))
  if ($target -cne (Join-Path $repo 'docs\KNOWN_LIMITATIONS.md')) {
    throw 'Known limitations reference escaped the repository documentation relationship'
  }
  # Check every existing ancestor before the target; never follow a reparse
  # directory into owner data. The future manifest directory need not exist.
  $current = [System.IO.Path]::GetPathRoot($target)
  foreach ($part in $target.Substring($current.Length).Split([char[]]'\/')) {
    $current = Join-Path $current $part
    try { $item = Get-Item -LiteralPath $current -Force -ErrorAction Stop }
    catch { throw 'Known limitations document or ancestor is missing or inaccessible' }
    if (($item.Attributes -band [System.IO.FileAttributes]::ReparsePoint) -ne 0) {
      throw 'Known limitations linked document or ancestor is refused'
    }
  }
  if ($item.PSIsContainer) { throw 'Known limitations target must be a regular documentation file' }
  # Existing release ancestors must preserve that same physical relationship.
  # Stop at the first missing directory; never create or traverse a candidate.
  foreach ($candidate in @((Join-Path $repo 'release'), $directory)) {
    try { $item = Get-Item -LiteralPath $candidate -Force -ErrorAction Stop }
    catch {
      if ($_.CategoryInfo.Category -eq [System.Management.Automation.ErrorCategory]::ObjectNotFound) { break }
      throw 'Known limitations manifest ancestor is inaccessible'
    }
    if (-not $item.PSIsContainer -or ($item.Attributes -band [System.IO.FileAttributes]::ReparsePoint) -ne 0) {
      throw 'Known limitations manifest ancestor must be an unlinked directory'
    }
  }
  return $reference
}
function Assert-SquirrelReleaseBinding {
  param([string]$PackagePath, [string]$MetadataPath)
  foreach ($path in @($PackagePath, $MetadataPath)) {
    if (-not [System.IO.Path]::IsPathRooted($path) -or [System.IO.Path]::GetFullPath($path) -cne $path) {
      throw 'Squirrel release binding requires canonical absolute file paths'
    }
    $current = [System.IO.Path]::GetPathRoot($path)
    foreach ($part in $path.Substring($current.Length).Split([char[]]'\/')) {
      $current = Join-Path $current $part
      $item = Get-Item -LiteralPath $current -Force -ErrorAction Stop
      if (($item.Attributes -band [System.IO.FileAttributes]::ReparsePoint) -ne 0) {
        throw 'Squirrel release binding refuses linked files or ancestors'
      }
    }
    if ($item.PSIsContainer) { throw 'Squirrel release binding requires regular files' }
  }
  if ([System.IO.Path]::GetDirectoryName($PackagePath) -cne [System.IO.Path]::GetDirectoryName($MetadataPath) -or
      [System.IO.Path]::GetFileName($MetadataPath) -cne 'RELEASES') {
    throw 'Squirrel RELEASES must be the exact sibling metadata file'
  }
  if ((Get-Item -LiteralPath $MetadataPath).Length -gt 4096) { throw 'Squirrel RELEASES exceeds the single-package metadata limit' }
  $record = [System.IO.File]::ReadAllText($MetadataPath)
  if ($record -cnotmatch '\A([0-9A-Fa-f]{40}) ([A-Za-z0-9][A-Za-z0-9._-]*-full\.nupkg) (0|[1-9][0-9]*)(?:\r?\n)?\z') {
    throw 'Squirrel RELEASES must contain exactly one canonical full-package record'
  }
  $expectedHash = $Matches[1]
  $expectedName = $Matches[2]
  $expectedSize = 0L
  if (-not [long]::TryParse($Matches[3], [ref]$expectedSize) -or $expectedSize -le 0 -or
      $expectedName -cne [System.IO.Path]::GetFileName($PackagePath) -or
      $expectedSize -ne (Get-Item -LiteralPath $PackagePath).Length) {
    throw 'Squirrel RELEASES package filename or size does not match'
  }
  if ((Get-FileHash -LiteralPath $PackagePath -Algorithm SHA1 -ErrorAction Stop).Hash -ine $expectedHash) {
    throw 'Squirrel RELEASES package SHA1 does not match'
  }
}
if ($candidateVersion -match '^\d+\.\d+\.\d+$') {
  & node (Join-Path $PSScriptRoot 'verify-publisher-oauth.mjs') (Join-Path $root 'apps\desktop\package.json')
  if ($LASTEXITCODE -ne 0) { throw 'Publisher OAuth preflight failed before packaging.' }
  & node (Join-Path $PSScriptRoot 'protected-update-launcher.mjs') ('muse_code_desktop_windows-'+$candidateVersion+'-full.nupkg')
  if ($LASTEXITCODE -ne 0) { throw 'The prior signed package is needed for launcher continuity. See docs/RELEASE_PROCESS.md.' }
}
# Capture declared source bytes and selected manifests before the build. Never
# infer dirty working-tree identity or provider qualification from Git HEAD.
$provenanceJson = & node (Join-Path $PSScriptRoot 'release-provenance.mjs')
if ($LASTEXITCODE -ne 0) { throw 'Cannot establish build input provenance' }
$provenance = $provenanceJson | ConvertFrom-Json
$out = Join-Path $root ('release\muxcode-v' + $candidateVersion)
$knownLimitationsReference = Get-ReleaseKnownLimitationsReference -RepositoryRoot $root -ManifestDirectory $out
if (Test-Path -LiteralPath $out) { throw 'Review candidate already exists; refusing to overwrite evidence or release artifacts.' }
New-Item -ItemType Directory -Force -Path "$out" | Out-Null
function Invoke-Checked {
  # PS5.1: stderr emitted by native commands — or by script shims such as
  # npm.ps1's Invoke-Expression path — is surfaced as error records that
  # terminate under EAP='Stop' when the host captures streams (e.g. a
  # redirected log). Scope Continue to the invocation only (D2 pattern, same
  # as generate-sbom.ps1); $LASTEXITCODE and thrown errors stay
  # authoritative, and no preference is globally weakened.
  param([scriptblock]$Call)
  $saved = $ErrorActionPreference
  $ErrorActionPreference = 'Continue'
  try { & $Call } finally { $ErrorActionPreference = $saved }
  if ($LASTEXITCODE -ne 0) { exit $LASTEXITCODE }
}
Push-Location "$root"
try {
  Invoke-Checked { npm run build --workspaces --if-present }
} finally { Pop-Location }
$desktopDir = Join-Path "$root" 'apps\desktop'
$packageRun = Join-Path $desktopDir ('out\muxcode-' + [Guid]::NewGuid().ToString('N'))
Push-Location "$root"
try {
  Invoke-Checked { node scripts/windows/forge-local.mjs package $packageRun }
} finally { Pop-Location }
# Fail-closed content gate BEFORE make: the packaged app must already contain
# the executable, resources, payload, and runtime files (proves the ignore
# rules and bundling produced a shippable app, not an empty shell).
$packagedDir = Get-Item -LiteralPath (Join-Path $packageRun 'MuxCode-win32-x64') -ErrorAction Stop
Invoke-Checked { & (Join-Path "$PSScriptRoot" 'validate-packaged-app.ps1') -AppDir $packagedDir.FullName }
Push-Location "$root"
try {
  Invoke-Checked { node scripts/windows/forge-local.mjs make $packageRun }
} finally { Pop-Location }
# Fail-closed nupkg gate: the Squirrel package must carry the payload.
$packages = @(Get-ChildItem -LiteralPath (Join-Path $packageRun 'make') -Recurse -File -Filter 'muse_code_desktop_windows-*-full.nupkg' -ErrorAction Stop)
if ($packages.Count -ne 1) { throw 'Expected one current-run Squirrel full package' }
$nupkg = $packages[0]
Invoke-Checked { & (Join-Path "$PSScriptRoot" 'validate-packaged-app.ps1') -AppDir $packagedDir.FullName -NupkgPath $nupkg.FullName -RawMakerOutput }
$releasesPath = Join-Path $nupkg.DirectoryName 'RELEASES'
Assert-SquirrelReleaseBinding -PackagePath $nupkg.FullName -MetadataPath $releasesPath
# Preserve the raw current-run maker artifacts. Derive into fresh sibling trees.
$makeDir = Join-Path $packageRun 'make'
$setupFiles = @(Get-ChildItem -LiteralPath $makeDir -Recurse -File -Filter 'MuxCode-Desktop-Windows-Setup-x64.exe' -ErrorAction Stop)
if ($setupFiles.Count -ne 1) { throw 'Expected one current-run MuxCode Setup' }
$setupExe = $setupFiles[0]
$portableFiles = @(Get-ChildItem -LiteralPath $makeDir -Recurse -File -Filter 'MuxCode*.zip' -ErrorAction Stop)
if ($portableFiles.Count -ne 1) { throw 'Expected one current-run MuxCode portable ZIP' }
$portableZip = $portableFiles[0]
function Get-CanonicalArtifactPin {
  param([string]$Path)
  if (-not [IO.Path]::IsPathRooted($Path) -or [IO.Path]::GetFullPath($Path) -cne $Path) { throw 'Raw artifact requires canonical absolute path' }
  $current = [IO.Path]::GetPathRoot($Path)
  foreach ($part in $Path.Substring($current.Length).Split([char[]]'\/')) {
    $current = Join-Path $current $part
    $item = Get-Item -LiteralPath $current -Force -ErrorAction Stop
    if (($item.Attributes -band [IO.FileAttributes]::ReparsePoint) -ne 0) { throw 'Raw artifact path cannot contain reparse points' }
  }
  if ($item.PSIsContainer -or $item.Length -le 0) { throw 'Raw artifact must be a nonempty file' }
  return @{ path = $Path; size = [long]$item.Length; sha256 = (Get-FileHash -LiteralPath $Path -Algorithm SHA256 -ErrorAction Stop).Hash.ToLowerInvariant() }
}
$canonicalDir = Join-Path $packageRun 'canonical'
$canonicalEvidence = Join-Path $packageRun 'evidence'
$canonicalRequestPath = Join-Path $packageRun 'canonical-artifact-request.json'
$canonicalRequest = @{
  appDir = $packagedDir.FullName
  raw = @{
    setup = Get-CanonicalArtifactPin -Path $setupExe.FullName
    nupkg = Get-CanonicalArtifactPin -Path $nupkg.FullName
    releases = Get-CanonicalArtifactPin -Path $releasesPath
    portable = Get-CanonicalArtifactPin -Path $portableZip.FullName
  }
  outputDir = $canonicalDir
  evidenceDir = $canonicalEvidence
  sourceIdentity = $provenance.identity
}
$requestBytes = [Text.UTF8Encoding]::new($false).GetBytes(($canonicalRequest | ConvertTo-Json -Depth 20))
if ($requestBytes.Length -gt 4194304) { throw 'Canonical artifact request exceeds bound' }
$requestStream = [IO.File]::Open($canonicalRequestPath, [IO.FileMode]::CreateNew, [IO.FileAccess]::Write, [IO.FileShare]::None)
try { $requestStream.Write($requestBytes, 0, $requestBytes.Length); $requestStream.Flush() } finally { $requestStream.Dispose() }
$canonicalResultJson = Invoke-Checked { node (Join-Path $PSScriptRoot 'canonical-artifact-stage.mjs') $canonicalRequestPath }
$canonicalResult = $canonicalResultJson | ConvertFrom-Json
if ($canonicalResult.status -cne 'FOUR_CANONICAL_ARTIFACTS_AND_PAYLOAD_GATES_PASS' -or
    $canonicalResult.verifiedReceipt.file -cne (Join-Path $canonicalEvidence 'ARTIFACT_STAGE_RECEIPT.json') -or
    (Get-FileHash -LiteralPath $canonicalResult.verifiedReceipt.file -Algorithm SHA256 -ErrorAction Stop).Hash.ToLowerInvariant() -cne $canonicalResult.verifiedReceipt.sha256) {
  throw 'Canonical artifact stage did not return the exact verified receipt'
}
$deliveryNames = [ordered]@{ setup = 'MuxCode-Desktop-Windows-Setup-x64.exe'; nupkg = $nupkg.Name; releases = 'RELEASES'; portable = 'MuxCode-Desktop-Windows-Portable-x64.zip' }
foreach ($key in $deliveryNames.Keys) {
  $name = $deliveryNames[$key]
  $sourceFile = Join-Path $canonicalDir $name
  $destinationFile = Join-Path $out $name
  $expected = $canonicalResult.final.$key
  if ($expected.file -cne $sourceFile -or (Get-Item -LiteralPath $sourceFile).Length -ne $expected.size -or
      (Get-FileHash -LiteralPath $sourceFile -Algorithm SHA256 -ErrorAction Stop).Hash.ToLowerInvariant() -cne $expected.sha256 -or
      (Test-Path -LiteralPath $destinationFile)) { throw 'Derived artifact copy source or destination differs' }
  Copy-Item -LiteralPath $sourceFile -Destination $destinationFile -ErrorAction Stop
  if ((Get-Item -LiteralPath $destinationFile).Length -ne $expected.size -or
      (Get-FileHash -LiteralPath $destinationFile -Algorithm SHA256 -ErrorAction Stop).Hash.ToLowerInvariant() -cne $expected.sha256) { throw 'Derived artifact delivery readback mismatch' }
}
Assert-SquirrelReleaseBinding -PackagePath (Join-Path $out $nupkg.Name) -MetadataPath (Join-Path $out 'RELEASES')

# --- R1/F1+F5: provenance + truthful manifest ---------------------------------
# Finalized BEFORE checksum enumeration (F1B): nothing SHA256SUMS.txt covers
# may be mutated after hashing, so the manifest is written here, not after.
$afterJson = & node (Join-Path $PSScriptRoot 'release-provenance.mjs')
if ($LASTEXITCODE -ne 0) { throw 'Cannot recheck build input provenance' }
$after = $afterJson | ConvertFrom-Json
if ($after.identity.gitHead -ne $provenance.identity.gitHead -or $after.identity.sourceInputSha256 -ne $provenance.identity.sourceInputSha256) {
  throw 'Build inputs changed during packaging; refusing ambiguous provenance'
}
$commit = $provenance.identity.gitHead
$buildTimestampUtc = (Get-Date).ToUniversalTime().ToString('o')
$manifest = @{
  product             = [string]'MuxCode - Unofficial Windows Desktop Client'
  productVersion      = [string]$candidateVersion
  commit              = $commit
  sourceIdentity      = $provenance.identity
  selectedComponents  = $provenance.components
  arch                = [string]'x64'
  electronVersion     = [string]$provenance.components.packages.electron.installedVersion
  nodeDevVersion      = [string](& node -v | ForEach-Object { $_ -replace '^v','' })
  sdkVersion          = [string]$provenance.components.packages.'@muse-code/sdk'.installedVersion
  museRuntimeTested   = [string]'NOT_RUN - user-managed native host; selected SDK is recorded separately'
  installerType       = [string]'Squirrel (Windows)'
  signingStatus       = [string]'unsigned beta - SmartScreen warning expected; never described as signed'
  checksumsFile       = [string]'SHA256SUMS.txt'
  sbomFile            = [string]'SBOM.cdx.json'
  testSummary         = [string]'NOT_QUALIFIED_BY_PACKAGING - separate current product and installed acceptance required'
  historicalQualification = @{
    reference = 'DUAL_ACP_KIMI_GROK_REMEDIATION_ASTRA_01/05_FULL_SUITE.md'
    mspFingerprint = 'sha256:ab69549a7ebb423fce94068762da0b5ff3cdec1f8fc263dcc17248eda117f852'
    appliesToCurrentBytes = $false
  }
  releaseReadyClaim   = $false
  acpRuntimeDelivery  = [string]'Managed private download; binaries excluded (BLOCKED_TERMS_OR_DISTRIBUTION for bundling)'
  knownLimitations    = [string]$knownLimitationsReference
  knownLimitationsScope = [string]'manifest-directory-relative; repository-documentation-not-bundled'
}
# Keep real execution time in the external current-run receipt/transcript.
# Distributed source/component identity is serialized deterministically.
$manifestInput = Join-Path $packageRun 'release-manifest-input.json'
$manifestReceipt = Join-Path $packageRun 'release-manifest-generation.json'
$manifest | ConvertTo-Json -Depth 20 | Set-Content -LiteralPath $manifestInput -Encoding UTF8
Invoke-Checked { node (Join-Path $PSScriptRoot 'write-release-manifest.mjs') $manifestInput (Join-Path "$out" 'release-manifest.json') $manifestReceipt }
Write-Host "provenance: $commit @ $buildTimestampUtc"
# R2/F2: full SBOM from the closed lockfile, before checksums so the
# release record always matches what was built.
Invoke-Checked { & (Join-Path "$PSScriptRoot" 'generate-sbom.ps1') -OutputDirectory $out }
# Two-phase checksums so SHA256SUMS.txt can never hash itself: enumerate first
# (excluding it), validate required artifacts, hash with terminating errors,
# and only then write the file. Any failure exits non-zero before 'package OK'.
$checksumTargets = Get-ChildItem -Path "$out" -File -ErrorAction Stop |
  Where-Object { $_.Name -ne 'SHA256SUMS.txt' } |
  Sort-Object Name
if (-not $checksumTargets) { Write-Error 'no release artifacts found to checksum'; exit 1 }
foreach ($required in @('MuxCode-Desktop-Windows-Setup-x64.exe', 'MuxCode-Desktop-Windows-Portable-x64.zip', $nupkg.Name, 'RELEASES')) {
  if (-not ($checksumTargets | Where-Object { $_.Name -eq $required })) {
    Write-Error "required release artifact missing: $required"; exit 1
  }
}
$checksumTargets | Get-FileHash -Algorithm SHA256 -ErrorAction Stop |
  ForEach-Object { "$($_.Hash.ToLower())  $($_.Path | Split-Path -Leaf)" } |
  Set-Content (Join-Path "$out" 'SHA256SUMS.txt')
# F1B: post-generation integrity assertion. Recompute every final artifact
# hash (including release-manifest.json) and prove it equals its SHA256SUMS
# row. Any stale hash fails packaging; nothing hashed is mutated after this
# point, and 'package OK' prints only below this gate.
$staleRows = @()
foreach ($line in (Get-Content (Join-Path "$out" 'SHA256SUMS.txt') -ErrorAction Stop)) {
  if ($line -match '^([0-9a-f]{64})\s+(.+?)\s*$') {
    $rowFile = Join-Path "$out" $Matches[2]
    if (-not (Test-Path -LiteralPath $rowFile)) { $staleRows += ("missing file: " + $Matches[2]); continue }
    $actual = (Get-FileHash -LiteralPath $rowFile -Algorithm SHA256 -ErrorAction Stop).Hash.ToLower()
    if ($actual -ne $Matches[1]) { $staleRows += ("stale hash: " + $Matches[2]) }
  } else {
    $staleRows += ("malformed row: " + $line)
  }
}
if (-not (Select-String -LiteralPath (Join-Path "$out" 'SHA256SUMS.txt') -Pattern 'release-manifest\.json$' -Quiet)) {
  $staleRows += 'missing row: release-manifest.json'
}
if ($staleRows.Count -gt 0) { Write-Error ("F1B: checksum integrity failed: " + ($staleRows -join '; ')); exit 1 }
Write-Host 'checksums verified'
Write-Host 'package OK'
