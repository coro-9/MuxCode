import * as React from 'react';
import {it} from 'node:test';
import assert from 'node:assert/strict';
import {renderToStaticMarkup} from 'react-dom/server';
import {findMessageHits,shortcutCommand} from './productivity.js';
import {ThinkingControl} from './thinking-control.js';
it('physical shortcuts support English/Arabic layouts and respect composition',()=>{
  const e={code:'KeyP',key:'ح',ctrlKey:true,metaKey:false,shiftKey:true,altKey:false,isComposing:false,keyCode:80};
  assert.equal(shortcutCommand(e),'command-palette');assert.equal(shortcutCommand({...e,isComposing:true}),undefined);
  assert.equal(shortcutCommand({...e,code:'',key:'؛'}),'command-palette');
  assert.equal(shortcutCommand({...e,code:'KeyF',shiftKey:false}),'current-find');assert.equal(shortcutCommand({...e,code:'KeyK',shiftKey:false}),'search');
});
it('current-chat find is literal, stable and bounded',()=>{
  assert.deepEqual(findMessageHits([{id:'a',text:'A.* a.* مرحباً'}],'a.*').map(h=>[h.id,h.offset]),[['a',0],['a',4]]);
  assert.equal(findMessageHits([{id:'a',text:'x'.repeat(300000)}],'x').length,2000);
});
it('Thinking uses real ticks, separate Auto, and truthful unknown state',()=>{
  const html=renderToStaticMarkup(<ThinkingControl owner="a" capability={{status:'supported',kind:'effort',options:[{nativeValue:'low',label:'Low'},{nativeValue:'xhigh',label:'XHigh'}],defaultNativeValue:'low',appliesTo:'nextTurn',source:'liveCatalog',runtimeVersion:'fixture',reset:'explicitDefault'}} selection={{mode:'native',nativeValue:'xhigh'}} pending={false} onCommit={()=>{}}/>);
  assert.match(html,/type="range"/);assert.match(html,/max="1"/);assert.match(html,/Auto · Provider default/);assert.doesNotMatch(html,/Ultra/);
  const unknown=renderToStaticMarkup(<ThinkingControl owner="b" selection={{mode:'providerDefault'}} pending={false} onCommit={()=>{}}/>);assert.doesNotMatch(unknown,/type="range"/);assert.match(unknown,/Model-managed/);
});
