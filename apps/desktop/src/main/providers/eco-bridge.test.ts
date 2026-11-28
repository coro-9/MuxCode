// Meta→Eco bridge lifecycle tests (beta.13.3, BR-01..BR-10, BR-17, BR-20).
// Source-level only: fake host + fake executor, no provider runtime.
// Run on Windows: scripts/windows/desktop-tests.ps1 (esbuild + node --test).
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { EcoBridge, type EcoBridgeHost, type EcoParentScope } from './eco-bridge.js';
import type { TrustedEcoExecutor } from '../muxboost/eco-executor.js';
import type { EcoDelegateCall, EcoDelegationBinding, EcoDelegationResult } from '../../muxboost/eco-contracts.js';

const SCOPE: EcoParentScope = {
  conversationId: 'conv-1',
  projectId: 'proj-1',
  providerId: 'muse',
  generation: 7,
  sessionId: 'sess-1',
  runId: randomUUID(),
};

const READ_BLOCK = '```muxcode-eco\n{"operation":"read_file","path":"notes.txt"}\n```\n';
const textWith = (inner: string): string => `Here is the plan.\n\`\`\`muxcode-eco\n${inner}\n\`\`\`\n`;

function fakeResult(binding: EcoDelegationBinding): EcoDelegationResult {
  return {
    version: 1,
    taskId: binding.delegationId,
    delegationId: binding.delegationId,
    status: 'OK',
    operation: 'read_file',
    operationClass: 'file_read',
    binding,
    data: { path: 'notes.txt', text: 'hello' },
    summary: 'Read notes.txt.',
    sources: [],
    filesRead: ['notes.txt'],
    filesWritten: [],
    hostActions: [],
    tests: [],
    rawOutputBytes: 5,
    returnedToPrimaryBytes: 5,
    durationMs: 1,
    truncated: false,
    telemetry: {
      delegation_id: binding.delegationId,
      parent_run_id: binding.parentRunId,
      eco_model: null,
      input_tokens: null,
      output_tokens: null,
      file_read_calls: 1,
      file_read_bytes: 5,
      file_write_calls: 0,
      file_write_bytes: 0,
      windows_actions: 0,
      vs_code_actions: 0,
      test_actions: 0,
      raw_tool_output_bytes: 5,
      returned_to_primary_bytes: 5,
      wall_time_ms: 1,
      status: 'OK',
      provenance: {
        eco_model: 'UNAVAILABLE',
        input_tokens: 'UNAVAILABLE',
        output_tokens: 'UNAVAILABLE',
        file_read_calls: 'MUXCODE_EXACT',
        file_read_bytes: 'MUXCODE_EXACT',
        file_write_calls: 'MUXCODE_EXACT',
        file_write_bytes: 'MUXCODE_EXACT',
        windows_actions: 'MUXCODE_EXACT',
        vs_code_actions: 'MUXCODE_EXACT',
        test_actions: 'MUXCODE_EXACT',
        raw_tool_output_bytes: 'MUXCODE_EXACT',
        returned_to_primary_bytes: 'MUXCODE_EXACT',
        wall_time_ms: 'MUXCODE_EXACT',
        status: 'MUXCODE_EXACT',
      },
    },
    error: null,
  };
}

interface Harness {
  bridge: EcoBridge;
  events: { type: string; delegationId: string; parentRunId: string; conversationId: string; projectId: string }[];
  followUps: string[];
  executed: { call: EcoDelegateCall; binding: EcoDelegationBinding }[];
  host: { enabled: boolean; generation: number };
  liveness: { ok: boolean };
  setCurrent(ok: boolean): void;
  abort(): void;
}

