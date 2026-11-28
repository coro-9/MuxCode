import {describe,it} from 'node:test';
import assert from 'node:assert/strict';
import {mkdtempSync,mkdirSync,writeFileSync,readFileSync,rmSync,symlinkSync} from 'node:fs';
import {join,resolve} from 'node:path';
import {tmpdir} from 'node:os';
import {CodexSkills,assertExplicitSkillText} from './codex-skills.js';
import {BundledSkillStore} from './bundled-skill-store.js';
import {FixturePeer} from './fixtures.js';
import {validateSkillSelections} from './core.js';

function fixture(){
  const root=mkdtempSync(join(tmpdir(),'mux05-v3-')),home=join(root,'B'),profile=join(root,'profile');mkdirSync(home);mkdirSync(profile);
  const store=new BundledSkillStore(root),catalog=new CodexSkills(store,home,profile),peer=new FixturePeer(),rows:any[]=[];
  peer.handlers.set('skills/extraRoots/set',()=>({}));peer.handlers.set('skills/list',()=>({data:[{cwd:home,skills:rows.map(s=>({...s})),errors:[]}]}));
  peer.handlers.set('skills/config/write',p=>{for(const s of rows)if(resolve(s.path).toLowerCase()===resolve(p.path).toLowerCase())s.enabled=p.enabled;return{effectiveEnabled:p.enabled};});
  const add=(path:string,name='external',scope='user')=>{mkdirSync(join(path,'..'),{recursive:true});writeFileSync(path,'EXTERNAL SYNTHETIC BODY');rows.push({name,path,scope,enabled:true,pluginId:null});};
  return {root,home,profile,store,catalog,peer,rows,add};
}
describe('V3 external Skill quarantine and explicit dispatch',()=>{
  it('admission is invalidated by inventory events, owner generation and bundled root changes',async()=>{
    const f=fixture();try{await f.catalog.register(f.peer);await f.catalog.list(f.peer,f.home,()=>true);let current=true;const first=f.catalog.admission(()=>current);first();current=false;assert.throws(first);current=true;const second=f.catalog.admission(()=>current);f.catalog.invalidate();assert.throws(second);await f.catalog.list(f.peer,f.home,()=>true);const third=f.catalog.admission(()=>current);f.store.setEnabled('codex','codex-repo-map',true);assert.throws(third);}finally{rmSync(f.root,{recursive:true,force:true});}
  });
  it('quarantines profile, project and unknown entries by exact path; native reads do not confer ownership',async()=>{
    const f=fixture(),paths=[join(f.profile,'.agents','skills','sentinel','SKILL.md'),join(f.root,'project','.agents','skills','x','SKILL.md'),join(f.home,'custom','SKILL.md')];
    try{paths.forEach((p,i)=>f.add(p,'collision',i===1?'repo':'user'));const before=paths.map(p=>readFileSync(p,'utf8'));assert.deepEqual(await f.catalog.list(f.peer,join(f.root,'project'),()=>true),[]);assert.equal(f.catalog.quarantinedCount,3);assert.equal(f.rows.every(s=>s.enabled===false),true);assert.deepEqual(paths.map(p=>readFileSync(p,'utf8')),before);for(const p of paths)assert.ok(f.peer.calls.some(c=>c.method==='skills/config/write'&&c.params.path===p&&c.params.enabled===false));assert.throws(()=>f.catalog.items(['collision']));}finally{rmSync(f.root,{recursive:true,force:true});}
  });
  it('does not trust effectiveEnabled without a forceReload confirming OFF',async()=>{
    const f=fixture();try{f.add(join(f.profile,'.agents','skills','x','SKILL.md'));f.peer.handlers.set('skills/config/write',()=>({effectiveEnabled:false}));await assert.rejects(f.catalog.list(f.peer,f.home,()=>true),/quarantine/);assert.throws(()=>f.catalog.items(['external']));}finally{rmSync(f.root,{recursive:true,force:true});}
  });
  it('stable bundled id and canonical path survive a same-name external collision',async()=>{
    const f=fixture();try{const id='codex-repo-map';f.store.setEnabled('codex',id,true);f.rows.push({name:id,path:f.store.enabledPath('codex',id),scope:'user',enabled:true,pluginId:null});f.add(join(f.profile,'.agents','skills','collision','SKILL.md'),id);await f.catalog.list(f.peer,f.home,()=>true);const items=f.catalog.items([id]);assert.equal(items.length,1);assert.equal(items[0].path,f.store.enabledPath('codex',id));assertExplicitSkillText('$'+id,items);f.store.setEnabled('codex',id,false);assert.throws(()=>f.catalog.items([id]));}finally{rmSync(f.root,{recursive:true,force:true});}
  });
  it('revalidates after a new external inventory entry and after invalidation',async()=>{
    const f=fixture();try{await f.catalog.list(f.peer,f.home,()=>true);f.add(join(f.profile,'.agents','skills','new','SKILL.md'),'new-sentinel');f.catalog.invalidate();assert.throws(()=>assertExplicitSkillText('$new-sentinel',[]));await f.catalog.list(f.peer,f.home,()=>true);assert.equal(f.rows[0].enabled,false);assert.equal(f.catalog.quarantinedCount,1);}finally{rmSync(f.root,{recursive:true,force:true});}
  });
  it('rejects missing/deleted paths and fences an invalidated generation during quarantine writes',async()=>{
    const f=fixture();try{const path=join(f.root,'gone','SKILL.md');f.add(path);rmSync(path);await assert.rejects(f.catalog.list(f.peer,f.home,()=>true),/unavailable/);writeFileSync(path,'new');f.peer.handlers.set('skills/config/write',()=>{f.catalog.invalidate();return{effectiveEnabled:false};});await assert.rejects(f.catalog.list(f.peer,f.home,()=>true),/stale-binding/);}finally{rmSync(f.root,{recursive:true,force:true});}
  });
  it('external junction aliases cannot acquire private ownership',async()=>{
    const f=fixture();try{const id='codex-repo-map';f.store.setEnabled('codex',id,true);const target=join(f.root,'muxcode-skills','codex',id),alias=join(f.profile,'.agents','skills','alias');mkdirSync(join(alias,'..'),{recursive:true});symlinkSync(target,alias,'junction');f.rows.push({name:id,path:join(alias,'SKILL.md'),scope:'user',enabled:true,pluginId:null});f.peer.handlers.set('skills/config/write',()=>({effectiveEnabled:false}));await assert.rejects(f.catalog.list(f.peer,f.home,()=>true),/quarantine/);assert.throws(()=>f.catalog.items([id]));}finally{rmSync(f.root,{recursive:true,force:true});}
  });
  it('covers native dollar, linked path, escape, code-fence, colon and underscore syntax',()=>{
    const path=resolve('fixture','SKILL.md'),items=[{type:'skill',name:'allowed',path}];
    for(const text of ['$external','\\$external','`$external`','```\n$external\n```','$$external','$pkg:external','[$allowed](C:/external/SKILL.md)','[$allowed] \n(skill://C:/external/SKILL.md)','$allowed-more'])assert.throws(()=>assertExplicitSkillText(text,items),/unbound/);
    // '$_external' is not a canonical mention (name must start [a-z]) — plain text.
    for(const text of ['normal coding text','$PATH $HOME $XDG_CONFIG_HOME','$_external','$allowed',`[$allowed](${path})`,`[$allowed](skill://${path})`])assert.doesNotThrow(()=>assertExplicitSkillText(text,items));
    assert.throws(()=>assertExplicitSkillText('$allowed',[...items,{type:'skill',name:'allowed',path:resolve('other','SKILL.md')}]));
  });
  it('ordinary money text is never a Skill reference; real mentions keep their meaning',()=>{
    const path=resolve('fixture','SKILL.md'),items=[{type:'skill',name:'allowed',path}];
    // The failed runs died here: "$84,575" reached the validator as Skill
    // "84"; "$87k"/"$90k"/"$78k" reached it as Skills "87k"/"90k"/"78k" —
    // shorthand with a letter needs the CANONICAL name grammar ([a-z] first).
    for(const text of [
      '$84,575','$1','$5.00','$0.25','$84,575.42','US$84,575','USD 84,575','84,575 USD','price is $84,575','cap: $10','fee < $0.05','$1-$5','$1 / order','$10/day','notional capped at $84,575 with fees < $0.05/order',
      '$87k','$90k','$78k','$1k','$1.5k','$10K','$2m','$2.5M','$3b','$3.25B','$1t','$84.5k','$87.2k',
      'US$87k','US$1.2M','price near $87k','range $78k-$90k','cap $10/day','price targets $87k and $90k with support at $78k',
    ])assert.doesNotThrow(()=>assertExplicitSkillText(text,items),text);
    // Bound, unbound, malformed and multiple references are unchanged.
    assert.doesNotThrow(()=>assertExplicitSkillText('use $allowed for this',items));
    assert.throws(()=>assertExplicitSkillText('use $allowed and $unknown-skill',items),/unbound/);
    assert.throws(()=>assertExplicitSkillText('budget $5 with $external',items),/unbound/);
    assert.doesNotThrow(()=>assertExplicitSkillText('budget $5 with $allowed',items));
    assert.throws(()=>assertExplicitSkillText('[$external](C:/other/SKILL.md)',items),/unbound/);
  });
  it('scope validation rejects foreign ids, duplicate selections and stale generations',()=>{
    const scope={providerId:'codex' as const,connectionId:'c',runtimeId:'r',generation:2},s={skillId:'codex-repo-map',providerId:'codex',scope};
    assert.doesNotThrow(()=>validateSkillSelections([s],scope));for(const refs of [[{...s,providerId:'muse'}],[{...s,scope:{...scope,generation:1}}],[s,s],null,[{...s,scope:null}]])assert.throws(()=>validateSkillSelections(refs,scope));
  });
});
