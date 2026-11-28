// R2-01 regression — DispatchPlan dependsOnTaskIds must be an EXECUTION
// fence, not ordering metadata. Astra Round-2: with A disabled and
// B.dependsOnTaskIds=[A], B still executed.
// Laws under test: a packet never invokes while a declared prerequisite
// lacks a completed execute step (even when the prerequisite is optional);
// cycles and unknown dependency ids reject the plan before execution; the
// final Manager synthesis is withheld while a required dependency chain is
// unresolved.

import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { JsonStore } from '@muse-code-desktop/persistence';
import { MuxBotStore, MUXBOT_BLANK, type MuxBotData } from './store.js';
import { MuxBotRunner } from './runner.js';
import type { BotInvoker, InvokeRequest } from './invoker.js';
import type { MuxBotJob } from '../../muxbot/contracts.js';

function make() {
  const dir = mkdtempSync(join(tmpdir(), 'muxbot-dep-'));
  const inner = new JsonStore<{ version: 1; data: MuxBotData }>(join(dir, 'm.json'), { version: 1, data: MUXBOT_BLANK });
  let n = 0;
  const store = new MuxBotStore(inner, { id: () => `id${(++n).toString(36).padStart(6, '0')}` });
  return { store, dir };
}

class PlanInvoker {
  calls: InvokeRequest[] = [];
  planText = '';
  /** Bot names whose invoke() throws — deterministic seat failure. */
  failFor = new Set<string>();
  /** Seat-stop hook: stopBot fires mid-invoke, the turn reports stopped. */
  stopBotFor: { name: string; runner: MuxBotRunner; projectId: string; botId: string } | null = null;
  async invoke(req: InvokeRequest) {
    if (this.failFor.has(req.bot.name)) {
      this.calls.push(req);
      throw new Error(`${req.bot.name} transport failure`);
    }
    this.calls.push(req);
    if (this.stopBotFor !== null && req.bot.name === this.stopBotFor.name) {
      const s = this.stopBotFor;
      this.stopBotFor = null;
      await s.runner.stopBot(s.projectId, s.botId);
      return { text: 'partial-cancel', stopped: true, providerSessionId: null, providerRunId: null };
    }
    const text = req.bot.slotKey === 'manager' && req.bot.name === 'Morgan' && this.planText !== '' && this.calls.filter((c) => c.bot.name === 'Morgan').length === 1
      ? this.planText
      : `done:${req.bot.name}`;
    return { text, stopped: false, providerSessionId: null, providerRunId: null };
  }
  async cancel() {}
  async decide() {}
  async preflight() {}
}

class ScriptCoordinator {
  calls: { question: string; options: readonly { id: string }[] }[] = [];
  answers: string[] = [];
  /** Deterministic Jev outage — every choose() throws. */
  throwAll = false;
  async choose(input: { question: string; options: readonly { id: string; label: string; description: string }[] }) {
    this.calls.push(input);
    if (this.throwAll) throw new Error('decision service unavailable');
    return { choice: this.answers[this.calls.length - 1] ?? input.options[0].id, confidence: 0.9, model: 'jev', latencyMs: 1, inputTokens: null, outputTokens: null };
  }
}

const TERMINAL = new Set(['completed', 'failed', 'cancelled', 'interrupted', 'outcome-unknown']);
async function untilTerminal(store: MuxBotStore, p: string, j: string): Promise<MuxBotJob> {
  const end = Date.now() + 8000;
  for (;;) {
    const { job } = await store.getJob(p, j);
    if (TERMINAL.has(job.state)) {
      // Terminal state is published before the runner's last event writes
      // land — let them settle so teardown never races a deferred flush.
      await new Promise((r) => setTimeout(r, 60));
      return (await store.getJob(p, j)).job;
    }
    if (Date.now() > end) throw new Error(`timeout; state=${job.state}`);
    await new Promise((r) => setTimeout(r, 15));
  }
}

/** Two work offices A(Impl) + B(Verify); Manager + Coordinator seated.
 * `staffA` controls whether office A gets a worker (unstaffable = none). */
