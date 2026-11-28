import {fixtureRunIdentity} from './run-identity.fixture.js';
import {RunIdentityStore} from '../../../../../packages/run-identity/src/index.mjs';
import {describe,it} from 'node:test';
import assert from 'node:assert/strict';
import {mkdtempSync,rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {blankRegistry,addProject,updateConversation} from '@muse-code-desktop/domain/projects';
import {ProviderCoordinator,ProviderFault} from './core.js';
import {ProviderConversations} from './conversations.js';
import {CodexProvider} from './codex.js';
import {CopilotProvider} from './copilot.js';
import {FixturePeer,flush} from './fixtures.js';
import {officialCodexConfig} from './codex-config.fixture.js';
import {secureIpc} from './secure-ipc.js';
const deferred=<T>()=>{let resolve!:(v:T)=>void;const promise=new Promise<T>(a=>resolve=a);return {promise,resolve};};
function native(id:'codex'|'copilot'){
  const peer=new FixturePeer();let current='a',sequence=0;
  peer.handlers.set('initialize',()=>({userAgent:'muxcode/0.158.0 (Windows; x86_64) (muxcode; 0.1.0)',codexHome:'C:/synthetic',platformFamily:'windows',platformOs:'windows'}));
  peer.handlers.set('config/read',()=>({config:structuredClone(officialCodexConfig)}));
  peer.handlers.set('account/read',()=>({account:{type:'chatgpt',email:'synthetic@example.test'}}));
  peer.handlers.set('connect',()=>({ok:true,version:'1.0.83',protocolVersion:3}));
  peer.handlers.set('auth.getStatus',()=>({isAuthenticated:true,authType:'user',host:'https://github.com',login:'synthetic'}));
  peer.handlers.set('models.list',()=>({models:['a','b','c'].map(id=>({id,name:id}))}));
  peer.handlers.set('model/list',()=>({data:['a','b','c'].map(id=>({id,model:id,displayName:id,inputModalities:['text','image']})),nextCursor:null}));
  peer.handlers.set('thread/start',p=>({thread:{id:'thread-'+(++sequence)},model:p.model,modelProvider:'openai'}));
  peer.handlers.set('thread/unsubscribe',()=>({status:'unsubscribed'}));
  peer.handlers.set('turn/start',()=>({turn:{id:'turn'}}));
  peer.handlers.set('turn/interrupt',()=>({}));
  peer.handlers.set('session.create',p=>{current=p.model;return {sessionId:p.sessionId};});
  peer.handlers.set('session.model.getCurrent',()=>({modelId:current}));
  peer.handlers.set('session.model.switchTo',p=>{current=p.modelId;return {modelId:current};});
  peer.handlers.set('session.metadata.activity',()=>({hasActiveWork:false,abortable:false}));
  peer.handlers.set('session.queue.pendingItems',()=>({items:[],steeringMessages:[]}));
  peer.handlers.set('session.detach',()=>({success:true}));
  peer.handlers.set('session.send',()=>({messageId:'message'}));
  peer.handlers.set('session.abort',()=>({success:true}));
  const adapter=id==='codex'?new CodexProvider(async()=>peer):new CopilotProvider(async()=>peer);
  return {peer,adapter};
}
it('idle completion notification follows coordinator model and turn holder release',async(t)=>{
 const f=native('codex'),c=new ProviderCoordinator(fixtureRunIdentity(t)),busyAtBoundary:boolean[]=[];c.register(f.adapter);
 (f.adapter as any).workSettled=()=>busyAtBoundary.push(c.hasWork('codex'));
 try{await f.adapter.inspect();const b=await c.create('codex','C:/synthetic','a');await c.selectModel(b.sessionId,'b');
 const work=c.send(b.sessionId,{text:'synthetic boundary'});await flush();f.peer.event('turn/completed',{threadId:b.runtimeSessionId,turn:{id:'turn',status:'completed'}});await work;
 assert.deepEqual(busyAtBoundary,[false,false]);}finally{await c.dispose();}
});
describe('same-provider model switching through production adapters and conversation owner',()=>{
  for(const id of ['codex','copilot'] as const)it(`${id} A-B-C keeps visible ID, native ID, history, draft, attachments and next-turn model`,async()=>{
    const dir=mkdtempSync(join(tmpdir(),'mux-model-')),f=native(id),coordinator=new ProviderCoordinator(new RunIdentityStore(join(dir,'run-identity')));coordinator.register(f.adapter);
    let reg=addProject(blankRegistry(),dir,'Synthetic').registry;const svc=new ProviderConversations(coordinator,async()=>reg,async r=>{reg=r;},()=>({})as any);
    try{
      await f.adapter.inspect();const catalog=await f.adapter.models(),conversation=await svc.create(reg.projects[0]!.id,catalog[0]!);const b=await svc.open(conversation.id);
      reg=updateConversation(reg,conversation.id,{messages:[{role:'user',text:'existing history',state:'completed',at:new Date().toISOString()}],attachments:['owned-chip']});reg={...reg,drafts:{[conversation.id]:'unsent draft'}};
      // Engine-advertised rows only: the codex catalog also carries the
      // injected GPT-6 new-selection set, which is not part of this cycle.
      for(const m of catalog.filter(m=>['a','b','c'].includes(m.modelId)).slice(1)){const next=await svc.selectModel(conversation.id,b.sessionId,m);assert.equal(next.conversation.id,conversation.id);assert.equal(next.binding.sessionId,b.sessionId);assert.equal(next.binding.runtimeSessionId,b.runtimeSessionId);assert.equal(next.binding.modelId,m.modelId);assert.equal(reg.conversations.length,1);assert.equal(reg.conversations[0]!.messages[0]!.text,'existing history');assert.deepEqual(reg.conversations[0]!.attachments,['owned-chip']);assert.equal(reg.drafts[conversation.id],'unsent draft');}
      assert.equal(f.peer.calls.filter(x=>['thread/start','session.create'].includes(x.method)).length,1);
      assert.equal(f.peer.calls.filter(x=>['turn/start','session.send'].includes(x.method)).length,0);
      assert.equal(await f.adapter.context(b.runtimeSessionId),null);
      const work=coordinator.send(b.sessionId,{text:'explicit synthetic user turn'});await flush();
      if(id==='codex'){const turn=f.peer.calls.find(x=>x.method==='turn/start')!;assert.equal(turn.params.model,'c');assert.equal(turn.params.threadId,b.runtimeSessionId);f.peer.event('turn/completed',{threadId:b.runtimeSessionId,turn:{id:'turn',status:'completed'}});}
      else{assert.equal((await f.peer.call('session.model.getCurrent')).modelId,'c');f.peer.event('session.event',{sessionId:b.runtimeSessionId,event:{id:'root',parentId:null,type:'user.message',data:{messageId:'message'}}});f.peer.event('session.event',{sessionId:b.runtimeSessionId,event:{id:'idle',parentId:'root',type:'session.idle',data:{}}});}
      await work;
    }finally{await coordinator.dispose();rmSync(dir,{recursive:true,force:true});}
  });
  for(const mode of ['deferred','persistence','lost-reply','lost-readback'])it(`Copilot ${mode} fences uncertain native state and blocks later dispatch`,async()=>{
    const f=native('copilot'),c=new ProviderCoordinator();c.register(f.adapter);try{await f.adapter.inspect();const b=await c.create('copilot','C:/synthetic','a');f.peer.handlers.set('session.model.switchTo',()=>{if(mode==='lost-reply')throw Error('opaque');return {modelId:'b',...(mode==='deferred'?{deferred:true}:mode==='persistence'?{persistenceError:'opaque'}:{})};});if(mode==='lost-readback')f.peer.handlers.set('session.model.getCurrent',()=>{throw Error('opaque');});await assert.rejects(c.selectModel(b.sessionId,'b'),/Reopen this conversation/);assert.throws(()=>c.binding(b.sessionId));await assert.rejects(c.send(b.sessionId,{text:'must never dispatch'}));assert.equal(f.peer.calls.some(x=>x.method==='session.send'),false);assert.equal(f.peer.calls.at(-1)!.method,'session.detach');}finally{await c.dispose();}
  });
  it('Copilot compaction confirmation retains old model without decision, turn or new session',async()=>{
    const f=native('copilot');try{await f.adapter.inspect();const b=await f.adapter.create('C:/synthetic','a');f.peer.handlers.set('session.model.switchTo',()=>({confirmation:{kind:'compaction'},modelId:'a'}));await assert.rejects(f.adapter.selectModel(b.id,'b'),/current model is retained/);const call=f.peer.calls.find(x=>x.method==='session.model.switchTo')!;assert.deepEqual(call.params,{sessionId:b.id,modelId:'b',requireAvailable:true,runCompactionPreflight:true});assert.equal(f.peer.calls.some(x=>/send|compact/.test(x.method)),false);assert.equal(await f.adapter.selectModel(b.id,'a'),'a');}finally{await f.adapter.dispose();}
  });
  it('model persistence lease blocks Send, release and disconnect until committed',async()=>{
    const f=native('codex'),c=new ProviderCoordinator();c.register(f.adapter);try{await f.adapter.inspect();const b=await c.create('codex','C:/synthetic','a'),save=deferred<void>();const work=c.selectModel(b.sessionId,'b',()=>save.promise);await flush();await assert.rejects(c.send(b.sessionId,{text:'blocked'}),/busy/);await assert.rejects(c.release(b.sessionId),/busy/);await assert.rejects(c.disconnect('codex'),/Stop/);save.resolve();assert.equal((await work).modelId,'b');assert.equal(f.peer.calls.some(x=>x.method==='turn/start'),false);}finally{await c.dispose();}
  });
  it('failed persistence rolls back the adapter selection',async()=>{
    const f=native('codex'),c=new ProviderCoordinator();c.register(f.adapter);try{await f.adapter.inspect();const b=await c.create('codex','C:/synthetic','a');await assert.rejects(c.selectModel(b.sessionId,'b',async()=>{throw Error('synthetic disk failure');}));assert.equal(c.binding(b.sessionId).modelId,'a');assert.equal(await f.adapter.selectModel(b.runtimeSessionId,'a'),'a');}finally{await c.dispose();}
  });
  it('registry model commit and draft update share one complete transaction queue',async()=>{
    const handlers=new Map<string,Function>(),ipc=secureIpc({handle:(id:string,fn:Function)=>handlers.set(id,fn)}as any,()=>true);let reg={model:'a',draft:'old'};const gate=deferred<void>();
    ipc.handle('provider:conversationModel',async()=>{const before={...reg};await gate.promise;reg={...before,model:'b'};});ipc.handle('conv:update',async()=>{reg={...reg,draft:'new'};});
    const model=handlers.get('provider:conversationModel')!({});await flush();const draft=handlers.get('conv:update')!({});gate.resolve();await Promise.all([model,draft]);assert.deepEqual(reg,{model:'b',draft:'new'});
  });
  it('GitHub catalog refresh failure preserves active events and original Stop ownership',async(t)=>{
    const f=native('copilot'),c=new ProviderCoordinator(fixtureRunIdentity(t)),events:any[]=[];c.register(f.adapter);c.subscribe(e=>events.push(e));
    try{await f.adapter.inspect();const b=await c.create('copilot','C:/synthetic','a'),work=c.send(b.sessionId,{text:'explicit synthetic held turn'});await flush();f.peer.handlers.set('models.list',()=>{throw new ProviderFault('transport');});await assert.rejects(f.adapter.models());assert.equal(c.binding(b.sessionId).sessionId,b.sessionId);assert.equal(f.adapter.connection().catalogState,'unavailable');assert.equal(f.adapter.connection().authentication,'signed-in');await f.adapter.inspect();assert.equal(f.adapter.connection().state,'connected');await assert.rejects(c.selectModel(b.sessionId,'b'),/busy/);await c.cancel(b.sessionId);assert.ok(f.peer.calls.some(x=>x.method==='session.abort'&&x.params.sessionId===b.runtimeSessionId));f.peer.event('session.event',{sessionId:b.runtimeSessionId,event:{id:'root',parentId:null,type:'user.message',data:{messageId:'message'}}});f.peer.event('session.event',{sessionId:b.runtimeSessionId,event:{id:'idle',parentId:'root',type:'session.idle',data:{}}});await work;assert.ok(events.some(e=>e.type==='completed'&&e.binding.sessionId===b.sessionId));}finally{await c.dispose();}
  });
  it('image preflight cannot validate old A and then send under changed B',async()=>{
    const dir=mkdtempSync(join(tmpdir(),'mux-model-image-')),f=native('codex'),coordinator=new ProviderCoordinator();coordinator.register(f.adapter);
    let reg=addProject(blankRegistry(),dir).registry;const svc=new ProviderConversations(coordinator,async()=>reg,async r=>{reg=r;},()=>({hold:()=>()=>{},stat:()=>({id:'chip',ownerId:reg.conversations[0]!.id,kind:'image',status:'ready',sizeBytes:1,mediaType:'image/png'}),dispatchBytes:()=>Buffer.from('x')})as any);
    try{await f.adapter.inspect();const models=await f.adapter.models(),conversation=await svc.create(reg.projects[0]!.id,models[0]!),b=await svc.open(conversation.id);reg=updateConversation(reg,conversation.id,{attachments:['chip']});const gate=deferred<any>();f.peer.handlers.set('model/list',()=>gate.promise);const send=svc.send(conversation.id,b.sessionId,'00000000-0000-0000-0000-000000000000','image',['chip']);await flush();await coordinator.selectModel(b.sessionId,'b');gate.resolve({data:[{id:'a',model:'a',displayName:'A',inputModalities:['text','image']}],nextCursor:null});await assert.rejects(send,/model changed/);assert.equal(f.peer.calls.some(c=>c.method==='turn/start'),false);}finally{await coordinator.dispose();rmSync(dir,{recursive:true,force:true});}
  });
});
