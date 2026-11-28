// Live Muse MCP surface tests (beta.13.8, LM-01..LM-15).
//
// Covers the ACTUAL live Meta Muse surface (session-scoped MCP tools built
// by buildEcoMcpTools) against the REAL TrustedEcoExecutor + REAL
// MuxBoostLocalActionAuthority in a temp project root. No model, no host,
// no Electron. Run on Windows via scripts/windows/desktop-tests.ps1.
import { describe, it, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  TrustedEcoExecutor,
  type EcoVscodeOpener,
} from './muxboost/eco-executor.js';
import { MuxBoostLocalActionAuthority } from './muxboost/local-action-authority.js';
import {
  buildEcoMcpTools,
  createVscodeOpener,
  ECO_MCP_TOOL_NAMES,
  settleMatchingCard,
  type EcoMcpContext,
  type EcoMcpDeps,
  type EcoMcpToolDef,
} from './eco-mcp-tools.js';
import { ecoMcpServersForSession } from './providers/muse.js';
import { detectLocalTool, fillArgv } from './plugins/local.js';
import type { spawnSync } from 'node:child_process';
import { pluginLocalTool } from '@muse-code-desktop/shared-contracts';
import { validateEcoDelegateCall, ecoDelegateInstruction } from '../muxboost/eco-contracts.js';

let root = '';
let authority: MuxBoostLocalActionAuthority;
let executor: TrustedEcoExecutor;
let vscodeCalls: Array<{ kind: string; projectPath: string; relativePath?: string; line?: number }> = [];
let events: Array<Record<string, unknown>> = [];
let ctx: EcoMcpContext;
let deps: EcoMcpDeps;
let tools: EcoMcpToolDef[];
const seenProjectIds: string[] = [];

const fakeVscode: EcoVscodeOpener = {
  openProject: async (projectPath) => {
    vscodeCalls.push({ kind: 'project', projectPath });
    return { opened: true as const };
  },
  openFile: async (projectPath, relativePath, line) => {
    vscodeCalls.push({ kind: 'file', projectPath, relativePath, line });
    return { opened: true as const };
  },
};

function site(over: { aborted?: boolean; live?: boolean; hostSessionId?: string } = {}): {
  signal: AbortSignal;
  live: () => boolean;
  hostSessionId?: string;
  controller: AbortController;
} {
  const controller = new AbortController();
  if (over.aborted === true) controller.abort();
  return {
    signal: controller.signal,
    live: () => over.live ?? true,
    ...(over.hostSessionId !== undefined ? { hostSessionId: over.hostSessionId } : {}),
    controller,
  };
}

function tool(name: string): EcoMcpToolDef {
  const t = tools.find((d) => d.name === name);
  assert.ok(t, `tool registered: ${name}`);
  return t!;
}

function completedWith(status: string): Record<string, unknown> {
  const e = [...events].reverse().find((v) => v['event'] === 'eco.completed' || v['event'] === 'eco.failed' || v['event'] === 'eco.cancelled');
  assert.ok(e, 'terminal eco event emitted');
  assert.equal(e['status'], status);
  return e!;
}

before(() => {
  // The shared authority rejects roots under protected segments (appdata,
  // windows, program files, ...), so standard Windows temp dirs cannot host
  // the fixture project: fall back to the repo working tree there.
  const blockedRoot = /^(?:\.git|\.codex|\.ssh|\.aws|\.azure|node_modules|models?|runtimes?|provider-engines|credentials?|secrets?|appdata|windows|program files(?: \(x86\))?)$/i;
  const base = tmpdir().split(/[\\/]/).some((p) => blockedRoot.test(p)) ? process.cwd() : tmpdir();
  root = mkdtempSync(join(base, 'lm-eco-'));
  writeFileSync(join(root, 'acceptance.txt'), 'BETA138_LM_READ_SENTINEL\nsecond line\n', 'utf8');
  authority = new MuxBoostLocalActionAuthority(
    async (id: string) => {
      seenProjectIds.push(id);
      if (id !== 'mcp-session-project') throw new Error('ECO_PROJECT_DENIED');
      return root;
    },
    [],
  );
  executor = new TrustedEcoExecutor({
    resolveProject: async (id: string) => {
      seenProjectIds.push(id);
      if (id !== 'mcp-session-project') throw new Error('ECO_PROJECT_DENIED');
      return root;
    },
    actions: authority,
    vscode: fakeVscode,
  });
  ctx = {
    projectRoot: root,
    projectId: 'mcp-session-project',
    conversationId: 'lm-conv',
    providerId: 'muse',
    generation: '7',
    approvalMode: 'ask',
  };
  deps = {
    executor,
    authority,
    vscode: fakeVscode,
    onEvent: (e) => {
      events.push(e);
    },
  };
  tools = buildEcoMcpTools(deps, ctx);
});