async function seeded(store: MuxBotStore, staffA = true) {
  const d = await store.createProject({ requestId: 'rp', name: 'DepCo', templateId: 'coding' });
  const mgmt = d.offices.find((o) => o.type === 'management')!;
  const officeA = d.offices.find((o) => o.type === 'work')!;
  await store.updateOffice({ projectId: d.project.id, officeId: officeA.id, name: 'Implementation' });
  const d2 = await store.createOffice({ projectId: d.project.id, type: 'work', name: 'Verification' });
  const officeB = d2.offices.find((o) => o.name === 'Verification')!;
  await store.assignBot({ projectId: d.project.id, officeId: mgmt.id, slotKey: 'manager', name: 'Morgan', engineKind: 'local' });
  await store.assignBot({ projectId: d.project.id, officeId: mgmt.id, slotKey: 'coordinator', name: 'Relay', engineKind: 'coordinator' });
  if (staffA) await store.assignBot({ projectId: d.project.id, officeId: officeA.id, slotKey: 'worker-1', name: 'Patch', engineKind: 'local' });
  await store.assignBot({ projectId: d.project.id, officeId: officeB.id, slotKey: 'worker-1', name: 'Kit', engineKind: 'local' });
  return { projectId: d.project.id, mgmt, officeA, officeB };
}

function runnerFor(store: MuxBotStore, invoker: PlanInvoker, coordinator: ScriptCoordinator) {
  return new MuxBotRunner({
    store,
    invoker: invoker as unknown as BotInvoker,
    coordinator: coordinator as never,
    workspace: { projectPathFor: async () => { throw new Error('no workspace'); } },
    emit: () => {},
    id: (() => { let n = 0; return () => `job${(++n).toString(36)}`; })(),
  });
}

function plan(packets: unknown[]): string {
  return JSON.stringify({ objective: 'dep test', acceptanceCriteria: [], packets });
}

function pkt(taskId: string, officeId: string, required: boolean, dependsOnTaskIds: string[]) {
  return { taskId, title: `${taskId} packet`, instructions: 'do the work', allowedOfficeIds: [officeId], preferredOfficeId: officeId, required, dependsOnTaskIds, completionCriteria: [] };
}

test('R2-01-A: required B dependsOn unavailable required A — B NEVER executes, job fails dependency-blocked', async () => {
  const { store, dir } = make();
  const invoker = new PlanInvoker();
  const coordinator = new ScriptCoordinator();
  const runner = runnerFor(store, invoker, coordinator);
  const { projectId, officeA, officeB } = await seeded(store, /* staffA */ false);
  invoker.planText = plan([pkt('a-work', officeA.id, true, []), pkt('b-work', officeB.id, true, ['a-work'])]);
  const job = await runner.start({
    projectId, clientRequestId: 'r2a', objective: 'chained packets',
    targetMode: 'team', targetOfficeId: null, targetBotId: null, selectedWorkerIds: [], advisorIds: [],
  });
  const done = await untilTerminal(store, projectId, job.id);
  assert.ok(!invoker.calls.some((c) => c.bot.name === 'Kit'), 'B worker invoked while prerequisite never completed');
  assert.ok(!invoker.calls.some((c) => c.bot.name === 'Patch'), 'A unstaffable — no worker exists');
  assert.equal(done.state, 'failed', 'job must not complete with a blocked required packet');
  assert.equal(done.error?.code, 'dependency-blocked');
  const blocked = (await store.listActivity(projectId, job.id)).find((e) => e.payload.action === 'dependency-blocked');
  assert.ok(blocked, 'dependency-blocked event on record');
  assert.equal(blocked!.payload.taskId, 'b-work');
  // Office Operating Layer: single-office packets are deterministic Manager
  // assignments — no relay-only coordinator model call — and the blocked
  // packet never even reaches an assignment attempt.
  assert.equal(coordinator.calls.length, 0, 'no packet needed a coordinator model call');
  rmSync(dir, { recursive: true, force: true, maxRetries: 60, retryDelay: 100 });
});

