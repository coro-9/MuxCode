import test from 'node:test';
import assert from 'node:assert/strict';
import { MuxBotStore, MUXBOT_BLANK, type MuxBotData } from './store.js';
import type { MuxBotActivityEvent, MuxBotDetail, MuxBotInvocation, MuxBotJob } from '../../muxbot/contracts.js';
import { buildReplayDetail } from '../../renderer/muxbot/ledger.js';
import { projectMissionControl } from '../../renderer/muxbot/mission-control-projection.js';

const at = '2026-10-05T00:00:00.000Z';
const event = (seq: number, kind: MuxBotActivityEvent['kind'], action: string, payload: Record<string, unknown> = {}, stepId: string | null = null): MuxBotActivityEvent =>
  ({ eventId: `e${seq}`, projectId: 'p', jobId: 'j', stepId, botId: null, seq, at, kind, evidenceClass: 'runtime', payload: { action, ...payload } });

function fixture() {
  const job = {
    id: 'j', projectId: 'p', state: 'running', error: null, createdAt: at, updatedAt: at, finishedAt: null,
    interruptionReason: null, pendingUser: null, activeInvocationId: 'i', results: {}, snapshot: { bots: {}, offices: {} },
    usage: { invocations: 1, jevDecisions: 0, providerRuns: [] },
    route: [
      { stepId: 'owner', kind: 'invoke', stage: 'execute', taskId: 'p', status: 'running', botId: 'b', officeId: 'o', invocationId: 'i' },
      { stepId: 'retry', kind: 'invoke', stage: 'execute', taskId: 'p', status: 'pending', botId: 'b', officeId: 'o', recoveryFor: 'owner' },
      { stepId: 'helper', kind: 'invoke', stage: 'execute', taskId: 'p', status: 'running', botId: 'h', officeId: 'o', assistanceId: 'a' },
      { stepId: 'return', kind: 'relay', stage: 'execute', taskId: 'p', status: 'pending', assistanceId: 'a' },
    ],
    workGraph: {
      version: 1, packages: { p: { state: 'running', ownerOfficeId: 'o' } },
      reviews: { p: { workPackageId: 'p', state: 'in-review', reviewerOfficeId: 'o', reviewerBotId: 'r', authorOfficeId: 'o', authorBotIds: ['b'], rounds: 0, lastVerdict: null } },
      assist: { a: { assistanceId: 'a', parentWorkPackageId: 'p', state: 'routed', helperStarted: true, returned: false, resultSummary: null, resultInvocationId: null } },
      obligations: { o: { requestId: 'o', parentWorkPackageId: 'p', required: true, status: 'active', settledAt: null, attempts: 1 } },
      recovery: { owner: { failedStepId: 'owner', retryStepId: 'retry', state: 'started', workPackageId: 'p', notice: 'bounded retry', attempts: 1, at } },
      followUps: {}, escalations: [],
    },
  } as unknown as MuxBotJob;
  const invocation = { id: 'i', jobId: 'j', stepId: 'owner', botId: 'b', status: 'running', startedAt: at, finishedAt: null, pendingApproval: null, resultText: null, failureCode: null, toolReceipts: [] } as unknown as MuxBotInvocation;
  const disk = { ...structuredClone(MUXBOT_BLANK), projects: [{ id: 'p', officeIds: [] }], jobs: [job], invocations: [invocation], events: [event(0, 'job', 'created'), event(1, 'invocation', 'started', {}, 'owner'), event(2, 'route', 'work-package', { workPackageId: 'p', state: 'running', ownerOfficeId: 'o' })] } as unknown as MuxBotData;
  return { disk, job, invocation };
}

function memoryStore(initial: MuxBotData) {
  let disk = structuredClone(initial), writes = 0;
  const persistence = {
    load: async () => ({ data: { version: 1, data: structuredClone(disk) }, recovered: false }),
    save: async (value: { data: MuxBotData }) => { disk = structuredClone(value.data); writes++; },
  };
  const create = () => new MuxBotStore(persistence as never, { now: () => Date.parse(at) + 1000 });
  return { store: create(), create, disk: () => disk, writes: () => writes };
}

