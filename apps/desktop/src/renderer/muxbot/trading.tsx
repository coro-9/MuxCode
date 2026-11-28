import * as React from 'react';
import { tradingBriefConflicts } from '../../shared/trading-brief.js';
const MarketChart = React.lazy(() => import('./market-chart.js').then(m => ({default:m.MarketChart})));
const readMarket = (input: import('../../shared/market-feed.js').MarketFeedRequest) => { if(!window.muxTrading)throw Error('Market feed unavailable');return window.muxTrading.marketCandles(input); };
import type { TradingApi, TradingAttempt, TradingConnection, TradingJournalProof, TradingSession, TradingState, TradingVenueDescriptor, ExecutionEnvironment, OrderPreview } from '../../trading/contracts.js';
import { DEFAULT_TRADING_VENUE_ID, TRADING_VENUES, tradingVenueDescriptor } from '../../trading/venues.js';
import { TRADING_CONNECTION_CATALOG, TRADING_CONNECTION_SECTIONS, tradingConnectionNotes, type TradingConnectionCatalogItem } from '../../trading/connection-catalog.js';
import type { MuxBotActivityEvent, MuxBotInvocation, MuxBotJob } from '../../muxbot/contracts.js';
import { packetReceiptSources } from '../../muxbot/contracts.js';
import type { AccountConnectionState, AccountProviderId, BrokerGatewayStatus, ProviderAccountStatus, PublicVenueQuote, SandboxEnvironmentStatus } from '../../trading/connectors.js';
import { createEip6963Discovery } from '../../trading/connectors.js';
declare global { interface Window { muxTrading?: TradingApi; muxConnectors?: import('../../trading/connectors.js').ConnectorBridgeApi; muxLive?: import('../../trading/live.js').LiveBridgeApi } }
const api = () => { if (!window.muxTrading) throw Error('Trading bridge unavailable'); return window.muxTrading; };
const errorText = (e: unknown) => e instanceof Error ? e.message.replace(/^Error invoking remote method '[^']+': Error: /, '') : 'Trading request failed';

const capabilityLabels: Record<keyof TradingVenueDescriptor['capabilities'], string> = {
  marketData: 'Public market data', spotTrading: 'Spot', paperReferenceData: 'Mux Paper reference data', testnet: 'Testnet',
  privateAccountRead: 'Private account read', marketOrders: 'Market orders', limitOrders: 'Limit orders', orderReconciliation: 'Order reconciliation', websocketStreams: 'WebSocket streams',
};
const executionLabel = (environment: ExecutionEnvironment, venueId?: string) => {
  if (environment === 'PAPER') return 'SIMULATED / PAPER';
  const venue = tradingVenueDescriptor(venueId ?? DEFAULT_TRADING_VENUE_ID);
  return `${(venue?.name ?? 'Selected venue').toUpperCase()}${venue?.capabilities.spotTrading ? ' SPOT' : ''} TESTNET`;
};
export function venueExecutionOptions(venue: TradingVenueDescriptor | undefined): ExecutionEnvironment[] {
  if (venue?.status !== 'qualified' || !venue.capabilities.marketData || !venue.environments.includes('PUBLIC')) return [];
  return [
    ...(venue.capabilities.marketData && venue.capabilities.paperReferenceData && venue.environments.includes('PUBLIC') ? ['PAPER' as const] : []),
    ...(venue.capabilities.testnet && venue.environments.includes('TESTNET') ? ['SPOT_TESTNET' as const] : []),
  ];
}
export const venueCanReconcile = (environment: ExecutionEnvironment, venue: TradingVenueDescriptor | undefined): boolean =>
  environment === 'PAPER' || (venue?.status === 'qualified' && venue.capabilities.orderReconciliation);

export function TradingConnectionsPanel() {
  return <section className="mxw1 trading-connections" aria-label="Trading Connections" tabIndex={0}>
    <header><h2>Trading Connections</h2><p className="muted small">Manage exchanges, brokers and wallets. Paper runs as a simulation inside Mux.</p></header>
    {TRADING_CONNECTION_SECTIONS.map(section => <section key={section.kind} className="trading-connection-section" aria-label={section.label}>
      <h3>{section.label}</h3>
      <div className="trading-venue-grid">{TRADING_CONNECTION_CATALOG.filter(item => item.kind === section.kind).map(item => <TradingConnectionCard key={item.id} item={item} />)}</div>
    </section>)}
  </section>;
}

export function TradingConnectionCard({ item }: { item: TradingConnectionCatalogItem }) {
  const venue = item.kind !== 'wallet' && item.supported && item.adapterId ? tradingVenueDescriptor(item.adapterId) : undefined;
  if (venue?.status === 'qualified') return <TradingVenueCard venue={venue} />;
  if (item.integration === 'integration-ready') return <IntegrationReadyCard item={item} />;
  // Not-integrated card: inspectable detail state, not a dead label. The
  // expansion states what the provider is, that no adapter exists, and what
  // one would require — and exposes zero connection controls.
  const kindLabel = item.kind === 'exchange' ? 'Exchange' : item.kind === 'broker' ? 'Broker' : 'Wallet';
  return <details className="mc-panel trading-venue-card trading-venue-placeholder" data-status="not-integrated" aria-label={`${item.name} ${item.kind}`}>
    <summary>
      <span className="trading-venue-title">{item.name}</span><span className="muted small">{item.assetClasses.join(' / ')}</span>
      <span className="trading-venue-status">Coming Soon · Not Yet Integrated</span>
    </summary>
    <div className="trading-venue-detail">
      <p className="muted small">{item.summary ?? kindLabel} · Category: {kindLabel}</p>
      <p className="muted small">{item.detail}</p>
      {item.ownerAction && <p className="muted small">Required owner action: {item.ownerAction}</p>}
      <p className="muted small">No MuxCode adapter is integrated for {item.name} yet, so there is no connection action on this card. Its capabilities stay unavailable until the adapter lands.</p>
    </div>
  </details>;
}

/** A boundary exists but an owner action stands between this card and any
 * connected/private state. Shows exactly what is implemented and what the
 * owner must still do — never a credential form. */
export function IntegrationReadyCard({ item }: { item: TradingConnectionCatalogItem }) {
  const kindLabel = item.kind === 'exchange' ? 'Exchange' : item.kind === 'broker' ? 'Broker' : 'Wallet';
  const statusLabel = item.kind === 'wallet' ? 'Integration ready · User approval required' : 'Integration ready · Account authorization required';
  return <details className="mc-panel trading-venue-card trading-venue-placeholder" data-status="integration-ready" aria-label={`${item.name} ${item.kind}`}>
    <summary>
      <span className="trading-venue-title">{item.name}</span><span className="muted small">{item.assetClasses.join(' / ')}</span>
      <span className="trading-venue-status">{statusLabel}</span>
    </summary>
    <div className="trading-venue-detail">
      <p className="muted small">{item.summary} · Category: {kindLabel}</p>
      <p className="muted small">{item.detail}</p>
      {item.ownerAction && <p className="muted small"><strong>Required owner action:</strong> {item.ownerAction}</p>}
      {item.kind === 'broker' && (item.id === 'interactive-brokers' || item.id === 'oanda') && <BrokerGatewayCheck venueId={item.id} />}
      <AccountConnectionSection providerId={item.id as AccountProviderId} />
      {item.id === 'oanda' && <LiveTradingSection venue="oanda" />}
      {item.kind === 'wallet' && <p className="muted small">Wallet approval always happens inside the wallet itself — MuxCode never requests wallet credentials, keys or signatures. Injected-provider connects are owner-clicked only.</p>}
      {item.kind === 'wallet' && <WalletDiscoveryCheck />}
    </div>
  </details>;
}

/** Real EIP-6963 injected-provider discovery + well-known injected globals.
 * Runs entirely in the renderer against window — read-only announcement
 * collection. An empty result is honest: stock Electron ships no wallet
 * extensions, so "none found" is the expected truth, not a failure. */
function WalletDiscoveryCheck() {
  const [rows, setRows] = React.useState<readonly { id: string; label: string }[] | null>(null);
  const [busy, setBusy] = React.useState(false);
  const scan = () => {
    if (typeof window === 'undefined') return;
    setBusy(true);
    const discovery = createEip6963Discovery(window, window as unknown as Record<string, unknown>);
    discovery.announce();
    // EIP-6963 wallets answer synchronously to microtask timing; a short
    // settle window captures late announcements without polling forever.
    setTimeout(() => {
      const announced = discovery.providers().map(p => ({ id: p.uuid, label: `${p.name}${p.rdns ? ` (${p.rdns})` : ''}` }));
      const globals = discovery.injectedGlobals();
      discovery.stop();
      setRows([...globals, ...announced]);
      setBusy(false);
    }, 400);
  };
  return <div className="trading-gateway-check">
    <button className="btn" type="button" disabled={busy || typeof window === 'undefined'} onClick={scan}>{busy ? 'Scanning…' : 'Scan for injected wallet providers'}</button>
    {rows && <p className="muted small" role="status">
      {rows.length ? `Detected: ${rows.map(r => r.label).join(', ')} — presence only; connection still requires owner approval inside the wallet.`
        : 'No injected wallet providers found in this environment — expected on desktop; install the wallet and approve any connection inside it.'}
    </p>}
  </div>;
}

/** On-demand, read-only prerequisite check for broker cards. The probe is a
 * bounded local presence/token check — never a login, never an account call. */
function BrokerGatewayCheck({ venueId }: { venueId: 'interactive-brokers' | 'oanda' }) {
  const [status, setStatus] = React.useState<BrokerGatewayStatus | null>(null);
  const [busy, setBusy] = React.useState(false);
  const [error, setError] = React.useState('');
  const check = async () => {
    if (!window.muxConnectors) { setError('Connector bridge unavailable'); return; }
    setBusy(true); setError('');
    try { setStatus(await window.muxConnectors.brokerGateway({ venueId })); }
    catch (e) { setError(errorText(e)); }
    finally { setBusy(false); }
  };
  return <div className="trading-gateway-check">
    <button className="btn" type="button" disabled={busy || typeof window === 'undefined' || !window.muxConnectors} onClick={() => void check()}>
      {busy ? 'Checking…' : status ? 'Re-check connection prerequisites' : 'Check connection prerequisites'}
    </button>
    {status && <p className="muted small" role="status">{status.detected ? 'Local service detected' : 'Prerequisite not detected'} — {status.detail} <span className="muted">Checked {new Date(status.checkedAt).toLocaleString()}</span></p>}
    {error && <p role="alert" className="muted small">{error}</p>}
  </div>;
}

