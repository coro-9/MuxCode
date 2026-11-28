import { createHash, randomUUID } from 'node:crypto';
import type { JsonStore } from '@muse-code-desktop/persistence';
import { z } from 'zod';
import { DEFAULT_RISK_POLICY, type ExecutionEnvironment, type OrderPreview, type RiskPolicy, type TradingAttempt, type TradingSession, type TradingState, type TradingVenueSelection } from '../../trading/contracts.js';
import { backfillTradingVenue, DEFAULT_TRADING_VENUE_ID } from '../../trading/venues.js';
import type { MuxBotStore } from '../muxbot/store.js';
import type { MuxBotRunner } from '../muxbot/runner.js';
import { maturePacketInvocation } from '../muxbot/mature-packets.js';
import { promptJson } from '../muxbot/prompt-data.js';
import { normalizeSearchResultSources, packetReceiptSources, redactPayload } from '../../muxbot/contracts.js';
import type { TradingRunnerContextRequest } from './runner-port.js';
import { isManagement, seatRoleOf } from '../../muxbot/office-layer.js';
import type { MuxBotSeatRole } from '../../muxbot/contracts.js';
import { legacyBinanceVenueRegistry, type LegacyBinanceMarket, type LegacyBinanceExecution } from './binance.js';
import { TradingVenueRegistry, type TradingExecutionAdapter } from './venue.js';
import { PaperTradingAdapter, type PaperLedger } from './paper.js';
import { add, cmp, decimal, mul, normalizeDown, positionSize, quant, backtest } from './math.js';
import { decisionSchema, evidenceSchema, intentSchema, parsePacket, policySchema, researchGate, reviewSchema, TradingRiskGate } from './risk.js';
import { challengeResultSchema, quantResultSchema } from './result-contract.js';
import { acceptedTradingPayload, canonicalTradingDecision, tradingTerminalFacts, validateTradingJournal, TradingResultError } from './terminal-facts.js';
import type { TradingExecutionCapability, TradingSurfaceScope, TradingToolGateway, TradingToolResult } from './tool-gateway.js';
import type { TradingToolId } from './tool-specs.js';

export interface TradingData {
  version: 1; policies: Record<string, RiskPolicy>; sessions: TradingSession[]; attempts: TradingAttempt[];
  // A shared simulated account, like the one shared Testnet connection.
  paper: PaperLedger;
  projectVenues?: Record<string, TradingVenueSelection>;
  pendingEvents?: { id: string; projectId: string; jobId: string; payload: Record<string, unknown> }[];
}
export const TRADING_BLANK: TradingData = { version: 1, policies: {}, sessions: [], attempts: [], paper: { balances: { USDT: '1000', BTC: '0', ETH: '0', BNB: '0' }, orders: [], feeBps: 10 } };
export interface TradingServiceDeps {
  persistence: Pick<JsonStore<TradingData>, 'load' | 'save'>;
  store: MuxBotStore;
  runner: Pick<MuxBotRunner, 'start' | 'runScopedInvocation'>;
  venues?: TradingVenueRegistry;
  /** Compatibility constructor only; production provides venues. */
  market?: LegacyBinanceMarket; testnet?: LegacyBinanceExecution;
  /** Role-isolation gateway (Part D). Absent = execution/post-approval and
   * journal lanes fail closed; packet reads still work unchanged. */
  gateway?: TradingToolGateway;
  now?: () => number;
}
const open = (a: TradingAttempt) => ['SUBMITTING', 'UNKNOWN'].includes(a.state) || a.result?.status === 'NEW' || a.result?.status === 'PARTIALLY_FILLED';
export function previewHash(p: Omit<OrderPreview, 'hash'> | OrderPreview) {
  const { hash: _hash, ...body } = p as OrderPreview;
  return createHash('sha256').update(JSON.stringify(body)).digest('hex');
}
export function clientId(proposalId: string): string { return `mux-${createHash('sha256').update(proposalId).digest('hex').slice(0, 28)}`; }
function safeError(e: unknown) { return e instanceof Error && /^[A-Z0-9_-]+$/.test(e.message) ? e.message : 'TRADING_OPERATION_FAILED'; }
/** Truthful duplicate handling: one row per URL, first record wins. */
function dedupeSources<T extends { url: string }>(sources: readonly T[]): T[] {
  const seen = new Set<string>();
  return sources.filter(s => !seen.has(s.url) && seen.add(s.url));
}
/** Additive migration preserves attempts and hash-bound approvals byte for
 * byte, plus the existing shared Paper ledger and all project/run identities. */
