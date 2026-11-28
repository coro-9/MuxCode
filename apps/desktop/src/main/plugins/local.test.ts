import { describe, it, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { existsSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { spawnSync } from 'node:child_process';
import { detectByPath, detectLocalTool, fillArgv, runLocalTool, GUI_STARTUP_GRACE_MS } from './local.js';
import type { PluginLocalSpec, PluginLocalTool } from '@muse-code-desktop/shared-contracts';
import { pluginConnector, pluginLocalTool } from '@muse-code-desktop/shared-contracts';
import { scrubElectronContamination } from '../providers/rpc.js';
import { EventEmitter } from 'node:events';
import type { spawn } from 'node:child_process';

// Real Node process fixtures live inside this test run's private temporary root.
// Keeping scripts as physical files preserves the child boundary and real
// lifetime/exit behavior without permitting arbitrary inline evaluation.
const processFixtureRoot = mkdtempSync(join(tmpdir(), 'mux-local-process-'));
after(() => rmSync(processFixtureRoot, { recursive: true, force: true }));
function processFixture(name: string, body: string): string {
  const file = join(processFixtureRoot, name + '.cjs');
  writeFileSync(file, body, { flag: 'wx' });
  return file;
}
const failedProcess = processFixture('exit-three', 'process.exit(3)');
const slowProcess = processFixture('slow', 'setTimeout(()=>{},15000)');
const guiProcess = processFixture('gui-lifetime', 'setTimeout(()=>{},8000)');
const markerProcess = processFixture('write-alive', 'setTimeout(()=>require("fs").writeFileSync(process.argv[2],"x"),6000)');

const spec: PluginLocalSpec = {
  executables: ['conda'],
  candidatePaths: [],
  versionArgs: ['--version'],
  versionPattern: 'conda\\s+([0-9.]+)',
};

type Probe = { status?: number | null; stdout?: string; stderr?: string; error?: Error };

function fakeSpawn(
  whereResult: string,
  probes: Record<string, Probe | undefined>,
): typeof spawnSync {
  return (((exe: string, args: readonly string[]) => {
    if (String(exe).endsWith('where.exe') || String(exe) === 'which')
      return { status: 0, stdout: whereResult, stderr: '', output: [], signal: null, pid: 0 };
    if (String(exe).endsWith('reg.exe'))
      return { status: 1, stdout: '', stderr: '', output: [], signal: null, pid: 0 };
    const r = probes[String(exe).toLowerCase()];
    if (r === undefined)
      return { status: 1, stdout: '', stderr: '', output: [], signal: null, pid: 0 };
    return {
      status: r.status ?? 0,
      stdout: r.stdout ?? '',
      stderr: r.stderr ?? '',
      error: r.error,
      output: [],
      signal: null,
      pid: 0,
    };
  }) as unknown) as typeof spawnSync;
}

describe('local tool detection (F07)', () => {
  it('continues past a failing candidate to a later executable', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'mux-detect-'));
    try {
      const bad = join(dir, 'conda-a.exe');
      const good = join(dir, 'conda-b.exe');
      await writeFile(bad, '');
      await writeFile(good, '');
      const probes: Record<string, Probe> = {
        [bad.toLowerCase()]: { error: new Error('spawn failed') },
        [good.toLowerCase()]: { stdout: 'conda 26.7.2' },
      };
      const det = detectLocalTool(spec, fakeSpawn(`${bad}\r\n${good}\r\n`, probes));
      assert.equal(det.installed, true);
      assert.equal(det.exe, good);
      assert.equal(det.version, '26.7.2');
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });

  it('continues past a candidate that exits but prints nothing', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'mux-detect-'));
    try {
      const silent = join(dir, 'silent.exe');
      const good = join(dir, 'good.exe');
      await writeFile(silent, '');
      await writeFile(good, '');
      const probes: Record<string, Probe> = {
        [silent.toLowerCase()]: { status: 0, stdout: '' },
        [good.toLowerCase()]: { stdout: 'conda 26.7.2' },
      };
      const det = detectLocalTool(spec, fakeSpawn(`${silent}\n${good}\n`, probes));
      assert.equal(det.installed, true);
      assert.equal(det.exe, good);
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });

  it('prefers a directly executable .exe over a .bat shim', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'mux-detect-'));
    try {
      const bat = join(dir, 'conda.bat');
      const exe = join(dir, 'conda.exe');
      await writeFile(bat, '');
      await writeFile(exe, '');
      const probes: Record<string, Probe> = {
        [bat.toLowerCase()]: { stdout: 'conda 1.0.0' },
        [exe.toLowerCase()]: { stdout: 'conda 26.7.2' },
      };
      // where.exe lists the .bat first (condabin precedes Scripts on PATH).
      const det = detectLocalTool(spec, fakeSpawn(`${bat}\r\n${exe}\r\n`, probes));
      assert.equal(det.installed, true);
      if (process.platform === 'win32') {
        assert.equal(det.exe, exe);
        assert.equal(det.version, '26.7.2');
      }
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });

  it('reports not-installed only after every candidate fails', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'mux-detect-'));
    try {
      const a = join(dir, 'a.exe');
      const b = join(dir, 'b.exe');
      await writeFile(a, '');
      await writeFile(b, '');
      const probes: Record<string, Probe> = {
        [a.toLowerCase()]: { error: new Error('spawn failed') },
        [b.toLowerCase()]: { status: null },
      };
      const det = detectLocalTool(spec, fakeSpawn(`${a}\n${b}\n`, probes));
      assert.equal(det.installed, false);
      assert.equal(det.exe, undefined);
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });
});

