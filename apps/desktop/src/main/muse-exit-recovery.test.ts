import {test} from 'node:test';
import assert from 'node:assert/strict';
import {HostService} from './host-service.js';
import {MuseProvider} from './providers/muse.js';
import {ProviderCoordinator} from './providers/core.js';
import {MuseTurnInterrupted} from './muse-interrupted.js';
import {retainLegacyMuseBinding} from '../renderer/muse-connection-controller.js';
import {providerCustomerState} from '../renderer/provider-connection-actions.js';
const flush=()=>new Promise<void>(r=>setImmediate(r));
function fixture(){const host=new HostService(),h=host as any;let proven=true;h.status={state:'failed',diagnosticsCode:'HOST_TRANSPORT_CLOSED'};
 const auth={status:()=>({state:h.status.state==='ready'&&proven?'authenticated':'failed',lastProven:proven,detail:'synthetic'}),isFlowActive:()=>false,signOut:async()=>{proven=false;},cancelLogin:()=>{}};
 const provider=new MuseProvider(host,auth as any,async p=>p);return{host,h,provider,revoke:()=>{proven=false;}};}
test('explicit reconnect prepares once and proves readiness; reads never start a dead host',async()=>{
 const f=fixture();let starts=0;f.provider.configureRuntimePreparation(async()=>{starts++;f.h.status={state:'ready'};return f.h.status;});
 assert.equal(f.provider.connection().runtimeHealth,'failed');assert.match(f.provider.connection().detail!,/Reconnect/);await f.provider.inspect();await f.provider.models();await f.provider.usage();assert.equal(starts,0);
 assert.equal((await f.provider.connect()).state,'connected');assert.equal(starts,1);await f.provider.connect();assert.equal(starts,1);await f.provider.dispose();
});
test('two concurrent Connect calls share one bounded coordinator attempt; failure waits for explicit retry',async()=>{
 const f=fixture(),c=new ProviderCoordinator();c.register(f.provider);let starts=0,release!:()=>void;const gate=new Promise<void>(r=>{release=r;});
 f.provider.configureRuntimePreparation(async()=>{starts++;await gate;return{state:'failed'};});const one=c.connect('muse'),two=c.connect('muse');assert.equal(one,two);await flush();assert.equal(starts,1);release();await assert.rejects(one,/could not reconnect/);await flush();assert.equal(starts,1);await assert.rejects(c.connect('muse'),/could not reconnect/);assert.equal(starts,2);await c.dispose();
});
test('Disconnect, sign-out and proof loss beat pending reconnect and cannot publish authenticated availability',async()=>{
 for(const action of ['disconnect','signout','revoke']){const f=fixture();let release!:()=>void;const gate=new Promise<void>(r=>{release=r;});f.provider.configureRuntimePreparation(async()=>{await gate;return{state:'ready'};});const pending=f.provider.connect();await flush();if(action==='disconnect')await f.provider.disconnect();else if(action==='signout')await f.provider.signOut();else f.revoke();release();assert.notEqual((await pending).state,'connected');await f.provider.dispose();}
});
test('a canceled runtime-resolution epoch cannot spawn, replace, or cancel a newer host attempt',async()=>{const h=new HostService(),epoch=h.startEpoch();h.invalidatePendingStarts();const attempt=(h as any).startAttempt;const status=await h.start({exe:'MUST_NOT_SPAWN',args:[],museHome:'',workspace:'D:/synthetic'},false,epoch);assert.equal(status.state,'stopped');assert.equal((h as any).startAttempt,attempt);h.disposeAutoSleep();});
test('a stale runtime resolution cannot wake a newer suspended host or a disposed host',async()=>{
 for(const disposed of [false,true]){const host=new HostService(),h=host as any,epoch=host.startEpoch();let wakes=0;h.autoState='suspended';h.awake=async()=>{wakes++;};if(disposed)host.disposeAutoSleep();else host.invalidatePendingStarts();await host.start({exe:'MUST_NOT_SPAWN',args:[],museHome:'',workspace:'D:/synthetic'},false,epoch);assert.equal(wakes,0);assert.equal(host.getStatus().state,'stopped');host.disposeAutoSleep();}
});
test('cancelled start completion clears only its own starting state, never a newer attempt or live host',()=>{
 for(const owner of [1,2]){const host=new HostService(),h=host as any;h.startOwner=owner;h.status={state:'starting'};h.finishCancelledStart(1);assert.equal(host.getStatus().state,owner===1?'stopped':'starting');host.disposeAutoSleep();}
 const host=new HostService(),h=host as any;h.startOwner=1;h.status={state:'ready'};h.connection={};h.finishCancelledStart(1);assert.equal(host.getStatus().state,'ready');host.disposeAutoSleep();
});
test('legacy handle retirement distinguishes failure and Disconnect from deliberate park/wake',()=>{
 const base:any={providerId:'muse',connectionId:'c',runtimeId:'r',generation:1};for(const runtimeHealth of ['ready','suspending','suspended','waking'])assert.equal(retainLegacyMuseBinding({...base,state:'connected',runtimeHealth}),true);
 for(const state of ['attention','disconnected','error'])assert.equal(retainLegacyMuseBinding({...base,state,runtimeHealth:'failed'}),false);
 assert.equal(providerCustomerState('muse',{...base,state:'attention',runtimeHealth:'failed'}),'Muse needs reconnecting');
});
test('unexpected exit order, clean code and forced code remain failed; pending approval is retired without a grant',async()=>{
 for(const first of ['eof','exit'])for(const code of [0,1]){const host=new HostService(),h=host as any;let eof!:()=>void,exit!:(e:any)=>void;const connection={closed:new Promise<void>(r=>{eof=r;})};h.connection=connection;h.status={state:'ready'};const events:any[]=[];host.setApprovalSink({requested:()=>{},resolved:(...args)=>events.push(args)});h.pendingApprovals.set('approval',{sessionId:'local-A',timer:setTimeout(()=>{throw Error('STALE_APPROVAL_TIMER');},10000)});h.observeConnectionExit(connection,new Promise(r=>{exit=r;}));if(first==='eof'){eof();await flush();exit({code,signal:null});}else{exit({code,signal:null});await flush();eof();}await flush();assert.equal(host.getStatus().state,'failed');assert.deepEqual(host.getStatus().processExit,{code,signal:null});assert.equal(host.getStatus().exitKind,code===0?'clean':'crash');assert.deepEqual(events,[['local-A','approval','']]);assert.equal(h.pendingApprovals.size,0);host.disposeAutoSleep();}
});
test('only a real owned native failure becomes a static interrupted-turn fact',async()=>{
 const host=new HostService(),h=host as any;h.connection={};h.status={state:'failed',diagnosticsCode:'HOST_TRANSPORT_CLOSED'};h.sendTurnWork=async()=>{throw Error('transport detail must not escape');};await assert.rejects(host.sendTurn('A','synthetic',()=>{}),MuseTurnInterrupted);
 h.status={state:'ready'};await assert.rejects(host.sendTurn('A','synthetic',()=>{}),/transport detail/);host.disposeAutoSleep();
});
test('EOF while the SDK is still minting a turn handle settles admission and releases its exact lease',async()=>{
 const host=new HostService(),h=host as any;let eof!:()=>void,sends=0;const connection={closed:new Promise<void>(r=>{eof=r;})};h.connection=connection;h.status={state:'ready'};
 h.sessions.set('A',{hostSessionId:'durable-A',session:{sendUserTurn:()=>{sends++;return new Promise(()=>{});}},lastTurn:null,requestedPermission:'ask'});h.observeConnectionExit(connection);
 const pending=host.sendTurn('A','synthetic no replay',()=>{});await flush();assert.equal(sends,1);assert.equal(h.hasWork(),true);eof();await assert.rejects(pending,MuseTurnInterrupted);assert.equal(h.hasWork(),false);assert.equal(h.startingTurns.size,0);assert.equal(h.sessionTurnLeases.size,0);assert.equal(sends,1);host.disposeAutoSleep();
});
test('lost native work retires only its original approval; another conversation retains its normal approval',async()=>{
 const host=new HostService(),h=host as any;let eof!:()=>void;const connection={closed:new Promise<void>(r=>{eof=r;})};h.connection=connection;h.status={state:'ready'};
 h.sessions.set('A',{hostSessionId:'durable-A'});h.sessions.set('B',{hostSessionId:'durable-B'});h.inFlight.set('A','A:turn-A');h.observeConnectionExit(connection);eof();await flush();
 assert.deepEqual([...h.interruptedNativeTurns.get('durable-A')],['turn-A']);assert.equal(h.interruptedNativeTurns.has('durable-B'),false);
 const params=(id:string,turnId:string)=>({approvalId:id,turnId,toolName:'synthetic-marker',currentRequirementId:{approvalId:id,sourceIndex:0},availableChoices:[{choiceId:'abort',label:'Reject',decision:'abort'}]});
 h.status={state:'ready'};h.onApprovalStage('A',params('old','turn-A'),false);assert.equal(h.pendingApprovals.has('old'),false);
 h.onApprovalStage('B',params('new','turn-B'),false);assert.equal(h.pendingApprovals.has('new'),true);for(const p of h.pendingApprovals.values())clearTimeout(p.timer);host.disposeAutoSleep();
});
test('reconciliation cancels exact interrupted native work and proves idle without an approval decision or replay',async()=>{
 const host=new HostService(),h=host as any,calls:any[]=[];const connection={command:async(method:string,params:unknown)=>{calls.push({method,params});return{};},request:async(method:string)=>{calls.push({method});return method==='approval/listPending'?{approvals:[{turnId:'native-turn-A',taskId:'native-task-A'},{turnId:'foreign-turn',taskId:'foreign-task'}]}:{session:{status:'idle',activeTurnId:null},pendingRequests:[]};}};
 h.connection=connection;h.status={state:'ready'};h.interruptedNativeTurns.set('durable-A',new Set(['native-turn-A']));assert.equal(await h.retireInterruptedNativeWork({sessionId:'durable-A'},connection),true);
 assert.deepEqual(calls,[{method:'turn/interrupt',params:{sessionId:'durable-A',turnId:'native-turn-A'}},{method:'approval/listPending'},{method:'task/stop',params:{sessionId:'durable-A',taskId:'native-task-A'}},{method:'session/read'}]);assert.equal(h.interruptedNativeTurns.size,0);assert.equal(h.loadedInterruptedSessions.size,0);assert.equal(await h.retireInterruptedNativeWork({sessionId:'durable-B'},connection),false);host.disposeAutoSleep();
});
test('stale reconciliation cannot inspect or clear a newer connection or its interrupted-work receipt',async()=>{
 const host=new HostService(),h=host as any;let release!:()=>void;let reads=0;const old={command:()=>new Promise<void>(r=>{release=r;}),request:async()=>{reads++;return{};}};h.connection=old;h.status={state:'ready'};const receipt=new Set(['turn-A']);h.interruptedNativeTurns.set('durable-A',receipt);
 const work=h.retireInterruptedNativeWork({sessionId:'durable-A'},old);await flush();const newer={};h.connection=newer;release();await assert.rejects(work,MuseTurnInterrupted);assert.equal(h.connection,newer);assert.equal(h.interruptedNativeTurns.get('durable-A'),receipt);assert.equal(reads,0);assert.equal(h.loadedInterruptedSessions.size,0);assert.equal(host.hasWork(),false);host.disposeAutoSleep();
});

