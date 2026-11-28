import { packetReceiptSources, redactSecretShape, type MuxBotInvocation } from '../../muxbot/contracts.js';
import { seatRoleOf } from '../../muxbot/office-layer.js';
import type { MuxBotData } from '../muxbot/store.js';
import type { TradingData } from './service.js';
import { acceptedTradingPayload, canonicalTradingDecision, tradingTerminalFacts, validateTradingJournal } from './terminal-facts.js';
import { maturePacketInvocation } from '../muxbot/mature-packets.js';
import { parsePacket, reviewSchema } from './risk.js';

/** Pure, bounded projection of already committed facts. This module has no
 * service, adapter, persistence, network, credentials or execution handle. */
export interface TradingReportSnapshot {
  version: 1;
  scope: 'selected-project-read-only';
  asOf: string;
  project: { id: string; name: string };
  monitoring: { active: false; reason: 'ON_DEMAND_ONLY' };
  runs: TradingReportRun[];
}

export interface TradingReportRun {
  jobId: string;
  environment: string;
  venueId: string | null;
  symbol: string;
  coreState: string;
  sessionVerdict: string;
  sessionReason: string | null;
  decision: { value: string | null; invocationId: string | null; authoritative: boolean };
  risk: { outcome: string; invocationId: string | null; validation: 'validated' | 'legacy-unverified' | 'unavailable' };
  finalization: { status: string; error: { code: string; stage: string } | null };
  journal: { state: 'completed' | 'unavailable'; invocationId: string | null; report: string | null; truncated: boolean; committedAt: number | null };
  sources: { observedCount: number; citedCount: number; observed: { url: string; title?: string }[]; cited: { url: string; title?: string }[] };
  orders: { proposalId: string; state: string; reason: string | null; status: string | null; executedQty: string | null; observedAt: number | null }[];
}

const bounded = (text: string | null | undefined, max = 1000): string | null => typeof text === 'string' ? redactSecretShape(text).slice(0, max) : null;
function sources(rows: readonly { url: string; title?: string }[]): { url: string; title?: string }[] {
  const seen = new Set<string>();
  return rows.flatMap(row => {
    try {
      const u = new URL(row.url);
      if (!['https:', 'http:'].includes(u.protocol) || u.username || u.password || seen.has(row.url)) return [];
      seen.add(row.url);
      return [{ url: redactSecretShape(row.url).slice(0, 2048), ...(row.title ? { title: bounded(row.title, 200)! } : {}) }];
    } catch { return []; }
  });
}
function completed(invocations: readonly MuxBotInvocation[], id: string | null | undefined, jobId: string): MuxBotInvocation | undefined {
  return invocations.find(i => i.id === id && i.jobId === jobId && i.status === 'completed' && i.failureCode == null && i.providerSessionId && i.providerRunId);
}

/** projectId is host-authorized, never taken from a model tool argument.
 * Historical missing proof remains missing; this read never migrates it. */
