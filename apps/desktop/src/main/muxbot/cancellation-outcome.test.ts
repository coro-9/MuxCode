// R4-F01 boundary tests — CANCELLATION OUTCOME TRUTH.
// Astra Round-4: cancellation delivery works (invocation lands 'cancelled',
// turn abort delivers, late results fence) but terminal AGGREGATION lies —
// every Bot/Office startup stop on a single-target task still ended the job
// 'completed' (12/12 deterministic cases), and a live seat-stop abort that
// surfaces as a raw AbortError classified 'transport'.
//
// Laws under test (production runner/store/invoker boundary):
//   invocation cancelled/stopped ⇒ required step ≠ completed ⇒
//   packet ≠ completed ⇒ task/job ≠ completed.
//   A stop that removes the last executable deliverable ends the job
//   'cancelled' — matching the user's Stop action.
//   A seat/office stop is INTENTIONAL cancellation, never transport failure.
//   Unrelated seats continue; whole-job cancel stays 'cancelled'.

import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { JsonStore } from '@muse-code-desktop/persistence';
import { MuxBotStore, MUXBOT_BLANK, type MuxBotData } from './store.js';
import { MuxBotRunner } from './runner.js';
import { BotInvoker, type InvokeRequest, type MuxBotLocalPort } from './invoker.js';
import type { MuxBotJob } from '../../muxbot/contracts.js';

function make() {
  const dir = mkdtempSync(join(tmpdir(), 'muxbot-outcome-'));
  const ws = mkdtempSync(join(tmpdir(), 'muxbot-ws-'));
  const inner = new JsonStore<{ version: 1; data: MuxBotData }>(join(dir, 'm.json'), { version: 1, data: MUXBOT_BLANK });
  let n = 0;
  const store = new MuxBotStore(inner, { id: () => `id${(++n).toString(36).padStart(6, '0')}` });
  return { store, dir, ws };
}

/** Deterministic local port: counts sends, captures the abort signal, parks
 * turns until released, returns a LATE success that must stay fenced. */
