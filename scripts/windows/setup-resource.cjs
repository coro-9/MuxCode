// Read-only bounded PE resource parsing. Never loads or executes the image.
'use strict';
const fs=require('node:fs'),path=require('node:path');
const fail=message=>{throw Error('SETUP_PAYLOAD: '+message);};
const need=(ok,message)=>{if(!ok)fail(message);};
function physical(file,kind='file'){
 const full=path.resolve(file),anchor=path.parse(full).root;let current=anchor;
 for(const part of full.slice(anchor.length).split(path.sep).filter(Boolean)){current=path.join(current,part);need(!fs.lstatSync(current).isSymbolicLink(),'linked ancestor/input');}
 const stat=fs.lstatSync(full);need(kind==='directory'?stat.isDirectory():stat.isFile()&&stat.nlink===1,'physical single-link file/directory required');return{file:full,stat};
}
function sameFile(file,before){const after=physical(file).stat;need(['size','mtimeMs','ctimeMs','ino','dev'].every(k=>after[k]===before[k]),'input changed during read');}
function reader(file){
 const input=physical(file),fd=fs.openSync(input.file,'r');let readBytes=0;
 const range=(start,size)=>need(Number.isSafeInteger(start)&&Number.isSafeInteger(size)&&start>=0&&size>=0&&start+size<=input.stat.size,'file range');
 const read=(start,size)=>{range(start,size);need(size<=1024*1024,'bounded read exceeded');const buffer=Buffer.alloc(size);need(fs.readSync(fd,buffer,0,size,start)===size,'short read');readBytes+=size;return buffer;};
 return{...input,range,read,bytesRead:()=>readBytes,close:()=>fs.closeSync(fd)};
}
function locateSetupPayload(file){
 const io=reader(file);
 try{
  const dos=io.read(0,64);need(dos.toString('ascii',0,2)==='MZ','DOS signature');
  const offset=dos.readUInt32LE(60),coff=io.read(offset,24);need(coff.readUInt32LE(0)===0x4550,'PE signature');
  const sectionsCount=coff.readUInt16LE(6),optionalSize=coff.readUInt16LE(20);need(sectionsCount>0&&sectionsCount<=32&&optionalSize>=112&&optionalSize<=4096,'PE header bounds');
  const optional=io.read(offset+24,optionalSize),magic=optional.readUInt16LE(0);need([0x10b,0x20b].includes(magic),'PE optional header');
  const directoryOffset=magic===0x10b?96:112,numberDirectories=optional.readUInt32LE(directoryOffset-4);
  need(numberDirectories>=3&&numberDirectories<=16&&directoryOffset+8*numberDirectories<=optional.length,'PE directories');
  const headersSize=optional.readUInt32LE(60);need(headersSize>=offset+24+optionalSize+40*sectionsCount&&headersSize<=1024*1024,'PE headers extent');io.range(0,headersSize);
  const sectionBytes=io.read(offset+24+optionalSize,sectionsCount*40),sections=[];
  for(let i=0;i<sectionsCount;i++){
   const b=sectionBytes.subarray(i*40,i*40+40),section={name:b.subarray(0,8).toString('ascii').replace(/\0.*$/,''),rva:b.readUInt32LE(12),virtualSize:b.readUInt32LE(8),offset:b.readUInt32LE(20),size:b.readUInt32LE(16)};
   io.range(section.offset,section.size);if(section.size)need(section.offset>=headersSize,'section overlaps headers');sections.push(section);
  }
  const sorted=sections.filter(s=>s.size).sort((a,b)=>a.offset-b.offset);for(let i=1;i<sorted.length;i++)need(sorted[i-1].offset+sorted[i-1].size<=sorted[i].offset,'overlapping section ranges');
  const rvaOffset=(rva,size)=>{need(Number.isSafeInteger(rva)&&Number.isSafeInteger(size)&&rva>=0&&size>=0,'invalid RVA');const matches=sections.filter(s=>rva>=s.rva&&rva+size<=s.rva+s.size);need(matches.length===1,'ambiguous/outside raw RVA');return matches[0].offset+rva-matches[0].rva;};
  const resourceRva=optional.readUInt32LE(directoryOffset+16),resourceSize=optional.readUInt32LE(directoryOffset+20);need(resourceRva&&resourceSize>=16,'resource directory missing');
  const resourceOffset=rvaOffset(resourceRva,resourceSize),claims=[],visited=new Set(),paths=new Set(),resources=[];
  const resourceRead=(at,size,kind)=>{need(Number.isSafeInteger(at)&&Number.isSafeInteger(size)&&at>=0&&size>=0&&at+size<=resourceSize,'resource structure outside directory');if(size)claims.push({start:at,end:at+size,kind});return io.read(resourceOffset+at,size);};
  const keyOf=raw=>{if(!(raw&0x80000000)){need(raw<=65535,'resource integer ID');return raw;}const at=raw&0x7fffffff,n=resourceRead(at,2,'name length').readUInt16LE(0);need(n>0&&n<=256,'resource name length');const value=resourceRead(at+2,n*2,'name').toString('utf16le');need(!/[\u0000-\u001f\ufffd]/.test(value),'resource name');return value;};
  function visit(at,keys=[]){
   need(keys.length<3&&!visited.has(at)&&visited.size<512,'resource cycle/depth/count');visited.add(at);
   const header=resourceRead(at,16,'directory'),named=header.readUInt16LE(12),ids=header.readUInt16LE(14),count=named+ids;need(count>0&&count<=512,'resource entry count');
   const table=resourceRead(at+16,count*8,'directory entries'),siblings=new Set();
   for(let i=0;i<count;i++){
    const rawKey=table.readUInt32LE(i*8),target=table.readUInt32LE(i*8+4);need(!!(rawKey&0x80000000)===(i<named),'resource named/ID ordering');
    const key=keyOf(rawKey),identity=typeof key+':'+String(key).toLowerCase();need(!siblings.has(identity),'duplicate/case resource key');siblings.add(identity);
    const next=[...keys,key];
    if(target&0x80000000){need(next.length<3,'resource unexpected subdirectory');visit(target&0x7fffffff,next);}
    else{
     need(next.length===3&&typeof next[2]==='number','resource leaf depth/language');const data=resourceRead(target,16,'data entry');need(data.readUInt32LE(12)===0,'resource data reserved');
     const rva=data.readUInt32LE(0),size=data.readUInt32LE(4),start=rvaOffset(rva,size);need(size>0&&start>=resourceOffset&&start+size<=resourceOffset+resourceSize,'resource data outside directory');
     claims.push({start:start-resourceOffset,end:start-resourceOffset+size,kind:'resource data'});
     const id=JSON.stringify(next.map(v=>typeof v+':'+String(v).toLowerCase()));need(!paths.has(id),'duplicate resource');paths.add(id);resources.push({keys:next,offset:start,size,codepage:data.readUInt32LE(8)});need(resources.length<=512,'resource count');
    }
   }
  }
  visit(0);claims.sort((a,b)=>a.start-b.start||a.end-b.end);for(let i=1;i<claims.length;i++)need(claims[i-1].end<=claims[i].start,'overlapping resource structures/data');
  const payloads=resources.filter(r=>typeof r.keys[0]==='string'&&r.keys[0].toLowerCase()==='data');need(payloads.length===1,'exactly one DATA payload resource required');
  const payload=payloads[0];need(JSON.stringify(payload.keys)===JSON.stringify(['DATA',131,1033]),'unexpected DATA identifier/language');
  need(payload.size>=22&&payload.size<2*1024**3,'embedded archive size');need(io.read(payload.offset,4).readUInt32LE(0)===0x04034b50,'embedded ZIP signature');
  sameFile(io.file,io.stat);return{file:io.file,stat:io.stat,pe:{machine:coff.readUInt16LE(4),magic,sections,resourceOffset,resourceSize},resources,payload,metadataReadBytes:io.bytesRead()};
 }finally{io.close();}
}
function readZipDirectory(file,payload){
 const io=reader(file);
 try{
  const end=io.read(payload.offset+payload.size-22,22);need(end.readUInt32LE(0)===0x06054b50,'ZIP EOCD/comment');
  need(end.readUInt16LE(4)===0&&end.readUInt16LE(6)===0&&end.readUInt16LE(20)===0,'ZIP disk/comment');
  const count=end.readUInt16LE(10),centralSize=end.readUInt32LE(12),centralOffset=end.readUInt32LE(16);need(count>0&&count<=16&&end.readUInt16LE(8)===count,'ZIP count');
  need(centralOffset+centralSize+22===payload.size&&centralSize<=65536,'ZIP central directory extent');
  const central=io.read(payload.offset+centralOffset,centralSize),entries=[];let at=0;
  for(let i=0;i<count;i++){
   need(at+46<=central.length&&central.readUInt32LE(at)===0x02014b50,'ZIP central signature');const nameBytes=central.readUInt16LE(at+28),extraBytes=central.readUInt16LE(at+30),commentBytes=central.readUInt16LE(at+32),extent=46+nameBytes+extraBytes+commentBytes;
   need(at+extent<=central.length,'ZIP central name/extra bounds');
   const raw=central.subarray(at+46,at+46+nameBytes);need(raw.length>0&&[...raw].every(b=>b>=0x21&&b<=0x7e),'ZIP ASCII root filename');const name=raw.toString('ascii');
   const row={name,versionMadeBy:central.readUInt16LE(at+4),versionNeeded:central.readUInt16LE(at+6),flags:central.readUInt16LE(at+8),compression:central.readUInt16LE(at+10),dosTime:central.readUInt16LE(at+12),dosDate:central.readUInt16LE(at+14),crc32:central.readUInt32LE(at+16),compressedSize:central.readUInt32LE(at+20),size:central.readUInt32LE(at+24),extraBytes,commentBytes,disk:central.readUInt16LE(at+34),internalAttributes:central.readUInt16LE(at+36),externalAttributes:central.readUInt32LE(at+38),localOffset:central.readUInt32LE(at+42)};
   entries.push(row);at+=extent;
  }
  need(at===central.length,'extra central data');sameFile(io.file,io.stat);return{entries,centralOffset,centralSize,metadataReadBytes:io.bytesRead()};
 }finally{io.close();}
}
module.exports={need,physical,sameFile,reader,locateSetupPayload,readZipDirectory};
