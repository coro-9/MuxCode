// Squirrel (Windows installer) startup handling — runs BEFORE the
// single-instance lock, any window, and every service.
//
// Why: Squirrel launches the installed exe with `--squirrel-*` flags during
// install, update, and uninstall. Booting the full UI for those launches is
// what produces stray duplicate windows that outlive (or reopen after) the
// user's real window. Handling the event here and quitting immediately keeps
// installer launches invisible, creates/removes the Start Menu + Desktop
// shortcuts exactly once, and guarantees normal launches always open the
// single main window directly.

import { spawn, spawnSync } from 'node:child_process';
import { unlinkSync, mkdirSync, existsSync, readFileSync } from 'node:fs';
import { app, shell } from 'electron';
import { WINDOWS_APP_ID } from './identity.js';
import { basename, dirname, join, win32 } from 'node:path';
import { classifySquirrelArgv } from '@muse-code-desktop/domain/squirrel';
import { startSquirrelUninstallFinalizer } from './squirrel-uninstall-finalizer.js';
import {
  legacyShortcutCleanupScript,
  installedIconScript,
  shortcutIconRepairScript,
  INSTALLED_ICON_STDIN_COMMAND,
} from './legacy-shortcuts.js';
import {
  flatStartMenuShortcutPath,
  squirrelUpdateExeArgs,
} from '@muse-code-desktop/domain/installer';

/** Flat Start Menu alias the installer contract requires (validator asserts). */
export interface StartMenuAlias {
  readonly linkPath: string;
  readonly targetPath: string;
  readonly workingDirectory: string;
}

/** Product identity shared with the forge maker config and the validator. */
const PRODUCT_NAME = 'MuxCode';

export interface SquirrelDeps {
  readonly argv: readonly string[];
  readonly platform: string;
  readonly execPath: string;
  readonly spawnUpdateExe: (updateExe: string, args: readonly string[]) => void;
  /** Write the flat Start Menu alias (default: Electron shortcut API). */
  readonly ensureStartMenuAlias?: (alias: StartMenuAlias) => void;
  /** Delete the flat Start Menu alias on uninstall (default: guarded unlink). */
  readonly removeStartMenuAlias?: (linkPath: string) => void;
  readonly migrateIdentity?: () => void;
  readonly cleanupLegacyShortcuts?: (root: string) => void;
  readonly ensureInstalledIcon?: (root: string) => void;
  /** Repoint stale app-owned shortcut icons at the stable stub (default: guarded script). */
  readonly repairShortcutIcons?: (root: string) => void;
  /** Acquire the genuine uninstaller parent, then return. Never await cleanup
   * inside the callback that the parent itself is waiting for. */
  readonly startUninstallFinalizer?: (executable: string) => void;
  readonly quit: () => void;
}

/**
 * Handle a Squirrel installer event. Returns true when the launch WAS an
 * installer event: the caller must then skip ALL further initialization
 * (lock, windows, services) and let the process exit.
 */
export function handleSquirrelStartup(deps: SquirrelDeps): boolean {
  const event = classifySquirrelArgv(deps.argv, deps.platform);
  if (!event.handled) return false;
  // <root> is the version-independent install dir (sibling of app-<version>).
  const installRoot = join(dirname(deps.execPath), '..');
  const exeName = basename(deps.execPath);
  const updateArgs = squirrelUpdateExeArgs(exeName, event.action);
  let shortcutsReady = false;
  if (updateArgs) {
    // Update.exe lives next to the app folder: <root>/Update.exe.
    try {
      deps.spawnUpdateExe(join(installRoot, 'Update.exe'), updateArgs);
      shortcutsReady = true;
    } catch {
      // Installer bookkeeping is best-effort; quitting without booting the
      // UI is the load-bearing behavior and happens below regardless.
    }
  }
  // Squirrel places its own Start Menu shortcut in a per-company subfolder,
  // never at the flat contract path — so the installer lifecycle ensures
  // the flat alias itself (same fixed path every time: reinstall/update
  // overwrite, never duplicate). The read-only validator asserts it.
  const ensureAlias = deps.ensureStartMenuAlias ?? defaultEnsureStartMenuAlias;
  const removeAlias = deps.removeStartMenuAlias ?? defaultRemoveStartMenuAlias;
  try {
    if (event.action === 'install' || event.action === 'updated') {
      const appData = process.env['APPDATA'];
      if (appData) {
        ensureAlias({
          linkPath: flatStartMenuShortcutPath(appData, PRODUCT_NAME),
          targetPath: join(installRoot, exeName),
          workingDirectory: installRoot,
        });
        if (shortcutsReady && exeName.toLowerCase() === 'muxcode.exe') {
          deps.migrateIdentity?.();
          (deps.cleanupLegacyShortcuts ?? defaultCleanupLegacyShortcuts)(
            installRoot,
          );
          (deps.ensureInstalledIcon ?? defaultEnsureInstalledIcon)(installRoot);
        }
      }
    } else if (event.action === 'uninstall') {
      const appData = process.env['APPDATA'];
      if (appData) {
        removeAlias(flatStartMenuShortcutPath(appData, PRODUCT_NAME));
      }
    }
  } catch {
    // Best-effort like the Update.exe call above; the validator fails
    // loudly if the alias is ever actually missing.
  }
  if (event.action === 'uninstall') {
    try { (deps.startUninstallFinalizer ?? startSquirrelUninstallFinalizer)(deps.execPath); }
    catch { /* Native finalization is fail-closed; the real uninstaller may still exit. */ }
  }
  deps.quit();
  return true;
}

