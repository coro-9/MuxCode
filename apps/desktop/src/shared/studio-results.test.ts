import test from 'node:test';
import assert from 'node:assert/strict';
import type { MuxBotInvocation, MuxBotJob } from '../muxbot/contracts.js';
import { finalResults, receiptOutcome, resultSource, resultPresentationText } from './studio-results.js';

interface RunFixture {
  readonly job: MuxBotJob;
  readonly invocation: MuxBotInvocation;
}

function run(stage: string, patch: {
  readonly jobState?: MuxBotJob['state'];
  readonly invocationStatus?: MuxBotInvocation['status'];
  readonly stepStatus?: MuxBotJob['route'][number]['status'];
  readonly failureCode?: string | null;
  readonly officeId?: string;
  readonly expectedResultContract?: MuxBotInvocation['expectedResultContract'];
  readonly acceptedResult?: MuxBotInvocation['acceptedResult'];
  readonly includeStepResult?: boolean;
} = {}): RunFixture {
  const jobId = 'job-1';
  const invocationId = `inv-${stage}`;
  const stepId = `step-${stage}`;
  const botId = `bot-${stage}`;
  const officeId = patch.officeId ?? 'office-1';
  const job = {
    id: jobId,
    projectId: 'project-1',
    state: patch.jobState ?? 'completed',
    route: [{ stepId, invocationId, botId, officeId, status: patch.stepStatus ?? 'completed' }],
    results: patch.includeStepResult === false ? {} : { [stepId]: { summary: `${stage} evidence`, limitations: null } },
  } as unknown as MuxBotJob;
  const invocation = {
    id: invocationId,
    jobId,
    botId,
    stepId,
    stage,
    status: patch.invocationStatus ?? 'completed',
    failureCode: patch.failureCode ?? null,
    expectedResultContract: patch.expectedResultContract,
    acceptedResult: patch.acceptedResult,
    resultText: `${stage} output`,
    toolReceipts: [],
  } as unknown as MuxBotInvocation;
  return { job, invocation };
}

function validatedResult(runFixture: RunFixture, changes: Record<string, unknown> = {}): MuxBotInvocation['acceptedResult'] {
  return {
    contractId: 'result-v1',
    contractVersion: 1,
    state: 'validated',
    provenance: {
      projectId: runFixture.job.projectId,
      jobId: runFixture.job.id,
      taskId: null,
      stepId: runFixture.invocation.stepId,
      invocationId: runFixture.invocation.id,
      botId: runFixture.invocation.botId,
      providerId: 'provider-1',
      providerSessionId: 'session-1',
      providerRunId: 'run-1',
      nativeSessionId: 'native-session-1',
      nativeTurnId: 'native-turn-1',
      itemIds: ['item-1'],
      ...((changes.provenance as Record<string, unknown> | undefined) ?? {}),
    },
    ...changes,
  } as MuxBotInvocation['acceptedResult'];
}

function combine(...fixtures: readonly RunFixture[]): MuxBotJob {
  const first = fixtures[0].job;
  return {
    ...first,
    route: fixtures.flatMap(fixture => fixture.job.route),
    results: Object.assign({}, ...fixtures.map(fixture => fixture.job.results)),
  };
}

test('a completed, linked invocation with a recorded result is accepted', () => {
  const fixture = run('execute');
  assert.equal(resultSource(fixture.job, fixture.invocation), 'accepted');
  assert.deepEqual(finalResults(fixture.job, [fixture.invocation]), [fixture.invocation]);
});

test('accepted native payload supplies the final presentation while raw transcript stays separate',()=>{
  const fixture=run('summarize');
  const inv={...fixture.invocation,resultText:'raw transcript with an earlier draft',acceptedResult:{...validatedResult(fixture),payload:'accepted final only'}} as MuxBotInvocation;
  assert.equal(resultPresentationText(fixture.job,inv),'accepted final only');
  assert.equal(inv.resultText,'raw transcript with an earlier draft');
  assert.equal(resultPresentationText(fixture.job,{...inv,status:'failed'}),'');
});

