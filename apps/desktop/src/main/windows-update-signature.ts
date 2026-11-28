import { createPublicKey, verify as verifySignature } from 'node:crypto';
import type { KeyObject } from 'node:crypto';

/**
 * Offline preflight only — the publisher-authentication half of the update
 * boundary that windows-update-policy.ts deliberately cannot provide. A
 * SHA-256 comparison detects changed bytes; it does not authenticate who
 * supplied them. This module verifies a detached Ed25519 signature over the
 * EXACT metadata bytes received, against a trusted public anchor supplied by
 * reviewed build configuration — never from the wire, a profile, a renderer
 * or an environment variable. Passing still yields only
 * 'offline-preflight-only': signed metadata is necessary, not sufficient, for
 * activation (publisher identity, feed ownership, Squirrel compatibility and
 * installed qualification remain separate gates).
 */
export type UpdateCheck =
  | { readonly ok: false; readonly reason: string }
  | { readonly ok: true; readonly scope: 'offline-preflight-only' };

const refused = (reason: string): UpdateCheck => ({ ok: false, reason });
const checked = (): UpdateCheck => ({ ok: true, scope: 'offline-preflight-only' });

/** Ed25519 signatures are always 64 bytes. Bounded input, no allocation traps. */
const SIGNATURE_BYTES = 64;
const MAX_METADATA_BYTES = 1024 * 1024;
const MAX_SIGNATURE_BASE64_CHARS = 128;

/**
 * Parse and pin the trusted anchor. Only a PEM SPKI Ed25519 public key is
 * accepted — no private keys, no other algorithms, no certificate chains, no
 * JWK/import formats that would broaden the trust surface. The anchor is a
 * configuration object, not metadata-derived data.
 */
export function parseUpdateTrustAnchor(anchorPem: unknown): KeyObject | undefined {
  // Strict SPKI PUBLIC KEY envelope only: createPublicKey would also accept a
  // PKCS#8 private-key PEM and silently extract the public half.
  if (typeof anchorPem !== 'string' || anchorPem.length === 0 || anchorPem.length > 4096 ||
      !anchorPem.startsWith('-----BEGIN PUBLIC KEY-----')) return;
  let key: KeyObject;
  try { key = createPublicKey(anchorPem); } catch { return; }
  return key.type === 'public' && key.asymmetricKeyType === 'ed25519' &&
    key.export({ type: 'spki', format: 'pem' }).toString() === anchorPem ? key : undefined;
}

/**
 * Verify a detached Ed25519 signature over the exact received metadata bytes.
 * `anchor` must already be parsed by parseUpdateTrustAnchor — a caller that
 * skips anchor validation is rejected, not defaulted. Returns
 * 'metadata-signature-mismatch' for a well-formed but wrong signature and
 * 'metadata-signature-invalid' for malformed inputs; both refuse.
 */
export function inspectWindowsUpdateSignature(
  metadataBytes: unknown,
  signatureBase64: unknown,
  anchor: KeyObject | undefined,
): UpdateCheck {
  if (!anchor || anchor.type !== 'public' || anchor.asymmetricKeyType !== 'ed25519') return refused('trust-anchor-unconfigured');
  if (!(metadataBytes instanceof Uint8Array) || metadataBytes.byteLength === 0 ||
      metadataBytes.byteLength > MAX_METADATA_BYTES) return refused('metadata-bytes-invalid');
  if (typeof signatureBase64 !== 'string' || signatureBase64.length === 0 ||
      signatureBase64.length > MAX_SIGNATURE_BASE64_CHARS ||
      !/^[A-Za-z0-9+/]+={0,2}$/.test(signatureBase64)) return refused('metadata-signature-invalid');
  let signature: Buffer;
  try { signature = Buffer.from(signatureBase64, 'base64'); } catch { return refused('metadata-signature-invalid'); }
  if (signature.byteLength !== SIGNATURE_BYTES || signature.toString('base64') !== signatureBase64) return refused('metadata-signature-invalid');
  try {
    return verifySignature(null, metadataBytes, anchor, signature)
      ? checked() : refused('metadata-signature-mismatch');
  } catch { return refused('metadata-signature-invalid'); }
}
