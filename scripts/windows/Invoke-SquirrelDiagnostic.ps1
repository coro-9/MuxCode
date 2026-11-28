# Engineering-only in-process wrapper. It does not launch Squirrel, authorize a
# retry, or observe a separate child process. Call only in an approved harness.
param(
  [Parameter(Mandatory=$true)][scriptblock]$Operation,
  [Parameter(Mandatory=$true)][string]$Destination,
  [Parameter(Mandatory=$true)][string]$ReportFile,
  [Parameter(Mandatory=$true)][string]$Label,
  # Use only in a dedicated task-owned host, with the vendor loaded in-process.
  [switch]$IncludeWorkerThreads
)
$ErrorActionPreference='Stop'
if(-not [IO.Path]::IsPathRooted($ReportFile)){throw 'Absolute task-owned report path required'}
# Reserve output before running the operation; never overwrite prior evidence.
$report=[IO.File]::Open($ReportFile,[IO.FileMode]::CreateNew,[IO.FileAccess]::Write,[IO.FileShare]::Read)
$scope=$null
$operationError=$null
$reportError=$null
try {
  if(-not ('MuxCodeFirstIoFailure' -as [type])) {
    Add-Type -TypeDefinition ([IO.File]::ReadAllText((Join-Path $PSScriptRoot 'SquirrelFirstFailure.cs')))
  }
  $scope=New-Object MuxCodeFirstIoFailure($Destination,$Label,[bool]$IncludeWorkerThreads)
  & $Operation
} catch {
  $operationError=$_
} finally {
  if($null -ne $scope){try{$scope.Dispose()}catch{$reportError=$_}}
  try {
    $body=[ordered]@{utc=[DateTime]::UtcNow.ToString('o');firstObservedIoException=if($scope){$scope.First}else{$null};scope=if($IncludeWorkerThreads){'Dedicated-host in-process threads; first observed exception is not automatically the terminal cause'}else{'Calling-thread in-process operation only; first observed exception is not automatically the terminal cause'};vendorModified=$false}
    $bytes=[Text.Encoding]::UTF8.GetBytes(($body|ConvertTo-Json -Depth 5))
    $report.Write($bytes,0,$bytes.Length);$report.Flush($true)
  } catch { $reportError=$_ } finally { try{$report.Dispose()}catch{if(-not $reportError){$reportError=$_}} }
}
if($operationError){throw $operationError}
if($reportError){throw $reportError}