test('R2-01-B: OPTIONAL prerequisite still fences — B dependsOn unavailable optional A', async () => {
  const { store, dir } = make();
  const invoker = new PlanInvoker();
  const coordinator = new ScriptCoordinator();
  const runner = runnerFor(store, invoker, coordinator);
  const { projectId, officeA, officeB } = await seeded(store, false);
  invoker.planText = plan([pkt('a-opt', officeA.id, false, []), pkt('b-work', officeB.id, true, ['a-opt'])]);
  const job = await runner.start({
    projectId, clientRequestId: 'r2b', objective: 'optional dep still fences',
    targetMode: 'team', targetOfficeId: null, targetBotId: null, selectedWorkerIds: [], advisorIds: [],
  });
  const done = await untilTerminal(store, projectId, job.id);
  assert.ok(!invoker.calls.some((c) => c.bot.name === 'Kit'), 'dependency edge is mandatory even when the prerequisite is optional');
  assert.equal(done.state, 'failed');
  assert.equal(done.error?.code, 'dependency-blocked');
  rmSync(dir, { recursive: true, force: true, maxRetries: 60, retryDelay: 100 });
});

test('R2-01-C: prerequisite FAILED — dependent packet not invoked', async () => {
  const { store, dir } = make();
  const invoker = new PlanInvoker();
  invoker.failFor.add('Patch'); // A's worker dies mid-run
  const coordinator = new ScriptCoordinator();
  const runner = runnerFor(store, invoker, coordinator);
  const { projectId, officeA, officeB } = await seeded(store);
  invoker.planText = plan([pkt('a-work', officeA.id, true, []), pkt('b-work', officeB.id, true, ['a-work'])]);
  const job = await runner.start({
    projectId, clientRequestId: 'r2c', objective: 'failed prerequisite',
    targetMode: 'team', targetOfficeId: null, targetBotId: null, selectedWorkerIds: [], advisorIds: [],
  });
  const done = await untilTerminal(store, projectId, job.id);
  assert.ok(!invoker.calls.some((c) => c.bot.name === 'Kit'), 'B must not run after A failed');
  assert.equal(done.state, 'failed');
  assert.equal(done.error?.code, 'dependency-blocked');
  const ev = (await store.listActivity(projectId, job.id)).find((e) => e.payload.action === 'dependency-blocked');
  assert.equal(ev?.payload.taskId, 'b-work');
  rmSync(dir, { recursive: true, force: true, maxRetries: 60, retryDelay: 100 });
});

test('R2-01-D: satisfied prerequisite — A runs first, B only after success', async () => {
  const { store, dir } = make();
  const invoker = new PlanInvoker();
  const coordinator = new ScriptCoordinator();
  const runner = runnerFor(store, invoker, coordinator);
  const { projectId, officeA, officeB } = await seeded(store);
  invoker.planText = plan([pkt('a-work', officeA.id, true, []), pkt('b-work', officeB.id, true, ['a-work'])]);
  const job = await runner.start({
    projectId, clientRequestId: 'r2d', objective: 'ordered chain',
    targetMode: 'team', targetOfficeId: null, targetBotId: null, selectedWorkerIds: [], advisorIds: [],
  });
  const done = await untilTerminal(store, projectId, job.id);
  assert.equal(done.state, 'completed');
  const aIdx = invoker.calls.findIndex((c) => c.bot.name === 'Patch');
  const bIdx = invoker.calls.findIndex((c) => c.bot.name === 'Kit');
  assert.ok(aIdx >= 0 && bIdx > aIdx, 'A executed before B');
  // The Manager's final summary DID run — the chain resolved cleanly.
  const summarize = done.route.find((s) => s.stage === 'summarize')!;
  assert.equal(summarize.status, 'completed');
  rmSync(dir, { recursive: true, force: true, maxRetries: 60, retryDelay: 100 });
});

