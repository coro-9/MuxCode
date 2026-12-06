import { spawn } from 'node:child_process';
import { join } from 'node:path';
import { once } from 'node:events';
import { createInterface } from 'node:readline';

// A read-only Windows sharing lease denies writes and deletion through every
// link while MAIN reauthorizes and publishes the verified file. The helper
// exits on stdin EOF, including when Electron exits unexpectedly.
const script = String.raw`
$ErrorActionPreference='Stop'
$inputBytes=[Convert]::FromBase64String([Console]::ReadLine())
$r=[Text.Encoding]::UTF8.GetString($inputBytes) | ConvertFrom-Json
$file=[IO.File]::Open($r.path,[IO.FileMode]::Open,[IO.FileAccess]::Read,[IO.FileShare]::Read)
try {
 if($file.Length -ne $r.size){throw 'size'}
  $zone=Microsoft.PowerShell.Management\Get-Item -LiteralPath $r.path -Stream Zone.Identifier
  if($zone.Length -ne 26){throw 'zone'}
  $text=Microsoft.PowerShell.Management\Get-Content -LiteralPath $r.path -Stream Zone.Identifier -Encoding ASCII -Raw
  if($text -cne ("[ZoneTransfer]"+[char]13+[char]10+"ZoneId=3"+[char]13+[char]10)){throw 'zone'}
  $digest=[Security.Cryptography.SHA256]::Create()
  try { $actual=[BitConverter]::ToString($digest.ComputeHash($file)).Replace('-','').ToLowerInvariant() }finally{$digest.Dispose()}
  if($actual -cne $r.sha256){throw 'digest'}
  [Console]::WriteLine('verified');[Console]::Out.Flush()
  $null=[Console]::ReadLine()
}finally{$file.Dispose()}
`;

export async function withVerifiedWindowsFile<T>(path: string, size: number, sha256: string,
  signal: AbortSignal, publish: (held: () => boolean) => Promise<T>): Promise<T> {
  const system = join('C:\\Windows', 'System32');
  const program = join(system, 'WindowsPowerShell', 'v1.0', 'powershell.exe');
  signal.throwIfAborted();
  const child = spawn(program, ['-NoProfile','-NonInteractive','-EncodedCommand',Buffer.from(script,'utf16le').toString('base64')], {
    windowsHide: true, shell: false, cwd: system, stdio: ['pipe','pipe','ignore'],
    env: { SystemRoot:'C:\\Windows', WINDIR:'C:\\Windows', PSModulePath:join(system,'WindowsPowerShell','v1.0','Modules') },
  });
  const lines = createInterface({input:child.stdout});
  const ready = once(lines,'line').then(([value])=>value);
  const ended = once(child,'close');
  const stop = () => { child.kill(); };
  const timer = setTimeout(stop,180_000);
  const held = () => !child.killed && child.exitCode === null && child.signalCode === null && !signal.aborted;
  signal.addEventListener('abort',stop,{once:true});
  child.stdin.on('error',()=>{});
  try {
    child.stdin.write(Buffer.from(JSON.stringify({path,size,sha256})).toString('base64')+'\n');
    if (await Promise.race([ready,ended.then(()=>null)]) !== 'verified' || !held()) throw Error('manual-file-lease-refused');
    return await publish(held);
  } finally {
    child.stdin.end(); lines.close();
    await ended.catch(()=>undefined); clearTimeout(timer); signal.removeEventListener('abort',stop);
  }
}
