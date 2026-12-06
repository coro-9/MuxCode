import { isQualifiedNativeUpdateTrust, openQualifiedWindowsUpdateTrust, openQualifiedWindowsUpdateTrustAsync, type QualifiedNativeUpdateTrust } from './update-trust-client.js';
import { publisherIdentitySha256 } from './github-update-discovery.js';
import * as fs from 'node:fs';
import * as path from 'node:path';
import { createHash, createPublicKey } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { runUpdateNativeProcess } from './update-native-process.js';
import { GITHUB_UPDATE_SOURCE } from './publisher-update-config.js';
import { stableUpdateVersion, compareUpdateVersions } from './github-update-discovery.js';
import { installedUpdateBinding } from './installed-update-binding.js';
import type { UpdateLedgerWitness } from './update-security-ledger.js';
import { createWindowsUpdateOs, assertWindowsUpdateAcl, assertWindowsUpdateSignature, type WindowsFileInspection } from './windows-update-native.js';
import type { WindowsInstalledUpdateProvisioning } from './installed-update-runtime.js';
import type { ManualUpdateAdapter } from './app-updates.js';
import type { AuthorityStartupPhase } from './windows-protected-update-authority.js';
import { UpdateAuthorityReadUnavailable } from './update-authority-read-error.js';

// Exact branded binary pin, usable only under explicitly approved manifest mode.
export const MUXCODE_UPDATE_EXE_SHA256 = '0ae2c4de192bf40cc623d59f52b6b2f57f2792a7f7aa7085487dcf31f1f41270';
export interface InstalledUpdateEnvironment {
  readonly platform: string; readonly execPath: string; readonly isPackaged: boolean;
  readonly version: string; readonly powershellExecutable: string; readonly systemRoot: string;
  /** Fixed local diagnostic codes only; never an input to trust decisions. */
  readonly reportPhase?: (phase: 'eligibility' | 'authority' | 'installation-binding' | 'installed-acl' | 'installed-hashes' | 'staging' | 'protected-observation' | StagingDiagnosticPhase | AuthorityStartupPhase) => void;
}
export interface InstalledProvisioningIo {
  inspect(file: string, signature: boolean, parent: boolean): WindowsFileInspection;
  provisionProtected(directory: string, ownerSid: string): void;
  hashFile(file: string, cap: number): { sha256: string; bytes: number };
}
/** Qualified MAIN capabilities from the separately reviewed owner installer.
 * No clock, witness or binary authority is inferred from the current user's
 * profile, registry, running file, environment or network metadata. A local
 * HKCU witness alone cannot satisfy rollback of an entire Windows profile.
 * Authenticode remains the default; unsigned mode requires explicit authority.
 */
