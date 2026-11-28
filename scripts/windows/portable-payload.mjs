// Read-only archive equality evidence; never extracts or launches any file.
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
import { canonicalPath, checkedPath, walkChecked } from './package-input-policy.mjs';
import { readArchivedPayload } from './nupkg-payload.mjs';
const require=createRequire(new URL('../../package.json',import.meta.url)),yauzl=require('yauzl'),crc32=require('buffer-crc32');
const here=path.dirname(fileURLToPath(import.meta.url));
const fail=message=>{throw Error('PORTABLE_PAYLOAD: '+message);};
const requireThat=(value,message)=>{if(!value)fail(message);};
function stat(file){const s=fs.lstatSync(file);requireThat(s.isFile()&&s.nlink===1,'single-link regular file required');return s;}
function unchanged(file,before){const after=stat(file);requireThat(before.dev===after.dev&&before.ino===after.ino&&before.size===after.size&&before.mtimeMs===after.mtimeMs&&before.ctimeMs===after.ctimeMs,'input changed during inspection: '+file);}
async function fileHash(file){const before=stat(file),h=crypto.createHash('sha256');let size=0;for await(const b of fs.createReadStream(file,{highWaterMark:1024*1024})){size+=b.length;h.update(b);}requireThat(size===before.size,'file stream size mismatch');unchanged(file,before);return h.digest('hex');}
function decodeName(bytes,flags){
 requireThat(Buffer.isBuffer(bytes),'raw ZIP name required');
 if(!(flags&0x800))requireThat(bytes.every(b=>b<128),'unflagged non-ASCII ZIP name unsupported');
 try{return new TextDecoder('utf-8',{fatal:true,ignoreBOM:true}).decode(bytes);}catch{fail('invalid UTF-8 ZIP name');}
}
function read(fd,offset,size,total){requireThat(Number.isSafeInteger(offset)&&Number.isSafeInteger(size)&&offset>=0&&size>=0&&size<=131102&&offset+size<=total,'local ZIP header out of bounds');const b=Buffer.alloc(size);requireThat(fs.readSync(fd,b,0,size,offset)===size,'short local ZIP header');return b;}
function checkExtra(bytes){let offset=0;while(offset<bytes.length){requireThat(offset+4<=bytes.length,'truncated local extra field');const id=bytes.readUInt16LE(offset),size=bytes.readUInt16LE(offset+2);offset+=4;requireThat(offset+size<=bytes.length,'truncated local extra payload');requireThat(id!==0x7075,'alternate Unicode path extra field unsupported');offset+=size;}}
function localHeader(fd,entry,total){
 const header=read(fd,entry.relativeOffsetOfLocalHeader,30,total);requireThat(header.readUInt32LE(0)===0x04034b50,'local header signature');
 requireThat(header.readUInt16LE(6)===entry.generalPurposeBitFlag&&header.readUInt16LE(8)===entry.compressionMethod,'local/central flags or method mismatch');
 const nameSize=header.readUInt16LE(26),extraSize=header.readUInt16LE(28),tail=read(fd,entry.relativeOffsetOfLocalHeader+30,nameSize+extraSize,total);
 requireThat(tail.subarray(0,nameSize).equals(entry.fileName),'local/central filename mismatch');checkExtra(tail.subarray(nameSize));
 const start=entry.relativeOffsetOfLocalHeader+30+nameSize+extraSize;
 requireThat(Number.isSafeInteger(entry.compressedSize)&&entry.compressedSize>=0&&start+entry.compressedSize<=total,'compressed data out of bounds');
 if(!(entry.generalPurposeBitFlag&8)){
  requireThat(header.readUInt32LE(14)===entry.crc32,'local/central CRC mismatch');
  for(const [offset,size]of [[18,entry.compressedSize],[22,entry.uncompressedSize]])requireThat(header.readUInt32LE(offset)===size||header.readUInt32LE(offset)===0xffffffff,'local/central size mismatch');
 }
 return {offset:entry.relativeOffsetOfLocalHeader,start,end:start+entry.compressedSize};
}
export async function validatePortablePayload(appDir,zipFile){
 requireThat(path.isAbsolute(appDir)&&path.isAbsolute(zipFile),'absolute app and ZIP paths required');
 appDir=checkedPath(appDir);zipFile=checkedPath(path.dirname(zipFile),path.basename(zipFile));
 const zipBefore=stat(zipFile),expected=new Map(),folded=new Set(),snapshots=[],directorySnapshots=[];let expectedBytes=0;
 requireThat(fs.lstatSync(appDir).isDirectory(),'app directory required');directorySnapshots.push({file:appDir,before:fs.lstatSync(appDir)});
 walkChecked(appDir,entry=>{const p=canonicalPath(entry.path);requireThat(['file','directory'].includes(entry.kind),'loose link or special file refused');requireThat(!folded.has(p.toLowerCase()),'loose duplicate/case alias');folded.add(p.toLowerCase());const file=checkedPath(appDir,p),s=fs.lstatSync(file);if(entry.kind==='directory')directorySnapshots.push({file,before:s});expected.set(p,{path:p,kind:entry.kind,...(entry.kind==='file'?{bytes:s.size}:{})});});
 requireThat(expected.size>0&&expected.size<=100000,'expected inventory count bound');
 for(const entry of expected.values())if(entry.kind==='file'){const file=checkedPath(appDir,entry.path),before=stat(file);requireThat(entry.bytes===before.size&&entry.bytes<=16*1024**3,'loose size changed or per-file bound');entry.sha256=await fileHash(file);snapshots.push({file,before});expectedBytes+=entry.bytes;}
 requireThat(Number.isSafeInteger(expectedBytes)&&expectedBytes<=128*1024**3,'total byte bound');
 const remaining=new Set(expected.keys()),seen=new Set(),entries=[],ranges=[];let totalBytes=0;
 const zip=await new Promise((accept,reject)=>yauzl.open(zipFile,{lazyEntries:true,decodeStrings:false,validateEntrySizes:true},(e,value)=>e?reject(e):accept(value)));
 const fd=fs.openSync(zipFile,'r');
 try{await new Promise((accept,reject)=>{let settled=false;const rejectOnce=error=>{if(settled)return;settled=true;zip.close();reject(error);};
  zip.on('error',rejectOnce);zip.once('end',()=>{if(settled)return;if(remaining.size)return rejectOnce(Error('PORTABLE_PAYLOAD: missing expected paths: '+[...remaining].slice(0,8).join(', ')));settled=true;accept();});
  zip.on('entry',async entry=>{if(settled)return;try{
   requireThat(entries.length<expected.size,'entry count exceeds exact inventory');
   const rawName=decodeName(entry.fileName,entry.generalPurposeBitFlag),directory=/[\\/]$/.test(rawName),p=canonicalPath(directory?rawName.slice(0,-1):rawName),key=p.toLowerCase();
   requireThat(!seen.has(key),'duplicate/case/separator alias: '+p);seen.add(key);
   const pin=expected.get(p);requireThat(pin,'extra or wrong-case path: '+p);requireThat(pin.kind===(directory?'directory':'file'),'entry kind differs: '+p);
   const unixType=(entry.externalFileAttributes>>>16)&0xf000;
   requireThat([0,directory?0x4000:0x8000].includes(unixType)&&!(entry.externalFileAttributes&0x400),'link/special/reparse entry refused');
   requireThat(!(entry.externalFileAttributes&0x10)||directory,'directory attribute/name mismatch');
   requireThat(!entry.isEncrypted()&&!(entry.generalPurposeBitFlag&~0x80e),'encrypted/unsupported ZIP flags');
   requireThat([0,8].includes(entry.compressionMethod),'unsupported compression');
   requireThat(!entry.extraFields.some(e=>e.id===0x7075),'alternate Unicode path extra field unsupported');
   const limit=directory?0:pin.bytes;requireThat(Number.isSafeInteger(entry.uncompressedSize)&&entry.uncompressedSize===limit,'declared payload size mismatch: '+p);
   totalBytes+=entry.uncompressedSize;requireThat(totalBytes<=expectedBytes,'decoded total exceeds audited inventory');
   const region=localHeader(fd,entry,zipBefore.size);requireThat(!ranges.some(r=>region.offset<r.end&&region.end>r.offset),'overlapping local ZIP entries');ranges.push(region);
   const stream=await new Promise((accept,reject)=>zip.openReadStream(entry,(e,value)=>e?reject(e):accept(value)));
   let checksum=0;stream.on('data',chunk=>{checksum=crc32.unsigned(chunk,checksum);});
   const data=await readArchivedPayload(stream,limit);requireThat(checksum===entry.crc32,'decoded CRC mismatch: '+p);
   requireThat(directory||data.sha256===pin.sha256,'decoded payload byte mismatch: '+p);
   remaining.delete(p);for(let i=p.lastIndexOf('/');i>0;i=p.lastIndexOf('/',i-1))remaining.delete(p.slice(0,i));
   entries.push({path:p,rawName,rawNameHex:entry.fileName.toString('hex'),kind:pin.kind,bytes:limit,sha256:data.sha256,crc32:entry.crc32,compression:entry.compressionMethod,flags:entry.generalPurposeBitFlag});zip.readEntry();
  }catch(error){rejectOnce(error);}});zip.readEntry();});
 }finally{zip.close();fs.closeSync(fd);}
 for(const {file,before}of snapshots)unchanged(file,before);for(const d of directorySnapshots){const after=fs.lstatSync(checkedPath(d.file));requireThat(after.isDirectory()&&after.dev===d.before.dev&&after.ino===d.before.ino&&after.mtimeMs===d.before.mtimeMs&&after.ctimeMs===d.before.ctimeMs,'loose directory changed');}unchanged(zipFile,zipBefore);
 const zipSha256=await fileHash(zipFile),inventory=[...expected.values()].sort((a,b)=>a.path.localeCompare(b.path,'en'));
 return {status:'PORTABLE_EXACT_LOOSE_PAYLOAD_PASS',scope:'Read-only exact payload equality; loose app policy validation is a separate prerequisite',appDir,zipFile,zipBytes:zipBefore.size,zipSha256,expectedFiles:inventory.filter(e=>e.kind==='file').length,archiveEntries:entries.length,decodedBytes:totalBytes,inventorySha256:crypto.createHash('sha256').update(JSON.stringify(inventory)).digest('hex'),inventory,entries,limits:['No executable launched or archive extracted. No installer/native/rights/public-release acceptance.','Windows writer backslash separators are explicitly canonicalized with existing canonicalPath; original raw names remain recorded; no byte hash is normalized.','Unflagged non-ASCII names and alternate Unicode-path extra fields are rejected rather than guessed.','Only bounded stored/deflate entries whose declared sizes exactly match the audited loose inventory are decoded.']};
}
if(process.argv[1]&&path.resolve(process.argv[1])===fileURLToPath(import.meta.url)) throw Error('Use canonical-artifact-stage.mjs through the official package flow.');
