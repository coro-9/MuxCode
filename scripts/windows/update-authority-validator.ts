// Sealed host entrypoint. The native SYSTEM service owns stdin and all context.
// It executes a pinned copy of this bundle with an empty inherited environment.
import { readSync, writeSync } from 'node:fs';
import { validateAuthorityApply, validateAuthorityObservation } from '../../apps/desktop/src/main/update-authority-engine.js';
import { inspectAuthorityPackage } from '../../apps/desktop/src/main/windows-update-native.js';
async function main(){try {
  const buffer = Buffer.alloc(65537); let count = 0;
  for (;;) {
    const got = readSync(0, buffer, count, buffer.length - count, null);
    if (!got) break;
    count += got;
    if (count > 65536) throw Error();
  }
  const bytes = buffer.subarray(0, count);
  if (!count) throw Error();
  const text = new TextDecoder('utf-8', { fatal: true }).decode(bytes), input = JSON.parse(text);
  if (JSON.stringify(input) !== text) throw Error();
  const keys = Object.keys(input).sort().join(',');
  const result = keys === 'installedRoot,mainSha256,packagePath,requireRuntimeUpdater,temporaryRoot,updaterSha256,version' && input.requireRuntimeUpdater === true
    ? await inspectAuthorityPackage(input.packagePath,input.version,input.mainSha256,input.installedRoot,input.updaterSha256,input.temporaryRoot,true)
    : keys === 'installedRoot,mainSha256,packagePath,temporaryRoot,updaterSha256,version'
    ? await inspectAuthorityPackage(input.packagePath,input.version,input.mainSha256,input.installedRoot,input.updaterSha256,input.temporaryRoot)
    : keys === 'input,installation,observation,packagePath,temporaryRoot'
    ? {...validateAuthorityApply(input.installation,input.observation,input.input),
      ...await inspectAuthorityPackage(input.packagePath,input.input.request.release.version,input.input.request.release.mainSha256,undefined,undefined,input.temporaryRoot)}
    : keys === 'input,installation,observation'
    ? validateAuthorityApply(input.installation, input.observation, input.input)
    : keys === 'installation,observation'
      ? validateAuthorityObservation(input.installation, input.observation)
      : (() => { throw Error(); })();
  writeSync(1, JSON.stringify(result));
} catch {
  // No paths, input, policy or arbitrary exceptions are echoed to the caller.
  writeSync(2, 'update-authority-release-rejected');
  process.exitCode = 1;
}}
void main();
