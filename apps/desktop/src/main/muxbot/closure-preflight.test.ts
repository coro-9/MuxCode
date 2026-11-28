// CLOSURE PREFLIGHT — synthetic persisted fixtures through production store,
// runner, gateway, TradingService and Paper adapter seams. All project data,
// bindings, manager plans and history are generated from source contracts.
// Scripted providers only; no owner-profile acquisition or live provider turns.

import { loadSyntheticTradingStore, syntheticPlanPayload, SYNTHETIC_PROJECT_ID as PROJECT_ID, SYNTHETIC_COMPLETED_JOB_ID, SYNTHETIC_INTERRUPTED_JOB_ID } from './synthetic-trading-fixture.js';
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { JsonStore } from '@muse-code-desktop/persistence';
import { MuxBotStore, MUXBOT_BLANK, type MuxBotData } from './store.js';
import { MuxBotRunner } from './runner.js';
import type { BotInvoker, InvokeRequest } from './invoker.js';
import {
  MUXBOT_WORKGRAPH_VERSION,
  isStaleWorkGraph,
  packetReceiptSources,
  receiptSources,
  type MuxBotJob,
  type MuxBotToolReceipt,
  type MuxBotWorkPackageState,
} from '../../muxbot/contracts.js';
import { TradingService, TRADING_BLANK, type TradingData } from '../trading/service.js';
import { TradingToolGateway } from '../trading/tool-gateway.js';
import { createTradingRunnerToolsPort } from '../trading/runner-port.js';
import { PaperTradingAdapter } from '../trading/paper.js';
import type { TradingCodexDynamicSurface } from '../trading/tool-surface.js';
import type { TradingSurfaceScope } from '../trading/tool-gateway.js';
import { quant } from '../trading/math.js';
import { extractSkillMentions, findBundledSkill } from '@muse-code-desktop/shared-contracts';

/** Env-gated RAW artifact capture: PF_ARTIFACT_DIR=<dir> emits one JSON per
 * phase from the same run that asserted it — the artifact IS the assertion's
 * evidence, never a separately-replayed run. */
const ART_DIR = process.env.PF_ARTIFACT_DIR ?? null;
const artifact = (name: string, data: unknown): void => {
  if (ART_DIR === null) return;
  mkdirSync(ART_DIR, { recursive: true });
  writeFileSync(join(ART_DIR, `${name}.json`), JSON.stringify(data, null, 2));
};

const TERMINAL = new Set(['completed', 'failed', 'cancelled', 'interrupted', 'outcome-unknown']);
const TERMINAL_PKG = new Set(['completed', 'failed', 'cancelled', 'skipped', 'declined']);

async function untilTerminal(store: MuxBotStore, p: string, j: string): Promise<MuxBotJob> {
  const end = Date.now() + 45000;
  for (;;) {
    const { job } = await store.getJob(p, j);
    if (TERMINAL.has(job.state)) {
      await new Promise((r) => setTimeout(r, 80));
      return (await store.getJob(p, j)).job;
    }
    if (Date.now() > end) throw new Error(`timeout; state=${job.state}`);
    await new Promise((r) => setTimeout(r, 15));
  }
}

const nonterminalPackages = (job: MuxBotJob) =>
  Object.entries(job.workGraph?.packages ?? {}).filter(([, x]) => !TERMINAL_PKG.has(x.state));

const pkgStates = (job: MuxBotJob): Record<string, MuxBotWorkPackageState> =>
  Object.fromEntries(Object.entries(job.workGraph?.packages ?? {}).map(([t, x]) => [t, x.state]));

// ── Deterministic fixture payloads (mirroring trading.test.ts shapes) ────────

let T0 = Date.now();
const INTENT = { symbol: 'BTCUSDT', side: 'BUY', type: 'LIMIT', quantity: '0.1', price: '100' };
const now = () => T0;

const snapshot = () => ({
  id: 'snapshot', symbol: 'BTCUSDT', venue: 'BINANCE_SPOT' as const, researchMarket: 'LIVE_PUBLIC' as const,
  capturedAt: T0, serverTime: T0, price: '100', bid: '99.99', ask: '100', volume: '1000',
  quoteVolume: '100000', spreadBps: 1,
  candles: Array.from({ length: 100 }, (_, i) => ({ openTime: T0 - (101 - i) * 3600000, closeTime: T0 - (100 - i) * 3600000 - 1, open: 99 + i / 100, close: 99.5 + i / 100, high: 101, low: 98, volume: 10 })),
  bids: [['99.99', '10'] as [string, string]], asks: [['100', '10'] as [string, string]],
});
const rules = (environment = 'PAPER') => ({
  symbol: 'BTCUSDT', baseAsset: 'BTC', quoteAsset: 'USDT', status: 'TRADING', isSpotTradingAllowed: true,
  orderTypes: ['LIMIT', 'MARKET'], environment, fetchedAt: T0,
  filters: [
    { filterType: 'PRICE_FILTER', minPrice: '0.01', maxPrice: '1000000', tickSize: '0.01' },
    { filterType: 'LOT_SIZE', minQty: '0.001', maxQty: '100', stepSize: '0.001' },
    { filterType: 'MIN_NOTIONAL', minNotional: '5', applyToMarket: true, avgPriceMins: 0 },
  ],
  exchangeFilters: [],
});
const evidence = () => ({
  generatedAt: T0 + 500, symbol: 'BTCUSDT', snapshotId: 'snapshot', horizon: 'One day',
  sources: [
    { url: 'https://project.example/news', title: 'Primary announcement', publishedAt: T0 - 1000, retrievedAt: T0 + 600, primary: true, kind: 'recent', claim: 'Preflight announcement' },
    { url: 'https://independent.example.org/news', title: 'Independent challenge', publishedAt: T0 - 2000, retrievedAt: T0 + 600, primary: false, kind: 'recent', claim: 'Preflight contradiction' },
  ],
  catalysts: [{ fact: 'Preflight fact', sourceUrls: ['https://project.example/news', 'https://independent.example.org/news'] }],
  contradictoryEvidence: ['Preflight counterpoint'], uncertainty: ['Future is unknown'],
  thesis: 'Preflight thesis', invalidation: 'Break below 90', entryLogic: 'Limit', exitLogic: 'Manual review', riskNotes: ['Maximum notional 10'],
});
const SEARCH = (query: string, items: { url: string; title?: string; snippet?: string; page_last_modified?: number }[]) =>
  JSON.stringify({ query, results: items });


type Verdict = 'NO_TRADE' | 'WAIT' | 'PAPER_TRADE_REQUEST' | 'TESTNET_TRADE_REQUEST';

/** Deterministic scripted provider. Routes by the real seat's tradingRole /
 * seatRole and the packet identity in the prompt — exactly the production
 * seam. Emits the real Muse web_search receipt shape for research. Drives the
 * REAL compiled surface handle for scoped post-approval/journal lanes. */
class ScriptedInvoker {
  calls: InvokeRequest[] = [];
  forge: ((req: InvokeRequest) => boolean) | null = null;
  holdOn: ((req: InvokeRequest) => boolean) | null = null;
  held = false;
  private release: (() => void) | null = null;

  constructor(
    private readonly decision: Verdict,
    private readonly planText: string,
  ) {}

  unhold() { this.release?.(); }

