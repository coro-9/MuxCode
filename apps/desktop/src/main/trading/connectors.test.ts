import { test } from 'node:test';
import assert from 'node:assert/strict';
import { KrakenFault, KrakenPublicMarketDataAdapter, KrakenPublicTransport, KrakenVenueAdapter, krakenAssetCode, KRAKEN_PAIR_MAP } from './kraken.js';
import { CoinbaseFault, CoinbasePublicMarketDataAdapter, CoinbasePublicTransport, CoinbaseVenueAdapter, COINBASE_PRODUCT_MAP } from './coinbase.js';
import { PaperTradingAdapter, type PaperLedger } from './paper.js';
import { TradingVenueRegistry } from './venue.js';
import { detectIbkrGateway, ibkrSyntheticStock, oandaEnvironmentStatus, oandaSyntheticEurUsd } from './brokers.js';
import { WalletSession, createMockWalletProvider, WALLET_CONNECTION_INFO, walletConnectionInfo } from './wallets.js';
import { registerTradingConnectors } from './connectors-ipc.js';
import { ibkrOfficialEnvironment, officialEnvironmentStatus, probeCoinbaseAdvancedTradeSandbox, probeCoinbaseExchangeSandbox, probeKrakenFuturesDemo, probeKrakenFuturesPublic, probeOandaPractice } from './sandboxes.js';
import { createEip6963Discovery } from '../../trading/connectors.js';
import { tradingVenueDescriptor } from '../../trading/venues.js';
import type { MarketSnapshot, OrderPreview, SymbolRules } from '../../trading/contracts.js';
import { DEFAULT_RISK_POLICY } from '../../trading/contracts.js';
import { mul } from './math.js';

// Deterministic fetch fixtures mirroring the official public response shapes
// captured live from api.kraken.com and api.exchange.coinbase.com on
// 2026-10-14. No test performs network I/O — transport fetch is always a stub.
const T = 1_800_000_000_000;
const wait0 = async () => {};
const okJson = (body: unknown, status = 200, headers: Record<string, string> = {}) =>
  new Response(JSON.stringify(body), { status, headers });

function stubFetch(routes: Record<string, (url: string) => Response | Promise<Response>>) {
  const calls: string[] = [];
  const fetchStub = (async (input: any) => {
    const url = String(input?.url ?? input);
    calls.push(url);
    for (const [marker, handler] of Object.entries(routes)) if (url.includes(marker)) return handler(url);
    throw Error(`UNSTUBBED_URL_${url}`);
  }) as typeof fetch;
  return { fetchStub, calls };
}

// ── Kraken ──────────────────────────────────────────────────────────────────
const krakenTicker = { result: { XBTUSDT: { a: ['83636.3', '1', '1.000'], b: ['83636.2', '1', '1.000'], c: ['83621.2', '0.00023939'], v: ['0.9', '105.0'], p: ['83434.4', '83298.3'], t: [85, 4832], l: ['83210.3', '81055.1'], h: ['83688.3', '84151.5'], o: '83210.3' } }, error: [] };
const krakenPairs = { result: { XBTUSDT: { altname: 'XBTUSDT', wsname: 'XBT/USDT', base: 'XXBT', quote: 'USDT', pair_decimals: 1, lot_decimals: 8, lot_multiplier: 1, ordermin: '0.00005', costmin: '0.5', status: 'online' } }, error: [] };
const krakenOhlc = { result: { XBTUSDT: Array.from({ length: 30 }, (_, i) => [Math.floor(T / 1000) - (30 - i) * 3600, '83500', '83600', '83400', '83550', '83520', '10.5', 120]), last: Math.floor(T / 1000) }, error: [] };
const krakenDepth = { result: { XBTUSDT: { bids: [['83636.2', '0.5', 1], ['83636.1', '0.4', 1]], asks: [['83636.3', '0.6', 1], ['83636.4', '0.7', 1]] } }, error: [] };
const krakenTime = { result: { unixtime: Math.floor(T / 1000), rfc1123: 'x' }, error: [] };

function krakenMarket(overrides: Record<string, (url: string) => Response | Promise<Response>> = {}) {
  const routes = {
    '/0/public/Time': () => okJson(krakenTime),
    '/0/public/AssetPairs': () => okJson(krakenPairs),
    '/0/public/Ticker': () => okJson(krakenTicker),
    '/0/public/OHLC': () => okJson(krakenOhlc),
    '/0/public/Depth': () => okJson(krakenDepth),
    ...overrides,
  };
  const { fetchStub, calls } = stubFetch(routes);
  const market = new KrakenPublicMarketDataAdapter(new KrakenPublicTransport({ fetch: fetchStub, wait: wait0 }));
  return { market, calls };
}

test('kraken transport is public-GET only and fails closed on private paths', async () => {
  const { market } = krakenMarket();
  await assert.rejects(market.transport.request('/0/private/Balance'), /ENDPOINT_FORBIDDEN/);
  await assert.rejects(market.transport.request('/0/public/AddOrder'), /ENDPOINT_FORBIDDEN/);
});

