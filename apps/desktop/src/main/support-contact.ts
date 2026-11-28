/**
 * REL-003 support/security-contact seam. The owner configures ONE verified
 * contact value (reviewed config, never a renderer string); until then the
 * honest state is 'unconfigured' — UI and docs must keep saying there is no
 * public support destination or private vulnerability-report route. This
 * helper validates the configured value only; it does not invent an address,
 * imply availability, or promise response times.
 */
export type SupportContact =
  | { readonly state: 'unconfigured' }
  | { readonly state: 'invalid'; readonly reason: string }
  | { readonly state: 'configured'; readonly kind: 'mailto' | 'https-url'; readonly display: string };

const MAX_LEN = 320;

function publicHost(host: string): boolean {
  return host.length <= 253 && host.includes('.') && host.split('.').every(label =>
    /^[A-Za-z0-9](?:[A-Za-z0-9-]{0,61}[A-Za-z0-9])?$/.test(label)) && /\.[A-Za-z]{2,}$/.test(host);
}

function httpsUrl(value: string): boolean {
  let url: URL;
  try { url = new URL(value); } catch { return false; }
  return url.protocol === 'https:' && publicHost(url.hostname) && !url.username && !url.password &&
    !url.search && !url.hash && !url.port && url.href === value && !/[\s\\%]/.test(value);
}

function mailto(value: string): boolean {
  if (!/^mailto:[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}$/.test(value)) return false;
  const addr = value.slice('mailto:'.length);
  const [local, host] = addr.split('@');
  return addr.length <= 254 && local.length <= 64 && publicHost(host) &&
    !addr.includes('..') && !/^\.|\.$/.test(local);
}

/** No query strings, credentials, fragments or whitespace; nothing is ever guessed. */
export function inspectSupportContact(value: unknown): SupportContact {
  if (value === undefined || value === null || value === '') return { state: 'unconfigured' };
  if (typeof value !== 'string') return { state: 'invalid', reason: 'contact-not-a-string' };
  // '%' is rejected in the whole value before any branch: percent-encoding
  // could smuggle CRLF/@// past the mailto and https forms (F-01).
  if (value.length > MAX_LEN || /[\s\\%]/.test(value)) return { state: 'invalid', reason: 'contact-malformed' };
  if (value.startsWith('mailto:')) return mailto(value) ? { state: 'configured', kind: 'mailto', display: value } : { state: 'invalid', reason: 'contact-mailto-malformed' };
  if (value.startsWith('https://')) return httpsUrl(value) ? { state: 'configured', kind: 'https-url', display: value } : { state: 'invalid', reason: 'contact-url-malformed' };
  return { state: 'invalid', reason: 'contact-scheme-unsupported' };
}
