import {test} from 'node:test';import assert from 'node:assert/strict';
import {mkdtemp,rm} from 'node:fs/promises';import {tmpdir} from 'node:os';import {join} from 'node:path';
import {JsonStore,PersistenceError} from '@muse-code-desktop/persistence';import {PersonalStore,PERSONAL_BLANK,type PersonalData} from './store.js';
import {PersonalAgentRuntime} from './runtime.js';import {registerPersonal} from './ipc.js';
const tick=()=>new Promise<void>(r=>setImmediate(r));
async function fixture(){
 const dir=await mkdtemp(join(tmpdir(),'mux-p0-personal-'));const inner=new JsonStore<{version:1;data:PersonalData}>(join(dir,'personal.json'),{version:1,data:structuredClone(PERSONAL_BLANK)});
 const store=new PersonalStore(inner);const b=await store.createBot({requestId:'create',name:'Fixture',color:'azure',engine:{kind:'local'},permissionPolicy:'ask'});
 return {dir,inner,store,botId:b.detail.bot.id};
}
test('P0 interrupt is dispatched once before a blocked persistence write; late approvals and foreign turn IDs are fenced',async()=>{
 const f=await fixture();try{
 const {turn}=await f.store.beginTurn({botId:f.botId,text:'Fixture',clientRequestId:'send-1',source:'chat'});let interrupts=0,writeStarted=false,release!:()=>void;
 const original=f.inner.save.bind(f.inner);f.inner.save=async v=>{writeStarted=true;await new Promise<void>(r=>release=r);return original(v);};
 const runtime=new PersonalAgentRuntime({store:f.store,providers:{subscribe:()=>()=>{},cancel:async(s:string)=>{assert.equal(s,'owned');assert.equal(writeStarted,false);interrupts++;}} as any,local:null,localReady:async()=>({ok:false,reason:null}),projectPathFor:async()=>'',sandboxRoot:f.dir,emit:()=>{}});
 const controller=new AbortController();(runtime as any).live.set(f.botId,{turnId:turn.id,kind:'provider',controller,sessionId:'owned',localBindings:new Map(),delta:''});
 await runtime.cancel(f.botId,'foreign');assert.equal(interrupts,0);
 await Promise.all([runtime.cancel(f.botId,turn.id),runtime.cancel(f.botId,turn.id)]);assert.equal(interrupts,1);assert.equal(controller.signal.aborted,true);
 await assert.rejects(runtime.decide(f.botId,'old','approve'),/no longer active/);await tick();release();await (f.store as any).tail;(runtime as any).live.clear();f.inner.save=original;
 }finally{await tick();await rm(f.dir,{recursive:true,force:true});}
});
test('P0 Stop during Send admission prevents execution, retains one canonical ID row, and keeps another bot independent',async()=>{
 const f=await fixture();let release!:()=>void;try{
 const other=(await f.store.createBot({requestId:'other',name:'Other',color:'rose',engine:{kind:'local'},permissionPolicy:'ask'})).detail.bot;
 const original=f.inner.save.bind(f.inner);let block=true;f.inner.save=async v=>{if(block){block=false;await new Promise<void>(r=>release=r);}return original(v);};
 const handlers=new Map<string,Function>(),runs:string[]=[];
 const reg=registerPersonal({handle:(c:string,fn:Function)=>handlers.set(c,fn)} as any,{store:f.store,runtime:{isLive:()=>false,liveTurnId:()=>null,isStopping:()=>false,run:async(id:string)=>{runs.push(id);},cancel:async()=>{throw Error('unrelated cancellation');}} as any,scheduler:{} as any,providers:{subscribe:()=>()=>{},list:()=>[]} as any,localStatus:async()=>({ok:false,reason:'off'}),workspaces:async()=>[],connectors:async()=>[],emit:()=>{}});
 const send=handlers.get('personal:send')!(null,{botId:f.botId,text:'Pending',clientRequestId:'pending'});await tick();await tick();
 const stop=await handlers.get('personal:cancel')!(null,{botId:f.botId,clientRequestId:'pending'});assert.equal(stop.ok,true);assert.equal(runs.length,0);release();const result=await send;assert.equal(result.ok,true);
 const detail=await f.store.detail(f.botId);assert.equal(detail.turns[0].status,'cancelled');assert.equal(detail.messages[0].clientRequestId,'pending');
 const retry=await handlers.get('personal:send')!(null,{botId:f.botId,text:'Pending',clientRequestId:'pending'});assert.equal(retry.value.turnId,result.value.turnId);assert.equal((await f.store.detail(f.botId)).messages.length,1);assert.equal(runs.length,0);
 await assert.rejects(f.store.beginTurn({botId:other.id,text:'Pending',clientRequestId:'pending',source:'chat'}),/identity/);
 await handlers.get('personal:send')!(null,{botId:other.id,text:'Other',clientRequestId:'other-send'});assert.equal(runs.length,1);
 reg.dispose();
 }finally{release?.();await tick();await rm(f.dir,{recursive:true,force:true});}
});

