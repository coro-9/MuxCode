#Requires -Version 5.1
# validate-packaged-app.ps1 - fail-closed content contract for the packaged
# Electron app and (optionally) the Squirrel nupkg. Called by package.ps1
# AFTER electron-forge package (app dir) and AFTER make (nupkg), BEFORE
# any package OK or checksum step. ASCII-only, PS 5.1 syntax only.
# NOTE: param() must precede every executable statement (Set-StrictMode and
# $ErrorActionPreference assignments included) or the shell misreads param
# as a command name. Keep this order.
param(
  [Parameter(Mandatory = $true)][string]$AppDir,
  [string]$NupkgPath = '',
  [switch]$RawMakerOutput
)
Set-StrictMode -Version Latest
$ErrorActionPreference = 'Stop'
function Fail([string]$Message) { Write-Error $Message; exit 1 }

if (-not (Test-Path "$AppDir" -PathType Container)) { Fail "packaged app dir missing: $AppDir" }
$exe = Join-Path "$AppDir" 'muxcode.exe'
if (-not (Test-Path "$exe" -PathType Leaf)) { Fail "packaged executable missing: $exe" }
$versionInfo = (Get-Item -LiteralPath $exe).VersionInfo
if ($versionInfo.ProductName -cne 'MuxCode' -or $versionInfo.FileDescription -cne 'MuxCode') { Fail 'Executable PE identity is not MuxCode' }
if (Test-Path -LiteralPath (Join-Path $AppDir 'muse-code.exe')) { Fail 'Legacy public executable remains in the new package' }
$resources = Join-Path "$AppDir" 'resources'
if (-not (Test-Path "$resources" -PathType Container)) { Fail "resources folder missing in packaged app" }
$asar = Join-Path "$resources" 'app.asar'
if (-not (Test-Path "$asar" -PathType Leaf)) { Fail "resources/app.asar missing in packaged app" }
# Tripwire against an effectively empty payload (renderer bundle alone is
# about 1 MB and only grows; a tiny asar means the app payload did not pack).
$asarBytes = (Get-Item "$asar").Length
if ($asarBytes -lt 100000) { Fail 'resources/app.asar suspiciously small, payload missing?' }
# REL-004: one policy checks all ASAR, unpacked, loose extra-resource and
# nupkg paths. It rejects links/aliases without following owner directories.
$policyArgs=@($AppDir)
if($NupkgPath){$policyArgs+=@($NupkgPath);if($RawMakerOutput){$policyArgs+=@('maker')}}
& node (Join-Path $PSScriptRoot 'validate-package-inputs.mjs') @policyArgs
if ($LASTEXITCODE -ne 0) { Fail 'Whole-package input policy failed; see PACKAGE_INPUT diagnostic' }
$sentinels = @('resources.pak', 'snapshot_blob.bin')
foreach ($sentinel in $sentinels) {
  $sentinelPath = Join-Path "$AppDir" "$sentinel"
  if (-not (Test-Path $sentinelPath -PathType Leaf)) { Fail "Electron runtime file missing: $sentinel" }
}
$localesDir = Join-Path "$AppDir" 'locales'
if (-not (Test-Path $localesDir -PathType Container)) { Fail "locales folder missing in packaged app" }

if ($NupkgPath -ne '') {
  if (-not (Test-Path "$NupkgPath" -PathType Leaf)) { Fail "nupkg missing: $NupkgPath" }
  Add-Type -AssemblyName System.IO.Compression.FileSystem
  $zip = [System.IO.Compression.ZipFile]::OpenRead($NupkgPath)
  try {
    $entryNames = @($zip.Entries | ForEach-Object { $_.FullName })
  } finally { $zip.Dispose() }
  $requiredEntries = @('lib/net45/muxcode.exe', 'lib/net45/resources/app.asar')
  foreach ($required in $requiredEntries) {
    if (-not ($entryNames -contains $required)) { Fail ('nupkg payload missing: ' + $required) }
  }
}
& node (Join-Path $PSScriptRoot 'validate-provider-engines.mjs') $AppDir $NupkgPath
if ($LASTEXITCODE -ne 0) { Fail 'Bundled provider runtime payload validation failed' }
Write-Host 'packaged-app content OK'