test('kraken symbol rules normalize into the canonical filter contract', async () => {
  const { market } = krakenMarket();
  const rules = await market.getSymbolRules('XBTUSDT');
  assert.equal(rules.symbol, 'XBTUSDT');
  assert.equal(rules.venueId, 'kraken');
  assert.equal(rules.baseAsset, 'XBT');
  assert.equal(rules.quoteAsset, 'USDT');
  assert.equal(rules.status, 'TRADING');
  assert.equal(rules.isSpotTradingAllowed, true);
  assert.equal(rules.environment, 'PAPER');
  assert.ok(rules.orderTypes.includes('LIMIT'));
  const priceFilter = rules.filters.find(f => f.filterType === 'PRICE_FILTER');
  const lot = rules.filters.find(f => f.filterType === 'LOT_SIZE');
  const minNotional = rules.filters.find(f => f.filterType === 'MIN_NOTIONAL');
  assert.equal(priceFilter?.tickSize, '0.1');
  assert.equal(lot?.stepSize, '0.00000001');
  assert.equal(lot?.minQty, '0.00005');
  assert.equal(minNotional?.minNotional, '0.5');
});

test('kraken snapshot binds public quote, candles and depth with honest provenance', async () => {
  const { market, calls } = krakenMarket();
  const snapshot = await market.snapshot('XBTUSDT');
  assert.equal(snapshot.venue, 'KRAKEN_SPOT');
  assert.equal(snapshot.venueId, 'kraken');
  assert.equal(snapshot.researchMarket, 'LIVE_PUBLIC');
  assert.equal(snapshot.symbol, 'XBTUSDT');
  assert.equal(snapshot.price, '83621.2');
  assert.equal(snapshot.bid, '83636.2');
  assert.equal(snapshot.ask, '83636.3');
  assert.equal(snapshot.serverTime, Math.floor(T / 1000) * 1000);
  assert.equal(snapshot.candles.length, 30);
  assert.ok(snapshot.candles.every(c => c.open > 0 && c.closeTime > c.openTime));
  assert.deepEqual(snapshot.bids[0], ['83636.2', '0.5']);
  assert.equal(snapshot.quoteVolume, mul('105.0', '83298.3'));
  assert.ok(calls.some(u => u.includes('/0/public/Ticker')) && calls.some(u => u.includes('/0/public/OHLC')) && calls.some(u => u.includes('/0/public/Depth')));
  // Second read is served from the bounded cache — no extra network traffic.
  const again = await market.snapshot('XBTUSDT');
  assert.equal(again.id, snapshot.id);
  const before = calls.length;
  await market.snapshot('XBTUSDT');
  assert.equal(calls.length, before);
});

test('kraken quote() is a single bounded ticker read with real fields', async () => {
  const { market, calls } = krakenMarket();
  const q = await market.quote('XBTUSDT');
  assert.equal(q.venueId, 'kraken');
  assert.equal(q.price, '83621.2');
  assert.equal(q.source, 'kraken-public-rest');
  assert.equal(calls.length, 1);
  assert.ok(calls[0].includes('/0/public/Ticker'));
});

test('kraken 429 triggers bounded backoff and blocked window', async () => {
  let hits = 0;
  const { market } = krakenMarket({ '/0/public/Ticker': () => { hits++; return okJson({ error: [] }, 429, { 'Retry-After': '2' }); } });
  await assert.rejects(market.referencePrice('XBTUSDT'), /KRAKEN_RATE_BACKOFF/);
  const again = market.referencePrice('XBTUSDT');
  await assert.rejects(again, /KRAKEN_RATE_BACKOFF/);
  assert.equal(hits, 1, 'second request is refused locally during backoff');
});

test('kraken rejects malformed payloads and unknown symbols without state', async () => {
  const badCandle = krakenMarket({ '/0/public/OHLC': () => okJson({ result: { XBTUSDT: [['bad'], ['bad']], last: 1 }, error: [] }) });
  await assert.rejects(badCandle.market.snapshot('XBTUSDT'), /KLINE_ROW/);
  const { market } = krakenMarket();
  await assert.rejects(market.snapshot('UNSUPPORTED'), /SYMBOL_UNSUPPORTED/);
  const errorResult = krakenMarket({ '/0/public/Ticker': () => okJson({ error: ['EQuery:Unknown asset pair'], result: {} }) });
  await assert.rejects(errorResult.market.referencePrice('XBTUSDT'), /KRAKEN_EQUERY/);
});

test('kraken asset code normalization stays conservative', () => {
  assert.equal(krakenAssetCode('XXBT'), 'XBT');
  assert.equal(krakenAssetCode('XETH'), 'ETH');
  assert.equal(krakenAssetCode('ZUSD'), 'USD');
  assert.equal(krakenAssetCode('USDT'), 'USDT');
  assert.equal(krakenAssetCode('SOL'), 'SOL');
});

