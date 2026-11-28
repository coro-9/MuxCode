param([Parameter(Mandatory=$true)][string]$OutputDirectory,[string]$SourceFile=(Join-Path $PSScriptRoot '..\..\apps\desktop\src\main\windows-update-handles.ts'))
$ErrorActionPreference='Stop'
if(-not [IO.Path]::IsPathRooted($OutputDirectory) -or [IO.Path]::GetFullPath($OutputDirectory) -ne $OutputDirectory -or (Test-Path -LiteralPath $OutputDirectory)){throw 'Fresh absolute task-owned output required'}
$out=$OutputDirectory
[IO.Directory]::CreateDirectory((Join-Path $out 'execution'))|Out-Null
[IO.Directory]::CreateDirectory((Join-Path $out 'tests'))|Out-Null
$sourceText=[IO.File]::ReadAllText($SourceFile)
$marker='String.raw'+[char]96;$start=$sourceText.IndexOf($marker);$end=$sourceText.LastIndexOf(([string][char]96)+';')
if($start -lt 0 -or $end -lt $start){throw 'Native literal source not found'}
$native=$sourceText.Substring($start+$marker.Length,$end-$start-$marker.Length)
$cs=Join-Path $out 'execution\UpdateHandles.cs';[IO.File]::WriteAllText($cs,$native,[Text.UTF8Encoding]::new($false))
& (Join-Path $env:SystemRoot 'Microsoft.NET\Framework64\v4.0.30319\csc.exe') /nologo /target:library ('/out:'+(Join-Path $out 'execution\UpdateHandles.dll')) $cs
if($LASTEXITCODE -ne 0){throw 'Native fixture compilation failed'}
$run=Join-Path $out ('tests\native-'+[guid]::NewGuid().ToString('N'));[IO.Directory]::CreateDirectory($run)|Out-Null
Add-Type -Path (Join-Path $out 'execution\UpdateHandles.dll')
$rows=[Collections.Generic.List[object]]::new()
function Check([string]$Name,[scriptblock]$Body){try{& $Body;$rows.Add(@{name=$Name;pass=$true})}catch{$rows.Add(@{name=$Name;pass=$false;errorType=$_.Exception.GetType().FullName});throw}}
function MustReject([scriptblock]$Body){$rejected=$false;try{& $Body}catch{$rejected=$true};if(-not $rejected){throw 'expected refusal'}}
function Need([bool]$Value){if(-not $Value){throw 'check failed'}}
$file=Join-Path $run 'fixture.bin';[IO.File]::WriteAllText($file,'exact-fixture')
try {
 Check 'before: path hash permits subsequent replacement' {$old=(Get-FileHash -LiteralPath $file -Algorithm SHA256).Hash;[IO.File]::WriteAllText($file,'replacement');Need ($old -ne (Get-FileHash -LiteralPath $file -Algorithm SHA256).Hash);[IO.File]::WriteAllText($file,'exact-fixture')}
 $lease=[MuxCodeUpdateHandles+FileLease]::new($file,100)
 try {
  Check 'native held bytes match SHA256 and exact text' {Need ($lease.Hash($false) -eq (Get-FileHash -LiteralPath $file -Algorithm SHA256).Hash.ToLowerInvariant());Need ($lease.ExactText('exact-fixture'))}
  Check 'held file denies writer' {MustReject {[IO.File]::WriteAllText($file,'replacement')}}
  Check 'held file denies rename' {MustReject {[IO.File]::Move($file,$file+'.moved')}}
  Check 'held ancestor denies rename' {MustReject {[IO.Directory]::Move($run,$run+'-moved')}}
  Check 'held file remains unchanged' {Need ($lease.ExactText('exact-fixture'))}
 } finally {$lease.Dispose()}
 Check 'file handles released on dispose' {$h=[IO.File]::Open($file,'Open','ReadWrite','None');$h.Dispose()}
 foreach($bad in @('relative','\\server\share\file','D:\a\..\x','D:\a:b','D:\x\NUL','D:\x\a.','D:\x\SHORT~1')){Check ('reject alias '+$bad) {MustReject {[MuxCodeUpdateHandles]::Canonical($bad)}}}
 Check 'reject file over cap' {MustReject {$l=[MuxCodeUpdateHandles+FileLease]::new($file,1);$l.Dispose()}}
 $linked=Join-Path $run 'linked.bin';New-Item -ItemType HardLink -Path $linked -Target $file|Out-Null
 Check 'reject multiply linked bytes' {MustReject {$l=[MuxCodeUpdateHandles+FileLease]::new($linked,100);$l.Dispose()}}
 $actual=Join-Path $run 'actual';[IO.Directory]::CreateDirectory($actual)|Out-Null;[IO.File]::WriteAllText((Join-Path $actual 'x.bin'),'x')
 $junction=Join-Path $run 'junction';New-Item -ItemType Junction -Path $junction -Target $actual|Out-Null
 Check 'reject junction ancestor' {MustReject {$l=[MuxCodeUpdateHandles+FileLease]::new((Join-Path $junction 'x.bin'),100);$l.Dispose()}}
 $fixtureSource=Join-Path $run 'Fixture.cs';$fixtureExe=Join-Path $run 'TEST_ONLY_FIXTURE.exe'
 [IO.File]::WriteAllText($fixtureSource,'using System;using System.IO;using System.Threading;class Fixture{static int Main(string[] a){if(a.Length==1&&a[0]=="parent"){Thread.Sleep(8000);return 0;}if(a.Length==2&&a[0]=="--update"&&Directory.Exists(Path.Combine(Environment.CurrentDirectory,"TEST_ONLY_ALLOW_NATIVE_FIXTURE"))){File.AppendAllText(Path.Combine(Environment.CurrentDirectory,"TEST_ONLY_EXECUTED.txt"),"fixture-only\n");return 0;}return 9;}}')
 & 'C:\Windows\Microsoft.NET\Framework64\v4.0.30319\csc.exe' /nologo /target:exe (('/out:')+$fixtureExe) $fixtureSource
 if($LASTEXITCODE -ne 0){throw 'fixture compile'}
 $p=Start-Process -FilePath $fixtureExe -ArgumentList parent -WindowStyle Hidden -PassThru
 $ticks=$p.StartTime.ToUniversalTime().Ticks.ToString();$sid=[Security.Principal.WindowsIdentity]::GetCurrent().User.Value
 try {
  Check 'reject parent creation identity substitution' {MustReject {$l=[MuxCodeUpdateHandles+ParentLease]::new($p.Id,'1',$fixtureExe,$sid);$l.Dispose()}}
  Check 'reject parent executable substitution' {MustReject {$l=[MuxCodeUpdateHandles+ParentLease]::new($p.Id,$ticks,(Join-Path $run 'other.exe'),$sid);$l.Dispose()}}
  Check 'reject parent SID substitution' {MustReject {$l=[MuxCodeUpdateHandles+ParentLease]::new($p.Id,$ticks,$fixtureExe,'S-1-5-18');$l.Dispose()}}
  $parentLease=[MuxCodeUpdateHandles+ParentLease]::new($p.Id,$ticks,$fixtureExe,$sid)
  try {Check 'held real parent is not exited' {Need (-not $parentLease.Wait(0))};Check 'wait observes actual parent exit' {Need ($parentLease.Wait(12000))};Check 'same held process remains exited' {Need ($parentLease.Wait(0))}}finally{$parentLease.Dispose()}
 } finally {if(-not $p.HasExited){$p.WaitForExit(12000)|Out-Null};$p.Dispose()}
 Check 'partial constructor failure releases ancestor handles' {$h=[IO.File]::Open((Join-Path $actual 'x.bin'),'Open','ReadWrite','None');$h.Dispose()}
 $result=@{status='PASS';rows=$rows;checks=$rows.Count;fixtureRoot=$run;nativeSourceSha256=(Get-FileHash -LiteralPath (Join-Path $out 'execution\UpdateHandles.cs') -Algorithm SHA256).Hash.ToLowerInvariant();productionAuthority=$false;installerExecuted=$false}
}catch{$result=@{status='FAIL';rows=$rows;checks=$rows.Count;fixtureRoot=$run;failure=$_.Exception.Message};throw}finally{if($result){$result|ConvertTo-Json -Depth 6|Set-Content -LiteralPath (Join-Path $run 'RESULT.json') -Encoding UTF8;$result|ConvertTo-Json -Depth 6 -Compress}}
