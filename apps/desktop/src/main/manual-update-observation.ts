import { randomBytes } from 'node:crypto';
import path from 'node:path';
import { GITHUB_UPDATE_SOURCE } from './publisher-update-config.js';
import { WINDOWS_UPDATE_AUTHORITY } from './update-authority.generated.js';
import { openQualifiedWindowsUpdateTrustAsync } from './update-trust-client.js';
import { authorizeUpdateKey, exactUpdateObject, updateDigest, validUpdateTime, verifyUpdateKeyPolicy, type UpdateAuthorizationClaim } from './update-key-policy.js';
import { runUpdateNativeProcess } from './update-native-process.js';
import { compareUpdateVersions, stableUpdateVersion } from './github-update-discovery.js';

export interface ManualObservation {
  readonly earliest: number; readonly latest: number;
  readonly version: string; readonly metadataSha256: string;
}
export type ManualObserver = (claim?: UpdateAuthorizationClaim) => Promise<ManualObservation>;
const observerScript = String.raw`
$ErrorActionPreference='Stop'
$nonce=[Console]::In.ReadToEnd().Trim()
if($nonce -cnotmatch '\A[0-9a-f]{32}\z'){throw 'nonce'}
$identity=[Security.Principal.WindowsIdentity]::GetCurrent()
$principal=[Security.Principal.WindowsPrincipal]::new($identity)
if($principal.IsInRole([Security.Principal.WindowsBuiltInRole]::Administrator)){throw 'elevated'}
$trusted=@('S-1-5-18','S-1-5-32-544')
$key=[Microsoft.Win32.Registry]::LocalMachine.OpenSubKey('SOFTWARE\MuxCodeManualUpdateStatus')
if(!$key){throw 'unavailable'}
try {
 $acl=$key.GetAccessControl()
 if(!$acl.AreAccessRulesProtected -or $acl.GetOwner([Security.Principal.SecurityIdentifier]).Value -notin $trusted){throw 'acl'}
 $rules=@($acl.GetAccessRules($true,$true,[Security.Principal.SecurityIdentifier]))
 if($rules.Count -ne 3){throw 'acl'}
 foreach($rule in $rules){
  $id=$rule.IdentityReference.Value
  if($rule.IsInherited -or $rule.AccessControlType -ne 'Allow' -or
    ($id -notin $trusted -and ($id -ne $identity.User.Value -or $rule.RegistryRights -ne [Security.AccessControl.RegistryRights]::ReadKey))){throw 'acl'}
 }
 $scheduler=New-Object -ComObject 'Schedule.Service'
 $scheduler.Connect()
 $task=$scheduler.GetFolder('\').GetTask('MuxCode-ReadManualUpdateStatus')
 $sd=[Security.AccessControl.RawSecurityDescriptor]::new($task.GetSecurityDescriptor(7))
 if($sd.Owner.Value -notin $trusted -or !($sd.ControlFlags -band [Security.AccessControl.ControlFlags]::DiscretionaryAclProtected) -or $sd.DiscretionaryAcl.Count -ne 3){throw 'task owner'}
 foreach($ace in $sd.DiscretionaryAcl){if($ace.AceType -ne 'AccessAllowed' -or $ace.AceFlags -ne 'None' -or
   ($ace.SecurityIdentifier.Value -notin $trusted -and ($ace.SecurityIdentifier.Value -ne $identity.User.Value -or $ace.AccessMask -notin @(0x1200a9,0xa0000000)))){throw 'task acl'}}
 $action=$task.Definition.Actions.Item(1)
 if($task.Definition.Actions.Count -ne 1 -or $action.Path -ine 'C:\ProgramData\MuxCodeManualUpdateStatus\PolicyDelivery.exe' -or
    $action.Arguments -cne '--manual-status $(Arg0)' -or $action.WorkingDirectory -ine 'C:\ProgramData\MuxCodeManualUpdateStatus'){throw 'task action'}
 $null=$task.Run($nonce)
 $clock=[Diagnostics.Stopwatch]::StartNew()
 while($clock.ElapsedMilliseconds -lt 20000){
   $report=$key.GetValue('Observation')
   if($report -is [string] -and $report.Length -le 49152){
     $value=$report | ConvertFrom-Json
     if($value.challenge -ceq $nonce){[Console]::Write($report);exit 0}
   }
   Start-Sleep -Milliseconds 150
 }
 throw 'timeout'
}finally{$key.Close()}
`;

export function validateManualObservation(raw: unknown, challenge: string, installed: string, executable: string, claim?: UpdateAuthorizationClaim): ManualObservation {
  const pins=WINDOWS_UPDATE_AUTHORITY;
  if (!pins || !GITHUB_UPDATE_SOURCE || !exactUpdateObject(raw,['challenge','installRoot','earliest','latest','revision','sha256','policy','acceptedVersion','acceptedMetadataSha256']) ||
      raw.challenge!==challenge || typeof raw.installRoot!=='string' || !path.win32.isAbsolute(raw.installRoot) ||
      !stableUpdateVersion(installed) || path.win32.join(raw.installRoot,'app-'+installed,'muxcode.exe').toLowerCase()!==executable.toLowerCase() ||
      !stableUpdateVersion(raw.acceptedVersion) || compareUpdateVersions(raw.acceptedVersion,installed)<0 ||
      !updateDigest(raw.acceptedMetadataSha256) || !validUpdateTime({earliest:raw.earliest,latest:raw.latest}) || raw.latest-raw.earliest>60000)
    throw Error('manual-observation-refused');
  const time={earliest:raw.earliest,latest:raw.latest};
  const policy=verifyUpdateKeyPolicy(raw.policy,{rootPublicKeyPem:pins.policyRootPublicKeyPem,issuer:pins.issuer,revision:raw.revision,sha256:raw.sha256},time);
  if(claim) authorizeUpdateKey(policy,claim,time);
  return {...time,version:raw.acceptedVersion,metadataSha256:raw.acceptedMetadataSha256};
}

export async function openManualObserver(version:string,executable:string): Promise<ManualObserver> {
  if (process.platform!=='win32' || !WINDOWS_UPDATE_AUTHORITY || !GITHUB_UPDATE_SOURCE) throw Error('manual-observer-unavailable');
  // The read-only task can serve a verified installer even if the primary
  // service is stopped. A seat upgraded from an earlier installer can use its
  // already enrolled native authority for the same authorization.
  const task: ManualObserver=async claim=>{
    const challenge=randomBytes(16).toString('hex');
    const bytes=await runUpdateNativeProcess('C:/Windows/System32/WindowsPowerShell/v1.0/powershell.exe',
      ['-NoProfile','-NonInteractive','-EncodedCommand',Buffer.from(observerScript,'utf16le').toString('base64')],
      {input:challenge,timeout:25000,maxBuffer:65536,cwd:'C:/Windows/System32',env:{SystemRoot:'C:\\Windows',WINDIR:'C:\\Windows',PSModulePath:'C:\\Windows\\System32\\WindowsPowerShell\\v1.0\\Modules'}});
    return validateManualObservation(JSON.parse(new TextDecoder('utf-8',{fatal:true}).decode(bytes)),challenge,version,executable,claim);
  };
  const native=await openQualifiedWindowsUpdateTrustAsync().catch(()=>null);
  if(!native) return task;
  if(native.installation.version!==version || native.installation.mainPath.toLowerCase()!==executable.toLowerCase()) throw Error('manual-installation-mismatch');
  return async claim=>{
    const {record,now}=await native.asynchronous.observe(claim);
    return {earliest:now,latest:now,version:record.version,metadataSha256:record.metadataSha256};
  };
}
