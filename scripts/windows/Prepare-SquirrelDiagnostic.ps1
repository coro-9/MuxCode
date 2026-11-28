# Prepares only a diagnostic host and public configuration. Never invokes a
# vendor entry point, Forge, releasify, Setup or an installed updater.
param([Parameter(Mandatory=$true)][string]$OutputDirectory,[Parameter(Mandatory=$true)][string]$VendorDirectory)
$ErrorActionPreference='Stop'
function Physical([string]$Path){if(-not [IO.Path]::IsPathRooted($Path) -or [IO.Path]::GetFullPath($Path) -ne $Path){throw 'Canonical absolute path required'};for($p=$Path;$p;$p=Split-Path -Parent $p){if(Test-Path -LiteralPath $p){if((Get-Item -LiteralPath $p -Force).Attributes -band [IO.FileAttributes]::ReparsePoint){throw 'Linked path refused'}}}}
Physical $OutputDirectory;Physical $VendorDirectory
if(Test-Path -LiteralPath $OutputDirectory){throw 'Fresh task-owned output directory required'}
$vendor=Join-Path $VendorDirectory 'Squirrel.exe'
if((Get-FileHash -LiteralPath $vendor -Algorithm SHA256).Hash.ToLowerInvariant() -ne '76359cd4b0349a83337b941332ad042c90351c2bb0a4628307740324c97984cc'){throw 'Vendor identity mismatch'}
[IO.Directory]::CreateDirectory($OutputDirectory)|Out-Null
$ownerSid=[Security.Principal.WindowsIdentity]::GetCurrent().User.Value
$acl=New-Object Security.AccessControl.DirectorySecurity
$acl.SetSecurityDescriptorSddlForm(('O:{0}G:{0}D:P(A;OICI;FA;;;{0})(A;OICI;FA;;;SY)' -f $ownerSid));Set-Acl -LiteralPath $OutputDirectory -AclObject $acl
$compiler=Join-Path $env:SystemRoot 'Microsoft.NET\Framework64\v4.0.30319\csc.exe'
$hostFile=Join-Path $OutputDirectory 'SquirrelDiagnosticHost.exe'
& $compiler /nologo /target:exe /r:System.Web.Extensions.dll ('/out:'+$hostFile) (Join-Path $PSScriptRoot 'SquirrelDiagnosticHost.cs') (Join-Path $PSScriptRoot 'SquirrelFirstFailure.cs')
if($LASTEXITCODE -ne 0){throw 'Diagnostic host compilation failed'}
$pins=@(Get-ChildItem -LiteralPath $VendorDirectory -File | Where-Object {$_.Extension -in @('.exe','.dll','.config')} | ForEach-Object {Physical $_.FullName;@{path=$_.FullName;sha256=(Get-FileHash -LiteralPath $_.FullName -Algorithm SHA256).Hash.ToLowerInvariant()}})
# The isolated AppDomain reloads this exact host; hold its identity as well.
$pins+=@{path=$hostFile;sha256=(Get-FileHash -LiteralPath $hostFile -Algorithm SHA256).Hash.ToLowerInvariant()}
$environment=[ordered]@{SystemRoot=$env:SystemRoot;WINDIR=$env:SystemRoot;PATH=($env:SystemRoot+'\System32;'+$VendorDirectory)}
foreach($name in @('HOME','USERPROFILE','APPDATA','LOCALAPPDATA','TEMP','TMP')){$value=Join-Path $OutputDirectory ('profile\'+$name);[IO.Directory]::CreateDirectory($value)|Out-Null;$environment[$name]=$value}
$config=[ordered]@{schema=1;mode='execute';vendor=$vendor;vendorSha256='76359cd4b0349a83337b941332ad042c90351c2bb0a4628307740324c97984cc';host=$hostFile;hostSha256=(Get-FileHash -LiteralPath $hostFile -Algorithm SHA256).Hash.ToLowerInvariant();outputRoot=$OutputDirectory;environment=$environment;pins=$pins}
$configFile=Join-Path $OutputDirectory 'CONFIG.json';[IO.File]::WriteAllText($configFile,($config|ConvertTo-Json -Depth 6),[Text.UTF8Encoding]::new($false))
[ordered]@{status='PREPARED_NOT_EXECUTED';config=$configFile;configSha256=(Get-FileHash -LiteralPath $configFile -Algorithm SHA256).Hash.ToLowerInvariant();preload=(Join-Path $PSScriptRoot 'squirrel-diagnostic-preload.cjs');preloadSha256=(Get-FileHash -LiteralPath (Join-Path $PSScriptRoot 'squirrel-diagnostic-preload.cjs') -Algorithm SHA256).Hash.ToLowerInvariant();vendorInvoked=$false;packagingAuthorizedByThisScript=$false}|ConvertTo-Json
