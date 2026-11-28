// F03 regression — Manager-authoritative DispatchPlan.
// Astra proved packets existed before the Manager spoke and a valid-but-wrong
// Jev pick could double-run one office while skipping required work.
// These tests pin: no packets before the plan, bounded allowedOfficeIds,
// adversarial picks rejected to the Manager's preferred office, and the
// required-packet completion guard.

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
import { pulseFromEvent, type LedgerContext } from '../../renderer/muxbot/ledger.js';

function make() {
  const dir = mkdtempSync(join(tmpdir(), 'muxbot-plan-'));
  const inner = new JsonStore<{ version: 1; data: MuxBotData }>(join(dir, 'm.json'), { version: 1, data: MUXBOT_BLANK });
  let n = 0;
  const store = new MuxBotStore(inner, { id: () => `id${(++n).toString(36).padStart(6, '0')}` });
  return { store, dir };
}

/** Scripted invoker: the manager seat returns a canned plan; every other seat
 * returns a bounded acknowledgement. */
class PlanInvoker {
  calls: InvokeRequest[] = [];
  planText = '';
  /** When true the manager invocation returns '' — genuinely absent output. */
  emptyPlan = false;
  async invoke(req: InvokeRequest) {
    this.calls.push(req);
    const text = req.bot.slotKey === 'manager' && req.bot.name === 'Morgan' && this.calls.filter((c) => c.bot.name === 'Morgan').length === 1
      ? this.emptyPlan ? '' : this.planText !== '' ? this.planText : `done:${req.bot.name}`
      : `done:${req.bot.name}`;
    return { text, stopped: false, providerSessionId: null, providerRunId: null };
  }
  async cancel() {}
  async decide() {}
  async preflight() {}
}

class ScriptCoordinator {
  calls: { question: string; options: readonly { id: string }[] }[] = [];
  /** Answers deliberately — may return ids OUTSIDE the offered set. */
  answers: string[] = [];
  async choose(input: { question: string; options: readonly { id: string; label: string; description: string }[] }) {
    this.calls.push(input);
    return { choice: this.answers[this.calls.length - 1] ?? input.options[0].id, confidence: 0.9, model: 'jev', latencyMs: 1, inputTokens: null, outputTokens: null };
  }
}

const TERMINAL = new Set(['completed', 'failed', 'cancelled', 'interrupted', 'outcome-unknown']);
async function untilTerminal(store: MuxBotStore, p: string, j: string): Promise<MuxBotJob> {
  const end = Date.now() + 8000;
  for (;;) {
    const { job } = await store.getJob(p, j);
    if (TERMINAL.has(job.state)) {
      // Terminal state publishes before the runner's last event writes land —
      // let them settle so teardown never races a deferred flush.
      await new Promise((r) => setTimeout(r, 60));
      return (await store.getJob(p, j)).job;
    }
    if (Date.now() > end) throw new Error(`timeout; state=${job.state}`);
    await new Promise((r) => setTimeout(r, 15));
  }
}

