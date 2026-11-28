#Requires -Version 5.1
# Tiny offline file fixtures. Extract only the helper, never invoke packaging.
Set-StrictMode -Version Latest
$ErrorActionPreference = 'Stop'
$tokens = $null; $errors = $null
$scriptPath = Join-Path $PSScriptRoot 'package.ps1'
$ast = [System.Management.Automation.Language.Parser]::ParseFile($scriptPath, [ref]$tokens, [ref]$errors)
if ($errors.Count) { throw 'Packaging script parse failed' }
$helper = $ast.Find({ param($a) $a -is [System.Management.Automation.Language.FunctionDefinitionAst] -and $a.Name -eq 'Assert-SquirrelReleaseBinding' }, $true)
if ($null -eq $helper) { throw 'Missing RELEASES binding helper' }
. ([scriptblock]::Create($helper.Extent.Text))
function Assert([bool]$Condition, [string]$Message) { if (-not $Condition) { throw $Message } }
function Reject([scriptblock]$Call) {
  $rejected = $false
  try { & $Call } catch { $rejected = $true }
  Assert $rejected 'Invalid Squirrel release binding was accepted'
}
function Case([string]$Name, [scriptblock]$Call) { & $Call; $script:passed++; Write-Output ('PASS: ' + $Name) }
$script:passed = 0
$fixture = Join-Path ([System.IO.Path]::GetTempPath()) ('squirrel-release-binding-' + [Guid]::NewGuid().ToString('N'))
New-Item -ItemType Directory -Path $fixture | Out-Null
$package = Join-Path $fixture 'fixture-1.0.0-full.nupkg'
$metadata = Join-Path $fixture 'RELEASES'
[System.IO.File]::WriteAllText($package, 'Synthetic archive identity fixture only; not a NuGet package.')
$hash = (Get-FileHash -LiteralPath $package -Algorithm SHA1).Hash
$size = (Get-Item -LiteralPath $package).Length
$record = "$hash fixture-1.0.0-full.nupkg $size"
function Write-Record([string]$Text) { [System.IO.File]::WriteAllText($metadata, $Text) }
Case 'exact filename, bytes and size accept with optional single newline' {
  foreach ($suffix in @('', "`n", "`r`n")) {
    Write-Record ($record + $suffix)
    Assert-SquirrelReleaseBinding -PackagePath $package -MetadataPath $metadata
  }
}
Case 'SHA1 mismatch rejects' {
  Write-Record (('0' * 40) + " fixture-1.0.0-full.nupkg $size")
  Reject { Assert-SquirrelReleaseBinding $package $metadata }
}
Case 'size mismatch, zero, overflow and noncanonical size reject' {
  foreach ($wrongSize in @('0', ($size + 1).ToString(), ('0' + $size), '999999999999999999999999', '-1')) {
    Write-Record "$hash fixture-1.0.0-full.nupkg $wrongSize"
    Reject { Assert-SquirrelReleaseBinding $package $metadata }
  }
}
Case 'wrong name, case, path and delta records reject' {
  foreach ($wrongName in @('other-1.0.0-full.nupkg', 'Fixture-1.0.0-full.nupkg', '../fixture-1.0.0-full.nupkg', 'sub\fixture-1.0.0-full.nupkg', 'fixture-1.0.0-delta.nupkg')) {
    Write-Record "$hash $wrongName $size"
    Reject { Assert-SquirrelReleaseBinding $package $metadata }
  }
}
Case 'duplicate rows, blank rows, arbitrary suffix and large metadata reject' {
  foreach ($wrong in @("$record`r`n$record", "$record`n`n", "$record ", " $record", ($record + ('x' * 4096)))) {
    Write-Record $wrong
    Reject { Assert-SquirrelReleaseBinding $package $metadata }
  }
}
Case 'missing or directory input rejects' {
  Write-Record $record
  Reject { Assert-SquirrelReleaseBinding (Join-Path $fixture 'missing-full.nupkg') $metadata }
  Reject { Assert-SquirrelReleaseBinding $fixture $metadata }
}
Case 'noncanonical path and nonsibling metadata reject' {
  Write-Record $record
  Reject { Assert-SquirrelReleaseBinding (Join-Path $fixture '.\fixture-1.0.0-full.nupkg') $metadata }
  Reject { Assert-SquirrelReleaseBinding 'fixture-1.0.0-full.nupkg' $metadata }
  $other = Join-Path $fixture 'other'
  New-Item -ItemType Directory -Path $other | Out-Null
  $otherMetadata = Join-Path $other 'RELEASES'
  [System.IO.File]::WriteAllText($otherMetadata, $record)
  Reject { Assert-SquirrelReleaseBinding $package $otherMetadata }
}
Case 'directory junction ancestor rejects without reading its files' {
  $link = Join-Path $fixture 'linked'
  New-Item -ItemType Junction -Path $link -Value $fixture | Out-Null
  Reject { Assert-SquirrelReleaseBinding (Join-Path $link 'fixture-1.0.0-full.nupkg') (Join-Path $link 'RELEASES') }
}
Case 'release copy and required checksum list cover all four outputs' {
  $source = $ast.Extent.Text
  foreach ($copy in @('Copy-Item -LiteralPath $nupkg.FullName', 'Copy-Item -LiteralPath $releasesPath', 'Copy-Item -LiteralPath $portableZip.FullName')) {
    Assert ($source.Contains($copy)) ('Missing output copy: ' + $copy)
    Assert ($source.IndexOf($copy) -lt $source.IndexOf('$checksumTargets = Get-ChildItem')) 'Copy occurs after checksum enumeration'
  }
  Assert ($source.Contains("if (`$portableFiles.Count -ne 1)")) 'Portable ZIP is optional or ambiguous'
  Assert ($source.Contains("@('MuxCode-Desktop-Windows-Setup-x64.exe', 'MuxCode-Desktop-Windows-Portable-x64.zip', `$nupkg.Name, 'RELEASES')")) 'Required checksum targets omit an applicable artifact'
  Assert ($source.Contains('Assert-SquirrelReleaseBinding -PackagePath (Join-Path "$out" $nupkg.Name)')) 'Copied RELEASES binding is not rechecked'
}
Write-Output ("PASS: $script:passed/9 Squirrel release-binding cases. No packaging or installation executed. Fixtures retained at $fixture")
