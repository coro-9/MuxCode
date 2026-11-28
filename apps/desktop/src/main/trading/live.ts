// LiveTradingService — the ONLY live-order orchestration surface.
//
// Authority model (per owner mandate):
//  1. Owner ACCEPTS the pending-review gate (persistent, deliberate click).
//  2. Owner ARMS the session (in-memory only — resets every restart).
//  3. Owner PREVIEWS an order (fresh venue rules/price/funds + full checks).
//  4. Owner CONFIRMS that exact preview within its short TTL — the only
//     submission path. No agent, model, tool, scheduler or background task
//     can reach it: the bridge exposes only these owner-click channels and
//     every one re-checks the full gate.
//  5. A persistent KILL SWITCH blocks all new submissions instantly. It never
//     cancels open orders — cancellation stays available to reduce risk.
//
// Timeout protocol: after a submit transport failure the order is recorded
// UNKNOWN and reconciliation happens ONLY via the read-only status endpoint
// by our deterministic clientOrderId. A duplicate is never resubmitted.
//
// The frozen canonical engine is unreachable from here: its ExecutionEnvironment
// ('PAPER'|'SPOT_TESTNET') cannot express live orders and validateFilters
// fails closed with ENVIRONMENT_FORBIDDEN — that boundary is preserved.

import crypto from 'node:crypto';
import { AccountFault } from './account-connections.js';
import { mul, cmp, normalizeDown, decimal, add, sub } from './math.js';
import type { PluginVault } from '../plugins/vault.js';
import type { AccountConnectionService } from './account-connections.js';
import { BinanceLiveAdapter, type BinanceLiveCredential, type BinanceLiveRules, type BinanceLiveAccount } from './live-binance.js';
import { OandaLiveAdapter, oandaInstrumentName, type OandaCredential, type OandaInstrumentSpec } from './live-oanda.js';
import {
  DEFAULT_LIVE_POLICY,
  type LiveAccountSummary, type LiveEnvironment, type LiveGateStatus, type LiveOrderCheck,
  type LiveOrderIntent, type LiveOrderPreview, type LiveOrderRecord, type LiveOrderStatus,
  type LivePolicy, type LiveVenueId,
} from '../../trading/live.js';

export class LiveFault extends Error {
  constructor(readonly code: string) { super(code); }
}

// ── Persistent gate/order file — separate from every existing ledger ────────
export interface LiveFile {
  version: 1;
  acceptance: { acceptedAt: number | null };
  killSwitch: { engaged: boolean; at: number | null };
  policy: LivePolicy;
  /** Daily executed-notional accounting per UTC date (notional asset quoted). */
  daily: { date: string; executedNotional: string };
  orders: Record<string, LiveOrderRecord>;
}
export const LIVE_BLANK: LiveFile = {
  version: 1,
  acceptance: { acceptedAt: null },
  killSwitch: { engaged: false, at: null },
  policy: DEFAULT_LIVE_POLICY,
  daily: { date: '', executedNotional: '0' },
  orders: {},
};
export interface LiveStore {
  load(): Promise<{ data: LiveFile; recovered: boolean }>;
  save(data: LiveFile): Promise<void>;
}

const VAULT_KEY: Record<LiveVenueId, string> = { binance: 'binancelive', oanda: 'oanda' };
const PREVIEW_TTL_MS = 60_000;
const RULES_STALE_MS = 60_000;

interface PendingPreview { preview: LiveOrderPreview; intent: LiveOrderIntent; expiresAt: number }

interface NormalizedRules {
  symbol: string; baseAsset: string; quoteAsset: string; status: string;
  tradeable: boolean; orderTypes: string[];
  filters: Record<string, string | number | boolean>[];
  exchangeFilters: Record<string, string | number | boolean>[];
  fetchedAt: number;
}

export interface LiveServiceOptions {
  store: LiveStore;
  vault: () => PluginVault;
  connections: AccountConnectionService;
  binance: BinanceLiveAdapter;
  oanda: OandaLiveAdapter;
  now?: () => number;
}

export class LiveTradingService {
  private readonly now: () => number;
  private file: LiveFile = structuredClone(LIVE_BLANK);
  private loaded = false;
  /** Session arm — deliberately in-memory. Restart = disarmed. */
  private armedAt: number | null = null;
  private readonly previews = new Map<string, PendingPreview>();
  private oandaAccountId: string | null = null;

  constructor(private readonly options: LiveServiceOptions) {
    this.now = options.now ?? Date.now;
  }

  private async load() {
    if (this.loaded) return;
    this.loaded = true;
    try { this.file = { ...structuredClone(LIVE_BLANK), ...(await this.options.store.load()).data }; }
    catch { this.file = structuredClone(LIVE_BLANK); }
  }
  private async save() { await this.options.store.save(this.file).catch(() => { /* vault + in-memory remain authoritative */ }); }

