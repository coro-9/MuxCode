// PIR-H01/H02/H03 — runner settlement under a PERSISTENT save wall.
// Fault injection is payload-precise: the gate inspects the exact temp
// payload a commit is about to publish and fails its atomic rename (EPERM,
// every retry) from that boundary on. Memory commits before the disk write,
// so these tests prove the runner's own settlement, never the retry layer.

import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, promises as fsp } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { JsonStore, isPersistenceError, type PersistenceFs } from '@muse-code-desktop/persistence';
import { MuxBotStore, MUXBOT_BLANK, type MuxBotData } from './store.js';
import { MuxBotRunner } from './runner.js';
import type { BotInvoker, InvokeRequest } from './invoker.js';
import type { MuxBotJob, MuxBotRouteStep, MuxBotTaskRequest } from '../../muxbot/contracts.js';

const eperm = () => Object.assign(new Error("EPERM: operation not permitted, rename 'x.tmp' -> 'm.json'"), { code: 'EPERM' });

const unhandled: unknown[] = [];
process.on('unhandledRejection', (e) => { unhandled.push(e); });

/** Payload-precise wall: once `when(payload)` matches (or `broken` is set),
 * every rename EPERMs until `heal()`. */
function gate() {
  const payloads = new Map<string, string>();
  const ctl = {
    broken: false,
    when: null as null | ((payload: string) => boolean),
    failures: 0,
    // PSIR-M01 race probes: matching renames PARK on `hold` until released —
    // deterministic in-settle ordering, no sleeps.
    hold: null as null | Promise<void>,
    holdWhen: null as null | ((payload: string) => boolean),
    held: 0,
    heal() { this.broken = false; this.when = null; this.hold = null; this.holdWhen = null; },
  };
  const realWrite = fsp.writeFile.bind(fsp);
  const realRename = fsp.rename.bind(fsp);
  const fs: Partial<PersistenceFs> = {
    writeFile: (async (p: unknown, data: unknown, opt: unknown) => {
      if (typeof p === 'string' && p.endsWith('.tmp')) payloads.set(p, String(data));
      return realWrite(p as string, data as string, opt as 'utf8');
    }) as PersistenceFs['writeFile'],
    rename: (async (a: string, b: string) => {
      const payload = payloads.get(a) ?? '';
      if (ctl.hold !== null && ctl.holdWhen !== null && ctl.holdWhen(payload)) { ctl.held++; await ctl.hold; }
      if (!ctl.broken && ctl.when !== null && ctl.when(payload)) ctl.broken = true;
      if (ctl.broken) { ctl.failures++; throw eperm(); }
      payloads.delete(a);
      return realRename(a, b);
    }) as PersistenceFs['rename'],
  };
  return { ctl, fs };
}

function make(deferScheduleMs?: number[]) {
  const dir = mkdtempSync(join(tmpdir(), 'muxbot-settle-'));
  const { ctl, fs } = gate();
  const file = join(dir, 'm.json');
  const inner = new JsonStore<{ version: 1; data: MuxBotData }>(file, { version: 1, data: MUXBOT_BLANK }, [], { fs });
  let n = 0;
  const store = new MuxBotStore(inner, { id: () => `id${(++n).toString(36).padStart(6, '0')}`, ...(deferScheduleMs ? { deferScheduleMs } : {}) });
  const disk = async () => (await new JsonStore<{ version: 1; data: MuxBotData }>(file, { version: 1, data: MUXBOT_BLANK }).load()).data.data;
  return { store, dir, ctl, disk };
}

type Behavior = (req: InvokeRequest, inv: HookInvoker) => Promise<string | void>;

class HookInvoker {
  calls: InvokeRequest[] = [];
  cancels: string[] = [];
  behavior = new Map<string, Behavior>();
  private cancelWaiters = new Map<string, () => void>();
  async invoke(req: InvokeRequest) {
    this.calls.push(req);
    const b = this.behavior.get(req.bot.name);
    const text = b ? await b(req, this) : undefined;
    return {
      text: typeof text === 'string' ? text : `done:${req.bot.name}`,
      stopped: req.signal.aborted || this.cancels.includes(req.invocationId),
      providerId: null,
      providerSessionId: 'sess',
      providerRunId: 'run',
    };
  }
  /** Resolves when the runner cancels this invocation or aborts the job. */
  untilCancelled(req: InvokeRequest): Promise<void> {
    return new Promise((resolve) => {
      if (req.signal.aborted || this.cancels.includes(req.invocationId)) return resolve();
      this.cancelWaiters.set(req.invocationId, resolve);
      req.signal.addEventListener('abort', () => resolve(), { once: true });
    });
  }
  async cancel(invocationId: string) {
    this.cancels.push(invocationId);
    this.cancelWaiters.get(invocationId)?.();
  }
  async decide() {}
  async preflight() {}
}

function runnerFor(store: MuxBotStore, invoker: HookInvoker, emit: (e: { type: string; jobId?: string | null; event?: { payload?: Record<string, unknown> } }) => void = () => {}) {
  return new MuxBotRunner({
    store,
    invoker: invoker as unknown as BotInvoker,
    coordinator: null,
    workspace: { projectPathFor: async () => { throw new Error('no workspace'); } },
    emit: emit as never,
    id: (() => { let n = 0; return () => `job${(++n).toString(36)}`; })(),
  });
}

async function seeded(store: MuxBotStore) {
  const d = await store.createProject({ requestId: 'r1', name: 'P', templateId: 'coding' });
  const projectId = d.project.id;
  const work = d.offices.find((o) => o.type === 'work')!;
  await store.assignBot({ projectId, officeId: work.id, slotKey: 'worker-1', name: 'W1', engineKind: 'local' });
  await store.assignBot({ projectId, officeId: work.id, slotKey: 'worker-2', name: 'Blocker', engineKind: 'local' });
  const det = await store.projectDetail(projectId);
  return { projectId, work, w1: det.bots.find((b) => b.name === 'W1')!, blocker: det.bots.find((b) => b.name === 'Blocker')! };
}

const req = (projectId: string, botId: string, clientRequestId: string, extra: Partial<MuxBotTaskRequest> = {}): MuxBotTaskRequest => ({
  projectId, clientRequestId, objective: 'x', instructionArtifactId: null,
  targetMode: 'bot', targetOfficeId: null, targetBotId: botId, selectedWorkerIds: [], advisorIds: [], ...extra,
});

const TERMINAL = new Set(['completed', 'failed', 'cancelled', 'interrupted', 'outcome-unknown']);
const OPEN_INV = new Set(['queued', 'running', 'waiting-approval']);
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

async function until<T>(probe: () => Promise<T | undefined> | T | undefined, ms: number, what: string): Promise<T> {
  const end = Date.now() + ms;
  for (;;) {
    const v = await probe();
    if (v !== undefined) return v;
    if (Date.now() > end) throw new Error(`timeout: ${what}`);
    await sleep(15);
  }
}
async function memJob(store: MuxBotStore, projectId: string, jobId: string) {
  return (await store.getJob(projectId, jobId));
}
const untilState = (store: MuxBotStore, projectId: string, jobId: string, ok: (j: MuxBotJob) => boolean, ms: number, what: string) =>
  until(async () => { const { job } = await memJob(store, projectId, jobId); return ok(job) ? job : undefined; }, ms, what);
const untilTerminal = (store: MuxBotStore, projectId: string, jobId: string, ms = 20000) =>
  untilState(store, projectId, jobId, (j) => TERMINAL.has(j.state), ms, 'job terminal');

/** Terminal-truth assertion shared by every H02/H03 case. */
async function assertSettled(store: MuxBotStore, projectId: string, jobId: string) {
  const { job, invocations } = await memJob(store, projectId, jobId);
  assert.ok(TERMINAL.has(job.state), `job terminal (got ${job.state})`);
  assert.notEqual(job.state, 'cancelling');
  assert.equal(job.activeInvocationId, null, 'no active invocation');
  assert.equal(job.pendingUser, null, 'no pending user choice');
  for (const i of invocations) {
    assert.ok(!OPEN_INV.has(i.status), `invocation ${i.id} terminal (got ${i.status})`);
    assert.equal(i.pendingApproval, null, `invocation ${i.id} approval cleared`);
  }
  return { job, invocations };
}

/** Occupy the runner with a Blocker job so a target job can be shaped while queued. */
async function behindBlocker(store: MuxBotStore, runner: MuxBotRunner, inv: HookInvoker, projectId: string, blockerId: string) {
  let release!: () => void;
  const gateP = new Promise<void>((r) => { release = r; });
  inv.behavior.set('Blocker', async () => { await gateP; });
  const bj = await runner.start(req(projectId, blockerId, 'blocker'));
  await until(() => (inv.calls.some((c) => c.bot.name === 'Blocker') ? true : undefined), 5000, 'blocker live');
  return { blockerJob: bj, release };
}

const approval = (id: string) => ({ approvalId: id, title: 'Run command', detail: 'powershell -c ls', choices: [{ id: 'allow', label: 'Allow once' }, { id: 'reject', label: 'Reject' }], at: new Date().toISOString() });

function cleanup(dir: string) { rmSync(dir, { recursive: true, force: true, maxRetries: 60, retryDelay: 100 }); }

// ── PIR-H01 — startup / enqueue truth ───────────────────────────────────

test('H01-1 create-job save failure: start rejects persistence, row failed, never queued, zero invocations', async () => {
  unhandled.length = 0;
  const { store, dir, ctl } = make();
  const inv = new HookInvoker();
  const runner = runnerFor(store, inv);
  const { projectId, w1 } = await seeded(store);
  ctl.when = (p) => p.includes('"c-h01-1"');
  await assert.rejects(runner.start(req(projectId, w1.id, 'c-h01-1')), (e: unknown) => isPersistenceError(e));
  const row = (await store.rawData()).jobs.find((j) => j.clientRequestId === 'c-h01-1')!;
  assert.equal(row.state, 'failed');
  assert.equal(row.error?.code, 'persistence');
  assert.equal(inv.calls.length, 0);
  await until(() => (runner.isBusy() === false ? true : undefined), 15000, 'runner idle');
  cleanup(dir);
});

test('H01-2 route-compiled save failure AFTER creation commit: job failed/persistence, not queued, no invocation', async () => {
  unhandled.length = 0;
  const { store, dir, ctl } = make();
  const inv = new HookInvoker();
  const runner = runnerFor(store, inv);
  const { projectId, w1 } = await seeded(store);
  ctl.when = (p) => p.includes('"route-compiled"'); // exact boundary: creation commit lands, this one walls
  await assert.rejects(runner.start(req(projectId, w1.id, 'c-h01-2')), (e: unknown) => isPersistenceError(e));
  await sleep(300);
  const row = (await store.rawData()).jobs.find((j) => j.clientRequestId === 'c-h01-2')!;
  assert.notEqual(row.state, 'queued', 'no undispatchable queued row');
  assert.equal(row.state, 'failed');
  assert.equal(row.error?.code, 'persistence');
  assert.equal(inv.calls.length, 0, 'nothing invoked');
  await until(() => (runner.isBusy() === false ? true : undefined), 15000, 'runner idle');
  cleanup(dir);
});

test('H01-3 resume requeue save failure: job never left queued without a dispatcher', async () => {
  unhandled.length = 0;
  const { store, dir, ctl } = make();
  const inv = new HookInvoker();
  const runner = runnerFor(store, inv);
  const { projectId, w1, blocker } = await seeded(store);
  const { blockerJob, release } = await behindBlocker(store, runner, inv, projectId, blocker.id);
  const target = await runner.start(req(projectId, w1.id, 'c-h01-3'));
  await runner.pause(projectId, target.id);
  assert.equal((await memJob(store, projectId, target.id)).job.state, 'paused');
  ctl.broken = true;
  await assert.rejects(runner.resume(projectId, target.id), (e: unknown) => isPersistenceError(e));
  const after = (await memJob(store, projectId, target.id)).job;
  assert.notEqual(after.state, 'queued', `requeue failure must settle truthfully (got ${after.state})`);
  assert.equal(after.error?.code, 'persistence');
  ctl.heal();
  release();
  await untilTerminal(store, projectId, blockerJob.id);
  await sleep(200);
  assert.ok(!inv.calls.some((c) => c.bot.name === 'W1'), 'settled job never dispatched');
  cleanup(dir);
});

test('H01-4 retry of the same clientRequestId after failed start returns the settled row, never a phantom queued job', async () => {
  unhandled.length = 0;
  const { store, dir, ctl, disk } = make();
  const inv = new HookInvoker();
  const runner = runnerFor(store, inv);
  const { projectId, w1 } = await seeded(store);
  ctl.when = (p) => p.includes('"route-compiled"');
  await assert.rejects(runner.start(req(projectId, w1.id, 'c-h01-4')));
  const again = await runner.start(req(projectId, w1.id, 'c-h01-4'));
  assert.equal(again.state, 'failed', `dedupe returns the settled row (got ${again.state})`);
  assert.equal(again.error?.code, 'persistence');
  assert.equal(inv.calls.length, 0);
  await until(() => (runner.isBusy() === false ? true : undefined), 15000, 'runner idle');
  ctl.heal();
  await store.flushIfLagging();
  const row = (await disk()).jobs.find((j) => j.clientRequestId === 'c-h01-4');
  assert.equal(row?.state, 'failed', 'disk converges to the settled row');
  cleanup(dir);
});

// ── PIR-H02 — Stop effects never wait on the 'cancelling' commit ────────

