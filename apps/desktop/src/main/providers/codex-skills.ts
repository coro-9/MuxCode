import {createHash} from 'node:crypto';
import {readFileSync,readdirSync,realpathSync,existsSync,writeFileSync} from 'node:fs';
import {userInfo} from 'node:os';
import {join,relative,resolve,isAbsolute} from 'node:path';
import type {ScopedProviderSkill,SkillSourceClass} from '@muse-code-desktop/shared-contracts';
import {SKILL_MENTION_NAME_SRC} from '@muse-code-desktop/shared-contracts';
import {CODEX_SYSTEM_SKILL_FILES_0163} from './codex-system-skills-0163.js';
import {CODEX_SYSTEM_SKILL_FILES} from './codex-system-skills.js';
import type {BundledSkillStore} from './bundled-skill-store.js';
import {ownedPath} from './owned-path.js';
import {ProviderFault} from './core.js';
import type {RpcObject,RpcPeer} from './rpc.js';

const hash=(value:string|Buffer):string=>createHash('sha256').update(value).digest('hex');
const inside=(base:string,path:string):boolean=>{const r=relative(resolve(base),resolve(path));return r===''||(!r.startsWith('..')&&!isAbsolute(r));};
const key=(path:string):string=>resolve(path).toLowerCase();
type Entry={view:ScopedProviderSkill;name:string;path:string;integrity:string};
type Classified={raw:RpcObject;path:string;source:SkillSourceClass;entry?:Entry;bundledId?:string};
const external=(source:SkillSourceClass):boolean=>['EXTERNAL_USER_PROFILE','PROJECT_LOCAL_EXTERNAL','UNKNOWN_EXTERNAL'].includes(source);
/** Exact 0.153.4 inventory is untrusted discovery. Only verified private entries
 * survive quarantine; automatic catalog injection is disabled by launch policy. */