test('R2-01-E / R3-F01-D: dependency cycle fails closed — invalid Manager graph never becomes an executable fallback', async () => {
  const { store, dir } = make();
  const invoker = new PlanInvoker();
  const coordinator = new ScriptCoordinator();
  const runner = runnerFor(store, invoker, coordinator);
  const { projectId, officeA, officeB } = await seeded(store);
  invoker.planText = plan([pkt('a-work', officeA.id, true, ['b-work']), pkt('b-work', officeB.id, true, ['a-work'])]);
  const job = await runner.start({
    projectId, clientRequestId: 'r2e', objective: 'cyclic plan',
    targetMode: 'team', targetOfficeId: null, targetBotId: null, selectedWorkerIds: [], advisorIds: [],
  });
  const done = await untilTerminal(store, projectId, job.id);
  // R3-F01 law: an INVALID Manager dependency graph must fail closed —
  // manager-plan-invalid on record, no worker execution, no synthesis, and
  // no executable fallback graph materialized in its place.
  assert.equal(done.state, 'failed', 'invalid graph must not complete');
  assert.equal(done.error?.code, 'manager-plan-invalid');
  assert.ok(done.dispatchPlan == null, 'no fallback dispatch plan may materialize for an invalid graph');
  assert.ok(!invoker.calls.some((c) => c.bot.name === 'Patch'), 'A worker ran from an invalid graph');
  assert.ok(!invoker.calls.some((c) => c.bot.name === 'Kit'), 'B worker ran from an invalid graph');
  assert.equal(invoker.calls.filter((c) => c.bot.name === 'Morgan').length, 1, 'Manager ran only the plan — no synthesis');
  const ev = (await store.listActivity(projectId, job.id)).find((e) => e.payload.action === 'manager-plan-invalid');
  assert.ok(ev, 'manager-plan-invalid must be recorded');
  assert.match(String(ev!.payload.reason ?? ''), /dependenc|cycle/i, 'rejection reason must name the dependency defect');
  rmSync(dir, { recursive: true, force: true, maxRetries: 60, retryDelay: 100 });
});

test('R2-01-F / R3-F01-E: unknown dependency id fails closed — zero worker execution, zero synthesis', async () => {
  const { store, dir } = make();
  const invoker = new PlanInvoker();
  const coordinator = new ScriptCoordinator();
  const runner = runnerFor(store, invoker, coordinator);
  const { projectId, officeA, officeB } = await seeded(store);
  invoker.planText = plan([pkt('a-work', officeA.id, true, []), pkt('b-work', officeB.id, true, ['ghost-task'])]);
  const job = await runner.start({
    projectId, clientRequestId: 'r2f', objective: 'unknown dep',
    targetMode: 'team', targetOfficeId: null, targetBotId: null, selectedWorkerIds: [], advisorIds: [],
  });
  const done = await untilTerminal(store, projectId, job.id);
  assert.equal(done.state, 'failed');
  assert.equal(done.error?.code, 'manager-plan-invalid');
  assert.ok(done.dispatchPlan == null, 'invalid graph must not produce an executable fallback plan');
  assert.ok(!invoker.calls.some((c) => c.bot.name === 'Patch' || c.bot.name === 'Kit'), 'no worker may execute from an invalid graph');
  assert.equal(invoker.calls.filter((c) => c.bot.name === 'Morgan').length, 1, 'no synthesis invocation');
  const ev = (await store.listActivity(projectId, job.id)).find((e) => e.payload.action === 'manager-plan-invalid');
  assert.ok(ev, 'manager-plan-invalid must be recorded');
  assert.match(String(ev!.payload.reason ?? ''), /dependenc|unknown/i);
  rmSync(dir, { recursive: true, force: true, maxRetries: 60, retryDelay: 100 });
});

/** Two workers in office A (Patch + Bolt) — the multiworker adversarial
 * fixture for R3-F01: a packet's success must require EVERY required
 * worker execution, never "at least one execute completed". */
async function seededMulti(store: MuxBotStore) {
  const d = await store.createProject({ requestId: 'rm', name: 'DepMulti', templateId: 'coding' });
  const mgmt = d.offices.find((o) => o.type === 'management')!;
  const officeA = d.offices.find((o) => o.type === 'work')!;
  await store.updateOffice({ projectId: d.project.id, officeId: officeA.id, name: 'Implementation' });
  const d2 = await store.createOffice({ projectId: d.project.id, type: 'work', name: 'Verification' });
  const officeB = d2.offices.find((o) => o.name === 'Verification')!;
  await store.assignBot({ projectId: d.project.id, officeId: mgmt.id, slotKey: 'manager', name: 'Morgan', engineKind: 'local' });
  await store.assignBot({ projectId: d.project.id, officeId: mgmt.id, slotKey: 'coordinator', name: 'Relay', engineKind: 'coordinator' });
  await store.assignBot({ projectId: d.project.id, officeId: officeA.id, slotKey: 'worker-1', name: 'Patch', engineKind: 'local' });
  await store.assignBot({ projectId: d.project.id, officeId: officeA.id, slotKey: 'worker-2', name: 'Bolt', engineKind: 'local' });
  await store.assignBot({ projectId: d.project.id, officeId: officeB.id, slotKey: 'worker-1', name: 'Kit', engineKind: 'local' });
  return { projectId: d.project.id, mgmt, officeA, officeB };
}

