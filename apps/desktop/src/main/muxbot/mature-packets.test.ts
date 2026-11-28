import test from 'node:test';
import assert from 'node:assert/strict';
import type { MuxBotInvocation, MuxBotJob, MuxBotRouteStep } from '../../muxbot/contracts.js';
import { maturePacketContext, maturePacketInvocation } from './mature-packets.js';

const routeStep = (over: Partial<MuxBotRouteStep> = {}): MuxBotRouteStep => ({
  stepId: 'current', kind: 'invoke', role: 'worker', stage: 'execute', status: 'completed',
  botId: 'worker', officeId: 'office', invocationId: 'current-invocation', ...over,
});
const completedInvocation = (step: MuxBotRouteStep, resultText: string, over: Partial<MuxBotInvocation> = {}): MuxBotInvocation => ({
  id: step.invocationId!, jobId: 'j', stepId: step.stepId, botId: step.botId!, stage: step.stage,
  engineKind: 'local', status: 'completed', failureCode: null, resultText,
  startedAt: '2026-10-04T00:00:00Z', finishedAt: '2026-10-04T00:00:01Z',
  providerId: null, providerSessionId: null, providerRunId: null, cancellationState: 'none',
  toolReceipts: [], pendingApproval: null, ...over,
});

function fixture() {
  const taskIds = ['research', 'quant', 'challenge', 'risk', 'proposal'];
  const route = taskIds.map((taskId, i) => routeStep({ stepId: `s${i}`, taskId, invocationId: `i${i}` }));
  const invocations = route.map((s, i) => completedInvocation(s, `${taskIds[i].toUpperCase()}-MATURE ` + 'Long evidence '.repeat(5000)));
  const job = { id: 'j', dispatchPlan: { packets: taskIds.map(taskId => ({ taskId, required: true, dependsOnTaskIds: taskId === 'risk' ? ['research', 'quant'] : [],
    ...(taskId === 'proposal' ? { activation: { kind: 'decision', source: 'management', accept: ['TRADE'] } } : {}) })) },
    route, results: Object.fromEntries(route.map(s => [s.stepId, { summary: 'stored admitted author result' }])),
    workGraph: { packages: Object.fromEntries(taskIds.map(id => [id, { state: 'completed' }])) } } as unknown as MuxBotJob;
  return { job, invocations };
}

test('long Research cannot evict Quant or reviewer content from Management adjudication', () => {
  const { job, invocations } = fixture();
  const step = routeStep({ role: 'manager', stage: 'decide', requiresTaskIds: ['quant', 'challenge', 'risk'] });
  const text = maturePacketContext(job, step, invocations);
  for (const id of ['research', 'quant', 'challenge', 'risk']) {
    assert.ok(text.includes(`Packet ${id} · invocation`), id);
    assert.ok(text.includes(`${id.toUpperCase()}-MATURE`), `${id} content survives`);
  }
  assert.doesNotMatch(text, /Packet proposal/);
  assert.match(text, /bounded excerpt/);
  assert.ok(Buffer.byteLength(text) <= 6000, 'all bounded inputs fit the mandatory context allowance');
});

test('reviewer receives both latest mature dependencies and excludes partial yield text', () => {
  const { job, invocations } = fixture();
  const resumed = routeStep({ stepId: 'quant-resume', invocationId: 'quant-final', taskId: 'quant' });
  job.route.push(resumed);
  job.results['quant-resume'] = { summary: 'final admitted quant', limitations: null };
  invocations.push(completedInvocation(resumed, 'QUANT-FINAL required conclusion'));
  const partial = routeStep({ stepId: 'partial', invocationId: 'partial-inv', taskId: 'quant' });
  job.route.push(partial);
  invocations.push(completedInvocation(partial, 'UNADMITTED-YIELD-OUTPUT'));
  const text = maturePacketContext(job, routeStep({ taskId: 'risk' }), invocations);
  assert.match(text, /RESEARCH-MATURE/);
  assert.match(text, /QUANT-FINAL required conclusion/);
  assert.doesNotMatch(text, /QUANT-MATURE|UNADMITTED-YIELD-OUTPUT|Packet challenge|Packet proposal/);
});

test('synthesis includes every required completed packet while missing maturity is explicit', () => {
  const { job, invocations } = fixture();
  const step = routeStep({ role: 'manager', stage: 'summarize' });
  assert.match(maturePacketContext(job, step, invocations), /PROPOSAL-MATURE/);
  job.workGraph!.packages.risk.state = 'running';
  const text = maturePacketContext(job, step, invocations);
  assert.match(text, /Packet risk · MISSING MATURE RESULT/);
  assert.doesNotMatch(text, /RISK-MATURE/);
});

test('UTF-8 excerpts preserve complete characters and deterministic breadth', () => {
  const { job, invocations } = fixture();
  invocations[0].resultText = 'RESEARCH-MATURE ' + '🔎بحث'.repeat(5000);
  const step = routeStep({ role: 'manager', stage: 'decide' });
  const text = maturePacketContext(job, step, invocations);
  assert.ok(Buffer.byteLength(text) <= 6000);
  assert.doesNotMatch(text, /\uFFFD/);
  assert.equal(text, maturePacketContext(job, step, invocations));
  assert.match(text, /RISK-MATURE/);
});

test('mature result resolution refuses mismatched latest provenance instead of resurrecting old content', () => {
  const { job, invocations } = fixture();
  const latest = routeStep({ stepId: 'risk-latest', invocationId: 'risk-final', taskId: 'risk', botId: 'reviewer' });
  job.route.push(latest);
  job.results['risk-latest'] = { summary: 'admitted risk', limitations: null };
  invocations.push(completedInvocation(latest, 'Wrong job result', { jobId: 'foreign-job' }));
  assert.equal(maturePacketInvocation(job, 'risk', invocations), null);
  assert.match(maturePacketContext(job, routeStep({ role: 'manager', stage: 'decide' }), invocations), /Packet risk · MISSING MATURE RESULT/);
});
