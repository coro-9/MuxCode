import {existsSync,readFileSync,mkdirSync,writeFileSync,renameSync,lstatSync,readdirSync,openSync,closeSync,fstatSync} from 'node:fs';
import {join,resolve,basename} from 'node:path';
/** Preserve bytes in place. Never move provider stores, merge roots or rewrite profiles. */
const ROOTS=['muse-code-desktop','Muse Code','MuxCode'] as const;
const MARKER='muxcode-migration-v1.json';
/**
 * Chromium bootstrap exhaust. On a fresh installed first launch, Electron
 * initializes the DEFAULT profile root (%APPDATA%\MuxCode, from productName)
 * and writes its `Local State` JSON dict BEFORE the app redirects userData —
 * no app code runs earlier (module scope is already the earliest point, and
 * no import performs userData writes). That lone file is the app's own
 * exhaust, not user data. A MuxCode root containing SOLELY this file is
 * therefore ignorable; anything else stays strict. Only the default
 * ('MuxCode') root can be self-created this way — legacy roots keep full
 * fail-closed semantics.
 */
const BOOTSTRAP_FILE='Local State';
const MAX_LOCAL_STATE_BYTES=1024*1024;
/** Read through the same checked physical file; never follow a file link. */
function physicalFile<T>(target:string,maxBytes:number,read:(fd:number)=>T):T{
  const before=lstatSync(target);
  if(!before.isFile()||before.isSymbolicLink()||before.nlink!==1||!Number.isSafeInteger(before.size)||before.size<0||before.size>maxBytes)throw new Error('DATA_BOOTSTRAP_FILE');
  const fd=openSync(target,'r');
  try{
    const opened=fstatSync(fd);
    if(!opened.isFile()||opened.nlink!==1||opened.dev!==before.dev||opened.ino!==before.ino||opened.size!==before.size)throw new Error('DATA_BOOTSTRAP_CHANGED');
    const value=read(fd),after=fstatSync(fd);
    if(after.nlink!==1||after.size!==opened.size||after.mtimeMs!==opened.mtimeMs||after.ctimeMs!==opened.ctimeMs)throw new Error('DATA_BOOTSTRAP_CHANGED');
    return value;
  }finally{closeSync(fd);}
}
function physicalNames(dir:string):string[]{
  const stat=lstatSync(dir);
  if(!stat.isDirectory()||stat.isSymbolicLink())throw new Error('DATA_BOOTSTRAP_DIRECTORY');
  return readdirSync(dir);
}
function validLocalState(dir:string):boolean{
  return physicalFile(join(dir,BOOTSTRAP_FILE),MAX_LOCAL_STATE_BYTES,fd=>{
    const parsed:unknown=JSON.parse(readFileSync(fd,'utf8'));
    return typeof parsed==='object'&&parsed!==null&&!Array.isArray(parsed);
  });
}
export function isElectronBootstrapOnly(dir:string):boolean{
  try{
    const names=physicalNames(dir);
    return names.length===1&&names[0]===BOOTSTRAP_FILE&&validLocalState(dir);
  }catch{return false;}
}
function markedLegacy(dir:string):boolean{
  try{return physicalFile(join(dir,MARKER),64*1024,fd=>{
    const m:unknown=JSON.parse(readFileSync(fd,'utf8'));
    return typeof m==='object'&&m!==null&&!Array.isArray(m)&&
      (m as Record<string,unknown>).version===1&&(m as Record<string,unknown>).strategy==='retain-in-place'&&
      (m as Record<string,unknown>).directory===basename(dir);
  });}catch{return false;}
}
/** Only the observed Chromium cache shape, and only beside one marked legacy
 * profile. Nothing is deleted, copied, or merged. Unknown entries stay state. */
