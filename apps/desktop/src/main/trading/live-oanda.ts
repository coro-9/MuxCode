// OANDA v20 adapter for owner-initiated FX trading — Practice AND Live are
// separate origins/credentials, verified independently, never crossed.
// Eligibility is proven by a genuine GET /v3/accounts response; an account
// division that cannot serve v20 yields OANDA_V20_UNSUPPORTED and the UI
// shows the honest 'Coming Soon' state. Bounded LIMIT orders only — each
// carries a worst-case price and a deterministic clientExtensions.id.

import { AccountFault } from './account-connections.js';
import { OANDA_ENVIRONMENT_ORIGINS, type OandaEnvironment } from './brokers.js';

const TIMEOUT_MS = 10_000;
const MAX_BODY = 256 * 1024;

/** Stored under vault key 'oanda' by the account-connection phase. */
export interface OandaCredential { token: string; environment: OandaEnvironment }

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

export interface OandaAccountInfo {
  accountId: string;
  accountLabel: string;
  /** True only when the real endpoint answered with an account list — the
   * honest division/product eligibility check. */
  v20Eligible: boolean;
}

export interface OandaInstrumentSpec {
  name: string; // vendor spelling 'EUR_USD'
  displayName: string;
  displayPrecision: number;
  tradeUnitsPrecision: number;
  minimumTradeSize: string;
  marginRate: string | null;
  tradeable: boolean;
  fetchedAt: number;
}

export interface OandaPricing { bid: string; ask: string; mid: string; time: string }

export interface OandaOrderResponse {
  id: string;
  state: string; // PENDING | FILLED | CANCELLED | REJECTED(via cancel txn)
  instrument: string;
  units: string;
  price?: string;
  clientExtensions?: { id?: string };
  createTime?: string;
  filledTime?: string;
  averageClosePrice?: string;
  rejectReason?: string;
}

export interface OandaPosition { instrument: string; longUnits: string; shortUnits: string; unrealizedPL: string }

const mask = (v: string) => v.length <= 8 ? '••••' : `${v.slice(0, 4)}••••${v.slice(-4)}`;

function oandaError(status: number, body: any): AccountFault {
  if (status === 401 || status === 403) return new AccountFault('OANDA_AUTH_REJECTED');
  if (status === 404) return new AccountFault('OANDA_NOT_FOUND');
  return new AccountFault(`OANDA_${body?.rejectReason ?? `HTTP_${status}`}`);
}

export class OandaLiveAdapter {
  constructor(private readonly http: Http = fetch, private readonly now: () => number = Date.now) {}

