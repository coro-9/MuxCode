/** Read-only public market data used by the Trading chart. */
export const MARKET_SYMBOLS = ['BTCUSDT', 'ETHUSDT', 'BNBUSDT'] as const;
export type MarketSymbol = (typeof MARKET_SYMBOLS)[number];

export const MARKET_INTERVALS = ['1m', '5m', '1h', '1d'] as const;
export type MarketInterval = (typeof MARKET_INTERVALS)[number];

export interface MarketFeedRequest {
  symbol: MarketSymbol;
  interval: MarketInterval;
}

/** All timestamps are epoch milliseconds. Times are candle open times. */
export interface MarketCandle {
  timestamp: number;
  open: number;
  high: number;
  low: number;
  close: number;
  volume: number;
  closed: boolean;
}

export type MarketFeedState = 'connected' | 'rate-limited' | 'unavailable';
export type MarketFeedErrorCode =
  | 'invalid-request'
  | 'timeout'
  | 'network'
  | 'http'
  | 'rate-limited'
  | 'blocked'
  | 'invalid-response';

export interface MarketFeedSnapshot {
  venue: 'binance';
  symbol: MarketSymbol;
  interval: MarketInterval;
  candles: readonly MarketCandle[];
  /** Newest source candle timestamp: close time if closed, open time while forming. */
  sourceTime: number | null;
  acquiredAt: number;
  freshness: 'fresh' | 'stale';
  state: MarketFeedState;
  /** Whether this read came from a new HTTP response or local cache. */
  delivery: 'network' | 'cache' | 'none';
  /** True when one or more candle opens were skipped in the returned history. */
  hasGaps: boolean;
  errorCode?: MarketFeedErrorCode;
}

export function isMarketSymbol(value: unknown): value is MarketSymbol {
  return typeof value === 'string' && (MARKET_SYMBOLS as readonly string[]).includes(value);
}

export function isMarketInterval(value: unknown): value is MarketInterval {
  return typeof value === 'string' && (MARKET_INTERVALS as readonly string[]).includes(value);
}
