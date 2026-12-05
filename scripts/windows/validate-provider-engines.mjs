// Production packaging gate: complete loose and Squirrel runtime inventories.
import {requirePublisherOAuth} from '../../apps/desktop/src/main/plugins/registration.ts';
import {readFileSync,createReadStream,statSync,realpathSync,existsSync} from 'node:fs';
import {createHash} from 'node:crypto';
import {join,resolve,relative,isAbsolute,normalize} from 'node:path';
import {createRequire} from 'node:module';
const require=createRequire(import.meta.url),asar=require('@electron/asar'),yauzl=require('yauzl');
const [appDirectory,nupkg]=process.argv.slice(2);
if(!appDirectory)throw Error('Expected packaged application directory and optional nupkg.');
const app=resolve(appDirectory),archive=join(app,'resources/app.asar'),root=realpathSync(join(app,'resources/provider-engines'));
const json=name=>JSON.parse(asar.extractFile(archive,normalize('assets/runtime/'+name)));
const appManifest=JSON.parse(asar.extractFile(archive,'package.json'));
if (/^\d+\.\d+\.\d+$/.test(appManifest.version) && !['1.0.0','1.0.1','1.0.2'].includes(appManifest.version))
  requirePublisherOAuth(appManifest.config?.publisherOAuth);
const artifacts=json('manifest.json').artifacts,sdk=json('copilot-sdk-manifest.json'),owner=json('process-owner-manifest.json'),ps=json('powershell-bundled-manifest.json');
const files=[...artifacts.filter(a=>a.delivery!=='managed-private-download').flatMap(a=>(a.id==='powershell'?ps.files:a.files).map(f=>({...f,path:join(a.id==='copilot'?'copilot-login':a.id,a.version,f.path)}))),...sdk.files.map(f=>({...f,path:join('copilot',sdk.runtimeVersion,f.path)})),...owner.files.map(f=>({...f,path:join('process-owner',f.path)})),...owner.dependencies.flatMap(d=>d.files.map(f=>({...f,path:join('process-owner',d.directory,f.path)})))];
const hashFile=async p=>{const h=createHash('sha256');for await(const b of createReadStream(p))h.update(b);return h.digest('hex');};
for(const f of files){const path=realpathSync(join(root,f.path)),rel=relative(root,path);if(rel==='..'||rel.startsWith('..\\')||rel.startsWith('../')||isAbsolute(rel))throw Error('Provider inventory escaped package');if(statSync(path).size!==f.size||await hashFile(path)!==f.sha256)throw Error('Provider inventory mismatch: '+f.path);}
const excluded=artifacts.filter(a=>a.delivery==='managed-private-download');
for(const a of excluded)if(existsSync(join(root,a.id)))throw Error('Unresolved vendor binary must not be bundled: '+a.id);
if(asar.listPackage(archive).some(p=>/(?:^|[\\/])(?:kimi|grok)\.exe$/i.test(p)))throw Error('Managed vendor executable leaked into ASAR');
let zipped=0;
const appEntry='lib/net45/resources/app.asar';
let asarVerified=false;
if(nupkg){
 const expected=new Map(files.map(f=>['lib/net45/resources/provider-engines/'+f.path.replaceAll('\\','/').toLowerCase(),f]));
 expected.set(appEntry,{size:statSync(archive).size,sha256:await hashFile(archive)});
 await new Promise((accept,reject)=>yauzl.open(nupkg,{lazyEntries:true},(error,zip)=>{
  if(error)return reject(error);zip.on('error',reject);zip.once('end',()=>expected.size?reject(Error('Provider files missing from nupkg: '+[...expected.keys()].slice(0,3).join(', '))):accept());
  zip.on('entry',entry=>{const key=decodeURIComponent(entry.fileName).replaceAll('\\','/').toLowerCase(),f=expected.get(key);if(key===appEntry&&asarVerified){zip.close();reject(Error('Duplicate app.asar in update package'));return;}if(excluded.some(a=>key.startsWith('lib/net45/resources/provider-engines/'+a.id+'/'))||/(?:^|\/)(?:kimi|grok)\.exe$/.test(key)){zip.close();reject(Error('Excluded vendor binary in nupkg'));return;}if(!f){zip.readEntry();return;}if(entry.uncompressedSize!==f.size){zip.close();reject(Error('Provider nupkg size mismatch: '+key));return;}
   zip.openReadStream(entry,(error,stream)=>{if(error)return reject(error);const h=createHash('sha256');stream.on('error',reject);stream.on('data',b=>h.update(b));stream.once('end',()=>{if(h.digest('hex')!==f.sha256){zip.close();reject(Error('Provider nupkg hash mismatch: '+key));return;}expected.delete(key);if(key===appEntry)asarVerified=true;else zipped++;zip.readEntry();});});
  });zip.readEntry();
 }));
}
console.log(JSON.stringify({providerEngineFiles:files.length,nupkgProviderFiles:zipped,nupkgAsarVerified:asarVerified,status:'PASS'}));
