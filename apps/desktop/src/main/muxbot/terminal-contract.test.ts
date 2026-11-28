import test from 'node:test';
import assert from 'node:assert/strict';
import { syntheticTerminalInputs, TERMINAL_FIXTURE_TIME } from './synthetic-terminal-fixture.js';
import type { MuxBotInvocation } from '../../muxbot/contracts.js';
import { evaluateDecisionReadiness } from '../../muxbot/decision-readiness.js';
import { acceptNativeResult } from './accepted-result.js';
import { resultContract, resultSchema, tradingStageContract } from '../trading/result-contract.js';
import { TradingService, TRADING_BLANK, type TradingData } from '../trading/service.js';
import { tradingTerminalFacts } from '../trading/terminal-facts.js';

// Synthetic protocol fixtures; all native result identities are explicitly invented.
// Assertions still use the actual result schemas, readiness and terminal service.
async function fixture(verdict: 'WAIT' | 'NO_TRADE' = 'WAIT') {
  const { job, invocations, s } = await syntheticTerminalInputs();
  const stamp = (inv: MuxBotInvocation, contractId: string, payload: unknown) => {
    const contract = resultContract(contractId);
    const native = { state: 'completed' as const, text: contract.kind === 'json' ? JSON.stringify(payload) : String(payload),
      providerSessionId: 'fixture-native-' + inv.id, providerTurnId: 'fixture-turn-' + inv.id, itemIds: ['fixture-item-' + inv.id],
      mechanism: inv.providerId === 'codex' ? 'codex-item' as const : 'muse-envelope' as const };
    inv.expectedResultContract = contract; inv.nativeFinalResult = native;
    inv.acceptedResult = acceptNativeResult(contract, native, { projectId: job.projectId, jobId: job.id, taskId: job.route.find(st => st.stepId === inv.stepId)?.taskId ?? null,
      stepId: inv.stepId, invocationId: inv.id, botId: inv.botId, providerId: inv.providerId!, providerSessionId: inv.providerSessionId!, providerRunId: inv.id,
      nativeSessionId: native.providerSessionId, nativeTurnId: native.providerTurnId, itemIds: native.itemIds }, resultSchema(contract.id));
    assert.equal(inv.acceptedResult.state, 'validated', contractId);
  };
  for (const inv of invocations) {
    const step = job.route.find(st => st.stepId === inv.stepId)!;
    const contract = tradingStageContract(step);
    if (contract.id === 'trading.journal') continue;
    const payload = contract.id === 'trading.quant' ? { analysis: 'Clearly labelled protocol fixture Quant; no order intent.', intent: null }
      : contract.id === 'trading.decision' ? { verdict, reason: 'Protocol fixture: insufficient current evidence for a trade.', intent: null }
      : contract.kind === 'narrative' ? inv.resultText! : JSON.parse(inv.resultText!);
    stamp(inv, contract.id, payload);
  }
  const decisionStep = job.route.find(st => st.stage === 'decide')!, decision = invocations.find(i => i.id === decisionStep.invocationId)!;
  const readiness = evaluateDecisionReadiness(job, decisionStep, invocations);
  assert.equal(readiness.ready, true);
  job.workGraph!.decisions!.management = { value: verdict, invocationId: decision.id, stepId: decision.stepId, at: new Date(TERMINAL_FIXTURE_TIME).toISOString(), readiness,
    resultRef: { contractId: 'trading.decision', contractVersion: 1, invocationId: decision.id, payloadHash: decision.acceptedResult!.payloadHash! } };
  const facts = tradingTerminalFacts(job, invocations, s);
  const summary = invocations.find(i => i.stage === 'summarize')!;
  stamp(summary, 'trading.journal', { version: 1, decisionRef: facts.decisionRef, reviewRef: facts.reviewRef, evidenceHash: facts.evidenceHash, outcomeHash: facts.outcomeHash,
    verdict, review: facts.review.verdict, report: 'Protocol fixture Manager report: WAIT/NO_TRADE with completed Risk REJECT; no order or approval.' });
  let disk: TradingData = { ...structuredClone(TRADING_BLANK), sessions: [s] }, writes = 0, scoped = 0, saveFailure = false, eventFailure = false;
  const events = new Map<string, any>();
  const detail: any = { project: { id: job.projectId, templateId: 'trading' }, jobs: [job], offices: Object.values(job.snapshot.offices), bots: Object.values(job.snapshot.bots) };
  const deps: any = { persistence: { load: async () => ({ data: structuredClone(disk), recovered: false }), save: async (d: TradingData) => { writes++; if (saveFailure) throw Error('PERSISTENCE_FAILED'); disk = structuredClone(d); } },
    store: { projectDetail: async () => detail, getJob: async () => ({ job, invocations }), emitActivity: async () => { throw Error('UNCOMMITTED_EVENT_PATH'); },
      emitTradingActivityOnce: async (_p: string, _j: string, key: string, payload: any) => { if (eventFailure) throw Error('EVENT_SAVE_FAILED'); if (!events.has(key)) events.set(key, payload); return payload; } },
    runner: { start: async () => { throw Error('NO_ROOT_START'); }, runScopedInvocation: async () => { scoped++; throw Error('ADEQUATE_SUMMARY_MUST_BE_REUSED'); } },
    venues: {}, now: () => TERMINAL_FIXTURE_TIME,
  };
  const service = new TradingService(deps); (service as any).data = structuredClone(disk);
  return { job, invocations, summary, decision, s, stamp, service, events, disk: () => structuredClone(disk), scoped: () => scoped, writes: () => writes,
    saveFailure: (v: boolean) => { saveFailure = v; }, eventFailure: (v: boolean) => { eventFailure = v; }, restart: () => new TradingService(deps) };
}

