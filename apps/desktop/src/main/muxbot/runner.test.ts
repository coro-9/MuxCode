// MuxBot runner unit tests (P4): serial pipeline over the real store, a
// stubbed invoker, no coordinator. Covers happy path, user choice, approval
// lifecycle, cancellation, dedupe, and failure propagation.

import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { JsonStore } from '@muse-code-desktop/persistence';
import { MuxBotStore, MUXBOT_BLANK, type MuxBotData } from './store.js';
import { MuxBotRunner } from './runner.js';
import type { BotInvoker, InvokeRequest } from './invoker.js';
import type { MuxBotJob, MuxBotPendingApproval } from '../../muxbot/contracts.js';

function make() {
  const dir = mkdtempSync(join(tmpdir(), 'muxbot-run-'));
  const inner = new JsonStore<{ version: 1; data: MuxBotData }>(join(dir, 'm.json'), { version: 1, data: MUXBOT_BLANK });
  let n = 0;
  const store = new MuxBotStore(inner, { id: () => `id${(++n).toString(36).padStart(6, '0')}` });
  return { store, dir };
}

/** Stub invoker: echoes prompts, supports delta/tool/approval hooks, and
 * lets the test block on a decision promise. */
class StubInvoker {
  calls: InvokeRequest[] = [];
  private waiters = new Map<string, () => void>();
  failWith: { code: string; message: string } | null = null;
  /** Bot name that fails on every invocation — simulates a dead seat. */
  failFor: string | null = null;
  emitApproval: MuxBotPendingApproval | null = null;
  /** Bot name whose FIRST invocation blocks until cancel() — simulates a
   * slow seat that a Studio stop/bot-stop interrupts mid-flight. Later
   * invocations for the same seat run normally. */
  blockFor: string | null = null;
  private cancelled = new Set<string>();
  private blockedOnce = new Set<string>();
  private releaseAll = false;

  async invoke(req: InvokeRequest) {
    this.calls.push(req);
    req.hooks.onDelta?.('chunk ');
    if (this.emitApproval) {
      req.hooks.onApproval?.(this.emitApproval);
      await new Promise<void>((resolve) => this.waiters.set(req.invocationId, resolve));
      req.hooks.onApprovalResolved?.(this.emitApproval.approvalId);
    }
    if (req.bot.name === this.blockFor && !this.blockedOnce.has(req.bot.name)) {
      this.blockedOnce.add(req.bot.name);
      // A cancel that lands between markStep('running') and this invoke must
      // still resolve the invocation — check before registering the waiter.
      if (!this.cancelled.has(req.invocationId) && !this.releaseAll)
        await new Promise<void>((resolve) => this.waiters.set(req.invocationId, resolve));
      if (this.cancelled.has(req.invocationId))
        return { text: '', stopped: true, providerSessionId: null, providerRunId: null };
    }
    if (req.bot.name === this.failFor) {
      const { MuxBotInvokeError } = await import('./invoker.js');
      throw new MuxBotInvokeError('transport', 'engine returned INVALID_TEXT');
    }
    if (this.failWith) {
      const { MuxBotInvokeError } = await import('./invoker.js');
      throw new MuxBotInvokeError(this.failWith.code, this.failWith.message);
    }
    if (this.planText !== null && req.bot.name === this.planBotName && !this.planEmitted) {
      this.planEmitted = true;
      return { text: this.planText, stopped: false, providerSessionId: 'sess1', providerRunId: 'run1' };
    }
    return { text: `done:${req.bot.name}`, stopped: false, providerSessionId: 'sess1', providerRunId: 'run1' };
  }
  /** Manager DispatchPlan JSON returned by `planBotName`'s first invocation —
   * required now that a malformed plan fails closed (R3-F01). */
  planText: string | null = null;
  planBotName = 'Morgan';
  private planEmitted = false;
  async cancel(invocationId?: string) {
    if (invocationId !== undefined) this.cancelled.add(invocationId);
    else this.releaseAll = true;
    for (const release of this.waiters.values()) release();
  }
  async decide(invocationId: string, _approvalId: string, _choice: string) {
    this.waiters.get(invocationId)?.();
  }
  async preflight(_bot: InvokeRequest['bot']) {}
}

