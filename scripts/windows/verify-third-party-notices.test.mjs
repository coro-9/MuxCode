import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { test } from 'node:test';
import { verifyThirdPartyNotices } from './verify-third-party-notices.mjs';

const LEGAL = 'apps/desktop/assets/legal/elkjs';
const sha = value => createHash('sha256').update(value).digest('hex');
function fixture() {
  const files = new Map();
  const json = (path, value) => files.set(path, JSON.stringify(value));
  const dependencies = { '@muse-code/sdk': '1.4.9', 'beautiful-mermaid': '1.1.3' };
  json('package.json', { dependencies });
  json('apps/desktop/package.json', { dependencies });
  const manifests = {
    '@muse-code/sdk': { name: '@muse-code/sdk', version: '1.4.9' },
    'beautiful-mermaid': { name: 'beautiful-mermaid', version: '1.1.3', dependencies: { elkjs: '^0.11.0' } },
    elkjs: { name: 'elkjs', version: '0.11.1', license: 'EPL-2.0' },
  };
  for (const [name, value] of Object.entries(manifests)) json(`node_modules/${name}/package.json`, value);
  json('package-lock.json', { packages: Object.fromEntries(Object.entries(manifests).map(([name, value]) => [`node_modules/${name}`, value])) });
  const license = 'SYNTHETIC EPL license text; no third-party source fixture';
  files.set('node_modules/elkjs/LICENSE.md', license);
  files.set(`${LEGAL}/LICENSE.md`, license);
  files.set('node_modules/elkjs/lib/elk.bundled.js', 'synthetic bundled input');
  json(`${LEGAL}/source-provenance.json`, {
    schema: 1, component: 'elkjs', version: '0.11.1', license: 'EPL-2.0',
    licenseSha256: sha(license), bundledInput: 'node_modules/elkjs/lib/elk.bundled.js',
    bundledInputSha256: sha('synthetic bundled input'),
    sourceRepository: 'https://github.com/kieler/elkjs', sourceTag: '0.11.1',
    sourceUrl: 'https://github.com/kieler/elkjs/tree/0.11.1',
    underlyingElkRepository: 'https://github.com/eclipse/elk',
    sourceDeliveryStatus: 'UNVERIFIED_FINAL_SELECTED_BYTES_AND_RECIPIENT_AVAILABILITY',
  });
  files.set(`${LEGAL}/NOTICE.md`, [
    'elkjs 0.11.1', 'https://github.com/kieler/elkjs/tree/0.11.1',
    'Copyright (c) 2017 Kiel University and others.', 'Copyright (c) 2021 Kiel University and others.',
    'SPDX-License-Identifier: EPL-2.0', 'UNVERIFIED', 'https://github.com/eclipse/elk',
  ].join('\n'));
  files.set('THIRD_PARTY_NOTICES.md', `@muse-code/sdk 1.4.9; elkjs 0.11.1 EPL-2.0; ${LEGAL}/`);
  return {
    files, json,
    check: () => verifyThirdPartyNotices('SYNTHETIC_ROOT', { readFile: (_root, path) => {
      assert.ok(files.has(path), `missing fixture: ${path}`);
      return files.get(path);
    } }),
  };
}

test('matching installed/selected notice inputs pass without claiming final delivery', () => {
  const result = fixture().check();
  assert.equal(result.status, 'SOURCE_NOTICE_CHECKED');
  assert.equal(result.sdkVersion, '1.4.9');
  assert.equal(result.elkjsVersion, '0.11.1');
  assert.equal(result.sourceDeliveryStatus, 'UNVERIFIED_FINAL_SELECTED_BYTES_AND_RECIPIENT_AVAILABILITY');
  assert.ok(result.inputs.every(input => /^[0-9a-f]{64}$/.test(input.sha256)));
});

test('rejects installed/lock and root/app pin drift', () => {
  const installed = fixture();
  installed.json('node_modules/@muse-code/sdk/package.json', { name: '@muse-code/sdk', version: '0.1.1' });
  assert.throws(installed.check, /installed version differs/);
  const selected = fixture();
  selected.json('apps/desktop/package.json', { dependencies: { '@muse-code/sdk': '0.1.1' } });
  assert.throws(selected.check, /root\/app pins differ/);
});

test('rejects stale SDK notice, changed EPL text and bundled input', () => {
  const stale = fixture();
  stale.files.set('THIRD_PARTY_NOTICES.md', '@muse-code/sdk 0.1.1');
  assert.throws(stale.check, /SDK notice version is stale/);
  const license = fixture();
  license.files.set(`${LEGAL}/LICENSE.md`, 'truncated license');
  assert.throws(license.check, /license copy/);
  const bundle = fixture();
  bundle.files.set('node_modules/elkjs/lib/elk.bundled.js', 'different bytes');
  assert.throws(bundle.check, /bundled input changed/);
});

test('rejects changed elkjs identity and unproven source-delivery claims', () => {
  const version = fixture();
  const metadataPath = `${LEGAL}/source-provenance.json`;
  version.json(metadataPath, { ...JSON.parse(version.files.get(metadataPath)), version: '0.11.2' });
  assert.throws(version.check, /elkjs version changed/);
  const claim = fixture();
  claim.json(metadataPath, { ...JSON.parse(claim.files.get(metadataPath)), sourceDeliveryStatus: 'COMPLETE' });
  assert.throws(claim.check, /cannot attest final source delivery/);
  const attribution = fixture();
  attribution.files.set(`${LEGAL}/NOTICE.md`, 'elkjs 0.11.1');
  assert.throws(attribution.check, /missing attribution/);
});
