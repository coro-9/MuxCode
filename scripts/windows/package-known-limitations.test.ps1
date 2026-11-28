#Requires -Version 5.1
# Offline function/AST fixtures only. Never executes package.ps1 or creates a
# versioned release directory, manifest, package, installer, or public document.
Set-StrictMode -Version Latest
$ErrorActionPreference = 'Stop'
$root = Split-Path -Parent (Split-Path -Parent $PSScriptRoot)
$scriptPath = Join-Path $PSScriptRoot 'package.ps1'
$tokens = $null; $errors = $null
$ast = [System.Management.Automation.Language.Parser]::ParseFile($scriptPath, [ref]$tokens, [ref]$errors)
if ($errors.Count -ne 0) { throw 'Packaging script parse failed' }
$functionAst = $ast.Find({ param($a) $a -is [System.Management.Automation.Language.FunctionDefinitionAst] -and $a.Name -eq 'Get-ReleaseKnownLimitationsReference' }, $true)
if ($null -eq $functionAst) { throw 'Missing limitations reference helper' }
# Extract just the declaration; the packaging script's top-level code cannot run.
. ([scriptblock]::Create($functionAst.Extent.Text))
function Assert([bool]$Condition, [string]$Message) { if (-not $Condition) { throw $Message } }
function Assert-Throws([scriptblock]$Call, [string]$Message) {
  $thrown = $false
  try { $null = & $Call } catch { $thrown = $true }
  Assert $thrown $Message
}
function Case([string]$Name, [scriptblock]$Call) {
  & $Call
  $script:passed++
  Write-Output ('PASS: ' + $Name)
}
$script:passed = 0
$fixture = Join-Path ([System.IO.Path]::GetTempPath()) ('rel004-limitations-' + [Guid]::NewGuid().ToString('N'))
$docs = Join-Path $fixture 'docs'
$document = Join-Path $docs 'KNOWN_LIMITATIONS.md'
$manifestDirectory = Join-Path $fixture 'release\muxcode-v0.0.0-fixture'
# Tiny documentation fixture only. The hypothetical manifest directory is never
# created; resolution must work from the declared future layout without output.
New-Item -ItemType Directory -Path $docs -Force | Out-Null
[System.IO.File]::WriteAllText($document, 'Synthetic limitations fixture; not a release artifact.')
Case 'F03-01 valid document resolves from the manifest directory without output' {
  $reference = Get-ReleaseKnownLimitationsReference -RepositoryRoot $fixture -ManifestDirectory $manifestDirectory
  Assert ($reference -ceq '../../docs/KNOWN_LIMITATIONS.md') 'Wrong relative reference'
  Assert ([System.IO.Path]::GetFullPath((Join-Path $manifestDirectory $reference)) -ceq $document) 'Reference does not resolve from manifest directory'
  Assert (-not (Test-Path -LiteralPath (Join-Path $fixture 'release'))) 'Fixture created a release directory'
  Assert (-not (Test-Path -LiteralPath ([System.IO.Path]::GetFullPath((Join-Path $manifestDirectory '../docs/KNOWN_LIMITATIONS.md'))))) 'Historical defective pointer unexpectedly resolves'
}
Case 'F03-02 missing documentation target fails closed' {
  $missingRoot = Join-Path $fixture 'missing-document'
  New-Item -ItemType Directory -Path $missingRoot | Out-Null
  Assert-Throws { Get-ReleaseKnownLimitationsReference -RepositoryRoot $missingRoot -ManifestDirectory (Join-Path $missingRoot 'release\muxcode-v0.0.0-fixture') } 'Missing document was accepted'
}
Case 'F03-03 wrong manifest layout fails closed' {
  foreach ($rel in @('release\nested\muxcode-v0.0.0-fixture', 'release\v0.0.0-fixture', 'docs\muxcode-v0.0.0-fixture')) {
    Assert-Throws { Get-ReleaseKnownLimitationsReference -RepositoryRoot $fixture -ManifestDirectory (Join-Path $fixture $rel) } 'Wrong manifest layout was accepted'
  }
}
Case 'F03-04 escape and noncanonical manifest aliases fail closed' {
  foreach ($rel in @('release\..\release\muxcode-v0.0.0-fixture', 'release\muxcode-v0.0.0-fixture\..\..\outside', 'Release\muxcode-v0.0.0-fixture', 'release\muxcode-v0.0.0-fixture. ', 'release\muxcode-v1.')) {
    Assert-Throws { Get-ReleaseKnownLimitationsReference -RepositoryRoot $fixture -ManifestDirectory (Join-Path $fixture $rel) } 'Escape or alias was accepted'
  }
  Assert-Throws { Get-ReleaseKnownLimitationsReference -RepositoryRoot $fixture -ManifestDirectory 'release\muxcode-v0.0.0-fixture' } 'Relative manifest directory was accepted'
}
Case 'F03-05 a directory cannot replace the limitations document' {
  $wrongRoot = Join-Path $fixture 'directory-target'
  New-Item -ItemType Directory -Path (Join-Path $wrongRoot 'docs\KNOWN_LIMITATIONS.md') -Force | Out-Null
  Assert-Throws { Get-ReleaseKnownLimitationsReference -RepositoryRoot $wrongRoot -ManifestDirectory (Join-Path $wrongRoot 'release\muxcode-v0.0.0-fixture') } 'Directory document target was accepted'
}
Case 'F03-06 real selected layout and manifest writer use the checked reference' {
  $version = (Get-Content -LiteralPath (Join-Path $root 'package.json') -Raw | ConvertFrom-Json).version
  $reference = Get-ReleaseKnownLimitationsReference -RepositoryRoot $root -ManifestDirectory (Join-Path $root ('release\muxcode-v' + $version))
  Assert ([System.IO.Path]::GetFullPath((Join-Path (Join-Path $root ('release\muxcode-v' + $version)) $reference)) -ceq (Join-Path $root 'docs\KNOWN_LIMITATIONS.md')) 'Selected layout does not resolve to current documentation'
  $source = $ast.Extent.Text
  Assert ($source.Contains('knownLimitations    = [string]$knownLimitationsReference')) 'Manifest does not serialize checked reference'
  Assert ($source.Contains('manifest-directory-relative; repository-documentation-not-bundled')) 'Documentation relationship is not disclosed'
  $invoke = $source.IndexOf('$knownLimitationsReference = Get-ReleaseKnownLimitationsReference -RepositoryRoot $root -ManifestDirectory $out')
  Assert ($invoke -ge 0 -and $invoke -lt $source.IndexOf('New-Item -ItemType Directory -Force -Path "$out"')) 'Limitations preflight must precede output creation'
}
Case 'F03-07 a linked release ancestor cannot redirect the documentation relationship' {
  $linkedRoot = Join-Path $fixture 'linked-release-root'
  $linkTarget = Join-Path $fixture 'empty-link-target'
  New-Item -ItemType Directory -Path (Join-Path $linkedRoot 'docs') -Force | Out-Null
  New-Item -ItemType Directory -Path $linkTarget | Out-Null
  [System.IO.File]::WriteAllText((Join-Path $linkedRoot 'docs\KNOWN_LIMITATIONS.md'), 'Synthetic linked-ancestor fixture.')
  $link = New-Item -ItemType Junction -Path (Join-Path $linkedRoot 'release') -Value $linkTarget
  Assert (($link.Attributes -band [System.IO.FileAttributes]::ReparsePoint) -ne 0) 'Fixture junction was not created'
  Assert-Throws { Get-ReleaseKnownLimitationsReference -RepositoryRoot $linkedRoot -ManifestDirectory (Join-Path $linkedRoot 'release\muxcode-v0.0.0-fixture') } 'Linked manifest ancestor was accepted'
  Assert (@(Get-ChildItem -LiteralPath $linkTarget).Count -eq 0) 'Fixture created versioned release output'
}
Write-Output ('PASS: ' + $script:passed + '/7 focused limitations cases. Packaging and release artifact creation NOT_RUN.')
