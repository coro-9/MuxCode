import {test} from 'node:test';
import assert from 'node:assert/strict';
import {packagedArtifactManifest} from './packaged-manifest.js';
const files=[{path:'b.dll',sha256:'a'.repeat(64),bytes:1},{path:'a.exe',sha256:'b'.repeat(64),bytes:2}];
const manifest={name:'SYNTHETIC_TOOL',version:'1',installedAt:'2026-11-07T00:00:00Z',sha256:'c'.repeat(64),files};
test('different provisioning times and enumeration order produce exact bundled metadata',()=>{
  const a=packagedArtifactManifest(manifest),b=packagedArtifactManifest({...manifest,installedAt:'2026-11-08T00:00:00Z',files:[...files].reverse()});
  assert.equal(JSON.stringify(a),JSON.stringify(b));assert.equal('installedAt' in a,false);assert.equal(manifest.installedAt,'2026-11-07T00:00:00Z');assert.equal(manifest.files[0].path,'b.dll');assert.equal(a.sha256,manifest.sha256);
});
test('missing or malformed provisioning/file identity fails closed',()=>{
  for(const input of [null,[],{...manifest,installedAt:undefined},{...manifest,installedAt:'bad'},{...manifest,files:[]},{...manifest,files:[{...files[0],sha256:'wrong'}]}])assert.throws(()=>packagedArtifactManifest(input));
});
