// Public-only, destination-free signer boundary. No key generation/export,
// filesystem, account, network, logging or production-custody claim.
import { createPublicKey, verify } from 'node:crypto';
const refused=()=>{throw Error('release-signer-rejected');};
const fields=['schema','issuer','keyId','packageId','platform','arch','channel','version','mainSha256','artifactUrl','artifactBytes','sha256','issuedAt','expiresAt'];
const hex=v=>typeof v==='string'&&/^[a-f0-9]{64}$/.test(v);
export function publicManifestKey(pem){
  try{
    if(typeof pem!=='string'||pem.length>4096||!pem.startsWith('-----BEGIN PUBLIC KEY-----'))return refused();
    const key=createPublicKey(pem);
    if(key.type!=='public'||key.asymmetricKeyType!=='ed25519'||key.export({type:'spki',format:'pem'}).toString()!==pem)return refused();
    return key;
  }catch{return refused();}
}
function statement(raw){
  if(!(raw instanceof Uint8Array)||raw.byteLength===0||raw.byteLength>64*1024)return refused();
  const text=new TextDecoder('utf-8',{fatal:true}).decode(raw),m=JSON.parse(text);
  if(!m||Array.isArray(m)||JSON.stringify(m)!==text||Object.keys(m).length!==fields.length||!fields.every(k=>Object.hasOwn(m,k))||
    m.schema!==1||typeof m.issuer!=='string'||!/^[a-z0-9][a-z0-9.-]{0,127}$/.test(m.issuer)||typeof m.keyId!=='string'||!/^[A-Za-z0-9_-]{1,64}$/.test(m.keyId)||
    m.packageId!=='muse_code_desktop_windows'||m.platform!=='win32'||m.arch!=='x64'||m.channel!=='stable'||
    typeof m.version!=='string'||!/^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)$/.test(m.version)||!m.version.split('.').every(v=>Number.isSafeInteger(Number(v)))||
    !hex(m.sha256)||!hex(m.mainSha256)||!Number.isSafeInteger(m.artifactBytes)||m.artifactBytes<=0||m.artifactBytes>2*1024**3||
    !Number.isSafeInteger(m.issuedAt)||m.issuedAt<0||!Number.isSafeInteger(m.expiresAt)||m.expiresAt<=m.issuedAt||m.expiresAt-m.issuedAt>86400000||
    typeof m.artifactUrl!=='string'||m.artifactUrl.length>2048||/[\s\\%]/.test(m.artifactUrl))return refused();
  const u=new URL(m.artifactUrl);
  if(u.protocol!=='https:'||u.username||u.password||u.port||u.hash||u.search||u.href!==m.artifactUrl||
    !u.pathname.endsWith('/muse_code_desktop_windows-'+m.version+'-full.nupkg'))return refused();
  return Object.freeze(m);
}
/** Only the external capability may hold a private key/handle. Its public pin
 * must agree before use; the produced signature is independently verified.
 * Recheck synchronous authority after await (revocation, cancellation, rotation).
 * Buffer mutation and Promise-shaped approval fail closed. */
export function createPinnedManifestSigner(identity,capability){
  try{
    if(!identity||Object.keys(identity).sort().join(',')!=='issuer,keyId,publicKeyPem'||typeof capability?.sign!=='function')return refused();
    const anchor=publicManifestKey(identity.publicKeyPem),pins=Object.freeze({...identity});
    if(capability.keyId!==pins.keyId||capability.publicKeyPem!==pins.publicKeyPem)return refused();
    const invoke=capability.sign.bind(capability);
    return Object.freeze({identity:pins,async sign(raw,authorized){
      try{
        const exact=Buffer.from(raw),m=statement(exact);
        if(m.issuer!==pins.issuer||m.keyId!==pins.keyId||typeof authorized!=='function'||authorized()!==true)return refused();
        const supplied=Buffer.from(exact),signature=await invoke(supplied);
        if(!supplied.equals(exact)||authorized()!==true||!(signature instanceof Uint8Array)||signature.byteLength!==64||!verify(null,exact,anchor,signature))return refused();
        return Object.freeze({metadata:exact.toString('base64'),signature:Buffer.from(signature).toString('base64')});
      }catch{return refused();}
    }});
  }catch{return refused();}
}
export function verifyManifestEnvelope(bytes,publicKeyPem){
  try{
    const key=publicManifestKey(publicKeyPem);
    if(!(bytes instanceof Uint8Array)||bytes.byteLength>128*1024)return refused();
    const text=new TextDecoder('utf-8',{fatal:true}).decode(bytes),e=JSON.parse(text);
    if(!e||Array.isArray(e)||Object.keys(e).sort().join(',')!=='metadata,signature'||JSON.stringify(e)!==text||typeof e.metadata!=='string'||typeof e.signature!=='string')return refused();
    const raw=Buffer.from(e.metadata,'base64'),signature=Buffer.from(e.signature,'base64');
    if(raw.toString('base64')!==e.metadata||signature.toString('base64')!==e.signature||signature.length!==64||!verify(null,raw,key,signature))return refused();
    return statement(raw);
  }catch{return refused();}
}
