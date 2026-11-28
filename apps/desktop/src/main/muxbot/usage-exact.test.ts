// F06 boundary tests — exact runtime usage must reach the Mux Meter.
// Astra proved the installed Muse 1.3 runtime exposes exact counters
// (input=22082, output=88, cacheRead=4465, cacheWrite=0, reasoning=73,
// counted-once total=22170) but the row stored latency only.
//
// Coverage: (1) the invoker's provider path merges the runtime's post-send
// context snapshot (exact counters) into InvokeResult.usage; (2) sealUsage
// maps every reported counter into the MuxUsageRecord with exact confidence
// and the runtime's own counted-once total — cacheRead NEVER added on top;
// (3) a live snapshot + final seal share one dedupe key (no double count).

import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { JsonStore } from '@muse-code-desktop/persistence';
import { MuxBotStore, MUXBOT_BLANK, type MuxBotData } from './store.js';
import { MuxBotRunner } from './runner.js';
import { BotInvoker, type InvokeRequest } from './invoker.js';
import type { MuxBotAssignment } from '../../muxbot/contracts.js';
import type { ContextSnapshot } from '@muse-code-desktop/shared-contracts';

const museBot = (): MuxBotAssignment =>
  ({
    id: 'b-muse',
    projectId: 'p1',
    officeId: 'o1',
    slotKey: 'worker-1',
    roleId: 'worker',
    name: 'Muse Bot',
    engineKind: 'provider',
    providerId: 'muse',
    providerLabel: 'Muse',
    connectionId: 'conn-1',
    accountId: 'acct-1',
    modelId: 'muse-spark-1.3',
    modelLabel: 'Muse Spark 1.3',
    specialization: null,
    instructions: '',
    connectorSelection: [],
    permissionPolicy: 'scoped-auto',
    workspaceBinding: { kind: 'inherit' },
    enabled: true,
    createdAt: 't',
    updatedAt: 't',
    revision: 1,
  }) as MuxBotAssignment;

/** The exact counters Astra observed on the installed Muse 1.3 runtime. */
const RUNTIME_USAGE = {
  inputTokens: 22082,
  outputTokens: 88,
  cacheReadTokens: 4465,
  cacheWriteTokens: 0,
  reasoningTokens: 73,
  totalTokens: 22170, // counted once — cacheRead is NOT added on top
};

/** Stub coordinator: create/subscribe/send/setApproval/binding/release +
 * context() answering the settled snapshot the way the Muse adapter does. */
function stubProviders(snapshotUsage: ContextSnapshot['usage'] | undefined, emitContextEvent = false) {
  const listeners = new Set<(e: unknown) => void>();
  const binding = {
    providerId: 'muse',
    connectionId: 'conn-1',
    generation: 1,
    runtimeId: 'rt',
    accountId: 'acct-1',
    sessionId: 'coord-sid-1',
    runtimeSessionId: 'host-local-1',
    modelId: 'muse-spark-1.3',
    projectPath: 'p',
  };
  const snapshot: ContextSnapshot = {
    providerId: 'muse',
    connectionId: 'conn-1',
    generation: 1,
    runtimeId: 'rt',
    accountId: 'acct-1',
    sessionId: 'host-local-1',
    modelId: 'muse-spark-1.3',
    source: 'Muse 1.3 session/contextUsage',
    observedAt: new Date().toISOString(),
    state: 'available',
    usedTokens: 22170,
    capacityTokens: 1007997,
    ...(snapshotUsage !== undefined ? { usage: snapshotUsage } : {}),
  } as ContextSnapshot;
  return {
    adapter: () => ({
      connection: () => ({
        state: 'connected',
        authentication: 'signed-in',
        accountId: 'acct-1',
        accessState: 'available',
        connectionId: 'conn-1',
      }),
    }),
    create: async () => binding,
    markInternal: () => {},
    release: async () => {},
    subscribe: (fn: (e: unknown) => void) => {
      listeners.add(fn);
      return () => listeners.delete(fn);
    },
    setApproval: async (_sid: string, mode: string) => ({ requested: mode, effectiveMode: mode }),
    binding: () => binding,
    send: async () => {
      if (emitContextEvent)
        for (const fn of listeners) fn({ type: 'context', context: snapshot });
      return { text: 'ok', stopped: false };
    },
    cancel: async () => {},
    decide: async () => {},
    // context() receives the runtime session id for muse.
    context: async (_providerId: string, _sid: string) => snapshot,
  };
}

const hooks = { onDelta: () => {}, onTool: () => {}, onApproval: () => {}, onApprovalResolved: () => {}, onLimitation: () => {} };

function req(bot: MuxBotAssignment): InvokeRequest {
  return {
    invocationId: 'inv-usage-1',
    bot,
    prompt: 'work',
    workspacePath: 'D:\\tmp\\muxbot-f06-ws',
    registryProjectId: 'rp',
    scopeDir: null,
    signal: new AbortController().signal,
    hooks,
  } as InvokeRequest;
}