export function migrateTradingVenues(data: TradingData): TradingData {
  data.projectVenues ??= {};
  for (const [id, selection] of Object.entries(data.projectVenues)) data.projectVenues[id] = backfillTradingVenue(selection);
  for (const session of data.sessions) {
    Object.assign(session, backfillTradingVenue(session));
    data.projectVenues[session.projectId] ??= backfillTradingVenue({ venueId: session.venueId, venueConnectionId: session.venueConnectionId });
  }
  return data;
}
export class TradingService {
  private tail: Promise<unknown> = Promise.resolve();
  private data: TradingData | null = null;
  private loading: Promise<TradingData> | null = null;
  private quarantined = false;
  private readonly venues: TradingVenueRegistry;
  constructor(private readonly deps: TradingServiceDeps) {
    this.venues = deps.venues ?? legacyBinanceVenueRegistry(deps.market!, deps.testnet!);
    deps.gateway?.bindExecutor((cap, args) => this.executeApproved(cap, args));
    const register = (tool: TradingToolId, handler: (args: Record<string, unknown>, scope: TradingSurfaceScope) => Promise<TradingToolResult>) => deps.gateway?.registerHandler(tool, handler);
    register('trading_market_snapshot', async (a, scope) => this.toolMarketSnapshot(a, scope));
    register('trading_packet_read', async (a, scope) => this.toolPacketRead(a, scope));
    register('trading_quant_packet', async (a, scope) => this.toolQuantPacket(a, scope));
    register('trading_backtest', async (a, scope) => this.toolBacktest(a, scope));
    register('trading_risk_check', async (a, scope) => this.toolRiskCheck(a, scope));
    register('trading_order_preview', async (a, scope) => this.toolOrderPreview(a, scope));
    register('trading_reconcile_status', async (a, scope) => this.toolReconcileStatus(a, scope));
    register('trading_journal_submit', async (a, scope) => this.toolJournalSubmit(a, scope));
  }
  connectionChange<T>(change: () => Promise<T>) { return this.serial(async () => {
    const d = await this.load();
    if (d.attempts.some(a => open(a) || ['AWAITING_APPROVAL', 'APPROVED'].includes(a.state))) throw Error('RESOLVE_ORDERS_BEFORE_CONNECTION_CHANGE');
    return change();
  }); }
  /** True only while the role-isolation stack is wired into this process —
   * the IPC interlock reads this; the renderer cannot influence it. */
  automationReady(): boolean { return this.deps.gateway !== undefined; }
  private now() { return this.deps.now?.() ?? Date.now(); }
  /** Every ledger mutation queues, including callbacks from provider tools.
   * Provider turns run outside the lock after their durable intent commits;
   * a process-global nesting flag cannot identify a reentrant caller. */
  private serial<T>(fn: () => Promise<T>): Promise<T> {
    const work = this.tail.then(fn);
    this.tail = work.catch(() => undefined);
    return work;
  }
  private async load() {
    if (this.quarantined) throw Error('TRADING_LEDGER_RECOVERY_REQUIRED');
    if (this.data) return this.data;
    if (!this.loading) this.loading = (async () => {
      const loaded = await this.deps.persistence.load();
      if (loaded.recovered) { this.quarantined = true; throw Error('TRADING_LEDGER_RECOVERY_REQUIRED'); }
      const data = migrateTradingVenues(structuredClone(loaded.data));
      for (const a of data.attempts) if (a.state === 'SUBMITTING') { a.state = 'UNKNOWN'; a.reason = 'RESTART_RECONCILIATION_REQUIRED'; }
      // An APPROVED attempt whose capability lived only in memory cannot be
      // armed again after restart — expire it rather than leave a stale lane.
      for (const a of data.attempts) if (a.state === 'APPROVED') { a.state = 'EXPIRED'; a.reason = 'RESTART_CAPABILITY_LOST'; }
      // Restart reconciliation (settlement contract): a RESEARCHING session
      // settles 'WAIT' only when the interruption is PROVABLE — the owning
      // job exists and is already terminal (the job-side store reconcile
      // marks dead runs 'interrupted'). A missing job row or an
      // unanswerable store is unknown, not known-dead: leave the session.
      // Live-job sessions stay untouched either way.
      const details = new Map<string, Awaited<ReturnType<MuxBotStore['projectDetail']>> | null>();
      for (const s of data.sessions) {
        if (s.verdict !== 'RESEARCHING' || details.has(s.projectId)) continue;
        details.set(s.projectId, await Promise.resolve().then(() => this.deps.store.projectDetail(s.projectId)).catch(() => null));
      }
      for (const s of data.sessions) {
        if (s.verdict !== 'RESEARCHING') continue;
        const detail = details.get(s.projectId);
        const job = detail?.jobs.find((j) => j.id === s.jobId);
        if (job !== undefined && ['completed', 'failed', 'cancelled', 'interrupted', 'outcome-unknown'].includes(job.state)) {
          if (s.finalization) {
            s.finalization = { ...s.finalization, status: 'validation_failed', error: { code: 'RESTART_FINALIZATION_REQUIRED', stage: 'validation' } };
            continue;
          }
          s.verdict = 'WAIT';
          s.reason = 'RESTART_INTERRUPTED';
          for (const a of data.attempts)
            if (a.preview.jobId === s.jobId && ['AWAITING_APPROVAL', 'APPROVED'].includes(a.state)) {
              a.state = 'EXPIRED';
              a.reason = 'RESTART_RUN_SETTLED';
            }
        }
      }
      await this.deps.persistence.save(data);
      this.data = data;
      return data;
    })();
    try { return await this.loading; } finally { this.loading = null; }
  }
  private async commit(d: TradingData) { await this.deps.persistence.save(d); this.data = structuredClone(d); }
  private async commitFacts(d: TradingData, s: TradingSession, facts: { action: string; [key: string]: unknown }[]) {
    for (const fact of facts) (d.pendingEvents ??= []).push({ id: randomUUID(), projectId: s.projectId, jobId: s.jobId,
      payload: { trading: true, venueId: s.venueId ?? DEFAULT_TRADING_VENUE_ID, environment: s.environment, researchMarket: 'LIVE_PUBLIC', ...fact } });
    await this.commit(d);
    // Emission failure does not undo committed business truth. Keep the
    // reservation for the next explicit/automatic terminal retry.
    await this.flushEvents().catch(() => undefined);
  }
  private async flushEvents() {
    const d = structuredClone(await this.load());
    for (const row of [...(d.pendingEvents ?? [])]) {
      await this.deps.store.emitTradingActivityOnce(row.projectId, row.jobId, row.id, row.payload);
      d.pendingEvents = d.pendingEvents!.filter(p => p.id !== row.id);
      await this.commit(d);
    }
  }
  async coreCompleted(projectId: string, jobId: string): Promise<void> {
    // Only start() creates this opt-in. Loading a historical blocked job
    // cannot cause new providers, validation, proposals or journals.
    const s = (await this.load()).sessions.find(s => s.projectId === projectId && s.jobId === jobId);
    if (s?.finalization?.version === 1) await this.prepare(projectId, jobId);
  }
  private async project(projectId: string) { const detail = await this.deps.store.projectDetail(projectId); if (detail.project.templateId !== 'trading') throw Error('TRADING_WORKSPACE_REQUIRED'); return detail; }
  /** No market, provider, ledger or job side effects. Used before the UI can
   * offer Start and repeated by direct service callers at admission. */
  preflight(projectId: string) { return this.deps.store.prepareTradingProjectForRun(projectId); }
  private policy(d: TradingData, projectId: string) { return d.policies[projectId] ?? structuredClone(DEFAULT_RISK_POLICY); }
  /**
   * Bounded host facts for one trading-role prompt: mode, symbol, public
   * snapshot identity and the role's risk-policy subset — structured host
   * truth, not UI text. Credentials never appear; the vault does not exist
   * on this path. null when the project is not a Trading workspace (the
   * runner degrades honestly rather than prompt with foreign facts).
   */
  async promptContext(request: TradingRunnerContextRequest): Promise<string | null> {
    try { await this.project(request.projectId); } catch { return null; }
    const d = await this.load();
    const s = d.sessions.find(x => x.projectId === request.projectId && x.jobId === request.jobId) ?? null;
    const policy = this.policy(d, request.projectId);
    const policyHash = createHash('sha256').update(JSON.stringify(policy)).digest('hex').slice(0, 12);
    const environment = s === null ? 'not yet recorded' : s.environment === 'PAPER' ? 'PAPER (simulated) · execution engine: Mux' : 'SPOT_TESTNET (testnet — fake funds)';
    const approval = 'human approval is REQUIRED before any order; spot only — no leverage, futures or margin';
    const quote = policy.allowedQuoteAssets[0] ?? 'quote';
    const limits = `max notional per order ${policy.maxOrderNotional} ${quote}, max executed notional per day ${policy.maxDailyExecutedNotional} ${quote}, max open orders ${policy.maxOpenOrders}`;
    const bounds = `allowed symbols ${policy.allowedSymbols.join('/')}, quotes ${policy.allowedQuoteAssets.join('/')}, order types ${policy.orderTypes.join('/')}`;
    const roleLines: Record<string, string> = {
      manager: `risk policy (bounded): ${limits}; ${bounds}; market data max age ${policy.marketMaxAgeMs} ms; source max age ${policy.sourceMaxAgeMs} ms; ${approval}`,
      quant: `required limits: ${limits}; ${bounds}; ${approval}`,
      risk: `required limits: ${limits}; ${bounds}; market data max age ${policy.marketMaxAgeMs} ms; source max age ${policy.sourceMaxAgeMs} ms; ${approval}`,
      execution: `execution bounds: ${limits}; ${bounds}; ${approval}`,
      research: `research bounds: ${bounds}; ${approval}`,
    };
    let authoredFacts = '';
    if (s) {
      const detail = await this.deps.store.getJob(request.projectId, request.jobId);
      const risk = maturePacketInvocation(detail.job, 'risk', detail.invocations);
      if (risk) {
        try { const r = acceptedTradingPayload(detail.job, risk.invocation, 'trading.risk', reviewSchema);
          authoredFacts = `Authored independent Risk: ${r.verdict}; invocation ${risk.invocation.id}. Service validation status: ${s.finalization?.status ?? 'legacy/unverified'}.`;
        } catch { authoredFacts = 'Independent Risk final result is not yet host-validated.'; }
      }
      if (request.stage === 'summarize') {
        const facts = tradingTerminalFacts(detail.job, detail.invocations, s, d.attempts.find(a => a.preview.proposalId === s.proposalId));
        authoredFacts += '\nFinal TradingJournal contract: return only one JSON object with version=1, decisionRef, reviewRef, evidenceHash, outcomeHash, verdict, review and a concise report string. Copy exact identities/outcome hashes from the following host facts; describe limitations and unresolved orders honestly. This report grants no approval. ' + promptJson({ decisionRef: facts.decisionRef, reviewRef: facts.reviewRef, evidenceHash: facts.evidenceHash, outcomeHash: facts.outcomeHash, verdict: facts.decision.verdict, review: facts.review.verdict, outcome: facts.outcome });
      }
    }
    return [
      'Trading Studio host facts (authoritative, bounded to this role):',
      `environment: ${environment} · research market: LIVE_PUBLIC`,
      `venue: ${s?.venueId ?? d.projectVenues?.[request.projectId]?.venueId ?? DEFAULT_TRADING_VENUE_ID}`,
      ...(s !== null ? [`symbol: ${s.snapshot.symbol} · snapshot ${s.snapshot.id} quote acquired ${new Date(s.snapshot.capturedAt).toISOString()} · price ${s.snapshot.price} · spread ${s.snapshot.spreadBps.toFixed(2)} bps`, `Host validation: ${s.finalization?.status ?? 'legacy/unverified'}; stored verdict ${s.verdict}. Candle close times measure candle history, not quote acquisition time.`] : []),
      ...(authoredFacts ? [authoredFacts] : []),
      ...(s?.environment === 'PAPER' && ['manager', 'quant', 'risk'].includes(request.role) ? ['Recorded PAPER account facts (as of ' + new Date(this.now()).toISOString() + '): ' + promptJson({ balances: d.paper.balances, feeBps: d.paper.feeBps, openOrders: d.paper.orders.filter(o => ['NEW', 'PARTIALLY_FILLED', 'UNKNOWN'].includes(o.result.status)).length, dailyReservedNotional: d.attempts.filter(a => a.preview.environment === 'PAPER' && a.approvalId && ['SUBMITTING', 'UNKNOWN', 'SETTLED'].includes(a.state) && ((a.submittedAt ?? a.preview.createdAt) >= Date.parse(new Date(this.now()).toISOString().slice(0, 10)) || open(a))).reduce((sum, a) => add(sum, a.preview.notional), '0') })] : []),
      `work packet: ${request.workPackageId ?? 'unscoped'} · role: ${request.role} · seat: ${request.seatRole} · phase: ${request.phase}`,
      `risk policy hash: ${policyHash}`,
      roleLines[request.role] ?? approval,
    ].join('\n');
  }
  async state(projectId: string): Promise<TradingState> {
    await this.project(projectId); const d = await this.load();
    // Source accounting derives from completed research receipts while the
    // run is live, from the finalized evidence packet after prepare() — the
    // same completed-receipt ledger Mission Control and Replay count.
    const sessions = await Promise.all(d.sessions.filter(s => s.projectId === projectId).map(async s => {
      const detail = await this.deps.store.getJob(projectId, s.jobId).catch(() => null);
      const observedSources = detail ? packetReceiptSources(detail.job, detail.invocations, 'research') : [];
      const citedSources = dedupeSources(s.evidence?.sources ?? []);
      let review = s.review;
      const risk = detail ? maturePacketInvocation(detail.job, 'risk', detail.invocations) : null;
      if (risk && detail) { try { review = acceptedTradingPayload(detail.job, risk.invocation, 'trading.risk', reviewSchema).verdict; } catch { /* Unverified stays explicit. */ } }
      return { ...s, review, sources: observedSources, observedSources, citedSources };
    }));
    return structuredClone({ ...backfillTradingVenue(d.projectVenues?.[projectId] ?? {}), policy: this.policy(d, projectId), sessions, attempts: d.attempts.filter(a => sessions.some(s => s.jobId === a.preview.jobId)), paperBalances: d.paper.balances, paperFeeBps: d.paper.feeBps, automationBlock: this.deps.gateway === undefined ? 'TRADING_PROVIDER_TOOL_ISOLATION_UNAVAILABLE' : null });
  }
  /**
   * Graceful-shutdown settlement (Part H): the durable Trading ledger never
   * outlives the app mid-decision. A still-RESEARCHING session settles on
   * the canonical 'WAIT' verdict with the truthful shutdown cause; open
   * order approvals expire (their execution capabilities die with the
   * process). Runs while the runner has already cancelled the owning jobs
   * and providers still answer; never throws to the quit path.
   */
  async settleShutdown(cause: 'APP_SHUTDOWN' | 'RESTART_INTERRUPTED'): Promise<{ sessions: number; attempts: number }> {
    return this.serial(async () => {
      try {
        const d = structuredClone(await this.load());
        let sessions = 0, attempts = 0;
        for (const s of d.sessions) {
          if (s.verdict !== 'RESEARCHING') continue;
          if (s.finalization) {
            s.finalization = { ...s.finalization, status: 'validation_failed', error: { code: cause, stage: 'analysis' } };
            sessions++;
            continue;
          }
          s.verdict = 'WAIT';
          s.reason = cause === 'APP_SHUTDOWN' ? 'APP_SHUTDOWN_BEFORE_DECISION' : 'RESTART_INTERRUPTED';
          sessions++;
          await this.event(s, 'session-shutdown-settled', { cause }).catch(() => undefined);
        }
        for (const a of d.attempts) {
          if (a.state === 'AWAITING_APPROVAL') { a.state = 'EXPIRED'; a.reason = cause; attempts++; }
          else if (a.state === 'APPROVED') { a.state = 'EXPIRED'; a.reason = 'APP_SHUTDOWN_CAPABILITY_REVOKED'; attempts++; }
        }
        if (sessions > 0 || attempts > 0) await this.commit(d);
        return { sessions, attempts };
      } catch {
        return { sessions: 0, attempts: 0 };
      }
    });
  }
  setPaperFee(projectId: string, feeBps: number) { return this.serial(async () => {
    await this.project(projectId); z.number().int().min(0).max(100).parse(feeBps);
    const d = structuredClone(await this.load());
    if (d.attempts.some(a => a.preview.environment === 'PAPER' && (open(a) || ['AWAITING_APPROVAL', 'APPROVED'].includes(a.state)))) throw Error('RESOLVE_PAPER_ORDERS_BEFORE_FEE_CHANGE');
    d.paper.feeBps = feeBps; await this.commit(d); return this.state(projectId);
  }); }
  async setPolicy(projectId: string, input: unknown) { const state = await this.serial(async () => {
    await this.project(projectId); const policy = policySchema.parse(input); const d = structuredClone(await this.load());
    if (d.attempts.some(open)) throw Error('OPEN_ORDERS_PREVENT_POLICY_CHANGE');
    d.policies[projectId] = policy;
    for (const a of d.attempts) if (d.sessions.some(s => s.projectId === projectId && s.jobId === a.preview.jobId) && ['AWAITING_APPROVAL', 'APPROVED'].includes(a.state)) { a.state = 'EXPIRED'; a.reason = 'POLICY_CHANGED_REAPPROVAL_REQUIRED'; }
    await this.commit(d); return this.state(projectId);
  });
    for (const session of state.sessions) {
      const attempt = state.attempts.find(a => a.preview.proposalId === session.proposalId);
      if (session.finalization && attempt?.state === 'EXPIRED' && attempt.reason === 'POLICY_CHANGED_REAPPROVAL_REQUIRED')
        await this.runJournal(session, await this.project(projectId), attempt.preview.proposalId);
    }
    return this.state(projectId);
  }
  start(input: { projectId: string; symbol: string; environment: ExecutionEnvironment; objective: string; venueId?: string; venueConnectionId?: string | null }) { return this.serial(async () => {
    const v = z.object({ projectId: z.string().min(1), symbol: z.string().min(1).max(32), environment: z.enum(['PAPER', 'SPOT_TESTNET']), objective: z.string().trim().min(1).max(2000), venueId: z.string().min(1).max(128).optional(), venueConnectionId: z.string().min(1).max(128).nullable().optional() }).strict().parse(input);
    const detail = await this.preflight(v.projectId);
    if (!detail.project.workspaceRef) throw Error('TRADING_WORKSPACE_BINDING_REQUIRED');
    if (detail.jobs.some(j => !['completed', 'failed', 'cancelled', 'interrupted', 'outcome-unknown'].includes(j.state))) throw Error('TRADING_RUN_ACTIVE');
    const d = structuredClone(await this.load());
    if (d.attempts.some(a => ['AWAITING_APPROVAL', 'APPROVED'].includes(a.state) || open(a))) throw Error('TRADING_PROPOSAL_UNRESOLVED');
    const previous = backfillTradingVenue(d.projectVenues?.[v.projectId] ?? {});
    const venueId = v.venueId ?? previous.venueId;
    const selection = backfillTradingVenue({ ...(venueId === previous.venueId ? previous : { venueId }), ...(v.venueConnectionId !== undefined ? { venueConnectionId: v.venueConnectionId } : {}) });
    const selectedAdapter = this.venues.requireMode(selection.venueId, v.environment);
    // A supplied connection identity must resolve before any remote read.
    if (v.environment === 'SPOT_TESTNET') selectedAdapter.execution(v.environment, selection.venueConnectionId);
    const market = this.venues.market({ venueId: selection.venueId, environment: 'PUBLIC', symbol: v.symbol });
    const observedSnapshot = await market.snapshot(v.symbol);
    if (observedSnapshot.venueId !== undefined && observedSnapshot.venueId !== selection.venueId) throw Error('TRADING_VENUE_MISMATCH');
    const snapshot = { ...observedSnapshot, venueId: selection.venueId }, q = quant(snapshot);
    const venue = this.venues.market({ venueId: selection.venueId, environment: v.environment === 'PAPER' ? 'PUBLIC' : 'TESTNET', symbol: v.symbol });
    const rules = await venue.getSymbolRules(v.symbol);
    if (rules.venueId !== undefined && rules.venueId !== selection.venueId) throw Error('TRADING_VENUE_MISMATCH');
    const policy = this.policy(d, v.projectId);
    const tick = rules.filters.find(f => f.filterType === 'PRICE_FILTER')?.tickSize;
    const step = rules.filters.find(f => f.filterType === 'LOT_SIZE')?.stepSize;
    if (tick === undefined || step === undefined) throw Error('SYMBOL_FILTERS_INCOMPLETE');
    const price = normalizeDown(snapshot.ask, String(tick));
    const candidate = { symbol: v.symbol, side: 'BUY', type: 'LIMIT', price, quantity: positionSize(policy.maxOrderNotional, price, String(step)) };
    const host = { ...selection, execution: v.environment, researchMarket: 'LIVE_PUBLIC', snapshot, quant: q, rules, policy, candidate,
      simulation: backtest(snapshot.candles.filter(c => c.closeTime < snapshot.serverTime), 20, d.paper.feeBps) };
    const artifact = await this.deps.store.artifactPut({ projectId: v.projectId, name: 'Trading research — public market packet', content: `${v.objective}\n\nHost packet (public data, deterministic calculations; candidate is not a recommendation):\n${promptJson(host)}` });
    const job = await this.deps.runner.start({ projectId: v.projectId, clientRequestId: randomUUID(), objective: v.objective,
      instructionArtifactId: artifact.id, targetMode: 'team', targetOfficeId: null, targetBotId: null, selectedWorkerIds: [], advisorIds: [] });
    const session: TradingSession = { ...selection, projectId: v.projectId, jobId: job.id, environment: v.environment, snapshot, quant: q, evidence: null, verdict: 'RESEARCHING', review: 'PENDING', reason: null, proposalId: null, finalization: { version: 1, status: 'analysis_running' } };
    (d.projectVenues ??= {})[v.projectId] = selection;
    d.sessions.push(session); await this.commit(d);
    await this.event(session, 'research-started', { environment: v.environment, researchMarket: 'LIVE_PUBLIC' });
    await this.event(session, 'market-snapshot', { snapshot, quant: q });
    return { jobId: job.id };
  }); }
  private async event(s: TradingSession, action: string, facts: Record<string, unknown> = {}) {
    await this.deps.store.emitActivity(s.projectId, 'tool', 'runtime', { action, trading: true, venueId: s.venueId ?? DEFAULT_TRADING_VENUE_ID, environment: s.environment, researchMarket: 'LIVE_PUBLIC', ...facts }, { jobId: s.jobId });
  }
  private session(d: TradingData, projectId: string, jobId: string) { const s = d.sessions.find(s => s.projectId === projectId && s.jobId === jobId); if (!s) throw Error('TRADING_SESSION_NOT_FOUND'); return s; }
  private adapter(d: TradingData, s: TradingSession): TradingExecutionAdapter {
    const venue = this.venues.requireMode(s.venueId ?? DEFAULT_TRADING_VENUE_ID, s.environment);
    const market = venue.marketData('PUBLIC');
    return s.environment === 'SPOT_TESTNET' ? venue.execution(s.environment, s.venueConnectionId) : new PaperTradingAdapter(d.paper, market, () => market.snapshot(s.snapshot.symbol));
  }
  private async context(d: TradingData, s: TradingSession, adapter: TradingExecutionAdapter) {
    const orders = await adapter.getOpenOrders();
    const unresolved = d.attempts.filter(a => a.preview.environment === s.environment && ['UNKNOWN', 'SUBMITTING'].includes(a.state) && !orders.some(o => o.clientOrderId === a.clientOrderId));
    const day = new Date(this.now()).toISOString().slice(0, 10);
    // Conservative reservation: count full approved notional for submitted
    // orders, including unknowns. Never release a reservation on a timeout.
    const dailyNotional = d.attempts.filter(a => a.preview.environment === s.environment && a.approvalId && ((a.submittedAt ?? a.preview.createdAt) >= Date.parse(day) || open(a)) && ['SUBMITTING', 'UNKNOWN', 'SETTLED'].includes(a.state)).reduce((n, a) => add(n, a.preview.notional), '0');
    const market = this.venues.market({ venueId: s.venueId ?? DEFAULT_TRADING_VENUE_ID, environment: s.environment === 'PAPER' ? 'PUBLIC' : 'TESTNET', symbol: s.snapshot.symbol });
    const referencePrice = await market.referencePrice(s.snapshot.symbol);
    return { now: this.now(), referencePrice, openOrders: orders.length + unresolved.length,
      symbolOpenOrders: orders.filter(o => o.symbol === s.snapshot.symbol).length + unresolved.filter(a => a.preview.intent.symbol === s.snapshot.symbol).length,
      dailyNotional, weightedAverage: await market.weightedAverage(s.snapshot.symbol) };
  }
  async prepare(projectId: string, jobId: string) {
    const next = await this.serial(async () => {
    await this.project(projectId);
    await this.flushEvents().catch(() => undefined);
    const d = structuredClone(await this.load()); const s = this.session(d, projectId, jobId);
    if (s.finalization?.status === 'completed') return this.state(projectId);
    if (s.proposalId !== null) {
      const attempt = this.attempt(d, projectId, s.proposalId).a;
      if (['REJECTED', 'EXPIRED', 'UNKNOWN', 'SETTLED'].includes(attempt.state)) {
        const detail = await this.project(projectId);
        return async () => { await this.runJournal(s, detail, s.proposalId!); return this.state(projectId); };
      }
      return this.state(projectId);
    }
    const { job, invocations } = await this.deps.store.getJob(projectId, jobId);
    if (job.state !== 'completed') throw Error('RESEARCH_RUN_NOT_COMPLETED');
    const detail = await this.project(projectId);
    // Part J/K: packet identity is GENERIC office-layer identity — work
    // package id + office + seat role + step kind/stage. Free-form
    // `trading:*` notes are descriptive only and never consulted.
    const mgmt = detail.offices.find((o) => isManagement(o)) ?? detail.offices.find((o) => o.type === 'management') ?? null;
    const resolveInvocation = (name: string, match: (st: (typeof job.route)[number]) => boolean, seatRole: MuxBotSeatRole, role: string) => {
      // An assistance yield completes a scheduler checkpoint but cancels its
      // authoring invocation. Only the final resumed author can supply a
      // mature packet; earlier checkpoints must not shadow that result.
      const step = job.route.slice().reverse().find((st) => st.kind === 'invoke' && st.status === 'completed' && match(st)
        && invocations.some(i => i.id === st.invocationId && i.status === 'completed' && i.botId === st.botId));
      const inv = invocations.find((i) => i.id === step?.invocationId && i.status === 'completed' && i.botId === step?.botId);
      const bot = inv !== undefined ? job.snapshot.bots[inv.botId] : undefined;
      if (!step || !inv || !inv.providerSessionId || bot === undefined || seatRoleOf(bot) !== seatRole || !inv.resultText) throw Error(`MISSING_${name.toUpperCase()}_PACKET`);
      // tradingRole stays a second authority marker: when the seat declares
      // one it must equal the role this packet position requires.
      if (bot.tradingRole !== undefined && bot.tradingRole !== role) throw Error(`MISSING_${name.toUpperCase()}_PACKET`);
      return inv;
    };
    const read = (name: 'research' | 'quant' | 'challenge' | 'proposal' | 'risk', role: string) =>
      name === 'risk'
          ? resolveInvocation('risk', (st) => st.stage === 'review' && st.taskId === 'proposal', 'reviewer', role)
          : resolveInvocation(name, (st) => st.taskId === name && st.stage !== 'review', ({ research: 'researcher', quant: 'analyst', challenge: 'researcher', proposal: 'executor' } as const)[name], role);
    try {
      const events: { action: string; [key: string]: unknown }[] = [];
      // Manager output precedes execution-proposal validation: NO_TRADE/WAIT
      // declines that branch. The required pre-decision risk package in new
      // graphs is still mandatory on every outcome; historical plans lacking
      // that package retain their original contract.
      const research = read('research', 'research');
      const canonical = canonicalTradingDecision(job, invocations), manager = canonical.invocation;
      const q = acceptedTradingPayload(job, read('quant', 'quant'), 'trading.quant', quantResultSchema);
      const challenge = acceptedTradingPayload(job, read('challenge', 'research'), 'trading.challenge', challengeResultSchema);
      const evidence = acceptedTradingPayload(job, research, 'trading.research', evidenceSchema);
      // Source provenance needs actual native web tool observations, not just a model assertion.
      const researchTools = research.toolReceipts.map(r => `${r.kind} ${r.title} ${r.output ?? ''}`).join('\n');
      if (!/web|search|browse|fetch/i.test(researchTools)) throw Error('RESEARCH_TOOL_PROVENANCE_MISSING');
      // The same normalization the ledger applies — receipts persisted without
      // sources[] still count their observed result URLs.
      const observedUrls = new Set(research.toolReceipts.filter(r => r.state === 'completed').flatMap((r, i) => (r.sources ?? normalizeSearchResultSources(r, i)).map(source => source.url)));
      if (evidence.sources.some(source => !observedUrls.has(source.url))) throw Error('RESEARCH_SOURCE_RECEIPTS_MISSING');
      evidence.contradictoryEvidence = [...evidence.contradictoryEvidence, ...challenge.contradictoryEvidence];
      s.evidence = redactPayload(evidence as unknown as Record<string, unknown>) as unknown as typeof evidence;
      const decision = canonical.decision;
      const riskPacket = job.dispatchPlan?.packets.find(p => p.taskId === 'risk');
      let independentReview: z.infer<typeof reviewSchema> | null = null;
      if (riskPacket !== undefined) {
        if (!riskPacket.required || riskPacket.seatRole !== 'reviewer' || !['research', 'quant'].every(id => riskPacket.dependsOnTaskIds.includes(id))) throw Error('PREDECISION_RISK_CONTRACT_INVALID');
        if (!['research', 'quant'].every(id => job.workGraph?.packages[id]?.state === 'completed')) throw Error('PREDECISION_RISK_INPUTS_INCOMPLETE');
        const mature = maturePacketInvocation(job, 'risk', invocations);
        const owner = job.workGraph?.packages.risk?.ownerOfficeId;
        const reviewer = mature ? job.snapshot.bots[mature.invocation.botId] : undefined;
        if (!mature || !owner || !reviewer || !mature.invocation.providerSessionId || mature.step.stage !== 'execute'
          || mature.step.botId !== mature.invocation.botId || mature.step.officeId !== owner || reviewer.officeId !== owner
          || !riskPacket.allowedOfficeIds.includes(owner) || seatRoleOf(reviewer) !== 'reviewer'
          || reviewer.tradingRole !== undefined && reviewer.tradingRole !== 'risk') throw Error('MISSING_PREDECISION_RISK_PACKET');
        independentReview = acceptedTradingPayload(job, mature.invocation, 'trading.risk', reviewSchema);
        if (independentReview.evidenceSnapshotId !== s.snapshot.id) throw Error('PREDECISION_RISK_SNAPSHOT_MISMATCH');
        s.review = independentReview.verdict;
        events.push({ action: 'risk-review-challenge', verdict: independentReview.verdict, reasons: independentReview.reasons, invocationId: mature.invocation.id, phase: 'pre-decision', workPackageId: 'risk' });
      }
      // The recorded decision-gate verdict is authoritative — it is what
      // activated (or declined) execution prep. A terminal summary that
      // contradicts the ledger is a fail-closed contradiction, never a trade.
      const facts = tradingTerminalFacts(job, invocations, s);
      s.finalization = { ...s.finalization, version: 1, status: 'decision_recorded', decisionRef: manager.id, reviewRef: facts.reviewRef };
      delete s.finalization.error;
      for (const source of evidence.sources) events.push({ action: 'research-source-added', source });
      events.push({ action: 'quant-analysis-completed', quant: s.quant });
      if (decision.verdict === 'WAIT' || decision.verdict === 'NO_TRADE') {
        s.verdict = decision.verdict; s.reason = decision.reason;
        events.push({ action: 'manager-no-trade', verdict: s.verdict, reason: s.reason, decisionRef: manager.id, reviewRef: facts.reviewRef });
        await this.commitFacts(d, s, events);
        return async () => { await this.runJournal(s, detail); return this.state(projectId); };
      }
      if (independentReview !== null && independentReview.verdict !== 'PASS') throw Error('PREDECISION_RISK_NOT_PASS');
      // Trade verdict — the activated execution-prep and independent risk
      // packets are required (declined or missing = fail closed).
      const risk = read('risk', 'risk'), execution = read('proposal', 'execution');
      const review = acceptedTradingPayload(job, risk, 'trading.risk', reviewSchema);
      s.review = review.verdict;
      events.push({ action: 'risk-review-challenge', verdict: review.verdict, reasons: review.reasons, invocationId: risk.id });
      const policy = this.policy(d, projectId), errors = researchGate(evidence, s.snapshot, s.quant, policy, this.now(), s.venueId ?? DEFAULT_TRADING_VENUE_ID);
      if (errors.length) throw Error(errors[0]);
      if (!challenge.supported || review.verdict !== 'PASS' || review.evidenceSnapshotId !== s.snapshot.id) throw Error('INDEPENDENT_RISK_NOT_PASS');
      const intent = acceptedTradingPayload(job, execution, 'trading.intent', intentSchema);
      const canonicalIntent = (i: unknown) => JSON.stringify(intentSchema.parse(i));
      if ([q.intent, review.intent, decision.intent, ...(independentReview !== null ? [independentReview.intent] : [])].some(i => canonicalIntent(i) !== canonicalIntent(intent))) throw Error('INTENT_CHANGED_REVIEW_REQUIRED');
      if (intent.symbol !== s.snapshot.symbol || decision.verdict !== (s.environment === 'PAPER' ? 'PAPER_TRADE_REQUEST' : 'TESTNET_TRADE_REQUEST')) throw Error('ENVIRONMENT_OR_SYMBOL_MISMATCH');
      const adapter = this.adapter(d, s), rules = await adapter.getSymbolRules(intent.symbol), context = await this.context(d, s, adapter);
      const rejected = new TradingRiskGate().check(intent, rules, policy, context);
      if (rejected.length) throw Error(rejected[0]);
      const proposalId = randomUUID();
      const preview: OrderPreview = { proposalId, jobId, venue: s.snapshot.venue, venueId: s.venueId ?? DEFAULT_TRADING_VENUE_ID, venueConnectionId: s.venueConnectionId, environment: s.environment, intent, notional: mul(intent.quantity, intent.price ?? context.referencePrice),
        referencePrice: context.referencePrice, rules, evidence, quant: s.quant, managerRef: manager.id, riskRef: risk.id, executionRef: execution.id,
        policy, estimatedFees: s.environment === 'PAPER' ? mul(mul(intent.quantity, intent.price ?? context.referencePrice), (d.paper.feeBps / 10000).toFixed(8)) : null,
        createdAt: this.now(), expiresAt: this.now() + 60_000, riskResult: 'PASS', hash: '' };
      preview.hash = previewHash(preview);
      this.venues.assertOrder(s.venueId ?? DEFAULT_TRADING_VENUE_ID, { preview, clientOrderId: clientId(proposalId) }, s.venueConnectionId);
      await adapter.validateOrder(preview);
      d.attempts.push({ preview, approvalId: null, state: 'AWAITING_APPROVAL', clientOrderId: clientId(proposalId), result: null, reason: null });
      s.verdict = decision.verdict; s.reason = decision.reason; s.proposalId = proposalId;
      events.push({ action: 'manager-trade-request', verdict: s.verdict, managerRef: manager.id },
        { action: 'risk-gate-passed', proposalId, cap: policy.maxOrderNotional, notional: preview.notional },
        { action: 'order-preview-created', preview }, { action: 'human-approval-requested', proposalId, expiresAt: preview.expiresAt });
      await this.commitFacts(d, s, events);
    } catch (error) {
      const fresh = structuredClone(await this.load()), failed = this.session(fresh, projectId, jobId);
      const failure = error instanceof TradingResultError ? { code: error.code, stage: error.stage, invocationId: error.invocationId, contractId: error.contractId }
        : { code: safeError(error), stage: 'validation' };
      failed.finalization = { ...failed.finalization, version: 1, status: 'validation_failed', error: failure };
      await this.commitFacts(fresh, failed, [{ action: 'trading-validation-failed', ...failure }]);
    }
    return this.state(projectId);
    });
    return typeof next === 'function' ? next() : next;
  }
  private attempt(d: TradingData, projectId: string, proposalId: string) {
    const a = d.attempts.find(a => a.preview.proposalId === proposalId); if (!a) throw Error('PROPOSAL_NOT_FOUND');
    return { a, s: this.session(d, projectId, a.preview.jobId) };
  }
  private assertAttemptVenue(s: TradingSession, a: TradingAttempt): string {
    if (a.preview.environment !== s.environment) throw Error('TRADING_EXECUTION_MODE_MISMATCH');
    const venueId = s.venueId ?? DEFAULT_TRADING_VENUE_ID;
    this.venues.assertBinding(venueId, a.preview, s.venueConnectionId);
    return venueId;
  }
  async approve(projectId: string, proposalId: string, hash: string, choice: 'approve' | 'reject'): Promise<TradingState> {
    const next = await this.serial<TradingState | (() => Promise<TradingState>)>(async () => {
      await this.project(projectId); let d = structuredClone(await this.load()); const { a, s } = this.attempt(d, projectId, proposalId);
      if (!['approve', 'reject'].includes(choice)) throw Error('APPROVAL_CHOICE_INVALID');
      if (a.state !== 'AWAITING_APPROVAL') return this.state(projectId);
      if (!['PAPER_TRADE_REQUEST', 'TESTNET_TRADE_REQUEST'].includes(s.verdict) || s.review !== 'PASS' || s.proposalId !== proposalId) throw Error('APPROVAL_GATE_INCOMPLETE');
      if (a.preview.hash !== hash || previewHash(a.preview) !== hash) throw Error('PREVIEW_HASH_MISMATCH');
      if (choice === 'reject') {
        a.state = 'REJECTED'; a.reason = 'HUMAN_REJECTED'; await this.commit(d);
        await this.event(s, 'human-approval-rejected', { proposalId });
        // Journal law is branch-independent: the Manager's final TradingJournal
        // records the rejection truth through the real journal lane — never a
        // silent absence on the branch the user declined.
        const detail = await this.project(projectId);
        return async () => { await this.runJournal(s, detail, proposalId); return this.state(projectId); };
      }
      if (this.now() >= a.preview.expiresAt) { a.state = 'EXPIRED'; a.reason = 'APPROVAL_EXPIRED'; await this.commit(d); return this.state(projectId); }
      const venueId = this.assertAttemptVenue(s, a);
      this.venues.assertOrder(venueId, { preview: a.preview, clientOrderId: a.clientOrderId }, s.venueConnectionId);
      const adapter = this.adapter(d, s);
      // Refresh execution rules and price. An altered preview cannot consume consent.
      const rules = await adapter.getSymbolRules(a.preview.intent.symbol), context = await this.context(d, s, adapter);
      if (JSON.stringify(rules.filters) !== JSON.stringify(a.preview.rules.filters) || JSON.stringify(rules.exchangeFilters) !== JSON.stringify(a.preview.rules.exchangeFilters) || cmp(context.referencePrice, a.preview.referencePrice) !== 0 || JSON.stringify(this.policy(d, projectId)) !== JSON.stringify(a.preview.policy)) {
        a.state = 'EXPIRED'; a.reason = 'PREVIEW_CHANGED_REAPPROVAL_REQUIRED'; await this.commit(d); await this.event(s, 'risk-gate-rejected', { proposalId, reason: a.reason }); return this.state(projectId);
      }
      const errors = new TradingRiskGate().check(a.preview.intent, rules, this.policy(d, projectId), context);
      if (errors.length || this.now() >= a.preview.expiresAt || this.now() - s.snapshot.capturedAt > a.preview.policy.marketMaxAgeMs) {
        a.state = 'EXPIRED'; a.reason = errors[0] ?? 'STALE_MARKET_OR_APPROVAL'; await this.commit(d); await this.event(s, 'risk-gate-rejected', { proposalId, reason: a.reason }); return this.state(projectId);
      }
      await adapter.validateOrder(a.preview);
      if (this.now() >= a.preview.expiresAt) throw Error('APPROVAL_EXPIRED');
      // Part I/M: approval commits first as durable intent; execution itself is
      // ONLY reachable through a post-approval executor invocation whose scoped
      // surface carries the single-use capability bound below. No capability,
      // no execution — this method never calls the venue directly.
      a.approvalId = randomUUID(); a.state = 'APPROVED';
      await this.commit(d); await this.event(s, 'human-approval-approved', { proposalId, approvalId: a.approvalId });
      const detail = await this.project(projectId);
      const gateway = this.deps.gateway;
      const execOffice = detail.offices.find((o) => !isManagement(o) && o.department === 'quant');
      const executor = execOffice !== undefined ? detail.bots.find((b) => b.officeId === execOffice.id && seatRoleOf(b) === 'executor' && b.enabled && b.engineKind === 'provider') : undefined;
      if (gateway === undefined || execOffice === undefined || executor === undefined) {
        a.state = 'EXPIRED'; a.reason = 'EXECUTION_LANE_UNAVAILABLE'; await this.commit(d);
        await this.event(s, 'risk-gate-rejected', { proposalId, reason: a.reason });
        return this.state(projectId);
      }
      const executionInvocationId = randomUUID();
      try {
        const opened = gateway.openSurface({
          projectId, jobId: s.jobId, invocationId: executionInvocationId, officeId: execOffice.id,
          seatRole: 'executor', role: 'execution', workPackageId: 'execution',
          phase: 'post-approval', environment: s.environment, approvalId: a.approvalId,
        });
        const cap = gateway.issueExecutionCapability({
          projectId, jobId: s.jobId, workPackageId: 'execution', invocationId: executionInvocationId,
          proposalId, approvalId: a.approvalId, previewHash: a.preview.hash, environment: s.environment,
          symbol: a.preview.intent.symbol, side: a.preview.intent.side, type: a.preview.intent.type,
          quantity: a.preview.intent.quantity, price: a.preview.intent.price ?? null, expiresAt: a.preview.expiresAt,
        });
        a.executionCapabilityId = cap.capabilityId; a.executionRef = executionInvocationId; await this.commit(d);
        await this.event(s, 'post-approval-execution-scheduled', { proposalId, invocationId: executionInvocationId, capabilityId: cap.capabilityId, policyHash: opened.policy.policyHash, executor: executor.name });
      } catch (error) {
        await gateway.revokeForJob(s.jobId, 'capability-issue-failed').catch(() => undefined);
        a.state = 'EXPIRED'; a.reason = 'EXECUTION_LANE_UNAVAILABLE'; await this.commit(d);
        await this.event(s, 'risk-gate-rejected', { proposalId, reason: a.reason });
        return this.state(projectId);
      }
      // The post-approval Luna invocation — a NEW scoped invocation whose only
      // outbound execution lane is the capability-bound gateway tool. The model
      // turn itself never sees the capability; the tool call consumes it.
      return async () => {
        const execInvocation = await this.deps.runner.runScopedInvocation({
          projectId, jobId: s.jobId, invocationId: executionInvocationId, stepId: 'post-approval-execution',
          officeId: execOffice.id, botId: executor.id, seatRole: 'executor', workPackageId: 'execution',
          phase: 'post-approval', environment: s.environment, approvalId: a.approvalId,
          instructions: `Post-approval execution lane. The human approved proposal ${proposalId} (preview hash ${a.preview.hash.slice(0, 16)}…). Call ONLY trading_execution_request with {"proposalId":"${proposalId}"} to submit the exact approved order through the host, then use trading_reconcile_status once to confirm the observed status, then reply with the ExecutionResultPacket JSON you observed. Do not invent, modify, or substitute any order field.`,
        }).catch(async () => {
          // A pre-invocation failure (seat check etc.) never reached the runner's
          // own settle-finally — close the pre-opened surface deterministically.
          await gateway.closeSurface(executionInvocationId, 'post-approval-failed').catch(() => undefined);
          return null;
        });
        const journal = await this.serial(async () => {
          d = structuredClone(await this.load());
          const settled = this.attempt(d, projectId, proposalId).a;
          if (settled.state === 'APPROVED') {
            // The invocation ended without consuming the capability — the approval
            // cannot be replayed; expire the attempt rather than leave it armed.
            settled.state = 'EXPIRED'; settled.reason = 'EXECUTION_INVOCATION_INCOMPLETE';
            await this.commit(d);
            await this.event(s, 'risk-gate-rejected', { proposalId, reason: settled.reason });
            return false;
          }
          // ExecutionResultPacket → return to Management → final journal invocation.
          await this.event(s, 'execution-result-packet', { proposalId, invocationId: executionInvocationId, result: settled.result, executionInvocationStatus: execInvocation?.status ?? 'failed' });
          return true;
        });
        await this.runJournal(s, detail, proposalId);
        return this.state(projectId);
      };
    });
    if (typeof next === 'function') return next();
    const state = next, attempt = state.attempts.find(a => a.preview.proposalId === proposalId);
    const session = state.sessions.find(s => s.jobId === attempt?.preview.jobId);
    if (session && attempt && ['REJECTED', 'EXPIRED', 'UNKNOWN', 'SETTLED'].includes(attempt.state)) {
      await this.runJournal(session, await this.project(projectId), proposalId);
      return this.state(projectId);
    }
    return state;
  }

