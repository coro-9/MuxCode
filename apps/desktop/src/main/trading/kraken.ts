import { randomUUID } from 'node:crypto';
import type { MarketSnapshot, SymbolRules, TradingEnvironment } from '../../trading/contracts.js';
import { tradingVenueDescriptor } from '../../trading/venues.js';
import type { TradingReferenceData, TradingExecutionAdapter, TradingVenueAdapter } from './venue.js';
import { cmp, decimal, mul } from './math.js';
import type { PublicVenueQuote } from '../../trading/connectors.js';

// Kraken Spot — OFFICIAL public, unauthenticated, read-only market data only.
// https://docs.kraken.com/api-reference/market-data/*
// This adapter has no credentials, no private endpoints and no order path:
// Mux Paper consumes the public reference reads; real account access stays a
// later owner-authorized step (Kraken API key/secret, not requested here).
const ORIGIN = 'https://api.kraken.com';
const PUBLIC_PATHS = new Set(['/0/public/Time', '/0/public/AssetPairs', '/0/public/Ticker', '/0/public/OHLC', '/0/public/Depth']);
const TIMEOUT_MS = 8_000;
const MIN_REQUEST_SPACING_MS = 400;
const SNAPSHOT_CACHE_MS = 15_000;
const BACKOFF_MAX_MS = 5 * 60_000;
const MAX_BODY_BYTES = 1024 * 1024;
const OHLC_INTERVAL_MINUTES = 60;
const OHLC_LIMIT = 300;

export class KrakenFault extends Error {
  constructor(readonly code: string) { super(code); }
}

export interface KrakenMarketOptions {
  fetch?: typeof fetch;
  now?: () => number;
  wait?: (milliseconds: number) => Promise<void>;
}

const wait = (milliseconds: number) => new Promise<void>(resolve => setTimeout(resolve, milliseconds));

function boundedBackoff(response: Response, now: number): number {
  const header = response.headers.get('Retry-After');
  const seconds = header ? Number(header) : NaN;
  const dateDelay = header && !Number.isFinite(seconds) ? Date.parse(header) - now : NaN;
  const requested = Number.isFinite(seconds) ? seconds * 1_000 : dateDelay;
  return Math.max(1_000, Math.min(BACKOFF_MAX_MS, Number.isFinite(requested) && requested > 0 ? requested : 60_000));
}

async function readBoundedBody(response: Response): Promise<string> {
  const length = Number(response.headers.get('Content-Length'));
  if (Number.isFinite(length) && length > MAX_BODY_BYTES) throw new KrakenFault('BODY_TOO_LARGE');
  if (!response.body) throw new KrakenFault('BODY_MISSING');
  const reader = response.body.getReader();
  const chunks: Uint8Array[] = [];
  let size = 0;
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      size += value.byteLength;
      if (size > MAX_BODY_BYTES) { await reader.cancel(); throw new KrakenFault('BODY_TOO_LARGE'); }
      chunks.push(value);
    }
  } finally { reader.releaseLock(); }
  const bytes = new Uint8Array(size);
  let offset = 0;
  for (const chunk of chunks) { bytes.set(chunk, offset); offset += chunk.byteLength; }
  try { return new TextDecoder('utf-8', { fatal: true }).decode(bytes); }
  catch { throw new KrakenFault('BODY_ENCODING'); }
}

/** Mux symbol (BASE + QUOTE, no separator) -> Kraken pair name. Only curated
 * descriptor symbols resolve; unknown input fails closed. */
export const KRAKEN_PAIR_MAP: Readonly<Record<string, string>> = {
  XBTUSDT: 'XBTUSDT', ETHUSDT: 'ETHUSDT', BNBUSDT: 'BNBUSDT', SOLUSDT: 'SOLUSDT', XRPUSDT: 'XRPUSDT',
};

/** Kraken prefixes legacy asset codes (XXBT, ZUSD). Conservative strip of one
 * leading X/Z only when it yields a known-style code. */
