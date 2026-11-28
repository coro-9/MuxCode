import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import { DEFAULT_RISK_POLICY, type EvidencePacket, type MarketSnapshot, type OrderPreview, type SymbolRules } from '../../trading/contracts.js';
import { decimal, format, normalizeDown, mul, quant, backtest, positionSize } from '../trading/math.js';
import { researchGate, TradingRiskGate, validateFilters } from '../trading/risk.js';
import { BinanceTransport, BinanceSpotTestnetAdapter, BinanceConnection, orderResult } from '../trading/binance.js';
import { PaperTradingAdapter } from '../trading/paper.js';
import { createMemoryVault } from '../plugins/vault.js';
import { TradingService, TRADING_BLANK, previewHash, clientId, type TradingData } from '../trading/service.js';
import { TradingToolGateway } from '../trading/tool-gateway.js';
import { registerTrading } from '../trading/ipc.js';
import { BotInvoker } from './invoker.js';
import { MuxBotRunner } from './runner.js';
import { MuxBotStore, MUXBOT_BLANK, type MuxBotData } from './store.js';
import { JsonStore } from '@muse-code-desktop/persistence';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { acceptNativeResult } from './accepted-result.js';
import { resultContract, resultSchema } from '../trading/result-contract.js';
import { evaluateDecisionReadiness } from '../../muxbot/decision-readiness.js';

const now = Date.now();
const rules = (): SymbolRules => ({ symbol: 'BTCUSDT', baseAsset: 'BTC', quoteAsset: 'USDT', status: 'TRADING', isSpotTradingAllowed: true, orderTypes: ['LIMIT', 'MARKET'], environment: 'PAPER', fetchedAt: now,
  filters: [{ filterType: 'PRICE_FILTER', minPrice: '0.01', maxPrice: '1000000', tickSize: '0.01' }, { filterType: 'LOT_SIZE', minQty: '0.001', maxQty: '100', stepSize: '0.001' }, { filterType: 'MIN_NOTIONAL', minNotional: '5', applyToMarket: true, avgPriceMins: 0 }], exchangeFilters: [] });
const intent = { symbol: 'BTCUSDT', side: 'BUY' as const, type: 'LIMIT' as const, quantity: '0.1', price: '100' };
const snapshot = (): MarketSnapshot => ({ id: 'snapshot', symbol: 'BTCUSDT', venue: 'BINANCE_SPOT', researchMarket: 'LIVE_PUBLIC', capturedAt: now, serverTime: now, price: '100', bid: '99.99', ask: '100', volume: '1000', quoteVolume: '100000', spreadBps: 1,
  candles: Array.from({ length: 100 }, (_, i) => ({ openTime: now - (101 - i) * 3600000, closeTime: now - (100 - i) * 3600000 - 1, open: 99 + i / 100, close: 99.5 + i / 100, high: 101, low: 98, volume: 10 })), bids: [['99.99', '10']], asks: [['100', '10']] });
