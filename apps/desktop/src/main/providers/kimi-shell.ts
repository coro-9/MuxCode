import { execFileSync } from 'node:child_process';
import { statSync, realpathSync } from 'node:fs';
import { basename, dirname, isAbsolute, join, resolve } from 'node:path';
import { resolveTestRunnerExe } from '../muxboost/eco-executor.js';
import { ProviderFault } from './core.js';
import { ownedPath } from './owned-path.js';
import { subscriptionEnvironment } from './rpc.js';

/** A Bash banner alone cannot distinguish Git for Windows from standalone
 * Cygwin. Check the installation layout and a no-profile local capability
 * probe. In particular, newer Git Bash builds may use a pc-cygwin triple. */
export function probeGitBash(path: string, source: NodeJS.ProcessEnv): boolean {
  const bin = dirname(path);
  const root = basename(dirname(bin)).toLowerCase() === 'usr' ? resolve(bin, '../..') : resolve(bin, '..');
  for (const relative of ['git-bash.exe', 'cmd/git.exe', 'usr/bin/msys-2.0.dll', 'usr/bin/uname.exe', 'usr/bin/cygpath.exe']) {
    const file = ownedPath(root, join(root, relative));
    if (!statSync(file).isFile() || !statSync(file).size) return false;
  }
  // No inherited shell startup, Git config, API keys, or arbitrary PATH.
  const env = subscriptionEnvironment(source);
  for (const key of Object.keys(env)) if (/^(BASH_ENV|ENV|SHELLOPTS|BASHOPTS|CDPATH|PATH|GIT_.*)$/i.test(key)) delete env[key];
  env.PATH = join(root, 'usr', 'bin');
  env.GIT_CONFIG_NOSYSTEM = '1';
  env.GIT_CONFIG_GLOBAL = process.platform === 'win32' ? 'NUL' : '/dev/null';
  const output = execFileSync(path, ['--noprofile', '--norc', '-c', '/usr/bin/uname.exe -s && /cmd/git.exe --version && /usr/bin/cygpath.exe -w /'], {
    windowsHide: true, timeout: 3000, maxBuffer: 16384, encoding: 'utf8', env,
  }).trim().split(/\r?\n/);
  return /^(?:MINGW\d*|MSYS)_NT-/i.test(output[0] ?? '')
    && /^git version \d.*\.windows\.\d/i.test(output[1] ?? '')
    && realpathSync(output[2] ?? '').toLowerCase() === realpathSync(root).toLowerCase();
}

export function resolveKimiShell(
  source: NodeJS.ProcessEnv = process.env,
  resolveGit: () => string = () => resolveTestRunnerExe('git'),
  probe: (path: string) => string = path => execFileSync(path, ['--noprofile', '--norc', '--version'], {
    windowsHide: true, timeout: 3000, maxBuffer: 16384, encoding: 'utf8', env: subscriptionEnvironment(source),
  }),
  compatible: (path: string) => boolean = path => probeGitBash(path, source),
): string {
  const override = source.KIMI_SHELL_PATH;
  const candidates: string[] = [];
  if (override) candidates.push(override);
  else {
    for (const root of [source.ProgramFiles, source['ProgramFiles(x86)']]) if (root && isAbsolute(root))
      candidates.push(join(root, 'Git', 'bin', 'bash.exe'), join(root, 'Git', 'usr', 'bin', 'bash.exe'));
    try {
      const git = resolveGit();
      if (isAbsolute(git) && basename(git).toLowerCase() === 'git.exe')
        candidates.push(join(dirname(git), 'bash.exe'), join(dirname(git), '..', 'bin', 'bash.exe'), join(dirname(git), '..', 'usr', 'bin', 'bash.exe'));
    } catch { /* Missing verified Git installation. */ }
  }
  for (const candidate of [...new Set(candidates)]) try {
    if (!isAbsolute(candidate) || basename(candidate).toLowerCase() !== 'bash.exe') continue;
    const path = ownedPath(dirname(candidate), candidate);
    if (!statSync(path).isFile() || !statSync(path).size) continue;
    const version = probe(path);
    if (/GNU bash, version /i.test(version) && compatible(path)) return realpathSync(path);
  } catch { /* Stale, linked, invalid, or timed-out shell. */ }
  throw new ProviderFault('setup-required', override
    ? 'Setup required: KIMI_SHELL_PATH must point to a working Git Bash bash.exe.'
    : 'Setup required: install Git for Windows with Git Bash, or set KIMI_SHELL_PATH to a verified bash.exe.');
}
