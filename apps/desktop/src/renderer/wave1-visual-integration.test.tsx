import test from 'node:test';
import assert from 'node:assert/strict';
import {createRequire} from 'node:module';
import * as React from 'react';
import {renderToStaticMarkup} from 'react-dom/server';
import {GenUIView,toRichChartSource} from './genui-view.js';
import RichChart from './rich-chart.js';
import {parseChart} from './rich-chart-data.js';
import {receiptDisplayState,scalarText,compareCells} from './wave1-presentation.js';
import {PersonalReportCard} from './personal/report-card.js';
import {ResultsPanel} from './muxbot/results.js';
import {TestsPanel} from './muxbot/panels.js';
import {Inspector} from './muxbot/inspector.js';
import {aggregateUsage} from './muxbot/ledger.js';
import {useSettingsDraft,clearSettingsDraft} from './muxbot/settings-drafts.js';
import type {GenUIViewBlock} from '../shared/genui-view.js';
import type {StudioReportContext,StudioReportNotice} from '../personal/notices.js';
import type {MuxBotDetail,MuxUsageRecord} from '../muxbot/contracts.js';
import type {MuxBotState} from './muxbot/state.js';

const JSDOM=createRequire(import.meta.url)('jsdom').JSDOM;
const chart:Extract<GenUIViewBlock,{type:'chart'}>={id:'temperatures',type:'chart',kind:'line',title:'درجات الحرارة و Revenue / Target',xKey:'day',series:[{key:'revenue',label:'Revenue'},{key:'target',label:'Target'}],data:[{day:'A',revenue:-10,target:0.00042},{day:'B',revenue:0,target:1.23456},{day:'C',revenue:10,target:null}]};
const notice:StudioReportNotice={kind:'studio-report',eventId:'e',reportVersion:'v1',deliveryKey:'d',routeId:'grant-1',projectId:'p',officeId:'o',jobId:'j',projectName:'Synthetic project',officeName:'Research',title:'تقرير عربي طويل عن مقارنة النتائج والأدلة الأصلية',status:'completed',sourceAt:'2026-10-10T00:00:00Z',sentAt:'2026-10-10T00:01:00Z',summary:'| Fact | Value |\n| --- | --- |\n| Sample | 0.00042 |\n\n```ts\nconst result = true;\n```',provenance:{stepIds:['s']}};
const context:StudioReportContext={ref:{messageId:'m',projectId:'p',officeId:'o',jobId:'j',reportVersion:'v1',routeId:'grant-1',sourceHash:'host-hash'},title:'Synthetic report',text:'Accepted source',sourceAt:notice.sourceAt,truncated:false};
function deferred<T>(){let resolve!:(v:T)=>void,reject!:(e:Error)=>void;const promise=new Promise<T>((a,b)=>{resolve=a;reject=b;});return {promise,resolve,reject};}
async function domFixture(){
 const dom=new JSDOM('<html><body><main></main></body></html>',{url:'http://localhost/'});
 dom.window.matchMedia=()=>({matches:true,addEventListener(){},removeEventListener(){}});
 dom.window.ResizeObserver=class {observe(){} unobserve(){} disconnect(){}};
 dom.window.requestAnimationFrame=(fn:FrameRequestCallback)=>dom.window.setTimeout(()=>fn(0),16);
 dom.window.cancelAnimationFrame=(id:number)=>dom.window.clearTimeout(id);
 for(const key of ['window','document','navigator','HTMLElement','HTMLInputElement','HTMLTextAreaElement','HTMLSelectElement','Node','Event','MouseEvent','CustomEvent','MutationObserver'])Object.defineProperty(globalThis,key,{configurable:true,value:key==='window'?dom.window:key==='document'?dom.window.document:dom.window[key]});
 dom.window.HTMLElement.prototype.scrollIntoView=()=>{};
 const {createRoot}=await import('react-dom/client');const {flushSync}=await import('react-dom');
 const host=document.querySelector('main')!,root=createRoot(host);
 const tick=async(fn=()=>{})=>{flushSync(fn);await new Promise(r=>setTimeout(r,10));};
 return {dom,host,root,tick,render:async(el:React.ReactElement)=>tick(()=>root.render(el)),button:(name:string)=>Array.from(host.querySelectorAll('button')).find(e=>e.textContent?.trim()===name)!,close:()=>{flushSync(()=>root.unmount());dom.window.close();}};
}