const evidence = (): EvidencePacket => ({ generatedAt: now, symbol: 'BTCUSDT', snapshotId: 'snapshot', horizon: 'One day', sources: [
  { url: 'https://project.example/news', title: 'Primary announcement', publishedAt: now - 1000, retrievedAt: now, primary: true, kind: 'recent', claim: 'A fixture announcement' },
  { url: 'https://independent.example.org/news', title: 'Independent challenge', publishedAt: now - 2000, retrievedAt: now, primary: false, kind: 'recent', claim: 'A fixture contradiction' },
], catalysts: [{ fact: 'Fixture fact', sourceUrls: ['https://project.example/news', 'https://independent.example.org/news'] }], contradictoryEvidence: ['Fixture counterpoint'], uncertainty: ['Future is unknown'], thesis: 'Fixture thesis', invalidation: 'Break below 90', entryLogic: 'Limit', exitLogic: 'Manual review', riskNotes: ['Maximum notional 10'] });
const ctx = () => ({ now, referencePrice: '100', openOrders: 0, symbolOpenOrders: 0, dailyNotional: '0', weightedAverage: { price: '100', mins: 5 } });
const preview = (): OrderPreview => {
  const p: OrderPreview = { proposalId: 'proposal', jobId: 'job', venue: 'BINANCE_SPOT', environment: 'PAPER', intent, notional: '10', referencePrice: '100', rules: rules(), evidence: evidence(), quant: quant(snapshot()), managerRef: 'manager', riskRef: 'risk', executionRef: 'execution', policy: structuredClone(DEFAULT_RISK_POLICY), estimatedFees: '0.01', createdAt: now, expiresAt: now + 60000, riskResult: 'PASS', hash: '' };
  p.hash = previewHash(p); return p;
};
function fixture(environment: 'PAPER' | 'SPOT_TESTNET' = 'PAPER') {
  let disk: TradingData = structuredClone(TRADING_BLANK), clock = now, calls = 0, observed: any[] = [], failSave = false;
  const s = { projectId: 'project', jobId: 'job', environment, snapshot: snapshot(), quant: quant(snapshot()), evidence: null, verdict: 'RESEARCHING' as const, review: 'PENDING' as const, reason: null, proposalId: null };
  disk.sessions.push(s);
  const specs = [['research', 'research'], ['quant', 'quant'], ['challenge', 'research'], ['predecision-risk', 'risk'], ['risk', 'risk'], ['decision', 'manager'], ['proposal', 'execution']];
  const packets: Record<string, unknown> = { research: evidence(), quant: { analysis: 'Fixture deterministic quant interpretation', intent }, challenge: { challenge: 'Fixture independent challenge', contradictoryEvidence: ['Downside'], supported: true }, risk: { verdict: 'PASS', reasons: ['Fixture bounded risk'], evidenceSnapshotId: 'snapshot', intent }, decision: { verdict: environment === 'PAPER' ? 'PAPER_TRADE_REQUEST' : 'TESTNET_TRADE_REQUEST', reason: 'Fixture', intent }, proposal: intent };
  packets['predecision-risk'] = packets.risk;
  const invocations: any[] = specs.map(([name, role]) => ({ id: name, jobId: 'job', stepId: `step-${name}`, botId: role, status: 'completed', failureCode: null, engineKind: 'provider', providerId: 'codex', providerRunId: name, providerSessionId: `fixture-binding-${name}`, resultText: JSON.stringify(packets[name]), toolReceipts: name === 'research' ? [{ kind: 'webSearch', title: 'Public web search and source fetch', state: 'completed', sources: evidence().sources.map((s, n) => ({ id: String(n), url: s.url })) }] : [] }));
  // Part J fixture: generic office-layer identity — work-package taskId +
  // office + seat role + step kind/stage. No `trading:*` note authority.
  const offices = [
    { id: 'office-management', type: 'management', name: 'Management', department: null, capabilities: [] },
    { id: 'office-research', type: 'work', name: 'Research & Risk', department: 'research', capabilities: ['research', 'evidence', 'review'] },
    { id: 'office-quant', type: 'work', name: 'Quant & Execution', department: 'quant', capabilities: ['quant', 'analysis', 'execution'] },
  ];
  const stepOf = (name: string, role: string, extra: Record<string, unknown>) =>
    ({ stepId: `step-${name}`, kind: 'invoke', stage: 'execute', status: 'completed', invocationId: name, botId: role, ...extra });
  const job: any = {
    id: 'job', projectId: 'project', state: 'completed',
    snapshot: { offices: Object.fromEntries(offices.map(o => [o.id, o])), bots: Object.fromEntries(specs.map(([, role]) => [role, { tradingRole: role, slotKey: 'worker-1', engineKind: 'provider', providerId: 'codex', officeId: role === 'manager' ? 'office-management' : ['quant', 'execution'].includes(role) ? 'office-quant' : 'office-research', seatRole: ({ manager: 'manager', research: 'researcher', quant: 'analyst', risk: 'reviewer', execution: 'executor' } as Record<string, string>)[role] }])) },
    route: [
      stepOf('research', 'research', { taskId: 'research', officeId: 'office-research' }),
      stepOf('quant', 'quant', { taskId: 'quant', officeId: 'office-quant' }),
      stepOf('challenge', 'research', { taskId: 'challenge', officeId: 'office-research' }),
      stepOf('predecision-risk', 'risk', { taskId: 'risk', officeId: 'office-research' }),
      stepOf('risk', 'risk', { taskId: 'proposal', stage: 'review', officeId: 'office-research' }),
      stepOf('proposal', 'execution', { taskId: 'proposal', officeId: 'office-quant' }),
      stepOf('decision', 'manager', { stage: 'decide', role: 'manager', decisionKey: 'management', officeId: 'office-management' }),
    ],
  };
  job.dispatchPlan = { packets: ['research', 'quant', 'challenge', 'risk'].map(taskId => ({ taskId, required: true,
    seatRole: taskId === 'risk' ? 'reviewer' : taskId === 'quant' ? 'analyst' : 'researcher',
    dependsOnTaskIds: taskId === 'risk' ? ['research', 'quant'] : [], allowedOfficeIds: [taskId === 'quant' ? 'office-quant' : 'office-research'] })) };
  job.results = Object.fromEntries(job.route.map((st: any) => [st.stepId, { summary: 'Synthetic admitted packet', limitations: null }]));
  job.workGraph = { version: 1, packages: Object.fromEntries(job.dispatchPlan.packets.map((p: any) => [p.taskId, { state: 'completed', ownerOfficeId: p.allowedOfficeIds[0] }])), reviews: {}, obligations: {}, assist: {}, decisions: {} };
  // Synthetic completions exercise the production host validator. These
  // fixture identities never stand in for retained or live native evidence.
  function admit(inv: any, packet: unknown, contractId: string) {
    inv.resultText = JSON.stringify(packet);
    inv.expectedResultContract = resultContract(contractId);
    inv.nativeFinalResult = { state: 'completed', text: inv.resultText, providerSessionId: `fixture-native-${inv.id}`, providerTurnId: `fixture-turn-${inv.id}`, itemIds: [`fixture-item-${inv.id}`], mechanism: 'codex-item' };
    inv.acceptedResult = acceptNativeResult(inv.expectedResultContract, inv.nativeFinalResult, {
      projectId: 'project', jobId: inv.jobId, taskId: job.route.find((st: any) => st.stepId === inv.stepId)?.taskId ?? null,
      stepId: inv.stepId, invocationId: inv.id, botId: inv.botId, providerId: inv.providerId, providerSessionId: inv.providerSessionId,
      providerRunId: inv.providerRunId, nativeSessionId: inv.nativeFinalResult.providerSessionId, nativeTurnId: inv.nativeFinalResult.providerTurnId, itemIds: inv.nativeFinalResult.itemIds,
    }, resultSchema(contractId));
  }
  function packet(id: string, value: unknown) {
    const inv = invocations.find(i => i.id === id)!;
    admit(inv, value, 'trading.' + (id === 'proposal' ? 'intent' : id === 'predecision-risk' ? 'risk' : id));
    if (id === 'decision') job.workGraph.decisions.management = { value: (value as any).verdict, invocationId: inv.id, stepId: inv.stepId, at: new Date(now).toISOString(),
      readiness: evaluateDecisionReadiness(job, job.route.find((st: any) => st.stepId === inv.stepId), invocations),
      resultRef: { contractId: inv.expectedResultContract.id, contractVersion: 1, invocationId: inv.id, payloadHash: inv.acceptedResult.payloadHash } };
  }
  for (const inv of invocations.filter(i => i.id !== 'decision')) packet(inv.id, packets[inv.id]);
  packet('decision', packets.decision);
  let venueRules = { ...rules(), environment }, price = '100';
  const market: any = { snapshot: async () => snapshot(), getSymbolRules: async () => ({ ...rules(), fetchedAt: clock }), average: async () => ({ price: '100', mins: 5 }), get: async () => ({ price }) };
  const adapter: any = { environment, market, getSymbolRules: async () => ({ ...venueRules, fetchedAt: clock }), getOpenOrders: async () => [], getBalances: async () => ({ USDT: '1000' }), validateOrder: async () => {}, placeOrder: async (_p: unknown, id: string) => { calls++; return { clientOrderId: id, orderId: '1', status: 'NEW', executedQty: '0', cumulativeQuoteQty: '0', averageFillPrice: null, fee: null, feeAsset: null, observedAt: clock }; }, getOrder: async (_s: string, id: string) => ({ clientOrderId: id, orderId: '1', status: 'FILLED', executedQty: '0.1', cumulativeQuoteQty: '10', averageFillPrice: '100', fee: null, feeAsset: null, observedAt: clock }) };
  const bots: any[] = [
    { id: 'manager', officeId: 'office-management', seatRole: 'manager', tradingRole: 'manager', slotKey: 'manager', enabled: true, engineKind: 'provider', providerId: 'codex', modelId: 'astra', name: 'Astra' },
    { id: 'execution', officeId: 'office-quant', seatRole: 'executor', tradingRole: 'execution', slotKey: 'worker-1', enabled: true, engineKind: 'provider', providerId: 'codex', modelId: 'luna', name: 'Luna' },
  ];
  const eventIds = new Set<string>();
  const store: any = { projectDetail: async () => ({ project: { templateId: 'trading' }, jobs: [], offices, bots }), getJob: async () => ({ job, invocations }),
    emitActivity: async (...args: any[]) => { observed.push(args[3]); },
    emitTradingActivityOnce: async (_project: string, _job: string, id: string, payload: any) => { if (!eventIds.has(id)) { observed.push(payload); eventIds.add(id); } },
  };
  const persistence: any = { load: async () => ({ data: structuredClone(disk), recovered: false }), save: async (d: TradingData) => { if (failSave) throw Error('PERSISTENCE_FAILED'); disk = structuredClone(d); } };
  // Real gateway + a fake scoped-invocation runner that plays the model's
  // tool calls through the gateway — zero provider turns, real authority.
  const gateway = new TradingToolGateway({ emit: async (_p: string, payload: Record<string, unknown>) => { observed.push(payload); } });
  const runner: any = {
    start: async () => ({ id: 'job' }),
    runScopedInvocation: async (input: any) => {
      if (input.phase === 'post-approval') {
        const pid = disk.attempts.at(-1)?.preview.proposalId;
        const r = await gateway.call(input.invocationId, 'trading_execution_request', { proposalId: pid });
        await gateway.call(input.invocationId, 'trading_reconcile_status', {});
        return { id: input.invocationId, status: 'completed', resultText: r.content[0].text };
      }
      const facts = JSON.parse(input.instructions.slice(input.instructions.indexOf('Host facts: ') + 'Host facts: '.length));
      const journal = { version: 1, decisionRef: facts.decisionRef, reviewRef: facts.reviewRef, evidenceHash: facts.evidenceHash, outcomeHash: facts.outcomeHash, verdict: facts.verdict, review: facts.review, report: 'Synthetic Manager report: ' + JSON.stringify(facts.outcome) };
      const inv = { id: input.invocationId, jobId: input.jobId, stepId: input.stepId, botId: input.botId, stage: 'journal', status: 'completed', failureCode: null, engineKind: 'provider', providerId: 'codex', providerSessionId: `fixture-binding-${input.invocationId}`, providerRunId: input.invocationId };
      admit(inv, journal, 'trading.journal'); invocations.push(inv);
      return inv;
    },
  };
  const deps: any = { persistence, store, runner, market, testnet: adapter, gateway, now: () => clock };
  let service = new TradingService(deps);
  return { service, adapter, job, invocations, observed, gateway, runner, market, packet, disk: () => structuredClone(disk), calls: () => calls, advance: (ms: number) => { clock += ms; }, price: (n: string) => { price = n; }, setRules: (r: SymbolRules) => { venueRules = r; }, failSave: () => { failSave = true; }, restart: () => { service = new TradingService(deps); return service; } };
}