/** On-demand public quote for venues whose integration is market-data-only.
 * One explicit user click = one bounded read; nothing polls in the background. */
function PublicQuoteReadout({ venue }: { venue: TradingVenueDescriptor }) {
  const [symbol, setSymbol] = React.useState(venue.symbols[0] ?? '');
  const [quote, setQuote] = React.useState<PublicVenueQuote | null>(null);
  const [code, setCode] = React.useState('');
  const [busy, setBusy] = React.useState(false);
  React.useEffect(() => { if (!venue.symbols.includes(symbol)) { setSymbol(venue.symbols[0] ?? ''); setQuote(null); setCode(''); } }, [venue.id]);
  const read = async () => {
    if (!window.muxConnectors || !symbol) { setCode('CONNECTOR_BRIDGE_UNAVAILABLE'); return; }
    setBusy(true);
    try {
      const result = await window.muxConnectors.quote({ venueId: venue.id, symbol });
      if (result.ok) { setQuote(result.quote); setCode(''); } else { setQuote(null); setCode(result.code); }
    } catch (e) { setQuote(null); setCode(errorText(e)); }
    finally { setBusy(false); }
  };
  return <div className="trading-public-quote">
    <div className="trading-form" role="group" aria-label={`${venue.name} public quote`}>
      <label>Symbol<select className="mb-select" disabled={busy || !venue.symbols.length} value={symbol} onChange={e => setSymbol(e.target.value)}>{venue.symbols.map(s => <option key={s}>{s}</option>)}</select></label>
      <button className="btn" type="button" disabled={busy || !symbol || typeof window === 'undefined' || !window.muxConnectors} onClick={() => void read()}>{busy ? 'Reading…' : quote ? 'Refresh public quote' : 'Read public quote'}</button>
    </div>
    {quote && <p className="muted small" role="status">
      {quote.symbol}: last {quote.price} · bid {quote.bid} · ask {quote.ask} · source {quote.source} · captured {new Date(quote.capturedAt).toLocaleString()} · {Math.max(0, Math.round((Date.now() - quote.capturedAt) / 1000))}s ago
    </p>}
    {code && <p className="muted small" role="alert">Public quote unavailable: {code}</p>}
  </div>;
}

const sandboxClassLabel: Record<SandboxEnvironmentStatus['classification'], string> = {
  'OFFICIAL_NO_AUTH_VERIFIED': 'Official public data verified',
  'OFFICIAL_SANDBOX_VERIFIED': 'Official sandbox verified (public data)',
  'VENDOR_STATIC_MOCK': 'Vendor static mock — not a test-cycle',
  'DECOMMISSIONED': 'Vendor-decommissioned environment',
  'REQUIRES_OWNER': 'Reachable — owner setup required',
  'UNREACHABLE': 'Not reachable',
};

/** On-demand probe of the official sandbox/demo environment classes for this
 * venue. Bounded read-only checks; every row states exactly what class of
 * endpoint answered — a static mock or redirect is never upgraded. */
function SandboxStatusCheck({ venueId }: { venueId: string }) {
  const [rows, setRows] = React.useState<readonly SandboxEnvironmentStatus[] | null>(null);
  const [busy, setBusy] = React.useState(false);
  const [error, setError] = React.useState('');
  const check = async () => {
    if (!window.muxConnectors) { setError('Connector bridge unavailable'); return; }
    setBusy(true); setError('');
    try { setRows((await window.muxConnectors.sandboxStatus()).filter(r => r.venueId === venueId)); }
    catch (e) { setError(errorText(e)); }
    finally { setBusy(false); }
  };
  return <div className="trading-gateway-check" data-surface="sandbox-status">
    <button className="btn" type="button" disabled={busy || typeof window === 'undefined' || !window.muxConnectors} onClick={() => void check()}>
      {busy ? 'Probing official environments…' : rows ? 'Re-check official environments' : 'Check official environments'}
    </button>
    {rows && <ul className="trading-sandbox-list" aria-label={`${venueId} official environments`}>
      {rows.map(r => <li key={r.surface} data-classification={r.classification}>
        <strong>{r.surface}</strong> · {sandboxClassLabel[r.classification]}
        <br /><span className="muted small">{r.detail}</span>
        {r.prerequisite && <><br /><span className="muted small">Owner action: {r.prerequisite}</span></>}
      </li>)}
    </ul>}
    {error && <p role="alert" className="muted small">{error}</p>}
  </div>;
}

// ── Owner-credential account connection section ─────────────────────────────
// One honest state vocabulary across all eight cards. Credentials are entered
// into password-style fields, submitted once over IPC, cleared from renderer
// state immediately, and verified through a single documented read-only
// endpoint. A card shows VERIFIED_READ_ONLY only after a real vendor reply.
const ACCOUNT_STATE_LABEL: Record<AccountConnectionState, string> = {
  'NOT_CONFIGURED': 'Not configured',
  'SETUP_REQUIRED': 'Setup required — see official links',
  'AUTHORIZATION_REQUIRED': 'Owner authorization required',
  'CONNECTING_OR_AWAITING_USER': 'Awaiting confirmation…',
  'CONFIGURED_BUT_UNVERIFIED': 'Credential stored — not yet verified',
  'VERIFIED_READ_ONLY': 'Connected — verified read-only',
  'SESSION_EXPIRED_OR_REVOKED': 'Session expired or revoked',
  'ERROR': 'Error',
};

interface CredentialFieldDef { key: string; label: string; kind: 'password' | 'textarea' | 'select'; options?: { value: string; label: string }[]; placeholder?: string }
const CREDENTIAL_FORMS: Partial<Record<AccountProviderId, CredentialFieldDef[]>> = {
  'binance': [
    { key: 'apiKey', label: 'Live API key', kind: 'password', placeholder: 'From Binance API Management' },
    { key: 'secret', label: 'Live API secret', kind: 'password', placeholder: 'Never shared or logged' },
  ],
  'kraken': [
    { key: 'apiKey', label: 'API key', kind: 'password', placeholder: 'Kraken Pro → Settings → API' },
    { key: 'secret', label: 'Private key (base64)', kind: 'password' },
  ],
  'coinbase': [
    { key: 'keyName', label: 'CDP API key name', kind: 'password', placeholder: 'organizations/…/apiKeys/…' },
    { key: 'privateKey', label: 'EC private key (PEM)', kind: 'textarea', placeholder: '-----BEGIN EC PRIVATE KEY-----' },
  ],
  'oanda': [
    { key: 'environment', label: 'Environment', kind: 'select', options: [{ value: 'practice', label: 'Practice (fxTrade Practice)' }, { value: 'live', label: 'Live (fxTrade)' }] },
    { key: 'token', label: 'Personal access token', kind: 'password', placeholder: 'OANDA HUB → Manage API Access' },
  ],
};

const SETUP_LINK_LABEL: Record<string, string> = {
  'binance-api-management': 'Open Binance API Management',
  'kraken-api-keys': 'Open Kraken API settings',
  'coinbase-cdp-keys': 'Open Coinbase CDP portal',
  'coinbase-oauth-partner': 'Coinbase OAuth (partner program)',
  'coinbase-exchange-sandbox': 'Open Exchange sandbox',
  'ibkr-gateway-download': 'Download IB Gateway',
  'ibkr-client-portal-gateway': 'Client Portal Gateway docs',
  'oanda-hub': 'Open OANDA HUB',
  'oanda-register': 'OANDA practice registration',
  'metamask-download': 'Get MetaMask',
  'phantom-download': 'Get Phantom',
  'phantom-connect-docs': 'Phantom connect docs',
  'trust-wallet-download': 'Get Trust Wallet',
  'walletconnect-cloud': 'WalletConnect Cloud (project id)',
};

/** EIP-1193-shaped injected provider — used ONLY on explicit owner click and
 * only for account-read methods (eth_requestAccounts / connect). Nothing is
 * signed, and no provider object is retained beyond the call. */
interface InjectedEip1193 { request(args: { method: string; params?: unknown }): Promise<unknown> }

/** Owner-click wallet connect. Runs entirely in the renderer against the
 * genuine injected provider; the wallet itself shows the approval prompt.
 * Returns the approved account address or a rejection reason. */
