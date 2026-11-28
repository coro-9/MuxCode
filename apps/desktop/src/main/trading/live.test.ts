import assert from 'node:assert/strict';
import test from 'node:test';
import { LiveTradingService, LIVE_BLANK, type LiveFile, type LiveStore } from './live.js';
import { registerTradingLive } from './live-ipc.js';
import { BinanceLiveAdapter } from './live-binance.js';
import { OandaLiveAdapter } from './live-oanda.js';
import type { AccountConnectionService } from './account-connections.js';
import type { PluginVault } from '../plugins/vault.js';
import { DEFAULT_LIVE_POLICY, type LiveOrderIntent } from '../../trading/live.js';

// All live-order tests run against fully mocked transports — no real
// credentials, no network, no real orders. The point is proving the gate,
// the validators, idempotency and the unknown-outcome protocol, not vendor
// access (that stays REQUIRES_OWNER until the owner supplies credentials).

function fakeVault(): PluginVault {
  const map = new Map<string, string>();
  return {
    store: async (k: string, v: string) => { map.set(k, v); },
    retrieve: async (k: string) => map.get(k) ?? null,
    remove: async (k: string) => { map.delete(k); },
    persistent: true,
  } as unknown as PluginVault;
}

function fakeStore(seed?: Partial<LiveFile>): { store: LiveStore; file: () => LiveFile } {
  let file = { ...structuredClone(LIVE_BLANK), ...seed };
  return {
    store: { load: async () => ({ data: structuredClone(file), recovered: false }), save: async (d) => { file = d; } },
    file: () => file,
  };
}

const VERIFIED_CONNECTIONS = {
  status: async (id: string) => ({
    providerId: id, state: 'VERIFIED_READ_ONLY', mode: 'live-readonly', accountLabel: `${id} account`,
    permissions: ['spot-trade'], configuredAt: 1, verifiedAt: 1, lastError: null,
    vaultPersistent: true, setupLinks: [], revokeHint: null, config: {},
  }),
} as unknown as AccountConnectionService;

// ── Binance fake transport — routes by URL+method ───────────────────────────
const BINANCE_RULES = {
  symbol: 'BTCUSDT', baseAsset: 'BTC', quoteAsset: 'USDT', status: 'TRADING',
  isSpotTradingAllowed: true, orderTypes: ['LIMIT', 'MARKET'],
  filters: [
    { filterType: 'PRICE_FILTER', minPrice: '0.01', maxPrice: '1000000', tickSize: '0.01' },
    { filterType: 'LOT_SIZE', minQty: '0.00001', maxQty: '9000', stepSize: '0.00001' },
    { filterType: 'NOTIONAL', minNotional: '5', maxNotional: '9000000', applyMinToMarket: true, avgPriceMins: 5 },
  ],
};