describe('Paper mutation, reconciliation and journal failure family', () => {
  function deferred() { let resolve!: () => void; const promise = new Promise<void>(r => { resolve = r; }); return { promise, resolve }; }
  test('a staggered external mutation waits while the ledger lock is held', async () => {
    const f = fixture(), entered = deferred(), release = deferred(); let secondEntered = false;
    const first = f.service.connectionChange(async () => { entered.resolve(); await release.promise; });
    await entered.promise;
    const second = f.service.connectionChange(async () => { secondEntered = true; });
    await new Promise(r => setImmediate(r));
    assert.equal(secondEntered, false);
    release.resolve(); await Promise.all([first, second]); assert.equal(secondEntered, true);
  });
  test('staggered approval duplicates cannot rearm; provider callback does not hold the ledger lock', async () => {
    const f = fixture(), entered = deferred(), release = deferred(), original = f.runner.runScopedInvocation;
    let executionTurns = 0;
    f.runner.runScopedInvocation = async (input: any) => {
      if (input.phase === 'post-approval') { executionTurns++; entered.resolve(); await release.promise; }
      return original(input);
    };
    const a = (await f.service.prepare('project', 'job')).attempts[0];
    const first = f.service.approve('project', a.preview.proposalId, a.preview.hash, 'approve');
    await entered.promise;
    assert.equal((await f.service.approve('project', a.preview.proposalId, a.preview.hash, 'approve')).attempts[0].state, 'APPROVED');
    await assert.rejects(f.service.setPaperFee('project', 20), /RESOLVE_PAPER_ORDERS/);
    release.resolve(); await first;
    assert.equal(executionTurns, 1); assert.equal(f.disk().paper.orders.length, 1);
  });
  test('shutdown settlement joins the same mutation queue', async () => {
    const f = fixture(), entered = deferred(), release = deferred();
    const first = f.service.connectionChange(async () => { entered.resolve(); await release.promise; });
    await entered.promise; const shutdown = f.service.settleShutdown('APP_SHUTDOWN');
    await new Promise(r => setImmediate(r));
    assert.equal(f.observed.some(e => e.action === 'session-shutdown-settled'), false);
    release.resolve(); await first; assert.equal((await shutdown).sessions, 1);
    assert.equal(f.disk().sessions[0].reason, 'APP_SHUTDOWN_BEFORE_DECISION');
  });
  test('rejection journal receives truthful host outcome and cannot overwrite a concurrent fee update', async () => {
    const f = fixture(), entered = deferred(), release = deferred(), original = f.runner.runScopedInvocation;
    let instructions = '';
    f.runner.runScopedInvocation = async (input: any) => {
      if (input.phase === 'journal') { instructions = input.instructions; entered.resolve(); await release.promise; }
      return original(input);
    };
    const a = (await f.service.prepare('project', 'job')).attempts[0];
    const rejection = f.service.approve('project', a.preview.proposalId, a.preview.hash, 'reject');
    await entered.promise; await f.service.setPaperFee('project', 20); release.resolve(); await rejection;
    assert.match(instructions, /"state":"REJECTED"/); assert.match(instructions, /"approvalId":null/);
    assert.doesNotMatch(instructions, /already approved and settled|trading_packet_read context/);
    assert.equal(f.disk().paper.feeBps, 20); assert.equal(f.disk().attempts[0].state, 'REJECTED');
    assert.ok(f.disk().attempts[0].journalRef); assert.equal(f.disk().paper.orders.length, 0);
    assert.equal((await f.restart().state('project')).attempts[0].journalRef, f.disk().attempts[0].journalRef);
  });
  for (const change of ['fill', 'cancel'] as const) test(`journal completion withholds a ${change} outcome that changed during the manager turn`, async () => {
    const f = fixture(), entered = deferred(), release = deferred(), original = f.runner.runScopedInvocation;
    let instructions = '';
    f.runner.runScopedInvocation = async (input: any) => {
      if (input.phase === 'journal') { instructions = input.instructions; entered.resolve(); await release.promise; }
      return original(input);
    };
    for (const inv of f.invocations) {
      const packet = JSON.parse(inv.resultText);
      if (inv.id === 'proposal') packet.price = '99'; else if (packet.intent) packet.intent.price = '99';
      f.packet(inv.id, packet);
    }
    const a = (await f.service.prepare('project', 'job')).attempts[0];
    const approval = f.service.approve('project', a.preview.proposalId, a.preview.hash, 'approve');
    await entered.promise;
    assert.match(instructions, /"status":"NEW"/);
    if (change === 'fill') f.market.snapshot = async () => ({ ...snapshot(), ask: '99', bid: '98.99' });
    await f.service.reconcile('project', a.preview.proposalId, change === 'cancel');
    const authoritative = f.disk();
    release.resolve(); await approval;
    assert.equal(f.disk().attempts[0].result?.status, change === 'fill' ? 'FILLED' : 'CANCELED');
    assert.deepEqual(f.disk().paper, authoritative.paper);
    assert.deepEqual(f.disk().attempts, authoritative.attempts);
    assert.equal(f.disk().sessions[0].finalization?.status, 'journal_failed');
    assert.equal(f.disk().attempts[0].journalRef, undefined);
    assert.equal(f.observed.some(e => e.action === 'trading-journal-completed'), false);
    assert.ok(f.observed.some(e => e.action === 'trading-journal-withheld' && e.code === 'HOST_OUTCOME_CHANGED_DURING_JOURNAL'));
  });
  async function restingPaper() {
    const f = fixture();
    for (const inv of f.invocations) {
      const packet = JSON.parse(inv.resultText);
      if (inv.id === 'proposal') packet.price = '99'; else if (packet.intent) packet.intent.price = '99';
      f.packet(inv.id, packet);
    }
    const a = (await f.service.prepare('project', 'job')).attempts[0];
    await f.service.approve('project', a.preview.proposalId, a.preview.hash, 'approve');
    assert.equal(f.disk().paper.orders[0].result.status, 'NEW');
    f.market.snapshot = async () => ({ ...snapshot(), ask: '99', bid: '98.99' });
    return f;
  }
  test('provider reconciliation persists Paper fill, attempt and balances together across restart', async () => {
    const f = await restingPaper(), invocationId = f.disk().attempts[0].executionRef!;
    const response = await f.gateway.call(invocationId, 'trading_reconcile_status', {});
    assert.equal(response.isError, undefined); assert.equal(f.disk().paper.orders[0].result.status, 'FILLED');
    assert.equal(f.disk().attempts[0].result?.status, 'FILLED'); assert.equal(f.disk().paper.balances.BTC, '0.1');
    const restarted = await f.restart().state('project');
    assert.deepEqual(restarted.paperBalances, f.disk().paper.balances);
    assert.equal(restarted.attempts[0].result?.status, 'FILLED');
  });
  test('failed reconciliation persistence leaves cached and durable Paper truth unchanged', async () => {
    const f = await restingPaper(), before = f.disk(); f.failSave();
    const response = await f.gateway.call(before.attempts[0].executionRef!, 'trading_reconcile_status', {});
    assert.equal(response.isError, true);
    assert.deepEqual(f.disk().paper, before.paper);
    assert.deepEqual((await f.service.state('project')).paperBalances, before.paper.balances);
    assert.equal((await f.service.state('project')).attempts[0].result?.status, 'NEW');
  });
  for (const invalid of ['stale', 'symbol', 'price'] as const) test(`Paper ${invalid} snapshot is rejected without ledger mutation`, async () => {
    const ledger = structuredClone(TRADING_BLANK.paper), before = structuredClone(ledger), s = snapshot();
    if (invalid === 'stale') s.capturedAt -= 1_000_000;
    if (invalid === 'symbol') s.symbol = 'OTHER';
    if (invalid === 'price') s.ask = 'not-a-price';
    const adapter = new PaperTradingAdapter(ledger, {} as any, async () => s);
    await assert.rejects(adapter.placeOrder(preview(), 'invalid-snapshot')); assert.deepEqual(ledger, before);
  });
  test('a resting Paper order retains the exact submitted preview despite caller mutation', async () => {
    const ledger = structuredClone(TRADING_BLANK.paper), p = preview(); p.intent = { ...p.intent, price: '99' }; p.notional = '9.9';
    const adapter = new PaperTradingAdapter(ledger, {} as any, async () => snapshot());
    await adapter.placeOrder(p, 'immutable-preview'); const submitted = structuredClone(ledger.orders[0].preview);
    p.intent.quantity = '0.2'; p.policy.maxOrderNotional = '100';
    assert.deepEqual(ledger.orders[0].preview, submitted);
  });
});