export interface QualifiedInstalledUpdateTrust {
  /** No native qualified provider exists yet. Legacy callbacks alone cannot enable production. */
  readonly security?: QualifiedNativeUpdateTrust;
  readonly installationId: string;
  readonly publisherSignature?: 'authenticode' | 'ed25519-manifest';
  readonly updaterSha256: string; readonly updaterCertificateSha256: string;
  readonly mainSha256?: string;
  readonly clock: () => number;
  readonly witness: UpdateLedgerWitness;
  readonly allowInitialize: boolean;
}
const STAGING_STEPS = ['path','ancestors','existing-directory','create-directory','owner-check','set-acl','readback'] as const;
const STAGING_REASONS = ['access-denied','privilege-not-held','command-unavailable','refused'] as const;
type StagingFailureCode = `${typeof STAGING_STEPS[number]}-${typeof STAGING_REASONS[number]}`;
type StagingDiagnosticPhase = `staging-refused-${StagingFailureCode}` | 'staging-native-refused' | 'staging-binding-refused';
const STAGING_FAILURE_CODES = STAGING_STEPS.flatMap(step => STAGING_REASONS.map(reason => step + '-' + reason));
const PROVISION = String.raw`
$ErrorActionPreference='Stop'
$ProgressPreference='SilentlyContinue'
$step='path'
try {
$r=[Console]::In.ReadToEnd()|ConvertFrom-Json
$d=$r.directory
if(($d -match '[\x00-\x1f"<>|?*]') -or (-not [IO.Path]::IsPathRooted($d))){throw 'path'}
$step='ancestors'
$at=Split-Path -Parent $d
while($at){$item=Get-Item -LiteralPath $at -Force;if(-not $item.PSIsContainer -or ($item.Attributes -band [IO.FileAttributes]::ReparsePoint)){throw 'ancestor'};$next=Split-Path -Parent $at;if($next -eq $at){break};$at=$next}
$step='existing-directory'
if(Test-Path -LiteralPath $d){$item=Get-Item -LiteralPath $d -Force;if(-not $item.PSIsContainer -or ($item.Attributes -band [IO.FileAttributes]::ReparsePoint)){throw 'link'}}
$step='create-directory'
$null=[IO.Directory]::CreateDirectory($d)
$step='owner-check'
$current=[IO.Directory]::GetAccessControl($d,[Security.AccessControl.AccessControlSections]'Access,Owner')
if($current.GetOwner([Security.Principal.SecurityIdentifier]).Value-cne$r.ownerSid){throw 'unexpected staging owner'}
$step='set-acl'
$acl=New-Object System.Security.AccessControl.DirectorySecurity
$acl.SetAccessRuleProtection($true,$false)
foreach($p in @($r.ownerSid,'S-1-5-18','S-1-5-32-544')){$sid=New-Object System.Security.Principal.SecurityIdentifier($p);$rule=New-Object System.Security.AccessControl.FileSystemAccessRule($sid,'FullControl','ContainerInherit,ObjectInherit','None','Allow');$acl.AddAccessRule($rule)}
# Persist only the modified DACL. Verify and preserve the existing owner.
# Set-Acl's provider path
# requests SeSecurityPrivilege on standard QA tokens, even for this descriptor.
# No owner/audit/SACL setter is called and no privilege is enabled or granted.
[IO.Directory]::SetAccessControl($d,$acl)
$step='readback'
$written=[IO.Directory]::GetAccessControl($d,[Security.AccessControl.AccessControlSections]'Access,Owner')
if(-not$written.AreAccessRulesProtected-or$written.GetOwner([Security.Principal.SecurityIdentifier]).Value-cne$r.ownerSid){throw 'owner or protection readback'}
$rules=@($written.GetAccessRules($true,$true,[Security.Principal.SecurityIdentifier]))
if($rules.Count-ne3){throw 'rule count readback'}
$seen=@{}
foreach($rule in $rules){if($rule.IsInherited-or$seen.ContainsKey($rule.IdentityReference.Value)-or$rule.AccessControlType-ne'Allow'-or$rule.IdentityReference.Value-cnotin@($r.ownerSid,'S-1-5-18','S-1-5-32-544')-or$rule.FileSystemRights-ne[Security.AccessControl.FileSystemRights]::FullControl-or$rule.InheritanceFlags-ne[Security.AccessControl.InheritanceFlags]'ContainerInherit,ObjectInherit'-or$rule.PropagationFlags-ne[Security.AccessControl.PropagationFlags]::None){throw 'DACL readback'};$seen[$rule.IdentityReference.Value]=$true}
} catch {
 $e=$_.Exception
 for($depth=0;$depth-lt4-and$e.InnerException;$depth++){$e=$e.InnerException}
 $reason='refused'
 if($e-is[Security.AccessControl.PrivilegeNotHeldException]-or($e-is[ComponentModel.Win32Exception]-and$e.NativeErrorCode-eq1314)){$reason='privilege-not-held'}
 elseif($e-is[UnauthorizedAccessException]-or$e.HResult-eq-2147024891){$reason='access-denied'}
 elseif($e-is[Management.Automation.CommandNotFoundException]){$reason='command-unavailable'}
 [Console]::Error.WriteLine('MUXCODE-STAGING:'+$step+'-'+$reason)
 exit 1
}
`;
export function provisionWindowsUpdateDirectory(powershellExecutable: string, directory: string, ownerSid: string, systemRoot?: string): void {
  if (!path.isAbsolute(powershellExecutable) || !/[\\/]System32[\\/]WindowsPowerShell[\\/]v1\.0[\\/]powershell\.exe$/i.test(powershellExecutable) || !/^S-1-5-21-\d+-\d+-\d+-\d+$/.test(ownerSid)) throw Error('provisioning-identity');
  const root = path.resolve(path.dirname(powershellExecutable), '../../..');
  if (systemRoot && path.resolve(systemRoot).toLowerCase() !== root.toLowerCase()) throw Error('provisioning-system-root');
  execFileSync(powershellExecutable, ['-NoLogo','-NoProfile','-NonInteractive','-EncodedCommand',Buffer.from(PROVISION,'utf16le').toString('base64')],
    {input:JSON.stringify({directory,ownerSid}),timeout:20000,windowsHide:true,shell:false,stdio:['pipe','ignore','pipe'],
      env:{SystemRoot:root,windir:root,PATH:path.join(root,'System32'),PSModulePath:path.join(path.dirname(powershellExecutable),'Modules'),PSModuleAnalysisCachePath:'NUL',TEMP:path.dirname(directory),TMP:path.dirname(directory)}});
}
function realIo(env: InstalledUpdateEnvironment): InstalledProvisioningIo {
  const os=createWindowsUpdateOs(env.powershellExecutable);
  return {inspect:os.inspect,provisionProtected:(dir,owner)=>provisionWindowsUpdateDirectory(env.powershellExecutable,dir,owner,env.systemRoot),
    hashFile(file,cap){const s=fs.lstatSync(file);if(!s.isFile()||s.isSymbolicLink()||s.nlink!==1||s.size>cap)throw Error('installed-file-invalid');
      const fd=fs.openSync(file,'r'),h=createHash('sha256');let bytes=0;
      try{const opened=fs.fstatSync(fd);if(opened.ino!==s.ino||opened.dev!==s.dev)throw Error('installed-file-replaced');const b=Buffer.alloc(1024*1024);for(;;){const n=fs.readSync(fd,b,0,b.length,null);if(!n)break;bytes+=n;if(bytes>cap)throw Error('installed-file-size');h.update(b.subarray(0,n));}
        const a=fs.fstatSync(fd),named=fs.lstatSync(file);if(a.size!==s.size||a.mtimeMs!==s.mtimeMs||a.ctimeMs!==s.ctimeMs||named.ino!==a.ino||named.dev!==a.dev||named.nlink!==1)throw Error('installed-file-changed');
      }finally{fs.closeSync(fd);}return{sha256:h.digest('hex'),bytes};}};
}
/** Default production state is unconfigured until qualified installer trust
 * capabilities exist. Public feed configuration alone cannot activate this.
 */
