// Bounded synthetic archives exercise branding gates without packaging or
// executing an installer. The tiny NUPKG is only an embedded-byte oracle.
import assert from 'node:assert/strict';
import { after, test } from 'node:test';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import crypto from 'node:crypto';
import zlib from 'node:zlib';
import { createRequire } from 'node:module';
import { execFileSync } from 'node:child_process';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { verifyCanonicalSetupZip } from './setup-rewrite.mjs';
import { verifyCanonicalSetup } from './verify-canonical-setup.mjs';
import { selectedSquirrelPackageName, squirrelPackageName } from './squirrel-package-identity.mjs';
import { NAMES, squirrelPackageName as stagePackageName } from './canonical-artifact-stage.mjs';

const require = createRequire(import.meta.url);
const { PINS, verifySetupBinding } = require('./verify-setup-payload.cjs');
const here = path.dirname(fileURLToPath(import.meta.url));
const root = path.resolve(here, '../..');
const temporaryRoot = fs.realpathSync.native(os.tmpdir());
const scratch = fs.mkdtempSync(path.join(temporaryRoot, 'muxcode-loading-gif-'));
after(() => {
  assert.equal(path.dirname(scratch), temporaryRoot);
  assert.match(path.basename(scratch), /^muxcode-loading-gif-/);
  fs.rmSync(scratch, { recursive: true, force: true });
});

const hash = (bytes, algorithm = 'sha256') => crypto.createHash(algorithm).update(bytes).digest('hex');
function smallInput(file, limit = 3 * 1024 * 1024) {
  const stat = fs.lstatSync(file);
  assert.ok(stat.isFile() && !stat.isSymbolicLink() && stat.size > 0 && stat.size <= limit);
  return fs.readFileSync(file);
}
const branded = smallInput(path.join(here, 'assets/muxcode-loading.gif'), 1024 * 1024);
const green = smallInput(path.join(root, 'node_modules/electron-winstaller/resources/install-spinner.gif'), 1024 * 1024);
const updater = smallInput(path.join(root, 'node_modules/electron-winstaller/vendor/Squirrel.exe'));
const icon = smallInput(path.join(root, 'apps/desktop/assets/icon.ico'), 1024 * 1024);
const appVersion = JSON.parse(fs.readFileSync(path.join(root, 'apps/desktop/package.json'), 'utf8')).version;
const packageName = `muse_code_desktop_windows-${require('electron-winstaller').convertVersion(appVersion)}-full.nupkg`;
const historicalPackageName = 'muse_code_desktop_windows-0.1.0-beta1319-review-full.nupkg';

function fixtureFiles(label, background, name = packageName) {
  const directory = path.join(scratch, label);
  fs.mkdirSync(directory);
  const packageBytes = Buffer.from('Synthetic embedded-byte oracle; not an installable package.');
  const releaseBytes = Buffer.from(`\ufeff${hash(packageBytes, 'sha1').toUpperCase()} ${name} ${packageBytes.length}`);
  const nupkg = path.join(directory, name), releases = path.join(directory, 'RELEASES');
  fs.writeFileSync(nupkg, packageBytes, { flag: 'wx' });
  fs.writeFileSync(releases, releaseBytes, { flag: 'wx' });
  return {
    directory, nupkg, releases,
    entries: new Map([['background.gif', background], ['Update.exe', updater], ['setupIcon.ico', icon], [name, packageBytes], ['RELEASES', releaseBytes]]),
  };
}

function zipBytes(entries, compression) {
  const localParts = [], centralParts = [];
  let localOffset = 0;
  for (const [name, bytes] of [...entries].sort(([a], [b]) => a < b ? -1 : a > b ? 1 : 0)) {
    const filename = Buffer.from(name), body = compression === 8 ? zlib.deflateRawSync(bytes) : bytes;
    const local = Buffer.alloc(30 + filename.length), central = Buffer.alloc(46 + filename.length);
    const crc = zlib.crc32(bytes);
    local.writeUInt32LE(0x04034b50, 0);
    local.writeUInt16LE(20, 4);
    local.writeUInt16LE(compression, 8);
    local.writeUInt16LE(33, 12);
    local.writeUInt32LE(crc, 14);
    local.writeUInt32LE(body.length, 18);
    local.writeUInt32LE(bytes.length, 22);
    local.writeUInt16LE(filename.length, 26);
    filename.copy(local, 30);
    central.writeUInt32LE(0x02014b50, 0);
    central.writeUInt16LE(20, 4);
    local.copy(central, 6, 4, 26);
    central.writeUInt16LE(filename.length, 28);
    central.writeUInt32LE(localOffset, 42);
    filename.copy(central, 46);
    localParts.push(local, body);
    centralParts.push(central);
    localOffset += local.length + body.length;
  }
  const central = Buffer.concat(centralParts), end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50, 0);
  end.writeUInt16LE(entries.size, 8);
  end.writeUInt16LE(entries.size, 10);
  end.writeUInt32LE(central.length, 12);
  end.writeUInt32LE(localOffset, 16);
  return Buffer.concat([...localParts, central, end]);
}