function binanceFetch(overrides: { account?: any; orderError?: 'timeout' | 'reject'; placed?: { count: number }; restrictions?: any } = {}) {
  const calls: string[] = [];
  const placed = overrides.placed ?? { count: 0 };
  const account = overrides.account ?? {
    accountType: 'SPOT',
    balances: [{ asset: 'BTC', free: '0.5', locked: '0' }, { asset: 'USDT', free: '10000', locked: '0' }],
  };
  const restrictions = overrides.restrictions ?? { canTrade: true, enableSpotAndMarginTrading: true, enableWithdrawals: false, enableReading: true, ipRestrict: true };
  const fetch = async (url: string | URL, init?: RequestInit): Promise<Response> => {
    const u = String(url);
    calls.push(`${init?.method ?? 'GET'} ${u}`);
    const json = (body: any, status = 200) => new Response(JSON.stringify(body), { status });
    if (u.includes('/api/v3/time')) return json({ serverTime: 1700000000000 });
    if (u.includes('/api/v3/exchangeInfo')) return json({ exchangeFilters: [], symbols: [BINANCE_RULES] });
    if (u.includes('/api/v3/ticker/price')) return json({ symbol: 'BTCUSDT', price: '60000' });
    if (u.includes('/api/v3/ticker/bookTicker')) return json({ bidPrice: '59999', askPrice: '60001' });
    if (u.includes('/sapi/v1/account/apiRestrictions')) return json(restrictions);
    if (u.includes('/api/v3/account')) return json(account);
    if (u.includes('/api/v3/openOrders')) return json([]);
    if (u.includes('/api/v3/order')) {
      const method = init?.method ?? 'GET';
      if (method === 'POST') {
        placed.count += 1;
        if (overrides.orderError === 'timeout') { const e = new Error('aborted'); e.name = 'TimeoutError'; throw e; }
        if (overrides.orderError === 'reject') return json({ code: -1013, msg: 'Filter failure: NOTIONAL' }, 400);
        const cid = new URLSearchParams(u.split('?')[1]).get('newClientOrderId');
        return json({ orderId: 9001, clientOrderId: cid, status: 'NEW', executedQty: '0.00000000', cummulativeQuoteQty: '0', transactTime: 1700000000001 });
      }
      if (method === 'DELETE') return json({ orderId: 9001, clientOrderId: 'x', status: 'CANCELED', executedQty: '0', cummulativeQuoteQty: '0' });
      const cid = new URLSearchParams(u.split('?')[1]).get('origClientOrderId');
      if (cid?.startsWith('MUXL')) return json({ orderId: 9002, clientOrderId: cid, status: 'FILLED', executedQty: '0.0001', cummulativeQuoteQty: '6' });
      return json({ code: -2013, msg: 'Order does not exist.' }, 400);
    }
    return json({ code: -1, msg: `unmocked ${u}` }, 404);
  };
  return { calls, placed, fetch };
}

function oandaFetch(opts: { accounts?: any[]; urls?: string[]; orderState?: 'rejected'; orderError?: 'timeout' } = {}) {
  const urls: string[] = opts.urls ?? [];
  const fetch = async (url: string | URL, init?: RequestInit): Promise<Response> => {
    const u = String(url);
    urls.push(`${init?.method ?? 'GET'} ${u}`);
    const json = (body: any, status = 200) => new Response(JSON.stringify(body), { status });
    if (u.endsWith('/v3/accounts')) return json({ accounts: opts.accounts ?? [{ id: '001-004-1234567-001', description: 'Primary' }] });
    if (u.includes('/summary')) return json({ account: { balance: '10000.00', currency: 'USD', marginUsed: '100', marginRate: '0.0333', unrealizedPL: '0' } });
    if (u.includes('/instruments')) return json({ instruments: [{ name: 'EUR_USD', displayName: 'EUR/USD', displayPrecision: 5, tradeUnitsPrecision: 0, minimumTradeSize: '1', marginRate: '0.0333', tradeable: true }] });
    if (u.includes('/pricing')) return json({ prices: [{ closeoutBid: '1.09990', closeoutAsk: '1.10010', time: '2026-10-14T00:00:00Z' }] });
    if (u.includes('/openPositions')) return json({ positions: [] });
    if (u.includes('/pendingOrders')) return json({ orders: [] });
    if (u.includes('/cancel') && init?.method === 'PUT') return json({ orderCancelTransaction: { orderID: '77', reason: 'CLIENT_REQUEST' } });
    if (u.endsWith('/orders') && init?.method === 'POST') {
      if (opts.orderError === 'timeout') { const e = new Error('aborted'); e.name = 'TimeoutError'; throw e; }
      if (opts.orderState === 'rejected') return json({ orderCancelTransaction: { orderID: '0', reason: 'INSUFFICIENT_MARGIN' } });
      return json({ orderCreateTransaction: { id: '77', type: 'LIMIT_ORDER', instrument: 'EUR_USD', units: '1000', price: '1.10000', time: '2026-10-14T00:00:01Z' }, lastTransactionID: '77' });
    }
    if (u.includes('/orders/@')) return json({ order: { id: '77', state: 'PENDING', instrument: 'EUR_USD', units: '1000', price: '1.10000', clientExtensions: { id: 'MUXLx' } } });
    return json({ errorMessage: `unmocked ${u}` }, 404);
  };
  return { urls, fetch };
}

