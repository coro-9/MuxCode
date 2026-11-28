// Evidence prototype only. ZIP32 container canonicalization, never executable launch.
import fs from 'node:fs';
import path from 'node:path';
import {createHash} from 'node:crypto';
import {createInflateRaw,crc32 as nativeCrc32} from 'node:zlib';
import {Transform,Writable} from 'node:stream';
import {pipeline} from 'node:stream/promises';
export const POLICY='muxcode-canonical-zip32-v1';
export const EPOCH='1980-01-01T00:00:00Z';
const CHUNK=64*1024,U32=0xffffffff,MAX_ENTRIES=60000,MAX_DECODED=16*1024**3;
const assert=(yes,message)=>{if(!yes)throw Error('CANONICAL_ZIP: '+message);};
const sha=()=>createHash('sha256');
const isSha=v=>typeof v==='string'&&/^[a-f0-9]{64}$/.test(v);
export function crc32(bytes,prior=0){return nativeCrc32(bytes,prior);}
const identity=s=>[s.dev,s.ino,s.mode,s.size,s.mtimeMs,s.ctimeMs,s.nlink].join(':');
export function physical(file,kind='file'){
 assert(typeof file==='string'&&path.isAbsolute(file)&&path.resolve(file)===file&&!file.includes('\0'),'canonical absolute physical path required');
 assert(process.platform!=='win32'||/^[A-Za-z]:\\/.test(file),'UNC/device namespace refused');
 const pins=[];let p=file;
 for(;;){const s=fs.lstatSync(p),a=fs.realpathSync.native(p),equal=process.platform==='win32'?a.toLowerCase()===p.toLowerCase():a===p;
  assert(!s.isSymbolicLink()&&equal,'physical path/link refused');
  if(p===file&&kind==='file')assert(s.isFile()&&s.nlink===1,'single-link regular file required');else assert(s.isDirectory(),'physical directory required');
  pins.push([p,p===file&&kind==='file'?identity(s):[s.dev,s.ino,s.mode].join(':')]);const next=path.dirname(p);if(next===p)break;p=next;
 }return pins;
}
function pinned(file,pins,fd){assert(JSON.stringify(physical(file))===JSON.stringify(pins),'source identity changed');if(fd!==undefined)assert(identity(fs.fstatSync(fd))===pins[0][1],'open source identity changed');}
export function canonicalName(raw){
 assert(typeof raw==='string'&&raw.length>0&&Buffer.byteLength(raw,'utf8')<=65535&&!/[\u0000-\u001f\u007f]/.test(raw),'invalid entry name');
 const name=raw.replaceAll('\\','/'),directory=name.endsWith('/'),parts=(directory?name.slice(0,-1):name).split('/');
 assert(parts.length>0&&parts.every(p=>p&&p!=='.'&&p!=='..'&&!/[<>:"|?*]/.test(p)&&!/[. ]$/.test(p)&&!/^(CON|PRN|AUX|NUL|COM[1-9]|LPT[1-9])(?:\.|$)/i.test(p)),'unsafe entry path');
 assert(!name.startsWith('/'),'absolute entry name');assert(Buffer.from(name,'utf8').toString('utf8')===name,'invalid unicode name');return name;
}
function unique(rows){const seen=new Map();for(const e of rows){const key=e.name.replace(/\/$/,'').toLowerCase();assert(!seen.has(key),'duplicate/case/separator alias');seen.set(key,e);}
 for(const e of rows){const p=e.name.replace(/\/$/,'');for(let i=p.indexOf('/');i>=0;i=p.indexOf('/',i+1)){const ancestor=seen.get(p.slice(0,i).toLowerCase());assert(!ancestor||ancestor.name.endsWith('/'),'file used as directory');}}
}
function nameFrom(bytes,flags){assert(!(flags&~0x800),'unsupported flags/descriptors/encryption');if(!(flags&0x800))assert(bytes.every(v=>v<128),'unflagged non-ASCII name');let result;try{result=new TextDecoder('utf-8',{fatal:true,ignoreBOM:true}).decode(bytes);}catch{throw Error('CANONICAL_ZIP: invalid UTF8 filename');}return canonicalName(result);}
function read(fd,start,size,total){assert(Number.isSafeInteger(start)&&Number.isSafeInteger(size)&&start>=0&&size>=0&&size<=CHUNK*4&&start+size<=total,'ZIP read bounds');const b=Buffer.alloc(size);assert(fs.readSync(fd,b,0,size,start)===size,'short ZIP read');return b;}
function extras(bytes){let at=0,seen=false;while(at<bytes.length){assert(at+4<=bytes.length,'truncated extra');const id=bytes.readUInt16LE(at),size=bytes.readUInt16LE(at+2);at+=4;assert(at+size<=bytes.length,'truncated extra bytes');
  // Exact observed NTFS timestamp block only. Reject name overrides and ZIP64.
  assert(!seen&&id===10&&size===32&&bytes.readUInt32LE(at)===0&&bytes.readUInt16LE(at+4)===1&&bytes.readUInt16LE(at+6)===24,'unsupported extra field');seen=true;at+=size;
 }}
export function inspectZip(file){
 const pins=physical(file),fd=fs.openSync(file,'r'),size=fs.fstatSync(fd).size;assert(size>=22&&size<U32,'ZIP32 size bound');
 try{pinned(file,pins,fd);const tail=read(fd,Math.max(0,size-65557),Math.min(size,65557),size);let rel=-1;
  for(let i=tail.length-22;i>=0;i--)if(tail.readUInt32LE(i)===0x06054b50&&i+22+tail.readUInt16LE(i+20)===tail.length){rel=i;break;}
  assert(rel>=0,'EOCD/trailer refused');const end=tail.subarray(rel),endAt=size-tail.length+rel;
  assert(end.readUInt16LE(4)===0&&end.readUInt16LE(6)===0,'multi-disk refused');const count=end.readUInt16LE(10),cdSize=end.readUInt32LE(12),cdOffset=end.readUInt32LE(16);
  assert(count>0&&count<=MAX_ENTRIES&&count===end.readUInt16LE(8)&&cdSize!==U32&&cdOffset!==U32&&cdOffset+cdSize===endAt,'central directory bounds/ZIP64');
  const entries=[];let at=cdOffset,totalDecoded=0;
  for(let i=0;i<count;i++){const h=read(fd,at,46,size);assert(h.readUInt32LE(0)===0x02014b50,'central signature');const nameLen=h.readUInt16LE(28),extraLen=h.readUInt16LE(30),commentLen=h.readUInt16LE(32),tail=read(fd,at+46,nameLen+extraLen+commentLen,size);
   const flags=h.readUInt16LE(8),method=h.readUInt16LE(10),name=nameFrom(tail.subarray(0,nameLen),flags),directory=name.endsWith('/'),bytes=h.readUInt32LE(24),compressedSize=h.readUInt32LE(20),crc=h.readUInt32LE(16),localOffset=h.readUInt32LE(42),attrs=h.readUInt32LE(38),unix=(attrs>>>16)&0xf000;
   assert(h.readUInt16LE(6)<=20&&h.readUInt16LE(34)===0&&[0,8].includes(method)&&bytes!==U32&&compressedSize!==U32&&localOffset!==U32,'unsupported ZIP structure');
   assert([0,directory?0x4000:0x8000].includes(unix)&&!(attrs&0x400)&&(!(attrs&0x10)||directory),'link/special/attribute refused');
   extras(tail.subarray(nameLen,nameLen+extraLen));const local=read(fd,localOffset,30,size);assert(local.readUInt32LE(0)===0x04034b50,'local signature');
   assert(local.readUInt16LE(4)===h.readUInt16LE(6)&&local.readUInt16LE(6)===flags&&local.readUInt16LE(8)===method&&local.readUInt32LE(14)===crc&&local.readUInt32LE(18)===compressedSize&&local.readUInt32LE(22)===bytes,'local/central metadata mismatch');
   const ln=local.readUInt16LE(26),le=local.readUInt16LE(28),lt=read(fd,localOffset+30,ln+le,size);assert(ln===nameLen&&lt.subarray(0,ln).equals(tail.subarray(0,nameLen)),'local/central raw name mismatch');extras(lt.subarray(ln));
   const offset=localOffset+30+ln+le;assert(offset+compressedSize<=cdOffset,'local data overlaps central');assert(!directory||(bytes===0&&compressedSize===0&&method===0&&crc===0),'directory payload refused');assert(method!==0||bytes===compressedSize,'STORE size mismatch');
   totalDecoded+=bytes;assert(totalDecoded<=MAX_DECODED,'total decoded bound');entries.push({name,rawNameHex:tail.subarray(0,nameLen).toString('hex'),flags,method,size:bytes,compressedSize,crc32:crc,localOffset,offset,end:offset+compressedSize,source:file,pins});at+=46+nameLen+extraLen+commentLen;
  }assert(at===cdOffset+cdSize,'central count mismatch');unique(entries);const ranges=[...entries].sort((a,b)=>a.localOffset-b.localOffset);let cursor=0;for(const r of ranges){assert(r.localOffset===cursor,'local gap/overlap/prefix');cursor=r.end;}assert(cursor===cdOffset,'local trailer refused');pinned(file,pins,fd);
  return{file,size,pins,commentHex:end.subarray(22).toString('hex'),entries};
 }finally{fs.closeSync(fd);}
}
export async function verifyRange(entry,{collect=false}={}){
 assert(entry&&[0,8].includes(entry.method)&&Number.isSafeInteger(entry.offset)&&entry.offset>=0&&Number.isSafeInteger(entry.size)&&entry.size>=0&&entry.size<U32&&Number.isSafeInteger(entry.compressedSize)&&entry.compressedSize>=0&&entry.compressedSize<U32,'invalid range');
 assert(!collect||entry.size<=CHUNK*4,'metadata collection bound');pinned(entry.source,entry.pins);const fd=fs.openSync(entry.source,'r');
 const compressedHash=sha(),decodedHash=sha();let compressedBytes=0,bytes=0,crc=0;const chunks=[];
 try{pinned(entry.source,entry.pins,fd);assert(entry.offset+entry.compressedSize<=fs.fstatSync(fd).size,'range bounds');
  const source=entry.compressedSize?fs.createReadStream(entry.source,{fd,autoClose:false,start:entry.offset,end:entry.offset+entry.compressedSize-1,highWaterMark:CHUNK}):null;
  const compressed=new Transform({transform(b,_e,cb){compressedBytes+=b.length;compressedHash.update(b);cb(null,b);}}),decoded=new Writable({write(b,_e,cb){try{bytes+=b.length;assert(bytes<=entry.size,'decoded overflow');decodedHash.update(b);crc=crc32(b,crc);if(collect)chunks.push(b);cb();}catch(e){cb(e);}}});
  if(source){if(entry.method===8){const inflate=createInflateRaw({chunkSize:CHUNK});await pipeline(source,compressed,inflate,decoded);assert(inflate.bytesWritten===entry.compressedSize,'compressed trailing bytes refused');}else await pipeline(source,compressed,decoded);}
  else assert(entry.method===0,'empty deflate range');
  assert(bytes===entry.size&&compressedBytes===entry.compressedSize&&crc===entry.crc32,'size/CRC mismatch');const result={sha256:decodedHash.digest('hex'),compressedSha256:compressedHash.digest('hex'),size:bytes,crc32:crc};
  if(entry.sha256!==undefined)assert(result.sha256===entry.sha256,'decoded SHA mismatch');if(entry.compressedSha256!==undefined)assert(result.compressedSha256===entry.compressedSha256,'compressed SHA mismatch');pinned(entry.source,entry.pins,fd);return{...result,...(collect?{content:Buffer.concat(chunks,bytes)}:{})};
 }finally{fs.closeSync(fd);}
}
async function plain(entry){assert(isSha(entry.sha256)&&Number.isSafeInteger(entry.size)&&entry.size>=0&&entry.size<U32,'plain file hash/size required');const pins=physical(entry.path),s=fs.lstatSync(entry.path);assert(s.size===entry.size,'plain file size mismatch');const h=sha();let size=0,crc=0;const fd=fs.openSync(entry.path,'r');try{pinned(entry.path,pins,fd);if(entry.size)for await(const b of fs.createReadStream(entry.path,{fd,autoClose:false,highWaterMark:CHUNK})){size+=b.length;assert(size<=entry.size,'plain size overflow');h.update(b);crc=crc32(b,crc);}assert(size===entry.size&&h.digest('hex')===entry.sha256,'plain source SHA mismatch');pinned(entry.path,pins,fd);}finally{fs.closeSync(fd);}return{name:entry.name,source:entry.path,pins,offset:0,size:entry.size,compressedSize:entry.size,method:0,crc32:crc,sha256:entry.sha256,compressedSha256:entry.sha256};}
function options(value,allowed){assert(value&&typeof value==='object'&&!Array.isArray(value),'options object required');assert(Object.keys(value).every(k=>allowed.includes(k)),'unknown option');}
export async function writeCanonicalZip(request){
 options(request,['entries','output','epoch']);const {entries,output,epoch=EPOCH}=request;assert(epoch===EPOCH,'fixed epoch required');assert(Array.isArray(entries)&&entries.length>0&&entries.length<=MAX_ENTRIES,'entry count');assert(typeof output==='string'&&path.isAbsolute(output)&&path.resolve(output)===output,'absolute output required');physical(path.dirname(output),'directory');assert(!fs.existsSync(output),'fresh output required');
 const rows=[];for(const input of entries){options(input,input.path?['name','path','size','sha256']:input.bytes?['name','bytes','sha256']:['name','source','pins','offset','size','compressedSize','method','crc32','sha256','compressedSha256']);const name=canonicalName(input.name);assert(name===input.name,'output entry name must use canonical separators');
  if(input.path)rows.push({...await plain({...input,name}),name});
  else if(input.bytes){assert(Buffer.isBuffer(input.bytes)&&input.bytes.length<=CHUNK*4&&isSha(input.sha256)&&sha().update(input.bytes).digest('hex')===input.sha256,'bounded memory bytes/hash');const b=Buffer.from(input.bytes);rows.push({name,bytes:b,size:b.length,compressedSize:b.length,method:0,crc32:crc32(b),sha256:input.sha256,compressedSha256:input.sha256});}
  else{assert(isSha(input.sha256)&&isSha(input.compressedSha256),'range hashes required');await verifyRange(input);rows.push({...input,name});}
 }
 unique(rows);rows.sort((a,b)=>Buffer.compare(Buffer.from(a.name,'utf8'),Buffer.from(b.name,'utf8')));let estimated=22,totalDecoded=0;for(const r of rows){assert(!r.name.endsWith('/')||(r.size===0&&r.method===0),'directory input');estimated+=76+2*Buffer.byteLength(r.name)+r.compressedSize;totalDecoded+=r.size;}assert(estimated<U32&&totalDecoded<=MAX_DECODED,'output ZIP32 bounds');
 const fd=fs.openSync(output,'wx+'),outputIdentity=fs.fstatSync(fd),h=sha();let position=0;const central=[];let complete=false;
 const write=b=>{let at=0;while(at<b.length){const n=fs.writeSync(fd,b,at,b.length-at,position+at);assert(n>0,'short output write');at+=n;}position+=b.length;h.update(b);};
 try{for(const r of rows){const name=Buffer.from(r.name,'utf8'),flags=name.every(v=>v<128)?0:0x800,offset=position,local=Buffer.alloc(30);local.writeUInt32LE(0x04034b50);local.writeUInt16LE(20,4);local.writeUInt16LE(flags,6);local.writeUInt16LE(r.method,8);local.writeUInt16LE(33,12);local.writeUInt32LE(r.crc32,14);local.writeUInt32LE(r.compressedSize,18);local.writeUInt32LE(r.size,22);local.writeUInt16LE(name.length,26);write(local);write(name);
   if(r.bytes)write(r.bytes);else{pinned(r.source,r.pins);const input=fs.openSync(r.source,'r'),b=Buffer.alloc(CHUNK),copied=sha();try{pinned(r.source,r.pins,input);let at=0;while(at<r.compressedSize){const n=fs.readSync(input,b,0,Math.min(CHUNK,r.compressedSize-at),r.offset+at);assert(n>0,'short source copy');const part=b.subarray(0,n);copied.update(part);write(part);at+=n;}assert(copied.digest('hex')===r.compressedSha256,'copy compressed SHA changed');pinned(r.source,r.pins,input);}finally{fs.closeSync(input);}}
   const c=Buffer.alloc(46);c.writeUInt32LE(0x02014b50);c.writeUInt16LE(20,4);c.writeUInt16LE(20,6);c.writeUInt16LE(flags,8);c.writeUInt16LE(r.method,10);c.writeUInt16LE(33,14);c.writeUInt32LE(r.crc32,16);c.writeUInt32LE(r.compressedSize,20);c.writeUInt32LE(r.size,24);c.writeUInt16LE(name.length,28);c.writeUInt32LE(offset,42);central.push([c,name]);
  }const start=position;for(const pair of central)for(const b of pair)write(b);const end=Buffer.alloc(22);end.writeUInt32LE(0x06054b50);end.writeUInt16LE(rows.length,8);end.writeUInt16LE(rows.length,10);end.writeUInt32LE(position-start,12);end.writeUInt32LE(start,16);write(end);fs.fsyncSync(fd);assert(fs.fstatSync(fd).size===position,'output size');
  const outputPins=physical(output),intendedSha256=h.digest('hex'),actual=sha(),buffer=Buffer.alloc(CHUNK);pinned(output,outputPins,fd);
  for(let at=0;at<position;){const n=fs.readSync(fd,buffer,0,Math.min(CHUNK,position-at),at);assert(n>0,'short output readback');actual.update(buffer.subarray(0,n));at+=n;}
  assert(actual.digest('hex')===intendedSha256,'actual output readback SHA mismatch');pinned(output,outputPins,fd);for(const r of rows)if(r.source)pinned(r.source,r.pins);complete=true;
  return{policy:POLICY,epoch,output,size:position,sha256:intendedSha256,outputReadbackVerified:true,entries:rows.map(({name,size,sha256,crc32,method,compressedSize,compressedSha256})=>({name,size,sha256,crc32,method,compressedSize,compressedSha256}))};
 }finally{fs.closeSync(fd);if(!complete){const s=fs.lstatSync(output);if(s.dev===outputIdentity.dev&&s.ino===outputIdentity.ino&&s.nlink===1)fs.unlinkSync(output);}}
}
export async function writeStoredZip(request){options(request,['entries','output','epoch']);assert(Array.isArray(request.entries)&&request.entries.every(e=>e.path&&!e.bytes&&!e.source),'STORE plain-file inputs required');return writeCanonicalZip(request);}
export async function canonicalizeZip(request){
 options(request,['input','output','expected']);const {input,output,expected}=request;
 assert(Array.isArray(expected)&&expected.length>0,'exact expected inventory required');const zip=inspectZip(input),pins=new Map(expected.map(e=>[canonicalName(e.name),e]));assert(pins.size===expected.length&&zip.entries.length===expected.length,'exact entry count');const entries=[];
 for(const e of zip.entries){const pin=pins.get(e.name);assert(pin&&isSha(pin.sha256)&&pin.size===e.size,'missing/extra entry or declared size');const v=await verifyRange({...e,sha256:pin.sha256});entries.push({name:e.name,source:e.source,pins:e.pins,offset:e.offset,size:e.size,compressedSize:e.compressedSize,method:e.method,crc32:e.crc32,sha256:v.sha256,compressedSha256:v.compressedSha256});pins.delete(e.name);}assert(!pins.size,'missing expected entry');return writeCanonicalZip({entries,output});
}
