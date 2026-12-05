// Public-input tool for the publisher. Bundle with esbuild for Node before use.
import { createHash } from 'node:crypto';
import { closeSync, fstatSync, openSync, readFileSync } from 'node:fs';
import { GITHUB_UPDATE_SOURCE } from '../../apps/desktop/src/main/publisher-update-config.js';
import { WINDOWS_UPDATE_AUTHORITY } from '../../apps/desktop/src/main/update-authority.generated.js';
import { verifyManifestEnvelope } from './release-signer.mjs';
import { prepareReleaseRenewal } from './release-renewal.js';

function readInput(path: string): Buffer {
  const file = openSync(path, 'r');
  try {
    const stat = fstatSync(file);
    if (!stat.isFile() || stat.size > 128 * 1024) throw Error('renewal-file');
    const bytes = readFileSync(file);
    if (bytes.length !== stat.size) throw Error('renewal-file-changed');
    return bytes;
  } finally { closeSync(file); }
}
function main(args: string[]) {
  const [mode, grantPath, grantPin, originalPath, currentPath, policyPath, latestTag, signedPath] = args;
  if (!GITHUB_UPDATE_SOURCE || !WINDOWS_UPDATE_AUTHORITY ||
      (mode === 'prepare' ? args.length !== 7 : mode !== 'verify' || args.length !== 8)) throw Error('renewal-arguments');
  const grantBytes = readInput(grantPath);
  if (createHash('sha256').update(grantBytes).digest('hex') !== grantPin) throw Error('renewal-grant-pin');
  const grant = JSON.parse(grantBytes.toString('utf8'));
  const head = { originalEnvelope: readInput(originalPath), currentEnvelope: readInput(currentPath),
    currentPolicy: readInput(policyPath).toString('utf8'), tag: latestTag };
  const now = Date.now();
  const key = GITHUB_UPDATE_SOURCE.publisher.publicKeyPem;
  const signed = mode === 'verify' ? readInput(signedPath) : undefined;
  const renewal = signed ? verifyManifestEnvelope(signed, key) : undefined;
  const raw = prepareReleaseRenewal(GITHUB_UPDATE_SOURCE, WINDOWS_UPDATE_AUTHORITY.policyRootPublicKeyPem,
    grant, head, renewal?.issuedAt ?? now);
  if (!signed) {
    process.stdout.write(raw);
    return;
  }
  if (renewal.issuedAt > now || renewal.expiresAt <= now ||
      !Buffer.from(JSON.parse(signed.toString('utf8')).metadata, 'base64').equals(raw)) throw Error('renewal-signed-output');
  process.stdout.write('Verified release renewal\n');
}
try { main(process.argv.slice(2)); } catch {
  process.stderr.write('Release renewal refused. Check the owner grant, release identity, policy and clock.\n');
  process.exitCode = 1;
}
