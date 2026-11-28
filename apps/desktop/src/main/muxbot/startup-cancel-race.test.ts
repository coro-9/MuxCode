// R3-F06 boundary tests — the cancellation STARTUP PUBLICATION race.
// Astra Round-3: a Stop Bot / Stop Office landing after the running
// invocation record is published but BEFORE job.activeInvocationId exists is
// accepted yet cancels nothing — the turn continues and completes.
//
// Laws under test: cancellation ownership must exist before the turn becomes
// externally stoppable; a stop must catch queued, starting, and active
// invocations; late results stay fenced; unrelated work continues.
//
// Seams are deterministic scheduling pauses at the real production
// boundaries — never a behaviorally different stub invoker:
//   GAP A: first moment the running invocation record is visible
//          (pre-fix: created by upsertInvocation before ownership; post-fix:
//          created atomically with ownership inside mutateJob).
//   GAP B: after active registration, before invoker.invoke.
//   GAP C: before the record exists (workspace resolution — the queued phase).

import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { JsonStore } from '@muse-code-desktop/persistence';
import { MuxBotStore, MUXBOT_BLANK, type MuxBotData } from './store.js';
import { MuxBotRunner } from './runner.js';
import { BotInvoker, type InvokeRequest, type MuxBotLocalPort } from './invoker.js';
import type { MuxBotJob, MuxBotInvocation } from '../../muxbot/contracts.js';

function make() {
  const dir = mkdtempSync(join(tmpdir(), 'muxbot-race-'));
  const ws = mkdtempSync(join(tmpdir(), 'muxbot-ws-'));
  const inner = new JsonStore<{ version: 1; data: MuxBotData }>(join(dir, 'm.json'), { version: 1, data: MUXBOT_BLANK });
  let n = 0;
  const store = new MuxBotStore(inner, { id: () => `id${(++n).toString(36).padStart(6, '0')}` });
  return { store, dir, ws };
}

/** Deterministic local port: counts real sends, captures the abort signal,
 * parks the turn until released, and returns a LATE success — the exact
 * shape that must be fenced when a startup cancel wins the race. */
function waitingLocal() {
  let release: (() => void) | null = null;
  let released = false;
  let captured: AbortSignal | null = null;
  let sends = 0;
  const late = (threadId: string) => ({ id: threadId, messages: [{ role: 'assistant' as const, text: 'LATE — turn outlived a startup stop' }] });
  const port: MuxBotLocalPort = {
    ready: async () => ({ ok: true, reason: null }),
    turn: (_projectId, _text, threadId, signal) => {
      sends += 1;
      captured = signal;
      return new Promise((resolve) => {
        if (released) return resolve(late(threadId));
        release = () => { released = true; resolve(late(threadId)); };
      });
    },
    approvals: () => [],
    decide: () => {},
  };
  return {
    port,
    get sends() { return sends; },
    get signal() { return captured; },
    release: () => { released = true; release?.(); },
  };
}

/** Real BotInvoker with a scheduling pause before the send — GAP B. */
class ProbeInvoker extends BotInvoker {
  preInvoke: ((req: InvokeRequest) => Promise<void>) | null = null;
  async invoke(req: InvokeRequest) {
    await this.preInvoke?.(req);
    return super.invoke(req);
  }
}

/** Single worker 'W1' in the project's work office; project carries a
 * workspaceRef so resolveBotWorkspace really calls projectPathFor (GAP C). */
async function seeded(store: MuxBotStore) {
  const d = await store.createProject({
    requestId: 'rq', name: 'RaceCo', templateId: 'coding',
    workspaceRef: { kind: 'registry', projectId: 'rp', label: 'WS' },
  });
  const work = d.offices.find((o) => o.type === 'work')!;
  await store.assignBot({ projectId: d.project.id, officeId: work.id, slotKey: 'worker-1', name: 'W1', engineKind: 'local' });
  const detail = await store.projectDetail(d.project.id);
  const bot = detail.bots.find((b) => b.name === 'W1')!;
  return { projectId: d.project.id, work, bot };
}