function harness(opts?: {
  enabled?: boolean;
  execute?: (call: EcoDelegateCall, binding: EcoDelegationBinding) => Promise<EcoDelegationResult> | EcoDelegationResult;
}): Harness {
  const events: Harness['events'] = [];
  const followUps: string[] = [];
  const executed: Harness['executed'] = [];
  const hostState = { enabled: opts?.enabled ?? true, generation: SCOPE.generation };
  const liveness = { ok: true };
  const controller = new AbortController();
  const host: EcoBridgeHost = {
    ecoEnabled: async () => hostState.enabled,
    currentGeneration: () => hostState.generation,
    approvalPolicyFor: async () => 'ask',
    onEcoEvent: (e) => {
      events.push({
        type: e.type,
        delegationId: e.delegationId,
        parentRunId: e.parentRunId,
        conversationId: e.conversationId,
        projectId: e.projectId,
      });
    },
  };
  const executor = {
    deps: { actions: { setPolicy: (): void => undefined } },
    execute: async (call: EcoDelegateCall, binding: EcoDelegationBinding): Promise<EcoDelegationResult> => {
      executed.push({ call, binding });
      if (opts?.execute) return opts.execute(call, binding);
      return fakeResult(binding);
    },
  } as unknown as TrustedEcoExecutor;
  return {
    bridge: new EcoBridge(host, executor),
    events,
    followUps,
    executed,
    host: hostState,
    liveness,
    setCurrent: (ok: boolean): void => {
      liveness.ok = ok;
    },
    abort: (): void => {
      controller.abort();
    },
  };
}

function driveOpts(h: Harness, text: string, controller?: AbortController) {
  const owned = controller ?? new AbortController();
  return {
    scope: SCOPE,
    text,
    primaryStopped: false,
    current: () => h.liveness.ok,
    signal: owned.signal,
    sendFollowUp: async (t: string) => {
      h.followUps.push(t);
      return { text: 'final answer', stopped: false };
    },
  };
}

describe('eco bridge control (BR-01..BR-03)', () => {
  it('BR-01: offers eco_delegate instruction only when Eco ON', async () => {
    const h = harness({ enabled: true });
    assert.equal(await h.bridge.toolName('muse'), 'eco_delegate');
    assert.match((await h.bridge.instruction('muse')) ?? '', /muxcode-eco/);
  });
  it('BR-02: offers nothing when Eco OFF', async () => {
    const h = harness({ enabled: false });
    assert.equal(await h.bridge.toolName('muse'), null);
    assert.equal(await h.bridge.instruction('muse'), null);
  });
  it('BR-02b: offers nothing to non-muse providers even when ON', async () => {
    const h = harness({ enabled: true });
    assert.equal(await h.bridge.toolName('codex'), null);
    assert.equal(await h.bridge.instruction('copilot'), null);
  });
  it('BR-03: OFF produces zero Eco events and zero executions', async () => {
    const h = harness({ enabled: false });
    const out = await h.bridge.drive(driveOpts(h, `primary text\n${READ_BLOCK}`));
    assert.equal(out.delegations, 0);
    assert.deepEqual(h.events, []);
    assert.deepEqual(h.executed, []);
    assert.deepEqual(h.followUps, []);
    assert.match(out.text, /primary text/);
  });
});

describe('eco bridge ownership (BR-04..BR-08, BR-20)', () => {
  it('BR-04: delegation binds conversation/run/provider/generation/project', async () => {
    const h = harness();
    const out = await h.bridge.drive(driveOpts(h, `plan\n${READ_BLOCK}`));
    assert.equal(out.delegations, 1);
    assert.equal(h.executed.length, 1);
    const b = h.executed[0].binding;
    assert.equal(b.conversationId, SCOPE.conversationId);
    assert.equal(b.parentRunId, SCOPE.runId);
    assert.equal(b.providerId, 'muse');
    assert.equal(b.generation, SCOPE.generation);
    assert.equal(b.projectId, SCOPE.projectId);
    assert.match(b.delegationId, /^[0-9a-f-]{36}$/i);
  });
  it('BR-05: stale generation executes nothing and stops', async () => {
    const h = harness();
    h.host.generation = SCOPE.generation + 1;
    const out = await h.bridge.drive(driveOpts(h, `plan\n${READ_BLOCK}`));
    assert.equal(out.delegations, 0);
    assert.deepEqual(h.executed, []);
    assert.deepEqual(h.followUps, []);
    assert.equal(out.stopped, true);
  });
  it('BR-06/BR-07/BR-20: result for a moved-on turn is discarded, never delivered', async () => {
    const h = harness();
    let calls = 0;
    const opts = driveOpts(h, `plan\n${READ_BLOCK}`);
    const out = await h.bridge.drive({
      ...opts,
      current: () => {
        calls++;
        // Live during execution, moved on (wrong conversation/project run) after.
        return calls <= 2;
      },
    });
    assert.equal(h.executed.length, 1);
    assert.deepEqual(h.followUps, []);
    assert.equal(out.stopped, true);
    assert.ok(h.events.some((e) => e.type === 'eco.cancelled'));
  });
  it('BR-08: aborted primary cancels Eco with no follow-up delivery', async () => {
    const h = harness();
    const controller = new AbortController();
    controller.abort();
    const out = await h.bridge.drive(driveOpts(h, `plan\n${READ_BLOCK}`, controller));
    assert.equal(out.delegations, 0);
    assert.deepEqual(h.followUps, []);
    assert.equal(out.stopped, true);
  });
  it('BR-08b: stopped primary text never reaches the executor', async () => {
    const h = harness();
    const out = await h.bridge.drive({ ...driveOpts(h, `plan\n${READ_BLOCK}`), primaryStopped: true });
    assert.equal(out.delegations, 0);
    assert.deepEqual(h.events, []);
    assert.deepEqual(h.executed, []);
  });
});