describe('GUI fire-and-forget launch (VSC-01..VSC-05)', () => {
  const nodeExe = process.execPath;
  const cliTool: PluginLocalTool = {
    name: 'cli-probe',
    description: 'CLI contract probe',
    readOnly: true,
    argv: ['{exe}'],
    args: [],
    timeoutMs: 30000,
  };
  const guiTool: PluginLocalTool = {
    ...cliTool,
    name: 'gui-probe',
    // Intentionally short: GUI mode must ignore the CLI kill timeout.
    timeoutMs: 1000,
    launchMode: 'gui_fire_and_forget',
  };

  it('VSC-01: wait_for_exit still requires proper exit success for CLI tools', async () => {
    const ok = await runLocalTool(nodeExe, ['--version'], cliTool);
    assert.equal(ok.exitCode, 0);
    assert.equal(ok.timedOut, false);
    const bad = await runLocalTool(nodeExe, [failedProcess], cliTool);
    assert.equal(bad.exitCode, 3);
    const slow = await runLocalTool(nodeExe, [slowProcess], {
      ...cliTool,
      timeoutMs: 1000,
    });
    assert.equal(slow.timedOut, true);
  });

  it('VSC-02: gui_fire_and_forget does NOT wait for normal GUI lifetime', async () => {
    const started = Date.now();
    const res = await runLocalTool(nodeExe, [guiProcess], guiTool);
    const elapsed = Date.now() - started;
    assert.equal(res.timedOut, false);
    assert.equal(res.exitCode, null);
    // Resolved at the grace window (~3 s), not at child exit (8 s), and the
    // 1 s CLI timeout above was ignored rather than killing the child.
    assert.ok(elapsed < 6000, `resolved in ${elapsed}ms without waiting for exit`);
    assert.ok(elapsed >= GUI_STARTUP_GRACE_MS - 1000, `startup was observed (${elapsed}ms)`);
  });

  it('VSC-03: immediate spawn error returns failure', async () => {
    await assert.rejects(
      runLocalTool(join(processFixtureRoot, 'nope-12345.exe'), ['nope-12345.exe'], guiTool, (() => {
        throw Object.assign(new Error('synthetic missing executable'), { code: 'ENOENT' });
      }) as typeof spawn),
      /LOCAL_GUI_SPAWN_FAILED/,
    );
  });

  it('VSC-04: immediate nonzero/failed startup returns failure', async () => {
    await assert.rejects(
      runLocalTool(nodeExe, [failedProcess], guiTool),
      /LOCAL_GUI_EARLY_EXIT_3/,
    );
  });

  it('VSC-05: successful long-lived child is NOT killed by CLI timeout', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'mux-gui-'));
    const marker = join(dir, 'alive.txt');
    try {
      const res = await runLocalTool(
        nodeExe,
        [markerProcess, marker],
        guiTool,
      );
      assert.equal(res.timedOut, false);
      // The launcher resolved at the grace window (~3 s) and must NOT have
      // killed the child at the 1 s CLI timeout: the marker lands at ~6 s.
      const deadline = Date.now() + 20000;
      let seen = false;
      while (Date.now() < deadline) {
        if (existsSync(marker)) {
          seen = true;
          break;
        }
        await new Promise((r) => setTimeout(r, 500));
      }
      assert.ok(seen, 'long-lived GUI child survived past resolve (no CLI-timeout kill)');
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });
});

