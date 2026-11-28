import { createHash } from 'node:crypto';
import { inspectWindowsUpdateSignature, parseUpdateTrustAnchor } from './windows-update-signature.js';

/** Public control-plane policy. Its root is independently installed, never
 * selected from this envelope or the release feed. A protected native authority
 * must pin revision AND digest; a signature alone does not prevent policy replay.
 * Rotation never silently changes the installed publisher/source binding. */
export interface UpdatePolicyKey {
  readonly keyId: string;
  readonly publicKeyPem: string;
  readonly notBefore: number;
  readonly notAfter: number;
  readonly state: 'active' | 'revoked';
}
export interface UpdateKeyPolicy {
  readonly schema: 1;
  readonly issuer: string;
  readonly revision: number;
  readonly issuedAt: number;
  readonly expiresAt: number;
  readonly keys: readonly UpdatePolicyKey[];
  readonly revokedMetadata: readonly string[];
}
export interface UpdateTimeBounds { readonly earliest: number; readonly latest: number }
export const updateDigest = (v: unknown): v is string => typeof v === 'string' && /^[a-f0-9]{64}$/.test(v);
export const updateCounter = (v: unknown): v is number => Number.isSafeInteger(v) && (v as number) >= 0;
export function exactUpdateObject(value: unknown, names: readonly string[]): value is Record<string, any> {
  return !!value && typeof value === 'object' && !Array.isArray(value) &&
    Object.keys(value).length === names.length && names.every(k => Object.hasOwn(value, k));
}
export function validUpdateTime(t: UpdateTimeBounds): boolean {
  return !!t && updateCounter(t.earliest) && updateCounter(t.latest) && t.latest >= t.earliest;
}
const refuse = (): never => { throw Error('update-key-policy-rejected'); };
function canonical(value: string, cap: number): Record<string, any> {
  if (typeof value !== 'string' || Buffer.byteLength(value) > cap) return refuse();
  const result = JSON.parse(value);
  if (!result || typeof result !== 'object' || Array.isArray(result) || JSON.stringify(result) !== value) return refuse();
  return result;
}
/** Authenticates structure, root signature and protected revision/digest only.
 * An authenticated policy may be expired or not yet current: this is NOT
 * authorization. Call verifyUpdateKeyPolicy for every usable time/witness
 * operation and authorizeUpdateKey for each claim. No installed authority.
 * All returned values are detached/frozen; errors never echo hostile inputs. */
export function authenticateUpdateKeyPolicy(envelope: string, expected: {
  readonly rootPublicKeyPem: string; readonly issuer: string;
  readonly revision: number; readonly sha256: string;
}): Readonly<UpdateKeyPolicy> {
  try {
    if (!updateCounter(expected.revision) || !updateDigest(expected.sha256) ||
        !/^[a-z0-9][a-z0-9.-]{0,127}$/.test(expected.issuer)) return refuse();
    const outer = canonical(envelope, 64 * 1024);
    if (!exactUpdateObject(outer, ['policy', 'signature']) || typeof outer.policy !== 'string' || outer.policy.length > 48 * 1024) return refuse();
    const raw = Buffer.from(outer.policy, 'base64');
    if (raw.toString('base64') !== outer.policy || createHash('sha256').update(raw).digest('hex') !== expected.sha256 ||
        !inspectWindowsUpdateSignature(raw, outer.signature, parseUpdateTrustAnchor(expected.rootPublicKeyPem)).ok) return refuse();
    const p = canonical(new TextDecoder('utf-8', { fatal: true }).decode(raw), 32 * 1024);
    if (!exactUpdateObject(p, ['schema','issuer','revision','issuedAt','expiresAt','keys','revokedMetadata']) ||
        p.schema !== 1 || p.issuer !== expected.issuer || p.revision !== expected.revision ||
        !updateCounter(p.issuedAt) || !updateCounter(p.expiresAt) || p.expiresAt <= p.issuedAt || p.expiresAt - p.issuedAt > 7 * 86400000 ||
        !Array.isArray(p.keys) || p.keys.length < 1 || p.keys.length > 8 ||
        !Array.isArray(p.revokedMetadata) || p.revokedMetadata.length > 128) return refuse();
    const ids = new Set<string>(), publicKeys = new Set<string>();
    for (const k of p.keys) {
      if (!exactUpdateObject(k, ['keyId','publicKeyPem','notBefore','notAfter','state']) ||
          typeof k.keyId !== 'string' || !/^[A-Za-z0-9_-]{1,64}$/.test(k.keyId) || ids.has(k.keyId) ||
          !parseUpdateTrustAnchor(k.publicKeyPem) || publicKeys.has(k.publicKeyPem) ||
          !updateCounter(k.notBefore) || !updateCounter(k.notAfter) || k.notBefore >= k.notAfter ||
          (k.state !== 'active' && k.state !== 'revoked')) return refuse();
      ids.add(k.keyId); publicKeys.add(k.publicKeyPem); Object.freeze(k);
    }
    if (p.revokedMetadata.some((v: unknown) => !updateDigest(v)) || new Set(p.revokedMetadata).size !== p.revokedMetadata.length) return refuse();
    Object.freeze(p.keys); Object.freeze(p.revokedMetadata);
    return Object.freeze(p) as unknown as Readonly<UpdateKeyPolicy>;
  } catch { return refuse(); }
}

/** Current-policy check remains mandatory for all usable authority. Separating
 * authentication lets a client retain monotonic observations from a genuine
 * expired policy without confusing ordinary expiry with channel corruption. */
export function verifyUpdateKeyPolicy(envelope: string, expected: Parameters<typeof authenticateUpdateKeyPolicy>[1], time: UpdateTimeBounds): Readonly<UpdateKeyPolicy> {
  if (!validUpdateTime(time)) return refuse();
  const policy = authenticateUpdateKeyPolicy(envelope, expected);
  if (policy.issuedAt > time.earliest || policy.expiresAt <= time.latest) return refuse();
  return policy;
}

export interface UpdateAuthorizationClaim {
  readonly issuer: string; readonly keyId: string; readonly publicKeyPem: string;
  readonly version: string; readonly metadataSha256: string; readonly expiresAt: number;
}
/** Synchronous positive authorization only. A Promise/truthy object is not a permit. */
export type UpdateAuthorization = (claim: UpdateAuthorizationClaim) => true;
export function authorizeUpdateKey(policy: UpdateKeyPolicy, claim: UpdateAuthorizationClaim, time: UpdateTimeBounds): void {
  const key = policy.keys.find(k => k.keyId === claim.keyId);
  if (!validUpdateTime(time) || claim.issuer !== policy.issuer || !key || key.state !== 'active' ||
      key.publicKeyPem !== claim.publicKeyPem || key.notBefore > time.earliest || key.notAfter <= time.latest ||
      policy.issuedAt > time.earliest || policy.expiresAt <= time.latest ||
      !updateCounter(claim.expiresAt) || claim.expiresAt <= time.latest ||
      !updateDigest(claim.metadataSha256) || policy.revokedMetadata.includes(claim.metadataSha256) ||
      typeof claim.version !== 'string' || !/^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)$/.test(claim.version) ||
      !claim.version.split('.').every(v => Number.isSafeInteger(Number(v)))) return refuse();
}