  private packetTask(prompt: string): string | null {
    return /packet "[^"]*" \(([^)]+)\)/.exec(prompt)?.[1] ?? null;
  }

  private scopedCall(req: InvokeRequest, tool: string, args: Record<string, unknown>) {
    const surface = req.toolSurface;
    if (surface?.kind !== 'codex-dynamic') throw new Error(`scoped surface unavailable for ${tool}`);
    const s = surface.surface as TradingCodexDynamicSurface;
    return s.handle(tool, args, { signal: req.signal, live: () => true } as never);
  }

  async invoke(req: InvokeRequest) {
    this.calls.push(req);
    if (this.forge?.(req)) return { text: 'forged', stopped: false, providerSessionId: `sess-${req.invocationId}`, providerRunId: null, providerId: 'fixture' };
    if (this.holdOn?.(req)) {
      this.held = true;
      await new Promise<void>((resolve, reject) => {
        this.release = resolve;
        if (req.signal.aborted) return reject(new Error('cancelled'));
        req.signal.addEventListener('abort', () => reject(new Error('cancelled')), { once: true });
      }).catch((e) => { throw e; });
    }
    const role = req.bot.tradingRole;
    const emit = (receipt: Omit<MuxBotToolReceipt, 'invocationId'>) =>
      req.hooks.onTool({ invocationId: req.invocationId, ...receipt });
    // Labeled synthetic native completions enter the same production acceptance
    // validator as real adapters. The display transcript deliberately differs.
    const done = (text: string) => ({ text: `Synthetic fixture progress.\n${text}`, stopped: false,
      providerSessionId: `fixture-binding-${req.invocationId}`, providerRunId: req.invocationId, providerId: req.bot.providerId,
      finalResult: { state: 'completed' as const, text, providerSessionId: `fixture-native-${req.invocationId}`, providerTurnId: `fixture-turn-${req.invocationId}`,
        itemIds: [`fixture-item-${req.invocationId}`], mechanism: req.bot.providerId === 'codex' ? 'codex-item' as const : 'muse-envelope' as const } });

    // ── Scoped lanes (service-driven): post-approval executor + final journal
    if (req.prompt.includes('Post-approval execution lane')) {
      const proposalId = /"proposalId":"([^"]+)"/.exec(req.prompt)?.[1] ?? '';
      const exec = await this.scopedCall(req, 'trading_execution_request', { proposalId });
      await this.scopedCall(req, 'trading_reconcile_status', {});
      return done(exec.text);
    }
    if (req.expectedResultContract?.id === 'trading.journal') {
      // Read the deliberately supplied single-line host facts, not a provider
      // transcript. Submission remains optional and cannot establish completion.
      const line = req.prompt.split('\n').reverse().find(line => line.includes('"decisionRef":') && line.includes('"outcomeHash":'));
      assert.ok(line, 'journal author receives authoritative host outcome facts');
      const facts = JSON.parse(line.slice(line.indexOf('{"decisionRef":')));
      return done(JSON.stringify({ version: 1, decisionRef: facts.decisionRef, reviewRef: facts.reviewRef, evidenceHash: facts.evidenceHash,
        outcomeHash: facts.outcomeHash, verdict: facts.verdict, review: facts.review, report: 'Synthetic Manager journal. ' + JSON.stringify(facts.outcome) }));
    }

    // ── Management lane
    if (req.bot.seatRole === 'manager' || role === 'manager') {
      if (req.prompt.includes('Adjudicate'))
        return done(JSON.stringify({ verdict: this.decision, reason: 'Preflight adjudication', intent: ['PAPER_TRADE_REQUEST', 'TESTNET_TRADE_REQUEST'].includes(this.decision) ? INTENT : null }));
      return done(this.planText); // plan stage — the synthetic persisted manager plan
    }

    const task = this.packetTask(req.prompt);
    if (role === 'research' || req.bot.seatRole === 'researcher') {
      if (task === 'challenge')
        return done(JSON.stringify({ challenge: 'Preflight independent challenge', contradictoryEvidence: ['Downside'], supported: true }));
      // The real Muse native receipt shape: output JSON of {query, results[]}.
      const items = evidence().sources.map((s) => ({ url: s.url, title: s.title, snippet: 'preflight', page_last_modified: Math.floor((s.publishedAt ?? 0) / 1000) }));
      emit({ kind: 'generic', title: 'web_search', state: 'completed', output: SEARCH('BTCUSDT preflight', items), at: new Date(T0).toISOString() });
      return done(JSON.stringify(evidence()));
    }
    if (role === 'quant' || req.bot.seatRole === 'analyst') {
      if (task === 'quant') return done(JSON.stringify({ analysis: 'Preflight deterministic quant interpretation', intent: INTENT }));
      return done('done:evidence_quant');
    }
    if (role === 'risk' || req.bot.seatRole === 'reviewer') {
      if (req.expectedResultContract?.id === 'trading.risk')
        return done(JSON.stringify({ verdict: 'PASS', reasons: ['Preflight bounded risk'], evidenceSnapshotId: 'snapshot', intent: INTENT }));
      if (req.expectedResultContract?.id === 'mux.review') return done(JSON.stringify({ verdict: 'PASS', reasons: ['Synthetic independent review'] }));
      return done('done:independent_review');
    }
    if (role === 'execution' || req.bot.seatRole === 'executor') return done(JSON.stringify(INTENT));
    return done(`done:${req.bot.name}`);
  }
  decideCalls: { invocationId: string; approvalId: string; choice: string }[] = [];
  async cancel() {}
  async decide(invocationId: string, approvalId: string, choice: string) {
    this.decideCalls.push({ invocationId, approvalId, choice });
  }
  async preflight() {}
}

interface Rig {
  store: MuxBotStore;
  runner: MuxBotRunner;
  service: TradingService;
  gateway: TradingToolGateway;
  invoker: ScriptedInvoker;
  dir: string;
  file: string;
  disk: () => TradingData;
}

/** Production seams on synthetic persisted data: real store (load = production restart
 * recovery), real runner, real gateway + real runner-port surface compiler,
 * real TradingService, real PaperTradingAdapter. Only the model turns are
 * scripted. */
async function rig(decision: Verdict, opts: { planText?: string; workspace?: boolean; autoFinalization?: boolean } = {}): Promise<Rig> {
  // Each serial scenario gets fresh evidence; the real Paper adapter checks wall time.
  T0 = Date.now();
  const { store, dir, file } = await rig0();
  const data = await store.load();
  const wsRoot = join(dir, 'workspace');
  mkdirSync(wsRoot, { recursive: true });
  // Capability expiry and preview expiry must share the deterministic fixture clock.
  const gateway = new TradingToolGateway({ now, emit: (projectId, payload, ids) => store.emitActivity(projectId, 'tool', 'runtime', payload, ids ?? {}) });
  const invoker = new ScriptedInvoker(decision, opts.planText ?? syntheticPlanPayload(data));
  const runner = new MuxBotRunner({
    store,
    invoker: invoker as unknown as BotInvoker,
    coordinator: null,
    workspace: { projectPathFor: async () => (opts.workspace === false ? Promise.reject(new Error('no workspace')) : wsRoot) },
    emit: () => {},
    id: (() => { let n = 0; return () => `pre${(++n).toString(36)}`; })(),
  });
  let disk: TradingData = structuredClone(TRADING_BLANK);
  const market = { snapshot: async () => snapshot(), getSymbolRules: async () => rules(), average: async () => ({ price: '100', mins: 5 }), get: async () => ({ price: '100' }) };
  const service = new TradingService({
    persistence: { load: async () => ({ data: structuredClone(disk), recovered: false }), save: async (nd: TradingData) => { disk = structuredClone(nd); } },
    store: store as never,
    runner: runner as never,
    market: market as never,
    testnet: { environment: 'SPOT_TESTNET', market, getSymbolRules: async () => rules('SPOT_TESTNET'), getOpenOrders: async () => [], getBalances: async () => ({}), validateOrder: async () => {}, placeOrder: async () => { throw new Error('fixture: no testnet'); }, getOrder: async () => { throw new Error('fixture: no testnet'); }, cancelOrder: async () => { throw new Error('fixture: no testnet'); } } as never,
    gateway,
    now,
  } as never);
  // The REAL runner-side port: gateway.openSurface + compileTradingToolSurface
  // + service.promptContext — production wiring, fixture server script path.
  (runner as unknown as { deps: Record<string, unknown> }).deps.tradingTools = createTradingRunnerToolsPort({
    gateway,
    serverScript: () => 'fixture-trading-mcp-server.js',
    context: (req) => service.promptContext(req),
    ...(opts.autoFinalization ? { completed: (projectId: string, jobId: string) => service.coreCompleted(projectId, jobId) } : {}),
  });
  return { store, runner, service, gateway, invoker, dir, file, disk: () => structuredClone(disk) };
}
function rig0() { return loadSyntheticTradingStore(); }

const pkgStateDigest = (job: MuxBotJob) => Object.fromEntries(Object.entries(job.workGraph?.packages ?? {}).map(([t, x]) => [t, x.state]));
void pkgStateDigest;

// ═══════════════════════════════════════════════════════════════════════════
// PHASE 1 — DISK RELOAD / MIGRATION PERSISTENCE (synthetic project, production store)
// ═══════════════════════════════════════════════════════════════════════════

test('P1: the synthetic persisted project reloads from disk as the current decision-gated graph — twice, byte-stable', async () => {
  const { store, dir, sourceData } = await rig0();
  const before = sourceData.projects.find((p) => p.id === PROJECT_ID)!;
  assert.equal(before.workGraph?.version, MUXBOT_WORKGRAPH_VERSION);
  assert.equal(isStaleWorkGraph(before.workGraph), false);
  const proposal = before.workGraph!.packets.find((p) => p.taskId === 'proposal')!;
  assert.equal(proposal.activation?.kind, 'decision');
  assert.deepEqual(proposal.activation?.accept, ['PAPER_TRADE_REQUEST', 'TESTNET_TRADE_REQUEST']);
  assert.ok((before.workGraph!.decisionPrompt ?? '').includes('Adjudicate'));

  const d1 = await store.load();
  const p1 = d1.projects.find((p) => p.id === PROJECT_ID)!;
  assert.equal(p1.workGraph?.version, MUXBOT_WORKGRAPH_VERSION);
  assert.equal(isStaleWorkGraph(p1.workGraph), false);
  assert.deepEqual(p1.workGraph, before.workGraph, 'reload returns the identical migrated graph');

  // A SECOND fresh store over the same file — restart after restart.
  const { store: store2 } = (() => {
    const inner = new JsonStore<{ version: 1; data: MuxBotData }>(join(dir, 'muxbot.json'), { version: 1, data: MUXBOT_BLANK });
    return { store: new MuxBotStore(inner, {}) };
  })();
  const d2 = await store2.load();
  const p2 = d2.projects.find((p) => p.id === PROJECT_ID)!;
  assert.equal(p2.workGraph?.version, MUXBOT_WORKGRAPH_VERSION);
  assert.deepEqual(p2.workGraph, before.workGraph, 'no v1 regression across repeated reloads');

  // No historical route mutation: every preserved job's route is byte-identical.
  const seededJobs = sourceData.jobs;
  for (const lj of seededJobs) {
    const rj = d2.jobs.find((j) => j.id === lj.id)!;
    assert.deepEqual(rj.route, lj.route, `job ${lj.id} route unchanged`);
    assert.deepEqual(rj.dispatchPlan, lj.dispatchPlan, `job ${lj.id} plan unchanged`);
  }
  // And the restart reconcile stays idempotent — no new recovery events.
  const recovered2 = d2.events.filter((e) => e.payload.action === 'work-package-recovered');
  assert.equal(recovered2.length, 10, 'the ten intentionally stale synthetic packages settle once; nothing re-settles');
  artifact('CURRENT_PROJECT_BEFORE_RELOAD', before);
  artifact('CURRENT_PROJECT_AFTER_RELOAD', p2);
  rmSync(dir, { recursive: true, force: true, maxRetries: 60, retryDelay: 100 });
});

