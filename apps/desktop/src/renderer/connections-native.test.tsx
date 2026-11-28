// Exported effect/DOM regression; execute only in an isolated native renderer.
import * as React from 'react';
import {createRoot} from 'react-dom/client';
import {flushSync} from 'react-dom';
import {Connections} from './connections.js';
import type {PreloadApi,ProviderConnection,ProviderEvent,ProviderUsageSnapshot} from '@muse-code-desktop/shared-contracts';
export async function runConnectionsQuotaTests():Promise<string[]>{
  const checks:string[]=[],check=(ok:boolean,name:string)=>{if(!ok)throw Error(name);checks.push('PASS '+name);};
  const sleep=(ms:number)=>new Promise(r=>setTimeout(r,ms));
  const until=async(fn:()=>boolean)=>{for(let i=0;i<100;i++){if(fn())return;await sleep(10);}throw Error('Native fixture did not settle');};
  let scope:ProviderConnection={providerId:'codex',connectionId:'synthetic',runtimeId:'synthetic-runtime',generation:1,accountId:'a',state:'connected'};
  const value=(s:ProviderConnection,left:number):ProviderUsageSnapshot=>({...s,state:'available',fetchedAt:'2026-10-18T00:00:00Z',buckets:[{id:'account',label:'Shared account quota',remainingPercent:left,unlimited:false}]});
  let cached=value(scope,67),read=async()=>cached,reads=0;
  const listeners=new Set<(e:ProviderEvent)=>void>(),leases=new Set<string>();
  const api={providerList:async()=>[{descriptor:{id:'codex',name:'OpenAI Codex'},connection:scope}],providerUsage:async()=>{reads++;return read();},providerUsageVisible:async(id:string,visible:boolean)=>{if(visible)leases.add(id);else leases.delete(id);},onEvent:(channel:string,fn:(e:ProviderEvent)=>void)=>{if(channel==='provider:event')listeners.add(fn);return()=>{listeners.delete(fn);};}} as unknown as PreloadApi;
  const host=document.createElement('div');document.body.append(host);let root=createRoot(host),unmounted=false;
  const mount=()=>flushSync(()=>root.render(<Connections api={()=>api}/>));
  const remount=()=>{flushSync(()=>root.unmount());root=createRoot(host);mount();};
  try{
    mount();await until(()=>host.textContent?.includes('67% remaining')===true);
    check(reads===1,'Connections hydrates same-scope cached usage without a pushed event');
    remount();await until(()=>host.textContent?.includes('67% remaining')===true);
    check(reads===2,'Reopening Connections hydrates unchanged cache without requiring an event');
    cached=value({...scope,accountId:'foreign'},99);remount();await until(()=>reads===3);await sleep(30);
    check(host.querySelector('progress')===null,'Foreign-account cached response is rejected');
    let finish!:(v:ProviderUsageSnapshot)=>void;read=()=>new Promise(r=>{finish=r;});remount();await until(()=>typeof finish==='function');
    const old=scope;scope={...scope,accountId:'b',generation:2};cached=value(scope,42);read=async()=>cached;
    for(const listener of [...listeners])listener({type:'connection',connection:scope});
    await until(()=>host.textContent?.includes('42% remaining')===true);finish(value(old,99));await sleep(30);
    check(host.textContent?.includes('42% remaining')===true&&!host.textContent?.includes('99% remaining'),'Delayed old-account response cannot replace the new account cache');
    flushSync(()=>root.unmount());unmounted=true;
    check(listeners.size===0,'All Connections quota subscriptions released on unmount');
    check(leases.size===0,'Visibility lease released on unmount');
  }finally{if(!unmounted)flushSync(()=>root.unmount());host.remove();}
  return checks;
}
