// Personal web capability — explicit host tools, never shell.
// web_search: bounded public web search over HTTPS (DuckDuckGo HTML
// endpoint, no key, parsed result metadata — title/url/snippet).
// web_fetch: bounded public-page GET — HTTPS only, no credentials in URL,
// private/loopback/link-local refused by construction, byte-capped,
// redirect-manual, HTML→text. Both produce source metadata for the model
// and a receipt for the turn. No secrets ever enter a request.
//
// Destination authorization is enforced at TWO layers, not just the URL
// string: (1) lexical URL policy — https only, no creds, no private/local
// literals or hostnames; (2) DNS resolution — every hostname is resolved
// up front and ALL candidate addresses must be public; mixed answers fail
// closed. The connection is then PINNED: the dial-time `lookup` handed to
// the socket returns only the already-validated addresses and never
// performs a fresh resolution, so the request cannot rebind to a
// forbidden destination after validation. Every redirect hop repeats the
// full validate → resolve → pin sequence before connecting.

import { lookup as dnsLookup } from 'node:dns/promises';
import { request as httpsRequest } from 'node:https';
import { Readable } from 'node:stream';
import type { PersonalWebFetchResult, PersonalWebSearchResult, PersonalWebTools } from './capabilities.js';
import { PersonalCapabilityError } from './capabilities.js';

const SEARCH_URL = 'https://html.duckduckgo.com/html/';
const TIMEOUT_MS = 15_000;
const SEARCH_MAX_BYTES = 160 * 1024;
const FETCH_MAX_BYTES = 240 * 1024;
const MAX_RESULTS = 10;
const TEXT_MAX_CHARS = 48 * 1024;
const MAX_REDIRECTS = 3;

const UA = 'MuxCode-Personal/1.0 (+https://localhost; bounded web capability)';

/** Dial-time resolver shape used by node:http/node:https `lookup`. */
export type PersonalWebLookup = (
  hostname: string,
  options: { all?: boolean; family?: number; hints?: number },
  callback: (err: NodeJS.ErrnoException | null, address?: string | { address: string; family: number }[], family?: number) => void,
) => void;

export interface PersonalWebRequestOpts {
  readonly signal: AbortSignal;
  readonly timeoutMs: number;
  readonly headers: Record<string, string>;
  /** Pinned resolver: returns ONLY the already-validated destination
   * addresses for this request. The socket cannot reach any address that
   * did not pass `isPrivateAddress` validation — no fresh DNS at dial. */
  readonly lookup: PersonalWebLookup;
}

/** Transport seam: performs one GET and resolves to a fetch-style Response.
 * The default implementation binds the socket to `opts.lookup` so only the
 * validated addresses are reachable. */
export type PersonalWebRequest = (url: URL, opts: PersonalWebRequestOpts) => Promise<Response>;

/** Resolver seam: returns ALL candidate addresses for a hostname. */
export type PersonalWebResolve = (hostname: string) => Promise<readonly string[]>;

export interface PersonalWebDeps {
  readonly requestImpl?: PersonalWebRequest;
  readonly resolveImpl?: PersonalWebResolve;
  /** Per-request bound (default 15s) — injectable for deterministic tests. */
  readonly timeoutMs?: number;
}

async function boundedText(res: Response, cap: number): Promise<string> {
  if (!res.body) return '';
  const reader = res.body.getReader();
  const chunks: Uint8Array[] = [];
  let bytes = 0;
  try {
    for (;;) {
      const next = await reader.read();
      if (next.done) break;
      bytes += next.value.byteLength;
      if (bytes > cap) {
        await reader.cancel().catch(() => undefined);
        break;
      }
      chunks.push(next.value);
    }
    return Buffer.concat(chunks).toString('utf8');
  } finally {
    reader.releaseLock();
  }
}

/** Strict dotted-quad IPv4 check → true when the address is NOT safely
 * public (private, loopback, link-local, CGNAT, multicast, reserved, or
 * unparseable — unparseable fails closed). */
