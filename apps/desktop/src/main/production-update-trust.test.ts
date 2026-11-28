// OFFLINE SYNTHETIC authority only. Private fixture keys stay in process memory.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createHash, generateKeyPairSync, sign } from 'node:crypto';
import * as fs from 'node:fs';
import * as path from 'node:path';
import * as os from 'node:os';
import { createUpdateTrustClient, isQualifiedNativeUpdateTrust, type UpdateTrustPort } from './update-trust-client.js';
import { verifyUpdateKeyPolicy, type UpdateAuthorizationClaim } from './update-key-policy.js';
import { inspectWindowsUpdateSignature, parseUpdateTrustAnchor } from './windows-update-signature.js';
import { openUpdateSecurityLedger, inspectUpdateLedgerRecovery, type UpdateSecurityRecord, type UpdateLedgerWitness } from './update-security-ledger.js';
const digest=(v:Uint8Array)=>createHash('sha256').update(v).digest('hex');
function fixture(){
  const root=generateKeyPairSync('ed25519'),release=generateKeyPairSync('ed25519'),now=1800000000000;
  const publicKeyPem=release.publicKey.export({type:'spki',format:'pem'}).toString();
  const contract={installationId:'TEST_ONLY_INSTALL',binding:'a'.repeat(64),issuer:'test-only.publisher',policyRootPublicKeyPem:root.publicKey.export({type:'spki',format:'pem'}).toString(),maxClockUncertaintyMs:100};
  const policy:any={schema:1,issuer:contract.issuer,revision:1,issuedAt:now-1000,expiresAt:now+600000,
    keys:[{keyId:'TEST_ONLY_K1',publicKeyPem,notBefore:now-1000,notAfter:now+600000,state:'active'}],revokedMetadata:[]};
  const state={time:{earliest:now,latest:now+10,sequence:1},witness:{revision:0,sha256:'b'.repeat(64)},policy,
    transform:undefined as ((e:any)=>any)|undefined,cas:undefined as ((e:any)=>any)|undefined,reads:0,writes:0};
  const envelope=()=>{const bytes=Buffer.from(JSON.stringify(state.policy));return{revision:state.policy.revision,sha256:digest(bytes),envelope:JSON.stringify({policy:bytes.toString('base64'),signature:sign(null,bytes,root.privateKey).toString('base64')})};};
  const evidence=(challenge:string)=>({challenge,installationId:contract.installationId,binding:contract.binding,time:{...state.time},policy:envelope(),witness:{...state.witness}});
  const port:UpdateTrustPort={read(challenge){state.reads++;const e=evidence(challenge);return state.transform?state.transform(e):e;},compareAndSwap(challenge,previous,next){state.writes++;const committed=JSON.stringify(previous)===JSON.stringify(state.witness);if(committed)state.witness={...next};const result={committed,evidence:evidence(challenge)};return state.cas?state.cas(result):result;}};
  const claim:UpdateAuthorizationClaim={issuer:contract.issuer,keyId:'TEST_ONLY_K1',publicKeyPem,version:'1.0.1',metadataSha256:'c'.repeat(64),expiresAt:now+60000};
  return{root,release,contract,state,port,claim,evidence,envelope,client:createUpdateTrustClient(contract,port),now};
}
test('offline client binds immutable installation and public roots, and never confers native qualification',()=>{
  const f=fixture();f.contract.installationId='MUTATED';assert.equal(f.client.contract.installationId,'TEST_ONLY_INSTALL');
  assert(Object.isFrozen(f.client)&&Object.isFrozen(f.client.contract));assert.equal(isQualifiedNativeUpdateTrust(f.client),false);assert.equal(isQualifiedNativeUpdateTrust({nativeQualified:true}),false);
});
test('positive bounded clock, signed policy, exact key and linearizable witness CAS',()=>{
  const f=fixture();assert.equal(f.client.clock(),f.now);assert.equal(f.client.authorize(f.claim),true);
  const old=f.client.witness.read(),next={revision:1,sha256:'d'.repeat(64)};
  assert.equal(f.client.witness.compareAndSwap(old,next),true);assert.deepEqual(f.client.witness.read(),next);assert.equal(f.client.witness.compareAndSwap(old,next),false);assert.equal(f.state.writes,1);
});
for(const [name,mutate] of [
  ['wrong nonce',(e:any)=>{e.challenge='replay';}],['other installation',(e:any)=>{e.installationId='OTHER';}],['other source/channel binding',(e:any)=>{e.binding='e'.repeat(64);}],
  ['untrusted oversized time interval',(e:any)=>{e.time.latest+=1000;}],['NaN time',(e:any)=>{e.time.earliest=NaN;}],['negative sequence',(e:any)=>{e.time.sequence=-1;}],
  ['unexpected evidence field',(e:any)=>{e.override=true;}],['malformed witness',(e:any)=>{e.witness.revision='0';}],['unavailable represented as absence',(e:any)=>{e.witness={revision:-1,sha256:'absent'};}],
  ['policy digest substitution',(e:any)=>{e.policy.sha256='f'.repeat(64);}],['policy revision substitution',(e:any)=>{e.policy.revision++;}],
] as const)test('client rejects '+name+' and cannot silently recover the poisoned session',()=>{
  const f=fixture();f.client.clock();f.state.transform=e=>{mutate(e);return e;};assert.throws(()=>f.client.clock(),/^Error: update-trust-capability-rejected$/);f.state.transform=undefined;assert.throws(()=>f.client.clock());
});
test('provider exception details are suppressed and session is poisoned',()=>{
  const f=fixture();f.state.transform=()=>{throw Error('TEST_ONLY_NON_SECRET_PROVIDER_MARKER');};assert.throws(()=>f.client.clock(),e=>String(e)==='Error: update-trust-capability-rejected');
});
test('a Promise-shaped provider result is never evidence',()=>{
  const f=fixture();const client=createUpdateTrustClient(f.contract,{...f.port,read:()=>Promise.resolve(f.evidence('fake'))});assert.throws(()=>client.clock());
});
for(const target of ['earliest','latest','sequence'] as const)test('trusted time rejects regression of '+target,()=>{
  const f=fixture();f.client.clock();f.state.time[target]--;assert.throws(()=>f.client.clock());
});
test('policy and witness high-water observations cannot roll back or rebind',()=>{
  for(const which of ['policy-revision','policy-digest','witness-revision','witness-digest']){const f=fixture();f.client.clock();
    if(which==='policy-revision')f.state.policy.revision=0;if(which==='policy-digest')f.state.policy.keys[0].notAfter--;if(which==='witness-revision')f.state.witness={revision:-1,sha256:'absent'};if(which==='witness-digest')f.state.witness.sha256='f'.repeat(64);
    assert.throws(()=>f.client.clock(),/update-trust-capability-rejected/,which);}
});
test('key rotation adds a future key without silently rebinding installed identity',()=>{
  const f=fixture(),newKey=generateKeyPairSync('ed25519').publicKey.export({type:'spki',format:'pem'}).toString();f.client.clock();f.state.policy.revision++;
  f.state.policy.keys.push({...f.state.policy.keys[0],keyId:'TEST_ONLY_K2',publicKeyPem:newKey});assert.equal(f.client.authorize(f.claim),true);
  f.state.policy.revision++;f.state.policy.keys[0].state='revoked';assert.throws(()=>f.client.authorize(f.claim));
  assert.throws(()=>f.client.authorize({...f.claim,keyId:'TEST_ONLY_K2'}));
});
for(const kind of ['key-revocation','metadata-revocation','key-expiry','policy-expiry','metadata-expiry','future-key','publisher-mismatch','wrong-key','invalid-version'])test('authorization refuses '+kind,()=>{
  const f=fixture();let claim={...f.claim};
  if(kind==='key-revocation')f.state.policy.keys[0].state='revoked';if(kind==='metadata-revocation')f.state.policy.revokedMetadata.push(claim.metadataSha256);
  if(kind==='key-expiry')f.state.policy.keys[0].notAfter=f.now+5;if(kind==='policy-expiry')f.state.policy.expiresAt=f.now+5;
  if(kind==='metadata-expiry')claim.expiresAt=f.now+5;if(kind==='future-key')f.state.policy.keys[0].notBefore=f.now+1;
  if(kind==='publisher-mismatch')claim.issuer='other.publisher';if(kind==='wrong-key')claim.keyId='UNKNOWN';if(kind==='invalid-version')claim.version='1.0.01';
  assert.throws(()=>f.client.authorize(claim));
});
test('policy verifier rejects wrong control root, duplicate IDs, key types and noncanonical envelopes',()=>{
  const f=fixture(),time=f.state.time;
  const check=()=>{const p=f.envelope();return verifyUpdateKeyPolicy(p.envelope,{...p,rootPublicKeyPem:f.contract.policyRootPublicKeyPem,issuer:f.contract.issuer},time);};
  assert(Object.isFrozen(check().keys));
  let p=f.envelope();assert.throws(()=>verifyUpdateKeyPolicy(p.envelope,{...p,rootPublicKeyPem:f.claim.publicKeyPem,issuer:f.contract.issuer},time));
  assert.throws(()=>verifyUpdateKeyPolicy(p.envelope+' ',{...p,rootPublicKeyPem:f.contract.policyRootPublicKeyPem,issuer:f.contract.issuer},time));
  f.state.policy.keys.push({...f.state.policy.keys[0]});assert.throws(check);f.state.policy.keys.pop();
  f.state.policy.keys[0].publicKeyPem=generateKeyPairSync('rsa',{modulusLength:1024}).publicKey.export({type:'spki',format:'pem'}).toString();assert.throws(check);
});
test('CAS requires exact synchronous boolean, matching durable readback and bounded next revision',()=>{
  for(const alter of [(r:any)=>({...r,committed:'true'}),(r:any)=>({...r,evidence:{...r.evidence,witness:{revision:0,sha256:'b'.repeat(64)}}}),(r:any)=>Promise.resolve(r)]){
    const f=fixture();f.state.cas=alter;assert.throws(()=>f.client.witness.compareAndSwap(f.client.witness.read(),{revision:1,sha256:'d'.repeat(64)}));}
  const f=fixture();assert.throws(()=>f.client.witness.compareAndSwap(f.client.witness.read(),{revision:2,sha256:'d'.repeat(64)}));assert.equal(f.state.writes,0);
});
test('immutable witness results and detached previous/next cannot widen caller authority',()=>{
  const f=fixture(),old=f.client.witness.read();assert(Object.isFrozen(old));assert.throws(()=>{(old as any).revision=10;});
  const replacement=()=>{throw Error('replacement should never run');};f.port.read=replacement;assert.equal(f.client.clock(),f.now);
});
test('strict Ed25519 verifier rejects private, trailing, noncanonical and wrong-algorithm anchors',()=>{
  const f=fixture(),raw=Buffer.from('TEST ONLY'),sig=sign(null,raw,f.release.privateKey).toString('base64');
  assert(inspectWindowsUpdateSignature(raw,sig,parseUpdateTrustAnchor(f.claim.publicKeyPem)).ok);
  assert.equal(parseUpdateTrustAnchor(f.claim.publicKeyPem+'ignored'),undefined);
  assert.equal(parseUpdateTrustAnchor(f.release.privateKey.export({type:'pkcs8',format:'pem'}).toString()),undefined);
  assert.equal(inspectWindowsUpdateSignature(raw,sig,f.release.privateKey).ok,false);
  assert.equal(inspectWindowsUpdateSignature(raw,sig.replace(/==$/,'='),f.release.publicKey).ok,false);
  assert.equal(inspectWindowsUpdateSignature(Buffer.from('TAMPER'),sig,f.release.publicKey).ok,false);
});
function diskFixture(){
  const directory=fs.mkdtempSync(path.join(os.tmpdir(),'TEST-ONLY-trust-ledger-')),file=path.join(directory,'update-security.json');
  const initial:UpdateSecurityRecord={revision:0,binding:'a'.repeat(64),version:'1.0.0',metadataSha256:'0'.repeat(64),clock:1000};
  const bytes=Buffer.from(JSON.stringify(initial));fs.writeFileSync(file,bytes);let state={revision:0,sha256:digest(bytes)};
  const witness:UpdateLedgerWitness={read:()=>({...state}),compareAndSwap(a,b){if(a.revision!==state.revision||a.sha256!==state.sha256)return false;state={...b};return true;}};
  return{directory,file,initial,bytes,witness,set:(w:typeof state)=>{state=w;},ledger:openUpdateSecurityLedger(directory,witness)};
}
test('crash diagnosis never repairs locks, pending bytes or witness disagreement',()=>{
  const f=diskFixture(),next={...f.initial,revision:1,version:'1.0.1',metadataSha256:'c'.repeat(64)},bytes=Buffer.from(JSON.stringify(next));
  assert.equal(inspectUpdateLedgerRecovery(f.directory,f.witness).state,'consistent');
  const pending=path.join(f.directory,'update-security.pending');fs.writeFileSync(pending,bytes);
  assert.equal(inspectUpdateLedgerRecovery(f.directory,f.witness).state,'uncommitted-pending');
  f.set({revision:1,sha256:digest(bytes)});assert.equal(inspectUpdateLedgerRecovery(f.directory,f.witness).state,'committed-pending');assert.throws(()=>f.ledger.read());
  fs.renameSync(pending,f.file);const lock=path.join(f.directory,'update-security.lock');fs.writeFileSync(lock,'TEST ONLY orphan');
  assert.deepEqual(inspectUpdateLedgerRecovery(f.directory,f.witness),{state:'native-recovery-required',lockPresent:true,installable:false});assert(fs.existsSync(lock));assert.deepEqual(fs.readFileSync(f.file),bytes);
});
test('witness change between ledger reads cannot become the CAS expected state',()=>{
  const f=diskFixture();let reads=0,writes=0;
  const ledger=openUpdateSecurityLedger(f.directory,{read:()=>++reads===1?f.witness.read():{revision:1,sha256:'f'.repeat(64)},compareAndSwap:()=>{writes++;return true;}});
  assert.throws(()=>ledger.commit(f.initial,{...f.initial,version:'1.0.1',metadataSha256:'c'.repeat(64)}),/witness-conflict/);assert.equal(writes,0);assert.deepEqual(fs.readFileSync(f.file),f.bytes);
});
test('ledger witness exceptions and truthy CAS never leak or grant a commit',()=>{
  const f=diskFixture();assert.throws(()=>openUpdateSecurityLedger(f.directory,{...f.witness,read:()=>{throw Error('TEST_ONLY_PRIVATE_PROVIDER_ERROR');}}).read(),/^Error: security-witness-unavailable$/);
  const g=diskFixture();assert.throws(()=>openUpdateSecurityLedger(g.directory,{...g.witness,compareAndSwap:()=>Promise.resolve(true) as any}).commit(g.initial,{...g.initial,version:'1.0.1',metadataSha256:'c'.repeat(64)}),/witness-conflict/);assert.throws(()=>g.ledger.read(),/rollback/);
});