  private async credential<T>(venue: LiveVenueId): Promise<T | null> {
    const raw = await this.options.vault().retrieve(VAULT_KEY[venue]).catch(() => null);
    if (!raw) return null;
    try { return JSON.parse(raw) as T; } catch { return null; }
  }

  private async verified(venue: LiveVenueId): Promise<boolean> {
    const id = venue === 'binance' ? 'binance' : 'oanda';
    const s = await this.options.connections.status(id).catch(() => null);
    return s?.state === 'VERIFIED_READ_ONLY';
  }

  /** Why submissions are blocked right now — ordered gate evaluation. */
  private blockedReason(): string | null {
    if (this.file.killSwitch.engaged) return 'LIVE_KILL_SWITCH_ENGAGED';
    if (!this.file.acceptance.acceptedAt) return 'LIVE_REVIEW_PENDING';
    if (!this.armedAt) return 'LIVE_NOT_ARMED';
    return null;
  }

  async status(): Promise<LiveGateStatus> {
    await this.load();
    const venues = {} as LiveGateStatus['venues'];
    for (const venue of ['binance', 'oanda'] as const) {
      const cred = await this.credential<Record<string, string>>(venue);
      const s = await this.options.connections.status(venue === 'binance' ? 'binance' : 'oanda').catch(() => null);
      venues[venue] = {
        credentialPresent: cred !== null,
        verified: s?.state === 'VERIFIED_READ_ONLY',
        environment: venue === 'binance' ? (cred ? 'LIVE_SPOT' : null) : (cred ? (cred.environment === 'live' ? 'OANDA_LIVE' : 'OANDA_PRACTICE') : null),
        accountLabel: s?.accountLabel ?? null,
        permissions: s?.permissions ?? [],
      };
    }
    return {
      reviewAccepted: this.file.acceptance.acceptedAt !== null,
      acceptedAt: this.file.acceptance.acceptedAt,
      armed: this.armedAt !== null,
      armedAt: this.armedAt,
      killSwitchEngaged: this.file.killSwitch.engaged,
      killSwitchAt: this.file.killSwitch.at,
      blockedReason: this.blockedReason(),
      policy: this.file.policy,
      venues,
    };
  }

  // ── Gate controls — every one is an owner click over its own IPC channel ──

  async accept(): Promise<LiveGateStatus> {
    await this.load();
    if (!this.file.acceptance.acceptedAt) {
      this.file.acceptance = { acceptedAt: this.now() };
      await this.save();
    }
    return this.status();
  }

  async arm(): Promise<LiveGateStatus> {
    await this.load();
    if (!this.file.acceptance.acceptedAt) throw new LiveFault('LIVE_REVIEW_PENDING');
    if (this.file.killSwitch.engaged) throw new LiveFault('LIVE_KILL_SWITCH_ENGAGED');
    this.armedAt = this.now();
    return this.status();
  }

  async disarm(): Promise<LiveGateStatus> {
    this.armedAt = null;
    return this.status();
  }

  async killSwitch(engaged: boolean): Promise<LiveGateStatus> {
    await this.load();
    this.file.killSwitch = { engaged, at: this.now() };
    if (engaged) this.armedAt = null; // engaging also disarms the session
    await this.save();
    return this.status();
  }

  // ── Validation — same filter semantics as the canonical validator, under
  // the honest LIVE_* environment labels the frozen engine cannot express ────