test('H02-5 Stop while approval pending under a persistent wall: effects delivered, terminal, converges without a second Stop', async () => {
  unhandled.length = 0;
  const { store, dir, ctl, disk } = make();
  const inv = new HookInvoker();
  const runner = runnerFor(store, inv);
  const { projectId, w1 } = await seeded(store);
  inv.behavior.set('W1', async (r, me) => { r.hooks.onApproval(approval('ap5')); await me.untilCancelled(r); });
  const job = await runner.start(req(projectId, w1.id, 'c-h02-5'));
  await untilState(store, projectId, job.id, (j) => j.state === 'waiting-approval', 8000, 'waiting-approval');
  const call = inv.calls.find((c) => c.bot.name === 'W1')!;
  ctl.broken = true; // real persistent wall — beyond every retry budget
  const t0 = Date.now();
  await runner.cancel(projectId, job.id).catch((e) => { if (!isPersistenceError(e)) throw e; });
  assert.ok(Date.now() - t0 < 5000, 'Stop returns bounded');
  assert.equal(call.signal.aborted, true, 'abort delivered despite the failed cancelling commit');
  assert.ok(inv.cancels.includes(call.invocationId), 'invoker.cancel attempted');
  await untilTerminal(store, projectId, job.id);
  const { job: done } = await assertSettled(store, projectId, job.id);
  assert.equal(done.state, 'cancelled');
  ctl.heal();
  await sleep(2500); // bounded deferred re-save converges — NO second Stop
  const dj = (await disk()).jobs.find((j) => j.id === job.id)!;
  assert.equal(dj.state, 'cancelled', `disk converged without a second Stop (got ${dj.state})`);
  const di = (await disk()).invocations.filter((i) => i.jobId === job.id);
  assert.ok(di.every((i) => !OPEN_INV.has(i.status) && i.pendingApproval === null), 'disk invocations settled');
  assert.equal(unhandled.length, 0, 'no unhandled rejection');
  cleanup(dir);
});

test('H02-6 Stop while PAUSED under a persistent wall: pause wait released, job cancelled', async () => {
  unhandled.length = 0;
  const { store, dir, ctl } = make();
  const inv = new HookInvoker();
  const runner = runnerFor(store, inv);
  const { projectId, w1, blocker } = await seeded(store);
  const { blockerJob, release } = await behindBlocker(store, runner, inv, projectId, blocker.id);
  let releaseW1!: () => void;
  const w1Gate = new Promise<void>((r) => { releaseW1 = r; });
  inv.behavior.set('W1', async () => { await w1Gate; });
  const target = await runner.start(req(projectId, w1.id, 'c-h02-6'));
  // A trailing relay gives the loop a step boundary to pause at.
  await store.mutateJob(projectId, target.id, (j) => {
    j.route.push({ stepId: 'tail-relay', kind: 'relay', stage: 'result', botId: null, officeId: j.route[0]!.officeId, role: 'relay', status: 'pending', invocationId: null, note: 'tail' } as MuxBotRouteStep);
  });
  release();
  await untilTerminal(store, projectId, blockerJob.id);
  await until(() => (inv.calls.some((c) => c.bot.name === 'W1') ? true : undefined), 5000, 'W1 live');
  await runner.pause(projectId, target.id);
  releaseW1();
  await untilState(store, projectId, target.id, (j) => j.state === 'paused', 8000, 'paused');
  ctl.broken = true;
  await runner.cancel(projectId, target.id).catch((e) => { if (!isPersistenceError(e)) throw e; });
  await untilTerminal(store, projectId, target.id);
  const { job: done } = await assertSettled(store, projectId, target.id);
  assert.equal(done.state, 'cancelled');
  assert.equal(unhandled.length, 0);
  cleanup(dir);
});

test('H02-7 Stop while WAITING USER under a persistent wall: choice wait released, job cancelled', async () => {
  unhandled.length = 0;
  const { store, dir, ctl } = make();
  const inv = new HookInvoker();
  const runner = runnerFor(store, inv);
  const { projectId, w1, blocker } = await seeded(store);
  const { blockerJob, release } = await behindBlocker(store, runner, inv, projectId, blocker.id);
  const target = await runner.start(req(projectId, w1.id, 'c-h02-7'));
  // Explicit user-choice relay (no coordinator) ahead of the invoke step.
  await store.mutateJob(projectId, target.id, (j) => {
    j.route.unshift({ stepId: 'ask', kind: 'relay', stage: 'route', botId: null, officeId: j.route[0]!.officeId, role: 'relay', status: 'pending', invocationId: null, offeredIds: [w1.id], choiceKey: 'worker', note: 'pick' } as MuxBotRouteStep);
  });
  release();
  await untilTerminal(store, projectId, blockerJob.id);
  await untilState(store, projectId, target.id, (j) => j.state === 'waiting-user', 8000, 'waiting-user');
  ctl.broken = true;
  await runner.cancel(projectId, target.id).catch((e) => { if (!isPersistenceError(e)) throw e; });
  await untilTerminal(store, projectId, target.id);
  const { job: done } = await assertSettled(store, projectId, target.id);
  assert.equal(done.state, 'cancelled');
  assert.ok(!inv.calls.some((c) => c.bot.name === 'W1'), 'no invocation after Stop');
  assert.equal(unhandled.length, 0);
  cleanup(dir);
});

for (const scope of ['bot', 'office'] as const) {
  test(`H02-${scope === 'bot' ? 8 : 9} ${scope} Stop during an active invocation under a persistent wall: cancel delivered, job + invocation terminal`, async () => {
    unhandled.length = 0;
    const { store, dir, ctl } = make();
    const inv = new HookInvoker();
    const runner = runnerFor(store, inv);
    const { projectId, work, w1 } = await seeded(store);
    inv.behavior.set('W1', async (r, me) => { await me.untilCancelled(r); });
    const job = await runner.start(req(projectId, w1.id, `c-h02-${scope}`));
    const call = await until(() => inv.calls.find((c) => c.bot.name === 'W1'), 5000, 'W1 live');
    await untilState(store, projectId, job.id, (j) => j.activeInvocationId !== null, 5000, 'published');
    ctl.broken = true;
    // IPC order: runner stop effects FIRST, then the availability flip.
    if (scope === 'bot') {
      await runner.stopBot(projectId, w1.id);
      await store.updateBot({ projectId, botId: w1.id, enabled: false }).catch((e) => { if (!isPersistenceError(e)) throw e; });
    } else {
      await runner.stopOffice(projectId, work.id);
      await store.updateOffice({ projectId, officeId: work.id, enabled: false }).catch((e) => { if (!isPersistenceError(e)) throw e; });
    }
    assert.ok(inv.cancels.includes(call.invocationId), 'invoker.cancel delivered');
    await untilTerminal(store, projectId, job.id);
    await assertSettled(store, projectId, job.id);
    assert.equal(unhandled.length, 0);
    cleanup(dir);
  });
}

test('H02-10 Stop Studio (team job cancel) during an active invocation under a persistent wall', async () => {
  unhandled.length = 0;
  const { store, dir, ctl } = make();
  const inv = new HookInvoker();
  const runner = runnerFor(store, inv);
  const { projectId, w1 } = await seeded(store);
  inv.behavior.set('W1', async (r, me) => { await me.untilCancelled(r); });
  const job = await runner.start(req(projectId, w1.id, 'c-h02-10', { targetMode: 'team', targetBotId: null }));
  const call = await until(() => inv.calls.find((c) => c.bot.name === 'W1'), 5000, 'W1 live');
  await untilState(store, projectId, job.id, (j) => j.activeInvocationId !== null, 5000, 'published');
  ctl.broken = true;
  await runner.cancel(projectId, job.id).catch((e) => { if (!isPersistenceError(e)) throw e; });
  assert.equal(call.signal.aborted, true);
  assert.ok(inv.cancels.includes(call.invocationId));
  await untilTerminal(store, projectId, job.id);
  const { job: done } = await assertSettled(store, projectId, job.id);
  assert.equal(done.state, 'cancelled');
  assert.ok(!inv.calls.some((c) => c.bot.name === 'Blocker'), 'no further provider work after Stop');
  assert.equal(unhandled.length, 0);
  cleanup(dir);
});

test('H02-11/12 deferred budget exhausted during the wall: recovery trigger converges disk, no second Stop, never cancelling', async () => {
  unhandled.length = 0;
  const { store, dir, ctl, disk } = make([50, 50]); // tiny bounded budget — it WILL expire inside the wall
  const inv = new HookInvoker();
  const runner = runnerFor(store, inv);
  const { projectId, w1 } = await seeded(store);
  inv.behavior.set('W1', async (r, me) => { r.hooks.onApproval(approval('ap11')); await me.untilCancelled(r); });
  const job = await runner.start(req(projectId, w1.id, 'c-h02-11'));
  await untilState(store, projectId, job.id, (j) => j.state === 'waiting-approval', 8000, 'waiting-approval');
  ctl.broken = true;
  await runner.cancel(projectId, job.id).catch((e) => { if (!isPersistenceError(e)) throw e; });
  await untilTerminal(store, projectId, job.id);
  await sleep(2500); // every bounded deferred attempt fires and fails inside the wall
  const stale = (await disk()).jobs.find((j) => j.id === job.id)!;
  assert.notEqual(stale.state, 'cancelled', 'precondition: disk lagged through the wall');
  ctl.heal();
  const flushed = await store.flushIfLagging(); // the IPC read-path recovery trigger
  assert.equal(flushed, true);
  const dj = (await disk()).jobs.find((j) => j.id === job.id)!;
  assert.equal(dj.state, 'cancelled', 'converged without a second Stop');
  assert.equal(await store.flushIfLagging(), false, 'no further work once durable');
  assert.equal(unhandled.length, 0);
  cleanup(dir);
});

// ── PIR-H03 — detached provider hooks own their persistence failures ───

async function hookCase(
  label: string,
  arm: (ctl: ReturnType<typeof gate>['ctl']) => void,
  drive: (r: InvokeRequest, me: HookInvoker, ctl: ReturnType<typeof gate>['ctl'], store: MuxBotStore, projectId: string, jobId: () => string) => Promise<void>,
) {
  unhandled.length = 0;
  const { store, dir, ctl } = make();
  const inv = new HookInvoker();
  const runner = runnerFor(store, inv);
  const { projectId, w1 } = await seeded(store);
  let jobId = '';
  inv.behavior.set('W1', async (r, me) => { await drive(r, me, ctl, store, projectId, () => jobId); });
  arm(ctl);
  const job = await runner.start(req(projectId, w1.id, `c-${label}`));
  jobId = job.id;
  await untilTerminal(store, projectId, job.id);
  await sleep(300);
  const call = inv.calls.find((c) => c.bot.name === 'W1')!;
  const { job: done, invocations } = await assertSettled(store, projectId, job.id);
  assert.equal(done.state, 'failed', `${label}: job fails truthfully (got ${done.state})`);
  assert.equal(done.error?.code, 'persistence', `${label}: classified persistence (got ${done.error?.code})`);
  const own = invocations.find((i) => i.id === call.invocationId)!;
  assert.equal(own.status, 'failed', `${label}: owning invocation failed (got ${own.status})`);
  assert.equal(own.failureCode, 'persistence');
  assert.equal(unhandled.length, 0, `${label}: no unhandled rejection (${unhandled.map(String).join(' | ')})`);
  return { inv, call, store, dir, ctl };
}

test('H03-13 onApproval persistence failure: provider turn cancelled, invocation + job terminal persistence', async () => {
  const { inv, call, dir } = await hookCase('h03-13',
    (ctl) => { ctl.when = (p) => p.includes('"ap13"'); },
    async (r, me) => { r.hooks.onApproval(approval('ap13')); await me.untilCancelled(r); });
  assert.ok(inv.cancels.includes(call.invocationId), 'live provider turn cancelled — never left waiting');
  cleanup(dir);
});

test('H03-14 onApprovalResolved persistence failure: settles through the owning invocation', async () => {
  const { inv, call, dir } = await hookCase('h03-14',
    () => {},
    async (r, me, ctl, store, projectId, jobId) => {
      r.hooks.onApproval(approval('ap14'));
      await untilState(store, projectId, jobId(), (j) => j.state === 'waiting-approval', 8000, 'waiting-approval');
      ctl.broken = true;
      r.hooks.onApprovalResolved('ap14');
      await me.untilCancelled(r);
    });
  assert.ok(inv.cancels.includes(call.invocationId));
  cleanup(dir);
});

test('H03-15 onTool persistence failure: settles through the owning invocation', async () => {
  const { inv, call, dir } = await hookCase('h03-15',
    (ctl) => { ctl.when = (p) => p.includes('receipt-marker-15'); },
    async (r, me) => {
      r.hooks.onTool({ invocationId: r.invocationId, kind: 'generic', title: 'ls', state: 'completed', output: 'receipt-marker-15', at: new Date().toISOString() });
      await me.untilCancelled(r);
    });
  assert.ok(inv.cancels.includes(call.invocationId));
  cleanup(dir);
});

test('H03-16 onLimitation persistence failure: settles through the owning invocation', async () => {
  const { inv, call, dir } = await hookCase('h03-16',
    (ctl) => { ctl.when = (p) => p.includes('limitation-marker-16'); },
    async (r, me) => { r.hooks.onLimitation('limitation-marker-16'); await me.untilCancelled(r); });
  assert.ok(inv.cancels.includes(call.invocationId));
  cleanup(dir);
});

test('H03-21 concurrent Stop + hook failure: exactly one terminal settlement, no resurrection', async () => {
  unhandled.length = 0;
  const { store, dir, ctl } = make();
  const inv = new HookInvoker();
  const runner = runnerFor(store, inv);
  const { projectId, w1 } = await seeded(store);
  let jobId = '';
  inv.behavior.set('W1', async (r, me) => {
    ctl.when = (p) => p.includes('"ap21"');
    r.hooks.onApproval(approval('ap21'));
    void runner.cancel(projectId, jobId).catch(() => undefined); // Stop races the failing hook commit
    await me.untilCancelled(r);
  });
  const job = await runner.start(req(projectId, w1.id, 'c-h03-21'));
  jobId = job.id;
  await untilTerminal(store, projectId, job.id);
  const first = (await memJob(store, projectId, job.id)).job.state;
  await sleep(3000); // late hook continuations / deferred saves must not resurrect it
  const { job: done } = await assertSettled(store, projectId, job.id);
  assert.equal(done.state, first, 'terminal state is stable');
  assert.ok(['cancelled', 'failed'].includes(done.state));
  if (done.state === 'failed') assert.equal(done.error?.code, 'persistence');
  assert.equal(unhandled.length, 0);
  cleanup(dir);
});