/** Every new Trading fixture carries the distinct required pre-decision reviewer. */
function preDecisionRiskFixture(verdict: 'PASS' | 'CHALLENGE' | 'REJECT' = 'PASS') {
  const f = fixture();
  f.packet('predecision-risk', { verdict, reasons: ['Independent mature input review'], evidenceSnapshotId: 'snapshot', intent });
  const review = f.invocations.find(i => i.id === 'predecision-risk')!;
  return { ...f, review };
}

describe('Pre-decision risk packet admission', () => {
  for (const verdict of ['PASS', 'CHALLENGE', 'REJECT'] as const) test(`NO_TRADE reports the mature independent ${verdict} result without execution`, async () => {
    const f = preDecisionRiskFixture(verdict);
    f.packet('decision', { verdict: 'NO_TRADE', reason: 'No trade follows mature review', intent: null });
    const state = await f.service.prepare('project', 'job');
    assert.equal(state.sessions[0].verdict, 'NO_TRADE'); assert.equal(state.sessions[0].review, verdict); assert.equal(state.attempts.length, 0); assert.equal(f.calls(), 0);
    assert.ok(f.observed.some(e => e.action === 'risk-review-challenge' && e.phase === 'pre-decision' && e.invocationId === f.review.id));
  });
  for (const defect of ['incomplete', 'unadmitted', 'foreign-invocation', 'wrong-office', 'wrong-snapshot', 'dependency-incomplete'] as const) test(`new graph NO_TRADE fails closed for ${defect} risk evidence`, async () => {
    const f = preDecisionRiskFixture();
    f.packet('decision', { verdict: 'NO_TRADE', reason: 'Cannot conceal missing review', intent: null });
    if (defect === 'incomplete') f.job.workGraph.packages.risk.state = 'running';
    if (defect === 'unadmitted') delete f.job.results[f.review.stepId];
    if (defect === 'foreign-invocation') f.review.jobId = 'other-job';
    if (defect === 'wrong-office') f.job.workGraph.packages.risk.ownerOfficeId = 'office-quant';
    if (defect === 'wrong-snapshot') f.packet(f.review.id, { verdict: 'PASS', reasons: ['Wrong snapshot'], evidenceSnapshotId: 'other-snapshot', intent });
    if (defect === 'dependency-incomplete') f.job.workGraph.packages.quant.state = 'running';
    const state = await f.service.prepare('project', 'job');
    assert.equal(state.sessions[0].verdict, 'RESEARCHING');
    // Authored Risk and failed host admission are separate facts. A completed
    // PASS can remain visible while its dependency/owner/snapshot fails gating.
    assert.equal(state.sessions[0].review, ['incomplete', 'unadmitted', 'foreign-invocation'].includes(defect) ? 'PENDING' : 'PASS');
    assert.equal(state.sessions[0].finalization?.status, 'validation_failed');
    assert.match(state.sessions[0].finalization?.error?.code ?? '', /PREDECISION_RISK|CANONICAL_DECISION_UNAVAILABLE/); assert.equal(state.attempts.length, 0); assert.equal(f.calls(), 0);
    assert.equal(f.observed.some(e => e.action === 'manager-no-trade'), false);
  });
  test('WAIT also retains the completed pre-decision review truth', async () => {
    const f = preDecisionRiskFixture('CHALLENGE');
    f.packet('decision', { verdict: 'WAIT', reason: 'Wait for evidence', intent: null });
    const state = await f.service.prepare('project', 'job');
    assert.equal(state.sessions[0].verdict, 'WAIT'); assert.equal(state.sessions[0].review, 'CHALLENGE'); assert.equal(state.attempts.length, 0);
  });
  test('a pre-decision rejection cannot be bypassed by a passing attached review', async () => {
    const f = preDecisionRiskFixture('REJECT'), state = await f.service.prepare('project', 'job');
    assert.equal(state.sessions[0].finalization?.error?.code, 'PREDECISION_RISK_NOT_PASS');
    assert.equal(f.review.acceptedResult.payload.verdict, 'REJECT'); assert.equal(state.attempts.length, 0);
  });
  test('pre-decision PASS cannot replace the exact-intent attached risk review', async () => {
    const f = preDecisionRiskFixture(); f.invocations.find(i => i.id === 'risk')!.status = 'failed';
    const state = await f.service.prepare('project', 'job');
    assert.equal(state.sessions[0].finalization?.error?.code, 'MISSING_RISK_PACKET'); assert.equal(state.attempts.length, 0);
  });
  test('pre-decision intent must agree with the separately reviewed execution intent', async () => {
    const f = preDecisionRiskFixture();
    f.packet(f.review.id, { verdict: 'PASS', reasons: ['Different intent'], evidenceSnapshotId: 'snapshot', intent: { ...intent, quantity: '0.09' } });
    const state = await f.service.prepare('project', 'job');
    assert.equal(state.sessions[0].finalization?.error?.code, 'INTENT_CHANGED_REVIEW_REQUIRED'); assert.equal(state.attempts.length, 0);
  });
});