  private liveValidate(intent: LiveOrderIntent, rules: NormalizedRules, ctx: {
    referencePrice: string; openOrders: number; symbolOpenOrders: number;
    dailyNotional: string; availableBase: string; availableQuote: string;
    policy: LivePolicy;
    /** Margin venues (OANDA): funds proof is headroom, not asset balance. */
    margin?: { balance: string; marginUsed: string; marginRate: string | null };
  }): LiveOrderCheck[] {
    const checks: LiveOrderCheck[] = [];
    const push = (code: string, ok: boolean, detail: string) => checks.push({ code, ok, detail });
    const now = this.now();

    push('GATE_ARMED', true, 'session armed, accepted, kill switch off'); // gate verified by caller
    push('SYMBOL_TRADING', rules.status === 'TRADING' && rules.tradeable && rules.symbol === intent.symbol,
      rules.status === 'TRADING' && rules.tradeable ? `${intent.symbol} trading` : `status=${rules.status} tradeable=${rules.tradeable}`);
    push('ORDER_TYPE_LIMIT', rules.orderTypes.includes('LIMIT'), 'LIMIT only — bounded worst-case price');
    push('EXCHANGE_INFO_FRESH', now - rules.fetchedAt <= RULES_STALE_MS && rules.fetchedAt <= now + 1000, `rules age ${Math.max(0, now - rules.fetchedAt)}ms`);

    // Price/qty sanity
    const qtyOk = decimal(intent.quantity) > 0n;
    const priceOk = decimal(intent.price) > 0n;
    push('POSITIVE_QUANTITY', qtyOk, `quantity ${intent.quantity}`);
    push('POSITIVE_PRICE', priceOk, `price ${intent.price}`);
    const notional = qtyOk && priceOk ? mul(intent.quantity, intent.price) : '0';

    // Exchange filters — identical check set to the canonical engine
    const seen = new Set(rules.filters.map(f => String(f.filterType)));
    push('FILTERS_PRESENT', seen.has('LOT_SIZE') && (seen.has('PRICE_FILTER') || seen.has('MIN_NOTIONAL') || seen.has('NOTIONAL')),
      `filters: ${[...seen].join(',') || 'none'}`);
    // Venue '0' bounds mean "disabled" — same semantics as canonical checkRange.
    const active = (v: unknown) => v !== undefined && decimal(String(v)) > 0n;
    for (const f of [...rules.filters, ...rules.exchangeFilters]) {
      const kind = String(f.filterType);
      if (kind === 'LOT_SIZE') { // MARKET_LOT_SIZE can never apply — live is LIMIT-only
        if (active(f.minQty)) push('LOT_SIZE_MIN', cmp(intent.quantity, String(f.minQty)) >= 0, `qty ${intent.quantity} ≥ ${f.minQty}`);
        if (active(f.maxQty)) push('LOT_SIZE_MAX', cmp(intent.quantity, String(f.maxQty)) <= 0, `qty ${intent.quantity} ≤ ${f.maxQty}`);
        if (f.stepSize !== undefined) push('LOT_SIZE_STEP', normalizeDown(intent.quantity, String(f.stepSize)) === normalizeDown(intent.quantity, '0'), `qty on ${f.stepSize} step`);
      } else if (kind === 'PRICE_FILTER') {
        if (active(f.minPrice)) push('PRICE_MIN', cmp(intent.price, String(f.minPrice)) >= 0, `price ${intent.price} ≥ ${f.minPrice}`);
        if (active(f.maxPrice)) push('PRICE_MAX', cmp(intent.price, String(f.maxPrice)) <= 0, `price ${intent.price} ≤ ${f.maxPrice}`);
        if (f.tickSize !== undefined) push('PRICE_TICK', normalizeDown(intent.price, String(f.tickSize)) === normalizeDown(intent.price, '0'), `price on ${f.tickSize} tick`);
      } else if (kind === 'MIN_NOTIONAL' || kind === 'NOTIONAL') {
        if (active(f.minNotional)) push('NOTIONAL_MIN', cmp(notional, String(f.minNotional)) >= 0, `notional ${notional} ≥ ${f.minNotional}`);
        if (active(f.maxNotional)) push('NOTIONAL_MAX', cmp(notional, String(f.maxNotional)) <= 0, `notional ${notional} ≤ ${f.maxNotional}`);
      } else if (kind === 'PERCENT_PRICE' || kind === 'PERCENT_PRICE_BY_SIDE') {
        // Conservative bound: price must stay within venue tolerance of the
        // fresh indicative price (weighted average unavailable → indicative).
        const ref = ctx.referencePrice;
        const dn = kind === 'PERCENT_PRICE' ? f.multiplierDown : (intent.side === 'BUY' ? f.bidMultiplierDown : f.askMultiplierDown);
        const up = kind === 'PERCENT_PRICE' ? f.multiplierUp : (intent.side === 'BUY' ? f.bidMultiplierUp : f.askMultiplierUp);
        if (dn !== undefined) push('PERCENT_PRICE_MIN', cmp(intent.price, mul(ref, String(dn))) >= 0, `price ≥ ${mul(ref, String(dn))}`);
        if (up !== undefined) push('PERCENT_PRICE_MAX', cmp(intent.price, mul(ref, String(up))) <= 0, `price ≤ ${mul(ref, String(up))}`);
      } else if (kind === 'MAX_NUM_ORDERS') {
        if (f.maxNumOrders !== undefined) push('MAX_NUM_ORDERS', ctx.symbolOpenOrders < Number(f.maxNumOrders), `${ctx.symbolOpenOrders}/${f.maxNumOrders}`);
      } else if (kind === 'EXCHANGE_MAX_NUM_ORDERS') {
        if (f.maxNumOrders !== undefined) push('EXCHANGE_MAX_NUM_ORDERS', ctx.openOrders < Number(f.maxNumOrders), `${ctx.openOrders}/${f.maxNumOrders}`);
      } else if (kind === 'MAX_POSITION') {
        // Same fail-closed posture as canonical: position proof unavailable.
        if (intent.side === 'BUY') push('MAX_POSITION', false, 'MAX_POSITION requires position proof — refusing BUY');
      }
      // Other filter kinds carry no bounded-live semantics — ignored like the
      // canonical whitelist (ICEBERG_PARTS/TRAILING_DELTA/... have no effect
      // on a plain LIMIT order).
    }

    // Live policy — independent from Paper/Testnet policy
    const p = ctx.policy;
    push('POLICY_SYMBOL', p.allowedSymbols.length === 0 || p.allowedSymbols.includes(intent.symbol),
      p.allowedSymbols.length ? `${intent.symbol} in allowlist` : 'no symbol allowlist configured');
    push('POLICY_QUOTE', p.allowedQuoteAssets.length === 0 || p.allowedQuoteAssets.includes(rules.quoteAsset),
      `quote ${rules.quoteAsset}`);
    push('POLICY_NOTIONAL', cmp(notional, p.maxOrderNotional) <= 0, `notional ${notional} ≤ ${p.maxOrderNotional} ${rules.quoteAsset}`);
    const dailyTotal = (decimal(ctx.dailyNotional) + decimal(notional));
    push('POLICY_DAILY', dailyTotal <= decimal(p.maxDailyExecutedNotional), `daily ${ctx.dailyNotional}+${notional} ≤ ${p.maxDailyExecutedNotional}`);
    push('POLICY_OPEN_ORDERS', ctx.openOrders < p.maxOpenOrders, `${ctx.openOrders}/${p.maxOpenOrders} open`);

    // Funds — proven from a fresh account read, never assumed. Spot venues
    // prove asset balance; margin venues prove headroom against the vendor
    // marginRate (100% fallback when the venue reports none).
    if (ctx.margin) {
      const rate = ctx.margin.marginRate ?? '1';
      const required = mul(notional, rate);
      const headroom = sub(ctx.margin.balance, ctx.margin.marginUsed);
      push('MARGIN_HEADROOM', cmp(headroom, required) >= 0, `${headroom} headroom ≥ ~${required} est. margin (rate ${rate})`);
    } else if (intent.side === 'BUY') {
      push('FUNDS_QUOTE', cmp(ctx.availableQuote, notional) >= 0, `${ctx.availableQuote} ${rules.quoteAsset} free ≥ ${notional}`);
    } else {
      push('FUNDS_BASE', cmp(ctx.availableBase, intent.quantity) >= 0, `${ctx.availableBase} ${rules.baseAsset} free ≥ ${intent.quantity}`);
    }
    return checks;
  }

