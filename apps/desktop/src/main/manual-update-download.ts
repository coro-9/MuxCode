import { createHash, randomUUID } from 'node:crypto';
import { open, link, unlink, lstat } from 'node:fs/promises';
import * as path from 'node:path';
import { exactUpdateObject, updateDigest } from './update-key-policy.js';
import { inspectWindowsUpdateSignature, parseUpdateTrustAnchor } from './windows-update-signature.js';
import { readGitHubBytes, type DiscoveryContext, type GitHubTransport, type GitHubUpdateSource } from './github-update-discovery.js';
import type { AuthenticatedUpdateMetadata } from './windows-update-workflow.js';
import { owned } from './muxboost/owned-paths.js';
import { withVerifiedWindowsFile } from './manual-file-lease.js';

export const installerName = 'MuxCode-Desktop-Windows-Setup-x64.exe';
export interface VerifiedInstaller {
  readonly version: string;
  readonly packageSha256: string;
  readonly sha256: string;
  readonly size: number;
  readonly bindingSha256: string;
}
const rejected = (): never => { throw Error('manual-installer-verification-failed'); };
export async function readInstallerBinding(source: GitHubUpdateSource, transport: GitHubTransport, context: DiscoveryContext,
  release: AuthenticatedUpdateMetadata): Promise<VerifiedInstaller> {
  const {version, sha256: packageSha256} = release.descriptor;
  const directory = `https://github.com/${source.owner}/${source.repository}/releases/download/v${version}/`;
  const chunks: Uint8Array[] = [];
  for await (const chunk of readGitHubBytes(source, transport, directory + 'muxcode-installer.json', 8192, true, context, {version, kind:'binding'})) chunks.push(chunk);
  const text = new TextDecoder('utf-8', {fatal:true}).decode(Buffer.concat(chunks));
  const envelope = JSON.parse(text);
  if (JSON.stringify(envelope) !== text || !exactUpdateObject(envelope,['installer','signature']) || typeof envelope.installer !== 'string') return rejected();
  const body = Buffer.from(envelope.installer,'base64');
  if (body.toString('base64') !== envelope.installer || !inspectWindowsUpdateSignature(body,envelope.signature,parseUpdateTrustAnchor(source.publisher.publicKeyPem)).ok) return rejected();
  const raw = new TextDecoder('utf-8',{fatal:true}).decode(body), value = JSON.parse(raw);
  if (JSON.stringify(value) !== raw || !exactUpdateObject(value,['purpose','repository','issuer','keyId','version','packageSha256','filename','bytes','sha256']) ||
      value.purpose !== 'muxcode-windows-x64-installer-v1' || value.repository !== source.owner + '/' + source.repository ||
      value.issuer !== release.issuer || value.keyId !== release.keyId || value.version !== version || value.packageSha256 !== packageSha256 ||
      value.filename !== installerName || !Number.isSafeInteger(value.bytes) || value.bytes <= 0 || value.bytes > source.publisher.maxArtifactBytes || !updateDigest(value.sha256)) return rejected();
  return {version,packageSha256,sha256:value.sha256,size:value.bytes,bindingSha256:createHash('sha256').update(body).digest('hex')};
}

// Only a verified installer can be published to the chosen directory. The final
// hard link is atomic, refuses replacement and retains the Internet zone stream.
export async function saveVerifiedInstaller(source: GitHubUpdateSource, transport: GitHubTransport, context: DiscoveryContext,
  expected: VerifiedInstaller, directory: string, revalidate: () => Promise<VerifiedInstaller | null>) {
  const target = path.join(directory,`MuxCode-${expected.version}-Windows-Setup-x64.exe`);
  const temporary = path.join(directory,'.muxcode-' + randomUUID() + '.part');
  await owned(directory,target);
  await owned(directory,temporary);
  const file = await open(temporary,'wx+',0o600);
  const identity = await file.stat({bigint:true});
  let closed = false;
  async function sameFile() {
    await owned(directory,temporary);
    const stat = await lstat(temporary,{bigint:true}).catch(error=>{
      if(error.code==='ENOENT')return undefined;
      throw error;
    });
    if (!stat) return false;
    return stat.isFile() && !stat.isSymbolicLink() && stat.dev === identity.dev && stat.ino === identity.ino;
  }
  try {
    const version=expected.version;
    const url=`https://github.com/${source.owner}/${source.repository}/releases/download/v${version}/`+installerName;
    const hash=createHash('sha256'); let bytes=0;
    for await (const chunk of readGitHubBytes(source,transport,url,expected.size,true,context,{version,kind:'installer'})) {
      hash.update(chunk);
      let offset=0;
      while (offset<chunk.length) {
        const result=await file.write(chunk,offset,chunk.length-offset,bytes+offset);
        if (!result.bytesWritten) throw Error('manual-download-write-failed');
        offset+=result.bytesWritten;
      }
      bytes+=chunk.length;
    }
    if (bytes!==expected.size || hash.digest('hex')!==expected.sha256) return rejected();
    await file.sync();
    if (!await sameFile()) return rejected();
    if (process.platform==='win32') {
      const zone=await open(temporary+':Zone.Identifier','wx');
      try { await zone.writeFile('[ZoneTransfer]\r\nZoneId=3\r\n'); await zone.sync(); } finally { await zone.close(); }
    }
    const publish=async (held:()=>boolean)=>{
      const fresh=await revalidate();
      if (!fresh || fresh.version!==version || fresh.bindingSha256!==expected.bindingSha256 || fresh.sha256!==expected.sha256 ||
          fresh.size!==expected.size || fresh.packageSha256!==expected.packageSha256 || !await sameFile()) return rejected();
      await owned(directory,target);
      if (!held() || !context.current() || context.signal.aborted) return rejected();
      await link(temporary,target);
      const saved=await lstat(target,{bigint:true});
      if(!saved.isFile() || saved.dev!==identity.dev || saved.ino!==identity.ino)return rejected();
      return target;
    };
    if(process.platform==='win32'){
      await file.close();closed=true;
      return await withVerifiedWindowsFile(temporary,expected.size,expected.sha256,context.signal,publish);
    }
    const disk=createHash('sha256');
    for await(const chunk of file.createReadStream({start:0,autoClose:false})) disk.update(chunk);
    if (disk.digest('hex')!==expected.sha256) return rejected();
    return await publish(()=>true);
  } finally {
    if (!closed) await file.close();
    if (await sameFile()) await unlink(temporary);
  }
}
