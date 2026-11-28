// Narrow Binance SPOT live adapter for owner-initiated trading.
// Deliberately separate from BinanceTransport (which only signs the testnet
// base URL — frozen): this client targets the real base URL only, uses the
// same HMAC-SHA256 scheme, and implements ONLY the minimal spot order
// lifecycle. No margin, futures, sub-accounts, transfers or withdrawals —
// those endpoints have no code path here.

import crypto from 'node:crypto';
import { AccountFault } from './account-connections.js';

export const BINANCE_LIVE_ORIGIN = 'https://api.binance.com';
const TIMEOUT_MS = 10_000;
const MAX_BODY = 256 * 1024;

/** Stored under vault key 'binancelive' by the account-connection phase. */
export interface BinanceLiveCredential { apiKey: string; secret: string }

export type Http = typeof fetch;
async function liveFetch(http: Http, url: string, init: RequestInit): Promise<{ status: number; body: any }> {
  let response: Response;
  try { response = await http(url, { ...init, redirect: 'error', credentials: 'omit', signal: AbortSignal.timeout(TIMEOUT_MS) }); }
  catch (e) { throw new AccountFault(e instanceof Error && e.name === 'TimeoutError' ? 'PROVIDER_TIMEOUT' : 'PROVIDER_TRANSPORT'); }
  const text = await response.text();
  if (text.length > MAX_BODY) throw new AccountFault('PROVIDER_BODY_TOO_LARGE');
  let body: any = null;
  try { body = text ? JSON.parse(text) : null; } catch { body = null; }
  return { status: response.status, body };
}

/** Filter record in the same vocabulary the canonical contracts use
 * (LOT_SIZE/PRICE_FILTER/NOTIONAL/PERCENT_PRICE/...), so the live validator
 * enforces identical semantics under the LIVE_SPOT environment label. */
export type LiveFilter = Record<string, string | number | boolean>;

export interface BinanceLiveRules {
  symbol: string; baseAsset: string; quoteAsset: string; status: string;
  isSpotTradingAllowed: boolean; orderTypes: string[];
  filters: LiveFilter[]; exchangeFilters: LiveFilter[]; fetchedAt: number;
}

export interface BinanceLiveAccount {
  accountLabel: string;
  permissions: string[];
  canTrade: boolean;
  enableSpotAndMarginTrading: boolean;
  /** Hard gate — keys with withdrawal permission are refused for trading. */
  enableWithdrawals: boolean;
  balances: { asset: string; free: string; locked: string }[];
}

export interface BinanceOrderResponse {
  orderId: number;
  clientOrderId: string;
  status: string; // NEW | PARTIALLY_FILLED | FILLED | CANCELED | REJECTED | EXPIRED
  executedQty: string;
  cummulativeQuoteQty: string;
  symbol?: string;
  origQty?: string;
  price?: string;
  transactTime?: number;
  time?: number;
}

const mask = (v: string) => v.length <= 8 ? '••••' : `${v.slice(0, 2)}••••${v.slice(-4)}`;
const sign = (query: string, secret: string) => crypto.createHmac('sha256', secret).update(query).digest('hex');

function binanceError(status: number, body: any): AccountFault {
  if (status === 401 || status === 403 || body?.code === -2015 || body?.code === -2014) return new AccountFault('BINANCE_AUTH_REJECTED');
  if (status === 418 || status === 429) return new AccountFault('BINANCE_RATE_LIMITED');
  if (body?.code === -2013) return new AccountFault('BINANCE_ORDER_NOT_FOUND');
  if (body?.code === -2011) return new AccountFault('BINANCE_ORDER_CANCEL_REJECTED');
  return new AccountFault(`BINANCE_${body?.code ?? `HTTP_${status}`}`);
}

/** Minimal signed client — testnet-signing semantics applied to the live base
 * URL. Every signed request fetches a fresh server timestamp to stay inside
 * recvWindow, exactly like the testnet transport does. */
export class BinanceLiveAdapter {
  constructor(private readonly http: Http = fetch, private readonly now: () => number = Date.now) {}

  private async publicGet(path: string, params: Record<string, string>): Promise<any> {
    const q = new URLSearchParams(params).toString();
    const r = await liveFetch(this.http, `${BINANCE_LIVE_ORIGIN}${path}${q ? `?${q}` : ''}`, { method: 'GET', headers: { 'user-agent': 'MuxCode/1.0' } });
    if (r.status !== 200) throw binanceError(r.status, r.body);
    return r.body;
  }

  private async serverTime(): Promise<number> {
    const d = await this.publicGet('/api/v3/time', {});
    if (!Number.isSafeInteger(d?.serverTime)) throw new AccountFault('BINANCE_CLOCK_UNAVAILABLE');
    return d.serverTime;
  }

