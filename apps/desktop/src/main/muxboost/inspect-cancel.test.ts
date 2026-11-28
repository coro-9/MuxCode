import {it} from 'node:test';
import assert from 'node:assert/strict';
import {registerInspect,INSPECT_CONSENT,type InspectDeps} from './inspect.js';
import {secureIpc} from '../providers/secure-ipc.js';
import {requireOperation} from '../operation-registry.js';

function deferred<T>(){let resolve!:(value:T)=>void,reject!:(reason:Error)=>void;const promise=new Promise<T>((yes,no)=>{resolve=yes;reject=no;});return{promise,resolve,reject};}
const tick=()=>new Promise<void>(resolve=>setImmediate(resolve));

function fixture(external=false){
 const handlers=new Map<string,(event:any,...args:any[])=>Promise<any>>(),listeners=new Set<()=>void>();
 const event={owner:'A',valid:true},proof={},calls={reads:0,fileReads:0,local:0,send:0,release:0,cancel:[] as string[],signal:undefined as AbortSignal|undefined};
 let authorized=true,readiness:Promise<string|null>|undefined,project:Promise<string>|undefined,cancellation:Promise<void>=Promise.resolve();
 const local=deferred<string>(),sent=deferred<{text:string;stopped:boolean}>();
 const connection={providerId:'muse',state:'connected',connectionId:'synthetic-connection',accountId:'synthetic-account',runtimeId:'synthetic-runtime',generation:1};
 const binding={...connection,sessionId:'isolated-review-session',runtimeSessionId:'isolated-native-session',modelId:'synthetic-model',projectPath:'synthetic-scratch'};
 const adapter={connection:()=>connection,models:async()=>[{modelId:'synthetic-model',isDefault:true}],readOnlyReviewSurface:()=>({kind:'muse-mcp',mcpServers:{},nativeToolset:[],policyHash:'synthetic-tools-disabled'})};
 const deps:InspectDeps={
  authority:{capture:()=>proof,check:(e:any,p)=>{if(!authorized||e.owner!=='A'||p!==proof)throw Error('INSPECT_OWNER_CHANGED');},share:async()=>true,onRevoke:fn=>{listeners.add(fn);return()=>listeners.delete(fn);}},
  providers:{adapter:()=>adapter,hasWork:()=>false,create:async()=>binding,binding:()=>binding,disclosureDestination:()=>binding,subscribe:()=>()=>{},send:async(_id:any,_input:any,_run:any,_eco:any,_accepted:any,verify:any)=>{calls.send++;await verify?.();return sent.promise;},cancel:(id:string)=>{calls.cancel.push(id);return cancellation;},release:async()=>{calls.release++;}} as never,
  localTurn:async(_project,_text,signal)=>{calls.local++;calls.signal=signal;return local.promise;},localReady:()=>readiness??Promise.resolve(null),
  tools:()=>({read:async()=>{calls.fileReads++;throw Error('No file bytes may be read in this fixture');}}) as never,conversationSource:async()=>{calls.reads++;return{projectId:null,title:'Synthetic source',providerLabel:'MU-1',modelId:'high',messages:[{role:'user',text:'Synthetic request'},{role:'assistant',text:'Synthetic answer'}]};},
  resolveProject:async()=>{if(project)return project;throw Error('No project in fixture');},enabled:async()=>true,busy:()=>false,isPackaged:()=>false,scratchDir:process.env.TEMP!,
 };
 const ipc=secureIpc({handle:(channel:string,handler:any)=>handlers.set(channel,handler)} as never,(e:any)=>e.valid===true);
 registerInspect(ipc as never,deps);
 const invoke=(name:string,args?:unknown,e=event)=>{const fn=handlers.get('muxboost:'+name);assert.equal(typeof fn,'function',name+' must be a registered fixed capability');return fn!(e,args);};
 const prepare=()=>invoke('inspectPrepare',{providerId:external?'muse':'muxboost-local',target:{kind:'conversation',conversationId:'source-A'},focus:'general',mode:'review'});
 return{calls,listeners,local,sent,invoke,prepare,holdReadiness:(promise:Promise<string|null>)=>{readiness=promise;},holdProject:(promise:Promise<string>)=>{project=promise;},holdCancel:(promise:Promise<void>)=>{cancellation=promise;},revoke:()=>{authorized=false;for(const fn of [...listeners])fn();}};
}

it('Cancel is a registered fixed operation, reaches a held run, and only targets its local signal',async()=>{
 assert.doesNotThrow(()=>requireOperation('muxboost:inspectCancel'));
 const f=fixture(),p=await f.prepare(),work=f.invoke('inspectRun',{consentId:p.consentId,consent:INSPECT_CONSENT});await tick();
 assert.equal(f.calls.local,1);assert.equal(f.calls.signal?.aborted,false);
 await assert.rejects(f.invoke('inspectCancel',{consentId:p.consentId},{owner:'B',valid:true}),/OWNER_CHANGED/);
 await assert.rejects(f.invoke('inspectCancel',{consentId:p.consentId},{owner:'A',valid:false}),/IPC_SENDER/);
 await assert.rejects(f.invoke('inspectCancel',{consentId:'foreign-consent'}),/NOT_RUNNING/);
 assert.equal(f.calls.signal?.aborted,false);
 await f.invoke('inspectCancel',{consentId:p.consentId});assert.equal(f.calls.signal?.aborted,true);assert.equal(f.calls.cancel.length,0,'no global provider/local stop');
 assert.equal((await f.invoke('inspectAvailability')).busy,true,'Cancel acknowledgement cannot release unsettled local work');
 const reads=f.calls.reads;f.local.resolve('LATE_REVIEW_MUST_NOT_PUBLISH');const result=await work;
 assert.equal(result.status,'CANCELLED');assert.equal(result.responseText,'');assert.equal(f.calls.reads,reads,'no post-Cancel protected source reread');
 assert.equal(f.listeners.size,0);assert.equal((await f.invoke('inspectAvailability')).busy,false);
});

