import {readFileSync,writeFileSync,existsSync,renameSync,realpathSync} from 'node:fs';
import {join,win32} from 'node:path';
import {BUNDLED_SKILLS,bundledSkillsFor,findBundledSkill,type ProviderSkillsReport,type SkillSelection} from '@muse-code-desktop/shared-contracts';
import {nativeMuseSkillsArgs} from '@muse-code-desktop/runtime-manager';
import {ownedPath} from './owned-path.js';
import {ProviderFault} from './core.js';
import type {BundledSkillStore} from './bundled-skill-store.js';

/** Native Windows Muse target: absolute, version-probed muse.exe. */
export type NativeSkillTarget={museExe:string;skillOwnershipExe?:string};
type Located=NativeSkillTarget&{config:string};
type Run=(exe:string,args:readonly string[],timeout:number)=>Promise<{output:string;exitCode:number|null;spawnError:boolean}>;
/** Filesystem seam (exists/realpath) so tests stay hermetic; production passes node:fs. */
export interface SkillFs { existsSync(path:string):boolean; realpathSync(path:string):string; }
/** Canonical Meta enablement ledger, scoped to the native Windows engine.
 * v3 claims describe the native config dir only; any older ledger version
 * (WSL/distro-era) is inert and ignored, never migrated. */
