// Independent causal regressions. Uses only fresh os.tmpdir fixtures; no shipping artifacts.
import test from 'node:test';import assert from 'node:assert/strict';import fs from 'node:fs';import path from 'node:path';import os from 'node:os';
import {writeReleaseManifest} from './write-release-manifest.mjs';
function fixture(label){const dir=fs.mkdtempSync(path.join(os.tmpdir(),'manifest-review-'+label+'-')),p={input:path.join(dir,'input.json'),output:path.join(dir,'release.json'),receipt:path.join(dir,'receipt.json')};fs.writeFileSync(p.input,'{"releaseReadyClaim":false}');return p;}
test('final binding refuses input, output, receipt and output-hardlink changes during receipt write',()=>{
 for(const target of ['input','output','receipt','output-hardlink']){const p=fixture(target),open=fs.openSync,write=fs.writeSync,files=new Map();let seam=false;
  fs.openSync=function(file,...args){const fd=open.call(this,file,...args);files.set(fd,file);return fd;};
  fs.writeSync=function(fd,...args){const count=write.call(this,fd,...args);if(files.get(fd)===p.receipt&&!seam){seam=true;if(target==='output-hardlink')fs.linkSync(p.output,p.output+'.alias');else fs.writeFileSync(p[target],'{"releaseReadyClaim":true}\n');}return count;};
  try{assert.throws(()=>writeReleaseManifest(p),/identity changed|readback mismatch|content changed/);}finally{fs.openSync=open;fs.writeSync=write;}assert(seam,target+' seam must be exercised');
 }
});
for(const sameBytes of [false,true])test('initial physical input identity survives '+(sameBytes?'byte-identical':'changed-byte')+' replacement before open',()=>{
 const p=fixture(sameBytes?'same':'changed'),original=fs.readFileSync(p.input),open=fs.openSync;let seam=false;
 fs.openSync=function(file,...args){if(file===p.input&&!seam){seam=true;fs.renameSync(p.input,p.input+'.preserved');fs.writeFileSync(p.input,sameBytes?original:'{"releaseReadyClaim":true}');}return open.call(this,file,...args);};
 try{assert.throws(()=>writeReleaseManifest(p),/identity changed/);}finally{fs.openSync=open;}assert(seam);assert(!fs.existsSync(p.output));assert(!fs.existsSync(p.receipt));assert.deepEqual(fs.readFileSync(p.input+'.preserved'),original);
});
test('growing input is read with the original bounded size and fails before output',()=>{
 const p=fixture('grow'),read=fs.readSync,initial=fs.statSync(p.input).size;let seam=false,maxBuffer=0;
 fs.readSync=function(fd,buffer,...args){maxBuffer=Math.max(maxBuffer,buffer.length);if(!seam){seam=true;fs.appendFileSync(p.input,' '.repeat(1024));}return read.call(this,fd,buffer,...args);};
 try{assert.throws(()=>writeReleaseManifest(p),/identity changed/);}finally{fs.readSync=read;}assert(seam);assert.equal(maxBuffer,initial);assert(!fs.existsSync(p.output));assert(!fs.existsSync(p.receipt));
});
