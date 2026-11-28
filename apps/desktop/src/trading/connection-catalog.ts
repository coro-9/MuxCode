import { tradingVenueDescriptor } from './venues.js';

export type TradingConnectionKind = 'exchange' | 'broker' | 'wallet';
/** Honest integration state, shown on the card — never implies an account,
 * wallet or vendor session exists.
 *   integrated        — a real adapter is registered in the venue registry
 *   integration-ready — a boundary exists (market data, detection or wallet
 *                       session semantics) but an owner action stands between
 *                       the app and any private/connected state
 *   planned           — no adapter boundary exists yet */
export type TradingConnectionIntegration = 'integrated' | 'integration-ready' | 'planned';
export interface TradingConnectionCatalogItem {
  readonly id: string;
  readonly kind: TradingConnectionKind;
  readonly name: string;
  readonly assetClasses: readonly string[];
  readonly status: 'qualified' | 'not-integrated';
  readonly integration: TradingConnectionIntegration;
  /** Reference to an implemented venue adapter; never wallet signing authority. */
  readonly adapterId?: string;
  readonly supported: boolean;
  readonly capabilities: readonly string[];
  /** One-line description shown on the card (e.g. "Crypto exchange"). */
  readonly summary: string;
  /** What the current integration actually does / what a private connection
   * would still require — the card renders this verbatim. */
  readonly detail: string;
  /** The exact remaining owner action, when any, before account-level use. */
  readonly ownerAction?: string;
}

/** Static presentation + integration notes per catalog id. `detail` states
 * verifiable facts about the CURRENT build; `ownerAction` states the exact
 * remaining human prerequisite — neither ever implies a session exists. */
const ITEM_NOTES: Record<string, { summary: string; detail: string; ownerAction?: string }> = {
  binance: {
    summary: 'Crypto exchange',
    detail: 'Spot market data and the established Mux Paper/Testnet path. The live-account connection verifies the key against Binance apiRestrictions (read-only verification). A narrow owner-gated LIVE SPOT order path exists — LIMIT orders only, behind owner acceptance, session arming, per-order confirm and the kill switch; the key needs Enable Spot Trading and is refused if it permits withdrawals. Testnet connection is unchanged and separately managed.',
    ownerAction: 'Create an API key at Binance API Management with "Enable Reading" + "Enable Spot Trading" (IP-restrict it; never enable withdrawals, margin or futures), then paste it below. Live stays OFF until your acceptance and independent review.',
  },
  kraken: {
    summary: 'Crypto exchange',
    detail: 'Official public market data (Kraken Spot REST) integrated — quotes, candles, book and symbol rules for listed USDT pairs. Kraken Futures production public data also verified; the official Futures demo environment was decommissioned by the vendor, so no futures order path exists. Paper simulation uses spot reference data inside Mux. Account connection verifies the key via GetApiKeyInfo — read-only, no trading path.',
    ownerAction: 'Generate an API key in Kraken Pro → Settings → API (query permissions only), then paste it below.',
  },
  coinbase: {
    summary: 'Crypto exchange',
    detail: 'Official public market data (Coinbase Exchange REST) integrated — quotes, candles, book and product rules for listed USDT pairs. The official Exchange sandbox answers public reads unauthenticated; the Advanced Trade sandbox returns vendor static mock data only. Account connection uses a CDP API key verified by a read-only brokerage accounts call. OAuth sign-in requires an approved Coinbase partner client — none is registered.',
    ownerAction: 'Create a CDP API key at portal.cdp.coinbase.com (view permission only), then paste the key name and EC private key below.',
  },
  'interactive-brokers': {
    summary: 'Multi-asset broker',
    detail: 'Connection boundary implemented: local Client Portal Gateway / TWS presence detection plus a labeled local paper simulation for a simple stock instrument. No IBKR account, session or market feed is reachable without the gateway and owner sign-in. Detected presence is never reported as an authenticated session.',
    ownerAction: 'Run the official IB Gateway, TWS or Client Portal Gateway locally and sign in; links below open the official download/docs.',
  },
  oanda: {
    summary: 'Forex/CFD broker',
    detail: 'Connection boundary implemented: fxTrade practice/live environment selection plus a labeled local paper simulation for one FX pair. Account connection verifies an owner token against GET /v3/accounts — the same call that proves the account division supports v20. A narrow owner-gated LIMIT order path exists for v20-eligible accounts — behind owner acceptance, session arming, per-order confirm and the kill switch. Practice and Live credentials/origins are fully separate.',
    ownerAction: 'Create a personal access token in the OANDA HUB (Manage API Access), choose the environment, then paste it below.',
  },
  metamask: {
    summary: 'Ethereum wallet',
    detail: 'Connection integration ready — EIP-1193/EIP-6963 discovery plus a genuine owner-clicked eth_requestAccounts path when a provider is injected (read-only account address). MuxCode never requests wallet credentials or signatures.',
    ownerAction: 'Install MetaMask and approve the connection inside the wallet when prompted; read-only account address only.',
  },
  phantom: {
    summary: 'Solana wallet',
    detail: 'Connection integration ready — a genuine owner-clicked solana.connect() path when the injected provider exists (read-only public address). No injected provider is assumed present on desktop.',
    ownerAction: 'Install Phantom and approve the connection inside the wallet; read-only public address only.',
  },
  'trust-wallet': {
    summary: 'Multi-chain wallet',
    detail: 'Connection integration ready — injected Trust Wallet providers connect directly (read-only account address). QR/deep-link sessions need a WalletConnect project id (register at cloud.reown.com) and a WalletConnect client — approval always happens inside Trust Wallet.',
    ownerAction: 'Install Trust Wallet, or enter a WalletConnect project id, then approve the session inside the wallet.',
  },
};