const TERMINAL = new Set(['completed', 'failed', 'cancelled', 'interrupted', 'outcome-unknown']);
async function untilDone(store: MuxBotStore, projectId: string, jobId: string, ms = 5000, terminalOnly = false): Promise<MuxBotJob> {
  const end = Date.now() + ms;
  for (;;) {
    const { job } = await store.getJob(projectId, jobId);
    if (TERMINAL.has(job.state)) return job;
    if (!terminalOnly && (job.state === 'waiting-user' || job.state === 'waiting-approval')) return job;
    if (Date.now() > end) throw new Error(`timeout waiting; state=${job.state}`);
    await new Promise((r) => setTimeout(r, 15));
  }
}
const untilTerminal = (s: MuxBotStore, p: string, j: string) => untilDone(s, p, j, 5000, true);

function runnerFor(store: MuxBotStore, invoker: StubInvoker) {
  return new MuxBotRunner({
    store,
    invoker: invoker as unknown as BotInvoker,
    coordinator: null,
    workspace: { projectPathFor: async () => { throw new Error('no workspace'); } },
    emit: () => {},
    id: (() => { let n = 0; return () => `job${(++n).toString(36)}`; })(),
  });
}

async function seeded(store: MuxBotStore) {
  const d = await store.createProject({ requestId: 'r1', name: 'P', templateId: 'coding' });
  const work = d.offices.find((o) => o.type === 'work')!;
  const mgmt = d.offices.find((o) => o.type === 'management')!;
  await store.assignBot({ projectId: d.project.id, officeId: work.id, slotKey: 'worker-1', name: 'W1', engineKind: 'local' });
  await store.assignBot({ projectId: d.project.id, officeId: work.id, slotKey: 'supervisor', name: 'Sup', engineKind: 'local' });
  const detail = await store.projectDetail(d.project.id);
  return { detail, work, mgmt, bots: detail.bots };
}

test('direct-bot task completes end to end with durable artifacts', async () => {
  const { store, dir } = make();
  const invoker = new StubInvoker();
  const runner = runnerFor(store, invoker);
  const { detail, bots } = await seeded(store);
  const worker = bots.find((b) => b.roleId === 'worker')!;
  const job = await runner.start({
    projectId: detail.project.id, clientRequestId: 'c1', objective: 'Say hi',
    targetMode: 'bot', targetOfficeId: null, targetBotId: worker.id, selectedWorkerIds: [], advisorIds: [],
  });
  const done = await untilDone(store, detail.project.id, job.id);
  assert.equal(done.state, 'completed');
  assert.equal(done.usage.invocations, 1);
  assert.equal(invoker.calls.length, 1);
  const step = done.route.find((s) => s.stage === 'execute')!;
  assert.equal(step.status, 'completed');
  assert.ok(done.results[step.stepId].summary.includes('done:W1'));
  const invs = await store.projectDetail(detail.project.id);
  const inv = invs.invocations.find((i) => i.jobId === job.id)!;
  assert.equal(inv.status, 'completed');
  assert.equal(inv.providerSessionId, 'sess1');
  // The runner can still be writing the post-terminal activity row when the
  // test observes the terminal state — retry the cleanup (Windows ENOTEMPTY).
  rmSync(dir, { recursive: true, force: true, maxRetries: 60, retryDelay: 100 });
});

test('dedupe: same clientRequestId returns the same job', async () => {
  const { store, dir } = make();
  const runner = runnerFor(store, new StubInvoker());
  const { detail, bots } = await seeded(store);
  const worker = bots.find((b) => b.roleId === 'worker')!;
  const req = { projectId: detail.project.id, clientRequestId: 'same', objective: 'x', targetMode: 'bot' as const, targetOfficeId: null, targetBotId: worker.id, selectedWorkerIds: [], advisorIds: [] };
  const a = await runner.start(req);
  const b = await runner.start(req);
  assert.equal(a.id, b.id);
  await untilDone(store, detail.project.id, a.id);
  // The runner can still be writing the post-terminal activity row when the
  // test observes the terminal state — retry the cleanup (Windows ENOTEMPTY).
  rmSync(dir, { recursive: true, force: true, maxRetries: 60, retryDelay: 100 });
});

