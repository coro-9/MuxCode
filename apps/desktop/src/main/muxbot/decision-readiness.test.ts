import test from 'node:test';
import assert from 'node:assert/strict';
import { decisionPackageIds, decisionRecordReady, evaluateDecisionReadiness } from '../../muxbot/decision-readiness.js';
import type { MuxBotInvocation, MuxBotJob, MuxBotRouteStep } from '../../muxbot/contracts.js';
import { MuxBotRunner } from './runner.js';

function fixture() {
  const ids = ['research', 't1', 'quant', 'challenge', 'risk', 't2'];
  const packets = ids.map(taskId => ({ taskId, required: true, dependsOnTaskIds: taskId === 't2' ? ['t1', 'research', 'quant'] : taskId === 'quant' ? ['research'] : [], title: taskId, instructions: taskId, completionCriteria: [], allowedOfficeIds: ['office'] }));
  const route = ids.map(taskId => ({ stepId: taskId, taskId, kind: 'invoke', stage: 'execute', status: 'completed', role: 'worker', botId: 'worker', officeId: 'office', invocationId: 'inv-' + taskId })) as MuxBotRouteStep[];
  const decision = { stepId: 'decide', kind: 'invoke', stage: 'decide', role: 'manager', botId: 'manager', officeId: 'office', invocationId: null, status: 'pending', decisionKey: 'management', requiresTaskIds: ['quant', 'challenge', 'risk'] } as MuxBotRouteStep;
  const job = { id: 'job', projectId: 'project', state: 'running', dispatchPlan: { source: 'manager', objective: '', acceptanceCriteria: [], packets: [...packets, { taskId: 'proposal', required: true, dependsOnTaskIds: ['quant', 'risk'], activation: { kind: 'decision', source: 'management', accept: ['PAPER_TRADE_REQUEST'] } }, { taskId: 'post-descendant', required: true, dependsOnTaskIds: ['proposal'] }] }, route: [...route, decision], results: Object.fromEntries(ids.map(id => [id, { summary: 'admitted ' + id }])), snapshot: { bots: { manager: { name: 'Manager', enabled: true, slotKey: 'manager', roleId: 'manager' } }, offices: {} }, workGraph: { version: 1, packages: Object.fromEntries(ids.map(id => [id, { state: 'completed', ownerOfficeId: 'office' }])), reviews: {}, obligations: {}, assist: {}, escalations: [] } } as unknown as MuxBotJob;
  const invocations = route.map(s => ({ id: s.invocationId, jobId: job.id, stepId: s.stepId, botId: s.botId, status: 'completed', failureCode: null, resultText: 'Useful ' + s.taskId, toolReceipts: [] })) as unknown as MuxBotInvocation[];
  const active = { projectId: 'project', detail: { bots: [{ id: 'manager', enabled: true }], offices: [{ id: 'office', enabled: true }] } };
  let invoked = 0;
  const events: Record<string, unknown>[] = [];
  const runner = new MuxBotRunner({ store: { invocationsOf: () => invocations, getJob: async () => ({ job, invocations }) }, invoker: { invoke: () => { throw Error('Provider access forbidden'); } } } as never) as any;
  runner.runInvocation = async () => { invoked++; return 'ok'; };
  runner.completeStep = async () => {};
  runner.advance = async () => {};
  runner.markStep = async (_job: string, id: string, status: string) => { job.route.find(s => s.stepId === id)!.status = status as never; };
  runner.mutateJob = async (_id: string, fn: (j: MuxBotJob, data: { invocations: MuxBotInvocation[] }) => unknown) => fn(job, { invocations });
  runner.activity = async (_p: string, _k: string, _c: string, payload: Record<string, unknown>) => { events.push(payload); };
  runner.syncPackageStates = async () => {};
  runner.recordEscalation = async () => {};
  const fail = (id: string) => { job.workGraph!.packages[id].state = 'failed'; job.route.find(s => s.taskId === id)!.status = 'failed'; };
  const returnedDecision = (value: string) => { decision.status = 'completed'; decision.invocationId = 'decision-inv'; invocations.push({ id: 'decision-inv', jobId: job.id, stepId: decision.stepId, botId: 'manager', status: 'completed', failureCode: null, resultText: JSON.stringify({ decision: value }) } as MuxBotInvocation); };
  return { ids, job, decision, invocations, active, runner, fail, invoked: () => invoked, events, returnedDecision };
}

test('graph-derived pre-decision set includes additions and excludes conditional descendants', () => {
  const f = fixture();
  assert.deepEqual(decisionPackageIds(f.job.dispatchPlan, f.decision), [...f.ids].sort());
  assert.equal(evaluateDecisionReadiness(f.job, f.decision, f.invocations).ready, true);
  // Names have no semantic significance.
  const renamed = JSON.parse(JSON.stringify(f).replaceAll('t1', 'fresh-analysis').replaceAll('t2', 'independent-check'));
  assert.equal(evaluateDecisionReadiness(renamed.job, renamed.decision, renamed.invocations).ready, true);
});