// ── Coinbase ────────────────────────────────────────────────────────────────
const cbTicker = { trade_id: 37016758, price: '83682.32', size: '0.00653815', bid: '83617.77', ask: '83636.71', volume: '42.97839109', time: '2026-10-14T00:40:08.986Z', rfq_volume: '0' };
const cbProduct = { id: 'BTC-USDT', base_currency: 'BTC', quote_currency: 'USDT', quote_increment: '0.01', base_increment: '0.00000001', display_name: 'BTC/USDT', min_market_funds: '1', margin_enabled: false, post_only: false, limit_only: false, cancel_only: false, status: 'online', status_message: '', trading_disabled: false, fx_stablecoin: false };
const cbCandles = Array.from({ length: 30 }, (_, i) => [Math.floor(T / 1000) - i * 3600, 83400, 83600, 83500, 83550, 10.5]); // newest first
const cbBook = { bids: [['83617.77', '0.5', 2], ['83617.76', '0.4', 1]], asks: [['83636.71', '0.6', 1], ['83636.72', '0.7', 2]], sequence: 1 };
const cbStats = { open: '83210.3', high: '84151.5', low: '81055.1', volume: '42.97839109', last: '83682.32', volume_30day: '1000' };
const cbTime = { iso: '2026-10-14T00:40:08.986Z', epoch: T / 1000 };

function coinbaseMarket(overrides: Record<string, (url: string) => Response | Promise<Response>> = {}) {
  const routes = {
    '/time': () => okJson(cbTime),
    '/products/BTC-USDT/ticker': () => okJson(cbTicker),
    '/products/BTC-USDT/book': () => okJson(cbBook),
    '/products/BTC-USDT/stats': () => okJson(cbStats),
    '/products/BTC-USDT/candles': () => okJson(cbCandles),
    '/products/BTC-USDT': () => okJson(cbProduct),
    ...overrides,
  };
  const { fetchStub, calls } = stubFetch(routes);
  const market = new CoinbasePublicMarketDataAdapter(new CoinbasePublicTransport({ fetch: fetchStub, wait: wait0 }));
  return { market, calls };
}

test('coinbase transport is public-GET only and fails closed on private paths', async () => {
  const { market } = coinbaseMarket();
  await assert.rejects(market.transport.request('/accounts'), /ENDPOINT_FORBIDDEN/);
  await assert.rejects(market.transport.request('/orders'), /ENDPOINT_FORBIDDEN/);
  await assert.rejects(market.transport.request('/products/BTC-USDT/../../accounts'), /ENDPOINT_FORBIDDEN/);
});

test('coinbase symbol rules map product increments to canonical filters', async () => {
  const { market } = coinbaseMarket();
  const rules = await market.getSymbolRules('BTCUSDT');
  assert.equal(rules.symbol, 'BTCUSDT');
  assert.equal(rules.venueId, 'coinbase');
  assert.equal(rules.baseAsset, 'BTC');
  assert.equal(rules.quoteAsset, 'USDT');
  assert.equal(rules.status, 'TRADING');
  assert.equal(rules.isSpotTradingAllowed, true);
  assert.equal(rules.environment, 'PAPER');
  const priceFilter = rules.filters.find(f => f.filterType === 'PRICE_FILTER');
  const lot = rules.filters.find(f => f.filterType === 'LOT_SIZE');
  const notional = rules.filters.find(f => f.filterType === 'NOTIONAL');
  assert.equal(priceFilter?.tickSize, '0.01');
  assert.equal(lot?.stepSize, '0.00000001');
  assert.equal(notional?.minNotional, '1');
});

test('coinbase snapshot carries public quote, ascending candles and book depth', async () => {
  const { market, calls } = coinbaseMarket();
  const snapshot = await market.snapshot('BTCUSDT');
  assert.equal(snapshot.venue, 'COINBASE_EXCHANGE');
  assert.equal(snapshot.venueId, 'coinbase');
  assert.equal(snapshot.researchMarket, 'LIVE_PUBLIC');
  assert.equal(snapshot.price, '83682.32');
  assert.equal(snapshot.bid, '83617.77');
  assert.equal(snapshot.ask, '83636.71');
  assert.equal(snapshot.candles.length, 30);
  for (let i = 1; i < snapshot.candles.length; i++) assert.ok(snapshot.candles[i].openTime > snapshot.candles[i - 1].openTime, 'candles sorted ascending');
  assert.deepEqual(snapshot.bids[0], ['83617.77', '0.5']);
  assert.equal(snapshot.quoteVolume, mul('42.97839109', '83682.32'));
  assert.ok(calls.some(u => u.includes('/products/BTC-USDT/ticker')) && calls.some(u => u.includes('/products/BTC-USDT/book')));
});