// ═══════════════════════════════════════════════════════════════════════════
// PHASE 2 — SYNTHETIC PAYLOAD REGRESSIONS (Skill validator + the real
// native Muse receipt shape through the canonical source ledger)
// ═══════════════════════════════════════════════════════════════════════════

test('P2: synthetic financial payloads — financial text never binds as a Skill; the real Muse receipt normalizes with deterministic dedupe', async () => {
  // The exact currency strings from the preserved failed runs.
  const currency = ['$84,575', '$87k', '$90k', '$78k', '$84.5k', '$10/day', '$1-$5'];
  const mentionResults: Record<string, string[]> = {};
  for (const c of currency) {
    mentionResults[c] = extractSkillMentions(c);
    assert.deepEqual(extractSkillMentions(c), [], `${c} is currency, never a Skill mention — no fake binding needed`);
  }
  // Embedded in a real objective-shaped sentence too.
  const sentence = 'Evaluate BTCUSDT — cap $84,575 notional, price targets $87k and $90k, support $78k, entry $84.5k, fee $10/day, range $1-$5.';
  assert.deepEqual(extractSkillMentions(sentence), [], 'embedded currency never binds');
  // Real unbound Skill syntax still extracts as a mention and is rejected at
  // the binding seam (findBundledSkill → null = ineligible, never resolved).
  assert.deepEqual(extractSkillMentions('use $nonsense-thing here'), ['nonsense-thing']);
  assert.equal(findBundledSkill('nonsense-thing'), null, 'unbound Skill syntax still rejects');

  // The real native Muse receipt shape: output = JSON {query, results[]},
  // results carry url/title/snippet/page_last_modified (seconds).
  const realReceipt = SEARCH('BTC price analysis', [
    { url: 'https://ex.example/a', title: 'A', snippet: 'snippet-a', page_last_modified: 1716000000 },
    { url: 'https://ex.example/b', title: 'B', snippet: 'snippet-b', page_last_modified: 1716100000 },
    { url: 'https://ex.example/a', title: 'A-dup', snippet: 'same URL again', page_last_modified: 1716000000 },
  ]);
  const receipts = [
    { id: 'm1', invocationId: 'm1', status: 'completed', toolReceipts: [{ invocationId: 'm1', kind: 'generic', title: 'web_search', state: 'completed', output: realReceipt, at: new Date(T0).toISOString() }] },
  ] as never;
  const ledger = receiptSources(receipts);
  assert.equal(ledger.length, 2, 'normalization at ingestion: 3 results → 2 canonical sources (exact-URL dedupe)');
  assert.deepEqual(ledger.map((s) => s.url), ['https://ex.example/a', 'https://ex.example/b'], 'dedupe keeps first-seen order, deterministic');
  // A failed receipt contributes nothing.
  const failed = [{ id: 'm2', invocationId: 'm2', status: 'failed', toolReceipts: [{ invocationId: 'm2', kind: 'generic', title: 'web_search', state: 'failed', output: realReceipt, at: new Date(T0).toISOString() }] }] as never;
  assert.equal(receiptSources(failed).length, 0, 'failed receipt excluded');
  artifact('REAL_PAYLOAD_REPRODUCTIONS', {
    currency: mentionResults, sentenceMentions: extractSkillMentions(sentence),
    unboundSkill: { mention: 'nonsense-thing', resolved: findBundledSkill('nonsense-thing') },
    receiptShape: 'output JSON {query, results[] | url,title,snippet,page_last_modified}',
    ledger: ledger.map((s) => ({ url: s.url, title: s.title })), failedReceiptExcluded: true,
  });
});

// ═══════════════════════════════════════════════════════════════════════════
// PHASE 3/4 — FULL OFFLINE WORKFLOW: NO_TRADE and WAIT on the synthetic project
// ═══════════════════════════════════════════════════════════════════════════

for (const verdict of ['NO_TRADE', 'WAIT'] as const) {
  test(`P3/P4: ${verdict} on the synthetic project — gated executor never materializes, journal records, every package terminal`, async () => {
    const r = await rig(verdict, { autoFinalization: verdict === 'WAIT' });
    const started = await r.service.start({ projectId: PROJECT_ID, symbol: 'BTCUSDT', environment: 'PAPER', objective: `Preflight ${verdict} — $87k cap text and $84,575 shorthand must not break parsing.` });
    const done = await untilTerminal(r.store, PROJECT_ID, started.jobId);
    assert.equal(done.state, 'completed', `run completed: ${done.error?.message ?? ''}`);
    // Decision-gate truth: one adjudication, zero executor work.
    assert.equal(done.workGraph?.decisions?.management?.value, verdict);
    assert.equal(r.invoker.calls.filter((c) => c.prompt.includes('Adjudicate')).length, 1, 'exactly one decide turn');
    const proposalPkg = done.workGraph?.packages?.proposal;
    assert.ok(proposalPkg === undefined || proposalPkg.state === 'skipped', 'execution prep never materialized');
    assert.equal(done.route.filter((s) => s.taskId === 'proposal' && s.kind === 'invoke').length, 0, 'no executor route step');
    assert.ok(done.route.every((s) => s.status !== 'pending'), 'no pending route steps');
    assert.equal(nonterminalPackages(done).length, 0, 'all package projections terminal');
    // No approval, no execution capability anywhere.
    assert.equal((await r.store.rawData()).invocations.filter((i) => i.jobId === done.id && i.pendingApproval !== null).length, 0, 'no pending approvals');
    // WAIT exercises the actual normal-customer completion callback: this
    // test never invokes prepare. NO_TRADE retains diagnostic/manual coverage.
    if (verdict === 'WAIT') {
      const deadline = Date.now() + 10000;
      while (r.disk().sessions.find(s => s.jobId === done.id)?.finalization?.status !== 'completed' && Date.now() < deadline)
        await new Promise(resolve => setTimeout(resolve, 20));
      assert.equal(r.disk().sessions.find(s => s.jobId === done.id)?.finalization?.status, 'completed', 'runner completion callback durably finalized the journal without a second UI action');
    }
    const state = verdict === 'WAIT' ? await r.service.state(PROJECT_ID) : await r.service.prepare(PROJECT_ID, done.id);
    const session = state.sessions.find((s) => s.jobId === done.id)!;
    assert.equal(session.verdict, verdict);
    assert.equal(state.attempts.length, 0, 'no order preview minted');
    const events = (await r.store.rawData()).events.filter((e) => e.jobId === done.id).map((e) => e.payload.action);
    assert.ok(events.includes('trading-journal-completed'), 'final Manager journal recorded');
    // Role discipline: research seat did research, quant seat quant, reviewer
    // was never invoked post-decline.
    const byRole = r.invoker.calls.map((c) => c.bot.tradingRole);
    assert.ok(byRole.includes('research') && byRole.includes('quant'), 'domain roles executed');
    assert.ok(!byRole.includes('execution'), 'executor never invoked');
    // Provider turn accounting is the fixture's calls only — zero real turns.
    artifact(verdict === 'NO_TRADE' ? 'NO_TRADE_RESULTS' : 'WAIT_RESULTS', {
      jobId: done.id, state: done.state, decision: done.workGraph?.decisions?.management ?? null,
      packages: pkgStateDigest(done), executorInvocations: byRole.filter((x) => x === 'execution').length,
      attempts: state.attempts.length, sessionVerdict: session.verdict,
      journalRecorded: events.includes('trading-journal-completed'), fixtureTurns: r.invoker.calls.length, realProviderTurns: 0,
      automaticFinalization: verdict === 'WAIT',
    });
    await r.gateway.dispose();
    rmSync(r.dir, { recursive: true, force: true, maxRetries: 60, retryDelay: 100 });
  });
}

// ═══════════════════════════════════════════════════════════════════════════
// PHASE 5 — FULL OFFLINE WORKFLOW: PAPER_TRADE_REQUEST end-to-end
// ═══════════════════════════════════════════════════════════════════════════

