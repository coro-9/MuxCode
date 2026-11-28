import type { MarketSnapshot, OrderPreview, OrderResult } from '../../trading/contracts.js';
import type { TradingMarketData, TradingExecutionAdapter } from './venue.js';
import { add, cmp, mul, sub } from './math.js';

export interface PaperOrder { preview: OrderPreview; result: OrderResult; reservedAsset: string; reserved: string }
export interface PaperLedger { balances: Record<string, string>; orders: PaperOrder[]; feeBps: number }
export class PaperTradingAdapter implements TradingExecutionAdapter {
  readonly environment = 'PAPER' as const;
  constructor(private readonly ledger: PaperLedger, private readonly market: TradingMarketData, private readonly snapshot: () => Promise<MarketSnapshot>) {}
  getSymbolRules(symbol: string) { return this.market.getSymbolRules(symbol); }
  async getBalances() { return structuredClone(this.ledger.balances); }
  async getOpenOrders() { return this.ledger.orders.filter(o => o.result.status === 'NEW').map(o => ({ symbol: o.preview.intent.symbol, clientOrderId: o.result.clientOrderId })); }
  async validateOrder(p: OrderPreview) {
    if (p.environment !== 'PAPER' || !Number.isFinite(this.ledger.feeBps) || this.ledger.feeBps < 0 || this.ledger.feeBps > 100) throw Error('PAPER_PARAMETERS_INVALID');
    const asset = p.intent.side === 'BUY' ? p.rules.quoteAsset : p.rules.baseAsset;
    const spend = p.intent.side === 'BUY' ? add(p.notional, this.fee(p.notional)) : p.intent.quantity;
    if (cmp(this.ledger.balances[asset] ?? '0', spend) < 0) throw Error('INSUFFICIENT_BALANCE');
  }
  private fee(notional: string) { return mul(notional, (this.ledger.feeBps / 10_000).toFixed(8)); }
  async placeOrder(p: OrderPreview, clientOrderId: string) {
    const existing = this.ledger.orders.find(o => o.result.clientOrderId === clientOrderId);
    if (existing) return structuredClone(existing.result);
    await this.validateOrder(p);
    const snapshot = await this.snapshot();
    this.validateSnapshot(p, snapshot);
    const asset = p.intent.side === 'BUY' ? p.rules.quoteAsset : p.rules.baseAsset;
    const reserved = p.intent.side === 'BUY' ? add(p.notional, this.fee(p.notional)) : p.intent.quantity;
    this.ledger.balances[asset] = sub(this.ledger.balances[asset] ?? '0', reserved);
    const order: PaperOrder = { preview: structuredClone(p), reservedAsset: asset, reserved, result: {
      clientOrderId, orderId: `paper-${clientOrderId}`, status: 'NEW', executedQty: '0', cumulativeQuoteQty: '0', averageFillPrice: null, fee: null, feeAsset: null, observedAt: Date.now(),
    } };
    this.ledger.orders.push(order); this.fill(order, snapshot);
    return structuredClone(order.result);
  }
  private fill(order: PaperOrder, snapshot: MarketSnapshot) {
    const p = order.preview, i = p.intent;
    if (order.result.status !== 'NEW') return;
    this.validateSnapshot(p, snapshot);
    const price = i.side === 'BUY' ? snapshot.ask : snapshot.bid;
    if (i.type === 'LIMIT' && (i.side === 'BUY' ? cmp(price, i.price!) > 0 : cmp(price, i.price!) < 0)) return;
    const notional = mul(i.quantity, price), fee = this.fee(notional);
    if (cmp(notional, p.policy.maxOrderNotional) > 0 || i.side === 'BUY' && cmp(add(notional, fee), order.reserved) > 0) return;
    const b = this.ledger.balances;
    if (i.side === 'BUY') {
      b[p.rules.quoteAsset] = add(b[p.rules.quoteAsset] ?? '0', sub(order.reserved, add(notional, fee)));
      b[p.rules.baseAsset] = add(b[p.rules.baseAsset] ?? '0', i.quantity);
    } else b[p.rules.quoteAsset] = add(b[p.rules.quoteAsset] ?? '0', sub(notional, fee));
    order.reserved = '0'; order.result = { ...order.result, status: 'FILLED', executedQty: i.quantity, cumulativeQuoteQty: notional, averageFillPrice: price, fee, feeAsset: p.rules.quoteAsset, observedAt: Date.now() };
  }
  private validateSnapshot(p: OrderPreview, snapshot: MarketSnapshot) {
    if (snapshot.symbol !== p.intent.symbol || snapshot.venueId !== undefined && p.venueId !== undefined && snapshot.venueId !== p.venueId || !Number.isFinite(snapshot.capturedAt) || Date.now() - snapshot.capturedAt > p.policy.marketMaxAgeMs) throw Error('STALE_MARKET');
    // Parse prices before reserving funds; malformed venue data must leave
    // the local ledger unchanged, just like a rejected stale snapshot.
    if (cmp(snapshot.ask, '0') <= 0 || cmp(snapshot.bid, '0') <= 0) throw Error('PAPER_MARKET_INVALID');
  }
  async getOrder(symbol: string, clientOrderId: string) {
    const order = this.ledger.orders.find(o => o.result.clientOrderId === clientOrderId && o.preview.intent.symbol === symbol);
    if (!order) throw Error('PAPER_ORDER_ABSENT');
    if (order.result.status === 'NEW') this.fill(order, await this.snapshot());
    return structuredClone(order.result);
  }
  async cancelOrder(symbol: string, clientOrderId: string) {
    const order = this.ledger.orders.find(o => o.result.clientOrderId === clientOrderId && o.preview.intent.symbol === symbol);
    if (!order) throw Error('PAPER_ORDER_ABSENT');
    if (order.result.status === 'NEW') {
      this.ledger.balances[order.reservedAsset] = add(this.ledger.balances[order.reservedAsset] ?? '0', order.reserved);
      order.reserved = '0'; order.result.status = 'CANCELED'; order.result.observedAt = Date.now();
    }
    return structuredClone(order.result);
  }
}
