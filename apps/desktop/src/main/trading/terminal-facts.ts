import { createHash } from 'node:crypto';
import type { z } from 'zod';
import type { MuxBotInvocation, MuxBotJob } from '../../muxbot/contracts.js';
import { decisionRecordReady } from '../../muxbot/decision-readiness.js';
import { isManagement, seatRoleOf } from '../../muxbot/office-layer.js';
import type { TradingAttempt, TradingSession } from '../../trading/contracts.js';
import { acceptNativeResult, resultPayloadHash } from '../muxbot/accepted-result.js';
import { maturePacketInvocation } from '../muxbot/mature-packets.js';
import { decisionSchema, reviewSchema } from './risk.js';
import { journalResultSchema } from './result-contract.js';

export class TradingResultError extends Error {
  constructor(readonly code: string, readonly stage: string, readonly invocationId?: string, readonly contractId?: string) { super(code); }
}
export const factHash = (value: unknown): string => createHash('sha256').update(JSON.stringify(value)).digest('hex');

/** One consumer boundary shared by Trading and authored journal facts. A
 * transcript, schema-compatible object or verdict string alone is insufficient. */
export function acceptedTradingPayload<T>(job: MuxBotJob, inv: MuxBotInvocation, id: string, schema: z.ZodType<T>): T {
  const a = inv.acceptedResult, p = a?.provenance, native = inv.nativeFinalResult;
  const author = job.snapshot.bots[inv.botId];
  // A self-consistent result receipt cannot substitute a different engine or
  // provider for the seat binding frozen when this job was created.
  if (!author || author.engineKind !== 'provider' || inv.engineKind !== 'provider'
    || !author.providerId || author.providerId !== inv.providerId)
    throw new TradingResultError('TRADING_RESULT_PROVIDER_BINDING_INVALID', id, inv.id, id);
  if (inv.jobId !== job.id || inv.status !== 'completed' || inv.failureCode != null || !inv.providerSessionId || !inv.providerRunId
    || inv.expectedResultContract?.id !== id || inv.expectedResultContract.version !== 1
    || a?.state !== 'validated' || a.contractId !== id || a.contractVersion !== 1 || !a.payloadHash
    || !p || p.projectId !== job.projectId || p.jobId !== job.id || p.invocationId !== inv.id || p.stepId !== inv.stepId
    || p.botId !== inv.botId || p.providerId !== inv.providerId || p.providerSessionId !== inv.providerSessionId || p.providerRunId !== inv.providerRunId
    || !native || native.state !== 'completed' || native.providerSessionId !== p.nativeSessionId || native.providerTurnId !== p.nativeTurnId
    || native.itemIds.length !== 1 || JSON.stringify(native.itemIds) !== JSON.stringify(p.itemIds)
    || a.payloadHash !== resultPayloadHash(a.payload)) throw new TradingResultError('TRADING_RESULT_UNVERIFIED', id, inv.id, id);
  const parsed = schema.safeParse(a.payload);
  if (!parsed.success) throw new TradingResultError('TRADING_RESULT_SCHEMA_INVALID', id, inv.id, id);
  const rebound = acceptNativeResult(inv.expectedResultContract, native, p, schema);
  const step = job.route.find(st => st.stepId === inv.stepId && st.invocationId === inv.id);
  if (rebound.state !== 'validated' || rebound.payloadHash !== a.payloadHash || step && (p.taskId !== (step.taskId ?? null) || step.botId !== inv.botId))
    throw new TradingResultError('TRADING_RESULT_BINDING_INVALID', id, inv.id, id);
  return parsed.data;
}

export function canonicalTradingDecision(job: MuxBotJob, invocations: readonly MuxBotInvocation[]) {
  const record = job.workGraph?.decisions?.management;
  const inv = invocations.find(i => i.id === record?.invocationId);
  const step = job.route.find(s => s.stepId === record?.stepId);
  const bot = inv ? job.snapshot.bots[inv.botId] : undefined;
  const office = bot ? job.snapshot.offices[bot.officeId] : undefined;
  if (!record || !inv || !step || !bot || !office || !isManagement(office) || seatRoleOf(bot) !== 'manager' || bot.tradingRole !== 'manager'
    || step.officeId !== office.id || step.botId !== inv.botId || step.invocationId !== inv.id || step.stage !== 'decide'
    || !decisionRecordReady(job, 'management', invocations)) throw new TradingResultError('CANONICAL_DECISION_UNAVAILABLE', 'decision', inv?.id, 'trading.decision');
  const decision = acceptedTradingPayload(job, inv, 'trading.decision', decisionSchema);
  if (record.value !== decision.verdict || record.resultRef?.invocationId !== inv.id || record.resultRef.contractId !== 'trading.decision'
    || record.resultRef.contractVersion !== 1 || record.resultRef.payloadHash !== inv.acceptedResult?.payloadHash)
    throw new TradingResultError('CANONICAL_DECISION_BINDING_INVALID', 'decision', inv.id, 'trading.decision');
  if ((decision.verdict === 'WAIT' || decision.verdict === 'NO_TRADE') && decision.intent !== null)
    throw new TradingResultError('NONTRADE_INTENT_CONTRADICTION', 'decision', inv.id, 'trading.decision');
  return { decision, invocation: inv, record };
}