test('R3-F01-A: multiworker PARTIAL failure — A1 succeeds, A2 fails — dependent B + synthesis NEVER run', async () => {
  const { store, dir } = make();
  const invoker = new PlanInvoker();
  invoker.failFor.add('Bolt'); // A2 dies — packet A can only PARTIALLY succeed
  const coordinator = new ScriptCoordinator();
  const runner = runnerFor(store, invoker, coordinator);
  const { projectId, officeA, officeB } = await seededMulti(store);
  invoker.planText = plan([pkt('a-work', officeA.id, true, []), pkt('b-work', officeB.id, true, ['a-work'])]);
  const job = await runner.start({
    projectId, clientRequestId: 'r3a', objective: 'partial packet success',
    targetMode: 'team', targetOfficeId: null, targetBotId: null, selectedWorkerIds: [], advisorIds: [],
  });
  const done = await untilTerminal(store, projectId, job.id);
  assert.ok(invoker.calls.some((c) => c.bot.name === 'Patch'), 'A1 must have run');
  assert.ok(!invoker.calls.some((c) => c.bot.name === 'Kit'), 'B executed while prerequisite packet A only partially succeeded');
  assert.equal(invoker.calls.filter((c) => c.bot.name === 'Morgan').length, 1, 'synthesis must not run on a partial packet');
  assert.equal(done.state, 'failed', 'job must fail closed with a partially-failed required packet');
  assert.equal(done.error?.code, 'dependency-blocked');
  const ev = (await store.listActivity(projectId, job.id)).find((e) => e.payload.action === 'dependency-blocked');
  assert.equal(ev?.payload.taskId, 'b-work');
  rmSync(dir, { recursive: true, force: true, maxRetries: 60, retryDelay: 100 });
});

test('R3-F01-B: multiworker PARTIAL cancellation — A1 succeeds, A2 cancelled — dependent B NEVER runs', async () => {
  const { store, dir } = make();
  const invoker = new PlanInvoker();
  const coordinator = new ScriptCoordinator();
  const runner = runnerFor(store, invoker, coordinator);
  const { projectId, officeA, officeB } = await seededMulti(store);
  invoker.planText = plan([pkt('a-work', officeA.id, true, []), pkt('b-work', officeB.id, true, ['a-work'])]);
  // Cancel Bolt's seat mid-turn: established seat-stop marks the invocation
  // cancelled — the packet loses a REQUIRED worker execution.
  const boltSeat = (await store.projectDetail(projectId)).bots.find((b) => b.name === 'Bolt')!;
  invoker.stopBotFor = { name: 'Bolt', runner: runner as never, projectId, botId: boltSeat.id };
  const job = await runner.start({
    projectId, clientRequestId: 'r3b', objective: 'partial packet cancel',
    targetMode: 'team', targetOfficeId: null, targetBotId: null, selectedWorkerIds: [], advisorIds: [],
  });
  const done = await untilTerminal(store, projectId, job.id);
  assert.ok(invoker.calls.some((c) => c.bot.name === 'Patch'), 'A1 must have run');
  assert.ok(!invoker.calls.some((c) => c.bot.name === 'Kit'), 'B executed while prerequisite packet A was only partially completed');
  assert.equal(invoker.calls.filter((c) => c.bot.name === 'Morgan').length, 1, 'synthesis must not run');
  assert.equal(done.state, 'failed');
  assert.equal(done.error?.code, 'dependency-blocked');
  rmSync(dir, { recursive: true, force: true, maxRetries: 60, retryDelay: 100 });
});