after(() => {
  if (root !== '') rmSync(root, { recursive: true, force: true });
});

describe('live surface advertisement (LM-01, LM-02, LM-13)', () => {
  it('LM-01: Eco OFF advertises zero Eco tools (plain session, null binding)', () => {
    assert.equal(ecoMcpServersForSession(false, 'C:\\proj', 'C:\\app\\eco-mcp-server.js'), null);
    assert.equal(ecoMcpServersForSession(false, 'C:\\proj', ''), null);
    assert.throws(()=>ecoMcpServersForSession(true, 'C:\\proj', ''), /ECO_HELPER_IDENTITY_UNAVAILABLE/);
  });
  it('LM-02: Eco ON binds exactly the muxcode-eco server (tool set lives in the child)', () => {
    const bound = ecoMcpServersForSession(true, 'C:\\proj', 'C:\\app\\eco-mcp-server.js');
    assert.ok(bound);
    assert.deepEqual(Object.keys(bound!.servers), ['muxcode-eco']);
    assert.equal(bound!.servers['muxcode-eco']!.mode, 'required');
    assert.equal(bound!.servers['muxcode-eco']!.env!['MUXCODE_ECO_PROJECT_ROOT'], 'C:\\proj');
    assert.deepEqual([...ECO_MCP_TOOL_NAMES], [
      'eco_read_file',
      'eco_write_file',
      'eco_patch_file',
      'eco_run_test',
      'eco_windows_os_info',
      'eco_vscode_open',
    ]);
    assert.deepEqual(tools.map((t) => t.name), [...ECO_MCP_TOOL_NAMES]);
    for (const t of tools) {
      assert.ok(t.description.length > 0, `${t.name} described`);
      assert.ok(t.schema !== undefined, `${t.name} has a schema`);
    }
  });
  it('LM-13: no recursive Eco handle/tool is exposed', () => {
    assert.ok(!tools.some((t) => (t.name as string) === 'eco_delegate'), 'no fenced-block tool on the live surface');
    assert.ok(!('bridge' in (deps as unknown as Record<string, unknown>)), 'no bridge handle in live deps');
  });
});

describe('live read (LM-03)', () => {
  it('LM-03: read routes to TrustedEcoExecutor with bounded evidence', async () => {
    events = [];
    const res = await tool('eco_read_file').handle({ path: 'acceptance.txt' }, site({ hostSessionId: 'hs-1' }));
    assert.equal(res.isError, undefined);
    const text = String((res.content[0] as { text: string }).text);
    assert.ok(text.startsWith('ECO_READ_OK path=acceptance.txt'), text.slice(0, 80));
    assert.ok(text.includes('BETA138_LM_READ_SENTINEL'), 'bounded content returned to Muse');
    const seq = events.map((e) => e['event']);
    for (const want of ['eco.requested', 'eco.started', 'eco.tool.started', 'eco.tool.completed', 'eco.completed']) {
      assert.ok(seq.includes(want), `emits ${want}`);
    }
  });
});