const OANDA_POLICY_FILE: Partial<LiveFile> = { policy: { ...DEFAULT_LIVE_POLICY, maxOrderNotional: '20000', maxDailyExecutedNotional: '100000' } };

function makeService(opts: {
  vault?: PluginVault;
  binanceFetchImpl?: typeof fetch;
  oandaFetchImpl?: typeof fetch;
  seed?: Partial<LiveFile>;
  store?: LiveStore;
  now?: () => number;
} = {}) {
  const { store, file } = fakeStore(opts.seed);
  const vault = opts.vault ?? fakeVault();
  const svc = new LiveTradingService({
    store: opts.store ?? store, vault: () => vault,
    connections: VERIFIED_CONNECTIONS,
    binance: new BinanceLiveAdapter((opts.binanceFetchImpl ?? binanceFetch().fetch) as typeof fetch),
    oanda: new OandaLiveAdapter((opts.oandaFetchImpl ?? oandaFetch().fetch) as typeof fetch),
    now: opts.now,
  });
  return { svc, vault, file };
}

const BINANCE_CRED = JSON.stringify({ apiKey: 'testkey123', secret: 'testsecret456' });
const OANDA_PRACTICE_CRED = JSON.stringify({ token: 'practice-token', environment: 'practice' });
const OANDA_LIVE_CRED = JSON.stringify({ token: 'live-token', environment: 'live' });
const INTENT: LiveOrderIntent = { venue: 'binance', symbol: 'BTCUSDT', side: 'BUY', type: 'LIMIT', quantity: '0.0001', price: '60000' };
const OANDA_INTENT: LiveOrderIntent = { venue: 'oanda', symbol: 'EURUSD', side: 'BUY', type: 'LIMIT', quantity: '1000', price: '1.10000' };

// ── Gate ────────────────────────────────────────────────────────────────────

test('gate: submissions blocked by default — review pending before anything', async () => {
  const { svc } = makeService();
  const s = await svc.status();
  assert.equal(s.reviewAccepted, false);
  assert.equal(s.armed, false);
  assert.equal(s.blockedReason, 'LIVE_REVIEW_PENDING');
  await assert.rejects(() => svc.confirm('11111111-1111-4111-8111-111111111111'), /LIVE_REVIEW_PENDING/);
  await assert.rejects(() => svc.arm(), /LIVE_REVIEW_PENDING/);
  await assert.rejects(() => svc.preview(INTENT), /LIVE_REVIEW_PENDING/);
});

test('gate: accept → arm → blockedReason clears; disarm returns to LIVE_NOT_ARMED', async () => {
  const { svc } = makeService();
  await svc.accept();
  let s = await svc.status();
  assert.equal(s.reviewAccepted, true);
  assert.equal(s.blockedReason, 'LIVE_NOT_ARMED');
  await svc.arm();
  s = await svc.status();
  assert.equal(s.armed, true);
  assert.equal(s.blockedReason, null);
  await svc.disarm();
  s = await svc.status();
  assert.equal(s.armed, false);
  assert.equal(s.blockedReason, 'LIVE_NOT_ARMED');
});

test('gate: kill switch blocks submissions AND disarms; arm never survives restart', async () => {
  const { svc, file } = makeService();
  await svc.accept(); await svc.arm();
  await svc.killSwitch(true);
  let s = await svc.status();
  assert.equal(s.killSwitchEngaged, true);
  assert.equal(s.armed, false);
  assert.equal(s.blockedReason, 'LIVE_KILL_SWITCH_ENGAGED');
  await assert.rejects(() => svc.confirm('22222222-2222-4222-8222-222222222222'), /LIVE_KILL_SWITCH_ENGAGED/);
  // Arm is in-memory only: a fresh service on the same file starts unarmed.
  const { svc: svc2 } = makeService({ seed: file() });
  const s2 = await svc2.status();
  assert.equal(s2.armed, false, 'arm must never survive a restart');
});

// ── Binance preview / validation ────────────────────────────────────────────

test('binance preview: no credential → LIVE_NOT_CONFIGURED', async () => {
  const { svc } = makeService();
  await svc.accept();
  await assert.rejects(() => svc.preview(INTENT), /LIVE_NOT_CONFIGURED/);
});

