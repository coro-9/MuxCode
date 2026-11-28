import test from 'node:test';
import assert from 'node:assert/strict';
import { MuxBotRunner } from './runner.js';
import type { InvokeRequest, InvokeResult } from './invoker.js';
import type { MuxBotInvocation } from '../../muxbot/contracts.js';

function deferred<T = void>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>(r => { resolve = r; });
  return { promise, resolve };
}
const input = { projectId: 'p', jobId: 'completed-research', invocationId: 'journal-1', stepId: 'final-journal', officeId: 'management', botId: 'manager', seatRole: 'manager', workPackageId: 'journal', phase: 'journal', environment: 'PAPER', approvalId: null, instructions: 'offline lifecycle probe' } as const;
// Synthetic native completion exercises the real runner's typed boundary.
// These IDs are fixture data, not a historical or live provider receipt.
const result: InvokeResult = { text: 'late journal', stopped: false, providerId: 'codex', providerSessionId: 'fixture-session', providerRunId: input.invocationId, usage: null,
  finalResult: { state: 'completed', text: JSON.stringify({ version: 1, decisionRef: 'fixture-decision', reviewRef: 'fixture-risk', evidenceHash: 'a'.repeat(64), outcomeHash: 'b'.repeat(64), verdict: 'WAIT', review: 'PASS', report: 'Synthetic authored journal.' }),
    providerSessionId: 'fixture-native-session', providerTurnId: 'fixture-native-turn', itemIds: ['fixture-final-item'], mechanism: 'codex-item' } };

function rig(options: { pauseCompile?: boolean; pauseProvider?: boolean; pauseReceipt?: boolean } = {}) {
  const entered = deferred(), release = deferred<InvokeResult>(), compiling = deferred(), compileRelease = deferred(), receiptRelease = deferred();
  const invocations = new Map<string, MuxBotInvocation>(), events: unknown[] = [], closed: string[] = [], cancelled: string[] = [], decisions: unknown[] = [];
  let invokes = 0, compiles = 0, request: InvokeRequest | null = null;
  const job = { id: input.jobId, projectId: 'p', state: 'completed' };
  const bot = { id: 'manager', officeId: 'management', seatRole: 'manager', role: 'manager', name: 'Manager', engineKind: 'provider', tradingRole: 'manager', providerId: 'codex', modelId: 'fixture', modelLabel: 'Fixture', workspaceBinding: { kind: 'project' } };
  const runner = new MuxBotRunner({
    store: {
      projectDetail: async () => ({ project: { id: 'p', workspaceRef: { projectId: 'offline', label: 'offline' } }, bots: [bot] }),
      rawData: async () => ({ jobs: [job], invocations: [...invocations.values()] }),
      upsertInvocation: async (inv: MuxBotInvocation) => { invocations.set(inv.id, structuredClone(inv)); },
      emitActivity: async (...args: unknown[]) => { events.push(args); return {}; },
      recordToolReceipt: async (...args: unknown[]) => { events.push(args); if (options.pauseReceipt) await receiptRelease.promise; return {}; },
    },
    invoker: {
      invoke: async (r: InvokeRequest) => { invokes++; request = r; entered.resolve(); return options.pauseProvider ? release.promise : result; },
      cancel: async (id: string) => { cancelled.push(id); },
      decide: async (...args: unknown[]) => { decisions.push(args); },
    },
    tradingTools: {
      compile: async () => { compiles++; compiling.resolve(); if (options.pauseCompile) await compileRelease.promise; return { kind: 'codex-dynamic', surface: {}, policyHash: 'offline' }; },
      close: async (id: string) => { closed.push(id); },
      revokeForJob: async () => {},
    },
    workspace: { projectPathFor: async () => process.cwd() }, coordinator: null, emit: () => {},
  } as never);
  return { runner, entered, release, compiling, compileRelease, receiptRelease, invocations, events, closed, cancelled, decisions, job, request: () => request!, invokes: () => invokes, compiles: () => compiles };
}

test('campaign: shutdown denies scoped journal admission on an already completed research job', async () => {
  const r = rig();
  await r.runner.shutdown({ timeoutMs: 1 });
  await assert.rejects(r.runner.runScopedInvocation(input), /shutting down/i);
  assert.equal(r.invokes(), 0);
  assert.equal(r.compiles(), 0);
  assert.ok(r.closed.includes(input.invocationId), 'pre-opened journal authority is closed');
  assert.equal(r.job.state, 'completed');
});