describe('live mutations (LM-04, LM-14)', () => {
  it('LM-04: write routes to TrustedEcoExecutor + shared approval (matched host-card settle)', async () => {
    events = [];
    const res = await tool('eco_write_file').handle(
      { path: 'eco-write.txt', content: 'BETA138_LM_WRITE_OK', reason: 'LM-04 live write proof' },
      site(),
    );
    assert.equal(res.isError, undefined);
    const text = String((res.content[0] as { text: string }).text);
    assert.ok(text.startsWith('ECO_WRITE_OK path=eco-write.txt'), text.slice(0, 120));
    const done = completedWith('OK');
    assert.equal(done['operation'], 'write_file');
  });
  it('LM-04b: readonly posture denies before any card', async () => {
    const roAuthority = new MuxBoostLocalActionAuthority(async () => root, []);
    roAuthority.setPolicy('lm-conv', 'readonly');
    const roExecutor = new TrustedEcoExecutor({
      resolveProject: async () => root,
      actions: roAuthority,
      vscode: fakeVscode,
    });
    const roTools = buildEcoMcpTools({ ...deps, executor: roExecutor, authority: roAuthority }, ctx);
    const res = await roTools
      .find((t) => t.name === 'eco_write_file')!
      .handle({ path: 'nope.txt', content: 'x', reason: 'denied' }, site());
    assert.equal(res.isError, true);
    assert.ok(String((res.content[0] as { text: string }).text).includes('READONLY_POLICY'));
  });
  it('LM-04c: stale patch base is rejected', async () => {
    const res = await tool('eco_patch_file').handle(
      {
        path: 'acceptance.txt',
        patch: '--- a/acceptance.txt\n+++ b/acceptance.txt\n@@ -1 +1 @@\n-old\n+new\n',
        expectedOldHash: '0'.repeat(64),
        reason: 'stale base probe',
      },
      site(),
    );
    assert.equal(res.isError, true);
    assert.ok(String((res.content[0] as { text: string }).text).includes('ACTION_STALE_BASE'));
  });
  it('LM-14: protected paths blocked', async () => {
    for (const p of ['..\\escape.txt', 'C:\\Windows\\Temp\\x.txt', 'secrets.json', 'node_modules/pkg/index.js']) {
      const res = await tool('eco_read_file').handle({ path: p }, site());
      assert.equal(res.isError, true, `blocked: ${p}`);
    }
  });
  it('settleMatchingCard never touches foreign cards', () => {
    // No parked cards in this authority right now: settle is a no-op that
    // must not throw and must not invent approvals.
    settleMatchingCard(authority, 'write_file', 'acceptance.txt');
    assert.deepEqual(authority.approvals(), []);
  });
});

describe('live run-test schema (LM-05)', () => {
  it('LM-05: raw shell strings have no field to hide in; evaluators denied', async () => {
    const def = tool('eco_run_test');
    assert.deepEqual(Object.keys(def.schema).sort(), ['args', 'runner', 'timeoutMs']);
    const evalRes = await def.handle({ runner: 'node', args: ['-e', '1'] }, site());
    assert.equal(evalRes.isError, true);
    assert.ok(String((evalRes.content[0] as { text: string }).text).includes('ECO_ARGS_EVAL_DENIED'));
    const runnerRes = await def.handle({ runner: 'powershell' }, site());
    assert.equal(runnerRes.isError, true);
    assert.ok(String((runnerRes.content[0] as { text: string }).text).includes('ECO_RUNNER_DENIED'));
  });
});

describe('live os info (LM-06)', () => {
  it('LM-06: fixed structured action, exactly three fields or a platform deny', async () => {
    const def = tool('eco_vscode_open');
    assert.ok(def, 'sanity');
    const osDef = tool('eco_windows_os_info');
    assert.deepEqual(Object.keys(osDef.schema), []);
    const res = await osDef.handle({}, site());
    const text = String((res.content[0] as { text: string }).text);
    if (process.platform === 'win32') {
      assert.equal(res.isError, undefined);
      assert.ok(text.startsWith('ECO_OSINFO_OK '), text.slice(0, 60));
      assert.ok(text.includes('Caption=') && text.includes('Version=') && text.includes('BuildNumber='));
    } else {
      assert.equal(res.isError, true);
      assert.ok(text.includes('ECO_PLATFORM_UNSUPPORTED'), text.slice(0, 80));
    }
  });
});

describe('live vscode route (LM-07)', () => {
  it('LM-07: file open uses the injected connector with project-bound target', async () => {
    vscodeCalls = [];
    const res = await tool('eco_vscode_open').handle({ target: 'file', path: 'acceptance.txt', line: 2 }, site());
    assert.equal(res.isError, undefined);
    assert.equal(vscodeCalls.length, 1);
    assert.equal(vscodeCalls[0]!.kind, 'file');
    assert.equal(vscodeCalls[0]!.projectPath, root);
    assert.equal(vscodeCalls[0]!.relativePath, 'acceptance.txt');
    assert.equal(vscodeCalls[0]!.line, 2);
    assert.ok(String((res.content[0] as { text: string }).text).startsWith('ECO_VSCODE_OK'));
  });
  it('LM-07b: project open addresses the authorized root (no model path)', async () => {
    vscodeCalls = [];
    const res = await tool('eco_vscode_open').handle({ target: 'project' }, site());
    assert.equal(res.isError, undefined);
    assert.equal(vscodeCalls[0]!.kind, 'project');
    assert.equal(vscodeCalls[0]!.projectPath, root);
  });
  it('LM-07c: escaping file target rejected before any open', async () => {
    vscodeCalls = [];
    const res = await tool('eco_vscode_open').handle({ target: 'file', path: '..\\evil.txt' }, site());
    assert.equal(res.isError, true);
    assert.equal(vscodeCalls.length, 0);
  });
});

