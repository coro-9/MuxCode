#!/usr/bin/env node
// Owner-controlled OFFLINE release tooling for the Ed25519 signed-update scheme.
//
// Commands:
//   generate  --out DIR                      DISABLED: qualified native key writer required
//   fingerprint --key PEM                    Print the SPKI SHA-256 key identity
//   provision --public-key PUB --owner O --repo R [--repo-id N]
//             --mode authenticode|ed25519-manifest [--certificate-sha256 HEX]
//             [--issuer I] [--key-id K] [--max-artifact-bytes N] --config-out FILE
//                                            Emit publisher-release.generated.ts (public pins only)
//   sign      --key PRIVATE --nupkg FILE --version M.m.p --owner O --repo R
//             --issuer I --key-id K --out muxcode-update.json [--ttl-ms N] [--at ms]
//                                            Sign the release statement envelope
//   verify    --key PUBLIC_SPKI --envelope muxcode-update.json
//                                            Self-check a produced envelope
//
// Key export is disabled: path checks followed by Node file creation cannot
// guarantee Windows reparse/alias and creation-race safety. This command never
// creates directories or key material. Owner-custodied keys remain usable by
// sign; fingerprint/verify accept public SPKI only; provision accepts PUBLIC SPKI only and never activates trust.
// Pass --repo-id to keep provision fully offline.
import { createPinnedManifestSigner, publicManifestKey, verifyManifestEnvelope } from './release-signer.mjs';
import fs from 'node:fs';
import path from 'node:path';
import { createHash, createPrivateKey, createPublicKey, sign, verify } from 'node:crypto';
import { createRequire } from 'node:module';
import { get as httpsGet } from 'node:https';
import { fileURLToPath } from 'node:url';

const require = createRequire(import.meta.url);
const yauzl = require('yauzl');
const PACKAGE_ID = 'muse_code_desktop_windows';
const sha256 = b => createHash('sha256').update(b).digest('hex');
const die = m => { console.error('RELEASE_SIGN: ' + m); process.exit(1); };
const arg = (name, required = true) => {
  if (process.argv.filter(v => v === '--' + name).length > 1) die('duplicate --' + name);
  const i = process.argv.indexOf('--' + name);
  const v = i >= 0 ? process.argv[i + 1] : undefined;
  if (required && (!v || v.startsWith('--'))) die('missing --' + name);
  return v;
};
const repoRoot = fs.realpathSync.native(path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..'));
const stableVersion = v => /^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)$/.test(v ?? '') && v.split('.').every(x => Number.isSafeInteger(Number(x)));
// These must match validGitHubSource() exactly; a config it rejects fails closed.
const ownerName = v => /^[A-Za-z0-9](?:[A-Za-z0-9-]{0,37}[A-Za-z0-9])?$/.test(v ?? '');
const repoName = v => /^[A-Za-z0-9_-][A-Za-z0-9_.-]{0,99}$/.test(v ?? '') && !v.includes('..');
const ownerRepo = v => ownerName(v) || repoName(v);
const issuerName = v => /^[a-z0-9][a-z0-9.-]{0,127}$/.test(v ?? '');
const keyFingerprint = pem => sha256(createPublicKey(pem).export({ format: 'der', type: 'spki' }));

function extractMainSha256(nupkg) {
  return new Promise((resolve, reject) => {
    yauzl.open(path.resolve(nupkg), { lazyEntries: true, autoClose: true }, (error, zip) => {
      if (error || !zip) return reject(error ?? Error('zip missing'));
      let done = false;
      zip.on('error', reject);
      zip.on('end', () => { if (!done) reject(Error('lib/net45/muxcode.exe missing from package')); });
      zip.on('entry', entry => {
        if (entry.fileName !== 'lib/net45/muxcode.exe') return zip.readEntry();
        zip.openReadStream(entry, (e, stream) => {
          if (e || !stream) return reject(e ?? Error('stream missing'));
          const h = createHash('sha256');
          stream.on('data', c => h.update(c));
          stream.on('end', () => { done = true; resolve(h.digest('hex')); });
          stream.on('error', reject);
        });
      });
      zip.readEntry();
    });
  });
}