it('Cancel before reviewer dispatch holds admission synchronously and prevents the local turn',async()=>{
 const f=fixture(),p=await f.prepare(),ready=deferred<string|null>();f.holdReadiness(ready.promise);
 const work=f.invoke('inspectRun',{consentId:p.consentId,consent:INSPECT_CONSENT});await tick();
 assert.equal((await f.invoke('inspectAvailability')).busy,true);
 await assert.rejects(f.prepare(),/INSPECT_UNAVAILABLE/);
 await f.invoke('inspectCancel',{consentId:p.consentId});ready.resolve(null);
 const result=await work;assert.equal(result.status,'CANCELLED');assert.equal(f.calls.local,0);assert.equal(f.calls.send,0);assert.equal(f.listeners.size,0);
});

it('external cancellation stays bound to its isolated session and keeps busy until work and callback settle',async()=>{
 const f=fixture(true),cancel=deferred<void>();f.holdCancel(cancel.promise);const p=await f.prepare(),work=f.invoke('inspectRun',{consentId:p.consentId,consent:INSPECT_CONSENT});await tick();
 assert.equal(f.calls.send,1);await f.invoke('inspectCancel',{consentId:p.consentId});await f.invoke('inspectCancel',{consentId:p.consentId});
 assert.deepEqual(f.calls.cancel,['isolated-review-session']);
 let settled=false;void work.then(()=>{settled=true;});f.sent.resolve({text:'LATE_EXTERNAL_TEXT',stopped:false});await tick();await tick();
 assert.equal(settled,false,'unsettled cancellation cannot release the run');assert.equal((await f.invoke('inspectAvailability')).busy,true);
 cancel.resolve();const result=await work;assert.equal(result.status,'CANCELLED');assert.equal(result.responseText,'');assert.equal(f.calls.release,1);assert.equal(f.listeners.size,0);
 assert.equal((await f.invoke('inspectAvailability')).busy,false);assert.ok((await f.prepare()).consentId,'a fresh review is permitted only after actual settlement');
});

it('rejected external cancellation retains admission without publishing a late successful response',async()=>{
 const f=fixture(true),cancel=deferred<void>();f.holdCancel(cancel.promise);const p=await f.prepare(),work=f.invoke('inspectRun',{consentId:p.consentId,consent:INSPECT_CONSENT});await tick();
 await f.invoke('inspectCancel',{consentId:p.consentId});cancel.reject(Error('synthetic unconfirmed cancellation'));f.sent.resolve({text:'LATE_EXTERNAL_TEXT',stopped:false});
 const result=await work;assert.equal(result.status,'CANCELLED');assert.equal(result.responseText,'');assert.equal(result.error,'INSPECT_CANCELLATION_UNCONFIRMED');assert.equal((await f.invoke('inspectAvailability')).busy,true);
 await assert.rejects(f.prepare(),/INSPECT_UNAVAILABLE/);assert.equal(f.listeners.size,0,'settled work releases its revocation subscription even when admission remains blocked');
});

it('authority revocation aborts only its admitted review and cannot reread or publish afterwards',async()=>{
 const f=fixture(),p=await f.prepare(),work=f.invoke('inspectRun',{consentId:p.consentId,consent:INSPECT_CONSENT});await tick();const reads=f.calls.reads;
 f.revoke();assert.equal(f.calls.signal?.aborted,true);f.local.resolve('REVOKED_TEXT');const result=await work;
 assert.equal(result.status,'CANCELLED');assert.equal(result.responseText,'');assert.equal(f.calls.reads,reads);assert.equal(result.diagnostics.targetUnchanged,null);assert.equal(f.listeners.size,0);
});

it('failed provider cleanup reports its retained busy state even without a user Cancel request',async()=>{
 const f=fixture(true),cancel=deferred<void>();f.holdCancel(cancel.promise);const p=await f.prepare(),work=f.invoke('inspectRun',{consentId:p.consentId,consent:INSPECT_CONSENT});await tick();
 f.sent.reject(Error('synthetic transport error'));await tick();cancel.reject(Error('synthetic cancellation refusal'));
 const result=await work;assert.equal(result.status,'FAILED');assert.equal(result.error,'INSPECT_CANCELLATION_UNCONFIRMED');assert.match(result.diagnostics.notice,/another review remains blocked/);assert.equal((await f.invoke('inspectAvailability')).busy,true);
});

it('an upstream timeout-shaped error cannot manufacture a cancellation receipt',async()=>{
 const f=fixture(),p=await f.prepare(),work=f.invoke('inspectRun',{consentId:p.consentId,consent:INSPECT_CONSENT});await tick();f.local.reject(Error('INSPECT_TIMEOUT'));
 const result=await work;assert.equal(result.status,'FAILED');assert.equal(result.error,'INSPECT_TIMEOUT');assert.equal(result.diagnostics.notice,undefined);
});

it('revocation while resolving a project refuses the next protected path/read effect',async()=>{
 const f=fixture(),project=deferred<string>();f.holdProject(project.promise);
 const preparing=f.invoke('inspectPrepare',{providerId:'muxboost-local',target:{kind:'code-file',projectId:'synthetic-project',paths:['a.ts']},focus:'general',mode:'review'});await tick();
 f.revoke();project.resolve('synthetic-path-must-not-be-resolved');await assert.rejects(preparing,/INSPECT_OWNER_CHANGED/);assert.equal(f.calls.fileReads,0);
});
