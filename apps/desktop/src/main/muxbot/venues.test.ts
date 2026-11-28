import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { DEFAULT_RISK_POLICY, type EvidencePacket, type MarketSnapshot, type OrderPreview, type SymbolRules, type TradingVenueDescriptor } from '../../trading/contracts.js';
import { backfillTradingVenue, TRADING_VENUES, tradingVenueDescriptor } from '../../trading/venues.js';
import { TradingService, TRADING_BLANK, migrateTradingVenues, previewHash, type TradingData } from '../trading/service.js';
import { TradingVenueRegistry, type TradingVenueAdapter, type TradingReferenceData } from '../trading/venue.js';
import { BinanceConnection, BinanceSpotMarketDataAdapter, BinanceSpotTestnetAdapter, BinanceTransport, BinanceVenueAdapter } from '../trading/binance.js';
import { PaperTradingAdapter } from '../trading/paper.js';
import { createMemoryVault } from '../plugins/vault.js';
import { registerTrading } from '../trading/ipc.js';
import { researchGate } from '../trading/risk.js';
import { quant } from '../trading/math.js';

// This is a deterministic in-memory reference adapter, never an integration
// for another commercial venue. Every order and transport path is a tripwire.
const now = Date.now();
const rules: SymbolRules = { venueId: 'offline-reference', symbol: 'BTCUSDT', baseAsset: 'BTC', quoteAsset: 'USDT', status: 'TRADING', isSpotTradingAllowed: true, orderTypes: ['LIMIT'], fetchedAt: now, environment: 'PAPER', exchangeFilters: [], filters: [{ filterType: 'PRICE_FILTER', tickSize: '0.01' }, { filterType: 'LOT_SIZE', stepSize: '0.001' }] };
const snapshot: MarketSnapshot = { venue: 'OFFLINE_REFERENCE', venueId: 'offline-reference', id: 'snapshot', symbol: 'BTCUSDT', researchMarket: 'LIVE_PUBLIC', capturedAt: now, serverTime: now, price: '100', bid: '99', ask: '100', volume: '100', quoteVolume: '10000', spreadBps: 1, bids: [['99', '1']], asks: [['100', '1']], candles: Array.from({ length: 30 }, (_, i) => ({ openTime: now - (32 - i) * 3600_000, closeTime: now - (31 - i) * 3600_000 - 1, open: 100, close: 100, low: 99, high: 101, volume: 1 })) };
function referenceFixture() {
  const reads: string[] = [];
  const market: TradingReferenceData = { snapshot: async () => { reads.push('snapshot'); return structuredClone(snapshot); }, getSymbolRules: async () => { reads.push('rules'); return structuredClone(rules); }, referencePrice: async () => '100', weightedAverage: async () => ({ price: '100', mins: 0 }) };
  const descriptor: TradingVenueDescriptor = { ...tradingVenueDescriptor('binance')!, id: 'offline-reference', name: 'Offline reference fixture', environments: ['PUBLIC'], auth: 'none', capabilities: { ...tradingVenueDescriptor('binance')!.capabilities, testnet: false, privateAccountRead: false } };
  let orderCalls = 0;
  const venue: TradingVenueAdapter = { descriptor, marketData: env => { assert.equal(env, 'PUBLIC'); return market; }, execution: () => { orderCalls++; throw Error('ORDER_TRIPWIRE'); }, isOrderAbsence: () => false };
  const registry = new TradingVenueRegistry([venue]);
  let disk: TradingData = structuredClone(TRADING_BLANK), starts = 0;
  const projectDetail = async () => ({ project: { templateId: 'trading', workspaceRef: 'workspace' }, jobs: [] });
  const service = new TradingService({ venues: registry, persistence: { load: async () => ({ data: structuredClone(disk), recovered: false }), save: async d => { disk = structuredClone(d); } }, store: { projectDetail, prepareTradingProjectForRun: projectDetail, artifactPut: async () => ({ id: 'packet' }), emitActivity: async () => {}, getJob: async () => ({ job: { route: [] }, invocations: [] }) } as never, runner: { start: async () => { starts++; return { id: 'job' }; } } as never, now: () => now });
  return { service, registry, market, reads, disk: () => disk, seed: (data: TradingData) => { disk = structuredClone(data); }, starts: () => starts, orderCalls: () => orderCalls };
}
const launch = { projectId: 'p', symbol: 'BTCUSDT', environment: 'PAPER' as const, objective: 'Offline reference qualification', venueId: 'offline-reference' };
const evidenceRoot = process.env.MUXCODE_REMEDIATION_8_EVIDENCE;
function evidence(name: string, data: unknown) { if (evidenceRoot) { mkdirSync(evidenceRoot, { recursive: true }); writeFileSync(join(evidenceRoot, name), JSON.stringify(data, null, 2)); } }

