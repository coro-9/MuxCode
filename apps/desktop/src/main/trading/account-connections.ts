import { createHash, createHmac, randomBytes, sign as cryptoSign } from 'node:crypto';
import type { PluginVault } from '../plugins/vault.js';
import type { AccountConnectionState, ProviderAccountStatus, AccountProviderId } from '../../trading/connectors.js';

// Owner-credential account connections — read-only verification ONLY.
// Every verifier below calls exactly one documented read-only endpoint with
// owner-supplied credentials that live solely in the existing safeStorage
// vault (same PluginVault the Binance testnet flow already uses). Secrets
// never reach logs, renderer state after submit, or any order/signing path.
// A card may reach VERIFIED_READ_ONLY only from a genuine vendor reply.

export const ACCOUNT_PROVIDERS: readonly AccountProviderId[] = [
  'binance', 'kraken', 'coinbase', 'interactive-brokers', 'oanda', 'metamask', 'phantom', 'trust-wallet',
];

/** Vault keys — lowercase per vault policy. Binance live uses a DISTINCT key:
 * the frozen 'binancespottestnet' record is never touched. */
const VAULT_KEY: Partial<Record<AccountProviderId, string>> = {
  'binance': 'binancelive', 'kraken': 'kraken', 'coinbase': 'coinbase', 'oanda': 'oanda',
};

/** Fixed official destinations for setup links — the IPC channel accepts a
 * surface KEY only, never a URL, so renderer cannot steer the browser. */
export const OFFICIAL_SETUP_LINKS = {
  'binance-api-management': 'https://www.binance.com/en/my/settings/api-management',
  'kraken-api-keys': 'https://pro.kraken.com/app/settings/api',
  'coinbase-cdp-keys': 'https://portal.cdp.coinbase.com/access/api',
  'coinbase-oauth-partner': 'https://docs.cdp.coinbase.com/coinbase-app/oauth2-integration/overview',
  'coinbase-exchange-sandbox': 'https://public.sandbox.exchange.coinbase.com/',
  'ibkr-gateway-download': 'https://www.interactivebrokers.com/en/trading/ibgateway-stable.php',
  'ibkr-client-portal-gateway': 'https://www.interactivebrokers.com/en/software/am/am/manageaccount/clientportalgateway.htm',
  'oanda-hub': 'https://hub.oanda.com/',
  'oanda-register': 'https://www.oanda.com/demo-account/',
  'metamask-download': 'https://metamask.io/download/',
  'phantom-download': 'https://phantom.com/download',
  'phantom-connect-docs': 'https://docs.phantom.com/sdks/browser-sdk',
  'trust-wallet-download': 'https://trustwallet.com/download',
  'walletconnect-cloud': 'https://cloud.reown.com/',
} as const;
export type SetupLinkId = keyof typeof OFFICIAL_SETUP_LINKS;

const TIMEOUT_MS = 10_000;
const MAX_BODY = 256 * 1024;

export class AccountFault extends Error {
  constructor(readonly code: string) { super(code); }
}

export interface VerifiedAccount {
  /** Masked identity label safe to render (never a raw key or full id). */
  accountLabel: string;
  /** Granted permissions/capabilities the vendor reported. */
  permissions: string[];
  /** Extra read-only facts (e.g. account count) for the status row. */
  detail?: string;
}

export type AccountVerifier = (credential: Record<string, string>) => Promise<VerifiedAccount>;

export interface StoredConnectionRecord {
  state: AccountConnectionState;
  /** 'live-readonly' | 'practice' | 'live' | 'gateway' | 'wallet' */
  mode: string;
  environment?: 'practice' | 'live';
  accountLabel: string | null;
  permissions: string[];
  configuredAt: number | null;
  verifiedAt: number | null;
  lastError: string | null;
  /** Non-secret config (e.g. WalletConnect project id). Never credentials. */
  config?: Record<string, string>;
}
export interface ConnectionsFile { version: 1; records: Record<string, StoredConnectionRecord> }
export const CONNECTIONS_BLANK: ConnectionsFile = { version: 1, records: {} };
export interface ConnectionsStore {
  load(): Promise<{ data: ConnectionsFile; recovered: boolean }>;
  save(data: ConnectionsFile): Promise<void>;
}

const mask = (v: string, keep = 4) => v.length <= keep * 2 ? '••••' : `${v.slice(0, 2)}••••${v.slice(-keep)}`;