test('H03-22 provider completes while a hook commit is failing: no phantom success, one settlement', async () => {
  unhandled.length = 0;
  const { store, dir, ctl } = make();
  const inv = new HookInvoker();
  const runner = runnerFor(store, inv);
  const { projectId, w1 } = await seeded(store);
  inv.behavior.set('W1', async (r) => {
    ctl.when = (p) => p.includes('receipt-marker-22');
    r.hooks.onTool({ invocationId: r.invocationId, kind: 'generic', title: 'ls', state: 'completed', output: 'receipt-marker-22', at: new Date().toISOString() });
    return 'final answer'; // the turn completes immediately
  });
  const job = await runner.start(req(projectId, w1.id, 'c-h03-22'));
  await untilTerminal(store, projectId, job.id);
  await sleep(2000);
  const { job: done, invocations } = await assertSettled(store, projectId, job.id);
  assert.equal(done.state, 'failed', `a lost durable receipt is not silent success (got ${done.state})`);
  assert.equal(done.error?.code, 'persistence');
  assert.ok(invocations.every((i) => i.status !== 'completed'));
  assert.equal(unhandled.length, 0);
  cleanup(dir);
});

// ── PSIR — final settlement: active Resume, first-cause, terminal-success durability, restart normalization ──

const relayTail = { stepId: 'tail', kind: 'relay', stage: 'result', botId: null, role: 'relay', status: 'pending', invocationId: null, note: 'tail' } as unknown as MuxBotRouteStep;

/** Park a job at a REAL pause boundary: the blocker holds the runner while the
 * target's route gains a tail step, then W1 is gated, paused mid-flight, and
 * released into the boundary so the job durably lands 'paused'. */
async function pausedAtBoundary(
  store: MuxBotStore, runner: MuxBotRunner, inv: HookInvoker,
  projectId: string, w1: { id: string }, blocker: { id: string },
  requestId: string, tail: MuxBotRouteStep,
) {
  const { blockerJob, release } = await behindBlocker(store, runner, inv, projectId, blocker.id);
  const target = await runner.start(req(projectId, w1.id, requestId));
  await store.mutateJob(projectId, target.id, (j) => {
    j.route.push({ ...tail, officeId: j.route[0]!.officeId });
  });
  release();
  await untilTerminal(store, projectId, blockerJob.id);
  await until(() => (inv.calls.some((c) => c.bot.name === 'W1') ? true : undefined), 5000, 'W1 live');
  await runner.pause(projectId, target.id);
  return { target };
}

test('PSIR-R1 normal active Resume: paused-at-boundary job resumes and completes', async () => {
  unhandled.length = 0;
  const { store, dir } = make();
  const inv = new HookInvoker();
  const runner = runnerFor(store, inv);
  const { projectId, w1, blocker } = await seeded(store);
  let releaseW1!: () => void;
  const w1Gate = new Promise<void>((r) => { releaseW1 = r; });
  inv.behavior.set('W1', async () => { await w1Gate; });
  const { target } = await pausedAtBoundary(store, runner, inv, projectId, w1, blocker, 'c-r1', relayTail);
  releaseW1();
  await untilState(store, projectId, target.id, (j) => j.state === 'paused', 8000, 'paused');
  await runner.resume(projectId, target.id);
  await untilTerminal(store, projectId, target.id);
  const { job: done } = await assertSettled(store, projectId, target.id);
  assert.equal(done.state, 'completed');
  assert.equal(unhandled.length, 0);
  cleanup(dir);
});

test('PSIR-R2/R6 active Resume save failure: settles failed/persistence, no held-waiter deadlock, retry is a no-op', async () => {
  unhandled.length = 0;
  const { store, dir, ctl } = make();
  const inv = new HookInvoker();
  const runner = runnerFor(store, inv);
  const { projectId, w1, blocker } = await seeded(store);
  let releaseW1!: () => void;
  const w1Gate = new Promise<void>((r) => { releaseW1 = r; });
  inv.behavior.set('W1', async () => { await w1Gate; });
  const { target } = await pausedAtBoundary(store, runner, inv, projectId, w1, blocker, 'c-r2', relayTail);
  releaseW1();
  await untilState(store, projectId, target.id, (j) => j.state === 'paused', 8000, 'paused');
  ctl.broken = true;
  await assert.rejects(runner.resume(projectId, target.id), (e: unknown) => isPersistenceError(e));
  await untilTerminal(store, projectId, target.id, 8000); // pre-fix: running + held waiter deadlock — never settles
  await until(() => (runner.isBusy() === false ? true : undefined), 8000, 'runner idle'); // settle chain is serialized under the wall
  const { job: done } = await assertSettled(store, projectId, target.id);
  assert.equal(done.state, 'failed', `failed Resume settles failed (got ${done.state})`);
  assert.equal(done.error?.code, 'persistence');
  assert.equal(runner.isBusy(), false, 'sole runner freed — no dead owner');
  const again = await runner.resume(projectId, target.id); // R6: retry returns the settled row
  assert.equal(again.state, 'failed');
  await until(() => (runner.isBusy() === false ? true : undefined), 15000, 'runner idle');
  ctl.heal();
  await store.flushIfLagging();
  assert.equal(unhandled.length, 0);
  cleanup(dir);
});

test('PSIR-R4 active Resume racing Stop: one terminal outcome, never running-stuck', async () => {
  unhandled.length = 0;
  const { store, dir } = make();
  const inv = new HookInvoker();
  const runner = runnerFor(store, inv);
  const { projectId, w1, blocker } = await seeded(store);
  let releaseW1!: () => void;
  const w1Gate = new Promise<void>((r) => { releaseW1 = r; });
  let w1Calls = 0;
  inv.behavior.set('W1', async (r, me) => {
    w1Calls += 1;
    if (w1Calls === 1) await w1Gate;
    else await me.untilCancelled(r); // tail invoke can never complete once aborted
  });
  // Tail INVOKE step — 'completed' is unreachable once the Stop aborts.
  const tail = { stepId: 'tail2', kind: 'invoke', stage: 'review', botId: w1.id, role: 'worker', status: 'pending', invocationId: null } as unknown as MuxBotRouteStep;
  const { target } = await pausedAtBoundary(store, runner, inv, projectId, w1, blocker, 'c-r4', tail);
  releaseW1();
  await untilState(store, projectId, target.id, (j) => j.state === 'paused', 8000, 'paused');
  await Promise.allSettled([runner.resume(projectId, target.id), runner.cancel(projectId, target.id)]);
  await untilTerminal(store, projectId, target.id, 8000);
  const { job: done } = await assertSettled(store, projectId, target.id);
  assert.equal(done.state, 'cancelled', `accepted Stop wins the race (got ${done.state})`);
  await until(() => (runner.isBusy() === false ? true : undefined), 15000, 'runner idle');
  assert.equal(unhandled.length, 0);
  cleanup(dir);
});

test('PSIR-R5 Resume racing the pause boundary itself: completes without a stranded waiter', async () => {
  unhandled.length = 0;
  const { store, dir } = make();
  const inv = new HookInvoker();
  const runner = runnerFor(store, inv);
  const { projectId, w1, blocker } = await seeded(store);
  let releaseW1!: () => void;
  const w1Gate = new Promise<void>((r) => { releaseW1 = r; });
  inv.behavior.set('W1', async () => { await w1Gate; });
  const { target } = await pausedAtBoundary(store, runner, inv, projectId, w1, blocker, 'c-r5', relayTail);
  // Resume while the loop may still be pre-boundary ('pause-requested') — both paths complete.
  const resumed = runner.resume(projectId, target.id);
  releaseW1();
  await resumed;
  await untilTerminal(store, projectId, target.id);
  const { job: done } = await assertSettled(store, projectId, target.id);
  assert.equal(done.state, 'completed');
  assert.equal(unhandled.length, 0);
  cleanup(dir);
});

// ── PSIR-M01 — first authoritative cause wins, by causal order ──────────

test('PSIR-M01-C1 persistence recorded FIRST, then Stop: job and invocation keep persistence', async () => {
  unhandled.length = 0;
  const { store, dir, ctl } = make();
  const inv = new HookInvoker();
  const runner = runnerFor(store, inv);
  const { projectId, w1 } = await seeded(store);
  inv.behavior.set('W1', async (r, me) => {
    ctl.when = (p) => p.includes('"apC1"');
    r.hooks.onApproval(approval('apC1')); // its upsert commit fails → hook failure recorded → invoker.cancel
    await me.untilCancelled(r);
  });
  const job = await runner.start(req(projectId, w1.id, 'c-c1'));
  const call = await until(() => inv.calls.find((c) => c.bot.name === 'W1'), 5000, 'W1 live');
  await until(() => (inv.cancels.includes(call.invocationId) ? true : undefined), 8000, 'persistence cause recorded');
  await runner.cancel(projectId, job.id).catch(() => undefined); // Stop AFTER the persistence cause
  await untilTerminal(store, projectId, job.id);
  const { job: done, invocations } = await assertSettled(store, projectId, job.id);
  assert.equal(done.state, 'failed', `persistence-first survives a later Stop (got ${done.state})`);
  assert.equal(done.error?.code, 'persistence');
  const own = invocations.find((i) => i.id === call.invocationId)!;
  assert.equal(own.status, 'failed');
  assert.equal(own.failureCode, 'persistence', 'job and invocation agree on the causal failure');
  assert.equal(unhandled.length, 0);
  cleanup(dir);
});

test('PSIR-M01-C2 Stop FIRST, then a post-Stop hook commit fails: cancelled stays authoritative', async () => {
  unhandled.length = 0;
  const { store, dir, ctl } = make();
  const inv = new HookInvoker();
  const runner = runnerFor(store, inv);
  const { projectId, w1 } = await seeded(store);
  inv.behavior.set('W1', async (r, me) => {
    await me.untilCancelled(r);
    // A hook write racing in AFTER the Stop was accepted must not relabel it.
    r.hooks.onTool({ invocationId: r.invocationId, kind: 'generic', title: 'ls', state: 'completed', output: 'c2-late-marker', at: new Date().toISOString() });
  });
  const job = await runner.start(req(projectId, w1.id, 'c-c2'));
  await until(() => (inv.calls.some((c) => c.bot.name === 'W1') ? true : undefined), 5000, 'W1 live');
  ctl.broken = true;
  await runner.cancel(projectId, job.id).catch((e) => { if (!isPersistenceError(e)) throw e; });
  await untilTerminal(store, projectId, job.id);
  const { job: done, invocations } = await assertSettled(store, projectId, job.id);
  assert.equal(done.state, 'cancelled', `Stop-first keeps cancelled (got ${done.state})`);
  assert.notEqual(done.error?.code, 'persistence', 'late persistence failure cannot rewrite the cause');
  assert.ok(invocations.every((i) => i.status === 'cancelled'));
  assert.equal(unhandled.length, 0);
  cleanup(dir);
});

test('PSIR-M01-C4 hook persistence failure + provider transport error: the earlier persistence cause wins', async () => {
  unhandled.length = 0;
  const { store, dir, ctl } = make();
  const inv = new HookInvoker();
  const runner = runnerFor(store, inv);
  const { projectId, w1 } = await seeded(store);
  // M01-IR-M01 correction: causal order is OBSERVATION order, not dispatch
  // order. The persistence failure must ACTUALLY be observed (its ledger
  // entry exists — proven by the invoker.cancel own() fires on record)
  // before the provider error is thrown; only then is it the earlier cause.
  inv.behavior.set('W1', async (r, me) => {
    ctl.when = (p) => p.includes('c4-marker');
    r.hooks.onTool({ invocationId: r.invocationId, kind: 'generic', title: 'ls', state: 'completed', output: 'c4-marker', at: new Date().toISOString() });
    await until(() => (me.cancels.includes(r.invocationId) ? true : undefined), 8000, 'persistence cause observed');
    throw new Error('socket hangup'); // provider transport error AFTER the persistence failure
  });
  const job = await runner.start(req(projectId, w1.id, 'c-c4'));
  await untilTerminal(store, projectId, job.id);
  const { job: done, invocations } = await assertSettled(store, projectId, job.id);
  assert.equal(done.state, 'failed');
  assert.equal(done.error?.code, 'persistence', `persistence-first wins over a later transport error (got ${done.error?.code})`);
  assert.ok(invocations.every((i) => i.failureCode === 'persistence'));
  assert.equal(unhandled.length, 0);
  cleanup(dir);
});

test('PSIR-M01-C5 provider failure first, persistence wall during settle: the provider cause is preserved', async () => {
  unhandled.length = 0;
  const { store, dir, ctl } = make();
  const inv = new HookInvoker();
  const runner = runnerFor(store, inv);
  const { projectId, w1 } = await seeded(store);
  ctl.when = (p) => p.includes('"failureCode": "transport"'); // trips on the invocation-failed commit — after the provider cause exists
  inv.behavior.set('W1', async () => { throw new Error('socket hangup'); });
  const job = await runner.start(req(projectId, w1.id, 'c-c5'));
  await untilTerminal(store, projectId, job.id);
  const { job: done, invocations } = await assertSettled(store, projectId, job.id);
  assert.equal(done.state, 'failed');
  assert.equal(done.error?.code, 'transport', `provider failure stays the cause (got ${done.error?.code})`);
  assert.equal(invocations[0]?.failureCode, 'transport');
  assert.equal(unhandled.length, 0);
  cleanup(dir);
});

test('PSIR-M01-C6 duplicate Stop + hook persistence failure: exactly one stable cause', async () => {
  unhandled.length = 0;
  const { store, dir, ctl } = make();
  const inv = new HookInvoker();
  const runner = runnerFor(store, inv);
  const { projectId, w1 } = await seeded(store);
  inv.behavior.set('W1', async (r, me) => {
    ctl.when = (p) => p.includes('"apC6"');
    r.hooks.onApproval(approval('apC6'));
    await me.untilCancelled(r);
  });
  const job = await runner.start(req(projectId, w1.id, 'c-c6'));
  const call = await until(() => inv.calls.find((c) => c.bot.name === 'W1'), 5000, 'W1 live');
  await until(() => (inv.cancels.includes(call.invocationId) ? true : undefined), 8000, 'persistence cause recorded');
  await Promise.allSettled([runner.cancel(projectId, job.id), runner.cancel(projectId, job.id)]);
  await untilTerminal(store, projectId, job.id);
  const { job: done } = await assertSettled(store, projectId, job.id);
  assert.equal(done.state, 'failed');
  assert.equal(done.error?.code, 'persistence');
  const stable = done.error?.code;
  await sleep(2500);
  const after = (await memJob(store, projectId, job.id)).job;
  assert.equal(after.state, 'failed');
  assert.equal(after.error?.code, stable, 'cause is stable — never rewritten');
  assert.equal(unhandled.length, 0);
  cleanup(dir);
});