/** Two linked work offices A(Impl) → B(Verify); Manager + Coordinator seated. */
async function seeded(store: MuxBotStore) {
  const d = await store.createProject({ requestId: 'rp', name: 'PlanCo', templateId: 'coding' });
  const mgmt = d.offices.find((o) => o.type === 'management')!;
  const officeA = d.offices.find((o) => o.type === 'work')!;
  await store.updateOffice({ projectId: d.project.id, officeId: officeA.id, name: 'Implementation' });
  const d2 = await store.createOffice({ projectId: d.project.id, type: 'work', name: 'Verification' });
  const officeB = d2.offices.find((o) => o.name === 'Verification')!;
  await store.assignBot({ projectId: d.project.id, officeId: mgmt.id, slotKey: 'manager', name: 'Morgan', engineKind: 'local' });
  await store.assignBot({ projectId: d.project.id, officeId: mgmt.id, slotKey: 'coordinator', name: 'Relay', engineKind: 'coordinator' });
  await store.assignBot({ projectId: d.project.id, officeId: officeA.id, slotKey: 'worker-1', name: 'Patch', engineKind: 'local' });
  await store.assignBot({ projectId: d.project.id, officeId: officeB.id, slotKey: 'worker-1', name: 'Kit', engineKind: 'local' });
  await store.linkCreate({ projectId: d.project.id, fromOfficeId: officeA.id, toOfficeId: officeB.id });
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

test('F03-A: no packets exist before the Manager plan — the plan authors them', async () => {
  const { store, dir } = make();
  const invoker = new PlanInvoker();
  const coordinator = new ScriptCoordinator();
  const runner = runnerFor(store, invoker, coordinator);
  const { projectId, officeB } = await seeded(store);
  // Manager pins the single required packet to office B.
  invoker.planText = JSON.stringify({
    objective: 'ship it',
    acceptanceCriteria: ['verified'],
    packets: [
      { taskId: 'verify', title: 'Verification packet', instructions: 'Run the checks.', allowedOfficeIds: [officeB.id], preferredOfficeId: officeB.id, required: true, dependsOnTaskIds: [], completionCriteria: ['checks pass'] },
    ],
  });
  const job = await runner.start({
    projectId, clientRequestId: 'f03a', objective: 'Two offices, one required packet',
    targetMode: 'team', targetOfficeId: null, targetBotId: null, selectedWorkerIds: [], advisorIds: [],
  });
  // Compile-time route contains ZERO packets — they materialize only after
  // the Manager's plan exists.
  assert.ok(!job.route.some((s) => s.kind === 'jev-choice'), 'no jev-choice steps before the Manager plan');
  assert.ok(job.route.some((s) => s.dispatchAnchor === true), 'dispatch anchor relay present');
  const done = await untilTerminal(store, projectId, job.id);
  assert.equal(done.state, 'completed');
  assert.equal(done.dispatchPlan?.source, 'manager');
  assert.equal(done.dispatchPlan?.packets.length, 1);
  const choice = done.route.find((s) => s.kind === 'jev-choice')!;
  assert.equal(choice.taskId, 'verify');
  assert.deepEqual(choice.offeredIds, [officeB.id]);
  assert.equal(choice.resolvedId, officeB.id);
  // Office Operating Layer: a single-eligible-office packet is the Manager's
  // deterministic assignment — Jev records it, no relay-only model call.
  assert.equal(coordinator.calls.length, 0, 'no coordinator model call for a one-office packet');
  const pinned = (await store.listActivity(projectId, job.id)).find((e) => e.payload.action === 'dispatch-assignment');
  assert.equal(pinned?.payload.by, 'plan-pinned');
  assert.equal(pinned?.payload.modelCall, false);
  // The worker prompt carried the Manager-approved packet text.
  const kitCall = invoker.calls.find((c) => c.bot.name === 'Kit')!;
  assert.ok(kitCall.prompt.includes('Run the checks.'), 'worker prompt carries packet instructions');
  assert.ok(kitCall.prompt.includes('checks pass'), 'worker prompt carries completion criteria');
  // Office A never executed — the plan required only B.
  assert.ok(!invoker.calls.some((c) => c.bot.name === 'Patch'), 'office A must not run unrequired work');
  rmSync(dir, { recursive: true, force: true, maxRetries: 60, retryDelay: 100 });
});

test('F03-B: adversarial Jev — valid-but-wrong office pick is rejected to the Manager preferred office', async () => {
  const { store, dir } = make();
  const invoker = new PlanInvoker();
  const coordinator = new ScriptCoordinator();
  const runner = runnerFor(store, invoker, coordinator);
  const { projectId, mgmt, officeA, officeB } = await seeded(store);
  // Plan allows either work office but prefers B — a real coordinator choice.
  invoker.planText = JSON.stringify({
    packets: [
      { taskId: 'bwork', title: 'B work packet', instructions: 'B does this.', allowedOfficeIds: [officeA.id, officeB.id], preferredOfficeId: officeB.id, required: true, dependsOnTaskIds: [], completionCriteria: [] },
    ],
  });
  // Jev attempts a "valid" office id that is NOT in the packet's allowed
  // set — the Management office itself (domain work can never land there).
  coordinator.answers = [mgmt.id];
  const job = await runner.start({
    projectId, clientRequestId: 'f03b', objective: 'adversarial dispatch',
    targetMode: 'team', targetOfficeId: null, targetBotId: null, selectedWorkerIds: [], advisorIds: [],
  });
  const done = await untilTerminal(store, projectId, job.id);
  assert.equal(done.state, 'completed');
  const choice = done.route.find((s) => s.kind === 'jev-choice')!;
  assert.equal(choice.resolvedId, officeB.id, 'out-of-set pick rejected — Manager preferred office applies');
  // The fence is on the record.
  const events = await store.listActivity(projectId, job.id);
  const resolved = events.find((e) => e.payload.action === 'dispatch-resolved')!;
  assert.equal(resolved.payload.rejectedChoice, mgmt.id, 'Management office pick rejected');
  assert.equal(resolved.payload.officeId, officeB.id);
  assert.ok(!invoker.calls.some((c) => c.bot.name === 'Patch'), 'office A must NOT execute B work');
  rmSync(dir, { recursive: true, force: true, maxRetries: 60, retryDelay: 100 });
});

test('F03-C: a required packet that never executes fails the job — no silent completion', async () => {
  const { store, dir } = make();
  const invoker = new PlanInvoker();
  const coordinator = new ScriptCoordinator();
  const runner = runnerFor(store, invoker, coordinator);
  const { projectId, officeB } = await seeded(store);
  // Remove B's worker so the pinned packet CANNOT execute (staffing bypass).
  const detail = await store.projectDetail(projectId);
  const kit = detail.bots.find((b) => b.name === 'Kit')!;
  await store.updateBot({ projectId, botId: kit.id, enabled: false });
  invoker.planText = JSON.stringify({
    packets: [
      { taskId: 'must-run', title: 'Required B work', instructions: 'x', allowedOfficeIds: [officeB.id], preferredOfficeId: officeB.id, required: true, dependsOnTaskIds: [], completionCriteria: [] },
    ],
  });
  const job = await runner.start({
    projectId, clientRequestId: 'f03c', objective: 'required work',
    targetMode: 'team', targetOfficeId: null, targetBotId: null, selectedWorkerIds: [], advisorIds: [],
  });
  const done = await untilTerminal(store, projectId, job.id);
  assert.equal(done.state, 'failed', 'a missing required packet must fail the job');
  assert.equal(done.error?.code, 'required-packet-missing');
  rmSync(dir, { recursive: true, force: true, maxRetries: 60, retryDelay: 100 });
});

test('F03-D / R3-F01: malformed Manager output fails closed — no executable fallback replaces an invalid plan', async () => {
  const { store, dir } = make();
  const invoker = new PlanInvoker();
  invoker.planText = 'I cannot produce JSON today. Sorry!'; // not a plan
  const coordinator = new ScriptCoordinator();
  const runner = runnerFor(store, invoker, coordinator);
  const { projectId, officeA, officeB } = await seeded(store);
  const job = await runner.start({
    projectId, clientRequestId: 'f03d', objective: 'malformed plan',
    targetMode: 'team', targetOfficeId: null, targetBotId: null, selectedWorkerIds: [], advisorIds: [],
  });
  const done = await untilTerminal(store, projectId, job.id);
  // R3-F01 invalid-graph law: the rejected plan is recorded and the run fails
  // before packet execution — a fallback graph may NOT replace it.
  assert.equal(done.state, 'failed');
  assert.equal(done.error?.code, 'manager-plan-invalid');
  assert.ok(done.dispatchPlan == null);
  assert.ok(!done.route.some((s) => s.kind === 'jev-choice'), 'no dispatch choices may be spliced from a rejected plan');
  const events = await store.listActivity(projectId, job.id);
  const invalid = events.find((e) => e.payload.action === 'manager-plan-invalid');
  assert.ok(invalid, 'manager-plan-invalid must be recorded');
  assert.ok(!invoker.calls.some((c) => c.bot.roleId === 'worker'), 'zero worker execution from an invalid plan');
  rmSync(dir, { recursive: true, force: true, maxRetries: 60, retryDelay: 100 });
});

test('F03-D2: absent Manager output (empty plan text) → declared deterministic fallback, every office pinned', async () => {
  const { store, dir } = make();
  const invoker = new PlanInvoker();
  invoker.emptyPlan = true; // Manager produced no output at all — operational fallback, not an invalid graph
  const coordinator = new ScriptCoordinator();
  const runner = runnerFor(store, invoker, coordinator);
  const { projectId, officeA, officeB } = await seeded(store);
  const job = await runner.start({
    projectId, clientRequestId: 'f03d2', objective: 'no plan output',
    targetMode: 'team', targetOfficeId: null, targetBotId: null, selectedWorkerIds: [], advisorIds: [],
  });
  const done = await untilTerminal(store, projectId, job.id);
  assert.equal(done.state, 'completed');
  assert.equal(done.dispatchPlan?.source, 'fallback');
  const packets = done.route.filter((s) => s.kind === 'jev-choice');
  assert.equal(packets.length, 2);
  // Fallback pins each packet to its own office — Jev still gets one call per
  // packet but the offered set is exactly the pinned office.
  assert.deepEqual(packets.map((p) => p.resolvedId), [officeA.id, officeB.id]);
  const events = await store.listActivity(projectId, job.id);
  const planEvent = events.find((e) => e.payload.action === 'dispatch-plan')!;
  assert.equal(planEvent.payload.source, 'fallback');
  assert.ok(typeof planEvent.payload.reason === 'string');
  rmSync(dir, { recursive: true, force: true, maxRetries: 60, retryDelay: 100 });
});

// R2-06 — a REAL runner-produced Jev dispatch event must map to an ASSIST /
// COORDINATION pulse, never Execute. Astra R2 found production emits
// dispatch-resolved with by='coordinator' while the mapper only recognized
// the fabricated by='jev' — the real event rendered as task/Execute.
test('R2-06: real runner dispatch-resolved (by=coordinator) renders Assist/Coordinator', async () => {
  const { store, dir } = make();
  const invoker = new PlanInvoker();
  const coordinator = new ScriptCoordinator();
  const runner = runnerFor(store, invoker, coordinator);
  const { projectId, mgmt, officeA, officeB } = await seeded(store);
  invoker.planText = JSON.stringify({
    packets: [
      { taskId: 't-b', title: 'Verify packet', instructions: 'Check it.', allowedOfficeIds: [officeA.id, officeB.id], preferredOfficeId: officeA.id, required: true, dependsOnTaskIds: [], completionCriteria: [] },
    ],
  });
  // Jev answers INSIDE the offered set — a genuine coordinator resolution.
  coordinator.answers = [officeB.id];
  const job = await runner.start({
    projectId, clientRequestId: 'r26', objective: 'pulse attribution',
    targetMode: 'team', targetOfficeId: null, targetBotId: null, selectedWorkerIds: [], advisorIds: [],
  });
  await untilTerminal(store, projectId, job.id);
  const events = await store.listActivity(projectId, job.id);
  const resolved = events.find((e) => e.kind === 'route' && e.payload.action === 'dispatch-resolved')!;
  assert.ok(resolved !== undefined, 'real dispatch-resolved event emitted');
  assert.equal(resolved.payload.by, 'coordinator', 'production schema: the coordinator resolved it');
  const detail = await store.projectDetail(projectId);
  const ctx: LedgerContext = { bots: detail.bots, offices: detail.offices, links: detail.links, jobs: detail.jobs };
  const pulse = pulseFromEvent(resolved, ctx);
  assert.ok(pulse !== null, 'the real event produces a pulse');
  assert.equal(pulse.kind, 'assist', 'REAL_JEV_EVENT_LABEL=assist');
  assert.equal(pulse.action, 'Assist', 'REAL_JEV_EVENT_NOT_EXECUTE — never task/Execute');
  assert.equal(pulse.fromOfficeId, mgmt.id, 'management edge origin');
  assert.equal(pulse.toOfficeId, officeB.id, 'resolved office target');
  rmSync(dir, { recursive: true, force: true, maxRetries: 60, retryDelay: 100 });
});

test('F04: Promise.all concurrent Studio starts create ONE job', async () => {
  const { store, dir } = make();
  const invoker = new PlanInvoker();
  const coordinator = new ScriptCoordinator();
  const runner = runnerFor(store, invoker, coordinator);
  const { projectId, officeA } = await seeded(store);
  // A valid Manager plan — atomic-start behavior, not plan parsing, is the
  // unit under test (a malformed plan now fails closed, R3-F01).
  invoker.planText = JSON.stringify({
    packets: [
      { taskId: 'work-a', title: 'A packet', instructions: 'Do A.', allowedOfficeIds: [officeA.id], preferredOfficeId: officeA.id, required: true, dependsOnTaskIds: [], completionCriteria: [] },
    ],
  });
  // Different clientRequestIds — the exact Astra bypass shape.
  const [a, b] = await Promise.all([
    runner.start({
      projectId, clientRequestId: 'f04-a', objective: 'first',
      targetMode: 'team', targetOfficeId: null, targetBotId: null, selectedWorkerIds: [], advisorIds: [],
    }),
    runner.start({
      projectId, clientRequestId: 'f04-b', objective: 'second',
      targetMode: 'team', targetOfficeId: null, targetBotId: null, selectedWorkerIds: [], advisorIds: [],
    }),
  ]);
  assert.equal(a.id, b.id, 'concurrent Studio starts must share one job');
  const detail = await store.projectDetail(projectId);
  const live = detail.jobs.filter((j) => j.targetMode === 'team');
  assert.equal(live.length, 1, 'exactly one Studio job persisted');
  const done = await untilTerminal(store, projectId, a.id);
  assert.equal(done.state, 'completed');
  // A fresh run after terminal still works.
  const next = await runner.start({
    projectId, clientRequestId: 'f04-c', objective: 'after terminal',
    targetMode: 'team', targetOfficeId: null, targetBotId: null, selectedWorkerIds: [], advisorIds: [],
  });
  assert.notEqual(next.id, a.id);
  await untilTerminal(store, projectId, next.id);
  rmSync(dir, { recursive: true, force: true, maxRetries: 60, retryDelay: 100 });
});
