// Public connector DTOs shared by the host adapters, the IPC bridge and the
// Trading Connections renderer. Read-only public market data only — no
// credential, signing or order payload ever crosses this boundary.
export interface PublicVenueQuote {
  venueId: string;
  symbol: string;
  price: string;
  bid: string;
  ask: string;
  /** Host timestamp (epoch ms) when the venue response was captured. */
  capturedAt: number;
  /** Stable origin label shown in the UI (e.g. 'kraken-public-rest'). */
  source: string;
}

export type VenueQuoteResult =
  | { ok: true; quote: PublicVenueQuote }
  | { ok: false; code: string };

/** Local broker-gateway detection facts — presence only. A positive result
 * means a service answered; it never implies an authenticated session. */
export interface BrokerGatewayStatus {
  venueId: 'interactive-brokers' | 'oanda';
  detected: boolean;
  /** Human-readable prerequisite or detection detail. */
  detail: string;
  checkedAt: number;
}

export type WalletProviderId = 'metamask' | 'phantom' | 'trust-wallet';

/** Wallet card state for the Trading Connections surface. 'ready' means the
 * integration boundary exists; it never means an owner wallet connected. */
export interface WalletConnectionInfo {
  id: WalletProviderId;
  state: 'integration-ready' | 'unsupported';
  /** Exact owner action still required before any wallet could connect. */
  prerequisite: string;
  /** Which public read-only surface the integration would use. */
  scope: string;
}

// ── Official sandbox / environment classification ───────────────────────────
// Honest per-surface verdicts shared by the main-process probes and the
// renderer card. The labels are literal — a probe can never upgrade a vendor
// static mock or a marketing redirect into "sandbox verified".
export type SandboxClassification =
  | 'OFFICIAL_NO_AUTH_VERIFIED'   // real unauthenticated official endpoint answered
  | 'OFFICIAL_SANDBOX_VERIFIED'   // official test environment answered unauthenticated
  | 'VENDOR_STATIC_MOCK'          // reachable, but vendor returns canned data
  | 'DECOMMISSIONED'              // vendor retired the environment (redirect/404)
  | 'REQUIRES_OWNER'              // reachable boundary confirmed auth-required
  | 'UNREACHABLE';                // probe failed closed

export interface SandboxEnvironmentStatus {
  /** Stable surface id, e.g. 'kraken-futures-demo'. */
  surface: string;
  /** Catalog/venue id this surface belongs to. */
  venueId: string;
  classification: SandboxClassification;
  reachable: boolean;
  /** What the probe actually observed, in plain language. */
  detail: string;
  /** Non-secret observations (counts, sample public price). */
  observed: Record<string, unknown> | null;
  /** The exact owner action still required for deeper access, if any. */
  prerequisite: string | null;
  checkedAt: number;
}

// ── EIP-6963 injected wallet discovery (renderer-side, read-only) ───────────
// Real discovery plumbing: wallets announce themselves via window events; we
// only collect the public announcements. A discovery result of zero is the
// honest state on stock Electron — no extension can be assumed present.
export interface Eip6963ProviderInfo {
  uuid: string;
  name: string;
  icon?: string;
  rdns?: string;
}

/** Minimal EventTarget surface so the discovery helper is testable outside
 * the browser and stays DOM-free. */
export interface Eip6963Target {
  addEventListener(type: string, listener: (event: unknown) => void): void;
  removeEventListener(type: string, listener: (event: unknown) => void): void;
  dispatchEvent(event: unknown): boolean;
}

export interface InjectedWalletDiscovery {
  /** Fire the standard request event so installed wallets re-announce. */
  announce(): void;
  /** Public provider infos discovered so far (deduplicated by uuid). */
  providers(): readonly Eip6963ProviderInfo[];
  /** The announced EIP-1193 provider object for one uuid — kept in renderer
   * memory only, never serialized or sent over IPC. Used solely for
   * owner-clicked account-read requests (eth_requestAccounts). */
  providerObject(uuid: string): unknown;
  /** Well-known injected globals, e.g. Phantom's window.phantom.solana. */
  injectedGlobals(): readonly { id: string; label: string }[];
  /** Detach the announcement listener. */
  stop(): void;
}

const VALID_RDNS = /^[a-z0-9]([a-z0-9-]*[a-z0-9])?(\.[a-z0-9]([a-z0-9-]*[a-z0-9])?)+$/;

/** EIP-6963 provider-discovery listener. Collects `eip6963:announceProvider`
 * CustomEvent detail objects; announces via `eip6963:requestProvider`.
 * Announcement metadata is public; the provider object stays renderer-local
 * and is only touched when the owner clicks Connect. */
