import {createHash} from 'node:crypto';
import {createReadStream} from 'node:fs';
import path from 'node:path';

const member='assets/google-desktop-oauth.json';
const digest=bytes=>createHash('sha256').update(bytes).digest('hex');
const canonical=id=>typeof id==='string'&&/^[a-f0-9]{64}$/.test(id);
const check=ok=>{if(!ok)throw Error('PACKAGE_INPUT: Google Desktop distribution binding differs');};

// Count plausible provider-supplied parameters even across stream boundaries.
// Do not return candidate strings in errors or diagnostic receipts.
export async function countDesktopParameters(chunks){
  const marker=Buffer.from('GOCSPX-'),width=marker.length+20;
  let tail=Buffer.alloc(0),count=0;
  for await(const chunk of chunks){
    const data=Buffer.concat([tail,chunk]);
    for(let i=data.indexOf(marker);i!==-1&&i+width<=data.length;i=data.indexOf(marker,i+1)){
      if(/^[A-Za-z0-9_-]{20}$/.test(data.subarray(i+marker.length,i+width).toString('latin1')))count++;
    }
    tail=data.subarray(Math.max(0,data.length-width+1));
  }
  return count;
}

function checkedFile(asar,archive,name,max){
  const stat=asar.statFile(archive,path.normalize(name),false);
  check(!stat.link&&!stat.unpacked&&!stat.files&&Number.isSafeInteger(stat.size)&&stat.size>0&&stat.size<=max);
  return asar.extractFile(archive,path.normalize(name));
}

// Source copy, loose resources and ASAR-unpacked validation retain the normal
// deny policy. Only this exact, inspected packed member is consumed here.
export async function validateDesktopMember(asar,archive,entries,approval,officialClient){
  let manifest;
  try{manifest=JSON.parse(checkedFile(asar,archive,'package.json',131072));}catch{check(false);}
  check(manifest&&typeof manifest==='object'&&!Array.isArray(manifest));
  const matches=entries.filter(e=>e.path.toLowerCase()===member);
  if(!['1.0.3','1.0.4','1.0.5'].includes(manifest.version)){
    check(matches.length===0);
    return entries;
  }
  check(typeof officialClient==='string'&&digest(officialClient)==='520fee6c7ef33a94efb5bfa0f010b7f2ae82fde72c9795fc5c01397310e83ad2');
  check(approval&&Object.keys(approval).sort().join(',')==='clientId,parameterSha256,provenanceSha256,version'&&
    approval.version===manifest.version&&approval.clientId===officialClient&&manifest.config?.publisherOAuth?.googleDesktopClientId===officialClient&&
    canonical(approval.parameterSha256)&&canonical(approval.provenanceSha256));
  check(matches.length===1&&matches[0].path===member&&matches[0].kind==='file'&&!matches[0].unpacked);
  const raw=checkedFile(asar,archive,member,200);
  let value;
  try{value=JSON.parse(raw).client_secret;}catch{check(false);}
  check(typeof value==='string'&&/^GOCSPX-[a-zA-Z0-9_-]{20,128}$/.test(value)&&digest(value)===approval.parameterSha256&&
    raw.equals(Buffer.from(JSON.stringify({client_secret:value})+'\n')));
  const position=stat=>{check(typeof stat.offset==='string'&&/^(0|[1-9][0-9]*)$/.test(stat.offset)&&
    Number.isSafeInteger(stat.size)&&stat.size>=0);return [BigInt(stat.offset),BigInt(stat.offset)+BigInt(stat.size)];};
  const [start,end]=position(asar.statFile(archive,path.normalize(member),false));
  for(const e of entries){
    if(e.kind!=='file'||e.unpacked||e.path===member)continue;
    const [first,last]=position(asar.statFile(archive,path.normalize(e.path),false));
    check(first===last||last<=start||first>=end);
  }
  check(await countDesktopParameters(createReadStream(archive))===1);
  return entries.filter(e=>e!==matches[0]);
}