// ── PSIR-M02 — 'completed' is the LAST required durable commit ──────────

test('PSIR-M02-T13 required completion-tail write fails BEFORE completed: job failed/persistence, disk never advertises completed', async () => {
  unhandled.length = 0;
  const { store, dir, ctl, disk } = make();
  const inv = new HookInvoker();
  const runner = runnerFor(store, inv);
  const { projectId, w1 } = await seeded(store);
  ctl.when = (p) => p.includes('done:W1'); // first match: the completed-invocation commit itself
  const job = await runner.start(req(projectId, w1.id, 'c-m02a'));
  await untilTerminal(store, projectId, job.id);
  const { job: done } = await assertSettled(store, projectId, job.id);
  assert.equal(done.state, 'failed');
  assert.equal(done.error?.code, 'persistence');
  const dj = (await disk()).jobs.find((j) => j.id === job.id)!;
  assert.notEqual(dj.state, 'completed', 'disk never advertised a success that memory did not confirm');
  assert.equal(unhandled.length, 0);
  cleanup(dir);
});

test('PSIR-M02-T14 post-completed event write fails: completed is never relabelled — memory and restart agree', async () => {
  unhandled.length = 0;
  const { store, dir, ctl } = make([30, 30]);
  const file = join(dir, 'm.json');
  const inv = new HookInvoker();
  const runner = runnerFor(store, inv);
  const { projectId, w1 } = await seeded(store);
  ctl.when = (p) => p.includes('"action": "completed"'); // only the completion EVENT payload trips
  const job = await runner.start(req(projectId, w1.id, 'c-m02b'));
  await untilTerminal(store, projectId, job.id);
  await sleep(2600); // settle writes (if any) are serialized retry-bounded — let them land
  const { job: done } = await assertSettled(store, projectId, job.id);
  assert.equal(done.state, 'completed', 'a post-terminal observability write must not change terminal truth');
  assert.equal(done.error, null);
  await sleep(2800); // the bounded deferred budget fires and dies inside the wall
  const dj = (await new JsonStore<{ version: 1; data: MuxBotData }>(file, { version: 1, data: MUXBOT_BLANK }).load()).data.data.jobs.find((j) => j.id === job.id)!;
  assert.equal(dj.state, 'completed', 'disk completed is authoritative and stays completed');
  // Restart WITHOUT healing: nothing is dirty on disk, so load must not need a write.
  let n2 = 0;
  const store2 = new MuxBotStore(new JsonStore<{ version: 1; data: MuxBotData }>(file, { version: 1, data: MUXBOT_BLANK }), { id: () => `rs${(++n2).toString(36)}` });
  const d2 = await store2.load();
  const j2 = d2.jobs.find((j) => j.id === job.id)!;
  assert.equal(j2.state, 'completed', 'restart truth equals live truth — no divergence');
  assert.equal(j2.state, done.state, 'restart cannot contradict the settled outcome');
  ctl.heal();
  cleanup(dir);
});

test('PSIR-M02-T15/16 wall AT the completed commit + exhausted recovery: restart is interrupted, never stale-completed, no replay', async () => {
  unhandled.length = 0;
  const { store, dir, ctl } = make([30, 30]);
  const file = join(dir, 'm.json');
  const inv = new HookInvoker();
  const runner = runnerFor(store, inv);
  const { projectId, w1 } = await seeded(store);
  ctl.when = (p) => p.includes('"state": "completed"'); // the terminal-success commit itself walls
  const job = await runner.start(req(projectId, w1.id, 'c-m02c'));
  await untilTerminal(store, projectId, job.id, 10000); // catches the transient in-memory 'completed'
  // Wait for the terminal settle itself — 'completed' applies in memory the
  // instant its commit is attempted; the failed settle lands one serialized
  // write after the error mutate (~1.15s under the wall).
  await untilState(store, projectId, job.id, (j) => j.state === 'failed', 10000, 'failed settle');
  const { job: done } = await assertSettled(store, projectId, job.id);
  assert.equal(done.state, 'failed', 'acknowledged finalization failure settles failed');
  assert.equal(done.error?.code, 'persistence');
  await sleep(5200); // remaining serialized settle writes + the whole bounded deferred budget fire and die inside the wall
  const dj = (await new JsonStore<{ version: 1; data: MuxBotData }>(file, { version: 1, data: MUXBOT_BLANK }).load()).data.data.jobs.find((j) => j.id === job.id)!;
  assert.notEqual(dj.state, 'completed', 'disk lagged — never advertised completed');
  ctl.heal();
  let n2 = 0;
  const store2 = new MuxBotStore(new JsonStore<{ version: 1; data: MuxBotData }>(file, { version: 1, data: MUXBOT_BLANK }), { id: () => `rs${(++n2).toString(36)}` });
  const d2 = await store2.load();
  const j2 = d2.jobs.find((j) => j.id === job.id)!;
  assert.equal(j2.state, 'interrupted', 'restart normalizes the lagging row — never restores stale completed');
  assert.ok(j2.route.every((s) => s.status !== 'running' && s.status !== 'waiting-approval'), 'no live step residue');
  const runner2 = runnerFor(store2, new HookInvoker());
  assert.equal(runner2.isBusy(), false);
  assert.equal(inv.calls.filter((c) => c.bot.name === 'W1').length, 1, 'no replay/resend of provider work');
  assert.equal(unhandled.length, 0);
  cleanup(dir);
});

// ── PSIR-L01 — restart normalization clears stale live metadata ──────────

test('PSIR-L01 restart: pendingApproval, pendingUser and live step metadata are normalized', async () => {
  unhandled.length = 0;
  const { store, dir } = make();
  const file = join(dir, 'm.json');
  const inv = new HookInvoker();
  const runner = runnerFor(store, inv);
  const { projectId, w1, blocker } = await seeded(store);
  // Job 1: durably waiting-approval (invocation waiting-approval + pendingApproval, step 'running').
  inv.behavior.set('W1', async (r, me) => { r.hooks.onApproval(approval('apL')); await me.untilCancelled(r); });
  const job1 = await runner.start(req(projectId, w1.id, 'c-L01a'));
  await untilState(store, projectId, job1.id, (j) => j.state === 'waiting-approval', 8000, 'waiting-approval');
  // Job 2: queued behind job 1, shaped into a durable 'waiting-user' + pendingUser residue.
  const job2 = await runner.start(req(projectId, blocker.id, 'c-L01b'));
  await store.mutateJob(projectId, job2.id, (j) => {
    j.state = 'waiting-user';
    j.pendingUser = { kind: 'choose-worker', options: [{ id: 'x', label: 'X' }] };
  });
  // Simulate restart: a fresh store over the same file — job1's turn is dead.
  let n2 = 0;
  const store2 = new MuxBotStore(new JsonStore<{ version: 1; data: MuxBotData }>(file, { version: 1, data: MUXBOT_BLANK }), { id: () => `rs${(++n2).toString(36)}` });
  const d2 = await store2.load();
  const j1 = d2.jobs.find((j) => j.id === job1.id)!;
  const j2 = d2.jobs.find((j) => j.id === job2.id)!;
  assert.equal(j1.state, 'interrupted');
  assert.equal(j2.state, 'interrupted');
  assert.equal(j2.pendingUser, null, 'no actionable stale user prompt');
  assert.ok(j1.route.every((s) => s.status !== 'running' && s.status !== 'waiting-approval'), 'live step metadata normalized');
  for (const i of d2.invocations.filter((x) => x.jobId === job1.id)) {
    assert.equal(i.status, 'cancelled');
    assert.equal(i.pendingApproval, null, 'no actionable approval badge survives restart');
  }
  cleanup(dir);
});

// ── PSIR-M01-F — causal-settlement agreement: every terminal path must read ──
// the generation's single authoritative first-cause record. Deterministic
// ordering via the rename hold-barrier (ctl.hold/held/holdWhen) — no sleeps
// decide causality.

/** Earliest non-rescinded ledger cause observed mid-run; null while undecided. */
const causeOf = (runner: MuxBotRunner, jobId: string) => runner.authoritativeCauseOf(jobId);
/** Full ordered ledger — provisional/rescinded flags visible for evidence. */
const ledgerOf = (runner: MuxBotRunner, jobId: string) => runner.causeLedgerOf(jobId);

test('PSIR-M01-F1 provider failure observed FIRST, Stop lands mid-settle: transport cause survives on job AND invocation', async () => {
  unhandled.length = 0;
  const { store, dir, ctl } = make();
  const inv = new HookInvoker();
  const runner = runnerFor(store, inv);
  const { projectId, w1 } = await seeded(store);
  inv.behavior.set('W1', async () => { throw new Error('socket hangup'); });
  let releaseHold!: () => void;
  ctl.hold = new Promise<void>((r) => { releaseHold = r; });
  ctl.holdWhen = (p) => p.includes('"failureCode": "transport"'); // parks the failed-invocation commit
  const job = await runner.start(req(projectId, w1.id, 'c-f1'));
  const call = await until(() => inv.calls.find((c) => c.bot.name === 'W1'), 5000, 'W1 live');
  await until(() => (ctl.held > 0 ? true : undefined), 8000, 'invocation settle in flight');
  await until(() => (causeOf(runner, job.id)?.code === 'transport' ? true : undefined), 2500, 'provider cause recorded at observation').catch(() => undefined);
  const stopped = runner.cancel(projectId, job.id).catch(() => undefined); // Stop AFTER the provider cause
  releaseHold();
  await stopped;
  await untilTerminal(store, projectId, job.id);
  const { job: done, invocations } = await assertSettled(store, projectId, job.id);
  assert.equal(done.state, 'failed', `provider-first survives the mid-settle Stop (got ${done.state})`);
  assert.equal(done.error?.code, 'transport');
  const own = invocations.find((i) => i.id === call.invocationId)!;
  assert.equal(own.status, 'failed');
  assert.equal(own.failureCode, 'transport', 'job and owning invocation agree');
  await until(() => (runner.isBusy() === false ? true : undefined), 15000, 'runner idle');
  assert.equal(unhandled.length, 0);
  cleanup(dir);
});

test('PSIR-M01-F2 Resume persistence failure with an in-flight invoke: job and invocation both settle persistence', async () => {
  unhandled.length = 0;
  const { store, dir, ctl } = make();
  const inv = new HookInvoker();
  const runner = runnerFor(store, inv);
  const { projectId, w1 } = await seeded(store);
  inv.behavior.set('W1', async (r, me) => { await me.untilCancelled(r); });
  const job = await runner.start(req(projectId, w1.id, 'c-f2'));
  const call = await until(() => inv.calls.find((c) => c.bot.name === 'W1'), 5000, 'W1 live');
  await runner.pause(projectId, job.id); // 'pause-requested' — invoke still in flight, boundary not reached
  ctl.broken = true;
  await assert.rejects(runner.resume(projectId, job.id), (e: unknown) => isPersistenceError(e));
  await untilTerminal(store, projectId, job.id, 8000);
  const { job: done, invocations } = await assertSettled(store, projectId, job.id);
  assert.equal(done.state, 'failed');
  assert.equal(done.error?.code, 'persistence');
  const own = invocations.find((i) => i.id === call.invocationId)!;
  assert.equal(own.status, 'failed', 'the aborted turn must not read as a user-cancel while persistence is the cause');
  assert.equal(own.failureCode, 'persistence', 'job and owning invocation agree');
  await until(() => (runner.isBusy() === false ? true : undefined), 15000, 'runner idle');
  ctl.heal();
  await store.flushIfLagging();
  assert.equal(unhandled.length, 0);
  cleanup(dir);
});

test('PSIR-M01-F3 provider success after a recorded persistence cause: persistence stays authoritative', async () => {
  unhandled.length = 0;
  const { store, dir, ctl } = make();
  const inv = new HookInvoker();
  const runner = runnerFor(store, inv);
  const { projectId, w1 } = await seeded(store);
  inv.behavior.set('W1', async (r) => {
    ctl.when = (p) => p.includes('"apF3"');
    r.hooks.onApproval(approval('apF3')); // owned commit fails → persistence recorded
    return 'clean text';                  // provider "succeeds" — cannot outrank the recorded cause
  });
  const job = await runner.start(req(projectId, w1.id, 'c-f3'));
  await untilTerminal(store, projectId, job.id);
  const { job: done, invocations } = await assertSettled(store, projectId, job.id);
  assert.equal(done.state, 'failed');
  assert.equal(done.error?.code, 'persistence');
  assert.ok(invocations.every((i) => i.status === 'failed' && i.failureCode === 'persistence'));
  await until(() => (runner.isBusy() === false ? true : undefined), 15000, 'runner idle');
  assert.equal(unhandled.length, 0);
  cleanup(dir);
});

test('PSIR-M01-F4 Stop first, provider settles stopped afterwards: cancelled holds on both levels', async () => {
  unhandled.length = 0;
  const { store, dir } = make();
  const inv = new HookInvoker();
  const runner = runnerFor(store, inv);
  const { projectId, w1 } = await seeded(store);
  inv.behavior.set('W1', async (r, me) => { await me.untilCancelled(r); return 'late text'; });
  const job = await runner.start(req(projectId, w1.id, 'c-f4'));
  const call = await until(() => inv.calls.find((c) => c.bot.name === 'W1'), 5000, 'W1 live');
  await runner.cancel(projectId, job.id);
  await untilTerminal(store, projectId, job.id);
  const { job: done, invocations } = await assertSettled(store, projectId, job.id);
  assert.equal(done.state, 'cancelled');
  const own = invocations.find((i) => i.id === call.invocationId)!;
  assert.equal(own.status, 'cancelled');
  assert.equal(own.failureCode, 'cancelled', 'Stop-first: invocation agrees it was cancelled');
  await until(() => (runner.isBusy() === false ? true : undefined), 15000, 'runner idle');
  assert.equal(unhandled.length, 0);
  cleanup(dir);
});

