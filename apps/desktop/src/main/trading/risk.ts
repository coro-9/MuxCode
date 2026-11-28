import { z } from 'zod';
import type { EvidencePacket, MarketSnapshot, QuantPacket, RiskPolicy, SymbolRules, TradeIntent } from '../../trading/contracts.js';
import { cmp, decimal, mul, normalizeDown } from './math.js';
import { tradingVenueIdentity } from '../../trading/venues.js';

const amount = z.string().regex(/^\d{1,24}(?:\.\d{1,18})?$/).refine(s => decimal(s) > 0n);
const text = z.string().trim().min(1).max(4000);
const time = z.number().int().positive();
// Native strict JSON schemas represent an omitted field as null. Preserve the
// existing domain value (optional positive string); LIMIT validation below
// still rejects an absent price, while MARKET valuation uses the host quote.
export const intentSchema = z.object({ symbol: z.string().regex(/^[A-Z0-9]{5,20}$/), side: z.enum(['BUY', 'SELL']), type: z.enum(['LIMIT', 'MARKET']), quantity: amount, price: amount.nullable().optional().transform(value => value ?? undefined) }).strict();
export const policySchema = z.object({ maxOrderNotional: amount, maxDailyExecutedNotional: amount, maxOpenOrders: z.number().int().min(1).max(20),
  allowedSymbols: z.array(z.string().regex(/^[A-Z0-9]{5,20}$/)).max(100), allowedQuoteAssets: z.array(z.string().regex(/^[A-Z0-9]{2,12}$/)).min(1).max(20),
  orderTypes: z.array(z.enum(['LIMIT', 'MARKET'])).min(1).max(2), humanApprovalRequired: z.literal(true),
  marketMaxAgeMs: z.number().int().min(1000).max(60_000), sourceMaxAgeMs: z.number().int().min(60_000).max(7 * 86400_000) }).strict();
export const evidenceSchema = z.object({ generatedAt: time, symbol: text, snapshotId: text, horizon: text,
  sources: z.array(z.object({ url: z.string().url().max(2000), title: text, publishedAt: time.nullable(), retrievedAt: time,
    kind: z.enum(['recent', 'background']), primary: z.boolean(), claim: text }).strict()).max(30),
  catalysts: z.array(z.object({ fact: text, sourceUrls: z.array(z.string().url()).max(10) }).strict()).max(20),
  contradictoryEvidence: z.array(text).max(20), uncertainty: z.array(text).min(1).max(20), thesis: text,
  invalidation: text, entryLogic: text, exitLogic: text, riskNotes: z.array(text).min(1).max(20) }).strict();
export const reviewSchema = z.object({ verdict: z.enum(['PASS', 'CHALLENGE', 'REJECT']), reasons: z.array(text).min(1), evidenceSnapshotId: text, intent: intentSchema.nullable() }).strict();
export const decisionSchema = z.object({ verdict: z.enum(['WAIT', 'NO_TRADE', 'PAPER_TRADE_REQUEST', 'TESTNET_TRADE_REQUEST']), reason: text, intent: intentSchema.nullable() }).strict();
export function parsePacket<T>(s: string, schema: z.ZodType<T>): T {
  return schema.parse(JSON.parse(s.trim().replace(/^```(?:json)?\s*/i, '').replace(/\s*```$/, '')));
}

