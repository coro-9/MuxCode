import {test} from 'node:test';
import assert from 'node:assert/strict';
import {HostService} from './host-service.js';
import {MuseProvider} from './providers/muse.js';
import {ProviderCoordinator} from './providers/core.js';
import {MuseTurnInterrupted} from './muse-interrupted.js';
import {sessionErrorInfo} from '@muse-code-desktop/shared-contracts';
const flush=()=>new Promise<void>(r=>setImmediate(r));
function provider(host:HostService){const h=host as any;return new MuseProvider(host,{status:()=>({state:h.status.state==='ready'?'authenticated':'failed',lastProven:true}),isFlowActive:()=>false,cancelLogin:()=>{}} as any,async p=>p);}
for(const boundary of ['turn/interrupt','approval/listPending','task/stop','session/read'])test('F-01 N1: stale reconciliation at '+boundary+' retires only its exact lease',async()=>{
 const host=new HostService(),h=host as any;let release!:(v:any)=>void;
 const response=(m:string)=>m==='approval/listPending'?{approvals:[{turnId:'turn-A',taskId:'task-A'}]}:{session:{status:'idle',activeTurnId:null},pendingRequests:[]};
 const call=(m:string)=>m===boundary?new Promise(r=>release=r):Promise.resolve(response(m));
 const old={command:call,request:call};h.connection=old;h.status={state:'ready'};h.interruptedNativeTurns.set('A',new Set(['turn-A']));
 const work=h.retireInterruptedNativeWork({sessionId:'A'},old);await flush();assert.equal(h.loadedInterruptedSessions.size,1);
 const newer={};h.connection=newer;const own={connection:newer,token:Symbol()};h.loadedInterruptedSessions.set('B',own);
 release(response(boundary));await assert.rejects(work,MuseTurnInterrupted);assert.equal(h.loadedInterruptedSessions.has('A'),false);assert.equal(h.loadedInterruptedSessions.get('B'),own);assert.equal(host.hasWork(),true);
 h.loadedInterruptedSessions.delete('B');assert.equal(host.hasWork(),false);host.disposeAutoSleep();
});
test('F-01 N2: second owned EOF retires its loaded lease and public Reconnect prepares once',async()=>{
 const host=new HostService(),h=host as any;let eof!:()=>void;const conn={closed:new Promise<void>(r=>eof=r)};h.connection=conn;h.status={state:'ready'};h.loadedInterruptedSessions.set('A',{connection:conn,token:Symbol()});h.interruptedNativeTurns.set('A',new Set(['T']));h.observeConnectionExit(conn);
 eof();await flush();assert.equal(host.getStatus().state,'failed');assert.equal(host.hasWork(),false);assert.equal(h.loadedInterruptedSessions.size,0);assert.equal(h.interruptedNativeTurns.get('A').has('T'),true);
 const p=provider(host),c=new ProviderCoordinator();c.register(p);let starts=0;p.configureRuntimePreparation(async()=>{starts++;h.status={state:'ready'};return h.status;});assert.equal((await c.connect('muse')).state,'connected');assert.equal(starts,1);await c.dispose();host.disposeAutoSleep();
});
test('F-02 N3: public Stop retries orphan drain after tracked work settles, exactly once',async()=>{
 const host=new HostService(),h=host as any;let closes=0;h.connection={};h.status={state:'ready'};h.client={close:async()=>{closes++;}};h.loadedInterruptedSessions.set('A',{connection:h.connection,token:Symbol()});h.operations=1;
 const p=provider(host),c=new ProviderCoordinator();c.register(p);setTimeout(()=>h.operations=0,80);const start=Date.now();await c.stopAndDisconnect('muse',false);assert.ok(Date.now()-start<2000);assert.equal(closes,1);assert.equal(host.hasWork(),false);assert.equal(p.connection().state,'disconnected');await c.dispose();host.disposeAutoSleep();
});
test('F-02 N3 negative: another real lease prevents orphan close',async()=>{
 const host=new HostService(),h=host as any;let closes=0;h.connection={};h.status={state:'ready'};h.client={close:async()=>closes++};h.loadedInterruptedSessions.set('A',{connection:h.connection,token:Symbol()});h.sessionTurnLeases.set('B',Symbol());
 await provider(host).drainStoppedWork();assert.equal(closes,0);assert.equal(host.hasWork(),true);h.sessionTurnLeases.clear();host.disposeAutoSleep();
});
for(const proof of ['fold','reviewing','none'])test('F-03 N4: admission EOF '+proof+' evidence is exact, never speculative',async()=>{
 const host=new HostService(),h=host as any;let eof!:()=>void;h.connection={closed:new Promise<void>(r=>eof=r)};h.status={state:'ready'};h.sessions.set('A',{hostSessionId:'durable-A',session:{fold:proof==='fold'?{activeTurnId:'early',turns:()=>[{turnId:'early',state:'running'}]}:undefined,sendUserTurn:()=>new Promise(()=>{})}});h.observeConnectionExit(h.connection);
 const send=host.sendTurn('A','synthetic',()=>{});await flush();if(proof==='reviewing')h.onApprovalReviewing('A',{sessionId:'durable-A',turnId:'early',approvalId:'approval'});eof();await assert.rejects(send,MuseTurnInterrupted);
 assert.equal(h.interruptedNativeTurns.get('durable-A')?.has('early')??false,proof!=='none');assert.equal(host.hasWork(),false);host.disposeAutoSleep();
});
for(const action of ['disconnect','stop','cancel'])test('F-04 N5: public '+action+' cancels held prepare and rejects late activation',async()=>{
 const host=new HostService(),h=host as any;h.status={state:'failed'};const p=provider(host),c=new ProviderCoordinator();c.register(p);let release!:()=>void,closed=0;
 p.configureRuntimePreparation(async()=>{h.status={state:'starting'};h.startOwner=1;h.pendingHandshake={attempt:1,handshake:{close:async()=>{closed++;}}};await new Promise<void>(r=>release=r);return{state:'ready'};});
 const work=c.connect('muse');await flush();if(action==='disconnect')await c.disconnect('muse');else if(action==='stop')await c.stopAndDisconnect('muse',false);else await c.cancelConnect('muse');release();const result=await work;assert.notEqual(result.state,'connected');assert.equal(host.getStatus().state,'stopped');assert.equal(closed,1);assert.equal(c.hasWork('muse'),false);h.pendingHandshake=null;await c.dispose();host.disposeAutoSleep();
});
test('F-05 restart: authoritative pending readback seeds suppression before session adoption',async()=>{
 const host=new HostService(),h=host as any,calls:string[]=[];h.status={state:'ready'};h.connection={request:async(m:string)=>{calls.push(m);return{approvals:[{sessionId:'durable-A',turnId:'orphan'}]};}};
 h.client={resumeSession:async()=>({sessionId:'durable-A',opening:{verb:'session/resume',result:{session:{status:'idle',activeTurnId:null},pendingRequests:[{kind:'approval',approvalId:'old'}]}}})};
 h.retireInterruptedNativeWork=async()=>{assert.equal(h.interruptedNativeTurns.get('durable-A').has('orphan'),true);assert.equal(h.sessions.size,0);throw Error('HOST_INTERRUPTED_WORK_PENDING');};
 await assert.rejects(host.resumeSession('durable-A'),/HOST_INTERRUPTED_WORK_PENDING/);assert.deepEqual(calls,['approval/listPending']);assert.equal(h.sessions.size,0);host.disposeAutoSleep();
});
test('F-05 UX: full actionable recovery copy is separate from raw bounded exceptions',()=>{const info=sessionErrorInfo('HOST_INTERRUPTED_WORK_PENDING');assert.match(info.action,/Stop and disconnect, then Reconnect\. History and draft are retained\./);assert.equal(info.retryable,false);});
test('F-05 restart: failed pending readback retains the exact live unknown-work barrier',async()=>{
 const host=new HostService(),h=host as any;h.status={state:'ready'};h.connection={request:async()=>{throw Error('native read unavailable');}};
 h.client={resumeSession:async()=>({sessionId:'durable-A',opening:{verb:'session/resume',result:{session:{status:'idle',activeTurnId:null},pendingRequests:[{kind:'approval',approvalId:'old'}]}}})};
 await assert.rejects(host.resumeSession('durable-A'));assert.equal(h.sessions.size,0);assert.equal(host.hasWork(),true);assert.equal(h.loadedInterruptedSessions.get('durable-A').connection,h.connection);host.disposeAutoSleep();
});
test('F-01 disposed controller cannot retain a reconciliation lease after its await settles',async()=>{
 const host=new HostService(),h=host as any;let release!:()=>void;h.connection={command:()=>new Promise<void>(r=>release=r)};h.status={state:'ready'};h.interruptedNativeTurns.set('A',new Set(['T']));
 const pending=h.retireInterruptedNativeWork({sessionId:'A'},h.connection);await flush();host.disposeAutoSleep();release();await assert.rejects(pending,MuseTurnInterrupted);assert.equal(h.loadedInterruptedSessions.size,0);assert.equal(host.hasWork(),false);
});
test('F-04 N5: a native handshake is exposed as connecting so the real UI can cancel it',()=>{
 const host=new HostService(),h=host as any;h.status={state:'starting'};const p=provider(host);assert.equal(p.connection().state,'connecting');assert.equal(p.connection().runtimeHealth,'starting');host.disposeAutoSleep();
});