test('PSIR-M01-F5 triple race A — hook persistence observed, provider completes, Stop last: persistence wins', async () => {
  unhandled.length = 0;
  const { store, dir, ctl } = make();
  const inv = new HookInvoker();
  const runner = runnerFor(store, inv);
  const { projectId, w1 } = await seeded(store);
  inv.behavior.set('W1', async (r) => {
    ctl.holdWhen = (p) => p.includes('"apF5"');
    r.hooks.onApproval(approval('apF5')); // owned write parks at rename
    return 'done:f5';                      // provider completes while the commit is held
  });
  let releaseHold!: () => void;
  ctl.hold = new Promise<void>((r) => { releaseHold = r; });
  const job = await runner.start(req(projectId, w1.id, 'c-f5'));
  const call = await until(() => inv.calls.find((c) => c.bot.name === 'W1'), 5000, 'W1 live');
  await until(() => (ctl.held > 0 ? true : undefined), 8000, 'hook commit parked in drain');
  ctl.broken = true;   // the held commit now fails — persistence is observed FIRST
  releaseHold();
  await until(() => (causeOf(runner, job.id)?.code === 'persistence' ? true : undefined), 8000, 'persistence cause recorded');
  await runner.cancel(projectId, job.id).catch(() => undefined); // Stop last — effects fire, cause must not move
  await untilTerminal(store, projectId, job.id, 10000);
  const { job: done, invocations } = await assertSettled(store, projectId, job.id);
  assert.equal(done.state, 'failed');
  assert.equal(done.error?.code, 'persistence');
  const own = invocations.find((i) => i.id === call.invocationId)!;
  assert.equal(own.status, 'failed');
  assert.equal(own.failureCode, 'persistence');
  await until(() => (runner.isBusy() === false ? true : undefined), 15000, 'runner idle');
  ctl.heal();
  await store.flushIfLagging();
  assert.equal(unhandled.length, 0);
  cleanup(dir);
});

test('PSIR-M01-F6 triple race B — Stop accepted, late hook write fails under a wall, provider settles: cancelled holds', async () => {
  unhandled.length = 0;
  const { store, dir, ctl } = make();
  const inv = new HookInvoker();
  const runner = runnerFor(store, inv);
  const { projectId, w1 } = await seeded(store);
  inv.behavior.set('W1', async (r, me) => {
    await me.untilCancelled(r);
    r.hooks.onTool({ invocationId: r.invocationId, kind: 'generic', title: 'ls', state: 'completed', output: 'f6-late', at: new Date().toISOString() });
  });
  const job = await runner.start(req(projectId, w1.id, 'c-f6'));
  const call = await until(() => inv.calls.find((c) => c.bot.name === 'W1'), 5000, 'W1 live');
  ctl.broken = true; // the wall is up before Stop — the 'cancelling' intent commit also fails
  await runner.cancel(projectId, job.id).catch((e) => { if (!isPersistenceError(e)) throw e; });
  await untilTerminal(store, projectId, job.id, 8000);
  const { job: done, invocations } = await assertSettled(store, projectId, job.id);
  assert.equal(done.state, 'cancelled', `Stop-first survives a late failing callback (got ${done.state})`);
  assert.equal(done.error?.code, 'cancelled');
  const own = invocations.find((i) => i.id === call.invocationId)!;
  assert.equal(own.status, 'cancelled');
  assert.notEqual(own.failureCode, 'persistence', 'a post-Stop write failure is an effect, never the cause');
  await until(() => (runner.isBusy() === false ? true : undefined), 15000, 'runner idle');
  ctl.heal();
  await store.flushIfLagging();
  assert.equal(unhandled.length, 0);
  cleanup(dir);
});

test('PSIR-M01-F7 duplicate approval callback/resolution, late decide and late hook after terminal: no rewrite, no resurrection', async () => {
  unhandled.length = 0;
  const { store, dir } = make();
  const inv = new HookInvoker();
  const runner = runnerFor(store, inv);
  const { projectId, w1 } = await seeded(store);
  inv.behavior.set('W1', async (r, me) => {
    r.hooks.onApproval(approval('apF7'));
    r.hooks.onApproval(approval('apF7')); // duplicate callback — idempotent
    await me.untilCancelled(r);
  });
  const job = await runner.start(req(projectId, w1.id, 'c-f7'));
  const call = await until(() => inv.calls.find((c) => c.bot.name === 'W1'), 5000, 'W1 live');
  await untilState(store, projectId, job.id, (j) => j.state === 'waiting-approval', 8000, 'waiting-approval');
  const req1 = inv.calls.find((c) => c.invocationId === call.invocationId)!;
  req1.hooks.onApprovalResolved('apF7'); // first resolution lands
  await untilState(store, projectId, job.id, (j) => j.state === 'running', 8000, 'back to running');
  req1.hooks.onApprovalResolved('apF7'); // duplicate resolution — idempotent no-op
  await runner.cancel(projectId, job.id).catch(() => undefined);
  await untilTerminal(store, projectId, job.id);
  await assert.rejects(runner.decide(projectId, job.id, call.invocationId, 'apF7', 'allow'), /stale|no longer active/i); // late decide — rejected, no writes
  req1.hooks.onApprovalResolved('apF7'); // late resolution — dropped, no resurrection
  await runner.cancel(projectId, job.id); // duplicate Stop — no-op on terminal
  const { job: done, invocations } = await assertSettled(store, projectId, job.id);
  assert.equal(done.state, 'cancelled');
  const own = invocations.find((i) => i.id === call.invocationId)!;
  assert.equal(own.status, 'cancelled');
  assert.equal(own.pendingApproval, null);
  await until(() => (runner.isBusy() === false ? true : undefined), 15000, 'runner idle');
  assert.equal(unhandled.length, 0);
  cleanup(dir);
});

test('PSIR-M01-F8 absorbed optional-seat failure must not poison the cause: a later Stop still yields cancelled', async () => {
  unhandled.length = 0;
  const { store, dir } = make();
  const inv = new HookInvoker();
  const runner = runnerFor(store, inv);
  const { projectId, w1, blocker } = await seeded(store);
  const { blockerJob, release } = await behindBlocker(store, runner, inv, projectId, blocker.id);
  const target = await runner.start(req(projectId, w1.id, 'c-f8'));
  await store.mutateJob(projectId, target.id, (j) => {
    j.route.push({ stepId: 's-f8b', kind: 'invoke', stage: 'work', botId: blocker.id, officeId: j.route[0]!.officeId, role: 'worker', status: 'pending', invocationId: null } as unknown as MuxBotRouteStep);
  });
  inv.behavior.set('W1', async () => { throw new Error('w1-absorbed-error'); }); // optional seat — absorbed
  inv.behavior.set('Blocker', async (r, me) => { await me.untilCancelled(r); }); // next live call (blockerJob already captured its gate)
  release();
  await untilTerminal(store, projectId, blockerJob.id);
  // W1's failure was absorbed; Blocker's step is now in flight — then Stop.
  await until(() => (inv.calls.filter((c) => c.bot.name === 'Blocker').length >= 2 ? true : undefined), 8000, 'Blocker step live');
  await runner.cancel(projectId, target.id);
  await untilTerminal(store, projectId, target.id);
  const { job: done, invocations } = await assertSettled(store, projectId, target.id);
  assert.equal(done.state, 'cancelled', 'an absorbed failure never claims the cause — the Stop does');
  assert.equal(done.error?.code, 'cancelled', 'the job cause is the Stop, not the absorbed diagnostic');
  const w1inv = invocations.find((i) => i.botId === w1.id)!;
  assert.equal(w1inv.status, 'failed');
  assert.equal(w1inv.failureCode, 'transport', 'the absorbed failure stays honest on its own invocation');
  await until(() => (runner.isBusy() === false ? true : undefined), 15000, 'runner idle');
  assert.equal(unhandled.length, 0);
  cleanup(dir);
});

test('PSIR-M01-F9 absorbed failure then a required failure: the terminalizing cause wins, not the absorbed one', async () => {
  unhandled.length = 0;
  const { store, dir } = make();
  const inv = new HookInvoker();
  const runner = runnerFor(store, inv);
  const { projectId, w1, blocker } = await seeded(store);
  const { blockerJob, release } = await behindBlocker(store, runner, inv, projectId, blocker.id);
  const target = await runner.start(req(projectId, w1.id, 'c-f9'));
  await store.mutateJob(projectId, target.id, (j) => {
    j.route.push({ stepId: 's-f9b', kind: 'invoke', stage: 'work', botId: blocker.id, officeId: j.route[0]!.officeId, role: 'worker', status: 'pending', invocationId: null } as unknown as MuxBotRouteStep);
  });
  inv.behavior.set('W1', async () => { throw new Error('w1-absorbed-error'); });
  inv.behavior.set('Blocker', async () => { throw new Error('blocker-terminal-error'); });
  release();
  await untilTerminal(store, projectId, blockerJob.id);
  await untilTerminal(store, projectId, target.id);
  const { job: done, invocations } = await assertSettled(store, projectId, target.id);
  assert.equal(done.state, 'failed');
  assert.match(done.error?.message ?? '', /blocker-terminal-error/, 'the required step that ended the run is the cause — not the absorbed seat');
  const winv = invocations.find((i) => i.botId === w1.id)!;
  const binv = invocations.find((i) => i.botId === blocker.id && i.jobId === target.id)!;
  assert.equal(winv.failureCode, 'transport');
  assert.equal(binv.failureCode, 'transport');
  await until(() => (runner.isBusy() === false ? true : undefined), 15000, 'runner idle');
  assert.equal(unhandled.length, 0);
  cleanup(dir);
});

// ── M01-IR — ordered causal ledger: observation order + provisional rescind ──
// M01-IR-M01: a provider failure is recorded AT catch entry — a merely-pending
// callback write that fails during the drain appends LATER and can never win.
// M01-IR-M02: a provisional invocation candidacy never blocks a later job-level
// cause; exact-identity rescind promotes the next non-rescinded entry.

test('M01-IR-C5A provider failure observed while an older callback write is PENDING, then Stop, then the write succeeds: provider stays authoritative', async () => {
  unhandled.length = 0;
  const { store, dir, ctl } = make();
  const inv = new HookInvoker();
  const runner = runnerFor(store, inv);
  const { projectId, w1 } = await seeded(store);
  let releaseHold!: () => void;
  ctl.hold = new Promise<void>((r) => { releaseHold = r; });
  ctl.holdWhen = (p) => p.includes('"apC5A"'); // the owned approval write parks at rename — pending, not failed
  inv.behavior.set('W1', async (r) => {
    r.hooks.onApproval(approval('apC5A'));
    throw new Error('prov-c5a'); // provider failure OBSERVED while the write is only pending
  });
  const job = await runner.start(req(projectId, w1.id, 'c-ir-5a'));
  const call = await until(() => inv.calls.find((c) => c.bot.name === 'W1'), 5000, 'W1 live');
  await until(() => (ctl.held > 0 ? true : undefined), 8000, 'callback write parked');
  await until(() => (causeOf(runner, job.id)?.code === 'transport' ? true : undefined), 5000, 'provider cause recorded at catch entry');
  const stop = runner.cancel(projectId, job.id).catch(() => undefined); // Stop lands while the write is still parked (its commit queues behind it)
  await until(() => (ledgerOf(runner, job.id).length === 2 ? true : undefined), 5000, 'Stop retained behind the provider cause');
  const midLedger = ledgerOf(runner, job.id);
  assert.equal(midLedger[0]?.code, 'transport', 'provider cause ledgered first (observation order)');
  assert.equal(midLedger[1]?.code, 'cancelled', 'Stop retained as a later entry — never blocked, never overwriting');
  releaseHold(); // the pending write SUCCEEDS — no later persistence entry at all
  await stop;
  await untilTerminal(store, projectId, job.id);
  const { job: done, invocations } = await assertSettled(store, projectId, job.id);
  assert.equal(done.state, 'failed');
  assert.equal(done.error?.code, 'transport', 'the earlier provider observation outranks Stop and the never-failed callback');
  const own = invocations.find((i) => i.id === call.invocationId)!;
  assert.equal(own.status, 'failed');
  assert.equal(own.failureCode, 'transport');
  await until(() => (runner.isBusy() === false ? true : undefined), 15000, 'runner idle');
  assert.equal(unhandled.length, 0);
  cleanup(dir);
});

test('M01-IR-C5B provider failure observed FIRST, pending callback write fails during drain: provider stays authoritative, later persistence is ledgered after', async () => {
  unhandled.length = 0;
  const { store, dir, ctl } = make();
  const inv = new HookInvoker();
  const runner = runnerFor(store, inv);
  const { projectId, w1 } = await seeded(store);
  let releaseHold!: () => void;
  ctl.hold = new Promise<void>((r) => { releaseHold = r; });
  ctl.holdWhen = (p) => p.includes('"apC5B"');
  inv.behavior.set('W1', async (r) => {
    r.hooks.onApproval(approval('apC5B'));
    throw new Error('prov-c5b');
  });
  const job = await runner.start(req(projectId, w1.id, 'c-ir-5b'));
  const call = await until(() => inv.calls.find((c) => c.bot.name === 'W1'), 5000, 'W1 live');
  await until(() => (ctl.held > 0 ? true : undefined), 8000, 'callback write parked');
  await until(() => (causeOf(runner, job.id)?.code === 'transport' ? true : undefined), 5000, 'provider cause recorded at catch entry');
  ctl.broken = true; // the parked write now fails DURING the drain — observed AFTER the provider error
  releaseHold();
  await untilTerminal(store, projectId, job.id);
  const { job: done, invocations } = await assertSettled(store, projectId, job.id);
  assert.equal(done.state, 'failed');
  assert.equal(done.error?.code, 'transport', 'a callback write that fails only during drain cannot retroactively win');
  const own = invocations.find((i) => i.id === call.invocationId)!;
  assert.equal(own.status, 'failed');
  assert.equal(own.failureCode, 'transport');
  await until(() => (runner.isBusy() === false ? true : undefined), 15000, 'runner idle');
  ctl.heal();
  await store.flushIfLagging();
  assert.equal(unhandled.length, 0);
  cleanup(dir);
});