test('R3-F01-C: multiworker FULL success — B runs only after BOTH A workers complete', async () => {
  const { store, dir } = make();
  const invoker = new PlanInvoker();
  const coordinator = new ScriptCoordinator();
  const runner = runnerFor(store, invoker, coordinator);
  const { projectId, officeA, officeB } = await seededMulti(store);
  invoker.planText = plan([pkt('a-work', officeA.id, true, []), pkt('b-work', officeB.id, true, ['a-work'])]);
  const job = await runner.start({
    projectId, clientRequestId: 'r3c', objective: 'full packet success',
    targetMode: 'team', targetOfficeId: null, targetBotId: null, selectedWorkerIds: [], advisorIds: [],
  });
  const done = await untilTerminal(store, projectId, job.id);
  assert.equal(done.state, 'completed');
  const a1 = invoker.calls.findIndex((c) => c.bot.name === 'Patch');
  const a2 = invoker.calls.findIndex((c) => c.bot.name === 'Bolt');
  const bIdx = invoker.calls.findIndex((c) => c.bot.name === 'Kit');
  assert.ok(a1 >= 0 && a2 >= 0 && bIdx > a1 && bIdx > a2, 'B executes only after BOTH required workers succeed');
  rmSync(dir, { recursive: true, force: true, maxRetries: 60, retryDelay: 100 });
});

test('R3-F01-F: VALID graph + coordinator failure — Manager routing fallback still applies, deps still enforced', async () => {
  const { store, dir } = make();
  const invoker = new PlanInvoker();
  const coordinator = new ScriptCoordinator();
  coordinator.throwAll = true; // Jev service down on a VALID plan
  const runner = runnerFor(store, invoker, coordinator);
  const { projectId, officeA, officeB } = await seeded(store);
  // Both packets offer both offices — a real coordinator decision — so the
  // outage exercises the Manager's preferred-office fallback for each.
  const multi = (taskId: string, preferred: string, deps: string[]) => ({ taskId, title: `${taskId} packet`, instructions: 'do the work', allowedOfficeIds: [officeA.id, officeB.id], preferredOfficeId: preferred, required: true, dependsOnTaskIds: deps, completionCriteria: [] });
  invoker.planText = plan([multi('a-work', officeA.id, []), multi('b-work', officeB.id, ['a-work'])]);
  const job = await runner.start({
    projectId, clientRequestId: 'r3f', objective: 'jev outage on valid graph',
    targetMode: 'team', targetOfficeId: null, targetBotId: null, selectedWorkerIds: [], advisorIds: [],
  });
  const done = await untilTerminal(store, projectId, job.id);
  assert.equal(done.state, 'completed', 'valid plan + Jev failure keeps the Manager-approved routing fallback');
  const fb = (await store.listActivity(projectId, job.id)).filter((e) => e.payload.action === 'dispatch-fallback');
  assert.ok(fb.length >= 2, 'each packet fell back to the Manager preferred assignment');
  const aIdx = invoker.calls.findIndex((c) => c.bot.name === 'Patch');
  const bIdx = invoker.calls.findIndex((c) => c.bot.name === 'Kit');
  assert.ok(aIdx >= 0 && bIdx > aIdx, 'dependency order still enforced under fallback');
  rmSync(dir, { recursive: true, force: true, maxRetries: 60, retryDelay: 100 });
});

test('R2-01-G: synthesis withheld while a required dependency chain is unresolved', async () => {
  const { store, dir } = make();
  const invoker = new PlanInvoker();
  const coordinator = new ScriptCoordinator();
  const runner = runnerFor(store, invoker, coordinator);
  const { projectId, officeA, officeB } = await seeded(store, false);
  invoker.planText = plan([pkt('a-work', officeA.id, true, []), pkt('b-work', officeB.id, true, ['a-work'])]);
  const job = await runner.start({
    projectId, clientRequestId: 'r2g', objective: 'synthesis gate',
    targetMode: 'team', targetOfficeId: null, targetBotId: null, selectedWorkerIds: [], advisorIds: [],
  });
  const done = await untilTerminal(store, projectId, job.id);
  const summarize = done.route.find((s) => s.stage === 'summarize')!;
  assert.notEqual(summarize.status, 'completed', 'final summary must not run as success with an unresolved required chain');
  const morganCalls = invoker.calls.filter((c) => c.bot.name === 'Morgan');
  assert.equal(morganCalls.length, 1, 'Manager ran only the plan — no synthesis invocation');
  rmSync(dir, { recursive: true, force: true, maxRetries: 60, retryDelay: 100 });
});
