// Mux Capability & Assistance layer — Mux-native SAFE UTILITIES (V1).
// Bounded host-side capabilities any restricted role may use through the
// capability resolver instead of forbidden terminal/shell. This is NOT a
// general shell: every utility is a fixed-shape function with typed argument
// validation, bounded output and structured results.
//
//   public-http-read   — SSRF-hardened GET/HEAD of public HTTP/HTTPS only
//   json-parse         — bounded JSON parse + dot-path select (no eval)
//   deterministic-math — fixed-op statistics over number lists (no eval)
//
// IR-01/02/03/14: public-http-read is ONE coherent transport, not a regex
// pile — URL policy → DNS normalization/pinning → connection bound to a
// validated address (Host/SNI/cert stay on the original hostname) → every
// redirect re-runs the whole guard incl. workspace allowHosts → one absolute
// deadline across all hops → streaming byte cap per response → redirect
// bodies destroyed, never drained.
import { request as httpRequest, type IncomingMessage } from 'node:http';
import { request as httpsRequest } from 'node:https';
import { lookup } from 'node:dns/promises';
import { isIP } from 'node:net';
import { MUXBOT_LIMITS } from '../../muxbot/contracts.js';
import { hostPolicy, hostPermitted, type HostPolicy } from './host-policy.js';
import { nativeInputError } from './native-input.js';

export interface MuxNativeResult {
  readonly ok: boolean;
  readonly error?: string;
  readonly [k: string]: unknown;
}

/** Host-side policy handed to a native utility per call — resolved fresh at
 * every capability entry point (IR-03): workspace allowHosts ∩ the
 * assistance scope's network narrowing when the caller is a helper. */
export interface MuxNativePolicy {
  readonly allowHosts?: readonly string[];
  readonly hostPolicy?: HostPolicy;
}

export type MuxNativeExecutor = (args: Record<string, unknown>, policy?: MuxNativePolicy) => Promise<MuxNativeResult> | MuxNativeResult;

// ── IP normalization + special-use ranges (IR-01) ───────────────────────────

/** Parse a numeric IPv6 literal to 16 bytes — full expansion, embedded-IPv4
 * tails, optional %zone suffix (the zone is never a public-network signal).
 * Returns null on any malformed input — never a partial guess. */
export function parseIpv6Bytes(input: string): number[] | null {
  let s = input.trim().toLowerCase();
  const zone = s.indexOf('%');
  if (zone >= 0) s = s.slice(0, zone);
  if (s === '' || s.length > 45) return null;
  let tail: number[] = [];
  const v4 = /(?:^|:)(\d{1,3}(?:\.\d{1,3}){3})$/.exec(s);
  if (v4 !== null) {
    const parts = v4[1]!.split('.').map(Number);
    if (parts.some((n) => n > 255)) return null;
    tail = [(parts[0]! << 8) | parts[1]!, (parts[2]! << 8) | parts[3]!];
    s = s.slice(0, s.length - v4m_len(v4));
    if (s.endsWith(':') && !s.endsWith('::')) s = s.slice(0, -1);
  }
  const halves = s.split('::');
  if (halves.length > 2) return null;
  const side = (t: string): number[] | null => {
    if (t === '') return [];
    const out: number[] = [];
    for (const g of t.split(':')) {
      if (!/^[0-9a-f]{1,4}$/.test(g)) return null;
      out.push(parseInt(g, 16));
    }
    return out;
  };
  const left = side(halves[0]!);
  const right = halves.length === 2 ? side(halves[1]!) : null;
  if (left === null || (halves.length === 2 && right === null)) return null;
  const groups = right === null ? [...left, ...tail] : [...left, ...right, ...tail];
  if (right === null) {
    if (groups.length !== 8) return null;
  } else {
    if (groups.length > 8) return null;
    groups.splice(left.length, 0, ...new Array<number>(8 - groups.length).fill(0));
  }
  const bytes: number[] = [];
  for (const g of groups) bytes.push(g >> 8, g & 0xff);
  return bytes;
  function v4m_len(m: RegExpExecArray): number {
    return m[1]!.length + (m[0].startsWith(':') ? 1 : 0);
  }
}

/** Parse a dotted-quad IPv4 literal to 4 bytes (all-numeric strict). */
function parseIpv4Bytes(ip: string): number[] | null {
  const p = ip.split('.').map(Number);
  if (p.length !== 4 || p.some((n) => !Number.isInteger(n) || n < 0 || n > 255)) return null;
  if (!/^\d+\.\d+\.\d+\.\d+$/.test(ip)) return null;
  return p;
}