test('explicit Stop and disconnect drains only unadopted interrupted work, never another live lease',async()=>{
 for(const busy of [false,true]){const host=new HostService(),h=host as any;let closes=0;h.status={state:'ready'};h.connection={};h.loadedInterruptedSessions.set('durable-A',{connection:h.connection,token:Symbol()});h.interruptedNativeTurns.set('durable-A',new Set(['turn-A']));h.client={close:async()=>{closes++;}};if(busy)h.sessionTurnLeases.set('B',{});
  await host.stopUnadoptedInterruptedWork();assert.equal(closes,busy?0:1);assert.equal(h.loadedInterruptedSessions.size,busy?1:0);assert.equal(h.interruptedNativeTurns.has('durable-A'),true);host.disposeAutoSleep();
 }
 const host=new HostService(),h=host as any;let closes=0;h.status={state:'ready'};h.client={close:async()=>{closes++;}};await host.stopUnadoptedInterruptedWork();assert.equal(closes,0);host.disposeAutoSleep();
});

test('an already stale resume cannot add an interrupted-work lease to the newer host',async()=>{
 const host=new HostService(),h=host as any;h.status={state:'ready'};h.connection={};h.interruptedNativeTurns.set('durable-A',new Set(['turn-A']));await assert.rejects(h.retireInterruptedNativeWork({sessionId:'durable-A'},{}),MuseTurnInterrupted);assert.equal(h.loadedInterruptedSessions.size,0);host.disposeAutoSleep();
});