async function boundedFetch(http: typeof fetch, url: string, init: RequestInit): Promise<{ status: number; body: any }> {
  let response: Response;
  try { response = await http(url, { ...init, redirect: 'error', credentials: 'omit', signal: AbortSignal.timeout(TIMEOUT_MS) }); }
  catch (e) { throw new AccountFault(e instanceof Error && e.name === 'TimeoutError' ? 'PROVIDER_TIMEOUT' : 'PROVIDER_TRANSPORT'); }
  const text = await response.text();
  if (text.length > MAX_BODY) throw new AccountFault('PROVIDER_BODY_TOO_LARGE');
  let body: any = null;
  try { body = text ? JSON.parse(text) : null; } catch { body = null; }
  return { status: response.status, body };
}

// ── Binance live — READ-ONLY account verification ───────────────────────────
// GET /sapi/v1/account/apiRestrictions (signed): the documented key-info
// endpoint. Returns permission flags — no balances, no order surface. This is
// a separate narrow transport; the frozen testnet transport/order paths are
// untouched and unreachable from here (no signed LIVE order path exists).
export function makeBinanceLiveVerifier(http: typeof fetch = fetch): AccountVerifier {
  return async ({ apiKey, secret }) => {
    const time = await boundedFetch(http, 'https://api.binance.com/api/v3/time', { method: 'GET' });
    if (time.status !== 200 || !Number.isSafeInteger(time.body?.serverTime)) throw new AccountFault('BINANCE_CLOCK_UNAVAILABLE');
    const params = new URLSearchParams({ timestamp: String(time.body.serverTime), recvWindow: '5000' });
    params.set('signature', createHmac('sha256', secret).update(params.toString()).digest('hex'));
    const r = await boundedFetch(http, `https://api.binance.com/sapi/v1/account/apiRestrictions?${params}`, {
      method: 'GET', headers: { 'X-MBX-APIKEY': apiKey, 'Accept': 'application/json' },
    });
    if (r.status === 401 || r.status === 403 || r.body?.code === -2015 || r.body?.code === -2014) throw new AccountFault('BINANCE_AUTH_REJECTED');
    if (r.status === 418 || r.status === 429) throw new AccountFault('BINANCE_RATE_LIMITED');
    if (r.status !== 200 || !r.body || typeof r.body !== 'object') throw new AccountFault(`BINANCE_HTTP_${r.status}`);
    const b = r.body;
    const permissions = [
      b.enableReading === true && 'read',
      b.enableSpotAndMarginTrading === true && 'spot-trade',
      b.enableWithdrawals === true && 'withdrawals',
      b.enableInternalTransfer === true && 'internal-transfer',
      b.enableMargin === true && 'margin',
      b.enableFutures === true && 'futures',
      b.ipRestrict === true && 'ip-restricted',
    ].filter(Boolean) as string[];
    return { accountLabel: `Binance key ${mask(apiKey)}`, permissions, detail: b.createTime ? `key created ${new Date(Number(b.createTime)).toISOString().slice(0, 10)}` : undefined };
  };
}

// ── Kraken Spot — POST /0/private/GetApiKeyInfo (read-only key metadata) ────
// Signature: base64(HMAC-SHA512(path + SHA256(nonce + body), b64(secret))).
// The endpoint reports the key's own permissions — the only authority proof.
export function makeKrakenVerifier(http: typeof fetch = fetch, now: () => number = Date.now): AccountVerifier {
  return async ({ apiKey, secret }) => {
    const nonce = String(now());
    const body = JSON.stringify({ nonce });
    const path = '/0/private/GetApiKeyInfo';
    const digest = createHash('sha256').update(nonce + body).digest();
    const signature = createHmac('sha512', Buffer.from(secret, 'base64')).update(Buffer.concat([Buffer.from(path), digest])).digest('base64');
    const r = await boundedFetch(http, `https://api.kraken.com${path}`, {
      method: 'POST', headers: { 'API-Key': apiKey, 'API-Sign': signature, 'Content-Type': 'application/json' }, body,
    });
    const errors: unknown = r.body?.error;
    if (Array.isArray(errors) && errors.length) {
      const first = String(errors[0]);
      if (/EAPI:Invalid key|Invalid signature|Permission denied/i.test(first)) throw new AccountFault('KRAKEN_AUTH_REJECTED');
      throw new AccountFault(`KRAKEN_${first.split(':')[0].replace(/[^A-Za-z]/g, '').toUpperCase() || 'ERROR'}`);
    }
    if (r.status === 401 || r.status === 403) throw new AccountFault('KRAKEN_AUTH_REJECTED');
    if (r.status !== 200 || !r.body?.result || typeof r.body.result !== 'object') throw new AccountFault(`KRAKEN_HTTP_${r.status}`);
    const result = r.body.result;
    const permissions = result.permissions && typeof result.permissions === 'object' ? Object.keys(result.permissions).filter(k => result.permissions[k] === true) : [];
    const name = typeof result.name === 'string' && result.name ? result.name : typeof result.keyName === 'string' ? result.keyName : null;
    return { accountLabel: `Kraken key ${name ? `${mask(name)} · ` : ''}${mask(apiKey)}`, permissions, detail: 'GetApiKeyInfo verified' };
  };
}