  /** Part L: the final TradingJournal is a REAL Management invocation output
   * — never a host receipt substituting for the Manager's synthesis turn.
   * Withheld (honest event) when required terminal packets are absent or the
   * manager lane cannot run; a withheld journal records no managerRef. */
  private readonly journalWork = new Map<string, Promise<void>>();
  private async runJournal(s: TradingSession, detail: Awaited<ReturnType<TradingService['project']>>, proposalId?: string): Promise<void> {
    const existing = this.journalWork.get(s.jobId);
    if (existing) return existing;
    const work = this.finalizeJournal(s.projectId, s.jobId, detail, proposalId);
    this.journalWork.set(s.jobId, work);
    try { await work; } finally { if (this.journalWork.get(s.jobId) === work) this.journalWork.delete(s.jobId); }
  }
  private async finalizeJournal(projectId: string, jobId: string, detail: Awaited<ReturnType<TradingService['project']>>, proposalId?: string): Promise<void> {
    let journalInvocationId: string | undefined;
    try {
      const plan = await this.serial(async () => {
        await this.flushEvents().catch(() => undefined);
        const d = structuredClone(await this.load()), session = this.session(d, projectId, jobId);
        const { job, invocations } = await this.deps.store.getJob(projectId, jobId);
        const attempt = proposalId ? this.attempt(d, projectId, proposalId).a : undefined;
        const facts = tradingTerminalFacts(job, invocations, session, attempt);
        if (session.finalization?.journal?.outcomeHash === facts.outcomeHash && session.finalization.status === 'completed') return null;
        let pending = session.finalization?.pendingJournal;
        if (pending && pending.outcomeHash !== facts.outcomeHash) {
          const old = invocations.find(i => i.id === pending!.invocationId);
          if (old && ['queued', 'running', 'waiting-approval'].includes(old.status)) throw new TradingResultError('HOST_OUTCOME_CHANGED_DURING_JOURNAL', 'journal', old.id);
          delete session.finalization!.pendingJournal;
          pending = undefined;
        }
        const summaryStep = !attempt ? job.route.find(st => st.kind === 'invoke' && st.stage === 'summarize' && st.status === 'completed' && st.botId === facts.invocation.botId) : undefined;
        const retained = invocations.find(i => i.id === (pending?.invocationId ?? summaryStep?.invocationId));
        if (retained?.status === 'completed') {
          const journal = validateTradingJournal(job, retained, facts);
          await this.persistJournal(d, session, attempt, retained.id, journal);
          return null;
        }
        if (pending) throw new TradingResultError('JOURNAL_INTERRUPTED_REQUIRES_RECOVERY', 'journal', pending.invocationId);
        // A new normal summary should already contain the adequate authored
        // journal. If absent, reuse the existing scoped Manager lane exactly once.
        const mgmt = detail.offices.find(o => isManagement(o));
        const manager = mgmt ? detail.bots.find(b => b.id === facts.invocation.botId && b.officeId === mgmt.id && b.enabled && b.engineKind === 'provider') : undefined;
        if (!this.deps.gateway || !mgmt || !manager) throw new TradingResultError('MANAGER_LANE_UNAVAILABLE', 'journal');
        const invocationId = randomUUID();
        session.finalization = { ...session.finalization, version: 1, status: 'journal_pending', decisionRef: facts.decisionRef, reviewRef: facts.reviewRef,
          pendingJournal: { invocationId, outcomeHash: facts.outcomeHash, startedAt: this.now() } };
        delete session.finalization.error;
        await this.commitFacts(d, session, [{ action: 'trading-journal-pending', invocationId, outcomeHash: facts.outcomeHash, decisionRef: facts.decisionRef }]);
        return { session, facts, invocationId, officeId: mgmt.id, botId: manager.id };
      });
      if (!plan) return;
      journalInvocationId = plan.invocationId;
      const gateway = this.deps.gateway!;
      gateway.openSurface({ projectId, jobId, invocationId: journalInvocationId, officeId: plan.officeId, seatRole: 'manager', role: 'manager', workPackageId: 'journal', phase: 'journal', environment: plan.session.environment, approvalId: null });
      await this.deps.runner.runScopedInvocation({ projectId, jobId, invocationId: journalInvocationId, stepId: 'final-journal', officeId: plan.officeId, botId: plan.botId,
        seatRole: 'manager', workPackageId: 'journal', phase: 'journal', environment: plan.session.environment, approvalId: null,
        instructions: 'Final TradingJournal. Return one JSON object containing version=1, decisionRef, reviewRef, evidenceHash, outcomeHash, verdict, review, and a concise report string. Copy the supplied identities and hashes exactly. Describe the actual host outcome and limitations; do not infer approval, a fill or settlement from an order request. A submission tool is optional and never itself completion proof. Host facts: ' + promptJson({ decisionRef: plan.facts.decisionRef, reviewRef: plan.facts.reviewRef, evidenceHash: plan.facts.evidenceHash, outcomeHash: plan.facts.outcomeHash, verdict: plan.facts.decision.verdict, review: plan.facts.review.verdict, outcome: plan.facts.outcome }),
      });
      await this.serial(async () => {
        const d = structuredClone(await this.load()), session = this.session(d, projectId, jobId);
        const attempt = proposalId ? this.attempt(d, projectId, proposalId).a : undefined;
        const { job, invocations } = await this.deps.store.getJob(projectId, jobId);
        const facts = tradingTerminalFacts(job, invocations, session, attempt);
        if (facts.outcomeHash !== plan.facts.outcomeHash) throw new TradingResultError('HOST_OUTCOME_CHANGED_DURING_JOURNAL', 'journal', journalInvocationId);
        const durable = invocations.find(i => i.id === journalInvocationId);
        if (!durable) throw new TradingResultError('JOURNAL_DURABLE_RESULT_MISSING', 'journal', journalInvocationId);
        await this.persistJournal(d, session, attempt, durable.id, validateTradingJournal(job, durable, facts));
      });
    } catch (error) {
      if (journalInvocationId) await this.deps.gateway?.closeSurface(journalInvocationId, 'journal-failed').catch(() => undefined);
      await this.serial(async () => {
        const d = structuredClone(await this.load()), session = this.session(d, projectId, jobId);
        const failure = error instanceof TradingResultError ? { code: error.code, stage: error.stage, invocationId: error.invocationId, contractId: error.contractId } : { code: safeError(error), stage: 'journal', invocationId: journalInvocationId };
        session.finalization = { ...session.finalization, version: 1, status: 'journal_failed', error: failure };
        await this.commitFacts(d, session, [{ action: 'trading-journal-withheld', proposalId: proposalId ?? null, ...failure }]);
      });
    }
  }
  private async persistJournal(d: TradingData, s: TradingSession, attempt: TradingAttempt | undefined, invocationId: string, journal: import('zod').z.infer<typeof import('./result-contract.js').journalResultSchema>) {
    s.finalization = { version: 1, status: 'completed', decisionRef: journal.decisionRef, reviewRef: journal.reviewRef, journalRef: invocationId,
      ...(!attempt ? { summaryRef: invocationId } : {}), journal: { version: 1, invocationId, decisionRef: journal.decisionRef, reviewRef: journal.reviewRef, evidenceHash: journal.evidenceHash, outcomeHash: journal.outcomeHash, report: journal.report, committedAt: this.now() } };
    if (attempt) attempt.journalRef = invocationId;
    await this.commitFacts(d, s, [{ action: 'trading-journal-completed', proposalId: attempt?.preview.proposalId ?? null, verdict: journal.verdict, review: journal.review,
      managerRef: invocationId, decisionRef: journal.decisionRef, reviewRef: journal.reviewRef, evidenceHash: journal.evidenceHash, outcomeHash: journal.outcomeHash,
      result: attempt?.result ?? null, journal: s.finalization.journal, simulated: s.environment === 'PAPER' }]);
  }