test('coinbase 429 backs off and unknown products fail closed', async () => {
  const { market } = coinbaseMarket({ '/products/BTC-USDT/ticker': () => okJson({ message: 'rate limited' }, 429, { 'Retry-After': '2' }) });
  await assert.rejects(market.referencePrice('BTCUSDT'), /COINBASE_RATE_BACKOFF/);
  const ok = coinbaseMarket();
  await assert.rejects(ok.market.snapshot('XYZABC'), /SYMBOL_UNSUPPORTED/);
  const badBook = coinbaseMarket({ '/products/BTC-USDT/book': () => okJson({ bids: [['x']], asks: [] }) });
  await assert.rejects(badBook.market.snapshot('BTCUSDT'), /DEPTH_ROW/);
});

// ── Venue registration + paper lifecycle through the shared engine ──────────
function paperFixture(symbol: string, rules: SymbolRules, balances: Record<string, string>, maxOrderNotional = '100') {
  const now = Date.now();
  const snapshot: MarketSnapshot = { id: `s-${symbol}`, symbol, venue: 'TEST', venueId: rules.venueId, researchMarket: 'LIVE_PUBLIC' as const, capturedAt: now, serverTime: now, price: '100', bid: '99.9', ask: '100.1', volume: '10', quoteVolume: '1000', spreadBps: 2, candles: [], bids: [['99.9', '10']], asks: [['100.1', '10']] };
  const ledger: PaperLedger = { balances, orders: [], feeBps: 10 };
  const adapter = new PaperTradingAdapter(ledger, { getSymbolRules: async () => rules, snapshot: async () => ({ ...snapshot, capturedAt: Date.now(), serverTime: Date.now() }) }, async () => ({ ...snapshot, capturedAt: Date.now(), serverTime: Date.now() }));
  const preview = (side: 'BUY' | 'SELL', price = '100.1', quantity = '0.1'): OrderPreview => ({
    proposalId: `p-${side}`, jobId: 'j', venue: 'TEST', venueId: rules.venueId, environment: 'PAPER',
    intent: { symbol, side, type: 'LIMIT', quantity, price },
    notional: mul(quantity, price), referencePrice: price, rules,
    evidence: {} as never, quant: {} as never, managerRef: 'm', riskRef: 'r', executionRef: 'e',
    policy: { ...DEFAULT_RISK_POLICY, allowedSymbols: [symbol], allowedQuoteAssets: [rules.quoteAsset], maxOrderNotional, maxDailyExecutedNotional: '5000' },
    estimatedFees: null, createdAt: now, expiresAt: now + 60_000, riskResult: 'PASS', hash: 'h',
  });
  return { adapter, ledger, preview };
}

test('kraken-shaped paper order lifecycle: reserve, fill, sell, ledger consistent', async () => {
  const rules = await krakenMarket().market.getSymbolRules('XBTUSDT');
  const f = paperFixture('XBTUSDT', rules, { USDT: '1000' });
  const buy = await f.adapter.placeOrder(f.preview('BUY'), 'kxbt-buy-1');
  assert.equal(buy.status, 'FILLED');
  assert.equal(buy.executedQty, '0.1');
  assert.equal(f.ledger.balances.XBT, '0.1');
  // Idempotent client order id: resubmission returns the same fill, never double-charges.
  const replay = await f.adapter.placeOrder(f.preview('BUY'), 'kxbt-buy-1');
  assert.equal(replay.orderId, buy.orderId);
  assert.equal(f.ledger.balances.XBT, '0.1');
  const sell = await f.adapter.placeOrder(f.preview('SELL', '99.9'), 'kxbt-sell-1');
  assert.equal(sell.status, 'FILLED');
  assert.equal(f.ledger.balances.XBT, '0');
  assert.ok(Number(f.ledger.balances.USDT) > 0);
});

test('coinbase-shaped paper order lifecycle incl. non-crossing cancel', async () => {
  const rules = await coinbaseMarket().market.getSymbolRules('BTCUSDT');
  const f = paperFixture('BTCUSDT', rules, { USDT: '1000' });
  const buy = await f.adapter.placeOrder(f.preview('BUY'), 'cb-buy-1');
  assert.equal(buy.status, 'FILLED');
  assert.equal(f.ledger.balances.BTC, '0.1');
  // Non-crossing limit: reserves the base, stays NEW, cancel releases exactly.
  const resting = await f.adapter.placeOrder(f.preview('SELL', '200'), 'cb-sell-resting');
  assert.equal(resting.status, 'NEW');
  assert.equal(f.ledger.balances.BTC, '0');
  const cancelled = await f.adapter.cancelOrder('BTCUSDT', 'cb-sell-resting');
  assert.equal(cancelled.status, 'CANCELED');
  assert.equal(f.ledger.balances.BTC, '0.1');
});

