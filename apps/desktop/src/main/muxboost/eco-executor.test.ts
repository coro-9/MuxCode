// Trusted Eco executor tests (beta.13.3, BR-11..BR-19).
// Source-level only: real MuxBoostLocalActionAuthority over a tmp project
// root for mutation/approval behavior, fake process runner + fake VS Code
// opener elsewhere. Run on Windows: scripts/windows/desktop-tests.ps1.
import { describe, it, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, writeFileSync, readdirSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { randomUUID } from 'node:crypto';
import {
  TrustedEcoExecutor,
  resolveEcoReadTarget,
  resolveTestRunnerExe,
  spawnProcessRunner,
  type EcoExecutionScope,
  type EcoProcessResult,
  type RunnerLookupIo,
} from './eco-executor.js';
import { MuxBoostLocalActionAuthority } from './local-action-authority.js';
import {
  validateEcoDelegateCall,
  type EcoDelegateCall,
  type EcoDelegationBinding,
  type EcoDelegationResult,
  type EcoDelegationTelemetry,
} from '../../muxboost/eco-contracts.js';

let root = '';
// Fixture roots must live outside production-protected roots: the shared
// authority correctly refuses project roots under AppData, and node:os
// tmpdir() is inside it on Windows, so fixtures anchor under the user
// home directory (same precedent as local-approval-modes.test.ts).
before(() => {
  root = mkdtempSync(join(homedir(), 'muxcode-test-eco-'));
  writeFileSync(join(root, 'notes.txt'), 'alpha\nbeta\ngamma\n');
  writeFileSync(join(root, 'secret.txt'), 'api_key = "SECRET-ABC-123"\n');
  writeFileSync(join(root, 'big.txt'), 'x\n'.repeat(500));
  const large: string[] = [];
  for (let i = 0; i < 20000; i++) large.push('0123456789');
  writeFileSync(join(root, 'large.txt'), large.join('\n'));
});
after(() => {
  rmSync(root, { recursive: true, force: true });
});

const PROVENANCE_VALUES = new Set([
  'PROVIDER_REPORTED',
  'MUXCODE_EXACT',
  'DETERMINISTIC_ESTIMATE',
  'UNAVAILABLE',
]);

function bindingFor(op: EcoDelegateCall['operation']): EcoDelegationBinding {
  const cls = (
    {
      read_file: 'file_read',
      apply_patch: 'file_write',
      write_file: 'file_write',
      run_test: 'test',
      windows_os_info: 'windows',
      vscode_open: 'vscode',
      compress: 'compression',
    } as const
  )[op];
  return {
    delegationId: randomUUID(),
    conversationId: 'conv-1',
    parentRunId: 'run-1',
    providerId: 'muse',
    generation: 7,
    projectId: 'proj-1',
    operationClass: cls,
    createdAt: new Date().toISOString(),
  };
}

function scopeWith(signal?: AbortSignal): EcoExecutionScope {
  return {
    conversationId: 'conv-1',
    runId: 'run-1',
    generation: '7',
    signal: signal ?? new AbortController().signal,
    current: () => true,
  };
}

interface Fixture {
  executor: TrustedEcoExecutor;
  authority: MuxBoostLocalActionAuthority;
  processes: { exe: string; argv: readonly string[] }[];
  vscodeCalls: { kind: string; projectPath: string; relativePath?: string; line?: number }[];
}

function fixture(processImpl?: (exe: string, argv: readonly string[]) => Promise<EcoProcessResult>): Fixture {
  const processes: Fixture['processes'] = [];
  const vscodeCalls: Fixture['vscodeCalls'] = [];
  const authority = new MuxBoostLocalActionAuthority(async () => root, []);
  const executor = new TrustedEcoExecutor({
    resolveProject: async (id: string) => {
      if (id !== 'proj-1') throw new Error('PROJECT_NOT_AUTHORIZED');
      return root;
    },
    actions: authority,
    vscode: {
      openProject: async (projectPath) => {
        vscodeCalls.push({ kind: 'project', projectPath });
        return { opened: true as const };
      },
      openFile: async (projectPath, relativePath, line) => {
        vscodeCalls.push({ kind: 'file', projectPath, relativePath, line });
        return { opened: true as const };
      },
    },
    runProcess: async (exe, argv, options) => {
      processes.push({ exe, argv });
      if (processImpl) return processImpl(exe, argv);
      return { exitCode: 0, stdout: '', stderr: '', truncated: false, timedOut: false };
    },
    // Identity resolver keeps these plumbing tests focused on argv/approval
    // behavior; deterministic resolution itself is pinned by the ERT suite
    // below with explicit resolvers and the real resolveTestRunnerExe.
    resolveRunner: (runner: string) => runner,
  });
  return { executor, authority, processes, vscodeCalls };
}

async function run(
  f: Fixture,
  call: EcoDelegateCall,
  signal?: AbortSignal,
): Promise<EcoDelegationResult> {
  return f.executor.execute(call, bindingFor(call.operation), scopeWith(signal));
}

function assertTelemetrySane(t: EcoDelegationTelemetry, delegationId: string): void {
  assert.equal(t.delegation_id, delegationId);
  assert.equal(t.parent_run_id, 'run-1');
  // BR-18: unavailable token fields are null, never zero.
  assert.equal(t.input_tokens, null);
  assert.equal(t.output_tokens, null);
  assert.equal(t.eco_model, null);
  for (const v of Object.values(t.provenance)) assert.ok(PROVENANCE_VALUES.has(v), String(v));
  assert.equal(t.provenance.input_tokens, 'UNAVAILABLE');
  assert.equal(t.provenance.output_tokens, 'UNAVAILABLE');
  assert.equal(t.provenance.eco_model, 'UNAVAILABLE');
}

describe('eco executor reads (BR-12)', () => {
  it('reads a bounded range with byte accounting', async () => {
    const f = fixture();
    const r = await run(f, { operation: 'read_file', path: 'notes.txt', lineStart: 1, lineEnd: 2 });
    assert.equal(r.status, 'OK');
    assert.equal(r.data['text'], 'alpha\nbeta');
    assert.deepEqual(r.filesRead, ['notes.txt']);
    assert.equal(r.telemetry.file_read_calls, 1);
    assert.ok(r.telemetry.file_read_bytes > 0);
    assertTelemetrySane(r.telemetry, r.delegationId);
  });
  it('rejects project escape, absolute paths, and credential files', async () => {
    const f = fixture();
    for (const path of ['../outside.txt', 'sub/../../x.txt', 'C:/Windows/x.txt', '/etc/passwd', 'credentials.json', 'auth/token.txt']) {
      const r = await run(f, { operation: 'read_file', path });
      assert.equal(r.status, 'FAILED', path);
      assert.match(String(r.error), /ECO_(PATH|LINK)_DENIED/);
    }
    assert.deepEqual(f.processes, []);
  });
  it('caps lines and rejects out-of-range windows', async () => {
    const f = fixture();
    const capped = await run(f, { operation: 'read_file', path: 'big.txt' });
    assert.equal(capped.status, 'OK');
    assert.equal(String(capped.data['text']).split('\n').length, 120);
    assert.equal(capped.truncated, true);
    const bad = await run(f, { operation: 'read_file', path: 'notes.txt', lineStart: 50, lineEnd: 60 });
    assert.equal(bad.status, 'FAILED');
    assert.equal(bad.error, 'ECO_RANGE_DENIED');
  });
  it('rejects oversized files', async () => {
    const f = fixture();
    const r = await run(f, { operation: 'read_file', path: 'large.txt' });
    assert.equal(r.status, 'FAILED');
    assert.equal(r.error, 'ECO_FILE_TOO_LARGE');
  });
  it('resolveEcoReadTarget rejects symlinks only via live fs; pure escapes statically', () => {
    assert.throws(() => resolveEcoReadTarget(root, '..'), /ECO_PATH_DENIED/);
    assert.throws(() => resolveEcoReadTarget(root, 'a/../../b'), /ECO_PATH_DENIED/);
  });
  it('BR-06/BR-07: unknown project ids fail closed before any IO', async () => {
    const f = fixture();
    const r = await f.executor.execute(
      { operation: 'read_file', path: 'notes.txt' },
      { ...bindingFor('read_file'), projectId: 'proj-evil' },
      scopeWith(),
    );
    assert.equal(r.status, 'FAILED');
    assert.equal(r.error, 'ECO_PROJECT_DENIED');
  });
});

describe('eco executor mutations (BR-13)', () => {
  it('readonly policy denies without a card', async () => {
    const f = fixture();
    f.authority.setPolicy('conv-1', 'readonly');
    const r = await run(f, { operation: 'write_file', path: 'new.txt', content: 'hi' });
    assert.equal(r.status, 'DENIED');
    assert.deepEqual(f.authority.approvals(), []);
  });
  it('full policy executes through the shared authority and records the write', async () => {
    const f = fixture();
    f.authority.setPolicy('conv-1', 'full');
    const call = validateEcoDelegateCall({
      operation: 'write_file',
      path: 'eco-out.txt',
      content: 'eco wrote this\n',
      reason: 'delegation write test',
    });
    const r = await run(f, call);
    assert.equal(r.status, 'OK');
    assert.deepEqual(r.filesWritten, ['eco-out.txt']);
    assert.equal(r.data['approvedBy'], 'muxcode');
    assert.equal(r.telemetry.file_write_calls, 1);
    assertTelemetrySane(r.telemetry, r.delegationId);
  });
  it('ask policy denies when the user denies the card', async () => {
    const f = fixture();
    const call = validateEcoDelegateCall({
      operation: 'write_file',
      path: 'denied.txt',
      content: 'no\n',
      reason: 'denial test',
    });
    const pending = f.executor.execute(call, bindingFor('write_file'), scopeWith());
    let card: { binding: Record<string, unknown> } | undefined;
    for (let i = 0; i < 100 && !card; i++) {
      await new Promise((r) => setTimeout(r, 10));
      card = f.authority.approvals()[0] as unknown as typeof card;
    }
    assert.ok(card, 'approval card raised through the shared authority');
    f.authority.decide({ ...card.binding }, 'deny');
    const r = await pending;
    assert.equal(r.status, 'DENIED');
  });
});

describe('eco executor hardening (BR-11)', () => {
  it('rejects exec-shaped and shell-shaped arguments at validation', () => {
    assert.throws(
      () => validateEcoDelegateCall({ operation: 'read_file', path: 'x', command: 'rm -rf /' }),
      /ECO_UNKNOWN_ARGUMENT/,
    );
    assert.throws(() => validateEcoDelegateCall({ operation: 'run_test' }), /ECO_MISSING_ARGUMENT/);
    assert.throws(
      () => validateEcoDelegateCall({ operation: 'run_test', runner: 'node', args: ['--test', 'x; rm -rf /'] }),
      /ECO_ARGS_DENIED/,
    );
    assert.throws(
      () => validateEcoDelegateCall({ operation: 'run_test', runner: 'node', args: ['$(evil)'] }),
      /ECO_ARGS_DENIED/,
    );
    assert.throws(
      () => validateEcoDelegateCall({ operation: 'run_test', runner: 'bash', args: ['x'] }),
      /ECO_RUNNER_DENIED/,
    );
    assert.throws(() => validateEcoDelegateCall({ operation: 'exec', command: 'x' }), /ECO_UNKNOWN_OPERATION/);
  });
  it('BR-11: evaluator flags are denied even through allowlisted runners', async () => {
    const f = fixture();
    for (const [runner, args] of [
      ['node', ['-e', '1+1']],
      ['node', ['--eval', '1+1']],
      ['python', ['-c', 'pass']],
      ['npm', ['--eval', 'x']],
    ] as const) {
      const r = await run(f, { operation: 'run_test', runner, args: [...args] });
      assert.equal(r.status, 'FAILED', `${runner} ${args.join(' ')}`);
      assert.equal(r.error, 'ECO_ARGS_EVAL_DENIED');
    }
    assert.deepEqual(f.processes, []);
  });
  it('structured test argv reaches the runner untouched by any shell', async () => {
    const f = fixture(async () => ({ exitCode: 0, stdout: 'ok', stderr: '', truncated: false, timedOut: false }));
    const r = await run(f, { operation: 'run_test', runner: 'npm', args: ['test', '--silent'] });
    assert.equal(r.status, 'OK');
    assert.deepEqual(f.processes, [{ exe: 'npm', argv: ['test', '--silent'] }]);
    assert.deepEqual(r.tests, [{ runner: 'npm', exitCode: 0 }]);
    assert.equal(r.telemetry.test_actions, 1);
    assertTelemetrySane(r.telemetry, r.delegationId);
  });
});

describe('eco executor host actions (BR-14, BR-15)', () => {
  it('BR-14: windows_os_info runs the Host-owned argv and returns 3 fields', async () => {
    const f = fixture(async () => ({
      exitCode: 0,
      stdout: JSON.stringify({ Caption: 'Microsoft Windows 11 Pro', Version: '10.0.22631', BuildNumber: '22631', Extra: 'drop me' }),
      stderr: '',
      truncated: false,
      timedOut: false,
    }));
    const r = await run(f, { operation: 'windows_os_info' });
    assert.equal(r.status, 'OK');
    assert.equal(f.processes.length, 1);
    assert.equal(f.processes[0].exe, 'powershell.exe');
    assert.deepEqual(Object.keys(r.data).sort(), ['BuildNumber', 'Caption', 'Version']);
    assert.deepEqual(r.hostActions, ['windows_os_info']);
    assert.equal(r.telemetry.windows_actions, 1);
  });
  it('BR-15: vscode_open reuses the injected connector, never a direct spawn', async () => {
    const f = fixture(async () => {
      throw new Error('must not spawn');
    });
    const proj = await run(f, { operation: 'vscode_open', target: 'project' });
    assert.equal(proj.status, 'OK');
    const file = await run(f, { operation: 'vscode_open', target: 'file', path: 'notes.txt', line: 2 });
    assert.equal(file.status, 'OK');
    assert.deepEqual(f.processes, []);
    assert.deepEqual(f.vscodeCalls[0], { kind: 'project', projectPath: root });
    assert.equal(f.vscodeCalls[1].kind, 'file');
    assert.equal(f.vscodeCalls[1].relativePath, 'notes.txt');
    assert.equal(f.vscodeCalls[1].line, 2);
    assert.equal(file.telemetry.vs_code_actions, 1);
  });
  it('vscode file targets cannot escape the project', async () => {
    const f = fixture();
    const r = await run(f, { operation: 'vscode_open', target: 'file', path: '../evil.txt' });
    assert.equal(r.status, 'FAILED');
    assert.deepEqual(f.vscodeCalls, []);
  });
});

describe('eco executor compression and telemetry (BR-16..BR-19)', () => {
  it('BR-16: compression records raw vs returned bytes', async () => {
    const f = fixture();
    const text = '0123456789\n'.repeat(2000);
    const r = await run(f, { operation: 'compress', text });
    assert.equal(r.status, 'OK');
    assert.equal(r.rawOutputBytes, Buffer.byteLength(text));
    assert.ok(r.returnedToPrimaryBytes < r.rawOutputBytes);
    assert.equal(r.truncated, true);
    assert.equal(r.telemetry.raw_tool_output_bytes, r.rawOutputBytes);
    assert.equal(r.telemetry.returned_to_primary_bytes, r.returnedToPrimaryBytes);
  });
  it('BR-19: telemetry carries counts only, never file contents or secrets', async () => {
    const f = fixture();
    const r = await run(f, { operation: 'read_file', path: 'secret.txt' });
    assert.equal(r.status, 'OK');
    const wire = JSON.stringify(r.telemetry);
    assert.ok(!wire.includes('SECRET-ABC-123'), 'secret must not appear in telemetry');
    assert.ok(!wire.includes('api_key'), 'content must not appear in telemetry');
  });
  it('BR-08b: cancelled scope yields CANCELLED without IO', async () => {
    const f = fixture(async () => {
      throw new Error('must not run');
    });
    const controller = new AbortController();
    controller.abort();
    const r = await run(f, { operation: 'windows_os_info' }, controller.signal);
    assert.equal(r.status, 'CANCELLED');
    assert.deepEqual(f.processes, []);
  });
});

const RUNNER_EXE = (runner: string): string =>
  process.platform === 'win32' ? `${runner}.exe` : runner;

function fakeLookupIo(
  hits: Record<string, string[]>,
  opts?: { probe?: (exe: string) => string | null; files?: Set<string>; declared?: string[] },
): RunnerLookupIo {
  return {
    listPathHits: (name: string) => [...(hits[name] ?? [])],
    declaredCandidates: () => [...(opts?.declared ?? [])],
    isRunnableFile: (p: string) => (opts?.files !== undefined ? opts.files.has(p) : Object.values(hits).some(paths => paths.includes(p)) || (opts?.declared ?? []).includes(p)),
    probeVersion: (exe: string) =>
      opts?.probe !== undefined ? opts.probe(exe) : 'Python 3.14.5',
  };
}

describe('eco runtime resolution (ERT-01..ERT-08, beta.13.17)', () => {
  it('ERT-01: an existing executable resolves to its absolute path', () => {
    const exe =
      process.platform === 'win32' ? 'C:\\Tools\\Python\\python.exe' : '/usr/bin/python';
    const resolved = resolveTestRunnerExe(
      'python',
      fakeLookupIo({ [RUNNER_EXE('python')]: [exe] }),
    );
    assert.equal(resolved, exe);
  });
  it('ERT-01b: an alias-only PATH falls through to declared locations', () => {
    const alias =
      process.platform === 'win32'
        ? 'C:\\Users\\op\\AppData\\Local\\Microsoft\\WindowsApps\\python.exe'
        : '/usr/bin/python-alias';
    const real =
      process.platform === 'win32' ? 'C:\\Tools\\Python\\python.exe' : '/usr/bin/python';
    const resolved = resolveTestRunnerExe(
      'python',
      fakeLookupIo({ [RUNNER_EXE('python')]: [alias] }, { declared: [real] }),
    );
    assert.equal(resolved, real);
  });
  it('ERT-01c: a real PATH hit wins over declared locations', () => {
    const pathExe =
      process.platform === 'win32' ? 'C:\\Env\\python.exe' : '/opt/python';
    const declaredExe =
      process.platform === 'win32' ? 'C:\\Tools\\Python\\python.exe' : '/usr/bin/python';
    const resolved = resolveTestRunnerExe(
      'python',
      fakeLookupIo({ [RUNNER_EXE('python')]: [pathExe] }, { declared: [declaredExe] }),
    );
    assert.equal(resolved, pathExe);
  });
  it('ERT-01d: default lookup only ever resolves probed files or fails structured', () => {
    // Machine-truthful without hardcoding: either an existing interpreter
    // resolves (and probes like one) or the structured unavailable code is
    // returned. No third outcome (garbage path, other throw) is legal.
    try {
      const exe = resolveTestRunnerExe('python');
      assert.ok(exe.endsWith(process.platform === 'win32' ? 'python.exe' : 'python'));
    } catch (e) {
      assert.equal((e as Error).message, 'ECO_RUNTIME_UNAVAILABLE');
    }
  });
  it('ERT-02: the runner records the resolved executable and spawns it', async () => {
    const exe =
      process.platform === 'win32' ? 'C:\\Tools\\Python\\python.exe' : '/usr/bin/python';
    const seen: { exe: string; argv: readonly string[]; cwd: string }[] = [];
    const authority = new MuxBoostLocalActionAuthority(async () => root, []);
    const executor = new TrustedEcoExecutor({
      resolveProject: async () => root,
      actions: authority,
      vscode: { openProject: async () => ({ opened: true as const }), openFile: async () => ({ opened: true as const }) },
      resolveRunner: () => exe,
      runProcess: async (spawnExe, argv, options) => {
        seen.push({ exe: spawnExe, argv, cwd: options.cwd });
        return { exitCode: 0, stdout: 'ok', stderr: '', truncated: false, timedOut: false };
      },
    });
    const r = await executor.execute(
      { operation: 'run_test', runner: 'python', args: ['-m', 'unittest'] },
      bindingFor('run_test'),
      scopeWith(),
    );
    assert.equal(r.status, 'OK');
    assert.equal(r.data['resolvedExecutable'], exe);
    assert.equal(seen.length, 1);
    assert.equal(seen[0]!.exe, exe);
    assert.notEqual(seen[0]!.exe, 'python');
  });
  it('ERT-03: a bootstrapper probe is rejected, no download, no spawn', async () => {
    const alias =
      process.platform === 'win32'
        ? 'C:\\Users\\op\\AppData\\Local\\Microsoft\\WindowsApps\\python.exe'
        : '/usr/bin/python';
    assert.throws(
      () =>
        resolveTestRunnerExe(
          'python',
          fakeLookupIo(
            { [RUNNER_EXE('python')]: [alias] },
            { probe: () => 'Downloading: ..........\nExtracting: ..........' },
          ),
        ),
      /ECO_RUNTIME_UNAVAILABLE/,
    );
    const f = fixture(async () => {
      throw new Error('must not spawn: no executable was resolved');
    });
    f.executor = new TrustedEcoExecutor({
      ...f.executor.deps,
      resolveRunner: () => {
        throw new Error('ECO_RUNTIME_UNAVAILABLE');
      },
    });
    const r = await run(f, { operation: 'run_test', runner: 'python', args: ['-m', 'unittest'] });
    assert.equal(r.status, 'FAILED');
    assert.deepEqual(f.processes, []);
  });
  it('ERT-04/ETR-09: missing runtime is a structured failure, never OK', async () => {
    const f = fixture();
    f.executor = new TrustedEcoExecutor({
      ...f.executor.deps,
      resolveRunner: () => {
        throw new Error('ECO_RUNTIME_UNAVAILABLE');
      },
    });
    const r = await run(f, { operation: 'run_test', runner: 'python', args: ['-m', 'unittest'] });
    assert.equal(r.status, 'FAILED');
    assert.equal(r.error, 'ECO_RUNTIME_UNAVAILABLE');
    assert.equal(r.data['processStarted'], false);
    assert.equal(r.data['resolvedExecutable'], null);
    assert.deepEqual(r.tests, [{ runner: 'python', exitCode: null }]);
    assert.deepEqual(f.processes, []);
  });
  it('ERT-05/ERT-06: test execution creates no runtime, venv, or bootstrap dirs', async () => {
    const before = readdirSync(root).sort();
    const f = fixture(async () => ({ exitCode: 0, stdout: 'ok', stderr: '', truncated: false, timedOut: false }));
    const r = await run(f, { operation: 'run_test', runner: 'npm', args: ['test'] });
    assert.equal(r.status, 'OK');
    const after = readdirSync(root).sort();
    assert.deepEqual(after, before);
    for (const banned of ['Python', '.python', 'venv', '.venv']) {
      assert.ok(!after.includes(banned), `project must not gain ${banned}`);
    }
  });
  it('ERT-07: cwd remains the project root', async () => {
    const seen: string[] = [];
    const authority = new MuxBoostLocalActionAuthority(async () => root, []);
    const executor = new TrustedEcoExecutor({
      resolveProject: async () => root,
      actions: authority,
      vscode: { openProject: async () => ({ opened: true as const }), openFile: async () => ({ opened: true as const }) },
      resolveRunner: (runner: string) => runner,
      runProcess: async (exe, argv, options) => {
        seen.push(options.cwd);
        return { exitCode: 0, stdout: 'ok', stderr: '', truncated: false, timedOut: false };
      },
    });
    const r = await executor.execute(
      { operation: 'run_test', runner: 'node', args: ['--version'] },
      bindingFor('run_test'),
      scopeWith(),
    );
    assert.equal(r.status, 'OK');
    assert.deepEqual(seen, [root]);
    assert.equal(r.data['cwd'], root);
  });
  it('ERT-08: raw shell stays unavailable to Eco', () => {
    assert.throws(
      () => validateEcoDelegateCall({ operation: 'run_test', runner: 'powershell', args: ['-Command', 'x'] }),
      /ECO_RUNNER_DENIED/,
    );
    assert.throws(() => validateEcoDelegateCall({ operation: 'exec', command: 'x' }), /ECO_UNKNOWN_OPERATION/);
  });
});

describe('eco test truthfulness (ETR-01..ETR-12, beta.13.17)', () => {
  it('ETR-01/ETR-04/ETR-10: real passing process -> OK with recorded command evidence', async () => {
    const authority = new MuxBoostLocalActionAuthority(async () => root, []);
    const executor = new TrustedEcoExecutor({
      resolveProject: async () => root,
      actions: authority,
      vscode: { openProject: async () => ({ opened: true as const }), openFile: async () => ({ opened: true as const }) },
      // process.execPath is an already-existing executable: a real process
      // genuinely starts (no stub), proving the OK path end to end.
      resolveRunner: () => process.execPath,
      runProcess: spawnProcessRunner,
    });
    const r = await executor.execute(
      { operation: 'run_test', runner: 'node', args: ['--version'] },
      bindingFor('run_test'),
      scopeWith(),
    );
    assert.equal(r.status, 'OK');
    assert.equal(r.data['processStarted'], true);
    assert.equal(r.data['exitCode'], 0);
    assert.ok(String(r.data['stdout']).includes('v'), 'node --version stdout captured');
    assert.equal(r.data['stdoutBytes'], Buffer.byteLength(String(r.data['stdout'])));
    assert.deepEqual(r.data['argv'], ['--version']);
    assert.equal(r.data['cwd'], root);
    assert.equal(r.data['resolvedExecutable'], process.execPath);
  });
  it('ETR-02/ETR-05: real failing process -> FAILED with stderr preserved, never OK', async () => {
    const authority = new MuxBoostLocalActionAuthority(async () => root, []);
    const executor = new TrustedEcoExecutor({
      resolveProject: async () => root,
      actions: authority,
      vscode: { openProject: async () => ({ opened: true as const }), openFile: async () => ({ opened: true as const }) },
      resolveRunner: () => process.execPath,
      runProcess: spawnProcessRunner,
    });
    const r = await executor.execute(
      { operation: 'run_test', runner: 'node', args: ['--no-such-muxcode-flag'] },
      bindingFor('run_test'),
      scopeWith(),
    );
    assert.equal(r.status, 'FAILED');
    assert.equal(r.error, 'ECO_TEST_FAILED');
    assert.equal(r.data['processStarted'], true);
    assert.ok((r.data['exitCode'] as number) !== 0, 'nonzero exit recorded');
    assert.ok(String(r.data['stderr']).length > 0, 'stderr preserved');
    assert.equal(r.data['stderrBytes'], Buffer.byteLength(String(r.data['stderr'])));
  });
  it('ETR-03: a process that never starts can never be OK', async () => {
    const f = fixture(async () => {
      throw new Error('spawn ENOENT');
    });
    const r = await run(f, { operation: 'run_test', runner: 'node', args: ['--version'] });
    assert.equal(r.status, 'FAILED');
    assert.equal(r.error, 'ECO_TEST_SPAWN_FAILED');
    assert.equal(r.data['processStarted'], false);
    assert.deepEqual(r.tests, [{ runner: 'node', exitCode: null }]);
  });
  it('ETR-06/ETR-12: byte counts are truthful and no env is dumped', async () => {
    const marker = `MUXCODE_ETR12_${Date.now()}`;
    process.env['MUXCODE_ETR12_SECRET'] = marker;
    try {
      const f = fixture(async () => ({
        exitCode: 0,
        stdout: 'stdout-evidence',
        stderr: 'stderr-evidence',
        truncated: false,
        timedOut: false,
      }));
      const r = await run(f, { operation: 'run_test', runner: 'node', args: ['--version'] });
      assert.equal(r.status, 'OK');
      assert.equal(r.data['stdoutBytes'], Buffer.byteLength('stdout-evidence'));
      assert.equal(r.data['stderrBytes'], Buffer.byteLength('stderr-evidence'));
      assert.ok(!JSON.stringify(r).includes(marker), 'environment must not leak into the result');
      assert.deepEqual(Object.keys(r.data).sort(), [
        'argv',
        'cwd',
        'exitCode',
        'output',
        'processStarted',
        'resolvedExecutable',
        'runner',
        'stderr',
        'stderrBytes',
        'stdout',
        'stdoutBytes',
        'timedOut',
      ]);
    } finally {
      delete process.env['MUXCODE_ETR12_SECRET'];
    }
  });
  it('ETR-07: timeout is truthful (FAILED, timedOut, marker)', async () => {
    const f = fixture(async () => ({
      exitCode: null,
      stdout: 'partial',
      stderr: '',
      truncated: false,
      timedOut: true,
    }));
    const r = await run(f, { operation: 'run_test', runner: 'node', args: ['--version'] });
    assert.equal(r.status, 'FAILED');
    assert.equal(r.data['timedOut'], true);
    assert.ok(String(r.data['output']).includes('[ECO_TEST_TIMEOUT]'));
  });
  it('ETR-08: a setup/download-like helper exit 0 is unresolvable, never TEST_OK', () => {
    // The old defect substituted a bootstrap receipt for test completion.
    // Structurally impossible now: a bootstrapper fails version probing, so
    // no executable resolves and no process starts.
    assert.throws(
      () =>
        resolveTestRunnerExe(
          'python',
          fakeLookupIo(
            { [RUNNER_EXE('python')]: ['C:\\Tools\\python\\python.exe'] },
            { probe: () => 'Downloading: ....\nExtracting: ....' },
          ),
        ),
      /ECO_RUNTIME_UNAVAILABLE/,
    );
  });
  it('ETR-11: output truncation is indicated', async () => {
    const f = fixture(async () => ({
      exitCode: 0,
      stdout: `ok\n${'x'.repeat(70000)}`,
      stderr: '',
      truncated: false,
      timedOut: false,
    }));
    const r = await run(f, { operation: 'run_test', runner: 'node', args: ['--version'] });
    assert.equal(r.status, 'OK');
    assert.equal(r.truncated, true);
  });
});
