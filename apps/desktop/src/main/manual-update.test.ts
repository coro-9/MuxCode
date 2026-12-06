import assert from 'node:assert/strict';
import {test} from 'node:test';
import {generateKeyPairSync,createHash,sign} from 'node:crypto';
import {mkdtemp,readFile,writeFile,readdir,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import path from 'node:path';
import {readInstallerBinding,saveVerifiedInstaller} from './manual-update-download.js';
import {createManualUpdateDownloads} from './manual-update.js';
import {requireOperation} from './operation-registry.js';
import { updateFixture } from './app-updates.fixture.js';
import type {GitHubTransport} from './github-update-discovery.js';
import type {AuthenticatedUpdateMetadata} from './windows-update-workflow.js';

const sha=(b:Buffer)=>createHash('sha256').update(b).digest('hex');
test('the trusted MAIN operation registry admits both zero-argument manual update handlers',()=>{
  for(const channel of ['app-update:manual-status','app-update:download-installer'])
    assert.equal(requireOperation(channel).schema,'Zero arguments');
});
function fixture() {
  const prior=updateFixture().source,keys=generateKeyPairSync('ed25519');
  const source={...prior,publisher:{...prior.publisher,publicKeyPem:keys.publicKey.export({format:'pem',type:'spki'}).toString()}};
  const setup=Buffer.from('test only — distinct integrated installer bytes');
  const release={ok:true,issuer:source.publisher.issuer,keyId:source.publisher.keyId,descriptor:{version:'1.2.3',sha256:'a'.repeat(64)}} as AuthenticatedUpdateMetadata;
  const body={purpose:'muxcode-windows-x64-installer-v1',repository:source.owner+'/'+source.repository,
    issuer:release.issuer,keyId:release.keyId,version:'1.2.3',packageSha256:release.descriptor.sha256,
    filename:'MuxCode-Desktop-Windows-Setup-x64.exe',bytes:setup.length,sha256:sha(setup)};
  const ctx={signal:new AbortController().signal,current:()=>true,installedVersion:'1.2.2',lastAcceptedVersion:'1.2.2',now:Date.now};
  function envelope(patch:object={}){const b=Buffer.from(JSON.stringify({...body,...patch}));return Buffer.from(JSON.stringify({installer:b.toString('base64'),signature:sign(null,b,keys.privateKey).toString('base64')}));}
  const transport=(bytes:Buffer):GitHubTransport=>async url=>({url,status:200,encoding:'identity',length:bytes.length,body:(async function*(){yield bytes;})(),close(){}});
  return {source,setup,release,body,ctx,transport,envelope};
}

test('an installer requires a distinct publisher signature binding its bytes to the same verified package',async()=>{
  const x=fixture();const good=await readInstallerBinding(x.source,x.transport(x.envelope()),x.ctx,x.release);
  assert.equal(good.sha256,sha(x.setup));assert.equal(good.size,x.setup.length);
  for(const edit of [{version:'1.3.0'},{packageSha256:'2'.repeat(64)},{filename:'Other.exe'},{purpose:'other'},{repository:'other/repo'},{bytes:-1},{issuer:'other'},{url:'https://example.com'}]){
    await assert.rejects(readInstallerBinding(x.source,x.transport(x.envelope(edit)),x.ctx,x.release));
  }
  const broken=JSON.parse(x.envelope().toString());broken.signature=Buffer.alloc(64).toString('base64');
  await assert.rejects(readInstallerBinding(x.source,x.transport(Buffer.from(JSON.stringify(broken))),x.ctx,x.release));
});

test('download exposes only fully verified bytes, preserves existing files and refuses revocation during transfer',async t=>{
  const x=fixture();const offer=await readInstallerBinding(x.source,x.transport(x.envelope()),x.ctx,x.release);
  const dir=await mkdtemp(path.join(tmpdir(),'muxcode-manual-test-'));
  t.after(()=>rm(dir,{recursive:true}));
  const saved=()=>saveVerifiedInstaller(x.source,x.transport(x.setup),x.ctx,offer,dir,async()=>offer);
  await assert.rejects(saveVerifiedInstaller(x.source,x.transport(Buffer.alloc(x.setup.length)),x.ctx,offer,dir,async()=>offer));
  await assert.rejects(saveVerifiedInstaller(x.source,x.transport(x.setup),x.ctx,offer,dir,async()=>null));
  assert.deepEqual(await readdir(dir),[]);
  if(process.platform==='win32'){
    let locked=false;
    await assert.rejects(saveVerifiedInstaller(x.source,x.transport(x.setup),x.ctx,offer,dir,async()=>{
      const [partial]=await readdir(dir);
      assert.match(partial,/^\.muxcode-.*\.part$/);
      await assert.rejects(writeFile(path.join(dir,partial),'replacement'),{code:'EBUSY'});
      locked=true;
      return null;
    }));
    assert.equal(locked,true,'the file remained read-only during the final release check');
    assert.deepEqual(await readdir(dir),[]);
  }
  const name=await saved();assert.deepEqual(await readFile(name),x.setup);
  if(process.platform==='win32')assert.match(await readFile(name+':Zone.Identifier','utf8'),/ZoneId=3/);
  await writeFile(name,'existing file');
  await assert.rejects(saved());assert.equal(await readFile(name,'utf8'),'existing file');
  assert.deepEqual(await readdir(dir),[path.basename(name)]);
});

test('manual offer and download work without constructing an automatic updater, single-flight clicks, current stays hidden',async()=>{
  const installer={version:'1.2.3',packageSha256:'a'.repeat(64),sha256:'b'.repeat(64),size:16,bindingSha256:'c'.repeat(64)};
  let current=false,saves=0,checks=0,revealed='';
  const manual=createManualUpdateDownloads({check:async()=>{checks++;return current?null:{installer,validForMs:300000};},save:async()=>{saves++;return 'verified-file';}});
  manual.begin();await new Promise(r=>setImmediate(r));
  assert.deepEqual(manual.state(),{state:'available',version:'1.2.3'});
  const click=()=>manual.download(async()=>'.',f=>{revealed=f;},()=>true,new AbortController().signal);
  await Promise.all([click(),click()]);
  assert.equal(saves,1);assert.equal(checks,2);assert.equal(revealed,'verified-file');manual.dispose();
  current=true;
  const latest=createManualUpdateDownloads({check:async()=>null,save:async()=>{throw Error('unexpected');}});
  latest.begin();await new Promise(r=>setImmediate(r));
  assert.deepEqual(latest.state(),{state:'current'});latest.dispose();
});