test('kraken and coinbase venue adapters register public-data-only in the shared registry', () => {
  const registry = new TradingVenueRegistry([
    new KrakenVenueAdapter(krakenMarket().market),
    new CoinbaseVenueAdapter(coinbaseMarket().market),
  ]);
  for (const id of ['kraken', 'coinbase']) {
    const adapter = registry.requireMode(id, 'PAPER');
    assert.equal(adapter.descriptor.status, 'qualified');
    assert.throws(() => registry.connection(id), /TRADING_CONNECTION_UNAVAILABLE/);
    assert.throws(() => registry.get(id).execution('SPOT_TESTNET'), /TRADING_EXECUTION_MODE_UNSUPPORTED/);
  }
  assert.throws(() => registry.get('interactive-brokers'), /TRADING_VENUE_NOT_INTEGRATED/);
  assert.throws(() => registry.get('oanda'), /TRADING_VENUE_NOT_INTEGRATED/);
  assert.throws(() => registry.requireMode('kraken', 'SPOT_TESTNET'), /TRADING_EXECUTION_MODE_UNSUPPORTED/);
});

// ── Brokers: honest boundary detection + labeled local simulation ───────────
test('ibkr gateway detection is presence-only and reports the exact prerequisite', async () => {
  const none = await detectIbkrGateway({ connect: async () => false });
  assert.equal(none.detected, false);
  assert.match(none.detail, /No local IB Gateway/);
  assert.match(none.detail, /never performs the login/);
  const found = await detectIbkrGateway({ connect: async port => port === 5000 });
  assert.equal(found.detected, true);
  assert.match(found.detail, /presence only/i);
  assert.match(found.detail, /5000/);
  assert.match(found.detail, /sign-in/i);
});

test('oanda status selects practice/live origins and keeps token as owner prerequisite', async () => {
  const practice = oandaEnvironmentStatus({ environment: 'practice', tokenConfigured: false });
  assert.equal(practice.detected, false);
  assert.match(practice.detail, /api-fxpractice\.oanda\.com/);
  assert.match(practice.detail, /access token/);
  const live = oandaEnvironmentStatus({ environment: 'live', tokenConfigured: true });
  assert.match(live.detail, /api-fxtrade\.oanda\.com/);
  assert.match(live.detail, /never reads or uses/);
});

test('labeled synthetic markets run a full local paper cycle for broker-shaped instruments', async () => {
  for (const [label, market, symbol, base, quote] of [
    ['IBKR local synthetic stock', ibkrSyntheticStock(), 'DEMOUSD', 'DEMO', 'USD'],
    ['OANDA local synthetic FX', oandaSyntheticEurUsd(), 'EURUSD', 'EUR', 'USD'],
  ] as const) {
    const rules = await market.getSymbolRules(symbol);
    const snap = await market.snapshot(symbol);
    assert.match(snap.venue, /LOCAL_SYNTHETIC/, `${label} keeps its synthetic label`);
    assert.equal(snap.venueId, rules.venueId);
    const f = paperFixture(symbol, rules, { [quote]: '1000' }, '1000');
    const ledger: PaperLedger = f.ledger;
    const paper = new PaperTradingAdapter(ledger, market, () => market.snapshot(symbol));
    const buy = await paper.placeOrder(f.preview('BUY', snap.ask, '1'), `${label}-buy`);
    assert.equal(buy.status, 'FILLED', `${label} buy fills against the synthetic ask`);
    assert.equal(ledger.balances[base], '1');
    const sell = await paper.placeOrder(f.preview('SELL', snap.bid, '1'), `${label}-sell`);
    assert.equal(sell.status, 'FILLED');
    assert.equal(ledger.balances[base], '0');
  }
});

// ── Wallets: state machine over MOCK providers only ─────────────────────────
test('wallet session records approval, chain/account changes and disconnect', async () => {
  const provider = createMockWalletProvider({ accounts: ['0xABC'] });
  const session = new WalletSession('metamask', provider, 'eip155');
  assert.equal(session.snapshot().state, 'disconnected');
  const connected = await session.connect();
  assert.equal(connected.state, 'connected');
  assert.equal(connected.account?.address, '0xABC');
  assert.equal(connected.account?.chainId, '0x1');
  provider.emitter.emit('chainChanged', '0x89');
  assert.equal(session.snapshot().account?.chainId, '0x89');
  provider.emitter.emit('accountsChanged', ['0xDEF']);
  assert.equal(session.snapshot().account?.address, '0xDEF');
  provider.emitter.emit('accountsChanged', []);
  assert.equal(session.snapshot().state, 'disconnected');
});

test('wallet denial and disconnect stay honest — never resurrect authority', async () => {
  const denied = new WalletSession('metamask', createMockWalletProvider({ rejectCode: 4001 }), 'eip155');
  const s = await denied.connect();
  assert.equal(s.state, 'disconnected');
  assert.equal(s.rejected, true);
  const phantom = new WalletSession('phantom', createMockWalletProvider({ accounts: ['phantom-key'], solanaObject: true }), 'solana');
  assert.equal((await phantom.connect()).state, 'connected');
  const off = await phantom.disconnect();
  assert.equal(off.state, 'disconnected');
  assert.equal(off.account, null);
  // A later connect still requires a fresh approval — state cannot resurrect.
  assert.equal(phantom.snapshot().state, 'disconnected');
});

