import { decimal } from './math.js';
import type { SandboxClassification, SandboxEnvironmentStatus } from '../../trading/connectors.js';

// Official vendor sandbox / demo / environment probes — READ-ONLY facts.
// Every probe is a bounded GET against a fixed official origin; none carries
// credentials, signs anything or mutates remote state. Results are classified
// so the UI/report can never confuse a vendor static mock or a marketing
// redirect with a working sandbox session.
//
// Verified against vendor documentation 2026-10-14:
//   Kraken Futures demo:  https://support.kraken.com/articles/360024809011
//     — officially decommissioned; demo-futures.kraken.com now redirects to a
//     marketing page. Production Futures public REST stays reachable unauth.
//   Coinbase Exchange sandbox: https://docs.cdp.coinbase.com/exchange/introduction/sandbox
//     — public market data reachable unauth; order testing needs an
//     owner-enrolled sandbox web login + API key.
//   Coinbase Advanced Trade sandbox: https://docs.cdp.coinbase.com/coinbase-app/advanced-trade-apis/sandbox
//     — unauthenticated but STATIC canned responses; proves request shape
//     only, never an order test-cycle.
//   OANDA v20 practice: https://developer.oanda.com/rest-live-v20/development-guide/
//     — requires an owner-created fxTrade Practice account + personal token;
//     an unauthenticated probe returns HTTP 401 (verified).
//   IBKR: https://www.interactivebrokers.com/docs/web-api/authentication/paper
//     — every API path (Client Portal Gateway, TWS socket, Web API OAuth)
//     requires an owner account login; there is no public IBKR sandbox.

const TIMEOUT_MS = 8_000;
// Kraken's futures instrument catalog is ~0.9 MB today; 2 MB stays bounded
// while leaving headroom for listing growth.
const MAX_BODY_BYTES = 2 * 1024 * 1024;

export class SandboxProbeFault extends Error {
  constructor(readonly code: string) { super(code); }
}

export interface SandboxProbeOptions {
  fetch?: typeof fetch;
  now?: () => number;
}

async function boundedJson(http: typeof fetch, url: string, redirect: RequestRedirect = 'error'): Promise<{ status: number; location: string | null; body: any }> {
  let response: Response;
  try {
    response = await http(url, {
      method: 'GET', redirect, credentials: 'omit',
      headers: { 'Accept': 'application/json', 'User-Agent': 'MuxCode-Dev/0.1 sandbox-probe' },
      signal: AbortSignal.timeout(TIMEOUT_MS),
    });
  } catch (error) {
    throw new SandboxProbeFault(error instanceof Error && error.name === 'TimeoutError' ? 'PROBE_TIMEOUT' : 'PROBE_TRANSPORT');
  }
  const text = await response.text();
  if (text.length > MAX_BODY_BYTES) throw new SandboxProbeFault('BODY_TOO_LARGE');
  let body: any = null;
  if (text.length) {
    try { body = JSON.parse(text); } catch { body = null; }
  }
  return { status: response.status, location: response.headers.get('Location'), body };
}

const status = (surface: string, venueId: string, classification: SandboxClassification, reachable: boolean, detail: string, observed: Record<string, unknown> | null, prerequisite: string | null, now: number): SandboxEnvironmentStatus =>
  ({ surface, venueId, classification, reachable, detail, observed, prerequisite, checkedAt: now });

/** Kraken Futures DEMO — the vendor retired this environment; any 3xx to a
 * marketing page is proof. If a real JSON instrument list is ever served
 * again the probe reports it honestly as an official sandbox. */
export async function probeKrakenFuturesDemo(options: SandboxProbeOptions = {}): Promise<SandboxEnvironmentStatus> {
  const http = options.fetch ?? fetch, now = options.now ?? Date.now;
  try {
    const r = await boundedJson(http, 'https://demo-futures.kraken.com/derivatives/api/v3/instruments', 'manual');
    if (r.status >= 300 && r.status < 400) {
      return status('kraken-futures-demo', 'kraken', 'DECOMMISSIONED', false,
        `Official Kraken Futures demo no longer serves the API: GET /derivatives/api/v3/instruments returns HTTP ${r.status} → ${r.location ?? 'redirect'}. Vendor documentation confirms the demo environment was decommissioned; private demo sign-up is no longer possible.`,
        { httpStatus: r.status, redirect: r.location }, null, now());
    }
    const instruments = r.body?.instruments;
    if (r.status === 200 && Array.isArray(instruments)) {
      return status('kraken-futures-demo', 'kraken', 'OFFICIAL_SANDBOX_VERIFIED', true,
        `Kraken Futures demo responded with ${instruments.length} instruments. Demo order testing would still require the vendor's interactive demo sign-up (generated credentials + demo terms acceptance), which is an owner step.`,
        { instrumentCount: instruments.length }, 'Interactive demo sign-up at demo-futures.kraken.com (generated demo credentials) is required before any demo order API call.', now());
    }
    return status('kraken-futures-demo', 'kraken', 'UNREACHABLE', false,
      `Unexpected response HTTP ${r.status} without an instruments payload — the demo environment is not reachable as an API.`, { httpStatus: r.status }, null, now());
  } catch (error) {
    return status('kraken-futures-demo', 'kraken', 'UNREACHABLE', false,
      `Demo environment request failed (${error instanceof SandboxProbeFault ? error.code : 'TRANSPORT'}) — consistent with the vendor decommissioning notice.`, null, null, now());
  }
}