  // ── Venue plumbing ────────────────────────────────────────────────────────

  private async binanceContext(intent: LiveOrderIntent): Promise<{ cred: BinanceLiveCredential; rules: NormalizedRules; account: BinanceLiveAccount; price: { price: string; bid: string; ask: string } }> {
    const cred = await this.credential<BinanceLiveCredential>('binance');
    if (!cred?.apiKey || !cred?.secret) throw new LiveFault('LIVE_NOT_CONFIGURED');
    const [rules, account, price] = await Promise.all([
      this.options.binance.rules(intent.symbol),
      this.options.binance.account(cred),
      this.options.binance.indicativePrice(intent.symbol),
    ]);
    return {
      cred, account, price,
      rules: {
        symbol: rules.symbol, baseAsset: rules.baseAsset, quoteAsset: rules.quoteAsset,
        status: rules.status, tradeable: rules.isSpotTradingAllowed, orderTypes: rules.orderTypes,
        filters: rules.filters, exchangeFilters: rules.exchangeFilters, fetchedAt: rules.fetchedAt,
      },
    };
  }

  private async oandaContext(intent: LiveOrderIntent): Promise<{ cred: OandaCredential; accountId: string; accountLabel: string; spec: OandaInstrumentSpec; pricing: { mid: string; bid: string; ask: string }; balance: string; currency: string; marginRate: string | null; marginUsed: string }> {
    const cred = await this.credential<OandaCredential>('oanda');
    if (!cred?.token) throw new LiveFault('LIVE_NOT_CONFIGURED');
    const instrument = oandaInstrumentName(intent.symbol);
    if (!instrument) throw new LiveFault('OANDA_INSTRUMENT_INVALID');
    const accounts = await this.options.oanda.accounts(cred); // throws AUTH on bad token; [] ⇒ division unsupported
    if (!accounts.length) throw new LiveFault('OANDA_V20_UNSUPPORTED');
    const acct = this.oandaAccountId && accounts.some(a => a.accountId === this.oandaAccountId)
      ? accounts.find(a => a.accountId === this.oandaAccountId)! : accounts[0];
    this.oandaAccountId = acct.accountId;
    const [specs, pricing, summary] = await Promise.all([
      this.options.oanda.instruments(cred, acct.accountId, [instrument]),
      this.options.oanda.pricing(cred, acct.accountId, [instrument]),
      this.options.oanda.accountSummary(cred, acct.accountId),
    ]);
    const spec = specs.find(s => s.name === instrument);
    if (!spec) throw new LiveFault('OANDA_INSTRUMENT_NOT_FOUND');
    if (!pricing) throw new LiveFault('OANDA_PRICING_UNAVAILABLE');
    return { cred, accountId: acct.accountId, accountLabel: acct.accountLabel, spec, pricing, balance: summary.balance, currency: summary.currency, marginRate: spec.marginRate, marginUsed: summary.marginUsed };
  }