test('campaign: shutdown cancels scoped turns independently of completed parent jobs and fences late callbacks', async () => {
  const r = rig({ pauseProvider: true });
  const pending = r.runner.runScopedInvocation(input);
  await r.entered.promise;
  r.request().hooks.onApproval({ approvalId: 'pending', title: 'tool', choices: [{ id: 'deny', decision: 'denied' }], subject: { kind: 'tool' } } as never);
  await r.runner.shutdown({ timeoutMs: 1 });
  const atShutdown = structuredClone(r.invocations.get(input.invocationId));
  assert.equal((r.runner as unknown as { scopedRuns: Map<string, unknown> }).scopedRuns.size, 0);
  const eventCount = r.events.length;
  r.request().hooks.onDelta('late delta');
  r.request().hooks.onTool({ id: 'late', title: 'trading_journal_submit', kind: 'tool', state: 'completed' } as never);
  r.release.resolve(result);
  const settled = await pending;
  assert.equal(r.request().signal.aborted, true);
  assert.ok(r.cancelled.includes(input.invocationId));
  assert.deepEqual(r.decisions, [[input.invocationId, 'pending', 'deny']]);
  assert.ok(r.closed.includes(input.invocationId));
  assert.equal(atShutdown?.status, 'cancelled');
  assert.ok(r.events.some(e => { const payload = (e as unknown[])[3] as Record<string, unknown>; return payload?.action === 'settled' && payload.cause === 'APP_SHUTDOWN' && payload.status === 'cancelled'; }), 'canonical terminal receipt keeps Replay aligned');
  assert.equal(atShutdown?.pendingApproval, null);
  assert.equal(settled.status, 'cancelled');
  assert.equal(settled.failureCode, 'cancelled');
  assert.equal(settled.resultText, null, 'late output cannot become a journal');
  assert.equal(r.invocations.get(input.invocationId)?.status, 'cancelled');
  assert.equal(settled.toolReceipts.length, 0);
  assert.equal(r.events.length, eventCount, 'late hooks and settle activity cannot append after shutdown drain');
  assert.equal(r.job.state, 'completed');
});

test('campaign: shutdown during scoped surface compilation prevents later provider admission', async () => {
  const r = rig({ pauseCompile: true });
  const pending = r.runner.runScopedInvocation(input);
  await r.compiling.promise;
  await r.runner.shutdown({ timeoutMs: 1 });
  r.compileRelease.resolve();
  await assert.rejects(pending, /shutting down/i);
  assert.equal(r.invokes(), 0);
  assert.equal(r.invocations.size, 0);
  assert.ok(r.closed.includes(input.invocationId));
});

test('campaign: normal scoped journal completion remains successful', async () => {
  const r = rig();
  const settled = await r.runner.runScopedInvocation(input);
  assert.equal(settled.status, 'completed');
  assert.equal(settled.acceptedResult?.state, 'validated');
  assert.equal(settled.resultText, result.text);
  assert.ok(r.closed.includes(input.invocationId));
  await r.runner.shutdown({ timeoutMs: 1 });
  assert.equal(r.invocations.get(input.invocationId)?.status, 'completed');
});

test('campaign: shutdown settles a provider result that is still awaiting receipt persistence', async () => {
  const r = rig({ pauseProvider: true, pauseReceipt: true });
  const pending = r.runner.runScopedInvocation(input);
  await r.entered.promise;
  r.request().hooks.onTool({ id: 'receipt', title: 'trading_journal_submit', kind: 'tool', state: 'completed' } as never);
  r.release.resolve(result);
  await new Promise(resolve => setImmediate(resolve));
  await r.runner.shutdown({ timeoutMs: 1 });
  const atShutdown = structuredClone(r.invocations.get(input.invocationId));
  r.receiptRelease.resolve();
  const settled = await pending;
  assert.equal(atShutdown?.status, 'cancelled');
  assert.equal(settled.status, 'cancelled');
  assert.equal(settled.resultText, null);
  assert.equal(r.invocations.get(input.invocationId)?.status, 'cancelled');
});

test('campaign: an observed scoped policy failure keeps precedence over shutdown cancellation', async () => {
  const r = rig({ pauseProvider: true });
  const pending = r.runner.runScopedInvocation(input);
  await r.entered.promise;
  r.request().hooks.onTool({ id: 'forbidden', title: 'powershell', kind: 'terminal', state: 'completed' } as never);
  await r.runner.shutdown({ timeoutMs: 1 });
  r.release.resolve(result);
  const settled = await pending;
  assert.equal(settled.status, 'failed');
  assert.equal(settled.failureCode, 'role-policy-violation');
  assert.equal(r.invocations.get(input.invocationId)?.failureCode, 'role-policy-violation');
});
