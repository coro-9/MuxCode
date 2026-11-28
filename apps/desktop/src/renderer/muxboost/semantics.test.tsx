import {test} from 'node:test';
import assert from 'node:assert/strict';
import {createElement as h} from 'react';
import {renderToStaticMarkup} from 'react-dom/server';
import {MuxBoostSettings,modelStatusText} from './page.js';
import {muxBoostEnglish as en,muxBoostArabic as ar} from './strings.js';
import {localAvailability,isLocalConversation,isCloudBackend} from '../../muxboost/chat-backend.js';
import {ecoSessionPreferences} from '../../muxboost/eco-admission.js';
import type {Snapshot,MuxBoostApi} from '../../muxboost/contracts.js';

function snapshot():Snapshot {
  return {entitlement:{entitled:true,source:'development-test',status:'active',expiresAt:null,offlineUntil:null},
    preferences:{master:true,eco:{enabled:false,gpu:false,adaptiveSavings:true},high:{enabled:false,gpu:false},assist:{enabled:false,mode:'balanced'},localChat:{high:{gpu:false},ecoReviewer:{enabled:false,gpu:false}}},
    models:{high:{id:'high',state:'READY',verifiedAt:'synthetic',bytes:1,totalBytes:1,runtime:'Stopped',metrics:{}},eco:{id:'eco',state:'NOT_INSTALLED',bytes:0,totalBytes:1,runtime:'Stopped',metrics:{}}},
    runtimes:{cpu:true,vulkan:false},busy:false} as Snapshot;
}

test('standalone MU-1 readiness does not enable or require external helpers',()=>{
  const s=snapshot(),before=structuredClone(s);
  assert.equal(localAvailability(s),null);
  assert.equal(isLocalConversation({localBackend:{kind:'muxboost-local',modelId:'high'}} as never),true);
  assert.equal(isCloudBackend('muxboost-local'),false);
  for(const id of ['muse','codex','copilot','kimi','grok'] as const)assert.equal(isCloudBackend(id),true);
  assert.deepEqual(ecoSessionPreferences(s),{enabled:false,adaptiveSavings:false});
  assert.deepEqual(s,before);
});
test('external Eco admission honors all eight master/access/Eco combinations independently of selected model',()=>{
  for(const entitled of [false,true])for(const master of [false,true])for(const eco of [false,true]){
    const s=snapshot();s.entitlement.entitled=entitled;s.preferences.master=master;s.preferences.eco.enabled=eco;
    const enabled=entitled&&master&&eco;
    assert.deepEqual(ecoSessionPreferences(s),{enabled,adaptiveSavings:enabled});
  }
});
test('deterministic external Eco tools do not invent a local model installation requirement',()=>{
  const s=snapshot();s.preferences.eco.enabled=true;s.models.high.state='NOT_INSTALLED';
  assert.equal(ecoSessionPreferences(s).enabled,true);
  assert.equal(localAvailability(s),en.install);
  s.preferences.eco.adaptiveSavings=false;
  assert.equal(ecoSessionPreferences(s).adaptiveSavings,false);
});
test('local denial and model failure remain honest in both languages',()=>{
  for(const t of [en,ar]){
    const s=snapshot();s.entitlement.entitled=false;assert.equal(localAvailability(s,t),t.unavailable);
    s.entitlement.entitled=true;s.preferences.master=false;assert.equal(localAvailability(s,t),t.masterOff);
    s.preferences.master=true;s.models.high.state='FAILED';assert.equal(localAvailability(s,t),t.verificationFailed);
    s.models.high.error='SYNTHETIC_HASH_MISMATCH';assert.match(localAvailability(s,t)!,/SYNTHETIC_HASH_MISMATCH/);
    assert.equal(modelStatusText(s.models.high,t),t.failed);
    s.models.high.state='VERIFYING';assert.equal(modelStatusText(s.models.high,t),t.verifying);
    s.models.high.state='DOWNLOADING';assert.equal(modelStatusText(s.models.high,t),t.downloading);
  }
});
test('both Settings renderings distinguish model, helper, reviewer and external Jev without touching preferences',()=>{
  for(const t of [en,ar]){
    const s=snapshot(),before=structuredClone(s);s.models.high.state='FAILED';s.models.high.error='SYNTHETIC_HASH_MISMATCH';
    const api=new Proxy({} as MuxBoostApi,{get(){throw Error('Rendering must not call an API');}});
    const html=renderToStaticMarkup(h(MuxBoostSettings,{api,snapshot:s,error:'',action:async()=>{throw Error('No action during render');},t}));
    for(const expected of [t.picker,t.assistance,t.prepare,t.localHelp,t.reviewerHelp,t.adaptiveHelp,t.noGuarantee,t.failed,'SYNTHETIC_HASH_MISMATCH'])assert.ok(html.includes(expected),expected);
    assert.deepEqual(s.preferences,before.preferences);
    assert.equal((html.match(/role="switch"/g)??[]).length,6);
  }
});