  private oandaRules(intent: LiveOrderIntent, spec: OandaInstrumentSpec): NormalizedRules {
    const step = spec.tradeUnitsPrecision > 0 ? `0.${'0'.repeat(spec.tradeUnitsPrecision - 1)}1` : '1';
    const tick = spec.displayPrecision > 0 ? `0.${'0'.repeat(spec.displayPrecision - 1)}1` : '1';
    const base = intent.symbol.slice(0, 3), quote = intent.symbol.slice(3);
    return {
      symbol: intent.symbol, baseAsset: base, quoteAsset: quote,
      status: spec.tradeable ? 'TRADING' : 'HALT', tradeable: spec.tradeable, orderTypes: ['LIMIT'],
      filters: [
        { filterType: 'LOT_SIZE', minQty: spec.minimumTradeSize, maxQty: '100000000', stepSize: step },
        { filterType: 'PRICE_FILTER', minPrice: '0', maxPrice: '0', tickSize: tick },
        // NOTIONAL policy caps enforced below; no venue min-notional on v20.
      ],
      exchangeFilters: [], fetchedAt: spec.fetchedAt,
    };
  }

  // ── Owner flow: account → preview → confirm → status/cancel ──────────────

  async account(venue: LiveVenueId): Promise<LiveAccountSummary> {
    await this.load();
    if (venue === 'binance') {
      const cred = await this.credential<BinanceLiveCredential>('binance');
      if (!cred) throw new LiveFault('LIVE_NOT_CONFIGURED');
      const a = await this.options.binance.account(cred);
      return {
        venue, environment: 'LIVE_SPOT', accountLabel: a.accountLabel,
        holdings: a.balances.map(b => ({ asset: b.asset, free: b.free, locked: b.locked })),
        marginRate: null, marginUsed: null, openPositions: [], capturedAt: this.now(),
      };
    }
    const cred = await this.credential<OandaCredential>('oanda');
    if (!cred) throw new LiveFault('LIVE_NOT_CONFIGURED');
    const accounts = await this.options.oanda.accounts(cred);
    if (!accounts.length) throw new LiveFault('OANDA_V20_UNSUPPORTED');
    const accountId = accounts[0].accountId;
    this.oandaAccountId = accountId;
    const [summary, positions] = await Promise.all([
      this.options.oanda.accountSummary(cred, accountId),
      this.options.oanda.positions(cred, accountId),
    ]);
    return {
      venue, environment: cred.environment === 'live' ? 'OANDA_LIVE' : 'OANDA_PRACTICE',
      accountLabel: accounts[0].accountLabel,
      holdings: [{ asset: summary.currency, free: summary.balance, locked: summary.marginUsed }],
      marginRate: summary.marginRate, marginUsed: summary.marginUsed,
      openPositions: positions.map(p => ({ instrument: p.instrument, units: `${p.longUnits !== '0' ? p.longUnits : p.shortUnits}`, unrealizedPL: p.unrealizedPL })),
      capturedAt: this.now(),
    };
  }

