import {test} from 'node:test';
import assert from 'node:assert/strict';
import {HostService} from './host-service.js';
import {MuseProvider} from './providers/muse.js';
import type {AuthService} from './auth-service.js';
function view(id:string){return{sessionId:id,opening:{verb:'session/resume',result:{session:{sessionId:id,status:'idle',activeTurnId:null,path:'D:/synthetic/session',workspaceRoot:'D:/synthetic',modelId:'synthetic-model',providerId:'echo',approvalMode:{mode:'onRequest'}},pendingRequests:[],history:{mode:'inline',items:[],snapshot:null}}},pending:{size:0},fold:{current:true,pendingGap:undefined,activeTurnId:undefined,pendingApprovals:()=>[],pendingUserInputs:()=>[],turns:()=>[],turn:()=>undefined,sessionState:{get:()=>undefined},items:{ephemeralSessionDiscarded:false,list:()=>[],isTerminalUnknown:()=>false}},onApprovalError:()=>{}};}
function fixture(){const host=new HostService(),h=host as any;let closes=0,starts=0,allowed=true,busy=false,fail=false,delay:Promise<void>|undefined;
 h.status={state:'ready'};h.lastConfig={exe:'synthetic',args:[],museHome:'',workspace:'D:/synthetic'};h.spawned={initializeResult:{sessionDurability:'durable'}};h.client={close:async()=>{closes++;await delay;}};
 h.modelCatalogCore=async()=>({models:[],effectiveModelId:'synthetic-model'});h.refreshSessionApprovalsCore=async()=>{};
 h.start=async()=>{starts++;h.status={state:'ready'};h.connection={};h.client={close:async()=>{closes++;},resumeSession:async({sessionId:id}:{sessionId:string})=>{if(fail)throw Error('RESTORE_FAILED');return view(id);}};return h.status;};
 for(const id of ['a','b'])h.sessions.set(id,{session:view('durable-'+id),hostSessionId:'durable-'+id,lastTurn:null,requestedPermission:'ask'});
 host.configureAutoSleep(1,()=>allowed,()=>busy);
 return{host,h,counts:()=>({closes,starts}),allowed:(v:boolean)=>{allowed=v;},busy:(v:boolean)=>{busy=v;},fail:(v:boolean)=>{fail=v;},delay:(p:Promise<void>)=>{delay=p;}};
}
test('automatic park drops SDK sessions, preserves durable authority and restores two original handles once',async()=>{const f=fixture(),a=f.host.nativeSessionIdentity('a'),b=f.host.nativeSessionIdentity('b');assert.equal(f.h.canAutoSleep(),true);await f.h.suspend();assert.equal(f.host.getStatus().state,'stopped');assert.equal(f.host.transportState(),'suspended');assert.equal(f.h.sessions.size,0);assert.deepEqual(f.host.nativeSessionIdentity('a'),a);await Promise.all([f.host.awake(),f.host.awake(),f.host.awake()]);assert.equal(f.counts().starts,1);assert.equal(f.h.sessions.size,2);assert.deepEqual(f.host.nativeSessionIdentity('a'),a);assert.deepEqual(f.host.nativeSessionIdentity('b'),b);assert.equal(f.host.transportState(),'active');f.host.disposeAutoSleep();});
test('fresh input racing pending graceful close waits, then single-flight restores',async()=>{const f=fixture();let settle!:()=>void;f.delay(new Promise(r=>{settle=r;}));const close=f.h.suspend();const waking=[f.host.awake(),f.host.awake()];assert.equal(f.counts().starts,0);settle();await close;await Promise.all(waking);assert.equal(f.counts().starts,1);f.host.disposeAutoSleep();});
test('Disconnect or account revocation wins pending close; no resurrection',async()=>{const f=fixture();let settle!:()=>void;f.delay(new Promise(r=>{settle=r;}));const close=f.h.suspend();const wake=f.host.awake();f.allowed(false);const stop=f.host.stop();settle();await close;await assert.rejects(wake,/CANCELLED/);await stop;assert.equal(f.counts().starts,0);assert.equal(f.h.parked.size,0);f.host.disposeAutoSleep();});
test('failed resume retains both durable mappings; one explicit demand retries without replay',async()=>{const f=fixture();const a=f.host.nativeSessionIdentity('a');await f.h.suspend();f.fail(true);await assert.rejects(f.host.awake(),/RESTORE_FAILED/);assert.equal(f.host.transportState(),'error');assert.equal(f.h.parked.size,2);assert.deepEqual(f.host.nativeSessionIdentity('a'),a);assert.equal(f.counts().starts,1);f.fail(false);await f.host.awake();assert.equal(f.counts().starts,2);assert.deepEqual(f.host.nativeSessionIdentity('a'),a);f.host.disposeAutoSleep();});
test('unknown durability, missing restore context, shared work, approvals and every holder veto automatic sleep',()=>{for(const mutation of [(f:any)=>f.busy(true),(f:any)=>f.allowed(false),(f:any)=>f.h.spawned.initializeResult.sessionDurability='ephemeral',(f:any)=>f.h.sessions.get('a').session.opening.result.session.path='',(f:any)=>f.h.sessions.get('a').session.fold.current=false,...['hostTurns','sessionTurnLeases','startingTurns','recoveryStops','permissionChanges','inFlight','pendingApprovals','reviewing','earlyReviews'].map(key=>(f:any)=>{const x=f.h[key];x instanceof Set?x.add('work'):x.set('work',{});})]){const f=fixture();mutation(f);assert.equal(f.h.canAutoSleep(),false);assert.equal(f.counts().closes,0);f.host.disposeAutoSleep();}});
test('no render/read wake, truthful provider state and stable generation while suspended; explicit disconnect invalidates',async()=>{const f=fixture(),auth={status:()=>({state:f.host.getStatus().state==='ready'?'authenticated':'signed-out',lastProven:true}),isFlowActive:()=>false}as unknown as AuthService;const p=new MuseProvider(f.host,auth,async s=>s);const before=p.connection();await f.h.suspend();const after=p.connection();assert.equal(after.state,'connected');assert.equal(after.runtimeHealth,'suspended');assert.equal(after.generation,before.generation);assert.equal(after.accountId,before.accountId);await p.models();const usage=await p.usage();assert.equal(usage.buckets.length,0);assert.equal(f.counts().starts,0);await p.disconnect();assert.equal(p.connection().state,'disconnected');assert.notEqual(p.connection().generation,before.generation);await p.dispose();});
test('restore rejects changed durable identity, workspace, provider, model or permission',async()=>{
 for(const [key,value] of Object.entries({sessionId:'foreign',workspaceRoot:'D:/foreign',providerId:'foreign',modelId:'foreign',approvalMode:{mode:'allowAll'}})){
  const f=fixture();await f.h.suspend();const start=f.h.start;f.h.start=async()=>{const result=await start();f.h.client.resumeSession=async({sessionId}:{sessionId:string})=>{const s=view(sessionId);(s.opening.result.session as any)[key]=value;if(key==='sessionId')s.sessionId=value as string;return s;};return result;};
  await assert.rejects(f.host.awake(),/CONTEXT_MISMATCH/);assert.equal(f.host.transportState(),'error');assert.equal(f.h.parked.size,2);f.host.disposeAutoSleep();
 }
});
test('unknown restore approval read fails closed instead of treating it as an empty set',async()=>{
 const h=new HostService() as any;h.sessions.set('local',{hostSessionId:'durable',session:view('durable')});
 for(const reply of [null,{}, {approvals:'unknown'}]){h.connection={request:async()=>reply};await assert.rejects(h.refreshSessionApprovalsCore('local',true),/APPROVALS_UNAVAILABLE/);}
 h.connection={request:async()=>{throw Error('UNAVAILABLE');}};await assert.rejects(h.refreshSessionApprovalsCore('local',true),/UNAVAILABLE/);
 h.connection={request:async()=>({approvals:[]})};await h.refreshSessionApprovalsCore('local',true);h.disposeAutoSleep();
});
test('quiescence rejects native tool, MCP, input, history and unknown state; verified historical terminal turn is safe',()=>{
 for(const mutate of [(s:any)=>s.pending.size=1,(s:any)=>s.fold.pendingApprovals=()=>[{}],(s:any)=>s.fold.pendingUserInputs=()=>[{}],(s:any)=>s.fold.activeTurnId='live',(s:any)=>s.fold.turns=()=>[{state:'running'}],(s:any)=>s.fold.items.list=()=>[{status:'inProgress'}],(s:any)=>{s.fold.items.list=()=>[{itemId:'unknown'}];s.fold.items.isTerminalUnknown=()=>true;},(s:any)=>s.opening.result.pendingRequests=[{}],(s:any)=>s.opening.result.history={mode:'snapshot',snapshot:null}]){
  const f=fixture();mutate(f.h.sessions.get('b').session);assert.equal(f.h.canAutoSleep(),false);f.host.disposeAutoSleep();
 }
 const f=fixture(),s=f.h.sessions.get('a').session;s.opening.result.session.status='running';s.opening.result.session.activeTurnId='old';s.fold.turn=()=>({state:'settled',terminal:'completed'});assert.equal(f.h.canAutoSleep(),true);s.fold.turn=()=>({state:'settled',terminal:'unknown'});assert.equal(f.h.canAutoSleep(),false);f.host.disposeAutoSleep();
});
test('metadata-only model restore uses current native identity and never invents catalog choices',async()=>{
 const h=new HostService() as any;h.status={state:'ready',museVersion:'1.4.9'};h.sessions.set('local',{hostSessionId:'durable',session:view('durable')});const methods:any[]=[];let native:any={...view('durable').opening.result.session};
 h.connection={request:async(method:string,args:any)=>{methods.push({method,args});return method==='model/list'?{models:[],providerId:'echo'}:{session:native};}};
 let r=await h.modelCatalog('local');assert.equal(r.effectiveModelId,'synthetic-model');assert.deepEqual(r.models,[]);assert.deepEqual(methods[1],{method:'session/read',args:{sessionId:'durable',excludeItems:true}});
 for(const [key,value]of Object.entries({sessionId:'foreign',workspaceRoot:'D:/foreign',providerId:'foreign'})){native={...view('durable').opening.result.session,[key]:value};await assert.rejects(h.modelCatalog('local'),/IDENTITY_MISMATCH/);}
 native={...view('durable').opening.result.session,modelId:null};r=await h.modelCatalog('local');assert.equal(r.effectiveModelId,null);assert.deepEqual(r.models,[]);h.disposeAutoSleep();
});
test('Stop while Send awaits wake prevents dispatch; duplicate sends cannot overwrite its cancellation',async()=>{
 const f=fixture();await f.h.suspend();let ready!:()=>void;const gate=new Promise<void>(r=>{ready=r;}),start=f.h.start;f.h.start=async()=>{await gate;return start();};
 let sends=0;f.h.sendTurnCore=async()=>{sends++;return{text:'unexpected',turnId:'unexpected',stopped:false};};
 const pending=f.host.sendTurn('a','synthetic',()=>{});await assert.rejects(f.host.sendTurn('a','duplicate',()=>{}),/HOST_BUSY/);f.host.stopTurn('a');ready();assert.equal((await pending).stopped,true);assert.equal(sends,0);assert.equal(f.h.wakingSends.size,0);f.host.disposeAutoSleep();
});
test('full Quit invalidates suspended demand permanently; Never alone does not wake it',async()=>{
 const f=fixture();await f.h.suspend();f.host.configureAutoSleep('never');assert.equal(f.counts().starts,0);f.host.disposeAutoSleep();await assert.rejects(f.host.awake(),/CANCELLED/);assert.equal(f.counts().starts,0);
});
test('unexpected public transport close is unavailable, expected park and stale old close are ignored',async()=>{
 for(const kind of ['unexpected','expected','stale']){
  const h=new HostService() as any;let close!:()=>void;const c={closed:new Promise<void>(r=>{close=r;})};h.connection=c;h.status={state:'ready'};h.observeConnectionExit(c);
  if(kind==='expected')h.stopping=Promise.resolve();if(kind==='stale')h.connection={};close();await Promise.resolve();
  assert.equal(h.getStatus().state,kind==='unexpected'?'failed':'ready');assert.equal(h.transportState(),'active');h.disposeAutoSleep();
 }
});
