import * as path from 'node:path';
import { execFileSync } from 'node:child_process';
import type { UpdateLedgerWitness } from './update-security-ledger.js';

/** Local registry/file disagreement detector. HKCU is NOT an independently
 * nonrollbackable authority against profile restore or a same-user writer.
 * Production provisioning requires a separately qualified witness capability.
 * Missing, corrupt and inaccessible states are deliberately distinct.
 */
const PROGRAM=String.raw`
$ErrorActionPreference='Stop'
$r=[Console]::In.ReadToEnd()|ConvertFrom-Json
function ReadWitness {
 $k=[Microsoft.Win32.Registry]::CurrentUser.OpenSubKey($r.subkey,$false)
 if($null -eq $k){return @{revision=-1;sha256='absent'}}
 try {if($k.GetValueNames() -notcontains $r.value){return @{revision=-1;sha256='absent'}};if($k.GetValueKind($r.value) -ne [Microsoft.Win32.RegistryValueKind]::String){throw 'witness-kind'};$v=$k.GetValue($r.value)|ConvertFrom-Json
 if((($v.PSObject.Properties.Name|Sort-Object) -join ',') -ne 'revision,sha256' -or (($v.revision -isnot [long]) -and ($v.revision -isnot [int])) -or $v.revision -lt 0 -or $v.revision -gt 9007199254740991 -or $v.sha256 -cnotmatch '^[a-f0-9]{64}$'){throw 'witness-corrupt'};return @{revision=$v.revision;sha256=$v.sha256}
 } finally {$k.Dispose()}
}
$sid=[Security.Principal.WindowsIdentity]::GetCurrent().User.Value
$h=[Security.Cryptography.SHA256]::Create();try{$hash=([BitConverter]::ToString($h.ComputeHash([Text.Encoding]::UTF8.GetBytes($sid+'|'+$r.subkey.ToLowerInvariant()+'|'+$r.value.ToLowerInvariant())))).Replace('-','')}finally{$h.Dispose()}
$mutex=New-Object Threading.Mutex($false,('Local\MuxCodeUpdateWitness'+$hash));$held=$false
try {
 try{$held=$mutex.WaitOne(10000)}catch [Threading.AbandonedMutexException]{$held=$true}
 if(-not $held){throw 'witness-busy'}
 $current=ReadWitness
 if($r.action -eq 'read'){$current|ConvertTo-Json -Compress;exit}
 if($current.revision -ne $r.previous.revision -or $current.sha256 -cne $r.previous.sha256){'false';exit}
 $k=[Microsoft.Win32.Registry]::CurrentUser.CreateSubKey($r.subkey)
 try{$k.SetValue($r.value,($r.next|ConvertTo-Json -Compress),[Microsoft.Win32.RegistryValueKind]::String);$k.Flush()}finally{$k.Dispose()}
 $after=ReadWitness
 if($after.revision -ne $r.next.revision -or $after.sha256 -cne $r.next.sha256){throw 'witness-readback'}
 'true'
} finally {if($held){$mutex.ReleaseMutex()};$mutex.Dispose()}
`;
export function createRegistryUpdateWitness(regExecutable:string,key='HKCU\\Software\\MuxCode\\UpdateSecurity',value='witness',runner?:(args:string[])=>string):UpdateLedgerWitness {
  if(!/^HKCU\\[A-Za-z0-9_\\-]+$/.test(key)||!/^[A-Za-z0-9_-]{1,64}$/.test(value))throw Error('WINDOWS_UPDATE_WITNESS: registry-path');
  if(!runner&&(!path.isAbsolute(regExecutable)||!/[\\/]System32[\\/]reg\.exe$/i.test(regExecutable)))throw Error('WINDOWS_UPDATE_WITNESS: system-reg-path');
  const system32=path.dirname(regExecutable),systemRoot=path.dirname(system32),ps=path.join(system32,'WindowsPowerShell/v1.0/powershell.exe');
  const run=(request:object)=>{const payload=JSON.stringify({subkey:key.slice(5),value,...request});
    return JSON.parse(runner?runner([payload]):execFileSync(ps,['-NoLogo','-NoProfile','-NonInteractive','-EncodedCommand',Buffer.from(PROGRAM,'utf16le').toString('base64')],{
      input:payload,encoding:'utf8',timeout:15000,windowsHide:true,shell:false,env:{SystemRoot:systemRoot,windir:systemRoot,PATH:system32,PSModulePath:path.join(path.dirname(ps),'Modules'),PSModuleAnalysisCachePath:'NUL'}}));};
  const valid=(v:{revision:number;sha256:string},absent=false)=>v&&Object.keys(v).sort().join(',')==='revision,sha256'&&((absent&&v.revision===-1&&v.sha256==='absent')||(Number.isSafeInteger(v.revision)&&v.revision>=0&&/^[a-f0-9]{64}$/.test(v.sha256)));
  return{read(){const v=run({action:'read'});if(!valid(v,true))throw Error('WINDOWS_UPDATE_WITNESS: invalid-state');return v;},
    compareAndSwap(previous,next){if(!valid(previous,true)||!valid(next)||next.revision!==previous.revision+1)throw Error('WINDOWS_UPDATE_WITNESS: invalid-transition');const v=run({action:'cas',previous,next});if(typeof v!=='boolean')throw Error('WINDOWS_UPDATE_WITNESS: invalid-result');return v;}};
}