function prefix(bytes: number[], base: number[], bits: number): boolean {
  const full = Math.floor(bits / 8);
  for (let i = 0; i < full; i++) if (bytes[i] !== base[i]) return false;
  const rem = bits % 8;
  if (rem === 0) return true;
  const mask = (0xff << (8 - rem)) & 0xff;
  return (bytes[full]! & mask) === (base[full]! & mask);
}

/** RFC1918 / loopback / link-local / CGNAT / multicast / doc / special-use
 * IPv4 — byte-checked, never regexed. */
export function isPublicIpv4(ip: string): boolean {
  const p = parseIpv4Bytes(ip);
  if (p === null) return false;
  const [a, b] = p;
  if (a === 0 || a === 10 || a === 127) return false;
  if (a === 169 && b === 254) return false; // link-local incl. cloud metadata
  if (a === 172 && b >= 16 && b <= 31) return false;
  if (a === 192 && b === 168) return false;
  if (a === 192 && b === 0 && (p[2] === 0 || p[2] === 2)) return false; // protocol-assignments + TEST-NET-1
  if (a === 192 && b === 88 && p[2] === 99) return false; // 6to4 relay anycast
  if (a === 198 && (b === 18 || b === 19)) return false; // benchmarking
  if (a === 198 && b === 51 && p[2] === 100) return false; // TEST-NET-2
  if (a === 203 && b === 0 && p[2] === 113) return false; // TEST-NET-3
  if (a === 100 && b >= 64 && b <= 127) return false; // CGNAT
  if (a >= 224) return false; // multicast/reserved/broadcast
  return true;
}

/** IPv6 publicity law: the parsed 16 bytes are classified by range table —
 * IPv4-embedded forms (mapped/compat/NAT64) defer to the IPv4 policy;
 * tunneling/special-use prefixes deny outright; only global unicast
 * (2000::/3) minus the special blocks survives. */
export function isPublicIpv6(ip: string): boolean {
  const b = parseIpv6Bytes(ip);
  if (b === null) return false;
  const zero = (n: number) => b.slice(0, n).every((x) => x === 0);
  // IPv4-embedded forms — validate the embedded v4 tail.
  if (zero(10) && b[10] === 0xff && b[11] === 0xff) return isPublicIpv4(b.slice(12).join('.')); // ::ffff/96 mapped
  if (zero(11)) return isPublicIpv4(b.slice(12).join('.')); // ::/96 compat (covers :: and ::1 through the v4 law)
  if (prefix(b, [0x64, 0xff, 0x9b], 24) && b[3] === 0) {
    // 64:ff9b::/96 well-known NAT64 — embedded v4 in the last 32 bits;
    // 64:ff9b:1::/48 local-use — denied outright.
    if (b[4] === 0 && b[5] === 0 && b[6] === 0 && b[7] === 0 && b[8] === 0 && b[9] === 0 && b[10] === 0 && b[11] === 0) return isPublicIpv4(b.slice(12).join('.'));
    return false;
  }
  if (b[0] === 0) return false; // remaining ::/8 (unspecified/loopback residue)
  if (prefix(b, [0x20, 0x01], 23)) return false; // 2001::/23 — IETF protocol-assignments special block (Teredo/benchmark/AMT/ORCHID)
  if (prefix(b, [0x20, 0x01, 0x0d, 0xb8], 32)) return false; // 2001:db8::/32 — documentation, never routable
  if (prefix(b, [0x20, 0x02], 16)) return false; // 6to4 tunneling
  if (prefix(b, [0x3f], 4) && (b[1] & 0xf0) === 0xf0) return false; // 3ff0::/12 — documentation ranges (incl. 3fff::/20)
  if (prefix(b, [0x5f, 0x00], 16)) return false; // SRv6 special-use
  if (prefix(b, [0xfc], 7)) return false; // fc00::/7 unique-local
  if (b[0] === 0xfe && (b[1]! & 0xc0) === 0x80) return false; // fe80::/10 link-local
  if (b[0] === 0xff) return false; // ff00::/8 multicast
  if (!prefix(b, [0x20], 3)) return false; // only 2000::/3 is global unicast
  return true;
}