async function requestWalletAccounts(providerId: AccountProviderId): Promise<{ ok: true; account: string } | { ok: false; code: string }> {
  if (typeof window === 'undefined') return { ok: false, code: 'NO_WINDOW' };
  const scope = window as unknown as Record<string, unknown>;
  try {
    if (providerId === 'metamask') {
      const discovery = createEip6963Discovery(window, scope);
      discovery.announce();
      await new Promise(r => setTimeout(r, 300));
      const rows = discovery.providers();
      discovery.stop();
      // MetaMask announces rdns io.metamask; fall back to window.ethereum only
      // if it self-identifies as MetaMask.
      const meta = rows.find(p => p.rdns === 'io.metamask' || /metamask/i.test(p.name));
      let provider = (meta ? discovery.providerObject(meta.uuid) : undefined) as InjectedEip1193 | undefined;
      if (!provider || typeof provider.request !== 'function') {
        const eth = scope.ethereum as { isMetaMask?: boolean } & InjectedEip1193 | undefined;
        if (eth?.isMetaMask === true && typeof eth.request === 'function') provider = eth;
      }
      if (!provider) return { ok: false, code: 'NO_INJECTED_PROVIDER' };
      const accounts = await provider.request({ method: 'eth_requestAccounts' });
      const account = Array.isArray(accounts) && typeof accounts[0] === 'string' ? accounts[0] : null;
      return account ? { ok: true, account } : { ok: false, code: 'WALLET_NO_ACCOUNT_RETURNED' };
    }
    if (providerId === 'phantom') {
      const solana = (scope.phantom as { solana?: { isPhantom?: boolean; connect(): Promise<{ publicKey: { toString(): string } }> } } | undefined)?.solana;
      if (!solana?.isPhantom || typeof solana.connect !== 'function') return { ok: false, code: 'NO_INJECTED_PROVIDER' };
      const r = await solana.connect(); // owner approves inside Phantom
      const account = r?.publicKey?.toString();
      return account ? { ok: true, account } : { ok: false, code: 'WALLET_NO_ACCOUNT_RETURNED' };
    }
    if (providerId === 'trust-wallet') {
      const tw = (scope.trustwallet ?? scope.trustWallet) as ({ ethereum?: InjectedEip1193 } & InjectedEip1193) | undefined;
      const provider = tw?.ethereum ?? (tw && typeof tw.request === 'function' ? tw : undefined);
      if (!provider) return { ok: false, code: 'NO_INJECTED_PROVIDER' };
      const accounts = await provider.request({ method: 'eth_requestAccounts' });
      const account = Array.isArray(accounts) && typeof accounts[0] === 'string' ? accounts[0] : null;
      return account ? { ok: true, account } : { ok: false, code: 'WALLET_NO_ACCOUNT_RETURNED' };
    }
    return { ok: false, code: 'PROVIDER_UNSUPPORTED' };
  } catch (e) {
    const msg = e instanceof Error ? e.message : '';
    return { ok: false, code: /reject|denied|cancel/i.test(msg) ? 'WALLET_USER_REJECTED' : 'WALLET_CONNECT_FAILED' };
  }
}

const WALLET_IDS: AccountProviderId[] = ['metamask', 'phantom', 'trust-wallet'];

/** The account/wallet connection block inside each card. Provider-appropriate
 * controls only: credential forms where the vendor uses API keys, gateway
 * handoff for IBKR, injected-provider connect for wallets. */
