// Remediation 3 — post-adjudication execution graph. A WorkPackage declaring
// `activation` stays DORMANT: declared in the graph (deps/ownership/review
// visible) but materialized into executable steps ONLY after a recorded
// Management decision carries an accepted value. Generic Office Operating
// Layer law — the fixture uses a coding project with an injected work graph,
// not the Trading template. Zero provider turns.

import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { JsonStore } from '@muse-code-desktop/persistence';
import { MuxBotStore, MUXBOT_BLANK, type MuxBotData } from './store.js';
import { MuxBotRunner } from './runner.js';
import type { BotInvoker, InvokeRequest } from './invoker.js';
import { MUXBOT_WORKGRAPH_VERSION, type MuxBotEvent, type MuxBotJob, type MuxBotWorkGraphTemplate, type MuxBotWorkPacket } from '../../muxbot/contracts.js';

function make() {
  const dir = mkdtempSync(join(tmpdir(), 'muxbot-decide-'));
  const inner = new JsonStore<{ version: 1; data: MuxBotData }>(join(dir, 'm.json'), { version: 1, data: MUXBOT_BLANK });
  let n = 0;
  const store = new MuxBotStore(inner, { id: () => `id${(++n).toString(36).padStart(6, '0')}` });
  return { store, dir, inner };
}

/** Scripted engine: the Manager's first call is the (absent) plan; the
 * 'decide' adjudication (detected by the ADJUDICATE marker in its prompt)
 * answers `decisionText`; every other call echoes. `failOn` rejects calls
 * whose prompt contains the marker — a packet that never completes. */
class DecideInvoker {
  calls: InvokeRequest[] = [];
  decisionText = '{"decision":"PAPER_TRADE_REQUEST"}';
  planText = '';
  onDecision: (() => void) | null = null;
  failOn: string | null = null;
  async invoke(req: InvokeRequest) {
    this.calls.push(req);
    if (this.failOn !== null && req.prompt.includes(this.failOn)) throw new Error(`fixture-fail:${this.failOn}`);
    const manager = req.bot.slotKey === 'manager';
    if (req.prompt.includes('ADJUDICATE')) this.onDecision?.();
    const text = manager && this.calls.filter((c) => c.bot.slotKey === 'manager').length === 1
      ? this.planText // genuinely absent plan — the declared work graph applies
      : req.prompt.includes('ADJUDICATE')
        ? this.decisionText
        : req.prompt.includes('Independent review of the package below')
          ? '{"verdict":"PASS","reasons":["fixture pass"]}'
          : `done:${req.bot.name}`;
    return { text, stopped: false, providerSessionId: null, providerRunId: null };
  }
  async cancel() {}
  async decide() {}
  async preflight() {}
}