/** Kraken Futures PRODUCTION public market data — genuinely unauthenticated.
 * Reference reads only: instruments, tickers, orderbook. No private futures
 * endpoint exists in this build and none is claimed. */
export async function probeKrakenFuturesPublic(options: SandboxProbeOptions = {}): Promise<SandboxEnvironmentStatus> {
  const http = options.fetch ?? fetch, now = options.now ?? Date.now;
  try {
    const list = await boundedJson(http, 'https://futures.kraken.com/derivatives/api/v3/instruments');
    const instruments = Array.isArray(list.body?.instruments) ? list.body.instruments : null;
    if (list.status !== 200 || !instruments) return status('kraken-futures-public', 'kraken', 'UNREACHABLE', false, `Unexpected HTTP ${list.status} from futures instruments.`, { httpStatus: list.status }, null, now());
    const tick = await boundedJson(http, 'https://futures.kraken.com/derivatives/api/v3/tickers');
    const tickers = Array.isArray(tick.body?.tickers) ? tick.body.tickers : [];
    const sample = tickers.find((t: any) => t?.symbol === 'PI_XBTUSD') ?? tickers[0];
    const mark = sample?.markPrice ?? sample?.last;
    return status('kraken-futures-public', 'kraken', 'OFFICIAL_NO_AUTH_VERIFIED', true,
      `Kraken Futures production public REST answered unauthenticated: ${instruments.length} instruments, ${tickers.length} tickers${mark !== undefined ? `, sample ${sample.symbol} mark ${mark}` : ''}. Reference data only — futures execution is not supported and is not implied.`,
      { instrumentCount: instruments.length, tickerCount: tickers.length, sampleSymbol: sample?.symbol, sampleMark: mark !== undefined ? String(mark) : null, tradeable: instruments.filter((i: any) => i?.tradeable === true).length },
      'Futures trading authority is out of scope — no Kraken Futures credential is requested or used.', now());
  } catch (error) {
    return status('kraken-futures-public', 'kraken', 'UNREACHABLE', false, `Kraken Futures public probe failed (${error instanceof SandboxProbeFault ? error.code : 'TRANSPORT'}).`, null, null, now());
  }
}

/** Coinbase Exchange SANDBOX — official test environment. Public market data
 * is reachable unauthenticated (verified); order testing requires an
 * owner-enrolled sandbox login and API key — a real owner step. */
export async function probeCoinbaseExchangeSandbox(options: SandboxProbeOptions = {}): Promise<SandboxEnvironmentStatus> {
  const http = options.fetch ?? fetch, now = options.now ?? Date.now;
  try {
    const list = await boundedJson(http, 'https://api-public.sandbox.exchange.coinbase.com/products');
    const products = Array.isArray(list.body) ? list.body : null;
    if (list.status !== 200 || !products || !products.length) return status('coinbase-exchange-sandbox', 'coinbase', 'UNREACHABLE', false, `Unexpected HTTP ${list.status} from sandbox products.`, { httpStatus: list.status }, null, now());
    const tick = await boundedJson(http, 'https://api-public.sandbox.exchange.coinbase.com/products/BTC-USD/ticker');
    const price = tick.body?.price;
    const online = products.filter((p: any) => p?.status === 'online').length;
    return status('coinbase-exchange-sandbox', 'coinbase', 'OFFICIAL_SANDBOX_VERIFIED', true,
      `Coinbase Exchange sandbox answered unauthenticated: ${products.length} products (${online} online)${typeof price === 'string' ? `, BTC-USD sandbox last ${price}` : ''}. Public data class only — order testing requires the owner to enroll in the sandbox web UI and issue a sandbox API key.`,
      { productCount: products.length, onlineCount: online, sampleSymbol: 'BTC-USD', samplePrice: typeof price === 'string' ? price : null },
      'Sandbox order testing: owner logs into the sandbox web UI (public.sandbox.exchange.coinbase.com), creates a sandbox API key and deposits fake funds — never requested by this build.', now());
  } catch (error) {
    return status('coinbase-exchange-sandbox', 'coinbase', 'UNREACHABLE', false, `Exchange sandbox probe failed (${error instanceof SandboxProbeFault ? error.code : 'TRANSPORT'}).`, null, null, now());
  }
}

/** Coinbase ADVANCED TRADE sandbox — reachable unauthenticated, but every
 * response is vendor-canned static data. It proves request/response shape
 * only; it is NOT a stateful order test and never presented as one. */