// ── Coinbase Advanced Trade — CDP API key + ES256 JWT, read-only accounts ───
// JWT per official docs: header {alg:ES256,kid:keyName}, claims iss='cdp',
// sub=keyName, uri='METHOD host/path'. Signed with the owner's EC key;
// dsaEncoding ieee-p1363 emits the JOSE-required raw R||S signature.
const B64U = (b: Buffer | string) => Buffer.from(b).toString('base64url');
export function coinbaseCdpJwt(keyName: string, privateKeyPem: string, method: string, host: string, path: string, now: () => number = Date.now): string {
  const t = Math.floor(now() / 1000);
  const header = B64U(JSON.stringify({ alg: 'ES256', kid: keyName, typ: 'JWT', nonce: randomBytes(16).toString('hex') }));
  const claims = B64U(JSON.stringify({ iss: 'cdp', sub: keyName, nbf: t - 2, exp: t + 120, uri: `${method} ${host}${path}` }));
  const signature = cryptoSign('sha256', Buffer.from(`${header}.${claims}`), { key: privateKeyPem, dsaEncoding: 'ieee-p1363' });
  return `${header}.${claims}.${B64U(signature)}`;
}
export function makeCoinbaseVerifier(http: typeof fetch = fetch, now: () => number = Date.now): AccountVerifier {
  return async ({ keyName, privateKey }) => {
    let jwt: string;
    try { jwt = coinbaseCdpJwt(keyName, privateKey, 'GET', 'api.coinbase.com', '/api/v3/brokerage/accounts', now); }
    catch { throw new AccountFault('COINBASE_KEY_INVALID'); }
    const r = await boundedFetch(http, 'https://api.coinbase.com/api/v3/brokerage/accounts?limit=5', { method: 'GET', headers: { Authorization: `Bearer ${jwt}`, 'Accept': 'application/json' } });
    if (r.status === 401 || r.status === 403) throw new AccountFault('COINBASE_AUTH_REJECTED');
    if (r.status !== 200 || !Array.isArray(r.body?.accounts)) throw new AccountFault(`COINBASE_HTTP_${r.status}`);
    const accounts = r.body.accounts as { uuid?: string; currency?: string }[];
    return { accountLabel: `Coinbase ${accounts.length} account(s) · key ${mask(keyName.split('/').pop() ?? keyName)}`, permissions: ['read'], detail: 'Advanced Trade brokerage read verified' };
  };
}

// ── OANDA v20 — GET /v3/accounts in the selected environment only ───────────
export function makeOandaVerifier(http: typeof fetch = fetch): AccountVerifier {
  return async ({ token, environment }) => {
    const env = environment === 'live' ? 'live' : 'practice';
    const origin = env === 'live' ? 'https://api-fxtrade.oanda.com' : 'https://api-fxpractice.oanda.com';
    const r = await boundedFetch(http, `${origin}/v3/accounts`, { method: 'GET', headers: { Authorization: `Bearer ${token}`, 'Accept': 'application/json' } });
    if (r.status === 401 || r.status === 403) throw new AccountFault('OANDA_AUTH_REJECTED');
    if (r.status !== 200 || !Array.isArray(r.body?.accounts)) throw new AccountFault(`OANDA_HTTP_${r.status}`);
    const ids = (r.body.accounts as { id?: string }[]).map(a => typeof a.id === 'string' ? a.id : '').filter(Boolean);
    return { accountLabel: `OANDA ${env} · ${ids.length} account(s)${ids.length ? ` · ${mask(ids[0])}` : ''}`, permissions: ['account-read'], detail: `${origin} account list verified` };
  };
}

