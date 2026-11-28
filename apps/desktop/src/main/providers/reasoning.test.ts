import {it} from 'node:test';
import assert from 'node:assert/strict';
import {catalogReasoning,museReasoning,prepareReasoning,rememberReasoningModels} from './reasoning.js';
import {reasoningFor,resolveReasoning,cleanReasoning,cleanReasoningReceipt} from '@muse-code-desktop/shared-contracts';
import {HostService} from '../host-service.js';
it('keeps exact live Astra/Sol lists and defaults; unknown is not unsupported',()=>{
  for(const [modelId,defaultValue] of [['gpt-6-astra','medium'],['gpt-5.6-sol','low']]){
    const c=catalogReasoning({version:'0.158.0'},['low','medium','high','xhigh','max','ultra'].map(reasoningEffort=>({reasoningEffort})),defaultValue);
    assert.equal(resolveReasoning(c,{mode:'providerDefault'}),defaultValue,modelId);
    assert.equal(resolveReasoning(c,{mode:'native',nativeValue:'ultra'}),'ultra');
    assert.throws(()=>resolveReasoning(c,{mode:'native',nativeValue:'minimal'}));
  }
  assert.equal(catalogReasoning({},undefined,undefined).status,'unknown');
  assert.equal(catalogReasoning({},['low'],'low',false).status,'unsupported');
  assert.throws(()=>resolveReasoning(catalogReasoning({},['low'],undefined),{mode:'providerDefault'}),/reset/);
});
it('Contributor levels intersect model restrictions with installed SDK vocabulary',()=>{
  const c=museReasoning('muse-spark-1.3-contributor','1.3.0');
  assert.deepEqual(c.options.map(o=>o.nativeValue),['minimal','low','medium','high','xhigh']);
  for(const nativeValue of ['none','max','ultra'])assert.throws(()=>resolveReasoning(c,{mode:'native',nativeValue}));
  assert.equal(resolveReasoning(c,{mode:'providerDefault'}),undefined);
  assert.equal(museReasoning('display-name-only','1.3.0').status,'unknown');
});
it('preserves bounded future native effort names and exact Muse max restrictions',()=>{
  const live=catalogReasoning({version:'fixture'},['low','provider_future'],'provider_future');
  assert.equal(resolveReasoning(live,{mode:'providerDefault'}),'provider_future');
  assert.equal(live.options[1]?.label,'provider_future');
  for(const id of ['muse-spark-1.3','muse-wonder-1.0'])assert.equal(resolveReasoning(museReasoning(id,'1.3.0'),{mode:'native',nativeValue:'max'}),'max');
  for(const id of ['muse-spark-1.3-contributor','muse-spark-1.2','muse-wonder-full','muse-wonder-1.0-contributor'])assert.throws(()=>resolveReasoning(museReasoning(id,'1.3.0'),{mode:'native',nativeValue:'max'}));
  assert.throws(()=>resolveReasoning(museReasoning('muse-wonder-1.0','1.0.3'),{mode:'native',nativeValue:'max'}));
  assert.throws(()=>resolveReasoning(museReasoning('muse-wonder-1.0','1.3.0'),{mode:'native',nativeValue:'ultra'}));
  for(const version of ['unknown','1.0.3','1.3.0-beta','1.3.01','1.4.0'])for(const id of ['muse-spark-1.3','muse-spark-1.3-contributor','muse-wonder-1.0']){
    const c=museReasoning(id,version);assert.equal(c.status,'unknown');assert.deepEqual(c.options,[]);assert.throws(()=>resolveReasoning(c,{mode:'native',nativeValue:'low'}));
  }
});
it('persists native vocabulary and fences account, connection, model and runtime refresh',async()=>{
  const scope={providerId:'codex' as const,connectionId:'c',runtimeId:'r',generation:1,accountId:'a',state:'connected' as const};
  const saved=cleanReasoning({...scope,modelId:'gpt-6-astra',selection:{mode:'native',nativeValue:'high'}})!;
  assert.deepEqual(reasoningFor(saved,scope,'gpt-6-astra'),{mode:'native',nativeValue:'high'});
  assert.equal(reasoningFor(saved,{...scope,accountId:'b'},'gpt-6-astra'),undefined);
  assert.equal(reasoningFor(saved,{...scope,connectionId:'b'},'gpt-6-astra'),undefined);
  assert.equal(reasoningFor(saved,scope,'gpt-5.6-sol'),undefined);
  assert.equal(cleanReasoning({...saved,selection:{mode:'native',nativeValue:3}}),undefined);
  let current=scope,calls=0;const models=[{...scope,modelId:'gpt-6-astra',displayName:'Astra',isDefault:true,capabilities:{images:false},reasoning:catalogReasoning({},['low','high'],'low')}];
  const adapter={connection:()=>current,models:async()=>{calls++;return models.map(m=>({...m,...current}));}} as any;
  rememberReasoningModels(adapter,models);assert.equal((await prepareReasoning(adapter,'gpt-6-astra',saved.selection)).value,'high');assert.equal(calls,0);
  current={...scope,generation:2};await prepareReasoning(adapter,'gpt-6-astra',{mode:'providerDefault'});assert.equal(calls,1);
  const receipt=(await prepareReasoning(adapter,'gpt-6-astra',saved.selection)).receipt!;assert.equal(receipt.effectiveNativeValue,null);assert.equal(cleanReasoningReceipt({...receipt,acknowledged:true})?.acknowledged,true);
  const museScope={...scope,providerId:'muse' as const,accountId:undefined};const muse=cleanReasoning({...museScope,modelId:'muse-spark-1.3-contributor',selection:{mode:'native',nativeValue:'low'}})!;
  assert.equal(reasoningFor(muse,museScope,muse.modelId)?.mode,'native');assert.equal(reasoningFor(muse,{...museScope,runtimeId:'restart'},muse.modelId),undefined);
});
it('HostService forwards Muse effort per turn and removes it for Auto without steering',async()=>{
  const host=new HostService(),sent:any[]=[],receipts:any[]=[];
  (host as any).status={state:'ready',museVersion:'1.3.0'};
  (host as any).connection={command:async()=>({})};
  const empty=async function*(){};
  const session={fold:{items:new Map()},sendUserTurn:async(options:any)=>{sent.push(options);return {turnId:'t'+sent.length,completed:Promise.resolve({kind:'completed',params:{}}),items:empty,deltas:empty};}};
  (host as any).sessions.set('owned',{session,hostSessionId:'native',lastTurn:null,requestedPermission:null});
  host.modelCatalog=async()=>({models:[],provider:'meta',source:'providerCatalog',profile:'tbh',effectiveModelId:'muse-spark-1.3-contributor',unavailable:null});
  await host.sendTurn('owned','fixture',()=>{},undefined,undefined,{mode:'native',nativeValue:'low'},r=>receipts.push(r));
  await host.sendTurn('owned','fixture',()=>{},undefined,undefined,{mode:'providerDefault'},r=>receipts.push(r));
  assert.equal(sent[0].reasoningEffort,'low');assert.equal(Object.hasOwn(sent[1],'reasoningEffort'),false);
  assert.equal(receipts.length,4);assert.equal(receipts[1].acknowledged,true);assert.equal(receipts[1].effectiveNativeValue,null);
  await assert.rejects(host.sendTurn('owned','fixture',()=>{},undefined,undefined,{mode:'native',nativeValue:'max'}));assert.equal(sent.length,2);
});

it('Wonder Contributor is unknown rather than falsely unsupported; all overrides fail closed',()=>{
 const c=museReasoning('muse-wonder-1.0-contributor','1.3.0');assert.equal(c.status,'unknown');assert.deepEqual(c.options,[]);
 assert.ok(c.reason?.includes('exact model/profile'));assert.equal(resolveReasoning(c,{mode:'providerDefault'}),undefined);
 for(const nativeValue of ['none','minimal','low','medium','high','xhigh','max','ultra'])assert.throws(()=>resolveReasoning(c,{mode:'native',nativeValue}));
});
