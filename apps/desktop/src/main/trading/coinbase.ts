import { randomUUID } from 'node:crypto';
import type { MarketSnapshot, SymbolRules, TradingEnvironment } from '../../trading/contracts.js';
import { tradingVenueDescriptor } from '../../trading/venues.js';
import type { TradingReferenceData, TradingExecutionAdapter, TradingVenueAdapter } from './venue.js';
import { cmp, decimal, mul } from './math.js';
import type { PublicVenueQuote } from '../../trading/connectors.js';

// Coinbase Exchange — OFFICIAL public, unauthenticated, read-only market data.
// https://docs.cdp.coinbase.com/coinbase-app/advanced-trade-apis/overview
// https://docs.cdp.coinbase.com/exchange/reference/exchangerestapi_getproduct*
// Public product/ticker/book/candles reads need no credential. Advanced Trade
// account/order endpoints are a different surface and stay unimplemented —
// no keys are requested, stored or used by this adapter.
const ORIGIN = 'https://api.exchange.coinbase.com';
const TIMEOUT_MS = 8_000;
const MIN_REQUEST_SPACING_MS = 200;
const SNAPSHOT_CACHE_MS = 15_000;
const BACKOFF_MAX_MS = 5 * 60_000;
const MAX_BODY_BYTES = 1024 * 1024;
const CANDLE_GRANULARITY_S = 3600;
const CANDLE_LIMIT = 300;

export class CoinbaseFault extends Error {
  constructor(readonly code: string) { super(code); }
}

export interface CoinbaseMarketOptions {
  fetch?: typeof fetch;
  now?: () => number;
  wait?: (milliseconds: number) => Promise<void>;
}

const wait = (milliseconds: number) => new Promise<void>(resolve => setTimeout(resolve, milliseconds));

/** Mux symbol (BASEQUOTE, no separator) -> Coinbase product id. Only curated
 * descriptor symbols resolve; unknown input fails closed. */
export const COINBASE_PRODUCT_MAP: Readonly<Record<string, string>> = {
  BTCUSDT: 'BTC-USDT', ETHUSDT: 'ETH-USDT', SOLUSDT: 'SOL-USDT',
};

const PUBLIC_PATH_RE = /^\/(?:time|products\/[A-Z0-9]{1,20}-[A-Z0-9]{1,20}(?:\/(?:ticker|book|stats|candles|trades))?)$/;

function boundedBackoff(response: Response, now: number): number {
  const header = response.headers.get('Retry-After');
  const seconds = header ? Number(header) : NaN;
  const dateDelay = header && !Number.isFinite(seconds) ? Date.parse(header) - now : NaN;
  const requested = Number.isFinite(seconds) ? seconds * 1_000 : dateDelay;
  return Math.max(1_000, Math.min(BACKOFF_MAX_MS, Number.isFinite(requested) && requested > 0 ? requested : 60_000));
}

async function readBoundedBody(response: Response): Promise<string> {
  const length = Number(response.headers.get('Content-Length'));
  if (Number.isFinite(length) && length > MAX_BODY_BYTES) throw new CoinbaseFault('BODY_TOO_LARGE');
  if (!response.body) throw new CoinbaseFault('BODY_MISSING');
  const reader = response.body.getReader();
  const chunks: Uint8Array[] = [];
  let size = 0;
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      size += value.byteLength;
      if (size > MAX_BODY_BYTES) { await reader.cancel(); throw new CoinbaseFault('BODY_TOO_LARGE'); }
      chunks.push(value);
    }
  } finally { reader.releaseLock(); }
  const bytes = new Uint8Array(size);
  let offset = 0;
  for (const chunk of chunks) { bytes.set(chunk, offset); offset += chunk.byteLength; }
  try { return new TextDecoder('utf-8', { fatal: true }).decode(bytes); }
  catch { throw new CoinbaseFault('BODY_ENCODING'); }
}