function isPrivateV4(s: string): boolean {
  const m = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/.exec(s);
  if (m === null) return true;
  const [a, b, c, d] = [Number(m[1]), Number(m[2]), Number(m[3]), Number(m[4])];
  if (a > 255 || b > 255 || c > 255 || d > 255) return true;
  return (
    a === 0 || a === 10 || a === 127 ||
    (a === 100 && b >= 64 && b <= 127) ||           // 100.64.0.0/10 CGNAT
    (a === 169 && b === 254) ||                     // link-local / metadata
    (a === 172 && b >= 16 && b <= 31) ||
    (a === 192 && b === 0) ||                       // 192.0.0.0/24 IANA
    (a === 192 && b === 168) ||
    (a === 198 && (b === 18 || b === 19)) ||        // benchmarking
    a >= 224                                        // multicast + reserved
  );
}

/** Expand an IPv6 string to 8 hextets; null when unparseable. A trailing
 * dotted-quad (`::ffff:1.2.3.4`) is converted into its two hextets. */
function expand6(s: string): number[] | null {
  let v6 = s;
  const quad = /(\d{1,3}\.\d{1,3}\.\d{1,3}\.\d{1,3})$/.exec(v6);
  if (quad !== null) {
    const parts = quad[1]!.split('.').map(Number);
    if (parts.some((p) => p > 255)) return null;
    const hi = (parts[0]! << 8) | parts[1]!;
    const lo = (parts[2]! << 8) | parts[3]!;
    v6 = s.slice(0, s.length - quad[1]!.length) + hi.toString(16) + ':' + lo.toString(16);
  }
  if (!/^[0-9a-f:]+$/.test(v6)) return null;
  const halves = v6.split('::');
  if (halves.length > 2) return null;
  const left = halves[0] === '' || halves[0] === undefined ? [] : halves[0].split(':');
  const right = halves.length === 2 ? (halves[1] === '' ? [] : halves[1]!.split(':')) : [];
  if (halves.length === 1 && left.length !== 8) return null;
  const fill = 8 - left.length - right.length;
  if (fill < 0) return null;
  const parts = [...left, ...(halves.length === 2 ? Array<string>(fill).fill('0') : []), ...right];
  if (parts.length !== 8 || parts.some((p) => p === '' || p.length > 4)) return null;
  return parts.map((p) => parseInt(p, 16));
}

/** IPv6 → true when NOT safely public. */
function isPrivateV6(s: string): boolean {
  const h = expand6(s);
  if (h === null) return true; // unparseable fails closed
  if (h.every((v) => v === 0)) return true;                       // :: unspecified
  if (h.slice(0, 7).every((v) => v === 0) && h[7] === 1) return true; // ::1 loopback
  if ((h[0]! & 0xff00) === 0xff00) return true;                   // ff00::/8 multicast
  if ((h[0]! & 0xffc0) === 0xfe80) return true;                   // fe80::/10 link-local
  if ((h[0]! & 0xffc0) === 0xfec0) return true;                   // fec0::/10 site-local
  if ((h[0]! & 0xfe00) === 0xfc00) return true;                   // fc00::/7 ULA
  // ::ffff:a.b.c.d IPv4-mapped — the embedded v4 decides.
  if (h[5] === 0xffff && h.slice(0, 5).every((v) => v === 0)) {
    return isPrivateV4(`${h[6]! >> 8}.${h[6]! & 0xff}.${h[7]! >> 8}.${h[7]! & 0xff}`);
  }
  // ::a.b.c.d IPv4-compatible (deprecated) — same rule.
  if (h[6] !== undefined && h.slice(0, 6).every((v) => v === 0)) {
    return isPrivateV4(`${h[6]! >> 8}.${h[6]! & 0xff}.${h[7]! >> 8}.${h[7]! & 0xff}`);
  }
  if (h[0] === 0x2001 && h[1] === 0) return true;                 // 2001::/32 Teredo — tunnels local space
  if (h[0] === 0x2002) {                                          // 2002::/16 6to4 embeds a v4
    return isPrivateV4(`${h[1]! >> 8}.${h[1]! & 0xff}.${h[2]! >> 8}.${h[2]! & 0xff}`);
  }
  if (h[0] === 0x64 && h[1] === 0xff9b && h[2] === 0 && h[3] === 0 && h[4] === 0) {
    return isPrivateV4(`${h[6]! >> 8}.${h[6]! & 0xff}.${h[7]! >> 8}.${h[7]! & 0xff}`); // NAT64 WKP
  }
  return false;
}

/** Any resolved address that is not safely public → true. Brackets and
 * zone ids are stripped; unparseable addresses fail closed. */
