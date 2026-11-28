import {describe,it} from 'node:test';
import assert from 'node:assert/strict';
import * as React from 'react';
import {renderToStaticMarkup} from 'react-dom/server';
import {readFileSync} from 'node:fs';
import {observeMuseConnection} from './muse-connection-controller.js';
import {Connections,UsageSummary} from './connections.js';
import {ProviderConnectionActions} from './provider-connection-actions.js';
import type {PreloadApi,ProviderUsageSnapshot} from '@muse-code-desktop/shared-contracts';
const tick=()=>new Promise(r=>setImmediate(r));
it('a held Muse runtime connection exposes an enabled Cancel connection action',()=>{
 const c:any={providerId:'muse',state:'connecting',runtimeHealth:'starting',authentication:'unknown'};
 const html=renderToStaticMarkup(<ProviderConnectionActions id="muse" c={c} busy={true} rtl={false} act={async()=>{}}/>);
 assert.match(html,/<button>Cancel connection<\/button>/);
});
it('disconnected Muse with retained proof offers Reconnect without a sign-in label',()=>{
 const c:any={providerId:'muse',state:'disconnected',runtimeHealth:'stopped',authentication:'unknown'};
 const html=renderToStaticMarkup(<ProviderConnectionActions id="muse" c={c} busy={false} rtl={false} act={async()=>{}}/>);
 assert.match(html,/<button>Reconnect<\/button>/);assert.doesNotMatch(html,/Sign in|Sign out/);
});
it('General Connections has no Trading or wallet surface and needs no Trading bridge',()=>{
  const html=renderToStaticMarkup(<Connections api={()=>({} as PreloadApi)}/>);
  assert.match(html,/Your profile stays local/);
  assert.doesNotMatch(html,/Binance|Kraken|Coinbase|Interactive Brokers|OANDA|MetaMask|Phantom|Trust Wallet|Trading Connections|trading-venue|Testnet/);
});
describe('local shell and persistent Muse recovery',()=>{
  it('prepares proven login once, survives presentation changes, and ignores disposed events',async()=>{
    let listener:(e:unknown)=>void=()=>{},repairs=0,changed=0;
    const api={onEvent:(c:string,fn:(e:unknown)=>void)=>{if(c==='auth:event')listener=fn;return ()=>{};},authStatus:async()=>({lastProven:false}),runtimeStatus:async()=>({hostState:'stopped'}),repairRuntime:async()=>{repairs++;return {state:'ready',detail:''};}} as unknown as PreloadApi;
    const off=observeMuseConnection(api,()=>{changed++;});await tick();listener({type:'challenge'});listener({type:'succeeded'});listener({type:'succeeded'});await tick();assert.equal(repairs,1);assert.ok(changed>0);off();listener({type:'succeeded'});assert.equal(repairs,1);
  });
  it('DEV-OBS-01 M01: cold-start attention event triggers startup prepare when the early authStatus raced init',async()=>{
    let prov:(e:unknown)=>void=()=>{},repairs=0;
    const api={onEvent:(c:string,fn:(e:unknown)=>void)=>{if(c==='provider:event')prov=fn;return ()=>{};},authStatus:async()=>({lastProven:false}),runtimeStatus:async()=>({hostState:'stopped'}),repairRuntime:async()=>{repairs++;return {state:'ready',detail:''};}} as unknown as PreloadApi;
    const off=observeMuseConnection(api,()=>{});await tick();assert.equal(repairs,0);
    prov({type:'connection',connection:{providerId:'muse',state:'attention'}});await tick();assert.equal(repairs,1);
    prov({type:'connection',connection:{providerId:'muse',state:'connected'}});await tick();assert.equal(repairs,1);
    prov({type:'connection',connection:{providerId:'muse',state:'attention'}});await tick();assert.equal(repairs,2); // genuine attention recurrence still re-arms within budget
    off();
  });
  it('DEV-OBS-01 M04/M05/storm-bound: prepare re-arms are bounded and never fire for deliberate disconnect or missing proof',async()=>{
    let prov:(e:unknown)=>void=()=>{},repairs=0;
    const api={onEvent:(c:string,fn:(e:unknown)=>void)=>{if(c==='provider:event')prov=fn;return ()=>{};},authStatus:async()=>({lastProven:false}),runtimeStatus:async()=>({hostState:'stopped'}),repairRuntime:async()=>{repairs++;return {state:'stopped',detail:''};}} as unknown as PreloadApi;
    const off=observeMuseConnection(api,()=>{});
    prov({type:'connection',connection:{providerId:'muse',state:'disconnected'}});await tick();assert.equal(repairs,0);
    for(let i=0;i<6;i++){prov({type:'connection',connection:{providerId:'muse',state:'attention'}});await tick();}
    assert.ok(repairs>0&&repairs<=4,'bounded re-arms, got '+repairs);
    prov({type:'connection',connection:{providerId:'muse',state:'attention'}});await tick();assert.ok(repairs<=4);
    prov({type:'connection',connection:{providerId:'codex',state:'attention'}});await tick();assert.ok(repairs<=4);
    off();prov({type:'connection',connection:{providerId:'muse',state:'attention'}});await tick();assert.ok(repairs<=4);
  });
  it('does not prepare cancelled/failed login or replace a starting host',async()=>{
    let listener:(e:unknown)=>void=()=>{},repairs=0;
    const api={onEvent:(c:string,fn:(e:unknown)=>void)=>{if(c==='auth:event')listener=fn;return ()=>{};},authStatus:async()=>({lastProven:false}),runtimeStatus:async()=>({hostState:'starting'}),repairRuntime:async()=>{repairs++;return {state:'ready',detail:''};}} as unknown as PreloadApi;
    const off=observeMuseConnection(api,()=>{});listener({type:'cancelled'});listener({type:'failed'});await tick();assert.equal(repairs,0);listener({type:'succeeded'});await tick();assert.equal(repairs,0);off();
  });
  it('opens Shell without onboarding/auth flags and keeps security settings',()=>{const app=readFileSync('apps/desktop/src/renderer/app.tsx','utf8'),main=readFileSync('apps/desktop/src/main/index.ts','utf8');assert.ok(app.includes('observeMuseConnection(api()'));assert.ok(!app.includes('if (!boot.prefs.introCompleted || resumeOnboarding)'));for(const rule of ['contextIsolation: true','sandbox: true','nodeIntegration: false'])assert.ok(main.includes(rule));});
  it('renders unknown, stale, server windows and unlimited without invented percentages',()=>{
    assert.match(renderToStaticMarkup(<UsageSummary/>),/Unavailable/);
    const u:ProviderUsageSnapshot={providerId:'codex',connectionId:'a',generation:1,runtimeId:'r',state:'stale',fetchedAt:'2026-09-08T00:00:00Z',buckets:[{id:'x',label:'Actual bucket',unlimited:false,remainingPercent:38,windowMinutes:17},{id:'y',label:'Other',unlimited:true}]};const html=renderToStaticMarkup(<UsageSummary usage={u}/>);assert.match(html,/Stale/);assert.match(html,/38% remaining/);assert.match(html,/17 min/);assert.match(html,/Unlimited/);assert.doesNotMatch(html,/100%/);
  });
});