export const TRADING_CONNECTION_SECTIONS: readonly { kind: TradingConnectionKind; label: string }[] = [
  { kind: 'exchange', label: 'Exchanges' },
  { kind: 'broker', label: 'Brokers' },
  { kind: 'wallet', label: 'Wallets' },
];

/** Presentation notes for one catalog/venue id — used by both the catalog
 * card and the direct venue-card fallback so the copy cannot diverge. */
export const tradingConnectionNotes = (id: string): { summary: string; detail: string; ownerAction?: string; plannedIntegration?: string } | undefined =>
  ITEM_NOTES[id] ? { ...ITEM_NOTES[id] } : undefined;

function venueItem(id: string, kind: 'exchange' | 'broker'): TradingConnectionCatalogItem {
  const venue = tradingVenueDescriptor(id)!;
  const supported = venue.status === 'qualified';
  const notes = ITEM_NOTES[id];
  // Brokers carry an implemented connection boundary without a registered
  // venue adapter; wallets never register venues at all.
  const boundary = id === 'interactive-brokers' || id === 'oanda';
  return { id, kind, name: venue.name, assetClasses: venue.markets, status: venue.status, supported,
    integration: supported ? 'integrated' : boundary ? 'integration-ready' : 'planned',
    ...(supported ? { adapterId: venue.id } : {}),
    capabilities: Object.entries(venue.capabilities).filter(([, enabled]) => enabled).map(([name]) => name),
    summary: notes?.summary ?? '', detail: notes?.detail ?? '', ownerAction: notes?.ownerAction,
  };
}

/** Presentation catalog only. Wallets neither register venues nor gain
 * execution or signing authority. Items never expose connection controls. */
export const TRADING_CONNECTION_CATALOG: readonly TradingConnectionCatalogItem[] = [
  venueItem('binance', 'exchange'),
  venueItem('kraken', 'exchange'),
  venueItem('coinbase', 'exchange'),
  venueItem('interactive-brokers', 'broker'),
  venueItem('oanda', 'broker'),
  ...[
    { id: 'metamask', name: 'MetaMask' },
    { id: 'phantom', name: 'Phantom' },
    { id: 'trust-wallet', name: 'Trust Wallet' },
  ].map(wallet => {
    const notes = ITEM_NOTES[wallet.id];
    return { ...wallet, kind: 'wallet' as const, assetClasses: ['Crypto'], status: 'not-integrated' as const,
      integration: 'integration-ready' as const, supported: false, capabilities: [] as string[],
      summary: notes?.summary ?? '', detail: notes?.detail ?? '', ownerAction: notes?.ownerAction };
  }),
];
