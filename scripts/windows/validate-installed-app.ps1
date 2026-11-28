#Requires -Version 5.1
# Read-only installed Windows evidence. Run only after the later authorized install.
param([string]$ProductName = 'MuxCode')
Set-StrictMode -Version Latest
$ErrorActionPreference = 'Stop'
$failures = @()
$appRoot = [IO.Path]::GetFullPath((Join-Path $env:LocalAppData 'muse_code_desktop_windows')).TrimEnd('\')
$expectedId = 'com.squirrel.muse_code_desktop_windows.muxcode'
$ws = New-Object -ComObject WScript.Shell
$shellApp = New-Object -ComObject Shell.Application
function Check([string]$Name, [scriptblock]$Body) {
  try { & $Body; Write-Host "PASS: $Name" }
  catch { $script:failures += $Name; Write-Host "FAIL: $Name -- $($_.Exception.Message)" }
}
function OwnedPath([string]$Path) {
  return [IO.Path]::GetFullPath($Path).StartsWith($appRoot + '\', [StringComparison]::OrdinalIgnoreCase)
}
function CheckShortcut([string]$Path) {
  if (-not (Test-Path -LiteralPath $Path -PathType Leaf)) { throw "missing $Path" }
  $link = $ws.CreateShortcut($Path)
  if (-not (OwnedPath $link.TargetPath) -or -not (Test-Path -LiteralPath $link.TargetPath -PathType Leaf)) { throw 'Target is missing or outside this install' }
  $name = [IO.Path]::GetFileName($link.TargetPath)
  $stable = $link.TargetPath -ieq (Join-Path $appRoot 'muxcode.exe') -and [string]::IsNullOrWhiteSpace($link.Arguments)
  $update = $link.TargetPath -ieq (Join-Path $appRoot 'Update.exe') -and $link.Arguments -match '^--processStart\s+"?muxcode(?:\.exe)?"?$'
  if (-not ($stable -or $update)) { throw 'Target/arguments do not resolve the stable MuxCode executable' }
  $folder = $shellApp.NameSpace((Split-Path -Parent $Path))
  $item = $folder.ParseName((Split-Path -Leaf $Path))
  if ($item.ExtendedProperty('System.AppUserModel.ID') -cne $expectedId) { throw 'Shortcut AppUserModelID mismatch' }
  $iconPath = ($link.IconLocation -replace ',\s*-?\d+$','').Trim('"')
  if (-not $iconPath -or -not (OwnedPath $iconPath) -or [IO.Path]::GetFileName($iconPath) -ine 'muxcode.exe') { throw 'Shortcut does not use the embedded MuxCode icon' }
}
$programs = [Environment]::GetFolderPath('Programs')
$desktop = [Environment]::GetFolderPath('DesktopDirectory')
Check 'start-menu-target-arguments-icon-AUMID' { CheckShortcut (Join-Path $programs ($ProductName + '.lnk')) }
Check 'desktop-target-arguments-icon-AUMID' { CheckShortcut (Join-Path $desktop ($ProductName + '.lnk')) }
Check 'new-executable-PE-identity' {
  $executables = @(Get-ChildItem -LiteralPath $appRoot -Directory -Filter 'app-*' | ForEach-Object { Get-Item -LiteralPath (Join-Path $_.FullName 'muxcode.exe') -ErrorAction SilentlyContinue })
  if ($executables.Count -eq 0) { throw 'No versioned MuxCode executable' }
  foreach ($exe in $executables) {
    if ($exe.VersionInfo.ProductName -cne 'MuxCode' -or $exe.VersionInfo.FileDescription -cne 'MuxCode') { throw 'PE ProductName/FileDescription mismatch' }
  }
}
Check 'owned-legacy-shortcuts-absent' {
  $oldLinks = @((Join-Path $programs 'Muse Code.lnk'), (Join-Path $programs 'Muse Code Desktop Windows Contributors\Muse Code.lnk'), (Join-Path $desktop 'Muse Code.lnk'))
  foreach ($old in $oldLinks) {
    if (Test-Path -LiteralPath $old) {
      $link = $ws.CreateShortcut($old)
      if ((OwnedPath $link.TargetPath) -and ([IO.Path]::GetFileName($link.TargetPath) -ieq 'muse-code.exe' -or $link.Arguments -match 'muse-code')) { throw "Owned legacy link remains: $old" }
    }
  }
}
Check 'Installed-Apps-identity-and-embedded-icon' {
  $key = 'HKCU:\Software\Microsoft\Windows\CurrentVersion\Uninstall\muse_code_desktop_windows'
  $entry = Get-ItemProperty -LiteralPath $key
  if ($entry.DisplayName -cne 'MuxCode') { throw 'Installed Apps DisplayName mismatch' }
  $updater = Join-Path $appRoot 'Update.exe'
  if ($entry.UninstallString -notmatch ('^"?' + [regex]::Escape($updater) + '"?\s+--uninstall(?:\s|$)')) { throw 'Uninstall ownership mismatch' }
  # Squirrel DisplayIcon lifecycle (proven natively): at install time Squirrel
  # writes the extracted icon file <appRoot>\app.ico (PRE-FIRST-LAUNCH state);
  # on first Update.exe --processStart it reconciles the entry to the
  # exe-hosted form <appRoot>\muxcode.exe,0 (POST-FIRST-LAUNCH state). Both
  # are canonical Squirrel states for the SAME healthy install — this is not
  # "accept either because the right value is unknown". Exactly these two
  # app-owned forms pass; every other value fails, including other indexes,
  # other executables, external/sibling/traversal paths, and malformed
  # resource suffixes. Paths compare normalized (full path, case-insensitive
  # per the Windows path contract); ownership is exact-equality, never a
  # StartsWith grant.
  $rawIcon = [string]$entry.DisplayIcon
  $iconFile = [IO.Path]::GetFullPath((Join-Path $appRoot 'app.ico'))
  $exeIcon = [IO.Path]::GetFullPath((Join-Path $appRoot 'muxcode.exe'))
  $trimmed = $rawIcon.Trim()
  if ([IO.Path]::GetFullPath($trimmed) -ieq $iconFile) {
    # Form A (pre-first-launch): extracted ICO file. Must exist, stay owned,
    # and parse as a real ICO resource (magic 00 00 01 00, >=1 frame, >=1KB)
    # without pinning artwork bytes, so a later logo swap keeps this green.
    if (-not (Test-Path -LiteralPath $iconFile -PathType Leaf)) { throw 'Squirrel DisplayIcon target missing' }
    if (-not (OwnedPath $iconFile)) { throw 'DisplayIcon resolves outside this install' }
    $iconBytes = [IO.File]::ReadAllBytes($iconFile)
    $frames = [BitConverter]::ToUInt16($iconBytes, 4)
    if ($iconBytes.Length -lt 1024 -or $iconBytes[0] -ne 0 -or $iconBytes[1] -ne 0 -or $iconBytes[2] -ne 1 -or $iconBytes[3] -ne 0 -or $frames -lt 1) { throw 'DisplayIcon is not a valid installed icon resource' }
  } elseif ($trimmed -match '^(?<path>.+?),\s*(?<index>-?\d+)\s*$') {
    # Form B (post-first-launch): exe-hosted icon resource. Capture the groups
    # FIRST: any later -match below would clobber the $Matches table.
    $exePath = $Matches.path.Trim()
    $iconIndex = $Matches.index
    # The path part may carry one layer of registry quoting; embedded quotes
    # are an escape.
    if ($exePath.Length -ge 2 -and $exePath.StartsWith('"') -and $exePath.EndsWith('"')) { $exePath = $exePath.Substring(1, $exePath.Length - 2) }
    if ($exePath -match '"') { throw 'Installed Apps DisplayIcon mismatch' }
    if ($iconIndex -cne '0') { throw 'Installed Apps DisplayIcon resource index mismatch' }
    if ([IO.Path]::GetFullPath($exePath) -ine $exeIcon) { throw 'Installed Apps DisplayIcon mismatch' }
    if (-not (Test-Path -LiteralPath $exeIcon -PathType Leaf)) { throw 'Squirrel DisplayIcon executable missing' }
    if (-not (OwnedPath $exeIcon)) { throw 'DisplayIcon resolves outside this install' }
    # Prove the pinned executable actually hosts a usable icon without
    # coupling to artwork bytes. Fail closed if the proof API is unavailable.
    Add-Type -AssemblyName System.Drawing
    $associated = [System.Drawing.Icon]::ExtractAssociatedIcon($exeIcon)
    if ($null -eq $associated) { throw 'DisplayIcon executable hosts no usable icon resource' }
    $associated.Dispose()
  } else {
    throw 'Installed Apps DisplayIcon mismatch'
  }
  Write-Host "  DisplayVersion: $($entry.DisplayVersion)"
}
Write-Host 'Task Manager, tray, pin refresh, startup enablement and visual icon acceptance require the separate human installed review.'
if ($failures.Count) { Write-Error 'validate-installed-app FAILED'; exit 1 }
Write-Host 'validate-installed-app OK'