export function isPrivateAddress(raw: string): boolean {
  let s = String(raw).trim().toLowerCase();
  const zone = s.indexOf('%');
  if (zone >= 0) s = s.slice(0, zone);
  if (s.startsWith('[') && s.endsWith(']')) s = s.slice(1, -1);
  return s.includes(':') ? isPrivateV6(s) : isPrivateV4(s);
}

/** Private/loopback/link-local/host-local targets are refused — the web
 * lane reaches the public internet only, never the user's LAN. */
function assertPublicUrl(raw: string): URL {
  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    throw new PersonalCapabilityError('WEB_URL_DENIED', 'That URL is not valid.');
  }
  if (url.protocol !== 'https:') throw new PersonalCapabilityError('WEB_URL_DENIED', 'Only https:// pages can be fetched.');
  if (url.username !== '' || url.password !== '') throw new PersonalCapabilityError('WEB_URL_DENIED', 'URLs with embedded credentials are refused.');
  const host = url.hostname.toLowerCase().replace(/\.$/, '');
  if (
    host === 'localhost' || host === '' || host.endsWith('.local') || host.endsWith('.internal') ||
    host.endsWith('.lan') || host.endsWith('.home') || host.endsWith('.corp')
  )
    throw new PersonalCapabilityError('WEB_URL_DENIED', 'Local-network addresses are not reachable from this tool.');
  const ip = /^(\d+)\.(\d+)\.(\d+)\.(\d+)$/.exec(host);
  if (ip !== null && isPrivateV4(host)) {
    throw new PersonalCapabilityError('WEB_URL_DENIED', 'Private-network addresses are not reachable from this tool.');
  }
  if (host === '::1' || host.startsWith('[')) throw new PersonalCapabilityError('WEB_URL_DENIED', 'IP-literal hosts are not reachable from this tool.');
  return url;
}

/** Resolve a hostname and require EVERY candidate address to be public.
 * A single private/local answer poisons the whole result — DNS resolvers
 * may hand clients different entries from the same answer set, so partial
 * filtering is not sufficient; mixed results fail closed. */
async function resolvePublicAddresses(host: string, resolveImpl: PersonalWebResolve): Promise<readonly string[]> {
  let addrs: readonly string[];
  try {
    addrs = await resolveImpl(host);
  } catch {
    throw new PersonalCapabilityError('WEB_DNS_FAILED', 'The host could not be resolved.');
  }
  const clean = [...new Set(addrs.map((a) => String(a)))];
  if (clean.length === 0) throw new PersonalCapabilityError('WEB_DNS_FAILED', 'The host could not be resolved.');
  if (clean.some(isPrivateAddress)) {
    throw new PersonalCapabilityError('WEB_URL_DENIED', 'That host resolves to a local or private address and is not reachable from this tool.');
  }
  return clean;
}

/** Connection pinning: the dial-time lookup returns ONLY the validated
 * addresses captured at authorization time. No fresh DNS happens when the
 * socket connects — validation and dialing cannot diverge (rebinding). */
function pinnedLookup(addresses: readonly string[]): PersonalWebLookup {
  const list = addresses.map((a) => ({ address: a, family: a.includes(':') ? 6 : 4 }));
  return (_hostname, opts, cb) => {
    if (opts !== null && typeof opts === 'object' && opts.all === true) cb(null, list.slice());
    else cb(null, list[0]!.address, list[0]!.family);
  };
}

/** Production transport: node:https GET where the socket's `lookup` is the
 * pinned resolver — the TLS connection can only reach a validated address.
 * TLS SNI/Host still use the real hostname. */
const nodeRequest: PersonalWebRequest = (url, opts) =>
  new Promise<Response>((resolvePromise, reject) => {
    const req = httpsRequest(
      url,
      {
        method: 'GET',
        headers: opts.headers,
        lookup: opts.lookup as never,
        timeout: opts.timeoutMs,
        signal: opts.signal,
        agent: false,
      },
      (res) => {
        const status = res.statusCode ?? 0;
        if (status < 200) {
          res.destroy();
          reject(new Error('WEB_BAD_STATUS'));
          return;
        }
        const headers = new Headers();
        for (const [k, v] of Object.entries(res.headers)) {
          if (v !== undefined) headers.set(k, Array.isArray(v) ? v.join(', ') : v);
        }
        resolvePromise(new Response(Readable.toWeb(res) as ReadableStream, { status, headers }));
      },
    );
    req.on('timeout', () => req.destroy(new Error('AbortError')));
    req.on('error', reject);
    req.end();
  });

