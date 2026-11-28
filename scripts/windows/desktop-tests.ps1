#Requires -Version 5.1
# desktop-tests.ps1 - run the main+renderer chromium-free suites on Node,
# mirroring how the independent reviewer reproduced them (161/163 PASS, then
# 163/163 after R4). ASCII-only, PS 5.1.
param([string]$TestToolsManifest)
Set-StrictMode -Version Latest
$ErrorActionPreference = 'Stop'
if ([string]::IsNullOrWhiteSpace($TestToolsManifest)) { throw 'Explicit reviewed -TestToolsManifest required; no ambient tool discovery' }
# BEGIN DESKTOP TEST EXECUTION EVIDENCE
function Get-DesktopTestEvidence {
  param([string[]]$Lines, [int]$BundleCount, [int]$ExitCode)
  if ($ExitCode -ne 0) { throw "Node desktop tests failed (exit $ExitCode)" }
  if ($BundleCount -lt 1) { throw 'No desktop bundles were requested' }
  $text = $Lines -join [Environment]::NewLine
  if ($text -match 'recursive\s+node:test\s+run\(\)\s+is\s+being\s+called|Skipping running files') { throw 'Recursive node:test execution refused; no full-suite acceptance' }
  $counts = @{}
  foreach ($key in @('tests','pass','fail','cancelled','skipped','todo')) {
    $summaryMatches = @([regex]::Matches($text, ('(?m)^# ' + $key + ' ([0-9]+)\r?$')))
    if ($summaryMatches.Count -ne 1) { throw "Missing or ambiguous Node test summary: $key" }
    $counts[$key] = [long]::Parse($summaryMatches[0].Groups[1].Value)
  }
  if ($counts.tests -lt $BundleCount -or $counts.pass -lt 1 -or $counts.fail -ne 0 -or $counts.cancelled -ne 0) { throw 'No complete successful desktop test execution' }
  if ($counts.tests -ne ($counts.pass + $counts.fail + $counts.cancelled + $counts.skipped + $counts.todo)) { throw 'Inconsistent Node test counts' }
  return [ordered]@{ schema=1; bundles=$BundleCount; tests=$counts.tests; passed=$counts.pass; failed=$counts.fail; cancelled=$counts.cancelled; skipped=$counts.skipped; todo=$counts.todo; concurrency=1; environment='PRIVATE_TEST_PROFILE'; compileDefines='UNCHANGED_UNBUNDLED_DEFAULTS_NO_ENTITLEMENT_OVERRIDE' }
}
# END DESKTOP TEST EXECUTION EVIDENCE
# BEGIN FRESH PHYSICAL TEST RUN
function Assert-PhysicalTestPath {
  param([string]$Path, [bool]$IsFile)
  $full = [IO.Path]::GetFullPath($Path)
  if (-not [IO.Path]::IsPathRooted($Path) -or $full -cne $Path) { throw 'Canonical absolute test path required' }
  $cursor = $full
  while ($cursor) {
    $attributes = [IO.File]::GetAttributes($cursor)
    if (($attributes -band [IO.FileAttributes]::ReparsePoint) -ne 0) { throw 'Linked test path refused' }
    $directory = ($attributes -band [IO.FileAttributes]::Directory) -ne 0
    if (($cursor -ceq $full) -and $IsFile) { if ($directory) { throw 'Test preload must be a file' } }
    elseif (-not $directory) { throw 'Test ancestor must be a directory' }
    $cursor = [IO.Path]::GetDirectoryName($cursor)
  }
}
function New-DesktopTestRun {
  param([string]$RepositoryRoot)
  Assert-PhysicalTestPath -Path $RepositoryRoot -IsFile $false
  $evidence = Join-Path $RepositoryRoot 'evidence'
  $runs = Join-Path $evidence 'desktop-tests'
  foreach ($directory in @($evidence,$runs)) {
    if (-not (Test-Path -LiteralPath $directory)) { New-Item -ItemType Directory -Path $directory -ErrorAction Stop | Out-Null }
    Assert-PhysicalTestPath -Path $directory -IsFile $false
  }
  $target = Join-Path $runs ([Guid]::NewGuid().ToString('N'))
  $verified = [IO.Path]::GetFullPath($target)
  if (-not $verified.StartsWith(([IO.Path]::GetFullPath($runs) + [IO.Path]::DirectorySeparatorChar),[StringComparison]::OrdinalIgnoreCase)) { throw 'Unsafe test output path' }
  New-Item -ItemType Directory -Path $target -ErrorAction Stop | Out-Null
  Assert-PhysicalTestPath -Path $target -IsFile $false
  return $target
}
# END FRESH PHYSICAL TEST RUN
$root = Split-Path -Parent (Split-Path -Parent $PSScriptRoot)
$desktop = Join-Path "$root" 'apps\desktop'
$networkGuard = Join-Path $PSScriptRoot 'desktop-test-network-guard.cjs'
Assert-PhysicalTestPath -Path $networkGuard -IsFile $true
$networkGuardHash = (Get-FileHash -LiteralPath $networkGuard -Algorithm SHA256).Hash.ToLowerInvariant()
if (-not [IO.Path]::IsPathRooted($TestToolsManifest) -or $TestToolsManifest -match '^(\\\\|//)|^[a-zA-Z]:[\\/]+Users([\\/]|$)') { throw 'Explicit non-owner task manifest path required' }
$TestToolsManifest = [IO.Path]::GetFullPath($TestToolsManifest)
Assert-PhysicalTestPath -Path $TestToolsManifest -IsFile $true
if ((Get-Item -LiteralPath $TestToolsManifest).Length -gt 65536) { throw 'Bounded selected tool manifest required' }
$toolManifest = ConvertFrom-Json -InputObject (Get-Content -Raw -LiteralPath $TestToolsManifest)
$selectedNodes = @($toolManifest.tools | Where-Object { $_.kind -ceq 'node' })
if ($selectedNodes.Count -ne 1) { throw 'Exactly one selected Node identity required' }
$selectedNode = $selectedNodes[0]
if (-not [IO.Path]::IsPathRooted([string]$selectedNode.path) -or [string]$selectedNode.path -match '^(\\|//)|^[a-zA-Z]:[\\/]+Users([\\/]|$)') { throw 'Selected Node must be an explicit public program path' }
$nodeExe = [IO.Path]::GetFullPath([string]$selectedNode.path)
if ($nodeExe -cne [string]$selectedNode.path -or [string]$selectedNode.sha256 -cnotmatch '^[a-f0-9]{64}$') { throw 'Canonical selected Node identity required' }
Assert-PhysicalTestPath -Path $nodeExe -IsFile $true
if ((Get-FileHash -LiteralPath $nodeExe -Algorithm SHA256).Hash.ToLowerInvariant() -cne [string]$selectedNode.sha256) { throw 'Selected Node hash mismatch' }
& $nodeExe --require $networkGuard --eval "const s=require('node:fs').lstatSync(process.execPath);if(!s.isFile()||s.isSymbolicLink()||s.nlink!==1)process.exit(91);"
if ($LASTEXITCODE -ne 0) { throw 'Selected Node must be a regular single-link program' }