export async function probeCoinbaseAdvancedTradeSandbox(options: SandboxProbeOptions = {}): Promise<SandboxEnvironmentStatus> {
  const http = options.fetch ?? fetch, now = options.now ?? Date.now;
  try {
    const r = await boundedJson(http, 'https://api-sandbox.coinbase.com/api/v3/brokerage/accounts');
    const accounts = Array.isArray(r.body?.accounts) ? r.body.accounts : null;
    if (r.status !== 200 || !accounts) return status('coinbase-advanced-trade-sandbox', 'coinbase', 'UNREACHABLE', false, `Unexpected HTTP ${r.status} from the Advanced Trade sandbox.`, { httpStatus: r.status }, null, now());
    const balances = accounts.map((a: any) => `${a?.currency}:${a?.available_balance?.value}`).filter(Boolean).slice(0, 8);
    return status('coinbase-advanced-trade-sandbox', 'coinbase', 'VENDOR_STATIC_MOCK', true,
      `Advanced Trade sandbox answered unauthenticated with ${accounts.length} static canned accounts (${balances.join(', ')}). These are vendor mock responses — no state changes, fills or balances reflect a real account; this proves request plumbing only.`,
      { accountCount: accounts.length, staticSamples: balances },
      'Real Advanced Trade access requires an owner-created API key (CDP); sandbox order endpoints return canned data, not a test-cycle.', now());
  } catch (error) {
    return status('coinbase-advanced-trade-sandbox', 'coinbase', 'UNREACHABLE', false, `Advanced Trade sandbox probe failed (${error instanceof SandboxProbeFault ? error.code : 'TRANSPORT'}).`, null, null, now());
  }
}

/** OANDA v20 PRACTICE — auth boundary verification. An unauthenticated GET
 * must return 401; that IS the proof that a personal access token (owner-
 * generated at oanda.com) is mandatory. Nothing here reads or uses tokens. */
export async function probeOandaPractice(options: SandboxProbeOptions = {}): Promise<SandboxEnvironmentStatus> {
  const http = options.fetch ?? fetch, now = options.now ?? Date.now;
  try {
    const r = await boundedJson(http, 'https://api-fxpractice.oanda.com/v3/accounts');
    if (r.status === 401 || r.status === 403) {
      return status('oanda-practice', 'oanda', 'REQUIRES_OWNER', true,
        `fxTrade Practice endpoint reachable but correctly refuses unauthenticated access (HTTP ${r.status}: ${typeof r.body?.errorMessage === 'string' ? r.body.errorMessage : 'authorization required'}). The auth boundary is real — a practice account + personal access token is the only path.`,
        { httpStatus: r.status },
        'Owner registers a free fxTrade Practice account at oanda.com and generates a personal access token in the account HUB (My Services → Manage API Access).', now());
    }
    if (r.status === 200) {
      return status('oanda-practice', 'oanda', 'UNREACHABLE', false, 'Unexpected 200 without credentials — auth boundary did not hold; refusing to treat this as verified.', { httpStatus: r.status }, null, now());
    }
    return status('oanda-practice', 'oanda', 'UNREACHABLE', false, `Unexpected HTTP ${r.status} from fxTrade Practice.`, { httpStatus: r.status }, null, now());
  } catch (error) {
    return status('oanda-practice', 'oanda', 'UNREACHABLE', false, `fxTrade Practice probe failed (${error instanceof SandboxProbeFault ? error.code : 'TRANSPORT'}).`, null, null, now());
  }
}

/** IBKR — no public or self-serve sandbox exists. Every supported API path
 * (Client Portal Gateway, TWS socket, Web API OAuth incl. paper accounts)
 * requires an owner-authenticated session. Recorded statically from vendor
 * documentation — there is nothing safe to probe remotely. */
export function ibkrOfficialEnvironment(now = Date.now): SandboxEnvironmentStatus {
  return status('ibkr-official', 'interactive-brokers', 'REQUIRES_OWNER', false,
    'IBKR offers no unauthenticated API surface. TWS/IB Gateway socket, Client Portal Gateway and the Web API (OAuth 2.0) all require the owner to install the official gateway and sign in — paper accounts included. Local port presence detection (the existing check) is the deepest safe proof available.',
    null,
    'Owner installs and signs into IB Gateway / TWS / Client Portal Gateway; paper trading additionally needs the paper username from Client Portal Settings.', now());
}

/** Sequential probe set — one request at a time, matching the resource
 * policy. Each probe fails closed into an honest UNREACHABLE row. */
export async function officialEnvironmentStatus(options: SandboxProbeOptions = {}): Promise<SandboxEnvironmentStatus[]> {
  const rows: SandboxEnvironmentStatus[] = [];
  rows.push(await probeKrakenFuturesDemo(options));
  rows.push(await probeKrakenFuturesPublic(options));
  rows.push(await probeCoinbaseExchangeSandbox(options));
  rows.push(await probeCoinbaseAdvancedTradeSandbox(options));
  rows.push(await probeOandaPractice(options));
  rows.push(ibkrOfficialEnvironment(options.now ?? Date.now));
  return rows;
}

/** Sanity check used by tests: a futures mark price parses as a decimal. */
export const validMark = (v: unknown) => typeof v === 'string' && decimal(v) > 0n;