test('P0 failed admission save preserves accepted Stop through retry and restart without replay',async()=>{
 const f=await fixture();let release!:()=>void;try{
 const original=f.inner.save.bind(f.inner);let fail=true;
 f.inner.save=async v=>{if(fail){fail=false;await new Promise<void>(r=>release=r);throw new PersistenceError('save','fixture','EPERM',new Error('injected'));}return original(v);};
 const handlers=new Map<string,Function>();let runs=0;
 const reg=registerPersonal({handle:(c:string,fn:Function)=>handlers.set(c,fn)} as any,{store:f.store,runtime:{isLive:()=>false,liveTurnId:()=>null,isStopping:()=>false,run:async()=>{runs++;},cancel:async()=>{throw Error('unexpected live cancel');}} as any,scheduler:{} as any,providers:{subscribe:()=>()=>{},list:()=>[]} as any,localStatus:async()=>({ok:false,reason:'off'}),workspaces:async()=>[],connectors:async()=>[],emit:()=>{}});
 const input={botId:f.botId,text:'Failed admission',clientRequestId:'failed-admission'};
 const sending=handlers.get('personal:send')!(null,input);await tick();await tick();
 assert.equal((await handlers.get('personal:cancel')!(null,{botId:f.botId,clientRequestId:input.clientRequestId})).ok,true);
 release();assert.equal((await sending).ok,false);
 assert.equal((await handlers.get('personal:send')!(null,input)).ok,true);
 assert.equal(runs,0);const detail=await f.store.detail(f.botId);assert.equal(detail.messages.length,1);assert.equal(detail.turns[0].status,'cancelled');
 const restarted=new PersonalStore(new JsonStore<{version:1;data:PersonalData}>(join(f.dir,'personal.json'),{version:1,data:structuredClone(PERSONAL_BLANK)}));
 assert.equal((await restarted.detail(f.botId)).turns[0].status,'cancelled');assert.equal((await restarted.detail(f.botId)).messages.length,1);reg.dispose();
 }finally{release?.();await tick();await rm(f.dir,{recursive:true,force:true});}
});

test('P0 failed cancellation write stays aborted and flush retries durability without another provider interrupt',async()=>{
 const f=await fixture();try{
 const {turn}=await f.store.beginTurn({botId:f.botId,text:'Failure',clientRequestId:'failure',source:'chat'});
 const original=f.inner.save.bind(f.inner);let fail=true,interrupts=0;
 f.inner.save=async v=>{if(fail)throw new PersistenceError('save','fixture','EPERM',new Error('injected'));return original(v);};
 const runtime=new PersonalAgentRuntime({store:f.store,providers:{subscribe:()=>()=>{},cancel:async()=>{interrupts++;}} as any,local:null,localReady:async()=>({ok:false,reason:null}),projectPathFor:async()=>'',sandboxRoot:f.dir,emit:()=>{}});
 const controller=new AbortController();(runtime as any).live.set(f.botId,{turnId:turn.id,kind:'provider',controller,sessionId:'owned',localBindings:new Map(),delta:''});
 await runtime.cancel(f.botId,turn.id);await (f.store as any).tail;
 assert.equal(controller.signal.aborted,true);assert.equal(f.store.persistenceState(),'failed');assert.equal(interrupts,1);
 await runtime.cancel(f.botId,turn.id);assert.equal(interrupts,1);
 fail=false;assert.equal(await f.store.flushIfLagging(),true);assert.equal(f.store.persistenceState(),'saved');
 (runtime as any).live.clear();
 }finally{await tick();await rm(f.dir,{recursive:true,force:true});}
});

test('P0 local usage persistence cannot hold terminal events or finishTurn',async()=>{
 const f=await fixture();let release!:()=>void;try{
 const {turn}=await f.store.beginTurn({botId:f.botId,text:'Local accounting',clientRequestId:'local-accounting',source:'chat'});
 const bot=(await f.store.detail(f.botId)).bot,events:string[]=[];let accountingStarted=false;
 f.store.appendUsage=async()=>{accountingStarted=true;assert.ok(events.includes('turn'));await new Promise<void>(r=>release=r);return undefined as any;};
 const runtime=new PersonalAgentRuntime({store:f.store,providers:{subscribe:()=>()=>{}} as any,local:null,localReady:async()=>({ok:false,reason:null}),projectPathFor:async()=>'',sandboxRoot:f.dir,emit:e=>{events.push(e.type);}});
 const controller=new AbortController();controller.abort();
 await (runtime as any).finishTurn(bot,turn,{controller,delta:'',localBindings:new Map()},{text:'late output must not appear',stopped:true,usage:{},providerSessionId:null,providerRunId:null});
 assert.equal(accountingStarted,true);assert.ok(events.includes('conversation'));assert.equal((await f.store.detail(f.botId)).turns[0].status,'cancelled');assert.equal((await f.store.detail(f.botId)).messages.length,1);
 }finally{release?.();await tick();await rm(f.dir,{recursive:true,force:true});}
});