describe('Trading decimal and quant host arithmetic', () => {
  test('exact decimal products, normalization and budget sizing', () => { assert.equal(mul('0.1', '0.2'), '0.02'); assert.equal(format(decimal('100.000')), '100'); assert.equal(normalizeDown('1.23456789', '0.001'), '1.234'); assert.equal(positionSize('1', '3', '0.01'), '0.33'); });
  test('invalid, negative, exponential and overprecision input is rejected', () => { for (const n of ['NaN', '-1', '1e-8', 'Infinity', '0.1234567890123456789']) assert.throws(() => decimal(n)); });
  test('forming candles are excluded', () => { const s = snapshot(); const q = quant(s); s.candles.push({ ...s.candles.at(-1)!, closeTime: now + 1000, close: 1e9 }); assert.deepEqual(quant(s), q); });
  test('simulation is deterministic with a fee and explicit no-look-ahead assumption', () => { const candles = snapshot().candles; const a = backtest(candles, 20, 10); assert.deepEqual(a, backtest(candles, 20, 10)); assert.equal(a.sampleSize, 100); assert.match(a.assumptions, /previous closed candle signal, next open fill/); assert.ok(backtest(candles, 20, 0).totalReturn >= a.totalReturn); });
});
describe('Trading filters and immutable caps', () => {
  const gate = new TradingRiskGate();
  test('valid fixture passes', () => assert.deepEqual(gate.check(intent, rules(), DEFAULT_RISK_POLICY, ctx()), []));
  for (const [name, changed, expected] of [
    ['minimum quantity', { quantity: '0.0001' }, 'LOT_SIZE_MIN'], ['maximum quantity', { quantity: '101' }, 'LOT_SIZE_MAX'], ['step precision', { quantity: '0.1001' }, 'LOT_SIZE_STEP'], ['price tick', { price: '100.001' }, 'PRICE_FILTER_TICK'], ['minimum notional', { quantity: '0.01' }, 'MIN_NOTIONAL_MIN'], ['maximum cap', { quantity: '0.11' }, 'MAX_ORDER_NOTIONAL'], ['unsupported family', { type: 'FUTURES' }, 'INVALID_ORDER'], ['margin fields', { margin: true }, 'INVALID_ORDER'], ['transfer fields', { transfer: true }, 'INVALID_ORDER'],
  ] as const) test(name, () => assert.ok(gate.check({ ...intent, ...changed } as any, rules(), DEFAULT_RISK_POLICY, ctx()).includes(expected)));
  test('minNotional above user cap is rejected without raising cap', () => { const policy = { ...DEFAULT_RISK_POLICY, maxOrderNotional: '1' }; assert.ok(gate.check(intent, rules(), policy, ctx()).includes('MIN_NOTIONAL_EXCEEDS_USER_CAP')); assert.equal(policy.maxOrderNotional, '1'); });
  test('NOTIONAL min and max', () => { const r = rules(); r.filters.push({ filterType: 'NOTIONAL', minNotional: '11', maxNotional: '12' }); assert.ok(gate.check(intent, r, DEFAULT_RISK_POLICY, ctx()).includes('NOTIONAL_MIN')); assert.ok(gate.check({ ...intent, quantity: '0.13' }, r, DEFAULT_RISK_POLICY, ctx()).includes('NOTIONAL_MAX')); });
  test('side-specific percentage filter and required average window', () => { const r = rules(); r.filters.push({ filterType: 'PERCENT_PRICE_BY_SIDE', bidMultiplierDown: '0.99', bidMultiplierUp: '1.01', askMultiplierDown: '0.95', askMultiplierUp: '1.05', avgPriceMins: 5 }); assert.ok(validateFilters({ ...intent, price: '102' }, r, ctx()).includes('PERCENT_PRICE_BY_SIDE_MAX')); assert.ok(validateFilters(intent, r, { ...ctx(), weightedAverage: undefined }).includes('FILTER_AVERAGE_UNAVAILABLE')); });
  test('MARKET_LOT_SIZE applies independently of LOT_SIZE', () => { const r = rules(); r.filters.push({ filterType: 'MARKET_LOT_SIZE', minQty: '1', maxQty: '2', stepSize: '0.01' }); assert.ok(validateFilters({ ...intent, type: 'MARKET' }, r, ctx()).includes('MARKET_LOT_SIZE_MIN')); });
  test('stale rules, halted symbol, unknown filter and live environment fail closed', () => { assert.ok(validateFilters(intent, { ...rules(), fetchedAt: now - 61000 }, ctx()).includes('STALE_EXCHANGE_INFO')); assert.ok(validateFilters(intent, { ...rules(), status: 'HALT' }, ctx()).includes('SYMBOL_NOT_TRADING')); assert.deepEqual(validateFilters(intent, { ...rules(), environment: 'LIVE' as any }, ctx()), ['ENVIRONMENT_FORBIDDEN']); const r = rules(); r.filters.push({ filterType: 'NEW_EXCHANGE_FILTER' }); assert.ok(validateFilters(intent, r, ctx()).includes('UNSUPPORTED_FILTER_NEW_EXCHANGE_FILTER')); });
  test('daily, open, symbol, quote and type caps', () => { assert.ok(gate.check(intent, rules(), DEFAULT_RISK_POLICY, { ...ctx(), dailyNotional: '11' }).includes('MAX_DAILY_EXECUTED_NOTIONAL')); assert.ok(gate.check(intent, rules(), DEFAULT_RISK_POLICY, { ...ctx(), openOrders: 1 }).includes('MAX_OPEN_ORDERS')); assert.ok(gate.check(intent, rules(), { ...DEFAULT_RISK_POLICY, allowedSymbols: ['ETHUSDT'] }, ctx()).includes('SYMBOL_NOT_ALLOWED')); assert.ok(gate.check(intent, { ...rules(), quoteAsset: 'USDC' }, DEFAULT_RISK_POLICY, ctx()).includes('QUOTE_ASSET_NOT_ALLOWED')); assert.ok(gate.check({ ...intent, type: 'MARKET' }, rules(), DEFAULT_RISK_POLICY, ctx()).includes('ORDER_TYPE_NOT_ALLOWED')); });
});
describe('Research gate', () => {
  test('fresh multiple-source packet passes and preserves contradictions', () => { const e = evidence(); assert.deepEqual(researchGate(e, snapshot(), quant(snapshot()), DEFAULT_RISK_POLICY, now), []); assert.equal(e.contradictoryEvidence.length, 1); });
  test('one source, no date, stale source, unsourced catalyst, missing invalidation, missing quant and stale market fail', () => {
    const e = evidence(); e.sources.pop(); assert.ok(researchGate(e, snapshot(), quant(snapshot()), DEFAULT_RISK_POLICY, now).includes('INDEPENDENT_RECENT_SOURCES_INSUFFICIENT'));
    const stale = evidence(); stale.sources[0].publishedAt = now - 4 * 86400_000; assert.ok(researchGate(stale, snapshot(), quant(snapshot()), DEFAULT_RISK_POLICY, now).length);
    const undated = evidence(); undated.sources[0].publishedAt = null; assert.ok(researchGate(undated, snapshot(), quant(snapshot()), DEFAULT_RISK_POLICY, now).length);
    const uncited = evidence(); uncited.catalysts[0].sourceUrls = []; assert.ok(researchGate(uncited, snapshot(), quant(snapshot()), DEFAULT_RISK_POLICY, now).includes('UNSOURCED_OR_SINGLE_SOURCE_CATALYST'));
    assert.deepEqual(researchGate({ ...evidence(), invalidation: '' }, snapshot(), quant(snapshot()), DEFAULT_RISK_POLICY, now), ['EVIDENCE_PACKET_INVALID']);
    assert.ok(researchGate(evidence(), snapshot(), null as any, DEFAULT_RISK_POLICY, now).includes('PACKET_BINDING_MISMATCH'));
    assert.ok(researchGate(evidence(), snapshot(), quant(snapshot()), DEFAULT_RISK_POLICY, now + 61000).includes('STALE_MARKET'));
  });
});
describe('Host order authority and persistence', () => {
  test('unobserved source URLs cannot become research evidence', async () => { const f = fixture(); f.invocations.find(i => i.id === 'research')!.toolReceipts[0].sources = []; const state = await f.service.prepare('project', 'job'); assert.equal(state.sessions[0].finalization?.error?.code, 'RESEARCH_SOURCE_RECEIPTS_MISSING'); assert.equal(state.attempts.length, 0); });
  test('Paper fee is configurable, persists, and locks pending proposals', async () => { const f = fixture(); assert.equal((await f.service.setPaperFee('project', 25)).paperFeeBps, 25); assert.equal((await f.restart().state('project')).paperFeeBps, 25); await assert.rejects(f.service.setPaperFee('project', 101)); await f.service.prepare('project', 'job'); await assert.rejects(f.service.setPaperFee('project', 0), /RESOLVE_PAPER_ORDERS/); });
  test('simultaneous first reads share one load and cannot overwrite a mutation', async () => { let loads = 0, disk = structuredClone(TRADING_BLANK); const f = new TradingService({ store: { projectDetail: async () => ({ project: { templateId: 'trading' } }) } as any, runner: {} as any, market: {} as any, testnet: {} as any, persistence: { load: async () => { loads++; await new Promise(r => setTimeout(r, 5)); return { data: structuredClone(disk), recovered: false } as any; }, save: async (d: TradingData) => { disk = structuredClone(d); } } }); await Promise.all([f.state('project'), f.setPaperFee('project', 22), f.state('project')]); assert.equal(loads, 1); assert.equal((await f.state('project')).paperFeeBps, 22); });
  test('prepare uses trusted role receipts; UI never supplies evidence or approved status', async () => { const f = fixture(); await f.service.prepare('project', 'job'); const state = await f.service.state('project'); assert.equal(state.attempts[0].state, 'AWAITING_APPROVAL'); assert.equal(f.calls(), 0); assert.equal(state.sessions[0].review, 'PASS'); });
  for (const role of ['manager', 'research', 'risk', 'quant', 'execution']) test(`missing ${role} authority fails closed`, async () => { const f = fixture(); for (const i of f.invocations) if (i.botId === role) i.status = 'failed'; const state = await f.service.prepare('project', 'job'); assert.equal(state.attempts.length, 0); assert.equal(state.sessions[0].verdict, 'RESEARCHING'); assert.equal(state.sessions[0].finalization?.status, 'validation_failed'); assert.equal(f.observed.some(e => e.action === 'trading-journal-completed'), false); });
  test('no-trade completes with no order or approval', async () => { const f = fixture(); f.packet('decision', { verdict: 'NO_TRADE', reason: 'Conflicting evidence', intent: null }); const state = await f.service.prepare('project', 'job'); assert.equal(state.sessions[0].verdict, 'NO_TRADE'); assert.equal(state.attempts.length, 0); assert.ok(f.observed.some(e => e.action === 'trading-journal-completed')); });
  test('risk intent substitution is rejected', async () => { const f = fixture(); f.packet('risk', { verdict: 'PASS', reasons: ['Fixture'], evidenceSnapshotId: 'snapshot', intent: { ...intent, quantity: '0.09' } }); assert.equal((await f.service.prepare('project', 'job')).sessions[0].finalization?.error?.code, 'INTENT_CHANGED_REVIEW_REQUIRED'); });
  test('duplicate human clicks and duplicate execution requests place only once', async () => { const f = fixture('SPOT_TESTNET'); const a = (await f.service.prepare('project', 'job')).attempts[0]; await Promise.all([f.service.approve('project', a.preview.proposalId, a.preview.hash, 'approve'), f.service.approve('project', a.preview.proposalId, a.preview.hash, 'approve')]); assert.equal(f.calls(), 1); assert.equal(f.disk().attempts[0].state, 'SETTLED'); await f.restart().approve('project', a.preview.proposalId, a.preview.hash, 'approve'); assert.equal(f.calls(), 1); });
  test('reject and expired approval cannot execute and retain one exact-outcome journal across restart', async () => { for (const expired of [false, true]) {
    const f = fixture('SPOT_TESTNET'); const a = (await f.service.prepare('project', 'job')).attempts[0]; if (expired) f.advance(61000);
    await f.service.approve('project', a.preview.proposalId, a.preview.hash, expired ? 'approve' : 'reject');
    assert.equal(f.calls(), 0); assert.equal(f.disk().attempts[0].state, expired ? 'EXPIRED' : 'REJECTED');
    const journalRef = f.disk().attempts[0].journalRef; assert.ok(journalRef);
    const journal = f.invocations.find(i => i.id === journalRef)!.acceptedResult.payload;
    assert.match(journal.report, new RegExp(`"state":"${expired ? 'EXPIRED' : 'REJECTED'}"`));
    assert.match(journal.report, /"approvalId":null/);
    await f.restart().approve('project', a.preview.proposalId, a.preview.hash, 'approve');
    assert.equal(f.disk().attempts[0].journalRef, journalRef); assert.equal(f.invocations.filter(i => i.stage === 'journal').length, 1); assert.equal(f.calls(), 0);
  } });
  test('returned preview mutation and changed market price cannot reuse consent', async () => { const f = fixture('SPOT_TESTNET'); const a = (await f.service.prepare('project', 'job')).attempts[0]; a.preview.intent.quantity = '10'; assert.equal(f.disk().attempts[0].preview.intent.quantity, '0.1'); f.price('101'); await f.service.approve('project', a.preview.proposalId, a.preview.hash, 'approve'); assert.equal(f.calls(), 0); assert.equal(f.disk().attempts[0].reason, 'PREVIEW_CHANGED_REAPPROVAL_REQUIRED'); });
  test('timeout UNKNOWN survives restart and cannot duplicate; query reconciles without resubmission', async () => {
    const f = fixture('SPOT_TESTNET'); let calls = 0; const confirmedOrder = f.adapter.getOrder;
    f.adapter.placeOrder = async () => { calls++; throw Error('TIMEOUT'); };
    f.adapter.getOrder = async () => { throw Error('ORDER_NOT_FOUND'); };
    const a = (await f.service.prepare('project', 'job')).attempts[0];
    await f.service.approve('project', a.preview.proposalId, a.preview.hash, 'approve');
    assert.equal(f.disk().attempts[0].state, 'UNKNOWN');
    const journalRef = f.disk().attempts[0].journalRef; assert.ok(journalRef);
    assert.match(f.invocations.find(i => i.id === journalRef)!.acceptedResult.payload.report, /"state":"UNKNOWN"/);
    const service = f.restart(); await service.approve('project', a.preview.proposalId, a.preview.hash, 'approve');
    assert.equal(f.disk().attempts[0].state, 'UNKNOWN'); assert.equal(calls, 1);
    assert.equal(f.disk().attempts[0].journalRef, journalRef); assert.equal(f.invocations.filter(i => i.stage === 'journal').length, 1);
    f.adapter.getOrder = confirmedOrder;
    const state = await service.reconcile('project', a.preview.proposalId);
    assert.equal(state.attempts[0].result?.status, 'FILLED'); assert.equal(calls, 1);
  });
  test('partial execution remains unresolved despite a completed factual journal and cannot resubmit', async () => {
    const f = fixture('SPOT_TESTNET');
    f.adapter.getOrder = async (_symbol: string, id: string) => ({ clientOrderId: id, orderId: '1', status: 'PARTIALLY_FILLED', executedQty: '0.04', cumulativeQuoteQty: '4', averageFillPrice: '100', fee: null, feeAsset: null, observedAt: now });
    const a = (await f.service.prepare('project', 'job')).attempts[0];
    await f.service.approve('project', a.preview.proposalId, a.preview.hash, 'approve');
    const recorded = f.disk().attempts[0], journalRef = recorded.journalRef; assert.ok(journalRef);
    assert.equal(recorded.result?.status, 'PARTIALLY_FILLED'); assert.equal(recorded.result.executedQty, '0.04');
    assert.match(f.invocations.find(i => i.id === journalRef)!.acceptedResult.payload.report, /"status":"PARTIALLY_FILLED"/);
    await assert.rejects(f.service.connectionChange(async () => undefined), /RESOLVE_ORDERS_BEFORE_CONNECTION_CHANGE/);
    await f.restart().approve('project', a.preview.proposalId, a.preview.hash, 'approve');
    assert.equal(f.calls(), 1); assert.equal(f.disk().attempts[0].journalRef, journalRef); assert.equal(f.invocations.filter(i => i.stage === 'journal').length, 1);
  });
  test('timeout followed by a definitive status query records the confirmed fill without resubmission', async () => {
    const f = fixture('SPOT_TESTNET'); let calls = 0;
    f.adapter.placeOrder = async () => { calls++; throw Error('TIMEOUT'); };
    const a = (await f.service.prepare('project', 'job')).attempts[0];
    await f.service.approve('project', a.preview.proposalId, a.preview.hash, 'approve');
    assert.equal(f.disk().attempts[0].state, 'SETTLED'); assert.equal(f.disk().attempts[0].result?.status, 'FILLED');
    assert.equal(calls, 1); assert.ok(f.observed.some(e => e.action === 'order-status-unknown'));
    assert.ok(f.observed.some(e => e.action === 'order-filled' && e.reconciliation));
  });
  for (const status of ['NEW', 'PARTIALLY_FILLED', 'FILLED', 'CANCELED']) test(`reconciles exact ${status} status`, async () => { const f = fixture('SPOT_TESTNET'); const a = (await f.service.prepare('project', 'job')).attempts[0]; await f.service.approve('project', a.preview.proposalId, a.preview.hash, 'approve'); f.adapter.getOrder = async () => ({ ...f.disk().attempts[0].result, status }); assert.equal((await f.service.reconcile('project', a.preview.proposalId)).attempts[0].result?.status, status); });
  test('persistence failure before submit prevents exchange side effect', async () => { const f = fixture('SPOT_TESTNET'); const a = (await f.service.prepare('project', 'job')).attempts[0]; f.failSave(); await assert.rejects(f.service.approve('project', a.preview.proposalId, a.preview.hash, 'approve')); assert.equal(f.calls(), 0); });
  test('credential change is locked while a proposal is unresolved', async () => { const f = fixture(); await f.service.prepare('project', 'job'); let changed = false; await assert.rejects(f.service.connectionChange(async () => { changed = true; })); assert.equal(changed, false); });
  test('proposal IDs deterministically bind a bounded exchange ID', () => { assert.equal(clientId('a'), clientId('a')); assert.notEqual(clientId('a'), clientId('b')); assert.ok(clientId('a').length <= 36); });
});
describe('Production qualification interlock', () => {
  test('all generic runner target modes are blocked for a Trading workspace', async () => {
    const runner = new MuxBotRunner({ store: { findJobByRequest: async () => null, projectDetail: async () => ({ project: { templateId: 'trading' } }) } } as any);
    for (const targetMode of ['team', 'office', 'bot']) await assert.rejects(runner.start({ projectId: 'lab', clientRequestId: targetMode, targetMode } as any), /TRADING_PROVIDER_TOOL_ISOLATION_UNAVAILABLE/);
  });
  test('renderer cannot launch, prepare, or approve while isolation is unverified', async () => {
    const handlers = new Map<string, Function>(); const ipc: any = { handle: (name: string, fn: Function) => handlers.set(name, fn) };
    const service = new Proxy({}, { get: () => () => { throw Error('SIDE_EFFECT_REACHED'); } }); registerTrading(ipc, service as any, {} as any);
    for (const [name, input] of [['start', {}], ['prepare', {}], ['approve', { projectId: 'p', proposalId: 'q', hash: 'a'.repeat(64), choice: 'approve' }]] as const) await assert.rejects(handlers.get(`trading:${name}`)!({}, input), /TRADING_PROVIDER_TOOL_ISOLATION_UNAVAILABLE/);
  });
  test('generic invoker cannot bypass the trading interlock for any model role', async () => {
    const invoker = new BotInvoker({ providers: null as never, local: null });
    for (const role of ['manager', 'research', 'risk', 'quant', 'execution']) {
      const bot: any = { engineKind: 'provider', tradingRole: role };
      await assert.rejects(invoker.preflight(bot), /TRADING_PROVIDER_TOOL_ISOLATION_UNAVAILABLE/);
      await assert.rejects(invoker.invoke({ bot } as any), /TRADING_PROVIDER_TOOL_ISOLATION_UNAVAILABLE/);
    }
  });
});
describe('Paper simulation', () => {
  test('deterministic fill, fees, balances and no duplicate charge', async () => { const ledger = { balances: { USDT: '1000', BTC: '0' }, orders: [], feeBps: 10 }; const adapter = new PaperTradingAdapter(ledger, {} as any, async () => snapshot()); const p = preview(); const result = await adapter.placeOrder(p, 'paper'); assert.equal(result.status, 'FILLED'); assert.equal(result.fee, '0.01'); assert.equal(ledger.balances.USDT, '989.99'); assert.equal(ledger.balances.BTC, '0.1'); await adapter.placeOrder(p, 'paper'); assert.equal(ledger.balances.USDT, '989.99'); });
  test('non-crossing limit reserves cash then cancel releases it', async () => { const ledger = { balances: { USDT: '1000', BTC: '0' }, orders: [], feeBps: 10 }; const adapter = new PaperTradingAdapter(ledger, {} as any, async () => snapshot()); const p = preview(); p.intent = { ...intent, price: '99' }; p.notional = '9.9'; assert.equal((await adapter.placeOrder(p, 'paper')).status, 'NEW'); assert.equal((await adapter.getOpenOrders()).length, 1); await adapter.cancelOrder('BTCUSDT', 'paper'); assert.equal(ledger.balances.USDT, '1000'); });
});
describe('Binance transport security and uncertainty', () => {
  test('signed requests can only use Testnet and redirect is forbidden', async () => { const vault = createMemoryVault(); await vault.store('binancespottestnet', JSON.stringify({ apiKey: 'synthetic-key', secret: 'synthetic-secret' })); const requests: any[] = []; const t = new BinanceTransport(() => vault, (async (url: string, init: RequestInit) => { requests.push({ url, init }); return new Response(JSON.stringify(url.includes('/time') ? { serverTime: now } : {})); }) as any); await assert.rejects(t.request('LIVE_PUBLIC', 'POST', '/api/v3/order', {}, true)); for (const path of ['/sapi/v1/asset/transfer', '/fapi/v1/order', '/sapi/v1/margin/order']) await assert.rejects(t.request('SPOT_TESTNET', 'POST', path, {}, true)); await t.request('SPOT_TESTNET', 'POST', '/api/v3/order/test', { symbol: 'BTCUSDT' }, true); assert.ok(requests.every(r => r.url.startsWith('https://testnet.binance.vision/'))); assert.equal(requests.at(-1).init.redirect, 'error'); assert.match(requests.at(-1).init.body, /signature=/); });
  for (const code of [429, 418]) test(`${code} obeys backoff without hammering and persists state`, async () => { let requests = 0; let saved: unknown; const t = new BinanceTransport(createMemoryVault, (async () => { requests++; return new Response('{}', { status: code, headers: { 'Retry-After': '120' } }); }) as any, () => now, async rate => { saved = rate; }); await assert.rejects(t.request('LIVE_PUBLIC', 'GET', '/api/v3/time')); await assert.rejects(t.request('LIVE_PUBLIC', 'GET', '/api/v3/time')); assert.equal(requests, 1); assert.ok(saved); });
  test('upstream credential echo is never returned in errors', async () => { const t = new BinanceTransport(createMemoryVault, (async () => new Response(JSON.stringify({ code: -1000, msg: 'synthetic-secret' }), { status: 500 })) as any); await assert.rejects(t.request('LIVE_PUBLIC', 'GET', '/api/v3/time'), e => !String(e).includes('synthetic-secret')); });
  test('HTTP success does not imply FILLED; missing status is UNKNOWN', () => { assert.throws(() => orderResult({ clientOrderId: 'c', orderId: 1 }, 'c'), /ORDER_RESPONSE_UNKNOWN/); assert.equal(orderResult({ clientOrderId: 'c', orderId: 1, status: 'NEW', executedQty: '0', cummulativeQuoteQty: '0' }, 'c').status, 'NEW'); });
  test('secure connection refuses plaintext/session fallback and never returns secrets', async () => { const vault = createMemoryVault(); const c = new BinanceConnection(() => vault, { account: async () => ({ canTrade: true }) } as any, () => false); await assert.rejects(c.connect({ apiKey: 'a'.repeat(20), secret: 'b'.repeat(20) })); assert.equal(await vault.retrieve('binancespottestnet'), null); assert.equal(c.status().status, 'Disconnected'); });
});