export class CodexSkills {
  private entries:Entry[]=[];
  private revision=0;
  private rootsKey:string|null=null;
  private verifiedBundled=new Set<string>();
  quarantinedCount=0;
  admission(current:()=>boolean):()=>void{const epoch=this.revision,roots=this.rootsKey;return()=>{if(!current()||epoch!==this.revision||roots!==JSON.stringify(this.store.registration('codex').skillDirectories))throw new ProviderFault('stale-binding');};}
  constructor(private readonly store:BundledSkillStore,private readonly home:string,private readonly profile=userInfo().homedir,private readonly runtimeVersion='0.158.0'){}
  invalidate():void{this.entries=[];this.verifiedBundled.clear();this.revision++;}
  async register(peer:RpcPeer):Promise<void>{
    const roots=this.store.registration('codex').skillDirectories;
    await peer.call('skills/extraRoots/set',{extraRoots:roots});this.rootsKey=JSON.stringify(roots);this.invalidate();
  }
  async sync(peer:RpcPeer):Promise<void>{if(JSON.stringify(this.store.registration('codex').skillDirectories)!==this.rootsKey)await this.register(peer);}
  private intentFile():string{return ownedPath(this.home,join(this.home,'muxcode-runtime-skill-enablement.json'));}
  private intents():string[]{
    if(!existsSync(this.intentFile()))return [];
    try{const r=JSON.parse(readFileSync(this.intentFile(),'utf8'));if(r.version!==1||!Array.isArray(r.enabled)||r.enabled.some((s:unknown)=>typeof s!=='string'||!/^codex:runtime:[a-f0-9]{64}$/.test(s)))throw Error();return r.enabled;}catch{throw new ProviderFault('invalid-input','Private runtime Skill settings need attention.');}
  }
  private tree(path:string):Record<string,string>{
    const result:Record<string,string>={};
    const walk=(dir:string):void=>{for(const e of readdirSync(dir,{withFileTypes:true})){const p=ownedPath(this.home,join(dir,e.name));if(e.isDirectory())walk(p);else result[relative(path,p).replaceAll('\\','/')]=hash(readFileSync(p));}};
    walk(path);return result;
  }
  private integrity(path:string):string{return hash(JSON.stringify(Object.entries(this.tree(resolve(path,'..'))).sort(([a],[b])=>a.localeCompare(b))));}
  private classify(skill:RpcObject,cwd:string):Classified{
    if(typeof skill.path!=='string'||!isAbsolute(skill.path)||typeof skill.name!=='string'||typeof skill.enabled!=='boolean')throw new ProviderFault('transport');
    let path:string;try{path=realpathSync(skill.path);}catch{throw new ProviderFault('stale-binding','A discovered Skill path is unavailable.');}
    // An alias outside the owning root never acquires ownership by resolving into it.
    const origin=resolve(skill.path),profileRoot=join(this.profile,'.agents','skills');
    if(inside(profileRoot,origin)||inside(profileRoot,path))return {raw:skill,path,source:'EXTERNAL_USER_PROFILE'};
    if(key(path)!==key(origin)||skill.path.split(/[\\/]/).includes('..'))return {raw:skill,path,source:'UNKNOWN_EXTERNAL'};
    const managed=this.store.list('codex').skills.find(s=>s.id===skill.name&&s.enabled);
    if(managed){const owned=this.store.enabledPath('codex',managed.id);if(owned&&key(owned)===key(path)&&skill.pluginId==null&&skill.scope!=='system')return {raw:skill,path,source:'MUXCODE_BUNDLED',bundledId:managed.id};}
    let source:SkillSourceClass='UNKNOWN_EXTERNAL',sourceLabel='';
    if(inside(this.home,path)){
      ownedPath(this.home,path);
      if(skill.scope==='system'&&inside(join(this.home,'skills','.system'),path)){
        const rel=relative(join(this.home,'skills','.system'),path).replaceAll('\\','/'),dir=rel.split('/')[0];
        if(rel.split('/').length!==2||!rel.endsWith('/SKILL.md'))throw new ProviderFault('invalid-input');
        const expected=Object.fromEntries(Object.entries(this.runtimeVersion === '0.163.0' ? CODEX_SYSTEM_SKILL_FILES_0163 : CODEX_SYSTEM_SKILL_FILES).filter(([p])=>p.startsWith(dir+'/')).map(([p,h])=>[p.slice(dir.length+1),h]));
        const actual=this.tree(resolve(path,'..'));
        if(!expected['SKILL.md']||Object.keys(actual).length!==Object.keys(expected).length||Object.entries(expected).some(([p,h])=>actual[p]!==h))throw new ProviderFault('invalid-input','A private OpenAI system Skill differs from verified engine content.');
        source='PROVIDER_RUNTIME_SYSTEM';sourceLabel='OpenAI runtime · system';
      }
      // Plugin metadata alone does not prove installation ownership/provenance.
      // No production private plugin install surface is enabled in this release.
    }else if(skill.scope==='repo'&&inside(cwd,path))source='PROJECT_LOCAL_EXTERNAL';
    const classified:Classified={raw:skill,path,source};
    if(source==='PROVIDER_RUNTIME_SYSTEM'){
      const skillId='codex:runtime:'+hash(key(path));
      classified.entry={name:skill.name,path,integrity:this.integrity(path),view:{skillId,providerId:'codex',source:'provider-runtime',sourceClass:source,displayName:skill.name,description:typeof skill.description==='string'?skill.description:null,enabled:skill.enabled,providerWide:true,toggleSupported:true,sourceLabel}};
    }
    return classified;
  }
  async list(peer:RpcPeer,cwd:string,current:()=>boolean):Promise<readonly ScopedProviderSkill[]>{
    const epoch=this.revision,intent=this.intents();
    const valid=():void=>{if(!current()||epoch!==this.revision)throw new ProviderFault('stale-binding');};
    const read=async():Promise<Classified[]>=>{const raw=await peer.call('skills/list',{cwds:[cwd],forceReload:true});valid();if(!Array.isArray(raw.data)||raw.data.some((e:RpcObject)=>!Array.isArray(e.skills)||e.errors?.length))throw new ProviderFault('unsupported','The private OpenAI Skills catalog could not be verified.');return raw.data.flatMap((e:RpcObject)=>e.skills).map((s:RpcObject)=>this.classify(s,cwd));};
    let rows=await read();
    for(let pass=0;pass<3;pass++){
      // Native eligibility is stable for verified private system Skills. The
      // app's canonical intent gates explicit items; automatic instructions and
      // Skill search are disabled. Native per-path OFF snapshots are retained by
      // existing 0.153.4 threads and cannot implement a live OFF -> ON switch.
      const changes=rows.filter(s=>s.raw.enabled!==(s.bundledId!==undefined||!!s.entry));
      if(!changes.length)break;
      for(const s of changes){valid();const enabled=!external(s.source)&&(s.bundledId!==undefined||!!s.entry);const r=await peer.call('skills/config/write',{path:s.path,enabled});valid();if(r.effectiveEnabled!==enabled)throw new ProviderFault('transport');}
      rows=await read();
    }
    if(rows.some(s=>s.raw.enabled!==(s.bundledId!==undefined||!!s.entry)))throw new ProviderFault('unsupported','OpenAI Skill quarantine could not be established.');
    const owners=new Map<string,SkillSourceClass>();for(const s of rows){const p=key(s.path);if(owners.has(p)&&owners.get(p)!==s.source)throw new ProviderFault('invalid-input','Skill ownership is ambiguous.');owners.set(p,s.source);}
    valid();this.entries=rows.flatMap(s=>s.entry?[{...s.entry,view:{...s.entry.view,enabled:intent.includes(s.entry.view.skillId)}}]:[]).filter((s,i,a)=>a.findIndex(e=>e.view.skillId===s.view.skillId)===i);this.verifiedBundled=new Set(rows.flatMap(s=>s.bundledId&&s.raw.enabled?[s.bundledId]:[]));this.quarantinedCount=new Set(rows.filter(s=>external(s.source)).map(s=>key(s.path))).size;return this.entries.map(e=>e.view);
  }
  async setEnabled(peer:RpcPeer,id:string,enabled:boolean,current:()=>boolean=()=>true):Promise<void>{
    const epoch=this.revision;
    const entry=this.entries.find(e=>e.view.skillId===id);if(!entry)throw new ProviderFault('stale-binding');
    ownedPath(this.home,entry.path);if(this.integrity(entry.path)!==entry.integrity)throw new ProviderFault('stale-binding');
    if(!current()||epoch!==this.revision)throw new ProviderFault('stale-binding');
    const ids=this.intents();writeFileSync(this.intentFile(),JSON.stringify({version:1,enabled:enabled?[...new Set([...ids,id])]:ids.filter(s=>s!==id)}));this.invalidate();
  }
  /** Stable ids resolve only through canonical main-owned paths, never name lookup. */
  items(ids:readonly string[]):RpcObject[]{
    return [...new Set(ids)].map(id=>{
      const bundled=this.store.enabledPath('codex',id);
      if(bundled){if(!this.verifiedBundled.has(id))throw new ProviderFault('stale-binding','The selected MuxCode Skill was not discovered at its verified path.');return {type:'skill',name:id,path:bundled};}
      const entry=this.entries.find(e=>e.view.skillId===id&&e.view.enabled);if(!entry)throw new ProviderFault('invalid-input','Select an enabled OpenAI Skill from Skills.');
      ownedPath(this.home,entry.path);if(this.integrity(entry.path)!==entry.integrity)throw new ProviderFault('stale-binding');return {type:'skill',name:entry.name,path:entry.path};
    });
  }
}