  /** Capability-bound execution lane: the ONLY place an approved order
   * reaches the venue. Revalidates the full binding — attempt, approval,
   * preview hash, normalized intent — then places exactly the approved
   * preview. */
  private async executeApproved(cap: TradingExecutionCapability, _args: Record<string, unknown>): Promise<TradingToolResult> {
    return this.serial(async () => {
      const deny = (code: string): TradingToolResult => ({ content: [{ type: 'text', text: code }], isError: true });
      const d = structuredClone(await this.load());
      let a: TradingAttempt, s: TradingSession;
      try { ({ a, s } = this.attempt(d, cap.projectId, cap.proposalId)); } catch { return deny('PROPOSAL_NOT_FOUND'); }
      if (a.approvalId !== cap.approvalId) return deny('TRADING_APPROVAL_MISMATCH');
      if (a.preview.hash !== cap.previewHash || a.preview.jobId !== cap.jobId) return deny('TRADING_PROPOSAL_MISMATCH');
      const i = a.preview.intent;
      if (i.symbol !== cap.symbol || i.side !== cap.side || i.type !== cap.type || i.quantity !== cap.quantity || (cap.price !== null && i.price !== cap.price)) return deny('TRADING_PROPOSAL_MISMATCH');
      if (a.state !== 'APPROVED') return deny('TRADING_ORDER_STATE_INVALID');
      if (this.now() >= a.preview.expiresAt) return deny('APPROVAL_EXPIRED');
      const venueId = this.assertAttemptVenue(s, a);
      this.venues.assertOrder(venueId, { preview: a.preview, clientOrderId: a.clientOrderId }, s.venueConnectionId);
      const adapter = this.adapter(d, s);
      a.state = 'SUBMITTING'; a.submittedAt = this.now();
      // Durable intent FIRST. On crash or save failure: never resubmit.
      await this.commit(d);
      try {
        a.result = await adapter.placeOrder(a.preview, a.clientOrderId);
        a.state = a.result.status === 'UNKNOWN' ? 'UNKNOWN' : 'SETTLED';
        await this.commit(d);
      } catch (error) {
        const fresh = structuredClone(await this.load()); const current = this.attempt(fresh, cap.projectId, cap.proposalId).a;
        current.state = 'UNKNOWN'; current.reason = safeError(error);
        await this.commit(fresh);
        await this.event(s, 'order-status-unknown', { proposalId: cap.proposalId, clientOrderId: a.clientOrderId, reason: current.reason });
        return deny('ORDER_STATUS_UNKNOWN');
      }
      await this.event(s, s.environment === 'PAPER' ? 'paper-order-submitted' : 'testnet-order-submitted', { proposalId: cap.proposalId, clientOrderId: a.clientOrderId, result: a.result });
      await this.event(s, `order-${a.result!.status.toLowerCase().replace('_', '-')}`, { proposalId: cap.proposalId, result: a.result });
      return { content: [{ type: 'text', text: JSON.stringify({ kind: 'ExecutionResultPacket', proposalId: cap.proposalId, approvalId: cap.approvalId, clientOrderId: a.clientOrderId, result: a.result, environment: s.environment, invocationId: cap.invocationId }) }] };
    });
  }
  async reconcile(projectId: string, proposalId: string, cancel = false, finalize = true) { const state = await this.serial(async () => {
    await this.project(projectId); const d = structuredClone(await this.load()); const { a, s } = this.attempt(d, projectId, proposalId);
    if (!a.approvalId || !['SUBMITTING', 'UNKNOWN', 'SETTLED'].includes(a.state)) throw Error('ORDER_NOT_SUBMITTED');
    const venueId = this.assertAttemptVenue(s, a);
    this.venues.requireReconciliation(venueId, s.environment);
    const adapter = this.adapter(d, s);
    try {
      // Always query first, including cancellation after an unknown placement.
      a.result = await adapter.getOrder(a.preview.intent.symbol, a.clientOrderId);
      if (cancel && ['NEW', 'PARTIALLY_FILLED'].includes(a.result.status)) a.result = await adapter.cancelOrder(a.preview.intent.symbol, a.clientOrderId);
      a.state = a.result.status === 'UNKNOWN' ? 'UNKNOWN' : 'SETTLED'; a.reason = null;
    } catch (error) {
      a.state = 'UNKNOWN'; a.reason = this.venues.get(s.venueId ?? DEFAULT_TRADING_VENUE_ID).isOrderAbsence(error) ? 'ABSENCE_NOT_DEFINITIVE_NO_RETRY' : safeError(error);
    }
    if (s.finalization?.journal) {
      const { job, invocations } = await this.deps.store.getJob(projectId, s.jobId);
      if (tradingTerminalFacts(job, invocations, s, a).outcomeHash !== s.finalization.journal.outcomeHash)
        s.finalization = { ...s.finalization, status: 'journal_pending', error: { code: 'ORDER_OUTCOME_UPDATED', stage: 'journal' } };
    }
    await this.commitFacts(d, s, [{ action: a.state === 'UNKNOWN' ? 'order-status-unknown' : `order-${a.result!.status.toLowerCase().replace('_', '-')}`, proposalId, result: a.result, reason: a.reason, reconciliation: true }]);
    return this.state(projectId);
  });
    const session = state.sessions.find(s => s.proposalId === proposalId);
    // A provider's execution tool returns first; its owning executor finalizes
    // the journal after it settles. An in-flight journal will reject changed facts.
    if (finalize && session && !this.journalWork.has(session.jobId)) {
      await this.runJournal(session, await this.project(projectId), proposalId);
      return this.state(projectId);
    }
    return state;
  }

