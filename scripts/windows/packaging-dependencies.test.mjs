import assert from 'node:assert/strict';
import { cpSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve, sep } from 'node:path';
import { createRequire } from 'node:module';
import test from 'node:test';
import { capturePackagingDependencies, verifyPackagingDependencies } from './packaging-dependencies.mjs';
import { buildForgeConfig } from './forge-config.mjs';
const require = createRequire(import.meta.url);
const { userPathFilter } = require(join(dirname(require.resolve('@electron/packager')), 'copy-filter.js'));
const { Walker } = require('flora-colossus');
const integrity = 'sha512-' + Buffer.alloc(64,1).toString('base64');

function fixture(t) {
  const root = mkdtempSync(join(tmpdir(),'muxcode-package-deps-'));
  t.after(() => {
    assert.ok(resolve(root).startsWith(resolve(tmpdir()) + sep));
    assert.ok(root.includes('muxcode-package-deps-'));
    rmSync(root,{recursive:true,force:true});
  });
  const app = join(root,'apps/desktop'), asset = join(app,'node_modules/asset');
  mkdirSync(asset,{recursive:true});
  const appPkg = { name: 'synthetic-app', version: '1.0.0', dependencies: { hoisted: '1.0.0', asset: '1.0.0' } };
  const assetPkg = { name: 'asset', version: '1.0.0' };
  const lock = { lockfileVersion: 3, packages: {
    'apps/desktop': appPkg,
    'node_modules/hoisted': {version:'1.0.0',resolved:'https://registry.npmjs.org/hoisted/-/hoisted-1.0.0.tgz',integrity},
    'apps/desktop/node_modules/asset': {version:'1.0.0',resolved:'https://registry.npmjs.org/asset/-/asset-1.0.0.tgz',integrity},
  } };
  writeFileSync(join(app,'package.json'),JSON.stringify(appPkg));
  writeFileSync(join(asset,'package.json'),JSON.stringify(assetPkg));
  writeFileSync(join(asset,'asset.dat'),'SYNTHETIC_ASSET');
  mkdirSync(join(root,'node_modules/hoisted'),{recursive:true});
  writeFileSync(join(root,'node_modules/hoisted/package.json'),JSON.stringify({name:'hoisted',version:'1.0.0'}));
  const saveLock = () => writeFileSync(join(root,'package-lock.json'),JSON.stringify(lock));
  saveLock();
  return { root, app, asset, lock, appPkg, assetPkg, saveLock, capture: () => capturePackagingDependencies({repoRoot:root}) };
}

test('causal workspace regression: actual Flora and Packager filter fail before, effective filter passes after', async t => {
  const f = fixture(t);
  await assert.rejects(new Walker(f.app).walkTree(),/Failed to locate module "hoisted"/);
  const before = userPathFilter({dir:f.app,prune:true,out:join(f.root,'out')});
  await assert.rejects(before(f.asset),/Failed to locate module "hoisted"/);
  const snapshot = f.capture(), config = buildForgeConfig().packagerConfig;
  assert.equal(config.prune,false);
  assert.equal(config.derefSymlinks,false);
  assert.equal(config.beforeCopy.length,1);
  assert.equal(config.afterCopy.length,1);
  const after = userPathFilter({dir:f.app,prune:config.prune,out:join(f.root,'out'),ignore:raw=> !snapshot.files.some(row=>'/'+row.path===raw)});
  assert.equal(await after(f.asset),true);
  assert.equal(await after(join(f.asset,'asset.dat')),true);
  assert.equal(await after(join(f.app,'node_modules/unknown')),false);
  const copy = join(f.root,'copied');mkdirSync(copy);
  cpSync(join(f.app,'node_modules'),join(copy,'node_modules'),{recursive:true});
  assert.equal(verifyPackagingDependencies(copy,snapshot).status,'PACKAGING_DEPENDENCIES_PASS');
  assert.equal(snapshot.modules[0].integrity,integrity);
});

