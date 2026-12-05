import { officialCodexConfig } from './codex-config.fixture.js';
import {describe,it} from 'node:test';
import assert from 'node:assert/strict';
import {mkdtempSync,mkdirSync,writeFileSync,readFileSync,rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {bundledSkillsFor,type ProviderConnection,type ProviderEvent,type ProviderUsageSnapshot,type ProviderSessionBinding} from '@muse-code-desktop/shared-contracts';
import {FixturePeer,flush} from './fixtures.js';
import {CodexProvider} from './codex.js';
import {CopilotProvider} from './copilot.js';
import {BundledSkillStore} from './bundled-skill-store.js';
import {ProviderCoordinator,type ProviderAdapter} from './core.js';
import {ProviderUsage} from './usage.js';
import {contextSnapshot} from './context.js';
const sink={delta:()=>{},approval:()=>{},resolved:()=>{}};
function native(id:'codex'|'copilot',store?:BundledSkillStore){
  const peer=new FixturePeer();
  // Only the Skill-catalog fixture needs a physical private Codex home.
  const home=id==='codex'&&store?mkdtempSync(join(tmpdir(),'mux05-codex-home-')):undefined;
  let auth=true;
  peer.handlers.set('initialize',()=>({userAgent:'muxcode/0.158.0 (Windows; x86_64) (muxcode; 0.1.0)',codexHome:home??'C:/fixture',platformFamily:'windows',platformOs:'windows'}));
  peer.handlers.set('connect',()=>({ok:true,version:'1.0.83',protocolVersion:3}));
  peer.handlers.set('models.list',()=>({models:[]}));
  peer.handlers.set('account/read',()=>({account:auth?{type:'chatgpt',email:'fixture@example.test',planType:'plus'}:null}));
  peer.handlers.set('auth.getStatus',()=>auth?{isAuthenticated:true,authType:'user',host:'github.com',login:'fixture-user'}:{isAuthenticated:false});
  peer.handlers.set('account/logout',()=>{auth=false;return {};});
  peer.handlers.set('account.logout',()=>{auth=false;return {hasMoreUsers:false};});
  peer.handlers.set('config/read',()=>({config:structuredClone(officialCodexConfig)}));
  peer.handlers.set('thread/start',()=>({thread:{id:'thread'},model:'fixture-model',modelProvider:'openai'}));
  peer.handlers.set('thread/unsubscribe',()=>({status:'unsubscribed'}));
  peer.handlers.set('turn/start',()=>({turn:{id:'turn'}}));
  peer.handlers.set('skills/extraRoots/set',()=>({}));
  peer.handlers.set('skills/list',()=>({data:[{skills:store?.enabledIds('codex').map(name=>({name,path:store.enabledPath('codex',name),scope:'user',enabled:true,pluginId:null}))??[],errors:[]}]}));
  peer.handlers.set('session.create',p=>({sessionId:p.sessionId}));
  peer.handlers.set('session.resume',p=>({sessionId:p.sessionId}));
  peer.handlers.set('session.detach',()=>({success:true}));
  peer.handlers.set('session.model.getCurrent',()=>({modelId:'fixture-model'}));
  peer.handlers.set('session.metadata.activity',()=>({hasActiveWork:false,abortable:false}));
  peer.handlers.set('session.queue.pendingItems',()=>({items:[],steeringMessages:[]}));
  peer.handlers.set('session.options.update',()=>({success:true,pluginHookCount:0}));
  peer.handlers.set('session.skills.reload',()=>({skills:[]}));
  peer.handlers.set('session.skills.list',()=>({skills:store?.enabledIds('copilot').map(name=>({name,commandName:'/'+name,enabled:true,path:store.enabledPath('copilot',name)}))??[]}));
  peer.handlers.set('session.send',()=>({messageId:'message'}));
  const provider=id==='codex'?new CodexProvider(async()=>peer,'fixture',store,home):new CopilotProvider(async()=>peer,'fixture',undefined,store);
  return {peer,provider,home,setAuth:(v:boolean)=>{auth=v;}};
}
function finish(id:'codex'|'copilot',peer:FixturePeer,sessionId:string):void{
  if(id==='codex')peer.event('turn/completed',{threadId:sessionId,turn:{id:'turn',status:'completed'}});
  else {
    peer.event('session.event',{sessionId,event:{id:'root',parentId:null,type:'user.message',data:{messageId:'message'}}});
    peer.event('session.event',{sessionId,event:{id:'idle',parentId:'root',type:'session.idle',data:{}}});
  }
}
describe('MUX-05 native account state without live accounts',()=>{
  for(const id of ['codex','copilot']as const){
    it(id+' restart preserves disconnect without reading Windows credentials, and explicit official logout works',async()=>{
      const f=native(id);f.provider.restoreIntent(false);
      try {
        const state = await f.provider.inspect();
        assert.equal(state.state, 'disconnected');
        assert.equal(state.authentication, 'unknown');
        assert.equal(state.connectionEnabled, false);
        assert.equal(f.peer.calls.length, 0);
        await f.provider.signOut();assert.equal(f.provider.connection().authentication,'signed-out');assert.equal(f.provider.connection().connectionEnabled,false);
        assert.equal(f.peer.calls.filter(c=>c.method===(id==='codex'?'account/logout':'account.logout')).length,1);
      }finally{await f.provider.dispose();}
    });
    it(id+' failed official logout cannot display success or adopt still-present credentials',async()=>{
      const f=native(id);await f.provider.inspect();
      assert.equal(f.provider.connection().authentication,'signed-in');
      f.peer.handlers.set(id==='codex'?'account/logout':'account.logout',()=>{throw Error('fixture official failure');});
      try{await assert.rejects(f.provider.signOut());assert.equal(f.provider.connection().authentication,'error');assert.equal(f.provider.connection().requiresSignIn,true);assert.notEqual(f.provider.connection().state,'connected');await f.provider.inspect();assert.notEqual(f.provider.connection().state,'connected');}
      finally{await f.provider.dispose();}
    });
  }
  it('Copilot logout does not adopt a remaining user or gh fallback',async()=>{
    const f=native('copilot');await f.provider.inspect();
    f.peer.handlers.set('account.logout',()=>({hasMoreUsers:true}));
    try{await f.provider.signOut();await f.provider.inspect();assert.equal(f.provider.connection().state,'disconnected');assert.equal(f.provider.connection().authentication,'signed-out');}
    finally{await f.provider.dispose();}
  });
  for(const id of ['codex','copilot']as const)it(id+' failed logout retry is fenced to the original account, including restart',async()=>{
    const first=native(id);await first.provider.inspect();const method=id==='codex'?'account/logout':'account.logout';first.peer.handlers.set(method,()=>{throw Error('fixture failure');});await assert.rejects(first.provider.signOut());const pending=first.provider.connection().pendingLogoutAccountId;assert.match(pending!,/^[a-f0-9]{64}$/);await first.provider.dispose();
    const second=native(id);second.provider.restoreIntent(false,true,pending);
    second.peer.handlers.set(id==='codex'?'account/read':'auth.getStatus',()=>id==='codex'?{account:{type:'chatgpt',email:'other@example.test',planType:'plus'}}:{isAuthenticated:true,authType:'user',host:'github.com',login:'other-user'});
    try{await assert.rejects(second.provider.signOut());assert.equal(second.peer.calls.some(c=>c.method===method),false);assert.equal(second.provider.connection().authentication,'error');}
    finally{await second.provider.dispose();}
  });
});
describe('MUX-05 all ten instruction-only skills reach the real adapter wire (fixtures)',()=>{
  for(const id of ['codex','copilot']as const)for(const def of bundledSkillsFor(id)){
    it(def.id+' exact bytes and explicit scoped registration/input, unchanged user text',async()=>{
      const root=mkdtempSync(join(tmpdir(),'mux05-skill-')),store=new BundledSkillStore(root);store.setEnabled(id,def.id,true);
      const f=native(id,store);
      try{
        await f.provider.inspect();const session=await f.provider.create(root);const text='Use $'+def.id+' for this explicit fixture request.';
        const work=f.provider.send(session.id,{text},sink);await flush();
        const call=f.peer.calls.find(c=>c.method===(id==='codex'?'turn/start':'session.send'));assert.ok(call,'dispatch reached');
        if(id==='codex'){const items=call.params.input;assert.equal(items[0].text,text);assert.deepEqual(items[1],{type:'skill',name:def.id,path:store.enabledPath(id,def.id)});assert.equal(items.length,2);}
        else {assert.equal(call.params.prompt,text);const create=f.peer.calls.find(c=>c.method==='session.create')!;assert.deepEqual(create.params.skillDirectories,[join(root,'muxcode-skills','copilot')]);assert.ok(!create.params.disabledSkills.includes(def.id));assert.equal(f.peer.calls.filter(c=>c.method==='session.skills.list').length,1);}
        assert.equal(readFileSync(store.enabledPath(id,def.id)!,'utf8'),def.skmd);finish(id,f.peer,session.id);await work;
      }finally{await f.provider.dispose();rmSync(root,{recursive:true,force:true});if(f.home)rmSync(f.home,{recursive:true,force:true});}
    });
  }
  it('Copilot resume uses exact options; disabling updates before next send without destroying history',async()=>{
    const root=mkdtempSync(join(tmpdir(),'mux05-update-')),store=new BundledSkillStore(root);store.setEnabled('copilot','copilot-doc-sync',true);const f=native('copilot',store);
    try{
      await f.provider.inspect();await f.provider.resume('saved',root,'fixture-model');assert.equal(f.peer.calls.find(c=>c.method==='session.resume')!.params.skillDirectories.length,1);
      store.setEnabled('copilot','copilot-doc-sync',false);
      const work=f.provider.send('saved',{text:'plain user text'},sink);await flush();
      const update=f.peer.calls.find(c=>c.method==='session.options.update')!;assert.deepEqual(update.params.skillDirectories,[]);assert.ok(update.params.disabledSkills.includes('copilot-doc-sync'));
      assert.ok(f.peer.calls.findIndex(c=>c.method==='session.options.update')<f.peer.calls.findIndex(c=>c.method==='session.send'));
      assert.equal(f.peer.calls.some(c=>c.method==='session.destroy'),false);finish('copilot',f.peer,'saved');await work;
    }finally{await f.provider.dispose();rmSync(root,{recursive:true,force:true});}
  });
  for(const mutation of ['tampered','missing','foreign-sibling','wrong-provider-path']as const)it('Copilot '+mutation+' cannot dispatch a selected skill',async()=>{
    const root=mkdtempSync(join(tmpdir(),'mux05-integrity-')),store=new BundledSkillStore(root);store.setEnabled('copilot','copilot-doc-sync',true);const f=native('copilot',store);
    try{
      await f.provider.inspect();const session=await f.provider.create(root),path=store.enabledPath('copilot','copilot-doc-sync')!;
      if(mutation==='tampered')writeFileSync(path,'tampered');
      if(mutation==='missing')rmSync(path);
      if(mutation==='foreign-sibling'){const dir=join(root,'muxcode-skills','copilot','unowned');mkdirSync(dir);writeFileSync(join(dir,'SKILL.md'),'foreign');}
      if(mutation==='wrong-provider-path')f.peer.handlers.set('session.skills.list',()=>({skills:[{name:'copilot-doc-sync',enabled:true,path:join(root,'muxcode-skills','codex','copilot-doc-sync','SKILL.md')}]}));
      await assert.rejects(f.provider.send(session.id,{text:'$copilot-doc-sync'},sink));assert.equal(f.peer.calls.some(c=>c.method==='session.send'),false);
    }finally{await f.provider.dispose();rmSync(root,{recursive:true,force:true});}
  });
});
describe('MUX-05 current context ownership and compaction',()=>{
  const scope={providerId:'codex' as const,connectionId:'fixture',runtimeId:'r',generation:1};
  it('validates exact integer counts; zero is valid and missing/NaN/infinite/negative/zero limit do not fabricate a ring',()=>{
    for(const n of [undefined,null,NaN,Infinity,-1,1.5])assert.notEqual(contextSnapshot(scope,'s','m','fixture',n,100).state,'available');
    for(const n of [undefined,null,NaN,Infinity,-1,0])assert.notEqual(contextSnapshot(scope,'s','m','fixture',10,n).state,'available');
    assert.equal(contextSnapshot(scope,'s','m','fixture',0,100).state,'available');
  });
  it('Codex handles usage before start reply; uses last not total, accepts compaction, rejects foreign and old turn events',async()=>{
    const f=native('codex');await f.provider.inspect();await f.provider.create('C:\\fixture');
    let resolve!:(r:Record<string,unknown>)=>void;f.peer.handlers.set('turn/start',()=>new Promise(r=>{resolve=r;}));
    const work=f.provider.send('thread',{text:'fixture explicit turn'},sink);await flush();
    const usage=(turnId:string,last:number,threadId='thread')=>f.peer.event('thread/tokenUsage/updated',{threadId,turnId,tokenUsage:{last:{totalTokens:last},total:{totalTokens:9999999},modelContextWindow:1000000}});
    usage('turn',251000);resolve({turn:{id:'turn'}});await flush();
    assert.equal((await f.provider.context('thread'))!.usedTokens,251000);usage('turn',100000);assert.equal((await f.provider.context('thread'))!.usedTokens,100000);
    usage('old',900000);usage('turn',800000,'foreign');assert.equal((await f.provider.context('thread'))!.usedTokens,100000);assert.equal(await f.provider.context('foreign'),null);
    finish('codex',f.peer,'thread');await work;await f.provider.disconnect();assert.equal(await f.provider.context('thread'),null);await f.provider.dispose();
  });
  it('Copilot accepts only current causal usage_info, not per-call totals or other-run usage',async()=>{
    const f=native('copilot');await f.provider.inspect();const s=await f.provider.create('C:\\fixture');const work=f.provider.send(s.id,{text:'fixture explicit turn'},sink);await flush();
    f.peer.event('session.event',{sessionId:s.id,event:{id:'root',parentId:null,type:'user.message',data:{messageId:'message'}}});
    const usage=(id:string,parentId:string,currentTokens:number)=>f.peer.event('session.event',{sessionId:s.id,event:{id,parentId,type:'session.usage_info',data:{currentTokens,tokenLimit:1000000,totalTokens:9999999}}});
    usage('u1','root',251000);assert.equal((await f.provider.context(s.id))!.usedTokens,251000);usage('u2','root',100000);usage('foreign','old-run',900000);assert.equal((await f.provider.context(s.id))!.usedTokens,100000);
    f.peer.event('session.event',{sessionId:s.id,event:{id:'idle',parentId:'u2',type:'session.idle',data:{}}});await work;await f.provider.disconnect();assert.equal(await f.provider.context(s.id),null);await f.provider.dispose();
  });
});
function quotaFixture(now:()=>number){
  let scope:ProviderConnection={providerId:'codex',connectionId:'fixture',runtimeId:'r',generation:1,accountId:'a',state:'connected'},reads=0;
  const listeners=new Set<(e:ProviderEvent)=>void>(),coordinator=new ProviderCoordinator(),yes={state:'supported' as const};
  const adapter:ProviderAdapter={descriptor:{id:'codex',name:'Fixture',runtime:'Fixture',capabilities:{resume:yes,modelChange:yes,cancellation:yes,approvals:yes,usage:yes,images:yes,files:yes,commands:yes}},connection:()=>scope,inspect:async()=>scope,connect:async()=>scope,disconnect:async()=>{},models:async()=>[],create:async()=>{throw Error('forbidden hidden session');},send:async()=>{throw Error('forbidden hidden inference');},subscribe:fn=>{listeners.add(fn);return()=>listeners.delete(fn);},dispose:async()=>{}};
  const snapshot=():ProviderUsageSnapshot=>({...scope,state:'available',fetchedAt:new Date(now()).toISOString(),source:'fixture official quota',buckets:[{id:'weekly',label:'Weekly',remainingPercent:90,unlimited:false}]});
  let read:()=>Promise<ProviderUsageSnapshot>=async()=>snapshot();adapter.usage=async()=>{reads++;return read();};coordinator.register(adapter);
  const emitted:ProviderUsageSnapshot[]=[],monitor=new ProviderUsage(coordinator,u=>emitted.push(u),now);
  return {monitor,coordinator,emitted,snapshot,reads:()=>reads,setRead:(fn:typeof read)=>{read=fn;},emit:(e:ProviderEvent)=>{for(const l of listeners)l(e);},disconnect:()=>{scope={...scope,state:'disconnected',generation:2};for(const l of listeners)l({type:'connection',connection:scope});}};
}
describe('MUX-05 quota scheduler with deterministic clock, zero inference/session methods',()=>{
  it('visibility and turn completion cannot erase failure backoff; dispose cancels pending timers',async t=>{
    t.mock.timers.enable({apis:['setTimeout','setInterval','Date'],now:0});const f=quotaFixture(()=>Date.now());
    try{
      await f.monitor.read('codex');assert.equal(f.reads(),1);
      t.mock.timers.tick(300000);await flush();f.setRead(async()=>{throw Error('fixture offline');});t.mock.timers.tick(300000);await flush();
      const stale=await f.monitor.read('codex');assert.equal(stale.state,'stale');const count=f.reads();
      t.mock.timers.tick(61000);f.monitor.visible('profile',true);f.monitor.visible('usage',true);
      const binding:ProviderSessionBinding={providerId:'codex',connectionId:'fixture',runtimeId:'r',generation:1,accountId:'a',sessionId:'local',runtimeSessionId:'native',projectPath:'fixture',modelId:'m'};
      for(let i=0;i<15;i++)f.emit({type:'completed',binding,runId:'fixture'+i,text:'',stopped:false});
      await flush();assert.equal(f.reads(),count,'no menu or turn storm during backoff');f.monitor.dispose();t.mock.timers.tick(1000000);await flush();assert.equal(f.reads(),count,'all timers removed');
    }finally{f.monitor.dispose();t.mock.timers.reset();}
  });
  it('hung quota times out without blocking unrelated work, late success cannot change the timed-out snapshot',async t=>{
    t.mock.timers.enable({apis:['setTimeout','setInterval','Date'],now:0});const f=quotaFixture(()=>Date.now());let finish!:(u:ProviderUsageSnapshot)=>void;
    try{f.setRead(()=>new Promise(r=>{finish=r;}));const pending=f.monitor.read('codex');let independent=false;await Promise.resolve().then(()=>{independent=true;});assert.equal(independent,true);
      t.mock.timers.tick(12000);assert.equal((await pending).state,'error');finish(f.snapshot());await flush();assert.equal(f.emitted.at(-1)?.state,'error');assert.equal(f.reads(),1);f.disconnect();t.mock.timers.tick(600000);await flush();assert.equal(f.reads(),1);
    }finally{f.monitor.dispose();t.mock.timers.reset();}
  });
});
