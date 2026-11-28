import { WINDOWS_UPDATE_HANDLES_CS } from './windows-update-handles.js';
import * as fs from 'node:fs';
import * as path from 'node:path';
import { tmpdir } from 'node:os';
import { createHash, randomUUID } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { runUpdateNativeProcess } from './update-native-process.js';
import type { Readable } from 'node:stream';
import * as yauzl from 'yauzl';
import { DOMParser } from '@xmldom/xmldom';
import type { ManualUpdateAdapter, RestartInterlock, UpdateQualification } from './app-updates.js';
import type { InstalledUpdateNativeCapabilities } from './windows-manual-update-adapter.js';
import type { AuthenticatedUpdateMetadata } from './windows-update-workflow.js';
import { compareUpdateVersions, stableUpdateVersion } from './github-update-discovery.js';

/** MAIN admission must cover scheduled/background work as well as IPC. The quit
 * callback is memory-only, cleared on aborted shutdown, and committed only
 * after normal Phase A persistence. No future launch reads an apply instruction. */
export interface MainUpdateBarrier {
  actionable(): boolean;
  acquire(current: () => boolean): Promise<Pick<RestartInterlock, 'snapshot' | 'flush' | 'release'>>;
  requestQuit(commit: () => void): void;
}
/** Fixed local diagnostics only: no error text, paths, stderr or authority. */
export const WINDOWS_QUALIFICATION_PHASES = ['preflight','package-hash','archive','main-identity','final-acl','final-hash'] as const;
export const WINDOWS_QUALIFICATION_FAILURES = ['cancelled','deadline','acl','identity','integrity','refused'] as const;
type QualificationPhase = typeof WINDOWS_QUALIFICATION_PHASES[number];
type QualificationFailure = typeof WINDOWS_QUALIFICATION_FAILURES[number];
export type WindowsQualificationDiagnostic = `qualification-${QualificationPhase}` | `qualification-refused-${QualificationPhase}-${QualificationFailure}` | 'qualification-complete';
export interface WindowsUpdateNativeOptions {
  readonly identity: ManualUpdateAdapter['identity'];
  readonly installRoot: string;
  readonly directory: string;
  readonly ownerSid: string;
  readonly updaterSha256: string;
  readonly updaterCertificateSha256: string;
  /** Binary trust model. 'authenticode' verifies the pinned publisher
   * certificate on installed and extracted executables. 'ed25519-manifest'
   * binds unsigned FREE binaries by exact Ed25519-signed SHA-256 pins: the
   * installed executable by mainSha256, the packaged executable by the signed
   * descriptor's mainSha256 and the updater by updaterSha256. In manifest mode
   * updaterCertificateSha256 must be '0'*64 (unsigned updater, hash-pinned). */
  readonly publisherSignature?: 'authenticode' | 'ed25519-manifest';
  /** SHA-256 of the installed app-<version>\muxcode.exe; required when
   * publisherSignature is 'ed25519-manifest'. */
  readonly mainSha256?: string;
  /** Trusted installer-provisioned absolute Windows PowerShell executable.
   * Never PATH search, renderer input, profile data, or a shell command. */
  readonly powershellExecutable: string;
  readonly maxArtifactBytes: number;
  readonly barrier: MainUpdateBarrier;
  readonly reportQualification?: (code: WindowsQualificationDiagnostic) => void;
  /** Only the installed native factory supplies this. Production provisioning
   * requires it; the older launcher remains solely for explicit OS fixtures. */
  readonly protectedDispatch?: (request: ManualSquirrelLaunch, signedEnvelope: string) => void;
}
export interface WindowsFileInspection {
  readonly currentSid: string;
  readonly ownerSid: string;
  readonly protected: boolean;
  readonly rules: readonly { sid: string; allow: boolean; rights: number; inheritOnly?: boolean }[];
  readonly signature?: { status: string; type: string; certificateSha256: string; productName: string; originalFilename: string; productVersion: string };
  readonly parent?: { pid: number; startTicks: string; executable: string };
}
export interface ManualSquirrelLaunch {
  readonly parent: { pid: number; startTicks: string; executable: string; executableSha256: string };
  readonly updater: string;
  readonly updaterSha256: string;
  readonly updaterCertificateSha256: string;
  readonly file: string;
  readonly sha256: string;
  readonly bytes: number;
  readonly ownerSid: string;
  readonly installRoot: string;
  readonly directory: string;
  readonly executable: 'muxcode.exe';
  /** Manual restart relaunches immediately (true); the automatic
   * normal-shutdown apply does not, so the next normal launch runs the new
   * version (false). */
  readonly relaunch: boolean;
}
/** Explicit synthetic OS seam. Production uses the fixed PowerShell below. */
export interface WindowsUpdateOs {
  inspect(file: string, signature: boolean, parent: boolean): WindowsFileInspection;
  inspectMany?(requests: readonly WindowsInspectionRequest[]): readonly WindowsFileInspection[];
  inspectManyAsync?(requests: readonly WindowsInspectionRequest[]): Promise<readonly WindowsFileInspection[]>;
  launch(request: ManualSquirrelLaunch): void;
}
export interface WindowsInspectionRequest { readonly file: string; readonly signature: boolean; readonly parent: boolean }
const fail = (reason: string): never => { throw Error('WINDOWS_UPDATE_NATIVE: ' + reason); };
function qualificationFailure(error: unknown): QualificationFailure {
  // Exact fixed messages only. Unrecognized native/parser errors collapse to
  // refused; their message/code/stderr/path never becomes a diagnostic token.
  const value = error instanceof Error ? error.message : '';
  if (value === 'WINDOWS_UPDATE_NATIVE: stale-qualification') return 'cancelled';
  if (value === 'archive-deadline') return 'deadline';
  if (value === 'WINDOWS_UPDATE_NATIVE: unprotected-windows-acl') return 'acl';
  if (['publisher-signature','executable-product-identity','not-pe','not-amd64-pe'].some(code => value === 'WINDOWS_UPDATE_NATIVE: ' + code)) return 'identity';
  if (['package-hash','package-changed','package-executable-hash','file-replaced','file-changed','installed-executable-identity','updater-identity'].some(code => value === 'WINDOWS_UPDATE_NATIVE: ' + code)) return 'integrity';
  return 'refused';
}
const hashPin = (s: unknown): s is string => typeof s === 'string' && /^[a-f0-9]{64}$/.test(s);
const sid = (s: unknown): s is string => typeof s === 'string' && /^S-1-5-21-\d+-\d+-\d+-\d+$/.test(s);
const samePath = (a: string, b: string) => path.resolve(a).toLowerCase() === path.resolve(b).toLowerCase();
const permittedWriters = (owner: string) => new Set([owner,'S-1-5-18','S-1-5-32-544']);
// WriteData/AddFile, AppendData/AddSubdirectory, WriteEA, DeleteChild,
// WriteAttributes, Delete, WriteDACL, WriteOwner. Read/execute is not write.
const WRITE_RIGHTS = 2 | 4 | 16 | 64 | 256 | 65536 | 262144 | 524288;
export function assertWindowsUpdateAcl(value: WindowsFileInspection, owner: string, requireProtected = true): void {
  if (!sid(owner) || value.currentSid !== owner || !permittedWriters(owner).has(value.ownerSid) ||
      requireProtected && value.protected !== true || !Array.isArray(value.rules) || !value.rules.length ||
      value.rules.some(r => !Number.isSafeInteger(r.rights) || typeof r.sid !== 'string' || typeof r.allow !== 'boolean' ||
        r.allow && (r.rights & WRITE_RIGHTS) !== 0 && !permittedWriters(owner).has(r.sid))) fail('unprotected-windows-acl');
}
export function assertWindowsUpdateSignature(value: WindowsFileInspection, certificate: string, version?: string): void {
  const s = value.signature;
  if (!hashPin(certificate) || !s || s.status !== 'Valid' || s.type !== 'Authenticode' || s.certificateSha256 !== certificate) fail('publisher-signature');
  if (version !== undefined && (s!.productName !== 'MuxCode' || s!.originalFilename.toLowerCase() !== 'muxcode.exe' || s!.productVersion !== version)) fail('executable-product-identity');
}
/** Version-info product identity only, for ed25519-manifest mode where the
 * executable is unsigned and hash-pinned instead of certificate-pinned. */
