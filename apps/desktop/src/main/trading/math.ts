import type { MarketSnapshot, QuantPacket } from '../../trading/contracts.js';

// Exchange arithmetic uses fixed-point BigInt, never binary float. 18 decimal
// places cover the exposed Spot precision; extra precision fails closed.
const SCALE = 10n ** 18n;
export function decimal(s: string): bigint {
  if (typeof s !== 'string' || !/^\d{1,24}(?:\.\d{1,18})?$/.test(s)) throw Error('INVALID_DECIMAL');
  const [a, b = ''] = s.split('.');
  return BigInt(a) * SCALE + BigInt(b.padEnd(18, '0'));
}
export function format(n: bigint): string {
  if (n < 0n) throw Error('NEGATIVE_AMOUNT');
  return `${n / SCALE}.${(n % SCALE).toString().padStart(18, '0')}`.replace(/\.?0+$/, '') || '0';
}
export const add = (a: string, b: string): string => format(decimal(a) + decimal(b));
export const sub = (a: string, b: string): string => format(decimal(a) - decimal(b));
export const mul = (a: string, b: string): string => format(decimal(a) * decimal(b) / SCALE);
export const div = (a: string, b: string): string => { if (!decimal(b)) throw Error('ZERO_DIVISOR'); return format(decimal(a) * SCALE / decimal(b)); };
export const cmp = (a: string, b: string): number => decimal(a) < decimal(b) ? -1 : decimal(a) > decimal(b) ? 1 : 0;
export function normalizeDown(value: string, step: string): string {
  const n = decimal(value), s = decimal(step);
  return format(s === 0n ? n : n / s * s);
}
export function quant(snapshot: MarketSnapshot): QuantPacket {
  const closes = snapshot.candles.filter(c => c.closeTime < snapshot.serverTime).map(c => c.close);
  if (closes.length < 3 || closes.some(c => !Number.isFinite(c) || c <= 0)) throw Error('QUANT_DATA_INSUFFICIENT');
  const returns = closes.slice(1).map((c, i) => Math.log(c / closes[i]));
  const mean = returns.reduce((a, b) => a + b, 0) / returns.length;
  const volatility = Math.sqrt(returns.reduce((a, r) => a + (r - mean) ** 2, 0) / (returns.length - 1));
  const sum = (rows: [string, string][]) => rows.reduce((a, r) => a + Number(r[1]), 0);
  const bids = sum(snapshot.bids), asks = sum(snapshot.asks);
  return { snapshotId: snapshot.id, returns, realizedVolatility: volatility,
    movingAverage: closes.slice(-20).reduce((a, b) => a + b, 0) / Math.min(20, closes.length),
    spreadBps: snapshot.spreadBps, bookImbalance: bids + asks ? (bids - asks) / (bids + asks) : 0,
    definition: 'Closed 1h candles only; log returns; sample standard deviation per hour, not annualized; SMA last 20; imbalance (bidQty-askQty)/(bidQty+askQty) over top 20 levels.' };
}
export function positionSize(budget: string, entry: string, step: string): string { return normalizeDown(div(budget, entry), step); }
export function riskReward(entry: number, stop: number, target: number): number {
  if (![entry, stop, target].every(Number.isFinite) || entry <= stop || target <= entry) throw Error('INVALID_RISK_REWARD');
  return (target - entry) / (entry - stop);
}
// Signal uses yesterday's completed close and SMA; fill at NEXT candle open.
export function backtest(candles: MarketSnapshot['candles'], period: number, feeBps: number) {
  if (!Number.isInteger(period) || period < 2 || candles.length <= period + 1 || candles.length > 1000 || feeBps < 0 || feeBps > 100 || !Number.isFinite(feeBps)) throw Error('INVALID_BACKTEST');
  if (candles.some((c, i) => ![c.open, c.close].every(x => Number.isFinite(x) && x > 0) || i > 0 && c.openTime <= candles[i - 1].closeTime)) throw Error('INVALID_CANDLES');
  let cash = 1, units = 0, peak = 1, drawdown = 0, entryEquity = 1, wins = 0, trades = 0;
  const fee = feeBps / 10_000;
  for (let i = period; i < candles.length; i++) {
    const avg = candles.slice(i - period, i).reduce((a, c) => a + c.close, 0) / period;
    const buy = candles[i - 1].close > avg;
    if (buy && units === 0) { entryEquity = cash; units = cash * (1 - fee) / candles[i].open; cash = 0; }
    if (!buy && units > 0) { cash = units * candles[i].open * (1 - fee); units = 0; trades++; if (cash > entryEquity) wins++; }
    const equity = cash + units * candles[i].close; peak = Math.max(peak, equity); drawdown = Math.max(drawdown, 1 - equity / peak);
  }
  return { sampleSize: candles.length, trades, hitRate: trades ? wins / trades : null, totalReturn: cash + units * candles.at(-1)!.close - 1,
    drawdown, benchmark: candles.at(-1)!.close / candles[period].open - 1, feeBps,
    assumptions: 'Long-only SMA; previous closed candle signal, next open fill; two-sided fees; open position marked at last close; no slippage or liquidity model. Not evidence of future profitability.' };
}