const defaultResolve: PersonalWebResolve = async (host) =>
  (await dnsLookup(host, { all: true, verbatim: true })).map((a) => a.address);

const HTML_ACCEPT = 'text/html,application/xhtml+xml,text/plain';
const RAW_ACCEPT = 'application/rss+xml,application/atom+xml,application/xml,text/xml,application/json,text/plain,*/*';
const HTML_TYPES = /text\/html|application\/xhtml|text\/plain|application\/json/i;
const RAW_TYPES = /application\/(rss|atom)\+xml|[+\/]xml\b|application\/json|text\/(plain|html)|application\/xhtml/i;

async function httpsGet(deps: Required<PersonalWebDeps>, url: string, cap: number, hops = 0, accept = HTML_ACCEPT, typeOk = HTML_TYPES): Promise<string> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), deps.timeoutMs);
  try {
    // Layer 1: lexical policy. Layer 2: DNS validation. Layer 3 (inside
    // requestImpl): pinned dial to the validated addresses only.
    const checked = assertPublicUrl(url);
    const addresses = await resolvePublicAddresses(checked.hostname, deps.resolveImpl);
    const res = await deps.requestImpl(checked, {
      signal: controller.signal,
      timeoutMs: deps.timeoutMs,
      headers: { Accept: accept, 'User-Agent': UA },
      lookup: pinnedLookup(addresses),
    });
    if (res.status >= 300 && res.status < 400) {
      // Bounded same-origin https hops; EVERY hop re-runs the full
      // URL + DNS + pinning validation before a socket is opened.
      if (hops >= MAX_REDIRECTS) throw new PersonalCapabilityError('WEB_REDIRECT_DENIED', 'Too many redirects.');
      const next = res.headers.get('location');
      if (next === null) throw new PersonalCapabilityError('WEB_REDIRECT_DENIED', 'The page redirected to an unreachable location.');
      const target = new URL(next, checked);
      if (target.origin !== checked.origin) throw new PersonalCapabilityError('WEB_REDIRECT_DENIED', 'Cross-site redirects are not followed.');
      return await httpsGet(deps, target.toString(), cap, hops + 1, accept, typeOk);
    }
    if (!res.ok) throw new PersonalCapabilityError('WEB_HTTP_' + res.status, `The page returned HTTP ${res.status}.`, retryAfterMs(res.headers));
    const type = res.headers.get('content-type') ?? '';
    if (!typeOk.test(type))
      throw new PersonalCapabilityError('WEB_CONTENT_TYPE', 'That URL does not serve readable page content.');
    return await boundedText(res, cap);
  } catch (e) {
    if (e instanceof PersonalCapabilityError) throw e;
    if (e instanceof Error && (e.name === 'AbortError' || e.message === 'AbortError')) throw new PersonalCapabilityError('WEB_TIMEOUT', 'The request timed out.');
    throw new PersonalCapabilityError('WEB_REQUEST_FAILED', 'The page could not be reached.');
  } finally {
    clearTimeout(timer);
  }
}

/** Retry-After in milliseconds — seconds form only, bounded so a 5xx/429
 * can never park a turn; absent/malformed headers yield undefined. */
function retryAfterMs(headers: { get(name: string): string | null }): number | undefined {
  const raw = headers.get('retry-after');
  if (raw === null) return undefined;
  const secs = Number(raw.trim());
  if (!Number.isFinite(secs) || secs <= 0) return undefined;
  return Math.min(Math.round(secs * 1000), 30_000);
}

/** Parse the public search endpoint's HTML — result titles + outbound
 * targets (uddg param) + snippet text. Bounded regex over capped bytes. */
