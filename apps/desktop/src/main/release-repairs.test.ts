// AUTHOR SYNTHETIC regressions. No production configuration or installer authority.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { updateFixture } from './app-updates.fixture.js';
import { validGitHubSource, publisherIdentitySha256, type GitHubUpdateSource } from './github-update-discovery.js';
import { createPublicKey } from 'node:crypto';
import { createAutomaticUpdateDriver } from './update-auto.js';
import type { AppUpdateController } from './app-updates.js';

test('F01 legacy and explicit Authenticode preserve distinct certificate and metadata public key identities',()=>{
  const {source}=updateFixture();assert.ok(validGitHubSource(source));assert.equal(publisherIdentitySha256(source),'c'.repeat(64));
  assert.ok(validGitHubSource({...source,publisherSignature:'authenticode'}));
});
test('F01 explicit manifest configuration accepts only its exact public SPKI pin',()=>{
  const {source}=updateFixture(),{publisherCertificateSha256,...base}=source;
  const pin=createHash('sha256').update(createPublicKey(source.publisher.publicKeyPem).export({format:'der',type:'spki'})).digest('hex');
  const manifest:GitHubUpdateSource={...base,publisherSignature:'ed25519-manifest',publisherKeySpkiSha256:pin};
  assert.ok(validGitHubSource(manifest));assert.equal(publisherIdentitySha256(manifest),pin);
  for(const bad of [{...manifest,publisherKeySpkiSha256:'a'.repeat(64)},{...manifest,publisherCertificateSha256},
    {...manifest,publisherSignature:undefined},{...source,publisherCertificateSha256:pin},{...source,publisherSignature:'wrong'},
    {...source,publisherCertificateSha256:'0'.repeat(64)},{...source,publisherKeySpkiSha256:pin}])assert.equal(validGitHubSource(bad as GitHubUpdateSource),false);
});
test('F05 dispose during async resume prevents discovery, download and commit',async()=>{
  let release!:()=>void;const wait=new Promise<void>(r=>release=r),events:string[]=[];
  const controller={
    subscribe:()=>()=>{}, presentation:()=>({state:'current'}),
    async resumePrepared(){events.push('resume');await wait;return{state:'current'};},
    async check(){events.push('check');return{state:'current'};},
    async action(){events.push('download');},exitApply(){events.push('apply');}
  } as unknown as AppUpdateController;
  const driver=createAutomaticUpdateDriver({controller:()=>controller,running:()=>true});
  driver.begin();driver.begin();await new Promise(r=>setImmediate(r));
  assert.deepEqual(events,['resume']);
  driver.dispose();release();await new Promise(r=>setImmediate(r));
  assert.deepEqual(events,['resume']);assert.equal(driver.exitApplyCommit(),null);
});
test('F05 rejected resume prevents discovery and thrown resume cannot interrupt startup',async()=>{
  for(const kind of ['blocked','throws']){
    let checked=0,resumed=0;
    const controller={subscribe:()=>()=>{},presentation:()=>({state:'current'}),
      async resumePrepared(){resumed++;if(kind==='throws')throw Error('SYNTHETIC');return{state:'blocked'};},
      async check(){checked++;}} as unknown as AppUpdateController;
    const driver=createAutomaticUpdateDriver({controller:()=>controller,running:()=>true});driver.begin();await new Promise(r=>setImmediate(r));
    assert.equal(resumed,1);assert.equal(checked,0);
  }
});
