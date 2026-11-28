import {createRequire} from 'node:module';
import {it} from 'node:test';
import assert from 'node:assert/strict';
import * as React from 'react';
import {MessageFileCard} from './message-file-card.js';
import type {MessageAttachmentReceipt,MessageFileResult} from '@muse-code-desktop/shared-contracts';

it('fences delayed file actions across close/reopen and chat replacement while preserving current actions',async()=>{
 const {JSDOM}=createRequire(`${process.cwd()}/package.json`)('jsdom');
 const dom=new JSDOM('<!doctype html><html><body></body></html>',{url:'http://localhost/',pretendToBeVisual:true});
 const globals=['window','document','navigator','HTMLElement','Element','HTMLInputElement','Event','MouseEvent','Node','MutationObserver','getComputedStyle','requestAnimationFrame','cancelAnimationFrame'];
 const previous=new Map(globals.map(k=>[k,Object.getOwnPropertyDescriptor(globalThis,k)]));
 for(const k of globals)Object.defineProperty(globalThis,k,{configurable:true,value:typeof dom.window[k]==='function'&&(k.endsWith('AnimationFrame')||k==='getComputedStyle')?dom.window[k].bind(dom.window):dom.window[k]});
 const [{createRoot},{flushSync}]=await Promise.all([import('react-dom/client'),import('react-dom')]);
 const host=document.createElement('main');document.body.append(host);const root=createRoot(host);
 const file:MessageAttachmentReceipt={id:'file-a',runId:'run-a',name:'report.txt',bytes:4,sha256:'a'.repeat(64),mediaType:'text/plain',direction:'generated',creationState:'completed'};
 let pending:{resolve:(r:MessageFileResult)=>void;reject:(e:Error)=>void}|undefined;
 const calls:{owner:string;action:string}[]=[];
 dom.window.museCode={messageFile:async(owner:string,_message:string,_id:string,action:string)=>{calls.push({owner,action});if(action==='preview')return{state:'available',text:'DATA'};return new Promise<MessageFileResult>((resolve,reject)=>{pending={resolve,reject};});}};
 const tick=async(fn:()=>void=()=>{})=>{flushSync(fn);await new Promise(r=>setTimeout(r,15));};
 const button=(name:string)=>Array.from(document.querySelectorAll<HTMLButtonElement>('button')).find(b=>(b.getAttribute('aria-label')??b.textContent?.trim())===name)!;
 const render=(owner:string)=>root.render(<MessageFileCard owner={owner} messageId={'message-'+owner} file={file}/>);
 try{
  await tick(()=>render('A'));await tick(()=>button('Preview report.txt 4 bytes').click());
  assert.match(document.body.textContent??'',/DATA/);
  await tick(()=>{button('Save a copy…').click();button('Save a copy…').click();});
  assert.equal(calls.filter(c=>c.action==='save').length,1,'rapid duplicate actions dispatch once');
  const old=pending!;await tick(()=>button('Close').click());await tick(()=>button('Preview report.txt 4 bytes').click());
  old.reject(Error('late old action'));await tick();
  assert.doesNotMatch(document.body.textContent??'',/action was refused/);
  assert.equal(button('Save a copy…').disabled,false,'old action cannot leave reopened dialog busy');
  await tick(()=>button('Save a copy…').click());pending!.resolve({cancelled:true});await tick();
  assert.match(document.body.textContent??'',/Save cancelled/,'current cancellation is truthful');
  await tick(()=>button('Save a copy…').click());const ownerA=pending!;
  await tick(()=>render('B'));assert.equal(document.querySelector('[role="dialog"]'),null,'new owner starts closed');
  await tick(()=>button('Preview report.txt 4 bytes').click());ownerA.resolve({saved:true});await tick();
  assert.doesNotMatch(document.body.textContent??'',/Exact copy saved|Save cancelled/);
  await tick(()=>button('Reveal original in Explorer').click());assert.deepEqual(calls.at(-1),{owner:'B',action:'reveal'});
  pending!.resolve({retained:false});await tick();assert.match(document.body.textContent??'',/Original file revealed/);
 }finally{flushSync(()=>root.unmount());dom.window.close();for(const k of globals){const p=previous.get(k);if(p)Object.defineProperty(globalThis,k,p);else delete (globalThis as Record<string,unknown>)[k];}}
});
