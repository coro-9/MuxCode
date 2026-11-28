[CmdletBinding()]param(
 [Parameter(Mandatory=$true)][string]$OutputDirectory,
 [string]$SourceRoot=(Join-Path $PSScriptRoot '..\..'),
 [string]$HandlesSource=(Join-Path $PSScriptRoot '..\..\apps\desktop\src\main\windows-update-handles.ts'),
 [ValidateSet('Probe','Host','ProductionHost')][string]$Target='Probe'
)
$ErrorActionPreference='Stop';Set-StrictMode -Version Latest
$source=[IO.Path]::GetFullPath($SourceRoot)
$handles=[IO.Path]::GetFullPath($HandlesSource)
$out=[IO.Path]::GetFullPath($OutputDirectory)
if(-not [IO.Path]::IsPathRooted($OutputDirectory) -or $out -cne $OutputDirectory){throw 'Absolute canonical output directory required'}
function Physical([string]$Path){for($at=$Path;$at;$at=Split-Path -Parent $at){if((Get-Item -LiteralPath $at -Force).Attributes -band [IO.FileAttributes]::ReparsePoint){throw 'Reparse path refused'}}}
Physical $source;Physical $handles
$compiler='C:\Windows\Microsoft.NET\Framework64\v4.0.30319\csc.exe';Physical $compiler
$names=@('UpdateTrustedTime.cs','UpdateProtectedState.cs','UpdateAuthorityChannel.cs','UpdateAuthorityProbe.cs')
if($Target -ne 'Probe'){$names=@('UpdateTrustedTime.cs','UpdateProtectedState.cs','UpdateAuthorityChannel.cs','UpdateReleaseAuthority.cs','UpdateProtectedLedger.cs','UpdateOperationJournal.cs','UpdateStandardUserProcess.cs','UpdateAuthorityHost.cs')}
if($Target -eq 'ProductionHost'){$names+=@('UpdatePolicyRenewal.cs')}
$inputs=@(foreach($name in $names){$p=Join-Path $source ('scripts\windows\'+$name);Physical $p;[ordered]@{name=$name;path=$p;sha256=(Get-FileHash -LiteralPath $p).Hash.ToLowerInvariant()}})
$handlesSha=(Get-FileHash -LiteralPath $handles).Hash.ToLowerInvariant()
$compilerSha=(Get-FileHash -LiteralPath $compiler).Hash.ToLowerInvariant()
$fingerprint=[ordered]@{schema=1;target='x64';compilerSha256=$compilerSha;handlesSha256=$handlesSha;sources=$inputs}
# Preserve the existing Probe fingerprint and output name for existing callers.
if($Target -ne 'Probe'){$fingerprint['authorityTarget']=$Target;$fingerprint['entryPoint']='MuxCode.UpdateTrust.InstalledAuthorityHost'}
$manifest=Join-Path $out 'NATIVE_BUILD.json';$exe=Join-Path $out $(if($Target -ne 'Probe'){'UpdateAuthorityHost.exe'}else{'UpdateAuthorityProbe.exe'})
if(Test-Path -LiteralPath $out){
 Physical $out
 if(-not (Test-Path -LiteralPath $manifest) -or -not (Test-Path -LiteralPath $exe)){throw 'Existing unsealed output refused'}
 $saved=Get-Content -LiteralPath $manifest -Raw|ConvertFrom-Json
 if(($saved.inputs|ConvertTo-Json -Depth 8 -Compress) -cne ($fingerprint|ConvertTo-Json -Depth 8 -Compress) -or (Get-FileHash -LiteralPath $exe).Hash.ToLowerInvariant() -cne $saved.executableSha256){throw 'Existing output dependency or byte mismatch'}
 $saved|ConvertTo-Json -Depth 10;return
}
Physical (Split-Path -Parent $out);[void][IO.Directory]::CreateDirectory($out)
# Same embedded-literal extraction as Test-UpdateNativeHandles.ps1. No second
# maintained copy and no dependency on the old task's extracted C# artifact.
$text=[IO.File]::ReadAllText($handles)
$marker='String.raw'+[char]96;$start=$text.IndexOf($marker);$end=$text.LastIndexOf(([string][char]96)+';')
if($start -lt 0 -or $end -le $start -or $text.IndexOf($marker,$start+$marker.Length) -ge 0){throw 'Ambiguous embedded native literal'}
$native=$text.Substring($start+$marker.Length,$end-$start-$marker.Length)
$embedded=Join-Path $out 'UpdateHandles.cs';[IO.File]::WriteAllText($embedded,$native,[Text.UTF8Encoding]::new($false))
$compilerArguments=@('/nologo','/target:exe','/platform:x64','/r:System.Security.dll','/r:System.Web.Extensions.dll','/r:System.ServiceProcess.dll',('/out:'+$exe))
if($Target -ne 'Probe'){$compilerArguments+=@('/r:System.Core.dll','/main:MuxCode.UpdateTrust.InstalledAuthorityHost')}
if($Target -eq 'ProductionHost'){$compilerArguments+=@('/define:MUXCODE_AUTHORITY_PRODUCTION')}
$compilerArguments+=@($inputs|ForEach-Object {$_.path});$compilerArguments+=$embedded
$compilerOutput=& $compiler @compilerArguments 2>&1;$code=$LASTEXITCODE
[IO.File]::WriteAllText((Join-Path $out 'COMPILER.txt'),($compilerOutput|Out-String),[Text.UTF8Encoding]::new($false))
if($code -ne 0 -or -not (Test-Path -LiteralPath $exe)){throw 'Native authority compilation failed'}
# Detect an ordinary concurrent source edit before sealing executable provenance.
foreach($nativeInput in $inputs){if((Get-FileHash -LiteralPath $nativeInput.path).Hash.ToLowerInvariant() -cne $nativeInput.sha256){throw 'Source changed during native compilation'}}
if((Get-FileHash -LiteralPath $handles).Hash.ToLowerInvariant() -cne $handlesSha){throw 'Embedded dependency changed during compilation'}
$receipt=[ordered]@{schema=1;status='NATIVE_X64_BUILD_PASS';inputs=$fingerprint;executable=$exe;executableSha256=(Get-FileHash -LiteralPath $exe).Hash.ToLowerInvariant();embeddedNativeSha256=(Get-FileHash -LiteralPath $embedded).Hash.ToLowerInvariant();productionQualified=$false;electronBuilt=$false}
[IO.File]::WriteAllText($manifest,($receipt|ConvertTo-Json -Depth 10),[Text.UTF8Encoding]::new($false))
$receipt|ConvertTo-Json -Depth 10
