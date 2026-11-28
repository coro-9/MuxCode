// Synthetic protocol input for terminal-contract.test.ts. Source-defined
// office/seat/packet contracts only; no retained tape or profile acquisition.
import type { MuxBotInvocation, MuxBotJob, MuxBotRouteStep } from '../../muxbot/contracts.js';
import type { TradingSession, MarketSnapshot } from '../../trading/contracts.js';
import { syntheticTradingData } from './synthetic-trading-fixture.js';

export const TERMINAL_FIXTURE_TIME = Date.UTC(2026, 0, 1);
const AT = new Date(TERMINAL_FIXTURE_TIME).toISOString();
export async function syntheticTerminalInputs() {
  const data = await syntheticTradingData();
  const base = data.jobs[0]!;
  const job: MuxBotJob = { ...base, id: 'fixture-terminal-job', route: [], results: {},
    workGraph: { version: 1, packages: {}, reviews: {}, followUps: {}, escalations: [], decisions: {} } };
  const snapshot: MarketSnapshot = {
    id: 'fixture-snapshot', symbol: 'BTCUSDT', venue: 'BINANCE_SPOT', researchMarket: 'LIVE_PUBLIC',
    capturedAt: TERMINAL_FIXTURE_TIME, serverTime: TERMINAL_FIXTURE_TIME,
    price: '100', bid: '99', ask: '101', volume: '1000', quoteVolume: '100000', spreadBps: 200,
    candles: [], bids: [['99', '10']], asks: [['101', '10']],
  };
  const research = {
    generatedAt: TERMINAL_FIXTURE_TIME, symbol: snapshot.symbol, snapshotId: snapshot.id,
    horizon: 'Synthetic one-day scenario', sources: [], catalysts: [], contradictoryEvidence: [],
    uncertainty: ['Synthetic insufficient evidence'], thesis: 'Synthetic protocol fixture',
    invalidation: 'No verified evidence', entryLogic: 'No entry', exitLogic: 'No position', riskNotes: ['No execution'],
  };
  const payloads: Record<string, unknown> = {
    research, quant: { analysis: 'Synthetic Quant protocol input', intent: null },
    challenge: { challenge: 'Synthetic source uncertainty', contradictoryEvidence: ['No live research'], supported: false },
    risk: { verdict: 'REJECT', reasons: ['Synthetic insufficient evidence'], evidenceSnapshotId: snapshot.id, intent: null },
    decide: { verdict: 'WAIT', reason: 'Synthetic insufficient evidence', intent: null },
    summarize: 'Synthetic journal placeholder — canonical journal is stamped by the test.',
  };
  const roles = { research: 'research', quant: 'quant', challenge: 'research', risk: 'risk', decide: 'manager', summarize: 'manager' } as const;
  const invocations: MuxBotInvocation[] = [];
  for (const task of Object.keys(roles) as (keyof typeof roles)[]) {
    const bot = data.bots.find(b => b.tradingRole === roles[task])!;
    const manager = task === 'decide' || task === 'summarize';
    const step: MuxBotRouteStep = {
      stepId: `fixture-${task}-step`, kind: 'invoke', stage: manager ? task : 'execute',
      botId: bot.id, officeId: bot.officeId, role: manager ? 'manager' : 'worker', status: 'completed',
      invocationId: `fixture-${task}-invocation`,
      ...(!manager ? { taskId: task } : task === 'decide' ? { decisionKey: 'management', requiresTaskIds: ['research', 'quant', 'challenge', 'risk'] } : {}),
    };
    job.route.push(step);
    const resultText = typeof payloads[task] === 'string' ? payloads[task] as string : JSON.stringify(payloads[task]);
    job.results[step.stepId] = { summary: resultText, limitations: null };
    if (!manager) job.workGraph!.packages[task] = { state: 'completed', ownerOfficeId: bot.officeId };
    invocations.push({
      id: step.invocationId!, jobId: job.id, botId: bot.id, stepId: step.stepId, stage: step.stage,
      engineKind: 'provider', status: 'completed', startedAt: AT, finishedAt: AT,
      providerId: bot.providerId, providerSessionId: `fixture-session-${task}`, providerRunId: step.invocationId!,
      resultText, failureCode: null, cancellationState: 'none',
      toolReceipts: task === 'research' ? [{ invocationId: step.invocationId!, kind: 'generic', title: 'web_search',
        state: 'completed', output: JSON.stringify({ query: 'Synthetic BTC scenario', results: [] }), at: AT }] : [], pendingApproval: null,
    });
  }
  job.workGraph!.packages.proposal = { state: 'skipped', ownerOfficeId: base.workGraph!.packages.proposal.ownerOfficeId };
  job.nextStepIndex = job.route.length;
  const s: TradingSession = { projectId: job.projectId, jobId: job.id, environment: 'PAPER', snapshot,
    quant: { snapshotId: snapshot.id, returns: [], realizedVolatility: 0, movingAverage: 100, spreadBps: 200, bookImbalance: 0, definition: 'Synthetic terminal protocol fixture' },
    evidence: null, verdict: 'RESEARCHING', review: 'PENDING', reason: null, proposalId: null,
    finalization: { version: 1, status: 'analysis_running' },
  };
  return { job, invocations, s };
}