for (const [name,alter,pattern] of [
  ['unknown dependency',f=>{mkdirSync(join(f.app,'node_modules/unlisted'));writeFileSync(join(f.app,'node_modules/unlisted/package.json'),'{}');},/absent from production/],
  ['unknown nested dependency',f=>{mkdirSync(join(f.asset,'node_modules/unlisted'),{recursive:true});},/absent from production/],
  ['unowned module-root file',f=>writeFileSync(join(f.app,'node_modules/sentinel.txt'),'PRIVATE_SYNTHETIC'),/absent from production/],
  ['dev dependency',f=>{f.lock.packages['apps/desktop/node_modules/asset'].dev=true;f.saveLock();},/dev, linked/],
  ['link-marked lock entry',f=>{f.lock.packages['apps/desktop/node_modules/asset'].link=true;f.saveLock();},/dev, linked/],
  ['wrong platform',f=>{f.lock.packages['apps/desktop/node_modules/asset'].os=['linux'];f.saveLock();},/wrong-platform/],
  ['wrong architecture',f=>{f.lock.packages['apps/desktop/node_modules/asset'].cpu=['arm64'];f.saveLock();},/wrong-platform/],
  ['missing selected optional module',f=>{rmSync(f.asset,{recursive:true});f.lock.packages['apps/desktop/node_modules/asset'].optional=true;f.saveLock();},/dependency missing/],
  ['wrong package version',f=>writeFileSync(join(f.asset,'package.json'),JSON.stringify({...f.assetPkg,version:'9.9.9'})),/identity or lock provenance/],
  ['missing package and lock version',f=>{delete f.assetPkg.version;delete f.lock.packages['apps/desktop/node_modules/asset'].version;writeFileSync(join(f.asset,'package.json'),JSON.stringify(f.assetPkg));f.saveLock();},/identity or lock provenance/],
  ['invalid matching version',f=>{f.assetPkg.version=f.lock.packages['apps/desktop/node_modules/asset'].version='NOT_A_VERSION';writeFileSync(join(f.asset,'package.json'),JSON.stringify(f.assetPkg));f.saveLock();},/identity or lock provenance/],
  ['noncanonical matching version',f=>{f.assetPkg.version=f.lock.packages['apps/desktop/node_modules/asset'].version='v1.0.0';writeFileSync(join(f.asset,'package.json'),JSON.stringify(f.assetPkg));f.saveLock();},/identity or lock provenance/],
  ['wrong package name',f=>writeFileSync(join(f.asset,'package.json'),JSON.stringify({...f.assetPkg,name:'substitute'})),/identity or lock provenance/],
  ['lock provenance absent',f=>{delete f.lock.packages['apps/desktop/node_modules/asset'].integrity;f.saveLock();},/identity or lock provenance/],
  ['malformed SHA512 base64',f=>{f.lock.packages['apps/desktop/node_modules/asset'].integrity='sha512-A';f.saveLock();},/identity or lock provenance/],
  ['short SHA512 digest',f=>{f.lock.packages['apps/desktop/node_modules/asset'].integrity='sha512-'+Buffer.alloc(63,1).toString('base64');f.saveLock();},/identity or lock provenance/],
  ['noncanonical SHA512 base64 padding bits',f=>{f.lock.packages['apps/desktop/node_modules/asset'].integrity=integrity.slice(0,-3)+'R==';f.saveLock();},/identity or lock provenance/],
  ['unexpected local file registry',f=>{f.lock.packages['apps/desktop/node_modules/asset'].resolved='file:///private/module';f.saveLock();},/identity or lock provenance/],
  ['app lock drift',f=>{f.lock.packages['apps/desktop'].dependencies.asset='^1.0.0';f.saveLock();},/app\/lock dependency metadata/],
  ['dependency lock graph drift',f=>writeFileSync(join(f.asset,'package.json'),JSON.stringify({...f.assetPkg,dependencies:{extra:'1.0.0'}})),/dependency\/lock metadata/],
]) test('rejects '+name,t=>{const f=fixture(t);alter(f);assert.throws(f.capture,pattern);});

test('true junction/symlink dependency rejected without visiting target',t=>{
  const f=fixture(t), target=join(f.root,'synthetic-private');mkdirSync(target);
  writeFileSync(join(target,'sentinel.txt'),'SYNTHETIC_ONLY');
  symlinkSync(target,join(f.asset,'private-link'),process.platform==='win32'?'junction':'dir');
  assert.throws(f.capture,/linked or special/);
});

for (const [name,alter] of [
  ['changed bytes',f=>writeFileSync(join(f.asset,'asset.dat'),'TAMPERED')],
  ['missing file',f=>rmSync(join(f.asset,'asset.dat'))],
  ['extra file',f=>writeFileSync(join(f.asset,'extra.dat'),'EXTRA')],
  ['lock change',f=>{f.lock.extra='changed';f.saveLock();}],
]) test('post-copy verification rejects '+name,t=>{
  const f=fixture(t),snapshot=f.capture();alter(f);
  assert.throws(()=>verifyPackagingDependencies(f.app,snapshot),/inventory or bytes differ|lockfile changed/);
});

test('frozen source inventory cannot be relaxed after capture',t=>{
  const f=fixture(t),snapshot=f.capture();
  assert.throws(()=>snapshot.files.pop(),TypeError);
  assert.throws(()=>{snapshot.modules[0].path='node_modules/unlisted';},TypeError);
  assert.equal(readFileSync(join(f.root,'package-lock.json'),'utf8'),JSON.stringify(f.lock));
});