export function projectTradingReport(trading: TradingData, mux: MuxBotData, projectId: string, asOf: string, recentRuns = 3): TradingReportSnapshot {
  const project = mux.projects.find(p => p.id === projectId && p.templateId === 'trading');
  if (!project) throw Error('TRADING_REPORT_PROJECT_UNAVAILABLE');
  const sessions = trading.sessions.filter(s => s.projectId === projectId).slice(-Math.min(3, Math.max(1, recentRuns))).reverse();
  return {
    version: 1, scope: 'selected-project-read-only', asOf,
    project: { id: project.id, name: bounded(project.name, 160)! },
    monitoring: { active: false, reason: 'ON_DEMAND_ONLY' },
    runs: sessions.map(session => {
      const job = mux.jobs.find(j => j.id === session.jobId && j.projectId === projectId);
      const invocations = mux.invocations.filter(i => i.jobId === session.jobId);
      const finalization = session.finalization;
      let canonical: ReturnType<typeof canonicalTradingDecision> | null = null;
      try { if (job) canonical = canonicalTradingDecision(job, invocations); } catch { /* historical/unproven remains unproven */ }
      const authoritative = canonical !== null;
      let risk: TradingReportRun['risk'] = { outcome: session.review === 'PENDING' ? 'PENDING' : 'UNVERIFIED', invocationId: null, validation: 'unavailable' };
      if (job) {
        const found = maturePacketInvocation(job, 'risk', invocations);
        const reviewer = found ? job.snapshot?.bots[found.invocation.botId] : undefined;
        if (found && reviewer && seatRoleOf(reviewer) === 'reviewer' && reviewer.tradingRole === 'risk' && found.step.officeId === reviewer.officeId) {
          try {
            const payload = acceptedTradingPayload(job, found.invocation, 'trading.risk', reviewSchema);
            if (payload.evidenceSnapshotId === session.snapshot.id) risk = { outcome: payload.verdict, invocationId: found.invocation.id, validation: 'validated' };
          } catch {
            // Optional historical display only: whole bounded legacy JSON,
            // never transcript slicing, acceptance, graph mutation or journal
            // authority. Explicitly labelled unverified under the new contract.
            if (!found.invocation.expectedResultContract && (found.invocation.resultText?.length ?? Infinity) <= 65536) {
              try {
                const legacy = parsePacket(found.invocation.resultText!, reviewSchema);
                if (legacy.evidenceSnapshotId === session.snapshot.id) risk = { outcome: legacy.verdict, invocationId: found.invocation.id, validation: 'legacy-unverified' };
              } catch { /* unreadable legacy transcript */ }
            }
          }
        }
      }
      const proof = finalization?.journal;
      const journalInvocation = completed(invocations, proof?.invocationId, session.jobId);
      let journalLinked = false;
      if (job && proof && finalization?.status === 'completed' && journalInvocation && finalization.journalRef === proof.invocationId) {
        try {
          const attempt = trading.attempts.find(a => a.preview.jobId === session.jobId && a.preview.proposalId === session.proposalId);
          const facts = tradingTerminalFacts(job, invocations, session, attempt);
          const journal = validateTradingJournal(job, journalInvocation, facts);
          journalLinked = finalization.decisionRef === facts.decisionRef && finalization.reviewRef === facts.reviewRef
            && proof.decisionRef === facts.decisionRef && proof.reviewRef === facts.reviewRef && proof.evidenceHash === facts.evidenceHash
            && proof.outcomeHash === facts.outcomeHash && proof.report === journal.report;
        } catch { /* stale/changed/unproven reports are unavailable */ }
      }
      const observed = sources(job ? packetReceiptSources(job, invocations, 'research') : []);
      const cited = sources(session.evidence?.sources ?? []);
      const report = journalLinked ? bounded(proof!.report, 6000) : null;
      // A result rejected before core completion never enters prepare(). Show
      // the stopped core truth without mutating its retained session/history.
      const coreStopped = job && ['failed', 'cancelled', 'interrupted', 'outcome-unknown'].includes(job.state);
      const stoppedBeforeFinalization = !!coreStopped && !journalLinked && (!finalization || finalization.status === 'analysis_running');
      const failedResult = stoppedBeforeFinalization ? invocations.find(i => i.status === 'failed' && i.failureCode
        && job!.route.some(step => step.invocationId === i.id && step.status === 'failed')) : undefined;
      const technicalError = finalization?.error
        ? { code: finalization.error.code, stage: finalization.error.stage }
        : stoppedBeforeFinalization ? { code: bounded(failedResult?.failureCode ?? job!.error?.code ?? 'ANALYSIS_STOPPED', 120)!,
          stage: bounded(failedResult?.expectedResultContract?.id ?? 'analysis', 120)! } : null;
      return {
        jobId: session.jobId, environment: session.environment, venueId: session.venueId ?? null, symbol: session.snapshot.symbol,
        coreState: job?.state ?? 'unavailable', sessionVerdict: session.verdict, sessionReason: bounded(session.reason),
        decision: { value: canonical?.decision.verdict ?? null, invocationId: canonical?.invocation.id ?? null, authoritative },
        risk,
        finalization: { status: stoppedBeforeFinalization ? `analysis_${job!.state}` : finalization?.status ?? 'unavailable', error: technicalError },
        journal: { state: journalLinked ? 'completed' : 'unavailable', invocationId: journalLinked ? proof!.invocationId : null,
          report, truncated: !!report && proof!.report.length > 6000, committedAt: journalLinked ? proof!.committedAt : null },
        sources: { observedCount: observed.length, citedCount: cited.length, observed: observed.slice(0, 10), cited: cited.slice(0, 10) },
        orders: trading.attempts.filter(a => a.preview.jobId === session.jobId).slice(-5).map(a => ({
          proposalId: a.preview.proposalId, state: a.state, reason: bounded(a.reason), status: a.result?.status ?? null,
          executedQty: a.result?.executedQty ?? null, observedAt: a.result?.observedAt ?? null,
        })),
      };
    }),
  };
}
