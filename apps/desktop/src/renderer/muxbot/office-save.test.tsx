import test from 'node:test';
import assert from 'node:assert/strict';
import {createRequire} from 'node:module';
import * as React from 'react';
import {Inspector} from './inspector.js';
import type {MuxBotDetail} from '../../muxbot/contracts.js';
import type {MuxBotState} from './state.js';

const JSDOM=createRequire(import.meta.url)('jsdom').JSDOM;
let nextProject=0;
function deferred<T>() {let resolve!:(v:T)=>void,reject!:(e:unknown)=>void;const promise=new Promise<T>((a,b)=>{resolve=a;reject=b;});return {promise,resolve,reject};}
async function fixture() {
  const dom=new JSDOM('<html><body><main></main></body></html>',{url:'http://localhost/'});
  dom.window.matchMedia=()=>({matches:true,addEventListener(){},removeEventListener(){}});
  dom.window.ResizeObserver=class {observe(){} unobserve(){} disconnect(){}};
  dom.window.requestAnimationFrame=(fn:FrameRequestCallback)=>dom.window.setTimeout(()=>fn(0),16);
  dom.window.cancelAnimationFrame=(id:number)=>dom.window.clearTimeout(id);
  for(const key of ['window','document','navigator','HTMLElement','HTMLInputElement','HTMLTextAreaElement','HTMLSelectElement','Node','Event','MouseEvent','CustomEvent','MutationObserver'])Object.defineProperty(globalThis,key,{configurable:true,value:key==='window'?dom.window:key==='document'?dom.window.document:dom.window[key]});
  dom.window.HTMLElement.prototype.scrollIntoView=()=>{};
  const {createRoot}=await import('react-dom/client'),{flushSync}=await import('react-dom'),{Simulate}=await import('react-dom/test-utils');
  const host=document.querySelector('main')!,root=createRoot(host);
  const tick=async(fn:()=>void=()=>{})=>{flushSync(fn);await new Promise(r=>setTimeout(r,10));};
  const projectId='office-save-'+(++nextProject);
  const office=(id:string)=>({id,type:'work',name:id==='A'?'Alpha':'Beta',description:id==='A'?'Purpose A':'Purpose B',enabled:true,revision:1,slots:{},workflowProfile:'x',department:'custom',capabilities:[]});
  let detail={project:{id:projectId,name:'Synthetic'},offices:[office('A'),office('B')],bots:[],jobs:[],invocations:[],links:[]} as unknown as MuxBotDetail;
  const calls:{payload:any,gate:ReturnType<typeof deferred<MuxBotDetail|null>>}[]=[];
  const state={catalog:null,error:null,call:async(fn:any)=>fn({updateOffice:(payload:any)=>{const gate=deferred<MuxBotDetail|null>();calls.push({payload,gate});return gate.promise;}})} as unknown as MuxBotState;
  let selected='A';
  const render=async(id=selected,newDetail=detail)=>{selected=id;detail=newDetail;await tick(()=>root.render(<Inspector state={state} detail={detail} selected={{kind:'office',id}} onSelect={()=>{}} bare/>));};
  const field=(key:'name'|'purpose')=>host.querySelector(`[aria-label="Office ${key}"]`) as HTMLInputElement|HTMLTextAreaElement;
  const edit=(key:'name'|'purpose',value:string)=>tick(()=>{field(key).value=value;Simulate.change(field(key));});
  const blur=(key:'name'|'purpose')=>tick(()=>Simulate.blur(field(key)));
  const success=(index:number,overrides:Record<string,unknown>={})=>{const p=calls[index].payload;const result={...detail,project:{...detail.project,id:p.projectId},offices:detail.offices.map(o=>o.id===p.officeId?{...o,name:p.name,description:p.description,revision:p.revision+1,...overrides}:o)};return tick(()=>calls[index].gate.resolve(result));};
  const remote=async(changes:Record<string,unknown>)=>render(selected,{...detail,offices:detail.offices.map(o=>o.id===selected?{...o,...changes}:o)});
  return {host,calls,tick,render,field,edit,blur,success,remote,Simulate,get detail(){return detail;},close:()=>{flushSync(()=>root.unmount());dom.window.close();}};
}