/** Serialized, spaced, bounded public transport. GET only, fixed origin,
 * allowlisted path shapes — there is no signed or private request path. */
export class CoinbasePublicTransport {
  private queue: Promise<unknown> = Promise.resolve();
  private nextRequestAt = 0;
  private blockedUntil = 0;
  constructor(private readonly options: CoinbaseMarketOptions = {}) {}
  private get http() { return this.options.fetch ?? fetch; }
  private get now() { return this.options.now ?? Date.now; }
  private get pause() { return this.options.wait ?? wait; }
  request(path: string, params: Record<string, string> = {}): Promise<any> {
    const run = this.queue.then(() => this.perform(path, params));
    this.queue = run.catch(() => undefined);
    return run;
  }
  private async perform(path: string, params: Record<string, string>): Promise<any> {
    if (!PUBLIC_PATH_RE.test(path)) throw new CoinbaseFault('ENDPOINT_FORBIDDEN');
    const blocked = this.blockedUntil;
    if (blocked && this.now() < blocked) throw new CoinbaseFault('COINBASE_RATE_BACKOFF');
    const delay = Math.max(0, this.nextRequestAt - this.now());
    if (delay) await this.pause(delay);
    this.nextRequestAt = this.now() + MIN_REQUEST_SPACING_MS;
    const payload = new URLSearchParams(params);
    let response: Response;
    try {
      response = await this.http(`${ORIGIN}${path}${payload.size ? `?${payload}` : ''}`, {
        method: 'GET', redirect: 'error', credentials: 'omit',
        headers: { 'Accept': 'application/json', 'User-Agent': 'MuxCode-Dev/0.1 public-market-data' },
        signal: AbortSignal.timeout(TIMEOUT_MS),
      });
    } catch (error) {
      throw new CoinbaseFault(error instanceof Error && error.name === 'TimeoutError' ? 'COINBASE_TIMEOUT' : 'COINBASE_TRANSPORT_UNKNOWN');
    }
    if (response.status === 429 || response.status === 418) {
      this.blockedUntil = this.now() + boundedBackoff(response, this.now());
      throw new CoinbaseFault(response.status === 418 ? 'COINBASE_IP_BLOCKED' : 'COINBASE_RATE_BACKOFF');
    }
    let result: any;
    try { result = JSON.parse(await readBoundedBody(response)); } catch (error) {
      throw new CoinbaseFault(error instanceof CoinbaseFault ? error.code : 'COINBASE_RESPONSE_UNKNOWN');
    }
    if (!response.ok) throw new CoinbaseFault(`COINBASE_HTTP_${response.status}`);
    return result;
  }
}

interface CachedSnapshot { at: number; snapshot: MarketSnapshot }