describe('eco bridge recursion and provider fencing (BR-09, BR-10)', () => {
  it('BR-09: perpetual blocks stop at the per-turn budget', async () => {
    const h = harness();
    const opts = driveOpts(h, `plan\n${READ_BLOCK}`);
    const out = await h.bridge.drive({
      ...opts,
      sendFollowUp: async (t: string) => {
        h.followUps.push(t);
        return { text: `more\n${READ_BLOCK}`, stopped: false };
      },
    });
    assert.equal(out.delegations, 4);
    assert.equal(h.followUps.length, 4);
    const ids = new Set(h.executed.map((e) => e.binding.delegationId));
    assert.equal(ids.size, 4);
  });
  it('BR-10: every follow-up rides the single supplied adapter channel', async () => {
    const h = harness();
    const channels: string[] = [];
    const opts = driveOpts(h, textWith('{"operation":"windows_os_info"}'));
    await h.bridge.drive({
      ...opts,
      sendFollowUp: async (t: string) => {
        channels.push('same-adapter');
        h.followUps.push(t);
        return { text: 'done', stopped: false };
      },
    });
    assert.deepEqual(channels, ['same-adapter']);
  });
  it('BR-09b: invalid arguments are reported, never executed', async () => {
    const h = harness();
    const out = await h.bridge.drive(
      driveOpts(h, textWith('{"operation":"read_file","path":"/etc/passwd","exec":"rm -rf /"}')),
    );
    assert.deepEqual(h.executed, []);
    assert.ok(h.events.some((e) => e.type === 'eco.failed'));
    assert.equal(h.followUps.length, 1);
    assert.match(h.followUps[0], /muxcode-eco-result/);
    void out;
  });
});

describe('eco bridge event trail and telemetry identity (BR-17)', () => {
  it('emits requested/started/tool/completed bound to the parent run', async () => {
    const h = harness();
    await h.bridge.drive(driveOpts(h, `plan\n${READ_BLOCK}`));
    const types = h.events.map((e) => e.type);
    assert.deepEqual(types, ['eco.requested', 'eco.started', 'eco.tool.started', 'eco.tool.completed', 'eco.completed']);
    for (const e of h.events) {
      assert.equal(e.parentRunId, SCOPE.runId);
      assert.equal(e.conversationId, SCOPE.conversationId);
      assert.equal(e.projectId, SCOPE.projectId);
    }
    const first = h.events[0].delegationId;
    assert.ok(h.events.every((e) => e.delegationId === first));
  });
  it('BR-17: eco telemetry carries delegation + parent identity, tokens null', async () => {
    let seen: EcoDelegationResult | undefined;
    const h = harness({
      execute: (_call, binding) => {
        seen = fakeResult(binding);
        return seen;
      },
    });
    await h.bridge.drive(driveOpts(h, `plan\n${READ_BLOCK}`));
    assert.ok(seen);
    assert.equal(seen.telemetry.parent_run_id, SCOPE.runId);
    assert.equal(seen.telemetry.delegation_id, seen.delegationId);
    assert.equal(seen.telemetry.input_tokens, null);
    assert.equal(seen.telemetry.output_tokens, null);
  });
});