test('venue catalog claims Binance plus public-data-only exchanges; Forex remains an asset class', () => {
  assert.equal(TRADING_VENUES.length, 5);
  assert.deepEqual(TRADING_VENUES.filter(v => v.status === 'qualified').map(v => v.id), ['binance', 'kraken', 'coinbase']);
  // Binance remains the only venue with an account/auth surface; the new
  // public-data venues expose no testnet, private read or order routing.
  for (const v of TRADING_VENUES.filter(v => v.id !== 'binance' && v.status === 'qualified')) {
    assert.deepEqual(v.environments, ['PUBLIC']); assert.equal(v.auth, 'none');
    assert.equal(v.capabilities.marketData, true); assert.equal(v.capabilities.paperReferenceData, true);
    assert.equal(v.capabilities.testnet, false); assert.equal(v.capabilities.privateAccountRead, false);
    assert.equal(v.capabilities.spotTrading, false); assert.equal(v.capabilities.orderReconciliation, false);
  }
  for (const v of TRADING_VENUES.filter(v => v.status === 'not-integrated')) {
    assert.ok(Object.values(v.capabilities).every(x => x === false)); assert.deepEqual(v.environments, []); assert.equal(v.auth, 'none'); assert.deepEqual(v.symbols, []);
  }
  assert.equal(TRADING_VENUES.some(v => /forex/i.test(v.id)), false);
  assert.ok(TRADING_VENUES.some(v => v.markets.includes('Forex')));
  assert.equal(tradingVenueDescriptor('binance')!.capabilities.marketOrders, false);
  assert.equal(tradingVenueDescriptor('binance')!.capabilities.websocketStreams, false);
  evidence('VENUE_CATALOG_RESULTS.json', { passed: true, implemented: ['binance', 'kraken', 'coinbase'], catalog: TRADING_VENUES, providerTurns: 0, orders: 0 });
});

test('TradingService uses selected adapter reference data and persists Mux Paper selection without order authority', async () => {
  const f = referenceFixture();
  assert.deepEqual(await f.service.start(launch), { jobId: 'job' });
  assert.deepEqual(f.reads, ['snapshot', 'rules']); assert.equal(f.starts(), 1); assert.equal(f.orderCalls(), 0);
  const state = await f.service.state('p');
  assert.equal(state.venueId, 'offline-reference'); assert.equal(state.sessions[0].venueId, 'offline-reference');
  assert.equal(state.sessions[0].environment, 'PAPER'); assert.equal(state.sessions[0].snapshot.venue, 'OFFLINE_REFERENCE');
  assert.deepEqual(f.disk().paper, TRADING_BLANK.paper); assert.deepEqual(f.disk().attempts, []);
  // Paper accepts only the minimal generic public-data port.
  const paper = new PaperTradingAdapter(structuredClone(TRADING_BLANK.paper), f.market, async () => structuredClone(snapshot));
  assert.deepEqual(await paper.getSymbolRules('BTCUSDT'), rules); assert.equal(paper.environment, 'PAPER');
  evidence('VENUE_ARCHITECTURE_RESULTS.json', { passed: true, selectedAdapter: state.venueId, productionServiceUsed: true, referenceReads: f.reads, execution: 'PAPER', providerTurns: 0, orders: f.orderCalls(), venueExecutionCalled: false });
});