describe('detection contract: version_probe vs path_exists (VDET-01..04, 06..08, 11, 12)', () => {
  type Calls = Array<{ exe: string; args: readonly string[] }>;
  function recordingFake(whereResult: string): { calls: Calls; spawn: typeof import('node:child_process').spawnSync } {
    const calls: Calls = [];
    const spawn = ((exe: string, args: readonly string[]) => {
      calls.push({ exe: String(exe), args });
      if (String(exe).endsWith('where.exe') || String(exe) === 'which')
        return { status: 0, stdout: whereResult, stderr: '', output: [], signal: null, pid: 0 };
      if (String(exe).endsWith('reg.exe'))
        return { status: 1, stdout: '', stderr: '', output: [], signal: null, pid: 0 };
      return { status: 0, stdout: '9.9.9', stderr: '', output: [], signal: null, pid: 0 };
    }) as unknown as typeof import('node:child_process').spawnSync;
    return { calls, spawn };
  }

  it('VDET-01: default CLI candidate still uses version_probe', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'mux-vdet-'));
    try {
      const conda = join(dir, process.platform === 'win32' ? 'conda.exe' : 'conda');
      await writeFile(conda, '');
      const { calls, spawn } = recordingFake(conda);
      const det = detectLocalTool({ executables: ['conda'], candidatePaths: [], versionArgs: ['--version'] }, spawn);
      assert.equal(det.installed, true);
      assert.ok(
        calls.some((c) => !c.exe.endsWith('where.exe') && c.exe !== 'which' && c.args.includes('--version')),
        'the candidate itself was probe-spawned',
      );
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });

  it('VDET-02: path_exists candidate succeeds without spawning the executable', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'mux-vdet-'));
    try {
      const exe = join(dir, 'Code.exe');
      await writeFile(exe, '');
      const { calls, spawn } = recordingFake('');
      const det = detectLocalTool(
        { executables: ['code'], candidatePaths: [exe], versionArgs: ['--version'], detectMode: 'path_exists' },
        spawn,
      );
      assert.equal(det.installed, true);
      assert.equal(det.exe, exe);
      assert.equal(det.version, undefined);
      assert.ok(
        !calls.some((c) => c.exe === exe),
        'the candidate was never launched to prove itself',
      );
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });

  it('VDET-03: path_exists candidate fails when the file is missing', () => {
    const { spawn } = recordingFake('');
    const det = detectLocalTool(
      {
        executables: ['code'],
        candidatePaths: [join(processFixtureRoot, 'missing-Code-12345.exe')],
        versionArgs: ['--version'],
        detectMode: 'path_exists',
      },
      spawn,
    );
    assert.equal(det.installed, false);
    assert.equal(det.exe, undefined);
  });

  it('VDET-04: path_exists candidate rejects directories/non-files', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'mux-vdet-'));
    try {
      const { spawn } = recordingFake('');
      const det = detectLocalTool(
        { executables: ['code'], candidatePaths: [dir], versionArgs: ['--version'], detectMode: 'path_exists' },
        spawn,
      );
      assert.equal(det.installed, false);
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });

  it('VDET-06: VS Code detection does NOT call Code.exe --version', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'mux-vdet-'));
    try {
      const cmd = join(dir, 'code.cmd');
      const exe = join(dir, 'Code.exe');
      await writeFile(cmd, '');
      await writeFile(exe, '');
      const { calls, spawn } = recordingFake(`${cmd}\n${exe}\n`);
      const det = detectLocalTool(
        {
          executables: ['code', 'code.cmd', 'code.exe'],
          candidatePaths: [cmd, exe],
          versionArgs: ['--version'],
          detectMode: 'path_exists',
        },
        spawn,
      );
      assert.equal(det.installed, true);
      assert.ok(
        !calls.some((c) => c.args.includes('--version')),
        'no candidate was version-probed',
      );
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });

  it(
    'VDET-07: slow-boot executable times out under version_probe but validates under path_exists',
    { timeout: 30000 },
    async () => {
      // The real 13.9 cost, modeled honestly: version_probe really spawns and
      // really waits out the 5 s probe budget (~5 s); path_exists never spawns.
      const slowSpec = {
        executables: [],
        candidatePaths: [process.execPath],
        versionArgs: [slowProcess],
      };
      const probed = detectLocalTool(slowSpec);
      assert.equal(probed.installed, false);
      const { calls, spawn } = recordingFake('');
      const pathed = detectLocalTool({ ...slowSpec, detectMode: 'path_exists' }, spawn);
      assert.equal(pathed.installed, true);
      assert.equal(pathed.exe, process.execPath);
      assert.ok(
        !calls.some((c) => c.exe === process.execPath),
        'path_exists never launched the slow executable',
      );
    },
  );

  it('VDET-08: path_exists prefers a valid direct Code.exe over code.cmd', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'mux-vdet-'));
    try {
      const cmd = join(dir, 'code.cmd');
      const exe = join(dir, 'Code.exe');
      await writeFile(cmd, '');
      await writeFile(exe, '');
      const { spawn } = recordingFake(`${cmd}\n${exe}\n`);
      const det = detectLocalTool(
        {
          executables: ['code', 'code.cmd', 'code.exe'],
          candidatePaths: [cmd, exe],
          versionArgs: ['--version'],
          detectMode: 'path_exists',
        },
        spawn,
      );
      assert.equal(det.installed, true);
      if (process.platform === 'win32') assert.equal(det.exe, exe);
      else assert.equal(det.exe, cmd);
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });

  it('VDET-11: non-GUI connector specs remain on version_probe', () => {
    for (const id of ['conda', 'swipl', 'godot'] as const) {
      const spec = pluginConnector(id).local;
      assert.ok(spec !== undefined, `${id} is local`);
      assert.equal(spec!.detectMode ?? 'version_probe', 'version_probe');
    }
  });

  it('VDET-12: no raw shell introduced (existing shim still fails closed)', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'mux-vdet-'));
    try {
      const shim = join(dir, process.platform === 'win32' ? 'probe.cmd' : 'probe.sh');
      await writeFile(shim, process.platform === 'win32' ? '@echo off\r\nexit 1\r\n' : '#!/bin/sh\nexit 1\n');
      const guiTool: PluginLocalTool = {
        name: 'gui-probe',
        description: 'GUI contract probe',
        readOnly: true,
        argv: ['{exe}'],
        args: [],
        timeoutMs: 15000,
        launchMode: 'gui_fire_and_forget',
      };
      await assert.rejects(runLocalTool(shim, [shim], guiTool), /LOCAL_GUI_SPAWN_FAILED|LOCAL_GUI_EARLY_EXIT.*/);
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });
});