test('office task runs the supervisor→worker→supervisor pipeline serially', async () => {
  const { store, dir } = make();
  const invoker = new StubInvoker();
  const runner = runnerFor(store, invoker);
  const { detail, work } = await seeded(store);
  const job = await runner.start({
    projectId: detail.project.id, clientRequestId: 'c2', objective: 'Fix it',
    targetMode: 'office', targetOfficeId: work.id, targetBotId: null, selectedWorkerIds: [], advisorIds: [],
  });
  const done = await untilDone(store, detail.project.id, job.id);
  assert.equal(done.state, 'completed');
  // brief → execute → aggregate all run on the same office's seats.
  const engines = invoker.calls.map((c) => c.bot.roleId);
  assert.deepEqual(engines, ['supervisor', 'worker', 'supervisor']);
  const stages = done.route.map((s) => s.stage);
  assert.deepEqual(stages, ['brief', 'handoff', 'execute', 'result', 'aggregate']);
  // The runner can still be writing the post-terminal activity row when the
  // test observes the terminal state — retry the cleanup (Windows ENOTEMPTY).
  rmSync(dir, { recursive: true, force: true, maxRetries: 60, retryDelay: 100 });
});

test('Studio run visits EVERY enabled work office sequentially, then completes', async () => {
  const { store, dir } = make();
  const invoker = new StubInvoker();
  const runner = runnerFor(store, invoker);
  const { detail } = await seeded(store);
  // Second work office joins the Studio run — no office choice is ever asked.
  await store.createOffice({ projectId: detail.project.id, type: 'work', name: 'Ops' });
  const d2 = await store.projectDetail(detail.project.id);
  const ops = d2.offices.find((o) => o.name === 'Ops')!;
  await store.assignBot({ projectId: detail.project.id, officeId: ops.id, slotKey: 'worker-1', name: 'OpsW', engineKind: 'local' });
  const job = await runner.start({
    projectId: detail.project.id, clientRequestId: 'c3', objective: 'Pick me',
    targetMode: 'team', targetOfficeId: null, targetBotId: null, selectedWorkerIds: [], advisorIds: [],
  });
  const done = await untilTerminal(store, detail.project.id, job.id);
  assert.equal(done.state, 'completed');
  // Both offices' workers ran in office order — no waiting, no choice step.
  const executed = invoker.calls.filter((c) => c.bot.roleId === 'worker').map((c) => c.bot.name);
  assert.deepEqual(executed, ['W1', 'OpsW']);
  assert.ok(!done.route.some((s) => s.choiceKey));
  assert.ok(!done.route.some((s) => s.kind === 'jev-choice'));
  // The runner can still be writing the post-terminal activity row when the
  // test observes the terminal state — retry the cleanup (Windows ENOTEMPTY).
  rmSync(dir, { recursive: true, force: true, maxRetries: 60, retryDelay: 100 });
});

test('one live Studio run per project: a second Run returns the running job', async () => {
  const { store, dir } = make();
  const invoker = new StubInvoker();
  invoker.blockFor = 'Sup';
  const runner = runnerFor(store, invoker);
  const { detail } = await seeded(store);
  const first = await runner.start({
    projectId: detail.project.id, clientRequestId: 'c-a', objective: 'First',
    targetMode: 'team', targetOfficeId: null, targetBotId: null, selectedWorkerIds: [], advisorIds: [],
  });
  // Wait until the Studio is provably in-flight (supervisor invocation live).
  const end = Date.now() + 5000;
  for (;;) {
    const { job } = await store.getJob(detail.project.id, first.id);
    if (job.state === 'running' && job.activeInvocationId !== null) break;
    if (Date.now() > end) throw new Error('studio did not reach running');
    await new Promise((r) => setTimeout(r, 15));
  }
  const second = await runner.start({
    projectId: detail.project.id, clientRequestId: 'c-b', objective: 'Second',
    targetMode: 'team', targetOfficeId: null, targetBotId: null, selectedWorkerIds: [], advisorIds: [],
  });
  assert.equal(second.id, first.id, 'second Studio Run must return the live job');
  await runner.cancel(detail.project.id, first.id);
  await untilTerminal(store, detail.project.id, first.id);
  await new Promise((r) => setTimeout(r, 120));
  rmSync(dir, { recursive: true, force: true, maxRetries: 120, retryDelay: 150 });
});