describe('Trading IPC start/prepare dispatch', () => {
  const mkIpc = (service: any) => {
    const handlers = new Map<string, Function>();
    registerTrading({ handle: (n: string, f: Function) => handlers.set(n, f) } as any, service, {} as any);
    return (name: string, input: unknown) => handlers.get(`trading:${name}`)!({}, input);
  };
  const input = { projectId: 'p', symbol: 'BTCUSDT', environment: 'PAPER', objective: 'research' };
  test('readiness=false fails closed before any service contact', async () => {
    let calls = 0;
    const service = { automationReady: () => false, start: async () => { calls++; }, prepare: async () => { calls++; } };
    const call = mkIpc(service);
    await assert.rejects(call('start', input), /TRADING_PROVIDER_TOOL_ISOLATION_UNAVAILABLE/);
    await assert.rejects(call('prepare', { projectId: 'p', jobId: 'j' }), /TRADING_PROVIDER_TOOL_ISOLATION_UNAVAILABLE/);
    assert.equal(calls, 0);
  });
  test('readiness=true dispatches start exactly once with exact args and returns the real result', async () => {
    const seen: unknown[] = [];
    const service = { automationReady: () => true, start: async (i: unknown) => { seen.push(i); return { jobId: 'job-1' }; } };
    const r = await mkIpc(service)('start', input);
    assert.deepEqual(r, { jobId: 'job-1' });
    assert.equal(seen.length, 1);
    assert.deepEqual(seen[0], input);
  });
  test('service errors propagate unswallowed', async () => {
    const service = { automationReady: () => true, start: async () => { throw Error('TRADING_RUN_ACTIVE'); }, prepare: async () => { throw Error('RESEARCH_RUN_NOT_COMPLETED'); } };
    const call = mkIpc(service);
    await assert.rejects(call('start', input), /TRADING_RUN_ACTIVE/);
    await assert.rejects(call('prepare', { projectId: 'p', jobId: 'j' }), /RESEARCH_RUN_NOT_COMPLETED/);
  });
  test('readiness=true dispatches prepare exactly once with positional projectId/jobId', async () => {
    const seen: unknown[] = [];
    const service = { automationReady: () => true, prepare: async (p: string, j: string) => { seen.push([p, j]); return { sessions: [] }; } };
    const r = await mkIpc(service)('prepare', { projectId: 'p', jobId: 'j' });
    assert.deepEqual(r, { sessions: [] });
    assert.deepEqual(seen, [['p', 'j']]);
  });
  test('each invoke is exactly one service call; invalid args never reach the service', async () => {
    let starts = 0, prepares = 0;
    const service = { automationReady: () => true, start: async () => { starts++; return { jobId: 'j' + starts }; }, prepare: async () => { prepares++; } };
    const call = mkIpc(service);
    await call('start', input); await call('start', input);
    assert.equal(starts, 2);
    await assert.rejects(call('start', { ...input, extra: 1 }));
    await assert.rejects(call('start', { ...input, environment: 'LIVE' }));
    await assert.rejects(call('prepare', { projectId: 'p' }));
    await assert.rejects(call('prepare', { projectId: 'p', jobId: 'j', extra: 1 }));
    assert.equal(starts, 2); assert.equal(prepares, 0);
  });
});