export function krakenAssetCode(raw: string): string {
  return /^[XZ][A-Z0-9]{3,}$/.test(raw) ? raw.slice(1) : raw;
}

/** Serialized, spaced, bounded public transport. Every request is a plain GET
 * against the allowlisted market-data paths — signed paths do not exist here. */
export class KrakenPublicTransport {
  private queue: Promise<unknown> = Promise.resolve();
  private nextRequestAt = 0;
  private blockedUntil = 0;
  constructor(private readonly options: KrakenMarketOptions = {}) {}
  private get http() { return this.options.fetch ?? fetch; }
  private get now() { return this.options.now ?? Date.now; }
  private get pause() { return this.options.wait ?? wait; }
  request(path: string, params: Record<string, string> = {}): Promise<any> {
    const run = this.queue.then(() => this.perform(path, params));
    this.queue = run.catch(() => undefined);
    return run;
  }
  private async perform(path: string, params: Record<string, string>): Promise<any> {
    if (!PUBLIC_PATHS.has(path)) throw new KrakenFault('ENDPOINT_FORBIDDEN');
    const blocked = this.blockedUntil;
    if (blocked && this.now() < blocked) throw new KrakenFault('KRAKEN_RATE_BACKOFF');
    const delay = Math.max(0, this.nextRequestAt - this.now());
    if (delay) await this.pause(delay);
    this.nextRequestAt = this.now() + MIN_REQUEST_SPACING_MS;
    const payload = new URLSearchParams(params);
    let response: Response;
    try {
      response = await this.http(`${ORIGIN}${path}?${payload}`, {
        method: 'GET', redirect: 'error', credentials: 'omit',
        headers: { 'Accept': 'application/json', 'User-Agent': 'MuxCode-Dev/0.1 public-market-data' },
        signal: AbortSignal.timeout(TIMEOUT_MS),
      });
    } catch (error) {
      throw new KrakenFault(error instanceof Error && error.name === 'TimeoutError' ? 'KRAKEN_TIMEOUT' : 'KRAKEN_TRANSPORT_UNKNOWN');
    }
    if (response.status === 429 || response.status === 418) {
      this.blockedUntil = this.now() + boundedBackoff(response, this.now());
      throw new KrakenFault(response.status === 418 ? 'KRAKEN_IP_BLOCKED' : 'KRAKEN_RATE_BACKOFF');
    }
    let result: any;
    try { result = JSON.parse(await readBoundedBody(response)); } catch (error) {
      throw new KrakenFault(error instanceof KrakenFault ? error.code : 'KRAKEN_RESPONSE_UNKNOWN');
    }
    if (!response.ok) throw new KrakenFault(`KRAKEN_HTTP_${response.status}`);
    if (!result || typeof result !== 'object' || !Array.isArray(result.error)) throw new KrakenFault('KRAKEN_RESPONSE_UNKNOWN');
    if (result.error.length > 0) throw new KrakenFault(`KRAKEN_${String(result.error[0]).split(':')[0].replace(/[^A-Za-z]/g, '').toUpperCase() || 'ERROR'}`);
    if (result.result === undefined || result.result === null) throw new KrakenFault('KRAKEN_RESPONSE_UNKNOWN');
    return result.result;
  }
}

interface CachedSnapshot { at: number; snapshot: MarketSnapshot }