test('M01-IR-C5C callback persistence ACTUALLY fails first, provider error observed after: persistence stays authoritative', async () => {
  unhandled.length = 0;
  const { store, dir, ctl } = make();
  const inv = new HookInvoker();
  const runner = runnerFor(store, inv);
  const { projectId, w1 } = await seeded(store);
  inv.behavior.set('W1', async (r, me) => {
    ctl.when = (p) => p.includes('"apC5C"');
    r.hooks.onApproval(approval('apC5C')); // this write rejects for real → own() records persistence
    await until(() => (me.cancels.includes(r.invocationId) ? true : undefined), 8000, 'persistence cause observed first');
    throw new Error('prov-c5c'); // provider error observed strictly AFTER
  });
  const job = await runner.start(req(projectId, w1.id, 'c-ir-5c'));
  const call = await until(() => inv.calls.find((c) => c.bot.name === 'W1'), 5000, 'W1 live');
  await untilTerminal(store, projectId, job.id);
  const { job: done, invocations } = await assertSettled(store, projectId, job.id);
  assert.equal(done.state, 'failed');
  assert.equal(done.error?.code, 'persistence', 'the genuinely-earlier persistence observation wins');
  const own = invocations.find((i) => i.id === call.invocationId)!;
  assert.equal(own.failureCode, 'persistence');
  await until(() => (runner.isBusy() === false ? true : undefined), 15000, 'runner idle');
  ctl.heal();
  await store.flushIfLagging();
  assert.equal(unhandled.length, 0);
  cleanup(dir);
});

test('M01-IR-C7A triple race — provider observed, then Stop, then callback persistence fails: provider cause wins', async () => {
  unhandled.length = 0;
  const { store, dir, ctl } = make();
  const inv = new HookInvoker();
  const runner = runnerFor(store, inv);
  const { projectId, w1 } = await seeded(store);
  let releaseHold!: () => void;
  ctl.hold = new Promise<void>((r) => { releaseHold = r; });
  ctl.holdWhen = (p) => p.includes('"apC7A"');
  inv.behavior.set('W1', async (r) => {
    r.hooks.onApproval(approval('apC7A'));
    throw new Error('prov-c7a');
  });
  const job = await runner.start(req(projectId, w1.id, 'c-ir-7a'));
  const call = await until(() => inv.calls.find((c) => c.bot.name === 'W1'), 5000, 'W1 live');
  await until(() => (ctl.held > 0 ? true : undefined), 8000, 'callback write parked');
  await until(() => (causeOf(runner, job.id)?.code === 'transport' ? true : undefined), 5000, 'provider cause recorded first');
  const stop = runner.cancel(projectId, job.id).catch(() => undefined); // Stop SECOND — its commit queues behind the parked write
  ctl.broken = true; // callback write fails THIRD — suppressed under the accepted Stop
  releaseHold();
  await stop;
  await untilTerminal(store, projectId, job.id);
  const { job: done, invocations } = await assertSettled(store, projectId, job.id);
  assert.equal(done.state, 'failed');
  assert.equal(done.error?.code, 'transport');
  const own = invocations.find((i) => i.id === call.invocationId)!;
  assert.equal(own.status, 'failed');
  assert.equal(own.failureCode, 'transport');
  await until(() => (runner.isBusy() === false ? true : undefined), 15000, 'runner idle');
  ctl.heal();
  await store.flushIfLagging();
  assert.equal(unhandled.length, 0);
  cleanup(dir);
});

test('M01-IR-C7B triple race — Stop first, provider error, then callback persistence: cancelled wins', async () => {
  unhandled.length = 0;
  const { store, dir, ctl } = make();
  const inv = new HookInvoker();
  const runner = runnerFor(store, inv);
  const { projectId, w1 } = await seeded(store);
  let releaseHold!: () => void;
  ctl.hold = new Promise<void>((r) => { releaseHold = r; });
  ctl.holdWhen = (p) => p.includes('"apC7B"');
  inv.behavior.set('W1', async (r, me) => {
    r.hooks.onApproval(approval('apC7B')); // parked write — fails only after release
    await me.untilCancelled(r);            // Stop arrives while the write is pending
    throw new Error('prov-c7b');           // provider error observed AFTER the Stop
  });
  const job = await runner.start(req(projectId, w1.id, 'c-ir-7b'));
  const call = await until(() => inv.calls.find((c) => c.bot.name === 'W1'), 5000, 'W1 live');
  await until(() => (ctl.held > 0 ? true : undefined), 8000, 'callback write parked');
  const stop = runner.cancel(projectId, job.id).catch((e) => { if (!isPersistenceError(e)) throw e; });
  await until(() => (causeOf(runner, job.id)?.code === 'cancelled' ? true : undefined), 5000, 'Stop cause recorded first');
  ctl.broken = true; // release: the parked callback write now fails — strictly after Stop and provider
  releaseHold();
  await stop;
  await untilTerminal(store, projectId, job.id, 10000);
  const { job: done, invocations } = await assertSettled(store, projectId, job.id);
  assert.equal(done.state, 'cancelled');
  assert.equal(done.error?.code, 'cancelled');
  const own = invocations.find((i) => i.id === call.invocationId)!;
  assert.equal(own.status, 'cancelled');
  assert.equal(own.failureCode, 'cancelled');
  await until(() => (runner.isBusy() === false ? true : undefined), 15000, 'runner idle');
  ctl.heal();
  await store.flushIfLagging();
  assert.equal(unhandled.length, 0);
  cleanup(dir);
});

test('M01-IR-C7C triple race — callback persistence fails first, provider error, then Stop: persistence wins', async () => {
  unhandled.length = 0;
  const { store, dir, ctl } = make();
  const inv = new HookInvoker();
  const runner = runnerFor(store, inv);
  const { projectId, w1 } = await seeded(store);
  let releaseHold!: () => void;
  ctl.hold = new Promise<void>((r) => { releaseHold = r; });
  ctl.holdWhen = (p) => p.includes('"failureCode": "persistence"'); // park the failed-invocation settle write
  inv.behavior.set('W1', async (r, me) => {
    ctl.when = (p) => p.includes('"apC7C"');
    r.hooks.onApproval(approval('apC7C')); // write rejects FIRST — own() records persistence
    await until(() => (me.cancels.includes(r.invocationId) ? true : undefined), 8000, 'persistence observed first');
    throw new Error('prov-c7c'); // provider error observed SECOND
  });
  const job = await runner.start(req(projectId, w1.id, 'c-ir-7c'));
  const call = await until(() => inv.calls.find((c) => c.bot.name === 'W1'), 5000, 'W1 live');
  await until(() => (ctl.held > 0 ? true : undefined), 8000, 'invocation settle parked');
  const stop = runner.cancel(projectId, job.id).catch(() => undefined); // Stop THIRD — appended, never winning
  await until(() => (ledgerOf(runner, job.id).length === 3 ? true : undefined), 5000, 'Stop appended after the two earlier causes');
  const ledger = ledgerOf(runner, job.id);
  assert.equal(ledger[0]?.code, 'persistence');
  assert.equal(ledger[1]?.code, 'transport');
  assert.equal(ledger[2]?.code, 'cancelled');
  releaseHold();
  await stop;
  await untilTerminal(store, projectId, job.id, 10000);
  const { job: done, invocations } = await assertSettled(store, projectId, job.id);
  assert.equal(done.state, 'failed');
  assert.equal(done.error?.code, 'persistence', 'the earliest observation stays authoritative through both later causes');
  const own = invocations.find((i) => i.id === call.invocationId)!;
  assert.equal(own.status, 'failed');
  assert.equal(own.failureCode, 'persistence');
  await until(() => (runner.isBusy() === false ? true : undefined), 15000, 'runner idle');
  ctl.heal();
  await store.flushIfLagging();
  assert.equal(unhandled.length, 0);
  cleanup(dir);
});

test('M01-IR-A1/A4 provisional optional-seat candidacy retains a mid-settle Stop; absorb rescinds only the provisional — job settles cancelled/cancelled', async () => {
  unhandled.length = 0;
  const { store, dir, ctl } = make();
  const inv = new HookInvoker();
  const runner = runnerFor(store, inv);
  const { projectId, w1, blocker } = await seeded(store);
  const { blockerJob, release } = await behindBlocker(store, runner, inv, projectId, blocker.id);
  const target = await runner.start(req(projectId, w1.id, 'c-ir-a1'));
  await store.mutateJob(projectId, target.id, (j) => {
    j.route.push({ stepId: 's-a1b', kind: 'invoke', stage: 'work', botId: blocker.id, officeId: j.route[0]!.officeId, role: 'worker', status: 'pending', invocationId: null } as unknown as MuxBotRouteStep);
  });
  inv.behavior.set('W1', async () => { throw new Error('w1-a1-absorbed'); }); // optional seat — provisional candidacy
  inv.behavior.set('Blocker', async (r, me) => { await me.untilCancelled(r); });
  // Park the failed-invocation settle commit so Stop lands while the
  // provisional candidate is ACTIVE — the defect window the review found.
  let releaseHold!: () => void;
  ctl.hold = new Promise<void>((r) => { releaseHold = r; });
  ctl.holdWhen = (p) => p.includes('"failureCode": "transport"');
  release();
  await untilTerminal(store, projectId, blockerJob.id);
  await until(() => (ctl.held > 0 ? true : undefined), 8000, 'W1 settle parked — provisional cause active');
  const duringHold = ledgerOf(runner, target.id);
  assert.equal(duringHold[0]?.code, 'transport');
  assert.equal(duringHold[0]?.provisional, true, 'invocation failure is a provisional candidacy');
  const stop = runner.cancel(projectId, target.id).catch(() => undefined); // Stop BEHIND the provisional candidate — retained, never blocked
  await until(() => (ledgerOf(runner, target.id).length === 2 ? true : undefined), 5000, 'Stop ledgered behind the provisional candidate');
  const afterStop = ledgerOf(runner, target.id);
  assert.equal(afterStop[1]?.code, 'cancelled');
  assert.equal(afterStop[1]?.scope, 'job');
  assert.equal(afterStop[1]?.provisional, false, 'a job-level cause is never provisional');
  releaseHold(); // settle drains → route absorbs W1 → rescind(seq of W1 only)
  await stop;
  await untilTerminal(store, projectId, target.id);
  const { job: done, invocations } = await assertSettled(store, projectId, target.id);
  assert.equal(done.state, 'cancelled', 'the retained Stop becomes authoritative once the provisional is absorbed');
  assert.equal(done.error?.code, 'cancelled', 'stale transport error replaced by the new authoritative cause');
  const w1inv = invocations.find((i) => i.botId === w1.id)!;
  assert.equal(w1inv.status, 'failed');
  assert.equal(w1inv.failureCode, 'transport', 'absorbed failure stays truthful on its own invocation');
  await until(() => (runner.isBusy() === false ? true : undefined), 15000, 'runner idle');
  assert.equal(unhandled.length, 0);
  cleanup(dir);
});

test('M01-IR-A5 exact-identity rescind: absorbing candidate A leaves a later candidate B untouched', async () => {
  unhandled.length = 0;
  const { store, dir, ctl } = make();
  const inv = new HookInvoker();
  const runner = runnerFor(store, inv);
  const { projectId, w1, blocker } = await seeded(store);
  const { blockerJob, release } = await behindBlocker(store, runner, inv, projectId, blocker.id);
  const target = await runner.start(req(projectId, w1.id, 'c-ir-a5'));
  await store.mutateJob(projectId, target.id, (j) => {
    j.route.push({ stepId: 's-a5b', kind: 'invoke', stage: 'work', botId: blocker.id, officeId: j.route[0]!.officeId, role: 'worker', status: 'pending', invocationId: null } as unknown as MuxBotRouteStep);
  });
  inv.behavior.set('W1', async () => { throw new Error('w1-a5-absorbed'); });
  inv.behavior.set('Blocker', async () => { throw new Error('blocker-a5-terminal'); }); // LAST seat — terminalizes
  let releaseHold!: () => void;
  ctl.hold = new Promise<void>((r) => { releaseHold = r; });
  ctl.holdWhen = (p) => p.includes('blocker-a5-terminal'); // park candidate B's job-error settle write
  release();
  await untilTerminal(store, projectId, blockerJob.id);
  await until(() => (ctl.held > 0 ? true : undefined), 8000, 'Blocker settle parked');
  const ledger = ledgerOf(runner, target.id);
  const a = ledger.find((e) => e.invocationId !== null && e.message.includes('w1-a5'));
  const b = ledger.find((e) => e.invocationId !== null && e.message.includes('blocker-a5'));
  assert.ok(a?.rescinded === true, 'candidate A rescinded by its own absorb');
  assert.ok(b !== undefined && b.rescinded === false, 'candidate B untouched — exact-identity rescind');
  releaseHold();
  await untilTerminal(store, projectId, target.id);
  const { job: done } = await assertSettled(store, projectId, target.id);
  assert.equal(done.state, 'failed');
  assert.match(done.error?.message ?? '', /blocker-a5-terminal/, 'B — the terminalizing cause — wins, not the rescinded A');
  await until(() => (runner.isBusy() === false ? true : undefined), 15000, 'runner idle');
  assert.equal(unhandled.length, 0);
  cleanup(dir);
});