test('wallet catalog is integration-ready for all three vendors', () => {
  assert.equal(WALLET_CONNECTION_INFO.length, 3);
  for (const w of WALLET_CONNECTION_INFO) {
    assert.equal(w.state, 'integration-ready');
    assert.match(w.prerequisite, /owner|approve/i);
    assert.match(w.scope, /read-only/i);
  }
  assert.equal(walletConnectionInfo('metamask').id, 'metamask');
});

// ── Connector IPC surface ───────────────────────────────────────────────────
function fakeIpc() {
  const handlers = new Map<string, (event: unknown, input: unknown) => Promise<unknown>>();
  return { handlers, ipc: { handle: (name: string, fn: (event: unknown, input: unknown) => Promise<unknown>) => { handlers.set(name, fn); } } };
}

test('connector quote channel serves implemented venues and refuses the rest', async () => {
  const { ipc, handlers } = fakeIpc();
  const registry = new TradingVenueRegistry([
    new KrakenVenueAdapter(krakenMarket().market),
    new CoinbaseVenueAdapter(coinbaseMarket().market),
  ]);
  registerTradingConnectors(ipc as never, registry, { ibkrProbe: { connect: async () => false }, oanda: () => ({ environment: 'practice', tokenConfigured: false }) });
  const quote = handlers.get('tradingConnectors:quote')!;
  const kraken = await quote({}, { venueId: 'kraken', symbol: 'XBTUSDT' }) as any;
  assert.equal(kraken.ok, true);
  assert.equal(kraken.quote.venueId, 'kraken');
  assert.equal(kraken.quote.source, 'kraken-public-rest');
  const coinbase = await quote({}, { venueId: 'coinbase', symbol: 'BTCUSDT' }) as any;
  assert.equal(coinbase.ok, true);
  assert.equal(coinbase.quote.source, 'coinbase-exchange-public-rest');
  // Binance is not registered in this fixture registry — only new venues exist.
  const broker = await quote({}, { venueId: 'interactive-brokers', symbol: 'DEMOUSD' }) as any;
  assert.equal(broker.ok, false);
  assert.equal(broker.code, 'TRADING_MARKET_NOT_SUPPORTED');
  const unknown = await quote({}, { venueId: 'nope', symbol: 'X' }) as any;
  assert.equal(unknown.ok, false);
  const badSymbol = await quote({}, { venueId: 'kraken', symbol: 'NOPE' }) as any;
  assert.equal(badSymbol.ok, false);
});

test('connector brokerGateway and wallets channels report honest readiness', async () => {
  const { ipc, handlers } = fakeIpc();
  const registry = new TradingVenueRegistry([]);
  registerTradingConnectors(ipc as never, registry, { ibkrProbe: { connect: async port => port === 7497 } });
  const gw = await handlers.get('tradingConnectors:brokerGateway')!({}, { venueId: 'interactive-brokers' }) as any;
  assert.equal(gw.detected, true);
  assert.match(gw.detail, /7497/);
  const oanda = await handlers.get('tradingConnectors:brokerGateway')!({}, { venueId: 'oanda' }) as any;
  assert.equal(oanda.detected, false);
  assert.match(oanda.detail, /api-fxpractice/);
  const wallets = await handlers.get('tradingConnectors:wallets')!({}, undefined) as any[];
  assert.equal(wallets.length, 3);
  assert.ok(wallets.every(w => w.state === 'integration-ready'));
});

test('kraken/coinbase venue descriptors stay public-data-only in the catalog', () => {
  const kraken = tradingVenueDescriptor('kraken')!;
  const coinbase = tradingVenueDescriptor('coinbase')!;
  for (const v of [kraken, coinbase]) {
    assert.equal(v.status, 'qualified');
    assert.equal(v.auth, 'none');
    assert.deepEqual(v.environments, ['PUBLIC']);
    assert.equal(v.capabilities.marketData, true);
    assert.equal(v.capabilities.paperReferenceData, true);
    assert.equal(v.capabilities.privateAccountRead, false);
    assert.equal(v.capabilities.spotTrading, false);
    assert.equal(v.capabilities.testnet, false);
  }
  assert.ok(KRAKEN_PAIR_MAP.XBTUSDT && COINBASE_PRODUCT_MAP.BTCUSDT === 'BTC-USDT');
});

// ── Official sandbox/environment probes — all fixture transports ────────────
const fakeRes = (status: number, body: unknown = '', headers: Record<string, string> = {}) =>
  ({ status, headers: new Headers(headers), text: async () => typeof body === 'string' ? body : JSON.stringify(body) }) as unknown as Response;
const probeFetch = (table: Record<string, () => Response>) => {
  const calls: string[] = [];
  const fn = (async (input: any) => {
    const url = String(input?.url ?? input);
    calls.push(url);
    for (const [m, f] of Object.entries(table)) if (url.includes(m)) return f();
    throw Error(`UNSTUBBED_${url}`);
  }) as typeof fetch;
  return { fn, calls };
};