test('binance preview: all checks pass; performs reads only, never POSTs', async () => {
  const vault = fakeVault();
  await vault.store('binancelive', BINANCE_CRED);
  const fx = binanceFetch();
  const { svc } = makeService({ vault, binanceFetchImpl: fx.fetch as typeof fetch });
  await svc.accept();
  const p = await svc.preview(INTENT);
  assert.equal(p.venue, 'binance');
  assert.equal(p.environment, 'LIVE_SPOT');
  assert.equal(p.liveLabel, 'LIVE — REAL MONEY');
  assert.equal(p.notional, '6'); // 0.0001 * 60000 (format strips zeros)
  assert.equal(p.notionalAsset, 'USDT');
  assert.equal(p.availableFunds, '10000');
  assert.equal(p.pass, true, JSON.stringify(p.checks.filter(c => !c.ok)));
  const codes = p.checks.map(c => c.code);
  assert.ok(codes.includes('PERM_SPOT_TRADE') && codes.includes('PERM_NO_WITHDRAWALS'));
  assert.ok(!fx.calls.some(c => c.startsWith('POST') || c.startsWith('DELETE')), 'preview performs reads only');
});

test('binance preview: insufficient funds fails FUNDS_QUOTE', async () => {
  const vault = fakeVault();
  await vault.store('binancelive', BINANCE_CRED);
  const fx = binanceFetch({ account: { accountType: 'SPOT', balances: [{ asset: 'USDT', free: '1', locked: '0' }] } });
  const { svc } = makeService({ vault, binanceFetchImpl: fx.fetch as typeof fetch });
  await svc.accept();
  const p = await svc.preview(INTENT);
  assert.equal(p.pass, false);
  assert.equal(p.checks.find(c => c.code === 'FUNDS_QUOTE')?.ok, false);
});

test('binance preview: withdrawal-capable key refused (PERM_NO_WITHDRAWALS)', async () => {
  const vault = fakeVault();
  await vault.store('binancelive', BINANCE_CRED);
  const fx = binanceFetch({ restrictions: { canTrade: true, enableSpotAndMarginTrading: true, enableWithdrawals: true } });
  const { svc } = makeService({ vault, binanceFetchImpl: fx.fetch as typeof fetch });
  await svc.accept();
  const p = await svc.preview(INTENT);
  assert.equal(p.pass, false);
  assert.equal(p.checks.find(c => c.code === 'PERM_NO_WITHDRAWALS')?.ok, false);
});

test('binance preview: policy cap, symbol allowlist and price-tick enforced', async () => {
  const vault = fakeVault();
  await vault.store('binancelive', BINANCE_CRED);
  const { svc } = makeService({ vault });
  await svc.accept();
  // 0.001 * 60000 = 60 > policy maxOrderNotional 50
  const big = await svc.preview({ ...INTENT, quantity: '0.001' });
  assert.equal(big.checks.find(c => c.code === 'POLICY_NOTIONAL')?.ok, false);
  // Off-allowlist symbol → POLICY_SYMBOL (rules.symbol mismatch also fails SYMBOL_TRADING)
  const off = await svc.preview({ ...INTENT, symbol: 'XRPUSDT' });
  assert.equal(off.checks.find(c => c.code === 'POLICY_SYMBOL')?.ok, false);
  // Price off the 0.01 tick grid
  const tick = await svc.preview({ ...INTENT, price: '60000.001' });
  assert.equal(tick.checks.find(c => c.code === 'PRICE_TICK')?.ok, false);
});

// ── Binance confirm / idempotency / unknown outcome ─────────────────────────

test('binance confirm: preview exists but session unarmed → LIVE_NOT_ARMED', async () => {
  const vault = fakeVault();
  await vault.store('binancelive', BINANCE_CRED);
  const { svc } = makeService({ vault });
  await svc.accept();
  const p = await svc.preview(INTENT);
  assert.equal(p.pass, true);
  await assert.rejects(() => svc.confirm(p.previewId), /LIVE_NOT_ARMED/);
});