  // ── Gateway data-plane handlers (bounded reads; authority lives in the
  // gateway, data lives here). Each resolves the session by the invocation's
  // own scope — a call can never cross project/job boundaries. ────────────

  private async gatewaySession(scope: TradingSurfaceScope): Promise<{ s: TradingSession; d: TradingData }> {
    const d = await this.load();
    const s = d.sessions.find((x) => x.projectId === scope.projectId && x.jobId === scope.jobId);
    if (s === undefined) throw Error('TRADING_SESSION_NOT_FOUND');
    return { s, d };
  }

  private toolText(v: unknown): TradingToolResult {
    return { content: [{ type: 'text', text: typeof v === 'string' ? v : JSON.stringify(v) }] };
  }

  private async toolMarketSnapshot(_args: Record<string, unknown>, scope: TradingSurfaceScope): Promise<TradingToolResult> {
    const { s } = await this.gatewaySession(scope);
    if (scope.assistScope != null) {
      if (!(scope.assistScope.allowedEvidenceRefs ?? []).includes(s.snapshot.id)) throw Error('ASSISTANCE_EVIDENCE_OUT_OF_SCOPE');
      // A scoped read consumes cached evidence only. Refreshing symbol rules
      // would open the adapter's ambient network authority.
      return this.toolText({ snapshot: s.snapshot });
    }
    const venue = this.venues.market({ venueId: s.venueId ?? DEFAULT_TRADING_VENUE_ID, environment: s.environment === 'PAPER' ? 'PUBLIC' : 'TESTNET', symbol: s.snapshot.symbol });
    const rules = await venue.getSymbolRules(s.snapshot.symbol);
    return this.toolText({ snapshot: s.snapshot, rules });
  }