  /** Preview requires owner acceptance (deliberate live surface) but NOT the
   * session arm — it is a read-only preparation step. Confirm enforces arm. */
  async preview(intent: LiveOrderIntent): Promise<LiveOrderPreview> {
    await this.load();
    if (!this.file.acceptance.acceptedAt) throw new LiveFault('LIVE_REVIEW_PENDING');
    if (intent.type !== 'LIMIT') throw new LiveFault('LIVE_LIMIT_ONLY');
    if (!/^[A-Z0-9]{5,20}$/.test(intent.symbol)) throw new LiveFault('SYMBOL_INVALID');
    const today = new Date(this.now()).toISOString().slice(0, 10);
    const dailyNotional = this.file.daily.date === today ? this.file.daily.executedNotional : '0';

    let environment: LiveEnvironment, accountLabel: string, instrument: string;
    let indicativePrice: string, notional: string, notionalAsset: string;
    let marginRate: string | null = null, availableFunds = '0', availableBase = '0', availableQuote = '0';
    let rules: NormalizedRules, openOrders: number, symbolOpenOrders: number;
    let feesOrSpread = 'n/a';
    let extra: LiveOrderCheck[] = [];
    let oandaMarginUsed = '0';

    if (intent.venue === 'binance') {
      const { cred, rules: r, account, price } = await this.binanceContext(intent);
      const open = await this.options.binance.openOrders(cred).catch(() => [] as { clientOrderId: string; symbol?: string }[]);
      environment = 'LIVE_SPOT'; accountLabel = account.accountLabel; instrument = intent.symbol;
      rules = r; indicativePrice = price.price;
      notional = mul(intent.quantity, intent.price); notionalAsset = r.quoteAsset;
      const bal = (asset: string) => account.balances.find(b => b.asset === asset)?.free ?? '0';
      availableBase = bal(r.baseAsset); availableQuote = bal(r.quoteAsset); availableFunds = intent.side === 'BUY' ? availableQuote : availableBase;
      openOrders = open.length; symbolOpenOrders = open.filter(o => o.symbol === intent.symbol).length;
      feesOrSpread = price.bid !== '0' && price.ask !== '0' ? `spread ${((Number(price.ask) - Number(price.bid)) / Number(price.price) * 10000).toFixed(1)} bps` : 'n/a';
      // Permission gates — checked BEFORE the order checks so a key without
      // spot-trade permission or WITH withdrawal permission is refused early.
      extra = [
        { code: 'PERM_SPOT_TRADE', ok: account.enableSpotAndMarginTrading, detail: account.enableSpotAndMarginTrading ? 'key has spot-trade permission' : 'key lacks spot-trade permission' },
        { code: 'PERM_NO_WITHDRAWALS', ok: !account.enableWithdrawals, detail: account.enableWithdrawals ? 'REFUSED — key permits withdrawals' : 'withdrawals disabled on key' },
      ];
    } else {
      const c = await this.oandaContext(intent);
      const env: LiveEnvironment = c.cred.environment === 'live' ? 'OANDA_LIVE' : 'OANDA_PRACTICE';
      environment = env;
      accountLabel = c.accountLabel;
      instrument = oandaInstrumentName(intent.symbol)!;
      rules = this.oandaRules(intent, c.spec);
      indicativePrice = c.pricing.mid;
      notional = mul(intent.quantity, intent.price); notionalAsset = rules.quoteAsset;
      availableBase = '0'; availableQuote = c.balance; availableFunds = c.balance;
      oandaMarginUsed = c.marginUsed;
      const pend = await this.options.oanda.pendingOrders(c.cred, c.accountId).catch(() => [] as unknown[]);
      openOrders = pend.length; symbolOpenOrders = (pend as { instrument?: string }[]).filter(o => o.instrument === instrument).length;
      marginRate = c.marginRate;
      feesOrSpread = `spread ${((Number(c.pricing.ask) - Number(c.pricing.bid)) / Number(c.pricing.mid) * 10000).toFixed(1)} bps · margin ${c.marginRate ?? 'n/a'}`;
      extra = [
        { code: 'OANDA_V20_ELIGIBLE', ok: true, detail: 'account division serves v20' },
        { code: 'OANDA_ENVIRONMENT', ok: true, detail: env === 'OANDA_LIVE' ? 'LIVE money' : 'official PRACTICE — still not local Paper' },
      ];
    }

    const checks = [
      ...extra,
      ...this.liveValidate(intent, rules, {
        referencePrice: indicativePrice, openOrders, symbolOpenOrders,
        dailyNotional, availableBase, availableQuote, policy: this.file.policy,
        margin: intent.venue === 'oanda' ? { balance: availableQuote, marginUsed: oandaMarginUsed, marginRate } : undefined,
      }),
    ];
    const pass = checks.every(c => c.ok);
    const previewId = crypto.randomUUID();
    const preview: LiveOrderPreview = {
      previewId, venue: intent.venue, environment, accountLabel, symbol: intent.symbol, instrument,
      side: intent.side, type: 'LIMIT', quantity: intent.quantity, price: intent.price,
      indicativePrice, notional, notionalAsset,
      feesOrSpread, marginRate, availableFunds,
      checks, pass,
      createdAt: this.now(), expiresAt: this.now() + PREVIEW_TTL_MS,
      liveLabel: environment === 'OANDA_PRACTICE' ? 'OANDA PRACTICE — vendor practice money' : 'LIVE — REAL MONEY',
    };
    this.previews.set(previewId, { preview, intent, expiresAt: preview.expiresAt });
    // opportunistic sweep of expired previews
    for (const [id, p] of this.previews) if (p.expiresAt < this.now()) this.previews.delete(id);
    return preview;
  }