// ── The service ─────────────────────────────────────────────────────────────

export interface AccountConnectionOptions {
  vault: () => PluginVault;
  persistent: () => boolean;
  store: ConnectionsStore;
  verifiers?: Partial<Record<AccountProviderId, AccountVerifier>>;
  now?: () => number;
  /** IBKR presence probe — injected so tests never touch sockets. */
  ibkrDetected?: () => Promise<boolean>;
}

const WALLETS: AccountProviderId[] = ['metamask', 'phantom', 'trust-wallet'];

export class AccountConnectionService {
  private records: Record<string, StoredConnectionRecord> = {};
  private loaded = false;
  constructor(private readonly options: AccountConnectionOptions) {}
  private get now() { return this.options.now ?? Date.now; }
  private async load() {
    if (this.loaded) return;
    this.loaded = true;
    try { this.records = { ...(await this.options.store.load()).data.records }; }
    catch { this.records = {}; }
  }
  private async save() { try { await this.options.store.save({ version: 1, records: this.records }); } catch { /* status degrades; vault still authoritative */ } }
  private record(id: AccountProviderId): StoredConnectionRecord {
    return this.records[id] ?? { state: 'NOT_CONFIGURED', mode: 'live-readonly', accountLabel: null, permissions: [], configuredAt: null, verifiedAt: null, lastError: null };
  }
  private set(id: AccountProviderId, patch: Partial<StoredConnectionRecord>) { this.records[id] = { ...this.record(id), ...patch }; }

  /** Read-only status for the card. Stale verified state degrades honestly:
   * configured-but-never-verified credentials never display as connected. */
  async status(id: AccountProviderId): Promise<ProviderAccountStatus> {
    await this.load();
    if (id === 'interactive-brokers') {
      const detected = await this.options.ibkrDetected?.().catch(() => false) ?? false;
      return this.dto(id, {
        state: detected ? 'AUTHORIZATION_REQUIRED' : 'SETUP_REQUIRED', mode: 'gateway', accountLabel: null, permissions: [], configuredAt: null, verifiedAt: null, lastError: null,
      });
    }
    if (WALLETS.includes(id)) {
      const r = this.record(id);
      return this.dto(id, { ...r, mode: r.configuredAt || r.verifiedAt ? r.mode : 'wallet' });
    }
    const r = this.record(id);
    const stored = VAULT_KEY[id] ? await this.options.vault().retrieve(VAULT_KEY[id]!).catch(() => null) : null;
    // The vault is authoritative: a record without a secret cannot claim
    // anything beyond SETUP_REQUIRED; a secret without verification is only
    // ever CONFIGURED_BUT_UNVERIFIED.
    if (!stored && ['VERIFIED_READ_ONLY', 'CONFIGURED_BUT_UNVERIFIED', 'CONNECTING_OR_AWAITING_USER'].includes(r.state))
      return this.dto(id, { ...r, state: 'SETUP_REQUIRED', lastError: r.lastError });
    return this.dto(id, r);
  }

  private dto(id: AccountProviderId, r: StoredConnectionRecord): ProviderAccountStatus {
    const setupLinks = SETUP_LINKS_BY_PROVIDER[id] ?? [];
    return {
      providerId: id, state: r.state, mode: r.mode, environment: r.environment,
      accountLabel: r.accountLabel, permissions: r.permissions,
      configuredAt: r.configuredAt, verifiedAt: r.verifiedAt, lastError: r.lastError,
      vaultPersistent: this.options.persistent(),
      setupLinks,
      revokeHint: REVOKE_HINTS[id] ?? null,
      config: r.config ?? {},
    };
  }

