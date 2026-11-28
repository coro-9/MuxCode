import {build} from 'esbuild';
import assert from 'node:assert/strict';
import {mkdir,readFile} from 'node:fs/promises';
import {join,resolve} from 'node:path';
import {pathToFileURL} from 'node:url';
import {createRequire} from 'node:module';
const require=createRequire(import.meta.url),out=resolve('scripts/muxboost/.build/beta9/build-tests');await mkdir(out,{recursive:true});
let checks=0;
for(const channel of ['production','review']) {
  const file=join(out,channel+'.mjs');await build({entryPoints:['apps/desktop/src/main/muxboost/review-entitlement.ts'],outfile:file,bundle:true,platform:'node',format:'esm',define:{__MUXBOOST_REVIEW_BUILD__:String(channel==='review')},logLevel:'silent'});
  const m=await import(pathToFileURL(file).href);process.env.MUXBOOST_REVIEW_BUILD='true';process.env.MUXCODE_BUILD_CHANNEL='review';
  assert.equal(m.reviewEntitlement(true).entitled,channel==='review');checks++;
  assert.equal(m.reviewEntitlement(true,false,0).entitled,false);checks++;
  assert.equal(m.reviewEntitlement(true,true,Date.parse(m.REVIEW_EXPIRES_AT)).entitled,false);checks++;
}
const file=join(out,'review-tests.mjs');await build({entryPoints:['scripts/muxboost/beta-nine-review-tests.ts'],outfile:file,bundle:true,platform:'node',format:'esm',external:['electron'],define:{__MUXBOOST_REVIEW_BUILD__:'true'},logLevel:'silent'});await import(pathToFileURL(file).href);
const {bundledSkillsFor}=await import(pathToFileURL(resolve('packages/shared-contracts/dist/bundled-skills.js')).href);
for(const id of ['muse','codex','copilot']){assert.equal(bundledSkillsFor(id).length,5);checks++;}
const winstaller=require('electron-winstaller');assert.equal(winstaller.convertVersion('0.1.0-beta.9-review'),'0.1.0-beta9-review');assert.ok(winstaller.convertVersion('0.1.0-beta.9-review')>winstaller.convertVersion('0.1.0-beta.8-review'));checks++;
const pkg=JSON.parse(await readFile('apps/desktop/package.json','utf8'));assert.equal(pkg.config.muxcodeForge.makers[0].config.name,'muse_code_desktop_windows');assert.equal(pkg.config.muxcodeForge.makers[0].config.exe,'muxcode.exe');checks++;
console.log(`${checks} build/production-lock/5-5-5/upgrade-identity assertions passed (plus the Node review harness tests).`);