test('botStop cancels ONLY the in-flight invocation; the Studio continues', async () => {
  const { store, dir } = make();
  const invoker = new StubInvoker();
  invoker.blockFor = 'W1';
  const runner = runnerFor(store, invoker);
  const { detail, work, bots } = await seeded(store);
  const worker = bots.find((b) => b.name === 'W1')!;
  // A second worker gives the Studio somewhere to continue after the stop.
  await store.assignBot({ projectId: detail.project.id, officeId: work.id, slotKey: 'worker-2', name: 'W2', engineKind: 'local' });
  const job = await runner.start({
    projectId: detail.project.id, clientRequestId: 'c-stop', objective: 'Run around the stop',
    targetMode: 'office', targetOfficeId: work.id, targetBotId: null, selectedWorkerIds: [], advisorIds: [],
  });
  // Wait for W1's invocation to be the live one, then stop its seat.
  const end = Date.now() + 5000;
  for (;;) {
    const { job: j } = await store.getJob(detail.project.id, job.id);
    const liveInv = j.activeInvocationId !== null
      ? (await store.projectDetail(detail.project.id)).invocations.find((i) => i.id === j.activeInvocationId)
      : undefined;
    if (liveInv?.botId === worker.id && liveInv.status === 'running') break;
    if (Date.now() > end) throw new Error('W1 invocation never went live');
    await new Promise((r) => setTimeout(r, 15));
  }
  await runner.stopBot(detail.project.id, worker.id);
  const done = await untilTerminal(store, detail.project.id, job.id);
  // Job completes: W1's step is skipped, W2 + aggregate still ran.
  assert.equal(done.state, 'completed');
  const w1step = done.route.find((s) => s.botId === worker.id && s.stage === 'execute')!;
  assert.equal(w1step.status, 'skipped');
  const names = invoker.calls.map((c) => c.bot.name);
  assert.ok(names.includes('W2'), 'W2 still executed');
  const w1inv = (await store.projectDetail(detail.project.id)).invocations.find((i) => i.botId === worker.id)!;
  assert.equal(w1inv.status, 'cancelled');
  rmSync(dir, { recursive: true, force: true, maxRetries: 60, retryDelay: 100 });
});

test('bot disabled mid-run is bypassed on every future step', async () => {
  const { store, dir } = make();
  const invoker = new StubInvoker();
  invoker.blockFor = 'Sup';
  const runner = runnerFor(store, invoker);
  const { detail, work, bots } = await seeded(store);
  const worker = bots.find((b) => b.name === 'W1')!;
  const job = await runner.start({
    projectId: detail.project.id, clientRequestId: 'c-dis', objective: 'Disable mid-run',
    targetMode: 'office', targetOfficeId: work.id, targetBotId: null, selectedWorkerIds: [], advisorIds: [],
  });
  const end = Date.now() + 5000;
  for (;;) {
    const { job: j } = await store.getJob(detail.project.id, job.id);
    if (j.state === 'running' && j.activeInvocationId !== null) break;
    if (Date.now() > end) throw new Error('supervisor invocation never went live');
    await new Promise((r) => setTimeout(r, 15));
  }
  await store.updateBot({ projectId: detail.project.id, botId: worker.id, enabled: false });
  await invoker.cancel(); // release the supervisor; workers are evaluated live
  const done = await untilTerminal(store, detail.project.id, job.id);
  assert.equal(done.state, 'completed');
  const wstep = done.route.find((s) => s.botId === worker.id && s.stage === 'execute')!;
  assert.equal(wstep.status, 'skipped');
  assert.ok(!invoker.calls.some((c) => c.bot.name === 'W1'), 'disabled worker must not be invoked');
  rmSync(dir, { recursive: true, force: true, maxRetries: 60, retryDelay: 100 });
});

test('Studio advisor failure skips only that seat; the run completes', async () => {
  const { store, dir } = make();
  const invoker = new StubInvoker();
  invoker.failFor = 'Adv';
  const runner = runnerFor(store, invoker);
  const { detail, mgmt } = await seeded(store);
  await store.assignBot({ projectId: detail.project.id, officeId: mgmt.id, slotKey: 'manager', name: 'M', engineKind: 'local' });
  await store.assignBot({ projectId: detail.project.id, officeId: mgmt.id, slotKey: 'meeting-1', name: 'Adv', engineKind: 'local' });
  const job = await runner.start({
    projectId: detail.project.id, clientRequestId: 'c-adv', objective: 'Advise then work',
    targetMode: 'team', targetOfficeId: null, targetBotId: null, selectedWorkerIds: [], advisorIds: [],
  });
  const done = await untilTerminal(store, detail.project.id, job.id);
  // Optional participant failure: advise step failed, the Studio continued.
  assert.equal(done.state, 'completed');
  const advise = done.route.find((s) => s.stage === 'advise')!;
  assert.equal(advise.status, 'failed');
  assert.deepEqual(invoker.calls.map((c) => c.bot.name), ['Adv', 'M', 'Sup', 'W1', 'Sup', 'M']);
  rmSync(dir, { recursive: true, force: true, maxRetries: 60, retryDelay: 100 });
});

