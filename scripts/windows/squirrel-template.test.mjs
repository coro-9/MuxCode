import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { createHash } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { readFileSync, lstatSync, mkdtempSync, mkdirSync, symlinkSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve, relative, isAbsolute, sep } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { buildForgeConfig, loadEffectiveForgeConfig, readDeclarativeForge, SQUIRREL_MAKER, SQUIRREL_TEMPLATE_REL } from './forge-config.mjs';
import { checkedPath } from './package-input-policy.mjs';

const require = createRequire(import.meta.url);
const { template } = require('lodash');
const root = resolve(dirname(fileURLToPath(import.meta.url)), '../..');
const supplierBytes = readFileSync(require.resolve('electron-winstaller/template.nuspectemplate'));
const supplier = supplierBytes.toString('utf8').replace(/\r\n/g, '\n');
const local = readFileSync(resolve(root, SQUIRREL_TEMPLATE_REL), 'utf8').replace(/\r\n/g, '\n');
const stripNotice = text => text.replace(/<!--[\s\S]*?-->\n/, '');
const maker = () => buildForgeConfig().makers.find(m => m.name === SQUIRREL_MAKER).config;
const files = xml => [...xml.matchAll(/<file src="([^"]*)" target="([^"]*)" \/>/g)].map(m => ({ src: m[1], target: m[2] }));
const metadata = xml => xml.match(/<metadata>[\s\S]*?<\/metadata>/)[0];
const base = {
  name: 'muse_code_desktop_windows', title: 'MuxCode', version: '0.1.0-beta1319-review',
  authors: 'Abdulaziz Alakhras', owners: 'MuxCode Contributors',
  description: 'MuxCode — Independent desktop coding client', copyright: 'Copyright (c) 2026 Abdulaziz Alakhras',
  exe: 'muxcode.exe', additionalFiles: [],
  iconUrl: 'https://raw.githubusercontent.com/electron/electron/main/shell/browser/resources/win/electron.ico',
};
const requiredFiles = [
  { src: 'LICENSES.chromium.html', target: 'lib\\net45\\LICENSES.chromium.html' },
  { src: 'version', target: 'lib\\net45\\version' },
];
const scratch = mkdtempSync(join(tmpdir(), 'muxcode-nuspec-test-'));
after(() => {
  assert(resolve(scratch).startsWith(resolve(tmpdir()) + sep));
  assert(scratch.includes('muxcode-nuspec-test-'));
  rmSync(scratch, { recursive: true, force: true });
});

test('template derives from the selected supplier with only optional iconUrl behavior changed', () => {
  assert.equal(require('electron-winstaller/package.json').version, '5.4.4');
  assert.equal(createHash('sha256').update(supplierBytes).digest('hex'), '3f0e422fddae1d1656503cd8d06767b0a4bbcfc279d6e8774dcb8bd3a46de1b0');
  assert(local.includes(readFileSync(require.resolve('electron-winstaller/LICENSE'), 'utf8').replace(/\r\n/g, '\n').trim()));
  const originalLine = '    <iconUrl><%- iconUrl %></iconUrl>\n';
  assert.equal(stripNotice(local), supplier.replace(originalLine, '<% if (iconUrl) { %>' + originalLine + '<% } %>'));
});

