import {test} from 'node:test';
import assert from 'node:assert/strict';
import {installWindowCaptionInset} from './window-caption.js';
import {chromeWindowOptions} from '../main/window-chrome.js';
function fixture(platform='win32',ready=true){
 const win=new EventTarget(),doc=new EventTarget(),values=new Map<string,string>();let zoom=1,reads=0;
 const root={style:{setProperty:(k:string,v:string)=>values.set(k,v)}};
 Object.assign(doc,{documentElement:ready?root:null});
 const stop=installWindowCaptionInset(win as Window,doc as Document,()=>{reads++;return zoom;},platform);
 return {win,doc,root,values,stop,setZoom:(z:number)=>{zoom=z;},reads:()=>reads,inset:()=>Number.parseFloat(values.get('--window-caption-inset')??'NaN')};
}
test('caption DIP exclusion survives actual supported zoom range and simulated display scales',()=>{
 const f=fixture();const nativeHeight=chromeWindowOptions('win32','dark')!.titleBarOverlay.height;
 for(const zoom of [1.2**-4,0.5,0.75,1,1.25,1.5,2,1.2**4])for(const scale of [1,1.25,1.5,2]){
  f.setZoom(zoom);f.win.dispatchEvent(new Event('resize'));
  assert.ok(Math.abs(f.inset()*zoom*scale-nativeHeight*scale)<1e-8);
 }
 // Causal negative control: the previous CSS-only 38px fallback reserves only
 // 19 DIP at 50% zoom. This is arithmetic, not a rendered/native observation.
 assert.ok(38*0.5<nativeHeight);f.stop();
});
test('early preload waits for DOM creation and refreshes after restored-window resize',()=>{
 const f=fixture('win32',false);assert.equal(f.values.size,0);f.setZoom(0.5);
 Object.assign(f.doc,{documentElement:f.root});f.doc.dispatchEvent(new Event('DOMContentLoaded'));assert.equal(f.inset(),76);
 f.setZoom(0.75);f.win.dispatchEvent(new Event('resize'));assert.equal(f.inset(),38/0.75);f.stop();
});
test('non-Windows does not reserve a client-area caption or query Electron zoom',()=>{
 for(const platform of ['darwin','linux']){const f=fixture(platform);f.win.dispatchEvent(new Event('resize'));assert.equal(f.reads(),0);assert.equal(f.values.size,0);f.stop();}
});
test('invalid measurements retain the last valid value; disposal removes callbacks',()=>{
 const f=fixture();f.setZoom(0.5);f.win.dispatchEvent(new Event('resize'));
 for(const z of [0,-1,Infinity,NaN]){f.setZoom(z);f.win.dispatchEvent(new Event('resize'));assert.equal(f.inset(),76);}
 f.stop();const reads=f.reads();f.win.dispatchEvent(new Event('resize'));f.doc.dispatchEvent(new Event('DOMContentLoaded'));assert.equal(f.reads(),reads);
});
test('unavailable zoom measurement cannot break preload initialization',()=>{
 const win=new EventTarget(),doc=new EventTarget();Object.assign(doc,{documentElement:{style:{setProperty:()=>assert.fail('invalid measurement')}}});
 const stop=installWindowCaptionInset(win as Window,doc as Document,()=>{throw Error('synthetic unavailable probe');},'win32');
 assert.doesNotThrow(()=>win.dispatchEvent(new Event('resize')));stop();
});