test('binance confirm: submits once with deterministic id; re-confirm idempotent', async () => {
  const vault = fakeVault();
  await vault.store('binancelive', BINANCE_CRED);
  const placed = { count: 0 };
  const fx = binanceFetch({ placed });
  const { svc } = makeService({ vault, binanceFetchImpl: fx.fetch as typeof fetch });
  await svc.accept(); await svc.arm();
  const p = await svc.preview(INTENT);
  const r1 = await svc.confirm(p.previewId);
  assert.equal(r1.status, 'NEW');
  assert.equal(r1.venueOrderId, '9001');
  assert.ok(r1.clientOrderId.startsWith('MUXL'));
  assert.equal(placed.count, 1);
  const r2 = await svc.confirm(p.previewId);
  assert.equal(r2.clientOrderId, r1.clientOrderId);
  assert.equal(placed.count, 1, 're-confirm must never duplicate the vendor call');
});

test('binance confirm: timeout → UNKNOWN once, orders() reconciles read-only', async () => {
  const vault = fakeVault();
  await vault.store('binancelive', BINANCE_CRED);
  const placed = { count: 0 };
  const fx = binanceFetch({ orderError: 'timeout', placed });
  const { svc, file } = makeService({ vault, binanceFetchImpl: fx.fetch as typeof fetch });
  await svc.accept(); await svc.arm();
  const p = await svc.preview(INTENT);
  const rec = await svc.confirm(p.previewId);
  assert.equal(rec.status, 'UNKNOWN');
  assert.equal(rec.lastError, 'PROVIDER_TIMEOUT');
  assert.equal(placed.count, 1, 'exactly one submit attempt, no resubmit');
  // New service on the SAME file reconciles via orderStatus (read-only).
  const fx2 = binanceFetch();
  const { svc: svc2 } = makeService({ vault, seed: file(), binanceFetchImpl: fx2.fetch as typeof fetch });
  const list = await svc2.orders('binance');
  const reconciled = list.find(o => o.clientOrderId === rec.clientOrderId);
  assert.equal(reconciled?.status, 'FILLED');
  assert.equal(reconciled?.venueOrderId, '9002');
  assert.ok(!fx2.calls.some(c => c.startsWith('POST')), 'reconciliation is read-only');
});

test('binance: kill switch blocks submit but cancel still reduces risk', async () => {
  const vault = fakeVault();
  await vault.store('binancelive', BINANCE_CRED);
  const placed = { count: 0 };
  const fx = binanceFetch({ placed });
  const { svc } = makeService({ vault, binanceFetchImpl: fx.fetch as typeof fetch });
  await svc.accept(); await svc.arm();
  const p = await svc.preview(INTENT);
  const rec = await svc.confirm(p.previewId);
  assert.equal(rec.status, 'NEW');
  await svc.killSwitch(true);
  await assert.rejects(() => svc.confirm('22222222-2222-4222-8222-222222222222'), /LIVE_KILL_SWITCH_ENGAGED/);
  const cancelled = await svc.cancel('binance', rec.clientOrderId);
  assert.equal(cancelled.status, 'CANCELED');
});

// ── OANDA — eligibility, environment separation, units semantics ────────────

test('oanda: practice credential can only reach the practice origin', async () => {
  const vault = fakeVault();
  await vault.store('oanda', OANDA_PRACTICE_CRED);
  const fx = oandaFetch();
  const { svc } = makeService({ vault, oandaFetchImpl: fx.fetch as typeof fetch });
  await svc.accept();
  const a = await svc.account('oanda');
  assert.equal(a.environment, 'OANDA_PRACTICE');
  assert.equal(a.accountLabel, 'Primary');
  assert.ok(fx.urls.every(u => u.includes('api-fxpractice.oanda.com')), fx.urls.join('\n'));
});

test('oanda: live credential reaches only the live origin; labels never cross', async () => {
  const vault = fakeVault();
  await vault.store('oanda', OANDA_LIVE_CRED);
  const fx = oandaFetch();
  const { svc } = makeService({ vault, oandaFetchImpl: fx.fetch as typeof fetch });
  await svc.accept();
  const a = await svc.account('oanda');
  assert.equal(a.environment, 'OANDA_LIVE');
  assert.ok(fx.urls.every(u => u.includes('api-fxtrade.oanda.com')));
});

