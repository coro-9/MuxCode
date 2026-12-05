import { createReadStream, lstatSync, readFileSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { createRequire } from 'node:module';
import { basename, dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { checkedPath, PROVIDER_DELIVERY_PATH, MAX_DELIVERY_BYTES } from './package-input-policy.mjs';
import { validateSquirrelStub } from './squirrel-stub-policy.mjs';
import { launcherMember, needsProtectedLauncher, verifyProtectedLauncher } from './protected-update-launcher.mjs';
import { validateSquirrelUpdater } from './squirrel-updater-policy.mjs';
const require=createRequire(import.meta.url);
const fileHash=async file=>{const h=createHash('sha256');for await(const b of createReadStream(file))h.update(b);return h.digest('hex');};

// yauzl 2 stored streams need event-based consumption (its fd-slicer does not
// implement modern async-iterator close semantics). Preserve exact byte bounds.
export function readArchivedPayload(stream, declaredSize, collect=false) {
  return new Promise((accept,reject)=>{
    let size=0,settled=false;const h=createHash('sha256'),chunks=[];
    const finish=error=>{
      if(settled)return;settled=true;
      stream.removeListener('data',data);stream.removeListener('end',end);
      stream.removeListener('error',fail);stream.removeListener('close',close);
      if(error){stream.destroy();reject(error);}
      else accept({sha256:h.digest('hex'),content:collect?Buffer.concat(chunks):undefined});
    };
    const fail=error=>finish(error),close=()=>fail(Error('PACKAGE_INPUT: archived payload closed before end'));
    const end=()=>finish(size===declaredSize?null:Error('PACKAGE_INPUT: archived payload size mismatch'));
    const data=bytes=>{size+=bytes.length;if(size>declaredSize){fail(Error('PACKAGE_INPUT: archived payload size mismatch'));return;}h.update(bytes);if(collect)chunks.push(bytes);};
    stream.on('error',fail);stream.once('end',end);stream.once('close',close);
    if(stream.destroyed){close();return;}stream.on('data',data);
  });
}

// Every installed payload byte must equal the audited physical package.
// Squirrel's generated bootstrap is the sole extra file, checked separately.
export async function validateNupkgPayload(appDir,nupkg,loose,checkEntry,stage='release') {
  if (!['maker','release'].includes(stage)) throw Error('PACKAGE_INPUT: unexpected package stage');
  const expected=new Map();
  for(const entry of loose.filter(entry=>entry.kind==='file')) {
    const file=checkedPath(appDir,entry.path);
    expected.set('lib/net45/'+entry.path,{bytes:lstatSync(file).size,sha256:await fileHash(file)});
  }
  const helpers=['lib/net45/Squirrel.exe','lib/net45/squirrel.exe'].filter(name=>expected.has(name));
  if(helpers.length!==1)throw Error('PACKAGE_INPUT: exactly one audited Squirrel updater is required');
  const helperPath=helpers[0],installerRoot=dirname(require.resolve('electron-winstaller/package.json'));
  validateSquirrelUpdater(readFileSync(checkedPath(appDir,helperPath.slice('lib/net45/'.length))),{
    version:JSON.parse(readFileSync(checkedPath(installerRoot,'package.json'),'utf8')).version,
    vendor:readFileSync(checkedPath(installerRoot,'vendor/Squirrel.exe')),
    editor:readFileSync(checkedPath(installerRoot,'vendor/rcedit.exe')),
    icon:readFileSync(checkedPath(fileURLToPath(new URL('../../',import.meta.url)),'apps/desktop/assets/icon.ico')),
  });
  const stubPath=launcherMember;
  const protectedRelease=stage==='release' && needsProtectedLauncher(nupkg);
  const template=readFileSync(checkedPath(dirname(require.resolve('electron-winstaller/package.json')),'vendor/StubExecutable.exe'));
  const application=readFileSync(checkedPath(appDir,'muxcode.exe'));
  const remaining=new Set(expected.keys());let stubSeen=false,payloadFiles=0;
  const zip=await new Promise((ok,bad)=>require('yauzl').open(checkedPath(dirname(resolve(nupkg)),basename(nupkg)),{lazyEntries:true,decodeStrings:true},(error,value)=>error?bad(error):ok(value)));
  try {
    await new Promise((accept,reject)=>{
      let failed=false;
      const fail=error=>{if(failed)return;failed=true;zip.close();reject(error);};
      zip.on('error',fail);
      zip.once('end',()=>{
        if(!stubSeen||remaining.size)return fail(Error('PACKAGE_INPUT: nupkg missing required stub or audited payload: '+[...remaining].slice(0,3).join(',')));
        accept();
      });
      zip.on('entry',async entry=>{
        if(failed)return;
        try {
          let read;
          if(entry.fileName==='lib/net45/resources/'+PROVIDER_DELIVERY_PATH) {
            if(!Number.isSafeInteger(entry.uncompressedSize)||entry.uncompressedSize<1||entry.uncompressedSize>MAX_DELIVERY_BYTES)
              throw Error('PACKAGE_INPUT: invalid/oversized archived provider delivery metadata');
            const stream=await new Promise((ok,bad)=>zip.openReadStream(entry,(error,value)=>error?bad(error):ok(value)));
            read=await readArchivedPayload(stream,entry.uncompressedSize,true);
          }
          const p=checkEntry({...entry,content:read?.content});
          if(entry.fileName.endsWith('/')||!p.startsWith('lib/net45/')){zip.readEntry();return;}
          // electron-winstaller 5.4.4 maps its loose Squirrel.exe to lowercase
          // squirrel.exe in the NuGet template. This single audited alias
          // does not case-fold other paths;
          // nupkgEntryPolicy still rejects duplicate/case-alias entries.
          const auditedPath=p==='lib/net45/squirrel.exe'?helperPath:p;
          const pin=expected.get(auditedPath);
          if(p!==stubPath&&!pin)throw Error('PACKAGE_INPUT: nupkg file absent from audited loose inventory: '+p);
          const limit=p===stubPath?2*1024*1024:pin.bytes;
          if(!Number.isSafeInteger(entry.uncompressedSize)||entry.uncompressedSize<0||entry.uncompressedSize>limit||(pin&&entry.uncompressedSize!==pin.bytes))
            throw Error('PACKAGE_INPUT: nupkg payload size mismatch: '+p);
          if(!read){const stream=await new Promise((ok,bad)=>zip.openReadStream(entry,(error,value)=>error?bad(error):ok(value)));read=await readArchivedPayload(stream,entry.uncompressedSize,p===stubPath);}
          if(p===stubPath){
            if(protectedRelease)verifyProtectedLauncher(read.content);
            else validateSquirrelStub(read.content,template,application);
            stubSeen=true;
          }
          else {if(read.sha256!==pin.sha256)throw Error('PACKAGE_INPUT: nupkg payload differs from audited loose file: '+p);remaining.delete(auditedPath);}
          payloadFiles++;zip.readEntry();
        }catch(error){fail(error);}
      });zip.readEntry();
    });
  }finally{zip.close();}
  return {status:'NUPKG_EXACT_PAYLOAD_PASS',payloadFiles,stubSeen};
}
