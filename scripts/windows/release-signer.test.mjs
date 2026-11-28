// Disposable in-memory test keys only. No files, native custody or account use.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { generateKeyPairSync, sign } from 'node:crypto';
import { createPinnedManifestSigner, publicManifestKey, verifyManifestEnvelope } from './release-signer.mjs';
function fixture(){
  const keys=generateKeyPairSync('ed25519'),publicKeyPem=keys.publicKey.export({type:'spki',format:'pem'}).toString(),identity={issuer:'test-only.publisher',keyId:'TEST_ONLY',publicKeyPem};
  const metadata={schema:1,issuer:identity.issuer,keyId:identity.keyId,packageId:'muse_code_desktop_windows',platform:'win32',arch:'x64',channel:'stable',version:'1.0.1',mainSha256:'a'.repeat(64),artifactUrl:'https://github.com/TEST-ONLY/offline/releases/download/v1.0.1/muse_code_desktop_windows-1.0.1-full.nupkg',artifactBytes:123,sha256:'b'.repeat(64),issuedAt:1800000000000,expiresAt:1800000060000};
  const capability={keyId:identity.keyId,publicKeyPem,sign:bytes=>sign(null,bytes,keys.privateKey)};
  return{keys,identity,metadata,capability,raw:()=>Buffer.from(JSON.stringify(metadata)),signer:createPinnedManifestSigner(identity,capability)};
}
test('pinned signer emits only a public envelope verified against the exact public identity',async()=>{
  const f=fixture(),envelope=await f.signer.sign(f.raw(),()=>true);
  assert.deepEqual(verifyManifestEnvelope(Buffer.from(JSON.stringify(envelope)),f.identity.publicKeyPem),f.metadata);
  assert.equal(Object.keys(envelope).sort().join(','),'metadata,signature');assert(!JSON.stringify(envelope).includes('PRIVATE KEY'));assert(Object.isFrozen(envelope));
});
test('signer snapshots identity and binds capability methods before awaits',async()=>{
  const f=fixture();f.identity.issuer='mutated';f.capability.sign=()=>{throw Error();};assert(await f.signer.sign(f.raw(),()=>true));
});
for(const kind of ['private-pem','rsa','trailing-data','missing-newline'])test('public key interface refuses '+kind,()=>{
  const f=fixture();let value=f.identity.publicKeyPem;if(kind==='private-pem')value=f.keys.privateKey.export({type:'pkcs8',format:'pem'}).toString();if(kind==='rsa')value=generateKeyPairSync('rsa',{modulusLength:1024}).publicKey.export({type:'spki',format:'pem'}).toString();if(kind==='trailing-data')value+='ignored';if(kind==='missing-newline')value=value.trim();assert.throws(()=>publicManifestKey(value),/^Error: release-signer-rejected$/);
});
for(const kind of ['wrong-key','tamper','provider-error','mutated-request','bad-signature-type'])test('signer refuses '+kind+' without provider details',async()=>{
  const f=fixture(),other=generateKeyPairSync('ed25519');let invoke=bytes=>sign(null,bytes,f.keys.privateKey);
  if(kind==='wrong-key')invoke=bytes=>sign(null,bytes,other.privateKey);if(kind==='tamper')invoke=bytes=>sign(null,Buffer.concat([bytes,Buffer.from('x')]),f.keys.privateKey);
  if(kind==='provider-error')invoke=()=>{throw Error('TEST_ONLY_NON_SECRET_ERROR_MARKER');};if(kind==='mutated-request')invoke=bytes=>{bytes[0]^=1;return sign(null,bytes,f.keys.privateKey);};if(kind==='bad-signature-type')invoke=()=>'not bytes';
  const signer=createPinnedManifestSigner(f.identity,{...f.capability,sign:invoke});await assert.rejects(signer.sign(f.raw(),()=>true),/^Error: release-signer-rejected$/);
});
test('rotation or revoked authority during asynchronous signing prevents envelope release',async()=>{
  const f=fixture();let allowed=true,resolve;const wait=new Promise(r=>{resolve=r;});const signer=createPinnedManifestSigner(f.identity,{...f.capability,sign:async bytes=>{await wait;return sign(null,bytes,f.keys.privateKey);}});
  const pending=signer.sign(f.raw(),()=>allowed);allowed=false;resolve();await assert.rejects(pending,/release-signer-rejected/);
});
test('authorization must be synchronously true, never a Promise or truthy flag',async()=>{
  const f=fixture();for(const value of [false,'true',{},Promise.resolve(true),undefined])await assert.rejects(f.signer.sign(f.raw(),()=>value));
});
test('a key-ID or public-key mismatch is rejected before signing capability use',()=>{
  const f=fixture();assert.throws(()=>createPinnedManifestSigner(f.identity,{...f.capability,keyId:'ROTATED'}));assert.throws(()=>createPinnedManifestSigner(f.identity,{...f.capability,publicKeyPem:fixture().identity.publicKeyPem}));
});
for(const [name,value] of [['channel','beta'],['version','01.0.1'],['issuer','another.issuer'],['keyId','OTHER'],['expiresAt',1800000000000],['issuedAt',-1],['artifactBytes',Number.MAX_SAFE_INTEGER],['artifactUrl','file:///TEST-ONLY'],['mainSha256','wrong']])test('invalid release statement '+name+' is never signed',async()=>{
  const f=fixture();f.metadata[name]=value;await assert.rejects(f.signer.sign(f.raw(),()=>true));
});
test('verification rejects malformed, ambiguous and tampered envelopes',async()=>{
  const f=fixture(),e=await f.signer.sign(f.raw(),()=>true);for(const value of [JSON.stringify(e)+' ',JSON.stringify({...e,extra:true}),JSON.stringify({...e,metadata:e.metadata+'='}),JSON.stringify({...e,signature:e.signature.slice(0,-1)}),'{"metadata":"ignored","metadata":"other","signature":"x"}'])assert.throws(()=>verifyManifestEnvelope(Buffer.from(value),f.identity.publicKeyPem));
});