/** Canonical equality for two literal addresses (normalized forms). */
function ipEqual(a: string, b: string): boolean {
  const pa = ipBytes(a);
  const pb = ipBytes(b);
  if (pa === null || pb === null || pa.length !== pb.length) return a === b;
  return pa.every((x, i) => x === pb[i]);
}

/** Parse ANY literal (v4 or v6, brackets/zone tolerated) to bytes. */
export function ipBytes(ip: string): number[] | null {
  const s = ip.trim().toLowerCase().replace(/^\[|\]$/g, '');
  const v4 = parseIpv4Bytes(s);
  if (v4 !== null) return v4;
  return parseIpv6Bytes(s);
}

export function isPublicIp(ip: string): boolean {
  const s = ip.trim().toLowerCase().replace(/^\[|\]$/g, '');
  const v4 = parseIpv4Bytes(s);
  if (v4 !== null) return isPublicIpv4(s);
  const v6 = parseIpv6Bytes(s);
  return v6 !== null && isPublicIpv6(s);
}

/** Hostname literals that must never resolve outbound. */
const DENIED_HOSTS = new Set(['localhost', 'metadata.google.internal', 'instance-data', 'metadata']);

function hostAllowed(policy: MuxNativePolicy | undefined, host: string): boolean {
  return hostPermitted(policy?.hostPolicy ?? hostPolicy(policy?.allowHosts), host);
}

/** A validated, DNS-PINNED target: the URL policy + workspace allowHosts ran,
 * and `pins` holds the exact validated addresses a connection may land on. */
export interface ResolvedTarget {
  readonly url: URL;
  readonly host: string;
  readonly pins: readonly { address: string; family: 4 | 6 }[];
}

/** Transport seam — the real transport is `pinnedHop`; tests inject a stub
 * so redirect/rebinding adversaries run deterministically without sockets. */
export type PublicHttpHop = (
  target: ResolvedTarget,
  method: 'GET' | 'HEAD',
  deadline: number,
  signal?: AbortSignal,
) => Promise<{ res: IncomingMessage; connected: string }>;

function bounded<T>(promise: Promise<T>, signal: AbortSignal): Promise<T> {
  return new Promise((resolve, reject) => {
    const abort = () => reject(new Error('timeout'));
    if (signal.aborted) { reject(new Error('timeout')); return; }
    signal.addEventListener('abort', abort, { once: true });
    promise.then(resolve, reject).finally(() => signal.removeEventListener('abort', abort));
  });
}

async function resolvePublicTarget(raw: string, policy: MuxNativePolicy | undefined): Promise<ResolvedTarget> {
  let u: URL;
  try { u = new URL(raw); } catch { throw new Error('invalid-url'); }
  if (u.protocol !== 'http:' && u.protocol !== 'https:') throw new Error('unsupported-scheme');
  const host = u.hostname.toLowerCase();
  if (DENIED_HOSTS.has(host) || host.endsWith('.localhost') || host.endsWith('.internal') || host === '') throw new Error('denied-host');
  // IR-03: workspace allowHosts applies at EVERY hop — URL and literal alike.
  if (!hostAllowed(policy, host)) throw new Error('domain-not-allowed');
  const literal = host.startsWith('[') ? host.slice(1, -1) : host;
  if (isIP(literal) !== 0) {
    if (!isPublicIp(literal)) throw new Error('denied-address');
    return { url: u, host, pins: [{ address: literal, family: literal.includes(':') ? 6 : 4 }] };
  }
  const answers = await lookup(host, { all: true, verbatim: true }).catch(() => [] as { address: string; family: number }[]);
  if (answers.length === 0) throw new Error('dns-failed');
  // EVERY answer must be public — a split-horizon private answer kills the
  // target entirely (DNS-rebinding safe by construction).
  const normalized = answers.map((a) => {
    const s = a.address.toLowerCase().replace(/^\[|\]$/g, '');
    if (!isPublicIp(s)) throw new Error('denied-address');
    return { address: s, family: (s.includes(':') ? 6 : 4) as 4 | 6 };
  });
  return { url: u, host, pins: normalized };
}

// ── public-http-read ────────────────────────────────────────────────────────

/** One hop of the transport: connection pinned to the FIRST validated
 * address via a custom `lookup` (the socket never re-resolves the name —
 * IR-02), while Host/SNI/certificate validation still bind the original
 * hostname. `deadline` is shared across ALL hops (IR-14). */
