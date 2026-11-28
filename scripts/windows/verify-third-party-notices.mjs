// Offline source-input consistency check. Does not build, stage, download or
// attest corresponding-source delivery for any eventual distribution.
import { createHash } from 'node:crypto';
import { lstatSync, readFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '../..');
const LEGAL = 'apps/desktop/assets/legal/elkjs';
const hash = value => createHash('sha256').update(value).digest('hex');

function readWithoutLinks(root, relativePath) {
  let path = root;
  if (lstatSync(root).isSymbolicLink()) throw Error('Notice check refuses a linked root');
  for (const part of relativePath.split('/')) {
    path = join(path, part);
    if (lstatSync(path).isSymbolicLink())
      throw Error(`Notice check refuses linked input: ${relativePath}`);
  }
  if (!lstatSync(path).isFile()) throw Error(`Notice input is not a file: ${relativePath}`);
  return readFileSync(path);
}

function requireValue(condition, message) {
  if (!condition) throw Error(`Third-party notice consistency failed: ${message}`);
}

/** Injectable reads let fixture tests exercise failures without a package tree. */
export function verifyThirdPartyNotices(root = ROOT, { readFile = readWithoutLinks } = {}) {
  const inputs = [];
  const read = relativePath => {
    const bytes = Buffer.from(readFile(root, relativePath));
    inputs.push({ path: relativePath, sha256: hash(bytes) });
    return bytes;
  };
  const json = relativePath => JSON.parse(read(relativePath).toString('utf8'));
  const repo = json('package.json');
  const app = json('apps/desktop/package.json');
  const lock = json('package-lock.json');
  const installed = {};
  for (const name of ['@muse-code/sdk', 'beautiful-mermaid', 'elkjs']) {
    const pkg = json(`node_modules/${name}/package.json`);
    requireValue(pkg.name === name && typeof pkg.version === 'string', `invalid installed ${name} manifest`);
    requireValue(lock.packages?.[`node_modules/${name}`]?.version === pkg.version,
      `${name} installed version differs from selected lockfile; reconcile inputs before packaging`);
    if (name !== 'elkjs') {
      requireValue(repo.dependencies?.[name] === pkg.version && app.dependencies?.[name] === pkg.version,
        `${name} root/app pins differ from installed version; do not relabel an unselected version`);
    }
    installed[name] = pkg;
  }
  requireValue(installed['beautiful-mermaid'].dependencies?.elkjs ===
    lock.packages?.['node_modules/beautiful-mermaid']?.dependencies?.elkjs,
  'beautiful-mermaid dependency declaration differs from lockfile');
  requireValue(typeof installed['beautiful-mermaid'].dependencies?.elkjs === 'string',
    'beautiful-mermaid no longer declares elkjs; review notice applicability');

  const metadata = json(`${LEGAL}/source-provenance.json`);
  requireValue(metadata.schema === 1 && metadata.component === 'elkjs', 'invalid elkjs source metadata');
  requireValue(metadata.version === installed.elkjs.version, 'elkjs version changed; review matching source and notice');
  requireValue(metadata.license === 'EPL-2.0' && installed.elkjs.license === 'EPL-2.0', 'elkjs EPL license changed');
  const installedLicense = read('node_modules/elkjs/LICENSE.md');
  const copiedLicense = read(`${LEGAL}/LICENSE.md`);
  requireValue(installedLicense.equals(copiedLicense) && hash(installedLicense) === metadata.licenseSha256,
    'elkjs license copy or inspected license hash differs; retain the complete upstream text');
  requireValue(metadata.bundledInput === 'node_modules/elkjs/lib/elk.bundled.js', 'unexpected elkjs bundled input');
  requireValue(hash(read(metadata.bundledInput)) === metadata.bundledInputSha256,
    'elkjs bundled input changed; source-provenance review is required');
  requireValue(metadata.sourceRepository === 'https://github.com/kieler/elkjs' &&
    metadata.sourceTag === metadata.version && metadata.sourceUrl === `${metadata.sourceRepository}/tree/${metadata.version}`,
  'elkjs source retrieval reference must identify the inspected version');
  requireValue(metadata.underlyingElkRepository === 'https://github.com/eclipse/elk', 'missing underlying ELK source reference');
  requireValue(metadata.sourceDeliveryStatus === 'UNVERIFIED_FINAL_SELECTED_BYTES_AND_RECIPIENT_AVAILABILITY',
    'source-input check cannot attest final source delivery');

  const notice = read(`${LEGAL}/NOTICE.md`).toString('utf8');
  for (const required of [`elkjs ${metadata.version}`, metadata.sourceUrl,
    'Copyright (c) 2017 Kiel University and others.', 'Copyright (c) 2021 Kiel University and others.',
    'SPDX-License-Identifier: EPL-2.0', 'UNVERIFIED', 'https://github.com/eclipse/elk']) {
    requireValue(notice.includes(required), 'elkjs notice is missing attribution, retrieval instructions or the final verification limit');
  }
  const notices = read('THIRD_PARTY_NOTICES.md').toString('utf8');
  requireValue(notices.includes(`@muse-code/sdk ${installed['@muse-code/sdk'].version}`), 'current SDK notice version is stale');
  requireValue(notices.includes(`elkjs ${metadata.version}`) && notices.includes('EPL-2.0') && notices.includes(`${LEGAL}/`),
    'root notices must retain elkjs attribution and its license/source pointer');
  return {
    status: 'SOURCE_NOTICE_CHECKED',
    sdkVersion: installed['@muse-code/sdk'].version,
    elkjsVersion: metadata.version,
    sourceDeliveryStatus: metadata.sourceDeliveryStatus,
    inputs,
  };
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try {
    if (process.argv.length !== 2) throw Error('No arguments supported; checks current source inputs only');
    const result = verifyThirdPartyNotices();
    console.log(JSON.stringify(result, null, 2));
  } catch (error) {
    console.error(error instanceof Error ? error.message : String(error));
    process.exitCode = 1;
  }
}