for (const verdict of ['WAIT', 'NO_TRADE'] as const) test(`${verdict} + synthetic authored Risk REJECT uses canonical payload and completed Manager journal`, async () => {
  const f = await fixture(verdict);
  // Display transcript is deliberately hostile to JSON parsing and disagrees;
  // only separately bound final candidates can supply authority.
  f.decision.resultText = 'Progress {"verdict":"PAPER_TRADE_REQUEST"} is not a final result.';
  const state = await f.service.prepare(f.job.projectId, f.job.id), s = state.sessions[0]!;
  assert.equal(s.verdict, verdict); assert.equal(s.review, 'REJECT'); assert.equal(s.finalization?.status, 'completed');
  assert.equal(s.finalization?.decisionRef, f.decision.id); assert.equal(s.finalization?.journalRef, f.summary.id);
  assert.equal(state.attempts.length, 0); assert.equal(f.disk().paper.orders.length, 0); assert.equal(f.scoped(), 0);
  assert.equal([...f.events.values()].filter(e => e.action === 'trading-journal-completed').length, 1);
});
test('parallel/repeated Validate and restart do not duplicate journal, preview or provider work', async () => {
  const f = await fixture(); await Promise.all([f.service.prepare(f.job.projectId, f.job.id), f.service.prepare(f.job.projectId, f.job.id)]);
  await f.restart().prepare(f.job.projectId, f.job.id);
  assert.equal([...f.events.values()].filter(e => e.action === 'trading-journal-completed').length, 1); assert.equal(f.scoped(), 0);
});
test('missing canonical result identity fails technically without a business WAIT or journal claim', async () => {
  const f = await fixture(); delete f.decision.acceptedResult;
  const s = (await f.service.prepare(f.job.projectId, f.job.id)).sessions[0]!;
  assert.equal(s.verdict, 'RESEARCHING'); assert.equal(s.finalization?.status, 'validation_failed');
  assert.equal(s.finalization?.error?.stage, 'decision');
  assert.equal(s.finalization?.error?.code, 'CANONICAL_DECISION_UNAVAILABLE');
  assert.ok(![...f.events.values()].some(e => e.action === 'trading-journal-completed'));
});
test('a contradictory summary identity cannot become a journal or change the canonical WAIT', async () => {
  const f = await fixture(); f.stamp(f.summary, 'trading.journal', { ...(f.summary.acceptedResult!.payload as any), decisionRef: 'wrong-author' });
  const s = (await f.service.prepare(f.job.projectId, f.job.id)).sessions[0]!;
  assert.equal(s.verdict, 'WAIT'); assert.equal(s.finalization?.status, 'journal_failed'); assert.equal(s.finalization?.journalRef, undefined);
  assert.equal(f.scoped(), 0);
});
test('failed ledger save publishes no completion; retry recovers without redoing providers', async () => {
  const f = await fixture(); f.saveFailure(true); await assert.rejects(f.service.prepare(f.job.projectId, f.job.id), /PERSISTENCE_FAILED/);
  assert.equal(f.events.size, 0); assert.equal(f.disk().sessions[0]!.verdict, 'RESEARCHING');
  f.saveFailure(false); const s = (await f.service.prepare(f.job.projectId, f.job.id)).sessions[0]!; assert.equal(s.finalization?.status, 'completed');
});
test('committed terminal outbox retries event failure once across restart', async () => {
  const f = await fixture(); f.eventFailure(true); await f.service.prepare(f.job.projectId, f.job.id);
  assert.equal(f.disk().sessions[0]!.finalization?.status, 'completed'); assert.equal(f.events.size, 0); assert.ok(f.disk().pendingEvents?.length);
  f.eventFailure(false); await f.restart().prepare(f.job.projectId, f.job.id);
  assert.equal([...f.events.values()].filter(e => e.action === 'trading-journal-completed').length, 1); assert.equal(f.disk().pendingEvents?.length, 0);
});
test('synthetic 5499-character malformed Quant is rejected by the actual result schema', async () => {
  const malformed = 'Synthetic non-JSON Quant transcript. '.repeat(200).slice(0, 5499);
  assert.equal(malformed.length, 5499);
  const f = await fixture(), target = f.invocations.find(i => i.stage === 'execute' && f.job.route.find(s => s.stepId === i.stepId)?.taskId === 'quant')!;
  const accepted = acceptNativeResult(resultContract('trading.quant'), { ...target.nativeFinalResult!, text: malformed }, target.acceptedResult!.provenance, resultSchema('trading.quant'));
  assert.equal(accepted.state, 'invalid'); assert.equal(accepted.errorCode, 'RESULT_PAYLOAD_INVALID');
});
