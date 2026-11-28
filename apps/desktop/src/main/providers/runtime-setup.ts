import {privateRuntimeOptions} from './private-runtime.js';
import {resolveKimiShell} from './kimi-shell.js';
import { createHash, randomUUID } from 'node:crypto';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync, renameSync, rmSync, openSync, closeSync, statSync, readdirSync } from 'node:fs';
import { dirname, join, delimiter, resolve } from 'node:path';
import { tmpdir } from 'node:os';
import { execFile } from 'node:child_process';
import type { RuntimeSetupSnapshot } from '@muse-code-desktop/shared-contracts';
import { ProviderFault } from './core.js';
import { archivePath, decodeRuntimeArchive } from './runtime-archive.js';
import { ownedPath } from './owned-path.js';
import { StdioPeer, subscriptionEnvironment } from './rpc.js';

export type NativeId = 'codex' | 'copilot' | 'kimi' | 'grok';
export interface RuntimeArtifact {
  readonly id: NativeId | 'powershell'; readonly version: string; readonly architecture: string;
  readonly publisher: string; readonly url: string; readonly sha256: string; readonly size: number;
  readonly format: 'zip' | 'tar.gz' | 'exe'; readonly entrypoint: string; readonly metadataUrl: string; readonly licenseUrl: string;
  readonly delivery?: 'managed-private-download' | 'bundled';
  readonly redistributionStatus?: string;
  readonly sourceLicenseUrl?: string;
  readonly noticeFiles?: readonly string[];
  readonly files: readonly {path: string; size: number; sha256: string}[];
}
export function runtimeManifest(file: string): readonly RuntimeArtifact[] {
  const data: unknown = JSON.parse(readFileSync(file,'utf8'));
  if (!data || typeof data!=='object' || !('version' in data) || data.version!==1 || !('artifacts' in data) || !Array.isArray(data.artifacts)) throw new ProviderFault('unsupported','Runtime manifest unavailable.');
  for(const a of data.artifacts) {
    if(!['codex','copilot','powershell','kimi','grok'].includes(a.id) || typeof a.version!=='string' || !/^[a-f0-9]{64}$/.test(a.sha256) || !Number.isSafeInteger(a.size) || a.size<=0 || a.size>200*1024*1024 || !['zip','tar.gz','exe'].includes(a.format) || !Array.isArray(a.files) || !a.files.length) throw new ProviderFault('unsupported','Invalid runtime manifest.');
    validateDownloadUrl(a.url);
    archivePath(a.entrypoint);
    for(const f of a.files) if(!archivePath(f.path) || !/^[a-f0-9]{64}$/.test(f.sha256) || !Number.isSafeInteger(f.size) || f.size<0) throw new ProviderFault('unsupported');
  }
  return data.artifacts;
}
export function validateDownloadUrl(raw: string): void {
  const u=new URL(raw);
  if(u.protocol!=='https:' || u.username || u.password || (u.port && u.port!=='443') || !['github.com','release-assets.githubusercontent.com','objects.githubusercontent.com','code.kimi.com','cdn.kimi.com','x.ai'].includes(u.hostname)) throw new ProviderFault('invalid-input','The runtime download origin is not approved.');
}
const digest=(b: Buffer): string=>createHash('sha256').update(b).digest('hex');
export function verifyRuntimeLayout(root: string, a: RuntimeArtifact): boolean {
  try {
    const expected=new Set(a.files.map(f=>f.path));
    const inventory=(dir:string,prefix=''):boolean=>readdirSync(ownedPath(root,dir),{withFileTypes:true}).every(f=>{
      const rel=prefix+f.name;ownedPath(root,join(dir,f.name));
      if(f.isDirectory())return inventory(join(dir,f.name),rel+'/');
      return f.isFile()&&(expected.has(rel)||rel==='muxcode-install.json');
    });
    return inventory(root)&&a.files.every(f=>{const p=ownedPath(root,join(root,f.path));return statSync(p).isFile() && statSync(p).size===f.size && digest(readFileSync(p))===f.sha256;});
  } catch {return false;}
}
/** Read-only discovery of the exact audited distribution, independently for each prerequisite. */
export function discoverRuntime(a:RuntimeArtifact,preferred?:string):string|undefined {
  const pathKey=Object.keys(process.env).find(k=>k.toLowerCase()==='path');
  const dirs=(pathKey?process.env[pathKey]??'':'').split(delimiter).filter(Boolean);
  if(a.id==='powershell'&&process.env.ProgramFiles)dirs.unshift(join(process.env.ProgramFiles,'PowerShell','7'));
  if(process.env.USERPROFILE)dirs.push(join(process.env.USERPROFILE,'.local','bin'));
  const paths=[...(preferred?[preferred]:[]),...dirs.map(d=>join(d,a.entrypoint.split('/').at(-1)!))];
  for(const path of [...new Set(paths)]){
    let root=resolve(path);for(const _ of a.entrypoint.split('/'))root=dirname(root);
    if(verifyRuntimeLayout(root,a))return root;
  }
  return undefined;
}
export async function downloadRuntime(a: RuntimeArtifact, signal: AbortSignal, progress: (bytes: number)=>void): Promise<Buffer> {
  let url=a.url;
  for(let redirects=0;redirects<=5;redirects++) {
    validateDownloadUrl(url);
    const r=await fetch(url,{signal,redirect:'manual'});
    if([301,302,303,307,308].includes(r.status)) { const location=r.headers.get('location');await r.body?.cancel(); if(!location) throw new ProviderFault('transport');url=new URL(location,url).href;continue; }
    if(!r.ok || !r.body) throw new ProviderFault('transport', 'Runtime download failed. Check the network and retry.');
    const length=r.headers.get('content-length');
    if(length!==null && Number(length)!==a.size) {await r.body.cancel();throw new ProviderFault('transport','The runtime download length changed.');}
    const parts: Uint8Array[]=[]; let received=0;
    const reader=r.body.getReader();
    try {for(;;){const {done,value:chunk}=await reader.read();if(done)break;received+=chunk.length;if(received>a.size){await reader.cancel();throw new ProviderFault('transport');}parts.push(chunk);progress(received);}} finally {reader.releaseLock();}
    const bytes=Buffer.concat(parts);
    if(bytes.length!==a.size || digest(bytes)!==a.sha256) throw new ProviderFault('transport','Runtime integrity verification failed. No executable was run.');
    return bytes;
  }
  throw new ProviderFault('transport','Too many runtime download redirects.');
}
export async function probeRuntime(a: RuntimeArtifact, root: string, signal: AbortSignal): Promise<void> {
  const cwd=mkdtempSync(join(tmpdir(),'muxcode-runtime-probe-'));
  try { await probeIsolated(a,root,signal,cwd); }
  finally { rmSync(ownedPath(tmpdir(),cwd),{recursive:true,force:true}); }
}
async function probeIsolated(a:RuntimeArtifact,root:string,signal:AbortSignal,cwd:string):Promise<void>{
  signal.throwIfAborted();
  let env:NodeJS.ProcessEnv={...subscriptionEnvironment(process.env),CODEX_HOME:join(cwd,'codex'),COPILOT_HOME:join(cwd,'copilot'),KIMI_CODE_HOME:join(cwd,'kimi'),GROK_HOME:join(cwd,'grok')};
  mkdirSync(env.CODEX_HOME!,{recursive:true});mkdirSync(env.COPILOT_HOME!,{recursive:true});mkdirSync(env.KIMI_CODE_HOME!,{recursive:true});mkdirSync(env.GROK_HOME!,{recursive:true});
  if(a.id==='kimi'||a.id==='grok'){const shell=a.id==='kimi'?resolveKimiShell():undefined;env=privateRuntimeOptions(cwd,a.id,undefined,process.env,shell?[dirname(shell)]:[]).env;if(shell)env.KIMI_SHELL_PATH=shell;}
  const path=ownedPath(root,join(root,a.entrypoint));
  await new Promise<void>((resolve,reject)=>execFile(path,a.id==='powershell'?['-NoLogo','-NoProfile','-NonInteractive','-Command','$PSVersionTable.PSVersion.ToString()']:['--version'],{cwd,env,windowsHide:true,timeout:20000,maxBuffer:16384,signal},(err,stdout)=>{
    if(err || !stdout.includes(a.version))reject(new ProviderFault('unsupported','The runtime version probe failed.'));else resolve();
  }));
  if(a.id==='powershell')return;
  const acp=a.id==='kimi'||a.id==='grok';
  const peer=new StdioPeer(path,a.id==='codex'?['app-server']:a.id==='kimi'?['acp']:a.id==='grok'?['agent','stdio']:['--headless','--no-auto-update','--stdio','--no-auto-login'],a.id==='codex'||acp?'jsonl':'lsp',{cwd,env});
  const cancel=(): void=>{void peer.close().catch(()=>undefined);};signal.addEventListener('abort',cancel,{once:true});
  try {
    const r=await peer.call(a.id==='codex'?'initialize':acp?'initialize':'connect',a.id==='codex'?{clientInfo:{name:'muxcode',version:'0.1.0'},capabilities:null}:acp?{protocolVersion:1,clientCapabilities:{fs:{readTextFile:false,writeTextFile:false},terminal:false},clientInfo:{name:'muxcode',version:'0.1.0'}}:{supportedTaskKinds:['agent','client','shell']});
    if(acp ? r.protocolVersion!==1 : a.id==='codex' ? typeof r.userAgent!=='string'||!r.userAgent.startsWith('muxcode/'+a.version) : r.ok!==true||r.version!==a.version||r.protocolVersion!==3)throw new ProviderFault('unsupported','The runtime protocol probe failed.');
  } finally {signal.removeEventListener('abort',cancel);await peer.close();}
}

