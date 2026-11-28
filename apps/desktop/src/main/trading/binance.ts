import { createHmac, randomUUID } from 'node:crypto';
import type { PluginVault } from '../plugins/vault.js';
import type { MarketSnapshot, OrderPreview, OrderResult, SymbolRules, TradingConnection, TradingEnvironment } from '../../trading/contracts.js';
import { BINANCE_TESTNET_CONNECTION_ID, tradingVenueDescriptor } from '../../trading/venues.js';
import { TradingVenueRegistry, type TradingMarketData, type TradingReferenceData, type TradingExecutionAdapter, type TradingVenueAdapter as VenueAdapter, type TradingConnectionAdapter } from './venue.js';
// Backward-compatible type exports for existing adapter consumers.
export type { TradingMarketData, TradingExecutionAdapter, TradingExecutionAdapter as TradingVenueAdapter } from './venue.js';
import { cmp, decimal, div } from './math.js';

const PUBLIC_ORIGIN = 'https://data-api.binance.vision';
const TESTNET_ORIGIN = 'https://testnet.binance.vision';
const PUBLIC_PATHS = new Set(['/api/v3/time', '/api/v3/exchangeInfo', '/api/v3/ticker/price', '/api/v3/klines', '/api/v3/ticker/24hr', '/api/v3/ticker/bookTicker', '/api/v3/depth', '/api/v3/trades', '/api/v3/avgPrice']);
const SIGNED_PATHS = new Set(['GET /api/v3/account', 'GET /api/v3/openOrders', 'GET /api/v3/order', 'POST /api/v3/order/test', 'POST /api/v3/order', 'DELETE /api/v3/order']);
export class BinanceFault extends Error {
  constructor(readonly code: string, readonly uncertain = false) { super(code); }
}
export interface RateState { until: number; blocked: boolean }
export class BinanceTransport {
  private queue: Promise<unknown> = Promise.resolve();
  private rate: Record<string, RateState> = {};
  constructor(private readonly vault: () => PluginVault, private readonly http: typeof fetch = fetch,
    private readonly now = Date.now, private readonly persistRate: (rate: Record<string, RateState>) => Promise<void> = async () => {}) {}
  restoreRate(rate: Record<string, RateState>) { this.rate = structuredClone(rate); }
  rateState() { return structuredClone(this.rate); }
  request(environment: 'LIVE_PUBLIC' | 'SPOT_TESTNET', method: 'GET' | 'POST' | 'DELETE', path: string, params: Record<string, string> = {}, signed = false): Promise<any> {
    const run = this.queue.then(() => this.perform(environment, method, path, params, signed));
    this.queue = run.catch(() => undefined); return run;
  }
  private async perform(environment: 'LIVE_PUBLIC' | 'SPOT_TESTNET', method: 'GET' | 'POST' | 'DELETE', path: string, params: Record<string, string>, signed: boolean): Promise<any> {
    if (!['LIVE_PUBLIC', 'SPOT_TESTNET'].includes(environment)) throw new BinanceFault('ENVIRONMENT_FORBIDDEN');
    if (signed ? environment !== 'SPOT_TESTNET' || !SIGNED_PATHS.has(`${method} ${path}`) : method !== 'GET' || !PUBLIC_PATHS.has(path)) throw new BinanceFault('ENDPOINT_FORBIDDEN');
    const origin = environment === 'LIVE_PUBLIC' ? PUBLIC_ORIGIN : TESTNET_ORIGIN;
    const limit = this.rate[origin];
    if (limit?.blocked) throw new BinanceFault('BINANCE_IP_BLOCKED');
    if (limit && this.now() < limit.until) throw new BinanceFault('BINANCE_RATE_BACKOFF');
    const payload = new URLSearchParams(params);
    const headers: Record<string, string> = {};
    if (signed) {
      const raw = await this.vault().retrieve('binancespottestnet');
      if (!raw) throw new BinanceFault('TESTNET_CONNECTION_NOT_PROVIDED');
      let key: { apiKey: string; secret: string };
      try { key = JSON.parse(raw); } catch { throw new BinanceFault('TESTNET_CREDENTIAL_INVALID'); }
      // Fresh server time read outside request queue prevents recursive deadlock.
      const clock = await this.perform('SPOT_TESTNET', 'GET', '/api/v3/time', {}, false);
      if (!Number.isSafeInteger(clock.serverTime)) throw new BinanceFault('BINANCE_CLOCK_INVALID');
      payload.set('timestamp', String(clock.serverTime)); payload.set('recvWindow', '5000');
      headers['X-MBX-APIKEY'] = key.apiKey;
      payload.set('signature', createHmac('sha256', key.secret).update(payload.toString()).digest('hex'));
    }
    const mutatingOrder = signed && path === '/api/v3/order' && method !== 'GET';
    let response: Response;
    try {
      response = await this.http(`${origin}${path}${method === 'GET' ? `?${payload}` : ''}`, {
        method, headers: { ...headers, ...(method !== 'GET' ? { 'Content-Type': 'application/x-www-form-urlencoded' } : {}) },
        ...(method !== 'GET' ? { body: payload.toString() } : {}),
        redirect: 'error', credentials: 'omit', signal: AbortSignal.timeout(10_000),
      });
    } catch { throw new BinanceFault('BINANCE_TRANSPORT_UNKNOWN', mutatingOrder); }
    if (response.status === 429 || response.status === 418) {
      const delay = Number(response.headers.get('Retry-After'));
      this.rate[origin] = { until: this.now() + (Number.isFinite(delay) && delay > 0 ? delay * 1000 : 60_000), blocked: response.status === 418 };
      await this.persistRate(this.rateState());
      throw new BinanceFault(response.status === 418 ? 'BINANCE_IP_BLOCKED' : 'BINANCE_RATE_BACKOFF', mutatingOrder);
    }
    let result: any;
    try { result = await response.json(); } catch { throw new BinanceFault('BINANCE_RESPONSE_UNKNOWN', mutatingOrder); }
    if (!response.ok || typeof result?.code === 'number' && result.code < 0) {
      // Never use upstream msg/body/URL in errors: they can echo key material.
      const code = Number.isInteger(result?.code) ? result.code : response.status;
      throw new BinanceFault(`BINANCE_${code}`, mutatingOrder && (response.status >= 500 || [-1006, -1007].includes(code)));
    }
    return result;
  }
}