export function createEip6963Discovery(target: Eip6963Target, scope: Record<string, unknown> = {}): InjectedWalletDiscovery {
  const found = new Map<string, Eip6963ProviderInfo>();
  const objects = new Map<string, unknown>();
  const onAnnounce = (event: unknown) => {
    const detail = (event as { detail?: { info?: unknown; provider?: unknown } })?.detail;
    const info = detail?.info;
    if (!info || typeof info !== 'object') return;
    const { uuid, name, icon, rdns } = info as Record<string, unknown>;
    if (typeof uuid !== 'string' || !uuid || typeof name !== 'string' || !name) return;
    if (rdns !== undefined && (typeof rdns !== 'string' || !VALID_RDNS.test(rdns))) return;
    if (!found.has(uuid)) {
      found.set(uuid, { uuid, name, icon: typeof icon === 'string' ? icon : undefined, rdns: rdns as string | undefined });
      if (detail.provider != null) objects.set(uuid, detail.provider);
    }
  };
  target.addEventListener('eip6963:announceProvider', onAnnounce);
  return {
    announce() {
      try {
        const EventCtor = (globalThis as { Event?: new (type: string) => unknown }).Event;
        if (EventCtor) target.dispatchEvent(new EventCtor('eip6963:requestProvider'));
      } catch { /* dispatch failure is non-fatal; announcements may still arrive */ }
    },
    providers: () => [...found.values()],
    providerObject: uuid => objects.get(uuid),
    injectedGlobals() {
      const rows: { id: string; label: string }[] = [];
      const phantom = scope.phantom as { solana?: { isPhantom?: boolean } } | undefined;
      if (phantom?.solana?.isPhantom === true) rows.push({ id: 'phantom', label: 'Phantom (injected Solana provider)' });
      const trust = (scope.trustwallet ?? scope.trustWallet) as unknown;
      if (trust != null) rows.push({ id: 'trust-wallet', label: 'Trust Wallet (injected provider)' });
      return rows;
    },
    stop() { target.removeEventListener('eip6963:announceProvider', onAnnounce); },
  };
}

// ── Owner-credential account connections ────────────────────────────────────
// Read-only verification only. Credentials travel ONE way (renderer → main →
// encrypted vault) over owner-initiated IPC; no secret is ever returned to the
// renderer, and no order/signing/withdrawal surface exists on this channel.
export type AccountProviderId =
  | 'binance' | 'kraken' | 'coinbase' | 'interactive-brokers'
  | 'oanda' | 'metamask' | 'phantom' | 'trust-wallet';

export type AccountConnectionState =
  | 'NOT_CONFIGURED'              // nothing stored / clean slate
  | 'SETUP_REQUIRED'              // owner must create or register something first
  | 'AUTHORIZATION_REQUIRED'      // prerequisite done; owner authorization step pending
  | 'CONNECTING_OR_AWAITING_USER' // verify call in flight or waiting on wallet approval
  | 'CONFIGURED_BUT_UNVERIFIED'   // credential stored, verification not yet successful
  | 'VERIFIED_READ_ONLY'          // a genuine read-only vendor reply confirmed the credential
  | 'SESSION_EXPIRED_OR_REVOKED'  // vendor rejected a previously stored credential
  | 'ERROR';                      // transport/vault failure — lastError carries the code

export interface ProviderAccountStatus {
  providerId: AccountProviderId;
  state: AccountConnectionState;
  /** 'live-readonly' | 'practice' | 'live' | 'gateway' | 'wallet' */
  mode: string;
  environment?: 'practice' | 'live';
  /** Masked identity label — never a raw key or full account id. */
  accountLabel: string | null;
  /** Permissions the vendor reported for this credential. */
  permissions: string[];
  configuredAt: number | null;
  verifiedAt: number | null;
  /** Safe error code (no secrets), e.g. 'KRAKEN_AUTH_REJECTED'. */
  lastError: string | null;
  /** Whether the device vault persists secrets (false → connect disabled). */
  vaultPersistent: boolean;
  /** Official setup surfaces the card may open via the allowlisted channel. */
  setupLinks: string[];
  /** Local-disconnect vs remote-revoke disclosure shown on the card. */
  revokeHint: string | null;
  /** Non-secret stored config (e.g. WalletConnect project id presence). */
  config: Record<string, string>;
}

/** Credential input per provider — forwarded to main, never persisted in
 * renderer state beyond the submit call. Empty object for wallet/gateway
 * cards that carry only non-secret config. */
export interface AccountConnectInput {
  providerId: AccountProviderId;
  fields: Record<string, string>;
}

/** Preload bridge surface (`window.muxConnectors`). Account methods below are
 * owner-initiated and strictly read-only-verification: connect stores the
 * credential in the device vault and proves it with ONE documented read-only
 * endpoint. No order, transfer, withdrawal, or signing method exists. */
export interface ConnectorBridgeApi {
  quote(input: { venueId: string; symbol: string }): Promise<VenueQuoteResult>;
  brokerGateway(input: { venueId: 'interactive-brokers' | 'oanda' }): Promise<BrokerGatewayStatus>;
  wallets(): Promise<readonly WalletConnectionInfo[]>;
  /** Bounded read-only probes of official vendor sandbox/demo environments.
   * Results are classified honestly; no probe carries credentials. */
  sandboxStatus(): Promise<readonly SandboxEnvironmentStatus[]>;
  accountStatus(input: { providerId: AccountProviderId }): Promise<ProviderAccountStatus>;
  accountConnect(input: AccountConnectInput): Promise<ProviderAccountStatus>;
  accountVerify(input: { providerId: AccountProviderId }): Promise<ProviderAccountStatus>;
  accountDisconnect(input: { providerId: AccountProviderId }): Promise<ProviderAccountStatus>;
  /** Opens one of the fixed OFFICIAL_SETUP_LINKS destinations in the system
   * browser. The renderer sends the link KEY — never a URL. */
  openSetup(input: { linkId: string }): Promise<{ ok: boolean }>;
}