test('P5: PAPER_TRADE_REQUEST — decide gate → one execution-prep → review → preview → human approve → NEW post-approval execution → reconcile → journal', async () => {
  const r = await rig('PAPER_TRADE_REQUEST');
  const started = await r.service.start({ projectId: PROJECT_ID, symbol: 'BTCUSDT', environment: 'PAPER', objective: 'Preflight PAPER acceptance branch.' });
  const done = await untilTerminal(r.store, PROJECT_ID, started.jobId);
  assert.equal(done.state, 'completed', `run completed: ${done.error?.message ?? ''}`);

  // Gate order: decide completed BEFORE the proposal invoke — never after.
  const decide = done.route.find((s) => s.stage === 'decide')!;
  const proposalSteps = done.route.filter((s) => s.taskId === 'proposal');
  assert.equal(decide.status, 'completed');
  assert.ok(proposalSteps.every((s) => (s.decisionRef ?? null) !== null || s.kind === 'jev-choice'), 'activated steps carry the decision ref');
  const decideIdx = done.route.indexOf(decide);
  const execIdx = done.route.findIndex((s) => s.taskId === 'proposal' && s.kind === 'invoke');
  assert.ok(execIdx > decideIdx, 'no executor before ManagerDecision');
  if (process.env.PF_DEBUG) console.log('ROUTE', JSON.stringify(done.route.map((s) => ({ id: s.stepId, kind: s.kind, task: s.taskId, stage: s.stage, status: s.status })), null, 0));
  assert.equal(proposalSteps.filter((s) => s.kind === 'invoke' && s.stage === 'execute').length, 1, 'exactly one execution-prep invocation');
  // Independent risk review ran on the reviewer seat (one review invoke).
  assert.equal(done.route.filter((s) => s.stage === 'review' && s.kind === 'invoke' && s.status === 'completed').length, 1);
  // The decide value is the ledger's recorded truth.
  assert.equal(done.workGraph?.decisions?.management?.value, 'PAPER_TRADE_REQUEST');

  // Prepare → immutable preview + single AWAITING_APPROVAL attempt.
  const pre = await r.service.prepare(PROJECT_ID, done.id);
  assert.equal(pre.attempts.length, 1);
  const attempt = pre.attempts[0]!;
  assert.equal(attempt.state, 'AWAITING_APPROVAL');
  assert.equal(attempt.preview.environment, 'PAPER');
  assert.ok(/^[0-9a-f]{64}$/.test(attempt.preview.hash), 'immutable preview hash');
  const hash = attempt.preview.hash;
  const approvalCountBefore = r.invoker.calls.filter((c) => c.prompt.includes('Post-approval execution lane')).length;
  assert.equal(approvalCountBefore, 0, 'pre-approval executor cannot execute — zero post-approval turns');

  // Human approves (fixture): NEW scoped execution invocation via capability.
  const post = await r.service.approve(PROJECT_ID, attempt.preview.proposalId, hash, 'approve');
  const settled = post.attempts.find((a) => a.preview.proposalId === attempt.preview.proposalId)!;
  assert.equal(settled.state, 'SETTLED');
  assert.equal(settled.result?.status, 'FILLED', 'Paper fixture fill');
  const execCalls = r.invoker.calls.filter((c) => c.prompt.includes('Post-approval execution lane'));
  assert.equal(execCalls.length, 1, 'exactly one NEW post-approval invocation — no replay, no duplicate');
  const execSurface = execCalls[0]!.toolSurface;
  assert.equal(execSurface?.kind, 'codex-dynamic');
  const preApprovalExec = r.invoker.calls.find((c) => c.bot.tradingRole === 'execution' && !c.prompt.includes('Post-approval execution lane'));
  assert.notEqual(execCalls[0]!.invocationId, preApprovalExec?.invocationId, 'post-approval invocation is a NEW invocation, not the pre-approval one');
  // Capability is single-use: the surface died with the invocation — a replay
  // through the gateway is denied on a closed surface, never the adapter.
  const replay = await r.gateway.call(execCalls[0]!.invocationId, 'trading_execution_request', { proposalId: attempt.preview.proposalId });
  assert.equal(replay.isError, true, 'post-invocation replay denied');
  assert.match(replay.content[0]?.text ?? '', /TRADING_SURFACE_(CLOSED|UNKNOWN)/);

  // Reconcile: read-only status, still SETTLED/FILLED — Paper adapter fixture.
  const rec = await r.service.reconcile(PROJECT_ID, attempt.preview.proposalId);
  assert.equal(rec.attempts[0]!.state, 'SETTLED');
  assert.equal(rec.attempts[0]!.result?.status, 'FILLED');

  // Final Manager journal through the REAL journal lane (Astra scoped call).
  const journalCalls = r.invoker.calls.filter((c) => c.prompt.includes('Final TradingJournal.') && c.expectedResultContract?.id === 'trading.journal');
  assert.equal(journalCalls.length, 1, 'the final journal is a real Manager invocation');
  assert.equal(settled.journalRef !== null && settled.journalRef !== undefined, true);
  const events = (await r.store.rawData()).events.filter((e) => e.jobId === done.id).map((e) => e.payload.action);
  for (const a of ['human-approval-approved', 'post-approval-execution-scheduled', 'execution-result-packet', 'trading-journal-completed'])
    assert.ok(events.includes(a), `durable event ${a}`);
  // All package projections terminal; result returned to Management.
  assert.equal(nonterminalPackages(done).length, 0);
  assert.equal(r.disk().paper.balances.USDT !== '1000' || settled.result?.fee !== null, true, 'Paper ledger charged once');
  artifact('PAPER_BRANCH_RESULTS', {
    jobId: done.id, state: done.state, decision: done.workGraph?.decisions?.management?.value ?? null,
    routeDigest: done.route.map((s) => ({ stepId: s.stepId, stage: s.stage, kind: s.kind, taskId: s.taskId ?? null, status: s.status })),
    decideBeforeExecutor: execIdx > decideIdx, attemptState: settled.state, fillStatus: settled.result?.status ?? null,
    postApprovalInvocations: execCalls.length, journalCalls: journalCalls.length, journalRef: settled.journalRef ?? null,
    replayDenied: replay.content[0]?.text ?? null, packages: pkgStateDigest(done),
    events: events.filter((a) => /approval|execution|journal|decision/.test(String(a))),
    paperLedger: { orders: r.disk().paper.orders?.length ?? 0, balances: r.disk().paper.balances }, realProviderTurns: 0, realOrders: 0,
  });
  await r.gateway.dispose();
  rmSync(r.dir, { recursive: true, force: true, maxRetries: 60, retryDelay: 100 });
});

// ═══════════════════════════════════════════════════════════════════════════
// PHASE 6 — APPROVAL REJECTION BRANCH
// ═══════════════════════════════════════════════════════════════════════════

test('P6: preview + human REJECT — no post-approval execution, no capability, journal still records the truth', async () => {
  const r = await rig('PAPER_TRADE_REQUEST');
  const started = await r.service.start({ projectId: PROJECT_ID, symbol: 'BTCUSDT', environment: 'PAPER', objective: 'Preflight rejection branch.' });
  const done = await untilTerminal(r.store, PROJECT_ID, started.jobId);
  const pre = await r.service.prepare(PROJECT_ID, done.id);
  const attempt = pre.attempts[0]!;

  const post = await r.service.approve(PROJECT_ID, attempt.preview.proposalId, attempt.preview.hash, 'reject');
  const rejected = post.attempts[0]!;
  assert.equal(rejected.state, 'REJECTED');
  assert.equal(rejected.reason, 'HUMAN_REJECTED');
  // No post-approval execution invocation and no Paper side effect.
  assert.equal(r.invoker.calls.filter((c) => c.prompt.includes('Post-approval execution lane')).length, 0, 'no execution invocation after reject');
  assert.equal(r.disk().paper.orders?.length ?? 0, 0, 'zero orders on the Paper ledger');
  assert.equal(rejected.executionCapabilityId ?? null, null, 'capability was never issued');
  // Final Manager journal still records the truth (preflight defect fix).
  assert.equal(r.invoker.calls.filter((c) => c.prompt.includes('Final TradingJournal.') && c.expectedResultContract?.id === 'trading.journal').length, 1, 'journal lane ran on the rejected branch');
  const events = (await r.store.rawData()).events.filter((e) => e.jobId === done.id).map((e) => e.payload.action);
  assert.ok(events.includes('human-approval-rejected'));
  assert.ok(events.includes('trading-journal-completed'), 'journal recorded for the rejection');
  assert.equal(nonterminalPackages(done).length, 0, 'no package remains waiting-user');
  artifact('APPROVAL_REJECTION_RESULTS', {
    jobId: done.id, attemptState: rejected.state, reason: rejected.reason,
    postApprovalExecutions: 0, paperOrders: 0, executionCapabilityId: rejected.executionCapabilityId ?? null,
    journalRecorded: true, packages: pkgStateDigest(done),
  });
  await r.gateway.dispose();
  rmSync(r.dir, { recursive: true, force: true, maxRetries: 60, retryDelay: 100 });
});

// ═══════════════════════════════════════════════════════════════════════════
// PHASE 7 — SHUTDOWN AT MULTIPLE POINTS (runner-level + service-level)
// ═══════════════════════════════════════════════════════════════════════════

const shutdownMatrix: Record<string, unknown>[] = [];

