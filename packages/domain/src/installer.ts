// Installer-surface decisions for the Windows Squirrel lifecycle.
//
// Proven against the Squirrel.Windows source
// (UpdateManager.ApplyReleases.cs, CreateShortcutsForExecutable +
// linkTargetForVersionInfo + getLinkTarget):
//  - Update.exe --createShortcut names the .lnk from the exe version
//    resource (ProductName) falling back to the nuspec title, and targets
//    the version-independent shim <install-root>\<exeName>.
//  - Desktop shortcuts are flat: <Desktop>\<title>.lnk.
//  - Start Menu shortcuts ALWAYS live in a per-company subfolder:
//    <Programs>\<company>\<title>.lnk, where company is the exe CompanyName
//    falling back to the nuspec authors. A flat Programs\<title>.lnk can
//    never come from Update.exe, so this module owns the flat alias the
//    installer contract requires (created by the app during installer
//    launches, never by the read-only validator).
//  - Removal (--removeShortcut) deletes both Squirrel-known paths.
//  - Updates overwrite the same fixed paths (no duplicates); an update
//    skips shortcuts the user deleted (Squirrel updateOnly rule).
//
// Everything here is pure and platform-agnostic (Windows paths are built
// with explicit separators) so it runs under node:test on any OS.

import type { SquirrelAction } from './squirrel.js';

/**
 * Exact Update.exe argv for an installer event, or null when the event
 * needs no Update.exe call (obsolete). install/updated share ONE argv —
 * overwriting the same fixed paths is what makes reinstall duplicate-free.
 */
export function squirrelUpdateExeArgs(
  exeName: string,
  action: SquirrelAction,
): readonly string[] | null {
  if (action === 'install' || action === 'updated') {
    return ['--createShortcut', exeName];
  }
  if (action === 'uninstall') {
    return ['--removeShortcut', exeName];
  }
  return null;
}

/** `%AppData%\Microsoft\Windows\Start Menu\Programs` from an AppData root. */
export function startMenuProgramsDir(appData: string): string {
  return `${appData}\\Microsoft\\Windows\\Start Menu\\Programs`;
}

/** Flat contract shortcut path: <dir>\<productName>.lnk. */
export function flatShortcutPath(dir: string, productName: string): string {
  return `${dir}\\${productName}.lnk`;
}

/** Flat Start Menu alias path the installer contract requires. */
export function flatStartMenuShortcutPath(appData: string, productName: string): string {
  return flatShortcutPath(startMenuProgramsDir(appData), productName);
}

/**
 * Stable Squirrel shim target: <installRoot>\<exeName>. Derived from the
 * install root (sibling of the versioned app dir), never versioned, so
 * updates keep every shortcut valid without retargeting.
 */
export function stableShimTarget(installRoot: string, exeName: string): string {
  return `${installRoot}\\${exeName}`;
}

/** Escape a value for embedding in a PowerShell single-quoted string. */
export function quotePowerShellSingleQuoted(value: string): string {
  return `'${value.replace(/'/g, "''")}'`;
}

/**
 * Exact inbox-powershell script that (re)writes the flat Start Menu alias
 * via WScript.Shell. Save() overwrites, so reinstall/update cannot
 * duplicate; uninstall deletes the same computed path explicitly.
 */
export function buildStartMenuAliasScript(
  linkPath: string,
  targetPath: string,
  workingDirectory: string,
): string {
  const link = quotePowerShellSingleQuoted(linkPath);
  const target = quotePowerShellSingleQuoted(targetPath);
  const work = quotePowerShellSingleQuoted(workingDirectory);
  return (
    `$ws = New-Object -ComObject WScript.Shell; ` +
    `$sc = $ws.CreateShortcut(${link}); ` +
    `$sc.TargetPath = ${target}; ` +
    `$sc.WorkingDirectory = ${work}; ` +
    // Explicit icon: without IconLocation the alias inherits whatever icon
    // the shell resolves for the target, which is how a stale dark-atom
    // tile survives reinstalls. The packaged exe embeds the blue-M ICO.
    `$sc.IconLocation = ${target}; ` +
    `$sc.Save()`
  );
}

export type ShortcutPairVerdict =
  | 'pass'
  | 'fail-desktop-missing'
  | 'fail-startmenu-missing'
  | 'fail-both-missing';

/**
 * Contract verdict for the shortcut pair. A present Desktop shortcut never
 * excuses a missing Start Menu entry (the installed-app failure mode).
 */
export function evaluateShortcutPair(
  desktopPresent: boolean,
  startMenuPresent: boolean,
): ShortcutPairVerdict {
  if (desktopPresent && startMenuPresent) return 'pass';
  if (desktopPresent) return 'fail-startmenu-missing';
  if (startMenuPresent) return 'fail-desktop-missing';
  return 'fail-both-missing';
}

/** Raw uninstall-registry row; DisplayName is genuinely optional out there. */
export interface UninstallEntryData {
  readonly displayName?: unknown;
  readonly displayVersion?: unknown;
  readonly publisher?: unknown;
  readonly uninstallString?: unknown;
  readonly installLocation?: unknown;
}

/**
 * Find our product entry, ignoring rows without a string DisplayName
 * (orphaned/third-party keys). Mirrors the hardened validator filter:
 * existence is tested before the value is ever read.
 */
export function findProductUninstallEntry(
  entries: readonly UninstallEntryData[],
  productName: string,
): UninstallEntryData | null {
  const needle = productName.toLowerCase();
  for (const entry of entries) {
    if (typeof entry.displayName !== 'string') continue;
    if (entry.displayName.toLowerCase().includes(needle)) return entry;
  }
  return null;
}

/**
 * Fail-closed metadata problems for a found entry: display/product name
 * must match exactly (case-insensitive), uninstall information must be
 * present. Empty array means present and correct.
 */
export function validateProductMetadata(
  entry: UninstallEntryData,
  expectedName: string,
): string[] {
  const problems: string[] = [];
  if (
    typeof entry.displayName !== 'string' ||
    entry.displayName.toLowerCase() !== expectedName.toLowerCase()
  ) {
    problems.push('DISPLAY_NAME_MISMATCH');
  }
  if (
    typeof entry.uninstallString !== 'string' ||
    entry.uninstallString.trim() === ''
  ) {
    problems.push('UNINSTALL_STRING_MISSING');
  }
  return problems;
}
