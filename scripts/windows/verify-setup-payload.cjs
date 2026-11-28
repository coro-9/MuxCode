// Candidate-specific, read-only Squirrel Setup embedded payload binding.
// No image load/execution, extraction, installer launch or archive rewrite.
'use strict';
const fs=require('node:fs'),path=require('node:path'),crypto=require('node:crypto'),zlib=require('node:zlib');
const {need,physical,sameFile,reader,locateSetupPayload,readZipDirectory}=require('./setup-resource.cjs');
const ROOT=path.resolve(__dirname,'../..');
const PINS=Object.freeze({supplierVersion:'5.4.4',updater:'76359cd4b0349a83337b941332ad042c90351c2bb0a4628307740324c97984cc',icon:'2f00bea3b009bb113fce60f2dab997c107dc5d5defd151b7046d67d62ade1bbc',background:'a12b67cd73467184d3ccfc473a5c476ac79e90251d7fa4d46a8e15d4c7922b47'});
const digest=bytes=>crypto.createHash('sha256').update(bytes).digest('hex');
async function hashFile(file,sha1=false){
 const input=physical(file),hash=crypto.createHash('sha256'),legacy=sha1?crypto.createHash('sha1'):null;let size=0;
 need(input.stat.size>0&&input.stat.size<2*1024**3,'input size bound');
 for await(const bytes of fs.createReadStream(input.file,{highWaterMark:1024*1024})){size+=bytes.length;need(size<=input.stat.size,'input grew');hash.update(bytes);legacy?.update(bytes);}
 need(size===input.stat.size,'short input');sameFile(input.file,input.stat);return{file:input.file,size,sha256:hash.digest('hex'),...(legacy?{sha1:legacy.digest('hex').toUpperCase()}:{}),stat:input.stat};
}
function boundedPin(file,expected,limit){const input=physical(file);need(input.stat.size>0&&input.stat.size<=limit,'supplier input bound');const bytes=fs.readFileSync(input.file);sameFile(input.file,input.stat);const sha256=digest(bytes);need(sha256===expected,'supplier/branding pin differs');return{file:input.file,size:bytes.length,sha256,stat:input.stat};}
async function verifyEmbeddedArchive(setup,payload,expected){
 need(expected instanceof Map&&expected.size===5,'exact five-file oracle required');need(typeof zlib.crc32==='function','Node native CRC32 required');
 const io=reader(setup),directory=readZipDirectory(setup,payload),seen=new Set(),intervals=[];
 try{
  need(directory.entries.length===expected.size,'embedded file count');
  for(const entry of directory.entries){
   need(/^[A-Za-z0-9_.-]+$/.test(entry.name)&&!['.','..'].includes(entry.name),'unsafe embedded filename');
   const folded=entry.name.toLowerCase();need(!seen.has(folded),'duplicate/case embedded filename');seen.add(folded);
   const pin=expected.get(entry.name);need(!!pin,'unexpected embedded file');
   need(Number.isSafeInteger(pin.size)&&pin.size>0&&pin.size<2*1024**3&&/^[a-f0-9]{64}$/.test(pin.sha256),'invalid external pin');
   need(entry.size===pin.size&&entry.compressedSize>0&&entry.compressedSize<2*1024**3,'embedded size differs');
   need(entry.versionNeeded===20&&entry.flags===0&&entry.compression===8&&entry.extraBytes===0&&entry.commentBytes===0&&entry.disk===0&&entry.internalAttributes===0&&entry.externalAttributes===0,'unsupported selected-writer ZIP metadata');
   const local=io.read(payload.offset+entry.localOffset,30);need(local.readUInt32LE(0)===0x04034b50,'local ZIP signature');
   const nameBytes=local.readUInt16LE(26),extraBytes=local.readUInt16LE(28);need(nameBytes===Buffer.byteLength(entry.name,'ascii')&&extraBytes===0,'local ZIP name/extra');
   need(local.readUInt16LE(4)===entry.versionNeeded&&local.readUInt16LE(6)===entry.flags&&local.readUInt16LE(8)===entry.compression&&local.readUInt16LE(10)===entry.dosTime&&local.readUInt16LE(12)===entry.dosDate&&local.readUInt32LE(14)===entry.crc32&&local.readUInt32LE(18)===entry.compressedSize&&local.readUInt32LE(22)===entry.size,'local/central ZIP disagreement');
   need(io.read(payload.offset+entry.localOffset+30,nameBytes).toString('ascii')===entry.name,'local/central filename disagreement');
   const start=entry.localOffset+30+nameBytes,end=start+entry.compressedSize;need(end<=directory.centralOffset,'compressed data outside ZIP payload');
   intervals.push({entry,start,end});
  }
  intervals.sort((a,b)=>a.entry.localOffset-b.entry.localOffset);let cursor=0;
  for(const item of intervals){need(item.entry.localOffset===cursor,'overlapping/gapped local ZIP entries');cursor=item.end;}
  need(cursor===directory.centralOffset,'hidden ZIP bytes before central directory');
  const rows=[];
  for(const {entry,start,end} of intervals){
   const raw=fs.createReadStream(io.file,{start:payload.offset+start,end:payload.offset+end-1,highWaterMark:1024*1024}),inflate=zlib.createInflateRaw();
   let compressed=0,size=0,crc=0;const hash=crypto.createHash('sha256');
   raw.on('data',bytes=>{compressed+=bytes.length;});raw.on('error',error=>inflate.destroy(error));raw.pipe(inflate);
   try{
    for await(const bytes of inflate){size+=bytes.length;need(size<=entry.size,'inflated content exceeds declaration');hash.update(bytes);crc=zlib.crc32(bytes,crc);}
    need(compressed===entry.compressedSize&&inflate.bytesWritten===entry.compressedSize&&size===entry.size,'compressed/inflated stream extent');
    need(crc===entry.crc32,'embedded CRC mismatch');const sha256=hash.digest('hex');need(sha256===expected.get(entry.name).sha256,'embedded bytes differ from external pin: '+entry.name);
    rows.push({name:entry.name,size,sha256,crc32:crc,compressedSize:compressed});
   }finally{raw.destroy();inflate.destroy();}
  }
  sameFile(io.file,io.stat);return{payload,entries:rows,zipMetadata:directory.entries,metadataReadBytes:directory.metadataReadBytes+io.bytesRead()};
 }finally{io.close();}
}
async function verifySetupBinding({setup,nupkg,releases}){
 const supplier=path.join(ROOT,'node_modules/electron-winstaller'),supplierManifest=physical(path.join(supplier,'package.json'));
 need(JSON.parse(fs.readFileSync(supplierManifest.file,'utf8')).version===PINS.supplierVersion,'selected supplier version');
 const appManifest=physical(path.join(ROOT,'apps/desktop/package.json')),app=JSON.parse(fs.readFileSync(appManifest.file,'utf8'));
 const parts=app.version.split('+')[0].split('-'),converted=[parts.shift(),...parts.length?[parts.join('-').replace(/\./g,'')]:[]].join('-');
 const expectedName='muse_code_desktop_windows-'+converted+'-full.nupkg';need(path.basename(nupkg)===expectedName&&/^[A-Za-z0-9_.-]+$/.test(expectedName),'selected full package name');
 const external=await hashFile(nupkg,true),release=physical(releases);need(release.stat.size>0&&release.stat.size<4096,'RELEASES bound');
 const releaseBytes=fs.readFileSync(release.file),canonical=Buffer.from('\ufeff'+external.sha1+' '+expectedName+' '+external.size,'utf8');
 need(releaseBytes.equals(canonical),'RELEASES must bind the one exact selected package');sameFile(release.file,release.stat);
 const updater=boundedPin(path.join(supplier,'vendor/Squirrel.exe'),PINS.updater,3*1024*1024),icon=boundedPin(path.join(ROOT,'apps/desktop/assets/icon.ico'),PINS.icon,1024*1024),background=boundedPin(path.join(ROOT,'scripts/windows/assets/muxcode-loading.gif'),PINS.background,1024*1024);
 const expected=new Map([[expectedName,external],['RELEASES',{size:releaseBytes.length,sha256:digest(releaseBytes)}],['Update.exe',updater],['setupIcon.ico',icon],['background.gif',background]]);
 const resource=locateSetupPayload(setup),embedded=await verifyEmbeddedArchive(setup,resource.payload,expected),installer=await hashFile(setup);
 for(const input of [external,release,updater,icon,background,supplierManifest,appManifest])sameFile(input.file,input.stat);sameFile(resource.file,resource.stat);
 const clean=input=>({file:input.file,size:input.size??input.stat.size,sha256:input.sha256});
 return{status:'SETUP_EXTERNAL_PAYLOAD_BINDING_PASS',scope:'Embedded payload equality only; external NUPKG/loose validation and Setup code/signature/installation acceptance are separate required gates.',setup:clean(installer),nupkg:{...clean(external),sha1:external.sha1},releases:{file:release.file,size:releaseBytes.length,sha256:digest(releaseBytes)},supplierVersion:PINS.supplierVersion,pins:PINS,updater:clean(updater),icon:clean(icon),background:clean(background),resource:{keys:resource.payload.keys,offset:resource.payload.offset,size:resource.payload.size,resourceCount:resource.resources.length},embedded,installerExecuted:false};
}
module.exports={PINS,hashFile,verifyEmbeddedArchive,verifySetupBinding};
if(require.main===module)throw Error('Use canonical-artifact-stage.mjs through the official package flow.');