export class BinanceSpotMarketDataAdapter implements TradingReferenceData {
  constructor(readonly transport: BinanceTransport, readonly environment: 'LIVE_PUBLIC' | 'SPOT_TESTNET' = 'LIVE_PUBLIC') {}
  get(path: string, params: Record<string, string> = {}) { return this.transport.request(this.environment, 'GET', path, params); }
  async serverTime(): Promise<number> { return (await this.get('/api/v3/time')).serverTime; }
  async getSymbolRules(symbol: string): Promise<SymbolRules> {
    const data = await this.get('/api/v3/exchangeInfo', { symbol });
    const s = data?.symbols?.find((s: any) => s.symbol === symbol);
    if (!s || !Array.isArray(s.filters) || !Array.isArray(s.orderTypes)) throw new BinanceFault('SYMBOL_RULES_UNAVAILABLE');
    return { symbol, venueId: 'binance', baseAsset: s.baseAsset, quoteAsset: s.quoteAsset, status: s.status,
      isSpotTradingAllowed: s.isSpotTradingAllowed === true, orderTypes: s.orderTypes,
      filters: s.filters, exchangeFilters: data.exchangeFilters ?? [], fetchedAt: Date.now(), environment: this.environment === 'LIVE_PUBLIC' ? 'PAPER' : 'SPOT_TESTNET' };
  }
  async average(symbol: string): Promise<{ price: string; mins: number }> { const a = await this.get('/api/v3/avgPrice', { symbol }); decimal(a.price); return { price: a.price, mins: a.mins }; }
  async referencePrice(symbol: string): Promise<string> { const p = await this.get('/api/v3/ticker/price', { symbol }); decimal(p.price); return String(p.price); }
  weightedAverage(symbol: string) { return this.average(symbol); }
  async snapshot(symbol: string): Promise<MarketSnapshot> {
    if (this.environment !== 'LIVE_PUBLIC' || !/^[A-Z0-9]{5,20}$/.test(symbol)) throw new BinanceFault('PUBLIC_SYMBOL_REQUIRED');
    const started = Date.now();
    const serverTime = await this.serverTime();
    const price = await this.get('/api/v3/ticker/price', { symbol });
    const book = await this.get('/api/v3/ticker/bookTicker', { symbol });
    const stats = await this.get('/api/v3/ticker/24hr', { symbol });
    const candles = await this.get('/api/v3/klines', { symbol, interval: '1h', limit: '100' });
    const depth = await this.get('/api/v3/depth', { symbol, limit: '20' });
    for (const n of [price.price, book.bidPrice, book.askPrice, stats.volume, stats.quoteVolume]) decimal(n);
    if (cmp(book.bidPrice, '0') <= 0 || cmp(book.askPrice, book.bidPrice) < 0 || Date.now() - started > 60_000) throw new BinanceFault('INVALID_MARKET_SNAPSHOT');
    return { id: randomUUID(), symbol, venue: 'BINANCE_SPOT', venueId: 'binance', researchMarket: 'LIVE_PUBLIC', capturedAt: started, serverTime,
      price: price.price, bid: book.bidPrice, ask: book.askPrice, volume: stats.volume, quoteVolume: stats.quoteVolume,
      spreadBps: (Number(book.askPrice) - Number(book.bidPrice)) / ((Number(book.askPrice) + Number(book.bidPrice)) / 2) * 10_000,
      candles: candles.map((c: any[]) => ({ openTime: Number(c[0]), open: Number(c[1]), high: Number(c[2]), low: Number(c[3]), close: Number(c[4]), volume: Number(c[5]), closeTime: Number(c[6]) })), bids: depth.bids, asks: depth.asks };
  }
}

