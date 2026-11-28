import type { Socket } from 'node:net';
import type { MarketSnapshot, SymbolRules } from '../../trading/contracts.js';
import type { TradingMarketData } from './venue.js';
import type { BrokerGatewayStatus } from '../../trading/connectors.js';
import { mul } from './math.js';

// Interactive Brokers and OANDA — connection/status BOUNDARIES only.
// Official references:
//   IBKR Client Portal Gateway: https://www.interactivebrokers.com/docs/web-api/getting-started
//   OANDA v20 REST:             https://developer.oanda.com/rest-live-v20/development-guide/
// Neither broker offers unauthenticated market/trade APIs. This module never
// attempts a login, never trusts a localhost service for account authority,
// and reports the exact owner-side prerequisite instead of faking a state.

// ── Interactive Brokers ─────────────────────────────────────────────────────

/** Client Portal Gateway and TWS/IB Gateway API ports probed for PRESENCE.
 * A listening socket only proves software is running — never that a session
 * is authenticated, authorized or safe to use. */
export const IBKR_GATEWAY_PORTS = [5000, 5001, 4001, 4002, 7496, 7497] as const;

export interface IbkrProbeOptions {
  connect?: (port: number, timeoutMs: number) => Promise<boolean>;
  now?: () => number;
}

async function tcpPresent(port: number, timeoutMs: number): Promise<boolean> {
  const { connect } = await import('node:net');
  return new Promise<boolean>((resolve) => {
    let socket: Socket | null = null;
    const done = (ok: boolean) => { try { socket?.destroy(); } catch { /* close best-effort */ } resolve(ok); };
    const timer = setTimeout(() => done(false), timeoutMs);
    socket = connect({ host: '127.0.0.1', port }, () => { clearTimeout(timer); done(true); });
    socket.on('error', () => { clearTimeout(timer); done(false); });
    socket.unref();
  });
}

/** Presence-only detection of a local IBKR gateway. No TLS session is
 * negotiated and no auth status is queried — those would touch whatever
 * session the owner may already have open. */
export async function detectIbkrGateway(options: IbkrProbeOptions = {}): Promise<BrokerGatewayStatus> {
  const probe = options.connect ?? tcpPresent;
  const now = options.now ?? Date.now;
  const open: number[] = [];
  for (const port of IBKR_GATEWAY_PORTS) {
    if (await probe(port, 900).catch(() => false)) open.push(port);
  }
  return {
    venueId: 'interactive-brokers',
    detected: open.length > 0,
    detail: open.length > 0
      ? `Local listener detected on port ${open.join(', ')} — presence only, not an authenticated session. Owner sign-in inside the official IB Gateway/TWS or Client Portal Gateway is required before any account function exists.`
      : 'No local IB Gateway, TWS or Client Portal Gateway listener detected (ports 5000/5001/4001/4002/7496/7497). Install and sign in to the official gateway first; MuxCode never performs the login.',
    checkedAt: now(),
  };
}

// ── OANDA ───────────────────────────────────────────────────────────────────

export type OandaEnvironment = 'practice' | 'live';
export const OANDA_ENVIRONMENT_ORIGINS: Readonly<Record<OandaEnvironment, string>> = {
  practice: 'https://api-fxpractice.oanda.com',
  live: 'https://api-fxtrade.oanda.com',
};

export interface OandaConfig {
  environment: OandaEnvironment;
  /** Owner-supplied fxTrade Practice/Live token. Never generated, scraped or
   * guessed — absence keeps every account function disabled. */
  tokenConfigured: boolean;
}

/** Safe environment selection + the honest token boundary. This is the entire
 * authorized surface: with no owner-supplied token there is no OANDA session
 * of any kind, including official practice. */
export function oandaEnvironmentStatus(config: OandaConfig, now = Date.now): BrokerGatewayStatus {
  return {
    venueId: 'oanda',
    detected: false,
    detail: `Environment selected: fxTrade ${config.environment} (${OANDA_ENVIRONMENT_ORIGINS[config.environment]}). ${config.tokenConfigured
      ? 'A token exists in the secure store — this checkout never reads or uses it.'
      : 'No access token configured. The owner may create a free fxTrade Practice token at oanda.com; MuxCode will only use it after explicit owner setup.'}`,
    checkedAt: now(),
  };
}

// ── Labeled synthetic reference markets (local paper simulation only) ───────
// These are NOT broker feeds: fixed synthetic quotes exercise the shared Mux
// Paper engine for instruments these brokers would list. They never reach a
// broker endpoint, never appear as live data, and are only registered in
// tests — the production venue registry keeps both brokers un-integrated.

export function syntheticInstrumentRules(venueId: string, symbol: string, baseAsset: string, quoteAsset: string, tickSize: string, stepSize: string): SymbolRules {
  return {
    venueId, symbol, baseAsset, quoteAsset, status: 'TRADING', isSpotTradingAllowed: true,
    orderTypes: ['LIMIT', 'MARKET'],
    filters: [
      { filterType: 'PRICE_FILTER', tickSize, minPrice: '0', maxPrice: '0' },
      { filterType: 'LOT_SIZE', minQty: stepSize, maxQty: '0', stepSize },
    ],
    exchangeFilters: [], fetchedAt: Date.now(), environment: 'PAPER',
  };
}

export function syntheticMarket(venueLabel: string, venueId: string, symbol: string, baseAsset: string, quoteAsset: string, price: string, bid: string, ask: string): TradingMarketData {
  const rules = syntheticInstrumentRules(venueId, symbol, baseAsset, quoteAsset, '0.01', '1');
  const base: MarketSnapshot = {
    id: `synthetic-${venueId}-${symbol}`, symbol, venue: venueLabel, venueId, researchMarket: 'LIVE_PUBLIC',
    capturedAt: Date.now(), serverTime: Date.now(), price, bid, ask,
    volume: '0', quoteVolume: mul('0', price), spreadBps: (Number(ask) - Number(bid)) / ((Number(ask) + Number(bid)) / 2) * 10_000,
    candles: [], bids: [[bid, '1']], asks: [[ask, '1']],
  };
  return {
    getSymbolRules: async s => {
      if (s !== symbol) throw Error('SYMBOL_UNSUPPORTED');
      return { ...rules, fetchedAt: Date.now() };
    },
    snapshot: async s => {
      if (s !== symbol) throw Error('SYMBOL_UNSUPPORTED');
      return { ...base, id: `synthetic-${venueId}-${symbol}-${Date.now()}`, capturedAt: Date.now(), serverTime: Date.now() };
    },
  };
}

/** FX example for the OANDA local paper cycle: EUR/USD-shaped synthetic pair.
 * Prices are fixed test constants, clearly not a live OANDA quote. */
export function oandaSyntheticEurUsd(): TradingMarketData {
  return syntheticMarket('OANDA_LOCAL_SYNTHETIC', 'oanda', 'EURUSD', 'EUR', 'USD', '1.1000', '1.0999', '1.1001');
}

/** Equity example for the IBKR local paper cycle: one generic USD stock line,
 * fixed synthetic quote — not real AAPL or IBKR market data. */
export function ibkrSyntheticStock(): TradingMarketData {
  return syntheticMarket('IBKR_LOCAL_SYNTHETIC', 'interactive-brokers', 'DEMOUSD', 'DEMO', 'USD', '100.00', '99.99', '100.01');
}