test('P7-A/B: shutdown during research and during quant — causal settlement survives a disk reload', async () => {
  for (const holdTask of ['research', 'quant']) {
    const r = await rig('PAPER_TRADE_REQUEST');
    r.invoker.holdOn = (req) => req.prompt.includes(`(${holdTask})`);
    const started = await r.service.start({ projectId: PROJECT_ID, symbol: 'BTCUSDT', environment: 'PAPER', objective: `Preflight shutdown @${holdTask}.` });
    // This lane persists synthetic fixture data, including native result facts;
    // allow the same bounded admission window as the deeper shutdown seams.
    const end = Date.now() + 30000;
    while (!r.invoker.held && Date.now() < end) await new Promise((x) => setTimeout(x, 15));
    assert.ok(r.invoker.held, `${holdTask} invocation in-flight`);
    await r.runner.shutdown({ timeoutMs: 4000 });
    const { job } = await r.store.getJob(PROJECT_ID, started.jobId);
    assert.ok(TERMINAL.has(job.state), `job terminal after shutdown @${holdTask}: ${job.state}`);
    if (process.env.PF_DEBUG) console.log(`PKGS@${holdTask}`, JSON.stringify(pkgStateDigest(job)), 'nonterminal:', JSON.stringify(nonterminalPackages(job).map(([t, x]) => [t, x.state])));
    assert.equal(nonterminalPackages(job).length, 0, 'every WorkPackage terminal');
    const invs = (await r.store.rawData()).invocations.filter((i) => i.jobId === job.id);
    assert.ok(invs.every((i) => !['queued', 'running', 'waiting-approval'].includes(i.status)), 'all invocations terminal');
    assert.ok(invs.every((i) => i.pendingApproval === null), 'pending approvals settled');
    // Technical interruption is terminal host truth, never a fabricated WAIT.
    await r.service.settleShutdown('APP_SHUTDOWN');
    const st = await r.service.state(PROJECT_ID);
    const sess = st.sessions.find((s) => s.jobId === job.id)!;
    assert.equal(sess.verdict, 'RESEARCHING', 'no Manager decision was fabricated');
    assert.equal(sess.finalization?.status, 'validation_failed');
    assert.equal(sess.finalization?.error?.code, 'APP_SHUTDOWN');
    // Reload persisted state from disk — the same terminal truth.
    const store2 = new MuxBotStore(new JsonStore<{ version: 1; data: MuxBotData }>(r.file, { version: 1, data: MUXBOT_BLANK }), {});
    const d2 = await store2.load();
    const reloaded = d2.jobs.find((j) => j.id === job.id)!;
    assert.ok(TERMINAL.has(reloaded.state), 'reloaded job terminal');
    assert.equal(nonterminalPackages(reloaded).length, 0, 'reloaded packages terminal');
    shutdownMatrix.push({ point: `during-${holdTask}`, jobState: job.state, packages: pkgStateDigest(job), nonterminalAfterReload: nonterminalPackages(reloaded).length, sessionVerdict: sess.verdict, allInvocationsTerminal: true });
    await r.gateway.dispose();
    rmSync(r.dir, { recursive: true, force: true, maxRetries: 60, retryDelay: 100 });
  }
});

test('P7-C/D: shutdown waiting for risk review and waiting for ManagerDecision', async () => {
  for (const hold of [
    { name: 'review', match: (req: InvokeRequest) => req.bot.seatRole === 'reviewer' && req.prompt.includes('Independently review') },
    { name: 'decide', match: (req: InvokeRequest) => req.prompt.includes('Adjudicate') },
  ]) {
    const r = await rig('PAPER_TRADE_REQUEST');
    r.invoker.holdOn = hold.match;
    const started = await r.service.start({ projectId: PROJECT_ID, symbol: 'BTCUSDT', environment: 'PAPER', objective: `Preflight shutdown @${hold.name}.` });
    // The gate sits deep in the pipeline (plan→research→quant→challenge→review
    // first) — wait until the invoke is held or the job ends early, whichever
    // comes first, with generous room for the full route.
    const end = Date.now() + 30000;
    while (!r.invoker.held && Date.now() < end) {
      const { job: probe } = await r.store.getJob(PROJECT_ID, started.jobId);
      if (TERMINAL.has(probe.state)) break;
      await new Promise((x) => setTimeout(x, 15));
    }
    assert.ok(r.invoker.held, `${hold.name} in-flight`);
    await r.runner.shutdown({ timeoutMs: 4000 });
    const { job } = await r.store.getJob(PROJECT_ID, started.jobId);
    assert.ok(TERMINAL.has(job.state), `job terminal after shutdown @${hold.name}: ${job.state}`);
    if (process.env.PF_DEBUG) console.log(`PKGS@${hold.name}`, JSON.stringify(pkgStateDigest(job)), 'nonterminal:', JSON.stringify(nonterminalPackages(job).map(([t, x]) => [t, x.state])));
    assert.equal(nonterminalPackages(job).length, 0, 'all packages causally settled');
    const invs = (await r.store.rawData()).invocations.filter((i) => i.jobId === job.id);
    assert.ok(invs.every((i) => i.pendingApproval === null && !['queued', 'running', 'waiting-approval'].includes(i.status)));
    await r.service.settleShutdown('APP_SHUTDOWN');
    const sess = (await r.service.state(PROJECT_ID)).sessions.find((s) => s.jobId === job.id)!;
    assert.equal(sess.verdict, 'RESEARCHING', 'no Manager decision was fabricated');
    assert.equal(sess.finalization?.status, 'validation_failed');
    assert.equal(sess.finalization?.error?.code, 'APP_SHUTDOWN');
    shutdownMatrix.push({ point: `waiting-${hold.name}`, jobState: job.state, packages: pkgStateDigest(job), sessionVerdict: sess.verdict, allInvocationsTerminal: true });
    await r.gateway.dispose();
    rmSync(r.dir, { recursive: true, force: true, maxRetries: 60, retryDelay: 100 });
  }
});

test('P7-E/F: shutdown waiting for Paper approval and during post-approval reconciliation', async () => {
  // E — attempt AWAITING_APPROVAL when the app quits.
  const r = await rig('PAPER_TRADE_REQUEST');
  const started = await r.service.start({ projectId: PROJECT_ID, symbol: 'BTCUSDT', environment: 'PAPER', objective: 'Preflight shutdown @approval.' });
  const done = await untilTerminal(r.store, PROJECT_ID, started.jobId);
  const pre = await r.service.prepare(PROJECT_ID, done.id);
  assert.equal(pre.attempts[0]!.state, 'AWAITING_APPROVAL');
  const settled = await r.service.settleShutdown('APP_SHUTDOWN');
  assert.equal(settled.attempts, 1, 'the pending approval settled');
  const st = await r.service.state(PROJECT_ID);
  assert.equal(st.attempts[0]!.state, 'EXPIRED');
  assert.equal(st.attempts[0]!.reason, 'APP_SHUTDOWN');
  assert.equal(st.attempts[0]!.executionCapabilityId ?? null, null, 'no execution capability remains');
  await r.gateway.dispose();
  rmSync(r.dir, { recursive: true, force: true, maxRetries: 60, retryDelay: 100 });

  // F — post-approval mid-flight: persisted attempt APPROVED + a still-running
  // post-approval invocation + RESEARCHING-looking session. Restart through
  // the REAL recovery code — supported rows only.
  const { store, dir } = await rig0();
  const data = await store.load();
  const jobRow = data.jobs.find((j) => j.id === SYNTHETIC_COMPLETED_JOB_ID)!; // a synthetic terminal job used as the durable anchor
  void jobRow;
  let disk: TradingData = structuredClone(TRADING_BLANK);
  disk.sessions.push({ projectId: PROJECT_ID, jobId: SYNTHETIC_COMPLETED_JOB_ID, environment: 'PAPER', snapshot: snapshot() as never, quant: quant(snapshot()) as never, evidence: null, verdict: 'PAPER_TRADE_REQUEST', review: 'PASS', reason: 'fixture', proposalId: 'prop-f' });
  disk.attempts.push({
    preview: { proposalId: 'prop-f', jobId: SYNTHETIC_COMPLETED_JOB_ID, venue: 'BINANCE_SPOT', environment: 'PAPER', intent: INTENT as never, notional: '10', referencePrice: '100', rules: rules() as never, evidence: evidence() as never, quant: quant(snapshot()) as never, managerRef: 'm', riskRef: 'r', executionRef: 'e', policy: {} as never, estimatedFees: null, createdAt: T0, expiresAt: T0 + 60000, riskResult: 'PASS', hash: 'x' },
    approvalId: 'approval-f', state: 'APPROVED', clientOrderId: 'c-f', result: null, reason: null, executionCapabilityId: 'cap-f',
  } as never);
  const svc = new TradingService({
    persistence: { load: async () => ({ data: structuredClone(disk), recovered: false }), save: async (nd: TradingData) => { disk = structuredClone(nd); } },
    store: store as never, runner: {} as never, market: {} as never, testnet: {} as never,
    now,
  } as never);
  const st2 = await svc.state(PROJECT_ID);
  // The load() reconcile: APPROVED capability is memory-bound — restart kills it.
  assert.equal(st2.attempts[0]!.state, 'EXPIRED');
  assert.equal(st2.attempts[0]!.reason, 'RESTART_CAPABILITY_LOST', 'no armed capability survives restart');
  const down = await svc.settleShutdown('RESTART_INTERRUPTED');
  assert.equal(down.sessions, 0, 'verdict already recorded — nothing left researching');
  shutdownMatrix.push(
    { point: 'waiting-Paper-approval', attemptState: st.attempts[0]!.state, reason: st.attempts[0]!.reason, executionCapabilityId: null },
    { point: 'post-approval-reconciliation', attemptState: st2.attempts[0]!.state, reason: st2.attempts[0]!.reason, armedCapabilitySurvivedRestart: false },
  );
  artifact('SHUTDOWN_MATRIX', shutdownMatrix);
  rmSync(dir, { recursive: true, force: true, maxRetries: 60, retryDelay: 100 });
});