export function deriveInstalledUpdateProvisioning(env: InstalledUpdateEnvironment, io?: InstalledProvisioningIo,
  trust: QualifiedInstalledUpdateTrust | null = null): WindowsInstalledUpdateProvisioning | null {
  const steps = provisioningSteps(env, io, trust, false);
  let step = steps.next();
  while (!step.done) { try { step = steps.next(step.value()); } catch (error) { step = steps.throw(error); } }
  return step.value;
}
export async function deriveInstalledUpdateProvisioningAsync(env: InstalledUpdateEnvironment): Promise<WindowsInstalledUpdateProvisioning | null> {
  const steps = provisioningSteps(env, undefined, null, true);
  let step = steps.next();
  while (!step.done) { try { step = steps.next(await step.value()); } catch (error) { step = steps.throw(error); } }
  return step.value;
}
function* provisioningSteps(env: InstalledUpdateEnvironment, io: InstalledProvisioningIo | undefined,
  trust: QualifiedInstalledUpdateTrust | null, asynchronous: boolean): Generator<() => unknown, WindowsInstalledUpdateProvisioning | null, any> {
  try {
    const phase = (value: Parameters<NonNullable<InstalledUpdateEnvironment['reportPhase']>>[0]) => { try { env.reportPhase?.(value); } catch {} };
    phase('eligibility');
    const source=GITHUB_UPDATE_SOURCE;
    if(env.platform!=='win32'||!env.isPackaged||!stableUpdateVersion(env.version)||!source) return null;
    if(!trust){
      phase('authority');
      const security: QualifiedNativeUpdateTrust | null = yield () => asynchronous ? openQualifiedWindowsUpdateTrustAsync(phase) : openQualifiedWindowsUpdateTrust();
      if (!security) return null;
      phase('authority-executable');
      if(security.installation.version!==env.version||path.resolve(security.installation.mainPath).toLowerCase()!==path.resolve(env.execPath).toLowerCase())return null;
      trust={security,installationId:security.contract.installationId,publisherSignature:security.installation.publisherSignature,
        updaterSha256:security.installation.updaterSha256,updaterCertificateSha256:security.installation.updaterCertificateSha256,
        mainSha256:security.installation.mainSha256,clock:security.clock,witness:security.witness,allowInitialize:true};
    }
    phase('installation-binding');
    if (!isQualifiedNativeUpdateTrust(trust.security) || trust.security.contract.installationId !== trust.installationId ||
        trust.clock !== trust.security.clock || trust.witness !== trust.security.witness) return null;
    const mode=trust.publisherSignature??'authenticode',pin=(s:unknown):s is string=>typeof s==='string'&&/^[a-f0-9]{64}$/.test(s);
    if(!/^[A-Za-z0-9_-]{1,128}$/.test(trust.installationId)||!pin(trust.updaterSha256)||!pin(trust.updaterCertificateSha256)||typeof trust.clock!=='function'||!trust.witness||typeof trust.witness.read!=='function'||typeof trust.witness.compareAndSwap!=='function')return null;
    if (mode !== (source.publisherSignature ?? 'authenticode')) return null;
    if(mode==='ed25519-manifest'){
      const keySha=createHash('sha256').update(createPublicKey(source.publisher.publicKeyPem).export({format:'der',type:'spki'})).digest('hex');
      if(keySha!==publisherIdentitySha256(source)||!pin(trust.mainSha256)||trust.updaterSha256!==MUXCODE_UPDATE_EXE_SHA256||trust.updaterCertificateSha256!=='0'.repeat(64))return null;
    }else if(mode!=='authenticode'||trust.updaterCertificateSha256==='0'.repeat(64))return null;
    if(!path.isAbsolute(env.execPath)||path.basename(env.execPath).toLowerCase()!=='muxcode.exe')return null;
    const appDir=path.dirname(env.execPath);if(path.basename(appDir)!==`app-${env.version}`)return null;
    const installRoot=path.dirname(appDir),updater=path.join(installRoot,'Update.exe'),effects=io??realIo(env);
    const os = asynchronous ? createWindowsUpdateOs(env.powershellExecutable) : undefined;
    const inspect = (file: string, signature: boolean, parent: boolean) => asynchronous
      ? os!.inspectManyAsync!([{file,signature,parent}]).then(rows => rows[0]) : effects.inspect(file,signature,parent);
    for(let at=env.execPath;;at=path.dirname(at)){const s=fs.lstatSync(at);if(s.isSymbolicLink()||(at===env.execPath?!s.isFile()||s.nlink!==1:!s.isDirectory()))return null;if(at===path.dirname(at))break;}
    phase('installed-acl');
    const rootInspection: WindowsFileInspection = yield () => inspect(installRoot,false,false);
    const ownerSid=rootInspection.currentSid;
    assertWindowsUpdateAcl(rootInspection,ownerSid);
    for(const file of [appDir,env.execPath,updater,path.join(installRoot,'muxcode.exe')])assertWindowsUpdateAcl(yield () => inspect(file,false,false),ownerSid,false);
    phase('installed-hashes');
    const main=effects.hashFile(env.execPath,512*1024**2);
    if(effects.hashFile(updater,64*1024**2).sha256!==trust.updaterSha256)return null;
    if(mode==='authenticode'){
      assertWindowsUpdateSignature(yield () => inspect(env.execPath,true,false),publisherIdentitySha256(source),env.version);
      assertWindowsUpdateSignature(yield () => inspect(updater,true,false),trust.updaterCertificateSha256);
    }else if(main.sha256!==trust.mainSha256)return null;
    phase('staging');
    const directory=path.join(installRoot,'update-staging');
    yield () => asynchronous ? provisionWindowsUpdateDirectoryAsync(env.powershellExecutable,directory,ownerSid,env.systemRoot, code => phase(code)) : effects.provisionProtected(directory,ownerSid);
    const identity:ManualUpdateAdapter['identity']={installed:true,version:env.version,installationId:trust.installationId,packageId:'muse_code_desktop_windows',platform:'win32',arch:'x64',channel:'stable',certificateSha256:publisherIdentitySha256(source)};
    const binding=installedUpdateBinding(source,identity);
    if (trust.security.contract.binding !== binding || trust.security.contract.issuer !== source.publisher.issuer) { phase('staging-binding-refused'); return null; }
    // The native authority owns the complete semantic ledger and atomic
    // witness transaction. A profile file can no longer certify its own floor.
    const ledger=trust.security.ledger;
    const security = trust.security;
    phase('protected-observation');
    const {record,now} = yield () => asynchronous ? security.asynchronous.observe() : {record:ledger.read(),now:trust!.clock()};
    if(record.binding!==binding||!Number.isSafeInteger(now)||now<record.clock||compareUpdateVersions(record.version,env.version)<0)return null;
    return{identity,installRoot,directory,ownerSid,updaterSha256:trust.updaterSha256,updaterCertificateSha256:trust.updaterCertificateSha256,protectedDispatch:trust.security.dispatchAfterExit,
      powershellExecutable:env.powershellExecutable,maxArtifactBytes:source.publisher.maxArtifactBytes,publisherSignature:mode,mainSha256:trust.mainSha256,clock:trust.clock,ledger,authorize:trust.security.authorize,
      ...(asynchronous ? { asynchronous: security.asynchronous } : {})};
  } catch (error) {
    if (error instanceof UpdateAuthorityReadUnavailable) env.reportPhase?.('authority-observation');
    return null;
  }
}
async function provisionWindowsUpdateDirectoryAsync(powershellExecutable: string, directory: string, ownerSid: string, systemRoot: string, reportFailure?: (code: StagingDiagnosticPhase) => void): Promise<void> {
  if (!path.isAbsolute(powershellExecutable) || !/[\\/]System32[\\/]WindowsPowerShell[\\/]v1\.0[\\/]powershell\.exe$/i.test(powershellExecutable) || !/^S-1-5-21-\d+-\d+-\d+-\d+$/.test(ownerSid)) throw Error('provisioning-identity');
  const root = path.resolve(path.dirname(powershellExecutable), '../../..');
  if (path.resolve(systemRoot).toLowerCase() !== root.toLowerCase()) throw Error('provisioning-system-root');
  await runUpdateNativeProcess(powershellExecutable, ['-NoLogo','-NoProfile','-NonInteractive','-EncodedCommand',Buffer.from(PROVISION,'utf16le').toString('base64')], {
    input: JSON.stringify({directory,ownerSid}), timeout:20000, maxBuffer:4096,
    refusalCodes: STAGING_FAILURE_CODES,
    reportRefusal: value => reportFailure?.(value.code ? ('staging-refused-' + value.code) as StagingDiagnosticPhase : 'staging-native-refused'),
    env:{SystemRoot:root,windir:root,PATH:path.join(root,'System32'),PSModulePath:path.join(path.dirname(powershellExecutable),'Modules'),PSModuleAnalysisCachePath:'NUL',TEMP:path.dirname(directory),TMP:path.dirname(directory)} });
}