  private async signedRequest(cred: BinanceLiveCredential, method: 'GET' | 'POST' | 'DELETE', path: string, params: Record<string, string> = {}): Promise<any> {
    const q = new URLSearchParams({ ...params, timestamp: String(await this.serverTime()), recvWindow: '5000' });
    q.set('signature', sign(q.toString(), cred.secret));
    const r = await liveFetch(this.http, `${BINANCE_LIVE_ORIGIN}${path}?${q.toString()}`, {
      method, headers: { 'X-MBX-APIKEY': cred.apiKey, 'content-type': 'application/x-www-form-urlencoded', 'user-agent': 'MuxCode/1.0' },
    });
    if (r.status !== 200) throw binanceError(r.status, r.body);
    return r.body;
  }

  /** Permission probe — the order path additionally requires
   * enableSpotAndMarginTrading AND rejects keys carrying withdrawal perms. */
  async apiRestrictions(cred: BinanceLiveCredential): Promise<{ canTrade: boolean; enableSpotAndMarginTrading: boolean; enableWithdrawals: boolean; permissions: string[] }> {
    const d = await this.signedRequest(cred, 'GET', '/sapi/v1/account/apiRestrictions');
    return {
      canTrade: d.canTrade === true,
      enableSpotAndMarginTrading: d.enableSpotAndMarginTrading === true,
      enableWithdrawals: d.enableWithdrawals === true,
      permissions: [
        d.enableReading === true && 'read',
        d.enableSpotAndMarginTrading === true && 'spot-trade',
        d.enableWithdrawals === true && 'withdrawals',
        d.ipRestrict === true && 'ip-restricted',
      ].filter(Boolean) as string[],
    };
  }

  async account(cred: BinanceLiveCredential): Promise<BinanceLiveAccount> {
    const acct = await this.signedRequest(cred, 'GET', '/api/v3/account');
    const perms = await this.apiRestrictions(cred);
    const balances = (acct.balances ?? []).filter((b: { free: string; locked: string }) => Number(b.free) !== 0 || Number(b.locked) !== 0);
    return {
      accountLabel: `Binance Spot · ${mask(cred.apiKey)}`,
      permissions: perms.permissions,
      canTrade: perms.canTrade, enableSpotAndMarginTrading: perms.enableSpotAndMarginTrading, enableWithdrawals: perms.enableWithdrawals,
      balances,
    };
  }

  async rules(symbol: string): Promise<BinanceLiveRules> {
    const d = await this.publicGet('/api/v3/exchangeInfo', { symbol });
    const s = (d.symbols ?? [])[0];
    if (!s) throw new AccountFault('BINANCE_SYMBOL_NOT_FOUND');
    return {
      symbol: String(s.symbol), baseAsset: String(s.baseAsset), quoteAsset: String(s.quoteAsset),
      status: String(s.status), isSpotTradingAllowed: s.isSpotTradingAllowed === true,
      orderTypes: Array.isArray(s.orderTypes) ? s.orderTypes : [],
      filters: Array.isArray(s.filters) ? s.filters : [],
      exchangeFilters: Array.isArray(d.exchangeFilters) ? d.exchangeFilters : [],
      fetchedAt: this.now(),
    };
  }

  async indicativePrice(symbol: string): Promise<{ price: string; bid: string; ask: string }> {
    const t = await this.publicGet('/api/v3/ticker/price', { symbol });
    const book = await this.publicGet('/api/v3/ticker/bookTicker', { symbol }).catch(() => ({ bidPrice: '0', askPrice: '0' }));
    return { price: String(t.price), bid: String(book.bidPrice ?? '0'), ask: String(book.askPrice ?? '0') };
  }

  /** Place a LIMIT order. `clientOrderId` is the deterministic idempotency
   * key — Binance dedupes newClientOrderId per symbol. */
  async placeOrder(cred: BinanceLiveCredential, input: { symbol: string; side: 'BUY' | 'SELL'; quantity: string; price: string; clientOrderId: string }): Promise<BinanceOrderResponse> {
    return this.signedRequest(cred, 'POST', '/api/v3/order', {
      symbol: input.symbol, side: input.side, type: 'LIMIT', timeInForce: 'GTC',
      quantity: input.quantity, price: input.price, newClientOrderId: input.clientOrderId,
    });
  }

  /** Status by our deterministic id — read-only; the ONLY safe thing to do
   * after a submit timeout (never auto-resubmit). */
  async orderStatus(cred: BinanceLiveCredential, symbol: string, clientOrderId: string): Promise<BinanceOrderResponse | null> {
    try { return await this.signedRequest(cred, 'GET', '/api/v3/order', { symbol, origClientOrderId: clientOrderId }); }
    catch (err) { if (err instanceof AccountFault && err.code === 'BINANCE_ORDER_NOT_FOUND') return null; throw err; }
  }

  async openOrders(cred: BinanceLiveCredential, symbol?: string): Promise<BinanceOrderResponse[]> {
    return this.signedRequest(cred, 'GET', '/api/v3/openOrders', symbol ? { symbol } : {});
  }

  async cancelOrder(cred: BinanceLiveCredential, symbol: string, clientOrderId: string): Promise<BinanceOrderResponse> {
    return this.signedRequest(cred, 'DELETE', '/api/v3/order', { symbol, origClientOrderId: clientOrderId });
  }
}
