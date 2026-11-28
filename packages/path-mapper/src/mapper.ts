// PathMapper: Windows <-> WSL path conversion + confinement checks.
// Pure module: no fs access (callers resolve symlinks), no shell, no I/O.

export interface MappedPaths {
  /** Canonical Windows path, the user-facing authority. */
  readonly windowsPath: string;
  /** Runtime (WSL) path handed to the Muse host. */
  readonly runtimePath: string;
}

export type PathKind =
  | 'drive' | 'unc' | 'wsl' | 'relative' | 'unsupported';

export function classifyWindowsPath(p: string): PathKind {
  if (/^[A-Za-z]:[\\/]/.test(p)) return 'drive';
  // `\\wsl$\…` / `\\wsl\…` is UNC-shaped: test WSL before generic UNC.
  if (/^\\\\wsl(\$|\\|\/)/i.test(p)) return 'wsl';
  if (/^\\\\[^\\]+\\[^\\]+/.test(p)) return 'unc';
  if (/^(?![A-Za-z]:|\\\\).+/.test(p) && !p.startsWith('/') && !/^[A-Za-z]+:\/\//.test(p)) {
    return p.includes('/') && !p.includes('\\') ? 'relative' : 'relative';
  }
  if (p.startsWith('/')) return 'wsl';
  return 'unsupported';
}

/** Normalize separators to `\`, collapse runs, strip trailing sep (not root). */
export function canonicalizeWindowsPath(p: string): string {
  let out = p.replace(/\//g, '\\').replace(/\\{2,}/g, (m) => (m.startsWith('\\\\') ? m : '\\'));
  // Preserve UNC prefix.
  if (out.startsWith('\\\\')) {
    out = '\\\\' + out.slice(2).replace(/\\{2,}/g, '\\');
  }
  if (out.length > 3 && out.endsWith('\\')) out = out.slice(0, -1);
  // Lexically resolve `.` / `..` (pure; callers additionally resolve links).
  const isUnc = out.startsWith('\\\\');
  const prefix = isUnc ? '\\\\' : '';
  const body = isUnc ? out.slice(2) : out;
  const drive = /^[A-Za-z]:\\?/.exec(body)?.[0] ?? '';
  const rest = body.slice(drive.length).split('\\').filter((s) => s.length > 0);
  const stack: string[] = [];
  for (const seg of rest) {
    if (seg === '.') continue;
    if (seg === '..') {
      if (stack.length > 0) stack.pop();
      continue;
    }
    stack.push(seg);
  }
  const joined = drive && !drive.endsWith('\\') ? drive + '\\' : drive;
  return prefix + joined + stack.join('\\') || prefix + joined || out;
}

/**
 * Convert a Windows drive path to its WSL mount form under an explicit
 * mount root. `C:\foo bar` -> `/mnt/c/foo bar` by default. The root is a
 * parameter (not a constant) because users can relocate the automount
 * root in wsl.conf — callers that probed the distro (wslpath) pass what
 * the distro reported; only the unprobed fallback uses `/mnt`.
 * UNC/relative/URL inputs throw.
 */
export function windowsToWslUnderRoot(windowsPath: string, mountRoot = '/mnt'): string {
  if (!/^\/[^\0-\x1f]+$/.test(mountRoot)) throw new Error(`PATH_BAD_MOUNT_ROOT: ${mountRoot}`);
  const root = mountRoot.endsWith('/') && mountRoot.length > 1
    ? mountRoot.slice(0, -1)
    : mountRoot;
  const canon = canonicalizeWindowsPath(windowsPath);
  const m = /^([A-Za-z]):\\(.*)$/.exec(canon);
  if (!m) throw new Error(`PATH_NOT_MAPPABLE: ${canon}`);
  const drive = m[1]?.toLowerCase();
  const rest = (m[2] ?? '').replace(/\\/g, '/');
  return rest ? `${root}/${drive}/${rest}` : `${root}/${drive}`;
}

/**
 * Convert a Windows drive path to its default WSL mount form.
 * `C:\foo bar` -> `/mnt/c/foo bar`. UNC/relative/URL inputs throw.
 */
export function windowsToWsl(windowsPath: string): string {
  return windowsToWslUnderRoot(windowsPath, '/mnt');
}

/** Convert a `/mnt/<drive>/…` path back to Windows form. */
export function wslToWindows(wslPath: string): string {
  const m = /^\/mnt\/([a-z])(\/(.*))?$/.exec(wslPath);
  if (!m) throw new Error(`PATH_NOT_MAPPABLE: ${wslPath}`);
  const drive = (m[1] ?? 'c').toUpperCase();
  const rest = (m[3] ?? '').replace(/\//g, '\\');
  return rest ? `${drive}:\\${rest}` : `${drive}:\\`;
}

/**
 * Confinement check: is `candidate` inside `root` (both canonical Windows
 * paths)? Case-insensitive drive + segments, boundary-aware (no `C:\proj2`
 * matching `C:\proj`).
 */
export function isInsideRoot(root: string, candidate: string): boolean {
  const r = canonicalizeWindowsPath(root).toLowerCase();
  const c = canonicalizeWindowsPath(candidate).toLowerCase();
  if (c === r) return true;
  return c.startsWith(r.endsWith('\\') ? r : r + '\\');
}
