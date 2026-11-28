/** Synthetic native final items for scripted invokers only; no provider is called. */
import type { InvokeRequest, InvokeResult } from './invoker.js';
import type { MuxBotJob, MuxBotInvocation } from '../../muxbot/contracts.js';
import type { TradingSession } from '../../trading/contracts.js';
import { tradingTerminalFacts } from '../trading/terminal-facts.js';

export function syntheticNativeReply(req: InvokeRequest, value: unknown): InvokeResult {
  const text = typeof value === 'string' ? value : JSON.stringify(value);
  return { text: 'Synthetic progress transcript.\n' + text, stopped: false,
    providerSessionId: 'fixture-binding-' + req.invocationId, providerRunId: req.invocationId,
    providerId: req.bot.providerId, usage: null,
    finalResult: { state: 'completed', text, providerSessionId: 'fixture-native-' + req.invocationId,
      providerTurnId: 'fixture-turn-' + req.invocationId, itemIds: ['fixture-item-' + req.invocationId],
      mechanism: req.bot.providerId === 'codex' ? 'codex-item' : 'muse-envelope' } };
}

export function syntheticResearchEvidence(snapshotId = 'fixture-snapshot', urls = ['https://primary.example/offline']) {
  return { generatedAt: 1, symbol: 'BTCUSDT', snapshotId, horizon: '1d',
    sources: urls.map(url => ({ url, title: 'Synthetic source', publishedAt: 1, retrievedAt: 1, kind: 'recent', primary: true, claim: 'Synthetic fact' })),
    catalysts: [], contradictoryEvidence: [], uncertainty: ['Synthetic offline evidence'], thesis: 'Synthetic thesis',
    invalidation: 'Missing evidence', entryLogic: 'None', exitLogic: 'None', riskNotes: ['No order requested'] };
}

/** Binds the scripted journal to results accepted by the real runner, never invented hashes. */
export function syntheticTradingJournal(job: MuxBotJob, invocations: readonly MuxBotInvocation[], snapshotId = 'fixture-snapshot') {
  const facts = tradingTerminalFacts(job, invocations, { environment: 'PAPER', snapshot: { id: snapshotId } } as TradingSession);
  return { version: 1, decisionRef: facts.decisionRef, reviewRef: facts.reviewRef, evidenceHash: facts.evidenceHash,
    outcomeHash: facts.outcomeHash, verdict: facts.decision.verdict, review: facts.review.verdict, report: 'Synthetic offline NO_TRADE journal' };
}
