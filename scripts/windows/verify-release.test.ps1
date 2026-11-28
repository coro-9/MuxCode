#Requires -Version 5.1
# Offline AST/fixture tests only. Never executes the release script or gates.
Set-StrictMode -Version Latest
$ErrorActionPreference = 'Stop'
$root = Split-Path -Parent (Split-Path -Parent $PSScriptRoot)
$scriptPath = Join-Path $PSScriptRoot 'verify-release.ps1'
$tokens = $null; $errors = $null
$ast = [System.Management.Automation.Language.Parser]::ParseFile($scriptPath, [ref]$tokens, [ref]$errors)
if ($errors.Count -ne 0) { throw 'Release verifier parse failed' }
function Assert([bool]$Condition, [string]$Message) { if (-not $Condition) { throw $Message } }
$steps = @($ast.FindAll({ param($a) $a -is [System.Management.Automation.Language.CommandAst] -and $a.GetCommandName() -eq 'Step' }, $true))
$expected = @('install','build:packages','typecheck','unit+contract','build','verify:contracts','secret-scan','desktop-tests')
Assert (($steps | ForEach-Object { $_.CommandElements[1].Value }) -join ',' -eq ($expected -join ',')) 'Required gate order changed'
$stepFunction = $ast.Find({ param($a) $a -is [System.Management.Automation.Language.FunctionDefinitionAst] -and $a.Name -eq 'Step' }, $true)
. ([scriptblock]::Create($stepFunction.Extent.Text))
# Only the two repaired gate bodies run; node is a local mock, not a process.
function node { param([string]$Target) $script:invoked = $Target; $global:LASTEXITCODE = $script:mockExit }
$targets = @{ 'build:packages' = 'scripts/build-packages.mjs'; 'verify:contracts' = 'scripts/check-public-contracts.mjs' }
foreach ($step in $steps | Where-Object { $targets.ContainsKey($_.CommandElements[1].Value) }) {
  $name = $step.CommandElements[1].Value
  $body = [scriptblock]::Create($step.CommandElements[2].ScriptBlock.Extent.Text.Trim().TrimStart('{').TrimEnd('}'))
  $target = Join-Path $root $targets[$name]
  Assert (Test-Path -LiteralPath $target -PathType Leaf) "Missing real gate: $name"
  $script:results = @(); $script:mockExit = 0; $script:invoked = ''
  Step $name $body
  Assert ($script:invoked -eq $target) "Wrong gate resolution: $name"
  Assert ($script:results.Count -eq 1 -and $script:results[0].status -eq 'PASS') "Successful invocation not recorded: $name"
  $script:results = @(); $script:mockExit = 17; $thrown = $false
  try { Step $name $body } catch { $thrown = $true }
  Assert $thrown "Nonzero exit was swallowed: $name"
  Assert ($script:results[0].required -and $script:results[0].status -match '^FAIL: exit 17$') "Failure not recorded: $name"
}
# Missing command errors must also propagate (no --if-present replacement).
$script:results = @(); $thrown = $false
try { Step 'missing-command-fixture' { throw [System.Management.Automation.CommandNotFoundException]::new('synthetic missing node') } } catch { $thrown = $true }
Assert ($thrown -and $script:results[0].status -like 'FAIL:*') 'Missing command was treated as a pass'
Write-Output 'PASS: PowerShell parse, required gate order, real target resolution, successful invocation, nonzero and missing-command propagation. Release/build/install commands NOT_RUN.'
