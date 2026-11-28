import { spawnSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { win32 } from 'node:path';
import { WINDOWS_UNINSTALL_FINALIZER_CS } from './squirrel-uninstall-handles.js';

/** Supplier pin shared by the qualified Squirrel Update.exe and squirrel.exe.
 * It is a build dependency, never derived from whichever installed file remains. */
export const SQUIRREL_UNINSTALL_HELPER_SHA256 = '0ae2c4de192bf40cc623d59f52b6b2f57f2792a7f7aa7085487dcf31f1f41270';

/** The worker runs outside the installation. It holds the authentic updater
 * process before signalling ready, and only cleans after that exact process
 * actually exits zero. It neither launches an uninstaller nor grants updates. */
export const SQUIRREL_UNINSTALL_WORKER = String.raw`
$ErrorActionPreference='Stop';$ProgressPreference='SilentlyContinue'
$r=[Text.Encoding]::UTF8.GetString([Convert]::FromBase64String($env:MUXCODE_UNINSTALL_REQUEST))|ConvertFrom-Json
Add-Type -TypeDefinition @'
${WINDOWS_UNINSTALL_FINALIZER_CS}
'@
[MuxCodeUninstallFinalizer]::Run([string]$r.root,[int]$r.parentPid,[string]$r.parentTicks,[string]$r.owner,[string]$r.nonce,[string]$r.control)
`;

// This supervisor waits for acquisition, never for finalization. Waiting for
// the finalizer here would deadlock the Squirrel uninstall callback.
export const SQUIRREL_UNINSTALL_START = String.raw`
$ErrorActionPreference='Stop';$ProgressPreference='SilentlyContinue'
$r=[Text.Encoding]::UTF8.GetString([Convert]::FromBase64String($env:MUXCODE_UNINSTALL_REQUEST))|ConvertFrom-Json
$me=Get-CimInstance Win32_Process -Filter ('ProcessId='+$PID)
if($me.ParentProcessId-ne$r.callbackPid){throw 'UNINSTALL_CALLBACK_IDENTITY'}
$callback=Get-Process -Id $r.callbackPid -ErrorAction Stop
if($callback.Path-cne$r.executable){throw 'UNINSTALL_CALLBACK_IDENTITY'}
$callbackRow=Get-CimInstance Win32_Process -Filter ('ProcessId='+$r.callbackPid)
$parent=Get-Process -Id $callbackRow.ParentProcessId -ErrorAction Stop
$r|Add-Member -NotePropertyName parentPid -NotePropertyValue $parent.Id
$r|Add-Member -NotePropertyName parentTicks -NotePropertyValue ($parent.StartTime.ToUniversalTime().Ticks.ToString())
$r|Add-Member -NotePropertyName owner -NotePropertyValue ([Security.Principal.WindowsIdentity]::GetCurrent().User.Value)
$temp=[Environment]::GetFolderPath('LocalApplicationData')+'\Temp'
if(-not[IO.Directory]::Exists($temp)){throw 'UNINSTALL_TEMP_UNAVAILABLE'}
$r|Add-Member -NotePropertyName control -NotePropertyValue ([IO.Path]::Combine($temp,'MuxCodeUninstall-'+$r.nonce))
$acl=[Security.AccessControl.DirectorySecurity]::new();$acl.SetAccessRuleProtection($true,$false)
foreach($sid in @($r.owner,'S-1-5-18','S-1-5-32-544')){$acl.AddAccessRule([Security.AccessControl.FileSystemAccessRule]::new([Security.Principal.SecurityIdentifier]::new($sid),'FullControl','ContainerInherit,ObjectInherit','None','Allow'))}
if([IO.Directory]::Exists($r.control)){throw 'UNINSTALL_CONTROL_CONFLICT'}
for($at=$temp;$at;$at=[IO.Path]::GetDirectoryName($at)){if(((Get-Item -LiteralPath $at -Force).Attributes-band[IO.FileAttributes]::ReparsePoint)-ne0){throw 'UNINSTALL_CONTROL_REFUSED'}}
[void][IO.Directory]::CreateDirectory($r.control,$acl)
$env:MUXCODE_UNINSTALL_REQUEST=[Convert]::ToBase64String([Text.Encoding]::UTF8.GetBytes(($r|ConvertTo-Json -Compress)))
$loader='& ([ScriptBlock]::Create([Text.Encoding]::UTF8.GetString([Convert]::FromBase64String($env:MUXCODE_UNINSTALL_PROGRAM))))'
$encodedLoader=[Convert]::ToBase64String([Text.Encoding]::Unicode.GetBytes($loader))
$env:TEMP=$r.control;$env:TMP=$r.control
# Start-Process gives the worker its own hidden console lifetime and prevents
# its output handles from keeping the callback supervisor's captured pipes open.
$child=Start-Process -FilePath $env:MUXCODE_UNINSTALL_POWERSHELL -ArgumentList @('-NoLogo','-NoProfile','-NonInteractive','-EncodedCommand',$encodedLoader) -WindowStyle Hidden -WorkingDirectory $r.control -PassThru
$ready=[IO.Path]::Combine($r.control,'READY');$timer=[Diagnostics.Stopwatch]::StartNew()
while(-not[IO.File]::Exists($ready)){$child.Refresh();if($child.HasExited-or$timer.ElapsedMilliseconds-ge12000){throw 'UNINSTALL_ACQUIRE_TIMEOUT'};Start-Sleep -Milliseconds 20}
$item=Get-Item -LiteralPath $ready -Force
if(($item.Attributes-band[IO.FileAttributes]::ReparsePoint)-ne0-or$item.Length-ne36-or[IO.File]::ReadAllText($ready)-cne$r.nonce){throw 'UNINSTALL_ACQUIRE_REFUSED'}
'UNINSTALL_FINALIZER_READY'
`;

/** Only the real installed process may start the native worker. Unit fixtures
 * cannot accidentally launch a helper against the developer's profile. */
export function startSquirrelUninstallFinalizer(executable: string): void {
  if (process.platform !== 'win32' || process.execPath !== executable || win32.basename(executable).toLowerCase() !== 'muxcode.exe') throw Error('UNINSTALL_CALLBACK_IDENTITY');
  const appDirectory = win32.dirname(executable), root = win32.dirname(appDirectory);
  if (!/^app-(?:0|[1-9]\d*)\.(?:0|[1-9]\d*)\.(?:0|[1-9]\d*)$/.test(win32.basename(appDirectory)) || !process.env.LOCALAPPDATA || root.toLowerCase() !== win32.join(process.env.LOCALAPPDATA, 'muse_code_desktop_windows').toLowerCase()) throw Error('UNINSTALL_INSTALLATION_BOUNDARY');
  const systemRoot = process.env.SystemRoot;
  if (!systemRoot || !win32.isAbsolute(systemRoot)) throw Error('UNINSTALL_WINDOWS_BOUNDARY');
  const powershell = win32.join(systemRoot, 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe');
  const request = Buffer.from(JSON.stringify({ root, executable, callbackPid: process.pid, nonce: randomUUID() })).toString('base64');
  const result = spawnSync(powershell, ['-NoLogo', '-NoProfile', '-NonInteractive', '-EncodedCommand', Buffer.from(SQUIRREL_UNINSTALL_START, 'utf16le').toString('base64')], {
    timeout: 15_000, maxBuffer: 4096, windowsHide: true, shell: false, encoding: 'utf8',
    env: { SystemRoot: systemRoot, WINDIR: systemRoot, PATH: win32.join(systemRoot, 'System32'), PSModulePath: win32.join(systemRoot, 'System32', 'WindowsPowerShell', 'v1.0', 'Modules'), PSModuleAnalysisCachePath: 'NUL',
      USERPROFILE: process.env.USERPROFILE, LOCALAPPDATA: process.env.LOCALAPPDATA, APPDATA: process.env.APPDATA,
      TEMP: win32.join(process.env.LOCALAPPDATA, 'Temp'), TMP: win32.join(process.env.LOCALAPPDATA, 'Temp'),
      MUXCODE_UNINSTALL_REQUEST: request, MUXCODE_UNINSTALL_POWERSHELL: powershell, MUXCODE_UNINSTALL_PROGRAM: Buffer.from(SQUIRREL_UNINSTALL_WORKER).toString('base64') },
  });
  if (result.error || result.status !== 0 || result.stdout.trim() !== 'UNINSTALL_FINALIZER_READY') throw Error('UNINSTALL_FINALIZER_UNAVAILABLE');
}