  private async toolPacketRead(args: Record<string, unknown>, scope: TradingSurfaceScope): Promise<TradingToolResult> {
    const taskId = String(args.taskId ?? '');
    if (scope.assistScope != null && !(scope.assistScope.allowedPacketRefs ?? []).includes(taskId)) throw Error('ASSISTANCE_PACKET_OUT_OF_SCOPE');
    const { job, invocations } = await this.deps.store.getJob(scope.projectId, scope.jobId);
    const inv = maturePacketInvocation(job, taskId, invocations, { ownReview: scope.role === 'risk' })?.invocation;
    if (!inv || inv.resultText === null) throw Error('PACKET_UNAVAILABLE');
    return this.toolText(inv.acceptedResult?.state === 'validated' ? inv.acceptedResult.payload : inv.resultText);
  }

  private async toolQuantPacket(_args: Record<string, unknown>, scope: TradingSurfaceScope): Promise<TradingToolResult> {
    const { s } = await this.gatewaySession(scope);
    if (scope.assistScope != null && !(scope.assistScope.allowedEvidenceRefs ?? []).includes(s.snapshot.id)) throw Error('ASSISTANCE_EVIDENCE_OUT_OF_SCOPE');
    return this.toolText({ snapshotId: s.snapshot.id, quant: s.quant });
  }