test('M01-IR-A2 coordinator provisional candidacy + Stop during settle: absorb falls back, job settles cancelled', async () => {
  unhandled.length = 0;
  const { store, dir, ctl } = make();
  const inv = new HookInvoker();
  const runner = runnerFor(store, inv);
  const { projectId, work, w1 } = await seeded(store);
  await store.assignBot({ projectId, officeId: work.id, slotKey: 'coordinator', name: 'COORD', engineKind: 'local' });
  const det = await store.projectDetail(projectId);
  const coord = det.bots.find((b) => b.name === 'COORD')!;
  const job = await runner.start(req(projectId, w1.id, 'c-ir-a2'));
  await store.mutateJob(projectId, job.id, (j) => {
    j.route.push({ stepId: 's-coord', kind: 'jev-choice', stage: 'dispatch', botId: coord.id, officeId: work.id, role: 'coordinator', status: 'pending', invocationId: null, offeredIds: [w1.id], choiceKey: 'worker' } as unknown as MuxBotRouteStep);
  });
  inv.behavior.set('COORD', async () => { throw new Error('coord-a2-down'); }); // coordinator candidacy — provisional
  let releaseHold!: () => void;
  ctl.hold = new Promise<void>((r) => { releaseHold = r; });
  ctl.holdWhen = (p) => p.includes('"failureCode": "transport"');
  await until(() => (ctl.held > 0 ? true : undefined), 10000, 'coordinator settle parked');
  const stop = runner.cancel(projectId, job.id).catch(() => undefined); // Stop retained behind the provisional
  releaseHold(); // drain → rescind coordinator candidacy → fallback runs into the aborted route
  await stop;
  await untilTerminal(store, projectId, job.id, 10000);
  const { job: done, invocations } = await assertSettled(store, projectId, job.id);
  assert.equal(done.state, 'cancelled');
  assert.equal(done.error?.code, 'cancelled');
  const cinv = invocations.find((i) => i.botId === coord.id)!;
  assert.equal(cinv.failureCode, 'transport', 'coordinator invocation keeps honest history');
  await until(() => (runner.isBusy() === false ? true : undefined), 15000, 'runner idle');
  assert.equal(unhandled.length, 0);
  cleanup(dir);
});

// ── CLIR-M01 — exact cause-ID rescind (identity matrix I1–I8) ─────────────
// Law: AN ABSORPTION MAY RESCIND EXACTLY ONE CAUSE ENTRY, identified by
// (jobId, invocationId, causeId) — the token recordCause returned at
// observation. Wrong identity in any component => no mutation.

type CauseRec = { id: string; seq: number; code: string; message: string; source: string; scope: 'job' | 'invocation'; invocationId: string | null; provisional: boolean; rescinded: boolean; at: string };

const prov = (code: string, msg: string, invocationId: string) => ({ code, message: msg, source: 'test', scope: 'invocation' as const, invocationId, provisional: true });

/** Start a target job queued behind a live Blocker so the test can shape its
 *  causal ledger while the row is durable but not yet running. */
async function queuedTarget(store: MuxBotStore, runner: MuxBotRunner, inv: HookInvoker, projectId: string, w1Id: string, blockerId: string, tag: string) {
  const { blockerJob, release } = await behindBlocker(store, runner, inv, projectId, blockerId);
  const target = await runner.start(req(projectId, w1Id, tag));
  return { blockerJob, release, target };
}

test('CLIR-I1 correct (jobId, invocationId, causeId): exactly the addressed cause is rescinded', async () => {
  unhandled.length = 0;
  const { store, dir } = make();
  const inv = new HookInvoker();
  const runner = runnerFor(store, inv);
  const { projectId, w1, blocker } = await seeded(store);
  const { release, target } = await queuedTarget(store, runner, inv, projectId, w1.id, blocker.id, 'c-i1');
  const a = runner.recordCause(target.id, prov('transport', 'i1-a', 'inv-x')) as unknown as CauseRec;
  assert.equal(await runner.rescindAbsorbedCause(target.id, 'inv-x', a.id), true);
  const ledger = ledgerOf(runner, target.id);
  assert.equal(ledger.length, 1);
  assert.equal(ledger[0]!.rescinded, true);
  release();
  await until(() => (runner.isBusy() === false ? true : undefined), 15000, 'runner idle');
  assert.equal(unhandled.length, 0);
  cleanup(dir);
});

test('CLIR-I2 wrong causeId: no mutation', async () => {
  unhandled.length = 0;
  const { store, dir } = make();
  const inv = new HookInvoker();
  const runner = runnerFor(store, inv);
  const { projectId, w1, blocker } = await seeded(store);
  const { release, target } = await queuedTarget(store, runner, inv, projectId, w1.id, blocker.id, 'c-i2');
  runner.recordCause(target.id, prov('transport', 'i2-a', 'inv-x'));
  assert.equal(await runner.rescindAbsorbedCause(target.id, 'inv-x', 'nonexistent-cause'), false);
  const ledger = ledgerOf(runner, target.id);
  assert.equal(ledger.length, 1);
  assert.equal(ledger[0]!.rescinded, false);
  release();
  await until(() => (runner.isBusy() === false ? true : undefined), 15000, 'runner idle');
  assert.equal(unhandled.length, 0);
  cleanup(dir);
});

test('CLIR-I3 wrong invocationId: no mutation', async () => {
  unhandled.length = 0;
  const { store, dir } = make();
  const inv = new HookInvoker();
  const runner = runnerFor(store, inv);
  const { projectId, w1, blocker } = await seeded(store);
  const { release, target } = await queuedTarget(store, runner, inv, projectId, w1.id, blocker.id, 'c-i3');
  const a = runner.recordCause(target.id, prov('transport', 'i3-a', 'inv-x')) as unknown as CauseRec;
  assert.equal(await runner.rescindAbsorbedCause(target.id, 'inv-OTHER', a.id), false);
  assert.equal(ledgerOf(runner, target.id)[0]!.rescinded, false);
  release();
  await until(() => (runner.isBusy() === false ? true : undefined), 15000, 'runner idle');
  assert.equal(unhandled.length, 0);
  cleanup(dir);
});

test('CLIR-I4 same invocation holds causes A and B: absorb A rescinds only A', async () => {
  unhandled.length = 0;
  const { store, dir } = make();
  const inv = new HookInvoker();
  const runner = runnerFor(store, inv);
  const { projectId, w1, blocker } = await seeded(store);
  const { release, target } = await queuedTarget(store, runner, inv, projectId, w1.id, blocker.id, 'c-i4');
  const a = runner.recordCause(target.id, prov('transport', 'i4-a', 'inv-x')) as unknown as CauseRec;
  const b = runner.recordCause(target.id, prov('transport', 'i4-b', 'inv-x')) as unknown as CauseRec;
  assert.equal(await runner.rescindAbsorbedCause(target.id, 'inv-x', a.id), true);
  const ledger = ledgerOf(runner, target.id);
  assert.equal(ledger.find((e) => e.id === a.id)!.rescinded, true);
  assert.equal(ledger.find((e) => e.id === b.id)!.rescinded, false, 'B survives — an absorption rescinds exactly one entry');
  assert.equal(runner.authoritativeCauseOf(target.id)?.id, b.id, 'B becomes authoritative');
  release();
  await until(() => (runner.isBusy() === false ? true : undefined), 15000, 'runner idle');
  assert.equal(unhandled.length, 0);
  cleanup(dir);
});

test('CLIR-I5 different invocations: absorb A leaves B untouched', async () => {
  unhandled.length = 0;
  const { store, dir } = make();
  const inv = new HookInvoker();
  const runner = runnerFor(store, inv);
  const { projectId, w1, blocker } = await seeded(store);
  const { release, target } = await queuedTarget(store, runner, inv, projectId, w1.id, blocker.id, 'c-i5');
  const a = runner.recordCause(target.id, prov('transport', 'i5-a', 'inv-A')) as unknown as CauseRec;
  const b = runner.recordCause(target.id, prov('transport', 'i5-b', 'inv-B')) as unknown as CauseRec;
  assert.equal(await runner.rescindAbsorbedCause(target.id, 'inv-A', a.id), true);
  const ledger = ledgerOf(runner, target.id);
  assert.equal(ledger.find((e) => e.id === a.id)!.rescinded, true);
  assert.equal(ledger.find((e) => e.id === b.id)!.rescinded, false);
  release();
  await until(() => (runner.isBusy() === false ? true : undefined), 15000, 'runner idle');
  assert.equal(unhandled.length, 0);
  cleanup(dir);
});

test('CLIR-I6 job-level cause (invocationId null, non-provisional): never rescinded by invocation absorption', async () => {
  unhandled.length = 0;
  const { store, dir } = make();
  const inv = new HookInvoker();
  const runner = runnerFor(store, inv);
  const { projectId, w1, blocker } = await seeded(store);
  const { release, target } = await queuedTarget(store, runner, inv, projectId, w1.id, blocker.id, 'c-i6');
  const stop = runner.recordCause(target.id, { code: 'cancelled', message: 'i6-stop', source: 'stop', scope: 'job', invocationId: null, provisional: false }) as unknown as CauseRec;
  assert.equal(await runner.rescindAbsorbedCause(target.id, 'inv-any', stop.id), false);
  assert.equal(ledgerOf(runner, target.id)[0]!.rescinded, false);
  assert.equal(runner.authoritativeCauseOf(target.id)?.code, 'cancelled');
  release();
  await until(() => (runner.isBusy() === false ? true : undefined), 15000, 'runner idle');
  assert.equal(unhandled.length, 0);
  cleanup(dir);
});

test('CLIR-I7 already-rescinded cause: idempotent no-op', async () => {
  unhandled.length = 0;
  const { store, dir } = make();
  const inv = new HookInvoker();
  const runner = runnerFor(store, inv);
  const { projectId, w1, blocker } = await seeded(store);
  const { release, target } = await queuedTarget(store, runner, inv, projectId, w1.id, blocker.id, 'c-i7');
  const a = runner.recordCause(target.id, prov('transport', 'i7-a', 'inv-x')) as unknown as CauseRec;
  assert.equal(await runner.rescindAbsorbedCause(target.id, 'inv-x', a.id), true);
  assert.equal(await runner.rescindAbsorbedCause(target.id, 'inv-x', a.id), false, 'second rescind is a no-op');
  assert.equal(ledgerOf(runner, target.id).length, 1);
  release();
  await until(() => (runner.isBusy() === false ? true : undefined), 15000, 'runner idle');
  assert.equal(unhandled.length, 0);
  cleanup(dir);
});

test('CLIR-I8 rescind token of another job generation: cannot affect this job', async () => {
  unhandled.length = 0;
  const { store, dir } = make();
  const inv = new HookInvoker();
  const runner = runnerFor(store, inv);
  const { projectId, w1, blocker } = await seeded(store);
  const { release, target } = await queuedTarget(store, runner, inv, projectId, w1.id, blocker.id, 'c-i8');
  const other = await runner.start(req(projectId, w1.id, 'c-i8b'));
  const a = runner.recordCause(target.id, prov('transport', 'i8-a', 'inv-x')) as unknown as CauseRec;
  // Token minted under target's ledger cannot mutate the other job's ledger.
  assert.equal(await runner.rescindAbsorbedCause(other.id, 'inv-x', a.id), false);
  assert.equal(ledgerOf(runner, target.id)[0]!.rescinded, false);
  assert.equal(ledgerOf(runner, other.id).length, 0);
  release();
  await until(() => (runner.isBusy() === false ? true : undefined), 15000, 'runner idle');
  assert.equal(unhandled.length, 0);
  cleanup(dir);
});

test('CLIR-I9 stale job.error sync: exact rescind refreshes only the error that belonged to it', async () => {
  unhandled.length = 0;
  const { store, dir } = make();
  const inv = new HookInvoker();
  const runner = runnerFor(store, inv);
  const { projectId, w1, blocker } = await seeded(store);
  const { release, target } = await queuedTarget(store, runner, inv, projectId, w1.id, blocker.id, 'c-i9');
  const a = runner.recordCause(target.id, prov('transport', 'i9-stale', 'inv-x')) as unknown as CauseRec;
  const b = runner.recordCause(target.id, { code: 'cancelled', message: 'i9-stop', source: 'stop', scope: 'job', invocationId: null, provisional: false }) as unknown as CauseRec;
  await store.mutateJob(projectId, target.id, (j) => { j.error = { code: 'transport', message: 'i9-stale' }; });
  assert.equal(await runner.rescindAbsorbedCause(target.id, 'inv-x', a.id), true);
  const { job } = await memJob(store, projectId, target.id);
  assert.equal(job.error?.code, 'cancelled', 'B — the retained Stop — owns job.error, not stale A');
  assert.equal(job.error?.message, 'i9-stop');
  assert.equal(runner.authoritativeCauseOf(target.id)?.id, b.id);
  // And when job.error belongs to something else, it is untouched.
  await store.mutateJob(projectId, target.id, (j) => { j.error = { code: 'unrelated', message: 'not-a-cause' }; });
  const c = runner.recordCause(target.id, prov('quota', 'i9-c', 'inv-y')) as unknown as CauseRec;
  assert.equal(await runner.rescindAbsorbedCause(target.id, 'inv-y', c.id), true);
  const { job: after } = await memJob(store, projectId, target.id);
  assert.equal(after.error?.code, 'unrelated', 'unrelated job.error is never erased by an exact rescind');
  release();
  await until(() => (runner.isBusy() === false ? true : undefined), 15000, 'runner idle');
  assert.equal(unhandled.length, 0);
  cleanup(dir);
});

// ── CLIR-M02 — terminal commit atomicity (matrix A1–A10) ──────────────────
// Law: the serialized mutation that writes the terminal state RE-EVALUATES
// the causal ledger and terminal truth at its commit linearization point.

/** Park a PUBLIC store mutation between the runner's last route commit and
 *  the tail's terminal commit. The runner emits 'job' after every mutation
 *  commits; the emit whose commit leaves nextStepIndex === route.length is
 *  the advance write — the last write before the tail. Firing the parked
 *  public write inside that emit guarantees it enters the serialized queue
 *  BEFORE the runner's terminal mutation, which then waits behind the held
 *  rename. `extra`, when given, queues a second mutation right behind the
 *  parked write (still ahead of the terminal commit). */
