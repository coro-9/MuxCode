import {test} from 'node:test';
import assert from 'node:assert/strict';
import {createRequire} from 'node:module';
import {mkdtempSync,writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {deflateRawSync} from 'node:zlib';
import {PassThrough,Readable} from 'node:stream';
import {boundedDeliveryContent} from './validate-package-inputs.mjs';
const yauzl=createRequire(import.meta.url)('yauzl');
function zip(data,compressed){
 const name=Buffer.from('lib/net45/resources/provider-engines/delivery.json'),payload=compressed?deflateRawSync(data):data;
 let crc=0xffffffff;for(const b of data){crc^=b;for(let n=0;n<8;n++)crc=(crc>>>1)^((crc&1)?0xedb88320:0);}crc=(crc^0xffffffff)>>>0;
 const local=Buffer.alloc(30);local.writeUInt32LE(0x04034b50);local.writeUInt16LE(20,4);local.writeUInt16LE(compressed?8:0,8);local.writeUInt32LE(crc,14);local.writeUInt32LE(payload.length,18);local.writeUInt32LE(data.length,22);local.writeUInt16LE(name.length,26);
 const dir=Buffer.alloc(46);dir.writeUInt32LE(0x02014b50);dir.writeUInt16LE(20,4);dir.writeUInt16LE(20,6);dir.writeUInt16LE(compressed?8:0,10);dir.writeUInt32LE(crc,16);dir.writeUInt32LE(payload.length,20);dir.writeUInt32LE(data.length,24);dir.writeUInt16LE(name.length,28);
 const end=Buffer.alloc(22);end.writeUInt32LE(0x06054b50);end.writeUInt16LE(1,8);end.writeUInt16LE(1,10);end.writeUInt32LE(dir.length+name.length,12);end.writeUInt32LE(local.length+name.length+payload.length,16);
 return Buffer.concat([local,name,payload,dir,name,end]);
}
for(const compressed of [false,true])test(`real yauzl ${compressed?'deflated':'stored'} metadata settles on end`,{timeout:4000},async()=>{
 const bytes=Buffer.from('{"version":1,"fixture":"not a release"}'),dir=mkdtempSync(join(tmpdir(),'metadata-stream-')),file=join(dir,'fixture.nupkg');writeFileSync(file,zip(bytes,compressed));
 const archive=await new Promise((ok,bad)=>yauzl.open(file,{lazyEntries:true},(e,z)=>e?bad(e):ok(z)));
 let stream,timer;
 try{const entry=await new Promise((ok,bad)=>{archive.once('error',bad);archive.once('entry',ok);archive.readEntry();});stream=await new Promise((ok,bad)=>archive.openReadStream(entry,(e,s)=>e?bad(e):ok(s)));
  const result=await Promise.race([boundedDeliveryContent(stream,entry.uncompressedSize),new Promise((_,bad)=>{timer=setTimeout(()=>bad(Error('METADATA_STREAM_DID_NOT_SETTLE_AFTER_END')),1000);})]);assert.deepEqual(result,bytes);
 }finally{clearTimeout(timer);stream?.destroy();archive.close();}
});
test('truncated, oversized and transport-error streams reject without accepting metadata',async()=>{
 await assert.rejects(boundedDeliveryContent(Readable.from([Buffer.from('a')]),2),/size mismatch/);
 await assert.rejects(boundedDeliveryContent(Readable.from([Buffer.from('abc')]),2),/size mismatch/);
 const stream=new PassThrough();const result=boundedDeliveryContent(stream,2);stream.destroy(Error('synthetic transport failure'));await assert.rejects(result,/synthetic transport failure/);
});
test('premature close without end rejects rather than leaving verification pending',async()=>{
 const stream=new PassThrough();const result=boundedDeliveryContent(stream,2);stream.write('a');stream.destroy();await assert.rejects(result,/closed before end|premature/i);
});
