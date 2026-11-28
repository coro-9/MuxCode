import {it} from 'node:test';import assert from 'node:assert/strict';
import {checkMuseRuntimeCompat} from '@muse-code-desktop/msp-client';
import {museCatalogReasoning,museReasoning} from './providers/reasoning.js';
import {resolveReasoning} from '@muse-code-desktop/shared-contracts';
import {supportsSubscriptionUsage,subscriptionUsage,MuseUsageObserver} from './muse-usage.js';
import {HostService} from './host-service.js';
import {MuseProvider} from './providers/muse.js';
const fp='sha256:5d3b43e5ccdb7dc4f5a32c380f5f2cde0f10e3059b93610afb2e73f73b1d914c';
const row=(extra:Record<string,unknown>={}):Record<string,unknown>=>({modelId:'muse-wonder-1.0-contributor',providerId:'meta',profileId:'fixture-profile',variants:['low','high'],reasoningEffortVariants:[{tier:'high',description:'Fixture declared tier'}],defaultReasoningEffort:'high',...extra});
it('admits only the qualified exact host/schema pairs, including rollback',()=>{
 assert.equal(checkMuseRuntimeCompat(fp,1,'1.4.9').kind,'exact');
 for(const [f,v,h]of [[fp,1,'1.4.10'],[fp,2,'1.4.9'],['unknown',1,'1.4.9'],[fp,1,'1.3.0']] as const)assert.equal(checkMuseRuntimeCompat(f,v,h).kind,'blocked');
 assert.equal(checkMuseRuntimeCompat('sha256:ab69549a7ebb423fce94068762da0b5ff3cdec1f8fc263dcc17248eda117f852',1,'1.3.0').kind,'compatible-warning');
});
it('uses only the exact declared model/profile tiers and omits Auto despite a catalog default',()=>{
 const c=museCatalogReasoning(row(),fp);assert.deepEqual(c.options.map(o=>o.nativeValue),['low','high']);assert.equal(c.options[1].description,'Fixture declared tier');assert.equal(c.defaultNativeValue,'high');assert.equal(resolveReasoning(c,{mode:'providerDefault'}),undefined);assert.equal(resolveReasoning(c,{mode:'native',nativeValue:'low'}),'low');assert.throws(()=>resolveReasoning(c,{mode:'native',nativeValue:'max'}));
 assert.equal(museCatalogReasoning(row({variants:['none'],reasoningEffortVariants:[],defaultReasoningEffort:'none'}),fp).options[0].nativeValue,'none');
});
it('distinguishes omission, unknown, empty and malformed metadata without borrowing another profile',()=>{
 const omitted=row();delete omitted.variants;delete omitted.defaultReasoningEffort;assert.match(museCatalogReasoning(omitted,fp).reason??'',/omitted/);
 assert.match(museCatalogReasoning(row({variants:'unknown'}),fp).reason??'',/explicitly/);
 const empty=row({variants:[],reasoningEffortVariants:[]});delete empty.defaultReasoningEffort;assert.equal(museCatalogReasoning(empty,fp).status,'unsupported');
 for(const extra of[{variants:null},{variants:['low','low']},{variants:['future']},{defaultReasoningEffort:'max'},{reasoningEffortVariants:[{tier:'max'}]},{profileId:5}]){const c=museCatalogReasoning(row(extra),fp);assert.equal(c.status,'unknown');assert.deepEqual(c.options,[]);assert.throws(()=>resolveReasoning(c,{mode:'native',nativeValue:'low'}));}
 assert.equal(museCatalogReasoning(row(),'unqualified').status,'unknown');assert.equal(museReasoning('muse-wonder-1.0','1.3.0').status,'supported');assert.equal(museReasoning('muse-spark-1.3-contributor','1.3.0').status,'supported');
});
it('admits the actual 1.4.9 usage fingerprints and preserves zero, over-quota, and both windows',()=>{
 assert.ok(supportsSubscriptionUsage(fp));assert.ok(!supportsSubscriptionUsage('unknown'));
 const u={observedAtMs:1,tier:'fixture',window:{usedPercent:0,resetsAtMs:100,windowDurationMins:300},weekly:{usedPercent:135,resetsAtMs:200}};
 assert.deepEqual(subscriptionUsage(u),u);assert.equal(subscriptionUsage({...u,observedAtMs:-1}),undefined);assert.equal(subscriptionUsage({...u,window:{...u.window,usedPercent:Infinity}}),undefined);
});
it('no observation, duplicate event, out-of-order read, restart and listener epoch stay distinct',async()=>{
 let route:any,finish:any;let emitted=0;const c={onNotification:(fn:any)=>{route=fn;},request:()=>new Promise(r=>{finish=r;})} as any,observer=new MuseUsageObserver(()=>{emitted++;});observer.attach(c).onNotification(()=>{});
 const a=observer.read(),b=observer.read();finish({});assert.equal(await a,undefined);assert.equal(await b,undefined);
 const u={observedAtMs:10,tier:'fixture',window:{usedPercent:0,resetsAtMs:100,windowDurationMins:300},weekly:{usedPercent:2,resetsAtMs:200}};
 const pending=observer.read();route({method:'usage/changed',params:u});route({method:'usage/changed',params:u});finish({usage:{...u,observedAtMs:1}});assert.deepEqual(await pending,u);assert.equal(emitted,1);
 const stale=route;observer.detach();stale({method:'usage/changed',params:{...u,observedAtMs:20}});assert.equal(emitted,1);assert.equal(await observer.read(),undefined);
});
it('a requested Ask without an effective runtime mode is unknown',()=>{
 const host={permissionState:()=>({requested:'ask',effectiveMode:null}),onSubscriptionUsage:()=>()=>{}} as any,auth={} as any;const provider=new MuseProvider(host,auth,async p=>p);assert.equal(provider.approvalModeOf('fixture'),'unknown');
});
it('1.4.9 confirms native authority before send and sends exact tier/Auto without changing profile',async()=>{
 const h=new HostService(),wire:any[]=[],permissions:any[]=[],receipts:any[]=[];let confirmed=true;
 (h as any).status={state:'ready',museVersion:'1.4.9',fingerprint:fp};
 const empty=async function*(){};const session={fold:{items:new Map()},sendUserTurn:async(options:any)=>{wire.push(options);return{turnId:'t'+wire.length,completed:Promise.resolve({kind:'completed',params:{}}),items:empty,deltas:empty};}};
 (h as any).sessions.set('owned',{session,hostSessionId:'native',lastTurn:null,requestedPermission:null});
 (h as any).connection={command:async(method:string,args:any)=>{permissions.push({method,args});return{status:'accepted',applyOutcome:'noop',effectiveMode:{mode:confirmed?args.mode:'allowAll'}};}};
 h.modelCatalog=async()=>({models:[{id:'muse-wonder-1.0-contributor',reasoning:museCatalogReasoning(row(),fp)}],provider:'meta',source:'providerCatalog',profile:'fixture-profile',effectiveModelId:'muse-wonder-1.0-contributor',unavailable:null} as any);
 await h.sendTurn('owned','fixture',()=>{},undefined,undefined,{mode:'native',nativeValue:'low'},r=>receipts.push(r));await h.sendTurn('owned','fixture',()=>{},undefined,undefined,{mode:'providerDefault'});
 assert.equal(wire[0].reasoningEffort,'low');assert.equal(Object.hasOwn(wire[1],'reasoningEffort'),false);assert.ok(permissions.every(p=>p.args.mode==='onRequest'));assert.ok(wire.every(p=>!Object.hasOwn(p,'profileId')&&!Object.hasOwn(p,'contributorMode')));assert.equal(receipts[1].effectiveNativeValue,null);
 confirmed=false;await assert.rejects(h.sendTurn('owned','fixture',()=>{}),/PERMISSION_NOT_CONFIRMED/);assert.equal(wire.length,2);
});
it('Stop during preflight prevents turn admission and concurrent permission changes cannot overtake it',async()=>{
 const h=new HostService();(h as any).status={state:'ready',museVersion:'1.4.9',fingerprint:fp};let settle:any,sends=0;
 const session={fold:{items:new Map()},sendUserTurn:async()=>{sends++;throw Error('must not send');}};(h as any).sessions.set('s',{session,hostSessionId:'native',requestedPermission:null});
 (h as any).connection={command:()=>new Promise(r=>{settle=r;})};
 const work=h.sendTurn('s','fixture',()=>{});assert.equal(h.hasWork(),true);await assert.rejects(h.sendTurn('s','overlap',()=>{}),/HOST_BUSY/);await assert.rejects(h.setPermission('s','full'),/HOST_BUSY/);h.stopTurn('s');settle({status:'accepted',applyOutcome:'noop',effectiveMode:{mode:'onRequest'}});assert.equal((await work).stopped,true);assert.equal(sends,0);assert.equal(h.hasWork(),false);
 const mode=h.setPermission('s','ask');await assert.rejects(h.sendTurn('s','fixture',()=>{}),/HOST_BUSY/);settle({status:'accepted',applyOutcome:'noop',effectiveMode:{mode:'onRequest'}});await mode;
});
it('explicit and persisted Muse model identities cannot silently fall back to another privacy profile',async()=>{
 let effective:string|null='muse-wonder-1.0',accepted=false;
 const host={withLiveHost:async(fn:()=>Promise<unknown>)=>fn(),onSubscriptionUsage:()=>()=>{},openSession:async()=>({id:'local',hostSessionId:'native'}),resumeSession:async()=>({id:'local',hostSessionId:'native'}),modelCatalog:async()=>({effectiveModelId:effective}),selectModel:async()=>({applied:accepted,effectiveModelId:effective})} as any;
 const provider=new MuseProvider(host,{} as any,async p=>p);
 await assert.rejects(provider.create('C:\\fixture','muse-wonder-1.0-contributor'),/selected model and privacy profile/);
 accepted=true;await assert.rejects(provider.create('C:\\fixture','muse-wonder-1.0-contributor'),/selected model and privacy profile/);
 await assert.rejects(provider.resume('native','C:\\fixture','muse-wonder-1.0-contributor'),/session.*model and privacy profile/);
 assert.equal((await provider.create('C:\\fixture')).modelId,'muse-wonder-1.0');
 effective=null;await assert.rejects(provider.resume('native','C:\\fixture','muse-wonder-1.0'),/session.*model and privacy profile/);
 effective='muse-wonder-1.0-contributor';assert.equal((await provider.create('C:\\fixture',effective)).modelId,effective);assert.equal((await provider.resume('native','C:\\fixture',effective)).modelId,effective);
});
it('native reviewer progress is bounded to the active turn and never creates a decision card',()=>{
 const h=new HostService(),activity:any[]=[],cards:any[]=[];const original={apply:()=>{},onApprovalError:()=>{}} as any;
 (h as any).status={state:'ready'};(h as any).connection={command:async()=>({})};
 (h as any).sessions.set('s',{session:original,hostSessionId:'native'});(h as any).activitySinks.set('s',{turnId:'turn',emit:(a:any)=>activity.push(a)});(h as any).approvalSink={requested:(...a:any[])=>cards.push(a)};(h as any).bindApprovalFrames('s',original);
 const event={method:'approval/reviewing',params:{sessionId:'native',turnId:'turn',approvalId:'a',rawArgs:'PRIVATE HIDDEN ARGS'}};
 original.apply(event);original.apply(event);original.apply({...event,params:{...event.params,turnId:'stale'}});original.apply({...event,params:{...event.params,sessionId:'foreign'}});
 assert.equal(activity.length,1);assert.equal(cards.length,0);assert.equal((h as any).pendingApprovals.size,0);assert.doesNotMatch(JSON.stringify(activity),/PRIVATE HIDDEN/);
 for(const p of [{approvalId:'a'},{sessionId:'foreign',turnId:'turn',approvalId:'a'},{sessionId:'native',turnId:'stale',approvalId:'a'}]){(h as any).finishReviewing('s',p,'completed');assert.equal((h as any).reviewing.size,1);assert.equal(activity.length,1);}
 h.stopTurn('s');assert.equal(activity[1].state,'stopped');assert.equal((h as any).reviewing.size,0);
 const newer={apply:()=>{}};(h as any).sessions.get('s').session=newer;original.apply({...event,params:{...event.params,approvalId:'new'}});assert.equal(activity.length,2);
 (h as any).activitySinks.delete('s');(h as any).startingTurns.set('s',{stopped:false});for(let i=0;i<20;i++)(h as any).onApprovalReviewing('s',{...event.params,approvalId:'early'+i});assert.equal((h as any).earlyReviews.get('s').length,8);assert.doesNotMatch(JSON.stringify((h as any).earlyReviews.get('s')),/PRIVATE HIDDEN/);(h as any).finishReviewing('s',undefined,'unknown');assert.equal((h as any).earlyReviews.size,0);
});
it('after local Stop the same session cannot change native permission or submit until native terminal settlement',async()=>{
 const h=new HostService();(h as any).status={state:'ready',museVersion:'1.4.9',fingerprint:fp};let end:any,nextFrame:any,sends=0,commands=0;
 const terminal=new Promise<any>(r=>{end=r;}),frame=new Promise<void>(r=>{nextFrame=r;});const empty=async function*(){};
 const session={fold:{items:new Map()},sendUserTurn:async()=>{sends++;return sends===1?{turnId:'old',completed:terminal,items:empty,async*deltas(){await frame;yield{delta:'suppressed'};}}:{turnId:'new',completed:Promise.resolve({kind:'completed',params:{terminal:'completed'}}),items:empty,deltas:empty};}};
 (h as any).sessions.set('s',{session,hostSessionId:'native',requestedPermission:null});(h as any).connection={command:async(_m:string,a:any)=>{commands++;return{status:'accepted',applyOutcome:'noop',effectiveMode:{mode:a.mode}};}};
 const first=h.sendTurn('s','fixture',()=>{});await new Promise(r=>setImmediate(r));h.stopTurn('s');nextFrame();assert.equal((await first).stopped,true);assert.equal(h.hasWork(),true);const before=commands;
 await assert.rejects(h.setPermission('s','full'),/HOST_BUSY/);await assert.rejects(h.sendTurn('s','too early',()=>{}),/HOST_BUSY/);assert.equal(commands,before);assert.equal(sends,1);
 end({kind:'completed',params:{terminal:'cancelled'}});await Promise.resolve();assert.equal(h.hasWork(),false);await h.setPermission('s','ask');await h.sendTurn('s','after terminal',()=>{});assert.equal(sends,2);
});