describe('GUI child environment sanitization (ENV-01..ENV-10)', () => {
  const VAR = 'ELECTRON_RUN_AS_NODE';
  let saved: string | undefined;
  const guiTool: PluginLocalTool = {
    name: 'gui-probe',
    description: 'GUI env probe',
    readOnly: true,
    argv: ['{exe}'],
    args: [],
    timeoutMs: 15000,
    launchMode: 'gui_fire_and_forget',
  };
  const cliTool: PluginLocalTool = { ...guiTool, name: 'cli-probe', launchMode: undefined };

  interface CapturedSpawn {
    exe?: string;
    argv?: readonly string[];
    options?: { env?: NodeJS.ProcessEnv; shell?: boolean };
  }
  // Fake GUI child that hands off cleanly (exit 0 on next tick), recording
  // the exact spawn invocation for env/argv assertions.
  function fakeHandoff(captured: CapturedSpawn): typeof spawn {
    return ((exe: string, argv: readonly string[], options: { env?: NodeJS.ProcessEnv; shell?: boolean }) => {
      captured.exe = String(exe);
      captured.argv = [...argv];
      captured.options = options;
      const child = new EventEmitter() as EventEmitter & {
        exitCode: number | null;
        stdout?: EventEmitter;
        stderr?: EventEmitter;
        unref(): void;
      };
      child.exitCode = null;
      child.stdout = new EventEmitter();
      child.stderr = new EventEmitter();
      child.unref = () => undefined;
      setTimeout(() => child.emit('close', 0), 10);
      return child;
    }) as unknown as typeof spawn;
  }

  // Contaminate like the Eco MCP server child (ELECTRON_RUN_AS_NODE=1);
  // restored after the suite so no other test observes it.
  before(() => {
    saved = process.env[VAR];
    process.env[VAR] = '1';
  });
  after(() => {
    if (saved === undefined) delete process.env[VAR];
    else process.env[VAR] = saved;
  });

  it('ENV-01: parent env contains ELECTRON_RUN_AS_NODE=1', () => {
    assert.equal(process.env[VAR], '1');
  });
  it('ENV-02: GUI child env omits ELECTRON_RUN_AS_NODE', () => {
    const child = scrubElectronContamination({ ...process.env, [VAR]: '1', PATH: 'keep-me' });
    assert.equal(child[VAR], undefined);
    assert.ok(!('ELECTRON_RUN_AS_NODE' in child));
  });
  it('ENV-03: parent process.env remains unchanged after child-env construction', () => {
    process.env[VAR] = '1';
    scrubElectronContamination(process.env);
    assert.equal(process.env[VAR], '1');
  });
  it('ENV-04: unrelated safe environment variables are preserved', () => {
    const child = scrubElectronContamination({ [VAR]: '1', PATH: 'keep-me', SystemRoot: 'C:\\Windows', FOO: 'bar' });
    assert.equal(child['PATH'], 'keep-me');
    assert.equal(child['SystemRoot'], 'C:\\Windows');
    assert.equal(child['FOO'], 'bar');
  });
  it('ENV-05: model/tool input cannot inject or restore ELECTRON_RUN_AS_NODE', async () => {
    process.env[VAR] = '1';
    const captured: CapturedSpawn = {};
    // Hostile strings ride in ARGV (validated slots), never in env: even so,
    // the child env must not contain the variable under any name casing game.
    await runLocalTool('C:\\VS\\Code.exe', ['C:\\VS\\Code.exe', `${VAR}=1`, 'ELECTRON_RUN_AS_NODE=1'], guiTool, fakeHandoff(captured));
    const env = captured.options?.env ?? {};
    assert.ok(!(VAR in env), 'no restore via argv content');
  });
  it('ENV-06: gui_fire_and_forget uses the sanitized env', async () => {
    process.env[VAR] = '1';
    const captured: CapturedSpawn = {};
    const res = await runLocalTool('C:\\VS\\Code.exe', ['C:\\VS\\Code.exe', 'C:\\proj'], guiTool, fakeHandoff(captured));
    assert.equal(res.timedOut, false);
    assert.ok(!(VAR in (captured.options?.env ?? {})), 'GUI child env scrubbed');
  });
  it('ENV-07: wait_for_exit CLI behavior remains unchanged (inherits parent env)', async () => {
    process.env[VAR] = '1';
    const captured: CapturedSpawn = {};
    // CLI branch passes no env block (inherits the parent, var included):
    // unchanged scope, documented — only the GUI branch scrubs.
    const res = await runLocalTool('C:\\VS\\Code.exe', ['C:\\VS\\Code.exe'], cliTool, fakeHandoff(captured));
    assert.equal(res.exitCode, 0);
    assert.equal(captured.options?.env, undefined);
    assert.equal(process.env[VAR], '1');
  });
  it('ENV-08: realistic Electron fixture — contaminated env fails Node-mode, sanitized env boots GUI', async () => {
    // Mimics Code.exe under ELECTRON_RUN_AS_NODE=1 (boots as Node, exits 1
    // with "Cannot find module") vs a clean env (stays alive like a GUI).
    const mimic = processFixture('electron-env-mimic',
      'if(process.env.ELECTRON_RUN_AS_NODE){console.error("Error: Cannot find module");process.exit(1)}setTimeout(()=>{},8000)');
    const nodeExe = process.execPath;
    // Old inherited-env behavior (CLI branch inherits parent env incl. the
    // var): reproduces the beta.13.10 failure shape.
    process.env[VAR] = '1';
    const inherited = await runLocalTool(nodeExe, [mimic], { ...cliTool, timeoutMs: 10000 });
    assert.notEqual(inherited.exitCode, 0);
    // New GUI behavior: scrubbed child env boots past startup (grace success).
    const started = Date.now();
    const gui = await runLocalTool(nodeExe, [mimic], { ...guiTool, timeoutMs: 1000 });
    const elapsed = Date.now() - started;
    assert.equal(gui.timedOut, false);
    assert.equal(gui.exitCode, null);
    assert.ok(elapsed < 6000, `GUI branch succeeded without waiting (${elapsed}ms)`);
  });
  it('ENV-09: Code.exe normalized identity/detection remains unchanged', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'mux-venv-'));
    try {
      const exe = join(dir, 'Code.exe');
      await writeFile(exe, '');
      // Only the explicit private candidate participates; no ambient tool
      // discovery is needed for this normalized-identity assertion.
      const det = detectByPath({
        executables: [],
        candidatePaths: [exe],
        versionArgs: ['--version'],
      });
      assert.equal(det.installed, true);
      assert.equal(det.exe, exe);
      const captured: CapturedSpawn = {};
      await runLocalTool(det.exe!, [det.exe!], guiTool, fakeHandoff(captured));
      assert.equal(captured.exe, exe);
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });
  it('ENV-10: no raw shell introduced (GUI spawn is shell:false)', async () => {
    process.env[VAR] = '1';
    const captured: CapturedSpawn = {};
    await runLocalTool('C:\\VS\\Code.exe', ['C:\\VS\\Code.exe', 'C:\\proj'], guiTool, fakeHandoff(captured));
    assert.equal(captured.options?.shell, false);
  });
});

