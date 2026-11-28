import { it } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, rmSync } from 'node:fs';
import { join, delimiter } from 'node:path';
import { tmpdir } from 'node:os';
import { trustedToolDirs } from './dev-tool-paths.js';
import { privateRuntimeOptions } from './private-runtime.js';
import { resolveTestRunnerExe, type RunnerLookupIo } from '../muxboost/eco-executor.js';

it('G1: Grok sanitized child executes installed Python, Node/npm and Git by ordinary command', { skip: process.platform !== 'win32' }, () => {
  const root = mkdtempSync(join(tmpdir(), 'grok-toolchain-'));
  try {
    const source: NodeJS.ProcessEnv = { ...process.env, XAI_API_KEY: 'synthetic-canary', KIMI_API_KEY: 'synthetic-canary', OPENAI_API_KEY: 'synthetic-canary' };
    const before = JSON.stringify(source);
    const dirs = trustedToolDirs();
    const { env, cwd } = privateRuntimeOptions(root, 'grok', undefined, source, dirs);
    for (const [command, args, pattern] of [
      ['python', ['-c', 'print("GROK_PYTHON_OK")'], /GROK_PYTHON_OK/],
      ['node', ['--version'], /v\d+/],
      ['git', ['--version'], /git version/],
      [join(process.env.SystemRoot!, 'System32', 'cmd.exe'), ['/d', '/c', 'npm --version'], /\d+\.\d+\.\d+/],
    ] as const) {
      const r = spawnSync(command, [...args], { env, cwd, windowsHide: true, timeout: 10000, encoding: 'utf8' });
      assert.equal(r.status, 0, `${command}: ${r.error ?? r.stderr}`);
      assert.match(r.stdout, pattern);
    }
    for (const key of ['XAI_API_KEY', 'KIMI_API_KEY', 'OPENAI_API_KEY']) assert.equal(env[key], undefined);
    assert.equal(JSON.stringify(source), before);
    const sysroot = source.SystemRoot ?? source.SYSTEMROOT ?? 'C:\\Windows';
    assert.ok((env.PATH ?? '').split(delimiter).every(dir => dirs.includes(dir) || dir.startsWith(sysroot)));
  } finally { rmSync(root, { recursive: true, force: true }); }
});

it('G1: WindowsApps and bootstrap Python rejected; absent runtimes stay absent', { skip: process.platform !== 'win32' }, () => {
  const alias = 'C:\\Users\\fixture\\AppData\\Local\\Microsoft\\WindowsApps\\python.exe';
  const bootstrap = 'C:\\fixture\\bootstrap\\python.exe';
  const probes: string[] = [];
  const io: RunnerLookupIo = {
    listPathHits: () => [alias, bootstrap], declaredCandidates: () => [], isRunnableFile: () => true,
    probeVersion: exe => { probes.push(exe); return 'Installing Python'; },
  };
  assert.throws(() => resolveTestRunnerExe('python', io), /ECO_RUNTIME_UNAVAILABLE/);
  assert.ok(!probes.includes(alias));
  assert.deepEqual(trustedToolDirs(['python', 'node', 'git'], () => { throw Error('ECO_RUNTIME_UNAVAILABLE'); }), []);
});