test('unsupported venues, symbols and execution capabilities fail before market reads or runner dispatch', async () => {
  for (const input of [{ ...launch, venueId: 'kraken' }, { ...launch, venueId: 'unknown' }, { ...launch, environment: 'SPOT_TESTNET' as const }, { ...launch, symbol: 'UNSUPPORTED' }]) {
    const f = referenceFixture(); await assert.rejects(f.service.start(input), /TRADING_(VENUE_NOT_INTEGRATED|EXECUTION_MODE_UNSUPPORTED|MARKET_NOT_SUPPORTED)/);
    assert.deepEqual(f.reads, []); assert.equal(f.starts(), 0); assert.equal(f.orderCalls(), 0);
  }
});

test('public evidence risk checks bind to the selected venue rather than a hard-coded exchange', () => {
  const packet: EvidencePacket = { generatedAt: now, symbol: snapshot.symbol, snapshotId: snapshot.id, horizon: 'One day', sources: [
    { url: 'https://primary.example/news', title: 'Primary fixture', publishedAt: now, retrievedAt: now, kind: 'recent', primary: true, claim: 'Offline source' },
    { url: 'https://independent.example.org/news', title: 'Independent fixture', publishedAt: now, retrievedAt: now, kind: 'recent', primary: false, claim: 'Offline source' },
  ], catalysts: [], contradictoryEvidence: [], uncertainty: ['Uncertain'], thesis: 'Fixture thesis', invalidation: 'Fixture invalidation', entryLogic: 'No order', exitLogic: 'No order', riskNotes: ['Fixture'] };
  assert.deepEqual(researchGate(packet, snapshot, quant(snapshot), DEFAULT_RISK_POLICY, now, 'offline-reference'), []);
  assert.ok(researchGate(packet, snapshot, quant(snapshot), DEFAULT_RISK_POLICY, now, 'binance').includes('PACKET_BINDING_MISMATCH'));
});

test('registry binds old and new approvals to venue and connection and rejects invalid runtime modes and types', () => {
  const f = referenceFixture();
  const p = { venue: 'OFFLINE_REFERENCE', venueId: 'offline-reference', venueConnectionId: 'approved-connection', environment: 'PAPER', intent: { symbol: 'BTCUSDT', type: 'LIMIT' }, rules } as OrderPreview;
  const request = { preview: p, clientOrderId: 'never-submitted' };
  assert.doesNotThrow(() => f.registry.assertOrder('offline-reference', request, 'approved-connection'));
  assert.throws(() => f.registry.assertOrder('offline-reference', request, 'other-connection'), /TRADING_CONNECTION_MISMATCH/);
  assert.throws(() => f.registry.assertBinding('offline-reference', { ...p, venue: 'BINANCE_SPOT', venueId: undefined }), /TRADING_VENUE_MISMATCH/);
  assert.throws(() => f.registry.assertBinding('offline-reference', { ...p, rules: { ...rules, venueId: 'binance' } }), /TRADING_VENUE_MISMATCH/);
  assert.throws(() => f.registry.requireMode('offline-reference', 'LIVE' as never), /TRADING_EXECUTION_MODE_UNSUPPORTED/);
  assert.throws(() => f.registry.assertOrder('offline-reference', { ...request, preview: { ...p, intent: { ...p.intent, type: 'STOP' as never } } }, 'approved-connection'), /TRADING_ORDER_TYPE_UNSUPPORTED/);
  assert.equal(f.orderCalls(), 0); assert.deepEqual(f.reads, []);
});

