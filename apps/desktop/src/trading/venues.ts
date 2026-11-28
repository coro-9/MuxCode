import type { TradingVenueDescriptor, TradingVenueSelection } from './contracts.js';

export const DEFAULT_TRADING_VENUE_ID = 'binance';
export const BINANCE_TESTNET_CONNECTION_ID = 'binancespottestnet';
const unavailable = Object.freeze({ marketData: false, spotTrading: false, paperReferenceData: false, testnet: false, privateAccountRead: false, marketOrders: false, limitOrders: false, orderReconciliation: false, websocketStreams: false });

/** This catalog describes implemented host integrations, not a venue's entire
 * commercial product. An unintegrated venue exposes no connection authority. */
export const TRADING_VENUES: readonly TradingVenueDescriptor[] = [
  { id: 'binance', name: 'Binance', markets: ['Crypto Spot'], status: 'qualified', environments: ['PUBLIC', 'TESTNET'], auth: 'hmac-key-secret', symbols: ['BTCUSDT', 'ETHUSDT', 'BNBUSDT'],
    capabilities: { marketData: true, spotTrading: true, paperReferenceData: true, testnet: true, privateAccountRead: true, marketOrders: false, limitOrders: true, orderReconciliation: true, websocketStreams: false } },
  // Kraken/Coinbase are PUBLIC-DATA-ONLY integrations: no auth surface, no
  // private account read and no order routing — Mux Paper consumes the public
  // reference data; symbols are the curated USDT-quoted pairs each venue
  // actually lists (Kraken names BTC 'XBT').
  { id: 'kraken', name: 'Kraken', markets: ['Crypto Spot'], status: 'qualified', environments: ['PUBLIC'], auth: 'none', symbols: ['XBTUSDT', 'ETHUSDT', 'BNBUSDT'],
    capabilities: { marketData: true, spotTrading: false, paperReferenceData: true, testnet: false, privateAccountRead: false, marketOrders: false, limitOrders: true, orderReconciliation: false, websocketStreams: false } },
  { id: 'coinbase', name: 'Coinbase', markets: ['Crypto Spot'], status: 'qualified', environments: ['PUBLIC'], auth: 'none', symbols: ['BTCUSDT', 'ETHUSDT', 'SOLUSDT'],
    capabilities: { marketData: true, spotTrading: false, paperReferenceData: true, testnet: false, privateAccountRead: false, marketOrders: false, limitOrders: true, orderReconciliation: false, websocketStreams: false } },
  { id: 'interactive-brokers', name: 'Interactive Brokers', markets: ['Stocks', 'Options', 'Futures', 'Forex'], status: 'not-integrated', environments: [], auth: 'none', symbols: [], capabilities: unavailable },
  { id: 'oanda', name: 'OANDA', markets: ['Forex', 'CFDs (where available)'], status: 'not-integrated', environments: [], auth: 'none', symbols: [], capabilities: unavailable },
];
export const tradingVenueDescriptor = (id: string): TradingVenueDescriptor | undefined => TRADING_VENUES.find(v => v.id === id);
/** Only known historical display codes can substitute for an absent ID. */
export const tradingVenueIdentity = (venueId: string | undefined, legacyVenue: string): string | undefined => venueId ?? (legacyVenue === 'BINANCE_SPOT' ? DEFAULT_TRADING_VENUE_ID : undefined);

/** Additive and idempotent: legacy aliases, unknown fields and existing IDs
 * remain untouched. Callers never apply this to hash-bound order previews. */
export function backfillTradingVenue<T extends TradingVenueSelection>(value: T): T & { venueId: string; venueConnectionId: string | null } {
  const venueId = value.venueId ?? DEFAULT_TRADING_VENUE_ID;
  const venueConnectionId = value.venueConnectionId !== undefined ? value.venueConnectionId
    : value.binanceConnectionId ?? (venueId === DEFAULT_TRADING_VENUE_ID ? BINANCE_TESTNET_CONNECTION_ID : null);
  return { ...value, venueId, venueConnectionId };
}