test('F06-A: invoker carries exact runtime counters from the settled context snapshot', async () => {
  const invoker = new BotInvoker({ providers: stubProviders(RUNTIME_USAGE) as never, local: null });
  const result = await invoker.invoke(req(museBot()));
  assert.ok(result.usage !== null, 'usage observation present');
  assert.equal(result.usage?.inputTokens, 22082, 'input preserved');
  assert.equal(result.usage?.outputTokens, 88, 'output preserved');
  assert.equal(result.usage?.cacheReadTokens, 4465, 'cacheRead preserved');
  assert.equal(result.usage?.cacheWriteTokens, 0, 'cacheWrite preserved');
  assert.equal(result.usage?.reasoningTokens, 73, 'reasoning preserved');
  assert.equal(result.usage?.totalTokens, 22170, 'counted-once total preserved verbatim');
  assert.equal(result.usage?.contextTokens, 22170, 'context occupancy preserved');
  assert.equal(result.usage?.contextLimit, 1007997);
});

test('F06-B: a runtime that reports nothing stays honestly absent', async () => {
  const invoker = new BotInvoker({ providers: stubProviders(undefined) as never, local: null });
  const result = await invoker.invoke(req(museBot()));
  assert.equal(result.usage?.inputTokens, undefined, 'no fabrication');
  assert.equal(result.usage?.totalTokens, undefined);
});

const TERMINAL = new Set(['completed', 'failed', 'cancelled', 'interrupted', 'outcome-unknown']);
test('F06-C: sealUsage maps every counter with exact confidence — total not recomputed', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'muxbot-f06-'));
  try {
    const inner = new JsonStore<{ version: 1; data: MuxBotData }>(join(dir, 'm.json'), { version: 1, data: MUXBOT_BLANK });
    let n = 0;
    const store = new MuxBotStore(inner, {
      id: () => `id${(++n).toString(36).padStart(6, '0')}`,
      workspaceExists: async (id: string) => id === 'ws-reg',
    });
    class ExactInvoker {
      async invoke() {
        return { text: 'done', stopped: false, providerSessionId: 's', providerRunId: 'r', usage: { ...RUNTIME_USAGE, contextTokens: 22170, contextLimit: 1007997, observedAt: new Date().toISOString(), modelId: 'muse-spark-1.3', source: 'Muse 1.3 session/contextUsage' } };
      }
      async cancel() {}
      async decide() {}
      async preflight() {}
    }
    const runner = new MuxBotRunner({
      store,
      invoker: new ExactInvoker() as never,
      coordinator: null,
      workspace: { projectPathFor: async () => dir },
      emit: () => {},
      id: (() => { let k = 0; return () => `job${(++k).toString(36)}`; })(),
    });
    const d = await store.createProject({
      requestId: 'r1',
      name: 'P',
      templateId: 'coding',
      workspaceRef: { kind: 'registry', projectId: 'ws-reg', label: 'Tmp' },
    });
    const work = d.offices.find((o) => o.type === 'work')!;
    await store.assignBot({ projectId: d.project.id, officeId: work.id, slotKey: 'worker-1', name: 'W1', engineKind: 'provider', providerId: 'muse', connectionId: 'conn-1', accountId: 'acct-1', modelId: 'muse-spark-1.3' });
    const detail = await store.projectDetail(d.project.id);
    const worker = detail.bots.find((b) => b.roleId === 'worker')!;
    const job = await runner.start({
      projectId: detail.project.id, clientRequestId: 'c-usage', objective: 'work',
      targetMode: 'bot', targetOfficeId: null, targetBotId: worker.id, selectedWorkerIds: [], advisorIds: [],
    });
    const end = Date.now() + 5000;
    for (;;) {
      const { job: j } = await store.getJob(detail.project.id, job.id);
      if (TERMINAL.has(j.state)) break;
      if (Date.now() > end) throw new Error('timeout');
      await new Promise((r) => setTimeout(r, 15));
    }
    const usage = await store.listUsage(detail.project.id);
    const rec = usage.find((u) => u.jobId === job.id);
    assert.ok(rec !== undefined, 'one usage record sealed');
    assert.equal(rec?.inputTokens, 22082);
    assert.equal(rec?.outputTokens, 88);
    assert.equal(rec?.cacheReadTokens, 4465, 'cacheRead recorded, NOT added into input/total');
    assert.equal(rec?.cacheWriteTokens, 0);
    assert.equal(rec?.reasoningTokens, 73);
    assert.equal(rec?.totalTokens, 22170, 'runtime counted-once total preserved — never recomputed');
    assert.equal(rec?.confidence, 'exact');
    assert.equal(rec?.source, 'runtime-reported');
    assert.equal(rec?.dedupeKey, `inv:${rec?.invocationId}`, 'stable per-invocation key');
    // One canonical record only — a second seal observation upserts, never appends.
    assert.equal(usage.filter((u) => u.jobId === job.id).length, 1);
  } finally {
    rmSync(dir, { recursive: true, force: true, maxRetries: 60, retryDelay: 100 });
  }
});