/** Native mention grammar, including code/escaped text. Common environment names
 * are ignored by exact 0.153.4; every other reference needs an owned typed item.
 * The name grammar is the CANONICAL one (shared-contracts SKILL_MENTION_NAME_RE:
 * [a-z][a-z0-9-]*) — a `$`-token beginning with a digit is currency shorthand
 * ($87k / $2m / $84,575 / $0.25 / $1-$5 / $10/day), never a Skill reference. */
export function assertExplicitSkillText(text:string,items:readonly RpcObject[]):void{
  const env=new Set(['PATH','HOME','USER','SHELL','PWD','TMPDIR','TEMP','TMP','LANG','TERM','XDG_CONFIG_HOME']);
  const mentions=new RegExp(`\\[\\$(${SKILL_MENTION_NAME_SRC})\\][\\t\\n\\r\\f ]*\\(([^)]+)\\)|\\$(${SKILL_MENTION_NAME_SRC})`,'g');
  for(const match of text.matchAll(mentions)){
    const name=match[1]??match[3]!;if(env.has(name.toUpperCase()))continue;
    const selected=items.filter(s=>s.name===name),path=match[2]?.trim().replace(/^skill:\/\//,'');
    if(selected.length!==1||(path!==undefined&&(!isAbsolute(path)||key(path)!==key(selected[0]!.path))))throw new ProviderFault('invalid-input','This text contains an unbound Skill reference. Select the intended OpenAI Skill from Skills before sending.');
  }
}