test('restart reconciles helper, safe retry, review and approval state through real load; Replay matches each causal transition', async () => {
  const f = fixture();
  f.job.state = 'waiting-approval'; f.invocation.status = 'waiting-approval';
  f.invocation.pendingApproval = { approvalId: 'pending', title: 'Pending', detail: '', choices: [], at };
  const r = memoryStore(f.disk), data = await r.store.load(), job = data.jobs[0];
  assert.equal(job.state, 'interrupted'); assert.equal(job.activeInvocationId, null);
  assert.equal(job.workGraph!.packages.p.state, 'cancelled');
  assert.equal(job.workGraph!.reviews.p.state, 'unresolved');
  assert.equal(job.workGraph!.recovery!.owner.state, 'interrupted');
  assert.equal(job.workGraph!.recovery!.owner.cause, 'interrupted');
  assert.equal(job.route.find(s => s.stepId === 'retry')!.status, 'cancelled');
  assert.equal(job.workGraph!.assist!.a.state, 'failed');
  assert.equal(job.workGraph!.obligations!.o.status, 'failed');
  assert.equal(data.invocations[0].pendingApproval, null);
  const detail = { ...data, project: data.projects[0] } as unknown as MuxBotDetail;
  const frame = buildReplayDetail(detail, job, data.invocations, data.events, data.events.length - 1);
  const mc = projectMissionControl({ detail, job, invocations: data.invocations, events: data.events, usage: [], cursor: data.events.length - 1 });
  assert.equal(frame.jobs[0].workGraph!.packages.p.state, 'cancelled');
  assert.equal(frame.invocations[0].status, 'cancelled');
  assert.equal(mc.frame.invocations[0].status, 'cancelled');
  assert.equal(mc.job!.state, 'interrupted');
  assert.equal(mc.job!.route.find(s => s.stepId === 'retry')!.status, 'cancelled');
  for (let cursor = 0; cursor < data.events.length; cursor++) {
    const prefix = data.events.slice(0, cursor + 1);
    const p = buildReplayDetail(detail, job, data.invocations, data.events, cursor);
    assert.equal(p.jobs[0].state === 'interrupted', prefix.some(e => e.payload.action === 'interrupted'));
    const cancelled = prefix.some(e => e.stepId === 'owner' && ['step-recovered', 'recovered'].includes(String(e.payload.action)));
    assert.equal(p.invocations[0]?.status, cursor < 1 ? undefined : cancelled ? 'cancelled' : 'running');
  }
  const before = JSON.stringify(r.disk());
  await r.create().load();
  assert.equal(JSON.stringify(r.disk()), before, 'second restart is idempotent');
  assert.equal(r.writes(), 1);
});

for (const phase of ['reviewer-running', 'manager-before-decision', 'final-journal']) test(`restart ${phase} cancels the scoped invocation without inventing a result or decision`, async () => {
  const f = fixture();
  f.job.route[0] = { ...f.job.route[0], stage: phase === 'reviewer-running' ? 'review' : phase === 'manager-before-decision' ? 'decide' : 'summarize' };
  const r = memoryStore(f.disk), data = await r.store.load(), job = data.jobs[0];
  assert.equal(data.invocations[0].status, 'cancelled');
  assert.equal(data.invocations[0].resultText, null);
  assert.equal(job.workGraph!.decisions?.management, undefined);
  assert.deepEqual(job.results, {});
});

test('a finished retry remains completed at restart while a passed review remains passed', async () => {
  const f = fixture();
  f.job.route[1].status = 'completed'; f.job.workGraph!.reviews.p.state = 'passed';
  const data = await memoryStore(f.disk).store.load();
  assert.equal(data.jobs[0].workGraph!.recovery!.owner.state, 'completed');
  assert.equal(data.jobs[0].workGraph!.recovery!.owner.cause, null);
  assert.equal(data.jobs[0].workGraph!.reviews.p.state, 'passed');
});

test('graph state and causal records persist together; decisions, reviews and follow-ups never borrow final truth', async () => {
  const r = memoryStore(structuredClone(MUXBOT_BLANK)), data = await r.store.load();
  const f = fixture(); f.job.workGraph = { version: 1, packages: {}, reviews: {}, followUps: {}, escalations: [] };
  data.projects.push(f.disk.projects[0]); data.jobs.push(f.job);
  await r.store.mutateJob('p', 'j', j => {
    j.workGraph!.packages.p = { state: 'running', ownerOfficeId: 'o' };
    j.workGraph!.reviews.p = { ...fixture().job.workGraph!.reviews.p };
  });
  const first = r.disk().events.length - 1;
  await r.store.mutateJob('p', 'j', j => {
    j.workGraph!.packages.p.state = 'completed'; j.workGraph!.reviews.p.state = 'passed';
    j.workGraph!.decisions = { management: { value: 'NO_TRADE', invocationId: 'manager', stepId: 'decision', at } };
    j.workGraph!.followUps.p = 2;
  });
  const durable = r.disk(), job = durable.jobs[0], frame = (cursor: number) => buildReplayDetail(durable, job, [], durable.events, cursor).jobs[0].workGraph!;
  assert.equal(frame(-1).decisions!.management, undefined);
  assert.equal(frame(first).packages.p.state, 'running');
  assert.equal(frame(first).reviews.p.state, 'in-review');
  assert.equal(frame(first).decisions!.management, undefined);
  assert.equal(frame(first).followUps.p, undefined);
  assert.equal(frame(durable.events.length - 1).decisions!.management.value, 'NO_TRADE');
  assert.equal(frame(durable.events.length - 1).followUps.p, 2);
  await r.store.mutateJob('p', 'j', j => { delete j.workGraph!.decisions!.management; });
  const rejected = r.disk();
  assert.equal(buildReplayDetail(rejected, rejected.jobs[0], [], rejected.events, rejected.events.length - 1).jobs[0].workGraph!.decisions!.management, undefined);
});