  private async request(cred: OandaCredential, method: 'GET' | 'POST' | 'PUT', path: string, body?: unknown): Promise<any> {
    // Origin comes from the credential's own environment field — a practice
    // token physically cannot reach the live origin through this adapter.
    const origin = OANDA_ENVIRONMENT_ORIGINS[cred.environment === 'live' ? 'live' : 'practice'];
    const r = await liveFetch(this.http, `${origin}${path}`, {
      method,
      headers: {
        Authorization: `Bearer ${cred.token}`,
        'Content-Type': 'application/json',
        'Accept-Datetime-Format': 'RFC3339',
        'user-agent': 'MuxCode/1.0',
      },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    if (r.status < 200 || r.status >= 300) throw oandaError(r.status, r.body);
    return r.body;
  }

  /** Lists accounts — the eligibility probe. 200 + accounts ⇒ the owner's
   * division serves v20 for this token; auth faults ⇒ honest unsupported. */
  async accounts(cred: OandaCredential): Promise<OandaAccountInfo[]> {
    const d = await this.request(cred, 'GET', '/v3/accounts');
    if (!Array.isArray(d?.accounts)) throw new AccountFault('OANDA_V20_UNSUPPORTED');
    return d.accounts.map((a: { id: string; description?: string }) => ({
      accountId: a.id,
      accountLabel: a.description || `OANDA ${mask(a.id)}`,
      v20Eligible: true,
    }));
  }

  async accountSummary(cred: OandaCredential, accountId: string): Promise<{ balance: string; currency: string; marginUsed: string; marginRate: string | null; unrealizedPL: string }> {
    const d = await this.request(cred, 'GET', `/v3/accounts/${encodeURIComponent(accountId)}/summary`);
    const a = d.account ?? {};
    return { balance: a.balance ?? '0', currency: a.currency ?? 'USD', marginUsed: a.marginUsed ?? '0', marginRate: a.marginRate ?? null, unrealizedPL: a.unrealizedPL ?? '0' };
  }

  /** Instrument specs: precision, minimum trade size, margin rate. Names in
   * vendor spelling ('EUR_USD'). */
  async instruments(cred: OandaCredential, accountId: string, names: string[]): Promise<OandaInstrumentSpec[]> {
    const d = await this.request(cred, 'GET', `/v3/accounts/${encodeURIComponent(accountId)}/instruments?instruments=${names.join(',')}`);
    return (d.instruments ?? []).map((i: any) => ({
      name: String(i.name),
      displayName: String(i.displayName ?? i.name),
      displayPrecision: typeof i.displayPrecision === 'number' ? i.displayPrecision : 5,
      tradeUnitsPrecision: typeof i.tradeUnitsPrecision === 'number' ? i.tradeUnitsPrecision : 0,
      minimumTradeSize: String(i.minimumTradeSize ?? '1'),
      marginRate: typeof i.marginRate === 'string' ? i.marginRate : null,
      tradeable: i.tradeable !== false,
      fetchedAt: this.now(),
    }));
  }

  async pricing(cred: OandaCredential, accountId: string, instruments: string[]): Promise<OandaPricing | null> {
    const d = await this.request(cred, 'GET', `/v3/accounts/${encodeURIComponent(accountId)}/pricing?instruments=${instruments.join(',')}`);
    const p = (d.prices ?? [])[0];
    if (!p) return null;
    const bid = p.closeoutBid ?? '0', ask = p.closeoutAsk ?? '0';
    const mid = bid !== '0' && ask !== '0' ? String((Number(bid) + Number(ask)) / 2) : bid || ask;
    return { bid, ask, mid, time: p.time ?? '' };
  }

  async positions(cred: OandaCredential, accountId: string): Promise<OandaPosition[]> {
    const d = await this.request(cred, 'GET', `/v3/accounts/${encodeURIComponent(accountId)}/openPositions`);
    return (d.positions ?? []).map((p: any) => ({
      instrument: p.instrument,
      longUnits: p.long?.units ?? '0',
      shortUnits: p.short?.units ?? '0',
      unrealizedPL: p.long?.unrealizedPL ?? p.short?.unrealizedPL ?? '0',
    }));
  }

  /** Bounded LIMIT order. units>0 = long/BUY, units<0 = short/SELL (v20
   * semantics). clientExtensions.id is our deterministic idempotency key. */
  async placeOrder(cred: OandaCredential, accountId: string, input: { instrument: string; units: string; price: string; clientOrderId: string }): Promise<OandaOrderResponse> {
    const d = await this.request(cred, 'POST', `/v3/accounts/${encodeURIComponent(accountId)}/orders`, {
      order: {
        type: 'LIMIT',
        instrument: input.instrument,
        units: input.units,
        price: input.price,
        timeInForce: 'GTC',
        positionFill: 'DEFAULT',
        clientExtensions: { id: input.clientOrderId, tag: 'muxcode-live' },
      },
    });
    if (d.orderCancelTransaction) {
      return { id: String(d.orderCancelTransaction.orderID ?? '0'), state: 'REJECTED', instrument: input.instrument, units: input.units, price: input.price, clientExtensions: { id: input.clientOrderId }, rejectReason: d.orderCancelTransaction.reason ?? 'ORDER_REJECTED' };
    }
    const txn = d.orderFillTransaction ?? d.orderCreateTransaction;
    if (!txn) throw new AccountFault('OANDA_ORDER_RESPONSE_MALFORMED');
    return {
      id: String(txn.id), state: d.orderFillTransaction ? 'FILLED' : 'PENDING',
      instrument: input.instrument, units: txn.units ?? input.units, price: txn.price ?? input.price,
      clientExtensions: { id: input.clientOrderId },
      createTime: txn.time, filledTime: d.orderFillTransaction?.time,
      averageClosePrice: d.orderFillTransaction?.price,
    };
  }

  /** Status by clientExtensions id — read-only; the ONLY safe action after a
   * submit timeout (never auto-resubmit). */
  async orderStatus(cred: OandaCredential, accountId: string, clientOrderId: string): Promise<OandaOrderResponse | null> {
    try {
      const d = await this.request(cred, 'GET', `/v3/accounts/${encodeURIComponent(accountId)}/orders/@${encodeURIComponent(clientOrderId)}`);
      const o = d.order;
      if (!o) return null;
      return { id: String(o.id), state: String(o.state), instrument: String(o.instrument), units: String(o.units), price: o.price, clientExtensions: o.clientExtensions, createTime: o.createTime, filledTime: o.filledTime, averageClosePrice: o.averageClosePrice };
    } catch (err) {
      if (err instanceof AccountFault && err.code === 'OANDA_NOT_FOUND') return null;
      throw err;
    }
  }

  async pendingOrders(cred: OandaCredential, accountId: string): Promise<OandaOrderResponse[]> {
    const d = await this.request(cred, 'GET', `/v3/accounts/${encodeURIComponent(accountId)}/pendingOrders`);
    return (d.orders ?? []).map((o: any) => ({
      id: String(o.id), state: String(o.state), instrument: String(o.instrument),
      units: String(o.units), price: o.price, clientExtensions: o.clientExtensions,
    }));
  }

  async cancelOrder(cred: OandaCredential, accountId: string, orderSpecifier: string): Promise<OandaOrderResponse> {
    const d = await this.request(cred, 'PUT', `/v3/accounts/${encodeURIComponent(accountId)}/orders/${encodeURIComponent(orderSpecifier)}/cancel`);
    const txn = d.orderCancelTransaction ?? {};
    return { id: String(txn.orderID ?? orderSpecifier), state: 'CANCELLED', instrument: txn.instrument ?? '', units: String(txn.units ?? '0') };
  }
}

/** 'EURUSD' ⇄ 'EUR_USD' — OANDA instrument spelling. Rejects anything that
 * is not a clean 6-letter FX pair. */
export function oandaInstrumentName(symbol: string): string | null {
  if (!/^[A-Z]{6}$/.test(symbol)) return null;
  return `${symbol.slice(0, 3)}_${symbol.slice(3)}`;
}
export function oandaSymbol(name: string): string {
  return name.replace(/_/g, '');
}
