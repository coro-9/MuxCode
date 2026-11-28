import assert from 'node:assert/strict';
import { test as nodeTest } from 'node:test';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { createHash } from 'node:crypto';
import { qualifyUpdatePackage } from './qualify-update-package.mjs';
const hash = b => createHash('sha256').update(b).digest('hex');
const test = (name, fn) => nodeTest(name, { timeout: 10000 }, fn);
const id = 'muse_code_desktop_windows';
const nuspec = (pkg = id, version = '1.0.1', extra = '') => Buffer.from(`<package><metadata><id>${pkg}</id><version>${version}</version>${extra}</metadata></package>`);
const initial = () => [{ path: id + '.nuspec', data: nuspec() }, { path: 'lib/net45/muxcode.exe', data: Buffer.from('TEST ONLY NOT A PE') }];
function zip(rows) {
  // Minimal deterministic stored ZIP fixtures; fixed zero DOS times, no installer.
  const locals = [], central = []; let offset = 0;
  for (const row of rows) {
    const name = Buffer.from(row.path), data = row.data; let crc = 0xffffffff;
    for (const b of data) { crc ^= b; for (let n = 0; n < 8; n++) crc = (crc >>> 1) ^ ((crc & 1) ? 0xedb88320 : 0); }
    crc = (crc ^ 0xffffffff) >>> 0;
    const local = Buffer.alloc(30); local.writeUInt32LE(0x04034b50); local.writeUInt16LE(20,4); local.writeUInt32LE(crc,14); local.writeUInt32LE(data.length,18); local.writeUInt32LE(data.length,22); local.writeUInt16LE(name.length,26);
    const dir = Buffer.alloc(46); dir.writeUInt32LE(0x02014b50); dir.writeUInt16LE(20,4); dir.writeUInt16LE(20,6); dir.writeUInt32LE(crc,16); dir.writeUInt32LE(data.length,20); dir.writeUInt32LE(data.length,24); dir.writeUInt16LE(name.length,28); dir.writeUInt32LE(offset,42);
    locals.push(local,name,data); central.push(dir,name); offset += local.length + name.length + data.length;
  }
  const directory = Buffer.concat(central), end = Buffer.alloc(22); end.writeUInt32LE(0x06054b50); end.writeUInt16LE(rows.length,8); end.writeUInt16LE(rows.length,10); end.writeUInt32LE(directory.length,12); end.writeUInt32LE(offset,16);
  return Buffer.concat([...locals,directory,end]);
}
async function qualify(rows = initial(), changes = {}, expectedRows = rows) {
  const scratch = fs.mkdtempSync(path.join(os.tmpdir(), 'muxcode-package-qa-'));
  const file = path.join(scratch, `${id}-1.0.1-full.nupkg`); fs.writeFileSync(file, zip(rows));
  const plan = { schema: 1, packageId: id, platform: 'win32', arch: 'x64', version: '1.0.1', installedVersion: '1.0.0', sourceManifestSha256: 'a'.repeat(64),
    files: expectedRows.map(r => ({ path: r.path, bytes: r.data.length, sha256: hash(r.data) })), ...changes };
  return qualifyUpdatePackage(file, plan);
}
test('source-bound archive inventory works and cannot claim Windows signing/install acceptance', async () => {
  const result = await qualify(); assert.equal(result.status, 'OFFLINE_INVENTORY_MATCH');
  assert.equal(result.files.length, 2); assert.equal(result.installable, false); assert.equal(result.windowsSignature, 'NOT_VERIFIED');
  assert.equal(result.profileRead, false); assert.equal(result.extracted, false);
});
test('same fixture inputs reproduce identical package bytes', () => assert.deepEqual(zip(initial()), zip(initial())));
for (const changes of [{packageId:'drift'}, {platform:'linux'}, {arch:'arm64'}, {version:'1.0.0'}, {installedVersion:'1.0.1'}, {installedVersion:'2.0.0'}, {sourceManifestSha256:''}])
  test('invalid package/upgrade plan ' + JSON.stringify(changes), async () => { await assert.rejects(qualify(initial(), changes), /invalid identity|non-forward/); });
for (const [label, xml] of [['wrong id',nuspec('evil')], ['wrong version',nuspec(id,'9.0.0')],
  ['dependency',nuspec(id,'1.0.1','<dependencies><dependency id="unreviewed" version="1"/></dependencies>')],
  ['duplicate id',nuspec(id,'1.0.1','<id>evil</id>')],
  ['entity',Buffer.from('<!DOCTYPE package [<!ENTITY e SYSTEM "file:///C:/secret">]>' + nuspec())]])
  test('nuspec rejects ' + label, async () => { const rows = initial(); rows[0].data = xml; await assert.rejects(qualify(rows), /PACKAGE_QA:/); });
for (const unsafe of ['../escape.exe','/absolute.exe','C:/escape.exe','lib/net45/CON.exe','lib/net45/a.exe:stream','lib/net45/user-data/chats.db','lib/net45/profile/auth.json','lib/net45/signing.key','lib/net45/trailing.','lib\\net45\\alias.exe'])
  test('unsafe archive target rejected ' + unsafe, async () => { await assert.rejects(qualify([...initial(), {path:unsafe,data:Buffer.from('x')}]), /PACKAGE_/); });
test('unexpected executable outside selected inventory refused', async () => { await assert.rejects(qualify([...initial(), {path:'lib/net45/unknown.exe',data:Buffer.from('x')}], {}, initial()), /unexpected/); });
test('missing expected file refused', async () => { await assert.rejects(qualify(initial().slice(0,1), {}, initial()), /missing expected/); });
test('modified payload refused', async () => { const rows=initial(); rows[1].data=Buffer.from('TEST ONLY NOT A XX'); await assert.rejects(qualify(rows,{},initial()), /mismatch/); });
test('case aliases refused', async () => { const rows=initial(); rows.push({...rows[1],path:rows[1].path.toUpperCase()}); await assert.rejects(qualify(rows), /invalid expected/); });
test('rollback failure rehearsal preserves synthetic user data and restores old app bytes', () => {
  // Disposable filesystem state rehearsal only. This is not Squirrel behavior.
  const base=fs.mkdtempSync(path.join(os.tmpdir(),'muxcode-upgrade-model-'));
  const app=path.join(base,'app'), user=path.join(base,'isolated-user-data');fs.mkdirSync(app);fs.mkdirSync(user);
  const original=Buffer.from('TEST ONLY conversation'), old=Buffer.from('OLD TEST APP'), next=Buffer.from('NEW TEST APP');
  fs.writeFileSync(path.join(user,'conversation.txt'),original);fs.writeFileSync(path.join(app,'app.bin'),old);
  const backup=path.join(base,'rollback');fs.renameSync(app,backup);fs.mkdirSync(app);fs.writeFileSync(path.join(app,'app.bin'),next);
  const failed=path.join(base,'failed-candidate');fs.renameSync(app,failed);fs.renameSync(backup,app);
  assert.deepEqual(fs.readFileSync(path.join(app,'app.bin')),old);assert.deepEqual(fs.readFileSync(path.join(user,'conversation.txt')),original);
  assert.deepEqual(fs.readFileSync(path.join(failed,'app.bin')),next);
});