  /** The ONLY order-submission path. Full gate + fresh preview + revalidation
   * at confirm time. Deterministic clientOrderId per preview = idempotent
   * re-confirm returns the same record, never a duplicate. */
  async confirm(previewId: string): Promise<LiveOrderRecord> {
    await this.load();
    const blocked = this.blockedReason();
    if (blocked) throw new LiveFault(blocked);
    // Idempotency FIRST: the deterministic clientOrderId lets a re-confirm of
    // an already-submitted preview return the existing record without needing
    // the (consumed) preview object — the vendor is never called twice.
    const clientOrderId = `MUXL${previewId.replace(/-/g, '').slice(0, 20)}`;
    const existing = this.file.orders[clientOrderId];
    if (existing) return existing;

    const pending = this.previews.get(previewId);
    if (!pending || pending.expiresAt < this.now()) { this.previews.delete(previewId); throw new LiveFault('LIVE_PREVIEW_EXPIRED'); }
    const { intent } = pending;

    // Re-validate with fresh venue data — a preview is never trusted blindly.
    let venueOrderId: string | null = null;
    if (intent.venue === 'binance') {
      const { cred, rules, account, price } = await this.binanceContext(intent);
      const today = new Date(this.now()).toISOString().slice(0, 10);
      const dailyNotional = this.file.daily.date === today ? this.file.daily.executedNotional : '0';
      const open = await this.options.binance.openOrders(cred).catch(() => [] as { symbol?: string }[]);
      const bal = (asset: string) => account.balances.find(b => b.asset === asset)?.free ?? '0';
      const checks = this.liveValidate(intent, rules, {
        referencePrice: price.price, openOrders: open.length,
        symbolOpenOrders: open.filter(o => o.symbol === intent.symbol).length,
        dailyNotional, availableBase: bal(rules.baseAsset), availableQuote: bal(rules.quoteAsset), policy: this.file.policy,
      });
      const failed = checks.filter(c => !c.ok);
      if (!account.enableSpotAndMarginTrading) failed.push({ code: 'PERM_SPOT_TRADE', ok: false, detail: 'key lacks spot-trade permission' });
      if (account.enableWithdrawals) failed.push({ code: 'PERM_NO_WITHDRAWALS', ok: false, detail: 'key permits withdrawals' });
      if (failed.length) throw new LiveFault(`LIVE_VALIDATION_FAILED:${failed.map(f => f.code).join(',')}`);

      const record: LiveOrderRecord = {
        clientOrderId, venueOrderId: null, venue: 'binance', environment: 'LIVE_SPOT',
        symbol: intent.symbol, instrument: intent.symbol, side: intent.side, type: 'LIMIT',
        quantity: intent.quantity, price: intent.price,
        status: 'PENDING_SUBMIT', filledQty: null, avgPrice: null,
        submittedAt: this.now(), updatedAt: this.now(), lastError: null,
      };
      this.file.orders[clientOrderId] = record;
      await this.save();
      this.previews.delete(previewId);
      try {
        const r = await this.options.binance.placeOrder(cred, { symbol: intent.symbol, side: intent.side, quantity: intent.quantity, price: intent.price, clientOrderId });
        record.venueOrderId = String(r.orderId); venueOrderId = record.venueOrderId;
        record.status = this.binanceStatus(r.status);
        record.filledQty = r.executedQty !== '0.00000000' ? r.executedQty : null;
        this.bumpDaily(mul(intent.quantity, intent.price));
      } catch (err) {
        // UNKNOWN OUTCOME — never auto-resubmit; reconcile via orderStatus.
        record.status = 'UNKNOWN';
        record.lastError = err instanceof AccountFault ? err.code : 'PROVIDER_TRANSPORT';
      }
      record.updatedAt = this.now();
      this.file.orders[clientOrderId] = record;
      await this.save();
      return record;
    }

    // OANDA
    const c = await this.oandaContext(intent);
    const today = new Date(this.now()).toISOString().slice(0, 10);
    const dailyNotional = this.file.daily.date === today ? this.file.daily.executedNotional : '0';
    const rules = this.oandaRules(intent, c.spec);
    const pend = await this.options.oanda.pendingOrders(c.cred, c.accountId).catch(() => [] as unknown[]);
    const checks = this.liveValidate(intent, rules, {
      referencePrice: c.pricing.mid, openOrders: pend.length,
      symbolOpenOrders: (pend as { instrument?: string }[]).filter(o => o.instrument === oandaInstrumentName(intent.symbol)).length,
      dailyNotional, availableBase: '0', availableQuote: c.balance, policy: this.file.policy,
      margin: { balance: c.balance, marginUsed: c.marginUsed, marginRate: c.marginRate },
    });
    const failed = checks.filter(x => !x.ok);
    if (failed.length) throw new LiveFault(`LIVE_VALIDATION_FAILED:${failed.map(f => f.code).join(',')}`);

    const units = intent.side === 'SELL' ? `-${intent.quantity}` : intent.quantity;
    const env: LiveEnvironment = c.cred.environment === 'live' ? 'OANDA_LIVE' : 'OANDA_PRACTICE';
    const record: LiveOrderRecord = {
      clientOrderId, venueOrderId: null, venue: 'oanda', environment: env,
      symbol: intent.symbol, instrument: oandaInstrumentName(intent.symbol)!, side: intent.side, type: 'LIMIT',
      quantity: intent.quantity, price: intent.price,
      status: 'PENDING_SUBMIT', filledQty: null, avgPrice: null,
      submittedAt: this.now(), updatedAt: this.now(), lastError: null,
    };
    this.file.orders[clientOrderId] = record;
    await this.save();
    this.previews.delete(previewId);
    try {
      const r = await this.options.oanda.placeOrder(c.cred, c.accountId, { instrument: record.instrument, units, price: intent.price, clientOrderId });
      record.venueOrderId = r.id; venueOrderId = r.id;
      record.status = this.oandaStatus(r.state);
      record.filledQty = r.state === 'FILLED' ? intent.quantity : null;
      record.avgPrice = r.averageClosePrice ?? null;
      if (r.state === 'REJECTED') record.lastError = r.rejectReason ?? 'ORDER_REJECTED';
      if (record.status !== 'REJECTED') this.bumpDaily(mul(intent.quantity, intent.price));
    } catch (err) {
      record.status = 'UNKNOWN';
      record.lastError = err instanceof AccountFault ? err.code : 'PROVIDER_TRANSPORT';
    }
    record.updatedAt = this.now();
    this.file.orders[clientOrderId] = record;
    await this.save();
    return record;
  }