const repoId = (owner, repo) => new Promise((resolve, reject) => {
  const req = httpsGet(`https://api.github.com/repos/${owner}/${repo}`, {
    headers: { 'user-agent': 'muxcode-release-sign', accept: 'application/vnd.github+json' }, timeout: 20000,
  }, res => {
    const chunks = [];
    res.on('data', c => chunks.push(c));
    res.on('end', () => {
      try {
        const parsed = JSON.parse(Buffer.concat(chunks).toString('utf8'));
        if (res.statusCode !== 200 || !Number.isSafeInteger(parsed.id)) return reject(Error('github repo lookup failed: HTTP ' + res.statusCode));
        resolve(parsed.id);
      } catch (e) { reject(e); }
    });
  });
  req.on('timeout', () => req.destroy(Error('github repo lookup timeout')));
  req.on('error', reject);
});

// Public artifacts only. Exclusive creation never overwrites an existing file;
// ancestor checks are defense in depth, not a qualified Windows key writer.
function writePublicOutput(file,body){
  const resolved=path.resolve(file);
  if(!/^[A-Za-z]:[\\/]/.test(resolved)||/^(?:con|prn|aux|nul|com[1-9]|lpt[1-9])(?:\.|$)/i.test(path.basename(resolved)))die('public-output-invalid');
  if(resolved.includes('\\?\\')||resolved.slice(2).includes(':')||/[\x00-\x1f]/.test(resolved)||/[. ]$/.test(path.basename(resolved)))die('public-output-invalid');
  for(let at=path.dirname(resolved);;at=path.dirname(at)){const st=fs.lstatSync(at);if(!st.isDirectory()||st.isSymbolicLink())die('public-output-invalid');if(at===path.dirname(at))break;}
  const fd=fs.openSync(resolved,'wx',0o600);try{fs.writeFileSync(fd,body);fs.fsyncSync(fd);}finally{fs.closeSync(fd);}
}
try {
const command = process.argv[2];
if (command === 'generate') {
  arg('out');
  // No realpath-then-write fallback: it would leave a race even after checking
  // each ancestor. Fail before creating a key or touching any output path.
  die('key-export-disabled: qualified Windows handle-relative exclusive writer and custody approval required');
} else if (command === 'fingerprint') {
  const pub=fs.readFileSync(path.resolve(arg('key')),'utf8');publicManifestKey(pub);console.log(keyFingerprint(pub));
} else if (command === 'provision') {
  const pub = fs.readFileSync(path.resolve(arg('public-key')), 'utf8');
  // createPublicKey also accepts private PEM. Never copy its original input
  // into generated source: accept only one canonical Ed25519 public SPKI.
  if (!pub.startsWith('-----BEGIN PUBLIC KEY-----') || pub.length > 4096) die('public SPKI required');
  const publicKey = createPublicKey(pub);
  if (publicKey.asymmetricKeyType !== 'ed25519' || publicKey.export({type:'spki',format:'pem'}).toString().trim() !== pub.trim()) die('canonical Ed25519 public SPKI required');
  const mode = arg('mode'), certificate = arg('certificate-sha256', false);
  if (!['authenticode', 'ed25519-manifest'].includes(mode)) die('mode must be authenticode or ed25519-manifest');
  if (mode === 'authenticode' && (!/^[a-f0-9]{64}$/.test(certificate ?? '') || certificate === '0'.repeat(64) || certificate === keyFingerprint(pub)))
    die('Authenticode requires the publisher certificate DER SHA-256, not an Ed25519 SPKI hash');
  if (mode === 'ed25519-manifest' && certificate !== undefined) die('manifest mode must not include an Authenticode certificate identity');
  const owner = arg('owner'), repo = arg('repo');
  if (!ownerName(owner) || !repoName(repo)) die('invalid owner/repository');
  const issuer = arg('issuer', false) ?? 'muxcode.release';
  if (!issuerName(issuer)) die('invalid issuer');
  const keyId = arg('key-id', false) ?? 'k' + keyFingerprint(pub).slice(0, 12);
  if (!/^[A-Za-z0-9_-]{1,64}$/.test(keyId)) die('invalid keyId');
  const maxArtifactBytes = Number(arg('max-artifact-bytes', false) ?? 536870912);
  if (!Number.isSafeInteger(maxArtifactBytes) || maxArtifactBytes <= 0 || maxArtifactBytes > 2 * 1024 ** 3) die('invalid max-artifact-bytes');
  const explicit = arg('repo-id', false);
  const id = explicit ? Number(explicit) : await repoId(owner, repo);
  if (!Number.isSafeInteger(id) || id <= 0) die('invalid repo-id');
  const out = path.resolve(arg('config-out'));
  const source = {
    owner, repository: repo,
    publisher: { publicKeyPem: pub.trim() + '\n', issuer, keyId, maxArtifactBytes },
    publisherSignature: mode,
    ...(mode === 'authenticode' ? { publisherCertificateSha256: certificate } : { publisherKeySpkiSha256: keyFingerprint(pub) }),
    cdn: { host: 'release-assets.githubusercontent.com', pathPrefix: `/github-production-release-asset/${id}/` },
  };
  const body = `// GENERATED FILE — rewritten only by the owner-controlled offline provisioning
// step (scripts/windows/release-sign.mjs provision). Never edit by hand and
// never place private keys, secrets or test keys here: this file is bundled
// into the shipped artifact. Public pins alone do not activate updates:
// separately qualified installer, protected clock and witness are mandatory.
import type { GitHubUpdateSource } from './github-update-discovery.js';

export const PROVISIONED_GITHUB_UPDATE_SOURCE: Readonly<GitHubUpdateSource> = ${JSON.stringify(source, null, 2)};
`;
  writePublicOutput(out, body);
  console.error('Wrote ' + out);
  console.error('Review the generated pins, then rebuild. The private key was NOT written anywhere by this step.');
} else if (command === 'sign') {
  const priv = createPrivateKey(fs.readFileSync(path.resolve(arg('key')), 'utf8'));
  if(priv.type!=='private'||priv.asymmetricKeyType!=='ed25519')die('Ed25519 signing key required');
  const nupkg = path.resolve(arg('nupkg'));
  const version = arg('version');
  if (!stableVersion(version)) die('version must be a public stable M.m.p');
  const owner = arg('owner'), repo = arg('repo');
  if (!ownerName(owner) || !repoName(repo)) die('invalid owner/repository');
  const issuer = arg('issuer'), keyId = arg('key-id');
  if (!issuerName(issuer) || !/^[A-Za-z0-9_-]{1,64}$/.test(keyId)) die('invalid issuer/key-id');
  const bytes = fs.readFileSync(nupkg);
  const main = await extractMainSha256(nupkg);
  const at = Number(arg('at', false) ?? Date.now());
  const ttl = Number(arg('ttl-ms', false) ?? 24 * 60 * 60 * 1000);
  if (!Number.isSafeInteger(at) || at < 0 || !Number.isSafeInteger(at + ttl) || !Number.isSafeInteger(ttl) || ttl <= 0 || ttl > 24 * 60 * 60 * 1000) die('invalid at/ttl-ms (validity must be <= 24h)');
  const metadata = {
    schema: 1, issuer, keyId, packageId: PACKAGE_ID, platform: 'win32', arch: 'x64', channel: 'stable',
    version, mainSha256: main,
    artifactUrl: `https://github.com/${owner}/${repo}/releases/download/v${version}/${PACKAGE_ID}-${version}-full.nupkg`,
    artifactBytes: bytes.length, sha256: sha256(bytes), issuedAt: at, expiresAt: at + ttl,
  };
  const raw = Buffer.from(JSON.stringify(metadata));
  const publicKeyPem=createPublicKey(priv).export({type:'spki',format:'pem'}).toString();
  const signer=createPinnedManifestSigner({issuer,keyId,publicKeyPem},{keyId,publicKeyPem,sign:bytes=>sign(null,bytes,priv)});
  const envelope=await signer.sign(raw,()=>true);
  writePublicOutput(path.resolve(arg('out')), JSON.stringify(envelope));
  console.error(`Signed ${version}: nupkg sha256=${metadata.sha256.slice(0, 16)}… mainSha256=${main.slice(0, 16)}… valid ${new Date(at).toISOString()}→${new Date(at + ttl).toISOString()}`);
  console.error(`Release checklist: create GitHub release tag v${version} on ${owner}/${repo} with assets [muxcode-update.json, ${PACKAGE_ID}-${version}-full.nupkg]. Re-run sign + re-upload muxcode-update.json to extend an offer window.`);
} else if (command === 'verify') {
  const pub=fs.readFileSync(path.resolve(arg('key')),'utf8');
  const metadata=verifyManifestEnvelope(fs.readFileSync(path.resolve(arg('envelope'))),pub);
  const ok=true;
  console.log(JSON.stringify({ signatureValid: ok === true, version: metadata.version, issuer: metadata.issuer, keyId: metadata.keyId, sha256: metadata.sha256, mainSha256: metadata.mainSha256, expiresAt: metadata.expiresAt }, null, 2));
  if (!ok) process.exit(1);
} else {
  die('usage: release-sign.mjs generate|fingerprint|provision|sign|verify (see header)');
}

} catch { die('operation-rejected; no private material or provider error details are reported'); }