export function researchGate(e: EvidencePacket, snapshot: MarketSnapshot, q: QuantPacket, policy: RiskPolicy, now: number, expectedVenueId?: string): string[] {
  const errors: string[] = [];
  if (!evidenceSchema.safeParse(e).success) return ['EVIDENCE_PACKET_INVALID'];
  if (!Number.isFinite(snapshot.capturedAt) || now - snapshot.capturedAt > policy.marketMaxAgeMs || snapshot.capturedAt > now + 1000) errors.push('STALE_MARKET');
  // Legacy snapshots used a display code; new packets carry the selected
  // adapter identity. Venue eligibility belongs to the host registry.
  const snapshotVenueId = tradingVenueIdentity(snapshot.venueId, snapshot.venue);
  if (snapshot.researchMarket !== 'LIVE_PUBLIC' || !snapshot.venue || expectedVenueId !== undefined && snapshotVenueId !== expectedVenueId || e.symbol !== snapshot.symbol || e.snapshotId !== snapshot.id || q?.snapshotId !== snapshot.id) errors.push('PACKET_BINDING_MISMATCH');
  if (e.generatedAt > now + 1000 || e.generatedAt < snapshot.capturedAt) errors.push('EVIDENCE_TIME_INVALID');
  const eligible = e.sources.filter(s => {
    const u = new URL(s.url);
    return u.protocol === 'https:' && !u.username && !u.password && s.retrievedAt <= now + 1000 && s.retrievedAt >= snapshot.capturedAt &&
      s.kind === 'recent' && s.publishedAt !== null && s.publishedAt <= now + 1000 && now - s.publishedAt <= policy.sourceMaxAgeMs;
  });
  const domain = (s: { url: string }) => new URL(s.url).hostname.replace(/^www\./, '').split('.').slice(-2).join('.');
  if (new Set(eligible.map(domain)).size < 2) errors.push('INDEPENDENT_RECENT_SOURCES_INSUFFICIENT');
  if (!eligible.some(s => s.primary)) errors.push('PRIMARY_SOURCE_MISSING');
  for (const claim of e.catalysts) {
    const cited = eligible.filter(s => claim.sourceUrls.includes(s.url));
    if (new Set(cited.map(domain)).size < 2) errors.push('UNSOURCED_OR_SINGLE_SOURCE_CATALYST');
  }
  return [...new Set(errors)];
}

export interface FilterContext {
  now: number; referencePrice: string; openOrders: number; symbolOpenOrders: number;
  // Exact execution venue weighted-average price and window, fetched by host.
  weightedAverage?: { price: string; mins: number };
}
export function validateFilters(intent: TradeIntent, rules: SymbolRules, ctx: FilterContext): string[] {
  const errors: string[] = [];
  if (!intentSchema.safeParse(intent).success) return ['INVALID_ORDER'];
  if (rules.environment !== 'PAPER' && rules.environment !== 'SPOT_TESTNET') return ['ENVIRONMENT_FORBIDDEN'];
  if (rules.status !== 'TRADING' || !rules.isSpotTradingAllowed || rules.symbol !== intent.symbol) errors.push('SYMBOL_NOT_TRADING');
  if (!rules.orderTypes.includes(intent.type)) errors.push('UNSUPPORTED_ORDER_TYPE');
  if (ctx.now - rules.fetchedAt > 60_000 || rules.fetchedAt > ctx.now + 1000) errors.push('STALE_EXCHANGE_INFO');
  if (intent.type === 'LIMIT' && !intent.price) errors.push('LIMIT_PRICE_REQUIRED');
  const price = intent.price ?? ctx.referencePrice;
  const checkRange = (v: string, lo: unknown, hi: unknown, tag: string) => {
    if (lo !== undefined && decimal(String(lo)) > 0n && cmp(v, String(lo)) < 0) errors.push(`${tag}_MIN`);
    if (hi !== undefined && decimal(String(hi)) > 0n && cmp(v, String(hi)) > 0) errors.push(`${tag}_MAX`);
  };
  const average = (mins: unknown): string | null => {
    if (Number(mins) === 0) return ctx.referencePrice;
    if (ctx.weightedAverage?.mins === Number(mins)) return ctx.weightedAverage.price;
    errors.push('FILTER_AVERAGE_UNAVAILABLE'); return null;
  };
  if (!rules.filters.some(f => f.filterType === 'LOT_SIZE') || !rules.filters.some(f => f.filterType === 'PRICE_FILTER')) errors.push('SYMBOL_FILTERS_INCOMPLETE');
  for (const f of [...rules.filters, ...rules.exchangeFilters]) {
    const kind = String(f.filterType);
    if (kind === 'LOT_SIZE' || kind === 'MARKET_LOT_SIZE' && intent.type === 'MARKET') {
      checkRange(intent.quantity, f.minQty, f.maxQty, kind);
      if (normalizeDown(intent.quantity, String(f.stepSize)) !== normalizeDown(intent.quantity, '0')) errors.push(`${kind}_STEP`);
    } else if (kind === 'PRICE_FILTER' && intent.type === 'LIMIT') {
      checkRange(price, f.minPrice, f.maxPrice, kind);
      if (normalizeDown(price, String(f.tickSize)) !== normalizeDown(price, '0')) errors.push('PRICE_FILTER_TICK');
    } else if (kind === 'MIN_NOTIONAL' || kind === 'NOTIONAL') {
      const minApplies = intent.type !== 'MARKET' || (kind === 'MIN_NOTIONAL' ? f.applyToMarket === true : f.applyMinToMarket === true);
      const maxApplies = intent.type !== 'MARKET' || f.applyMaxToMarket === true;
      const valuation = intent.type === 'MARKET' ? average(f.avgPriceMins) : price;
      if (valuation) checkRange(mul(intent.quantity, valuation), minApplies ? f.minNotional : undefined, maxApplies ? f.maxNotional : undefined, kind);
    } else if (kind === 'PERCENT_PRICE' || kind === 'PERCENT_PRICE_BY_SIDE') {
      if (intent.type !== 'LIMIT') continue;
      const avg = average(f.avgPriceMins);
      if (!avg) continue;
      const lower = kind === 'PERCENT_PRICE' ? f.multiplierDown : intent.side === 'BUY' ? f.bidMultiplierDown : f.askMultiplierDown;
      const upper = kind === 'PERCENT_PRICE' ? f.multiplierUp : intent.side === 'BUY' ? f.bidMultiplierUp : f.askMultiplierUp;
      checkRange(price, mul(avg, String(lower)), mul(avg, String(upper)), kind);
    } else if (kind === 'MAX_NUM_ORDERS' && ctx.symbolOpenOrders >= Number(f.maxNumOrders) || kind === 'EXCHANGE_MAX_NUM_ORDERS' && ctx.openOrders >= Number(f.maxNumOrders)) errors.push(kind);
    // Other order families are unavailable. MAX_POSITION needs balances;
    // fail closed until a venue can supply the full position calculation.
    else if (kind === 'MAX_POSITION' && intent.side === 'BUY') errors.push('MAX_POSITION_REQUIRES_POSITION_PROOF');
    else if (!['LOT_SIZE', 'MARKET_LOT_SIZE', 'PRICE_FILTER', 'MAX_NUM_ORDERS', 'EXCHANGE_MAX_NUM_ORDERS', 'MAX_POSITION', 'ICEBERG_PARTS', 'MAX_NUM_ALGO_ORDERS', 'MAX_NUM_ICEBERG_ORDERS', 'EXCHANGE_MAX_NUM_ALGO_ORDERS', 'EXCHANGE_MAX_NUM_ICEBERG_ORDERS', 'TRAILING_DELTA', 'MAX_NUM_ORDER_AMENDS', 'MAX_NUM_ORDER_LISTS', 'EXCHANGE_MAX_NUM_ORDER_LISTS'].includes(kind)) errors.push(`UNSUPPORTED_FILTER_${kind}`);
  }
  return [...new Set(errors)];
}