export function assertWindowsUpdateIdentity(value: WindowsFileInspection, version: string): void {
  const s = value.signature;
  if (!s || s.productName !== 'MuxCode' || s.originalFilename.toLowerCase() !== 'muxcode.exe' || s.productVersion !== version) fail('executable-product-identity');
}
function physical(target: string, directory: boolean, systemHardlinks = false): fs.Stats {
  if (!path.isAbsolute(target) || target !== path.resolve(target) || /[\x00-\x1f]/.test(target)) fail('noncanonical-path');
  for (let cursor = target;; cursor = path.dirname(cursor)) {
    const stat = fs.lstatSync(cursor);
    if (stat.isSymbolicLink() || cursor !== target && !stat.isDirectory()) fail('linked-path');
    if (cursor === path.dirname(cursor)) break;
  }
  const s = fs.lstatSync(target);
  if (directory ? !s.isDirectory() : !s.isFile() || !systemHardlinks && s.nlink !== 1) fail('nonregular-file');
  return s;
}
function inside(root: string, file: string): void {
  const rel = path.relative(root,file);
  if (!rel || path.isAbsolute(rel) || rel === '..' || rel.startsWith('..'+path.sep)) fail('path-outside-boundary');
}
function hashFile(file: string, cap: number, algorithm = 'sha256'): { sha256: string; bytes: number } {
  const before = physical(file,false);
  if (before.size > cap) fail('file-size');
  const fd=fs.openSync(file,'r'), h=createHash(algorithm); let bytes=0;
  try {
    const opened=fs.fstatSync(fd);
    if(opened.ino!==before.ino||opened.dev!==before.dev||opened.nlink!==1)fail('file-replaced');
    const b=Buffer.alloc(64*1024);
    for(;;){const n=fs.readSync(fd,b,0,b.length,null);if(!n)break;bytes+=n;if(bytes>cap)fail('file-size');h.update(b.subarray(0,n));}
    const after=fs.fstatSync(fd),named=physical(file,false);
    if(after.size!==before.size||after.mtimeMs!==before.mtimeMs||after.ctimeMs!==before.ctimeMs||named.ino!==after.ino||named.dev!==after.dev||named.size!==after.size||named.mtimeMs!==after.mtimeMs||bytes!==after.size)fail('file-changed');
    return{sha256:h.digest('hex'),bytes};
  } finally {fs.closeSync(fd);}
}
function amd64(file: string): void {
  const fd=fs.openSync(file,'r');try{
    const dos=Buffer.alloc(64);if(fs.readSync(fd,dos,0,64,0)!==64||dos.readUInt16LE(0)!==0x5a4d)fail('not-pe');
    const at=dos.readUInt32LE(60),pe=Buffer.alloc(26);
    if(at<64||at>1024*1024||fs.readSync(fd,pe,0,26,at)!==26||pe.readUInt32LE(0)!==0x4550||pe.readUInt16LE(4)!==0x8664||pe.readUInt16LE(24)!==0x20b)fail('not-amd64-pe');
  }finally{fs.closeSync(fd);}
}

