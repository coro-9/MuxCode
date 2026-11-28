import {createRequire} from 'node:module';
import {it} from 'node:test';
import assert from 'node:assert/strict';
import * as React from 'react';
import {ProviderUsageView} from './provider-usage-view.js';
import type {PreloadApi,ProviderConnection,ProviderEvent,ProviderUsageSnapshot} from '@muse-code-desktop/shared-contracts';

it('usage view rejects delayed old-account events and clears disconnected readings',async()=>{
 const {JSDOM}=createRequire(`${process.cwd()}/package.json`)('jsdom');
 const dom=new JSDOM('<!doctype html><html><body></body></html>',{url:'http://localhost/',pretendToBeVisual:true});
 const globals=['window','document','navigator','HTMLElement','Element','HTMLInputElement','Event','MouseEvent','Node','MutationObserver','getComputedStyle','requestAnimationFrame','cancelAnimationFrame'];
 const previous=new Map(globals.map(k=>[k,Object.getOwnPropertyDescriptor(globalThis,k)]));
 for(const k of globals)Object.defineProperty(globalThis,k,{configurable:true,value:typeof dom.window[k]==='function'&&(k.endsWith('AnimationFrame')||k==='getComputedStyle')?dom.window[k].bind(dom.window):dom.window[k]});
 const [{createRoot},{flushSync}]=await Promise.all([import('react-dom/client'),import('react-dom')]);
 const host=document.createElement('main');document.body.append(host);const root=createRoot(host),listeners=new Set<(e:ProviderEvent)=>void>();
 const A:ProviderConnection={providerId:'codex',connectionId:'synthetic-connection-A',accountId:'synthetic-account-A',runtimeId:'synthetic-runtime-A',generation:1,state:'connected'},B:ProviderConnection={...A,connectionId:'synthetic-connection-B',accountId:'synthetic-account-B',runtimeId:'synthetic-runtime-B',generation:2};
 const usage=(owner:ProviderConnection,label:string):ProviderUsageSnapshot=>({...owner,state:'available',fetchedAt:new Date(0).toISOString(),buckets:[{id:'account',label,unlimited:false,remainingPercent:50}]});
 let current=A;
 const api={providerList:async()=>[{descriptor:{id:'codex'},connection:current}],providerUsage:async()=>usage(current,current===A?'SYNTHETIC_A_ALLOWANCE':'SYNTHETIC_B_ALLOWANCE'),providerUsageVisible:async()=>{},onEvent:(_name:string,cb:(e:ProviderEvent)=>void)=>{listeners.add(cb);return()=>listeners.delete(cb);}} as unknown as PreloadApi;
 const tick=async(fn:()=>void=()=>{})=>{flushSync(fn);await new Promise(r=>setTimeout(r,20));};
 const emit=(e:ProviderEvent)=>{for(const f of [...listeners])f(e);};
 try{
  await tick(()=>root.render(<ProviderUsageView api={()=>api} providerId="codex" rtl={false}/>));await tick();
  assert.match(document.body.textContent??'',/SYNTHETIC_A_ALLOWANCE/,'initial current-owner reading remains supported');
  current=B;await tick(()=>emit({type:'connection',connection:B}));await tick(()=>emit({type:'usage',usage:usage(B,'SYNTHETIC_B_ALLOWANCE')}));
  assert.match(document.body.textContent??'',/SYNTHETIC_B_ALLOWANCE/);
  await tick(()=>emit({type:'usage',usage:usage(A,'SYNTHETIC_A_ALLOWANCE')}));
  assert.doesNotMatch(document.body.textContent??'',/SYNTHETIC_A_ALLOWANCE/,'late account A cannot repopulate the account B view');
  assert.match(document.body.textContent??'',/SYNTHETIC_B_ALLOWANCE/);
  await tick(()=>emit({type:'connection',connection:{...B,state:'disconnected'}}));
  assert.doesNotMatch(document.body.textContent??'',/SYNTHETIC_[AB]_ALLOWANCE/,'disconnect does not preserve an apparently current allowance');
  assert.match(document.body.textContent??'',/Usage: Unavailable/);
 }finally{flushSync(()=>root.unmount());dom.window.close();for(const k of globals){const p=previous.get(k);if(p)Object.defineProperty(globalThis,k,p);else delete (globalThis as Record<string,unknown>)[k];}}
});