function AccountConnectionSection({ providerId }: { providerId: AccountProviderId }) {
  const [status, setStatus] = React.useState<ProviderAccountStatus | null>(null);
  const [fields, setFields] = React.useState<Record<string, string>>({});
  const [busy, setBusy] = React.useState(false);
  const [error, setError] = React.useState('');
  const bridge = () => window.muxConnectors;
  const refresh = React.useCallback(() => {
    const b = bridge(); if (!b) { setError('Connector bridge unavailable'); return; }
    void b.accountStatus({ providerId }).then(setStatus).catch(e => setError(errorText(e)));
  }, [providerId]);
  React.useEffect(refresh, [refresh]);

  const submit = async () => {
    const b = bridge(); if (!b) { setError('Connector bridge unavailable'); return; }
    setBusy(true); setError('');
    const sent = { ...fields }; setFields({}); // clear secrets from state at once
    try { setStatus(await b.accountConnect({ providerId, fields: sent })); }
    catch (e) { setError(errorText(e)); }
    finally { setBusy(false); }
  };
  const verify = async () => {
    const b = bridge(); if (!b) return;
    setBusy(true); setError('');
    try { setStatus(await b.accountVerify({ providerId })); } catch (e) { setError(errorText(e)); }
    finally { setBusy(false); }
  };
  const disconnect = async () => {
    const b = bridge(); if (!b) return;
    setBusy(true); setError('');
    try { setStatus(await b.accountDisconnect({ providerId })); } catch (e) { setError(errorText(e)); }
    finally { setBusy(false); }
  };
  const connectWallet = async () => {
    const b = bridge(); if (!b) { setError('Connector bridge unavailable'); return; }
    setBusy(true); setError('');
    try {
      const result = await requestWalletAccounts(providerId);
      if (!result.ok) {
        if (result.code === 'NO_INJECTED_PROVIDER') {
          // Record honest setup state; wallet install links render below.
          setStatus(await b.accountConnect({ providerId, fields: {} }));
        } else setError(`Wallet connect failed: ${result.code} — no session was created`);
      } else {
        // Real wallet approval returned an account — persist the verified
        // read-only session marker (masked address only).
        setStatus(await b.accountConnect({ providerId, fields: { approvedAccount: result.account } }));
      }
    } catch (e) { setError(errorText(e)); }
    finally { setBusy(false); }
  };
  const openSetup = (linkId: string) => {
    const b = bridge(); if (!b) { setError('Connector bridge unavailable'); return; }
    void b.openSetup({ linkId }).catch(e => setError(errorText(e)));
  };

  const defs = CREDENTIAL_FORMS[providerId];
  const isWallet = WALLET_IDS.includes(providerId);
  const canSubmit = !!defs && defs.every(d => d.kind === 'select' || (fields[d.key] ?? '').length > 0);
  return <div className="trading-account-connect" data-provider={providerId} data-account-state={status?.state ?? 'LOADING'}>
    <p className="trading-account-state" role="status">
      <strong>Account:</strong> {status ? ACCOUNT_STATE_LABEL[status.state] : 'Checking…'}
      {status?.accountLabel && <> · {status.accountLabel}</>}
      {status?.verifiedAt && <> · verified {new Date(status.verifiedAt).toLocaleString()}</>}
    </p>
    {status && status.permissions.length > 0 && <p className="muted small">Granted permissions: {status.permissions.join(', ')}</p>}
    {status?.lastError && <p className="muted small" role="alert">Last check: {status.lastError}</p>}
    {!status?.vaultPersistent && <p className="muted small">Encrypted vault unavailable — credential entry disabled.</p>}

    {defs && status?.vaultPersistent !== false && <form className="trading-form" onSubmit={e => { e.preventDefault(); void submit(); }}>
      {defs.map(d => d.kind === 'select'
        ? <label key={d.key}>{d.label}<select className="mb-select" disabled={busy} value={fields[d.key] ?? d.options?.[0]?.value ?? ''} onChange={e => setFields(f => ({ ...f, [d.key]: e.target.value }))}>{d.options?.map(o => <option key={o.value} value={o.value}>{o.label}</option>)}</select></label>
        : d.kind === 'textarea'
          ? <label key={d.key}>{d.label}<textarea className="mb-input" rows={3} autoComplete="off" spellCheck={false} disabled={busy} placeholder={d.placeholder} value={fields[d.key] ?? ''} onChange={e => setFields(f => ({ ...f, [d.key]: e.target.value }))} /></label>
          : <label key={d.key}>{d.label}<input className="mb-input" type="password" autoComplete="off" disabled={busy} placeholder={d.placeholder} value={fields[d.key] ?? ''} onChange={e => setFields(f => ({ ...f, [d.key]: e.target.value }))} /></label>)}
      <button className="btn" disabled={busy || !canSubmit}>Save &amp; verify (read-only)</button>
    </form>}

    {isWallet && providerId === 'trust-wallet' && <form className="trading-form" onSubmit={e => { e.preventDefault(); void submit(); }}>
      <label>WalletConnect project id<input className="mb-input" type="text" autoComplete="off" disabled={busy} placeholder="32-char id from cloud.reown.com" value={fields.projectId ?? ''} onChange={e => setFields(f => ({ ...f, projectId: e.target.value.trim() }))} /></label>
      <button className="btn" disabled={busy || !/^[a-f0-9]{32}$/i.test(fields.projectId ?? '')}>Save project id</button>
    </form>}

    <div className="trading-account-actions">
      {isWallet && <button className="btn" type="button" disabled={busy} onClick={() => void connectWallet()}>{busy ? 'Waiting for wallet…' : 'Connect wallet'}</button>}
      {status && ['CONFIGURED_BUT_UNVERIFIED', 'VERIFIED_READ_ONLY', 'SESSION_EXPIRED_OR_REVOKED'].includes(status.state) && !isWallet &&
        <button className="btn" type="button" disabled={busy} onClick={() => void verify()}>Re-verify</button>}
      {status && status.state !== 'NOT_CONFIGURED' && providerId !== 'interactive-brokers' && <button className="btn" type="button" disabled={busy} onClick={() => void disconnect()}>Disconnect</button>}
      {status?.setupLinks.map(id => <button key={id} className="btn" type="button" disabled={busy} onClick={() => openSetup(id)}>{SETUP_LINK_LABEL[id] ?? 'Open official page'}</button>)}
    </div>
    {status?.revokeHint && <p className="muted small">{status.revokeHint}</p>}
    {providerId === 'binance' && <p className="muted small">Live mode verifies the key via Binance's read-only apiRestrictions endpoint. Live orders (below) additionally require “Enable Spot Trading” on the key — withdrawals must stay disabled; a withdrawal-capable key is refused. Never enable margin, futures or withdrawals for MuxCode.</p>}
    {providerId === 'coinbase' && <p className="muted small">OAuth sign-in requires an approved Coinbase partner client — MuxCode has none registered, so the CDP API key path is the available genuine flow.</p>}
    {providerId === 'interactive-brokers' && <p className="muted small">IBKR has no token/API-key surface: sign in through the official Gateway/TWS or Client Portal — presence below is detected, never an authenticated session.</p>}
    {providerId === 'trust-wallet' && <p className="muted small">Injected Trust Wallet providers can connect directly. The QR/deep-link WalletConnect session needs a WalletConnect client (project id above); approval always happens inside Trust Wallet.</p>}
    {error && <p role="alert" className="muted small">{error}</p>}
  </div>;
}

/** Catalog status is separate from account connection status. Only an
 * implemented capability may expose controls or read the connection bridge. */
export function TradingVenueCard({ venue, initialConnection = null, initialExpanded = false }: { venue: TradingVenueDescriptor; initialConnection?: TradingConnection | null; initialExpanded?: boolean }) {
  const [state, setState] = React.useState<TradingConnection | null>(initialConnection);
  const [expanded, setExpanded] = React.useState(initialExpanded);
  const [key, setKey] = React.useState(''), [secret, setSecret] = React.useState(''), [error, setError] = React.useState(''), [busy, setBusy] = React.useState(false);
  const supported = venue.status === 'qualified';
  const testnetAuth = supported && venue.auth === 'hmac-key-secret' && venue.capabilities.testnet && venue.capabilities.privateAccountRead && venue.environments.includes('TESTNET');
  React.useEffect(() => {
    let live = true;
    if (testnetAuth && window.muxTrading) void api().connection({ venueId: venue.id }).then(s => { if (live) setState(s); }).catch(e => { if (live) setError(errorText(e)); });
    return () => { live = false; };
  }, [venue.id, testnetAuth]);
  const connect = async () => {
    if (!testnetAuth) return;
    setBusy(true); setError(''); const input = { apiKey: key, secret, venueId: venue.id }; setKey(''); setSecret('');
    try { setState(await api().connect(input)); } catch (e) { setError(errorText(e)); } finally { setBusy(false); }
  };
  if (!supported) {
    const item = TRADING_CONNECTION_CATALOG.find(i => i.id === venue.id);
    if (item?.integration === 'integration-ready') return <IntegrationReadyCard item={item} />;
    const notes = tradingConnectionNotes(venue.id);
    return <details className="mc-panel trading-venue-card trading-venue-placeholder" data-status="not-integrated" aria-label={`${venue.name} venue`}>
      <summary><span className="trading-venue-title">{venue.name}</span><span className="muted small">{venue.markets.join(' / ')}</span>
        <span className="trading-venue-status">Coming Soon · Not Yet Integrated</span>
      </summary>
      <div className="trading-venue-detail">
        <p className="muted small">{notes?.summary ?? 'Venue'} · Adapter status: not integrated</p>
        {notes?.detail && <p className="muted small">{notes.detail}</p>}
        {notes?.ownerAction && <p className="muted small">Required owner action: {notes.ownerAction}</p>}
        <p className="muted small">No MuxCode adapter is integrated for {venue.name} yet, so no credential or connection action is available on this card.</p>
        <p><button className="btn" type="button" disabled>Not integrated</button></p>
      </div>
    </details>;
  }
  return <details className="mc-panel trading-venue-card" data-status="qualified" open={expanded} onToggle={e => setExpanded(e.currentTarget.open)} aria-label={`${venue.name} venue`}>
    <summary><span className="trading-venue-title">{venue.name}</span><span className="muted small">{venue.markets.join(' / ')}</span>
      <span className="trading-venue-status">Supported adapter · {testnetAuth ? state?.status ?? 'Checking connection…' : 'Public data'}</span>
    </summary>
    <div className="trading-venue-detail">
      <ul className="trading-venue-capabilities" aria-label="Integrated capabilities">{Object.entries(venue.capabilities).filter(([, enabled]) => enabled).map(([name]) => <li key={name}>{capabilityLabels[name as keyof typeof capabilityLabels]}</li>)}</ul>
      {venue.capabilities.paperReferenceData && venue.environments.includes('PUBLIC') && <p className="muted small">Public reference data is available without credentials. Paper execution is simulated inside Mux.</p>}
      {venue.auth === 'none' && venue.capabilities.marketData && <PublicQuoteReadout venue={venue} />}
      {(venue.id === 'kraken' || venue.id === 'coinbase') && <SandboxStatusCheck venueId={venue.id} />}
      {venue.auth === 'none' && <p className="muted small">{venue.name} public market data needs no account. Private account access below is a separate owner-authorized, read-only step.</p>}
      <AccountConnectionSection providerId={venue.id as AccountProviderId} />
      {venue.id === 'binance' && <LiveTradingSection venue="binance" />}
      {testnetAuth && <><p><strong>Testnet</strong> · {state?.status ?? 'Checking connection…'} · Fake funds only</p>
        <p className="muted small">{venue.capabilities.marketData && 'Market data: public · '}Account read: {state?.permissions.accountRead ? 'verified' : 'unverified'} · Trade Testnet: {state?.permissions.tradeTestnet === true ? 'enabled by account' : state?.permissions.tradeTestnet === false ? 'disabled' : 'unverified'}</p>
        <p className="muted small">Credentials stay in the encrypted Connections vault. HMAC Testnet keys only.</p>
        <form className="trading-form" onSubmit={e => { e.preventDefault(); void connect(); }}>
          <label>Testnet API key<input className="mb-input" type="password" autoComplete="off" disabled={busy || !state?.persistent} value={key} onChange={e => setKey(e.target.value)} /></label>
          <label>Testnet API secret<input className="mb-input" type="password" autoComplete="new-password" disabled={busy || !state?.persistent} value={secret} onChange={e => setSecret(e.target.value)} /></label>
          <button className="btn" disabled={busy || !state?.persistent || !key || !secret}>Connect Testnet</button>
          <button className="btn" type="button" disabled={busy || !state} onClick={() => { setBusy(true); void api().disconnect({ venueId: venue.id }).then(setState).catch(e => setError(errorText(e))).finally(() => setBusy(false)); }}>Disconnect</button>
        </form>
        {state && !state.persistent && <p role="status">Encrypted vault unavailable. Credential entry is disabled.</p>}
      </>}
      {error && <p role="alert">{error}</p>}
    </div>
  </details>;
}

/** Compatibility export for existing embeddings. */
export function BinanceConnectionPanel() { return <TradingVenueCard venue={tradingVenueDescriptor('binance')!} />; }

const activeJobStates = new Set(['queued', 'running', 'waiting-approval', 'waiting-user', 'paused', 'pause-requested', 'cancelling']);
const unresolvedOrder = (attempt: TradingAttempt) => ['AWAITING_APPROVAL', 'APPROVED', 'SUBMITTING', 'UNKNOWN'].includes(attempt.state) || ['NEW', 'PARTIALLY_FILLED', 'UNKNOWN'].includes(attempt.result?.status ?? '');

/** Display consumes the host proof; a legacy business verdict is not proof of
 * a completed journal. Keep this defensive check at the rendering boundary. */
export function verifiedTradingJournal(session: TradingSession) {
  const final = session.finalization, journal = final?.journal;
  return final?.status === 'completed' && journal?.version === 1 && final.journalRef === journal.invocationId
    && !!final.decisionRef && final.decisionRef === journal.decisionRef && !!final.reviewRef && final.reviewRef === journal.reviewRef
    && !!journal.evidenceHash && !!journal.outcomeHash && typeof journal.report === 'string' && !!journal.report.trim() && Number.isFinite(journal.committedAt) ? journal : null;
}
/** Retained Manager prose is immutable author-time evidence, never current
 * status. It renders verbatim beside a host note; current facts stay in the
 * verified structured fields around it. */
export const AUTHORED_REPORT_LABEL = 'Manager report — as authored';
function AuthoredManagerReport({ report, authority, children }: { report: string; authority: string; children?: React.ReactNode }) {
  return <details className="trading-report" aria-label="Manager report"><summary>{AUTHORED_REPORT_LABEL}</summary>
    <p className="trading-report-context" role="note">Retained verbatim from the Manager’s author-time view, written before Mux finalized the run. Statements about progress or status describe that moment. {authority}</p>
    <blockquote className="trading-report-text" dir="auto">{report}</blockquote>{children}
  </details>;
}
export function tradingFailureExplanation(stage?: string): string {
  const subject = ({ quant: 'Quant analysis', research: 'Research evidence', challenge: 'The challenge result', risk: 'The independent review', decision: 'The Manager decision', journal: 'The Manager report' } as Record<string, string>)[stage ?? ''] ?? 'The completed analysis';
  return `${subject} could not be validated. No new order is authorized by this result.`;
}
export function tradingOperation(session: TradingSession, attempts: readonly TradingAttempt[], job?: MuxBotJob) {
  if (attempts.some(a => a.state === 'AWAITING_APPROVAL' && Date.now() < a.preview.expiresAt)) return { label: 'Awaiting your approval', description: 'Review the exact order below. Only your choice can authorize it.' };
  if (attempts.some(a => a.state === 'AWAITING_APPROVAL' && Date.now() >= a.preview.expiresAt)) return { label: 'Approval expired', description: 'This preview has expired and cannot authorize an order. Its recorded facts remain below.' };
  if (attempts.some(a => a.state === 'UNKNOWN' || a.result?.status === 'UNKNOWN')) return { label: 'Order status unknown', description: 'Execution is unresolved. Check the recorded order status before any further action.' };
  if (attempts.some(a => a.result?.status === 'PARTIALLY_FILLED')) return { label: 'Order partially filled', description: 'Part of the order filled. The remaining order is still unresolved.' };
  if (attempts.some(a => a.state === 'SUBMITTING' || a.state === 'APPROVED')) return { label: 'Execution in progress', description: 'The approved order is being processed. Its outcome is not confirmed yet.' };
  if (attempts.some(a => a.result?.status === 'NEW')) return { label: 'Order open', description: 'The order is open. A completed report does not mean the order has filled.' };
  if (job?.state === 'failed') return { label: 'Analysis failed', description: 'The analysis stopped because a required step failed. Open technical details for the recorded cause.' };
  if (job?.state === 'interrupted') return { label: 'Analysis interrupted', description: 'The analysis was interrupted before normal completion. Review the recorded state before starting again.' };
  if (job?.state === 'cancelled') return { label: 'Analysis cancelled', description: 'The analysis was cancelled. Any recorded decisions and order outcomes remain listed below.' };
  if (job?.state === 'outcome-unknown') return { label: 'Analysis outcome unknown', description: 'The provider outcome is unresolved. This run cannot be treated as completed.' };
  if (session.finalization?.status === 'validation_failed') return { label: 'Validation failed', description: tradingFailureExplanation(session.finalization.error?.stage) };
  if (session.finalization?.status === 'journal_failed') return { label: 'Report unavailable', description: 'The decision is recorded, but its Manager report could not be validated. See Details for the recorded failure.' };
  if (session.finalization?.status === 'journal_pending' || session.finalization?.status === 'decision_recorded') return { label: 'Preparing the report', description: 'The decision is recorded. Mux is verifying the Manager report against the final facts.' };
  if (verifiedTradingJournal(session)) return { label: 'Report ready', description: session.verdict === 'WAIT' || session.verdict === 'NO_TRADE' ? 'Analysis and independent review are complete. No order was requested.' : 'The Manager report is ready. Approval and order outcomes remain separate facts below.' };
  if (job && activeJobStates.has(job.state)) return { label: ['paused', 'waiting-user', 'waiting-approval', 'pause-requested'].includes(job.state) ? 'Analysis needs attention' : 'Analysis in progress', description: ['paused', 'waiting-user', 'waiting-approval', 'pause-requested'].includes(job.state) ? 'Open Live or Office in Details to inspect the current request.' : 'The team is gathering evidence and reviewing it. Validation and reporting follow automatically.' };
  if (session.finalization?.status === 'analysis_running' && job?.state === 'completed') return { label: 'Validating the analysis', description: 'The team has finished. Mux is checking the decision and linking the Manager report.' };
  return { label: 'Report not verified', description: 'This recorded run has no verified linked Manager report. Its stored verdict does not establish successful completion.' };
}
export function tradingProgress(session: TradingSession, job?: MuxBotJob) {
  const packageState = (task: string) => {
    const state = job?.workGraph?.packages[task]?.state;
    if (state === 'completed') return 'Complete';
    if (state === 'running' || state === 'waiting-review') return 'In progress';
    if (state === 'failed' || state === 'cancelled' || state === 'waiting-user') return 'Needs attention';
    if (state === 'skipped') return 'Not required';
    return state ? 'Queued' : 'Not recorded';
  };
  const final = session.finalization;
  return [
    { label: 'Research', status: packageState('research') },
    { label: 'Analysis', status: packageState('quant') },
    { label: 'Independent review', status: session.review !== 'PENDING' ? 'Complete' : packageState('risk') },
    { label: 'Decision', status: final?.decisionRef ? 'Recorded' : final?.status === 'validation_failed' ? 'Needs attention' : job?.route.some(step => step.stage === 'decide' && step.status === 'running') ? 'In progress' : 'Not recorded' },
    { label: 'Report', status: verifiedTradingJournal(session) ? 'Ready' : final?.status === 'journal_failed' || final?.status === 'validation_failed' ? 'Unavailable' : final?.status === 'journal_pending' ? 'In progress' : 'Not recorded' },
  ];
}

export function TradingSessionPanel({ session: s, job, attempts, busy = false, automationBlock = false, onApprove, onReconcile, onCancel, onReplay }: {
  session: TradingSession; job?: MuxBotJob; attempts: readonly TradingAttempt[]; busy?: boolean; automationBlock?: boolean;
  onApprove?: (attempt: TradingAttempt, choice: 'approve' | 'reject') => void;
  onReconcile?: (attempt: TradingAttempt) => void; onCancel?: (attempt: TradingAttempt) => void; onReplay?: (jobId: string) => void;
}) {
  const final = s.finalization, journal = verifiedTradingJournal(s), operation = tradingOperation(s, attempts, job);
  const decision = final?.decisionRef && s.verdict !== 'RESEARCHING' ? s.verdict : null;
  const failed = final?.status === 'validation_failed' || final?.status === 'journal_failed';
  const coreStopped = !!job && ['failed', 'interrupted', 'cancelled', 'outcome-unknown'].includes(job.state);
  return <article className="trading-session" aria-label={`${s.snapshot.symbol} decision and report`}>
    <div className="trading-section-heading"><h3>Decision and report</h3><span className="trading-status">{operation.label}</span></div>
    <p className="trading-decision">{decision ?? (failed ? 'Validation incomplete' : 'Not verified')}</p>
    <p>{coreStopped ? operation.description : failed ? final?.status === 'validation_failed' ? tradingFailureExplanation(final.error?.stage) : 'The decision is recorded, but its Manager report could not be validated.' : decision ? s.reason ?? 'The Manager decision is recorded.' : operation.description}</p>
    <p>Independent review: <strong>{s.review === 'PENDING' ? 'Not yet validated' : s.review}</strong> · Report: <strong>{journal ? 'Verified Manager report' : final?.status === 'journal_pending' ? 'In progress' : 'Unavailable'}</strong></p>
    <p className="muted small">{executionLabel(s.environment, s.venueId)} · {tradingVenueDescriptor(s.venueId ?? DEFAULT_TRADING_VENUE_ID)?.name ?? s.venueId} · {s.snapshot.symbol}</p>
    <p className="muted small">Observed sources: {(s.observedSources ?? s.sources ?? []).length} · Cited sources: {(s.citedSources ?? s.evidence?.sources ?? []).length} · Market snapshot acquired {new Date(s.snapshot.capturedAt).toLocaleString()}</p>
    {journal && <AuthoredManagerReport report={journal.report} authority="The current verified Trading status shown by Mux is authoritative."><p className="muted small">Report committed {new Date(journal.committedAt).toLocaleString()}</p></AuthoredManagerReport>}
    {attempts.map(a => <section className="trading-order" key={a.preview.proposalId} aria-label="Order and approval">
      <h3>{a.state === 'AWAITING_APPROVAL' && Date.now() < a.preview.expiresAt ? 'Your approval is required' : 'Recorded order request'}</h3>
      <PreviewFacts preview={a.preview} />
      <p>Approval: <strong>{a.state === 'AWAITING_APPROVAL' && Date.now() >= a.preview.expiresAt ? 'EXPIRED — approval unavailable' : a.state}</strong>{a.reason ? ` · ${a.reason}` : ''}</p>
      {a.state === 'AWAITING_APPROVAL' && onApprove && <div className="trading-actions"><button className="btn btn-primary" disabled={busy || automationBlock || Date.now() >= a.preview.expiresAt} onClick={() => onApprove(a, 'approve')}>Approve once</button><button className="btn" disabled={busy} onClick={() => onApprove(a, 'reject')}>Reject</button></div>}
      {a.result && <p>Order: <strong>{a.result.status}</strong> · Filled quantity: {a.result.executedQty} · Average price: {a.result.averageFillPrice ?? 'unavailable'} · Fee: {a.result.fee ?? 'unavailable'}</p>}
      {a.approvalId && ['UNKNOWN', 'SUBMITTING', 'SETTLED'].includes(a.state) && venueCanReconcile(s.environment, tradingVenueDescriptor(s.venueId ?? DEFAULT_TRADING_VENUE_ID)) && <div className="trading-actions">{onReconcile && <button className="btn" disabled={busy} onClick={() => onReconcile(a)}>Reconcile status</button>}{onCancel && unresolvedOrder(a) && <button className="btn" disabled={busy} onClick={() => onCancel(a)}>Cancel open order</button>}</div>}
    </section>)}
    <details className="trading-provenance"><summary>Evidence and technical details</summary>
      <dl className="mc-usage"><div><dt>Run</dt><dd>{s.jobId}</dd></div><div><dt>Stored verdict</dt><dd>{s.verdict}</dd></div><div><dt>Decision reference</dt><dd>{final?.decisionRef ?? 'Not verified'}</dd></div><div><dt>Review reference</dt><dd>{final?.reviewRef ?? 'Not recorded'}</dd></div><div><dt>Journal reference</dt><dd>{journal?.invocationId ?? 'Not verified'}</dd></div></dl>
      {(final?.error || (!decision && s.reason)) && <p className="trading-error-detail">{final?.error ? `${final.error.stage}: ${final.error.code}${final.error.invocationId ? ` · Invocation ${final.error.invocationId}` : ''}${final.error.contractId ? ` · Contract ${final.error.contractId}` : ''}` : s.reason}</p>}
      {job && ['failed', 'interrupted', 'cancelled', 'outcome-unknown'].includes(job.state) && <p className="trading-error-detail">Analysis status: {job.state}{job.error ? ` · ${job.error.code.slice(0, 96)} · ${job.error.message.slice(0, 600)}` : ''}{job.interruptionReason ? ` · ${job.interruptionReason.slice(0, 160)}` : ''}</p>}
      {!!s.evidence?.sources.length && <ul>{s.evidence.sources.map(source => <li key={source.url}>{source.title} — {source.url}</li>)}</ul>}
      {onReplay && <button className="btn" onClick={() => onReplay(s.jobId)}>Open Replay</button>}
    </details>
  </article>;
}

export function TradingWorkspace({ projectId, jobs = [], onNavigate, onReplay, onStopAnalysis, active = true }: { active?: boolean; onStopAnalysis?: (jobId: string) => Promise<void>; projectId: string; jobs?: readonly MuxBotJob[]; onNavigate?: (view: 'office' | 'live' | 'tasks' | 'trading-connections') => void; onReplay?: (jobId: string) => void }) {
  const [state, setState] = React.useState<TradingState | null>(null), [busy, setBusy] = React.useState(false), [error, setError] = React.useState('');
  const [preparedProjectId, setPreparedProjectId] = React.useState<string | null>(null);
  const [symbol, setSymbol] = React.useState('BTCUSDT'), [environment, setEnvironment] = React.useState<ExecutionEnvironment>('PAPER');
  const [venueId, setVenueId] = React.useState(DEFAULT_TRADING_VENUE_ID);
  const venue = tradingVenueDescriptor(venueId), executionOptions = venueExecutionOptions(venue);
  const quoteLabel = state?.policy.allowedQuoteAssets.join(' / ') || 'quote asset';
  const [objective, setObjective] = React.useState('Analyze the selected instrument using current public market data and relevant public sources, within the selected execution mode and configured risk policy. WAIT or NO_TRADE is acceptable. Do not force a trade.');
  const busyRef = React.useRef(false);
  const [refreshError, setRefreshError] = React.useState('');
  const [stopping, setStopping] = React.useState(false);
  const conflicts = tradingBriefConflicts(objective, symbol, environment);
  const detailsRef = React.useRef<HTMLDetailsElement>(null), historyRef = React.useRef<HTMLDetailsElement>(null);
  const [cap, setCap] = React.useState('10'), [daily, setDaily] = React.useState('20');
  const [fee, setFee] = React.useState('10');
  React.useEffect(() => {
    // This is a display snapshot, not a scheduler or reconciliation loop.
    // Hidden Studio remains mounted to retain drafts, but must not poll the
    // large project ledger. Resume with a fresh read before enabling actions.
    if (!active) return;
    let live = true, inFlight = false;
    setState(null); setPreparedProjectId(null); setRefreshError('');
    const refresh = async () => {
      if (inFlight) return;
      inFlight = true;
      try {
        const s = await api().state(projectId);
        if (live) { setState(s); setPreparedProjectId(projectId); setRefreshError(''); }
      } catch (e) {
        if (live) { setState(null); setPreparedProjectId(null); setRefreshError(errorText(e)); }
      } finally { inFlight = false; }
    };
    void refresh(); const interval = setInterval(() => void refresh(), 3000);
    return () => { live = false; clearInterval(interval); };
  }, [projectId, active]);
  React.useEffect(() => { if (state) { setCap(state.policy.maxOrderNotional); setDaily(state.policy.maxDailyExecutedNotional); } }, [state?.policy.maxOrderNotional, state?.policy.maxDailyExecutedNotional]);
  React.useEffect(() => { if (state) setFee(String(state.paperFeeBps)); }, [state?.paperFeeBps]);
  React.useEffect(() => { if (state) setVenueId(state.venueId ?? DEFAULT_TRADING_VENUE_ID); }, [state?.venueId]);
  React.useEffect(() => {
    if (venue && !venue.symbols.includes(symbol)) setSymbol(venue.symbols[0] ?? '');
    if (!executionOptions.includes(environment) && executionOptions[0]) setEnvironment(executionOptions[0]);
  }, [venueId]);
  const act = async (action: () => Promise<unknown>) => { if (busyRef.current) return; busyRef.current=true; setBusy(true); try { await action(); setError(''); setState(await api().state(projectId)); } catch (e) { setError(errorText(e)); } finally { busyRef.current=false; setBusy(false); } };
  const sessions = state?.sessions.slice().reverse() ?? [];
  const activeJob = jobs.find(job => activeJobStates.has(job.state));
  const analysisJob = jobs.find(job => activeJobStates.has(job.state) && sessions.some(s => s.jobId === job.id));
  const stopAnalysis = async () => { if (!analysisJob || !onStopAnalysis || stopping) return; setStopping(true); try { await onStopAnalysis(analysisJob.id); setError(''); } catch(e) { setError(errorText(e)); } finally { setStopping(false); } };
  const attention = state?.attempts.find(unresolvedOrder);
  const current = sessions.find(s => s.jobId === attention?.preview.jobId) ?? sessions.find(s => s.jobId === activeJob?.id) ?? sessions[0];
  const currentJob = jobs.find(job => job.id === current?.jobId);
  const currentAttempts = state?.attempts.filter(attempt => attempt.preview.jobId === current?.jobId) ?? [];
  const otherAttention = sessions.filter(s => s.jobId !== current?.jobId && state?.attempts.some(a => a.preview.jobId === s.jobId && unresolvedOrder(a)));
  const history = sessions.filter(s => s.jobId !== current?.jobId && !otherAttention.includes(s));
  const operation = current ? tradingOperation(current, currentAttempts, currentJob) : null;
  const inFlight = !!activeJob || !!attention || sessions.some(s => s.finalization?.status === 'journal_pending' || s.finalization?.status === 'decision_recorded');
  const unavailable = busy || !state || preparedProjectId !== projectId;
  const reveal = (ref: React.RefObject<HTMLDetailsElement>) => { if (ref.current) { ref.current.open = true; ref.current.querySelector('summary')?.focus(); ref.current.scrollIntoView({ block: 'nearest' }); } };
  const sessionPanel = (s: TradingSession) => <TradingSessionPanel session={s} job={jobs.find(job => job.id === s.jobId)} attempts={state?.attempts.filter(a => a.preview.jobId === s.jobId) ?? []} busy={unavailable} automationBlock={!!state?.automationBlock} onReplay={onReplay}
    onApprove={(attempt, choice) => void act(() => api().approve({ projectId, proposalId: attempt.preview.proposalId, hash: attempt.preview.hash, choice }))}
    onReconcile={attempt => void act(() => api().reconcile({ projectId, proposalId: attempt.preview.proposalId }))}
    onCancel={attempt => void act(() => api().cancel({ projectId, proposalId: attempt.preview.proposalId }))} />;
  return <section className="mc-root mxw1 trading-root" aria-label="Trading Studio controls" tabIndex={0}>
    <header className="trading-heading"><h2>Trading</h2><p className="muted">Public market research, independent review and a decision you can inspect.</p>
      <div className="trading-badges"><span>{executionLabel(current?.environment ?? environment, current?.venueId ?? venueId)}</span><span>{tradingVenueDescriptor(current?.venueId ?? venueId)?.name ?? venueId}</span><span>{current?.snapshot.symbol ?? symbol}</span><span>Public market data · no account required</span></div>
    </header>
    {state?.automationBlock && <aside className="mc-panel trading-block" role="status"><strong>Analysis unavailable</strong><p>The provider runtimes have not verified the required trading tool restrictions. Analysis and order approval are disabled.</p></aside>}
    {refreshError && <p role="status">Trading refresh unavailable: {refreshError}</p>}
    {error && <aside className="mc-panel trading-block" role="alert"><strong>Trading request needs attention</strong><button type="button" className="btn" onClick={() => setError('')}>Dismiss</button><p>The request could not be completed. Review the technical detail before retrying.</p><details><summary>Error details</summary><p className="trading-error-detail">{error}</p></details></aside>}
    <div className="mxw1-trading-grid">
    <React.Suspense fallback={<p>Loading market chart...</p>}><MarketChart projectId={projectId} active={active} read={readMarket} onUseSymbol={busy || inFlight ? undefined : next => setSymbol(next)}/></React.Suspense>
    <section className="mc-panel trading-mission" aria-label="Analysis mission"><h3>Next analysis</h3>
      <div className="trading-form"><label>Venue for next analysis<select className="mb-select" disabled={busy || inFlight} value={venueId} onChange={e => setVenueId(e.target.value)}>{!venue && <option value={venueId} disabled>{venueId} · Not integrated</option>}{TRADING_VENUES.map(v => <option key={v.id} value={v.id} disabled={v.status !== 'qualified'}>{v.name}{v.status !== 'qualified' ? ' · Not integrated' : ''}</option>)}</select></label>
        <label>Symbol<select className="mb-select" value={symbol} disabled={busy || inFlight || !venue?.symbols.length} onChange={e => setSymbol(e.target.value)}>{venue?.symbols.map(s => <option key={s}>{s}</option>)}</select></label>
        <label>Execution<select className="mb-select" value={environment} disabled={busy || inFlight || !executionOptions.length} onChange={e => setEnvironment(e.target.value as ExecutionEnvironment)}>{executionOptions.map(mode => <option key={mode} value={mode}>{executionLabel(mode, venueId)}</option>)}</select></label>
        <label className="trading-wide">Research objective<textarea dir="auto" className="mb-input" rows={4} disabled={busy || inFlight} value={objective} onChange={e => setObjective(e.target.value)} maxLength={2000} /></label>
        <p className="muted small">Next analysis: {executionLabel(environment, venueId)} · {venue?.name ?? venueId} · {symbol}. Testnet account connection does not affect public data or Paper simulation.</p>
      </div>
      {conflicts.map(conflict => <p role="alert" key={conflict}>{conflict}</p>)}
      <p className="muted small" role="status">Readiness: {refreshError ? 'setup status unavailable' : !state || preparedProjectId !== projectId ? 'checking Studio setup' : state.automationBlock ? 'required provider restrictions unavailable' : inFlight ? 'an existing operation requires completion or attention' : 'setup loaded; Start verifies the workspace, assigned providers and market inputs'}</p>
    <div className="trading-actions" aria-label="Trading actions">
      {!inFlight && <><button className="btn btn-primary" disabled={conflicts.length > 0 || unavailable || !!state?.automationBlock || !venue?.symbols.includes(symbol) || !executionOptions.includes(environment) || !objective.trim()} onClick={() => void act(() => api().start({ projectId, symbol, environment, objective, venueId, venueConnectionId: state?.venueId === venueId ? state.venueConnectionId : undefined }))}>Start analysis</button><span className="muted small">{executionLabel(environment, venueId)} · {venue?.name ?? venueId} · {symbol}</span></>}
      {analysisJob && <button type="button" className="btn" disabled={stopping || !onStopAnalysis} onClick={() => void stopAnalysis()}>{stopping ? 'Stopping analysis...' : 'Stop analysis'}</button>}
      <button className="btn" onClick={() => reveal(detailsRef)}>View details</button><button className="btn" onClick={() => reveal(historyRef)}>History</button>
      {onNavigate && <button className="btn" onClick={() => onNavigate('trading-connections')}>Connections</button>}
    </div>
      <details><summary>Analysis boundaries</summary><p className="muted small">Stop analysis cancels only this Studio analysis job. Order reconciliation and order cancellation remain separate. Paper balances are shared across Trading projects.</p></details>
    </section>
    </div>
    <section className="mc-panel trading-current" aria-label="Current operation">
      <div className="trading-section-heading"><h3>Current operation</h3><strong>{operation?.label ?? (state ? 'Ready to begin' : 'Loading trading state')}</strong></div>
      <p>{operation?.description ?? 'Start an analysis to gather evidence and receive a reviewed decision. WAIT and NO_TRADE are valid results.'}</p>
      {current && <><ol className="trading-progress" aria-label="Analysis stages">{tradingProgress(current, currentJob).map(stage => <li key={stage.label}><span>{stage.label}</span><small>{stage.status}</small></li>)}</ol>{sessionPanel(current)}</>}
      {!current && <p className="muted small">Research → Analysis → Independent review → Decision → Report</p>}
    </section>

    {otherAttention.map(s => <section className="mc-panel trading-current" key={s.jobId} aria-label="Additional operation requiring attention">{sessionPanel(s)}</section>)}
    <details className="mc-panel trading-details" ref={detailsRef} aria-label="Trading details"><summary>Analysis setup and details</summary>

      <details><summary>Risk policy and simulated balances</summary><div className="trading-form">
        <label>Max order notional ({quoteLabel})<input className="mb-input" value={cap} onChange={e => setCap(e.target.value)} /></label><label>Max daily notional ({quoteLabel})<input className="mb-input" value={daily} onChange={e => setDaily(e.target.value)} /></label>
        <p className="muted small">Human approval is always required · {(state?.policy.orderTypes ?? []).join(' / ')} orders · {(state?.policy.allowedSymbols ?? venue?.symbols ?? []).join(', ')} · Maximum open orders: {state?.policy.maxOpenOrders ?? '—'}. Caps are never raised to satisfy venue minimums.</p>
        <button className="btn" disabled={unavailable} onClick={() => void act(() => api().setPolicy({ projectId, policy: { ...state!.policy, maxOrderNotional: cap, maxDailyExecutedNotional: daily } }))}>Save caps</button>
        <label>Simulated fee (basis points)<input type="number" min={0} max={100} step={1} className="mb-input" value={fee} onChange={e => setFee(e.target.value)} /></label><button className="btn" disabled={unavailable || fee.trim() === ''} onClick={() => void act(() => api().setPaperFee({ projectId, feeBps: Number(fee) }))}>Save Paper fee</button>
        <p className="muted small">Simulated available balances: {state ? Object.entries(state.paperBalances).map(([asset, balance]) => `${balance} ${asset}`).join(' · ') : 'Loading'} · Paper fee: {state?.paperFeeBps ?? '—'} bps</p>
      </div></details>
      <div className="trading-actions trading-secondary">{onNavigate && <><button className="btn" onClick={() => onNavigate('office')}>Office</button><button className="btn" onClick={() => onNavigate('live')}>Live progress</button><button className="btn" onClick={() => onNavigate('tasks')}>Work packets</button></>}
        {current?.finalization && !verifiedTradingJournal(current) && !activeJob && <button className="btn" disabled={unavailable} onClick={() => void act(() => api().prepare({ projectId, jobId: current.jobId }))}>Retry validation</button>}
      </div>
      {state?.automationBlock && <p className="trading-error-detail">{state.automationBlock}</p>}
    </details>
    <details className="mc-panel trading-history" ref={historyRef} aria-label="Trading history"><summary>History · {history.length} earlier runs</summary>
      {history.map(s => <details key={s.jobId}><summary>{s.snapshot.symbol} · {tradingOperation(s, state?.attempts.filter(a => a.preview.jobId === s.jobId) ?? [], jobs.find(job => job.id === s.jobId)).label} · {new Date(s.snapshot.capturedAt).toLocaleString()}</summary>{sessionPanel(s)}</details>)}
      {history.length === 0 && <p className="muted small">No earlier runs in this project.</p>}
    </details>
  </section>;
}
export function PreviewFacts({ preview: p }: { preview: OrderPreview }) {
  return <dl className="mc-usage"><div><dt>Venue</dt><dd>{tradingVenueDescriptor(p.venueId ?? DEFAULT_TRADING_VENUE_ID)?.name ?? p.venueId}</dd></div><div><dt>Environment</dt><dd>{executionLabel(p.environment, p.venueId)}</dd></div>
    <div><dt>Symbol / side / type</dt><dd>{p.intent.symbol} · {p.intent.side} · {p.intent.type}</dd></div><div><dt>Quantity</dt><dd>{p.intent.quantity}</dd></div>
    <div><dt>Notional / limit price</dt><dd>{p.notional} {p.rules.quoteAsset} · {p.intent.price ?? 'Market'}</dd></div>
    <div><dt>Research / risk checks</dt><dd>{p.evidence.sources.length} sources · PASS</dd></div><div><dt>Manager / independent review</dt><dd>TRADE · PASS</dd></div>
    <div><dt>Expires</dt><dd>{new Date(p.expiresAt).toLocaleString()}</dd></div><div><dt>Proposal</dt><dd>{p.proposalId}</dd></div></dl>;
}
export function TradingTelemetry({ events, job, invocations, onEvent }: { events: readonly MuxBotActivityEvent[]; job?: MuxBotJob | null; invocations?: readonly MuxBotInvocation[]; onEvent: (id: string) => void }) {
  const rows = events.filter(e => e.payload.trading === true), latest = rows.at(-1);
  const snapshot = rows.slice().reverse().find(e => e.payload.action === 'market-snapshot')?.payload.snapshot as TradingState['sessions'][number]['snapshot'] | undefined;
  const preview = rows.slice().reverse().find(e => e.payload.action === 'order-preview-created')?.payload.preview as OrderPreview | undefined;
  const result = rows.slice().reverse().find(e => e.payload.result)?.payload.result as import('../../trading/contracts.js').OrderResult | undefined;
  // Observed receipts and cited evidence are different counters. Both use
  // only the supplied causal prefix; neither borrows a later final session.
  const recorded = packetReceiptSources(job ?? null, invocations ?? [], 'research');
  const cited = new Set(rows.filter(e => e.payload.action === 'research-source-added').map(e => (e.payload.source as { url?: string } | undefined)?.url).filter((url): url is string => typeof url === 'string'));
  const journalEvent = rows.slice().reverse().find(e => ['trading-journal-completed', 'trading-journal-withheld', 'trading-validation-failed'].includes(String(e.payload.action)));
  const journal = journalEvent?.payload.journal as TradingJournalProof | undefined;
  const journalVerified = journalEvent?.payload.action === 'trading-journal-completed' && journal?.version === 1 && journal.invocationId === journalEvent.payload.managerRef
    && !!journal.decisionRef && journal.decisionRef === journalEvent.payload.decisionRef && !!journal.reviewRef && journal.reviewRef === journalEvent.payload.reviewRef
    && !!journal.evidenceHash && !!journal.outcomeHash && typeof journal.report === 'string' && !!journal.report.trim();
  return <section className="trading-telemetry" aria-label="Trading Mission Control"><h3>Trading telemetry</h3>
    <p>Research market: LIVE PUBLIC · Execution: {executionLabel(latest?.payload.environment === 'SPOT_TESTNET' ? 'SPOT_TESTNET' : 'PAPER', typeof latest?.payload.venueId === 'string' ? latest.payload.venueId : undefined)}</p>
    {snapshot && <p>{snapshot.symbol} · Reference: {snapshot.price} · Spread: {snapshot.spreadBps.toFixed(2)} bps · Snapshot age at observation: {Math.max(0, Date.parse(latest!.at) - snapshot.capturedAt)} ms</p>}
    <p>Sources recorded: {recorded.length} observed · Cited sources: {cited.size}</p>
    {journalEvent && <p>Report: {journalVerified ? 'Verified Manager report' : 'Unavailable or not verified at this point'}</p>}
    {journalVerified && <AuthoredManagerReport report={journal!.report} authority="The recorded Trading facts shown by Mux in this view are authoritative." />}
    {preview && <PreviewFacts preview={preview} />}{result && <p>Recorded order status: {result.status} · Filled: {result.executedQty} · Average fill: {result.averageFillPrice ?? 'unavailable'}</p>}
    <ul>{rows.map(e => <li key={e.eventId}><button type="button" className="btn" onClick={() => onEvent(e.eventId)}>{String(e.payload.action)}{e.payload.reason ? ` · ${String(e.payload.reason)}` : ''}</button></li>)}</ul>
    {!rows.length && <p className="muted">No recorded trading facts at this point.</p>}
  </section>;
}

// ── Live trading — owner-initiated, fail-closed ─────────────────────────────
// The ONLY order-capable UI. Gate: owner acceptance (persistent) → session
// arm (memory-only) → per-order preview → explicit confirm. A persistent kill
// switch blocks submissions instantly; it never hides open-order risk.
// Live stays OFF until the owner accepts after independent review — the
// banner states that status honestly at all times.

type LiveGate = import('../../trading/live.js').LiveGateStatus;
type LivePreview = import('../../trading/live.js').LiveOrderPreview;
type LiveOrder = import('../../trading/live.js').LiveOrderRecord;
type LiveAccount = import('../../trading/live.js').LiveAccountSummary;
type LiveVenue = import('../../trading/live.js').LiveVenueId;

const liveApi = () => { if (!window.muxLive) throw Error('Live bridge unavailable'); return window.muxLive; };
const liveErrorText = (e: unknown) => e instanceof Error ? e.message.replace(/^Error invoking remote method '[^']+': Error: /, '') : 'Live request failed';

export function LiveTradingSection({ venue }: { venue: LiveVenue }) {
  const [gate, setGate] = React.useState<LiveGate | null>(null);
  const [account, setAccount] = React.useState<LiveAccount | null>(null);
  const [accountError, setAccountError] = React.useState('');
  const [orders, setOrders] = React.useState<LiveOrder[]>([]);
  const [busy, setBusy] = React.useState(false);
  const [error, setError] = React.useState('');
  const [ackChecked, setAckChecked] = React.useState(false);
  const venueInfo = gate?.venues[venue];
  const symbols = (gate?.policy.allowedSymbols ?? []).filter(s => venue === 'oanda' ? /^[A-Z]{6}$/.test(s) : /(USDT|USDC|USD)$/.test(s));
  const [symbol, setSymbol] = React.useState('');
  const [side, setSide] = React.useState<'BUY' | 'SELL'>('BUY');
  const [quantity, setQuantity] = React.useState('');
  const [price, setPrice] = React.useState('');
  const [preview, setPreview] = React.useState<LivePreview | null>(null);

  const refresh = React.useCallback(async () => {
    if (!window.muxLive) return;
    try { setGate(await liveApi().status()); } catch (e) { setError(liveErrorText(e)); }
  }, []);
  React.useEffect(() => { void refresh(); }, [refresh]);
  React.useEffect(() => { if (symbols.length && !symbols.includes(symbol)) setSymbol(symbols[0]); }, [symbols.join(',')]);

  const refreshOrders = async () => {
    if (!window.muxLive) return;
    try { setOrders(await liveApi().orders({ venue })); } catch { /* status list stays stale, not wrong */ }
  };
  React.useEffect(() => { if (gate?.reviewAccepted) void refreshOrders(); }, [gate?.reviewAccepted, gate?.armed]);

  const act = async (f: () => Promise<LiveGate>) => {
    setBusy(true); setError('');
    try { setGate(await f()); } catch (e) { setError(liveErrorText(e)); }
    finally { setBusy(false); }
  };

  const loadAccount = async () => {
    setBusy(true); setAccountError('');
    try { setAccount(await liveApi().account({ venue })); }
    catch (e) { setAccount(null); setAccountError(liveErrorText(e)); }
    finally { setBusy(false); }
  };

  const makePreview = async () => {
    setBusy(true); setError(''); setPreview(null);
    try {
      const p = await liveApi().preview({ intent: { venue, symbol, side, type: 'LIMIT', quantity, price } });
      setPreview(p);
      if (!p.pass) setError('One or more live checks failed — confirm stays disabled.');
    } catch (e) { setError(liveErrorText(e)); }
    finally { setBusy(false); }
  };

  const confirm = async () => {
    if (!preview) return;
    setBusy(true); setError('');
    try {
      const rec = await liveApi().confirm({ previewId: preview.previewId });
      setPreview(null); setQuantity(''); setPrice('');
      setOrders(prev => [rec, ...prev.filter(o => o.clientOrderId !== rec.clientOrderId)]);
      await refreshOrders();
      if (rec.status === 'UNKNOWN') setError('Order outcome unknown after submission — reconciled via read-only status only. Do NOT resubmit.');
    } catch (e) { setError(liveErrorText(e)); }
    finally { setBusy(false); }
  };

  const cancel = async (clientOrderId: string) => {
    setBusy(true); setError('');
    try {
      const rec = await liveApi().cancel({ venue, clientOrderId });
      setOrders(prev => prev.map(o => o.clientOrderId === clientOrderId ? rec : o));
    } catch (e) { setError(liveErrorText(e)); }
    finally { setBusy(false); }
  };

  if (typeof window === 'undefined' || !window.muxLive) return null;

  const accepted = gate?.reviewAccepted === true;
  const armed = gate?.armed === true;
  const killed = gate?.killSwitchEngaged === true;
  const envLabel = venue === 'binance' ? 'LIVE SPOT — REAL MONEY' : venueInfo?.environment === 'OANDA_LIVE' ? 'OANDA LIVE — REAL MONEY' : 'OANDA PRACTICE — vendor practice money';

  return <div className="trading-live" data-venue={venue} aria-label={`${venue} live trading`}>
    <p className="trading-live-banner" role="status" data-live-state={accepted ? (killed ? 'killed' : armed ? 'armed' : 'accepted') : 'pending'}>
      <strong>Live Trading · {envLabel}</strong>
      {!accepted && ' — OFF · pending owner acceptance + independent review'}
      {accepted && !armed && !killed && ' — ACCEPTED · session not armed'}
      {accepted && armed && !killed && ' — ARMED for this session'}
      {killed && ' — KILL SWITCH ENGAGED · submissions blocked · open orders unaffected'}
    </p>

    {!accepted && <div className="trading-live-gate">
      <p className="muted small">Live order capability exists in code but is disabled. Enabling requires your explicit acceptance here plus the independent review sign-off; nothing can trade until both happen and you arm a session.</p>
      <label className="trading-live-ack"><input type="checkbox" checked={ackChecked} onChange={e => setAckChecked(e.target.checked)} disabled={busy} />
        <span className="muted small"> I understand this enables REAL-MONEY order submission controls for {venue === 'binance' ? 'Binance Spot' : 'OANDA'} (owner-confirmed, LIMIT-only, policy-bounded).</span></label>
      <button className="btn" type="button" disabled={busy || !ackChecked} onClick={() => void act(() => liveApi().accept())}>Record owner acceptance</button>
    </div>}

    {accepted && <div className="trading-live-controls">
      {!armed && !killed && <button className="btn" type="button" disabled={busy} onClick={() => void act(() => liveApi().arm())}>Arm live trading (this session only)</button>}
      {armed && <button className="btn" type="button" disabled={busy} onClick={() => void act(() => liveApi().disarm())}>Disarm</button>}
      <button className={`btn${killed ? ' trading-live-kill-on' : ''}`} type="button" disabled={busy} onClick={() => void act(() => liveApi().killSwitch({ engaged: !killed }))}>
        {killed ? 'Release kill switch' : 'KILL SWITCH — block all submissions'}</button>
      {gate?.blockedReason && !killed && <span className="muted small" role="status">Blocked: {gate.blockedReason}</span>}
      <button className="btn" type="button" disabled={busy} onClick={() => void loadAccount()}>{account ? 'Refresh account' : 'Load account'}</button>
    </div>}

    {accepted && venueInfo && <p className="muted small" role="status">
      Credential: {venueInfo.credentialPresent ? (venueInfo.verified ? `verified · ${venueInfo.accountLabel ?? 'connected'}` : 'stored, not verified — use Check connection above') : 'none — add credentials above'} · Permissions: {venueInfo.permissions.join(', ') || 'unverified'}
    </p>}

    {account && <div className="trading-live-account" role="status">
      <p className="muted small"><strong>{account.accountLabel}</strong> · {account.environment} · captured {new Date(account.capturedAt).toLocaleTimeString()}</p>
      <ul className="trading-live-holdings">{account.holdings.slice(0, 12).map(h => <li key={h.asset}>{h.asset}: {h.free}{h.locked !== '0' ? ` (+${h.locked} locked)` : ''}</li>)}</ul>
      {account.marginUsed && <p className="muted small">Margin used: {account.marginUsed}</p>}
      {!!account.openPositions.length && <ul className="trading-live-holdings">{account.openPositions.map(p => <li key={p.instrument}>{p.instrument}: {p.units} units · uPL {p.unrealizedPL}</li>)}</ul>}
    </div>}
    {accountError && <p className="muted small" role="alert">Account: {accountError === 'OANDA_V20_UNSUPPORTED' ? 'Coming Soon — current account/division does not support v20 API' : accountError}</p>}

    {accepted && armed && !killed && <div className="trading-live-order" aria-label="New live order">
      <p className="muted small"><strong>New {envLabel} order</strong> — LIMIT only · bounded by live policy (max {gate?.policy.maxOrderNotional} {venue === 'binance' ? 'quote' : 'quote ccy'}/order, {gate?.policy.maxDailyExecutedNotional}/day, {gate?.policy.maxOpenOrders} open)</p>
      <div className="trading-form" role="group" aria-label="Live order form">
        <label>Symbol<select className="mb-select" value={symbol} disabled={busy || !symbols.length} onChange={e => setSymbol(e.target.value)}>{symbols.map(s => <option key={s}>{s}</option>)}</select></label>
        <label>Side<select className="mb-select" value={side} disabled={busy} onChange={e => setSide(e.target.value as 'BUY' | 'SELL')}><option>BUY</option><option>SELL</option></select></label>
        <label>{venue === 'oanda' ? 'Units' : 'Quantity'}<input className="mb-input" inputMode="decimal" disabled={busy} value={quantity} onChange={e => setQuantity(e.target.value)} placeholder={venue === 'oanda' ? 'e.g. 1000' : 'e.g. 0.001'} /></label>
        <label>Limit price<input className="mb-input" inputMode="decimal" disabled={busy} value={price} onChange={e => setPrice(e.target.value)} /></label>
        <button className="btn" type="button" disabled={busy || !symbol || !quantity || !price} onClick={() => void makePreview()}>{busy ? 'Working…' : 'Preview order'}</button>
      </div>
    </div>}

    {preview && <div className="trading-live-preview" role="group" aria-label="Live order preview">
      <p className="trading-live-banner" data-live-state="preview"><strong>CONFIRM — {preview.liveLabel}</strong></p>
      <ul className="trading-live-facts">
        <li>Venue: {preview.venue} · Environment: {preview.environment}</li>
        <li>Account: {preview.accountLabel}</li>
        <li>Order: {preview.side} {preview.quantity} {preview.instrument} @ {preview.price} (LIMIT)</li>
        <li>Max spend/proceeds: {preview.notional} {preview.notionalAsset} · Indicative price: {preview.indicativePrice}</li>
        <li>Cost detail: {preview.feesOrSpread}{preview.marginRate ? ` · margin rate ${preview.marginRate}` : ''}</li>
        <li>Available funds: {preview.availableFunds} · Preview expires {new Date(preview.expiresAt).toLocaleTimeString()}</li>
      </ul>
      <ul className="trading-live-checks" aria-label="Live checks">{preview.checks.map(c => <li key={c.code} data-ok={c.ok}>{c.ok ? '✓' : '✗'} {c.code} — {c.detail}</li>)}</ul>
      <div className="trading-live-controls">
        <button className="btn trading-live-confirm" type="button" disabled={busy || !preview.pass || Date.now() >= preview.expiresAt} onClick={() => void confirm()}>
          {busy ? 'Submitting…' : `CONFIRM ${preview.side} — submit real order`}</button>
        <button className="btn" type="button" disabled={busy} onClick={() => setPreview(null)}>Discard</button>
      </div>
    </div>}

    {!!orders.length && <div className="trading-live-orders" aria-label="My live orders">
      <p className="muted small"><strong>My live orders</strong> — reconciled through read-only status only</p>
      <ul>{orders.map(o => <li key={o.clientOrderId} data-status={o.status}>
        <span>{o.side} {o.quantity} {o.instrument} @ {o.price} · <strong>{o.status}</strong>{o.lastError ? ` · ${o.lastError}` : ''}{o.filledQty ? ` · filled ${o.filledQty}${o.avgPrice ? ` @ ${o.avgPrice}` : ''}` : ''}</span>
        {(o.status === 'NEW' || o.status === 'PARTIALLY_FILLED' || o.status === 'UNKNOWN') &&
          <button className="btn" type="button" disabled={busy} onClick={() => void cancel(o.clientOrderId)}>Cancel</button>}
      </li>)}</ul>
    </div>}

    {error && <p role="alert" className="muted small">Live: {error}</p>}
  </div>;
}