export function orderResult(data: any, clientOrderId: string): OrderResult {
  if (data.clientOrderId !== clientOrderId || !['NEW', 'PARTIALLY_FILLED', 'FILLED', 'CANCELED', 'REJECTED', 'EXPIRED', 'EXPIRED_IN_MATCH'].includes(data.status)) throw new BinanceFault('ORDER_RESPONSE_UNKNOWN', true);
  decimal(data.executedQty); decimal(data.cummulativeQuoteQty);
  return { clientOrderId, orderId: String(data.orderId), status: data.status === 'EXPIRED_IN_MATCH' ? 'EXPIRED' : data.status,
    executedQty: data.executedQty, cumulativeQuoteQty: data.cummulativeQuoteQty,
    averageFillPrice: cmp(data.executedQty, '0') > 0 ? div(data.cummulativeQuoteQty, data.executedQty) : null,
    // Query order does not authoritatively return trade commission.
    fee: null, feeAsset: null, observedAt: Date.now() };
}
function orderParams(p: OrderPreview): Record<string, string> {
  if (p.environment !== 'SPOT_TESTNET' || p.venue !== 'BINANCE_SPOT' || p.venueId !== undefined && p.venueId !== 'binance' || p.intent.type !== 'LIMIT') throw new BinanceFault('EXECUTION_ENVIRONMENT_DENIED');
  return { symbol: p.intent.symbol, side: p.intent.side, type: p.intent.type, quantity: p.intent.quantity,
    ...(p.intent.price ? { price: p.intent.price, timeInForce: 'GTC' } : {}) };
}
export class BinanceSpotTestnetAdapter implements TradingExecutionAdapter {
  readonly environment = 'SPOT_TESTNET' as const;
  readonly market: BinanceSpotMarketDataAdapter;
  constructor(private readonly transport: BinanceTransport) { this.market = new BinanceSpotMarketDataAdapter(transport, 'SPOT_TESTNET'); }
  getSymbolRules(symbol: string) { return this.market.getSymbolRules(symbol); }
  async account() { return this.transport.request('SPOT_TESTNET', 'GET', '/api/v3/account', {}, true); }
  async getBalances() { const a = await this.account(); return Object.fromEntries(a.balances.map((b: any) => [b.asset, b.free])); }
  async getOpenOrders() { const a = await this.transport.request('SPOT_TESTNET', 'GET', '/api/v3/openOrders', {}, true); return a.map((o: any) => ({ symbol: String(o.symbol), clientOrderId: String(o.clientOrderId) })); }
  async validateOrder(p: OrderPreview) { await this.transport.request('SPOT_TESTNET', 'POST', '/api/v3/order/test', orderParams(p), true); }
  async placeOrder(p: OrderPreview, clientOrderId: string) {
    const data = await this.transport.request('SPOT_TESTNET', 'POST', '/api/v3/order', { ...orderParams(p), newClientOrderId: clientOrderId, newOrderRespType: 'RESULT' }, true);
    return orderResult(data, clientOrderId);
  }
  async getOrder(symbol: string, clientOrderId: string) { return orderResult(await this.transport.request('SPOT_TESTNET', 'GET', '/api/v3/order', { symbol, origClientOrderId: clientOrderId }, true), clientOrderId); }
  async cancelOrder(symbol: string, clientOrderId: string) { return orderResult(await this.transport.request('SPOT_TESTNET', 'DELETE', '/api/v3/order', { symbol, origClientOrderId: clientOrderId }, true), clientOrderId); }
}
export class BinanceConnection {
  private connected = false;
  private trade: boolean | null = null;
  constructor(private readonly vault: () => PluginVault, private readonly adapter: BinanceSpotTestnetAdapter, private readonly persistent: () => boolean) {}
  status(): TradingConnection { return { id: BINANCE_TESTNET_CONNECTION_ID, venueId: 'binance', environment: 'SPOT_TESTNET', status: this.connected ? 'Connected' : 'Disconnected', persistent: this.persistent(), permissions: { marketData: true, accountRead: this.connected, tradeTestnet: this.trade } }; }
  async connect(input: { apiKey: string; secret: string }) {
    if (!this.persistent()) throw new BinanceFault('SECURE_VAULT_NOT_READY');
    if (!/^[A-Za-z0-9]{16,256}$/.test(input.apiKey) || !/^[A-Za-z0-9]{16,256}$/.test(input.secret)) throw new BinanceFault('INVALID_TESTNET_CREDENTIAL_FORMAT');
    this.connected = false; this.trade = null;
    await this.vault().store('binancespottestnet', JSON.stringify({ apiKey: input.apiKey, secret: input.secret }));
    return this.probe();
  }
  async probe() {
    this.connected = false; this.trade = null;
    if (await this.vault().retrieve('binancespottestnet')) {
      const account = await this.adapter.account(); this.connected = true; this.trade = account.canTrade === true;
    }
    return this.status();
  }
  async disconnect() { this.connected = false; this.trade = null; await this.vault().remove('binancespottestnet'); return this.status(); }
}

