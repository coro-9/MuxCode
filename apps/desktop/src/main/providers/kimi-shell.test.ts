import { it } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, writeFileSync, rmSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { tmpdir } from 'node:os';
import { resolveKimiShell, probeGitBash } from './kimi-shell.js';

it('K1: standard, nonstandard, explicit, unsupported Cygwin, stale and missing shells', () => {
  const root = mkdtempSync(join(tmpdir(), 'kimi-shell-'));
  const pf = join(root, 'ProgramFiles'), standard = join(pf, 'Git', 'bin', 'bash.exe'), custom = join(root, 'custom', 'usr', 'bin', 'bash.exe');
  try {
    for (const path of [standard, custom]) { mkdirSync(dirname(path), { recursive: true }); writeFileSync(path, 'fixture'); }
    const version = () => 'GNU bash, version 5.3.15(2)-release (x86_64-pc-cygwin)';
    const verified = () => true;
    assert.equal(resolveKimiShell({ ProgramFiles: pf }, () => '', version, verified), standard);
    assert.equal(resolveKimiShell({}, () => join(root, 'custom', 'cmd', 'git.exe'), version, verified), custom);
    assert.equal(resolveKimiShell({ KIMI_SHELL_PATH: custom }, () => '', version, verified), custom);
    assert.throws(() => resolveKimiShell({ KIMI_SHELL_PATH: custom }, () => '', version, () => false), /Setup required/);
    assert.throws(() => resolveKimiShell({ KIMI_SHELL_PATH: join(root, 'missing', 'bash.exe') }, () => '', version, verified), /KIMI_SHELL_PATH/);
    assert.throws(() => resolveKimiShell({}, () => '', version, verified), /Setup required/);
    // Even a convincing version banner is insufficient without Git-for-Windows layout.
    assert.throws(() => probeGitBash(custom, {}));
  } finally { rmSync(root, { recursive: true, force: true }); }
});

it('K1: installed Git Bash passes real no-profile, zero-inference capability probe', { skip: process.platform !== 'win32' }, () => {
  assert.ok(process.env.KIMI_SHELL_PATH,'explicit selected Git Bash fixture path required');
  const path = resolveKimiShell({ ...process.env, KIMI_SHELL_PATH: process.env.KIMI_SHELL_PATH });
  assert.equal(probeGitBash(path, process.env), true);
  assert.equal(resolveKimiShell({ ...process.env, KIMI_SHELL_PATH: path }), path);
});