test('ordinary policy expiry refuses clock and witness but permits a fresh higher signed policy without resetting floors',()=>{
  const f=fixture();f.client.clock();f.state.time={earliest:f.now+600000,latest:f.now+600010,sequence:2};
  assert.throws(()=>f.client.clock(),/update-key-policy-rejected/);assert.throws(()=>f.client.witness.read());
  assert.throws(()=>f.client.witness.compareAndSwap({revision:0,sha256:'b'.repeat(64)},{revision:1,sha256:'d'.repeat(64)}));assert.equal(f.state.writes,0);
  f.state.policy.revision++;f.state.policy.issuedAt=f.now+599000;f.state.policy.expiresAt=f.now+1200000;f.state.policy.keys[0].notAfter=f.now+1200000;
  assert.equal(f.client.clock(),f.now+600000);assert.equal(f.client.authorize({...f.claim,expiresAt:f.now+700000}),true);
  assert.throws(()=>f.client.authorize(f.claim)); // Old statement remains expired.
});
test('authenticated expired observations still prevent time, policy and witness rollback',()=>{
  for(const kind of ['time','policy','witness']){
    const f=fixture();f.client.clock();f.state.time={earliest:f.now+600000,latest:f.now+600010,sequence:2};f.state.policy.revision=2;f.state.witness={revision:1,sha256:'d'.repeat(64)};
    assert.throws(()=>f.client.clock());
    if(kind==='time')f.state.time={earliest:f.now,latest:f.now+10,sequence:1};
    if(kind==='policy')f.state.policy.revision=1;
    if(kind==='witness')f.state.witness={revision:0,sha256:'b'.repeat(64)};
    assert.throws(()=>f.client.clock(),/update-trust-capability-rejected/);
    f.state.policy.revision=3;f.state.policy.expiresAt=f.now+1200000;f.state.time={earliest:f.now+600000,latest:f.now+600010,sequence:3};f.state.witness={revision:2,sha256:'e'.repeat(64)};
    assert.throws(()=>f.client.clock(),/update-trust-capability-rejected/);
  }
});
test('expired unauthenticated policy and provider errors still poison, with no expiry-based bypass',()=>{
  for(const transport of [false,true]){const f=fixture();f.state.time={earliest:f.now+600000,latest:f.now+600010,sequence:2};
    f.state.transform=e=>{if(transport)throw Error('update-key-policy-rejected');e.policy.sha256='f'.repeat(64);return e;};
    assert.throws(()=>f.client.clock(),/update-trust-capability-rejected/);f.state.transform=undefined;f.state.policy.revision++;f.state.policy.expiresAt=f.now+1200000;
    assert.throws(()=>f.client.clock(),/update-trust-capability-rejected/);
  }
});
test('not-yet-current signed policy can become current; revocation never grants the denied key',()=>{
  const f=fixture();f.state.policy.issuedAt=f.now+100;assert.throws(()=>f.client.clock());
  f.state.time={earliest:f.now+100,latest:f.now+110,sequence:2};assert.equal(f.client.clock(),f.now+100);
  f.state.policy.revision++;f.state.policy.keys[0].state='revoked';assert.throws(()=>f.client.authorize(f.claim));assert.equal(f.client.clock(),f.now+100);
  assert.throws(()=>f.client.authorize(f.claim));
});
test('expiry after committed CAS refuses success while preserving authenticated witness progress for recovery',()=>{
  const f=fixture(),old=f.client.witness.read(),next={revision:1,sha256:'d'.repeat(64)};
  f.state.cas=r=>{r.evidence.time={earliest:f.now+600000,latest:f.now+600010,sequence:2};return r;};
  assert.throws(()=>f.client.witness.compareAndSwap(old,next));assert.equal(f.state.writes,1);assert.deepEqual(f.state.witness,next);
  f.state.cas=undefined;f.state.time={earliest:f.now+600000,latest:f.now+600010,sequence:3};f.state.policy.revision++;f.state.policy.expiresAt=f.now+1200000;
  assert.deepEqual(f.client.witness.read(),next);assert.equal(f.client.witness.compareAndSwap(old,next),false);assert.equal(f.state.writes,1);
});