  /** Owner-initiated credential bind + immediate read-only verification.
   * Bad credentials are removed at once; a failure never leaves a stored
   * secret that looks usable. */
  async connect(id: AccountProviderId, fields: Record<string, string>): Promise<ProviderAccountStatus> {
    await this.load();
    if (WALLETS.includes(id)) return this.walletConfigure(id, fields);
    if (id === 'interactive-brokers') throw new AccountFault('IBKR_NO_CREDENTIAL_FORM');
    const key = VAULT_KEY[id]!;
    if (!this.options.persistent()) throw new AccountFault('SECURE_VAULT_NOT_READY');
    const credential = validateCredential(id, fields);
    const mode = id === 'oanda' ? (credential.environment === 'live' ? 'live' : 'practice') : 'live-readonly';
    await this.options.vault().store(key, JSON.stringify(credential));
    this.set(id, { state: 'CONNECTING_OR_AWAITING_USER', mode, environment: credential.environment as 'practice' | 'live' | undefined, configuredAt: this.now(), verifiedAt: null, lastError: null });
    try {
      await this.verify(id);
      return await this.status(id);
    } catch (error) {
      // First-connect failures remove the secret immediately — fail closed.
      await this.options.vault().remove(key).catch(() => undefined);
      const code = error instanceof AccountFault ? error.code : 'VERIFY_FAILED';
      const expired = /AUTH_REJECTED/.test(code);
      this.set(id, { state: expired ? 'SESSION_EXPIRED_OR_REVOKED' : 'SETUP_REQUIRED', lastError: code, verifiedAt: null });
      await this.save();
      return this.dto(id, this.record(id));
    }
  }

  /** Re-verify a stored credential (the "Check connection" action). */
  async verify(id: AccountProviderId): Promise<VerifiedAccount> {
    await this.load();
    const key = VAULT_KEY[id];
    if (!key) throw new AccountFault('PROVIDER_UNSUPPORTED');
    const raw = await this.options.vault().retrieve(key);
    if (!raw) throw new AccountFault('NOT_CONFIGURED');
    let credential: Record<string, string>;
    try { credential = JSON.parse(raw); } catch { throw new AccountFault('CREDENTIAL_INVALID'); }
    const verifier = this.options.verifiers?.[id] ?? DEFAULT_VERIFIERS[id];
    if (!verifier) throw new AccountFault('PROVIDER_UNSUPPORTED');
    try {
      const v = await verifier(credential);
      this.set(id, { state: 'VERIFIED_READ_ONLY', accountLabel: v.accountLabel, permissions: v.permissions, verifiedAt: this.now(), lastError: null });
      await this.save();
      return v;
    } catch (error) {
      const code = error instanceof AccountFault ? error.code : 'VERIFY_FAILED';
      this.set(id, { state: /AUTH_REJECTED/.test(code) ? 'SESSION_EXPIRED_OR_REVOKED' : 'CONFIGURED_BUT_UNVERIFIED', lastError: code });
      await this.save();
      throw error;
    }
  }

  async verifyStatus(id: AccountProviderId): Promise<ProviderAccountStatus> {
    try { await this.verify(id); } catch { /* verify records its own state */ }
    return this.status(id);
  }

  /** Local disconnect: removes the stored secret and resets the record.
   * Remote vendor revocation is a separate owner action — the card shows the
   * official revocation surface from REVOKE_HINTS. */
  async disconnect(id: AccountProviderId): Promise<ProviderAccountStatus> {
    await this.load();
    const key = VAULT_KEY[id];
    if (key) await this.options.vault().remove(key).catch(() => undefined);
    this.set(id, WALLETS.includes(id)
      ? { state: 'NOT_CONFIGURED', mode: 'wallet', accountLabel: null, permissions: [], configuredAt: null, verifiedAt: null, lastError: null, config: this.record(id).config }
      : { state: 'NOT_CONFIGURED', mode: this.record(id).mode, accountLabel: null, permissions: [], configuredAt: null, verifiedAt: null, lastError: null, config: {} });
    await this.save();
    return this.dto(id, this.record(id));
  }

  /** Wallet/provider config that is NOT a secret (e.g. WalletConnect project
   * id), plus the approved-account marker written only after a genuine
   * provider approval reply reached the renderer. */
  private async walletConfigure(id: AccountProviderId, fields: Record<string, string>): Promise<ProviderAccountStatus> {
    const r = this.record(id);
    const config = { ...(r.config ?? {}) };
    if (id === 'trust-wallet' && typeof fields.projectId === 'string' && fields.projectId) {
      if (!/^[a-f0-9]{32}$/i.test(fields.projectId)) throw new AccountFault('WALLETCONNECT_PROJECT_ID_INVALID');
      config.projectId = fields.projectId;
    }
    // A real wallet approval returns the account address through the injected
    // provider — that reply IS the verification (the wallet showed the owner
    // its approval prompt). Only EVM/Solana-shaped addresses are accepted.
    const approved = typeof fields.approvedAccount === 'string' &&
      (/^0x[a-fA-F0-9]{40}$/.test(fields.approvedAccount) || /^[1-9A-HJ-NP-Za-km-z]{32,44}$/.test(fields.approvedAccount))
      ? fields.approvedAccount : null;
    if (approved) {
      this.set(id, {
        state: 'VERIFIED_READ_ONLY', mode: 'wallet', accountLabel: `Wallet ${mask(approved)}`,
        permissions: ['account-read'], configuredAt: r.configuredAt ?? this.now(), verifiedAt: this.now(), lastError: null, config,
      });
      await this.save();
      return this.dto(id, this.record(id));
    }
    const hasPrereq = id === 'trust-wallet' ? !!config.projectId : false;
    this.set(id, {
      state: hasPrereq ? 'AUTHORIZATION_REQUIRED' : 'SETUP_REQUIRED', mode: 'wallet',
      accountLabel: null, permissions: [], configuredAt: r.configuredAt, verifiedAt: null,
      lastError: null, config,
    });
    await this.save();
    return this.dto(id, this.record(id));
  }
}