for (const id of ['t1', 't2', 'risk']) test(`${id} failure blocks scheduler and immediate invocation guard`, async () => {
  const f = fixture(); f.fail(id);
  assert.equal(await f.runner.admitDecision(f.active, f.job, f.decision, 'scheduler'), false);
  f.decision.status = 'pending';
  await f.runner.runStep(f.active, f.job, f.decision);
  assert.equal(f.invoked(), 0);
  assert.equal(f.events.filter(e => e.action === 'decision-blocked').length, 2);
  assert.ok(evaluateDecisionReadiness(f.job, f.decision, f.invocations).failedPackageIds.includes(id));
});

test('all required evidence admits the Manager; final synthesis still requires conditional artifacts', async () => {
  const f = fixture();
  await f.runner.runStep(f.active, f.job, f.decision);
  assert.equal(f.invoked(), 1);
  const truth = f.runner.terminalTruth(f.job);
  assert.ok(truth.missingRequired.every((x: { taskId: string }) => ['proposal', 'post-descendant'].includes(x.taskId)));
});

test('partial text, a missing admitted result, a cancelled invocation and an open review all block', () => {
  for (const kind of ['partial', 'cancelled', 'review']) {
    const f = fixture();
    if (kind === 'partial') delete f.job.results.t1;
    if (kind === 'cancelled') f.invocations.find(i => i.stepId === 't1')!.status = 'cancelled';
    if (kind === 'review') (f.job.dispatchPlan!.packets.find(p => p.taskId === 't1') as any).review = { required: true };
    assert.equal(evaluateDecisionReadiness(f.job, f.decision, f.invocations).ready, false, kind);
    assert.ok(f.runner.terminalTruth(f.job).missingRequired.some((x: { taskId: string }) => x.taskId === 't1'), 'same pre-decision law at synthesis');
  }
});

test('unresolved required obligation and missing mandatory AssistanceResult are structural blockers', () => {
  const f = fixture();
  f.job.workGraph!.obligations!.o = { requestId: 'o', parentWorkPackageId: 't1', required: true, status: 'active' } as never;
  assert.deepEqual(evaluateDecisionReadiness(f.job, f.decision, f.invocations).unresolvedObligationIds, ['o']);
  f.job.workGraph!.obligations!.o.status = 'resolved';
  f.job.workGraph!.obligations!.o.assistanceId = 'helper';
  assert.deepEqual(evaluateDecisionReadiness(f.job, f.decision, f.invocations).missingAssistanceIds, ['helper']);
  f.job.workGraph!.assist!.helper = { assistanceId: 'helper', parentWorkPackageId: 't1', state: 'completed', returned: true, resultSummary: 'text', resultInvocationId: 'absent' } as never;
  assert.equal(evaluateDecisionReadiness(f.job, f.decision, f.invocations).ready, false);
  f.invocations.push({ id: 'absent', jobId: 'job', status: 'completed', failureCode: null, resultText: 'Actual helper result' } as MuxBotInvocation);
  assert.equal(evaluateDecisionReadiness(f.job, f.decision, f.invocations).ready, true);
});

for (const value of ['WAIT', 'NO_TRADE', 'PAPER_TRADE_REQUEST']) test(`${value} record rejected after readiness changes, accepted only with exact mature evidence`, async () => {
  const f = fixture();
  assert.equal(await f.runner.admitDecision(f.active, f.job, f.decision, 'scheduler'), true);
  f.returnedDecision(value); f.fail('t2');
  await assert.rejects(f.runner.recordManagementDecision(f.active, f.job, f.decision), /rejected/);
  assert.equal(f.job.workGraph!.decisions?.management, undefined);
  const good = fixture(); good.returnedDecision(value);
  await good.runner.recordManagementDecision(good.active, good.job, good.decision);
  assert.equal(decisionRecordReady(good.job, 'management', good.invocations), true);
  good.fail('t1');
  assert.equal(decisionRecordReady(good.job, 'management', good.invocations), false);
});

test('forged historical decision cannot activate a proposal with missing required work', async () => {
  const f = fixture();
  f.returnedDecision('PAPER_TRADE_REQUEST'); f.fail('t2');
  f.job.workGraph!.decisions = { management: { value: 'PAPER_TRADE_REQUEST', invocationId: 'decision-inv', stepId: 'decide', at: '2026-10-05T00:00:00Z' } };
  const choice = { stepId: 'proposal-choice', kind: 'jev-choice', stage: 'dispatch', status: 'pending', choiceKey: 'dispatch', taskId: 'proposal' } as MuxBotRouteStep;
  f.job.route.push(choice);
  await f.runner.runStep(f.active, f.job, choice);
  assert.equal(choice.status, 'skipped');
  assert.ok(f.events.some(e => e.action === 'decision-gated' && e.reason === 'decision-readiness-invalid'));
  assert.equal(f.invoked(), 0);
});