test('oanda: unsupported division → OANDA_V20_UNSUPPORTED, never claimed', async () => {
  const vault = fakeVault();
  await vault.store('oanda', OANDA_PRACTICE_CRED);
  const { svc } = makeService({ vault, oandaFetchImpl: oandaFetch({ accounts: [] }).fetch as typeof fetch });
  await svc.accept();
  await assert.rejects(() => svc.account('oanda'), /OANDA_V20_UNSUPPORTED/);
});

test('oanda preview: instrument mapping, margin rate, margin-headroom funds', async () => {
  const vault = fakeVault();
  await vault.store('oanda', OANDA_PRACTICE_CRED);
  const { svc } = makeService({ vault, seed: OANDA_POLICY_FILE });
  await svc.accept();
  const p = await svc.preview(OANDA_INTENT);
  assert.equal(p.instrument, 'EUR_USD');
  assert.equal(p.environment, 'OANDA_PRACTICE');
  assert.equal(p.liveLabel, 'OANDA PRACTICE — vendor practice money');
  assert.equal(p.marginRate, '0.0333');
  assert.equal(p.notional, '1100');
  assert.equal(p.pass, true, JSON.stringify(p.checks.filter(c => !c.ok)));
  assert.ok(p.checks.some(c => c.code === 'OANDA_V20_ELIGIBLE' && c.ok));
  assert.ok(p.checks.some(c => c.code === 'MARGIN_HEADROOM' && c.ok), 'margin check must replace asset-balance check');
  assert.ok(!p.checks.some(c => c.code === 'FUNDS_BASE'), 'FX SELL must not require base balance');
});

test('oanda confirm: SELL maps to negative units; deterministic client id', async () => {
  const vault = fakeVault();
  await vault.store('oanda', OANDA_PRACTICE_CRED);
  const bodies: string[] = [];
  const base = oandaFetch().fetch;
  const fx = async (url: string | URL, init?: RequestInit) => {
    if (init?.body) bodies.push(String(init.body));
    return base(url, init);
  };
  const { svc } = makeService({ vault, seed: OANDA_POLICY_FILE, oandaFetchImpl: fx as typeof fetch });
  await svc.accept(); await svc.arm();
  const p = await svc.preview({ ...OANDA_INTENT, side: 'SELL' });
  const rec = await svc.confirm(p.previewId);
  assert.equal(rec.status, 'NEW');
  assert.equal(rec.venueOrderId, '77');
  const sent = JSON.parse(bodies.find(b => b.includes('LIMIT'))!);
  assert.equal(sent.order.units, '-1000');
  assert.equal(sent.order.clientExtensions.id, rec.clientOrderId);
  assert.equal(sent.order.type, 'LIMIT');
  assert.equal(sent.order.positionFill, 'DEFAULT');
});

test('oanda confirm: timeout → UNKNOWN recorded once, never resubmitted', async () => {
  const vault = fakeVault();
  await vault.store('oanda', OANDA_PRACTICE_CRED);
  let posts = 0;
  const base = oandaFetch().fetch;
  const fx = async (url: string | URL, init?: RequestInit) => {
    if (String(url).endsWith('/orders') && init?.method === 'POST') { posts += 1; const e = new Error('aborted'); e.name = 'TimeoutError'; throw e; }
    return base(url, init);
  };
  const { svc } = makeService({ vault, seed: OANDA_POLICY_FILE, oandaFetchImpl: fx as typeof fetch });
  await svc.accept(); await svc.arm();
  const p = await svc.preview(OANDA_INTENT);
  const rec = await svc.confirm(p.previewId);
  assert.equal(rec.status, 'UNKNOWN');
  assert.equal(posts, 1);
});

// ── Separation: live path never touches Paper/Testnet surfaces ─────────────