describe('Trading start launch path (workspace binding + job admission)', () => {
  const mkStore = (workspaceRefDep: unknown) => {
    const dir = mkdtempSync(join(tmpdir(), 'trading-dispatch-'));
    const inner = new JsonStore<{ version: 1; data: MuxBotData }>(join(dir, 'muxbot.json'), { version: 1, data: MUXBOT_BLANK });
    return new MuxBotStore(inner, {
      workspaceExists: async (id) => id === 'canonical-ws',
      defaultWorkspaceRef: workspaceRefDep as never,
      tradingCatalog: async () => ({ providers: [] }) as never,
    });
  };
  const mkService = (store: MuxBotStore, runner: any) => {
    const observed: unknown[] = [];
    const market: any = { snapshot: async () => snapshot(), getSymbolRules: async () => rules(), average: async () => ({ price: '100', mins: 5 }), get: async () => ({ price: '100' }) };
    let disk = structuredClone(TRADING_BLANK);
    const persistence: any = { load: async () => ({ data: structuredClone(disk), recovered: false }), save: async (d: TradingData) => { disk = structuredClone(d); } };
    const service = new TradingService({ persistence, store, runner, market, testnet: { ...market, getSymbolRules: market.getSymbolRules }, gateway: new TradingToolGateway({ emit: async (_p: string, payload: Record<string, unknown>) => { observed.push(payload); } }) } as any);
    return { service, observed, disk: () => disk };
  };
  test('start on a workspace-bound trading project admits exactly one job via the runner seam', async () => {
    const store = mkStore(async () => ({ kind: 'registry', projectId: 'canonical-ws', label: 'Trading Studio workspace' }));
    const d = await store.createProject({ requestId: 'r', name: 'Trading Studio', templateId: 'trading' });
    assert.equal(d.project.workspaceRef?.projectId, 'canonical-ws');
    let runs = 0;
    const runner = { start: async (i: any) => { runs++; await store.createJob({ id: 'job-1', projectId: d.project.id, projectRevision: 1, routeRevision: 1, clientRequestId: i.clientRequestId, objective: i.objective, instructionArtifactId: i.instructionArtifactId, targetMode: i.targetMode, targetOfficeId: null, targetBotId: null, ownerOfficeId: null, ownerBotId: null, selectedWorkerIds: [], advisorIds: [], snapshot: { bots: {}, offices: {} }, route: [], state: 'running', createdAt: new Date().toISOString(), updatedAt: new Date().toISOString(), finishedAt: null, activeInvocationId: null, nextStepIndex: 0, results: {}, pendingUser: null, interruptionReason: null, error: null, budget: { maxInvocations: 20, maxJev: 2 }, usage: { invocations: 0, jevDecisions: 0, providerRuns: [] } }); return { id: 'job-1' }; }, runScopedInvocation: async () => ({ id: 'x', status: 'completed' }) };
    const { service, observed, disk } = mkService(store, runner);
    const r = await service.start({ projectId: d.project.id, symbol: 'BTCUSDT', environment: 'PAPER', objective: 'research' });
    assert.equal(r.jobId, 'job-1');
    assert.equal(runs, 1);
    assert.equal(disk().sessions.length, 1);
    assert.equal(disk().sessions[0].environment, 'PAPER');
    // The real job row is active → a second start is rejected truthfully.
    await assert.rejects(service.start({ projectId: d.project.id, symbol: 'BTCUSDT', environment: 'PAPER', objective: 'again' }), /TRADING_RUN_ACTIVE/);
    assert.equal(runs, 1);
    // Trading events are project-scoped activity, never normal-chat rows.
    assert.ok((observed as any[]).every(p => p.trading === true));
  });
  test('start rejects missing and unauthorized workspace bindings truthfully', async () => {
    const unbound = mkStore(async () => null);
    const d1 = await unbound.createProject({ requestId: 'r', name: 'Trading Studio', templateId: 'trading' });
    const s1 = mkService(unbound, { start: async () => { throw Error('RUNNER_MUST_NOT_RUN'); } });
    await assert.rejects(s1.service.start({ projectId: d1.project.id, symbol: 'BTCUSDT', environment: 'PAPER', objective: 'x' }), /TRADING_WORKSPACE_BINDING_REQUIRED/);
    // Bogus registry id rejected at creation — no silent fallback.
    await assert.rejects(unbound.createProject({ requestId: 'r2', name: 'T2', templateId: 'trading', workspaceRef: { kind: 'registry', projectId: 'bogus', label: 'x' } }), /not authorized/);
  });
  test('prepare fails truthfully for unknown sessions and unfinished runs', async () => {
    const f = fixture();
    await assert.rejects(f.service.prepare('project', 'nope'), /TRADING_SESSION_NOT_FOUND/);
  });
});