test('failed and incomplete executions cannot become final results; unlinked outputs stay raw', () => {
  const failed = run('summarize', { jobState: 'failed', invocationStatus: 'failed', stepStatus: 'failed', failureCode: 'provider-error' });
  assert.equal(resultSource(failed.job, failed.invocation), 'raw');
  assert.deepEqual(finalResults(failed.job, [failed.invocation]), []);

  const failedJob = run('summarize', { jobState: 'failed' });
  assert.equal(resultSource(failedJob.job, failedJob.invocation), 'accepted', 'source validation and job completion are separate facts');
  assert.deepEqual(finalResults(failedJob.job, [failedJob.invocation]), [], 'failed job cannot provide a final report');

  const incomplete = run('execute', { invocationStatus: 'running', stepStatus: 'running' });
  assert.equal(resultSource(incomplete.job, incomplete.invocation), 'raw');

  const unlinked = run('execute');
  const withoutRouteLink = { ...unlinked.job, route: [] } as unknown as MuxBotJob;
  assert.equal(resultSource(withoutRouteLink, unlinked.invocation), 'raw');

  const noStoredResult = run('execute', { includeStepResult: false });
  assert.equal(resultSource(noStoredResult.job, noStoredResult.invocation), 'raw');

  const mismatched = { ...incomplete.invocation, jobId: 'another-job', status: 'completed' } as MuxBotInvocation;
  assert.equal(resultSource(incomplete.job, mismatched), 'raw');
});

test('contract-bound results require validated state and matching provenance', () => {
  const fixture = run('execute', { expectedResultContract: { id: 'result-v1', version: 1, kind: 'narrative' } });
  assert.equal(resultSource(fixture.job, fixture.invocation), 'raw', 'missing accepted result stays raw');

  const valid = { ...fixture.invocation, acceptedResult: validatedResult(fixture) } as MuxBotInvocation;
  assert.equal(resultSource(fixture.job, valid), 'accepted');

  const forged = {
    ...fixture.invocation,
    acceptedResult: validatedResult(fixture, { provenance: { projectId: 'forged-project' } }),
  } as MuxBotInvocation;
  assert.equal(resultSource(fixture.job, forged), 'raw');

  const pending = {
    ...fixture.invocation,
    acceptedResult: { ...validatedResult(fixture), state: 'pending' },
  } as MuxBotInvocation;
  assert.equal(resultSource(fixture.job, pending), 'raw');
});

test('final selection uses exact compiler stages, then aggregate, then completed work fallback', () => {
  const plan = run('plan');
  const planFinal = run('plan-final');
  const finalize = run('finalize');
  assert.deepEqual(finalResults(combine(plan, planFinal, finalize), [plan.invocation, planFinal.invocation, finalize.invocation]), []);

  const worker = run('execute');
  const aggregate = run('aggregate');
  const workAndAggregate = combine(worker, aggregate);
  assert.deepEqual(finalResults(workAndAggregate, [worker.invocation, aggregate.invocation]), [aggregate.invocation]);

  const manager = run('summarize');
  assert.deepEqual(finalResults(combine(worker, aggregate, manager), [worker.invocation, aggregate.invocation, manager.invocation]), [manager.invocation]);

  const otherOffice = run('aggregate', { officeId: 'office-2' });
  assert.deepEqual(finalResults(combine(worker, otherOffice), [worker.invocation, otherOffice.invocation], 'office-1'), [worker.invocation]);

  const noManager = run('execute');
  const managerPlan = run('plan');
  assert.deepEqual(finalResults(combine(noManager, managerPlan), [managerPlan.invocation, noManager.invocation]), [noManager.invocation]);
});

test('tool receipts distinguish a pass from pending, skipped, and failed outcomes', () => {
  assert.equal(receiptOutcome({ state: 'completed', exitCode: 0 }), 'passed');
  assert.equal(receiptOutcome({ state: 'pending' }), 'unresolved');
  assert.equal(receiptOutcome({ state: 'waiting-approval' }), 'unresolved');
  assert.equal(receiptOutcome({ state: 'skipped' }), 'skipped');
  assert.equal(receiptOutcome({ state: 'completed', exitCode: 2 }), 'failed');
});
