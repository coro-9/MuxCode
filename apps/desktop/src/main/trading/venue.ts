import type { ExecutionEnvironment, MarketSnapshot, OrderPreview, OrderResult, SymbolRules, TradingConnection, TradingEnvironment, TradingMarketDataRequest, TradingOrderRequest, TradingVenueDescriptor } from '../../trading/contracts.js';
import { tradingVenueIdentity } from '../../trading/venues.js';

/** Public/reference reads have no credential, account or order authority. */
export interface TradingMarketData {
  getSymbolRules(symbol: string): Promise<SymbolRules>;
  snapshot(symbol: string): Promise<MarketSnapshot>;
}
export interface TradingReferenceData extends TradingMarketData {
  referencePrice(symbol: string): Promise<string>;
  weightedAverage(symbol: string): Promise<{ price: string; mins: number }>;
}
export interface TradingExecutionAdapter {
  readonly environment: ExecutionEnvironment;
  getSymbolRules(symbol: string): Promise<SymbolRules>;
  getBalances(): Promise<Record<string, string>>;
  getOpenOrders(): Promise<{ symbol: string; clientOrderId: string }[]>;
  validateOrder(preview: OrderPreview): Promise<void>;
  placeOrder(preview: OrderPreview, clientOrderId: string): Promise<OrderResult>;
  getOrder(symbol: string, clientOrderId: string): Promise<OrderResult>;
  cancelOrder(symbol: string, clientOrderId: string): Promise<OrderResult>;
}
export interface TradingConnectionAdapter {
  status(): TradingConnection;
  probe(): Promise<TradingConnection>;
  connect(input: { apiKey: string; secret: string }): Promise<TradingConnection>;
  disconnect(): Promise<TradingConnection>;
}
/** One implemented venue boundary. Paper never enters execution(): Mux owns
 * its ledger and consumes only marketData('PUBLIC') reference facts. */
export interface TradingVenueAdapter {
  readonly descriptor: TradingVenueDescriptor;
  readonly connection?: TradingConnectionAdapter;
  marketData(environment: TradingEnvironment): TradingReferenceData;
  execution(environment: Exclude<ExecutionEnvironment, 'PAPER'>, connectionId?: string | null): TradingExecutionAdapter;
  isOrderAbsence(error: unknown): boolean;
}
export class TradingVenueRegistry {
  private readonly adapters = new Map<string, TradingVenueAdapter>();
  constructor(adapters: readonly TradingVenueAdapter[]) {
    for (const adapter of adapters) {
      if (adapter.descriptor.status !== 'qualified' || this.adapters.has(adapter.descriptor.id)) throw Error('TRADING_VENUE_REGISTRATION_INVALID');
      this.adapters.set(adapter.descriptor.id, adapter);
    }
  }
  get(venueId: string): TradingVenueAdapter {
    const adapter = this.adapters.get(venueId);
    if (!adapter) throw Error('TRADING_VENUE_NOT_INTEGRATED');
    return adapter;
  }
  requireMode(venueId: string, mode: ExecutionEnvironment): TradingVenueAdapter {
    if (mode !== 'PAPER' && mode !== 'SPOT_TESTNET') throw Error('TRADING_EXECUTION_MODE_UNSUPPORTED');
    const adapter = this.get(venueId), c = adapter.descriptor.capabilities;
    if (!c.marketData || !adapter.descriptor.environments.includes('PUBLIC')) throw Error('TRADING_MARKET_NOT_SUPPORTED');
    if (mode === 'PAPER' ? !c.paperReferenceData : !c.testnet || !adapter.descriptor.environments.includes('TESTNET')) throw Error('TRADING_EXECUTION_MODE_UNSUPPORTED');
    return adapter;
  }
  market(request: TradingMarketDataRequest): TradingReferenceData {
    const adapter = this.get(request.venueId);
    if (!adapter.descriptor.capabilities.marketData || !adapter.descriptor.environments.includes(request.environment) || !adapter.descriptor.symbols.includes(request.symbol)) throw Error('TRADING_MARKET_NOT_SUPPORTED');
    return adapter.marketData(request.environment);
  }
  connection(venueId: string): TradingConnectionAdapter {
    const adapter = this.get(venueId);
    if (adapter.descriptor.auth === 'none' || !adapter.connection) throw Error('TRADING_CONNECTION_UNAVAILABLE');
    return adapter.connection;
  }
  /** Structural binding check runs before any venue side effect. */
  assertBinding(venueId: string, preview: OrderPreview, connectionId?: string | null): void {
    this.get(venueId);
    if (tradingVenueIdentity(preview.venueId, preview.venue) !== venueId || preview.rules?.venueId !== undefined && preview.rules.venueId !== venueId) throw Error('TRADING_VENUE_MISMATCH');
    if (preview.venueConnectionId !== undefined && preview.venueConnectionId !== connectionId) throw Error('TRADING_CONNECTION_MISMATCH');
  }
  assertOrder(venueId: string, request: TradingOrderRequest, connectionId?: string | null): void {
    this.assertBinding(venueId, request.preview, connectionId);
    const adapter = this.requireMode(venueId, request.preview.environment);
    if (!adapter.descriptor.symbols.includes(request.preview.intent.symbol)) throw Error('TRADING_MARKET_NOT_SUPPORTED');
    if (!['LIMIT', 'MARKET'].includes(request.preview.intent.type)) throw Error('TRADING_ORDER_TYPE_UNSUPPORTED');
    if (request.preview.intent.type === 'LIMIT' ? !adapter.descriptor.capabilities.limitOrders : request.preview.environment !== 'PAPER' && !adapter.descriptor.capabilities.marketOrders) throw Error('TRADING_ORDER_TYPE_UNSUPPORTED');
  }
  requireReconciliation(venueId: string, mode: ExecutionEnvironment): void {
    const adapter = this.requireMode(venueId, mode);
    if (mode !== 'PAPER' && !adapter.descriptor.capabilities.orderReconciliation) throw Error('TRADING_RECONCILIATION_UNSUPPORTED');
  }
}
