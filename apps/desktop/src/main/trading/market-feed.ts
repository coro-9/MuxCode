import {
  isMarketInterval,
  isMarketSymbol,
  type MarketCandle,
  type MarketFeedErrorCode,
  type MarketFeedRequest,
  type MarketFeedSnapshot,
  type MarketInterval,
  type MarketSymbol,
} from '../../shared/market-feed.js';

const ORIGIN = 'https://data-api.binance.vision';
const PATH = '/api/v3/klines';
const BAR_LIMIT = 300;
const MAX_RESPONSE_BYTES = 512 * 1024;
const CACHE_TTL_MS = 5_000;
const MIN_REQUEST_SPACING_MS = 1_000;
const TIMEOUT_MS = 8_000;
const BACKOFF_MAX_MS = 5 * 60_000;
const INTERVAL_MS: Record<MarketInterval, number> = {
  '1m': 60_000,
  '5m': 5 * 60_000,
  '1h': 60 * 60_000,
  '1d': 24 * 60 * 60_000,
};

interface CacheEntry {
  snapshot: MarketFeedSnapshot;
  cachedAt: number;
}

export interface PublicMarketFeedOptions {
  fetch?: typeof fetch;
  now?: () => number;
  wait?: (milliseconds: number) => Promise<void>;
}

function wait(milliseconds: number): Promise<void> {
  return new Promise(resolve => setTimeout(resolve, milliseconds));
}

function emptySnapshot(
  request: MarketFeedRequest,
  acquiredAt: number,
  state: MarketFeedSnapshot['state'],
  errorCode: MarketFeedErrorCode,
): MarketFeedSnapshot {
  return {
    venue: 'binance', symbol: request.symbol, interval: request.interval,
    candles: [], sourceTime: null, acquiredAt, freshness: 'stale', state,
    delivery: 'none', hasGaps: false, errorCode,
  };
}

function cacheSnapshot(snapshot: MarketFeedSnapshot, cachedAt: number, now: number, forceStale = false): MarketFeedSnapshot {
  const sourceTime = snapshot.sourceTime;
  const freshForInterval = sourceTime !== null && now >= sourceTime && now - sourceTime <= INTERVAL_MS[snapshot.interval];
  return {
    ...snapshot,
    acquiredAt: cachedAt,
    freshness: !forceStale && freshForInterval ? 'fresh' : 'stale',
    delivery: 'cache',
  };
}

function responseError(response: Response, now: number): { errorCode: MarketFeedErrorCode; backoffMs: number } {
  if (response.status === 418) return { errorCode: 'blocked', backoffMs: 15 * 60_000 };
  if (response.status === 429) {
    const header = response.headers.get('Retry-After');
    const seconds = header ? Number(header) : NaN;
    const dateDelay = header && !Number.isFinite(seconds) ? Date.parse(header) - now : NaN;
    const requested = Number.isFinite(seconds) ? seconds * 1_000 : dateDelay;
    return {
      errorCode: 'rate-limited',
      backoffMs: Math.max(1_000, Math.min(BACKOFF_MAX_MS, Number.isFinite(requested) && requested > 0 ? requested : 60_000)),
    };
  }
  return { errorCode: 'http', backoffMs: 0 };
}

async function readBoundedBody(response: Response): Promise<string> {
  const length = Number(response.headers.get('Content-Length'));
  if (Number.isFinite(length) && length > MAX_RESPONSE_BYTES) throw Error('BODY_TOO_LARGE');
  if (!response.body) throw Error('BODY_MISSING');
  const reader = response.body.getReader();
  const chunks: Uint8Array[] = [];
  let size = 0;
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      size += value.byteLength;
      if (size > MAX_RESPONSE_BYTES) {
        await reader.cancel();
        throw Error('BODY_TOO_LARGE');
      }
      chunks.push(value);
    }
  } finally {
    reader.releaseLock();
  }
  const bytes = new Uint8Array(size);
  let offset = 0;
  for (const chunk of chunks) { bytes.set(chunk, offset); offset += chunk.byteLength; }
  try { return new TextDecoder('utf-8', { fatal: true }).decode(bytes); }
  catch { throw Error('BODY_ENCODING'); }
}

function parseCandles(raw: unknown, request: MarketFeedRequest, acquiredAt: number): { candles: MarketCandle[]; sourceTime: number; hasGaps: boolean } {
  if (!Array.isArray(raw) || raw.length < 1 || raw.length > BAR_LIMIT) throw Error('KLINE_SHAPE');
  const interval = INTERVAL_MS[request.interval];
  const candles: MarketCandle[] = [];
  let previous = -1;
  let hasGaps = false;
  let sourceTime = 0;
  for (const row of raw) {
    if (!Array.isArray(row) || row.length < 7) throw Error('KLINE_ROW');
    const timestamp = row[0];
    const open = decimalValue(row[1]), high = decimalValue(row[2]), low = decimalValue(row[3]), close = decimalValue(row[4]), volume = decimalValue(row[5]);
    const closeTime = row[6];
    if (!Number.isSafeInteger(timestamp) || timestamp < 0 || !Number.isSafeInteger(closeTime)
      || timestamp > acquiredAt || timestamp % interval !== 0 || closeTime !== timestamp + interval - 1
      || ![open, high, low, close, volume].every(Number.isFinite)
      || open <= 0 || high <= 0 || low <= 0 || close <= 0 || volume < 0
      || high < Math.max(open, close, low) || low > Math.min(open, close, high)
      || timestamp <= previous) throw Error('KLINE_VALUE');
    if (previous >= 0 && timestamp - previous > interval) hasGaps = true;
    candles.push({ timestamp, open, high, low, close, volume, closed: closeTime < acquiredAt });
    previous = timestamp;
    sourceTime = closeTime < acquiredAt ? closeTime : timestamp;
  }
  return { candles, sourceTime, hasGaps };
}

