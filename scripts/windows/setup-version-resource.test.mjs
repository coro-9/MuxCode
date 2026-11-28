import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { createHash } from 'node:crypto';
import { expectedSetupVersionResource, selectedSetupVersionResource, deriveSetupVersionProfile } from './setup-version-resource.mjs';
const sha=bytes=>createHash('sha256').update(bytes).digest('hex');
const description='MuxCode — Independent desktop coding client';
const current={version:'1.0.1',description,authors:'Abdulaziz Alakhras',copyright:'Copyright (c) 2026 Abdulaziz Alakhras'};
const base=JSON.parse(fs.readFileSync(new URL('./setup-profile.json',import.meta.url)));
test('exact supplier encoding reproduces both previously verified version resources',()=>{
 const stable=expectedSetupVersionResource({...current,version:'1.0.0'});
 assert.equal(stable.length,908);assert.equal(sha(stable),'2bf81598fa37013ca02a0ce8a20cf5c466ba81b354fa1508c639a82d70e14ea6');
 const beta=expectedSetupVersionResource({version:'0.1.0-beta.13.19-review',description,authors:'MuxCode Contributors',copyright:'Copyright (c) 2026 MuxCode Contributors'});
 assert.equal(beta.length,980);assert.equal(sha(beta),'a8ab1238f13e1fe9e00690621183254445215f45bc87e465c9ed61dd8d44634d');
});
test('current resource derives only from fixed staged maker/version identity',()=>{
 const selected=selectedSetupVersionResource();assert.equal(selected.version,'1.0.1');
 assert.deepEqual(selected.bytes,expectedSetupVersionResource(current));selected.assertUnchanged();
 const prior=expectedSetupVersionResource({...current,version:'1.0.0'});assert.notEqual(sha(prior),selected.sha256);
});
test('derived layout changes only VERSIONINFO and subsequent tail offsets',()=>{
 const bytes=expectedSetupVersionResource(current),derived=deriveSetupVersionProfile(base,bytes);
 const index=base.resources.findIndex(r=>r.keys[0]===16),delta=bytes.length-base.resources[index].size;
 assert.equal(delta,-72);assert.equal(derived.tailSize,base.tailSize+delta);
 assert.deepEqual(derived.sections,base.sections);assert.equal(derived.normalizedHeaderSha256,base.normalizedHeaderSha256);
 for(let at=0;at<base.resources.length;at++){
  const expected=structuredClone(base.resources[at]);
  if(at===index){expected.size=bytes.length;expected.sha256=sha(bytes);}else if(at>index)expected.tailOffset+=delta;
  assert.deepEqual(derived.resources[at],expected);
 }
});
test('unsupported/oversized version fields are refused instead of broad resource exceptions',()=>{
 for(const fields of [{version:'1.0.1/other'},{version:'65536.0.0'},{authors:'bad\0author'},{description:'x'.repeat(257)}])assert.throws(()=>expectedSetupVersionResource({...current,...fields}));
 assert.throws(()=>deriveSetupVersionProfile(base,Buffer.alloc(16388)));
});