test('kraken futures demo is honestly decommissioned on redirect, verified on real JSON', async () => {
  const dead = probeFetch({ 'demo-futures.kraken.com': () => fakeRes(301, '', { location: 'https://www.kraken.com/gb/features/futures' }) });
  const demo = await probeKrakenFuturesDemo({ fetch: dead.fn });
  assert.equal(demo.classification, 'DECOMMISSIONED');
  assert.equal(demo.reachable, false);
  assert.match(demo.detail, /301/);
  assert.match(demo.detail, /decommissioned/i);
  assert.equal((demo.observed as any).redirect, 'https://www.kraken.com/gb/features/futures');
  // If the vendor ever serves real JSON again the probe upgrades honestly.
  const alive = probeFetch({ 'demo-futures.kraken.com': () => fakeRes(200, { result: 'success', instruments: [{ symbol: 'PI_XBTUSD' }] }) });
  const restored = await probeKrakenFuturesDemo({ fetch: alive.fn });
  assert.equal(restored.classification, 'OFFICIAL_SANDBOX_VERIFIED');
  assert.equal((restored.observed as any).instrumentCount, 1);
  assert.match(restored.prerequisite ?? '', /sign-up/i);
});

test('kraken futures production public data verifies with real counts and a sample mark', async () => {
  const { fn } = probeFetch({
    'futures.kraken.com/derivatives/api/v3/instruments': () => fakeRes(200, { result: 'success', instruments: [{ symbol: 'PI_XBTUSD', tradeable: true }, { symbol: 'PF_ETHUSD', tradeable: true }] }),
    'futures.kraken.com/derivatives/api/v3/tickers': () => fakeRes(200, { result: 'success', tickers: [{ symbol: 'PI_XBTUSD', markPrice: 83250.5, bid: 1, ask: 2 }] }),
  });
  const row = await probeKrakenFuturesPublic({ fetch: fn });
  assert.equal(row.classification, 'OFFICIAL_NO_AUTH_VERIFIED');
  assert.equal((row.observed as any).instrumentCount, 2);
  assert.equal((row.observed as any).tickerCount, 1);
  assert.equal((row.observed as any).sampleSymbol, 'PI_XBTUSD');
  assert.match(row.detail, /reference data only|not supported/i);
  assert.match(row.prerequisite ?? '', /out of scope|no.*credential/i);
});

test('coinbase exchange sandbox verifies public data but keeps orders owner-gated', async () => {
  const { fn } = probeFetch({
    'api-public.sandbox.exchange.coinbase.com/products/BTC-USD/ticker': () => fakeRes(200, { price: '83584.52', bid: '83554.52', ask: '83584.52' }),
    'api-public.sandbox.exchange.coinbase.com/products': () => fakeRes(200, [{ id: 'BTC-USD', status: 'online' }, { id: 'USDT-USD', status: 'online' }]),
  });
  const row = await probeCoinbaseExchangeSandbox({ fetch: fn });
  assert.equal(row.classification, 'OFFICIAL_SANDBOX_VERIFIED');
  assert.equal((row.observed as any).productCount, 2);
  assert.equal((row.observed as any).samplePrice, '83584.52');
  assert.match(row.prerequisite ?? '', /sandbox web UI|sandbox API key/i);
});

test('advanced trade sandbox is labeled a vendor static mock, never a test-cycle', async () => {
  const { fn } = probeFetch({ 'api-sandbox.coinbase.com': () => fakeRes(200, { accounts: [{ currency: 'USDC', available_balance: { value: '100' } }, { currency: 'ETH', available_balance: { value: '1' } }] }) });
  const row = await probeCoinbaseAdvancedTradeSandbox({ fetch: fn });
  assert.equal(row.classification, 'VENDOR_STATIC_MOCK');
  assert.match(row.detail, /static|canned|mock/i);
  assert.match(row.detail, /not.*real|plumbing/i);
  assert.equal((row.observed as any).accountCount, 2);
});

test('oanda practice 401 proves the owner-token boundary; a bare 200 would not verify', async () => {
  const denied = probeFetch({ 'api-fxpractice.oanda.com': () => fakeRes(401, { errorMessage: 'Insufficient authorization to perform request.' }) });
  const row = await probeOandaPractice({ fetch: denied.fn });
  assert.equal(row.classification, 'REQUIRES_OWNER');
  assert.equal(row.reachable, true);
  assert.match(row.prerequisite ?? '', /personal access token/i);
  const weird = probeFetch({ 'api-fxpractice.oanda.com': () => fakeRes(200, { accounts: [] }) });
  assert.equal((await probeOandaPractice({ fetch: weird.fn })).classification, 'UNREACHABLE');
});