/** Synchronous hidden Update.exe invocation with a hard timeout. */
export function defaultSpawnUpdateExe(
  updateExe: string,
  args: readonly string[],
): void {
  const result = spawnSync(updateExe, [...args], {
    stdio: 'ignore',
    timeout: 20_000,
    windowsHide: true,
  });
  if (result.error || result.status !== 0)
    throw new Error('SHORTCUT_UPDATE_FAILED');
}

/** Write the flat alias with its explicit notification/taskbar identity. */
export function defaultEnsureStartMenuAlias(alias: StartMenuAlias): void {
  mkdirSync(dirname(alias.linkPath), { recursive: true });
  if (
    !shell.writeShortcutLink(alias.linkPath, 'create', {
      target: alias.targetPath,
      cwd: alias.workingDirectory,
      icon: alias.targetPath,
      iconIndex: 0,
      appUserModelId: WINDOWS_APP_ID,
    })
  )
    throw new Error('SHORTCUT_ALIAS_FAILED');
}
function defaultCleanupLegacyShortcuts(root: string): void {
  const result = spawnSync(
    'powershell.exe',
    [
      '-NoProfile',
      '-NonInteractive',
      '-Command',
      legacyShortcutCleanupScript(root),
    ],
    { stdio: 'ignore', timeout: 20_000, windowsHide: true },
  );
  if (result.error || result.status !== 0)
    throw new Error('SHORTCUT_MIGRATION_FAILED');
}
function defaultEnsureInstalledIcon(root: string): void {
  // Electron's fs reads inside app.asar. Preserve the whole accepted ICO,
  // including 16px, instead of depending on Squirrel's remote iconUrl.
  const iconBytes = readFileSync(join(app.getAppPath(), 'assets', 'icon.ico'));
  const result = spawnSync(
    'powershell.exe',
    ['-NoProfile', '-NonInteractive', '-Command', INSTALLED_ICON_STDIN_COMMAND],
    {
      // ICO payloads exceed Windows' command-line limit; send via stdin.
      input: installedIconScript(root, iconBytes),
      stdio: ['pipe', 'ignore', 'ignore'], timeout: 20_000, windowsHide: true,
    },
  );
  if (result.error || result.status !== 0)
    throw new Error('INSTALLED_ICON_FAILED');
}

function defaultRepairShortcutIcons(root: string): void {
  const result = spawnSync(
    'powershell.exe',
    ['-NoProfile', '-NonInteractive', '-Command', INSTALLED_ICON_STDIN_COMMAND],
    {
      input: shortcutIconRepairScript(root),
      stdio: ['pipe', 'ignore', 'ignore'], timeout: 20_000, windowsHide: true,
    },
  );
  if (result.error || result.status !== 0)
    throw new Error('SHORTCUT_ICON_REPAIR_FAILED');
}

/** Squirrel may register ARP after its installer event. Retry on installed launches. */
export function ensureInstalledPresentation(
  execPath: string,
  platform: string,
  deps: {
    exists: (path: string) => boolean;
    ensure: (root: string) => void;
    repairIcons?: (root: string) => void;
  } = {
    exists: existsSync,
    ensure: defaultEnsureInstalledIcon,
  },
): void {
  if (
    platform !== 'win32' ||
    win32.basename(execPath).toLowerCase() !== 'muxcode.exe'
  )
    return;
  const appDir = win32.dirname(execPath);
  if (!/^app-\d[^\\/]*$/i.test(win32.basename(appDir))) return;
  const root = win32.dirname(appDir);
  if (
    !deps.exists(win32.join(root, 'Update.exe')) ||
    !deps.exists(win32.join(root, 'muxcode.exe'))
  )
    return;
  deps.ensure(root); // The script additionally verifies the exact ARP owner and reads back.
  // Icon repair is best-effort and never blocks launch: it only repoints
  // app-owned links at the stable stub, never lifecycle or foreign links.
  try {
    (deps.repairIcons ?? defaultRepairShortcutIcons)(root);
  } catch {
    // A stale blank icon is cosmetic; the launch must still succeed.
  }
}

/** Same installed ownership/readback script, asynchronously after the shell paints. */
export async function ensureInstalledPresentationAsync(execPath: string, platform: string): Promise<void> {
  let installedRoot: string | undefined;
  ensureInstalledPresentation(execPath, platform, { exists: existsSync, ensure: root => { installedRoot = root; } });
  if (!installedRoot) return;
  const bytes = readFileSync(join(app.getAppPath(), 'assets', 'icon.ico'));
  await new Promise<void>((resolve, reject) => {
    const child = spawn('powershell.exe', ['-NoProfile','-NonInteractive','-Command',INSTALLED_ICON_STDIN_COMMAND], {
      windowsHide: true, stdio: ['pipe','ignore','ignore'], timeout: 20_000,
    });
    child.on('error', reject);
    child.on('close', code => code === 0 ? resolve() : reject(new Error('INSTALLED_ICON_FAILED')));
    child.stdin.on('error', () => undefined);
    child.stdin.end(installedIconScript(installedRoot!, bytes));
  });
  // Stale shortcut icons (blank after an upgrade moved the versioned icon
  // path) repair best-effort here too; icon-cache wipes are never done.
  await new Promise<void>((resolve) => {
    const child = spawn('powershell.exe', ['-NoProfile','-NonInteractive','-Command',INSTALLED_ICON_STDIN_COMMAND], {
      windowsHide: true, stdio: ['pipe','ignore','ignore'], timeout: 20_000,
    });
    child.on('error', () => resolve());
    child.on('close', () => resolve());
    child.stdin.on('error', () => undefined);
    child.stdin.end(shortcutIconRepairScript(installedRoot!));
  });
}

/** Delete the flat alias; a missing file is not an error. */
export function defaultRemoveStartMenuAlias(linkPath: string): void {
  try {
    unlinkSync(linkPath);
  } catch {
    // Already gone — uninstall must still succeed.
  }
}