export class KrakenPublicMarketDataAdapter implements TradingReferenceData {
  private readonly snapshots = new Map<string, CachedSnapshot>();
  constructor(readonly transport: KrakenPublicTransport) {}
  private pair(symbol: string): string {
    const pair = KRAKEN_PAIR_MAP[symbol];
    if (!pair) throw new KrakenFault('SYMBOL_UNSUPPORTED');
    return pair;
  }
  async serverTime(): Promise<number> {
    const t = await this.transport.request('/0/public/Time');
    if (!Number.isSafeInteger(t?.unixtime) || t.unixtime <= 0) throw new KrakenFault('KRAKEN_CLOCK_INVALID');
    return t.unixtime * 1000;
  }
  async getSymbolRules(symbol: string): Promise<SymbolRules> {
    const pair = this.pair(symbol);
    const data = await this.transport.request('/0/public/AssetPairs', { pair });
    const s = data?.[pair];
    if (!s || typeof s !== 'object') throw new KrakenFault('SYMBOL_RULES_UNAVAILABLE');
    const pairDecimals = Number(s.pair_decimals), lotDecimals = Number(s.lot_decimals);
    if (!Number.isSafeInteger(pairDecimals) || pairDecimals < 0 || pairDecimals > 18
      || !Number.isSafeInteger(lotDecimals) || lotDecimals < 0 || lotDecimals > 18) throw new KrakenFault('SYMBOL_RULES_UNAVAILABLE');
    const tickSize = typeof s.tick_size === 'string' && decimal(s.tick_size) > 0n ? s.tick_size : (10 ** -pairDecimals).toFixed(pairDecimals);
    const stepSize = (10 ** -lotDecimals).toFixed(lotDecimals);
    decimal(tickSize); decimal(stepSize);
    const tradable = s.status === 'online';
    const filters: Record<string, string | number | boolean>[] = [
      { filterType: 'PRICE_FILTER', tickSize, minPrice: '0', maxPrice: '0' },
      { filterType: 'LOT_SIZE', minQty: typeof s.ordermin === 'string' ? s.ordermin : '0', maxQty: '0', stepSize },
    ];
    if (typeof s.costmin === 'string' && decimal(s.costmin) > 0n)
      filters.push({ filterType: 'MIN_NOTIONAL', minNotional: s.costmin, applyToMarket: true, avgPriceMins: 0 });
    return {
      symbol, venueId: 'kraken', baseAsset: krakenAssetCode(String(s.base)), quoteAsset: krakenAssetCode(String(s.quote)),
      status: tradable ? 'TRADING' : String(s.status ?? 'UNKNOWN'), isSpotTradingAllowed: tradable,
      orderTypes: ['LIMIT', 'MARKET'], filters, exchangeFilters: [],
      fetchedAt: Date.now(), environment: 'PAPER',
    };
  }
  async referencePrice(symbol: string): Promise<string> {
    const data = await this.transport.request('/0/public/Ticker', { pair: this.pair(symbol) });
    const t = data?.[this.pair(symbol)];
    const price = t?.c?.[0];
    if (typeof price !== 'string' || decimal(price) <= 0n) throw new KrakenFault('KRAKEN_PRICE_UNAVAILABLE');
    return price;
  }
  /** Kraken's own 24h volume-weighted average price (Ticker p[1]). */
  async weightedAverage(symbol: string): Promise<{ price: string; mins: number }> {
    const data = await this.transport.request('/0/public/Ticker', { pair: this.pair(symbol) });
    const t = data?.[this.pair(symbol)];
    const price = t?.p?.[1];
    if (typeof price !== 'string' || decimal(price) <= 0n) throw new KrakenFault('KRAKEN_PRICE_UNAVAILABLE');
    return { price, mins: 1440 };
  }
  async quote(symbol: string): Promise<PublicVenueQuote> {
    const pair = this.pair(symbol);
    const started = Date.now();
    const data = await this.transport.request('/0/public/Ticker', { pair });
    const t = data?.[pair];
    const ask = t?.a?.[0], bid = t?.b?.[0], price = t?.c?.[0];
    if (typeof price !== 'string' || typeof bid !== 'string' || typeof ask !== 'string'
      || decimal(bid) <= 0n || cmp(ask, bid) < 0) throw new KrakenFault('INVALID_MARKET_SNAPSHOT');
    return { venueId: 'kraken', symbol, price, bid, ask, capturedAt: started, source: 'kraken-public-rest' };
  }
  async snapshot(symbol: string): Promise<MarketSnapshot> {
    const pair = this.pair(symbol);
    const cached = this.snapshots.get(symbol);
    if (cached && Date.now() - cached.at <= SNAPSHOT_CACHE_MS) return structuredClone(cached.snapshot);
    const started = Date.now();
    const serverTime = await this.serverTime();
    const ticker = (await this.transport.request('/0/public/Ticker', { pair }))?.[pair];
    const book = (await this.transport.request('/0/public/Depth', { pair, count: '20' }))?.[pair];
    const ohlc = (await this.transport.request('/0/public/OHLC', { pair, interval: String(OHLC_INTERVAL_MINUTES) }))?.[pair];
    const price = ticker?.c?.[0], bid = ticker?.b?.[0], ask = ticker?.a?.[0];
    const volume = ticker?.v?.[1], vwap = ticker?.p?.[1];
    for (const n of [price, bid, ask, volume, vwap]) if (typeof n !== 'string') throw new KrakenFault('INVALID_MARKET_SNAPSHOT');
    decimal(price!); decimal(bid!); decimal(ask!); decimal(volume!); decimal(vwap!);
    if (cmp(bid!, '0') <= 0 || cmp(ask!, bid!) < 0 || Date.now() - started > 60_000) throw new KrakenFault('INVALID_MARKET_SNAPSHOT');
    if (!Array.isArray(ohlc) || ohlc.length < 2) throw new KrakenFault('KLINE_SHAPE');
    const candles = ohlc.slice(-OHLC_LIMIT).map((c: unknown) => {
      if (!Array.isArray(c) || c.length < 6) throw new KrakenFault('KLINE_ROW');
      const openTime = Number(c[0]) * 1000;
      const row = { openTime, open: Number(c[1]), high: Number(c[2]), low: Number(c[3]), close: Number(c[4]), volume: Number(c[6]), closeTime: openTime + OHLC_INTERVAL_MINUTES * 60_000 - 1 };
      if (!Number.isSafeInteger(row.openTime) || row.openTime <= 0
        || ![row.open, row.high, row.low, row.close, row.volume].every(Number.isFinite)
        || row.open <= 0 || row.high <= 0 || row.low <= 0 || row.close <= 0 || row.volume < 0) throw new KrakenFault('KLINE_VALUE');
      return row;
    });
    const depth = (side: unknown): [string, string][] => {
      if (!Array.isArray(side)) return [];
      return side.map((level: unknown) => {
        if (!Array.isArray(level) || level.length < 2) throw new KrakenFault('DEPTH_ROW');
        decimal(String(level[0])); decimal(String(level[1]));
        return [String(level[0]), String(level[1])] as [string, string];
      });
    };
    const snapshot: MarketSnapshot = {
      id: randomUUID(), symbol, venue: 'KRAKEN_SPOT', venueId: 'kraken', researchMarket: 'LIVE_PUBLIC',
      capturedAt: started, serverTime, price: price!, bid: bid!, ask: ask!,
      volume: volume!, quoteVolume: mul(volume!, vwap!),
      spreadBps: (Number(ask) - Number(bid)) / ((Number(ask) + Number(bid)) / 2) * 10_000,
      candles, bids: depth(book?.bids), asks: depth(book?.asks),
    };
    this.snapshots.set(symbol, { at: Date.now(), snapshot });
    return structuredClone(snapshot);
  }
}

/** Venue registration boundary: public reference data only. There is no
 * execution adapter and no credential-bearing connection — auth 'none' makes
 * the registry report TRADING_CONNECTION_UNAVAILABLE for private account APIs. */
export class KrakenVenueAdapter implements TradingVenueAdapter {
  readonly descriptor = tradingVenueDescriptor('kraken')!;
  constructor(readonly market: KrakenPublicMarketDataAdapter) {}
  marketData(environment: TradingEnvironment): TradingReferenceData {
    if (environment !== 'PUBLIC') throw Error('TRADING_EXECUTION_MODE_UNSUPPORTED');
    return this.market;
  }
  execution(_environment: never, _connectionId?: string | null): TradingExecutionAdapter {
    throw Error('TRADING_EXECUTION_MODE_UNSUPPORTED');
  }
  isOrderAbsence(_error: unknown): boolean { return false; }
}