function decimalValue(value: unknown): number {
  if (typeof value === 'number') return value;
  if (typeof value !== 'string' || !/^(?:\d+(?:\.\d*)?|\.\d+)$/.test(value)) return NaN;
  return Number(value);
}

/** Read only the fixed public Binance klines endpoint, with bounded data and shared pacing/cache. */
export function createPublicMarketFeed(options: PublicMarketFeedOptions = {}) {
  const http = options.fetch ?? fetch;
  const now = options.now ?? Date.now;
  const pause = options.wait ?? wait;
  const cache = new Map<string, CacheEntry>();
  const inFlight = new Map<string, Promise<MarketFeedSnapshot>>();
  let nextRequestAt = 0;
  let blockedUntil = 0;
  let blockCode: MarketFeedErrorCode = 'rate-limited';
  let serial: Promise<unknown> = Promise.resolve();

  async function requestOne(request: MarketFeedRequest, key: string): Promise<MarketFeedSnapshot> {
    const cached = cache.get(key);
    const startAt = now();
    if (startAt < blockedUntil) {
      return cached
        ? { ...cacheSnapshot(cached.snapshot, cached.cachedAt, startAt, true), state: blockCode === 'blocked' ? 'unavailable' : 'rate-limited', errorCode: blockCode }
        : emptySnapshot(request, startAt, blockCode === 'blocked' ? 'unavailable' : 'rate-limited', blockCode);
    }
    const delay = Math.max(0, nextRequestAt - startAt);
    if (delay) await pause(delay);
    const requestedAt = now();
    nextRequestAt = requestedAt + MIN_REQUEST_SPACING_MS;
    try {
      const url = `${ORIGIN}${PATH}?symbol=${request.symbol}&interval=${request.interval}&limit=${BAR_LIMIT}`;
      const response = await http(url, { method: 'GET', redirect: 'error', credentials: 'omit', signal: AbortSignal.timeout(TIMEOUT_MS) });
      if (response.status === 429 || response.status === 418) {
        const failure = responseError(response, now());
        blockedUntil = now() + failure.backoffMs;
        blockCode = failure.errorCode;
        return cached
          ? { ...cacheSnapshot(cached.snapshot, cached.cachedAt, now(), true), state: response.status === 418 ? 'unavailable' : 'rate-limited', errorCode: failure.errorCode }
          : emptySnapshot(request, requestedAt, response.status === 418 ? 'unavailable' : 'rate-limited', failure.errorCode);
      }
      if (!response.ok) throw Error('HTTP_FAILURE');
      const body = await readBoundedBody(response);
      const acquiredAt = now();
      const parsed = parseCandles(JSON.parse(body), request, acquiredAt);
      const snapshot: MarketFeedSnapshot = {
        venue: 'binance', symbol: request.symbol, interval: request.interval,
        candles: parsed.candles, sourceTime: parsed.sourceTime, acquiredAt,
        freshness: acquiredAt - parsed.sourceTime <= INTERVAL_MS[request.interval] ? 'fresh' : 'stale',
        state: 'connected', delivery: 'network', hasGaps: parsed.hasGaps,
      };
      cache.delete(key);
      cache.set(key, { snapshot, cachedAt: acquiredAt });
      while (cache.size > MARKET_CACHE_MAX) cache.delete(cache.keys().next().value!);
      return snapshot;
    } catch (error) {
      const errorCode: MarketFeedErrorCode = error instanceof Error && error.name === 'TimeoutError'
        ? 'timeout'
        : error instanceof Error && (error.message === 'KLINE_SHAPE' || error.message === 'KLINE_ROW' || error.message === 'KLINE_VALUE' || error.message.startsWith('BODY_') || error instanceof SyntaxError)
          ? 'invalid-response' : error instanceof TypeError ? 'network' : 'http';
      return cached
        ? { ...cacheSnapshot(cached.snapshot, cached.cachedAt, now(), true), state: 'unavailable', errorCode }
        : emptySnapshot(request, requestedAt, 'unavailable', errorCode);
    }
  }

  return {
    async read(input: MarketFeedRequest): Promise<MarketFeedSnapshot> {
      if (!input || !isMarketSymbol(input.symbol) || !isMarketInterval(input.interval)) {
        const safeRequest = { symbol: 'BTCUSDT', interval: '1m' } as const;
        return emptySnapshot(safeRequest, now(), 'unavailable', 'invalid-request');
      }
      const request = { symbol: input.symbol, interval: input.interval };
      const key = `${request.symbol}:${request.interval}`;
      const cached = cache.get(key);
      if (cached && now() - cached.cachedAt <= CACHE_TTL_MS) return cacheSnapshot(cached.snapshot, cached.cachedAt, now());
      const ongoing = inFlight.get(key);
      if (ongoing) return ongoing;
      const promise = serial.then(() => requestOne(request, key)).finally(() => inFlight.delete(key));
      serial = promise.catch(() => undefined);
      inFlight.set(key, promise);
      return promise;
    },
  };
}

const MARKET_CACHE_MAX = 12;
