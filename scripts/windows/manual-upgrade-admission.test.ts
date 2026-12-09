import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createHash, generateKeyPairSync, sign, type KeyObject } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import { inspectManualUpgradeMedia, selectInstallerPolicy } from './manual-upgrade-admission.js';

const digest = (s: string) => createHash('sha256').update(s).digest('hex');
function envelope(field: string, value: object, key: KeyObject) {
  const bytes = Buffer.from(JSON.stringify(value));
  return JSON.stringify({[field]: bytes.toString('base64'), signature: sign(null, bytes, key).toString('base64')});
}
function fixture(installedVersion = '1.0.2') {
  const root = generateKeyPairSync('ed25519'), releaseKey = generateKeyPairSync('ed25519');
  const publicKeyPem = releaseKey.publicKey.export({type:'spki',format:'pem'}).toString();
  const measured: Record<string,string[]> = {
    '1.0.2':['7a30d242d0120cd67c0ef7b2955a4f4456e853b08ab78eca2a17c3c315857077','b99a2b9d80c7726cb32283902f2ee2744efc4ebb22783db8e9131ee33b9c50f1'],
    '1.0.3':['1e662391208c14a7f08e34f236e16947cd69df64c7d38ef07cd1a63ca762d762','b8b276aaf78dff35b18db0482893bbf4d3b6c9a4d0ced63b454601c569fb46c8'],
    '1.0.4':['e9f2785e42b3551e2332f1457ce877d9aeab27d1ab28dc1780fdc3f3487276b1','970cf7cb4feeff58f4005a4d0beef19f4bac65935378fe8f53fd13bb5d621276'],
  };
  const [installedMainSha256,installedAsarSha256]=measured[installedVersion];
  const base = 'https://github.com/coro-9/MuxCode/releases/download/v', time = 1800000000000;
  const keyId = 'test-key', issuer = 'test.publisher', binding = digest('synthetic install');
  const media = {installedMainSha256, installedAsarSha256, updaterSha256:digest('test updater'),
    package:{bytes:333, sha256:digest('test package')}, installer:{bytes:999, sha256:digest('test outer')}};
  const installation = {installedVersion, installedMainSha256, installationId:'muxcode-'+'a'.repeat(32), binding,
    policyRootPublicKeyPem:root.publicKey.export({type:'spki',format:'pem'}).toString(),
    publisher:{issuer,keyId,publicKeyPem,maxArtifactBytes:4096,artifactDirectoryUrl:base+'1.0.2/',metadataUrl:base+'1.0.2/muxcode-update.json'},
    updaterSha256:media.updaterSha256,updaterCertificateSha256:'0'.repeat(64),publisherSignature:'ed25519-manifest' as const};
  const policy = {schema:1,issuer,revision:5,issuedAt:time-1000,expiresAt:time+100000,
    keys:[{keyId,publicKeyPem,notBefore:time-1000,notAfter:time+90000,state:'active'}],revokedMetadata:[] as string[]};
  const metadata = {schema:1,issuer,keyId,packageId:'muse_code_desktop_windows',platform:'win32',arch:'x64',channel:'stable',
    version:'1.0.5',artifactUrl:base+'1.0.5/muse_code_desktop_windows-1.0.5-full.nupkg',
    artifactBytes:media.package.bytes,sha256:media.package.sha256,mainSha256:digest('test candidate'),issuedAt:time-100,expiresAt:time+60000};
  const statement = {purpose:'muxcode-windows-x64-installer-v1',repository:'coro-9/MuxCode',issuer,keyId,version:'1.0.5',
    packageSha256:media.package.sha256,filename:'MuxCode-Desktop-Windows-Setup-x64.exe',...media.installer};
  const ledger = {revision:7,binding,version:installedVersion,metadataSha256:digest('previous metadata'),clock:time-1};
  const observation = {time:{earliest:time,latest:time+10,sequence:8},ledgerJson:JSON.stringify(ledger),
    witness:{revision:ledger.revision,sha256:digest(JSON.stringify(ledger))},
    policy:{revision:5,sha256:digest(JSON.stringify(policy)),envelope:envelope('policy',policy,root.privateKey)}};
  const inputs = {metadata:envelope('metadata',metadata,releaseKey.privateKey),installer:envelope('installer',statement,releaseKey.privateKey)};
  function updateLedger() {
    observation.ledgerJson=JSON.stringify(ledger);
    observation.witness={revision:ledger.revision,sha256:digest(observation.ledgerJson)};
  }
  function updatePolicy() {
    observation.policy={revision:policy.revision,sha256:digest(JSON.stringify(policy)),envelope:envelope('policy',policy,root.privateKey)};
  }
  return {installation,policy,observation,metadata,ledger,media,inputs,statement,releaseKey,updateLedger,updatePolicy,
    inspect:()=>inspectManualUpgradeMedia(installation,observation,media,inputs.metadata,inputs.installer)};
}
for (const v of ['1.0.2','1.0.3','1.0.4']) test('repair admits a never-initialized enrolled '+v+' ledger',()=>{
  const f=fixture(v);
  const untouched={...f.observation,witness:{revision:-1,sha256:'absent'},ledgerJson:null};
  const inspect=(o:typeof untouched)=>inspectManualUpgradeMedia(f.installation,o,f.media,f.inputs.metadata,f.inputs.installer);
  assert.equal(inspect(untouched).version,'1.0.5');
  assert.throws(()=>inspect({...untouched,witness:f.observation.witness}));
  assert.throws(()=>inspect({...untouched,witness:{revision:-1,sha256:digest('present')}}));
  assert.throws(()=>inspectManualUpgradeMedia(f.installation,{...untouched,ledgerJson:f.observation.ledgerJson},f.media,f.inputs.metadata,f.inputs.installer));
});
test('repair renews from an authenticated expired floor through consecutive signed policies',()=>{
  const f=fixture(), end={...f.observation.policy};
  const live={...f.policy};
  f.policy.revision-=2;f.policy.issuedAt-=5000;f.policy.expiresAt=f.observation.time.earliest-2;
  f.updatePolicy();const floor={...f.observation.policy};
  f.policy.revision++;f.policy.issuedAt++;f.policy.expiresAt++;f.updatePolicy();
  const intermediate={...f.observation.policy}, prior={...f.observation,policy:floor};
  const inspect=(steps:typeof end[])=>inspectManualUpgradeMedia(f.installation,prior,f.media,f.inputs.metadata,f.inputs.installer,steps);
  assert.equal(inspect([intermediate,end]).version,'1.0.5');
  assert.throws(()=>inspect([]));assert.throws(()=>inspect([end]));assert.throws(()=>inspect([intermediate]));
  Object.assign(f.policy,live,{revision:intermediate.revision,revokedMetadata:[digest('withdrawn')]});f.updatePolicy();
  assert.throws(()=>selectInstallerPolicy(f.installation,prior,[f.observation.policy,end]));
});
test('repair authenticates every transition after a full year away',()=>{
  const f=fixture('1.0.2'), epoch=f.observation.time.earliest,day=86400000;
  const floorRev=2,finalRev=68;
  const rows=[];
  for(let revision=floorRev;revision<=finalRev;revision++){
    const offset=(finalRev-revision)*6*day;
    Object.assign(f.policy,{revision,issuedAt:epoch-offset-1000,expiresAt:epoch-offset+100000});
    f.updatePolicy();rows.push({...f.observation.policy});
  }
  const [floor,...later]=rows,prior={...f.observation,policy:floor};
  const inspect=(rest:typeof later)=>inspectManualUpgradeMedia(f.installation,prior,f.media,f.inputs.metadata,f.inputs.installer,rest);
  assert.equal(inspect(later).version,'1.0.5');
  assert.throws(()=>inspect(later.filter((_,i)=>i!==32)));
  assert.throws(()=>inspect([...later.slice(0,32),{...later[32],sha256:digest('fork')},...later.slice(33)]));
  assert.throws(()=>inspect(later.slice(0,-1)));
});
for (const version of ['1.0.2','1.0.3','1.0.4']) test('admits authenticated media over '+version,()=>{
  const f=fixture(version), result=f.inspect();
  assert.equal(result.metadataSha256,digest(JSON.stringify(f.metadata)));
  assert.equal(result.mainSha256,f.metadata.mainSha256);
  assert.equal(result.installerStatementSha256,digest(JSON.stringify(f.statement)));
  assert.equal(result.expiresAt,f.metadata.expiresAt);
});
type F = ReturnType<typeof fixture>;
for (const [name, change] of Object.entries<(f:F)=>void>({
  'unrecognized predecessor':f=>{f.installation.installedVersion='1.0.1';},
  'foreign package':f=>{f.media.package.sha256=digest('other');},
  'outer substitution':f=>{f.media.installer.sha256=digest('other');},
  'incorrect outer length':f=>{f.media.installer.bytes--;},
  'unexpected installed archive':f=>{f.media.installedAsarSha256=digest('other');},
  'unexpected installed updater':f=>{f.media.updaterSha256=digest('other');},
  'witness substitution':f=>{f.observation.witness.sha256=digest('other');},
  'foreign enrollment':f=>{f.installation.binding=digest('other');},
  'future acceptance clock':f=>{f.ledger.clock+=1000;f.updateLedger();},
  'newer accepted version':f=>{f.ledger.version='1.0.5';f.updateLedger();},
  'same version with different metadata':f=>{f.ledger.version='1.0.5';f.updateLedger();},
  'expired at latest time':f=>{f.observation.time.latest=f.metadata.expiresAt;},
  'expired active policy':f=>{f.policy.expiresAt=f.observation.time.latest;f.updatePolicy();},
  'revoked release':f=>{f.policy.revokedMetadata.push(digest(JSON.stringify(f.metadata)));f.updatePolicy();},
  'revoked key':f=>{f.policy.keys[0].state='revoked';f.updatePolicy();},
  'forked active policy':f=>{f.observation.policy.sha256=digest('fork');},
  'wrong repository in signed installer':f=>{f.statement.repository='other/MuxCode';f.inputs.installer=envelope('installer',f.statement,f.releaseKey.privateKey);},
  'wrong enrolled feed':f=>{f.installation.publisher.metadataUrl='https://example.org/muxcode-update.json';},
  'unknown installer signer':f=>{f.inputs.installer=envelope('installer',f.statement,generateKeyPairSync('ed25519').privateKey);},
  'unknown release signer':f=>{f.inputs.metadata=envelope('metadata',f.metadata,generateKeyPairSync('ed25519').privateKey);},
  'extra installer field':f=>{f.inputs.installer=JSON.stringify({...JSON.parse(f.inputs.installer),override:true});},
})) test('refuses '+name,()=>{const f=fixture();change(f);assert.throws(f.inspect);});
test('rechecks an already accepted exact release without advancing its witness',()=>{
  const f=fixture();f.ledger.version='1.0.5';f.ledger.metadataSha256=digest(JSON.stringify(f.metadata));f.updateLedger();
  const before=JSON.stringify(f.observation);assert.equal(f.inspect().version,'1.0.5');assert.equal(JSON.stringify(f.observation),before);
});
test('stale prepared statement can be repaired only for identical signed package and signer',()=>{
  const f=fixture('1.0.4'),day=86400000;
  const old={...f.metadata,issuedAt:f.metadata.issuedAt-day,expiresAt:f.metadata.issuedAt};
  f.ledger.version='1.0.5';f.ledger.clock=old.issuedAt+5000;f.ledger.metadataSha256=digest(JSON.stringify(old));f.updateLedger();
  assert.equal(f.inspect().version,'1.0.5');
  f.policy.revokedMetadata=[f.ledger.metadataSha256];f.updatePolicy();assert.throws(f.inspect);
  f.policy.revokedMetadata=[];f.updatePolicy();
  f.ledger.metadataSha256=digest(JSON.stringify({...old,mainSha256:digest('changed')}));f.updateLedger();assert.throws(f.inspect);
  const launch={...old,issuedAt:old.issuedAt-1234,expiresAt:old.expiresAt-1234};
  f.ledger.metadataSha256=digest(JSON.stringify(launch));f.updateLedger();
  assert.throws(f.inspect);
  const preserved=JSON.stringify(f.observation);
  const proof=()=>inspectManualUpgradeMedia(f.installation,f.observation,f.media,f.inputs.metadata,f.inputs.installer,[],
    envelope('metadata',launch,f.releaseKey.privateKey));
  assert.equal(proof().version,'1.0.5');assert.equal(JSON.stringify(f.observation),preserved);
  f.inputs.metadata=envelope('metadata',f.metadata,generateKeyPairSync('ed25519').privateKey);assert.throws(proof);
});
if (process.argv[2] && process.argv[3]) {
  const measurements=JSON.parse(readFileSync(process.argv[2],'utf8'));
  for (const entry of measurements.baselines) test('Windows file measurements cross the signing boundary for '+entry.version,()=>{
    const f=fixture(entry.version), m=entry.measurements;
    f.installation.publisher.maxArtifactBytes=1073741824;
    f.installation.updaterSha256=m.updaterSha256;
    Object.assign(f.media,m);
    Object.assign(f.metadata,{sha256:m.package.sha256,artifactBytes:m.package.bytes});
    Object.assign(f.statement,{packageSha256:m.package.sha256,sha256:m.installer.sha256,bytes:m.installer.bytes});
    f.inputs.metadata=envelope('metadata',f.metadata,f.releaseKey.privateKey);
    f.inputs.installer=envelope('installer',f.statement,f.releaseKey.privateKey);
    assert.equal(f.inspect().packageSha256,measurements.baselines[0].measurements.package.sha256);
    const wire=JSON.stringify({installation:f.installation,observation:f.observation,media:m,
      releaseEnvelope:f.inputs.metadata,installerEnvelope:f.inputs.installer});
    const run=spawnSync(process.execPath,[process.argv[3]],{input:wire,encoding:'utf8',windowsHide:true});
    assert.equal(run.status,1);assert.equal(run.stdout,'');assert.equal(run.stderr,'manual-upgrade-media-rejected');
  });
}