test('worker failure skips the seat; aggregate still reports actuals', async () => {
  const { store, dir } = make();
  const invoker = new StubInvoker();
  invoker.failFor = 'W1';
  const runner = runnerFor(store, invoker);
  const { detail, work, bots } = await seeded(store);
  await store.assignBot({ projectId: detail.project.id, officeId: work.id, slotKey: 'worker-2', name: 'W2', engineKind: 'local' });
  const w1 = bots.find((b) => b.name === 'W1')!;
  const job = await runner.start({
    projectId: detail.project.id, clientRequestId: 'c-wfail', objective: 'Two workers, one dies',
    targetMode: 'office', targetOfficeId: work.id, targetBotId: null, selectedWorkerIds: [], advisorIds: [],
  });
  const done = await untilTerminal(store, detail.project.id, job.id);
  assert.equal(done.state, 'completed');
  assert.equal(done.route.find((s) => s.botId === w1.id)!.status, 'failed');
  const names = invoker.calls.map((c) => c.bot.name);
  assert.deepEqual(names, ['Sup', 'W1', 'W2', 'Sup']);
  rmSync(dir, { recursive: true, force: true, maxRetries: 60, retryDelay: 100 });
});

test('manager failure fails the Studio closed', async () => {
  const { store, dir } = make();
  const invoker = new StubInvoker();
  invoker.failFor = 'M';
  const runner = runnerFor(store, invoker);
  const { detail, mgmt } = await seeded(store);
  await store.assignBot({ projectId: detail.project.id, officeId: mgmt.id, slotKey: 'manager', name: 'M', engineKind: 'local' });
  const job = await runner.start({
    projectId: detail.project.id, clientRequestId: 'c-mfail', objective: 'Manager dies',
    targetMode: 'team', targetOfficeId: null, targetBotId: null, selectedWorkerIds: [], advisorIds: [],
  });
  const done = await untilTerminal(store, detail.project.id, job.id);
  assert.equal(done.state, 'failed');
  assert.equal(done.route.find((s) => s.stage === 'plan')!.status, 'failed');
  assert.ok(done.route.every((s) => s.status !== 'running'));
  rmSync(dir, { recursive: true, force: true, maxRetries: 60, retryDelay: 100 });
});

test('single-participant job fails closed on invocation failure', async () => {
  const { store, dir } = make();
  const invoker = new StubInvoker();
  invoker.failFor = 'W1';
  const runner = runnerFor(store, invoker);
  const { detail, bots } = await seeded(store);
  const worker = bots.find((b) => b.name === 'W1')!;
  const job = await runner.start({
    projectId: detail.project.id, clientRequestId: 'c-bfail', objective: 'Only seat dies',
    targetMode: 'bot', targetOfficeId: null, targetBotId: worker.id, selectedWorkerIds: [], advisorIds: [],
  });
  const done = await untilTerminal(store, detail.project.id, job.id);
  assert.equal(done.state, 'failed');
  rmSync(dir, { recursive: true, force: true, maxRetries: 60, retryDelay: 100 });
});

/** Stub coordinator port: answers each dispatch choice from a scripted
 * picker or throws — exercises both the real assignment and the Manager
 * preferred fallback without HTTP. */
class StubCoordinator {
  calls: { question: string; options: readonly { id: string }[] }[] = [];
  picker: (call: number, options: readonly { id: string }[]) => string = (_c, o) => o[0].id;
  throws = false;
  async choose(input: { objective: string; question: string; options: readonly { id: string; label: string; description: string }[] }) {
    this.calls.push(input);
    if (this.throws) throw new Error('jev unavailable');
    const choice = this.picker(this.calls.length, input.options);
    if (!input.options.some((o) => o.id === choice)) throw new Error('invalid-response');
    return { choice, confidence: 0.91, model: 'jev', latencyMs: 4, inputTokens: null, outputTokens: null };
  }
}

