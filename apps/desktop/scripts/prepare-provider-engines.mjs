// Build-time acquisition only. Customers receive complete verified engines in Setup.
import {mkdirSync,readFileSync,writeFileSync,existsSync,renameSync,rmSync} from 'node:fs';
import {createHash,randomUUID} from 'node:crypto';
import {dirname,join,resolve,relative,sep} from 'node:path';
import {createRequire} from 'node:module';
import {pathToFileURL} from 'node:url';
const appDir=resolve(import.meta.dirname,'..'),root=resolve(appDir,'../..');
const require=createRequire(import.meta.url),{buildSync}=require('esbuild');
const dist=join(appDir,'dist'),target=join(appDir,'provider-engines'),cache=join(root,'.runtime-artifact-cache');
mkdirSync(cache,{recursive:true});mkdirSync(dist,{recursive:true});
const helper=join(dist,'runtime-archive-build.cjs');
buildSync({entryPoints:[join(appDir,'src/main/providers/runtime-archive.ts')],outfile:helper,bundle:true,platform:'node',format:'cjs',logLevel:'silent'});
const {decodeRuntimeArchive}=require(helper);
const artifacts=JSON.parse(readFileSync(join(appDir,'assets/runtime/manifest.json'),'utf8')).artifacts;
const sdk=JSON.parse(readFileSync(join(appDir,'assets/runtime/copilot-sdk-manifest.json'),'utf8'));
const owner=JSON.parse(readFileSync(join(appDir,'assets/runtime/process-owner-manifest.json'),'utf8'));
const powershell=JSON.parse(readFileSync(join(appDir,'assets/runtime/powershell-bundled-manifest.json'),'utf8'));
const hash=bytes=>createHash('sha256').update(bytes).digest('hex');
async function acquire(a){
  const file=join(cache,a.sha256);if(existsSync(file)){const bytes=readFileSync(file);if(bytes.length===a.size&&hash(bytes)===a.sha256)return bytes;throw Error('Cached artifact integrity failure: '+a.id);}
  const controller=new AbortController(),timer=setTimeout(()=>controller.abort(),300000);
  try{let url=a.url;for(let n=0;n<=5;n++){
    const u=new URL(url);if(u.protocol!=='https:'||u.username||u.password||!['github.com','release-assets.githubusercontent.com','objects.githubusercontent.com','registry.npmjs.org','code.kimi.com','x.ai','storage.googleapis.com'].includes(u.hostname))throw Error('Unapproved artifact origin');
    const response=await fetch(url,{signal:controller.signal,redirect:'manual'});
    if([301,302,303,307,308].includes(response.status)){const next=response.headers.get('location');await response.body?.cancel();if(!next)throw Error('Missing redirect');url=new URL(next,url).href;continue;}
    if(!response.ok||!response.body)throw Error('Artifact download failed');
    let length=0;const chunks=[];for await(const bytes of response.body){length+=bytes.length;if(length>a.size)throw Error('Oversized artifact');chunks.push(bytes);}
    const bytes=Buffer.concat(chunks);if(bytes.length!==a.size||hash(bytes)!==a.sha256)throw Error('Artifact integrity failure');
    const temp=file+'.staging-'+randomUUID();writeFileSync(temp,bytes,{flag:'wx'});renameSync(temp,file);return bytes;
  }throw Error('Too many redirects');}finally{clearTimeout(timer);}
}
function owned(path){const rel=relative(appDir,resolve(path));if(rel==='..'||rel.startsWith('..'+sep)||resolve(path)===appDir)throw Error('Unsafe staging path');return path;}
const stage=join(dist,'.provider-engines-'+randomUUID());mkdirSync(stage);
const inventory=[];
try{
  // The full official CLI is the device-login companion; SDK runtime owns coding.
  const plan=[...artifacts.filter(a=>a.delivery!=='managed-private-download').map(a=>({...a,folder:a.id==='copilot'?'copilot-login':a.id})),{...sdk,id:'copilot-sdk',version:sdk.runtimeVersion,folder:'copilot',format:'tar.gz',npm:true},...owner.dependencies.map(d=>({...d,id:d.name,version:'',folder:'process-owner/'+d.directory,npm:true}))];
  for(const a of plan){
    const bytes=await acquire(a),files=decodeRuntimeArchive(bytes,a.format,a.entrypoint).map(f=>({...f,path:a.npm?f.path.replace(/^package\//,''):f.path}));
    if(files.length!==a.files.length)throw Error('Unexpected file count: '+a.id);
    const shipped=[];
    for(const f of files){const expected=a.files.find(x=>x.path===f.path);if(!expected||expected.size!==f.bytes.length||hash(f.bytes)!==expected.sha256)throw Error('Unexpected artifact file: '+f.path);if(a.id==='powershell'&&powershell.omittedDocumentation.some(d=>d.path===f.path))continue;const file=owned(join(stage,a.folder,a.version,f.path));mkdirSync(dirname(file),{recursive:true});writeFileSync(file,f.bytes,{flag:'wx'});shipped.push(f);}
    if(a.id==='powershell'&&(shipped.length!==powershell.files.length||shipped.some(f=>!powershell.files.some(e=>e.path===f.path&&e.sha256===hash(f.bytes)))))throw Error('PowerShell bundled profile mismatch');
    inventory.push({id:a.id,version:a.version||owner.dependencies.find(d=>d.name===a.id)?.version,archiveSha256:a.sha256,archiveFiles:files.length,files:shipped.length,expandedBytes:shipped.reduce((n,f)=>n+f.bytes.length,0)});
  }
  for(const file of owner.files){const bytes=readFileSync(join(appDir,'src/main/providers',file.path));if(bytes.length!==file.size||hash(bytes)!==file.sha256)throw Error('Supervisor source identity changed');const path=join(stage,'process-owner',file.path);mkdirSync(dirname(path),{recursive:true});writeFileSync(path,bytes,{flag:'wx'});}
  const sdkDir=dirname(require.resolve('@github/copilot-sdk'));
  const {ensureRuntimeBundle}=await import(pathToFileURL(join(sdkDir,'runtimeArtifacts.js')).href);
  const official=await ensureRuntimeBundle('1.0.83',{platform:'win32-x64',packageSearchPaths:[join(root,'node_modules')]});
  if(hash(readFileSync(official))!==sdk.files.find(f=>f.path===sdk.entrypoint).sha256)throw Error('SDK resolver identity mismatch');
  writeFileSync(join(stage,'delivery.json'),JSON.stringify({version:1,delivery:'mixed',managedPrivateDownloads:artifacts.filter(a=>a.delivery==='managed-private-download').map(a=>({id:a.id,version:a.version,sha256:a.sha256,redistributionStatus:a.redistributionStatus})),sdkVersion:sdk.sdkVersion,artifacts:inventory},null,2));
  if(existsSync(target))rmSync(owned(target),{recursive:true,force:true});renameSync(stage,target);
  console.log(JSON.stringify({bundledProviderEngines:inventory,expandedBytes:inventory.reduce((n,a)=>n+a.expandedBytes,0)}));
}finally{if(existsSync(stage))rmSync(owned(stage),{recursive:true,force:true});rmSync(owned(helper),{force:true});}