const TERMINAL = new Set(['completed', 'failed', 'cancelled', 'interrupted', 'outcome-unknown']);
async function untilTerminal(store: MuxBotStore, p: string, j: string): Promise<MuxBotJob> {
  const end = Date.now() + 8000;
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

/** Management (manager+coordinator) and one Work office with analyst+executor
 * seats — the same profile the failed run hit in Quant & Execution. */
async function seeded(store: MuxBotStore) {
  const d = await store.createProject({ requestId: 'rp', name: 'DecideCo', templateId: 'coding' });
  const mgmt = d.offices.find((o) => o.type === 'management')!;
  const office = d.offices.find((o) => o.type === 'work')!;
  await store.assignBot({ projectId: d.project.id, officeId: mgmt.id, slotKey: 'manager', name: 'Morgan', engineKind: 'local' });
  await store.assignBot({ projectId: d.project.id, officeId: mgmt.id, slotKey: 'coordinator', name: 'Relay', engineKind: 'coordinator' });
  await store.assignBot({ projectId: d.project.id, officeId: office.id, slotKey: 'worker-1', name: 'Analyst', engineKind: 'local', seatRole: 'analyst' });
  await store.assignBot({ projectId: d.project.id, officeId: office.id, slotKey: 'worker-2', name: 'Executor', engineKind: 'local', seatRole: 'executor' });
  return { projectId: d.project.id, office };
}

/** Inject a generic work graph into the store's cached project record:
 * p1 → p2 → dormant exec (decision-gated). `extraDeps` adds predecessor
 * packets so each matrix case can break one prerequisite
 * (research/quant/risk analogs). */
function injectGraph(store: MuxBotStore, projectId: string, officeId: string, extraDeps: readonly string[] = []) {
  const pkg = (p: Partial<MuxBotWorkPacket> & Pick<MuxBotWorkPacket, 'taskId' | 'title' | 'dependsOnTaskIds' | 'seatRole'>): MuxBotWorkPacket => ({
    instructions: `packet ${p.taskId} work`, allowedOfficeIds: [officeId], preferredOfficeId: officeId,
    required: true, completionCriteria: [], ...p,
  } as MuxBotWorkPacket);
  const deps = ['p2', ...extraDeps];
  const packets: MuxBotWorkPacket[] = [
    pkg({ taskId: 'p1', title: 'Research analog', dependsOnTaskIds: [], seatRole: 'analyst' }),
    pkg({ taskId: 'p2', title: 'Quant analog', dependsOnTaskIds: ['p1'], seatRole: 'analyst' }),
    ...extraDeps.map((id) => pkg({ taskId: id, title: `Risk analog ${id}`, dependsOnTaskIds: ['p2'], seatRole: 'analyst' })),
    pkg({
      taskId: 'exec', title: 'Execution prep', dependsOnTaskIds: deps, seatRole: 'executor',
      activation: { kind: 'decision', source: 'management', accept: ['PAPER_TRADE_REQUEST'] },
      review: { required: true, reviewerOfficeId: officeId, reviewerRole: 'analyst', maxCorrections: 1, instructions: 'independent review' },
    }),
  ];
  const graph: MuxBotWorkGraphTemplate = { version: MUXBOT_WORKGRAPH_VERSION, packets, relations: [], synthesisInstructions: 'final journal', decisionPrompt: 'ADJUDICATE the completed packages and reply with ONLY {"decision":"..."}.' };
  return (async () => {
    const data = (store as unknown as { data: MuxBotData | null }).data;
    const project = data!.projects.find((p) => p.id === projectId)!;
    project.workGraph = graph;
  })();
}

function runnerFor(store: MuxBotStore, invoker: DecideInvoker, emit: (event: MuxBotEvent) => void = () => {}) {
  return new MuxBotRunner({
    store,
    invoker: invoker as unknown as BotInvoker,
    coordinator: null,
    workspace: { projectPathFor: async () => { throw new Error('no workspace'); } },
    emit,
    id: (() => { let n = 0; return () => `job${(++n).toString(36)}`; })(),
  });
}

const startTeam = (runner: MuxBotRunner, projectId: string) =>
  runner.start({ projectId, clientRequestId: `c${Math.random()}`, objective: 'decision gating', targetMode: 'team', targetOfficeId: null, targetBotId: null, selectedWorkerIds: [], advisorIds: [] });

const decideCalls = (invoker: DecideInvoker) => invoker.calls.filter((c) => c.prompt.includes('ADJUDICATE'));
const execCalls = (invoker: DecideInvoker) => invoker.calls.filter((c) => c.bot.name === 'Executor');
const summarizeDone = (job: MuxBotJob) => job.route.some((s) => s.stage === 'summarize' && s.status === 'completed');

for (const decision of ['NO_TRADE', 'WAIT', 'PAPER_TRADE_REQUEST']) for (const chained of [false, true]) test(`Manager-added required executor remains conditional: ${decision}, chained=${chained}`, async () => {
  const { store, dir } = make();
  const invoker = new DecideInvoker();
  invoker.decisionText = JSON.stringify({ decision });
  const runner = runnerFor(store, invoker);
  try {
    const { projectId, office } = await seeded(store);
    await injectGraph(store, projectId, office.id);
    const packet = (taskId: string, seatRole: string, dependsOnTaskIds: string[] = []) => ({ taskId, title: taskId === 't2' ? 'Policy feasibility and conditional PAPER order preparation' : taskId, instructions: `Manager extra ${taskId}`, allowedOfficeIds: [office.id], preferredOfficeId: office.id, required: true, dependsOnTaskIds, completionCriteria: [], seatRole });
    invoker.planText = JSON.stringify({ packets: [packet('t1', 'analyst'), ...(chained ? [packet('exec', 'executor')] : []), packet('t2', 'executor', ['t1', ...(chained ? ['exec'] : [])])] });
    const started = await startTeam(runner, projectId);
    const done = await untilTerminal(store, projectId, started.id);
    assert.equal(done.state, 'completed');
    const added = done.dispatchPlan!.packets.find(p => p.taskId === 't2')!;
    assert.equal(added.required, true); assert.equal(added.instructions, 'Manager extra t2');
    assert.deepEqual(added.activation?.accept, ['PAPER_TRADE_REQUEST']);
    assert.ok(added.review?.required);
    assert.ok(done.workGraph?.decisions?.management?.readiness?.maturePackageIds.includes('t1'));
    assert.ok(!done.workGraph?.decisions?.management?.readiness?.requiredPackageIds.includes('t2'));
    assert.ok(!done.workGraph?.decisions?.management?.readiness?.requiredPackageIds.includes('exec'));
    assert.ok(summarizeDone(done));
    if (decision === 'PAPER_TRADE_REQUEST') {
      assert.equal(execCalls(invoker).length, 2);
      const decideAt = invoker.calls.findIndex(c => c.prompt.includes('ADJUDICATE'));
      assert.ok(invoker.calls.every((c, i) => c.bot.name !== 'Executor' || i > decideAt));
      assert.equal(done.workGraph?.reviews?.t2?.state, 'passed');
      for (const s of done.route.filter(s => s.taskId === 't2')) assert.equal(s.decisionRef, done.workGraph?.decisions?.management?.invocationId);
    } else {
      assert.equal(execCalls(invoker).length, 0);
      assert.equal(done.workGraph?.declined?.t2?.decision, decision);
      assert.ok(!done.route.some(s => s.taskId === 't2' && s.kind === 'invoke'));
    }
  } finally { await runner.shutdown(); rmSync(dir, { recursive: true, force: true, maxRetries: 60, retryDelay: 100 }); }
});

for (const boundary of ['decision-commit', 'executor-dispatch']) test(`gate removed after plan admission is refused at ${boundary}`, async () => {
  const { store, dir } = make();
  const invoker = new DecideInvoker();
  const actions: string[] = [];
  let removeGate: (() => void) | null = null;
  const runner = runnerFor(store, invoker, event => {
    if (event.type !== 'activity') return;
    const action = event.event.payload.action;
    if (typeof action === 'string') actions.push(action);
    if (boundary === 'executor-dispatch' && action === 'manager-decision') removeGate?.();
  });
  try {
    const { projectId, office } = await seeded(store);
    await injectGraph(store, projectId, office.id);
    removeGate = () => {
      const data = (store as unknown as { data: MuxBotData }).data;
      const job = data.jobs.find(j => j.projectId === projectId)!;
      const executor = job.dispatchPlan!.packets.find(p => p.taskId === 'exec')!;
      (executor as { activation?: unknown }).activation = undefined;
    };
    if (boundary === 'decision-commit') invoker.onDecision = removeGate;
    const started = await startTeam(runner, projectId);
    const done = await untilTerminal(store, projectId, started.id);
    assert.equal(execCalls(invoker).length, 0);
    assert.equal(done.state, 'failed');
    if (boundary === 'decision-commit') {
      assert.ok(actions.includes('decision-record-rejected'), 'graph change invalidates decision at serialized commit');
      assert.equal(done.workGraph?.decisions?.management, undefined);
    } else {
      assert.ok(actions.includes('manager-decision'), 'mutation occurs after canonical decision receipt');
      assert.ok(done.workGraph?.escalations.some(e => e.code === 'ungated-execution'));
    }
  } finally { await runner.shutdown(); rmSync(dir, { recursive: true, force: true, maxRetries: 60, retryDelay: 100 }); }
});

test('required independent addition sorted after a conditional packet runs before adjudication', async () => {
  const { store, dir } = make();
  const invoker = new DecideInvoker();
  invoker.decisionText = '{"decision":"WAIT"}';
  const runner = runnerFor(store, invoker);
  const { projectId, office } = await seeded(store);
  await injectGraph(store, projectId, office.id);
  const data = (store as unknown as { data: MuxBotData }).data;
  const graph = data.projects.find(p => p.id === projectId)!.workGraph!;
  (graph.packets as MuxBotWorkPacket[]).push({ ...graph.packets[0], taskId: 'independent', title: 'Additional analysis', instructions: 'Additional independent required analysis', dependsOnTaskIds: [] });
  const started = await startTeam(runner, projectId);
  const done = await untilTerminal(store, projectId, started.id);
  assert.equal(done.state, 'completed');
  assert.ok(done.route.findIndex(s => s.taskId === 'independent' && s.kind === 'invoke') < done.route.findIndex(s => s.stage === 'decide'));
  assert.ok(done.workGraph?.decisions?.management?.readiness?.maturePackageIds.includes('independent'));
  rmSync(dir, { recursive: true, force: true, maxRetries: 60, retryDelay: 100 });
});

async function scenario(decisionText: string, extraDeps: readonly string[] = []) {
  const { store, dir } = make();
  const invoker = new DecideInvoker();
  invoker.decisionText = decisionText;
  const runner = runnerFor(store, invoker);
  const { projectId, office } = await seeded(store);
  await injectGraph(store, projectId, office.id, extraDeps);
  const job = await startTeam(runner, projectId);
  const done = await untilTerminal(store, projectId, job.id);
  return { done, invoker, dir };
}

// ── MATURE / ADJUDICATION ────────────────────────────────────────────────────

test('all mature: the decide adjudication invokes and records the structured decision', async () => {
  const { done, invoker, dir } = await scenario('{"decision":"PAPER_TRADE_REQUEST"}');
  assert.equal(done.state, 'completed');
  assert.equal(decideCalls(invoker).length, 1, 'exactly one adjudication turn');
  assert.equal(done.workGraph?.decisions?.management?.value, 'PAPER_TRADE_REQUEST');
  assert.ok(done.workGraph?.decisions?.management?.invocationId, 'the decision carries its invocation identity');
  rmSync(dir, { recursive: true, force: true, maxRetries: 60, retryDelay: 100 });
});

test('a failing predecessor blocks adjudication: decide is skipped, gated packet fails closed', async () => {
  const { store, dir } = make();
  const invoker = new DecideInvoker();
  invoker.failOn = 'packet p1 work'; // research analog never completes
  const runner = runnerFor(store, invoker);
  const { projectId, office } = await seeded(store);
  await injectGraph(store, projectId, office.id);
  const job = await startTeam(runner, projectId);
  const done = await untilTerminal(store, projectId, job.id);
  assert.equal(done.state, 'failed', 'a failed required predecessor fails the run honestly');
  assert.equal(decideCalls(invoker).length, 0, 'no adjudication turn ran');
  assert.equal(done.workGraph?.decisions?.management, undefined, 'no decision was recorded');
  const decide = done.route.find((s) => s.stage === 'decide')!;
  assert.equal(decide.status, 'skipped', 'the adjudication step skipped honestly');
  assert.equal(execCalls(invoker).length, 0, 'executor never scheduled');
  rmSync(dir, { recursive: true, force: true, maxRetries: 60, retryDelay: 100 });
});

test('a failing mid-chain predecessor blocks adjudication (quant analog)', async () => {
  const { store, dir } = make();
  const invoker = new DecideInvoker();
  invoker.failOn = 'packet p2 work';
  const runner = runnerFor(store, invoker);
  const { projectId, office } = await seeded(store);
  await injectGraph(store, projectId, office.id);
  const job = await startTeam(runner, projectId);
  const done = await untilTerminal(store, projectId, job.id);
  assert.equal(done.state, 'failed');
  assert.equal(decideCalls(invoker).length, 0);
  assert.equal(execCalls(invoker).length, 0);
  rmSync(dir, { recursive: true, force: true, maxRetries: 60, retryDelay: 100 });
});

test('a failing independent predecessor blocks adjudication (risk analog)', async () => {
  const { store, dir } = make();
  const invoker = new DecideInvoker();
  invoker.failOn = 'packet p3 work';
  const runner = runnerFor(store, invoker);
  const { projectId, office } = await seeded(store);
  await injectGraph(store, projectId, office.id, ['p3']);
  const job = await startTeam(runner, projectId);
  const done = await untilTerminal(store, projectId, job.id);
  assert.equal(done.state, 'failed');
  assert.equal(decideCalls(invoker).length, 0);
  assert.equal(execCalls(invoker).length, 0);
  rmSync(dir, { recursive: true, force: true, maxRetries: 60, retryDelay: 100 });
});

// ── DECLINE BRANCHES ────────────────────────────────────────────────────────

test('NO_TRADE: zero executor work, package declined with the recorded decision, journal completes', async () => {
  const { done, invoker, dir } = await scenario('{"decision":"NO_TRADE"}');
  assert.equal(done.state, 'completed');
  assert.equal(decideCalls(invoker).length, 1);
  assert.equal(execCalls(invoker).length, 0, 'the executor seat never ran');
  assert.equal(done.workGraph?.decisions?.management?.value, 'NO_TRADE');
  assert.equal(done.workGraph?.declined?.exec?.decision, 'NO_TRADE', 'decline records the authoritative decision');
  const choice = done.route.find((s) => s.taskId === 'exec' && s.kind === 'jev-choice')!;
  assert.equal(choice.status, 'skipped');
  assert.ok(!done.route.some((s) => s.taskId === 'exec' && s.kind === 'invoke'), 'no exec tail was materialized');
  assert.ok(summarizeDone(done), 'final journal (summarize) completed');
  rmSync(dir, { recursive: true, force: true, maxRetries: 60, retryDelay: 100 });
});

test('WAIT: zero executor work, package declined, journal completes', async () => {
  const { done, invoker, dir } = await scenario('{"decision":"WAIT"}');
  assert.equal(done.state, 'completed');
  assert.equal(execCalls(invoker).length, 0);
  assert.equal(done.workGraph?.declined?.exec?.decision, 'WAIT');
  assert.ok(summarizeDone(done));
  rmSync(dir, { recursive: true, force: true, maxRetries: 60, retryDelay: 100 });
});

// ── ACTIVATE BRANCH ─────────────────────────────────────────────────────────

test('PAPER_TRADE_REQUEST: exactly one execution-prep package, causally stamped with the decision', async () => {
  const { done, invoker, dir } = await scenario('{"decision":"PAPER_TRADE_REQUEST"}');
  assert.equal(done.state, 'completed');
  const decideCallIndex = invoker.calls.findIndex((c) => c.prompt.includes('ADJUDICATE'));
  const execCallIndex = invoker.calls.findIndex((c) => c.bot.name === 'Executor');
  assert.ok(decideCallIndex >= 0 && execCallIndex > decideCallIndex, 'executor ran only after the decision turn');
  const execSteps = done.route.filter((s) => s.taskId === 'exec' && s.kind === 'invoke' && s.stage === 'execute');
  assert.equal(execSteps.length, 1, 'exactly one execution-prep work item');
  assert.equal(execSteps[0]!.status, 'completed');
  const decisionInvId = done.workGraph?.decisions?.management?.invocationId;
  assert.ok(decisionInvId, 'decision ledger carries the invocation identity');
  for (const s of done.route.filter((s) => s.taskId === 'exec'))
    assert.equal(s.decisionRef, decisionInvId, `step ${s.stepId} carries the causal decisionRef`);
  // Post-activation gating stays intact: the required independent review ran
  // and passed before synthesis (the approval-equivalent graph gate).
  assert.equal(done.workGraph?.reviews?.exec?.state, 'passed', 'independent review still gates the activated package');
  const review = done.route.find((s) => s.taskId === 'exec' && s.stage === 'review');
  assert.ok(review !== undefined && review.status === 'completed');
  assert.ok(summarizeDone(done), 'final journal completed after the terminal result');
  assert.equal(done.workGraph?.declined?.exec, undefined, 'no decline recorded on the accepted branch');
  rmSync(dir, { recursive: true, force: true, maxRetries: 60, retryDelay: 100 });
});

test('verdict key variant: {"verdict":"PAPER_TRADE_REQUEST"} records and activates identically', async () => {
  const { done, invoker, dir } = await scenario('{"verdict":"PAPER_TRADE_REQUEST"}');
  assert.equal(done.state, 'completed');
  assert.equal(done.workGraph?.decisions?.management?.value, 'PAPER_TRADE_REQUEST');
  assert.equal(execCalls(invoker).length, 1);
  rmSync(dir, { recursive: true, force: true, maxRetries: 60, retryDelay: 100 });
});

// ── FAIL CLOSED ─────────────────────────────────────────────────────────────

test('malformed decision output: value null, no executor, fail closed (never declined-success)', async () => {
  const { done, invoker, dir } = await scenario('no structured decision here');
  assert.equal(decideCalls(invoker).length, 1, 'the adjudication turn ran');
  assert.equal(done.workGraph?.decisions?.management?.value, null, 'malformed output records null');
  assert.equal(execCalls(invoker).length, 0, 'executor never scheduled');
  assert.equal(done.workGraph?.declined?.exec, undefined, 'an invalid decision is NOT a decline');
  const choice = done.route.find((s) => s.taskId === 'exec' && s.kind === 'jev-choice')!;
  assert.equal(choice.status, 'skipped');
  const events = await new Promise<string>((r) => r(JSON.stringify(done.workGraph?.escalations ?? [])));
  assert.match(events, /decision-invalid/, 'the invalid decision escalates');
  assert.equal(done.state, 'failed', 'a required package that could not activate fails the run');
  rmSync(dir, { recursive: true, force: true, maxRetries: 60, retryDelay: 100 });
});

test('unlisted decision value declines honestly (well-formed but not accepted)', async () => {
  const { done, invoker, dir } = await scenario('{"decision":"MAYBE_LATER"}');
  assert.equal(done.state, 'completed');
  assert.equal(done.workGraph?.decisions?.management?.value, 'MAYBE_LATER');
  assert.equal(done.workGraph?.declined?.exec?.decision, 'MAYBE_LATER', 'a well-formed non-accepted value is a legitimate decline');
  assert.equal(execCalls(invoker).length, 0);
  assert.ok(summarizeDone(done));
  rmSync(dir, { recursive: true, force: true, maxRetries: 60, retryDelay: 100 });
});

test('unstaffed manager seat: dependencies met, no adjudication possible — decision-missing fails closed', async () => {
  const { store, dir } = make();
  const invoker = new DecideInvoker();
  const runner = runnerFor(store, invoker);
  const d = await store.createProject({ requestId: 'rp', name: 'NoMgr', templateId: 'coding' });
  const mgmt = d.offices.find((o) => o.type === 'management')!;
  const office = d.offices.find((o) => o.type === 'work')!;
  // Coordinator staffed; the MANAGER seat is vacant — plan and adjudication
  // both skip honestly, the declared work graph applies, and the gated
  // packet's dependencies still complete.
  await store.assignBot({ projectId: d.project.id, officeId: mgmt.id, slotKey: 'coordinator', name: 'Relay', engineKind: 'coordinator' });
  await store.assignBot({ projectId: d.project.id, officeId: office.id, slotKey: 'worker-1', name: 'Analyst', engineKind: 'local', seatRole: 'analyst' });
  await store.assignBot({ projectId: d.project.id, officeId: office.id, slotKey: 'worker-2', name: 'Executor', engineKind: 'local', seatRole: 'executor' });
  await injectGraph(store, d.project.id, office.id);
  const job = await startTeam(runner, d.project.id);
  const done = await untilTerminal(store, d.project.id, job.id);
  assert.equal(done.state, 'failed');
  assert.equal(done.workGraph?.decisions?.management, undefined, 'a skipped adjudication records no decision');
  const escalations = done.workGraph?.escalations ?? [];
  assert.ok(escalations.some((e) => e.code === 'decision-missing'), `missing decision escalates by name (got ${JSON.stringify(escalations.map((e) => e.code))})`);
  assert.equal(execCalls(invoker).length, 0, 'executor never scheduled');
  const choice = done.route.find((s) => s.taskId === 'exec' && s.kind === 'jev-choice')!;
  assert.equal(choice.status, 'skipped');
  rmSync(dir, { recursive: true, force: true, maxRetries: 60, retryDelay: 100 });
});