async function seededDispatch(store: MuxBotStore) {
  const d = await store.createProject({ requestId: 'rd', name: 'DP', templateId: 'coding' });
  const mgmt = d.offices.find((o) => o.type === 'management')!;
  const impl = d.offices.find((o) => o.type === 'work')!;
  await store.updateOffice({ projectId: d.project.id, officeId: impl.id, name: 'Implementation' });
  const d2 = await store.createOffice({ projectId: d.project.id, type: 'work', name: 'Verification' });
  const verif = d2.offices.find((o) => o.name === 'Verification')!;
  await store.assignBot({ projectId: d.project.id, officeId: mgmt.id, slotKey: 'manager', name: 'Morgan', engineKind: 'local' });
  await store.assignBot({ projectId: d.project.id, officeId: mgmt.id, slotKey: 'meeting-1', name: 'Scout', engineKind: 'local' });
  await store.assignBot({ projectId: d.project.id, officeId: mgmt.id, slotKey: 'coordinator', name: 'Relay', engineKind: 'coordinator' });
  await store.assignBot({ projectId: d.project.id, officeId: impl.id, slotKey: 'worker-1', name: 'Patch', engineKind: 'local' });
  await store.assignBot({ projectId: d.project.id, officeId: verif.id, slotKey: 'worker-1', name: 'Kit', engineKind: 'local' });
  await store.linkCreate({ projectId: d.project.id, fromOfficeId: impl.id, toOfficeId: verif.id });
  return { projectId: d.project.id, mgmt, impl, verif };
}

function runnerWithCoordinator(store: MuxBotStore, invoker: StubInvoker, coordinator: StubCoordinator | null) {
  return new MuxBotRunner({
    store,
    invoker: invoker as unknown as BotInvoker,
    coordinator: coordinator as never,
    workspace: { projectPathFor: async () => { throw new Error('no workspace'); } },
    emit: () => {},
    id: (() => { let n = 0; return () => `job${(++n).toString(36)}`; })(),
  });
}

test('dispatch route: Jev assigns each packet, tails execute in dependency order, link relay rides', async () => {
  const { store, dir } = make();
  const invoker = new StubInvoker();
  const coordinator = new StubCoordinator();
  // First packet → first option (Implementation), second → second (Verification).
  coordinator.picker = (n, o) => o[(n - 1) % o.length].id;
  const runner = runnerWithCoordinator(store, invoker, coordinator);
  const { projectId, impl, verif } = await seededDispatch(store);
  // A real Manager plan — R3-F01 fails closed on anything else.
  invoker.planText = JSON.stringify({
    packets: [
      { taskId: 'p-impl', title: 'Implement', instructions: 'Impl work.', allowedOfficeIds: [impl.id, verif.id], preferredOfficeId: impl.id, required: true, dependsOnTaskIds: [], completionCriteria: [] },
      { taskId: 'p-verif', title: 'Verify', instructions: 'Verify work.', allowedOfficeIds: [impl.id, verif.id], preferredOfficeId: verif.id, required: true, dependsOnTaskIds: ['p-impl'], completionCriteria: [] },
    ],
  });
  const job = await runner.start({
    projectId, clientRequestId: 'cd1', objective: 'Two packets',
    targetMode: 'team', targetOfficeId: null, targetBotId: null, selectedWorkerIds: [], advisorIds: [],
  });
  const done = await untilTerminal(store, projectId, job.id);
  assert.equal(done.state, 'completed');
  assert.equal(coordinator.calls.length, 2, 'one bounded Jev call per packet');
  // Manager-first order: advisor → plan → dispatch → execute → execute → summarize.
  assert.deepEqual(invoker.calls.map((c) => c.bot.name), ['Scout', 'Morgan', 'Patch', 'Kit', 'Morgan']);
  const packets = done.route.filter((s) => s.kind === 'jev-choice');
  assert.equal(packets[0].resolvedId, impl.id);
  assert.equal(packets[1].resolvedId, verif.id);
  assert.equal(done.usage.jevDecisions, 2);
  // The handoff link between the assigned offices became a code relay step.
  const linkStep = done.route.find((s) => s.linkId !== undefined);
  assert.ok(linkStep, 'explicit office link handoff recorded');
  assert.equal(linkStep.kind, 'relay');
  rmSync(dir, { recursive: true, force: true, maxRetries: 60, retryDelay: 100 });
});