function tailBarrier(
  store: MuxBotStore,
  ctl: { hold: Promise<void> | null; holdWhen: null | ((p: string) => boolean); held: number },
  getJobId: () => string | null,
  projectId: string,
  extra?: (jobId: string) => void,
) {
  const g = { fired: false, release: (() => {}) as () => void };
  let parked = false;
  const emit = (e: { type: string; jobId?: string | null }) => {
    const jobId = getJobId();
    if (g.fired || e.type !== 'job' || jobId === null || e.jobId !== jobId) return;
    const j = (store as unknown as { data?: { jobs: { id: string; nextStepIndex: number; route: unknown[] }[] } }).data?.jobs.find((x) => x.id === jobId);
    if (j === undefined || j.nextStepIndex !== j.route.length) return;
    g.fired = true;
    ctl.hold = new Promise<void>((r) => { g.release = () => { ctl.hold = null; ctl.holdWhen = null; r(); }; });
    ctl.holdWhen = (p: string) => {
      if (parked || !p.includes('CLIR-PARK-MARK')) return false;
      parked = true;
      return true;
    };
    void store.mutateJob(projectId, jobId, (jj) => { jj.results['clir-park'] = { summary: 'CLIR-PARK-MARK', limitations: null }; }).catch(() => undefined);
    extra?.(jobId);
  };
  return { emit, g };
}

const terminalEvents = (events: { type: string; jobId?: string | null; event?: { payload?: Record<string, unknown> } }[], jobId: string) =>
  events.filter((e) => e.type === 'activity' && e.jobId === jobId && ['completed', 'cancelled', 'failed'].includes(String(e.event?.payload?.action)));

test('CLIR-A1 no cause, work complete: commit chooses completed (baseline)', async () => {
  unhandled.length = 0;
  const { store, dir } = make();
  const inv = new HookInvoker();
  const events: { type: string; jobId?: string | null; event?: { payload?: Record<string, unknown> } }[] = [];
  const runner = runnerFor(store, inv, (e) => { events.push(e); });
  const { projectId, w1 } = await seeded(store);
  inv.behavior.set('W1', async () => 'a1-done');
  const job = await runner.start(req(projectId, w1.id, 'c-a1'));
  await untilTerminal(store, projectId, job.id);
  const { job: done } = await assertSettled(store, projectId, job.id);
  assert.equal(done.state, 'completed');
  assert.equal(done.error, null);
  await until(() => (runner.isBusy() === false ? true : undefined), 15000, 'runner idle');
  assert.equal(terminalEvents(events, job.id).filter((e) => e.event?.payload?.action === 'completed').length, 1, 'exactly one completed event');
  assert.equal(unhandled.length, 0);
  cleanup(dir);
});

test('CLIR-A2/A7 queued completed commit + accepted Stop behind a public write barrier: commit re-evaluates => cancelled', async () => {
  unhandled.length = 0;
  const { store, dir, ctl } = make();
  const inv = new HookInvoker();
  const events: { type: string; jobId?: string | null; event?: { payload?: Record<string, unknown> } }[] = [];
  const ref = { id: null as string | null };
  let barrier!: ReturnType<typeof tailBarrier>;
  const runner = runnerFor(store, inv, (e) => { events.push(e); barrier?.emit(e); });
  const { projectId, w1 } = await seeded(store);
  barrier = tailBarrier(store, ctl, () => ref.id, projectId);
  inv.behavior.set('W1', async () => 'a2-done');
  const job = await runner.start(req(projectId, w1.id, 'c-a2'));
  ref.id = job.id;
  await until(() => (ctl.held > 0 ? true : undefined), 10000, 'public write parked at rename — completed commit queued behind');
  // The completed commit is already queued behind the parked write. Now the
  // Stop is ACCEPTED — its cause records before the queued mutation executes.
  const stop = runner.cancel(projectId, job.id).catch(() => undefined);
  await until(() => (ledgerOf(runner, job.id).some((e) => e.code === 'cancelled') ? true : undefined), 5000, 'Stop cause accepted');
  barrier.g.release();
  await stop;
  await untilTerminal(store, projectId, job.id);
  const { job: done, invocations } = await assertSettled(store, projectId, job.id);
  assert.equal(done.state, 'cancelled', 'accepted Stop cannot be bypassed by a queued completed write');
  assert.equal(done.error?.code, 'cancelled');
  assert.equal(invocations.filter((i) => i.status === 'completed').length, 1, 'historical provider invocation stays completed');
  await until(() => (runner.isBusy() === false ? true : undefined), 15000, 'runner idle');
  assert.equal(terminalEvents(events, job.id).filter((e) => e.event?.payload?.action === 'completed').length, 0, 'no completed event');
  assert.equal(terminalEvents(events, job.id).length, 1, 'exactly one terminal event');
  assert.equal(unhandled.length, 0);
  cleanup(dir);
});

test('CLIR-A3 persistence cause lands while completed commit queued: commit applies failed/persistence', async () => {
  unhandled.length = 0;
  const { store, dir, ctl } = make();
  const inv = new HookInvoker();
  const ref = { id: null as string | null };
  let barrier!: ReturnType<typeof tailBarrier>;
  const runner = runnerFor(store, inv, (e) => { barrier?.emit(e); });
  const { projectId, w1 } = await seeded(store);
  barrier = tailBarrier(store, ctl, () => ref.id, projectId);
  inv.behavior.set('W1', async () => 'a3-done');
  const job = await runner.start(req(projectId, w1.id, 'c-a3'));
  ref.id = job.id;
  await until(() => (ctl.held > 0 ? true : undefined), 10000, 'parked');
  runner.recordCause(job.id, { code: 'persistence', message: 'a3-wall', source: 'test', scope: 'job', invocationId: null, provisional: false });
  barrier.g.release();
  await untilTerminal(store, projectId, job.id);
  const { job: done } = await assertSettled(store, projectId, job.id);
  assert.equal(done.state, 'failed');
  assert.equal(done.error?.code, 'persistence');
  await until(() => (runner.isBusy() === false ? true : undefined), 15000, 'runner idle');
  assert.equal(unhandled.length, 0);
  cleanup(dir);
});

test('CLIR-A4 provider-failure cause before terminal commit executes: failed/transport, never completed', async () => {
  unhandled.length = 0;
  const { store, dir, ctl } = make();
  const inv = new HookInvoker();
  const ref = { id: null as string | null };
  let barrier!: ReturnType<typeof tailBarrier>;
  const runner = runnerFor(store, inv, (e) => { barrier?.emit(e); });
  const { projectId, w1 } = await seeded(store);
  barrier = tailBarrier(store, ctl, () => ref.id, projectId);
  inv.behavior.set('W1', async () => 'a4-done');
  const job = await runner.start(req(projectId, w1.id, 'c-a4'));
  ref.id = job.id;
  await until(() => (ctl.held > 0 ? true : undefined), 10000, 'parked');
  runner.recordCause(job.id, prov('transport', 'a4-provider', 'inv-real'));
  barrier.g.release();
  await untilTerminal(store, projectId, job.id);
  const { job: done } = await assertSettled(store, projectId, job.id);
  assert.equal(done.state, 'failed');
  assert.equal(done.error?.code, 'transport');
  await until(() => (runner.isBusy() === false ? true : undefined), 15000, 'runner idle');
  assert.equal(unhandled.length, 0);
  cleanup(dir);
});

test('CLIR-A5 provisional cause present at commit, not absorbed: commit does not falsely complete', async () => {
  unhandled.length = 0;
  const { store, dir, ctl } = make();
  const inv = new HookInvoker();
  const events: { type: string; jobId?: string | null; event?: { payload?: Record<string, unknown> } }[] = [];
  const ref = { id: null as string | null };
  let barrier!: ReturnType<typeof tailBarrier>;
  const runner = runnerFor(store, inv, (e) => { events.push(e); barrier?.emit(e); });
  const { projectId, w1 } = await seeded(store);
  barrier = tailBarrier(store, ctl, () => ref.id, projectId);
  inv.behavior.set('W1', async () => 'a5-done');
  const job = await runner.start(req(projectId, w1.id, 'c-a5'));
  ref.id = job.id;
  await until(() => (ctl.held > 0 ? true : undefined), 10000, 'parked');
  runner.recordCause(job.id, prov('quota', 'a5-quota', 'inv-absorbable'));
  barrier.g.release();
  await untilTerminal(store, projectId, job.id);
  const { job: done } = await assertSettled(store, projectId, job.id);
  assert.notEqual(done.state, 'completed', 'an un-absorbed provisional cause still forbids completed');
  assert.equal(done.state, 'failed');
  assert.equal(done.error?.code, 'quota');
  assert.equal(terminalEvents(events, job.id).filter((e) => e.event?.payload?.action === 'completed').length, 0);
  await until(() => (runner.isBusy() === false ? true : undefined), 15000, 'runner idle');
  assert.equal(unhandled.length, 0);
  cleanup(dir);
});

test('CLIR-A6 provisional rescinded before commit + retained Stop cause: commit settles cancelled', async () => {
  unhandled.length = 0;
  const { store, dir, ctl } = make();
  const inv = new HookInvoker();
  const ref = { id: null as string | null };
  let barrier!: ReturnType<typeof tailBarrier>;
  const runner = runnerFor(store, inv, (e) => { barrier?.emit(e); });
  const { projectId, w1 } = await seeded(store);
  barrier = tailBarrier(store, ctl, () => ref.id, projectId);
  inv.behavior.set('W1', async () => 'a6-done');
  const job = await runner.start(req(projectId, w1.id, 'c-a6'));
  ref.id = job.id;
  await until(() => (ctl.held > 0 ? true : undefined), 10000, 'parked');
  const a = runner.recordCause(job.id, prov('transport', 'a6-absorbed', 'inv-a6')) as unknown as CauseRec;
  const stop = runner.cancel(projectId, job.id).catch(() => undefined);
  await until(() => (ledgerOf(runner, job.id).some((e) => e.code === 'cancelled') ? true : undefined), 5000, 'Stop retained');
  // Absorption flips synchronously — the retained Stop is authoritative when
  // the queued completed commit executes. The j.error-sync write inside the
  // rescind queues behind the parked write, so it is awaited after release.
  const rescinded = runner.rescindAbsorbedCause(job.id, 'inv-a6', a.id);
  assert.equal(ledgerOf(runner, job.id).find((e) => e.id === a.id)!.rescinded, true, 'rescind flip is synchronous');
  barrier.g.release();
  assert.equal(await rescinded, true);
  await stop;
  await untilTerminal(store, projectId, job.id);
  const { job: done } = await assertSettled(store, projectId, job.id);
  assert.equal(done.state, 'cancelled');
  assert.equal(done.error?.code, 'cancelled');
  assert.equal(ledgerOf(runner, job.id).find((e) => e.id === a.id)!.rescinded, true);
  await until(() => (runner.isBusy() === false ? true : undefined), 15000, 'runner idle');
  assert.equal(unhandled.length, 0);
  cleanup(dir);
});

test('CLIR-A8 completed commit executes first, Stop arrives after: completed remains valid', async () => {
  unhandled.length = 0;
  const { store, dir } = make();
  const inv = new HookInvoker();
  const runner = runnerFor(store, inv);
  const { projectId, w1 } = await seeded(store);
  inv.behavior.set('W1', async () => 'a8-done');
  const job = await runner.start(req(projectId, w1.id, 'c-a8'));
  await untilTerminal(store, projectId, job.id);
  const after = await runner.cancel(projectId, job.id);
  assert.equal(after.state, 'completed', 'Stop on a terminal job is a no-op — completed stays completed');
  await until(() => (runner.isBusy() === false ? true : undefined), 15000, 'runner idle');
  assert.equal(unhandled.length, 0);
  cleanup(dir);
});

test('CLIR-A9 duplicate finalization: a terminal row committed before the completed mutation — one terminal state, no resurrection', async () => {
  unhandled.length = 0;
  const { store, dir, ctl } = make();
  const inv = new HookInvoker();
  const events: { type: string; jobId?: string | null; event?: { payload?: Record<string, unknown> } }[] = [];
  const ref = { id: null as string | null };
  let barrier!: ReturnType<typeof tailBarrier>;
  const runner = runnerFor(store, inv, (e) => { events.push(e); barrier?.emit(e); });
  const { projectId, w1 } = await seeded(store);
  // extra queues a foreign terminal write right behind the parked write —
  // still ahead of the runner's queued completed commit.
  barrier = tailBarrier(store, ctl, () => ref.id, projectId, (jobId) => {
    void store.mutateJob(projectId, jobId, (jj) => {
      jj.state = 'failed';
      jj.finishedAt = new Date().toISOString();
      jj.activeInvocationId = null;
      jj.pendingUser = null;
    }).catch(() => undefined);
  });
  inv.behavior.set('W1', async () => 'a9-done');
  const job = await runner.start(req(projectId, w1.id, 'c-a9'));
  ref.id = job.id;
  await until(() => (ctl.held > 0 ? true : undefined), 10000, 'parked');
  barrier.g.release();
  await untilTerminal(store, projectId, job.id);
  const { job: done } = await assertSettled(store, projectId, job.id);
  assert.equal(done.state, 'failed', 'first terminal commit wins — the queued completed write is a no-op');
  assert.equal(terminalEvents(events, job.id).filter((e) => e.event?.payload?.action === 'completed').length, 0, 'no resurrection to completed');
  await until(() => (runner.isBusy() === false ? true : undefined), 15000, 'runner idle');
  assert.equal(unhandled.length, 0);
  cleanup(dir);
});

test('CLIR-A10 late provider result after terminal commit: cannot resurrect the job', async () => {
  unhandled.length = 0;
  const { store, dir } = make();
  const inv = new HookInvoker();
  const runner = runnerFor(store, inv);
  const { projectId, w1 } = await seeded(store);
  let released!: () => void;
  const g2 = new Promise<void>((r) => { released = r; });
  inv.behavior.set('W1', async () => { await g2; return 'late-result'; });
  const job = await runner.start(req(projectId, w1.id, 'c-a10'));
  await until(() => (inv.calls.some((c) => c.bot.name === 'W1') ? true : undefined), 5000, 'W1 live');
  const stop = runner.cancel(projectId, job.id).catch(() => undefined);
  released(); // provider resolves AFTER the Stop accepted
  await stop;
  await untilTerminal(store, projectId, job.id);
  const { job: done } = await assertSettled(store, projectId, job.id);
  assert.equal(done.state, 'cancelled', 'late provider result cannot resurrect');
  await until(() => (runner.isBusy() === false ? true : undefined), 15000, 'runner idle');
  assert.equal(unhandled.length, 0);
  cleanup(dir);
});