describe('GUI visibility contract (GUIVIS-01..GUIVIS-10, beta.13.16 / ER-03)', () => {
  // Cold windowsHide:true hides the launched GUI target (only the restored
  // window is exposed); windowsHide:false exposes it. The GUI branch must
  // therefore request a VISIBLE window; the CLI branch is unchanged.
  const guiTool: PluginLocalTool = {
    name: 'gui-probe',
    description: 'GUI visibility probe',
    readOnly: true,
    argv: ['{exe}'],
    args: [],
    timeoutMs: 15000,
    launchMode: 'gui_fire_and_forget',
  };
  const cliTool: PluginLocalTool = { ...guiTool, name: 'cli-probe', launchMode: undefined };

  interface GuiCaptured {
    exe?: string;
    argv?: readonly string[];
    options?: {
      env?: NodeJS.ProcessEnv;
      shell?: boolean;
      detached?: boolean;
      windowsHide?: boolean;
    };
  }
  // Handoff fake: records the exact spawn invocation, exits 0 on next tick.
  function guiHandoff(captured: GuiCaptured): typeof spawn {
    return ((exe: string, argv: readonly string[], options: GuiCaptured['options']) => {
      captured.exe = String(exe);
      captured.argv = [...argv];
      captured.options = options;
      const child = new EventEmitter() as EventEmitter & {
        exitCode: number | null;
        stdout?: EventEmitter;
        stderr?: EventEmitter;
        unref(): void;
      };
      child.exitCode = null;
      child.stdout = new EventEmitter();
      child.stderr = new EventEmitter();
      child.unref = () => undefined;
      setTimeout(() => child.emit('close', 0), 10);
      return child;
    }) as unknown as typeof spawn;
  }

  it('GUIVIS-01: gui_fire_and_forget does NOT set windowsHide:true', async () => {
    const captured: GuiCaptured = {};
    const res = await runLocalTool('C:\\VS\\Code.exe', ['C:\\proj'], guiTool, guiHandoff(captured));
    assert.equal(res.exitCode, 0);
    assert.equal(captured.options?.windowsHide, false);
  });

  it('GUIVIS-02: wait_for_exit CLI behavior remains unchanged', async () => {
    const captured: GuiCaptured = {};
    const res = await runLocalTool('C:\\VS\\Code.exe', ['--probe'], cliTool, guiHandoff(captured));
    assert.equal(res.exitCode, 0);
    assert.equal(captured.options?.windowsHide, true);
    assert.equal(captured.options?.env, undefined);
  });

  it('GUIVIS-03: direct VS Code open_project argv still executable-once + folder', () => {
    const tool = pluginLocalTool('vscode', 'open_project');
    assert.deepEqual(fillArgv(tool, 'C:\\VS\\Code.exe', { path: 'C:\\proj' }), [
      'C:\\VS\\Code.exe',
      'C:\\proj',
    ]);
  });

  it('GUIVIS-04: direct VS Code open_file argv still executable-once + -g location', () => {
    const tool = pluginLocalTool('vscode', 'open_file');
    assert.deepEqual(fillArgv(tool, 'C:\\VS\\Code.exe', { location: 'C:\\proj\\f.txt:7' }), [
      'C:\\VS\\Code.exe',
      '-g',
      'C:\\proj\\f.txt:7',
    ]);
  });

  it('GUIVIS-05: shell:false and detached GUI ownership preserved', async () => {
    const captured: GuiCaptured = {};
    await runLocalTool('C:\\VS\\Code.exe', ['C:\\proj'], guiTool, guiHandoff(captured));
    assert.equal(captured.options?.shell, false);
    assert.equal(captured.options?.detached, true);
  });

  it('GUIVIS-06: child-only ELECTRON_RUN_AS_NODE sanitization preserved', async () => {
    const saved = process.env.ELECTRON_RUN_AS_NODE;
    process.env.ELECTRON_RUN_AS_NODE = '1';
    try {
      const captured: GuiCaptured = {};
      await runLocalTool('C:\\VS\\Code.exe', ['C:\\proj'], guiTool, guiHandoff(captured));
      assert.ok(!('ELECTRON_RUN_AS_NODE' in (captured.options?.env ?? {})));
      assert.equal(process.env.ELECTRON_RUN_AS_NODE, '1');
    } finally {
      if (saved === undefined) delete process.env.ELECTRON_RUN_AS_NODE;
      else process.env.ELECTRON_RUN_AS_NODE = saved;
    }
  });

  it('GUIVIS-07: path_exists detection preserved', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'mux-guivis-'));
    try {
      const exe = join(dir, 'Code.exe');
      await writeFile(exe, '');
      const det = detectByPath({
        executables: [],
        candidatePaths: [exe],
        versionArgs: ['--version'],
      });
      assert.equal(det.installed, true);
      assert.equal(det.exe, exe);
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });

  it('GUIVIS-08: GUI grace/handoff behavior preserved', async () => {
    // Clean handoff exit 0 inside the grace window resolves truthfully and
    // is never reported as a timeout.
    const captured: GuiCaptured = {};
    const res = await runLocalTool('C:\\VS\\Code.exe', ['C:\\proj'], guiTool, guiHandoff(captured));
    assert.equal(res.exitCode, 0);
    assert.equal(res.timedOut, false);
  });

  it('GUIVIS-09: non-VS-Code GUI connector receives visible-GUI semantics', async () => {
    const captured: GuiCaptured = {};
    const res = await runLocalTool('C:\\Tools\\Other.exe', ['--open'], guiTool, guiHandoff(captured));
    assert.equal(res.exitCode, 0);
    assert.equal(captured.exe, 'C:\\Tools\\Other.exe');
    assert.equal(captured.options?.windowsHide, false);
    assert.equal(captured.options?.shell, false);
  });

  it('GUIVIS-10: Eco VS Code path remains functionally compatible', async () => {
    // The Eco opener convention (executable = argv[0], args = argv.slice(1))
    // flows through the same GUI branch, so it inherits visible semantics
    // with the connector-declared launch mode intact.
    const tool = pluginLocalTool('vscode', 'open_file');
    assert.equal(tool.launchMode, 'gui_fire_and_forget');
    const argv = fillArgv(tool, 'C:\\VS\\Code.exe', { location: 'C:\\proj\\f.txt:7' });
    const captured: GuiCaptured = {};
    const res = await runLocalTool(argv[0] as string, argv.slice(1), tool, guiHandoff(captured));
    assert.equal(res.exitCode, 0);
    assert.equal(captured.exe, 'C:\\VS\\Code.exe');
    assert.deepEqual(captured.argv, ['-g', 'C:\\proj\\f.txt:7']);
    assert.equal(captured.options?.windowsHide, false);
  });
});