describe('live binding and fencing (LM-08, LM-09, LM-10)', () => {
  it('LM-08: wrong project rejected (fail-closed resolver)', async () => {
    const closedExecutor = new TrustedEcoExecutor({
      resolveProject: async () => {
        throw new Error('ECO_PROJECT_DENIED');
      },
      actions: authority,
      vscode: fakeVscode,
    });
    const closedTools = buildEcoMcpTools({ ...deps, executor: closedExecutor }, ctx);
    const res = await closedTools.find((t) => t.name === 'eco_read_file')!.handle({ path: 'acceptance.txt' }, site());
    assert.equal(res.isError, true);
    assert.ok(String((res.content[0] as { text: string }).text).includes('ECO_PROJECT_DENIED'));
    assert.ok(seenProjectIds.every((id) => id === 'mcp-session-project'), 'only the bound project id is ever resolved');
  });
  it('LM-09: stale generation (dead turn) fences every operation class', async () => {
    for (const [name, args] of [
      ['eco_read_file', { path: 'acceptance.txt' }],
      ['eco_write_file', { path: 'dead.txt', content: 'x', reason: 'dead' }],
      ['eco_run_test', { runner: 'node', args: ['--version'] }],
      ['eco_windows_os_info', {}],
      ['eco_vscode_open', { target: 'project' }],
    ] as const) {
      const res = await tool(name).handle(args as Record<string, unknown>, site({ live: false }));
      assert.ok(String((res.content[0] as { text: string }).text).includes('ECO_CANCELLED'), `${name} fenced`);
    }
  });
  it('LM-10: stop aborts the subordinate action (pre-aborted signal)', async () => {
    const res = await tool('eco_read_file').handle({ path: 'acceptance.txt' }, site({ aborted: true }));
    assert.equal(res.isError, true);
    assert.ok(String((res.content[0] as { text: string }).text).includes('ECO_CANCELLED'));
  });
});

describe('live telemetry and result routing (LM-11, LM-12, LM-15)', () => {
  it('LM-11/LM-15: terminal event binds delegation + parent with null-not-zero usage', async () => {
    events = [];
    await tool('eco_read_file').handle({ path: 'acceptance.txt' }, site({ hostSessionId: 'hs-9' }));
    const done = completedWith('OK');
    assert.ok(typeof done['delegationId'] === 'string' && String(done['delegationId']).length > 0);
    assert.ok(typeof done['parentRunId'] === 'string' && String(done['parentRunId']).length > 0);
    assert.equal(done['conversationId'], 'lm-conv');
    assert.equal(done['projectId'], 'mcp-session-project');
    assert.equal(done['operationClass'], 'file_read');
    assert.equal(done['hostSessionId'], 'hs-9');
    const telemetry = done['telemetry'] as Record<string, unknown>;
    assert.equal(telemetry['input_tokens'], null);
    assert.equal(telemetry['output_tokens'], null);
    assert.equal(telemetry['eco_model'], null);
    assert.equal(telemetry['file_read_calls'], 1);
    assert.ok(typeof telemetry['wall_time_ms'] === 'number');
  });
  it('LM-12: the bounded result returns to Muse (MCP content), never to the user', async () => {
    const res = await tool('eco_read_file').handle({ path: 'acceptance.txt' }, site());
    assert.ok(Array.isArray(res.content) && res.content.length === 1);
    assert.equal((res.content[0] as { type: string }).type, 'text');
  });
});