export class CoinbasePublicMarketDataAdapter implements TradingReferenceData {
  private readonly snapshots = new Map<string, CachedSnapshot>();
  constructor(readonly transport: CoinbasePublicTransport) {}
  private product(symbol: string): string {
    const id = COINBASE_PRODUCT_MAP[symbol];
    if (!id) throw new CoinbaseFault('SYMBOL_UNSUPPORTED');
    return id;
  }
  async serverTime(): Promise<number> {
    const t = await this.transport.request('/time');
    const epoch = Number(t?.epoch);
    if (!Number.isFinite(epoch) || epoch <= 0) throw new CoinbaseFault('COINBASE_CLOCK_INVALID');
    return Math.round(epoch * 1000);
  }
  async getSymbolRules(symbol: string): Promise<SymbolRules> {
    const id = this.product(symbol);
    const s = await this.transport.request(`/products/${id}`);
    if (!s || typeof s !== 'object' || s.id !== id) throw new CoinbaseFault('SYMBOL_RULES_UNAVAILABLE');
    const quoteIncrement = String(s.quote_increment ?? ''), baseIncrement = String(s.base_increment ?? '');
    decimal(quoteIncrement); decimal(baseIncrement);
    if (decimal(quoteIncrement) <= 0n || decimal(baseIncrement) <= 0n) throw new CoinbaseFault('SYMBOL_RULES_UNAVAILABLE');
    const tradable = s.status === 'online' && s.trading_disabled !== true;
    const orderTypes: string[] = s.limit_only === true || s.post_only === true ? ['LIMIT'] : ['LIMIT', 'MARKET'];
    const filters: Record<string, string | number | boolean>[] = [
      { filterType: 'PRICE_FILTER', tickSize: quoteIncrement, minPrice: '0', maxPrice: '0' },
      { filterType: 'LOT_SIZE', minQty: typeof s.base_min_size === 'string' ? s.base_min_size : baseIncrement, maxQty: typeof s.base_max_size === 'string' ? s.base_max_size : '0', stepSize: baseIncrement },
    ];
    const minNotional = typeof s.min_market_funds === 'string' ? s.min_market_funds : '0';
    const maxNotional = typeof s.max_market_funds === 'string' ? s.max_market_funds : '0';
    if (decimal(minNotional) > 0n || decimal(maxNotional) > 0n)
      filters.push({ filterType: 'NOTIONAL', minNotional, maxNotional, applyMinToMarket: true, applyMaxToMarket: true, avgPriceMins: 0 });
    return {
      symbol, venueId: 'coinbase', baseAsset: String(s.base_currency), quoteAsset: String(s.quote_currency),
      status: tradable ? 'TRADING' : String(s.status ?? 'UNKNOWN'), isSpotTradingAllowed: tradable,
      orderTypes, filters, exchangeFilters: [], fetchedAt: Date.now(), environment: 'PAPER',
    };
  }
  async referencePrice(symbol: string): Promise<string> {
    const t = await this.transport.request(`/products/${this.product(symbol)}/ticker`);
    if (typeof t?.price !== 'string' || decimal(t.price) <= 0n) throw new CoinbaseFault('COINBASE_PRICE_UNAVAILABLE');
    return t.price;
  }
  /** Genuine 24h VWAP derived from the official public hourly candles:
   * sum(close * volume) / sum(volume) over the last 24 closed buckets. */
  async weightedAverage(symbol: string): Promise<{ price: string; mins: number }> {
    const candles = await this.transport.request(`/products/${this.product(symbol)}/candles`, { granularity: String(CANDLE_GRANULARITY_S) });
    if (!Array.isArray(candles) || candles.length === 0) throw new CoinbaseFault('COINBASE_PRICE_UNAVAILABLE');
    let pv = 0, vol = 0;
    for (const c of candles.slice(0, 24)) {
      if (!Array.isArray(c) || c.length < 6) continue;
      const close = Number(c[4]), v = Number(c[5]);
      if (Number.isFinite(close) && close > 0 && Number.isFinite(v) && v >= 0) { pv += close * v; vol += v; }
    }
    if (vol <= 0) return { price: await this.referencePrice(symbol), mins: 1440 };
    return { price: String(pv / vol), mins: 1440 };
  }
  async quote(symbol: string): Promise<PublicVenueQuote> {
    const id = this.product(symbol);
    const started = Date.now();
    const t = await this.transport.request(`/products/${id}/ticker`);
    const price = t?.price, bid = t?.bid, ask = t?.ask;
    if (typeof price !== 'string' || typeof bid !== 'string' || typeof ask !== 'string'
      || decimal(bid) <= 0n || cmp(ask, bid) < 0) throw new CoinbaseFault('INVALID_MARKET_SNAPSHOT');
    return { venueId: 'coinbase', symbol, price, bid, ask, capturedAt: started, source: 'coinbase-exchange-public-rest' };
  }
  async snapshot(symbol: string): Promise<MarketSnapshot> {
    const id = this.product(symbol);
    const cached = this.snapshots.get(symbol);
    if (cached && Date.now() - cached.at <= SNAPSHOT_CACHE_MS) return structuredClone(cached.snapshot);
    const started = Date.now();
    const serverTime = await this.serverTime();
    const ticker = await this.transport.request(`/products/${id}/ticker`);
    const book = await this.transport.request(`/products/${id}/book`, { level: '2' });
    const stats = await this.transport.request(`/products/${id}/stats`);
    const candlesRaw = await this.transport.request(`/products/${id}/candles`, { granularity: String(CANDLE_GRANULARITY_S) });
    const price = ticker?.price, bid = ticker?.bid, ask = ticker?.ask;
    const volume = stats?.volume ?? ticker?.volume;
    for (const n of [price, bid, ask, volume]) if (typeof n !== 'string') throw new CoinbaseFault('INVALID_MARKET_SNAPSHOT');
    decimal(price); decimal(bid); decimal(ask); decimal(volume);
    if (cmp(bid, '0') <= 0 || cmp(ask, bid) < 0 || Date.now() - started > 60_000) throw new CoinbaseFault('INVALID_MARKET_SNAPSHOT');
    if (!Array.isArray(candlesRaw) || candlesRaw.length < 2) throw new CoinbaseFault('KLINE_SHAPE');
    // Coinbase candles: [time_s, low, high, open, close, volume], newest first.
    const candles = candlesRaw.slice(0, CANDLE_LIMIT).map((c: unknown) => {
      if (!Array.isArray(c) || c.length < 6) throw new CoinbaseFault('KLINE_ROW');
      const openTime = Number(c[0]) * 1000;
      const row = { openTime, open: Number(c[3]), high: Number(c[2]), low: Number(c[1]), close: Number(c[4]), volume: Number(c[5]), closeTime: openTime + CANDLE_GRANULARITY_S * 1000 - 1 };
      if (!Number.isSafeInteger(row.openTime) || row.openTime <= 0
        || ![row.open, row.high, row.low, row.close, row.volume].every(Number.isFinite)
        || row.open <= 0 || row.high <= 0 || row.low <= 0 || row.close <= 0 || row.volume < 0) throw new CoinbaseFault('KLINE_VALUE');
      return row;
    }).sort((a, b) => a.openTime - b.openTime);
    const depth = (side: unknown): [string, string][] => {
      if (!Array.isArray(side)) return [];
      return side.map((level: unknown) => {
        if (!Array.isArray(level) || level.length < 2) throw new CoinbaseFault('DEPTH_ROW');
        decimal(String(level[0])); decimal(String(level[1]));
        return [String(level[0]), String(level[1])] as [string, string];
      });
    };
    const snapshot: MarketSnapshot = {
      id: randomUUID(), symbol, venue: 'COINBASE_EXCHANGE', venueId: 'coinbase', researchMarket: 'LIVE_PUBLIC',
      capturedAt: started, serverTime, price, bid, ask,
      volume, quoteVolume: mul(volume, price),
      spreadBps: (Number(ask) - Number(bid)) / ((Number(ask) + Number(bid)) / 2) * 10_000,
      candles, bids: depth(book?.bids), asks: depth(book?.asks),
    };
    this.snapshots.set(symbol, { at: Date.now(), snapshot });
    return structuredClone(snapshot);
  }
}

/** Venue registration boundary: public reference data only. No execution
 * adapter and no credential-bearing connection — Advanced Trade auth is a
 * later owner-authorized step. */
export class CoinbaseVenueAdapter implements TradingVenueAdapter {
  readonly descriptor = tradingVenueDescriptor('coinbase')!;
  constructor(readonly market: CoinbasePublicMarketDataAdapter) {}
  marketData(environment: TradingEnvironment): TradingReferenceData {
    if (environment !== 'PUBLIC') throw Error('TRADING_EXECUTION_MODE_UNSUPPORTED');
    return this.market;
  }
  execution(_environment: never, _connectionId?: string | null): TradingExecutionAdapter {
    throw Error('TRADING_EXECUTION_MODE_UNSUPPORTED');
  }
  isOrderAbsence(_error: unknown): boolean { return false; }
}