test('real service rejects changed venue, connection or environment before approval reads and order authority', async () => {
  for (const change of ['venue', 'connection', 'environment'] as const) {
    const f = referenceFixture(), data = structuredClone(TRADING_BLANK);
    const p = { proposalId: 'proposal', jobId: 'job', venue: 'OFFLINE_REFERENCE', venueId: 'offline-reference', venueConnectionId: 'approved-connection', environment: 'PAPER', intent: { symbol: 'BTCUSDT', type: 'LIMIT' }, rules, expiresAt: now + 60_000 } as OrderPreview;
    if (change === 'venue') { p.venue = 'BINANCE_SPOT'; delete p.venueId; }
    if (change === 'environment') p.environment = 'SPOT_TESTNET';
    p.hash = previewHash(p);
    data.sessions.push({ projectId: 'p', jobId: 'job', venueId: 'offline-reference', venueConnectionId: change === 'connection' ? 'changed-connection' : 'approved-connection', environment: 'PAPER', snapshot, quant: quant(snapshot), evidence: null, verdict: 'PAPER_TRADE_REQUEST', review: 'PASS', reason: 'Fixture only', proposalId: 'proposal' });
    data.attempts.push({ preview: p, approvalId: null, state: 'AWAITING_APPROVAL', clientOrderId: 'never-submitted', result: null, reason: null });
    f.seed(data);
    await assert.rejects(f.service.approve('p', 'proposal', p.hash, 'approve'), /TRADING_(VENUE_MISMATCH|CONNECTION_MISMATCH|EXECUTION_MODE_MISMATCH)/);
    assert.deepEqual(f.reads, []); assert.equal(f.orderCalls(), 0); assert.equal(f.disk().attempts[0].approvalId, null);
    assert.equal(f.disk().attempts[0].preview.hash, p.hash);
  }
});

test('reconciliation capability is enforced for venue execution while Mux Paper stays available', () => {
  const f = referenceFixture(), venue = f.registry.get('offline-reference');
  const registry = new TradingVenueRegistry([{ ...venue, descriptor: { ...venue.descriptor, environments: ['PUBLIC', 'TESTNET'], capabilities: { ...venue.descriptor.capabilities, testnet: true, orderReconciliation: false } } }]);
  assert.throws(() => registry.requireReconciliation('offline-reference', 'SPOT_TESTNET'), /TRADING_RECONCILIATION_UNSUPPORTED/);
  assert.doesNotThrow(() => registry.requireReconciliation('offline-reference', 'PAPER'));
  assert.equal(f.orderCalls(), 0); assert.deepEqual(f.reads, []);
});

test('venue migration is additive, idempotent and preserves hashes, ledgers, history and explicit new identities', () => {
  const data = structuredClone(TRADING_BLANK);
  const legacyPreview = { venue: 'BINANCE_SPOT', environment: 'PAPER', proposalId: 'approved-before-migration', jobId: 'historical' } as OrderPreview;
  legacyPreview.hash = previewHash(legacyPreview);
  data.attempts.push({ preview: legacyPreview, state: 'SETTLED', approvalId: 'approval', clientOrderId: 'client', result: null, reason: null });
  data.sessions.push({ jobId: 'historical', projectId: 'p', binanceConnectionId: 'existing-binance-id', environment: 'PAPER', snapshot, quant: {} as never, evidence: null, verdict: 'NO_TRADE', review: 'PENDING', reason: 'preserved', proposalId: null });
  data.projectVenues = { newer: { venueId: 'offline-reference', venueConnectionId: 'new-connection', binanceConnectionId: 'legacy-alias-preserved' } };
  const original = structuredClone(data);
  migrateTradingVenues(data); const once = structuredClone(data); migrateTradingVenues(data);
  assert.deepEqual(data, once); assert.deepEqual(data.attempts, original.attempts); assert.deepEqual(data.paper, original.paper); assert.deepEqual(data.policies, original.policies);
  assert.equal(previewHash(data.attempts[0].preview), original.attempts[0].preview.hash);
  assert.equal(data.sessions[0].venueId, 'binance'); assert.equal(data.sessions[0].venueConnectionId, 'existing-binance-id'); assert.equal(data.sessions[0].binanceConnectionId, 'existing-binance-id');
  assert.deepEqual(data.projectVenues?.newer, original.projectVenues?.newer);
  assert.equal(backfillTradingVenue({ venueId: 'offline-reference', venueConnectionId: null }).venueConnectionId, null);
  evidence('MIGRATION_RESULTS.json', { passed: true, idempotent: true, previewHashUnchanged: true, attemptsUnchanged: true, paperUnchanged: true, policiesUnchanged: true, legacyAliasPreserved: true, explicitNewIdentityPreserved: true, productionProfileTouched: false });
});