export function pinnedHop(
  target: ResolvedTarget,
  method: 'GET' | 'HEAD',
  deadline: number,
  signal?: AbortSignal,
): Promise<{ res: IncomingMessage; connected: string }> {
  return new Promise((resolve, reject) => {
    const remaining = deadline - Date.now();
    if (remaining <= 0) { reject(new Error('timeout')); return; }
    const pin = target.pins[0]!;
    const options = {
      hostname: target.host.replace(/^\[|\]$/g, ''),
      port: target.url.port !== '' ? Number(target.url.port) : undefined,
      path: `${target.url.pathname}${target.url.search}`,
      method,
      // DNS PINNING: the resolver returns only the already-validated
      // address — the runtime cannot re-resolve to a rebound answer.
      lookup: ((_h: string, opts: { all?: boolean }, cb: (...args: unknown[]) => void) =>
        opts.all ? cb(null, [{ address: pin.address, family: pin.family }]) : cb(null, pin.address, pin.family)) as import('node:net').LookupFunction,
      // TLS SNI + certificate hostname stay bound to the ORIGINAL name.
      servername: target.url.protocol === 'https:' ? target.host.replace(/^\[|\]$/g, '') : undefined,
      headers: { Host: target.url.host, 'User-Agent': 'MuxBot/1.0 capability public-http-read', Accept: '*/*' },
      timeout: Math.max(1, remaining),
    };
    const req = target.url.protocol === 'https:' ? httpsRequest(options) : httpRequest(options);
    const abort = () => req.destroy(new Error('timeout'));
    const timer = setTimeout(abort, Math.max(1, remaining));
    signal?.addEventListener('abort', abort, { once: true });
    req.on('close', () => { clearTimeout(timer); signal?.removeEventListener('abort', abort); });
    req.on('timeout', () => req.destroy(new Error('timeout')));
    req.on('response', (res) => resolve({ res, connected: (res.socket.remoteAddress ?? '').toLowerCase().replace(/^\[|\]$/g, '') }));
    req.on('error', (e) => reject(e instanceof Error && e.message === 'timeout' ? e : new Error(e.message === 'socket hang up' ? 'connect-failed' : e.message.slice(0, 80))));
    if (signal?.aborted) abort(); else req.end();
  });
}

/** Bounded public GET/HEAD over the pinned transport. No ambient cookies or
 * authorization — fixed minimal headers on a fresh connection. Every hop
 * re-runs URL policy + DNS validation + pinning + workspace allowHosts; ONE
 * absolute deadline covers DNS, connect, redirects and body streaming;
 * redirect bodies are destroyed, never drained. */