function isMarkedLegacyBootstrap(dir:string):boolean{
  const subset=(actual:string[],expected:readonly string[])=>actual.length<=expected.length&&actual.every(n=>expected.includes(n));
  // Cache contents are never read. Fixed names/depth bound inspection work;
  // partial/empty recognized directories can occur during Chromium startup.
  const cacheFile=(p:string)=>physicalFile(p,Number.MAX_SAFE_INTEGER,()=>undefined);
  try{
    const names=physicalNames(dir);
    if(!names.includes(BOOTSTRAP_FILE)||names.length<2||names.length>3||names.some(n=>!['Local State','ShaderCache','GPUPersistentCache'].includes(n))||!validLocalState(dir))return false;
    if(names.includes('ShaderCache')){
      const shader=join(dir,'ShaderCache'),files=['index','data_0','data_1','data_2','data_3'];
      const present=physicalNames(shader);if(!subset(present,files))return false;
      for(const file of present)cacheFile(join(shader,file));
    }
    if(names.includes('GPUPersistentCache')){
      const gpu=join(dir,'GPUPersistentCache');
      const gpuNames=physicalNames(gpu);if(!subset(gpuNames,['DawnGraphiteCache']))return false;
      if(gpuNames.length){
        const dawn=join(gpu,'DawnGraphiteCache'),keys=physicalNames(dawn);
        if(keys.length>1||(keys.length===1&&!/^[A-Z2-7]{32}$/.test(keys[0])))return false;
        if(keys.length){
          const cache=join(dawn,keys[0]),files=['cache.db','cache.db-wal','cache.journal'],present=physicalNames(cache);
          if(!subset(present,files))return false;
          for(const file of present)cacheFile(join(cache,file));
        }
      }
    }
    return true;
  }catch{return false;}
}
export interface DataCompatibility {readonly root:string;readonly legacy:boolean;readonly version:1}
export function chooseDataRoot(appData:string):DataCompatibility{
  const parent=resolve(appData);
  let populated=ROOTS.map(n=>join(parent,n)).filter(p=>{
    if(!existsSync(p))return false;
    if(lstatSync(p).isSymbolicLink())throw new Error('DATA_ROOT_LINK');
    if(!lstatSync(p).isDirectory())throw new Error('DATA_ROOT_INVALID');
    // Electron auth/session state and future app-owned files count too.
    // Only a truly empty directory may be ignored — plus the app's own
    // Electron bootstrap exhaust in the default root (P0 first-run fix).
    if(readdirSync(p).length===0)return false;
    if(basename(p)==='MuxCode'&&isElectronBootstrapOnly(p))return false;
    return true;
  });
  const legacy=populated.filter(p=>basename(p)!=='MuxCode'),current=join(parent,'MuxCode');
  if(populated.length===2&&legacy.length===1&&markedLegacy(legacy[0])&&isMarkedLegacyBootstrap(current))populated=legacy;
  if(populated.length>1)throw new Error('DATA_ROOT_CONFLICT: Multiple app data roots contain saved state. Preserve both and resolve the conflict before opening MuxCode.');
  const root=populated[0]??join(parent,'MuxCode');
  if(existsSync(join(root,MARKER))){const m=JSON.parse(readFileSync(join(root,MARKER),'utf8')) as Record<string,unknown>;if(m.version!==1||m.strategy!=='retain-in-place'||m.directory!==basename(root))throw new Error('DATA_MARKER_INVALID');}
  return {root,legacy:basename(root)!=='MuxCode',version:1};
}
/** Run after the shared userData single-instance lock, before any stores. */
export function recordDataCompatibility(choice:DataCompatibility):void{
  mkdirSync(choice.root,{recursive:true});const dest=join(choice.root,MARKER);
  if(existsSync(dest))return;
  const value={version:1,strategy:'retain-in-place',directory:basename(choice.root),legacyPreserved:choice.legacy,createdAt:new Date().toISOString()};
  const staged=dest+'.staging';writeFileSync(staged,JSON.stringify(value,null,2),'utf8');
  const checked=JSON.parse(readFileSync(staged,'utf8'));if(checked.version!==1||checked.directory!==basename(choice.root))throw new Error('DATA_MARKER_VALIDATION');
  renameSync(staged,dest);
}