test('dispatch fallback: a dead coordinator assigns the Manager preferred offices, never asks the user', async () => {
  const { store, dir } = make();
  const invoker = new StubInvoker();
  const coordinator = new StubCoordinator();
  coordinator.throws = true;
  const runner = runnerWithCoordinator(store, invoker, coordinator);
  const { projectId, impl, verif } = await seededDispatch(store);
  invoker.planText = JSON.stringify({
    packets: [
      { taskId: 'p-impl', title: 'Implement', instructions: 'Impl work.', allowedOfficeIds: [impl.id, verif.id], preferredOfficeId: impl.id, required: true, dependsOnTaskIds: [], completionCriteria: [] },
      { taskId: 'p-verif', title: 'Verify', instructions: 'Verify work.', allowedOfficeIds: [impl.id, verif.id], preferredOfficeId: verif.id, required: true, dependsOnTaskIds: ['p-impl'], completionCriteria: [] },
    ],
  });
  const job = await runner.start({
    projectId, clientRequestId: 'cd2', objective: 'Two packets',
    targetMode: 'team', targetOfficeId: null, targetBotId: null, selectedWorkerIds: [], advisorIds: [],
  });
  const done = await untilTerminal(store, projectId, job.id);
  assert.equal(done.state, 'completed');
  const packets = done.route.filter((s) => s.kind === 'jev-choice');
  assert.equal(packets[0].resolvedId, impl.id, 'preferred office on Jev failure');
  assert.equal(packets[1].resolvedId, verif.id);
  assert.equal(done.usage.jevDecisions, 0, 'no Jev decision counted on failure');
  assert.equal(done.pendingUser, null, 'user was never asked');
  const events = await store.listActivity(projectId, job.id);
  assert.equal(events.filter((e) => e.payload.action === 'dispatch-fallback').length, 2);
  rmSync(dir, { recursive: true, force: true, maxRetries: 60, retryDelay: 100 });
});

test('packets stay within the local engine budget for large artifacts', async () => {
  const { store, dir } = make();
  const invoker = new StubInvoker();
  const runner = runnerFor(store, invoker);
  const { detail, bots } = await seeded(store);
  const worker = bots.find((b) => b.roleId === 'worker')!;
  const artifact = await store.artifactPut({
    projectId: detail.project.id,
    name: 'Huge brief',
    content: 'FULL-BRIEF '.repeat(4000), // ~44KB — beyond the local 12k transport
  });
  const job = await runner.start({
    projectId: detail.project.id, clientRequestId: 'c-big', objective: 'short',
    instructionArtifactId: artifact.id,
    targetMode: 'bot', targetOfficeId: null, targetBotId: worker.id, selectedWorkerIds: [], advisorIds: [],
  });
  const done = await untilDone(store, detail.project.id, job.id);
  assert.equal(done.state, 'completed');
  assert.ok(invoker.calls[0].prompt.length <= 11500, `packet ${invoker.calls[0].prompt.length} exceeds local budget`);
  assert.ok(invoker.calls[0].prompt.includes('bounded to packet budget'), 'honest truncation marker present');
  rmSync(dir, { recursive: true, force: true, maxRetries: 60, retryDelay: 100 });
});

test('instruction artifact content becomes the task objective in packets', async () => {
  const { store, dir } = make();
  const invoker = new StubInvoker();
  const runner = runnerFor(store, invoker);
  const { detail, bots } = await seeded(store);
  const worker = bots.find((b) => b.roleId === 'worker')!;
  const artifact = await store.artifactPut({
    projectId: detail.project.id,
    name: 'Long brief',
    content: 'FULL-MULTILINE-INSTRUCTION-BODY',
  });
  const job = await runner.start({
    projectId: detail.project.id, clientRequestId: 'c-art', objective: 'short summary',
    instructionArtifactId: artifact.id,
    targetMode: 'bot', targetOfficeId: null, targetBotId: worker.id, selectedWorkerIds: [], advisorIds: [],
  });
  const done = await untilDone(store, detail.project.id, job.id);
  assert.equal(done.state, 'completed');
  assert.equal(done.instructionArtifactId, artifact.id);
  assert.ok(invoker.calls[0].prompt.includes('FULL-MULTILINE-INSTRUCTION-BODY'), 'packet carries the artifact body');
  assert.ok(!invoker.calls[0].prompt.includes('short summary'), 'inline objective is replaced, not appended');
  rmSync(dir, { recursive: true, force: true, maxRetries: 60, retryDelay: 100 });
});