export async function publicHttpRead(args: Record<string, unknown>, policy?: MuxNativePolicy, hop?: PublicHttpHop): Promise<MuxNativeResult> {
  const inputError = nativeInputError('public-http-read', args);
  if (inputError !== null) return { ok: false, error: inputError };
  const url = typeof args.url === 'string' ? args.url : '';
  const method = (typeof args.method === 'string' ? args.method : 'GET').toUpperCase();
  if (method !== 'GET' && method !== 'HEAD') return { ok: false, error: 'unsupported-method' };
  if (url === '' || url.length > 2048) return { ok: false, error: 'invalid-url' };
  const transport = hop ?? pinnedHop;
  const deadline = Date.now() + MUXBOT_LIMITS.publicHttpTimeoutMs;
  const started = Date.now();
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), Math.max(1, deadline - Date.now()));
  let activeResponse: IncomingMessage | undefined;
  controller.signal.addEventListener('abort', () => activeResponse?.destroy(new Error('timeout')), { once: true });
  try {
    let target = await bounded(resolvePublicTarget(url, policy), controller.signal);
    let redirects = 0;
    let res: IncomingMessage;
    let connected = '';
    for (;;) {
      if (!hostAllowed(policy, target.host)) throw new Error('domain-not-allowed');
      if (controller.signal.aborted) throw new Error('timeout');
      const pendingHop = transport(target, method, deadline, controller.signal);
      void pendingHop.then((late) => { if (controller.signal.aborted) late.res.destroy(); }, () => {});
      const hopResult = await bounded(pendingHop, controller.signal);
      res = hopResult.res;
      activeResponse = res;
      connected = hopResult.connected;
      // TRANSPORT-BOUNDARY ASSERTION (IR-02): the connected address must be
      // one of the validated pins — enforced at the transport seam so even
      // an injected/alternate transport cannot launder a rebound address.
      if (connected === '' || !target.pins.some((p) => ipEqual(p.address, connected))) {
        res.destroy();
        throw new Error('ip-mismatch');
      }
      // IR-14: a hop that resolves AFTER the shared deadline still dies —
      // the budget never resets, it only shrinks.
      if (deadline - Date.now() <= 0) { res.destroy(); throw new Error('timeout'); }
      if (![301, 302, 303, 307, 308].includes(res.statusCode ?? 0)) break;
      const loc = typeof res.headers.location === 'string' ? res.headers.location : null;
      res.destroy(); // redirect body is CANCELLED, never drained (IR-14)
      if (loc === null || ++redirects > MUXBOT_LIMITS.publicHttpRedirects) return { ok: false, error: 'redirect-limit', connectedAddress: connected };
      if (deadline - Date.now() <= 0) return { ok: false, error: 'timeout' };
      target = await bounded(resolvePublicTarget(new URL(loc, target.url).toString(), policy), controller.signal);
    }
    const contentType = typeof res.headers['content-type'] === 'string' ? res.headers['content-type'] : null;
    let bytes = 0;
    let truncated = false;
    const chunks: Buffer[] = [];
    if (method !== 'HEAD') {
      await new Promise<void>((resolve, reject) => {
        let timedOut = false;
        const timer = setTimeout(() => { timedOut = true; res.destroy(new Error('timeout')); }, Math.max(1, deadline - Date.now()));
        res.on('data', (chunk: Buffer) => {
          bytes += chunk.byteLength;
          if (bytes > MUXBOT_LIMITS.publicHttpBody) {
            truncated = true;
            chunks.push(chunk.subarray(0, MUXBOT_LIMITS.publicHttpBody - (bytes - chunk.byteLength)));
            res.destroy();
            return;
          }
          chunks.push(chunk);
        });
        res.on('end', () => { clearTimeout(timer); resolve(); });
        // A 'close' that was CAUSED by the shared deadline is a timeout,
        // never a clean end — the body is not silently partial.
        res.on('close', () => { clearTimeout(timer); if (timedOut) reject(new Error('timeout')); else resolve(); });
        res.on('error', (e) => { clearTimeout(timer); reject(e); });
      });
    } else {
      res.destroy();
    }
    return {
      ok: true, status: res.statusCode ?? 0, statusText: res.statusMessage ?? '', finalUrl: target.url.toString(),
      contentType, bytes, truncated, redirects, elapsedMs: Date.now() - started,
      connectedAddress: connected,
      body: Buffer.concat(chunks).toString('utf8'),
    };
  } catch (e) {
    const msg = e instanceof Error ? e.message : 'failed';
    return { ok: false, error: msg === 'socket hang up' ? 'connect-failed' : msg.slice(0, 80) };
  } finally {
    clearTimeout(timer);
    activeResponse?.destroy();
  }
}

// ── json-parse ──────────────────────────────────────────────────────────────

/** Bounded JSON.parse + optional safe dot-path select (`a.b[0].c`). No eval,
 * no prototype keys. Typed input law (IR-15): the operand text is validated,
 * never silently truncated. */
export function muxJsonParse(args: Record<string, unknown>): MuxNativeResult {
  const inputError = nativeInputError('json-parse', args);
  if (inputError !== null) return { ok: false, error: inputError };
  const text = typeof args.text === 'string' ? args.text : '';
  if (text === '' || text.length > MUXBOT_LIMITS.nativeJsonTextBytes) return { ok: false, error: text === '' ? 'empty-input' : 'input-too-large' };
  let doc: unknown;
  try { doc = JSON.parse(text); } catch (e) { return { ok: false, error: `parse-error: ${e instanceof Error ? e.message : 'invalid'}` }; }
  const select = typeof args.select === 'string' ? args.select.trim() : '';
  if (select !== '') {
    if (select.length > 512 || /__proto__|constructor|prototype/.test(select)) return { ok: false, error: 'invalid-select' };
    let cur: unknown = doc;
    for (const m of select.match(/[A-Za-z_$][\w$]*|\[\d+\]/g) ?? []) {
      // Keep large indices exact; Number() can round to a different JSON
      // property. Leading zeros preserve the existing index semantics.
      const key = m.startsWith('[') ? m.slice(1, -1).replace(/^0+(?=\d)/, '') : m;
      cur = (typeof cur === 'object' && cur !== null && Object.hasOwn(cur, key) ? (cur as Record<string, unknown>)[key] : undefined);
      if (cur === undefined) return { ok: false, error: 'select-miss' };
    }
    doc = cur;
  }
  // JSON.parse accepts magnitudes outside the host's finite number range.
  // Reject them instead of serializing a different value (Infinity -> null).
  let nonFinite = false;
  const out = JSON.stringify(doc, (_key, value: unknown) => {
    if (typeof value === 'number' && !Number.isFinite(value)) nonFinite = true;
    return value;
  }) ?? 'null';
  if (nonFinite) return { ok: false, error: 'non-finite-result' };
  if (out.length > MUXBOT_LIMITS.artifactBytes) return { ok: false, error: 'output-too-large' };
  return { ok: true, value: doc, output: out };
}