test('ibkr has no public sandbox — static owner-required boundary, and transport failures degrade honestly', async () => {
  const ibkr = ibkrOfficialEnvironment();
  assert.equal(ibkr.classification, 'REQUIRES_OWNER');
  assert.match(ibkr.detail, /no unauthenticated/i);
  assert.match(ibkr.prerequisite ?? '', /sign/i);
  const dead = probeFetch({});
  const rows = await officialEnvironmentStatus({ fetch: dead.fn });
  assert.equal(rows.length, 6);
  for (const row of rows) assert.ok(['OFFICIAL_NO_AUTH_VERIFIED', 'OFFICIAL_SANDBOX_VERIFIED', 'VENDOR_STATIC_MOCK', 'DECOMMISSIONED', 'REQUIRES_OWNER', 'UNREACHABLE'].includes(row.classification));
  assert.equal(rows.filter(r => r.classification === 'UNREACHABLE').length, 5);
  assert.equal(rows.find(r => r.venueId === 'interactive-brokers')?.classification, 'REQUIRES_OWNER');
});

test('sandboxStatus IPC channel returns the classified environment table', async () => {
  const { ipc, handlers } = fakeIpc();
  const registry = new TradingVenueRegistry([]);
  const { fn } = probeFetch({
    'demo-futures.kraken.com': () => fakeRes(301, '', { location: 'https://www.kraken.com/futures' }),
    'api-fxpractice.oanda.com': () => fakeRes(401, { errorMessage: 'Insufficient authorization' }),
  });
  registerTradingConnectors(ipc as never, registry, { sandboxes: { fetch: fn } });
  const rows = await handlers.get('tradingConnectors:sandboxStatus')!({}, undefined) as any[];
  assert.equal(rows.length, 6);
  assert.equal(rows.find(r => r.surface === 'kraken-futures-demo')?.classification, 'DECOMMISSIONED');
  assert.equal(rows.find(r => r.surface === 'oanda-practice')?.classification, 'REQUIRES_OWNER');
});

// ── EIP-6963 injected wallet discovery (synthetic announcers only) ──────────
function fakeEip6963Target() {
  const listeners = new Map<string, Set<(e: unknown) => void>>();
  const dispatched: string[] = [];
  return {
    dispatched,
    listenerCount: (type: string) => listeners.get(type)?.size ?? 0,
    addEventListener(t: string, l: (e: unknown) => void) { let s = listeners.get(t); if (!s) { s = new Set(); listeners.set(t, s); } s.add(l); },
    removeEventListener(t: string, l: (e: unknown) => void) { listeners.get(t)?.delete(l); },
    dispatchEvent(e: unknown) { const type = (e as { type?: string })?.type ?? ''; dispatched.push(type); for (const l of listeners.get(type) ?? []) l({ type }); return true; },
    emit(type: string, detail: unknown) { for (const l of listeners.get(type) ?? []) l({ type, detail }); },
  };
}

test('eip6963 discovery collects deduped provider announcements and stops cleanly', () => {
  const target = fakeEip6963Target();
  const discovery = createEip6963Discovery(target);
  discovery.announce();
  assert.deepEqual(target.dispatched, ['eip6963:requestProvider']);
  target.emit('eip6963:announceProvider', { info: { uuid: 'u1', name: 'MetaMask', rdns: 'io.metamask' }, provider: {} });
  target.emit('eip6963:announceProvider', { info: { uuid: 'u1', name: 'MetaMask dup' } });
  target.emit('eip6963:announceProvider', { info: { uuid: 'u2', name: 'Rabby', rdns: 'io.rabby' } });
  // Malformed announcements are ignored — never trusted blindly.
  target.emit('eip6963:announceProvider', { info: { name: 'NoUuid' } });
  target.emit('eip6963:announceProvider', { info: { uuid: 'u3', name: 'BadRdns', rdns: 'not a rdns!!' } });
  target.emit('eip6963:announceProvider', { detail: null });
  const providers = discovery.providers();
  assert.deepEqual(providers.map(p => p.uuid), ['u1', 'u2']);
  assert.equal(providers[0].name, 'MetaMask');
  assert.equal(providers[0].rdns, 'io.metamask');
  discovery.stop();
  assert.equal(target.listenerCount('eip6963:announceProvider'), 0);
  target.emit('eip6963:announceProvider', { info: { uuid: 'u4', name: 'Late' } });
  assert.equal(discovery.providers().length, 2, 'listener detached — late announces ignored');
});

test('injected-globals detection reports Phantom/Trust presence without assuming them', () => {
  const target = fakeEip6963Target();
  const none = createEip6963Discovery(target, {});
  assert.deepEqual(none.injectedGlobals(), []);
  const phantom = createEip6963Discovery(target, { phantom: { solana: { isPhantom: true } } });
  assert.deepEqual(phantom.injectedGlobals().map(r => r.id), ['phantom']);
  const trust = createEip6963Discovery(target, { trustwallet: {} });
  assert.deepEqual(trust.injectedGlobals().map(r => r.id), ['trust-wallet']);
  // A non-Phantom phantom object is not accepted.
  const fake = createEip6963Discovery(target, { phantom: { solana: { isPhantom: false } } });
  assert.deepEqual(fake.injectedGlobals(), []);
});
