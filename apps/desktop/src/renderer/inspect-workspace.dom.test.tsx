import {createRequire} from 'node:module';
import {it} from 'node:test';
import assert from 'node:assert/strict';
import * as React from 'react';
import {InspectWorkspace} from './inspect-workspace.js';
import {en} from './locales/en.js';
import type {MuxBoostApi,MuxBoostInspectPrepareResult,MuxBoostInspectResult} from '../muxboost/contracts.js';

function deferred<T>(){let resolve!:(value:T)=>void;const promise=new Promise<T>(done=>{resolve=done;});return{promise,resolve};}

async function fixture(run:(f:{render:(active?:string)=>Promise<void>;tick:(fn?:()=>void)=>Promise<void>;button:(label:string)=>HTMLButtonElement;prepare:ReturnType<typeof deferred<MuxBoostInspectPrepareResult>>;review:ReturnType<typeof deferred<MuxBoostInspectResult>>;calls:string[]})=>Promise<void>){
 const {JSDOM}=createRequire(`${process.cwd()}/package.json`)('jsdom');
 const dom=new JSDOM('<!doctype html><html><body></body></html>',{url:'http://localhost/',pretendToBeVisual:true});
 const globals=['window','document','navigator','HTMLElement','Element','HTMLInputElement','Event','MouseEvent','Node','MutationObserver','getComputedStyle','requestAnimationFrame','cancelAnimationFrame'];
 const previous=new Map(globals.map(k=>[k,Object.getOwnPropertyDescriptor(globalThis,k)]));
 for(const k of globals)Object.defineProperty(globalThis,k,{configurable:true,value:typeof dom.window[k]==='function'&&(k.endsWith('AnimationFrame')||k==='getComputedStyle')?dom.window[k].bind(dom.window):dom.window[k]});
 const [{createRoot},{flushSync}]=await Promise.all([import('react-dom/client'),import('react-dom')]);
 const host=document.createElement('main');document.body.append(host);const root=createRoot(host);
 const prepare=deferred<MuxBoostInspectPrepareResult>(),review=deferred<MuxBoostInspectResult>(),calls:string[]=[];
 const api={
  inspectAvailability:async()=>({registered:true,entitled:true,enabled:true,busy:false,reason:null,eligibleProviderIds:['muxboost-local']}),
  inspectMessages:async(conversationId:string)=>({conversationId,title:conversationId,messages:[{id:'user',role:'user',at:'',preview:'Synthetic request',chars:17},{id:'answer',role:'assistant',at:'',preview:'Synthetic answer',chars:16}],totalChars:33}),
  inspectPrepare:()=>{calls.push('prepare');return prepare.promise;},
  inspectRun:()=>{calls.push('run');return review.promise;},
  inspectCancel:async(request:{consentId:string})=>{assert.equal(request.consentId,'synthetic-A');calls.push('cancel');},
  onEvent:()=>()=>{},
 } as unknown as MuxBoostApi;
 const tick=async(fn:()=>void=()=>{})=>{flushSync(fn);await new Promise(r=>setTimeout(r,20));};
 const render=async(active='A')=>{await tick(()=>root.render(<InspectWorkspace t={en} api={api} projects={[]} conversations={[{id:'A',title:'Source A',projectLabel:''},{id:'B',title:'Source B',projectLabel:''}]} providers={[{id:'muxboost-local',label:'MU-1',connected:true,reason:null,models:[]}]} activeConversationId={active} storage={{getItem:()=>null,setItem:()=>{}}}/>));await tick();};
 const button=(label:string)=>Array.from(document.querySelectorAll<HTMLButtonElement>('button')).find(b=>(b.getAttribute('aria-label')??b.textContent?.trim())===label)!;
 try{await run({render,tick,button,prepare,review,calls});}finally{flushSync(()=>root.unmount());dom.window.close();for(const k of globals){const p=previous.get(k);if(p)Object.defineProperty(globalThis,k,p);else delete (globalThis as Record<string,unknown>)[k];}}
}

const prepared={consentId:'synthetic-A',prompt:'Synthetic source A only',evidenceBytes:33,targetSummary:'Source A'};
const result:MuxBoostInspectResult={status:'OK',durationMs:1,providerId:'muxboost-local',modelId:'high',targetSummary:'Source A',responseText:'Verdict: PASS',diagnostics:{targetUnchanged:null,permissionRequested:false,evidenceChars:33}};

it('does not resurrect a prepared source after native active-source identity changes',async()=>fixture(async f=>{
 await f.render();await f.tick(()=>f.button(en.inspectRunOnce).click());assert.deepEqual(f.calls,['prepare']);
 await f.render('B');f.prepare.resolve(prepared);await f.tick();
 assert.equal(document.querySelector('[data-card="consent"]')===null,true,'late A consent must not surface under source B');
 assert.equal(document.querySelector('[data-card="running"]')===null,true);assert.deepEqual(f.calls,['prepare']);
}));

it('keeps source controls locked during a running review and preserves current completion',async()=>fixture(async f=>{
 await f.render();await f.tick(()=>f.button(en.inspectRunOnce).click());f.prepare.resolve(prepared);await f.tick();
 const run=document.querySelector<HTMLButtonElement>('[data-card="consent"] button.primary')!;await f.tick(()=>run.click());
 assert.ok(document.querySelector('[data-card="running"]'));
 const change=document.querySelector<HTMLButtonElement>('button[data-target="code-file"]')!;
 assert.equal(change.matches(':disabled'),true,'a source change must not conceal an in-flight review');
 await f.tick(()=>change.click());assert.ok(document.querySelector('[data-card="running"]'));
 f.review.resolve(result);await f.tick();assert.ok(document.querySelector('[data-card="result"]'));
 assert.deepEqual(f.calls,['prepare','run']);
}));

it('consent Cancel sends no reviewer turn and a fresh preparation remains usable',async()=>fixture(async f=>{
 await f.render();await f.tick(()=>f.button(en.inspectRunOnce).click());f.prepare.resolve(prepared);await f.tick();
 await f.tick(()=>f.button(en.cancel).click());assert.equal(document.querySelector('[data-card="consent"]')===null,true);assert.deepEqual(f.calls,['prepare']);
 await f.tick(()=>f.button(en.inspectRunOnce).click());assert.ok(document.querySelector('[data-card="consent"]'));assert.deepEqual(f.calls,['prepare','prepare']);
}));

it('running Cancel dispatches once and remains visibly stopping until the original run settles',async()=>fixture(async f=>{
 await f.render();await f.tick(()=>f.button(en.inspectRunOnce).click());f.prepare.resolve(prepared);await f.tick();
 await f.tick(()=>document.querySelector<HTMLButtonElement>('[data-card="consent"] button.primary')!.click());
 const cancel=f.button(en.cancel);await f.tick(()=>{cancel.click();cancel.click();});
 assert.deepEqual(f.calls,['prepare','run','cancel']);assert.ok(document.querySelector('[data-card="running"]'));
 assert.equal(f.button('Stopping review…').disabled,true);assert.match(document.body.textContent??'',/Waiting for the review and cancellation to settle/);
 f.review.resolve({...result,status:'CANCELLED',responseText:'',diagnostics:{...result.diagnostics,notice:'Stopped locally; remote quiescence unconfirmed.'}});await f.tick();
 assert.equal(document.querySelector('[data-card="running"]')===null,true);assert.match(document.body.textContent??'',/Cross-Review cancelled/);assert.match(document.body.textContent??'',/remote quiescence unconfirmed/);
}));
