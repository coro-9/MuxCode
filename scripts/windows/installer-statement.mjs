import { createHash, createPublicKey, verify } from 'node:crypto';
import { lstat, open, realpath } from 'node:fs/promises';
import path from 'node:path';
import { verifyManifestEnvelope } from './release-signer.mjs';

const filename = 'MuxCode-Desktop-Windows-Setup-x64.exe';
const requireValue = (value, message) => { if (!value) throw Error(message); };

// The release key signs the final outer installer, after the embedded package
// and enrollment pair have been verified by the integrated Setup builder.
export async function installerStatement({ setup, packageFile, metadata, publicKeyPem, issuer, keyId, owner, repository }) {
  const descriptor = verifyManifestEnvelope(metadata, publicKeyPem);
  requireValue(descriptor.issuer===issuer && descriptor.keyId===keyId && descriptor.platform==='win32' &&
    descriptor.arch==='x64' && descriptor.channel==='stable' && descriptor.packageId==='muse_code_desktop_windows' &&
    /^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)$/.test(descriptor.version),'unexpected signed release');
  const packageName='muse_code_desktop_windows-'+descriptor.version+'-full.nupkg';
  requireValue(path.basename(setup)===filename && path.basename(packageFile)===packageName,'unexpected distribution filename');
  requireValue(descriptor.artifactUrl==='https://github.com/'+owner+'/'+repository+'/releases/download/v'+descriptor.version+'/'+packageName,'unexpected release source');
  const fileHash=async file=>{
    const full=path.resolve(file), physical=await realpath(full);
    requireValue(physical===full || (process.platform==='win32'&&physical.toLowerCase()===full.toLowerCase()),'redirected file');
    const before=await lstat(full,{bigint:true}), handle=await open(full,'r');
    try {
      const identity=await handle.stat({bigint:true});
      const same=s=>s.isFile()&&s.nlink===1n&&s.ino===identity.ino&&s.dev===identity.dev&&s.size===identity.size&&s.ctimeNs===identity.ctimeNs;
      requireValue(same(before)&&identity.size>0n&&identity.size<=1073741824n,'unsafe distribution input');
      const hash=createHash('sha256');let size=0;
      for await(const chunk of handle.createReadStream({autoClose:false})){hash.update(chunk);size+=chunk.length;}
      requireValue(size===Number(identity.size)&&same(await lstat(full,{bigint:true}))&&same(await handle.stat({bigint:true})),'distribution input changed');
      return {bytes:size,sha256:hash.digest('hex')};
    }finally{await handle.close();}
  };
  const pkg=await fileHash(packageFile);
  requireValue(pkg.sha256===descriptor.sha256&&pkg.bytes===descriptor.artifactBytes,'package differs from signed release');
  const outer=await fileHash(setup);
  return Buffer.from(JSON.stringify({purpose:'muxcode-windows-x64-installer-v1',repository:owner+'/'+repository,
    issuer,keyId,version:descriptor.version,packageSha256:pkg.sha256,filename,...outer}));
}

export function sealInstallerStatement(statement, signature, publicKeyPem) {
  const key=createPublicKey(publicKeyPem);
  requireValue(key.asymmetricKeyType==='ed25519'&&Buffer.isBuffer(signature)&&signature.length===64&&verify(null,statement,key,signature),'installer signature differs');
  return Buffer.from(JSON.stringify({installer:statement.toString('base64'),signature:signature.toString('base64')}));
}

