import {readFileSync,createReadStream} from 'node:fs';
import {stat} from 'node:fs/promises';
import {createHash} from 'node:crypto';
import {join} from 'node:path';
import type {RuntimeSetupSnapshot} from '@muse-code-desktop/shared-contracts';
import {ownedPath} from './owned-path.js';
import {runtimeManifest,type NativeId} from './runtime-setup.js';
import {ProviderFault} from './core.js';

type Inventory={version:string;entrypoint:string;files:readonly {path:string;size:number;sha256:string}[]};
export type PreparedRuntime={path:string;pwshPath?:string;loginPath?:string;supervisor:string;version:string;shellPath?:string};
/** Installer-owned, unchanged engines outside ASAR; no customer download or external fallback. */
export class BundledRuntimeService {
  private readonly operations=new Map<NativeId,{promise:Promise<PreparedRuntime>;abort:AbortController}>();
  private readonly verified=new Map<NativeId,PreparedRuntime>();
  private readonly artifacts:readonly import('./runtime-setup.js').RuntimeArtifact[];
  private readonly copilot:Inventory;
  private readonly powershell:Inventory;
  private readonly owner:{files:Inventory['files'];dependencies:readonly {directory:string;files:Inventory['files']}[]};
  constructor(private readonly root:string,assetsDir:string,private readonly emit:(s:RuntimeSetupSnapshot)=>void){
    this.artifacts=runtimeManifest(join(assetsDir,'runtime','manifest.json'));
    const sdk=JSON.parse(readFileSync(join(assetsDir,'runtime','copilot-sdk-manifest.json'),'utf8'));
    if(sdk.sdkVersion!=='1.0.13'||sdk.runtimeVersion!=='1.0.83'||sdk.architecture!=='x64'||sdk.entrypoint!=='prebuilds/win32-x64/copilot-runtime.exe'||!Array.isArray(sdk.files)||sdk.files.length!==67)throw new ProviderFault('unsupported');
    this.copilot={...sdk,version:sdk.runtimeVersion};
    this.powershell=JSON.parse(readFileSync(join(assetsDir,'runtime','powershell-bundled-manifest.json'),'utf8'));
    if(this.powershell.version!=='7.4.13'||this.powershell.entrypoint!=='pwsh.exe'||!Array.isArray(this.powershell.files))throw new ProviderFault('unsupported');
    this.owner=JSON.parse(readFileSync(join(assetsDir,'runtime','process-owner-manifest.json'),'utf8'));
  }
  isPreparing(id:NativeId):boolean{return this.operations.has(id);}
  async prepareSupervisor(signal:AbortSignal):Promise<string>{
    const owner=join(this.root,'process-owner');
    await verifyBundledFiles(owner,{version:'1',entrypoint:'runtime-supervisor.cjs',files:this.owner.files},signal);
    for(const dependency of this.owner.dependencies)await verifyBundledFiles(ownedPath(owner,join(owner,dependency.directory)),{version:'3.2.1',entrypoint:'',files:dependency.files},signal);
    return ownedPath(owner,join(owner,'runtime-supervisor.cjs'));
  }
  prepare(id:NativeId):Promise<PreparedRuntime>{
    const active=this.operations.get(id);if(active)return active.promise;
    const ready=this.verified.get(id);if(ready)return Promise.resolve(ready);
    const abort=new AbortController();
    const promise=this.verify(id,abort.signal).then(result=>{abort.signal.throwIfAborted();this.verified.set(id,result);return result;}).catch(error=>{this.emit({providerId:id,phase:abort.signal.aborted?'cancelled':'error',detail:abort.signal.aborted?'Preparation cancelled.':'The bundled provider engine could not be verified. Repair or update MuxCode, then retry.'});throw error instanceof ProviderFault?error:new ProviderFault('unavailable');}).finally(()=>this.operations.delete(id));
    this.operations.set(id,{promise,abort});return promise;
  }
  private async verify(id:NativeId,signal:AbortSignal):Promise<PreparedRuntime>{
    this.emit({providerId:id,phase:'checking'});
    if(process.platform!=='win32'||process.arch!=='x64')throw new ProviderFault('unsupported','This MuxCode build supports Windows x64.');
    const artifact=id==='copilot'?this.copilot:this.artifacts.find(a=>a.id===id&&a.architecture==='x64');
    if(!artifact)throw new ProviderFault('unsupported','The bundled provider engine is not in this build.');
    const base=join(this.root,id,artifact.version);
    const owner=join(this.root,'process-owner');
    await verifyBundledFiles(owner,{version:'1',entrypoint:'runtime-supervisor.cjs',files:this.owner.files},signal);
    for(const dependency of this.owner.dependencies)await verifyBundledFiles(ownedPath(owner,join(owner,dependency.directory)),{version:'3.2.1',entrypoint:'',files:dependency.files},signal);
    await verifyBundledFiles(base,artifact,signal);
    let pwshPath:string|undefined,loginPath:string|undefined;
    if(id==='copilot'){
      const ps=this.powershell,login=this.artifacts.find(a=>a.id==='copilot'&&a.architecture==='x64')!;
      const shell=join(this.root,'powershell',ps.version),auth=join(this.root,'copilot-login',login.version);
      await verifyBundledFiles(shell,ps,signal);await verifyBundledFiles(auth,login,signal);
      pwshPath=ownedPath(shell,join(shell,ps.entrypoint));loginPath=ownedPath(auth,join(auth,login.entrypoint));
    }
    const path=ownedPath(base,join(base,artifact.entrypoint));
    this.emit({providerId:id,phase:'installed',version:artifact.version,destination:path,publisher:id==='codex'?'OpenAI':id==='copilot'?'GitHub':id==='kimi'?'Moonshot AI':'xAI',detail:'Bundled with MuxCode; verified before startup.'});
    return {path,pwshPath,loginPath,supervisor:join(owner,'runtime-supervisor.cjs'),version:artifact.version};
  }
  async inspect(id:NativeId):Promise<void>{await this.prepare(id);}
  async start(id:NativeId):Promise<void>{await this.prepare(id);}
  cancel(id:NativeId):void{this.operations.get(id)?.abort.abort();}
  /** Recheck the installed inventory before every newly owned process, including restarts. */
  invalidate(id:NativeId):void{this.verified.delete(id);}
  async dispose():Promise<void>{for(const op of this.operations.values())op.abort.abort();await Promise.allSettled([...this.operations.values()].map(o=>o.promise));}
}
export async function verifyBundledFiles(root:string,a:Inventory,signal:AbortSignal):Promise<void>{
  for(const f of a.files){
    signal.throwIfAborted();
    if(typeof f.path!=='string'||!Number.isSafeInteger(f.size)||!(/^[a-f0-9]{64}$/).test(f.sha256))throw new ProviderFault('unsupported');
    const path=ownedPath(root,join(root,f.path)),info=await stat(path);
    if(!info.isFile()||info.size!==f.size)throw new ProviderFault('unsupported','Bundled engine inventory mismatch.');
    const hash=createHash('sha256');for await(const chunk of createReadStream(path,{signal}))hash.update(chunk);
    if(hash.digest('hex')!==f.sha256)throw new ProviderFault('unsupported','Bundled engine integrity mismatch.');
  }
}
