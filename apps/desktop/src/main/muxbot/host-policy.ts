/** An empty intersection is DENY_ALL, never ambient public access. */
export type HostPolicy =
  | { readonly kind: 'UNRESTRICTED_PUBLIC' }
  | { readonly kind: 'ALLOWLIST'; readonly hosts: readonly string[] }
  | { readonly kind: 'DENY_ALL' };

const normalize = (h: string) => h.trim().toLowerCase().replace(/\.$/, '').replace(/^\[|\]$/g, '');
export function hostPolicy(hosts: readonly string[] | undefined): HostPolicy {
  if (hosts === undefined) return { kind: 'UNRESTRICTED_PUBLIC' };
  const clean = [...new Set(hosts.map(normalize).filter((h) => /^[a-z0-9.:-]+$/.test(h)))];
  return clean.length ? { kind: 'ALLOWLIST', hosts: clean } : { kind: 'DENY_ALL' };
}
export function hostPermitted(policy: HostPolicy, host: string): boolean {
  const h = normalize(host);
  return policy.kind === 'UNRESTRICTED_PUBLIC' || policy.kind === 'ALLOWLIST' && policy.hosts.some((a) => h === a || h.endsWith(`.${a}`));
}
export function intersectHostPolicy(a: HostPolicy, b: HostPolicy): HostPolicy {
  if (a.kind === 'DENY_ALL' || b.kind === 'DENY_ALL') return { kind: 'DENY_ALL' };
  if (a.kind === 'UNRESTRICTED_PUBLIC') return b;
  if (b.kind === 'UNRESTRICTED_PUBLIC') return a;
  return hostPolicy([...a.hosts.filter(h => hostPermitted(b, h)), ...b.hosts.filter(h => hostPermitted(a, h))]);
}
