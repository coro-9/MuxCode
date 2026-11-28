// Phase-3 session-open deterministic Eco tool-subset tests (P3-01..P3-17).
//
// Covers the closed-vocabulary capability policy (eco-tool-subset.ts), the
// allowlist plumbing (ecoSessionMcpServers -> MUXCODE_ECO_TOOL_ALLOWLIST),
// the OFF/ALL6/narrow contract of ecoMcpServersForSession, schema identity
// of retained declarations, allowlist hygiene, cancellation parity under a
// narrowed registration, and telemetry honesty. No model, no host, no
// Electron. Run on Windows via scripts/windows/desktop-tests.ps1.
import { describe, it, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { z } from 'zod';
import {
  ECO_ALL_TOOL_NAMES,
  ECO_CAPABILITIES,
  ECO_CAPABILITY_TOOL,
  ECO_SESSION_CAPABILITIES_ENV,
  ecoSessionCapabilitiesFromEnv,
  emitEcoSessionToolExposure,
  resolveEcoSessionCapabilities,
  resolveEcoSessionPolicy,
  resolveEcoToolAllowlist,
  type EcoCapability,
} from './eco-tool-subset.js';
import {
  buildEcoMcpTools,
  ECO_MCP_TOOL_NAMES,
  type EcoMcpContext,
  type EcoMcpDeps,
  type EcoMcpToolDef,
} from './eco-mcp-tools.js';
import { ecoMcpServersForSession } from './providers/muse.js';
import { ecoSessionMcpServers } from './host-service.js';
import {
  TrustedEcoExecutor,
  type EcoVscodeOpener,
} from './muxboost/eco-executor.js';
import { MuxBoostLocalActionAuthority } from './muxboost/local-action-authority.js';

const NARROW2_CAPABILITIES: readonly EcoCapability[] = ['write', 'test'];
const NARROW2_TOOLS = ['eco_write_file', 'eco_run_test'] as const;

let root = '';
let tools: EcoMcpToolDef[];

const fakeVscode: EcoVscodeOpener = {
  openProject: async () => ({ opened: true as const }),
  openFile: async () => ({ opened: true as const }),
};

function site(over: { aborted?: boolean; live?: boolean } = {}): {
  signal: AbortSignal;
  live: () => boolean;
  controller: AbortController;
} {
  const controller = new AbortController();
  if (over.aborted === true) controller.abort();
  return { signal: controller.signal, live: () => over.live ?? true, controller };
}

function captureStderr<T>(fn: () => T): { value: T; lines: string[] } {
  const lines: string[] = [];
  const original = process.stderr.write;
  (process.stderr as { write: (chunk: unknown) => boolean }).write = (chunk: unknown) => {
    lines.push(String(chunk));
    return true;
  };
  try {
    return { value: fn(), lines };
  } finally {
    process.stderr.write = original;
  }
}

function exposureEvents(lines: string[]): Array<Record<string, unknown>> {
  return lines
    .map((l) => {
      try {
        return JSON.parse(l) as Record<string, unknown>;
      } catch {
        return null;
      }
    })
    .filter((e): e is Record<string, unknown> => e !== null && e['event'] === 'eco_session_tool_exposure');
}

/** Model-facing declaration shape (mirrors the probe smoke method). */
function wireShape(t: EcoMcpToolDef): string {
  return JSON.stringify({
    name: t.name,
    description: t.description,
    inputSchema: z.toJSONSchema(z.object(t.schema)),
  });
}

before(() => {
  const blockedRoot = /^(?:\.git|\.codex|\.ssh|\.aws|\.azure|node_modules|models?|runtimes?|provider-engines|credentials?|secrets?|appdata|windows|program files(?: \(x86\))?)$/i;
  const base = tmpdir().split(/[\\/]/).some((p) => blockedRoot.test(p)) ? process.cwd() : tmpdir();
  root = mkdtempSync(join(base, 'p3-eco-'));
  writeFileSync(join(root, 'acceptance.txt'), 'P3_READ_SENTINEL\nsecond line\n', 'utf8');
  const resolveProject = async (id: string): Promise<string> => {
    if (id !== 'mcp-session-project') throw new Error('ECO_PROJECT_DENIED');
    return root;
  };
  const authority = new MuxBoostLocalActionAuthority(resolveProject, []);
  const executor = new TrustedEcoExecutor({ resolveProject, actions: authority, vscode: fakeVscode });
  const ctx: EcoMcpContext = {
    projectRoot: root,
    projectId: 'mcp-session-project',
    conversationId: 'p3-conv',
    providerId: 'muse',
    generation: '1',
    approvalMode: 'ask',
  };
  const deps: EcoMcpDeps = { executor, authority, vscode: fakeVscode, onEvent: () => undefined };
  tools = buildEcoMcpTools(deps, ctx);
});

after(() => {
  if (root !== '') rmSync(root, { recursive: true, force: true });
});

describe('P3-01/P3-14: Eco OFF exposes zero Eco tools', () => {
  it('OFF returns null binding on every entry path', () => {
    assert.equal(ecoMcpServersForSession(false, 'C:\\proj', 'C:\\app\\eco-mcp-server.js'), null);
    assert.equal(
      ecoMcpServersForSession(false, 'C:\\proj', 'C:\\app\\eco-mcp-server.js', {
        explicitCapabilities: NARROW2_CAPABILITIES,
      }),
      null,
    );
    assert.throws(() => ecoMcpServersForSession(true, 'C:\\proj', ''), /ECO_HELPER_IDENTITY_UNAVAILABLE/);
    const decision = resolveEcoSessionPolicy({ ecoEnabled: false, projectPresent: true });
    assert.deepEqual(decision.capabilities, []);
    assert.deepEqual(decision.toolNames, []);
    assert.equal(decision.fallbackUsed, false);
  });
});

describe('P3-02: ALL6 fallback produces the exact six-tool catalog', () => {
  it('no narrowing signal resolves all six in canonical order', () => {
    const decision = resolveEcoSessionPolicy({ ecoEnabled: true, projectPresent: true });
    assert.deepEqual([...decision.toolNames], [...ECO_MCP_TOOL_NAMES]);
    assert.equal(decision.narrowed, false);
    assert.equal(decision.fallbackUsed, true);
    assert.equal(decision.fallbackReason, 'no-structured-signal');
  });
  it('ALL6 session binding serializes no allowlist (wire-identical to today)', () => {
    const bound = ecoMcpServersForSession(true, 'C:\\proj', 'C:\\app\\eco-mcp-server.js');
    assert.ok(bound);
    const env = bound!.servers['muxcode-eco']!.env!;
    assert.equal('MUXCODE_ECO_TOOL_ALLOWLIST' in env, false);
    assert.equal(resolveEcoToolAllowlist(undefined, ECO_MCP_TOOL_NAMES).names.length, 6);
    assert.equal(resolveEcoToolAllowlist('  ', ECO_MCP_TOOL_NAMES).active, false);
  });
});

describe('P3-03: explicit write+test resolves exactly two tools', () => {
  it('policy resolves capabilities to canonical tool names', () => {
    const decision = resolveEcoSessionPolicy({
      ecoEnabled: true,
      projectPresent: true,
      explicitCapabilities: NARROW2_CAPABILITIES,
    });
    assert.deepEqual([...decision.capabilities], ['write', 'test']);
    assert.deepEqual([...decision.toolNames], [...NARROW2_TOOLS]);
    assert.equal(decision.narrowed, true);
    assert.equal(decision.fallbackUsed, false);
    assert.deepEqual(
      resolveEcoSessionCapabilities({
        ecoEnabled: true,
        projectPresent: true,
        explicitCapabilities: NARROW2_CAPABILITIES,
      }),
      ['write', 'test'],
    );
  });
  it('session binding carries the exact allowlist env', () => {
    const bound = ecoMcpServersForSession(true, 'C:\\proj', 'C:\\app\\eco-mcp-server.js', {
      explicitCapabilities: NARROW2_CAPABILITIES,
    });
    assert.ok(bound);
    assert.equal(
      bound!.servers['muxcode-eco']!.env!['MUXCODE_ECO_TOOL_ALLOWLIST'],
      'eco_write_file,eco_run_test',
    );
    const direct = ecoSessionMcpServers('C:\\proj', 'C:\\app\\s.js', { toolAllowlist: NARROW2_TOOLS });
    assert.equal(direct['muxcode-eco']!.env!['MUXCODE_ECO_TOOL_ALLOWLIST'], 'eco_write_file,eco_run_test');
    const resolved = resolveEcoToolAllowlist('eco_write_file,eco_run_test', ECO_MCP_TOOL_NAMES);
    assert.deepEqual([...resolved.names], [...NARROW2_TOOLS]);
    assert.equal(resolved.active, true);
  });
});

describe('P3-04/P3-05: retained write/test declarations are unchanged', () => {
  it('narrowed declarations are byte-identical to the ALL6 declarations', () => {
    const filtered = tools.filter((t) => (NARROW2_TOOLS as readonly string[]).includes(t.name));
    assert.equal(filtered.length, 2);
    const allByName = new Map(tools.map((t) => [t.name, t]));
    for (const name of NARROW2_TOOLS) {
      const retained = filtered.find((t) => t.name === name)!;
      const canonical = allByName.get(name)!;
      assert.equal(retained, canonical, `${name} is the same declaration object`);
      assert.equal(wireShape(retained), wireShape(canonical), `${name} wire shape unchanged`);
    }
  });
  it('declarations rebuilt independently stay byte-identical', () => {
    const authority = new MuxBoostLocalActionAuthority(async () => root, []);
    const executor = new TrustedEcoExecutor({
      resolveProject: async () => root,
      actions: authority,
      vscode: fakeVscode,
    });
    const ctx: EcoMcpContext = {
      projectRoot: root,
      projectId: 'mcp-session-project',
      conversationId: 'p3-conv-b',
      providerId: 'muse',
      generation: '1',
      approvalMode: 'ask',
    };
    const rebuilt = buildEcoMcpTools(
      { executor, authority, vscode: fakeVscode, onEvent: () => undefined },
      ctx,
    );
    for (const name of NARROW2_TOOLS) {
      assert.equal(
        wireShape(rebuilt.find((t) => t.name === name)!),
        wireShape(tools.find((t) => t.name === name)!),
        `${name} schema stable across builds`,
      );
    }
  });
});

describe('P3-06..P3-09: excluded tools are cleanly absent under the subset', () => {
  it('read/patch/windows/vscode never appear in the write+test exposure', () => {
    const resolved = resolveEcoToolAllowlist('eco_write_file,eco_run_test', ECO_MCP_TOOL_NAMES);
    const filtered = tools.filter((t) => (resolved.names as readonly string[]).includes(t.name));
    assert.deepEqual(filtered.map((t) => t.name), [...NARROW2_TOOLS]);
    for (const excluded of ['eco_read_file', 'eco_patch_file', 'eco_windows_os_info', 'eco_vscode_open']) {
      assert.ok(!(resolved.names as readonly string[]).includes(excluded), `${excluded} absent`);
      assert.ok(!filtered.some((t) => t.name === excluded), `${excluded} not registered`);
    }
  });
});

describe('P3-10: every uncertainty shape falls back to ALL6', () => {
  const cases: Array<[string, { explicitCapabilities?: readonly string[]; projectPresent?: boolean }, string]> = [
    ['no signal', {}, 'no-structured-signal'],
    ['empty allowlist', { explicitCapabilities: [] }, 'invalid-allowlist'],
    ['unknown token', { explicitCapabilities: ['bogus'] }, 'invalid-allowlist'],
    ['mixed valid+unknown', { explicitCapabilities: ['write', 'bogus'] }, 'invalid-allowlist'],
    ['whitespace tokens', { explicitCapabilities: ['  ', ''] }, 'invalid-allowlist'],
    ['project absent', { projectPresent: false, explicitCapabilities: NARROW2_CAPABILITIES }, 'project-absent'],
  ];
  for (const [label, over, reason] of cases) {
    it(`${label} => ALL6 (${reason})`, () => {
      const decision = resolveEcoSessionPolicy({
        ecoEnabled: true,
        projectPresent: over.projectPresent ?? true,
        explicitCapabilities: over.explicitCapabilities,
      });
      assert.deepEqual([...decision.toolNames], [...ECO_MCP_TOOL_NAMES]);
      assert.equal(decision.narrowed, false);
      assert.equal(decision.fallbackUsed, true);
      assert.equal(decision.fallbackReason, reason);
    });
  }
  it('child-side garbage allowlist can never produce a zero-tool ON server', () => {
    for (const raw of ['bogus', 'eco_nope,eco_fake', ',,,', ' , ']) {
      const resolved = resolveEcoToolAllowlist(raw, ECO_MCP_TOOL_NAMES);
      assert.deepEqual([...resolved.names], [...ECO_MCP_TOOL_NAMES], `fallback for '${raw}'`);
      assert.equal(resolved.active, false);
    }
    const partial = resolveEcoToolAllowlist('eco_read_file,bogus,eco_read_file', ECO_MCP_TOOL_NAMES);
    assert.deepEqual([...partial.names], ['eco_read_file']);
    assert.equal(partial.active, true);
    assert.deepEqual(partial.ignored, ['bogus']);
    const reordered = resolveEcoToolAllowlist('eco_run_test,eco_write_file', ECO_MCP_TOOL_NAMES);
    assert.deepEqual([...reordered.names], ['eco_write_file', 'eco_run_test']);
  });
});

describe('P3-11: no extra provider/model request is introduced', () => {
  it('resolution is synchronous, pure, and makes no host/model call', () => {
    const first = ecoMcpServersForSession(true, 'C:\\proj', 'C:\\app\\s.js', {
      explicitCapabilities: NARROW2_CAPABILITIES,
    });
    const second = ecoMcpServersForSession(true, 'C:\\proj', 'C:\\app\\s.js', {
      explicitCapabilities: NARROW2_CAPABILITIES,
    });
    assert.ok(!(first instanceof Promise) && !(second instanceof Promise), 'synchronous');
    assert.deepEqual(first, second, 'deterministic');
  });
});

describe('P3-12: session binding and authority surface unchanged', () => {
  it('subset binding keeps every existing env/binding contract', () => {
    const bound = ecoMcpServersForSession(true, 'C:\\proj', 'C:\\app\\s.js', {
      explicitCapabilities: NARROW2_CAPABILITIES,
    });
    const server = bound!.servers['muxcode-eco']!;
    assert.equal(server.transport, 'stdio');
    assert.equal(server.command, process.execPath);
    assert.deepEqual(server.args, ['C:\\app\\s.js']);
    assert.equal(server.mode, 'required');
    assert.equal(server.env!['ELECTRON_RUN_AS_NODE'], '1');
    assert.equal(server.env!['MUXCODE_ECO_PROJECT_ROOT'], 'C:\\proj');
    const full = ecoSessionMcpServers('C:\\proj', 'C:\\app\\s.js', {
      conversationId: 'conv-1',
      approvalMode: 'auto',
      toolAllowlist: NARROW2_TOOLS,
    });
    const env = full['muxcode-eco']!.env!;
    assert.equal(env['MUXCODE_ECO_CONVERSATION_ID'], 'conv-1');
    assert.equal(env['MUXCODE_ECO_APPROVAL_MODE'], 'auto');
    assert.equal(env['MUXCODE_ECO_TOOL_ALLOWLIST'], 'eco_write_file,eco_run_test');
  });
});

describe('P3-13: cancellation/stale-result fencing unchanged under the subset', () => {
  it('pre-aborted signal fences every retained handler before the executor', async () => {
    const narrow = tools.filter((t) => (NARROW2_TOOLS as readonly string[]).includes(t.name));
    assert.equal(narrow.length, 2);
    for (const t of narrow) {
      const res = await t.handle(
        t.name === 'eco_write_file'
          ? { path: 'x.txt', content: 'x', reason: 'p3' }
          : { runner: 'node', args: ['--version'] },
        site({ aborted: true }),
      );
      assert.equal(res.isError, true);
      assert.ok(String((res.content[0] as { text: string }).text).includes('ECO_CANCELLED'), `${t.name} fenced`);
    }
  });
  it('dead-turn (live:false) fencing holds for every retained handler', async () => {
    const narrow = tools.filter((t) => (NARROW2_TOOLS as readonly string[]).includes(t.name));
    for (const t of narrow) {
      const res = await t.handle(
        t.name === 'eco_write_file'
          ? { path: 'x.txt', content: 'x', reason: 'p3' }
          : { runner: 'node', args: ['--version'] },
        site({ live: false }),
      );
      assert.ok(String((res.content[0] as { text: string }).text).includes('ECO_CANCELLED'), `${t.name} fenced`);
    }
  });
});

describe('P3-15: telemetry reports the actual resolved subset', () => {
  it('session-open emission names exactly the exposed tools and fallback facts', () => {
    const narrow = captureStderr(() =>
      ecoMcpServersForSession(true, 'C:\\proj', 'C:\\app\\s.js', { explicitCapabilities: NARROW2_CAPABILITIES }),
    );
    const nEvents = exposureEvents(narrow.lines);
    assert.equal(nEvents.length, 1);
    assert.equal(nEvents[0]!['ecoEnabled'], true);
    assert.equal(nEvents[0]!['policyVersion'], 1);
    assert.deepEqual(nEvents[0]!['exposedToolNames'], [...NARROW2_TOOLS]);
    assert.deepEqual(nEvents[0]!['capabilities'], ['write', 'test']);
    assert.equal(nEvents[0]!['narrowed'], true);
    assert.equal(nEvents[0]!['fallbackUsed'], false);

    const fallback = captureStderr(() => ecoMcpServersForSession(true, 'C:\\proj', 'C:\\app\\s.js'));
    const fEvents = exposureEvents(fallback.lines);
    assert.equal(fEvents.length, 1);
    assert.deepEqual(fEvents[0]!['exposedToolNames'], [...ECO_MCP_TOOL_NAMES]);
    assert.equal(fEvents[0]!['fallbackUsed'], true);
    assert.equal(fEvents[0]!['fallbackReason'], 'no-structured-signal');

    const off = captureStderr(() => ecoMcpServersForSession(false, 'C:\\proj', 'C:\\app\\s.js'));
    const oEvents = exposureEvents(off.lines);
    assert.equal(oEvents.length, 1);
    assert.equal(oEvents[0]!['ecoEnabled'], false);
    assert.deepEqual(oEvents[0]!['exposedToolNames'], []);
  });
  it('emission never throws and carries no prompt/path/account fields', () => {
    const decision = resolveEcoSessionPolicy({ ecoEnabled: true, projectPresent: true });
    const { lines } = captureStderr(() => emitEcoSessionToolExposure(decision, decision.toolNames));
    const parsed = JSON.parse(lines[0]!) as Record<string, unknown>;
    for (const key of Object.keys(parsed)) {
      assert.ok(
        ['event', 'ecoEnabled', 'policy', 'policyVersion', 'capabilities', 'exposedToolNames', 'narrowed', 'fallbackUsed', 'fallbackReason'].includes(key),
        `bounded field ${key}`,
      );
    }
  });
});

describe('P3-16: capability policy carries no model/provider-specific branching', () => {
  it('policy function sources contain no model/provider identifiers', () => {
    const src =
      resolveEcoSessionPolicy.toString() +
      resolveEcoSessionCapabilities.toString() +
      resolveEcoToolAllowlist.toString() +
      ecoSessionCapabilitiesFromEnv.toString();
    assert.ok(
      !/minicpm|spark|gguf|llama|qwen|gpt[-_]?[0-9o]|claude|modelId|providerId|model_id|provider_id/i.test(src),
      'no model/provider-specific branching in the policy functions',
    );
    // Extraneous fields are not policy inputs: a foreign signal is ignored.
    const decision = resolveEcoSessionPolicy({
      ecoEnabled: true,
      projectPresent: true,
      ...({ model: 'anything', provider: 'anything' } as Record<string, unknown>),
    } as Parameters<typeof resolveEcoSessionPolicy>[0]);
    assert.deepEqual([...decision.toolNames], [...ECO_MCP_TOOL_NAMES]);
  });
});

describe('P3-17: canonical declarations remain one source of truth', () => {
  it('capability map covers exactly the canonical tool name set', () => {
    assert.deepEqual([...ECO_ALL_TOOL_NAMES], [...ECO_MCP_TOOL_NAMES]);
    assert.deepEqual(
      Object.values(ECO_CAPABILITY_TOOL).slice().sort(),
      [...ECO_MCP_TOOL_NAMES].slice().sort(),
    );
    assert.deepEqual([...ECO_CAPABILITIES], ['read', 'write', 'patch', 'test', 'windows', 'vscode']);
    assert.equal(ECO_SESSION_CAPABILITIES_ENV, 'MUXCODE_ECO_SESSION_CAPABILITIES');
  });
  it('env signal channel parses closed-vocabulary tokens only', () => {
    const env = (v?: string) => {
      const e: NodeJS.ProcessEnv = {};
      if (v !== undefined) e[ECO_SESSION_CAPABILITIES_ENV] = v;
      return e;
    };
    assert.equal(ecoSessionCapabilitiesFromEnv(env()), undefined);
    assert.deepEqual(ecoSessionCapabilitiesFromEnv(env('write,test')), ['write', 'test']);
    assert.deepEqual(ecoSessionCapabilitiesFromEnv(env(' write , test ')), ['write', 'test']);
    assert.deepEqual(ecoSessionCapabilitiesFromEnv(env('')), []);
    assert.deepEqual(ecoSessionCapabilitiesFromEnv(env('bogus')), ['bogus']);
  });
});
