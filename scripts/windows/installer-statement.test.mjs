import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { createHash, generateKeyPairSync, sign } from 'node:crypto';
import { installerStatement, sealInstallerStatement } from './installer-statement.mjs';

test('the installer attestation binds the signed package and exact final Setup bytes', async t=>{
  const dir=await mkdtemp(path.join(tmpdir(),'muxcode-installer-statement-'));
  t.after(()=>rm(dir,{recursive:true,force:true}));
  const key=generateKeyPairSync('ed25519'), publicKeyPem=key.publicKey.export({type:'spki',format:'pem'});
  const packageName='muse_code_desktop_windows-1.0.4-full.nupkg';
  const setup=path.join(dir,'MuxCode-Desktop-Windows-Setup-x64.exe'),packageFile=path.join(dir,packageName);
  const bytes=Buffer.from('offline synthetic package'),outer=Buffer.from('offline integrated setup');
  const H=b=>createHash('sha256').update(b).digest('hex');
  await writeFile(packageFile,bytes);await writeFile(setup,outer);
  const issuer='test.publisher', keyId='fixture-key', owner='sample', repository='release';
  const time=1800000000000;
  const raw=Buffer.from(JSON.stringify({schema:1,issuer,keyId,packageId:'muse_code_desktop_windows',platform:'win32',arch:'x64',channel:'stable',
    version:'1.0.4',mainSha256:'e'.repeat(64),artifactUrl:'https://github.com/sample/release/releases/download/v1.0.4/'+packageName,
    artifactBytes:bytes.length,sha256:H(bytes),issuedAt:time,expiresAt:time+3600000}));
  const metadata=Buffer.from(JSON.stringify({metadata:raw.toString('base64'),signature:sign(null,raw,key.privateKey).toString('base64')}));
  const args={setup,packageFile,metadata,issuer,keyId,publicKeyPem,owner,repository};
  const statement=await installerStatement(args);
  assert.deepEqual(JSON.parse(statement),{purpose:'muxcode-windows-x64-installer-v1',repository:'sample/release',issuer,keyId,
    version:'1.0.4',packageSha256:H(bytes),filename:path.basename(setup),bytes:outer.length,sha256:H(outer)});
  const signature=sign(null,statement,key.privateKey), sealed=JSON.parse(sealInstallerStatement(statement,signature,publicKeyPem));
  assert.deepEqual(Buffer.from(sealed.installer,'base64'),statement);
  assert.throws(()=>sealInstallerStatement(raw,signature,publicKeyPem));
  await writeFile(packageFile,'different bytes');
  await assert.rejects(installerStatement(args));
});
