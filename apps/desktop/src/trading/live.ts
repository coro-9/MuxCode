// Live-trading DTOs shared by the host adapters, IPC bridge and renderer.
// Distinct vocabulary from the canonical Paper/Testnet engine: the frozen
// ExecutionEnvironment ('PAPER' | 'SPOT_TESTNET') cannot express live orders —
// these types never cross into it. Credentials never travel these channels;
// the bridge carries intents, previews, status and gate flags only.

export type LiveVenueId = 'binance' | 'oanda';
/** Honest environment labels — 'LIVE_*' is real money, 'OANDA_PRACTICE' is the
 * official vendor practice environment (still not local Paper). */
export type LiveEnvironment = 'LIVE_SPOT' | 'OANDA_PRACTICE' | 'OANDA_LIVE';

/** Conservative live policy — stricter than Paper/Testnet defaults and
 * independently owned by the live gate, never shared across environments. */
export interface LivePolicy {
  maxOrderNotional: string;
  maxDailyExecutedNotional: string;
  maxOpenOrders: number;
  allowedSymbols: string[];
  allowedQuoteAssets: string[];
}
/** Starter allowlist — deliberately small. Empty allowedSymbols would mean
 * UNRESTRICTED, so the default names a few majors only; the owner edits
 * trading-live.json policy to widen it. All caps still apply after arming. */
export const DEFAULT_LIVE_POLICY: LivePolicy = {
  maxOrderNotional: '50', maxDailyExecutedNotional: '200', maxOpenOrders: 2,
  allowedSymbols: ['BTCUSDT', 'ETHUSDT', 'BNBUSDT', 'EURUSD', 'GBPUSD', 'USDJPY'],
  allowedQuoteAssets: ['USDT', 'USDC', 'USD'],
};

export interface LiveGateStatus {
  /** Owner acceptance recorded — prerequisite for arming. PENDING until the
   * owner explicitly accepts after independent review. */
  reviewAccepted: boolean;
  acceptedAt: number | null;
  /** Session-scoped arm — resets on every app restart. */
  armed: boolean;
  armedAt: number | null;
  /** Persistent kill switch — blocks all new submissions. Does NOT touch open
   * orders (cancellation stays available to reduce risk). */
  killSwitchEngaged: boolean;
  killSwitchAt: number | null;
  /** Why submissions are currently blocked, if they are. */
  blockedReason: string | null;
  policy: LivePolicy;
  venues: Record<LiveVenueId, {
    credentialPresent: boolean;
    verified: boolean;
    environment: LiveEnvironment | null;
    accountLabel: string | null;
    /** Permissions the vendor reported for this credential. */
    permissions: string[];
  }>;
}

export interface LiveOrderIntent {
  venue: LiveVenueId;
  /** Canonical symbol form — Binance 'BTCUSDT', OANDA 'EURUSD' (adapter maps
   * to vendor spelling; FX units are never conflated with crypto quantity). */
  symbol: string;
  side: 'BUY' | 'SELL';
  /** LIMIT only in this scope — bounded worst-case price on every order. */
  type: 'LIMIT';
  quantity: string;
  price: string;
}

export interface LiveOrderCheck { code: string; ok: boolean; detail: string }

export interface LiveOrderPreview {
  previewId: string;
  venue: LiveVenueId;
  environment: LiveEnvironment;
  /** Masked account identity shown on the confirm screen. */
  accountLabel: string;
  symbol: string;
  /** Vendor-native instrument spelling for the confirm screen. */
  instrument: string;
  side: 'BUY' | 'SELL';
  type: 'LIMIT';
  quantity: string;
  price: string;
  /** Fresh venue quote at preview time. */
  indicativePrice: string;
  /** Expected maximum spend/proceeds in the notional asset. */
  notional: string;
  notionalAsset: string;
  /** Fees/spread disclosure where the venue exposes it. */
  feesOrSpread: string;
  /** OANDA leverage context (e.g. '3.33% / 30:1'), null on Binance. */
  marginRate: string | null;
  /** Available funds in the funding asset at preview time. */
  availableFunds: string;
  /** Every gate/filter/funds check run for this preview — rendered verbatim. */
  checks: LiveOrderCheck[];
  pass: boolean;
  createdAt: number;
  /** Confirm expires quickly — a stale preview can never submit. */
  expiresAt: number;
  liveLabel: string;
}

export type LiveOrderStatus = 'PENDING_SUBMIT' | 'UNKNOWN' | 'NEW' | 'PARTIALLY_FILLED' | 'FILLED' | 'CANCELED' | 'REJECTED' | 'EXPIRED';
export interface LiveOrderRecord {
  clientOrderId: string;
  venueOrderId: string | null;
  venue: LiveVenueId;
  environment: LiveEnvironment;
  symbol: string;
  instrument: string;
  side: 'BUY' | 'SELL';
  type: 'LIMIT';
  quantity: string;
  price: string;
  status: LiveOrderStatus;
  filledQty: string | null;
  avgPrice: string | null;
  submittedAt: number;
  updatedAt: number;
  lastError: string | null;
}

export interface LiveAccountSummary {
  venue: LiveVenueId;
  environment: LiveEnvironment;
  accountLabel: string;
  /** Asset holdings (Binance) or converted balances (OANDA, masked ids). */
  holdings: { asset: string; free: string; locked: string }[];
  marginRate: string | null;
  marginUsed: string | null;
  openPositions: { instrument: string; units: string; unrealizedPL: string }[];
  capturedAt: number;
}

/** Preload bridge surface (`window.muxLive`). Owner-initiated only: every
 * mutation channel is a deliberate click in the Connections UI. Agents, MuxBot
 * tools, schedulers and background tasks get NO methods here by construction —
 * this bridge is the ONLY live-order surface and it always requires a fresh
 * in-flight preview + explicit per-order confirm. */
export interface LiveBridgeApi {
  status(): Promise<LiveGateStatus>;
  /** Records owner acceptance of the pending-review live gate. */
  accept(): Promise<LiveGateStatus>;
  /** Session arming — fails while acceptance is pending or kill switch on. */
  arm(): Promise<LiveGateStatus>;
  disarm(): Promise<LiveGateStatus>;
  /** Persistent kill switch — instantly blocks submissions; never cancels
   * open orders (cancelling remains possible to reduce risk). */
  killSwitch(input: { engaged: boolean }): Promise<LiveGateStatus>;
  account(input: { venue: LiveVenueId }): Promise<LiveAccountSummary>;
  preview(input: { intent: LiveOrderIntent }): Promise<LiveOrderPreview>;
  /** The ONLY order-submission path. Requires armed + accepted + no kill
   * switch + a fresh unexpired preview. */
  confirm(input: { previewId: string }): Promise<LiveOrderRecord>;
  orders(input: { venue: LiveVenueId }): Promise<LiveOrderRecord[]>;
  cancel(input: { venue: LiveVenueId; clientOrderId: string }): Promise<LiveOrderRecord>;
}
