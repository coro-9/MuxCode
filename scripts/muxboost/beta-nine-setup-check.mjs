import assert from 'node:assert/strict';
import {open,writeFile} from 'node:fs/promises';
import {createReadStream,createWriteStream} from 'node:fs';
import {pipeline} from 'node:stream/promises';
import {createHash} from 'node:crypto';
import {createRequire} from 'node:module';
import {resolve,join} from 'node:path';
const require=createRequire(import.meta.url),yauzl=require('yauzl');
const candidate=resolve('apps/desktop/out/muxcode-beta9-review-20260912-ux/make/squirrel.windows/x64');
const setup=join(candidate,'MuxCode-Desktop-Windows-Setup-x64.exe'),zip=resolve('scripts/muxboost/.build/beta9/setup-extracted.zip');
const file=await open(setup,'r');
const read=async(offset,size)=>{const b=Buffer.alloc(size);const n=await file.read(b,0,size,offset);assert.equal(n.bytesRead,size);return b;};
let payload;
try{
 const dos=await read(0,64);assert.equal(dos.toString('ascii',0,2),'MZ');
 const peOffset=dos.readUInt32LE(60),pe=await read(peOffset,24);assert.equal(pe.readUInt32LE(0),0x4550);
 const optionalSize=pe.readUInt16LE(20),optional=await read(peOffset+24,optionalSize);
 const directoryOffset=optional.readUInt16LE(0)===0x10b?96:112;
 const sections=await read(peOffset+24+optionalSize,pe.readUInt16LE(6)*40);
 const fromRva=rva=>{for(let i=0;i<sections.length;i+=40){const start=sections.readUInt32LE(i+12),size=Math.max(sections.readUInt32LE(i+8),sections.readUInt32LE(i+16));if(rva>=start&&rva<start+size)return sections.readUInt32LE(i+20)+rva-start;}throw Error('Unmapped PE resource RVA');};
 const base=fromRva(optional.readUInt32LE(directoryOffset+16));
 async function visit(offset,path=[]){
  assert.ok(path.length<=3);const header=await read(base+offset,16),count=header.readUInt16LE(12)+header.readUInt16LE(14);assert.ok(count<4096);
  const entries=await read(base+offset+16,count*8);
  for(let i=0;i<count;i++){const value=entries.readUInt32LE(i*8),next=entries.readUInt32LE(i*8+4);let name=String(value);
   if(value>>>31){const address=base+(value&0x7fffffff),length=(await read(address,2)).readUInt16LE();name=(await read(address+2,length*2)).toString('utf16le');}
   if(!path.length&&name!=='DATA'||path.length===1&&name!=='131')continue;
   if(next>>>31)await visit(next&0x7fffffff,[...path,name]);else{const entry=await read(base+next,16);assert.ok(!payload);payload={offset:fromRva(entry.readUInt32LE()),size:entry.readUInt32LE(4)};}
  }
 }
 await visit(0);assert.ok(payload&&payload.size>500_000_000,'Setup must embed the full beta.9 payload');
}finally{await file.close();}
await pipeline(createReadStream(setup,{start:payload.offset,end:payload.offset+payload.size-1}),createWriteStream(zip));
const sha=async path=>{const h=createHash('sha256');for await(const b of createReadStream(path))h.update(b);return h.digest('hex');};
const sources={
 'Update.exe':resolve('node_modules/electron-winstaller/vendor/Squirrel.exe'),
 'muse_code_desktop_windows-0.1.0-beta9-review-full.nupkg':join(candidate,'muse_code_desktop_windows-0.1.0-beta9-review-full.nupkg'),
 'RELEASES':join(candidate,'RELEASES'),
 'background.gif':resolve('node_modules/electron-winstaller/resources/install-spinner.gif'),
 'setupIcon.ico':resolve('apps/desktop/assets/icon.ico')
};
const expected=new Map();for(const [name,path]of Object.entries(sources))expected.set(name,await sha(path));
const verified=[];
await new Promise((accept,reject)=>yauzl.open(zip,{lazyEntries:true},(error,archive)=>{
 if(error)return reject(error);archive.on('error',reject);archive.once('end',()=>expected.size?reject(Error('Missing Setup payload files')):accept());
 archive.on('entry',entry=>{
  const hash=expected.get(entry.fileName);if(!hash){archive.close();reject(Error('Unexpected Setup payload entry '+entry.fileName));return;}
  archive.openReadStream(entry,(error,stream)=>{if(error)return reject(error);const h=createHash('sha256');stream.on('error',reject);stream.on('data',b=>h.update(b));stream.once('end',()=>{const actual=h.digest('hex');if(actual!==hash){archive.close();reject(Error('Setup payload hash mismatch '+entry.fileName));return;}verified.push({name:entry.fileName,bytes:entry.uncompressedSize,sha256:actual});expected.delete(entry.fileName);archive.readEntry();});});
 });archive.readEntry();
}));
const result={status:'PASS',setup,payload,verified};
await writeFile('scripts/muxboost/.build/beta9/setup-check.json',JSON.stringify(result,null,2));console.log(JSON.stringify(result));