type Claim={id:string;engine:'native';museExe:string;path:string;enabled:boolean;pending:boolean;owned:boolean};
export class MuseBundledSkills {
  private busy=false;
  private revision=0;
  private readonly fs:SkillFs;
  constructor(private readonly store:BundledSkillStore,private readonly stateDir:string,private readonly target:()=>Promise<NativeSkillTarget>,private readonly run:Run,fs?:SkillFs){
    this.fs=fs??{existsSync,realpathSync};
  }
  private file():string{return ownedPath(this.stateDir,join(this.stateDir,'muse-bundled-skill-claims.json'));}
  private claims():Claim[]{
    if(!existsSync(this.file()))return [];
    try{
      const r=JSON.parse(readFileSync(this.file(),'utf8'));
      if(r.version!==3||!Array.isArray(r.claims))return [];
      for(const c of r.claims){
        if(findBundledSkill(c.id)?.provider!=='muse'||c.engine!=='native'||typeof c.museExe!=='string'||typeof c.path!=='string'||!win32.isAbsolute(c.path)||typeof c.enabled!=='boolean'||typeof c.pending!=='boolean'||typeof c.owned!=='boolean')throw Error();
      }
      return r.claims;
    }catch{throw new ProviderFault('invalid-input','MuxCode Meta Skill ownership metadata needs attention.');}
  }
  private save(claims:Claim[]):void{const file=this.file(),tmp=ownedPath(this.stateDir,file+'.staging');writeFileSync(tmp,JSON.stringify({version:3,claims}));renameSync(tmp,file);}
  private async cli(t:NativeSkillTarget,sub:'list'|'validate'|'install'|'enable'|'disable',args:readonly string[]=[]):Promise<any>{const c=nativeMuseSkillsArgs(t.museExe,sub,args),r=await this.run(c.exe,[...c.args],20000);if(r.spawnError||r.exitCode!==0)throw new ProviderFault('transport','The official Muse Skill command failed.');try{return JSON.parse(r.output);}catch{throw new ProviderFault('transport','Muse did not return verified Skill metadata.');}}
  /** Native config dir: XDG_CONFIG_HOME\muse when absolute, else %USERPROFILE%\.config\muse. No shell involved. */
  private locateConfig():string{
    const xdg=process.env.XDG_CONFIG_HOME;
    if(typeof xdg==='string'&&xdg!==''&&win32.isAbsolute(xdg))return win32.join(xdg,'muse');
    const home=process.env.USERPROFILE;
    if(typeof home!=='string'||home===''||!win32.isAbsolute(home))throw new ProviderFault('invalid-input','The native Muse profile location is unavailable.');
    return win32.join(home,'.config','muse');
  }
  private async locate():Promise<Located>{
    const t=await this.target(),config=this.locateConfig();
    return {...t,config};
  }
  private path(t:Located,id:string):string{return win32.join(t.config,'skills',id,'SKILL.md');}
  /** True when two Windows paths name the same file (case-insensitive volume semantics). */
  private sameFile(a:string,b:string):boolean{return a.toLowerCase()===b.toLowerCase();}
  private scoped(claims:Claim[],t:Located):Claim[]{return claims.filter(c=>c.engine==='native'&&this.sameFile(c.museExe,t.skillOwnershipExe??t.museExe)&&this.sameFile(c.path,this.path(t,c.id)));}
  ownsRuntimeRow(id:string,path:string|null,engine:string|null):boolean{return engine==='native'&&this.claims().some(c=>c.owned&&c.engine==='native'&&c.id===id&&(path===c.path||path==='$CONFIG_DIR/skills/'+id+'/SKILL.md'));}
  reservesIdentity(id:string,engine:string|null):boolean{return engine==='native'&&this.claims().some(c=>c.engine==='native'&&(c.id===id||c.path===id));}
  private current(revision:number):void{if(this.busy||revision!==this.revision)throw new ProviderFault('stale-binding','Meta Skill settings changed while preparing this request.');}
  private canonical(p:string):string{try{return this.fs.realpathSync(p);}catch{throw new ProviderFault('invalid-input','The Muse Skill destination is unavailable.');}}
  /** Fresh destinations cannot be canonicalized directly: the file does not
   * exist yet and realpathSync throws ENOENT. Validate the nearest existing
   * ancestor instead — it must canonicalize to itself so the destination
   * cannot descend through an aliased parent (junction/symlink). */
  private assertFreshBase(path:string):void{
    let ancestor=win32.dirname(path);
    while(!this.fs.existsSync(ancestor)){
      const parent=win32.dirname(ancestor);
      if(parent===ancestor)throw new ProviderFault('invalid-input','The Muse Skill destination is unavailable.');
      ancestor=parent;
    }
    if(!this.sameFile(this.canonical(ancestor),ancestor))throw new ProviderFault('invalid-input','The Muse Skill destination contains an alias.');
  }
  private async verifyFile(t:Located,c:Claim):Promise<void>{
    if(!c.owned)throw new ProviderFault('invalid-input','The Muse installation has no confirmed MuxCode ownership receipt.');
    if(c.engine!=='native'||!this.sameFile(c.path,this.path(t,c.id))||!this.sameFile(this.canonical(c.path),c.path))throw new ProviderFault('invalid-input','The Muse Skill destination contains an alias.');
    const v=await this.cli(t,'validate',[win32.dirname(c.path)]),def=findBundledSkill(c.id)!;
    if(v.valid!==true||v.files?.length!==1||v.files[0]?.relative_path!=='SKILL.md'||v.files[0]?.sha256!=='sha256:'+def.sha256)throw new ProviderFault('invalid-input','A MuxCode Meta Skill differs from its owned definition.');
  }
  private async inventory(t:NativeSkillTarget,workspace?:string):Promise<any[]>{const raw=await this.cli(t,'list',workspace?['--workspace',workspace,'--trust-workspace']:[]);if(!Array.isArray(raw.skills)||raw.diagnostics?.some((d:any)=>d.severity==='error'))throw new ProviderFault('transport');return raw.skills;}
  private activation(rows:any[],c:Claim):string{
    const matches=rows.filter(s=>s.id===c.id||s.name===c.id);
    if(matches.length!==1||matches[0].scope!=='user'||!['$CONFIG_DIR/skills/'+c.id+'/SKILL.md',c.path].includes(matches[0].path))throw new ProviderFault('invalid-input','Muse Skill identity is ambiguous in this workspace.');
    return matches[0].activation;
  }
  private fence(claims:Claim[]):void{if(claims.some(c=>c.pending))throw new ProviderFault('runtime-stop-failed','A MuxCode Meta Skill has unresolved native activation. Retry its toggle to verify or disable the owned installation before sending.');}
  private async verifyActivation(t:Located,claims:Claim[],workspace?:string):Promise<void>{
    this.fence(claims);if(!claims.length)return;const rows=await this.inventory(t,workspace);
    for(const c of claims){await this.verifyFile(t,c);if(this.activation(rows,c)!==(c.enabled?'on':'off'))throw new ProviderFault('invalid-input','MuxCode Meta Skill activation differs from its canonical setting.');}
  }
  async report():Promise<ProviderSkillsReport>{
    if(this.busy)throw new ProviderFault('busy');const revision=this.revision,report=this.store.list('muse'),all=this.claims();if(!all.length)return report;
    let t:Located;
    try{t=await this.locate();}catch(error){
      if(!(error instanceof ProviderFault)||error.code!=='unavailable')throw error;
      this.current(revision);
      // The durable ledger stays untouched. Never present unverified activation as ON.
      return {...report,skills:report.skills.map(s=>({...s,enabled:false})),unavailable:error.message};
    }
    const claims=this.scoped(all,t);this.fence(claims);const enabled=claims.filter(c=>c.enabled);
    await this.verifyActivation(t,claims);this.current(revision);
    return {...report,skills:report.skills.map(s=>({...s,enabled:enabled.some(c=>c.id===s.id)}))};
  }
  async setEnabled(id:string,enabled:boolean):Promise<void>{
    if(this.busy)throw new ProviderFault('busy');if(findBundledSkill(id)?.provider!=='muse')throw new ProviderFault('invalid-input');this.busy=true;this.revision++;
    let t:Located|undefined,claim:Claim|undefined,all:Claim[]=[];
    try{
      t=await this.locate();all=this.claims();claim=this.scoped(all,t).find(c=>c.id===id);
      if(claim&&!claim.owned){
        if(this.fs.existsSync(win32.dirname(claim.path)))throw new ProviderFault('runtime-stop-failed','An unconfirmed Muse installation occupies the reserved path. It has been preserved for review.');
        all=all.filter(c=>c!==claim);this.save(all);claim=undefined;
      }
      if(!claim&&!enabled)return;
      if(!claim){
        const rows=await this.inventory(t);if(rows.some(s=>s.id===id||s.name===id))throw new ProviderFault('invalid-input','A Muse Skill already uses this identity. Existing Skills have been preserved.');
        const path=this.path(t,id);
        if(this.fs.existsSync(win32.dirname(path)))throw new ProviderFault('invalid-input','An existing Muse Skill occupies the MuxCode destination. It has been preserved.');
        this.assertFreshBase(path);
        const source=this.store.stageMuse(id);
        if(!win32.isAbsolute(source))throw new ProviderFault('invalid-input');
        const validation=await this.cli(t,'validate',[win32.dirname(source)]);if(validation.valid!==true||validation.files?.length!==1||validation.files[0]?.sha256!=='sha256:'+findBundledSkill(id)!.sha256)throw new ProviderFault('invalid-input');
        // Durable intent precedes the only installation mutation. Any uncertain
        // result fences every turn until exact owned bytes and OFF are verified.
        claim={id,engine:'native',museExe:t.skillOwnershipExe??t.museExe,path,enabled:false,pending:true,owned:false};all.push(claim);this.save(all);
        const installed=await this.cli(t,'install',[win32.dirname(source),'--scope','user','--name',id]);
        if(installed.installed?.id!==id||installed.installed.path!=='$CONFIG_DIR/skills/'+id||installed.installed.provenance?.files?.length!==1||installed.installed.provenance.files[0]?.relative_path!=='SKILL.md'||installed.installed.provenance.files[0]?.sha256!=='sha256:'+findBundledSkill(id)!.sha256)throw new ProviderFault('transport','Muse did not confirm the owned installation.');
        claim.owned=true;this.save(all);
      }
      await this.verifyFile(t,claim);this.activation(await this.inventory(t),claim);
      claim.pending=true;this.save(all);
      const r=await this.cli(t,enabled?'enable':'disable',[id,'--scope','user']);
      const expected=enabled?'on':'off';if(r.activation!==expected||this.activation(await this.inventory(t),claim)!==expected)throw new ProviderFault('transport');
      claim.enabled=enabled;claim.pending=false;this.save(all);
    }catch(error){
      if(t&&claim?.pending&&claim.owned){
        try{await this.verifyFile(t,claim);this.activation(await this.inventory(t),claim);await this.cli(t,'disable',[claim.id,'--scope','user']);if(this.activation(await this.inventory(t),claim)!=='off')throw Error();claim.enabled=false;claim.pending=false;this.save(all);}
        catch{claim.enabled=false;claim.pending=true;try{this.save(all);}catch{/* Existing durable pending intent remains. */}throw new ProviderFault('runtime-stop-failed','Muse Skill activation could not be confirmed off. The owned installation is fenced for repair.');}
      }
      throw error;
    }finally{this.busy=false;}
  }
  async prepare(text:string,selections:readonly SkillSelection[]=[],workspace?:string):Promise<void>{
    if(this.busy)throw new ProviderFault('busy');const revision=this.revision;if(selections.some(s=>s.providerId!=='muse'))throw new ProviderFault('invalid-input');
    const all=this.claims(),t=all.length?await this.locate():undefined,claims=t?this.scoped(all,t):[];if(t)await this.verifyActivation(t,claims,workspace);
    const invoked=[...text.matchAll(/(?:^|\s)[/$]([a-z0-9][a-z0-9-]*)(?=$|\s|[.,!?;])/gi)].map(m=>m[1]!);
    if(invoked.some(id=>BUNDLED_SKILLS.some(s=>s.id===id&&s.provider!=='muse')))throw new ProviderFault('invalid-input','Only Meta Skills can be used in this conversation.');
    const ids=[...new Set([...selections.map(s=>s.skillId),...invoked.filter(id=>findBundledSkill(id)?.provider==='muse')])];
    for(const id of ids){const c=claims.find(c=>c.id===id);if(!c||!c.enabled||c.pending||findBundledSkill(id)?.provider!=='muse')throw new ProviderFault('invalid-input','Select an enabled MuxCode Meta Skill.');}
    this.current(revision);
  }
}