test('separation: live store + vault key distinct from Paper/Testnet', async () => {
  const vault = fakeVault();
  await vault.store('binancelive', BINANCE_CRED);
  await vault.store('binancespottestnet', JSON.stringify({ apiKey: 'OTHER', secret: 'OTHER' }));
  const { svc } = makeService({ vault });
  const s = await svc.status();
  assert.equal(s.venues.binance.credentialPresent, true, 'reads binancelive, not binancespottestnet');
  assert.equal(s.venues.binance.environment, 'LIVE_SPOT');
});

test('preview expiry: confirm on a stale preview fails closed', async () => {
  const vault = fakeVault();
  await vault.store('binancelive', BINANCE_CRED);
  let t = 1700000000000;
  const { svc } = makeService({ vault, now: () => t });
  await svc.accept(); await svc.arm();
  const p = await svc.preview(INTENT);
  t += 61_000;
  await assert.rejects(() => svc.confirm(p.previewId), /LIVE_PREVIEW_EXPIRED/);
});

test('confirm rejects unknown preview id', async () => {
  const { svc } = makeService();
  await svc.accept(); await svc.arm();
  await assert.rejects(() => svc.confirm('33333333-3333-4333-8333-333333333333'), /LIVE_PREVIEW_EXPIRED/);
});

test('cancel: unknown clientOrderId → ORDER_NOT_FOUND', async () => {
  const { svc } = makeService();
  await assert.rejects(() => svc.cancel('binance', 'MUXLdeadbeef'), /ORDER_NOT_FOUND/);
});

// ── IPC surface — no-auth proof: a caller without owner clicks gets nothing ──

function mockIpc() {
  const handlers = new Map<string, (e: unknown, input: unknown) => Promise<unknown>>();
  return {
    handlers,
    ipc: { handle: (name: string, f: (e: unknown, input: unknown) => Promise<unknown>) => { handlers.set(name, f); } } as any,
  };
}

test('ipc: confirm channel with fresh service → LIVE_REVIEW_PENDING (no authority)', async () => {
  const vault = fakeVault();
  await vault.store('binancelive', BINANCE_CRED);
  const { svc } = makeService({ vault });
  const { handlers, ipc } = mockIpc();
  registerTradingLive(ipc, svc);
  const confirm = handlers.get('tradingLive:confirm')!;
  await assert.rejects(() => confirm({}, { previewId: '33333333-3333-4333-8333-333333333333' }), /LIVE_REVIEW_PENDING/);
  const arm = handlers.get('tradingLive:arm')!;
  await assert.rejects(() => arm({}, undefined), /LIVE_REVIEW_PENDING/);
});

test('ipc: malformed inputs rejected before reaching the service', async () => {
  const { svc } = makeService();
  const { handlers, ipc } = mockIpc();
  registerTradingLive(ipc, svc);
  const preview = handlers.get('tradingLive:preview')!;
  await assert.rejects(() => preview({}, { intent: { venue: 'binance', symbol: 'DROP TABLE', side: 'BUY', type: 'LIMIT', quantity: '1', price: '1' } }), /LIVE_INPUT_INVALID|ZodError|invalid/);
  await assert.rejects(() => preview({}, { intent: { venue: 'kraken', symbol: 'BTCUSDT', side: 'BUY', type: 'LIMIT', quantity: '1', price: '1' } }), /LIVE_INPUT_INVALID|ZodError|invalid/);
  const cancel = handlers.get('tradingLive:cancel')!;
  await assert.rejects(() => cancel({}, { venue: 'binance', clientOrderId: '../../etc' }), /LIVE_INPUT_INVALID|ZodError|invalid/);
  const kill = handlers.get('tradingLive:killSwitch')!;
  await assert.rejects(() => kill({}, { engaged: 'yes' }), /LIVE_INPUT_INVALID|ZodError|invalid/);
});

test('ipc: killSwitch channel engages the persistent gate end-to-end', async () => {
  const { svc } = makeService();
  const { handlers, ipc } = mockIpc();
  registerTradingLive(ipc, svc);
  await handlers.get('tradingLive:accept')!({}, undefined);
  await handlers.get('tradingLive:killSwitch')!({}, { engaged: true });
  const s = await svc.status();
  assert.equal(s.killSwitchEngaged, true);
  assert.equal(s.blockedReason, 'LIVE_KILL_SWITCH_ENGAGED');
});
