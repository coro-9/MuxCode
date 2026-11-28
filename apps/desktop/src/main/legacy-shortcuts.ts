/** Exact app-owned legacy links only. This script runs on a future Squirrel update. */
export function legacyShortcutCleanupScript(installRoot: string): string {
  const quote = (s: string) => "'" + s.replace(/'/g, "''") + "'";
  return `$ErrorActionPreference='Stop'
$root=[IO.Path]::GetFullPath(${quote(installRoot)}).TrimEnd('\\')
$programs=[Environment]::GetFolderPath('Programs')
$desktop=[Environment]::GetFolderPath('DesktopDirectory')
$ws=New-Object -ComObject WScript.Shell
function OwnedTarget($link,$exe) {
  $target=[IO.Path]::GetFullPath($link.TargetPath)
  $within=$target.StartsWith($root+'\\',[StringComparison]::OrdinalIgnoreCase)
  if(-not $within){return $false}
  if([IO.Path]::GetFileName($target) -ieq $exe){return [string]::IsNullOrWhiteSpace($link.Arguments)}
  return ($target -ieq (Join-Path $root 'Update.exe')) -and ($link.Arguments -match ('^--processStart\\s+"?'+[regex]::Escape($exe.Replace('.exe',''))+'(?:\\.exe)?"?$'))
}
$pairs=@(
  @((Join-Path $programs 'Muse Code.lnk'),(Join-Path $programs 'MuxCode.lnk')),
  @((Join-Path $programs 'Muse Code Desktop Windows Contributors\\Muse Code.lnk'),(Join-Path $programs 'MuxCode.lnk')),
  @((Join-Path $desktop 'Muse Code.lnk'),(Join-Path $desktop 'MuxCode.lnk'))
)
foreach($pair in $pairs){
  if((Test-Path -LiteralPath $pair[0]) -and (Test-Path -LiteralPath $pair[1])){
    $old=$ws.CreateShortcut($pair[0]);$new=$ws.CreateShortcut($pair[1])
    if((OwnedTarget $old 'muse-code.exe') -and (OwnedTarget $new 'muxcode.exe') -and (Test-Path -LiteralPath $new.TargetPath)){
      Remove-Item -LiteralPath $pair[0] -Force
    }
  }
}`;
}
/**
 * Repair stale shortcut icons without touching shortcut lifecycle.
 *
 * Diagnosis (beta.12): the packaged EXE icon, the ICO derivatives, and the
 * BrowserWindow/taskbar sources all verify genuine against the protected
 * logo (manifest hashes match; no redraw). Squirrel recreates shortcuts on
 * update, but a Desktop/Start Menu link whose IconLocation points into a
 * deleted versioned folder (app-<old-version>\\muxcode.exe) renders as the
 * blank/white generic page icon until something repoints it. This script
 * repoints ONLY app-owned MuxCode links to the version-independent Squirrel
 * stub (<root>\\muxcode.exe,0), which never moves across updates — so the
 * icon survives future upgrades. It never creates, deletes, or retargets
 * links (Squirrel owns lifecycle), never touches foreign targets, and never
 * wipes the Windows icon cache.
 */
export function shortcutIconRepairScript(installRoot: string): string {
  const quote = (s: string) => "'" + s.replace(/'/g, "''") + "'";
  return `$ErrorActionPreference='Stop'
$root=[IO.Path]::GetFullPath(${quote(installRoot)}).TrimEnd('\\')
$stub=Join-Path $root 'muxcode.exe'
if(-not (Test-Path -LiteralPath $stub -PathType Leaf)){return}
$updater=Join-Path $root 'Update.exe'
$ws=New-Object -ComObject WScript.Shell
$links=@(
  (Join-Path ([Environment]::GetFolderPath('DesktopDirectory')) 'MuxCode.lnk'),
  (Join-Path ([Environment]::GetFolderPath('Programs')) 'MuxCode.lnk')
)
$desired=($stub+',0')
foreach($link in $links){
  try{
    if(-not (Test-Path -LiteralPath $link -PathType Leaf)){continue}
    $s=$ws.CreateShortcut($link)
    if([string]::IsNullOrWhiteSpace($s.TargetPath)){continue}
    $target=[IO.Path]::GetFullPath($s.TargetPath)
    $owned=($target -ieq $stub) -or (($target -ieq $updater) -and ($s.Arguments -match '^--processStart\\s+"?muxcode(?:\\.exe)?"?$'))
    if(-not $owned){continue}
    $current=$s.IconLocation
    $iconFile=$null
    if(-not [string]::IsNullOrWhiteSpace($current)){$iconFile=($current -split ',')[0]}
    $stale=[string]::IsNullOrWhiteSpace($current) -or (($iconFile -ne $null) -and (-not (Test-Path -LiteralPath $iconFile)))
    if(($current -cne $desired) -and ($stale -or ($current -match '\\\\app-[^\\\\]+\\\\'))){
      $s.IconLocation=$desired
      $s.Save()
    }
  }catch{continue}
}`;
}
/** Reconcile the complete bundled ICO and the exact Squirrel ARP entry. */
export const INSTALLED_ICON_STDIN_COMMAND =
  '& ([scriptblock]::Create([Console]::In.ReadToEnd()))';

export function installedIconScript(installRoot: string, iconBytes: Buffer): string {
  if (
    iconBytes.length < 22 ||
    iconBytes.readUInt16LE(0) !== 0 ||
    iconBytes.readUInt16LE(2) !== 1 ||
    iconBytes.readUInt16LE(4) < 1
  ) throw new Error('INSTALL_ICON_SOURCE_INVALID');
  const quote = (s: string) => "'" + s.replace(/'/g, "''") + "'";
  return `$ErrorActionPreference='Stop'
$root=[IO.Path]::GetFullPath(${quote(installRoot)}).TrimEnd('\\')
$key='HKCU:\\Software\\Microsoft\\Windows\\CurrentVersion\\Uninstall\\muse_code_desktop_windows'
$entry=Get-ItemProperty -LiteralPath $key -ErrorAction SilentlyContinue
$updater=Join-Path $root 'Update.exe'
if($null -ne $entry -and ($entry.DisplayName -cne 'MuxCode' -or $entry.UninstallString -notmatch ('^"?'+[regex]::Escape($updater)+'"?\\s+--uninstall(?:\\s|$)'))){throw 'INSTALL_IDENTITY_MISMATCH'}
$exe=Join-Path $root 'muxcode.exe'
if(-not (Test-Path -LiteralPath $exe -PathType Leaf)){throw 'INSTALL_ICON_TARGET_MISSING'}
if(-not (Test-Path -LiteralPath $updater -PathType Leaf)){throw 'INSTALL_UPDATER_MISSING'}
$target=Join-Path $root 'app.ico'
$bytes=[Convert]::FromBase64String('${iconBytes.toString('base64')}')
$matches=(Test-Path -LiteralPath $target -PathType Leaf) -and ([Convert]::ToBase64String([IO.File]::ReadAllBytes($target)) -ceq [Convert]::ToBase64String($bytes))
if(-not $matches){[IO.File]::WriteAllBytes($target,$bytes)}
if([Convert]::ToBase64String([IO.File]::ReadAllBytes($target)) -cne [Convert]::ToBase64String($bytes)){throw 'INSTALL_APPICO_READBACK_FAILED'}
# Squirrel registers ARP after its install hook. Seed app.ico now so its
# iconUrl fallback cannot create an unrelated ICO; later launches retry ARP.
if($null -eq $entry){return}
$icon=$exe+',0'
Set-ItemProperty -LiteralPath $key -Name DisplayIcon -Value $icon -Type String
if((Get-ItemProperty -LiteralPath $key).DisplayIcon -cne $icon){throw 'INSTALL_ICON_READBACK_FAILED'}
`;
}
