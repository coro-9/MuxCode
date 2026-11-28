import assert from 'node:assert/strict';
import { generateKeyPairSync, sign as signBytes } from 'node:crypto';
import { describe, it } from 'node:test';
import { inspectWindowsUpdateSignature, parseUpdateTrustAnchor } from './windows-update-signature.js';

// Synthetic keys and metadata only. No network, profile or application startup.
const metadata = Buffer.from(JSON.stringify({ packageId: 'muse_code_desktop_windows', version: '1.0.1' }));
const { publicKey, privateKey } = generateKeyPairSync('ed25519');
const other = generateKeyPairSync('ed25519');
const rsa = generateKeyPairSync('rsa', { modulusLength: 2048 });
const anchor = parseUpdateTrustAnchor(publicKey.export({ type: 'spki', format: 'pem' }));
const goodSig = signBytes(null, metadata, privateKey).toString('base64');
const check = (bytes: unknown = metadata, sig: unknown = goodSig, key = anchor) =>
  inspectWindowsUpdateSignature(bytes, sig, key);
const reason = (r: ReturnType<typeof check>) => r.ok ? 'unexpected-pass' : r.reason;

describe('REL-002 update metadata signature preflight', () => {
  it('verifies a detached ed25519 signature over exact metadata bytes', () => {
    assert.deepEqual(check(), { ok: true, scope: 'offline-preflight-only' });
    // A second signature over the same bytes also verifies — the anchor pins WHO, not WHICH bytes.
    assert.deepEqual(check(metadata, signBytes(null, metadata, privateKey).toString('base64')), { ok: true, scope: 'offline-preflight-only' });
  });

  it('rejects a signature from any other key and any tampered byte', () => {
    assert.equal(reason(check(metadata, signBytes(null, metadata, other.privateKey).toString('base64'))), 'metadata-signature-mismatch');
    const tampered = Buffer.from(metadata); tampered[tampered.length - 1] ^= 1;
    assert.equal(reason(check(tampered)), 'metadata-signature-mismatch');
    assert.equal(reason(check(Buffer.concat([metadata, Buffer.from(' ')])),), 'metadata-signature-mismatch');
  });

  it('fails closed without a configured trust anchor or with a non-ed25519 anchor', () => {
    assert.equal(reason(inspectWindowsUpdateSignature(metadata, goodSig, undefined)), 'trust-anchor-unconfigured');
    assert.equal(parseUpdateTrustAnchor(undefined), undefined);
    assert.equal(parseUpdateTrustAnchor(null), undefined);
    assert.equal(parseUpdateTrustAnchor(''), undefined);
    assert.equal(parseUpdateTrustAnchor(42), undefined);
    assert.equal(parseUpdateTrustAnchor('not a pem'), undefined);
    assert.equal(parseUpdateTrustAnchor(privateKey.export({ type: 'pkcs8', format: 'pem' })), undefined, 'private keys are never anchors');
    assert.equal(parseUpdateTrustAnchor(rsa.publicKey.export({ type: 'spki', format: 'pem' })), undefined, 'RSA anchors are not admitted');
  });

  it('rejects malformed signatures and unbounded inputs', () => {
    const b64pad = (n: number) => Buffer.alloc(n).toString('base64');
    for (const sig of ['', 'a', '####', 'not base64!!', b64pad(63), b64pad(65), null, undefined, 42, {}])
      assert.equal(reason(inspectWindowsUpdateSignature(metadata, sig, anchor)), 'metadata-signature-invalid', JSON.stringify(sig));
    for (const bytes of [undefined, null, '', 'aGVsbG8=', 42, new Uint8Array(0), new Uint8Array(1024 * 1024 + 1)])
      assert.equal(reason(inspectWindowsUpdateSignature(bytes, goodSig, anchor)), 'metadata-bytes-invalid', String(bytes));
  });

  it('refuses rather than throwing on edge inputs', () => {
    assert.equal(reason(check(metadata, 'A'.repeat(200))), 'metadata-signature-invalid');
    assert.equal(reason(check(metadata, Buffer.alloc(64, 1).toString('base64'))), 'metadata-signature-mismatch');
    assert.equal(reason(check(metadata, goodSig + 'AAAA')), 'metadata-signature-invalid');
    assert.equal(reason(check(metadata, goodSig.slice(0, -4) + '%%%%')), 'metadata-signature-invalid');
  });
});
