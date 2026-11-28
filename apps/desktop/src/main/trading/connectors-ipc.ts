import type { IpcMain } from 'electron';
import { z } from 'zod';
import type { TradingVenueRegistry } from './venue.js';
import type { PublicVenueQuote, VenueQuoteResult, BrokerGatewayStatus, WalletConnectionInfo, SandboxEnvironmentStatus, ProviderAccountStatus } from '../../trading/connectors.js';
import { TRADING_VENUES } from '../../trading/venues.js';
import { detectIbkrGateway, oandaEnvironmentStatus, type IbkrProbeOptions, type OandaConfig } from './brokers.js';
import { officialEnvironmentStatus, type SandboxProbeOptions } from './sandboxes.js';
import { WALLET_CONNECTION_INFO } from './wallets.js';
import { OFFICIAL_SETUP_LINKS, type AccountConnectionService } from './account-connections.js';

// Additive read-only connector surface for the Trading Connections view.
// Channels: public quote reads on implemented venues, broker prerequisite
// detection and the static wallet readiness catalog. No channel here can
// connect, sign, order or authenticate — they only report public/derived
// state. All errors are collapsed to safe codes, matching trading:* policy.
//
// The account* channels are owner-initiated credential binds that verify via
// ONE documented read-only endpoint per provider. Secrets travel renderer →
// main → safeStorage vault and are never returned. openSetup accepts a fixed
// link KEY only — renderer-supplied URLs are rejected outright.
export interface ConnectorIpcOptions {
  ibkrProbe?: IbkrProbeOptions;
  oanda?: () => OandaConfig;
  /** Test seam for the sandbox probes — production defaults to real fetch. */
  sandboxes?: SandboxProbeOptions;
  /** Owner-credential account service — absent = channels report unavailable. */
  accounts?: AccountConnectionService;
  /** System-browser opener for the fixed official setup links. */
  openExternal?: (url: string) => Promise<void>;
}

const safeCode = (e: unknown): string => e instanceof Error && /^[A-Z0-9_-]+$/.test(e.message) ? e.message : 'CONNECTOR_REQUEST_REJECTED';

export function registerTradingConnectors(ipc: IpcMain, venues: TradingVenueRegistry, options: ConnectorIpcOptions = {}): void {
  const handle = (name: string, f: (input: unknown) => unknown) =>
    ipc.handle(`tradingConnectors:${name}`, async (_event, input) => f(input));

  handle('quote', async (input): Promise<VenueQuoteResult> => {
    const v = z.object({ venueId: z.string().min(1).max(128), symbol: z.string().min(1).max(32) }).strict().parse(input);
    // Only venues the catalog marks qualified with public market data may
    // answer; the registry itself enforces capability before any network call.
    const descriptor = TRADING_VENUES.find(d => d.id === v.venueId);
    if (!descriptor || descriptor.status !== 'qualified' || !descriptor.capabilities.marketData || !descriptor.environments.includes('PUBLIC'))
      return { ok: false, code: 'TRADING_MARKET_NOT_SUPPORTED' };
    try {
      const market = venues.market({ venueId: v.venueId, environment: 'PUBLIC', symbol: v.symbol });
      if ('quote' in market && typeof (market as { quote?: unknown }).quote === 'function') {
        const quote = await (market as { quote: (symbol: string) => Promise<PublicVenueQuote> }).quote(v.symbol);
        return { ok: true, quote };
      }
      const snapshot = await market.snapshot(v.symbol);
      return { ok: true, quote: { venueId: v.venueId, symbol: v.symbol, price: snapshot.price, bid: snapshot.bid, ask: snapshot.ask, capturedAt: snapshot.capturedAt, source: `${v.venueId}-public-snapshot` } };
    } catch (error) {
      return { ok: false, code: safeCode(error) };
    }
  });

  handle('brokerGateway', async (input): Promise<BrokerGatewayStatus> => {
    const v = z.object({ venueId: z.enum(['interactive-brokers', 'oanda']) }).strict().parse(input);
    if (v.venueId === 'interactive-brokers') return detectIbkrGateway(options.ibkrProbe);
    return oandaEnvironmentStatus(options.oanda?.() ?? { environment: 'practice', tokenConfigured: false });
  });

  handle('wallets', async (): Promise<readonly WalletConnectionInfo[]> => WALLET_CONNECTION_INFO);

  handle('sandboxStatus', async (): Promise<readonly SandboxEnvironmentStatus[]> => officialEnvironmentStatus(options.sandboxes));

  // ── Owner-credential account connections (read-only verification only) ──
  const providerId = z.enum(['binance', 'kraken', 'coinbase', 'interactive-brokers', 'oanda', 'metamask', 'phantom', 'trust-wallet']);
  const accounts = (): AccountConnectionService => {
    if (!options.accounts) throw new Error('ACCOUNT_CONNECTIONS_UNAVAILABLE');
    return options.accounts;
  };

  handle('accountStatus', async (input): Promise<ProviderAccountStatus> => {
    const v = z.object({ providerId }).strict().parse(input);
    return accounts().status(v.providerId);
  });

  handle('accountConnect', async (input): Promise<ProviderAccountStatus> => {
    const v = z.object({
      providerId,
      fields: z.record(z.string(), z.string().max(8192)).refine(o => Object.keys(o).length <= 8, { message: 'TOO_MANY_FIELDS' }),
    }).strict().parse(input);
    try {
      return await accounts().connect(v.providerId, v.fields);
    } catch (error) {
      // Credential faults surface as a safe status row, never a throw that
      // could carry secret material through the channel.
      return {
        providerId: v.providerId, state: 'ERROR', mode: 'live-readonly',
        accountLabel: null, permissions: [], configuredAt: null, verifiedAt: null,
        lastError: safeCode(error), vaultPersistent: false, setupLinks: [], revokeHint: null, config: {},
      };
    }
  });

  handle('accountVerify', async (input): Promise<ProviderAccountStatus> => {
    const v = z.object({ providerId }).strict().parse(input);
    return accounts().verifyStatus(v.providerId);
  });

  handle('accountDisconnect', async (input): Promise<ProviderAccountStatus> => {
    const v = z.object({ providerId }).strict().parse(input);
    return accounts().disconnect(v.providerId);
  });

  handle('openSetup', async (input): Promise<{ ok: boolean }> => {
    const v = z.object({ linkId: z.string().max(64) }).strict().parse(input);
    const url = OFFICIAL_SETUP_LINKS[v.linkId as keyof typeof OFFICIAL_SETUP_LINKS];
    if (!url || typeof options.openExternal !== 'function') throw new Error('SETUP_LINK_UNAVAILABLE');
    await options.openExternal(url);
    return { ok: true };
  });
}