  private async toolBacktest(args: Record<string, unknown>, scope: TradingSurfaceScope): Promise<TradingToolResult> {
    const { s, d } = await this.gatewaySession(scope);
    if (scope.assistScope != null && !(scope.assistScope.allowedEvidenceRefs ?? []).includes(s.snapshot.id)) throw Error('ASSISTANCE_EVIDENCE_OUT_OF_SCOPE');
    const fast = typeof args.fastPeriod === 'number' ? Math.floor(args.fastPeriod) : 20;
    return this.toolText(backtest(s.snapshot.candles.filter((c) => c.closeTime < s.snapshot.serverTime), fast, d.paper.feeBps));
  }

  private async toolRiskCheck(args: Record<string, unknown>, scope: TradingSurfaceScope): Promise<TradingToolResult> {
    if (scope.assistScope != null) throw Error('ASSISTANCE_ACCOUNT_ACCESS_DENIED');
    const { s, d } = await this.gatewaySession(scope);
    const intent = intentSchema.parse(args.intent);
    const adapter = this.adapter(d, s);
    const rules = await adapter.getSymbolRules(intent.symbol);
    const context = await this.context(d, s, adapter);
    return this.toolText({ rejected: new TradingRiskGate().check(intent, rules, this.policy(d, scope.projectId), context) });
  }