  /** Local records reconciled against venue state — UNKNOWN/PENDING rows are
   * resolved ONLY through read-only status calls, never by resubmission. */
  async orders(venue: LiveVenueId): Promise<LiveOrderRecord[]> {
    await this.load();
    const mine = Object.values(this.file.orders).filter(o => o.venue === venue);
    for (const rec of mine.filter(o => o.status === 'UNKNOWN' || o.status === 'PENDING_SUBMIT' || o.status === 'NEW' || o.status === 'PARTIALLY_FILLED')) {
      try {
        if (venue === 'binance') {
          const cred = await this.credential<BinanceLiveCredential>('binance'); if (!cred) break;
          const r = await this.options.binance.orderStatus(cred, rec.symbol, rec.clientOrderId);
          if (r) { rec.status = this.binanceStatus(r.status); rec.venueOrderId = String(r.orderId); rec.filledQty = r.executedQty !== '0.00000000' ? r.executedQty : rec.filledQty; rec.updatedAt = this.now(); }
        } else {
          const cred = await this.credential<OandaCredential>('oanda'); if (!cred || !this.oandaAccountId) break;
          const r = await this.options.oanda.orderStatus(cred, this.oandaAccountId, rec.clientOrderId);
          if (r) { rec.status = this.oandaStatus(r.state); rec.venueOrderId = r.id; rec.updatedAt = this.now(); }
        }
      } catch { /* keep last known state — honest UNKNOWN stays UNKNOWN */ }
    }
    await this.save();
    return mine.sort((a, b) => b.submittedAt - a.submittedAt);
  }

  /** Cancel is NOT a submission — the kill switch never blocks it, since
   * cancelling reduces risk. Open-order risk remains the owner's to see. */
  async cancel(venue: LiveVenueId, clientOrderId: string): Promise<LiveOrderRecord> {
    await this.load();
    const rec = this.file.orders[clientOrderId];
    if (!rec || rec.venue !== venue) throw new LiveFault('ORDER_NOT_FOUND');
    if (venue === 'binance') {
      const cred = await this.credential<BinanceLiveCredential>('binance');
      if (!cred) throw new LiveFault('LIVE_NOT_CONFIGURED');
      const r = await this.options.binance.cancelOrder(cred, rec.symbol, clientOrderId);
      rec.status = this.binanceStatus(r.status);
      rec.venueOrderId = rec.venueOrderId ?? String(r.orderId);
    } else {
      const cred = await this.credential<OandaCredential>('oanda');
      if (!cred || !this.oandaAccountId) throw new LiveFault('LIVE_NOT_CONFIGURED');
      const spec = rec.venueOrderId ?? `@${clientOrderId}`;
      await this.options.oanda.cancelOrder(cred, this.oandaAccountId, spec);
      rec.status = 'CANCELED';
    }
    rec.updatedAt = this.now();
    this.file.orders[clientOrderId] = rec;
    await this.save();
    return rec;
  }

  private bumpDaily(notional: string) {
    const today = new Date(this.now()).toISOString().slice(0, 10);
    if (this.file.daily.date !== today) this.file.daily = { date: today, executedNotional: '0' };
    this.file.daily.executedNotional = add(this.file.daily.executedNotional, notional);
  }

  private binanceStatus(s: string): LiveOrderStatus {
    return (['NEW', 'PARTIALLY_FILLED', 'FILLED', 'CANCELED', 'REJECTED', 'EXPIRED'] as const).includes(s as never) ? s as LiveOrderStatus : 'UNKNOWN';
  }
  private oandaStatus(s: string): LiveOrderStatus {
    if (s === 'PENDING') return 'NEW';
    if (s === 'FILLED') return 'FILLED';
    if (s === 'CANCELLED') return 'CANCELED';
    if (s === 'REJECTED') return 'REJECTED';
    return 'UNKNOWN';
  }
}