const DEFAULT_VERIFIERS: Partial<Record<AccountProviderId, AccountVerifier>> = {
  'binance': makeBinanceLiveVerifier(),
  'kraken': makeKrakenVerifier(),
  'coinbase': makeCoinbaseVerifier(),
  'oanda': makeOandaVerifier(),
};

/** Strict per-provider credential shape checks BEFORE anything is stored. */
export function validateCredential(id: AccountProviderId, f: Record<string, string>): Record<string, string> {
  const need = (k: string, re: RegExp, label: string) => {
    const v = f[k];
    if (typeof v !== 'string' || !re.test(v)) throw new AccountFault(`INVALID_${label}`);
    return v;
  };
  switch (id) {
    case 'binance':
    case 'kraken':
      return { apiKey: need('apiKey', /^[A-Za-z0-9]{16,256}$/, 'API_KEY_FORMAT'), secret: need('secret', /^[A-Za-z0-9+/=_-]{16,512}$/, 'API_SECRET_FORMAT') };
    case 'coinbase': {
      const keyName = need('keyName', /^[A-Za-z0-9_./:-]{8,256}$/, 'KEY_NAME_FORMAT');
      const privateKey = need('privateKey', /-----BEGIN (EC )?PRIVATE KEY-----[\s\S]+-----END (EC )?PRIVATE KEY-----/, 'PRIVATE_KEY_FORMAT');
      return { keyName, privateKey };
    }
    case 'oanda':
      return { token: need('token', /^[A-Za-z0-9_-]{20,256}$/, 'TOKEN_FORMAT'), environment: f.environment === 'live' ? 'live' : 'practice' };
    default:
      throw new AccountFault('PROVIDER_UNSUPPORTED');
  }
}

const SETUP_LINKS_BY_PROVIDER: Record<AccountProviderId, SetupLinkId[]> = {
  'binance': ['binance-api-management'],
  'kraken': ['kraken-api-keys'],
  'coinbase': ['coinbase-cdp-keys', 'coinbase-oauth-partner', 'coinbase-exchange-sandbox'],
  'interactive-brokers': ['ibkr-gateway-download', 'ibkr-client-portal-gateway'],
  'oanda': ['oanda-hub', 'oanda-register'],
  'metamask': ['metamask-download'],
  'phantom': ['phantom-download', 'phantom-connect-docs'],
  'trust-wallet': ['trust-wallet-download', 'walletconnect-cloud'],
};

/** Local disconnect ≠ vendor revocation. The hint names the official page
 * where the owner revokes/removes the key or session remotely. */
const REVOKE_HINTS: Partial<Record<AccountProviderId, string>> = {
  'binance': 'Disconnect removes the key from this device only — delete it remotely in Binance API Management.',
  'kraken': 'Disconnect removes the key locally — revoke it in Kraken Pro → Settings → API.',
  'coinbase': 'Disconnect removes the key locally — manage it at the CDP portal. OAuth sign-in needs an approved partner client (not registered).',
  'oanda': 'Disconnect removes the token locally — revoke it in the OANDA HUB → Manage API Access.',
  'interactive-brokers': 'Gateway sessions are owned by the official Gateway/TWS sign-in — MuxCode never holds IBKR credentials.',
  'metamask': 'Wallet approval lives in MetaMask — revoke site access inside the wallet.',
  'phantom': 'Wallet approval lives in Phantom — revoke app access inside the wallet.',
  'trust-wallet': 'WalletConnect sessions are revoked inside Trust Wallet.',
};