describe('vscode connector routing (VSC-06..VSC-08, VSC-10)', () => {
  it('VSC-06: project/file args are passed exactly (connector argv templates)', () => {
    const openProject = pluginLocalTool('vscode', 'open_project');
    assert.deepEqual(fillArgv(openProject, 'C:\\VS\\Code.exe', { path: 'C:\\proj' }), [
      'C:\\VS\\Code.exe',
      'C:\\proj',
    ]);
    const openFile = pluginLocalTool('vscode', 'open_file');
    assert.deepEqual(fillArgv(openFile, 'C:\\VS\\Code.exe', { location: 'C:\\proj\\f.txt:12' }), [
      'C:\\VS\\Code.exe',
      '-g',
      'C:\\proj\\f.txt:12',
    ]);
  });
  it('VSC-07: arbitrary shell strings remain impossible on the live surface', async () => {
    assert.throws(
      () => validateEcoDelegateCall({ operation: 'vscode_open', target: 'file', path: 'a.txt', command: 'calc.exe' }),
      /ECO_UNKNOWN_ARGUMENT/,
    );
    assert.throws(
      () => validateEcoDelegateCall({ operation: 'run_test', runner: 'node', args: ['ok', 'a;rm -rf'] }),
      /ECO_ARGS_DENIED/,
    );
    // Evaluator denial lives one layer down (runTest, after validation): prove
    // it through the live handler, which never spawns for this input.
    const evalRes = await tool('eco_run_test').handle({ runner: 'node', args: ['-e', 'evil()'] }, site());
    assert.equal(evalRes.isError, true);
    assert.match(String((evalRes.content[0] as { text: string }).text), /ECO_ARGS_EVAL_DENIED/);
  });
  it('VSC-08: direct Code.exe is preferred over a code.cmd shim when present', () => {
    const dir = mkdtempSync(join(tmpdir(), 'lm-vscode-'));
    try {
      const cmd = join(dir, 'code.cmd');
      const exe = join(dir, 'Code.exe');
      writeFileSync(cmd, '');
      writeFileSync(exe, '');
      const fake = ((e: string) => {
        if (String(e).endsWith('where.exe') || String(e) === 'which')
          return { status: 0, stdout: `${cmd}\n${exe}\n`, stderr: '', output: [], signal: null, pid: 0 };
        return { status: 0, stdout: '1.2.3', stderr: '', output: [], signal: null, pid: 0 };
      }) as unknown as typeof spawnSync;
      const det = detectLocalTool(
        { executables: ['code', 'code.cmd', 'code.exe'], candidatePaths: [cmd, exe], versionArgs: ['--version'] },
        fake,
      );
      assert.equal(det.installed, true);
      // The .exe-first sort is a win32 discovery rule; elsewhere the first
      // working candidate wins. Both behaviors are asserted, not assumed.
      if (process.platform === 'win32') assert.equal(det.exe, exe);
      else assert.equal(det.exe, cmd);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
  it('VDET-09: model/user input cannot override the executable candidate path', async () => {
    const def = tool('eco_vscode_open');
    assert.deepEqual(Object.keys(def.schema).sort(), ['line', 'path', 'target']);
    assert.throws(
      () =>
        validateEcoDelegateCall({ operation: 'vscode_open', target: 'project', exe: 'C:\\evil\\evil.exe' }),
      /ECO_UNKNOWN_ARGUMENT/,
    );
  });
  it('VDET-10: runLocalTool receives the normalized Code.exe identity with GUI mode', async () => {
    const detected = 'C:\\Users\\op\\AppData\\Local\\Programs\\Microsoft VS Code\\Code.exe';
    const seen: Array<{ exe: string; argv: readonly string[]; toolName: string; mode: unknown }> = [];
    const opener = createVscodeOpener({
      detect: () => ({ installed: true, version: undefined, exe: detected }),
      run: async (exe: string, argv: readonly string[], tool) => {
        seen.push({ exe, argv: [...argv], toolName: tool.name, mode: tool.launchMode });
        return { exitCode: null, stdout: '', stderr: '', truncated: false, timedOut: false };
      },
    });
    // Detection without a version still yields a working opener identity.
    await opener.openProject('C:\\proj', new AbortController().signal);
    assert.equal(seen.length, 1);
    assert.equal(seen[0]!.exe, detected);
    assert.equal(seen[0]!.toolName, 'open_project');
    assert.equal(seen[0]!.mode, 'gui_fire_and_forget');
    assert.deepEqual(seen[0]!.argv, ['C:\\proj']);
  });
  it('VSC-10: Eco vscode_open routes through the canonical connector and inherits GUI launch mode', async () => {
    const seen: Array<{ exe: string; argv: readonly string[]; toolName: string; mode: unknown }> = [];
    const opener = createVscodeOpener({
      detect: () => ({ installed: true, exe: 'C:\\VS\\Code.exe' }),
      run: async (exe: string, argv: readonly string[], tool) => {
        seen.push({ exe, argv: [...argv], toolName: tool.name, mode: tool.launchMode });
        return { exitCode: null, stdout: '', stderr: '', truncated: false, timedOut: false };
      },
    });
    const signal = new AbortController().signal;
    await opener.openFile('C:\\proj', 'a.txt', 3, signal);
    await opener.openProject('C:\\proj', signal);
    assert.equal(seen.length, 2);
    assert.equal(seen[0]!.toolName, 'open_file');
    assert.equal(seen[0]!.mode, 'gui_fire_and_forget');
    assert.equal(seen[0]!.exe, 'C:\\VS\\Code.exe');
    assert.deepEqual(seen[0]!.argv, ['-g', 'C:\\proj\\a.txt:3']);
    assert.equal(seen[1]!.toolName, 'open_project');
    assert.equal(seen[1]!.mode, 'gui_fire_and_forget');
    assert.equal(seen[1]!.exe, 'C:\\VS\\Code.exe');
    assert.deepEqual(seen[1]!.argv, ['C:\\proj']);
  });
});

describe('legacy OS-metadata instruction review (LEG-01, LEG-02, beta.13.17)', () => {
  it('LEG-01: product-owned Eco instructions never require automatic OS-metadata collection', () => {
    // ME-04: the benchmark Turn 1 never asked for OS metadata, yet the
    // model requested eco_windows_os_info unsolicited. The product-owned
    // instruction below is the only standing Eco guidance the product
    // gives the planner: it must offer the capability without directing
    // its automatic collection.
    const instruction = ecoDelegateInstruction();
    assert.ok(instruction.includes('windows_os_info'), 'capability stays offered');
    assert.ok(!/\bmust\b|\brequired\b|\bautomatically\b/i.test(instruction), 'no collection directive');
    assert.ok(
      !/before\b.*\b(os|windows|metadata|info)\b|\bfirst\b.*\b(os|windows|metadata|info)\b/i.test(instruction),
      'no gather-first ordering directive',
    );
    const osDef = tool('eco_windows_os_info');
    assert.ok(
      !/\bmust\b|\bautomatically\b|\balways\b/i.test(osDef.description),
      'tool description stays neutral (no auto-collection hint)',
    );
  });
  it('LEG-02: explicit supported OS-metadata action remains available', async () => {
    const osDef = tool('eco_windows_os_info');
    assert.deepEqual(Object.keys(osDef.schema), []);
    const res = await osDef.handle({}, site());
    const text = String((res.content[0] as { text: string }).text);
    if (process.platform === 'win32') {
      assert.equal(res.isError, undefined);
      assert.ok(text.startsWith('ECO_OSINFO_OK '), text.slice(0, 60));
    } else {
      assert.equal(res.isError, true);
      assert.ok(text.includes('ECO_PLATFORM_UNSUPPORTED'), text.slice(0, 80));
    }
  });
});

describe('run-test failure evidence (ETR supplement, beta.13.17)', () => {
  it('a failing test stays a failure but still returns its bounded output', async () => {
    const failingExecutor = new TrustedEcoExecutor({
      resolveProject: async () => root,
      actions: authority,
      vscode: fakeVscode,
      resolveRunner: () => (process.platform === 'win32' ? 'C:\\Tools\\python.exe' : '/usr/bin/python'),
      runProcess: async () => ({
        exitCode: 1,
        stdout: '',
        stderr: 'FAIL: test_addition (test_sample.TestSample)\nAssertionError: 2 != 3',
        truncated: false,
        timedOut: false,
      }),
    });
    const failingTools = buildEcoMcpTools({ ...deps, executor: failingExecutor }, ctx);
    const def = failingTools.find((t) => t.name === 'eco_run_test')!;
    const res = await def.handle({ runner: 'python', args: ['-m', 'unittest'] }, site());
    assert.equal(res.isError, true);
    const text = String((res.content[0] as { text: string }).text);
    assert.ok(text.startsWith('ECO_DENIED ECO_TEST_FAILED'), text.slice(0, 120));
    assert.ok(text.includes('AssertionError: 2 != 3'), 'bounded failure output preserved');
    assert.ok(!text.startsWith('ECO_TEST_OK'), 'never OK on failure');
  });
});
