import {test} from 'node:test';
import assert from 'node:assert/strict';
import {HostService} from '../host-service.js';
import {MuseProvider} from './muse.js';
import type {AuthService} from '../auth-service.js';

function deferred<T>(){let resolve!:(value:T)=>void;const promise=new Promise<T>(r=>resolve=r);return{promise,resolve};}
function idleView(){return{opening:{verb:'session/resume',result:{session:{status:'idle',activeTurnId:null},pendingRequests:[],history:{mode:'inline',items:[],snapshot:null}}},pending:{size:0},fold:{current:true,pendingGap:undefined,activeTurnId:undefined,pendingApprovals:()=>[],pendingUserInputs:()=>[],turns:()=>[],items:{ephemeralSessionDiscarded:false,list:()=>[],isTerminalUnknown:()=>false}}};}
function fixture(){
  const host=new HostService(),raw=host as any;let closes=0,flow=false,logins=0;
  raw.status={state:'ready'};raw.client={close:async()=>{closes++;}};
  const auth={status:()=>({state:host.getStatus().state==='ready'?'authenticated':'signed-out',lastProven:true,detail:'Synthetic proof'}),isFlowActive:()=>flow,beginLogin:async()=>{logins++;return{started:true};}} as unknown as AuthService;
  const adapter=new MuseProvider(host,auth,async p=>p,'synthetic-ordinary');
  return{host,raw,adapter,counts:()=>({closes,logins}),flow:(v:boolean)=>flow=v};
}
test('explicit disconnect closes an unused ordinary host with zero, one, or multiple dormant sessions',async()=>{
  for(const count of [0,1,3]){
    const f=fixture();for(let i=0;i<count;i++)f.raw.sessions.set('local-'+i,{hostSessionId:'durable-'+i,session:idleView()});
    assert.equal(f.adapter.connection().state,'connected');await f.adapter.disconnect();
    assert.equal(f.counts().closes,1);assert.equal(f.host.getStatus().state,'stopped');assert.equal(f.raw.sessions.size,0);
    assert.equal(f.adapter.connection().state,'disconnected');assert.equal(f.adapter.connection().authentication,'unknown');
  }
});
test('resumed native work, queued commands, approval/input waits, incomplete or unknown views defer close',async()=>{
  const mutations:Array<(s:any)=>void>=[
    s=>s.opening.result.session.status='running',s=>s.opening.result.session.activeTurnId='turn',
    s=>s.opening.result.pendingRequests=[{kind:'approval'}],s=>s.opening.result.history.snapshot={state:{activeTurn:null,queuedTurns:[{}]}},
    s=>s.opening.result.history.mode='none',s=>s.opening.result.history.items=[{status:'inProgress'}],
    s=>s.opening.result.session.attention=['approval'],
    s=>s.pending.size=1,s=>s.fold.current=false,s=>s.fold.pendingGap={},s=>s.fold.activeTurnId='turn',
    s=>s.fold.pendingApprovals=()=>[{}],s=>s.fold.pendingUserInputs=()=>[{}],s=>s.fold.turns=()=>[{state:'running'}],
    s=>s.fold.items.list=()=>[{status:'inProgress'}],s=>s.fold.items.ephemeralSessionDiscarded=true,
    s=>{s.fold.items.list=()=>[{itemId:'unknown',status:'completed'}];s.fold.items.isTerminalUnknown=()=>true;},
    s=>delete s.opening,s=>delete s.fold,
  ];
  for(const mutate of mutations){const f=fixture(),session=idleView();mutate(session);f.raw.sessions.set('local',{hostSessionId:'durable',session});assert.equal(f.host.hasWork(),false);assert.equal(await f.host.stopIfIdle(),false);assert.equal(f.counts().closes,0);}
});
test('fresh starts and complete settled resume snapshots are eligible without inventing absent resume fields',async()=>{
  for(const kind of ['start','snapshot']){
    const f=fixture(),s:any=idleView();
    if(kind==='start'){s.opening.verb='session/start';delete s.opening.result.pendingRequests;delete s.opening.result.history;}
    else{s.opening.result.history={mode:'snapshot',items:null,snapshot:{state:{activeTurn:null,queuedTurns:[],pendingApprovals:[],pendingUserInputs:[],items:[]}}};}
    f.raw.sessions.set('local',{hostSessionId:'durable',session:s});assert.equal(await f.host.stopIfIdle(),true);assert.equal(f.counts().closes,1);
  }
});
test('all tracked native work and indeterminate lifecycle holders refuse idle close',async()=>{
  for(const key of ['hostTurns','sessionTurnLeases','startingTurns','recoveryStops','permissionChanges','inFlight','pendingApprovals','reviewing','earlyReviews']){
    const f=fixture(),holder=f.raw[key];if(holder instanceof Set)holder.add('synthetic');else holder.set('synthetic',{});
    assert.equal(f.host.hasWork(),true,key);assert.equal(await f.host.stopIfIdle(),false,key);assert.equal(f.counts().closes,0,key);
  }
  for(const state of ['skillsChanging','operations','starting']){
    const f=fixture();if(state==='starting')f.raw.status={state:'starting'};else f.raw[state]=state==='operations'?1:true;
    assert.equal(await f.host.stopIfIdle(),false,state);assert.equal(f.counts().closes,0,state);
  }
});
test('model and usage reads hold the ordinary close boundary until actual RPC settlement',async()=>{
  for(const kind of ['model','usage']){
    const f=fixture(),gate=deferred<any>();f.raw.connection={request:()=>gate.promise};
    f.raw.status.fingerprint='sha256:3ebfa82522616e8bef05585ee0c9c84263956b95fa991d45f5b05ed93e3ea9a3';
    if(kind==='usage')f.raw.usageObserver.read=()=>gate.promise;
    const work=kind==='model'?f.host.modelCatalog():f.host.subscriptionUsage();
    assert.equal(f.host.hasWork(),true);assert.equal(await f.host.stopIfIdle(),false);assert.equal(f.counts().closes,0);
    gate.resolve(kind==='model'?{models:[]}:undefined);await work;assert.equal(f.host.hasWork(),false);
    assert.equal(await f.host.stopIfIdle(),true);assert.equal(f.counts().closes,1);
  }
});
test('pending approval refresh is work and stale results cannot resurrect a cleared session',async()=>{
  const f=fixture(),gate=deferred<any>(),connection={request:()=>gate.promise};f.raw.connection=connection;
  f.raw.sessions.set('local',{hostSessionId:'durable',session:{}});
  const work=f.raw.refreshSessionApprovals('local');assert.equal(await f.host.stopIfIdle(),false);
  let applied=0;f.raw.onApprovalStage=()=>applied++;f.raw.sessions.delete('local');
  gate.resolve({approvals:[{}]});await work;assert.equal(applied,0);assert.equal(f.host.hasWork(),false);
});
test('close is single-flight and fences new reads or sends in the same event-loop turn',async()=>{
  const f=fixture(),gate=deferred<void>();f.raw.client.close=async()=>{await gate.promise;};
  const first=f.host.stop();assert.equal(f.host.stop(),first);assert.equal(f.host.hasWork(),true);
  await assert.rejects(f.host.modelCatalog(),/HOST_NOT_READY/);await assert.rejects(f.host.subscriptionUsage(),/HOST_NOT_READY/);
  await assert.rejects(f.host.openSession('D:/synthetic'),/HOST_NOT_READY/);await assert.rejects(f.host.sendTurn('local','synthetic',()=>{}),/HOST_NOT_READY/);
  gate.resolve();await first;assert.equal(f.host.hasWork(),false);assert.equal(f.host.getStatus().state,'stopped');
});
test('reconnect waits for disconnect close, keeps auth proof, and exposes honest stopped readiness',async()=>{
  const f=fixture(),gate=deferred<void>();f.raw.client.close=()=>gate.promise;
  const closing=f.adapter.disconnect();let connected=false;const waking=f.adapter.connect().then(c=>{connected=true;return c;});
  await new Promise(r=>setImmediate(r));assert.equal(connected,false);gate.resolve();await closing;
  const result=await waking;assert.equal(result.state,'attention');assert.equal(result.runtimeHealth,'stopped');assert.equal(f.counts().logins,0);
});
test('reentrant reconnect waits for close and a newer disconnect supersedes the waiting use intent',async()=>{
  const f=fixture(),gate=deferred<void>();f.raw.client.close=()=>gate.promise;
  let waiting:Promise<unknown>|undefined,observed=false,settled=false;
  f.adapter.subscribe(e=>{if(e.type==='connection'&&e.connection.state==='disconnected'&&!observed){observed=true;waiting=f.adapter.connect().then(()=>{settled=true;});}});
  const closing=f.adapter.disconnect();await new Promise(r=>setImmediate(r));assert.equal(settled,false);
  const newer=f.adapter.disconnect();gate.resolve();await Promise.all([closing,newer,waiting]);
  assert.equal(f.adapter.connection().state,'disconnected');assert.equal(f.counts().logins,0);
});
test('preparing Skills, active adapter turn, and auth flow cannot close the ordinary process',async()=>{
  for(const kind of ['preparing','turns','flow']){
    const f=fixture();if(kind==='flow')f.flow(true);else (f.adapter as any)[kind].set('synthetic',{});
    if(kind!=='flow')assert.equal(f.adapter.hasWork(),true);await f.adapter.disconnect();assert.equal(f.counts().closes,0);
  }
});
test('disconnect invalidates pending quota results, and never invents fresh quota while disconnected',async()=>{
  const f=fixture(),gate=deferred<any>();f.raw.status.fingerprint='sha256:3ebfa82522616e8bef05585ee0c9c84263956b95fa991d45f5b05ed93e3ea9a3';
  f.raw.connection={};f.raw.usageObserver.read=()=>gate.promise;
  const reading=f.adapter.usage();await f.adapter.disconnect();assert.equal(f.counts().closes,0);
  gate.resolve(undefined);await assert.rejects(reading,/stale-binding/);
  const unavailable=await f.adapter.usage();assert.equal(unavailable.state,'unavailable');assert.equal(unavailable.buckets.length,0);assert.equal(unavailable.unavailableReason,'disconnected');
});