function parseResults(html: string): { title: string; url: string; snippet: string }[] {
  const out: { title: string; url: string; snippet: string }[] = [];
  const blocks = html.split(/<div[^>]*class="[^"]*result results_links[^"]*"/i).slice(1);
  for (const block of blocks) {
    if (out.length >= MAX_RESULTS) break;
    const a = /<a[^>]*class="[^"]*result__a[^"]*"[^>]*href="([^"]+)"[^>]*>([\s\S]*?)<\/a>/i.exec(block);
    if (a === null) continue;
    const href = decodeEntities(a[1]!);
    const uddg = /[?&]uddg=([^&]+)/.exec(href);
    const target = uddg !== null ? decodeURIComponent(uddg[1]!) : href;
    try {
      assertPublicUrl(target);
    } catch {
      continue;
    }
    const title = decodeEntities(a[2]!.replace(/<[^>]+>/g, '')).trim().slice(0, 200);
    const sn = /<a[^>]*class="[^"]*result__snippet[^"]*"[^>]*>([\s\S]*?)<\/a>|<div[^>]*class="[^"]*result__snippet[^"]*"[^>]*>([\s\S]*?)<\/div>/i.exec(block);
    const snippet = decodeEntities(((sn?.[1] ?? sn?.[2]) ?? '').replace(/<[^>]+>/g, '')).trim().slice(0, 300);
    out.push({ title: title === '' ? target : title, url: target.slice(0, 500), snippet });
  }
  return out;
}

export function decodeEntities(s: string): string {
  return s
    .replace(/&amp;/g, '&')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&#39;|&apos;/g, "'")
    .replace(/&#x27;/g, "'")
    .replace(/&#(\d+);/g, (_m, d) => {
      const n = Number(d);
      return n > 0 && n < 0x110000 ? String.fromCodePoint(n) : '';
    })
    .replace(/&nbsp;/g, ' ')
    .replace(/&[a-z]{2,10};/gi, ' ');
}

function stripHtml(html: string): string {
  return decodeEntities(
    html
      .replace(/<script[\s\S]*?<\/script\s*>/gi, ' ')
      .replace(/<style[\s\S]*?<\/style\s*>/gi, ' ')
      .replace(/<noscript[\s\S]*?<\/noscript\s*>/gi, ' ')
      .replace(/<!--[\s\S]*?-->/g, ' ')
      .replace(/<(?:br|\/p|\/div|\/li|\/tr|\/h[1-6]|\/section|\/article)\b[^>]*>/gi, '\n')
      .replace(/<[^>]+>/g, ' '),
  )
    .replace(/[ \t]+/g, ' ')
    .replace(/\n[ \t]+/g, '\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}

export function createPersonalWebTools(deps: PersonalWebDeps): PersonalWebTools {
  const transport: Required<PersonalWebDeps> = {
    requestImpl: deps.requestImpl ?? nodeRequest,
    resolveImpl: deps.resolveImpl ?? defaultResolve,
    timeoutMs: deps.timeoutMs ?? TIMEOUT_MS,
  };
  return {
    async search(query: string): Promise<PersonalWebSearchResult> {
      const q = query.trim().slice(0, 200);
      if (q.length === 0) throw new PersonalCapabilityError('WEB_EMPTY_QUERY', 'Tell me what to search for.');
      const url = `${SEARCH_URL}?q=${encodeURIComponent(q)}`;
      const html = await httpsGet(transport, url, SEARCH_MAX_BYTES);
      const results = parseResults(html);
      return { query: q, results };
    },
    async fetch(url: string): Promise<PersonalWebFetchResult> {
      const checked = assertPublicUrl(url);
      const html = await httpsGet(transport, checked.toString(), FETCH_MAX_BYTES);
      const titleMatch = /<title[^>]*>([\s\S]*?)<\/title>/i.exec(html);
      const title = titleMatch !== null ? decodeEntities(titleMatch[1]!.replace(/<[^>]+>/g, '')).trim().slice(0, 200) : null;
      const text = stripHtml(html).slice(0, TEXT_MAX_CHARS);
      return { url: checked.toString().slice(0, 2048), title, text, truncated: stripHtml(html).length > TEXT_MAX_CHARS };
    },
    async fetchRaw(url: string): Promise<PersonalWebFetchResult> {
      const checked = assertPublicUrl(url);
      const body = await httpsGet(transport, checked.toString(), FETCH_MAX_BYTES, 0, RAW_ACCEPT, RAW_TYPES);
      // Raw structured payload (XML/JSON) — never HTML-stripped. Title still
      // extracted when present; text is the bounded body for lane parsers.
      const titleMatch = /<title[^>]*>([\s\S]*?)<\/title>/i.exec(body);
      const title = titleMatch !== null ? decodeEntities(titleMatch[1]!.replace(/<[^>]+>/g, '')).trim().slice(0, 200) : null;
      return { url: checked.toString().slice(0, 2048), title, text: body.slice(0, TEXT_MAX_CHARS), truncated: body.length > TEXT_MAX_CHARS };
    },
  };
}
