import test from 'node:test';
import assert from 'node:assert/strict';
import { buildReplayDetail, replaySignalsAt } from './ledger.js';
import { projectMissionControl } from './mission-control-projection.js';
import type { MuxBotActivityEvent, MuxBotDetail, MuxBotInvocation, MuxBotJob } from '../../muxbot/contracts.js';
import type { MuxAcceptedResult, NativeFinalResult } from '../../muxbot/result-contracts.js';

const at = '2026-10-05T00:00:00.000Z';
function fixture() {
  const accepted: MuxAcceptedResult = { state: 'validated', contractId: 'trading.decision', contractVersion: 1, payload: { verdict: 'WAIT', reason: 'CAUSAL', intent: null }, payloadHash: 'a'.repeat(64), validatedAt: at,
    provenance: { projectId: 'p', jobId: 'j', taskId: null, stepId: 'decide', invocationId: 'i', botId: 'manager', providerId: 'codex', providerSessionId: 'binding', providerRunId: 'i', nativeSessionId: 'thread', nativeTurnId: 'turn', itemIds: ['item'] } };
  const native: NativeFinalResult = { state: 'completed', text: JSON.stringify(accepted.payload), providerSessionId: 'thread', providerTurnId: 'turn', itemIds: ['item'], mechanism: 'codex-item' };
  const contract = { id: 'trading.decision', version: 1 as const, kind: 'json' as const };
  const invocation: MuxBotInvocation = { id: 'i', jobId: 'j', botId: 'manager', stepId: 'decide', stage: 'decide', engineKind: 'provider', status: 'completed', startedAt: at, finishedAt: at, providerId: 'codex', providerSessionId: 'binding', providerRunId: 'i', resultText: 'FUTURE DISPLAY TRANSCRIPT', failureCode: null, cancellationState: 'none', toolReceipts: [], pendingApproval: null, expectedResultContract: contract, acceptedResult: accepted, nativeFinalResult: native };
  const event = (seq: number, kind: MuxBotActivityEvent['kind'], payload: Record<string, unknown>, stepId: string | null = 'decide'): MuxBotActivityEvent => ({ eventId: 'event-' + seq, projectId: 'p', jobId: 'j', botId: stepId ? 'manager' : null, stepId, seq, at, kind, evidenceClass: 'receipt', payload });
  const resultPayload = { action: 'result', resultVersion: 1, invocationId: 'i', expectedResultContract: contract, acceptedResult: structuredClone(accepted), nativeFinalResult: structuredClone(native), status: 'completed', finishedAt: at, failureCode: null, providerId: 'codex', providerSessionId: 'binding', providerRunId: 'i', stopped: false };
  const decision = { value: 'WAIT', invocationId: 'i', stepId: 'decide', at, resultRef: { contractId: contract.id, contractVersion: 1 as const, payloadHash: accepted.payloadHash!, invocationId: 'i' } };
  const events = [event(0, 'job', { action: 'started' }, null), event(1, 'invocation', { action: 'started', invocationId: 'i', expectedResultContract: contract }), event(2, 'tool', { action: 'tool', state: 'completed' }), event(3, 'output', resultPayload), event(4, 'system', { action: 'work-graph-state', graphVersion: 1, field: 'decisions', key: 'management', record: decision }), event(5, 'job', { action: 'completed' }, null)];
  const job = { id: 'j', projectId: 'p', state: 'completed', createdAt: at, finishedAt: at, snapshot: { bots: {}, offices: {} }, route: [{ stepId: 'decide', stage: 'decide', kind: 'invoke', role: 'manager', botId: 'manager', officeId: 'management', status: 'completed', invocationId: 'i' }], results: {}, usage: { providerRuns: ['i'] }, workGraph: { version: 1, packages: {}, reviews: {}, followUps: {}, escalations: [], decisions: { management: decision } } } as unknown as MuxBotJob;
  const invocations = [invocation];
  const detail = { project: { id: 'p', templateId: 'trading' }, bots: [], offices: [], links: [], artifacts: [], jobs: [job], events, invocations } as unknown as MuxBotDetail;
  return { job, invocation, invocations, events, detail, accepted, native, resultPayload, event };
}