$tmp = New-DesktopTestRun -RepositoryRoot $root
$src = Join-Path "$desktop" 'src'
# R4c: resolve the installed esbuild the way Node does. npm hoists it to the
# repository root on the canonical workspace layout (apps/desktop/node_modules
# is then empty); a workspace-local copy wins when present. No global install,
# no silent download; failure names every checked location.
$esbuildCandidates = @(
  (Join-Path "$desktop" 'node_modules\esbuild\bin\esbuild'),
  (Join-Path "$root" 'node_modules\esbuild\bin\esbuild')
)
$esbuild = $esbuildCandidates | Where-Object { (Test-Path "$_.cmd") -or (Test-Path "$_") } | Select-Object -First 1
if (-not $esbuild) {
  Write-Error ("esbuild not found. Checked: " + ($esbuildCandidates -join '; ') +
    ". Run the workspace install first (npm install at the repository root); " +
    "do not install esbuild globally.")
  exit 1
}
# CJS bundles use their actual compiled filename for createRequire(import.meta.url).
$importMetaBanner = "--banner:js='use strict'; const __desktopTestImportMetaUrl = require('node:url').pathToFileURL(__filename).href;"
$testFiles = Get-ChildItem -Path $src -Recurse -File -Include '*.test.ts','*.test.tsx'
if (-not $testFiles) { Write-Error 'no desktop test files found'; exit 1 }
# BEGIN EXACT DESKTOP BUNDLE PLAN
$expectedBundles = @()
$expectedSet = [Collections.Generic.HashSet[string]]::new([StringComparer]::OrdinalIgnoreCase)
foreach ($candidate in $testFiles) {
  $relative = $candidate.FullName.Substring($src.Length + 1) -replace '[\\/]', '-'
  $destination = Join-Path $tmp ($relative + '.test.cjs')
  if (-not $expectedSet.Add($destination)) { throw 'Colliding desktop bundle filenames' }
  $expectedBundles += $destination
}
# END EXACT DESKTOP BUNDLE PLAN
foreach ($f in $testFiles) {
  $rel = $f.FullName.Substring($src.Length + 1) -replace '[\\/]', '-'
  $out = Join-Path "$tmp" ($rel + '.test.cjs')
  # D2: esbuild writes its normal status banner to stderr, which PS 5.1 turns
  # into terminating NativeCommandError under EAP Stop even on exit 0. Merge
  # stderr into the discarded output stream and scope EAP to Continue for the
  # native call only. $LASTEXITCODE below stays the authoritative failure
  # signal; real failures still exit non-zero with the file name attached.
  $savedEAP = $ErrorActionPreference
  $ErrorActionPreference = 'Continue'
  try {
    & $nodeExe --require $networkGuard $esbuild $f.FullName --bundle --platform=node --format=cjs --define:import.meta.url=__desktopTestImportMetaUrl $importMetaBanner `
      --external:electron --external:esbuild --loader:.ts=ts --loader:.tsx=tsx --loader:.md=text --outfile=$out 2>&1 | Out-Null
  } finally {
    $ErrorActionPreference = $savedEAP
  }
  if ($LASTEXITCODE -ne 0) { Write-Error "esbuild failed for $($f.Name)"; exit $LASTEXITCODE }
}
$bundles = @(Get-ChildItem -LiteralPath "$tmp" -File -Filter '*.test.cjs' | ForEach-Object { $_.FullName })
if ($bundles.Count -ne @($testFiles).Count) { throw 'Desktop bundle count differs from source test-file count' }
if (@(Compare-Object -ReferenceObject @($expectedBundles | Sort-Object) -DifferenceObject @($bundles | Sort-Object) -CaseSensitive).Count -ne 0) { throw 'Actual desktop bundles differ from exact source plan' }
# The exact selected Node identity was verified before compilation.
$privateRoot = Join-Path $tmp 'private-profile'
$privateEnvironment = @{ HOME=(Join-Path $privateRoot 'home'); USERPROFILE=(Join-Path $privateRoot 'home'); APPDATA=(Join-Path $privateRoot 'appdata'); LOCALAPPDATA=(Join-Path $privateRoot 'local'); TEMP=(Join-Path $privateRoot 'temp'); TMP=(Join-Path $privateRoot 'temp') }
foreach ($privatePath in $privateEnvironment.Values) { New-Item -ItemType Directory -Force -Path $privatePath | Out-Null }
# Freeze a bounded task policy before clearing the parent environment.
$policyMaker = Join-Path $PSScriptRoot 'make-desktop-test-policy.cjs'
Assert-PhysicalTestPath -Path $policyMaker -IsFile $true
$policyLines = @(& $nodeExe --require $networkGuard $policyMaker $root $tmp $TestToolsManifest)
if ($LASTEXITCODE -ne 0) { throw 'Desktop acquisition policy creation failed' }
$boundaryPolicy = ConvertFrom-Json -InputObject ($policyLines -join [Environment]::NewLine)
$boundaryGuard = [string]$boundaryPolicy.preload
Assert-PhysicalTestPath -Path $boundaryGuard -IsFile $true
# Give Node only required OS/tool lookup variables and this fresh test profile.
# In particular NODE_TEST_CONTEXT, NODE_OPTIONS and provider credentials do not propagate.
$savedEnvironment = [Environment]::GetEnvironmentVariables()
$savedEAP = $ErrorActionPreference
try {
  foreach ($key in @([Environment]::GetEnvironmentVariables().Keys)) { [Environment]::SetEnvironmentVariable([string]$key,$null,'Process') }
  foreach ($key in $savedEnvironment.Keys) {
    if (@('SystemRoot','WINDIR','SystemDrive','ComSpec','PATH','PATHEXT','PROCESSOR_ARCHITECTURE','PROCESSOR_ARCHITEW6432','NUMBER_OF_PROCESSORS') -contains [string]$key) { [Environment]::SetEnvironmentVariable([string]$key,[string]$savedEnvironment[$key],'Process') }
  }
  foreach ($key in $privateEnvironment.Keys) { [Environment]::SetEnvironmentVariable($key,$privateEnvironment[$key],'Process') }
  # Only these selected, authenticated fixture inputs survive the private environment reset.
  foreach ($property in $boundaryPolicy.fixtureEnvironment.PSObject.Properties) {
    if (@('MUXCODE_ECO_PYTHON_EXE','MUXCODE_TEST_RIPGREP_BUNDLE_ROOT','KIMI_SHELL_PATH') -notcontains $property.Name -or $property.Value -isnot [string]) { throw 'Unselected native fixture environment key' }
    [Environment]::SetEnvironmentVariable($property.Name,[string]$property.Value,'Process')
  }
  [Environment]::SetEnvironmentVariable('MUXCODE_DESKTOP_TEST_POLICY',[string]$boundaryPolicy.policyFile,'Process')
  [Environment]::SetEnvironmentVariable('MUXCODE_DESKTOP_TEST_POLICY_SHA256',[string]$boundaryPolicy.sha256,'Process')
  [Environment]::SetEnvironmentVariable('DISABLE_SYSTEM_FONTS_LOAD','1','Process')
  $ErrorActionPreference = 'Continue'
  # One short absolute glob avoids the Windows native command-line limit.
  # Confirm Node's actual non-recursive discovery equals the planned files.
  if ($tmp -match '[*?\[\]{}()!+@]') { throw 'Glob metacharacters in test output root are unsupported' }
  $bundleGlob = (Join-Path $tmp '*.test.cjs') -replace '\\','/'
  $discoveryScript = "const fs=require('node:fs');process.stdout.write(JSON.stringify(fs.globSync(process.argv[1]).sort()));"
  $discoveryLines = @(& $nodeExe --require $networkGuard --eval $discoveryScript $bundleGlob 2>&1 | ForEach-Object { $_.ToString() })
  if ($LASTEXITCODE -ne 0) { throw ('Desktop glob discovery failed: ' + ($discoveryLines -join [Environment]::NewLine)) }
  $nodeMatches = ConvertFrom-Json -InputObject ($discoveryLines -join [Environment]::NewLine)
  $discovered = @(foreach ($nodeMatch in $nodeMatches) { [IO.Path]::GetFullPath([string]$nodeMatch) })
  if ($discovered.Count -ne $expectedBundles.Count -or @(Compare-Object -ReferenceObject @($expectedBundles | Sort-Object) -DifferenceObject @($discovered | Sort-Object) -CaseSensitive).Count -ne 0) { throw 'Node glob differs from exact desktop bundle plan' }
  [ordered]@{schema=1;glob=$bundleGlob;files=$discovered;count=$discovered.Count;cwd=(Get-Location).Path;recursive=$false} | ConvertTo-Json -Depth 4 | Set-Content -LiteralPath (Join-Path $tmp 'test-bundles.json') -Encoding UTF8
  # BEGIN STREAMED DESKTOP TEST DIAGNOSTICS
  # Partial TAP is diagnostic only; final exit/count verification below remains required.
  $progressPath = Join-Path $tmp 'test-progress.partial.tap'
  Assert-PhysicalTestPath -Path $tmp -IsFile $false
  $progressStream = $null
  $progressWriter = $null
  try {
    $ErrorActionPreference = 'Stop'
    $progressStream = [IO.File]::Open($progressPath,[IO.FileMode]::CreateNew,[IO.FileAccess]::Write,[IO.FileShare]::Read)
    $progressWriter = [IO.StreamWriter]::new($progressStream,[Text.UTF8Encoding]::new($false))
    $progressWriter.AutoFlush = $true
    $ErrorActionPreference = 'Continue'
    $testLines = @(& $nodeExe --require $boundaryGuard --require $networkGuard --test --test-concurrency=1 --test-reporter=tap $bundleGlob 2>&1 | ForEach-Object -ErrorAction Stop {
      $line = $_.ToString()
      $progressWriter.WriteLine($line)
      $line
    })
    $testExitCode = $LASTEXITCODE
  } finally {
    if ($null -ne $progressWriter) { $progressWriter.Dispose() }
    if ($null -ne $progressStream) { $progressStream.Dispose() }
  }
  # END STREAMED DESKTOP TEST DIAGNOSTICS
} finally {
  $ErrorActionPreference = $savedEAP
  foreach ($key in @([Environment]::GetEnvironmentVariables().Keys)) { [Environment]::SetEnvironmentVariable([string]$key,$null,'Process') }
  foreach ($key in $savedEnvironment.Keys) { [Environment]::SetEnvironmentVariable([string]$key,[string]$savedEnvironment[$key],'Process') }
}
$testLines | Set-Content -LiteralPath (Join-Path $tmp 'test-output.tap') -Encoding UTF8
$testLines | ForEach-Object { Write-Output $_ }
$executionEvidence = Get-DesktopTestEvidence -Lines $testLines -BundleCount $bundles.Count -ExitCode $testExitCode
Assert-PhysicalTestPath -Path $networkGuard -IsFile $true
if ((Get-FileHash -LiteralPath $networkGuard -Algorithm SHA256).Hash.ToLowerInvariant() -cne $networkGuardHash) { throw 'Test network preload changed during execution' }
$executionEvidence['networkGuardSha256'] = $networkGuardHash
$executionEvidence['networkScope'] = 'NODE_IPV4_LOOPBACK_ONLY'
$executionEvidence['acquisitionPolicySha256'] = [string]$boundaryPolicy.sha256
$executionEvidence['acquisitionScope'] = 'CURATED_NODE_TEST_GUARD_NOT_OS_SANDBOX'
$executionEvidence['nativeFontAutoLoad'] = 'DISABLED_FOR_TESTS_ONLY'
$executionEvidence['runDirectory'] = $tmp
$executionEvidence['discovery'] = 'EXACT_NONRECURSIVE_GLOB'
$executionEvidence['discoveredBundles'] = $discovered.Count
$executionEvidence | ConvertTo-Json -Depth 4 | Set-Content -LiteralPath (Join-Path $tmp 'test-execution.json') -Encoding UTF8
Write-Output ('DESKTOP_TEST_EVIDENCE ' + ($executionEvidence | ConvertTo-Json -Compress))
Write-Host "desktop-tests OK ($(@($bundles).Count) bundles)"
