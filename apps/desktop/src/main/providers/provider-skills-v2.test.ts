import {describe,it} from 'node:test';
import assert from 'node:assert/strict';
import {mkdtempSync,mkdirSync,writeFileSync} from 'node:fs';
import {join} from 'node:path';
import {tmpdir} from 'node:os';
import {BundledSkillStore} from './bundled-skill-store.js';
import {CodexSkills} from './codex-skills.js';
import {FixturePeer} from './fixtures.js';
import {CodexProvider} from './codex.js';
import {CopilotProvider} from './copilot.js';
import {providerSkillCatalog,skillApplies} from '@muse-code-desktop/shared-contracts';

function fixture(){
  const root=mkdtempSync(join(tmpdir(),'mux05-v2-')),home=join(root,'private-home');mkdirSync(home);
  const store=new BundledSkillStore(root),catalog=new CodexSkills(store,home),peer=new FixturePeer();
  peer.handlers.set('skills/extraRoots/set',()=>({}));
  const listing=()=>({data:[{skills:store.enabledIds('codex').map(name=>({name,path:store.enabledPath('codex',name),enabled:true,scope:'user',pluginId:null})),errors:[]}]});
  peer.handlers.set('skills/list',listing);return {root,home,store,catalog,peer,listing};
}
describe('MUX-05 V2 private Skills boundaries',()=>{
  it('registers only the owning root for each process, and forceReload is exact',async()=>{
    const f=fixture();f.store.setEnabled('codex','codex-repo-map',true);f.store.setEnabled('copilot','copilot-repo-map',true);
    await f.catalog.register(f.peer);await f.catalog.list(f.peer,f.home,()=>true);
    const next=new FixturePeer();next.handlers.set('skills/extraRoots/set',()=>({}));await f.catalog.register(next);
    for(const peer of [f.peer,next])assert.deepEqual(peer.calls[0],{method:'skills/extraRoots/set',params:{extraRoots:[join(f.root,'muxcode-skills','codex')]}});
    assert.deepEqual(f.peer.calls[1],{method:'skills/list',params:{cwds:[f.home],forceReload:true}});
  });
  it('each of five provider-wide skills applies to dynamic models but never a foreign provider',()=>{
    const f=fixture();for(const provider of ['codex','copilot','kimi','grok']as const){const rows=providerSkillCatalog(f.store.list(provider));assert.equal(rows.length,5);for(const s of rows){assert.equal(s.providerWide,true);assert.equal(skillApplies(s,provider,'future-model-from-catalog'),true);for(const foreign of ['muse','codex','copilot','kimi','grok']as const)if(foreign!==provider)assert.equal(skillApplies(s,foreign,'future-model-from-catalog'),false);}}
  });
  it('constructs only verified enabled typed items; wrong-provider and traversal IDs are rejected',async()=>{
    const f=fixture();f.store.setEnabled('codex','codex-repo-map',true);f.store.setEnabled('copilot','copilot-repo-map',true);await f.catalog.list(f.peer,f.home,()=>true);
    assert.deepEqual(f.catalog.items(['codex-repo-map']),[{type:'skill',name:'codex-repo-map',path:f.store.enabledPath('codex','codex-repo-map')}]);
    for(const id of ['copilot-repo-map','unknown'])assert.throws(()=>f.catalog.items([id]));
    for(const id of ['../copilot-repo-map','copilot-repo-map','codex-repo-map/../SKILL.md'])assert.throws(()=>f.store.setEnabled('codex',id,true));
    f.store.setEnabled('codex','codex-repo-map',false);await f.catalog.list(f.peer,f.home,()=>true);assert.throws(()=>f.catalog.items(['codex-repo-map']));
    assert.deepEqual(new BundledSkillStore(f.root).enabledIds('copilot'),['copilot-repo-map']);
  });
  it('model eligibility recomputes without creating per-model copies',()=>{
    const f=fixture(),skill=providerSkillCatalog(f.store.list('codex'))[0];
    const restricted={...skill,providerWide:false,applicableModelIds:['catalog-model-a']};
    assert.equal(skillApplies(restricted,'codex','catalog-model-a'),true);assert.equal(skillApplies(restricted,'codex','catalog-model-b'),false);assert.equal(skillApplies(restricted,'codex',null),false);
    f.store.setEnabled('codex',skill.skillId,true);const before=f.store.enabledPath('codex',skill.skillId);for(const model of ['catalog-model-a','catalog-model-b','future-model'])assert.equal(skillApplies(skill,'codex',model),true);assert.equal(f.store.enabledPath('codex',skill.skillId),before);assert.equal(f.store.registration('codex').skillDirectories.length,1);
  });
  it('rejects undiscovered and stale bundled paths',async()=>{
    const f=fixture();f.store.setEnabled('codex','codex-repo-map',true);f.peer.handlers.set('skills/list',()=>({data:[{skills:[],errors:[]}]}));await f.catalog.list(f.peer,f.home,()=>true);assert.throws(()=>f.catalog.items(['codex-repo-map']));
    f.peer.handlers.set('skills/list',f.listing);await f.catalog.list(f.peer,f.home,()=>true);writeFileSync(f.store.enabledPath('codex','codex-repo-map')!,'tampered');assert.throws(()=>f.store.registration('codex'));
  });
  it('rejects external and wrong-provider inventory paths without reading their bodies',async()=>{
    const f=fixture();for(const path of [join(f.root,'external','SKILL.md'),join(f.root,'muxcode-skills','copilot','copilot-repo-map','SKILL.md')]){mkdirSync(join(path,'..'),{recursive:true});writeFileSync(path,'external synthetic');let enabled=true;f.peer.handlers.set('skills/config/write',p=>{assert.equal(p.path,path);enabled=p.enabled;return{effectiveEnabled:enabled};});f.peer.handlers.set('skills/list',()=>({data:[{skills:[{name:'codex-repo-map',path,enabled,scope:'user',pluginId:null}],errors:[]}]}));assert.deepEqual(await f.catalog.list(f.peer,f.home,()=>true),[]);assert.equal(enabled,false);assert.equal(f.catalog.quarantinedCount,1);}
  });
  it('does not label arbitrary local names as provider-supplied; system impersonation fails integrity',async()=>{
    const f=fixture(),path=join(f.home,'local','SKILL.md');mkdirSync(join(f.home,'local'));writeFileSync(path,'untrusted');
    let enabled=true;f.peer.handlers.set('skills/config/write',p=>{enabled=p.enabled;return{effectiveEnabled:enabled};});f.peer.handlers.set('skills/list',()=>({data:[{skills:[{name:'openai-docs',path,enabled,scope:'user',pluginId:null}],errors:[]}]}));assert.deepEqual(await f.catalog.list(f.peer,f.home,()=>true),[]);assert.equal(enabled,false);
    const forged=join(f.home,'skills','.system','forged','SKILL.md');mkdirSync(join(forged,'..'),{recursive:true});writeFileSync(forged,'forged official');f.peer.handlers.set('skills/list',()=>({data:[{skills:[{name:'openai-docs',path:forged,enabled:true,scope:'system',pluginId:null}],errors:[]}]}));await assert.rejects(f.catalog.list(f.peer,f.home,()=>true),/differs from verified/);
  });
  it('quarantines unowned plugin metadata and never retargets a disabled bundled identity',async()=>{
    const f=fixture(),path=join(f.home,'plugins','fixture','SKILL.md');mkdirSync(join(path,'..'),{recursive:true});writeFileSync(path,'synthetic plugin');f.store.setEnabled('codex','codex-repo-map',true);
    let enabled=true;f.peer.handlers.set('skills/config/write',p=>{enabled=p.enabled;return{effectiveEnabled:enabled};});f.peer.handlers.set('skills/list',()=>({data:[{skills:[...f.listing().data[0].skills,{name:'codex-repo-map',path,enabled,scope:'user',pluginId:'fixture-plugin'}],errors:[]}]}));const rows=await f.catalog.list(f.peer,f.home,()=>true);
    assert.equal(rows.length,0);assert.equal(enabled,false);assert.equal(f.catalog.items(['codex-repo-map'])[0]?.path,f.store.enabledPath('codex','codex-repo-map'));
    f.store.setEnabled('codex','codex-repo-map',false);await f.catalog.list(f.peer,f.home,()=>true);assert.throws(()=>f.catalog.items(['codex-repo-map']));writeFileSync(path,'changed');assert.throws(()=>f.catalog.items(['codex-repo-map']));
  });
  it('fences list results after skills/changed or process/account generation changes',async()=>{
    const f=fixture();let finish!:(r:object)=>void;f.peer.handlers.set('skills/list',()=>new Promise(r=>{finish=r;}));const work=f.catalog.list(f.peer,f.home,()=>true);f.catalog.invalidate();finish({data:[]});await assert.rejects(work,/stale-binding/);
    f.peer.handlers.set('skills/list',()=>({data:[]}));await assert.rejects(f.catalog.list(f.peer,f.home,()=>false),/stale-binding/);
  });
  it('runtime metadata without a connection never starts a process, session, auth, or inference',async()=>{
    let starts=0;const factory=async()=>{starts++;throw Error('must not start');};const c=new CodexProvider(factory),g=new CopilotProvider(factory);
    assert.equal((await c.runtimeSkills()).skills.length,0);assert.equal((await g.runtimeSkills()).skills.length,0);assert.equal(starts,0);await c.dispose();await g.dispose();
  });
});