export class TradingRiskGate {
  check(intent: TradeIntent, rules: SymbolRules, policy: RiskPolicy, ctx: FilterContext & { dailyNotional: string }): string[] {
    if (!policySchema.safeParse(policy).success) return ['INVALID_RISK_POLICY'];
    const errors = validateFilters(intent, rules, ctx);
    if (!intentSchema.safeParse(intent).success) return errors;
    const notional = mul(intent.quantity, intent.price ?? ctx.referencePrice);
    if (cmp(notional, policy.maxOrderNotional) > 0) errors.push('MAX_ORDER_NOTIONAL');
    if (decimal(notional) + decimal(ctx.dailyNotional) > decimal(policy.maxDailyExecutedNotional)) errors.push('MAX_DAILY_EXECUTED_NOTIONAL');
    if (ctx.openOrders >= policy.maxOpenOrders) errors.push('MAX_OPEN_ORDERS');
    if (policy.allowedSymbols.length && !policy.allowedSymbols.includes(intent.symbol)) errors.push('SYMBOL_NOT_ALLOWED');
    if (!policy.allowedQuoteAssets.includes(rules.quoteAsset)) errors.push('QUOTE_ASSET_NOT_ALLOWED');
    if (!policy.orderTypes.includes(intent.type)) errors.push('ORDER_TYPE_NOT_ALLOWED');
    if (rules.environment === 'SPOT_TESTNET' && intent.type === 'MARKET') errors.push('TESTNET_MARKET_SPEND_UNBOUNDED');
    for (const f of rules.filters) if ((f.filterType === 'MIN_NOTIONAL' || f.filterType === 'NOTIONAL') && cmp(String(f.minNotional), policy.maxOrderNotional) > 0) errors.push('MIN_NOTIONAL_EXCEEDS_USER_CAP');
    return [...new Set(errors)];
  }
}