export function tradingTerminalFacts(job: MuxBotJob, invocations: readonly MuxBotInvocation[], session: TradingSession, attempt?: TradingAttempt) {
  const canonical = canonicalTradingDecision(job, invocations);
  const risk = maturePacketInvocation(job, 'risk', invocations);
  const bot = risk ? job.snapshot.bots[risk.invocation.botId] : undefined;
  if (!risk || !bot || seatRoleOf(bot) !== 'reviewer' || bot.tradingRole !== 'risk' || risk.step.officeId !== bot.officeId)
    throw new TradingResultError('REQUIRED_RISK_UNAVAILABLE', 'risk');
  const review = acceptedTradingPayload(job, risk.invocation, 'trading.risk', reviewSchema);
  if (review.evidenceSnapshotId !== session.snapshot.id) throw new TradingResultError('PREDECISION_RISK_SNAPSHOT_MISMATCH', 'risk', risk.invocation.id);
  const evidence = canonical.record.readiness!.evidence.map(ref => {
    const inv = invocations.find(i => i.id === ref.invocationId);
    if (inv?.acceptedResult?.state !== 'validated' || !inv.acceptedResult.payloadHash)
      throw new TradingResultError('REQUIRED_RESULT_UNVERIFIED', ref.taskId, inv?.id);
    return { ...ref, payloadHash: inv.acceptedResult.payloadHash };
  });
  const decisionRef = canonical.invocation.id, reviewRef = risk.invocation.id;
  const evidenceHash = factHash({ snapshotId: session.snapshot.id, evidence });
  const nontrade = ['WAIT', 'NO_TRADE'].includes(canonical.decision.verdict);
  const outcome = {
    jobId: job.id, environment: session.environment, snapshotId: session.snapshot.id,
    decisionRef, reviewRef, evidenceHash, verdict: canonical.decision.verdict, review: review.verdict,
    proposalId: attempt?.preview.proposalId ?? null, state: attempt?.state ?? (nontrade ? 'NO_ORDER' : 'AWAITING_VALIDATION'),
    approvalId: attempt?.approvalId ?? null, result: attempt?.result ?? null, reason: attempt?.reason ?? canonical.decision.reason,
  };
  return { ...canonical, risk: risk.invocation, review, decisionRef, reviewRef, evidenceHash, outcome, outcomeHash: factHash(outcome) };
}

export function validateTradingJournal(job: MuxBotJob, inv: MuxBotInvocation, facts: ReturnType<typeof tradingTerminalFacts>) {
  const bot = job.snapshot.bots[inv.botId], office = bot ? job.snapshot.offices[bot.officeId] : undefined;
  const step = job.route.find(s => s.stepId === inv.stepId && s.invocationId === inv.id && s.status === 'completed' && s.stage === 'summarize');
  if (!bot || !office || !isManagement(office) || seatRoleOf(bot) !== 'manager' || bot.tradingRole !== 'manager'
    || inv.botId !== facts.invocation.botId || inv.stage !== 'journal' && !step)
    throw new TradingResultError('JOURNAL_AUTHOR_INVALID', 'journal', inv.id, 'trading.journal');
  const journal = acceptedTradingPayload(job, inv, 'trading.journal', journalResultSchema);
  if (journal.decisionRef !== facts.decisionRef || journal.reviewRef !== facts.reviewRef || journal.evidenceHash !== facts.evidenceHash
    || journal.outcomeHash !== facts.outcomeHash || journal.verdict !== facts.decision.verdict || journal.review !== facts.review.verdict)
    throw new TradingResultError('JOURNAL_OUTCOME_BINDING_INVALID', 'journal', inv.id, 'trading.journal');
  return journal;
}
