import {it} from 'node:test';
import assert from 'node:assert/strict';
import {existsSync,mkdtempSync,readFileSync,rmSync} from 'node:fs';
import {join,win32} from 'node:path';
import {tmpdir} from 'node:os';
import {bundledSkillsFor,findBundledSkill} from '@muse-code-desktop/shared-contracts';
import {MuseBundledSkills} from './muse-bundled-skills.js';
import {BundledSkillStore} from './bundled-skill-store.js';
import {ProviderFault} from './core.js';

function fixture(){
  const root=mkdtempSync(join(tmpdir(),'mux-meta-v4-')),store=new BundledSkillStore(root),files=new Map<string,{id:string;activation:string}>(),calls:string[][]=[];
  const state={targetReady:true,skillOwnershipExe:undefined as string|undefined,museExe:'C:\\Tools\\muse.exe',malformedInstall:false,failUserOnly:false,failDisable:false,collision:false,alias:false,occupied:false,aliasBase:null as string|null};
  // Same config-dir rule as the implementation (XDG override else USERPROFILE): the
  // fake CLI reports install paths under the dir the implementation computes.
  const xdg=process.env.XDG_CONFIG_HOME;
  const config=(typeof xdg==='string'&&xdg!==''&&win32.isAbsolute(xdg))?win32.join(xdg,'muse'):win32.join(process.env.USERPROFILE??'C:\\Users\\fixture','.config','muse');
  const run=async(exe:string,args:readonly string[])=>{
    calls.push([exe,...args]);const scope='C:\\Tools\\muse.exe',ok=(v:unknown)=>({output:typeof v==='string'?v:JSON.stringify(v),exitCode:0,spawnError:false});
    assert.equal(exe,state.museExe);
    const sub=args[1],extra=args[3]==='--json'?args.slice(4):args.slice(3);
    if(sub==='list'){const skills=[...files.entries()].filter(([p])=>p.startsWith(scope+'\n')).map(([p,s])=>({id:s.id,name:s.id,path:p.split('\n')[1],scope:'user',activation:s.activation}));if(state.collision&&extra.includes('--workspace'))skills.push({id:'project:collision',name:'muse-repo-map',path:'C:\\workspace\\.agents\\skills\\collision\\SKILL.md',scope:'project',activation:'on'});return ok({skills});}
    if(sub==='validate'){const dir=extra[0]!,id=win32.basename(dir),def=findBundledSkill(id);return ok({valid:!!def,files:def?[{relative_path:'SKILL.md',sha256:'sha256:'+def.sha256}]:[]});}
    if(sub==='install'){const dir=extra[0]!,id=extra.at(-1)!,path=config+'\\skills\\'+id+'\\SKILL.md';files.set(scope+'\n'+path,{id,activation:'on'});return ok(state.malformedInstall?{}:{installed:{id,path:'$CONFIG_DIR/skills/'+id,provenance:{files:[{relative_path:'SKILL.md',sha256:'sha256:'+findBundledSkill(id)!.sha256}]}}});}
    if(sub==='enable'||sub==='disable'){if(sub==='enable'&&state.failUserOnly||sub==='disable'&&state.failDisable)return{output:'',exitCode:1,spawnError:false};const row=files.get(scope+'\n'+config+'\\skills\\'+extra[0]+'\\SKILL.md')!;row.activation=sub==='enable'?'on':'off';return ok({activation:row.activation});}
    throw Error('Unspecified fake native operation '+JSON.stringify(args));
  };
  const dirs=new Set<string>([config,win32.join(config,'skills')].map(d=>d.toLowerCase()));
  const fs={
    existsSync:(p:string)=>{const q=p.toLowerCase();return state.occupied||dirs.has(q)||[...files.keys()].some(k=>{const f=k.split('\n')[1].toLowerCase();return f===q||f.startsWith(q+'\\');});},
    // Real Node semantics: realpathSync on a missing destination throws ENOENT.
    realpathSync:(p:string)=>{if(!fs.existsSync(p))throw Object.assign(new Error("ENOENT: no such file or directory, realpath '"+p+"'"),{code:'ENOENT'});return state.alias?'C:\\aliased\\SKILL.md':(state.aliasBase===p.toLowerCase()?'C:\\aliased\\'+win32.basename(p):p);}
  };
  const service=new MuseBundledSkills(store,root,async()=>{if(!state.targetReady)throw new ProviderFault('unavailable','Meta Skill activation cannot be verified until Meta is connected.');return {museExe:state.museExe,skillOwnershipExe:state.skillOwnershipExe};},run,fs);return {root,store,files,calls,state,service,config,dirs};
}
it('disconnected Meta reports unverified activation, preserves claims and verifies them again after reconnect',async()=>{
 const f=fixture();try{
  await f.service.setEnabled('muse-repo-map',true);const file=join(f.root,'muse-bundled-skill-claims.json'),before=readFileSync(file,'utf8'),calls=f.calls.length;
  f.state.targetReady=false;for(let n=0;n<2;n++){const r=await f.service.report();assert.match(r.unavailable!,/cannot be verified/);assert.equal(r.skills.some(s=>s.enabled),false);assert.equal(r.skills.length,5);}
  assert.equal(readFileSync(file,'utf8'),before);assert.equal(f.calls.length,calls);await assert.rejects(f.service.prepare('/muse-repo-map'),/cannot be verified/);
  f.state.targetReady=true;assert.equal((await f.service.report()).skills.find(s=>s.id==='muse-repo-map')?.enabled,true);assert.equal(readFileSync(file,'utf8'),before);
 }finally{rmSync(f.root,{recursive:true,force:true});}
});
it('five Meta definitions have real scoped native install, native ON enable, disable and dispatch validation',async()=>{
  const f=fixture();try{for(const d of bundledSkillsFor('muse')){await f.service.setEnabled(d.id,true);await f.service.prepare('/'+d.id,[],'C:\\workspace');await f.service.setEnabled(d.id,false);await assert.rejects(f.service.prepare('/'+d.id,[],'C:\\workspace'));await f.service.setEnabled(d.id,true);}assert.equal((await f.service.report()).skills.filter(s=>s.enabled).length,5);assert.ok(f.calls.every(c=>!c.includes('--force')&&!c.includes('login')&&!c.includes('serve')&&!c.includes('wsl.exe')));}finally{rmSync(f.root,{recursive:true,force:true});}
});
it('Meta native target switching preserves separate enablement per engine path',async()=>{
  const f=fixture();try{await f.service.setEnabled('muse-repo-map',true);f.state.museExe='D:\\Tools\\muse.exe';assert.equal((await f.service.report()).skills.some(s=>s.enabled),false);f.state.museExe='C:\\Tools\\muse.exe';assert.equal((await f.service.report()).skills.find(s=>s.id==='muse-repo-map')?.enabled,true);}finally{rmSync(f.root,{recursive:true,force:true});}
});
it('the verified development target identity bridge preserves owned Skills without rewriting claims',async()=>{
 const f=fixture();try{await f.service.setEnabled('muse-repo-map',true);const file=join(f.root,'muse-bundled-skill-claims.json'),before=readFileSync(file,'utf8');f.state.skillOwnershipExe=f.state.museExe.toLowerCase();f.state.museExe='D:\\Tools\\muse.exe';assert.equal((await f.service.report()).skills.find(s=>s.id==='muse-repo-map')?.enabled,true);await f.service.prepare('/muse-repo-map',[],'C:\\workspace');assert.equal(readFileSync(file,'utf8'),before);f.state.alias=true;await assert.rejects(f.service.prepare('/muse-repo-map'),/alias/);}finally{rmSync(f.root,{recursive:true,force:true});}
});
it('Meta verifies invocation names in the actual workspace and rejects aliases and wrong owners',async()=>{
  const f=fixture();try{await f.service.setEnabled('muse-repo-map',true);f.state.collision=true;await assert.rejects(f.service.prepare('/muse-repo-map',[],'C:\\workspace'),/ambiguous/);f.state.collision=false;await assert.rejects(f.service.prepare('$codex-repo-map'),/Only Meta/);await f.service.prepare('Inspect /src/copilot-parser.ts and $HOME/codex-tools');f.state.alias=true;await assert.rejects(f.service.prepare('/muse-repo-map'),/alias/);}finally{rmSync(f.root,{recursive:true,force:true});}
});
it('Meta uncertain install preserves matching unowned bytes and activation, and fences all turns',async()=>{
  const f=fixture();try{f.state.malformedInstall=true;await assert.rejects(f.service.setEnabled('muse-repo-map',true));assert.equal([...f.files.values()][0]?.activation,'on');await assert.rejects(f.service.report(),/unresolved/);await assert.rejects(f.service.prepare('ordinary turn'),/unresolved/);await assert.rejects(f.service.setEnabled('muse-repo-map',false),/preserved/);assert.equal([...f.files.values()][0]?.activation,'on');assert.equal(f.calls.some(c=>c.includes('disable')),false);}finally{rmSync(f.root,{recursive:true,force:true});}
});
it('Meta failed native rollback fences even ordinary turns and can recover through a confirmed OFF toggle',async()=>{
  const f=fixture();try{f.state.failUserOnly=true;f.state.failDisable=true;await assert.rejects(f.service.setEnabled('muse-repo-map',true),/fenced/);await assert.rejects(f.service.prepare('ordinary turn'),/unresolved/);f.state.failDisable=false;await f.service.setEnabled('muse-repo-map',false);await f.service.prepare('ordinary turn');assert.equal((await f.service.report()).skills.some(s=>s.enabled),false);}finally{rmSync(f.root,{recursive:true,force:true});}
});
it('Meta disabled native drift is rejected before ordinary turns and in the visible report',async()=>{
  const f=fixture();try{await f.service.setEnabled('muse-repo-map',true);await f.service.setEnabled('muse-repo-map',false);[...f.files.values()][0]!.activation='on';await assert.rejects(f.service.prepare('ordinary turn'),/canonical/);await assert.rejects(f.service.report(),/canonical/);assert.equal(f.service.reservesIdentity('muse-repo-map','native'),true);}finally{rmSync(f.root,{recursive:true,force:true});}
});
it('Meta occupied native destination is preserved for review instead of overwritten',async()=>{
  const f=fixture();try{f.state.occupied=true;await assert.rejects(f.service.setEnabled('muse-repo-map',true),/preserved/);}finally{rmSync(f.root,{recursive:true,force:true});}
});
it('F1 S1-S4+S7: fresh Meta enable succeeds on a nonexistent destination (real ENOENT realpath), reports, disables, re-enables, and keeps a correct ledger',async()=>{
  const f=fixture();try{
    await f.service.setEnabled('muse-test-triage',true);
    assert.equal((await f.service.report()).skills.find(s=>s.id==='muse-test-triage')?.enabled,true);
    await f.service.setEnabled('muse-test-triage',false);
    assert.equal((await f.service.report()).skills.find(s=>s.id==='muse-test-triage')?.enabled,false);
    await f.service.setEnabled('muse-test-triage',true);
    assert.equal((await f.service.report()).skills.find(s=>s.id==='muse-test-triage')?.enabled,true);
    const ledger=JSON.parse(readFileSync(join(f.root,'muse-bundled-skill-claims.json'),'utf8'));
    assert.equal(ledger.version,3);
    const claim=ledger.claims.find((c:any)=>c.id==='muse-test-triage');
    assert.deepEqual({engine:claim.engine,enabled:claim.enabled,pending:claim.pending,owned:claim.owned},{engine:'native',enabled:true,pending:false,owned:true});
    assert.equal(claim.path.toLowerCase(),win32.join(f.config,'skills','muse-test-triage','SKILL.md').toLowerCase());
  }finally{rmSync(f.root,{recursive:true,force:true});}
});
it('F1 S1 variant: fresh enable succeeds even when the skills directory itself is absent (nearest existing ancestor validated)',async()=>{
  const f=fixture();try{
    f.dirs.delete(win32.join(f.config,'skills').toLowerCase());
    await f.service.setEnabled('muse-repo-map',true);
    assert.equal((await f.service.report()).skills.find(s=>s.id==='muse-repo-map')?.enabled,true);
  }finally{rmSync(f.root,{recursive:true,force:true});}
});
it('F1 S5+S8: an occupied destination is rejected before any install or claim is written',async()=>{
  const f=fixture();try{
    f.state.occupied=true;
    await assert.rejects(f.service.setEnabled('muse-repo-map',true),/preserved/);
    assert.equal(f.files.size,0);
    assert.equal(existsSync(join(f.root,'muse-bundled-skill-claims.json')),false);
  }finally{rmSync(f.root,{recursive:true,force:true});}
});
it('F1 S6: an aliased existing ancestor is rejected for a fresh destination, an aliased installed file stays rejected',async()=>{
  const f=fixture();try{
    f.state.aliasBase=win32.join(f.config,'skills').toLowerCase();
    await assert.rejects(f.service.setEnabled('muse-repo-map',true),/alias/);
    assert.equal(f.files.size,0);
    f.state.aliasBase=null;
    await f.service.setEnabled('muse-repo-map',true);
    f.state.alias=true;
    await assert.rejects(f.service.prepare('/muse-repo-map'),/alias/);
  }finally{rmSync(f.root,{recursive:true,force:true});}
});
it('F1 S8: a failed enable rolls back to confirmed OFF with no pending fence and no second install',async()=>{
  const f=fixture();try{
    f.state.failUserOnly=true;
    await assert.rejects(f.service.setEnabled('muse-repo-map',true));
    const ledger=JSON.parse(readFileSync(join(f.root,'muse-bundled-skill-claims.json'),'utf8'));
    const claim=ledger.claims.find((c:any)=>c.id==='muse-repo-map');
    assert.deepEqual({enabled:claim.enabled,pending:claim.pending,owned:claim.owned},{enabled:false,pending:false,owned:true});
    await f.service.prepare('ordinary turn');
    assert.equal((await f.service.report()).skills.find(s=>s.id==='muse-repo-map')?.enabled,false);
  }finally{rmSync(f.root,{recursive:true,force:true});}
});