function syntheticSetup(archive) {
  // Minimal parser fixture, deliberately not a runnable supplier executable.
  const header = Buffer.alloc(512), resource = Buffer.alloc(100);
  header.write('MZ'); header.writeUInt32LE(128, 60); header.writeUInt32LE(0x4550, 128);
  header.writeUInt16LE(0x14c, 132); header.writeUInt16LE(1, 134); header.writeUInt16LE(224, 148);
  const optional = 152, section = optional + 224;
  header.writeUInt16LE(0x10b, optional); header.writeUInt32LE(512, optional + 60);
  header.writeUInt32LE(16, optional + 92); header.writeUInt32LE(4096, optional + 112);
  header.writeUInt32LE(resource.length + archive.length, optional + 116);
  header.write('.rsrc', section); header.writeUInt32LE(resource.length + archive.length, section + 8);
  header.writeUInt32LE(4096, section + 12); header.writeUInt32LE(resource.length + archive.length, section + 16);
  header.writeUInt32LE(header.length, section + 20);
  resource.writeUInt16LE(1, 12); resource.writeUInt32LE(0x80000048, 16); resource.writeUInt32LE(0x80000018, 20);
  resource.writeUInt16LE(1, 38); resource.writeUInt32LE(131, 40); resource.writeUInt32LE(0x80000030, 44);
  resource.writeUInt16LE(1, 62); resource.writeUInt32LE(1033, 64); resource.writeUInt32LE(84, 68);
  resource.writeUInt16LE(4, 72); resource.write('DATA', 74, 'utf16le');
  resource.writeUInt32LE(4096 + resource.length, 84); resource.writeUInt32LE(archive.length, 88);
  resource.writeUInt32LE(1252, 92);
  return Buffer.concat([header, resource, archive]);
}

test('raw Setup binding accepts the exact branded background in its native resource', async () => {
  assert.equal(hash(branded), PINS.background);
  assert.notEqual(hash(branded), hash(green));
  const fixture = fixtureFiles('raw-branded', branded);
  const setup = path.join(fixture.directory, 'synthetic-setup.bin');
  fs.writeFileSync(setup, syntheticSetup(zipBytes(fixture.entries, 8)), { flag: 'wx' });
  const result = await verifySetupBinding({ setup, nupkg: fixture.nupkg, releases: fixture.releases });
  assert.equal(result.status, 'SETUP_EXTERNAL_PAYLOAD_BINDING_PASS');
  assert.equal(result.background.file, path.join(here, 'assets/muxcode-loading.gif'));
  assert.deepEqual(result.resource.keys, ['DATA', 131, 1033]);
  assert.equal(result.embedded.entries.find(entry => entry.name === 'background.gif').sha256, hash(branded));
  assert.equal(result.installerExecuted, false);
});

test('raw Setup binding rejects the prior green spinner and same-size branded tampering', async () => {
  const tampered = Buffer.from(branded); tampered[tampered.length - 1] ^= 1;
  for (const [label, background] of [['raw-green', green], ['raw-tampered', tampered]]) {
    const fixture = fixtureFiles(label, background), setup = path.join(fixture.directory, 'synthetic-setup.bin');
    fs.writeFileSync(setup, syntheticSetup(zipBytes(fixture.entries, 8)), { flag: 'wx' });
    await assert.rejects(verifySetupBinding({ setup, nupkg: fixture.nupkg, releases: fixture.releases }), /embedded size differs|embedded bytes differ from external pin: background\.gif/);
  }
});

test('canonical ZIP gate requires the branded GIF for the selected current product version', () => {
  for (const [label, background] of [['canonical-branded', branded], ['canonical-green', green]]) {
    const fixture = fixtureFiles(label, background), archive = path.join(fixture.directory, 'synthetic-data.zip');
    fs.writeFileSync(archive, zipBytes(fixture.entries, 0), { flag: 'wx' });
    const verify = () => verifyCanonicalSetupZip({ archive, nupkg: fixture.nupkg, releases: fixture.releases });
    if (background === branded) {
      const result = verify();
      assert.equal(result.entries.find(entry => entry.name === 'background.gif').sha256, hash(branded));
    } else assert.throws(verify, /canonical STORE0 metadata|canonical entry CRC\/identity/);
  }
});