function waitingLocal() {
  let release: (() => void) | null = null;
  let released = false;
  let captured: AbortSignal | null = null;
  let sends = 0;
  const late = (threadId: string) => ({ id: threadId, messages: [{ role: 'assistant' as const, text: 'LATE — turn outlived the stop' }] });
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

/** Real BotInvoker + a scheduling pause inside invoke() — GAP B/C seam. */
class ProbeInvoker extends BotInvoker {
  preInvoke: ((req: InvokeRequest) => Promise<void>) | null = null;
  async invoke(req: InvokeRequest) {
    await this.preInvoke?.(req);
    return super.invoke(req);
  }
}

/** One work office + worker 'W1' (single-target seat). */
async function seeded(store: MuxBotStore) {
  const d = await store.createProject({
    requestId: 'rq', name: 'OutcomeCo', templateId: 'coding',
    workspaceRef: { kind: 'registry', projectId: 'rp', label: 'WS' },
  });
  const work = d.offices.find((o) => o.type === 'work')!;
  await store.assignBot({ projectId: d.project.id, officeId: work.id, slotKey: 'worker-1', name: 'W1', engineKind: 'local' });
  const detail = await store.projectDetail(d.project.id);
  const bot = detail.bots.find((b) => b.name === 'W1')!;
  return { projectId: d.project.id, work, bot, detail };
}

/** Two workers in one office — the "unrelated seat continues" fixture. */
async function seededTwoWorkers(store: MuxBotStore) {
  const d = await store.createProject({
    requestId: 'rq2', name: 'PairCo', templateId: 'coding',
    workspaceRef: { kind: 'registry', projectId: 'rp', label: 'WS' },
  });
  const work = d.offices.find((o) => o.type === 'work')!;
  await store.assignBot({ projectId: d.project.id, officeId: work.id, slotKey: 'worker-1', name: 'W1', engineKind: 'local' });
  await store.assignBot({ projectId: d.project.id, officeId: work.id, slotKey: 'worker-2', name: 'W2', engineKind: 'local' });
  const detail = await store.projectDetail(d.project.id);
  return { projectId: d.project.id, work, w1: detail.bots.find((b) => b.name === 'W1')!, w2: detail.bots.find((b) => b.name === 'W2')! };
}

function runnerFor(store: MuxBotStore, invoker: ProbeInvoker | BotInvoker, wsDir: string, workspaceHook: (() => Promise<void>) | null = null) {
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
async function untilTerminal(store: MuxBotStore, p: string, j: string, ms = 8000): Promise<MuxBotJob> {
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

async function cleanup(dir: string, ws: string) {
  // Serialized store writes (e.g. a late fenced upsert) can still be queued when
  // the job reads terminal — drain before rmSync or the .tmp write ENOENTs.
  await new Promise((r) => setTimeout(r, 250));
  rmSync(dir, { recursive: true, force: true, maxRetries: 60, retryDelay: 100 });
  rmSync(ws, { recursive: true, force: true, maxRetries: 60, retryDelay: 100 });
}

/** GAP-1 seam — stop fires the first moment a running invocation record is
 * visible in the durable store. */
function armFirstInvocationStop(store: MuxBotStore, stop: () => Promise<void>, release: () => void) {
  let fired = false;
  const probe = async () => {
    if (fired) return;
    const data = await store.rawData();
    if (data.invocations.some((i) => i.status === 'running' || i.status === 'waiting-approval' || i.status === 'queued')) {
      fired = true;
      await stop();
      setTimeout(release, 120);
    }
  };
  const upsert = store.upsertInvocation.bind(store);
  store.upsertInvocation = async (inv) => { const r = await upsert(inv); await probe(); return r; };
  const mutateJob = store.mutateJob.bind(store);
  store.mutateJob = async (p, j, fn) => { const r = await mutateJob(p, j, fn); await probe(); return r; };
}

async function botTask(runner: MuxBotRunner, projectId: string, botId: string, req: string) {
  return runner.start({
    projectId, clientRequestId: req, objective: 'single-target work',
    targetMode: 'bot', targetOfficeId: null, targetBotId: botId, selectedWorkerIds: [], advisorIds: [],
  });
}

async function officeTask(runner: MuxBotRunner, projectId: string, officeId: string, req: string) {
  return runner.start({
    projectId, clientRequestId: req, objective: 'office work',
    targetMode: 'office', targetOfficeId: officeId, targetBotId: null, selectedWorkerIds: [], advisorIds: [],
  });
}

function assertTruthfulStop(job: MuxBotJob, inv: { status: string }, label: string) {
  assert.notEqual(job.state, 'completed', `${label}: cancelled required work must NOT report completed (got ${job.state})`);
  assert.notEqual(job.state, 'interrupted', `${label}: an accepted stop is not 'interrupted' (got ${job.state})`);
  const exec = job.route.find((s) => s.stage === 'execute')!;
  assert.notEqual(exec.status, 'completed', `${label}: cancelled execute step must not read completed`);
  assert.equal(inv.status, 'cancelled', `${label}: invocation must be cancelled (got ${inv.status})`);
}

// ── Astra's exact matrix: single-target bot task, gaps 1-3 × bot/office ────

test('R4-F01 gap1 bot-stop: accepted stop before/at record publication ends job cancelled', async () => {
  const { store, dir, ws } = make();
  const local = waitingLocal();
  const runner = runnerFor(store, new ProbeInvoker({ providers: null as never, local: local.port }), ws);
  const { projectId, bot } = await seeded(store);
  armFirstInvocationStop(store, () => runner.stopBot(projectId, bot.id), local.release);
  const job = await botTask(runner, projectId, bot.id, 'r4f01-g1b');
  const done = await untilTerminal(store, projectId, job.id);
  const inv = (await store.rawData()).invocations.find((i) => i.jobId === job.id)!;
  assert.equal(done.state, 'cancelled', `stop at publication must cancel the task (got ${done.state})`);
  assertTruthfulStop(done, inv, 'gap1 bot-stop');
  assert.equal(local.sends, 0, 'gap-1 stop must suppress the send entirely');
  await cleanup(dir, ws);
});

test('R4-F01 gap1 office-stop: accepted stop at record publication ends job cancelled', async () => {
  const { store, dir, ws } = make();
  const local = waitingLocal();
  const runner = runnerFor(store, new ProbeInvoker({ providers: null as never, local: local.port }), ws);
  const { projectId, work, bot } = await seeded(store);
  armFirstInvocationStop(store, () => runner.stopOffice(projectId, work.id), local.release);
  const job = await botTask(runner, projectId, bot.id, 'r4f01-g1o');
  const done = await untilTerminal(store, projectId, job.id);
  const inv = (await store.rawData()).invocations.find((i) => i.jobId === job.id)!;
  assert.equal(done.state, 'cancelled', `office stop at publication must cancel the task (got ${done.state})`);
  assertTruthfulStop(done, inv, 'gap1 office-stop');
  assert.equal(local.sends, 0);
  await cleanup(dir, ws);
});

test('R4-F01 seat-vacated path: stop post-dispatch/pre-invocation (enabled flip) ends job cancelled', async () => {
  // Live M1 path: botControl 'stop' = stopBot + enabled:false, landing after
  // dispatch claims the job but BEFORE the invocation record exists — the
  // step takes the seat-vacated skip, never the cancelled-invocation branch.
  const { store, dir, ws } = make();
  const local = waitingLocal();
  const runner = runnerFor(store, new ProbeInvoker({ providers: null as never, local: local.port }), ws);
  const { projectId, bot } = await seeded(store);
  let fired = false;
  const mutateJob = store.mutateJob.bind(store);
  store.mutateJob = async (p, j, fn) => {
    const r = await mutateJob(p, j, fn);
    const { job } = await store.getJob(projectId, typeof j === 'string' ? j : j);
    if (!fired && job.state === 'running') {
      fired = true;
      await runner.stopBot(projectId, bot.id);
      await store.updateBot({ projectId, botId: bot.id, enabled: false });
      setTimeout(local.release, 120);
    }
    return r;
  };
  const job = await botTask(runner, projectId, bot.id, 'r4f01-vacated');
  const done = await untilTerminal(store, projectId, job.id);
  assert.equal(done.state, 'cancelled', `seat stopped pre-invocation must cancel the task (got ${done.state})`);
  assert.notEqual(done.route.find((s) => s.stage === 'execute')!.status, 'completed');
  assert.equal((await store.rawData()).invocations.filter((i) => i.jobId === job.id).length, 0, 'no invocation record — the seat-vacated skip, not the cancel branch');
  assert.equal(local.sends, 0);
  await cleanup(dir, ws);
});

test('R4-F01 gap2 bot-stop: stop inside invoke (post-registration, pre-send) ends job cancelled', async () => {
  const { store, dir, ws } = make();
  const local = waitingLocal();
  const invoker = new ProbeInvoker({ providers: null as never, local: local.port });
  const runner = runnerFor(store, invoker, ws);
  const { projectId, bot } = await seeded(store);
  invoker.preInvoke = async () => { await runner.stopBot(projectId, bot.id); setTimeout(local.release, 120); };
  const job = await botTask(runner, projectId, bot.id, 'r4f01-g2b');
  const done = await untilTerminal(store, projectId, job.id);
  const inv = (await store.rawData()).invocations.find((i) => i.jobId === job.id)!;
  assert.equal(done.state, 'cancelled');
  assertTruthfulStop(done, inv, 'gap2 bot-stop');
  await cleanup(dir, ws);
});

test('R4-F01 gap2 office-stop: stop inside invoke ends job cancelled', async () => {
  const { store, dir, ws } = make();
  const local = waitingLocal();
  const invoker = new ProbeInvoker({ providers: null as never, local: local.port });
  const runner = runnerFor(store, invoker, ws);
  const { projectId, work, bot } = await seeded(store);
  invoker.preInvoke = async () => { await runner.stopOffice(projectId, work.id); setTimeout(local.release, 120); };
  const job = await botTask(runner, projectId, bot.id, 'r4f01-g2o');
  const done = await untilTerminal(store, projectId, job.id);
  const inv = (await store.rawData()).invocations.find((i) => i.jobId === job.id)!;
  assert.equal(done.state, 'cancelled');
  assertTruthfulStop(done, inv, 'gap2 office-stop');
  await cleanup(dir, ws);
});

test('R4-F01 gap3 bot-stop: mid-turn stop — late result stays fenced, job cancelled', async () => {
  const { store, dir, ws } = make();
  const local = waitingLocal();
  const { projectId, bot } = await seeded(store);
  let runner!: MuxBotRunner;
  const wrapped: MuxBotLocalPort = {
    ...local.port,
    turn: (p, t, id, s, pol, dir) => { void runner.stopBot(projectId, bot.id); return local.port.turn(p, t, id, s, pol, dir); },
  };
  runner = runnerFor(store, new ProbeInvoker({ providers: null as never, local: wrapped }), ws);
  const job = await botTask(runner, projectId, bot.id, 'r4f01-g3b');
  setTimeout(local.release, 400); // the parked turn releases LATE — the fix must fence it
  const done = await untilTerminal(store, projectId, job.id);
  const inv = (await store.rawData()).invocations.find((i) => i.jobId === job.id)!;
  assert.equal(done.state, 'cancelled', `mid-turn bot stop must cancel the task (got ${done.state})`);
  assertTruthfulStop(done, inv, 'gap3 bot-stop');
  await cleanup(dir, ws);
});

test('R4-F01 gap3 office-stop: mid-turn stop — late result fenced, job cancelled', async () => {
  const { store, dir, ws } = make();
  const local = waitingLocal();
  const { projectId, work, bot } = await seeded(store);
  let runner!: MuxBotRunner;
  const wrapped: MuxBotLocalPort = {
    ...local.port,
    turn: (p, t, id, s, pol, dir) => { void runner.stopOffice(projectId, work.id); return local.port.turn(p, t, id, s, pol, dir); },
  };
  runner = runnerFor(store, new ProbeInvoker({ providers: null as never, local: wrapped }), ws);
  const job = await botTask(runner, projectId, bot.id, 'r4f01-g3o');
  setTimeout(local.release, 400);
  const done = await untilTerminal(store, projectId, job.id);
  const inv = (await store.rawData()).invocations.find((i) => i.jobId === job.id)!;
  assert.equal(done.state, 'cancelled');
  assertTruthfulStop(done, inv, 'gap3 office-stop');
  await cleanup(dir, ws);
});

// ── Classification: intentional abort ≠ transport failure ──────────────────

test('R4-F01 abort-classification: a seat-stopped raw AbortError is cancelled, never transport', async () => {
  const { store, dir, ws } = make();
  // Local port whose turn rejects with a raw AbortError once its own signal
  // aborts — the live path that misclassified as 'transport'.
  const port: MuxBotLocalPort = {
    ready: async () => ({ ok: true, reason: null }),
    turn: (_p, _t, id, signal) =>
      new Promise((_res, rej) => {
        const aborted = () => rej(Object.assign(new Error('The operation was aborted.'), { name: 'AbortError' }));
        if (signal.aborted) return aborted();
        signal.addEventListener('abort', aborted, { once: true });
        setTimeout(aborted, 500); // safety release — parked turn must not hang the suite
      }),
    approvals: () => [],
    decide: () => {},
  };
  const invoker = new ProbeInvoker({ providers: null as never, local: port });
  const runner = runnerFor(store, invoker, ws);
  const { projectId, bot } = await seeded(store);
  invoker.preInvoke = async () => { void runner.stopBot(projectId, bot.id); };
  const job = await botTask(runner, projectId, bot.id, 'r4f01-abort');
  const done = await untilTerminal(store, projectId, job.id);
  const inv = (await store.rawData()).invocations.find((i) => i.jobId === job.id)!;
  assert.equal(inv.status, 'cancelled', `seat-stopped abort must be cancelled (got ${inv.status})`);
  assert.notEqual(inv.failureCode, 'transport', 'intentional abort must not classify as transport failure');
  assert.equal(done.state, 'cancelled');
  assert.notEqual(done.error?.code, 'transport', 'job error must not read transport');
  await cleanup(dir, ws);
});

test('R4-F01 classification regression: a REAL transport failure still reads transport', async () => {
  const { store, dir, ws } = make();
  const port: MuxBotLocalPort = {
    ready: async () => ({ ok: true, reason: null }),
    turn: async () => { throw new Error('connection refused'); },
    approvals: () => [],
    decide: () => {},
  };
  const runner = runnerFor(store, new ProbeInvoker({ providers: null as never, local: port }), ws);
  const { projectId, bot } = await seeded(store);
  const job = await botTask(runner, projectId, bot.id, 'r4f01-tx');
  const done = await untilTerminal(store, projectId, job.id);
  const inv = (await store.rawData()).invocations.find((i) => i.jobId === job.id)!;
  assert.equal(done.state, 'failed', 'genuine failure still fails');
  assert.equal(inv.status, 'failed');
  assert.equal(inv.failureCode, 'transport', 'a real transport failure keeps the transport code');
  await cleanup(dir, ws);
});

// ── Boundaries that must keep working ──────────────────────────────────────

test('R4-F01 regression: whole-job cancel on the single-target task ends cancelled', async () => {
  const { store, dir, ws } = make();
  const local = waitingLocal();
  const runner = runnerFor(store, new ProbeInvoker({ providers: null as never, local: local.port }), ws);
  const { projectId, bot } = await seeded(store);
  const job = await botTask(runner, projectId, bot.id, 'r4f01-job');
  await runner.cancel(projectId, job.id);
  setTimeout(local.release, 150);
  const done = await untilTerminal(store, projectId, job.id);
  assert.equal(done.state, 'cancelled');
  await cleanup(dir, ws);
});

test('R4-F01 regression: unrelated seat continues — stopping W1 while W2 pending completes truthfully', async () => {
  const { store, dir, ws } = make();
  // Every turn resolves immediately when it finishes or when aborted — W1's
  // stop lands mid-turn via preInvoke, W2's turn completes normally.
  const port: MuxBotLocalPort = {
    ready: async () => ({ ok: true, reason: null }),
    turn: (_p, _t, id, signal) =>
      new Promise((resolve) => {
        const fin = () => resolve({ id, messages: [{ role: 'assistant' as const, text: 'done' }] });
        if (signal.aborted) return fin();
        signal.addEventListener('abort', fin, { once: true });
        setTimeout(fin, 60);
      }),
    approvals: () => [],
    decide: () => {},
  };
  const invoker = new ProbeInvoker({ providers: null as never, local: port });
  const runner = runnerFor(store, invoker, ws);
  const { projectId, work, w1, w2 } = await seededTwoWorkers(store);
  // Stop W1 the moment ITS invocation reaches the invoker (W1 is slot worker-1 → runs first).
  let stopped = false;
  invoker.preInvoke = async (req) => { if (!stopped && req.bot.id === w1.id) { stopped = true; void runner.stopBot(projectId, w1.id); } };
  const job = await officeTask(runner, projectId, work.id, 'r4f01-multi');
  const done = await untilTerminal(store, projectId, job.id);
  const invs = (await store.rawData()).invocations.filter((i) => i.jobId === job.id);
  const w1inv = invs.find((i) => i.botId === w1.id)!;
  const w2inv = invs.find((i) => i.botId === w2.id)!;
  assert.equal(w1inv.status, 'cancelled', 'W1 invocation cancelled by its seat stop');
  assert.equal(w2inv.status, 'completed', 'W2 — unrelated seat — still completed');
  assert.equal(done.state, 'completed', 'the run continues around the stopped seat and reports actuals');
  await cleanup(dir, ws);
});