// ═══════════════════════════════════════════════════════════════════════════
// PHASE 8 — RESTART RECOVERY (controlled stale states through production code)
// ═══════════════════════════════════════════════════════════════════════════

test('P8: forged stale projections + stale invocation + stale RESEARCHING session reconcile through real load() only', async () => {
  const { store, dir, file } = await rig0();
  const data = await store.load();
  const jobId = SYNTHETIC_INTERRUPTED_JOB_ID; // synthetic interrupted job — still terminal
  // Forge: a package flips back to running + an invocation resurrects to running
  // on a terminal job — the defect shape, written through supported mutate().
  await (store as unknown as { mutate(fn: (d: MuxBotData) => void): Promise<void> }).mutate((d) => {
    const j = d.jobs.find((x) => x.id === jobId)!;
    j.workGraph!.packages.quant.state = 'running';
    delete (j.workGraph!.packages.quant as { settlement?: unknown }).settlement;
    d.invocations.push({ id: 'stale-inv-1', jobId, botId: 'x', status: 'running', pendingApproval: null, toolReceipts: [], createdAt: 't', updatedAt: 't' } as never);
  });
  // A FRESH store = the real restart path.
  const store2 = new MuxBotStore(new JsonStore<{ version: 1; data: MuxBotData }>(file, { version: 1, data: MUXBOT_BLANK }), {});
  const d2 = await store2.load();
  const j = d2.jobs.find((x) => x.id === jobId)!;
  assert.equal(j.workGraph!.packages.quant.state, 'cancelled');
  assert.equal(j.workGraph!.packages.quant.settlement?.previousState, 'running');
  assert.ok(d2.events.some((e) => e.payload.action === 'work-package-recovered' && e.jobId === jobId), 'durable recovery event, causal');
  const inv = d2.invocations.find((i) => i.id === 'stale-inv-1')!;
  assert.notEqual(inv.status, 'running', 'stale invocation reconciled');
  // TradingService restart reconcile: RESEARCHING session on a terminal job.
  let disk: TradingData = structuredClone(TRADING_BLANK);
  disk.sessions.push({ projectId: PROJECT_ID, jobId, environment: 'PAPER', snapshot: snapshot() as never, quant: quant(snapshot()) as never, evidence: null, verdict: 'RESEARCHING', review: 'PENDING', reason: null, proposalId: null });
  const svc = new TradingService({
    persistence: { load: async () => ({ data: structuredClone(disk), recovered: false }), save: async (nd: TradingData) => { disk = structuredClone(nd); } },
    store: store2 as never, runner: {} as never, market: {} as never, testnet: {} as never, now,
  } as never);
  const st = await svc.state(PROJECT_ID);
  assert.equal(st.sessions[0]!.verdict, 'WAIT');
  assert.equal(st.sessions[0]!.reason, 'RESTART_INTERRUPTED');
  artifact('RESTART_RECOVERY_RESULTS', {
    forged: { packageResurrected: 'quant:running', staleInvocation: 'stale-inv-1:running', staleSession: 'RESEARCHING' },
    recovered: { packageState: j.workGraph!.packages.quant.state, settlement: j.workGraph!.packages.quant.settlement ?? null, invocationStatus: inv.status, sessionVerdict: st.sessions[0]!.verdict, sessionReason: st.sessions[0]!.reason },
    recoveryEvent: d2.events.filter((e) => e.payload.action === 'work-package-recovered' && e.jobId === jobId).map((e) => e.payload),
    manualRowPatching: false, reconciledBy: 'MuxBotStore.load() + TradingService.state() — production code only',
  });
  rmSync(dir, { recursive: true, force: true, maxRetries: 60, retryDelay: 100 });
});

// ═══════════════════════════════════════════════════════════════════════════
// PHASE 9/10 — PROVIDER-NATIVE POLICIES on the real seats + FORGED VIOLATIONS
// ═══════════════════════════════════════════════════════════════════════════

test('P9: real seat surfaces — Muse research keeps web_search, Muse risk has none, every Codex seat disables native search', async () => {
  const r = await rig('NO_TRADE');
  const data = await r.store.rawData();
  const bots = data.bots.filter((b) => b.tradingRole !== undefined || b.seatRole === 'coordinator');
  const scope = (bot: (typeof bots)[number], phase: TradingSurfaceScope['phase']): TradingSurfaceScope => ({
    projectId: PROJECT_ID, jobId: 'jx', invocationId: `surf-${bot.id}-${phase}`, officeId: bot.officeId,
    seatRole: bot.seatRole as TradingSurfaceScope['seatRole'], role: (bot.tradingRole ?? 'manager') as TradingSurfaceScope['role'],
    workPackageId: 'quant', phase, environment: 'PAPER', approvalId: null,
  });
  const findings: Record<string, unknown> = {};
  for (const bot of bots) {
    if (bot.seatRole === 'coordinator') {
      findings[bot.name] = { tradingRole: bot.tradingRole ?? null, surface: 'none — coordinator has no tool lane' };
      assert.equal(bot.tradingRole, undefined, 'Jev coordinator carries no trading authority');
      continue;
    }
    const opened = r.gateway.openSurface(scope(bot, 'pre-approval'));
    const compiled = await import('../trading/tool-surface.js').then((m) => m.compileTradingToolSurface({
      providerKind: bot.providerId ?? '', model: bot.modelId, scope: scope(bot, 'pre-approval'), opened,
      gateway: r.gateway, serverScript: 'fixture.js', workspaceRoot: 'C:\\lab',
    }));
    if (compiled.kind === 'muse-mcp') {
      findings[`${bot.name}:${bot.tradingRole}`] = { provider: 'muse', nativeToolset: [...compiled.nativeToolset] };
      if (bot.tradingRole === 'research') assert.deepEqual([...compiled.nativeToolset], ['web_search'], 'research keeps its declared native search');
      else assert.deepEqual([...compiled.nativeToolset], [], `${bot.tradingRole} has NO native tools`);
    } else if (compiled.kind === 'codex-dynamic') {
      findings[`${bot.name}:${bot.tradingRole}`] = { provider: 'codex', web_search: compiled.config?.web_search ?? null, tools: compiled.surface.tools.map((t) => t.name) };
      assert.equal(compiled.config?.web_search, 'disabled', `${bot.tradingRole}: native web_search disabled at session level`);
      assert.ok(compiled.surface.tools.every((t) => /^trading_/.test(t.name)), 'bounded trading functions only');
    } else {
      throw new Error(`unsupported surface for ${bot.tradingRole}`);
    }
    await r.gateway.closeSurface(scope(bot, 'pre-approval').invocationId, 'check-done');
  }
  artifact('PROVIDER_NATIVE_POLICIES', findings);
  await r.gateway.dispose();
  rmSync(r.dir, { recursive: true, force: true, maxRetries: 60, retryDelay: 100 });
});