test('canonical validators select the local product identity and reject stale or foreign filenames', () => {
  assert.equal(selectedSquirrelPackageName(), packageName);
  assert.equal(NAMES.nupkg, packageName);
  assert.equal(stagePackageName('0.1.0-beta.13.19-review'), historicalPackageName);
  assert.equal(squirrelPackageName('1.0.1'), 'muse_code_desktop_windows-1.0.1-full.nupkg');
  assert.equal(squirrelPackageName('0.1.0-beta.13.19-review'), historicalPackageName);
  for (const version of ['../1.0.1', '01.0.1', '1.0.1+other', '1.0.1-unknown', '', null]) {
    assert.throws(() => squirrelPackageName(version), /unsupported Squirrel product version/);
  }
  const missing = path.join(scratch, 'not-created');
  for (const name of [historicalPackageName, 'muse_code_desktop_windows-1.0.0-full.nupkg', 'other_product-1.0.1-full.nupkg']) {
    const nupkg = path.join(scratch, name);
    assert.throws(() => verifyCanonicalSetupZip({ archive: missing, nupkg, releases: missing }), /selected package filename/);
    assert.throws(() => verifyCanonicalSetup({ setup: missing, nupkg, releases: missing }), /selected package basename/);
  }
  // A current basename reaches the physical input checks instead of the old
  // stale-version rejection. The non-existent path is never created or opened.
  assert.throws(() => verifyCanonicalSetup({ setup: missing, nupkg: path.join(scratch, packageName), releases: missing }), error => error.code === 'ENOENT');
});

test('an isolated manifest-selected beta fixture retains canonical archive compatibility', () => {
  const fixture = fixtureFiles('canonical-selected-beta', branded, historicalPackageName);
  const archive = path.join(fixture.directory, 'synthetic-data.zip');
  fs.writeFileSync(archive, zipBytes(fixture.entries, 0), { flag: 'wx' });
  const fixtureRoot = path.join(scratch, 'beta-source'), fixtureWindows = path.join(fixtureRoot, 'scripts/windows');
  fs.mkdirSync(fixtureWindows, { recursive: true });
  fs.mkdirSync(path.join(fixtureRoot, 'apps/desktop'), { recursive: true });
  for (const name of ['squirrel-package-identity.mjs', 'setup-version-resource.mjs', 'canonical-zip.mjs', 'setup-rewrite.mjs', 'setup-profile.json']) {
    fs.writeFileSync(path.join(fixtureWindows, name), smallInput(path.join(here, name)), { flag: 'wx' });
  }
  const manifestBytes = JSON.stringify({ type: 'module', version: '0.1.0-beta.13.19-review' });
  fs.writeFileSync(path.join(fixtureRoot, 'package.json'), manifestBytes, { flag: 'wx' });
  const fixtureAppManifest = path.join(fixtureRoot, 'apps/desktop/package.json');
  fs.writeFileSync(fixtureAppManifest, manifestBytes, { flag: 'wx' });
  const script = `import {verifyCanonicalSetupZip} from ${JSON.stringify(pathToFileURL(path.join(fixtureWindows, 'setup-rewrite.mjs')).href)};
try { const result = verifyCanonicalSetupZip(${JSON.stringify({ archive, nupkg: fixture.nupkg, releases: fixture.releases })}); console.log(JSON.stringify({ names: result.entries.map(entry => entry.name) })); }
catch (error) { console.log(JSON.stringify({ error: error.message })); }`;
  const probe = () => JSON.parse(execFileSync(process.execPath, ['--input-type=module', '-e', script], {
    cwd: temporaryRoot, encoding: 'utf8', timeout: 10000, windowsHide: true,
    env: { ...process.env, NODE_PATH: path.join(root, 'node_modules') },
  }));
  assert.ok(probe().names.includes(historicalPackageName));
  fs.writeFileSync(fixtureAppManifest, JSON.stringify({ version: '1.0.1' }));
  assert.match(probe().error, /root and desktop product versions differ/);
  fs.writeFileSync(fixtureAppManifest, manifestBytes);
  const changedScript = `import fs from 'node:fs';
import {selectedSquirrelPackageIdentity} from ${JSON.stringify(pathToFileURL(path.join(fixtureWindows, 'squirrel-package-identity.mjs')).href)};
const selection = selectedSquirrelPackageIdentity(); fs.appendFileSync(${JSON.stringify(fixtureAppManifest)}, '\\n');
try { selection.assertUnchanged(); console.log('unexpected acceptance'); } catch (error) { console.log(error.message); }`;
  assert.match(execFileSync(process.execPath, ['--input-type=module', '-e', changedScript], {
    cwd: temporaryRoot, encoding: 'utf8', timeout: 10000, windowsHide: true,
    env: { ...process.env, NODE_PATH: path.join(root, 'node_modules') },
  }), /selected manifest changed/);
});