/** Single owner per provider; only main-owned manifest values become paths or subprocess arguments. */
export class RuntimeSetupService {
  private readonly operations=new Map<NativeId,{abort:AbortController;promise:Promise<void>}>();
  private readonly states=new Map<NativeId,RuntimeSetupSnapshot>();
  private readonly inspections=new Map<NativeId,{promise:Promise<RuntimeSetupSnapshot>;abort:AbortController}>();
  isPreparing(id:NativeId):boolean{return this.operations.has(id)||this.inspections.has(id);}
  constructor(private readonly root: string, private readonly artifacts: readonly RuntimeArtifact[], private readonly deps: {
    emit:(s:RuntimeSetupSnapshot)=>void; busy:(id:NativeId)=>boolean;
    activate:(id:NativeId,path:string,pwshPath?:string)=>Promise<void>;
    existing?:(id:NativeId)=>string|undefined;
    discover?:(a:RuntimeArtifact,preferred?:string)=>string|undefined;
    download?:typeof downloadRuntime; probe?:typeof probeRuntime;
  }) { ownedPath(root,root);mkdirSync(root,{recursive:true}); }
  private available(a:RuntimeArtifact,preferred?:string):string|undefined{
    const managed=join(this.root,a.id,a.version);
    return verifyRuntimeLayout(managed,a)?managed:(this.deps.discover??discoverRuntime)(a,preferred);
  }
  private artifact(id: NativeId|'powershell'): RuntimeArtifact {
    const a=this.artifacts.find(a=>a.id===id&&a.architecture===process.arch);
    if(process.platform!=='win32'||!a)throw new ProviderFault('unsupported','Managed setup supports Windows x64 in this release.');return a;
  }
  private state(id:NativeId,phase:RuntimeSetupSnapshot['phase'],extra:Partial<RuntimeSetupSnapshot>={}): RuntimeSetupSnapshot {
    const previous=this.states.get(id);
    const a=this.artifacts.find(a=>a.id===id&&a.architecture===process.arch), ps=this.artifacts.find(a=>a.id==='powershell'&&a.architecture===process.arch);
    const s:RuntimeSetupSnapshot={providerId:id,phase,version:a?.version,publisher:a?.publisher,destination:a?join(this.root,id,a.version):undefined,downloadBytes:a?a.size+(id==='copilot'?(ps?.size??0):0):undefined,...(id==='copilot'?{prerequisite:'Portable Microsoft PowerShell 7.4.13, installed side by side for MuxCode. No global Node, npm or WinGet required.'}:id==='kimi'?{prerequisite:'Kimi Code on Windows uses Git Bash (Git for Windows) for its shell tool. MuxCode checks declared install locations only.'}:{}),...(previous&&phase!=='checking'&&phase!=='consent'?{downloadBytes:previous.downloadBytes,prerequisite:previous.prerequisite}:{}),...extra};
    if(previous?.phase!==phase)writeFileSync(ownedPath(this.root,join(this.root,'setup-'+id+'.json')),JSON.stringify({version:1,providerId:id,phase,operationId:s.operationId,runtimeVersion:a?.version,updatedAt:new Date().toISOString()}));
    this.states.set(id,s);this.deps.emit(s);return s;
  }
  async inspect(id:NativeId): Promise<RuntimeSetupSnapshot> {
    const pending=this.inspections.get(id);if(pending)return pending.promise;
    const abort=new AbortController(),timer=setTimeout(()=>abort.abort(),90000);
    const work=this.inspectOnce(id,abort.signal).catch(error=>{this.state(id,abort.signal.aborted?'cancelled':'error',{detail:error instanceof ProviderFault?error.message:'The existing runtime could not be verified on this machine. Retry setup or use Advanced to review its path.'});throw error;}).finally(()=>{clearTimeout(timer);if(this.inspections.get(id)?.promise===work)this.inspections.delete(id);});this.inspections.set(id,{promise:work,abort});return work;
  }
  private async inspectOnce(id:NativeId,signal:AbortSignal):Promise<RuntimeSetupSnapshot>{
    if(this.operations.has(id))return this.states.get(id)!;
    if(this.deps.busy(id))throw new ProviderFault('busy','Finish active work before changing runtime setup.');
    this.state(id,'checking');
    const a=this.artifact(id), reuse=this.available(a,this.deps.existing?.(id));
    const ps=id==='copilot'?this.artifact('powershell'):undefined, psDir=ps?this.available(ps):undefined;
    if(reuse && (!ps||psDir)) {
      if(ps)await (this.deps.probe??probeRuntime)(ps,psDir!,signal);
      await (this.deps.probe??probeRuntime)(a,reuse,signal);
      signal.throwIfAborted();if(this.deps.busy(id))throw new ProviderFault('busy');
      await this.deps.activate(id,join(reuse,a.entrypoint),ps?join(psDir!,ps.entrypoint):undefined);
      return this.state(id,'installed',{detail:'The complete compatible official runtime is available.'});
    }
    return this.state(id,'consent',{downloadBytes:(reuse?0:a.size)+(ps&&!psDir?ps.size:0),...(psDir?{prerequisite:'The exact compatible Microsoft PowerShell distribution was found and will be verified and reused at '+psDir}:{}),detail:'Download and verify the pinned official distributions into MuxCode’s per-user runtime directory. External versions that do not match this audited release are preserved. Default shells are unchanged. Official tools may create their own local runtime caches. Provider sign-in follows setup. Cancel is available during setup.'});
  }
  start(id:NativeId): Promise<void> {
    const active=this.operations.get(id);if(active)return active.promise;
    if(this.states.get(id)?.phase!=='consent')return Promise.reject(new ProviderFault('invalid-input','Review the setup consent first.'));
    if(this.deps.busy(id))return Promise.reject(new ProviderFault('busy'));
    const abort=new AbortController();
    const promise=this.install(id,abort).finally(()=>{if(this.operations.get(id)?.abort===abort)this.operations.delete(id);});
    this.operations.set(id,{abort,promise});return promise;
  }
  cancel(id:NativeId): void {this.operations.get(id)?.abort.abort();this.inspections.get(id)?.abort.abort();}
  private async install(id:NativeId,abort:AbortController): Promise<void> {
    const operationId=randomUUID(), lock=ownedPath(this.root,join(this.root,id+'.lock'));
    let handle:number|undefined;const temporary:string[]=[];
    const timer=setTimeout(()=>abort.abort(),10*60_000);
    try {
      if(existsSync(lock)){
        const previous:unknown=JSON.parse(readFileSync(lock,'utf8'));
        if(!previous||typeof previous!=='object'||!('pid' in previous)||typeof previous.pid!=='number'||!Number.isSafeInteger(previous.pid)||previous.pid<1)throw new ProviderFault('busy','An incomplete setup lock needs review.');
        let alive=true;try{process.kill(previous.pid,0);}catch(error){if(error&&typeof error==='object'&&'code' in error&&error.code==='ESRCH')alive=false;}
        if(alive)throw new ProviderFault('busy','Another setup owner is active. Wait for it to finish.');
        rmSync(ownedPath(this.root,lock));
      }
      handle=openSync(lock,'wx');writeFileSync(handle,JSON.stringify({pid:process.pid,operationId}));
      const plan=id==='copilot'?[this.artifact('powershell'),this.artifact(id)]:[this.artifact(id)];
      let completed=0;const roots=new Map<RuntimeArtifact['id'],string>();
      for(const a of plan){
        const dest=ownedPath(this.root,join(this.root,a.id,a.version));
        const available=this.available(a,a.id==='powershell'?undefined:this.deps.existing?.(a.id));
        if(available){await (this.deps.probe??probeRuntime)(a,available,abort.signal);roots.set(a.id,available);continue;}
        const stage=ownedPath(this.root,join(this.root,'.staging-'+a.id+'-'+operationId));mkdirSync(stage);temporary.push(stage);
        this.state(id,'downloading',{operationId,receivedBytes:completed});
        const bytes=await (this.deps.download??downloadRuntime)(a,abort.signal,n=>this.state(id,'downloading',{operationId,receivedBytes:completed+n}));
        const archive=ownedPath(this.root,join(this.root,'.download-'+a.id+'-'+operationId));temporary.push(archive);writeFileSync(archive,bytes,{flag:'wx'});
        abort.signal.throwIfAborted();this.state(id,'verifying',{operationId});
        if(bytes.length!==a.size||digest(bytes)!==a.sha256)throw new ProviderFault('transport','Runtime integrity verification failed.');
        this.state(id,'extracting',{operationId});const files=decodeRuntimeArchive(bytes,a.format,a.entrypoint);
        if(files.length!==a.files.length)throw new ProviderFault('transport','Runtime inventory mismatch.');
        for(const f of files){abort.signal.throwIfAborted();const expected=a.files.find(e=>e.path===f.path);if(!expected||expected.size!==f.bytes.length||expected.sha256!==digest(f.bytes))throw new ProviderFault('transport','Runtime inventory mismatch.');const path=ownedPath(stage,join(stage,f.path));mkdirSync(dirname(path),{recursive:true});writeFileSync(path,f.bytes,{flag:'wx'});}
        this.state(id,'probing',{operationId});await (this.deps.probe??probeRuntime)(a,stage,abort.signal);
        abort.signal.throwIfAborted();if(this.deps.busy(id))throw new ProviderFault('busy');
        writeFileSync(join(stage,'muxcode-install.json'),JSON.stringify({version:1,artifactSha256:a.sha256,installedAt:new Date().toISOString(),operationId}));
        mkdirSync(dirname(dest),{recursive:true});
        const previous=ownedPath(this.root,join(this.root,'.damaged-'+a.id+'-'+operationId));
        const hadPrevious=existsSync(dest);if(hadPrevious)renameSync(dest,previous);
        try{renameSync(stage,dest);}catch(error){if(hadPrevious&&!existsSync(dest))renameSync(previous,dest);throw error;}
        roots.set(a.id,dest);completed+=a.size;
      }
      abort.signal.throwIfAborted();const a=this.artifact(id), ps=id==='copilot'?this.artifact('powershell'):undefined;
      if(this.deps.busy(id))throw new ProviderFault('busy');
      await this.deps.activate(id,join(roots.get(id)!,a.entrypoint),ps?join(roots.get('powershell')!,ps.entrypoint):undefined);
      this.state(id,'installed',{operationId,detail:'Verified official runtime ready. Sign in to connect this provider.'});
    } catch(error) {
      this.state(id,abort.signal.aborted?'cancelled':'error',{operationId,detail:abort.signal.aborted?'Setup cancelled. Previously validated runtimes remain usable.':error instanceof ProviderFault?error.message:'Setup could not finish. Check free disk space, access permissions and network, then retry.'});
      if(!abort.signal.aborted)throw new ProviderFault('transport',this.states.get(id)!.detail);
    } finally {
      clearTimeout(timer);
      for(const dir of temporary)if(existsSync(dir))rmSync(ownedPath(this.root,dir),{recursive:true,force:true});
      if(handle!==undefined){closeSync(handle);rmSync(ownedPath(this.root,lock),{force:true});}
    }
  }
  async dispose(): Promise<void> {for(const op of [...this.operations.values(),...this.inspections.values()])op.abort.abort();await Promise.allSettled([...this.operations.values(),...this.inspections.values()].map(o=>o.promise));}
}