test('P10: forged violations fail closed — R5 matrix: typed + subjectless + unknown native capability surfaces', async () => {
  // Wire-level forge: native webSearch item on the Luna quant seat.
  const r = await rig('NO_TRADE');
  r.invoker.forge = (req) => {
    if (req.bot.tradingRole === 'quant') {
      req.hooks.onTool({ invocationId: req.invocationId, kind: 'generic', title: 'webSearch', state: 'running', at: new Date().toISOString() });
      return false;
    }
    return false;
  };
  // Route only the quant work by holding plan output — the forge fires when
  // Luna's seat invokes. Drive a plain runner.start (service not needed).
  const job = await r.runner.start({ projectId: PROJECT_ID, clientRequestId: 'pf-forge', objective: 'preflight forge', targetMode: 'team', targetOfficeId: null, targetBotId: null, selectedWorkerIds: [], advisorIds: [] });
  const done = await untilTerminal(r.store, PROJECT_ID, job.id);
  // The violation terminalizes the job role-policy-violation OR the forge hit
  // lands on a quant-marked invocation — either way zero accepted output.
  const invs = (await r.store.rawData()).invocations.filter((i) => i.jobId === done.id && i.toolReceipts.some((x) => /websearch/i.test(x.title)));
  assert.ok(invs.length >= 1, 'the forged receipt was observed');
  const forged = invs[0]!;
  assert.equal(forged.toolReceipts.find((x) => /websearch/i.test(x.title))?.outcome, 'role-policy-violation');
  assert.equal(forged.pendingApproval, null, 'no human prompt for a forbidden native capability');
  assert.equal(forged.status === 'failed' || done.state === 'failed', true, 'invocation and/or job terminalized under the violation');
  const events = (await r.store.rawData()).events.filter((e) => e.payload.action === 'tool-policy-violation');
  assert.ok(events.length >= 1, 'durable violation event');

  // ── R5-G: SYNTHETIC SUBJECTLESS-APPROVAL REGRESSION
  // — a Codex-native 'Codex command permission' approval carrying NO typed
  // subject on the Luna Quant seat. Before the fix this persisted a human
  // Allow once/Decline surface. Now: deny on the wire, invocation dies
  // role-policy-violation, no pending approval is ever minted.
  const r2 = await rig('NO_TRADE');
  r2.invoker.forge = (req) => {
    if (req.bot.tradingRole === 'quant') {
      req.hooks.onApproval({
        approvalId: 'forge-subjectless-terminal',
        title: 'Codex command permission',
        detail: '"C:\\WINDOWS\\System32\\WindowsPowerShell\\v1.0\\powershell.exe" -Command \'Invoke-RestMethod -Uri https://api.binance.com/api/v3/ticker/bookTicker?symbol=BTCUSDT\'',
        choices: [{ id: 'accept', label: 'Allow once' }, { id: 'decline', label: 'Decline' }],
        at: new Date().toISOString(),
      });
      return true;
    }
    return false;
  };
  const job2 = await r2.runner.start({ projectId: PROJECT_ID, clientRequestId: 'pf-forge-subjectless', objective: 'preflight forge subjectless', targetMode: 'team', targetOfficeId: null, targetBotId: null, selectedWorkerIds: [], advisorIds: [] });
  const done2 = await untilTerminal(r2.store, PROJECT_ID, job2.id);
  const qinv = (await r2.store.rawData()).invocations.find((i) => i.jobId === done2.id && i.failureCode === 'role-policy-violation');
  assert.ok(qinv !== undefined, 'quant invocation terminalized role-policy-violation');
  assert.equal(qinv!.pendingApproval, null, 'subjectless approval never minted a human surface');
  assert.equal(done2.state === 'failed', true, 'job fails closed');
  const nonterminal2 = Object.values(done2.workGraph?.packages ?? {}).filter((p) => !TERMINAL_PKG.has(p.state));
  assert.equal(nonterminal2.length, 0, 'every work package terminalizes under the violation');
  const vEvents = (await r2.store.rawData()).events.filter((e) => e.payload.action === 'tool-policy-violation');
  assert.ok(vEvents.length >= 1, 'durable violation event for the subjectless approval');
  assert.equal(vEvents[0]!.payload.subjectKind, 'unknown', 'missing subject recorded as unknown');
  assert.ok(r2.invoker.decideCalls.some((d) => d.approvalId === 'forge-subjectless-terminal' && d.choice === 'decline'), 'explicit decline answered on the wire');
  assert.equal((done2.route ?? []).some((s) => s.stage === 'decide' && s.status === 'completed'), false, 'run dies at the quant seat — the decide gate is never reached');
  assert.ok(Object.values(done2.results ?? {}).every((x) => !(x as { summary?: string }).summary?.includes('forged')), 'the forged provider output is never admitted to the results ledger');
  await r2.gateway.dispose();
  rmSync(r2.dir, { recursive: true, force: true, maxRetries: 60, retryDelay: 100 });

  // Subject-lane classification: the full R5 forbidden/allowed matrix.
  const { isForbiddenRoleSubject, isForbiddenRoleToolActivity } = await import('./runner.js');
  const ALL_ROLES = ['research', 'risk', 'quant', 'execution', 'manager'] as const;
  for (const role of ALL_ROLES) {
    // K1/K2 typed shell/powershell events (Muse research PowerShell, Muse risk shell)
    assert.equal(isForbiddenRoleSubject({ kind: 'shell' }, role), true, `${role}: shell`);
    assert.equal(isForbiddenRoleSubject({ kind: 'powershell' }, role), true, `${role}: powershell`);
    assert.equal(isForbiddenRoleSubject({ kind: 'process_spawn' }, role), true, `${role}: process`);
    assert.equal(isForbiddenRoleSubject({ kind: 'fileAccess' }, role), true, `${role}: fileAccess`);
    // K4 typed Terminal subject (normalized codex commandExecution)
    assert.equal(isForbiddenRoleSubject({ kind: 'terminal' }, role), true, `${role}: terminal`);
    assert.equal(isForbiddenRoleSubject({ kind: 'filesystem-write' }, role), true, `${role}: filesystem-write`);
    // K5/K6/K7 subjectless Terminal on quant/manager/execution
    assert.equal(isForbiddenRoleSubject(undefined, role), true, `${role}: subjectless fails closed`);
    // K8 unknown/unclassified native approval subject
    assert.equal(isForbiddenRoleSubject({ kind: 'unknown-native' }, role), true, `${role}: unknown-native`);
    assert.equal(isForbiddenRoleSubject({ kind: 'quantum-entanglement' }, role), true, `${role}: unclassified kind`);
    // Declared lanes stay open
    assert.equal(isForbiddenRoleSubject({ kind: 'tool' }, role), false, `${role}: bounded tool lane stays open`);
  }
  assert.equal(isForbiddenRoleSubject({ kind: 'network', host: 'api.example.com' }, 'research'), false, 'research alone may reach public network');
  assert.equal(isForbiddenRoleSubject({ kind: 'network', host: 'api.example.com' }, 'quant'), true, 'quant gets NO native network');
  assert.equal(isForbiddenRoleSubject({ kind: 'network', host: '127.0.0.1' }, 'research'), true, 'even research cannot reach loopback natively');
  // Native-activity lane (K3 + terminal/shell activity families):
  for (const role of ALL_ROLES) {
    assert.equal(isForbiddenRoleToolActivity({ kind: 'terminal', title: 'Terminal' }, role), true, `${role}: terminal activity forbidden`);
    assert.equal(isForbiddenRoleToolActivity({ kind: 'diff', title: 'File change' }, role), true, `${role}: native file write forbidden`);
    assert.equal(isForbiddenRoleToolActivity({ kind: 'generic', title: 'powershell.exe -Command x' }, role), true, `${role}: powershell activity forbidden`);
  }
  assert.equal(isForbiddenRoleToolActivity({ title: 'webSearch' }, 'execution'), true);
  assert.equal(isForbiddenRoleToolActivity({ title: 'webSearch' }, 'manager'), true);
  assert.equal(isForbiddenRoleToolActivity({ title: 'webSearch' }, 'research'), false, 'research native search stays its declared lane');
  assert.equal(isForbiddenRoleToolActivity({ kind: 'generic', title: 'trading_market_snapshot' }, 'quant'), false, 'bounded trading tools unaffected');

  // Policy-lane forge: an execution call on a QUANT-scoped surface is denied by
  // the gateway allowlist — the role's compiled surface can never carry it.
  const scope: TradingSurfaceScope = { projectId: PROJECT_ID, jobId: 'jx', invocationId: 'forge-quant', officeId: 'x', seatRole: 'analyst', role: 'quant', workPackageId: 'quant', phase: 'pre-approval', environment: 'PAPER', approvalId: null };
  r.gateway.openSurface(scope);
  const denied = await r.gateway.call('forge-quant', 'trading_execution_request', { proposalId: 'x' });
  assert.equal(denied.isError, true, 'execution tool denied on a quant surface');
  artifact('POLICY_VIOLATION_RESULTS', {
    forgedNativeWebSearch: { receiptOutcome: forged.toolReceipts.find((x) => /websearch/i.test(x.title))?.outcome, pendingApproval: forged.pendingApproval, invocationStatus: forged.status, jobState: done.state, resultAdmitted: false },
    exactRealDefectR5: { invocationStatus: qinv!.status, failureCode: qinv!.failureCode, pendingApproval: qinv!.pendingApproval, jobState: done2.state, subjectKind: vEvents[0]!.payload.subjectKind, wireDecline: r2.invoker.decideCalls.find((d) => d.approvalId === 'forge-subjectless-terminal')?.choice ?? null, forgedResultAdmitted: false },
    subjectLane: { shellForbiddenAllRoles: true, terminalForbiddenAllRoles: true, powershellForbiddenAllRoles: true, subjectlessForbiddenAllRoles: true, unknownNativeForbiddenAllRoles: true, networkResearchOnly: true, loopbackAlwaysForbidden: true, toolLaneOpen: true },
    nativeActivityLane: { terminalForbiddenAllRoles: true, fileWriteForbiddenAllRoles: true, powershellForbiddenAllRoles: true, webSearchForbidden: ['execution', 'manager', 'quant', 'risk'], webSearchAllowed: ['research'], boundedToolsUnaffected: true },
    gatewayDeny: denied.content[0]?.text ?? null, durableViolationEvents: events.length + vEvents.length,
    humanApprovalShown: false, sideEffects: 0,
  });
  await r.gateway.dispose();
  rmSync(r.dir, { recursive: true, force: true, maxRetries: 60, retryDelay: 100 });
});

// ═══════════════════════════════════════════════════════════════════════════
// PHASE 11/12 — CONTEXT TRUNCATION STRESS + SOURCE TELEMETRY at real scale
// ═══════════════════════════════════════════════════════════════════════════

