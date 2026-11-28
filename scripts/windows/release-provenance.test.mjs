import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { componentProvenance, sourceIdentity, sha256 } from './release-provenance.mjs';
const root=resolve(dirname(fileURLToPath(import.meta.url)),'../..');
const read=rel=>JSON.parse(readFileSync(resolve(root,rel),'utf8'));
test('installed, selected and compatibility metadata retain their distinct meanings',()=>{
  const p=componentProvenance(read);
  assert.equal(p.packages['@muse-code/sdk'].installedVersion,'1.4.9');
  const codex=p.providers.find(p=>p.id==='codex');
  assert.equal(codex.selectedVersion,'0.163.0');
  assert.equal(codex.compatibilityReferenceVersion,'0.158.0');
  assert.equal(p.copilotSdkRuntime.selectedSdkVersion,'1.0.13');
  assert.equal(p.copilotSdkRuntime.selectedRuntimeVersion,'1.0.83');
  assert.equal(p.runtimeBytesVerified,false);
  assert.equal(p.nativeMuseHost,'USER_MANAGED_NOT_PROBED');
});
test('a stale installed manifest or selected pin fails without rewriting pins',()=>{
  for(const target of ['node_modules/@muse-code/sdk/package.json','package.json']) {
    assert.throws(()=>componentProvenance(rel=>{
      const data=read(rel); if(rel===target) {if(target==='package.json')data.dependencies['@muse-code/sdk']='0.1.1';else data.version='0.1.1';} return data;
    }),/PROVENANCE:.*mismatch/);
  }
  assert.throws(()=>componentProvenance(rel=>{const data=read(rel);if(rel==='apps/desktop/assets/runtime/copilot-sdk-manifest.json')data.sdkVersion='0.0.0';return data;}),/SDK\/runtime manifest mismatch/);
});
test('same HEAD with dirty source bytes produces a distinct scoped identity',()=>{
  const make=(body,status)=>sourceIdentity({head:'a'.repeat(40),status:Buffer.from(status),files:[{path:'apps/desktop/src/example.ts',sha256:sha256(body)}]});
  const clean=make('before',''),dirty=make('after',' M apps/desktop/src/example.ts\0');
  assert.equal(clean.gitHead,dirty.gitHead);assert.equal(clean.workingTreeDirty,false);assert.equal(dirty.workingTreeDirty,true);
  assert.notEqual(clean.sourceInputSha256,dirty.sourceInputSha256);assert.equal(dirty.headAloneIdentifiesBuild,false);
  assert.throws(()=>sourceIdentity({head:'',status:'',files:[]}),/HEAD unavailable/);
});