/** Existing transport, vault key, rules, signing and order semantics stay
 * inside this module. This wrapper is the sole registration boundary. */
export class BinanceVenueAdapter implements VenueAdapter {
  readonly descriptor = tradingVenueDescriptor('binance')!;
  constructor(private readonly publicMarket: TradingReferenceData, private readonly testnet: TradingExecutionAdapter & { market: TradingReferenceData }, readonly connection?: TradingConnectionAdapter) {}
  marketData(environment: TradingEnvironment): TradingReferenceData {
    if (environment === 'PUBLIC') return this.publicMarket;
    if (environment === 'TESTNET') return this.testnet.market;
    throw Error('TRADING_EXECUTION_MODE_UNSUPPORTED');
  }
  execution(environment: 'SPOT_TESTNET', connectionId?: string | null) {
    if (environment !== 'SPOT_TESTNET') throw Error('TRADING_EXECUTION_MODE_UNSUPPORTED');
    if (connectionId !== undefined && connectionId !== BINANCE_TESTNET_CONNECTION_ID) throw Error('TRADING_CONNECTION_NOT_FOUND');
    return this.testnet;
  }
  isOrderAbsence(error: unknown) { return error instanceof BinanceFault && error.code === 'BINANCE_-2013'; }
}
/** Compatibility composition for callers of the previous service constructor.
 * Production injects its explicit registry; no core operation knows REST paths. */
export type LegacyBinanceMarket = TradingMarketData & { get(path: string, params: Record<string, string>): Promise<any>; average(symbol: string): Promise<{ price: string; mins: number }> };
export type LegacyBinanceExecution = TradingExecutionAdapter & { market: LegacyBinanceMarket };
export function legacyBinanceVenueRegistry(market: LegacyBinanceMarket, testnet: LegacyBinanceExecution): TradingVenueRegistry {
  const wrap = (source: LegacyBinanceMarket): TradingReferenceData => ({
    snapshot: symbol => source.snapshot(symbol), getSymbolRules: symbol => source.getSymbolRules(symbol),
    referencePrice: async symbol => String((await source.get('/api/v3/ticker/price', { symbol })).price),
    weightedAverage: symbol => source.average(symbol),
  });
  const wrappedTestnet = Object.create(testnet) as TradingExecutionAdapter & { market: TradingReferenceData };
  wrappedTestnet.market = wrap(testnet.market);
  return new TradingVenueRegistry([new BinanceVenueAdapter(wrap(market), wrappedTestnet)]);
}