test('every same-time prefix admits native/accepted result and decisionRef only from their own event', () => {
  const f = fixture(); const before = JSON.stringify(f);
  for (let cursor = -1; cursor < f.events.length; cursor++) {
    const replay = buildReplayDetail(f.detail, f.job, f.invocations, f.events, cursor);
    const mission = projectMissionControl({ ...f, usage: [], cursor });
    for (const frame of [replay, mission.frame]) {
      const invocation = frame.invocations[0];
      assert.deepEqual(invocation?.acceptedResult, cursor >= 3 ? f.accepted : undefined, 'accepted cursor ' + cursor);
      assert.deepEqual(invocation?.nativeFinalResult, cursor >= 3 ? f.native : undefined, 'native cursor ' + cursor);
      if (cursor < 3 && invocation) assert.equal(invocation.resultText, null);
    }
    assert.equal(replay.jobs[0].workGraph?.decisions?.management?.resultRef?.invocationId, cursor >= 4 ? 'i' : undefined);
  }
  assert.equal(JSON.stringify(f), before);
});

test('retained final fields cannot replace absent or truncated versioned result receipts', () => {
  for (const mutation of ['remove-receipt', 'remove-version', 'remove-native', 'remove-accepted', 'wrong-invocation', 'wrong-provenance'] as const) {
    const f = fixture(); const row = f.events[3].payload;
    if (mutation === 'remove-receipt') f.events.splice(3, 1);
    if (mutation === 'remove-version') delete row.resultVersion;
    if (mutation === 'remove-native') delete row.nativeFinalResult;
    if (mutation === 'remove-accepted') delete row.acceptedResult;
    if (mutation === 'wrong-invocation') row.invocationId = 'foreign';
    if (mutation === 'wrong-provenance') row.acceptedResult = { ...row.acceptedResult as MuxAcceptedResult, provenance: { ...f.accepted.provenance, invocationId: 'foreign' } };
    const result = buildReplayDetail(f.detail, f.job, f.invocations, f.events, f.events.length - 1).invocations[0];
    if (mutation !== 'remove-native') assert.equal(result.acceptedResult, undefined, mutation);
    if (mutation !== 'remove-accepted') assert.equal(result.nativeFinalResult, undefined, mutation);
  }
});

test('event result payload wins even if retained invocation later changes', () => {
  const f = fixture();
  f.invocation.acceptedResult = { ...f.accepted, payload: { verdict: 'PAPER_TRADE_REQUEST', reason: 'FUTURE' } };
  f.invocation.nativeFinalResult = { ...f.native, text: 'FUTURE' };
  const result = buildReplayDetail(f.detail, f.job, f.invocations, f.events, 3).invocations[0];
  assert.deepEqual(result.acceptedResult, f.accepted); assert.deepEqual(result.nativeFinalResult, f.native);
});

test('a later invocation reusing a scoped step is hidden until its own start and terminal receipt', () => {
  const f = fixture();
  f.invocations.push({ ...f.invocation, id: 'later', stage: 'journal', acceptedResult: { ...f.accepted, provenance: { ...f.accepted.provenance, invocationId: 'later' } } });
  assert.deepEqual(buildReplayDetail(f.detail, f.job, f.invocations, f.events, 3).invocations.map(i => i.id), ['i']);
  f.events.push(f.event(6, 'invocation', { action: 'started', invocationId: 'later', expectedResultContract: f.invocation.expectedResultContract }));
  const later = buildReplayDetail(f.detail, f.job, f.invocations, f.events, 6).invocations.find(i => i.id === 'later')!;
  assert.equal(later.status, 'running'); assert.equal(later.acceptedResult, undefined); assert.equal(later.nativeFinalResult, undefined); assert.equal(later.resultText, null);
});

test('scoped completion and invalid results retain exact causal status, never a success glyph', () => {
  const f = fixture();
  f.events[3] = { ...f.events[3], kind: 'invocation', payload: { ...f.resultPayload, action: 'settled' } };
  assert.deepEqual(buildReplayDetail(f.detail, f.job, f.invocations, f.events, 3).invocations[0].acceptedResult, f.accepted);
  f.events[3] = { ...f.events[3], kind: 'output', payload: { ...f.resultPayload, status: 'failed', failureCode: 'RESULT_PAYLOAD_INVALID', acceptedResult: { ...f.accepted, state: 'invalid', payload: undefined }, action: 'result' } };
  const mission = projectMissionControl({ ...f, usage: [], cursor: 3 });
  assert.equal(mission.job!.route[0].status, 'failed'); assert.equal(mission.frame.invocations[0].status, 'failed');
  assert.equal(replaySignalsAt(f.events, 3).get('manager')?.kind, 'failure');
});