function runnerFor(
  store: MuxBotStore,
  invoker: ProbeInvoker,
  wsDir: string,
  workspaceHook: (() => Promise<void>) | null,
) {
  return new MuxBotRunner({
    store,
    invoker: invoker as unknown as BotInvoker,
    coordinator: null,
    workspace: { projectPathFor: async () => { await workspaceHook?.(); return wsDir; } },
    emit: () => {},
    id: (() => { let n = 0; return () => `job${(++n).toString(36)}`; })(),
  });
}

const TERMINAL = new Set(['completed', 'failed', 'cancelled', 'interrupted', 'outcome-unknown']);
async function untilTerminal(store: MuxBotStore, p: string, j: string, ms = 6000): Promise<MuxBotJob> {
  const end = Date.now() + ms;
  for (;;) {
    const { job } = await store.getJob(p, j);
    if (TERMINAL.has(job.state)) {
      await new Promise((r) => setTimeout(r, 60));
      return (await store.getJob(p, j)).job;
    }
    if (Date.now() > end) throw new Error(`timeout; state=${job.state}`);
    await new Promise((r) => setTimeout(r, 15));
  }
}

/** GAP-A seam — armed BEFORE start() so the run cannot outrun the hook.
 * Fires `stop` at the FIRST moment a running invocation record is visible to
 * an observer of the durable store, then releases the parked turn on a timer:
 * pre-fix the missed stop lets the LATE result land and the job completes
 * (the Astra failure); post-fix the stop cancels and the late text is fenced. */
function armFirstInvocationStop(store: MuxBotStore, stop: (inv: MuxBotInvocation) => Promise<void>, release: () => void) {
  const seen = new Set<string>();
  let fired = false;
  const probe = async () => {
    if (fired) return;
    const inv = (await store.rawData()).invocations.find((i) => i.status === 'running' || i.status === 'waiting-approval' || i.status === 'queued');
    if (inv !== undefined && !seen.has(inv.id)) {
      seen.add(inv.id);
      fired = true;
      await stop(inv);
      setTimeout(release, 120);
    }
  };
  const upsert = store.upsertInvocation.bind(store);
  store.upsertInvocation = async (inv) => { const r = await upsert(inv); await probe(); return r; };
  const mutateJob = store.mutateJob.bind(store);
  store.mutateJob = async (p, j, fn) => { const r = await mutateJob(p, j, fn); await probe(); return r; };
}

async function startBotTask(runner: MuxBotRunner, projectId: string, botId: string, req: string) {
  return runner.start({
    projectId, clientRequestId: req, objective: 'race probe',
    targetMode: 'bot', targetOfficeId: null, targetBotId: botId, selectedWorkerIds: [], advisorIds: [],
  });
}

function cleanup(dir: string, ws: string) {
  rmSync(dir, { recursive: true, force: true, maxRetries: 60, retryDelay: 100 });
  rmSync(ws, { recursive: true, force: true, maxRetries: 60, retryDelay: 100 });
}

test('R3-F06-A1: Stop Bot in the record↔ownership gap must cancel — late result fenced', async () => {
  const { store, dir, ws } = make();
  const local = waitingLocal();
  const invoker = new ProbeInvoker({ providers: null as never, local: local.port });
  const runner = runnerFor(store, invoker, ws, null);
  const { projectId, bot } = await seeded(store);
  armFirstInvocationStop(store, (inv) => runner.stopBot(projectId, inv.botId), local.release);
  const job = await startBotTask(runner, projectId, bot.id, 'r3f06a1');
  const done = await untilTerminal(store, projectId, job.id);
  const inv = (await store.rawData()).invocations.find((i) => i.jobId === job.id)!;
  assert.equal(inv.status, 'cancelled', `stop during startup must cancel the invocation (got ${inv.status})`);
  const step = done.route.find((s) => s.stage === 'execute')!;
  assert.notEqual(step.status, 'completed', 'stopped seat must not report a completed execution');
  const events = await store.listActivity(projectId, job.id);
  assert.ok(events.some((e) => e.payload.action === 'bot-stopped'), 'bot-stopped must be on record');
  cleanup(dir, ws);
});

