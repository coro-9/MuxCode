// Used by native installer servicing. The native caller owns and retains the
// measured file handles and the protected observation throughout invocation.
import { readSync, writeSync } from 'node:fs';
import { exactUpdateObject } from '../../apps/desktop/src/main/update-key-policy.js';
import { GITHUB_UPDATE_SOURCE } from '../../apps/desktop/src/main/publisher-update-config.js';
import { WINDOWS_UPDATE_AUTHORITY } from '../../apps/desktop/src/main/update-authority.generated.js';
import { publisherIdentitySha256 } from '../../apps/desktop/src/main/github-update-discovery.js';
import { installedUpdateBinding } from '../../apps/desktop/src/main/installed-update-binding.js';
import { inspectManualUpgradeMedia } from './manual-upgrade-admission.js';

try {
  if (process.argv.length !== 2) throw Error();
  const buffer = Buffer.alloc(262145);
  let count = 0;
  for (;;) {
    const n = readSync(0, buffer, count, buffer.length - count, null);
    if (!n) break;
    count += n;
    if (count === buffer.length) throw Error();
  }
  const raw = new TextDecoder('utf-8', {fatal:true, ignoreBOM:true}).decode(buffer.subarray(0,count));
  const input = JSON.parse(raw);
  const repair=Object.hasOwn(input,'successors');
  const fields=['installation','observation','media','releaseEnvelope','installerEnvelope'];
  if(repair)fields.push('successors');
  if(repair && Object.hasOwn(input,'initial'))fields.push('initial');
  if (JSON.stringify(input) !== raw || !exactUpdateObject(input, fields) ||
      (repair ? !Array.isArray(input.successors) : count>65536 || typeof input.observation?.ledgerJson!=='string')) throw Error();
  const c = input.installation, source = GITHUB_UPDATE_SOURCE, pins = WINDOWS_UPDATE_AUTHORITY;
  if (!source || !pins || pins.deployment !== 'production' || source.owner !== 'coro-9' || source.repository !== 'MuxCode' ||
      source.publisherSignature !== 'ed25519-manifest' || c.policyRootPublicKeyPem !== pins.policyRootPublicKeyPem ||
      c.publisher.issuer !== pins.issuer || c.publisher.issuer !== source.publisher.issuer ||
      c.publisher.keyId !== source.publisher.keyId || c.publisher.publicKeyPem !== source.publisher.publicKeyPem ||
      c.publisher.maxArtifactBytes !== source.publisher.maxArtifactBytes ||
      c.updaterSha256 !== '0ae2c4de192bf40cc623d59f52b6b2f57f2792a7f7aa7085487dcf31f1f41270') throw Error();
  const binding = installedUpdateBinding(source, {installed:true, version:c.installedVersion, installationId:c.installationId,
    packageId:'muse_code_desktop_windows', platform:'win32', arch:'x64', channel:'stable', certificateSha256:publisherIdentitySha256(source)});
  if (binding !== c.binding) throw Error();
  const result = inspectManualUpgradeMedia(input.installation,input.observation,input.media,input.releaseEnvelope,input.installerEnvelope,
    repair ? input.successors : [],input.initial);
  writeSync(1, JSON.stringify(result));
} catch {
  writeSync(2, 'manual-upgrade-media-rejected');
  process.exitCode = 1;
}
