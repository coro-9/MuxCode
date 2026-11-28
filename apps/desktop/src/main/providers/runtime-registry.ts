import {randomUUID} from 'node:crypto';
import {existsSync,readFileSync,writeFileSync,renameSync,mkdirSync} from 'node:fs';
import {join,dirname} from 'node:path';
import type {Dialog,Shell} from 'electron';
import type {ProviderId} from '@muse-code-desktop/shared-contracts';
import {CodexProvider,officialCodexLoginUrl,codexClassifyError} from './codex.js';
import {CopilotProvider} from './copilot.js';
import {AcpProvider,KIMI_SPEC,GROK_SPEC,acpClassifyError,type AcpSpec} from './acp.js';
import {acpDeviceLogin} from './acp-login.js';
import {BundledSkillStore} from './bundled-skill-store.js';
import {copilotDeviceLogin} from './copilot-login.js';
import {StdioPeer,type RpcFactory} from './rpc.js';
import {ProviderRuntimeService} from './provider-runtime-service.js';
import {privateRuntimeOptions,assertCodexPrivateCompatibility,kimiShellDirs,type PrivateProvider as NativeId} from './private-runtime.js';
import {codexTrustedPathDirs,trustedToolDirs} from './dev-tool-paths.js';
import {ownedPath} from './owned-path.js';
import {ProviderFault,type ProviderCoordinator} from './core.js';
type Stored={version:1;stateOwnership?:'muxcode-private-v1';entries:Partial<Record<NativeId,{path:string;connectionId:string;pwshPath?:string}>>;intents?:Partial<Record<ProviderId,boolean>>;explicitRestore?:Partial<Record<ProviderId,boolean>>;requiresSignIn?:Partial<Record<ProviderId,boolean>>;pendingLogoutAccountIds?:Partial<Record<ProviderId,string|undefined>>};
export const CODEX_ARGS=['app-server','-c','model_provider="openai"','-c','cli_auth_credentials_store="file"','-c','forced_login_method="chatgpt"','-c','project_root_markers=[]','-c','features.plugins=false','-c','features.remote_plugin=false','-c','skills.include_instructions=false','-c','features.skill_search=false','-c','features.skill_mcp_dependency_install=false'] as const;
export const COPILOT_ARGS=['--headless','--no-auto-update','--stdio'] as const;