test('Binance adapter preserves vault key and legacy options with zero transport or order calls', async () => {
  const vault = createMemoryVault(); const stored = JSON.stringify({ apiKey: 'offline-fixture-key', secret: 'offline-fixture-secret' });
  await vault.store('binancespottestnet', stored);
  let httpCalls = 0;
  const transport = new BinanceTransport(() => vault, (async () => { httpCalls++; throw Error('NETWORK_TRIPWIRE'); }) as typeof fetch);
  const market = new BinanceSpotMarketDataAdapter(transport), testnet = new BinanceSpotTestnetAdapter(transport), connection = new BinanceConnection(() => vault, testnet, () => true);
  const adapter = new BinanceVenueAdapter(market, testnet, connection), registry = new TradingVenueRegistry([adapter]);
  assert.equal(registry.get('binance').marketData('PUBLIC'), market); assert.equal(registry.get('binance').execution('SPOT_TESTNET'), testnet);
  assert.throws(() => adapter.execution('SPOT_TESTNET', 'different-connection'), /TRADING_CONNECTION_NOT_FOUND/);
  const legacyPreview = { venue: 'BINANCE_SPOT', environment: 'SPOT_TESTNET', rules: { ...rules, venueId: undefined } } as OrderPreview;
  legacyPreview.hash = previewHash(legacyPreview);
  const originalHash = legacyPreview.hash;
  assert.doesNotThrow(() => registry.assertBinding('binance', legacyPreview, 'binancespottestnet'));
  assert.equal(previewHash(legacyPreview), originalHash);
  assert.equal(registry.connection('binance'), connection); assert.equal(connection.status().id, 'binancespottestnet'); assert.equal(connection.status().environment, 'SPOT_TESTNET');
  assert.equal(await vault.retrieve('binancespottestnet'), stored); assert.equal(httpCalls, 0);
  const handlers = new Map<string, (...args: unknown[]) => Promise<unknown>>();
  registerTrading({ handle: (name: string, handler: (...args: unknown[]) => Promise<unknown>) => handlers.set(name, handler) } as never, { connectionChange: async (f: () => Promise<unknown>) => f() } as never, registry);
  for (const name of ['connection', 'disconnect']) await assert.rejects(handlers.get(`trading:${name}`)!({}, { venueId: 'kraken' }), /TRADING_VENUE_NOT_INTEGRATED/);
  await assert.rejects(handlers.get('trading:connect')!({}, { venueId: 'coinbase', apiKey: 'unused', secret: 'unused' }), /TRADING_VENUE_NOT_INTEGRATED/);
  assert.equal(await vault.retrieve('binancespottestnet'), stored); assert.equal(httpCalls, 0);
  evidence('BINANCE_PRESERVATION_RESULTS.json', { passed: true, vaultKey: 'binancespottestnet', credentialsUnchanged: true, existingTransportPreserved: true, legacyEnvironment: 'SPOT_TESTNET', unsupportedConnectionRejected: true, httpCalls, providerTurns: 0, orders: 0 });
});