// No data is interpolated into either program. JSON is read from stdin. The
// process invocation has an explicit executable and argv with shell:false.
const INSPECT = String.raw`
$ErrorActionPreference='Stop'
$ProgressPreference='SilentlyContinue'
$r=[Console]::In.ReadToEnd()|ConvertFrom-Json
$item=Get-Item -LiteralPath $r.file -Force
if(($item.Attributes -band [IO.FileAttributes]::ReparsePoint)-ne 0){throw 'link'}
$acl=Get-Acl -LiteralPath $r.file
$rules=@($acl.GetAccessRules($true,$true,[Security.Principal.SecurityIdentifier])|ForEach-Object{@{sid=$_.IdentityReference.Value;allow=($_.AccessControlType -eq 'Allow');rights=[int64]$_.FileSystemRights;inheritOnly=(($_.PropagationFlags -band [Security.AccessControl.PropagationFlags]::InheritOnly) -ne 0)}})
$v=@{currentSid=[Security.Principal.WindowsIdentity]::GetCurrent().User.Value;ownerSid=$acl.GetOwner([Security.Principal.SecurityIdentifier]).Value;protected=$acl.AreAccessRulesProtected;rules=$rules}
if($r.signature){$s=Get-AuthenticodeSignature -LiteralPath $r.file;$cert='';if($s.SignerCertificate){$h=[Security.Cryptography.SHA256]::Create();try{$cert=([BitConverter]::ToString($h.ComputeHash($s.SignerCertificate.RawData))).Replace('-','').ToLowerInvariant()}finally{$h.Dispose()}};$v.signature=@{status=[string]$s.Status;type=[string]$s.SignatureType;certificateSha256=$cert;productName=[string]$item.VersionInfo.ProductName;originalFilename=[string]$item.VersionInfo.OriginalFilename;productVersion=[string]$item.VersionInfo.ProductVersion}}
if($r.parent){$p=Get-Process -Id $r.pid -ErrorAction Stop;$v.parent=@{pid=$p.Id;startTicks=[string]$p.StartTime.ToUniversalTime().Ticks;executable=$p.Path}}
$v|ConvertTo-Json -Depth 6 -Compress
`;
// Exactly the same inspection program, evaluated once per requested path inside
// one bounded process. Path/flag/result order is authenticated by the caller;
// this is a fresh operation-scoped response, never a time-based ACL cache.
const INSPECT_MANY = String.raw`
$ErrorActionPreference='Stop'
$ProgressPreference='SilentlyContinue'
$batch=[Console]::In.ReadToEnd()|ConvertFrom-Json
if(@($batch.requests).Count-lt1-or@($batch.requests).Count-gt64){throw 'inspection count'}
function Inspect-One($r){
${INSPECT.slice(INSPECT.indexOf('$item='), INSPECT.indexOf('$v|ConvertTo-Json'))}
return $v
}
$values=@(foreach($request in $batch.requests){
 if($request.file-isnot[string]-or$request.signature-isnot[bool]-or$request.parent-isnot[bool]){throw 'inspection request'}
 $r=@{file=$request.file;signature=$request.signature;parent=$request.parent;pid=$batch.pid}
 @{file=$r.file;signature=$r.signature;parent=$r.parent;inspection=(Inspect-One $r)}
})
@{values=$values}|ConvertTo-Json -Depth 8 -Compress
`;
export const WINDOWS_UPDATE_DISPATCH = String.raw`
$ErrorActionPreference='Stop'
$ProgressPreference='SilentlyContinue'
$r=[Text.Encoding]::UTF8.GetString([Convert]::FromBase64String($env:MUXCODE_UPDATE_DISPATCH_REQUEST))|ConvertFrom-Json
function Physical($p){$i=Get-Item -LiteralPath $p -Force;if(($i.Attributes -band [IO.FileAttributes]::ReparsePoint)-ne 0){throw 'link'};$d=$i.Directory;if($i.PSIsContainer){$d=$i};while($d){if(($d.Attributes -band [IO.FileAttributes]::ReparsePoint)-ne 0){throw 'linked ancestor'};$d=$d.Parent};return $i}
function Protected($p,$strict){$null=Physical $p;$a=Get-Acl -LiteralPath $p;$allowed=@($r.ownerSid,'S-1-5-18','S-1-5-32-544');if(($strict -and -not $a.AreAccessRulesProtected) -or $allowed -notcontains $a.GetOwner([Security.Principal.SecurityIdentifier]).Value){throw 'acl'};foreach($ace in $a.GetAccessRules($true,$true,[Security.Principal.SecurityIdentifier])){if($ace.AccessControlType -eq 'Allow' -and (([int64]$ace.FileSystemRights -band 852310)-ne 0) -and $allowed -notcontains $ace.IdentityReference.Value){throw 'acl writer'}}}
function Effective($p,$root){$at=[IO.Path]::GetFullPath($p);$bound=[IO.Path]::GetFullPath($root);if(-not $at.StartsWith($bound+'\',[StringComparison]::OrdinalIgnoreCase)){throw 'acl boundary'};while($at -ne $bound){Protected $at $false;$at=[IO.Path]::GetDirectoryName($at);if(-not $at){throw 'acl boundary'}};Protected $bound $true}
function Publisher($p){$s=Get-AuthenticodeSignature -LiteralPath $p;if($s.Status -ne 'Valid' -or $s.SignatureType -ne 'Authenticode' -or -not $s.SignerCertificate){throw 'signature'};$h=[Security.Cryptography.SHA256]::Create();try{$c=([BitConverter]::ToString($h.ComputeHash($s.SignerCertificate.RawData))).Replace('-','').ToLowerInvariant()}finally{$h.Dispose()};if($c -ne $r.updaterCertificateSha256){throw 'publisher'}}
if([Security.Principal.WindowsIdentity]::GetCurrent().User.Value -ne $r.ownerSid){throw 'owner'}
Add-Type -TypeDefinition @'
${WINDOWS_UPDATE_HANDLES_CS}
'@
$parentLease=$null;$mainLease=$null;$updaterLease=$null;$packageLease=$null;$commitLease=$null;$releaseLease=$null
try {
$parentLease=New-Object MuxCodeUpdateHandles+ParentLease([int]$r.parent.pid,[string]$r.parent.startTicks,[string]$r.parent.executable,[string]$r.ownerSid)
$mainLease=New-Object MuxCodeUpdateHandles+FileLease([string]$r.parent.executable,[long](512MB))
if($mainLease.Hash($false) -cne $r.parent.executableSha256){throw 'parent image hash'}
Protected $r.directory $true
if([IO.Path]::GetDirectoryName($r.ready) -ne $r.directory -or [IO.Path]::GetDirectoryName($r.commit) -ne $r.directory -or $r.nonce -cnotmatch '^[a-f0-9-]{36}$'){throw 'handshake'}
$readyPending=$r.ready+'.pending'
$ready=[IO.File]::Open($readyPending,[IO.FileMode]::CreateNew,[IO.FileAccess]::Write,[IO.FileShare]::None)
try{$b=[Text.Encoding]::ASCII.GetBytes($r.nonce);$ready.Write($b,0,$b.Length);$ready.Flush($true)}finally{$ready.Dispose()}
[IO.File]::Move($readyPending,$r.ready)
if(-not $parentLease.Wait(120000)){throw 'parent still running'}
$mainLease.Dispose();$mainLease=$null
Effective $r.commit $r.directory
$commitLease=New-Object MuxCodeUpdateHandles+FileLease([string]$r.commit,[long]36)
if(-not $commitLease.ExactText([string]$r.nonce)){throw 'uncommitted dispatch'}
Protected $r.installRoot $true;Protected $r.directory $true
Effective $r.directory $r.installRoot;Effective $r.updater $r.installRoot;Effective $r.file $r.directory
$updaterLease=New-Object MuxCodeUpdateHandles+FileLease([string]$r.updater,[long](64MB))
$packageLease=New-Object MuxCodeUpdateHandles+FileLease([string]$r.file,[long]$r.bytes)
if($packageLease.Length -ne $r.bytes -or $packageLease.Hash($false) -cne $r.sha256){throw 'package hash or size'}
if($updaterLease.Hash($false) -cne $r.updaterSha256){throw 'updater hash'}
if($r.updaterCertificateSha256 -ne '0000000000000000000000000000000000000000000000000000000000000000'){Publisher $r.updater}
$feed=[IO.Path]::GetDirectoryName($r.file)
$release=$packageLease.Hash($true).ToUpperInvariant()+' '+[IO.Path]::GetFileName($r.file)+' '+[string]$r.bytes+[Environment]::NewLine
$releasePath=[IO.Path]::Combine($feed,'RELEASES')
if(-not [IO.File]::Exists($releasePath)){$f=[IO.File]::Open($releasePath,[IO.FileMode]::CreateNew,[IO.FileAccess]::Write,[IO.FileShare]::None);try{$b=[Text.Encoding]::ASCII.GetBytes($release);$f.Write($b,0,$b.Length);$f.Flush($true)}finally{$f.Dispose()}}
$releaseLease=New-Object MuxCodeUpdateHandles+FileLease([string]$releasePath,[long]512)
if(-not $releaseLease.ExactText($release)){throw 'RELEASES record conflict'}
# Exclusive crash-persistent dispatch claim, NOT a protected anti-rollback witness.
# A crash after this claim requires a fresh authorized attempt; never reset it.
$claim=[IO.File]::Open($r.commit+'.consumed',[IO.FileMode]::CreateNew,[IO.FileAccess]::Write,[IO.FileShare]::None)
try{$b=[Text.Encoding]::ASCII.GetBytes($r.nonce);$claim.Write($b,0,$b.Length);$claim.Flush($true)}finally{$claim.Dispose()}
# Squirrel eef37460ae treats non-HTTP update targets as physical directories.
# A file: URI is not accepted by Directory.Exists in CheckForUpdatesImpl.
function Run($argument){$s=New-Object Diagnostics.ProcessStartInfo;$s.FileName=$r.updater;$s.Arguments=$argument;$s.WorkingDirectory=$r.installRoot;$s.UseShellExecute=$false;$s.CreateNoWindow=$true;$p=[Diagnostics.Process]::Start($s);if(-not $p.WaitForExit(120000)){$p.Kill();throw 'updater timeout'};if($p.ExitCode -ne 0){throw 'updater failed'}}
Run ('--update "'+$feed+'"')
if($r.relaunch){Run '--processStart muxcode.exe'}
} finally {foreach($lease in @($releaseLease,$commitLease,$packageLease,$updaterLease,$mainLease,$parentLease)){if($null -ne $lease){$lease.Dispose()}}}
`;
// Windows launches the hidden helper with its own console lifetime. MAIN waits
// only for the parent-handle handshake, never for installation or parent exit.
const START = String.raw`
$ErrorActionPreference='Stop'
$ProgressPreference='SilentlyContinue'
$r=[Text.Encoding]::UTF8.GetString([Convert]::FromBase64String($env:MUXCODE_UPDATE_DISPATCH_REQUEST))|ConvertFrom-Json
$p=Start-Process -FilePath $env:MUXCODE_UPDATE_POWERSHELL -ArgumentList @('-NoLogo','-NoProfile','-NonInteractive','-EncodedCommand',$env:MUXCODE_UPDATE_HELPER_PROGRAM) -WindowStyle Hidden -PassThru
try {
 $timer=[Diagnostics.Stopwatch]::StartNew()
 while(-not [IO.File]::Exists($r.ready)){$p.Refresh();if($p.HasExited -or $timer.ElapsedMilliseconds -ge 10000){throw 'helper-not-ready'};Start-Sleep -Milliseconds 20}
 $item=Get-Item -LiteralPath $r.ready -Force
 if(($item.Attributes -band [IO.FileAttributes]::ReparsePoint) -ne 0 -or $item.Length -ne 36 -or [IO.File]::ReadAllText($r.ready) -cne $r.nonce){throw 'helper-handshake'}
 $pidFile=[IO.File]::Open($r.ready+'.pid',[IO.FileMode]::CreateNew,[IO.FileAccess]::Write,[IO.FileShare]::None)
 try{$pidBytes=[Text.Encoding]::ASCII.GetBytes([string]$p.Id);$pidFile.Write($pidBytes,0,$pidBytes.Length);$pidFile.Flush($true)}finally{$pidFile.Dispose()}
 $f=[IO.File]::Open($r.commit,[IO.FileMode]::CreateNew,[IO.FileAccess]::Write,[IO.FileShare]::None)
 try{$b=[Text.Encoding]::ASCII.GetBytes($r.nonce);$f.Write($b,0,$b.Length);$f.Flush($true)}finally{$f.Dispose()}
} catch {try{if(-not $p.HasExited){$p.Kill()}}catch{};throw}
`;
export function createWindowsUpdateOs(powershellExecutable: string): WindowsUpdateOs {
  if(!path.isAbsolute(powershellExecutable)||!/[\\/]System32[\\/]WindowsPowerShell[\\/]v1\.0[\\/]powershell\.exe$/i.test(powershellExecutable))fail('system-powershell-path');
  const args=(program:string)=>['-NoLogo','-NoProfile','-NonInteractive','-EncodedCommand',Buffer.from(program,'utf16le').toString('base64')];
  const systemRoot=path.resolve(path.dirname(powershellExecutable),'../../..');
  // In particular do not inherit a PowerShell 7 / profile PSModulePath into
  // Windows PowerShell 5.1 or allow a user module to impersonate Get-Acl.
  const environment=(scratch:string):NodeJS.ProcessEnv=>({SystemRoot:systemRoot,windir:systemRoot,
    PATH:path.join(systemRoot,'System32'),PSModulePath:path.join(path.dirname(powershellExecutable),'Modules'),
    PSModuleAnalysisCachePath:'NUL',TEMP:scratch,TMP:scratch});
  // PowerShell's AppLocker startup check can create TEMP and its ancestors.
  // Use an existing local scratch directory, independent of the inspected path.
  const inspectionEnvironment=():NodeJS.ProcessEnv=>{
    const scratch=path.resolve(tmpdir());
    if(!/^[A-Za-z]:\\/.test(scratch))fail('inspection-scratch-path');
    physical(scratch,true);
    return environment(scratch);
  };
  const batchInput=(requests:readonly WindowsInspectionRequest[]):string=>{
    if(process.platform!=='win32'||requests.length<1||requests.length>64||requests.some(r=>
      !path.isAbsolute(r.file)||r.file.length>32767||typeof r.signature!=='boolean'||typeof r.parent!=='boolean'))fail('inspection-batch');
    physical(powershellExecutable,false,true);
    return JSON.stringify({requests,pid:process.pid});
  };
  const batchOutput=(raw:Buffer|string,requests:readonly WindowsInspectionRequest[]):readonly WindowsFileInspection[]=>{
    const result=JSON.parse(raw.toString().replace(/^\uFEFF/,''));
    if(!result||!Array.isArray(result.values)||result.values.length!==requests.length)fail('inspection-batch-response');
    return result.values.map((row:any,index:number)=>{
      const r=requests[index];
      if(!row||row.file!==r.file||row.signature!==r.signature||row.parent!==r.parent||!row.inspection)fail('inspection-batch-binding');
      return row.inspection as WindowsFileInspection;
    });
  };
  return {
    inspect(file,signature,parent){
      if(process.platform!=='win32')fail('windows-required');
      // Windows component servicing keeps genuine System32 binaries as WinSxS
      // hardlinks. Only this exact provisioned system executable permits them;
      // staged packages, installed app/updater and extracted files do not.
      physical(powershellExecutable,false,true);
      const raw=execFileSync(powershellExecutable,args(INSPECT),{input:JSON.stringify({file,signature,parent,pid:process.pid}),encoding:'utf8',timeout:15000,maxBuffer:128*1024,windowsHide:true,shell:false,env:inspectionEnvironment(),stdio:['pipe','pipe','pipe']});
      return JSON.parse(raw.replace(/^\uFEFF/,'')) as WindowsFileInspection;
    },
    inspectMany(requests){
      const snapshot=requests.map(r=>({...r})),input=batchInput(snapshot);
      const raw=execFileSync(powershellExecutable,args(INSPECT_MANY),{input,timeout:30000,maxBuffer:1024*1024,
        windowsHide:true,shell:false,env:inspectionEnvironment(),stdio:['pipe','pipe','pipe']});
      return batchOutput(raw,snapshot);
    },
    async inspectManyAsync(requests){
      const snapshot=requests.map(r=>({...r})),input=batchInput(snapshot);
      const raw=await runUpdateNativeProcess(powershellExecutable,args(INSPECT_MANY),{input,timeout:30000,maxBuffer:1024*1024,
        env:inspectionEnvironment()});
      return batchOutput(raw,snapshot);
    },
    launch(request){
      if(process.platform!=='win32')fail('windows-required');physical(powershellExecutable,false,true);
      // Acquire the exact parent handle before MAIN can exit. Otherwise a
      // fast shutdown can beat PowerShell startup and silently lose the apply.
      const nonce=randomUUID(),ready=path.join(request.directory,'.dispatch-'+nonce+'.ready'),commit=path.join(request.directory,'.dispatch-'+nonce+'.commit');
      const payload=Buffer.from(JSON.stringify({...request,nonce,ready,commit})).toString('base64');
      execFileSync(powershellExecutable,args(START),{stdio:['ignore','ignore','pipe'],windowsHide:true,shell:false,timeout:15000,
        env:{...environment(request.directory),MUXCODE_UPDATE_DISPATCH_REQUEST:payload,MUXCODE_UPDATE_POWERSHELL:powershellExecutable,MUXCODE_UPDATE_HELPER_PROGRAM:Buffer.from(WINDOWS_UPDATE_DISPATCH,'utf16le').toString('base64')}});
    },
  };
}
function entryName(raw:string):string {
  if(!raw||raw.length>1024||/[\\\x00-\x1f\x7f:%]/.test(raw)||raw.normalize('NFC')!==raw||raw.split('/').some(s=>!s||s==='.'||s==='..'||/[ .]$|[<>"|?*~]/.test(s)||/^(con|prn|aux|nul|com[1-9]|lpt[1-9])(?:\.|$)/i.test(s)))fail('archive-path');
  if(/(?:^|\/)(?:user-?data|profiles?|conversations?|credentials?|auth\.json|tokens?\.json|\.env|\.ssh|\.codex|\.muse)(?:\/|$)/i.test(raw)||/\.(?:db|sqlite|pfx|p12|key|pem)$/i.test(raw))fail('archive-private-material');
  return raw;
}
function nuspec(bytes:Buffer,version:string):void {
  const xml=new TextDecoder('utf-8',{fatal:true}).decode(bytes);if(/<!DOCTYPE|<!ENTITY/i.test(xml))fail('nuspec-entities');
  let invalid=false;const d=new DOMParser({onError:()=>{invalid=true;}}).parseFromString(xml,'text/xml');
  if(invalid||d.documentElement?.tagName!=='package')fail('nuspec-xml');
  const metadata=d.getElementsByTagName('metadata');if(metadata.length!==1||metadata[0].parentNode!==d.documentElement)fail('nuspec-scope');
  for(const [name,expected] of [['id','muse_code_desktop_windows'],['version',version]]){
    const nodes=d.getElementsByTagName(name);if(nodes.length!==1||nodes[0].parentNode!==metadata[0]||nodes[0].childNodes.length!==1||nodes[0].firstChild?.nodeType!==3||nodes[0].textContent!==expected)fail('nuspec-identity');
  }
  if(d.getElementsByTagName('dependency').length)fail('nuspec-dependency');
}
/** Read every entry with bounded expansion and strict paths. Trust comes from
 * the independently authenticated SHA256 of the entire package and pinned main
 * executable publisher. This is not a self-derived source inventory proof. */
async function inspectPackage(file:string,version:string,check:()=>void,verify:(file:string)=>void|Promise<void>,observe?:(name:string,chunk:Buffer)=>void,temporaryRoot?:string,chunkCheck:()=>void=check):Promise<void>{
  check();const dir=path.join(temporaryRoot??path.dirname(file),'native-check-'+randomUUID());fs.mkdirSync(dir,{mode:0o700});
  const exe=path.join(dir,'muxcode.exe');let zip:yauzl.ZipFile|undefined,fd:number|undefined;
  try{
    zip=await new Promise<yauzl.ZipFile>((ok,no)=>yauzl.open(file,{lazyEntries:true,strictFileNames:true,validateEntrySizes:true,autoClose:false},(e,z)=>e||!z?no(e??Error('zip missing')):ok(z)));
    const z=zip,seen=new Set<string>(),filesSeen=new Set<string>(),ancestorNames=new Set<string>();let expanded=0,count=0,finished=false,mainVerified=false;
    const chunkGuard=()=>{if(finished)fail('archive-no-longer-active');chunkCheck();};
    await new Promise<void>((ok,no)=>{
      const timer=setTimeout(()=>done(Error('archive-deadline')),120000);timer.unref();
      const done=(error?:unknown)=>{if(finished)return;finished=true;clearTimeout(timer);error?no(error):ok();};
      z.on('error',done);z.on('close',()=>{if(!finished)done(Error('archive-premature-close'));});z.on('end',()=>done());
      z.on('entry',(e:yauzl.Entry)=>{void(async()=>{
        check();const directory=e.fileName.endsWith('/'),base=entryName(directory?e.fileName.slice(0,-1):e.fileName),name=base+(directory?'/':''),key=base.toLowerCase();
        if(++count>20000||seen.has(key)||(e.generalPurposeBitFlag&1)!==0||![0,8].includes(e.compressionMethod)||((e.externalFileAttributes>>>16)&0o170000)===0o120000||!Number.isSafeInteger(e.uncompressedSize)||e.uncompressedSize<0||(expanded+=e.uncompressedSize)>4*1024**3||e.uncompressedSize/Math.max(1,e.compressedSize)>1000)fail('archive-entry-policy');
        seen.add(key);
        if(directory?e.uncompressedSize!==0:ancestorNames.has(key))fail('archive-directory-conflict');
        if(!directory)filesSeen.add(key);
        for(let at=key.lastIndexOf('/');at>0;at=key.lastIndexOf('/',at-1)){const ancestor=key.slice(0,at);if(filesSeen.has(ancestor))fail('archive-file-ancestor');ancestorNames.add(ancestor);}
        const manifest=name==='muse_code_desktop_windows.nuspec',main=name==='lib/net45/muxcode.exe';
        if(/_ExecutionStub\.exe/i.test(name)&&name!=='lib/net45/muxcode_ExecutionStub.exe')fail('archive-unexpected-execution-stub');
        const wrapperDirectory=directory&&['lib/','_rels/','package/','package/services/','package/services/metadata/','package/services/metadata/core-properties/'].includes(name);
        if(!wrapperDirectory&&!name.startsWith('lib/net45/')&&!manifest&&name!=='[Content_Types].xml'&&name!=='_rels/.rels'&&!/^package\/services\/metadata\/core-properties\/[a-f0-9]+\.psmdcp$/.test(name))fail('archive-root-entry');
        if(manifest&&e.uncompressedSize>65536||main&&e.uncompressedSize>512*1024**2)fail('archive-special-size');
        if(main)fd=fs.openSync(exe,'wx',0o600);
        const stream=await new Promise<Readable>((resolve,reject)=>z.openReadStream(e,(error,s)=>error||!s?reject(error??Error('stream missing')):resolve(s)));
        const chunks:Buffer[]=[];let bytes=0,ended=false;
        await new Promise<void>((resolve,reject)=>{
          stream.on('error',reject);stream.on('close',()=>{if(!ended)reject(Error('entry-premature-close'));});
          stream.on('data',(chunk:Buffer)=>{try{chunkGuard();bytes+=chunk.length;if(bytes>e.uncompressedSize)fail('entry-oversize');observe?.(name,chunk);if(manifest)chunks.push(chunk);if(main&&fd!==undefined){let offset=0;while(offset<chunk.length){chunkGuard();const n=fs.writeSync(fd,chunk,offset,chunk.length-offset);if(!n)fail('entry-short-write');offset+=n;}}}catch(error){reject(error);stream.destroy?.();}});
          stream.on('end',()=>{ended=true;resolve();});
        });
        check();if(bytes!==e.uncompressedSize)fail('entry-short-read');if(bytes===0)observe?.(name,Buffer.alloc(0));if(manifest)nuspec(Buffer.concat(chunks),version);
        if(main&&fd!==undefined){fs.fsyncSync(fd);fs.closeSync(fd);fd=undefined;amd64(exe);await verify(exe);check();mainVerified=true;}
        check();if(!finished)z.readEntry();
      })().catch(done);});z.readEntry();
    });
    for(const name of ['muse_code_desktop_windows.nuspec','lib/net45/muxcode.exe','lib/net45/muxcode_ExecutionStub.exe','lib/net45/resources/app.asar'])if(!filesSeen.has(name.toLowerCase()))fail('archive-required-file');
    if(!mainVerified)fail('archive-main-not-verified');check();
  }finally{
    if(fd!==undefined)fs.closeSync(fd);zip?.close();
    if(fs.existsSync(exe)){physical(exe,false);fs.unlinkSync(exe);}physical(dir,true);if(fs.readdirSync(dir).length)fail('unexpected-validation-file');fs.rmdirSync(dir);
  }
}

/** Squirrel2.0.1 --updateSelf writes this one non-executable runtime log
 * beside its own app-version image. It is not package content or authority.
 * The native caller still holds every installed file against active writers. */
function permittedSquirrelUpdateSelfLog(relative:string,file:string):boolean {
  if(relative!=='Squirrel-UpdateSelf.log')return false;
  const before=physical(file,false);if(before.size<=0||before.size>128*1024)fail('authority-runtime-log-size');
  const fd=fs.openSync(file,'r');try{
    const opened=fs.fstatSync(fd);if(opened.ino!==before.ino||opened.dev!==before.dev||opened.nlink!==1)fail('authority-runtime-log-changed');
    const bytes=Buffer.alloc(before.size);let at=0;while(at<bytes.length){const n=fs.readSync(fd,bytes,at,bytes.length-at,null);if(!n)fail('authority-runtime-log-changed');at+=n;}
    const after=fs.fstatSync(fd),named=physical(file,false);
    if(after.ino!==opened.ino||after.dev!==opened.dev||after.nlink!==1||after.size!==before.size||after.mtimeMs!==before.mtimeMs||after.ctimeMs!==before.ctimeMs||named.ino!==after.ino||named.dev!==after.dev||named.size!==after.size||named.mtimeMs!==after.mtimeMs)fail('authority-runtime-log-changed');
    if(bytes.includes(0))fail('authority-runtime-log-content');
    try{new TextDecoder('utf-8',{fatal:true}).decode(bytes);}catch{fail('authority-runtime-log-content');}
    return true;
  }finally{fs.closeSync(fd);}
}

/** The native authority holds the complete signed package while this exact
 * parser derives the next ASAR identity. It never trusts installed bytes to
 * supply their own expected digest, and executes none of the archive contents. */
export async function inspectAuthorityPackage(file:string,version:string,expectedMainSha256:string,installedRoot?:string,updaterSha256?:string,temporaryRoot?:string,requireRuntimeUpdater=false):Promise<{asarSha256:string;installedFiles?:number;runtimeUpdaterSha256?:string}> {
  if(!hashPin(expectedMainSha256))fail('authority-main-pin');
  const asar=createHash('sha256');let asarBytes=0;
  const updater=createHash('sha256');let updaterBytes=0;
  const files=new Map<string,{hash:ReturnType<typeof createHash>;bytes:number}>();
  await inspectPackage(file,version,()=>{},main=>{if(hashFile(main,512*1024**2).sha256!==expectedMainSha256)fail('authority-package-main');},
    (name,chunk)=>{
      if(name==='lib/net45/resources/app.asar'){asarBytes+=chunk.length;asar.update(chunk);}
      if(requireRuntimeUpdater&&name==='lib/net45/squirrel.exe'){
        updaterBytes+=chunk.length;
        if(updaterBytes>3*1024**2)fail('authority-package-updater-size');
        updater.update(chunk);
      }
      if(installedRoot&&name.startsWith('lib/net45/')&&!name.endsWith('/')){
        let row=files.get(name);if(!row){row={hash:createHash('sha256'),bytes:0};files.set(name,row);}row.hash.update(chunk);row.bytes+=chunk.length;
      }
    },temporaryRoot);
  if(!asarBytes)fail('authority-package-asar');
  const runtimeUpdaterSha256=requireRuntimeUpdater?updater.digest('hex'):undefined;
  if(requireRuntimeUpdater&&(!updaterBytes||!hashPin(updaterSha256)||runtimeUpdaterSha256!==updaterSha256))fail('authority-package-updater-pin');
  if(installedRoot){
    physical(installedRoot,true);
    const stub='lib/net45/muxcode_ExecutionStub.exe';
    for(const [name,row] of files){const target=name===stub?path.join(path.dirname(installedRoot),'muxcode.exe'):path.join(installedRoot,...name.slice('lib/net45/'.length).split('/'));inside(name===stub?path.dirname(installedRoot):installedRoot,target);const actual=hashFile(target,4*1024**3);if(actual.bytes!==row.bytes||actual.sha256!==row.hash.digest('hex'))fail('authority-installed-payload');}
    const expected=new Set([...files.keys()].filter(name=>name!==stub).map(name=>name.slice('lib/net45/'.length).toLowerCase()));let count=0;
    const walk=(at:string,relative:string):void=>{for(const name of fs.readdirSync(at)){if(++count>20000)fail('authority-installed-entry-cap');const target=path.join(at,name),next=relative?relative+'/'+name:name,stat=fs.lstatSync(target);if(stat.isSymbolicLink())fail('authority-installed-link');if(stat.isDirectory())walk(target,next);else if(!stat.isFile()||stat.nlink!==1)fail('authority-installed-file');else if(!expected.has(next.toLowerCase())&&(next!=='squirrel.exe'||!hashPin(updaterSha256)||hashFile(target,64*1024**2).sha256!==updaterSha256)&&!permittedSquirrelUpdateSelfLog(next,target))fail('authority-installed-unexpected-file');}};
    walk(installedRoot,'');
  }
  return{asarSha256:asar.digest('hex'),...(installedRoot?{installedFiles:files.size}:{}),...(runtimeUpdaterSha256?{runtimeUpdaterSha256}:{})};
}

export function createWindowsUpdateNative(options:WindowsUpdateNativeOptions, injectedOs?:WindowsUpdateOs):InstalledUpdateNativeCapabilities {
  return buildWindowsUpdateNative(options, injectedOs);
}
type Inspect = WindowsUpdateOs['inspect'];
function inspectionKey(file: string, signature: boolean, parent: boolean): string { return JSON.stringify([file,signature,parent]); }
async function observations(os: WindowsUpdateOs, requests: WindowsInspectionRequest[]): Promise<Inspect> {
  if (!os.inspectManyAsync) fail('async-inspection-unavailable');
  const unique = [...new Map(requests.map(r => [inspectionKey(r.file,r.signature,r.parent),r])).values()];
  const values = await os.inspectManyAsync!(unique);
  if (values.length !== unique.length) fail('async-inspection-count');
  const map = new Map(unique.map((r,i) => [inspectionKey(r.file,r.signature,r.parent),values[i]]));
  return (file,signature,parent) => map.get(inspectionKey(file,signature,parent)) ?? fail('async-inspection-missing');
}
function aclRequests(file: string, root: string): WindowsInspectionRequest[] {
  inside(root,file); const result: WindowsInspectionRequest[] = [];
  for(let at=file;!samePath(at,root);at=path.dirname(at)) result.push({file:at,signature:false,parent:false});
  return result;
}
export async function createWindowsUpdateNativeAsync(options: WindowsUpdateNativeOptions): Promise<InstalledUpdateNativeCapabilities> {
  const os = createWindowsUpdateOs(options.powershellExecutable);
  const main=path.join(options.installRoot,'app-'+options.identity.version,'muxcode.exe'),updater=path.join(options.installRoot,'Update.exe');
  const initial = await observations(os, [
    {file:options.directory,signature:false,parent:false},{file:options.installRoot,signature:false,parent:false},
    ...aclRequests(options.directory,options.installRoot),...aclRequests(main,options.installRoot),...aclRequests(updater,options.installRoot),
    {file:main,signature:true,parent:false},...(options.publisherSignature==='ed25519-manifest'?[]:[{file:updater,signature:true,parent:false}]),
  ]);
  return buildWindowsUpdateNative(options, undefined, {os,initial});
}
function buildWindowsUpdateNative(options:WindowsUpdateNativeOptions, injectedOs?:WindowsUpdateOs,
  asynchronous?: {os:WindowsUpdateOs;initial:Inspect}):InstalledUpdateNativeCapabilities {
  const o={...options,identity:Object.freeze({...options.identity})},i=o.identity,barrier=o.barrier;
  const mode=o.publisherSignature??'authenticode';
  if(!i||i.installed!==true||i.packageId!=='muse_code_desktop_windows'||i.arch!=='x64'||i.platform!=='win32'||i.channel!=='stable'||!stableUpdateVersion(i.version)||!hashPin(i.certificateSha256)||!sid(o.ownerSid)||!hashPin(o.updaterSha256)||!hashPin(o.updaterCertificateSha256)||!Number.isSafeInteger(o.maxArtifactBytes)||o.maxArtifactBytes<=0||o.maxArtifactBytes>2*1024**3||!barrier||typeof barrier.acquire!=='function'||typeof barrier.requestQuit!=='function'||typeof barrier.actionable!=='function')fail('configuration');
  if(mode!=='authenticode'&&mode!=='ed25519-manifest')fail('configuration');
  if(mode==='ed25519-manifest'&&(!hashPin(o.mainSha256)||o.updaterCertificateSha256!=='0'.repeat(64)))fail('configuration');
  if(mode==='authenticode'&&o.updaterCertificateSha256==='0'.repeat(64))fail('configuration');
  physical(o.installRoot,true);physical(o.directory,true);inside(o.installRoot,o.directory);
  if(/["\r\n]/.test(o.directory)||/["\r\n]/.test(o.installRoot))fail('command-path');
  const main=path.join(o.installRoot,'app-'+i.version,'muxcode.exe'),updater=path.join(o.installRoot,'Update.exe'),os=asynchronous?.os??injectedOs??createWindowsUpdateOs(o.powershellExecutable);
  const effective=(file:string,root:string,inspect:Inspect=os.inspect)=>{inside(root,file);for(let at=file;!samePath(at,root);at=path.dirname(at))assertWindowsUpdateAcl(inspect(at,false,false),o.ownerSid,false);};
  const protection=(inspect:Inspect=os.inspect)=>{physical(o.directory,true);physical(o.installRoot,true);assertWindowsUpdateAcl(inspect(o.directory,false,false),o.ownerSid);assertWindowsUpdateAcl(inspect(o.installRoot,false,false),o.ownerSid);effective(o.directory,o.installRoot,inspect);};
  const identity=(inspect:Inspect=os.inspect)=>{physical(main,false);effective(main,o.installRoot,inspect);amd64(main);
    if(mode==='ed25519-manifest'){assertWindowsUpdateIdentity(inspect(main,true,false),i.version);if(hashFile(main,o.maxArtifactBytes).sha256!==o.mainSha256)fail('installed-executable-identity');}
    else assertWindowsUpdateSignature(inspect(main,true,false),i.certificateSha256,i.version);
    physical(updater,false);effective(updater,o.installRoot,inspect);if(hashFile(updater,64*1024**2).sha256!==o.updaterSha256)fail('updater-identity');
    if(mode!=='ed25519-manifest')assertWindowsUpdateSignature(inspect(updater,true,false),o.updaterCertificateSha256);};
  protection(asynchronous?.initial);identity(asynchronous?.initial);
  const protectionRequests = [{file:o.directory,signature:false,parent:false},{file:o.installRoot,signature:false,parent:false},...aclRequests(o.directory,o.installRoot)];
  const inspectPhase = async (extra: WindowsInspectionRequest[] = []): Promise<Inspect> => {
    const inspect = asynchronous ? await observations(os,[...protectionRequests,...extra]) : os.inspect;
    protection(inspect); return inspect;
  };
  const originalMain=physical(main,false),originalUpdater=physical(updater,false);
  const intact=()=>{try{const m=physical(main,false),u=physical(updater,false);return m.ino===originalMain.ino&&m.dev===originalMain.dev&&m.size===originalMain.size&&m.mtimeMs===originalMain.mtimeMs&&u.ino===originalUpdater.ino&&u.size===originalUpdater.size&&u.mtimeMs===originalUpdater.mtimeMs;}catch{return false;}};
  const live=()=>barrier.actionable()&&intact();
  return{
    actionable:live,
    assertProtectedDirectory(directory){if(!samePath(directory,o.directory))fail('wrong-staging-directory');protection();},
    ...(asynchronous ? { assertProtectedDirectoryAsync: async (directory: string) => {
      if(!samePath(directory,o.directory))fail('wrong-staging-directory'); await inspectPhase();
    } } : {}),
    async qualifyPackage(file,receipt:AuthenticatedUpdateMetadata,current,lease){
      let phase: QualificationPhase = 'preflight';
      const report=(code:WindowsQualificationDiagnostic)=>{try{o.reportQualification?.(code);}catch{}};
      const enter=(value:QualificationPhase)=>{phase=value;report(`qualification-${value}`);};
      // The optional lease is cheap cancellation, never a cached physical/ACL
      // observation. Older callers keep the full current+live check per chunk.
      const check=()=>{if(!current()||lease&&!lease()||!live())fail('stale-qualification');};
      const chunkCheck=lease?()=>{if(!lease()||!barrier.actionable())fail('stale-qualification');}:check;
      try{
        enter('preflight');
        const d=structuredClone(receipt.descriptor);
        check();inside(o.directory,file);physical(file,false);
        const beforeInspection = await inspectPhase(aclRequests(file,o.directory)); check();effective(file,o.directory,beforeInspection);
        if(!receipt.ok||d.packageId!==i.packageId||d.platform!==i.platform||d.arch!==i.arch||d.channel!==i.channel||!stableUpdateVersion(d.version)||compareUpdateVersions(d.version,i.version)<=0||!hashPin(d.sha256)||!hashPin(d.mainSha256)||path.basename(file)!==`${i.packageId}-${d.version}-full.nupkg`||!Number.isSafeInteger(d.artifactBytes)||d.artifactBytes<=0||d.artifactBytes>o.maxArtifactBytes)fail('package-identity');
        enter('package-hash');check();
        const before=hashFile(file,o.maxArtifactBytes);if(before.sha256!==d.sha256||before.bytes!==d.artifactBytes)fail('package-hash');check();
        enter('archive');
        await inspectPackage(file,d.version,check,async exe=>{
          enter('main-identity');check();
          const inspect=await inspectPhase([...aclRequests(exe,o.directory),{file:exe,signature:true,parent:false}]);check();effective(exe,o.directory,inspect);
          if(mode==='ed25519-manifest'){assertWindowsUpdateIdentity(inspect(exe,true,false),d.version);if(hashFile(exe,512*1024**2).sha256!==d.mainSha256)fail('package-executable-hash');}
          else assertWindowsUpdateSignature(inspect(exe,true,false),i.certificateSha256,d.version);
          check();enter('archive');
        },undefined,undefined,chunkCheck);
        enter('final-acl');check();
        const afterInspection=await inspectPhase(aclRequests(file,o.directory));check();effective(file,o.directory,afterInspection);
        enter('final-hash');check();
        const after=hashFile(file,o.maxArtifactBytes);if(after.sha256!==d.sha256||after.bytes!==d.artifactBytes)fail('package-changed');check();
        report('qualification-complete');
        return Object.freeze({sha256:d.sha256,version:d.version,certificateSha256:i.certificateSha256,packageId:i.packageId,platform:i.platform,arch:i.arch,channel:i.channel});
      }catch(error){report(`qualification-refused-${phase}-${qualificationFailure(error)}`);throw error;}
    },
    acquireRestartLock:current=>barrier.acquire(current),
    /** Physical install liveness for the committed shutdown boundary, where the
     * MAIN admission/actionable gate has legitimately ended. */
    closingActionable:intact,
    dispatchManualInstall(file,q:UpdateQualification,current,finalAuthorization){
      const ready = (inspect?: Inspect) => {
        const commit=dispatchRequest(file,q,current,live,true,inspect).commit;
        if(!current()||!live())fail('stale-dispatch');
        barrier.requestQuit(()=>{finalAuthorization?.();commit();});
      };
      if(!asynchronous) return ready();
      return observations(os,[...protectionRequests,...aclRequests(main,o.installRoot),...aclRequests(updater,o.installRoot),
        ...aclRequests(file,o.directory),{file:main,signature:true,parent:false},{file:main,signature:false,parent:true},
        ...(mode==='ed25519-manifest'?[]:[{file:updater,signature:true,parent:false}]),
      ]).then(ready);
    },
    /** Automatic-path apply at the normal-shutdown commit point. The returned
     * closure performs the exact same final physical/identity/hash
     * revalidation as the manual restart commit before dispatching the pinned
     * helper; relaunch is false so the next normal launch runs the update. */
    prepareExitInstall(file,q:UpdateQualification,current){
      return dispatchRequest(file,q,current,intact,false).commit;
    },
  };
  function dispatchRequest(file:string,q:UpdateQualification,current:()=>boolean,alive:()=>boolean,relaunch:boolean,inspect:Inspect=os.inspect){
    if(!current()||!alive())fail('stale-dispatch');protection(inspect);identity(inspect);inside(o.directory,file);effective(file,o.directory,inspect);
    if(q.certificateSha256!==i.certificateSha256||q.packageId!==i.packageId||q.platform!==i.platform||q.arch!==i.arch||q.channel!==i.channel||!stableUpdateVersion(q.version)||compareUpdateVersions(q.version,i.version)<=0||path.basename(file)!==`${i.packageId}-${q.version}-full.nupkg`)fail('dispatch-identity');
    const found=hashFile(file,o.maxArtifactBytes);if(found.sha256!==q.sha256)fail('dispatch-hash');
    const parent=inspect(main,false,true).parent;
    if(!parent)throw Error('WINDOWS_UPDATE_NATIVE: parent-identity');
    if(parent.pid!==process.pid||!/^\d{1,24}$/.test(parent.startTicks)||!samePath(parent.executable,main))fail('parent-identity');
    const request:ManualSquirrelLaunch=Object.freeze({parent:{...parent,executableSha256:hashFile(main,512*1024**2).sha256},updater,updaterSha256:o.updaterSha256,updaterCertificateSha256:o.updaterCertificateSha256,file,sha256:q.sha256,bytes:found.bytes,ownerSid:o.ownerSid,installRoot:o.installRoot,directory:o.directory,executable:'muxcode.exe',relaunch});
    if(!current()||!alive())fail('stale-dispatch');
    let used=false;
    return Object.freeze({request,commit:()=>{
      if(used)fail('commit-consumed');used=true;protection();identity();effective(file,o.directory);
      const actual=hashFile(file,o.maxArtifactBytes);if(actual.sha256!==request.sha256||actual.bytes!==request.bytes)fail('commit-package-changed');
      if(o.protectedDispatch){
        const receiptFile=path.join(path.dirname(file),'prepared.json');physical(receiptFile,false);effective(receiptFile,o.directory);
        if(fs.statSync(receiptFile).size>24576)fail('commit-receipt-size');
        const record=JSON.parse(fs.readFileSync(receiptFile,'utf8'));
        if(typeof record.signedEnvelope!=='string'||Buffer.byteLength(record.signedEnvelope)>16384)fail('commit-signed-envelope-missing');
        o.protectedDispatch(request,record.signedEnvelope);
      }else{
        if(!injectedOs)fail('protected-dispatch-unconfigured');
        os.launch(request);
      }
    }});
  }
}