test('R3-F06-A2: Stop Office in the record↔ownership gap must cancel', async () => {
  const { store, dir, ws } = make();
  const local = waitingLocal();
  const invoker = new ProbeInvoker({ providers: null as never, local: local.port });
  const runner = runnerFor(store, invoker, ws, null);
  const { projectId, work, bot } = await seeded(store);
  armFirstInvocationStop(store, () => runner.stopOffice(projectId, work.id), local.release);
  const job = await startBotTask(runner, projectId, bot.id, 'r3f06a2');
  const done = await untilTerminal(store, projectId, job.id);
  const inv = (await store.rawData()).invocations.find((i) => i.jobId === job.id)!;
  assert.equal(inv.status, 'cancelled', `office stop during startup must cancel (got ${inv.status})`);
  const events = await store.listActivity(projectId, job.id);
  assert.ok(events.some((e) => e.payload.action === 'office-stopped'), 'office-stopped must be on record');
  cleanup(dir, ws);
});

test('R3-F06-B: Stop Bot after registration, before send — cancel tombstones the pending invoke', async () => {
  const { store, dir, ws } = make();
  const local = waitingLocal();
  const invoker = new ProbeInvoker({ providers: null as never, local: local.port });
  const runner = runnerFor(store, invoker, ws, null);
  const { projectId, bot } = await seeded(store);
  invoker.preInvoke = async () => {
    await runner.stopBot(projectId, bot.id);
    setTimeout(local.release, 120);
  };
  const job = await startBotTask(runner, projectId, bot.id, 'r3f06b');
  const done = await untilTerminal(store, projectId, job.id);
  const inv = (await store.rawData()).invocations.find((i) => i.jobId === job.id)!;
  assert.equal(inv.status, 'cancelled', `pre-send stop must cancel (got ${inv.status})`);
  if (local.signal !== null) assert.equal(local.signal.aborted, true, 'a reached turn must see an aborted signal');
  cleanup(dir, ws);
});

test('R3-F06-C: Stop during workspace resolution (before the record exists) — send suppressed entirely', async () => {
  const { store, dir, ws } = make();
  const local = waitingLocal();
  const invoker = new ProbeInvoker({ providers: null as never, local: local.port });
  let runner!: MuxBotRunner;
  const { projectId, bot } = await seeded(store);
  // The hook fires inside resolveBotWorkspace — before any invocation record
  // exists. `runner` is assigned by the time projectPathFor runs.
  runner = runnerFor(store, invoker, ws, async () => {
    await runner.stopBot(projectId, bot.id);
  });
  const job = await startBotTask(runner, projectId, bot.id, 'r3f06c');
  setTimeout(local.release, 2500); // pre-fix the missed stop parks the turn — release it so the failure is an assertion, not a hang
  await untilTerminal(store, projectId, job.id);
  const inv = (await store.rawData()).invocations.find((i) => i.jobId === job.id)!;
  assert.equal(inv.status, 'cancelled', `a stop that predates the record must still win (got ${inv.status})`);
  assert.equal(local.sends, 0, 'a queued-phase stop must suppress the send entirely');
  const events = await store.listActivity(projectId, job.id);
  assert.ok(events.some((e) => e.payload.action === 'bot-stopped'), 'bot-stopped must be on record');
  cleanup(dir, ws);
});

test('R3-F06-D: whole-job cancel at the same seam still works — active identity is published with the record', async () => {
  const { store, dir, ws } = make();
  const local = waitingLocal();
  const invoker = new ProbeInvoker({ providers: null as never, local: local.port });
  const runner = runnerFor(store, invoker, ws, null);
  const { projectId, bot } = await seeded(store);
  armFirstInvocationStop(store, (inv) => runner.cancel(projectId, inv.jobId).then(() => undefined), local.release);
  const job = await startBotTask(runner, projectId, bot.id, 'r3f06d');
  const done = await untilTerminal(store, projectId, job.id);
  assert.equal(done.state, 'cancelled');
  const inv = (await store.rawData()).invocations.find((i) => i.jobId === job.id)!;
  assert.equal(inv.status, 'cancelled');
  cleanup(dir, ws);
});