test('approval pauses the job; decide resumes it', async () => {
  const { store, dir } = make();
  const invoker = new StubInvoker();
  invoker.emitApproval = {
    approvalId: 'ap1',
    title: 'Run command?',
    detail: 'npm test',
    choices: [
      { id: 'approve', label: 'Approve' },
      { id: 'deny', label: 'Deny' },
    ],
    at: new Date().toISOString(),
  };
  const runner = runnerFor(store, invoker);
  const { detail, bots } = await seeded(store);
  const worker = bots.find((b) => b.roleId === 'worker')!;
  const job = await runner.start({
    projectId: detail.project.id, clientRequestId: 'c4', objective: 'Needs approval',
    targetMode: 'bot', targetOfficeId: null, targetBotId: worker.id, selectedWorkerIds: [], advisorIds: [],
  });
  const waiting = await untilDone(store, detail.project.id, job.id);
  assert.equal(waiting.state, 'waiting-approval');
  const inv = (await store.projectDetail(detail.project.id)).invocations.find((i) => i.jobId === job.id)!;
  assert.equal(inv.status, 'waiting-approval');
  await runner.decide(detail.project.id, job.id, inv.id, 'ap1', 'approve');
  const done = await untilTerminal(store, detail.project.id, job.id);
  assert.equal(done.state, 'completed');
  // The runner can still be writing the post-terminal activity row when the
  // test observes the terminal state — retry the cleanup (Windows ENOTEMPTY).
  rmSync(dir, { recursive: true, force: true, maxRetries: 60, retryDelay: 100 });
});

test('cancel while waiting for an approval ends cancelled', async () => {
  const { store, dir } = make();
  const invoker = new StubInvoker();
  invoker.emitApproval = {
    approvalId: 'apx', title: 'Allow?', detail: 'cmd', at: new Date().toISOString(),
    choices: [{ id: 'approve', label: 'Approve' }, { id: 'deny', label: 'Deny' }],
  };
  const runner = runnerFor(store, invoker);
  const { detail, bots } = await seeded(store);
  const worker = bots.find((b) => b.roleId === 'worker')!;
  const job = await runner.start({
    projectId: detail.project.id, clientRequestId: 'c5', objective: 'Cancellable',
    targetMode: 'bot', targetOfficeId: null, targetBotId: worker.id, selectedWorkerIds: [], advisorIds: [],
  });
  const waiting = await untilDone(store, detail.project.id, job.id);
  assert.equal(waiting.state, 'waiting-approval');
  await runner.cancel(detail.project.id, job.id);
  // cancel() returns while the loop unwinds; poll for the terminal state.
  const end = await untilTerminal(store, detail.project.id, job.id);
  assert.equal(end.state, 'cancelled');
  // The runner can still be writing the post-terminal activity row when the
  // test observes the terminal state — retry the cleanup (Windows ENOTEMPTY).
  rmSync(dir, { recursive: true, force: true, maxRetries: 60, retryDelay: 100 });
});

test('invoker failure lands the job in failed with the error code', async () => {
  const { store, dir } = make();
  const invoker = new StubInvoker();
  invoker.failWith = { code: 'auth-required', message: 'not connected' };
  const runner = runnerFor(store, invoker);
  const { detail, bots } = await seeded(store);
  const worker = bots.find((b) => b.roleId === 'worker')!;
  const job = await runner.start({
    projectId: detail.project.id, clientRequestId: 'c6', objective: 'Will fail',
    targetMode: 'bot', targetOfficeId: null, targetBotId: worker.id, selectedWorkerIds: [], advisorIds: [],
  });
  const done = await untilDone(store, detail.project.id, job.id);
  assert.equal(done.state, 'failed');
  assert.equal(done.error?.code, 'auth-required');
  // The runner can still be writing the post-terminal activity row when the
  // test observes the terminal state — retry the cleanup (Windows ENOTEMPTY).
  rmSync(dir, { recursive: true, force: true, maxRetries: 60, retryDelay: 100 });
});
