// GitHub Copilot Adaptive Savings bridge tests.
//
// Covers the bundle -> read-only GitHub surface mapping, the deterministic
// env-signal mapping, session-open registration narrowing, per-session
// rejection of tools outside the declared surface, and the decision
// resolver's gate/fallback law — all without any model inference.
import { after, describe, it } from 'node:test';
import {mkdtempSync,rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import assert from 'node:assert/strict';
import {
  COPILOT_READ_TOOLS,
  COPILOT_SAVINGS_TOOLS,
  CopilotMuxBoostTools,
  copilotToolsForCapabilities,
  createCopilotSavingsResolver,
} from './copilot-tools.js';
import {
  PROVIDER_TOOLS,
  type ProviderWorkerContext,
  type ProviderWorkerHost,
} from './provider-tools.js';
import type { RpcPeer } from '../providers/rpc.js';
import type {
  SavingsDecisionResult,
} from '../savings-decision.js';

const ALL = PROVIDER_TOOLS.map((t) => t.name);
const READ = ['muxboost_search', 'muxboost_outline', 'muxboost_read'];

function host(over: Partial<ProviderWorkerHost> = {}): ProviderWorkerHost & {
  executed: string[];
} {
  const executed: string[] = [];
  return {
    executed,
    enabled: async () => true,
    resolve: async () => ({ projectId: 'p', conversationId: 'c' }),
    execute: async (task) => {
      executed.push(task.operation);
      return {
        version: 1,
        taskId: task.taskId,
        status: 'OK',
        engineUsed: 'deterministic',
        sources: [],
        summary: 'ok',
        facts: [],
        uncertainties: [],
        toolEvents: [],
        inputBytes: 0,
        outputBytes: 0,
        durationMs: 1,
        truncated: false,
        error: null,
      } as never;
    },
    ...over,
  };
}

function peer(): RpcPeer & { calls: { method: string; params: unknown }[] } {
  const calls: { method: string; params: unknown }[] = [];
  return {
    calls,
    call: async (method: string, params?: Record<string, unknown>) => {
      calls.push({ method, params });
      return {};
    },
    notify: () => {},
    answer: () => {},
    reject: () => {},
    onMessage: () => () => {},
    onClose: () => () => {},
    close: async () => {},
  };
}

const ctx: ProviderWorkerContext = {
  providerId: 'copilot',
  sessionId: 's1',
  turnId: 't1',
  projectPath: 'D:/p',
};
const sink = { activity: () => {} };
const live = () => true;

function decision(bundle: string, over: Partial<SavingsDecisionResult> = {}): SavingsDecisionResult {
  return {
    bundle: bundle as SavingsDecisionResult['bundle'],
    confidence: 0.9,
    provider: 'stub',
    model: 'stub',
    latencyMs: 1,
    inputTokens: null,
    outputTokens: null,
    fallbackUsed: false,
    fallbackReason: null,
    ...over,
  };
}

describe('COPILOT_SAVINGS_TOOLS', () => {
  it('maps each bundle to its exact safe read-only surface', () => {
    assert.deepEqual([...COPILOT_SAVINGS_TOOLS.NONE], []);
    for (const b of ['READ', 'EDIT', 'WINDOWS', 'VSCODE'] as const)
      assert.deepEqual([...COPILOT_SAVINGS_TOOLS[b]], READ);
    for (const b of ['EDIT_VERIFY', 'VERIFY', 'ALL'] as const)
      assert.deepEqual([...COPILOT_SAVINGS_TOOLS[b]], ALL);
  });
  it('exposes only names that exist in PROVIDER_TOOLS', () => {
    for (const names of Object.values(COPILOT_SAVINGS_TOOLS))
      for (const n of names) assert.ok(ALL.includes(n as (typeof ALL)[number]));
    assert.deepEqual([...COPILOT_READ_TOOLS], READ);
  });
});

describe('copilotToolsForCapabilities', () => {
  it('maps read-like capabilities to the read surface', () => {
    for (const caps of [['read'], ['write'], ['patch'], ['windows'], ['vscode'], ['read', 'write', 'patch']])
      assert.deepEqual(copilotToolsForCapabilities(caps), READ);
  });
  it('adds the read-only worker for the test capability', () => {
    assert.deepEqual(copilotToolsForCapabilities(['test']), ALL);
    assert.deepEqual(copilotToolsForCapabilities(['read', 'test']), ALL);
  });
  it('falls back to the full surface on empty or invalid signals', () => {
    assert.deepEqual(copilotToolsForCapabilities([]), ALL);
    assert.deepEqual(copilotToolsForCapabilities(['bogus']), ALL);
    assert.deepEqual(copilotToolsForCapabilities([' ', 'bogus']), ALL);
  });
});

describe('CopilotMuxBoostTools.registration', () => {
  it('returns undefined when the bridge is disabled', async () => {
    const bridge = new CopilotMuxBoostTools(host({ enabled: async () => false }));
    assert.equal(await bridge.registration({ initialRequest: 'x' }), undefined);
  });
  it('returns the full surface without an adaptive host hook', async () => {
    const bridge = new CopilotMuxBoostTools(host());
    const tools = await bridge.registration({ initialRequest: 'x' });
    assert.deepEqual(tools?.map((t) => t.name), ALL);
  });
  it('returns the full surface when the resolver abstains', async () => {
    const bridge = new CopilotMuxBoostTools(
      host({ adaptiveTools: async () => undefined }),
    );
    const tools = await bridge.registration();
    assert.deepEqual(tools?.map((t) => t.name), ALL);
  });
  it('returns undefined for a valid NONE decision surface', async () => {
    const bridge = new CopilotMuxBoostTools(
      host({ adaptiveTools: async () => [] }),
    );
    assert.equal(await bridge.registration({ initialRequest: 'x' }), undefined);
  });
  it('narrows to the exact declared subset in canonical order', async () => {
    const bridge = new CopilotMuxBoostTools(
      host({ adaptiveTools: async () => ['muxboost_read', 'muxboost_worker'] }),
    );
    const tools = await bridge.registration();
    assert.deepEqual(
      tools?.map((t) => t.name),
      ['muxboost_read', 'muxboost_worker'],
    );
    assert.ok(tools?.every((t) => t.skipPermission === true && t.defer === 'never'));
  });
  it('drops names outside PROVIDER_TOOLS', async () => {
    const bridge = new CopilotMuxBoostTools(
      host({ adaptiveTools: async () => ['muxboost_read', 'bogus_tool', 'eco_write_file'] }),
    );
    const tools = await bridge.registration();
    assert.deepEqual(tools?.map((t) => t.name), ['muxboost_read']);
  });
});

describe('CopilotMuxBoostTools.respond', () => {
  const call = (toolName: (typeof ALL)[number]) => ({
    requestId: 'r1',
    toolCallId: 'c1',
    toolName,
    arguments: { path: 'a.txt' },
  });
  it('executes a tool inside the declared session surface', async () => {
    const h = host();
    const p = peer();
    const bridge = new CopilotMuxBoostTools(h);
    await bridge.respond(call('muxboost_read'), ctx, p, sink as never, new AbortController().signal, live, ['muxboost_read']);
    assert.deepEqual(h.executed, ['READ']);
    assert.equal(
      p.calls.filter((c) => c.method === 'session.tools.handlePendingToolCall' && typeof (c.params as { result?: unknown }).result === 'string').length,
      1,
    );
  });
  it('rejects a valid bridge tool that the narrowed session never declared', async () => {
    const h = host();
    const p = peer();
    const bridge = new CopilotMuxBoostTools(h);
    await bridge.respond(call('muxboost_worker'), ctx, p, sink as never, new AbortController().signal, live, READ);
    assert.deepEqual(h.executed, []);
    const settled = p.calls.find((c) => c.method === 'session.tools.handlePendingToolCall');
    assert.ok(settled && typeof (settled.params as { error?: unknown }).error === 'string');
  });
  it('rejects when the session registered no assist surface', async () => {
    const h = host();
    const p = peer();
    const bridge = new CopilotMuxBoostTools(h);
    await bridge.respond(call('muxboost_read'), ctx, p, sink as never, new AbortController().signal, live, []);
    assert.deepEqual(h.executed, []);
  });
  it('rejects unknown tool names even on the full surface', async () => {
    const h = host();
    const p = peer();
    const bridge = new CopilotMuxBoostTools(h);
    await bridge.respond(call('muxboost_evil' as never), ctx, p, sink as never, new AbortController().signal, live, ALL);
    assert.deepEqual(h.executed, []);
  });
  it('never executes after abort', async () => {
    const h = host();
    const p = peer();
    const bridge = new CopilotMuxBoostTools(h);
    const controller = new AbortController();
    controller.abort();
    await bridge.respond(call('muxboost_read'), ctx, p, sink as never, controller.signal, live, ALL);
    assert.deepEqual(h.executed, []);
    assert.equal(p.calls.length, 0);
  });
});

describe('CopilotMuxBoostTools.turnContext', () => {
  const projectPath = mkdtempSync(join(tmpdir(), 'copilot-context-fixture-'));
  after(() => rmSync(projectPath, {recursive:true,force:true}));
  const input = { sessionId: 's1', projectPath, text: 'inspect probe.txt sentinel' };
  const workerOk = (task: { taskId: string }) => ({
    version: 1,
    taskId: task.taskId,
    status: 'OK',
    engineUsed: 'deterministic',
    sources: [{ path: 'probe.txt', lineStart: 1, lineEnd: 3, hash: 'h1' }],
    summary: '1 grounded entries; requested scope only.',
    facts: [{ text: 'sentinel: MUXCODE_CONTEXT_SENTINEL_9417', sourceRef: 0 }],
    uncertainties: [],
    toolEvents: [],
    inputBytes: 0,
    outputBytes: 0,
    durationMs: 1,
    truncated: false,
    error: null,
  });
  it('returns undefined when the bridge is disabled', async () => {
    const bridge = new CopilotMuxBoostTools(host({ enabled: async () => false }));
    assert.equal(await bridge.turnContext(input), undefined);
  });
  it('returns undefined without an adaptive host hook (ordinary surface)', async () => {
    const bridge = new CopilotMuxBoostTools(host());
    assert.equal(await bridge.turnContext(input), undefined);
  });
  it('returns undefined when the resolver abstains (Adaptive Savings off)', async () => {
    const h = host({ adaptiveTools: async () => undefined });
    const bridge = new CopilotMuxBoostTools(h);
    assert.equal(await bridge.turnContext(input), undefined);
    assert.deepEqual(h.executed, []);
  });
  it('returns undefined for a confident NONE bundle', async () => {
    const h = host({ adaptiveTools: async () => [] });
    const bridge = new CopilotMuxBoostTools(h);
    assert.equal(await bridge.turnContext(input), undefined);
    assert.deepEqual(h.executed, []);
  });
  it('returns undefined when the request yields no search terms', async () => {
    const h = host({ adaptiveTools: async () => READ });
    const bridge = new CopilotMuxBoostTools(h);
    assert.equal(
      await bridge.turnContext({ ...input, text: 'the and for' }),
      undefined,
    );
    assert.deepEqual(h.executed, []);
  });
  it('builds a bounded supplement through the delegated read-only worker', async () => {
    const tasks: { operation: string; profile: string; allowMutation: unknown }[] = [];
    const h = host({
      adaptiveTools: async () => READ,
      execute: async (task) => {
        h.executed.push(task.operation);
        tasks.push(task);
        return workerOk(task) as never;
      },
    });
    const bridge = new CopilotMuxBoostTools(h);
    const out = await bridge.turnContext(input);
    assert.ok(out);
    assert.equal(out!.engineUsed, 'deterministic');
    assert.equal(out!.sourceCount, 1);
    assert.ok(out!.byteCount <= 4096);
    assert.ok(out!.textForProvider.includes('MUXBOOST LOCAL CONTEXT SUPPLEMENT'));
    assert.ok(out!.textForProvider.includes('MUXCODE_CONTEXT_SENTINEL_9417'));
    assert.ok(out!.textForProvider.includes(input.text));
    assert.equal(tasks.length, 1);
    assert.equal(tasks[0].operation, 'CONTEXT_PREP');
    assert.equal(tasks[0].profile, 'DETERMINISTIC');
    assert.equal(tasks[0].allowMutation, false);
  });
  it('returns undefined on worker error, cancellation, or no grounded sources', async () => {
    for (const result of [
      { ...workerOk({ taskId: 'x' }), status: 'ERROR', error: 'WORKER_UNAVAILABLE', facts: [] },
      { ...workerOk({ taskId: 'x' }), status: 'CANCELLED', facts: [] },
      { ...workerOk({ taskId: 'x' }), facts: [], sources: [] },
    ]) {
      const h = host({
        adaptiveTools: async () => READ,
        execute: async () => result as never,
      });
      const bridge = new CopilotMuxBoostTools(h);
      assert.equal(await bridge.turnContext(input), undefined);
    }
  });
  it('returns undefined when the host throws', async () => {
    const h = host({
      adaptiveTools: async () => READ,
      execute: async () => {
        throw Error('WORKER_BUSY');
      },
    });
    const bridge = new CopilotMuxBoostTools(h);
    assert.equal(await bridge.turnContext(input), undefined);
  });
});

describe('createCopilotSavingsResolver', () => {
  const deps = (over: {
    enabled?: boolean;
    adaptive?: boolean;
    envSignal?: readonly string[];
    bundle?: string;
    confidence?: number;
    provider?: null | { id: string; decide(): Promise<SavingsDecisionResult> };
  }) => ({
    ecoSessionPrefs: async () => ({
      enabled: over.enabled ?? true,
      adaptiveSavings: over.adaptive ?? true,
    }),
    jev: () =>
      over.provider === null
        ? null
        : (over.provider ?? ({
            id: 'stub',
            decide: async () => decision(over.bundle ?? 'READ', { confidence: over.confidence ?? 0.9 }),
          } as const)),
    envSignal: () => over.envSignal,
  });
  it('abstains entirely when Adaptive Savings is off', async () => {
    const resolve = createCopilotSavingsResolver(deps({ adaptive: false }));
    assert.equal(await resolve({ initialRequest: 'x' }), undefined);
  });
  it('abstains when Eco is off even if the adaptive flag is set', async () => {
    const resolve = createCopilotSavingsResolver(deps({ enabled: false, adaptive: true }));
    assert.equal(await resolve({ initialRequest: 'x' }), undefined);
  });
  it('maps a decision bundle to the GitHub surface', async () => {
    const resolve = createCopilotSavingsResolver(deps({ bundle: 'READ' }));
    assert.deepEqual(await resolve({ initialRequest: 'inspect the project' }), READ);
  });
  it('maps NONE to an empty surface', async () => {
    const resolve = createCopilotSavingsResolver(deps({ bundle: 'NONE' }));
    assert.deepEqual(await resolve({ initialRequest: 'chat' }), []);
  });
  it('maps EDIT_VERIFY to the full read-only bridge', async () => {
    const resolve = createCopilotSavingsResolver(deps({ bundle: 'EDIT_VERIFY' }));
    assert.deepEqual(await resolve({ initialRequest: 'fix and test' }), ALL);
  });
  it('falls back to the full surface on low confidence, missing key, empty request, or provider failure', async () => {
    for (const d of [
      deps({ bundle: 'NONE', confidence: 0.1 }),
      deps({ provider: null }),
      deps({ bundle: 'NONE', provider: { id: 'fail', decide: async () => { throw new Error('down'); } } }),
    ])
      assert.deepEqual(await createCopilotSavingsResolver(d)({ initialRequest: 'x' }), ALL);
    const empty = createCopilotSavingsResolver(deps({ bundle: 'NONE' }));
    assert.deepEqual(await empty({}), ALL);
    assert.deepEqual(await empty({ initialRequest: '   ' }), ALL);
  });
  it('honors the deterministic env signal over the provider path', async () => {
    const resolve = createCopilotSavingsResolver(deps({ envSignal: ['read'], bundle: 'ALL' }));
    assert.deepEqual(await resolve({ initialRequest: 'x' }), READ);
    const off = createCopilotSavingsResolver(deps({ adaptive: false, envSignal: ['test'] }));
    assert.deepEqual(await off({ initialRequest: 'x' }), ALL);
  });
});