// ── deterministic-math ──────────────────────────────────────────────────────

const MATH_OPS = ['sum', 'mean', 'min', 'max', 'range', 'stdev', 'pct_change', 'sma', 'median', 'count'] as const;

/** Fixed-operation statistics over a bounded number list. No arbitrary code.
 * IR-15: operand integrity — EVERY valid operand is used; over-capacity is an
 * explicit `too-many-values` rejection, never a silent slice. `n` reports the
 * exact validated operand count. */
export function deterministicMath(args: Record<string, unknown>): MuxNativeResult {
  const inputError = nativeInputError('deterministic-math', args);
  if (inputError !== null) return { ok: false, error: inputError };
  const op = typeof args.op === 'string' ? args.op : '';
  if (!(MATH_OPS as readonly string[]).includes(op)) return { ok: false, error: `unsupported-op: ${op}` };
  if (!Array.isArray(args.values)) return { ok: false, error: 'invalid-values' };
  const raw = args.values as unknown[];
  if (raw.length > MUXBOT_LIMITS.nativeMathMaxValues) return { ok: false, error: `too-many-values: ${raw.length} > ${MUXBOT_LIMITS.nativeMathMaxValues}` };
  if (raw.length === 0 || raw.some((v) => typeof v !== 'number' || !Number.isFinite(v))) return { ok: false, error: 'invalid-values' };
  const v = raw as number[];
  const sorted = [...v].sort((a, b) => a - b);
  const sum = v.reduce((a, b) => a + b, 0);
  const mean = sum / v.length;
  let value: number | number[];
  switch (op) {
    case 'sum': value = sum; break;
    case 'count': value = v.length; break;
    case 'mean': value = mean; break;
    case 'min': value = sorted[0]!; break;
    case 'max': value = sorted[v.length - 1]!; break;
    case 'range': value = sorted[v.length - 1]! - sorted[0]!; break;
    case 'median': value = v.length % 2 === 1 ? sorted[(v.length - 1) / 2]! : (sorted[v.length / 2 - 1]! + sorted[v.length / 2]!) / 2; break;
    case 'stdev': value = Math.sqrt(v.reduce((a, b) => a + (b - mean) ** 2, 0) / v.length); break;
    case 'pct_change': value = v.length < 2 || v[0] === 0 ? NaN : ((v[v.length - 1]! - v[0]!) / Math.abs(v[0]!)) * 100; break;
    case 'sma': {
      const w = typeof args.window === 'number' && Number.isInteger(args.window) ? args.window : 0;
      if (w < 1 || w > v.length) return { ok: false, error: 'invalid-window' };
      value = v.slice(-w).reduce((a, b) => a + b, 0) / w;
      break;
    }
    default: return { ok: false, error: 'unsupported-op' };
  }
  // Finite operands can still overflow. JSON would silently serialize
  // NaN/Infinity as null, falsely turning a failed calculation into evidence.
  if (!Number.isFinite(value)) return { ok: false, error: 'non-finite-result' };
  return { ok: true, op, n: v.length, value };
}

// ── registry ────────────────────────────────────────────────────────────────

/** The Mux-native safe-utility registry — host-owned capabilities. */
export const MUX_NATIVE_UTILITIES: Readonly<Record<string, MuxNativeExecutor>> = {
  'public-http-read': publicHttpRead,
  'json-parse': muxJsonParse,
  'deterministic-math': deterministicMath,
};