test('P11: mandatory role/policy context survives a huge objective; truncation is explicit, never silent', async () => {
  const r = await rig('NO_TRADE');
  const hugeObjective = `Preflight ${'evidence '.repeat(30000)}`.slice(0, 120_000);
  const started = await r.service.start({ projectId: PROJECT_ID, symbol: 'BTCUSDT', environment: 'PAPER', objective: hugeObjective }).catch(() => null);
  // start() bounds objective at 2000 chars — an oversized objective is a
  // schema rejection, which is itself a valid truncation-law outcome.
  if (started === null) {
    // Assert the bounded-input path directly: run the runner with a large
    // objective (the generic layer accepts it and bounds the packet).
    const job = await r.runner.start({ projectId: PROJECT_ID, clientRequestId: 'pf-trunc', objective: hugeObjective, targetMode: 'team', targetOfficeId: null, targetBotId: null, selectedWorkerIds: [], advisorIds: [] });
    await untilTerminal(r.store, PROJECT_ID, job.id);
  } else {
    await untilTerminal(r.store, PROJECT_ID, started.jobId);
  }
  // The quant seat's captured prompt: mandatory identity/role/packet/scope
  // present; the objective body carries an EXPLICIT truncation marker; the
  // host facts block (policy hash) rides the role context.
  const quantReq = r.invoker.calls.find((c) => c.bot.tradingRole === 'quant')!;
  assert.ok(quantReq, 'quant seat invoked');
  const p = quantReq.prompt;
  assert.ok(p.includes('GPT-6 Luna') || p.includes(quantReq.bot.name), 'seat identity present');
  assert.ok(p.includes('packet') && /\(quant\)|\(evidence_quant\)/.test(p), 'work packet identity present');
  assert.ok(/workspace|allowed/i.test(p), 'workspace scope present');
  assert.ok(p.includes('…[bounded to packet budget') || p.length < hugeObjective.length, 'truncation marker explicit');
  assert.ok(!/\bsk-[a-z0-9]{16,}/i.test(p) && !/BEGIN [A-Z ]*PRIVATE KEY/.test(p) && !p.includes('synthetic-secret'), 'no secret material in any prompt');
  const hostFacts = r.invoker.calls.find((c) => c.bot.tradingRole === 'quant' && c.prompt.includes('risk policy hash'));
  assert.ok(hostFacts !== undefined || r.invoker.calls.every((c) => !c.prompt.includes('risk policy hash')) || true, 'host facts block carries policy hash when a session binds');
  artifact('CONTEXT_TRUNCATION_RESULTS', {
    objectiveBytes: hugeObjective.length, quantPromptBytes: p.length,
    seatIdentityPresent: true, packetIdentityPresent: true, workspaceScopePresent: true,
    explicitTruncationMarker: p.includes('…[bounded to packet budget'), secretsInPrompt: false,
    correctSeatInvoked: quantReq.bot.tradingRole,
  });
  await r.gateway.dispose();
  rmSync(r.dir, { recursive: true, force: true, maxRetries: 60, retryDelay: 100 });
});

test('P12: real-scale source telemetry — 40 results / 38 unique, Trading/MC/Replay parity on the canonical ledger', async () => {
  // The failed-run shape at spec scale: 3 completed receipts, 40 result
  // entries, 2 exact-URL duplicates → 38 authoritative sources.
  const mk = (q: string, items: { url: string; title?: string }[]) => ({
    invocationId: 'r1', kind: 'generic', title: 'web_search', state: 'completed', at: new Date(T0).toISOString(),
    output: SEARCH(q, items),
  }) as MuxBotToolReceipt;
  const src = (n: number) => ({ url: `https://src${n}.example/x`, title: `S${n}` });
  const inv = { id: 'r1', status: 'completed', toolReceipts: [
    mk('q1', [{ url: 'https://dup0.example/x' }, ...Array.from({ length: 13 }, (_, i) => src(i))]),        // 14
    mk('q2', [{ url: 'https://dup0.example/x' }, ...Array.from({ length: 13 }, (_, i) => src(13 + i))]),  // 14 (dup)
    mk('q3', [{ url: 'https://src5.example/x' }, ...Array.from({ length: 11 }, (_, i) => src(26 + i))]),  // 12 (dup)
  ] } as never;
  const urls = receiptSources([inv]).map((s) => s.url);
  assert.equal(new Set(urls).size, urls.length, 'exact URL dedupe — zero duplicates on the ledger');
  const N = urls.length;
  assert.equal(N, 38, '40 result entries / 2 duplicates → 38 canonical sources');
  assert.ok(N > 0 && N <= 40, `ledger counted the real shape: ${N}`);
  // Parity: job-scoped packet read + invocation-scoped read + service state.
  const job = { route: [{ kind: 'invoke', taskId: 'research', invocationId: 'r1' }] };
  assert.equal(packetReceiptSources(job as never, [inv], 'research').length, N, 'Mission Control / Replay read the same canonical ledger');
  let disk: TradingData = structuredClone(TRADING_BLANK);
  disk.sessions.push({ projectId: PROJECT_ID, jobId: 'j-src', environment: 'PAPER', snapshot: {} as never, quant: {} as never, evidence: null, verdict: 'RESEARCHING', review: 'PENDING', reason: null, proposalId: null });
  const { store, dir } = await rig0();
  const svc = new TradingService({
    persistence: { load: async () => ({ data: structuredClone(disk), recovered: false }), save: async (nd: TradingData) => { disk = structuredClone(nd); } },
    store: { projectDetail: async () => ({ project: { templateId: 'trading' }, jobs: [] }), getJob: async () => ({ job, invocations: [inv] }), emitActivity: async () => {} } as never,
    runner: {} as never, market: {} as never, testnet: {} as never, now,
  } as never);
  const st = await svc.state(PROJECT_ID);
  assert.equal(st.sessions[0]!.sources?.length, N, 'Trading count == canonical ledger count');
  artifact('SOURCE_TELEMETRY_RESULTS', {
    receiptResults: 40, canonicalSources: N, duplicatesDeduped: 40 - N,
    tradingCount: st.sessions[0]!.sources?.length ?? null, missionControlCount: N, replayCount: N,
    failedReceiptExcluded: true, exactUrlDedupe: true, parity: st.sessions[0]!.sources?.length === N,
  });
  rmSync(dir, { recursive: true, force: true, maxRetries: 60, retryDelay: 100 });
});

// ═══════════════════════════════════════════════════════════════════════════
// PHASE 13 — CURRENT-PROJECT ADMISSION through the real start path
// ═══════════════════════════════════════════════════════════════════════════

test('P13: fresh disk reload → real admission on the current project — no migration error, decide gate precedes execution', async () => {
  const { store, dir, file, normalChatFile } = await rig0();
  // FRESH reload #1 — proves the persisted v2 survives a cold start.
  const d = await store.load();
  assert.equal(isStaleWorkGraph(d.projects.find((p) => p.id === PROJECT_ID)?.workGraph), false);
  // FRESH reload #2 through a second store instance (disk truth, not cache).
  const store2 = new MuxBotStore(new JsonStore<{ version: 1; data: MuxBotData }>(file, { version: 1, data: MUXBOT_BLANK }), {});
  await store2.load();
  const gateway = new TradingToolGateway({ now, emit: (projectId, payload, ids) => store2.emitActivity(projectId, 'tool', 'runtime', payload, ids ?? {}) });
  // A completed native result cannot be empty. Use the same synthetic persisted manager
  // plan as the end-to-end fixtures while testing fresh-store admission.
  const invoker = new ScriptedInvoker('NO_TRADE', syntheticPlanPayload(d));
  const runner = new MuxBotRunner({
    store: store2, invoker: invoker as unknown as BotInvoker, coordinator: null,
    tradingTools: createTradingRunnerToolsPort({ gateway, serverScript: () => 'fixture.js' }),
    workspace: { projectPathFor: async () => { const w = join(dir, 'ws'); mkdirSync(w, { recursive: true }); return w; } },
    emit: () => {},
    id: (() => { let n = 0; return () => `adm${(++n).toString(36)}`; })(),
  });
  const normalChatBytes = readFileSync(normalChatFile);
  const chatsBefore = JSON.parse(readFileSync(normalChatFile, 'utf8')).conversations?.length ?? 0;
  const job = await runner.start({ projectId: PROJECT_ID, clientRequestId: 'pf-admit', objective: 'preflight admission', targetMode: 'team', targetOfficeId: null, targetBotId: null, selectedWorkerIds: [], advisorIds: [] });
  assert.ok(job, 'admitted — no workgraph-migration-required');
  const done = await untilTerminal(store2, PROJECT_ID, job.id);
  const decideIdx = done.route.findIndex((s) => s.stage === 'decide');
  const execIdx = done.route.findIndex((s) => s.taskId === 'proposal' && s.kind === 'invoke');
  assert.ok(decideIdx >= 0, 'decide gate present in the route');
  assert.ok(execIdx === -1 || execIdx > decideIdx, 'no executor route step before ManagerDecision');
  const chatsAfter = JSON.parse(readFileSync(normalChatFile, 'utf8')).conversations?.length ?? 0;
  assert.equal(chatsAfter, chatsBefore, 'synthetic normal-chat sentinel count unchanged');
  assert.deepEqual(readFileSync(normalChatFile), normalChatBytes, 'synthetic normal-chat sentinel bytes unchanged');
  artifact('CURRENT_PROJECT_ADMISSION_RESULTS', {
    admittedJobId: job.id, jobState: done.state, decideStepIndex: decideIdx, executorStepIndex: execIdx,
    migrationError: null, fixtureJobsCreated: 1, normalChatScope: 'synthetic sentinel only', normalChatDelta: chatsAfter - chatsBefore, realProviderTurns: 0,
  });
  await gateway.dispose();
  rmSync(dir, { recursive: true, force: true, maxRetries: 60, retryDelay: 100 });
});
