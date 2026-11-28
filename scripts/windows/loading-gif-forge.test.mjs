import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { createHash } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { LOADING_GIF_REL, SQUIRREL_MAKER, resolveLoadingGif, readDeclarativeForge, loadMakeTargets, loadEffectiveForgeConfig } from './forge-config.mjs';

const root=path.resolve(path.dirname(fileURLToPath(import.meta.url)),'../..');
const expected='a12b67cd73467184d3ccfc473a5c476ac79e90251d7fa4d46a8e15d4c7922b47';
const digest=b=>createHash('sha256').update(b).digest('hex');
test('approved maker-only GIF bytes and animation provenance match',()=>{
 const gif=fs.readFileSync(resolveLoadingGif()),meta=JSON.parse(fs.readFileSync(path.join(root,'scripts/windows/assets/muxcode-loading.json')));
 assert.equal(digest(gif),expected);assert.equal(gif.length,266798);assert.equal(meta.sha256,expected);
 assert.equal(gif.subarray(0,6).toString(),'GIF89a');assert.equal(gif.readUInt16LE(6),400);assert.equal(gif.readUInt16LE(8),300);
 assert.equal(meta.frames,48);assert.equal(meta.frameDelayCs,5);assert.equal(meta.loopCount,0);assert.ok(gif.includes(Buffer.from('NETSCAPE2.0')));
 assert.equal(meta.logo.sha256,'34ff2a46e87feec0a898952b4419b2ce2f35622845251e7153b6faa42c9f0327');
});
test('both supported Forge routes select absolute branded loadingGif',async()=>{
 const raw=readDeclarativeForge().makers.find(m=>m.name===SQUIRREL_MAKER).config;
 assert.equal(raw.loadingGif,'../../scripts/windows/assets/muxcode-loading.gif');assert.ok(!path.isAbsolute(raw.loadingGif));
 for(const config of [loadMakeTargets(),(await loadEffectiveForgeConfig()).makers]){
  const selected=config.find(m=>m.name===SQUIRREL_MAKER).config;
  assert.equal(selected.loadingGif,path.join(root,LOADING_GIF_REL));assert.ok(path.isAbsolute(selected.loadingGif));
  assert.equal(selected.name,raw.name);assert.equal(selected.exe,'muxcode.exe');assert.equal(selected.title,'MuxCode');assert.equal(selected.setupExe,raw.setupExe);
 }
});
test('loadingGif selection is independent of the invoking working directory',()=>{
 const module=pathToFileURL(path.join(root,'scripts/windows/forge-config.mjs')).href;
 const result=execFileSync(process.execPath,['--input-type=module','-e',`import {loadMakeTargets,SQUIRREL_MAKER} from ${JSON.stringify(module)};console.log(loadMakeTargets().find(m=>m.name===SQUIRREL_MAKER).config.loadingGif);`],{cwd:os.tmpdir(),encoding:'utf8',timeout:30000,windowsHide:true}).trim();
 assert.equal(result,resolveLoadingGif());
});