test('lossless host chart projection retains every series, kind, signed value, gap and decimal',()=>{
 for(const kind of ['line','bar','area'] as const){
  const source=toRichChartSource({...chart,kind}),parsed=parseChart(source);
  assert.equal(parsed.data?.type,kind);assert.deepEqual(parsed.data?.series,chart.series);assert.deepEqual(parsed.data?.data,chart.data);
 }
 assert.equal(scalarText(0.00042),'0.00042');assert.equal(scalarText(1.23456),'1.23456');assert.equal(scalarText(null),'Unavailable');
 assert.ok(compareCells(-10,-2)<0);assert.ok(compareCells(0.00042,0.0042)<0);
});
test('all-null chart reports no data, and never manufactures a semantic total',()=>{
 const source=toRichChartSource({...chart,data:[{day:'A',revenue:null,target:null}]});
 const html=renderToStaticMarkup(<RichChart block={{id:'null',language:'mux-chart',source,complete:true,provenance:'model-text'}}/>);
 assert.match(html,/No numeric data supplied/);assert.doesNotMatch(html,/Observed total|Sum of|Total: 0/);
});
test('receipt presentation retains timeout, not-run, unknown and unresolved independently of skip',()=>{
 const cases=[['completed','passed'],['failed','failed'],['skipped','skipped'],['unresolved','unresolved'],['running','unresolved'],['timeout','timeout'],['NOT_RUN','not-run'],['UNKNOWN','unknown'],['new-state-not-mapped','unknown']] as const;
 for(const [state,want]of cases)assert.equal(receiptDisplayState({state}),want);
 assert.equal(receiptDisplayState({state:'completed',exitCode:1}),'failed');
 const detail={invocations:[{id:'inv',botId:'b',stage:'execute',startedAt:notice.sourceAt,finishedAt:notice.sentAt,toolReceipts:cases.map(([state])=>({state,exitCode:state==='UNKNOWN'?1:null,title:'test '+state,kind:'test',output:'Original '+state}))}],bots:[],offices:[]} as unknown as MuxBotDetail;
 const html=renderToStaticMarkup(<TestsPanel detail={detail}/>);
 for(const text of ['1 skipped','2 unresolved','1 timeout','1 not run','2 unknown'])assert.ok(html.includes(text),text);
 assert.match(html,/Original timeout/);assert.match(html,/Original new-state-not-mapped/);
 assert.match(html,/mb-state-pending"><bdi>UNKNOWN<\/bdi>/);
});
test('Arabic table headings and cells establish direction; exact numbers survive filtering and signed sorting',async()=>{
 const d=await domFixture();try{
  await d.render(<GenUIView messageId="m" spec={{version:1,id:'a',title:'عنوان عربي طويل',blocks:[{id:'t',type:'table',title:'مقارنة عربية',columns:['الاسم','القيمة'],rows:[['مختلط BTCUSDT\nسطر ثان',0.00042],['Negative',-2],['More negative',-10]]}]}}/>);
  assert.equal(d.host.querySelector('th')?.getAttribute('dir'),'rtl');assert.equal(d.host.querySelector('.msg-code-head')?.getAttribute('dir'),'rtl');
  assert.equal(d.host.querySelector('tbody td')?.getAttribute('dir'),'rtl');
  assert.ok(d.host.textContent?.includes('0.00042'));
  const sort=d.host.querySelectorAll('th button')[1] as HTMLButtonElement;await d.tick(()=>sort.click());
  assert.equal(d.host.querySelector('tbody tr')?.textContent,'More negative-10');
  assert.equal(d.host.querySelectorAll('tbody tr')[2].textContent,'مختلط BTCUSDT\nسطر ثان0.00042');
 }finally{d.close();}
});
test('host chart renders both series and an honest signed zero baseline; table reveals all exact values',async()=>{
 const d=await domFixture();try{
  const source=toRichChartSource({...chart,kind:'bar'});
  Object.defineProperty(globalThis,'ResizeObserver',{configurable:true,value:class {observe(){} unobserve(){} disconnect(){}}});
  d.dom.window.HTMLElement.prototype.getBoundingClientRect=function(){const height=this.classList.contains('recharts-legend-wrapper')?20:260;return {x:0,y:0,left:0,top:0,right:600,bottom:height,width:600,height,toJSON(){}};};
  await d.render(<RichChart block={{id:'signed',language:'mux-chart',source,complete:true,provenance:'model-text'}}/>);
  assert.equal(d.host.querySelectorAll('.recharts-bar').length,2,d.host.innerHTML);
  assert.equal(d.host.querySelectorAll('.recharts-reference-line').length,1);
  await d.tick(()=>d.button('Data table').click());
  for(const value of ['-10','0.00042','1.23456','Unavailable','Revenue','Target'])assert.ok(d.host.textContent?.includes(value),value);
 }finally{d.close();}
});
test('report actions reject missing grants and wait for both host validation and composer acceptance',async()=>{
 const d=await domFixture();try{
  let calls=0;const grant=deferred<any>(),accepted=deferred<any>();
  (window as any).muxPersonal={studioReportOpen:()=>grant.promise,studioReportContext:async()=>{calls++;return {ok:true,value:context};}};
  await d.render(<PersonalReportCard notice={notice} botId="b" messageId="m" recipientName="Synthetic" onDiscuss={()=>accepted.promise}/>);
  assert.equal(d.host.querySelector('.mxw1-head')?.getAttribute('dir'),'rtl');
  assert.ok(d.button('Discuss this report').disabled);
  await d.tick(()=>grant.resolve({ok:false,error:{message:'Missing grant'}}));
  assert.ok(d.button('Discuss this report').disabled);assert.match(d.host.textContent!,/Missing grant/);assert.equal(calls,0);
  (window as any).muxPersonal.studioReportOpen=async()=>({ok:true,value:{projectId:'p',officeId:'o',jobId:'j'}});
  await d.tick(()=>d.button('Check access again').click());
  await d.tick(()=>d.button('Discuss this report').click());
  assert.match(d.host.textContent!,/Preparing a draft/);assert.doesNotMatch(d.host.textContent!,/Draft prepared/);
  await d.tick(()=>accepted.resolve({ok:false}));
  assert.match(d.host.textContent!,/did not accept/);assert.doesNotMatch(d.host.textContent!,/Draft prepared/);
 }finally{d.close();}
});
test('report late results cannot cross entity/revision; rejected promises and source mismatches cannot claim success',async()=>{
 const d=await domFixture();try{
  const late=deferred<any>();let drafted=0;
  (window as any).muxPersonal={studioReportOpen:async()=>({ok:true,value:{projectId:'p',officeId:'o',jobId:'j'}}),studioReportContext:()=>late.promise};
  await d.render(<PersonalReportCard notice={notice} botId="b" messageId="m" recipientName="A" onDiscuss={()=>{drafted++;}}/>);
  await d.tick(()=>d.button('Discuss this report').click());
  await d.render(<PersonalReportCard notice={{...notice,reportVersion:'v2'}} botId="b2" messageId="m2" recipientName="B" onDiscuss={()=>{drafted++;}}/>);
  await d.tick(()=>late.resolve({ok:true,value:context}));assert.equal(drafted,0);assert.doesNotMatch(d.host.textContent!,/Draft prepared/);
  (window as any).muxPersonal.studioReportContext=async()=>({ok:true,value:context});
  await d.tick(()=>d.button('Discuss this report').click());assert.match(d.host.textContent!,/context changed/);assert.equal(drafted,0);
  (window as any).muxPersonal.studioReportContext=async()=>{throw Error('Synthetic rejection');};
  await d.tick(()=>d.button('Discuss this report').click());assert.match(d.host.textContent!,/discussion is unavailable/);assert.doesNotMatch(d.host.textContent!,/Draft prepared/);
 }finally{d.close();}
});
test('validated report prepares once, retains rich source and deep link target without sending',async()=>{
 const d=await domFixture();try{
  let drafted=0,target:any;
  (window as any).muxPersonal={studioReportOpen:async()=>({ok:true,value:{projectId:'p',officeId:'o',jobId:'j'}}),studioReportContext:async()=>({ok:true,value:context}),studioReportFetch:async()=>({ok:true,value:{...notice}})};
  window.addEventListener('muxcode:studio-report-open',e=>target=(e as CustomEvent).detail);
  await d.render(<PersonalReportCard notice={notice} botId="b" messageId="m" recipientName="A" onDiscuss={()=>{drafted++;return true;}}/>);
  await d.tick(()=>{d.button('Discuss this report').click();d.button('Discuss this report').click();});assert.equal(drafted,1);assert.match(d.host.textContent!,/Draft prepared/);
  await d.tick(()=>d.button('Show source report').click());assert.ok(d.host.querySelector('.pm-studio-report-source table'));assert.ok(d.host.querySelector('.pm-studio-report-source code'));
  await d.tick(()=>d.button('Open original').click());assert.deepEqual(target,{projectId:'p',officeId:'o',jobId:'j'});
 }finally{d.close();}
});
test('settings drafts survive A/B switches within their own revision and never become another bot draft',async()=>{
 const d=await domFixture();const keys=['qa-A@1','qa-B@1','qa-A@2'];for(const k of keys)clearSettingsDraft(k);
 function Form({id}:{id:string}){const [value,set]=useSettingsDraft(id,'instructions',id+' initial');return <><p>{value}</p><button onClick={()=>set('A unsaved')}>Edit</button></>;}
 try{await d.render(<Form key={keys[0]} id={keys[0]}/>);await d.tick(()=>d.button('Edit').click());await d.render(<Form key={keys[1]} id={keys[1]}/>);assert.equal(d.host.querySelector('p')?.textContent,'qa-B@1 initial');await d.render(<Form key={keys[0]} id={keys[0]}/>);assert.equal(d.host.querySelector('p')?.textContent,'A unsaved');await d.render(<Form key={keys[2]} id={keys[2]}/>);assert.equal(d.host.querySelector('p')?.textContent,'qa-A@2 initial');}finally{d.close();for(const k of keys)clearSettingsDraft(k);}
});
test('actual Inspector preserves dirty bot drafts, fences revision drift and rejects late completion across entities',async()=>{
 const d=await domFixture();try{
  const bot=(id:string)=>({id,officeId:'o',name:id,slotKey:id==='A'?'manager':'coordinator',roleId:id==='A'?'manager':'coordinator',seatRole:id==='A'?'manager':'coordinator',revision:1,enabled:true,engineKind:'local',workspaceBinding:{kind:'inherit'},permissionPolicy:'ask',instructions:id+' original',specialization:null});
  let detail={project:{id:'inspector-qa',name:'Fixture'},offices:[{id:'o',type:'management',name:'Management',enabled:true,revision:1,slots:{manager:'A',coordinator:'B'}}],bots:[bot('A'),bot('B')],jobs:[],invocations:[]} as unknown as MuxBotDetail;
  const saved=deferred<any>();let calls=0,payload:any;
  const state={catalog:null,error:null,call:async(fn:any)=>fn({updateBot:(value:any)=>{calls++;payload=value;return saved.promise;}})} as unknown as MuxBotState;
  const render=(id:string)=>d.render(<Inspector state={state} detail={detail} selected={{kind:'bot',id}} onSelect={()=>{}} bare/>);
  await render('A');await d.tick(()=>d.button('Edit').click());
  const edit=d.host.querySelector('textarea')!;
  const {Simulate}=await import('react-dom/test-utils');
  await d.tick(()=>{edit.value='A unsaved Arabic تعليمات';Simulate.change(edit);});
  await render('B');await d.tick(()=>d.button('Edit').click());assert.equal(d.host.querySelector('textarea')?.value,'B original');
  await render('A');await d.tick(()=>d.button('Edit').click());assert.equal(d.host.querySelector('textarea')?.value,'A unsaved Arabic تعليمات');
  detail={...detail,bots:detail.bots.map(b=>b.id==='A'?{...b,revision:2}:b)};
  await render('A');assert.ok(d.button('Save').disabled);assert.match(d.host.textContent!,/changed while editing/);
  await render('B');await d.tick(()=>d.button('Edit').click());await d.tick(()=>{d.button('Save').click();d.button('Save').click();});assert.equal(calls,1);assert.equal(payload.botId,'B');assert.equal(payload.revision,1);
  await render('A');await d.tick(()=>d.button('Edit').click());assert.equal(d.host.querySelector('textarea')?.value,'A original');
  await d.tick(()=>saved.resolve(detail));assert.ok(d.host.querySelector('textarea'));assert.equal(d.host.querySelector('textarea')?.value,'A original');
 }finally{d.close();}
});

test('canonical usage preserves unavailable and cache writes without adding overlapping fields',()=>{
 const none=aggregateUsage([]);assert.equal(none.total,null);assert.equal(none.input,null);
 const totals=aggregateUsage([{inputTokens:100,outputTokens:20,cacheReadTokens:80,cacheWriteTokens:10,reasoningTokens:5,totalTokens:120,confidence:'exact'} as MuxUsageRecord]);assert.equal(totals.total,120);assert.equal(totals.cacheWrite,10);assert.equal(totals.reasoning,5);
});
test('Results keeps all linked outputs, independent filters, raw evidence and replay isolation',async()=>{
 const d=await domFixture();try{
  let reads=0;
  const inv=(id:string,officeId:string)=>({id,jobId:'j',botId:id,stepId:id,stage:'execute',status:'completed',resultText:'| Original | Value |\n|---|---|\n| '+id+' | 0.00042 |',finishedAt:notice.sentAt,failureCode:null,toolReceipts:[]});
  const invs=[inv('i1','o1'),inv('i2','o2')];
  const job={id:'j',projectId:'p',state:'completed',objective:'Synthetic multiple outputs',createdAt:notice.sourceAt,route:invs.map((i,n)=>({stepId:i.id,invocationId:i.id,botId:i.id,officeId:'o'+(n+1),status:'completed'})),results:{i1:{summary:'One'},i2:{summary:'Two'}}};
  const detail={project:{id:'p',name:'Synthetic',templateId:'custom'},jobs:[job],invocations:invs,bots:[],offices:[{id:'o1',name:'First'},{id:'o2',name:'Second'}]} as unknown as MuxBotDetail;
  const state={deltas:{},api:{usage:async()=>{reads++;return {ok:true,value:[]};}}} as unknown as MuxBotState;
  (window as any).muxPersonal={studioDeliveryState:async()=>{reads++;return {ok:true,value:'not-requested'};}};
  await d.render(<ResultsPanel detail={detail} state={state} readOnly/>);
  assert.equal(d.host.querySelectorAll('.mb-result-final').length,2);assert.equal(d.host.querySelectorAll('[data-inv-id]').length,2);assert.equal(reads,0);
  const select=d.host.querySelectorAll('select')[1];await d.tick(()=>{select.value='o1';select.dispatchEvent(new Event('change',{bubbles:true}));});
  assert.equal(d.host.querySelectorAll('.mb-result-final').length,1);assert.equal(d.host.querySelector('select')?.value,'');
  await d.tick(()=>d.button('View original output and evidence').click());assert.equal((d.host.querySelector('[data-inv-id]') as HTMLDetailsElement).open,true);
  await d.render(<ResultsPanel detail={{...detail,project:{...detail.project,id:'other'}}} state={state} readOnly/>);
  assert.equal(d.host.querySelectorAll('select')[1].value,'');assert.equal(d.host.querySelectorAll('[data-inv-id]').length,2);assert.equal(reads,0);
 }finally{d.close();}
});