test('legacy exhausted and malformed review verdicts retain recorded outcome; no terminal event means unavailable terminal truth', () => {
  const f = fixture(); f.job.state = 'completed'; f.job.finishedAt = at;
  for (const [verdict, state] of [['CHALLENGE', 'unresolved'], [null, 'blocked']] as const) {
    const events = [event(0, 'route', 'review-requested', { workPackageId: 'p' }), event(1, 'route', 'review-verdict', { workPackageId: 'p', verdict, state, round: 2 })];
    const frame = buildReplayDetail(f.disk, f.job, [], events, 1);
    assert.equal(frame.jobs[0].workGraph!.reviews.p.state, state);
    assert.equal(frame.jobs[0].state, 'running'); assert.equal(frame.jobs[0].finishedAt, null);
  }
});

test('scoped execution and journal settled receipts close Mission Control Replay without reading final invocation status early', () => {
  const f = fixture(); f.job.state = 'completed'; f.invocation.status = 'completed'; f.invocation.resultText = 'FINAL_RESULT';
  const events = [event(0, 'invocation', 'started', {}, 'owner'), event(1, 'invocation', 'settled', { status: 'completed', phase: 'journal' }, 'owner')];
  const detail = { ...f.disk, project: f.disk.projects[0] } as unknown as MuxBotDetail;
  const early = projectMissionControl({ detail, job: f.job, invocations: [f.invocation], events, usage: [], cursor: 0 });
  const late = projectMissionControl({ detail, job: f.job, invocations: [f.invocation], events, usage: [], cursor: 1 });
  assert.equal(early.frame.invocations[0].status, 'running'); assert.equal(early.frame.invocations[0].resultText, null);
  assert.equal(late.frame.invocations[0].status, 'completed'); assert.equal(late.frame.invocations[0].resultText, 'FINAL_RESULT');
});

test('step recovery does not borrow the later invocation settlement timestamp or result; invocation diagnostics never terminalize', () => {
  const f = fixture(); f.invocation.status = 'cancelled'; f.invocation.finishedAt = '2026-10-05T01:00:00Z';
  f.invocation.resultText = 'UNPROVEN_RESULT'; f.invocation.providerRunId = 'FUTURE_RUN';
  const events = [event(0, 'invocation', 'started', {}, 'owner'), event(1, 'invocation', 'diagnostic', {}, 'owner'), event(2, 'route', 'step-recovered', { status: 'cancelled' }, 'owner'), event(3, 'invocation', 'recovered', { invocationId: 'i', status: 'cancelled', finishedAt: f.invocation.finishedAt }, 'owner')];
  const before = buildReplayDetail(f.disk, f.job, [f.invocation], events, 1).invocations[0];
  assert.equal(before.status, 'running'); assert.equal(before.resultText, null); assert.equal(before.providerRunId, null);
  const step = buildReplayDetail(f.disk, f.job, [f.invocation], events, 2).invocations[0];
  assert.equal(step.status, 'cancelled'); assert.equal(step.finishedAt, at); assert.equal(step.resultText, null);
  const final = buildReplayDetail(f.disk, f.job, [f.invocation], events, 3).invocations[0];
  assert.equal(final.finishedAt, f.invocation.finishedAt); assert.equal(final.resultText, null);
});

for (const providerStopped of [true, false]) test(`capability owner yield ends its coordination checkpoint without completing the package (stopped=${providerStopped})`, () => {
  const f = fixture();
  f.job.route[0].status = 'completed';
  f.invocation.status = providerStopped ? 'cancelled' : 'completed';
  f.invocation.finishedAt = '2026-10-05T01:00:00.000Z';
  f.invocation.resultText = 'Partial owner text';
  const events = [
    event(0, 'route', 'work-package', { workPackageId: 'p', state: 'running', ownerOfficeId: 'o' }),
    event(1, 'invocation', 'started', {}, 'owner'),
    event(2, 'capability', 'capability-owner-yielded', { reason: 'assistance', invocationId: 'i', workPackageId: 'p', providerStopped }, 'owner'),
  ];
  const detail = { ...f.disk, project: f.disk.projects[0] } as unknown as MuxBotDetail;
  const before = buildReplayDetail(detail, f.job, [f.invocation], events, 1);
  assert.equal(before.invocations[0].status, 'running'); assert.equal(before.invocations[0].resultText, null);
  assert.equal(before.jobs[0].route[0].status, 'running');
  const after = buildReplayDetail(detail, f.job, [f.invocation], events, 2);
  const mc = projectMissionControl({ detail, job: f.job, invocations: [f.invocation], events, usage: [], cursor: 2 });
  assert.equal(after.invocations[0].status, providerStopped ? 'cancelled' : 'completed');
  assert.equal(after.invocations[0].failureCode, providerStopped ? 'capability-yield' : null);
  assert.equal(after.invocations[0].finishedAt, at, 'yield receipt owns its causal timestamp');
  assert.equal(after.jobs[0].route[0].status, 'completed');
  assert.equal(after.jobs[0].workGraph!.packages.p.state, 'running');
  assert.deepEqual(after.jobs[0].results, {}, 'partial owner output is not accepted package work');
  assert.equal(mc.job!.route[0].status, 'completed');
  assert.equal(mc.frame.invocations[0].status, providerStopped ? 'cancelled' : 'completed');
});