test('same-tick double blur admits exactly one updateOffice at revision 1',async()=>{
  const f=await fixture();try{await f.render();await f.edit('name','Alpha edited');await f.tick(()=>{f.Simulate.blur(f.field('name'));f.Simulate.blur(f.field('purpose'));});assert.equal(f.calls.length,1);assert.equal(f.calls[0].payload.revision,1);await f.success(0);await f.blur('name');assert.equal(f.calls.length,1);}finally{f.close();}
});
test('consecutive distinct Name and Purpose blurs serialize and advance revision while props lag',async()=>{
  const f=await fixture();try{await f.render();await f.edit('name','Alpha edited');await f.blur('name');await f.edit('purpose','New purpose');await f.blur('purpose');assert.equal(f.calls.length,1);await f.success(0);assert.equal(f.calls.length,2);assert.deepEqual(f.calls.map(c=>[c.payload.revision,c.payload.name,c.payload.description]),[[1,'Alpha edited','Purpose A'],[2,'Alpha edited','New purpose']]);await f.success(1);await f.blur('purpose');assert.equal(f.calls.length,2);assert.equal(f.field('purpose').value,'New purpose');}finally{f.close();}
});
test('Purpose then Name preserves both distinct edits during delayed completion',async()=>{
  const f=await fixture();try{await f.render();await f.edit('purpose','Purpose first');await f.blur('purpose');await f.edit('name','Name second');await f.blur('name');await f.success(0);assert.equal(f.calls.length,2);assert.equal(f.calls[1].payload.name,'Name second');assert.equal(f.calls[1].payload.description,'Purpose first');await f.success(1);}finally{f.close();}
});
test('unblurred newer edit survives success and A-B-A until explicitly blurred',async()=>{
  const f=await fixture();try{await f.render();await f.edit('name','Saved name');await f.blur('name');await f.edit('purpose','Still typing');await f.success(0);assert.equal(f.calls.length,1);await f.render('B');assert.equal(f.field('purpose').value,'Purpose B');await f.render('A');assert.equal(f.field('name').value,'Saved name');assert.equal(f.field('purpose').value,'Still typing');await f.blur('purpose');assert.equal(f.calls.length,2);assert.equal(f.calls[1].payload.revision,2);await f.success(1);}finally{f.close();}
});
test('rapid A-B-A while pending shares synchronous admission and preserves the newer A draft',async()=>{
  const f=await fixture();try{await f.render();await f.edit('name','A sent');await f.blur('name');await f.render('B');await f.edit('purpose','B draft');await f.render('A');assert.equal(f.field('name').value,'A sent');await f.edit('purpose','A newer');await f.blur('purpose');assert.equal(f.calls.length,1);await f.success(0);assert.equal(f.calls.length,2);assert.equal(f.calls[1].payload.officeId,'A');await f.success(1);await f.render('B');assert.equal(f.field('name').value,'Beta');assert.equal(f.field('purpose').value,'B draft');}finally{f.close();}
});
test('late A success while B is visible cannot overwrite B and remains acknowledged on return',async()=>{
  const f=await fixture();try{await f.render();await f.edit('name','A acknowledged');await f.blur('name');await f.render('B');await f.edit('name','B unsaved');await f.success(0);assert.equal(f.field('name').value,'B unsaved');await f.render('A');assert.equal(f.field('name').value,'A acknowledged');await f.blur('name');assert.equal(f.calls.length,1);}finally{f.close();}
});
test('identical office IDs in different projects retain independent drafts and pending saves',async()=>{
  const f=await fixture();try{await f.render();const original=f.detail;await f.edit('name','Project one draft');await f.blur('name');await f.render('A',{...original,project:{...original.project,id:original.project.id+'-other'}});assert.equal(f.field('name').value,'Alpha');await f.edit('purpose','Project two draft');await f.success(0);assert.equal(f.field('name').value,'Alpha');assert.equal(f.field('purpose').value,'Project two draft');await f.render('A',original);assert.equal(f.field('name').value,'Project one draft');assert.equal(f.field('purpose').value,'Purpose A');}finally{f.close();}
});
for(const failure of ['null','throw','same-revision','wrong-project','missing-office'] as const)test(`rejected ${failure} response retains both fields, releases admission, and does not auto-retry`,async()=>{
  const f=await fixture();try{await f.render();await f.edit('name','Keep name');await f.blur('name');await f.edit('purpose','Keep newer purpose');await f.blur('purpose');
    if(failure==='throw')await f.tick(()=>f.calls[0].gate.reject(Error('Synthetic rejected save')));
    else if(failure==='null')await f.tick(()=>f.calls[0].gate.resolve(null));
    else if(failure==='same-revision')await f.success(0,{revision:1});
    else if(failure==='wrong-project')await f.tick(()=>f.calls[0].gate.resolve({...f.detail,project:{...f.detail.project,id:'wrong'},offices:f.detail.offices.map(o=>({...o,revision:2}))}));
    else await f.tick(()=>f.calls[0].gate.resolve({...f.detail,offices:[]}));
    assert.equal(f.calls.length,1);assert.equal(f.field('name').value,'Keep name');assert.equal(f.field('purpose').value,'Keep newer purpose');assert.match(f.host.textContent!,/not saved|not accepted/i);
    await f.render('B');await f.render('A');assert.equal(f.field('purpose').value,'Keep newer purpose');await f.blur('purpose');assert.equal(f.calls.length,2);assert.equal(f.calls[1].payload.revision,1);await f.success(1);
  }finally{f.close();}
});
test('external revision drift blocks saves and preserves draft; explicit rebase adopts untouched remote field',async()=>{
  const f=await fixture();try{await f.render();await f.edit('name','Local name');await f.remote({revision:3,name:'Remote name',description:'Remote purpose'});await f.blur('name');assert.equal(f.calls.length,0);assert.equal(f.field('name').value,'Local name');assert.match(f.host.textContent!,/changed/);await f.render('B');await f.render('A');assert.equal(f.field('name').value,'Local name');const rebase=Array.from(f.host.querySelectorAll('button')).find(b=>b.textContent==='Keep edits on latest revision');assert.ok(rebase);await f.tick(()=>rebase.click());assert.equal(f.calls.length,0);assert.equal(f.field('purpose').value,'Remote purpose');await f.blur('name');assert.equal(f.calls[0].payload.revision,3);assert.equal(f.calls[0].payload.description,'Remote purpose');await f.success(0);}finally{f.close();}
});
test('remote advancement during pending save fences queued newer edits after late success',async()=>{
  const f=await fixture();try{await f.render();await f.edit('name','Saved name');await f.blur('name');await f.edit('purpose','New local purpose');await f.blur('purpose');await f.remote({revision:3,name:'New remote name',description:'New remote purpose'});await f.success(0);assert.equal(f.calls.length,1);assert.equal(f.field('purpose').value,'New local purpose');assert.match(f.host.textContent!,/changed/);await f.blur('purpose');assert.equal(f.calls.length,1);}finally{f.close();}
});
test('own revision refresh before response does not drop edits or block the serialized save',async()=>{
  const f=await fixture();try{await f.render();await f.edit('name','Own saved');await f.blur('name');await f.edit('purpose','Queued');await f.blur('purpose');await f.remote({revision:2,name:'Own saved'});await f.success(0);assert.equal(f.calls.length,2);assert.equal(f.calls[1].payload.revision,2);await f.success(1);}finally{f.close();}
});
test('clean Office fields follow new host revision without an unnecessary save',async()=>{
  const f=await fixture();try{await f.render();await f.remote({revision:2,name:'Fresh name',description:'Fresh purpose'});assert.equal(f.field('name').value,'Fresh name');assert.equal(f.field('purpose').value,'Fresh purpose');await f.blur('name');assert.equal(f.calls.length,0);}finally{f.close();}
});
test('edit and double blur in one React batch use synchronous latest field values',async()=>{
  const f=await fixture();try{await f.render();await f.tick(()=>{f.field('name').value='Same batch name';f.Simulate.change(f.field('name'));f.field('purpose').value='Same batch purpose';f.Simulate.change(f.field('purpose'));f.Simulate.blur(f.field('name'));f.Simulate.blur(f.field('purpose'));});assert.equal(f.calls.length,1);assert.equal(f.calls[0].payload.name,'Same batch name');assert.equal(f.calls[0].payload.description,'Same batch purpose');await f.success(0);}finally{f.close();}
});
test('whitespace fallback is acknowledged without repeated saves',async()=>{
  const f=await fixture();try{await f.render();await f.edit('name','   ');await f.blur('name');assert.equal(f.calls[0].payload.name,'Alpha');await f.success(0);assert.equal(f.field('name').value,'Alpha');await f.blur('name');assert.equal(f.calls.length,1);}finally{f.close();}
});
test('three delayed consecutive saves coalesce duplicate blurs without losing the latest same-field edit',async()=>{
  const f=await fixture();try{await f.render();await f.edit('name','Name 1');await f.blur('name');await f.edit('name','Name 2');await f.blur('name');await f.blur('purpose');await f.success(0);assert.equal(f.calls.length,2);await f.edit('name','Name 3');await f.blur('name');await f.edit('purpose','Purpose 3');await f.blur('purpose');await f.success(1);assert.equal(f.calls.length,3);assert.deepEqual(f.calls.map(c=>c.payload.revision),[1,2,3]);assert.equal(f.calls[2].payload.name,'Name 3');assert.equal(f.calls[2].payload.description,'Purpose 3');await f.success(2);await f.render('B');await f.render('A');assert.equal(f.field('name').value,'Name 3');assert.equal(f.field('purpose').value,'Purpose 3');await f.blur('name');assert.equal(f.calls.length,3);}finally{f.close();}
});
test('reverting a field to its original value while a save is pending still persists the reversion',async()=>{
  const f=await fixture();try{await f.render();await f.edit('name','Temporary');await f.blur('name');await f.edit('name','Alpha');await f.blur('name');await f.success(0);assert.equal(f.calls.length,2);assert.equal(f.calls[1].payload.name,'Alpha');assert.equal(f.calls[1].payload.revision,2);await f.success(1);assert.equal(f.field('name').value,'Alpha');}finally{f.close();}
});
test('late rejection keeps its local draft and message scoped to A while B is visible',async()=>{
  const f=await fixture();try{await f.render();await f.edit('purpose','A unsaved');await f.blur('purpose');await f.render('B');await f.edit('name','B unsaved');await f.tick(()=>f.calls[0].gate.resolve(null));assert.equal(f.field('name').value,'B unsaved');assert.doesNotMatch(f.host.textContent!,/not accepted/);await f.render('A');assert.equal(f.field('purpose').value,'A unsaved');assert.match(f.host.textContent!,/not accepted/);await f.blur('purpose');assert.equal(f.calls.length,2);await f.success(1);}finally{f.close();}
});