/** One MuxCode-owned engine per provider. Historical executable selections are inert metadata. */
export class RuntimeRegistry {
  readonly skills:BundledSkillStore;
  readonly codex:CodexProvider;
  readonly copilot:CopilotProvider;
  readonly kimi:AcpProvider;
  readonly grok:AcpProvider;
  readonly setup?:ProviderRuntimeService;
  private data:Stored={version:1,entries:{}};
  private readonly file:string;
  private metadataBlocked=false;
  constructor(private readonly stateDir:string,assetsDir?:string,_busy:(id:NativeId)=>boolean=()=>false,enginesDir?:string){
    this.file=ownedPath(stateDir,join(stateDir,'provider-runtimes.json'));mkdirSync(stateDir,{recursive:true});
    if(existsSync(this.file))try{const r=JSON.parse(readFileSync(this.file,'utf8'));if(r.version!==1||!r.entries||typeof r.entries!=='object'||Array.isArray(r.entries))throw Error();this.data=r;}catch{this.metadataBlocked=true;}
    if(assetsDir)try{this.setup=new ProviderRuntimeService(stateDir,enginesDir??join(dirname(assetsDir),'provider-engines'),assetsDir,s=>this[s.providerId as NativeId]?.setSetup(s),_busy);}catch{this.metadataBlocked=true;}
    this.skills=new BundledSkillStore(stateDir);
    const privateState=this.data.stateOwnership==='muxcode-private-v1';
    const id=(p:NativeId):string=>privateState&&typeof this.data.entries[p]?.connectionId==='string'?this.data.entries[p]!.connectionId:randomUUID();
    const options=privateRuntimeOptions(stateDir,'codex');
    this.codex=new CodexProvider(this.setup&&!this.metadataBlocked?this.factory('codex'):null,id('codex'),this.skills,options.home);
    this.copilot=new CopilotProvider(this.setup&&!this.metadataBlocked?this.factory('copilot'):null,id('copilot'),undefined,this.skills,privateRuntimeOptions(stateDir,'copilot').home);
    this.kimi=new AcpProvider(this.setup&&!this.metadataBlocked?this.factory('kimi'):null,id('kimi'),KIMI_SPEC,{skills:this.skills,home:privateRuntimeOptions(stateDir,'kimi').home,probeDir:join(stateDir,'providers','kimi','control')});
    this.grok=new AcpProvider(this.setup&&!this.metadataBlocked?this.factory('grok'):null,id('grok'),GROK_SPEC,{skills:this.skills,home:privateRuntimeOptions(stateDir,'grok').home,probeDir:join(stateDir,'providers','xai','control')});
    for(const p of ['codex','copilot','kimi','grok'] as const){
      this[p].restoreIntent(this.intent(p),privateState&&this.data.requiresSignIn?.[p]===true,privateState?this.data.pendingLogoutAccountIds?.[p]:undefined,()=>this.intent(p));
      if(this.metadataBlocked)this[p].metadataAttention('MuxCode provider metadata or bundled engine manifest needs attention. Existing files are preserved.');
    }
  }
  intent(id:ProviderId):boolean {
    // Muse restores its own proven app session, including first-run onboarding.
    if (id === 'muse') return this.data.intents?.muse !== false;
    // Earlier versions also wrote intents during passive inspection.
    return this.data.explicitRestore?.[id] === true && this.data.intents?.[id] !== false;
  }
  setExplicitRestore(id:ProviderId, enabled:boolean):void {
    if (id === 'muse') return;
    if (this.metadataBlocked) {
      if (enabled) throw new ProviderFault('unavailable', 'Provider settings could not be saved safely.');
      return;
    }
    if (this.data.explicitRestore?.[id] === enabled && this.data.intents?.[id] === enabled) return;
    this.save({...this.data, explicitRestore:{...this.data.explicitRestore,[id]:enabled},
      intents:{...this.data.intents,[id]:enabled}});
  }
  rememberIntent(id:ProviderId,enabled:boolean,requiresSignIn=false,pendingLogoutAccountId?:string):void{
    if(this.metadataBlocked||(this.data.intents?.[id]===enabled&&this.data.requiresSignIn?.[id]===requiresSignIn&&this.data.pendingLogoutAccountIds?.[id]===pendingLogoutAccountId))return;
    this.save({...this.data,intents:{...this.data.intents,[id]:enabled},requiresSignIn:{...this.data.requiresSignIn,[id]:requiresSignIn},pendingLogoutAccountIds:{...this.data.pendingLogoutAccountIds,[id]:pendingLogoutAccountId}});
  }
  private save(next:Stored):void{
    // Snapshot before any event-driven intent save, including preparation progress.
    if(this.data.stateOwnership!=='muxcode-private-v1'&&existsSync(this.file)&&!existsSync(this.file+'.pre-private'))writeFileSync(ownedPath(this.stateDir,this.file+'.pre-private'),readFileSync(this.file),{flag:'wx'});
    const temp=ownedPath(this.stateDir,this.file+'.staging');writeFileSync(temp,JSON.stringify(next,null,2),'utf8');renameSync(temp,this.file);this.data=next;
  }
  private factory(id:NativeId):RpcFactory{
    const spec=id==='kimi'?KIMI_SPEC:id==='grok'?GROK_SPEC:undefined;
    return async()=>{
      if(!this.setup||this.metadataBlocked)throw new ProviderFault('unavailable');
      if(id==='codex')assertCodexPrivateCompatibility(CODEX_ARGS);
      this.setup.invalidate(id);
      const prepared=await this.setup.prepare(id),options={...privateRuntimeOptions(this.stateDir,id,prepared.pwshPath,process.env,id==='codex'?codexTrustedPathDirs(prepared.path):id==='grok'?trustedToolDirs():id==='kimi'&&prepared.shellPath?[dirname(prepared.shellPath)]:[]),supervisor:prepared.supervisor};
      if(prepared.shellPath)options.env.KIMI_SHELL_PATH=prepared.shellPath;
      if(id==='copilot')this.copilot.configureLogin(fn=>copilotDeviceLogin(prepared.loginPath??prepared.path,fn,options));
      if(spec){
        const provider=this[id==='kimi'?'kimi':'grok'];
        provider.configureHome(options.home,options.cwd);
        provider.configureLaunch(prepared.path,options.env,options.cwd,options.supervisor);
        provider.configureLogin(challenge=>acpDeviceLogin(prepared.path,spec.loginArgs,spec.loginUrl,challenge,options));
      }
      // No legacy native auth, sessions, skills, or logout fence is imported.
      const first=this.data.stateOwnership!=='muxcode-private-v1';
      this.save({...this.data,stateOwnership:'muxcode-private-v1',entries:{codex:{path:'bundled',connectionId:this.codex.connection().connectionId},copilot:{path:'bundled',connectionId:this.copilot.connection().connectionId},kimi:{path:'managed-private',connectionId:this.kimi.connection().connectionId},grok:{path:'managed-private',connectionId:this.grok.connection().connectionId}},requiresSignIn:{...(first?{muse:this.data.requiresSignIn?.muse}:this.data.requiresSignIn),codex:this.codex.connection().requiresSignIn,copilot:this.copilot.connection().requiresSignIn,kimi:this.kimi.connection().requiresSignIn,grok:this.grok.connection().requiresSignIn},pendingLogoutAccountIds:{...(first?{muse:this.data.pendingLogoutAccountIds?.muse}:this.data.pendingLogoutAccountIds),codex:this.codex.connection().pendingLogoutAccountId,copilot:this.copilot.connection().pendingLogoutAccountId,kimi:this.kimi.connection().pendingLogoutAccountId,grok:this.grok.connection().pendingLogoutAccountId}});
      return new StdioPeer(prepared.path,id==='codex'?CODEX_ARGS:id==='copilot'?COPILOT_ARGS:spec!.args,id==='copilot'?'lsp':'jsonl',{...options,...(id==='codex'?{classifyError:codexClassifyError}:{}),...(spec?{classifyError:acpClassifyError}:{})});
    };
  }
  async pick(_id:ProviderId,_dialog:Pick<Dialog,'showOpenDialog'>,_coordinator:ProviderCoordinator):Promise<void>{throw new ProviderFault('unsupported','Provider engines are bundled with MuxCode. External runtime selection is no longer supported.');}
  async openLogin(id:ProviderId,attemptId:string,shell:Shell):Promise<void>{
    if(id==='muse')throw new ProviderFault('unsupported');
    const c=this[id].connection();if(c.state!=='connecting'||c.login?.attemptId!==attemptId)throw new ProviderFault('stale-binding');
    const url=c.login.url;
    const approved=id==='codex'?officialCodexLoginUrl(url):id==='copilot'?url==='https://github.com/login/device':id==='kimi'?/^https:\/\/www\.kimi\.(?:ai|com)\/code\/authorize_device\?user_code=[A-Z0-9-]{1,32}$/.test(url):/^https:\/\/accounts\.x\.ai\/oauth2\/device\?user_code=[A-Za-z0-9-]{1,64}$/.test(url);
    if(!approved)throw new ProviderFault('invalid-input');
    await shell.openExternal(url);
  }
}
