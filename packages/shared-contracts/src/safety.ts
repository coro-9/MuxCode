// Redaction + link-allowlist + markdown-sanitize helpers shared by
// main-process logging and renderer display.

import { PLUGIN_CONNECTORS } from './plugin-connectors.js';

const SECRET_PATTERNS: RegExp[] = [
  /sk-[A-Za-z0-9-_]{8,}/g,
  /muse_[A-Za-z0-9-_]{8,}/gi,
  /bearer\s+[A-Za-z0-9\-._~+/=]{8,}/gi,
  /api[_-]?key\s*[:=]\s*['"]?[^\s'"]{6,}['"]?/gi,
  /[?&](token|code|secret)=[^&\s]{4,}/gi,
];

export function redactSecrets(text: string): string {
  let out = text;
  for (const re of SECRET_PATTERNS) {
    re.lastIndex = 0;
    out = out.replace(re, '[redacted]');
  }
  return out;
}

/** Redact Windows usernames/home segments from a path for logs. */
export function redactPath(rawPath: string): string {
  return rawPath
    .replace(/C:\\Users\\[^\\]+/gi, 'C:\\Users\\[user]')
    .replace(/\/home\/[^/]+/g, '/home/[user]');
}

// ── External-link allowlist (auth + account URLs only) ──────────────────────

const EXTERNAL_HOSTS = new Set([
  'github.com',
  'meta-models.github.io',
  'learn.microsoft.com',
  'www.electronjs.org',
  'nodejs.org',
  // Official Meta device-authorization host. Verified by executing the
  // official `muse login` (CLI 1.0.2): it prints
  // "Open this page to sign in:\n  https://auth.meta.com/oauth/device/?code=XXXX-XXXX".
  // Exact host, https-only; the device URL additionally passes the
  // domain-layer allowlist before the app opens it.
  'auth.meta.com',
  // Official Microsoft Entra device-login host: the devicecode endpoint
  // returns verification_uri https://microsoft.com/devicelogin. The URI is
  // additionally validated against the connector's expected verification
  // hosts before the app opens it.
  'microsoft.com',
  // Official GitLab device-authorization host (RFC 8628 on gitlab.com
  // 17.1+): /oauth/authorize_device returns verification_uri on gitlab.com.
  'gitlab.com',
  // Official Sentry device-authorization host used by the Sentry CLI:
  // /oauth/device/code/ returns verification_uri on sentry.io.
  'sentry.io',
]);

/** Auth/account hosts are registered here after discovery verification. */
const AUTH_HOSTS = new Set<string>();
// Plugin setup can open only the exact public registration pages already
// declared by the built-in connectors; this does not allow their whole hosts.
const PLUGIN_SETUP_URLS = new Set(PLUGIN_CONNECTORS.map(connector => new URL(connector.registrationUrl).href));

export function registerAuthHost(host: string): void {
  AUTH_HOSTS.add(host.toLowerCase());
}

export function isAllowedExternalUrl(raw: string): boolean {
  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    return false;
  }
  if (url.protocol !== 'https:') return false;
  if (PLUGIN_SETUP_URLS.has(url.href)) return true;
  const host = url.hostname.toLowerCase();
  if (EXTERNAL_HOSTS.has(host) || AUTH_HOSTS.has(host)) return true;
  // Allow subdomains of allowlisted roots (e.g. *.github.com is NOT allowed;
  // only exact + www variants explicitly added by discovery).
  return false;
}

// ── Public-web link opens (user-initiated clicks only) ──────────────────────
// Distinct from isAllowedExternalUrl: that auth/account allowlist guards
// sign-in and plugin flows. THIS policy gates a deliberate user click on a
// link in rendered content — arbitrary public web pages must open, while
// credentials, internal/private targets, and non-web schemes stay denied.

const WEB_URL_MAX = 4096;
const PRIVATE_HOST_SUFFIXES = [
  '.local', '.localhost', '.internal', '.intranet', '.lan', '.home', '.corp',
  '.private', '.test', '.invalid', '.example',
];
const BLOCKED_WEB_HOSTS = new Set([
  'localhost', 'localhost.localdomain', 'ip6-localhost', 'broadcasthost',
  'local', 'internal',
]);

/** WHATWG normalizes every IPv4 encoding (decimal/octal/hex/short forms) to
 * dotted-quad on hostname — so one literal check covers all tricks; IPv6
 * keeps its colons. */
function isIpLiteralHost(host: string): boolean {
  return host.includes(':') || /^\d{1,3}(?:\.\d{1,3}){3}$/.test(host);
}

export function isAllowedWebUrl(raw: string): boolean {
  if (typeof raw !== 'string' || raw.length === 0 || raw.length > WEB_URL_MAX) return false;
  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    return false;
  }
  if (url.protocol !== 'https:' && url.protocol !== 'http:') return false;
  if (url.username !== '' || url.password !== '') return false;
  const host = url.hostname.toLowerCase();
  if (host === '' || BLOCKED_WEB_HOSTS.has(host)) return false;
  if (isIpLiteralHost(host)) return false;
  if (PRIVATE_HOST_SUFFIXES.some((s) => host === s.slice(1) || host.endsWith(s))) return false;
  if (!host.includes('.')) return false; // single-label intranet names
  return true;
}

// ── Minimal markdown sanitizer: escape raw HTML, keep code fences intact ────

export function sanitizeMarkdownForDisplay(input: string, limit = 200_000): string {
  const sliced = input.length > limit ? input.slice(0, limit) + '\n\n…[truncated]' : input;
  // Escape HTML tags outside fenced code blocks.
  const parts = sliced.split(/(```[\s\S]*?```)/g);
  return parts
    .map((part, i) =>
      i % 2 === 1
        ? part
        : part.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;'),
    )
    .join('');
}