  private async toolOrderPreview(_args: Record<string, unknown>, scope: TradingSurfaceScope): Promise<TradingToolResult> {
    const { s, d } = await this.gatewaySession(scope);
    const a = d.attempts.find((x) => x.preview.proposalId === s.proposalId && x.preview.jobId === scope.jobId);
    if (a === undefined) throw Error('PREVIEW_UNAVAILABLE');
    if (scope.assistScope != null && !(scope.assistScope.allowedEvidenceRefs ?? []).includes(a.preview.proposalId)) throw Error('ASSISTANCE_EVIDENCE_OUT_OF_SCOPE');
    return this.toolText(a.preview);
  }

  private async toolReconcileStatus(_args: Record<string, unknown>, scope: TradingSurfaceScope): Promise<TradingToolResult> {
    if (scope.assistScope != null) throw Error('ASSISTANCE_ACCOUNT_ACCESS_DENIED');
    const { s, d } = await this.gatewaySession(scope);
    const a = d.attempts.find((x) => x.preview.proposalId === s.proposalId && x.preview.jobId === scope.jobId);
    if (a === undefined || a.approvalId === null) throw Error('ORDER_NOT_SUBMITTED');
    // Paper status reads may fill a resting order. Use the same serialized,
    // durable reconciliation lane as the UI so balances and attempt status
    // cannot diverge or disappear after restart.
    const state = await this.reconcile(scope.projectId, a.preview.proposalId, false, false);
    const observed = state.attempts.find(x => x.preview.proposalId === a.preview.proposalId)!;
    return this.toolText({ proposalId: a.preview.proposalId, state: observed.state, observed: observed.result, reason: observed.reason });
  }

  private async toolJournalSubmit(args: Record<string, unknown>, scope: TradingSurfaceScope): Promise<TradingToolResult> {
    const { s } = await this.gatewaySession(scope);
    await this.event(s, 'trading-journal-submitted', { verdict: String(args.verdict).slice(0, 64), reason: typeof args.reason === 'string' ? args.reason.slice(0, 2000) : null, invocationId: scope.invocationId });
    return this.toolText({ ok: true, jobId: scope.jobId });
  }
}
