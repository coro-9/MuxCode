import {test} from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,rm} from 'node:fs/promises';
import {join} from 'node:path';
import {tmpdir} from 'node:os';
import {MuxBoostService} from './service.js';

function fixture(master:boolean,eco:boolean){
  const service=Object.create(MuxBoostService.prototype) as MuxBoostService,raw=service as any;
  let starts=0,loads=0,unloads=0;
  Object.assign(raw,{preferences:{master,assist:{enabled:false,mode:'balanced'},eco:{enabled:eco,gpu:false,adaptiveSavings:false},high:{enabled:true,gpu:false},localChat:{high:{gpu:false},ecoReviewer:{enabled:false,gpu:false,gate:'always'}}},
    controlTail:Promise.resolve(),runtimeMasterRequestGeneration:0,runtimeOffRequested:false,runtimeDesiredModel:'high',localGeneration:0,closed:false,emit:()=>{},
    initPreferences:async()=>{},downloads:{verify:async()=>{},states:{eco:{runtime:'Stopped'},high:{runtime:'Stopped'}}},
    runtime:{model:null,setAdmissionEnabled:()=>{},load:async()=>{loads++;},unload:async()=>{unloads++;}},
    ensureRuntimeStarted:async()=>{starts++;},stop:async()=>{unloads++;}});
  Object.defineProperty(service,'entitlement',{get:()=>({entitled:true,expiresAt:null})});
  return{service,raw,counts:()=>({starts,loads,unloads})};
}
test('read-only initialization never loads a model across master/Eco combinations',async()=>{
  for(const master of [false,true])for(const eco of [false,true])for(const state of ['READY','NOT_INSTALLED','VERIFYING']){
    const f=fixture(master,eco);f.raw.downloads.states.high.state=state;f.raw.downloads.states.eco.state=state;
    await f.service.init();await f.service.init();assert.equal(f.counts().starts,0);assert.equal(f.counts().loads,0);
  }
});
test('unrelated and Eco OFF/ON settings do not wake a dormant runtime; explicit master ON retains control',async()=>{
  const f=fixture(true,true),root=await mkdtemp(join(tmpdir(),'demand-gates-'));f.raw.root=root;
  try{
    await f.service.configure({eco:{...f.raw.preferences.eco,enabled:false}});assert.equal(f.service.ecoToolsEnabled(),false);
    await f.service.configure({localChat:{...f.raw.preferences.localChat,high:{gpu:true}}});
    await f.service.configure({eco:{...f.raw.preferences.eco,enabled:true}});assert.equal(f.service.ecoToolsEnabled(),true);
    assert.equal(f.counts().starts,0);assert.equal(f.counts().loads,0);
    await f.service.configure({master:true});assert.equal(f.counts().starts,1);
  }finally{await rm(root,{recursive:true,force:true});}
});
test('independent MU-1 demand remains available while Eco is OFF, master OFF denies',async()=>{
  const f=fixture(true,false);await f.service.load('high');assert.equal(f.counts().loads,1);assert.equal(f.service.ecoToolsEnabled(),false);
  const off=fixture(false,false);await assert.rejects(off.service.load('high'),/off/);assert.equal(off.counts().loads,0);
});
test('MU-1 local-chat gate remains independent from both disabled assistance models; local reviewer is independently denied',async()=>{
  const f=fixture(true,false);f.raw.preferences.high.enabled=false;
  await f.raw.run('high',()=>f.raw.runtime.load('high'), 'localChat');assert.equal(f.counts().loads,1);
  await assert.rejects(f.raw.run('eco',()=>f.raw.runtime.load('eco'),'localChat'),/disabled/);assert.equal(f.counts().loads,1);
  f.raw.preferences.localChat.ecoReviewer.enabled=true;
  await f.raw.run('eco',()=>f.raw.runtime.load('eco'),'localChat');assert.equal(f.counts().loads,2);
});
test('Eco OFF does not abort an independently active MU-1 local chat',async()=>{
  const f=fixture(true,true),root=await mkdtemp(join(tmpdir(),'mu1-independent-'));f.raw.root=root;
  let finish!:()=>void,entered!:()=>void,signal:AbortSignal|undefined;
  const started=new Promise<void>(r=>{entered=r;}),gate=new Promise<void>(r=>{finish=r;});
  try{
    const work=f.raw.run('high',(s:AbortSignal)=>{signal=s;entered();return gate;},'localChat');await started;
    await f.service.configure({eco:{...f.raw.preferences.eco,enabled:false}});
    assert.equal(signal?.aborted,false);assert.equal(f.counts().unloads,0);assert.equal(f.counts().starts,0);
    finish();await work;
  }finally{finish?.();await rm(root,{recursive:true,force:true});}
});