test('causal before/after: both mandatory root files were omitted; exact additionalFiles includes both', () => {
  const before = files(template(supplier)(base));
  // Neither exact file nor any existing root wildcard selects these names.
  for (const { src } of requiredFiles) {
    const matches = before.filter(f => {
      if (f.src.includes('\\')) return false;
      const re = '^' + f.src.split('*').map(s => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')).join('.*') + '$';
      return new RegExp(re, 'i').test(src);
    });
    assert.deepEqual(matches, [], 'baseline must miss ' + src);
  }
  const configured = maker();
  assert.deepEqual(configured.additionalFiles, requiredFiles);
  const afterFiles = files(template(local)({ ...base, ...configured }));
  assert.deepEqual(afterFiles, [...before, ...requiredFiles]);
  for (const wanted of requiredFiles) assert.equal(afterFiles.filter(f => f.src === wanted.src && f.target === wanted.target).length, 1);
  assert(afterFiles.some(f => f.src === 'Squirrel.exe' && f.target === 'lib\\net45\\squirrel.exe'));
  assert(afterFiles.some(f => f.src === 'muxcode.exe' && f.target === 'lib\\net45\\muxcode.exe'));
});

test('empty iconUrl omits the optional element and leaves all other metadata exact', () => {
  const before = template(supplier)(base);
  const afterXml = template(local)({ ...base, ...maker() });
  assert(before.includes('<iconUrl>' + base.iconUrl + '</iconUrl>'));
  assert(!afterXml.includes('<iconUrl>'));
  assert(!afterXml.includes('raw.githubusercontent.com'));
  assert.equal(metadata(afterXml), metadata(before).replace(/    <iconUrl>[^<]*<\/iconUrl>\n/, ''));
});

test('nonempty optional iconUrl and XML escaping preserve supplier rendering', () => {
  const escaped = { ...base, title: 'A & <B> "C"', authors: "Author's & Co", iconUrl: 'https://example.invalid/icon.ico?a=1&b=2' };
  assert.equal(stripNotice(template(local)(escaped)), template(supplier)(escaped));
  assert(template(local)(escaped).includes('A &amp; &lt;B&gt; &quot;C&quot;'));
  assert(!template(local)({ ...base, iconUrl: '' }).includes('<iconUrl>'));
});

test('effective config resolves a physical repository template and preserves identity and other makers', async () => {
  const config = await loadEffectiveForgeConfig();
  const actual = config.makers.find(m => m.name === SQUIRREL_MAKER).config;
  const raw = readDeclarativeForge();
  assert.equal(actual.nuspecTemplate, checkedPath(root, SQUIRREL_TEMPLATE_REL));
  assert(isAbsolute(actual.nuspecTemplate));
  assert.equal(relative(root, actual.nuspecTemplate).split(sep).join('/'), SQUIRREL_TEMPLATE_REL);
  assert(lstatSync(actual.nuspecTemplate).isFile());
  assert.equal(actual.iconUrl, '');
  for (const [key, value] of Object.entries(raw.makers.find(m => m.name === SQUIRREL_MAKER).config)) {
    if (key !== 'setupIcon' && key !== 'loadingGif') assert.deepEqual(actual[key], value, key);
  }
  assert.deepEqual(config.makers.filter(m => m.name !== SQUIRREL_MAKER), raw.makers.filter(m => m.name !== SQUIRREL_MAKER));
  // The installer mutates its metadata.additionalFiles array when optional
  // SwiftShader files exist. A subsequent config load must remain exact.
  actual.additionalFiles.push({ src: 'unexpected', target: 'unexpected' });
  assert.deepEqual(maker().additionalFiles, requiredFiles);
});

test('template path derives from module location, independent of foreign cwd', () => {
  const code = `import {buildForgeConfig,SQUIRREL_MAKER} from ${JSON.stringify(pathToFileURL(resolve(root, 'scripts/windows/forge-config.mjs')).href)}; console.log(JSON.stringify(buildForgeConfig().makers.find(m=>m.name===SQUIRREL_MAKER).config));`;
  const actual = JSON.parse(execFileSync(process.execPath, ['--input-type=module', '-e', code], { cwd: scratch, encoding: 'utf8', timeout: 10000, windowsHide: true }));
  assert.equal(actual.nuspecTemplate, resolve(root, SQUIRREL_TEMPLATE_REL));
  assert.deepEqual(actual.additionalFiles, requiredFiles);
});

test('template path guard rejects a linked parent and traversal', () => {
  mkdirSync(join(scratch, 'target'));
  symlinkSync(join(scratch, 'target'), join(scratch, 'linked'), process.platform === 'win32' ? 'junction' : 'dir');
  assert.throws(() => checkedPath(scratch, 'linked/template'), /symlink|junction|linked/);
  assert.throws(() => checkedPath(scratch, '../template'), /PACKAGE_INPUT/);
});
