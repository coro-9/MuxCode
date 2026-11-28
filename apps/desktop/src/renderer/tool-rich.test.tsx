import * as React from 'react';
import {it} from 'node:test';
import assert from 'node:assert/strict';
import {renderToStaticMarkup} from 'react-dom/server';
import {ToolRenderer,ToolTimeline,terminalStatus,mergeToolActivity} from './tool-timeline.js';
import {sanitizeToolActivity} from '@muse-code-desktop/shared-contracts';
import type {ToolActivity,OwnedToolActivity} from '@muse-code-desktop/shared-contracts';
const terminal:ToolActivity={invocationId:'t',kind:'terminal',title:'Test',state:'completed'};
it('tool file nominations are labeled references without claiming verified artifacts',()=>{
  const html=renderToStaticMarkup(<ToolTimeline events={[{...terminal,exitCode:0,files:['missing.txt','../outside.zip','missing.txt']}]} active={false} duration={null}/>);
  assert.match(html,/2 file references/);
  assert.doesNotMatch(html,/Verified local file|2 files|created files/);
});
it('terminal status requires actual exit evidence and preserves terminal outcomes',()=>{
  assert.equal(terminalStatus(terminal),'Status unavailable'); assert.equal(terminalStatus({...terminal,exitCode:null}),'Status unavailable');
  assert.equal(terminalStatus({...terminal,exitCode:0,stderr:'diagnostic'}),'Succeeded');
  assert.equal(terminalStatus({...terminal,exitCode:7}),'Failed');
  for(const [outcome,label] of [['timed-out','Timed out'],['cancelled','Cancelled'],['denied','Denied']] as const)assert.equal(terminalStatus({...terminal,outcome}),label);
  const html=renderToStaticMarkup(<ToolRenderer event={{...terminal,stdout:'pass',stderr:'diagnostic',truncated:true}}/>);
  assert.match(html,/stdout/);assert.match(html,/stderr/);assert.match(html,/Exit code unavailable/);assert.match(html,/truncated/);
  assert.match(renderToStaticMarkup(<ToolTimeline events={[terminal]} active={false} duration={null}/>),/Work status unavailable/);
});
it('cancelled and foreign-owned events cannot overwrite an owning result',()=>{
  const e:OwnedToolActivity={...terminal,providerId:'codex',conversationId:'a',runId:'r',generation:1,state:'stopped'};
  assert.equal(mergeToolActivity([e],{...e,state:'completed'})[0].state,'stopped');
  assert.equal(mergeToolActivity([e],{...e,conversationId:'b',state:'completed'}).length,2);
});
it('bounded projection preserves null exits and drops invented progress',()=>{
  const e=sanitizeToolActivity({...terminal,exitCode:null,output:'x'.repeat(30000),progress:{completed:3,total:2,scope:'tests'},durationMs:NaN})!;
  assert.equal(e.exitCode,null);assert.equal(e.output?.length,20000);assert.equal(e.truncated,true);assert.equal(e.progress,undefined);assert.equal(e.durationMs,undefined);
});
it('failed and stopped work remains visible with deferred successful output',()=>{
  const html=renderToStaticMarkup(<ToolTimeline events={[{...terminal,invocationId:'closed',exitCode:0,stdout:'CLOSED OUTPUT'},{...terminal,invocationId:'failed',state:'failed',stderr:'FAILURE DETAILS'},{...terminal,invocationId:'stopped',state:'stopped',output:'STOP DETAILS'}]} active={false} duration={null}/>);
  assert.match(html,/FAILURE DETAILS/);assert.match(html,/STOP DETAILS/);assert.doesNotMatch(html,/CLOSED OUTPUT/);
});

it('generic captured output can receive keyboard focus without altering bytes or trapping keys',()=>{
  const {createRequire}=require('node:module') as typeof import('node:module');
  const {JSDOM}=createRequire(`${process.cwd()}/package.json`)('jsdom');
  const output='Literal <tool> & VALUE\n'+'x'.repeat(21000);
  const markup=renderToStaticMarkup(<ToolRenderer event={{...terminal,kind:'generic',state:'failed',output}}/>);
  const dom=new JSDOM('<button id="before">Before</button>'+markup+'<button id="after">After</button>');
  try{
    const pre=dom.window.document.querySelector('pre.tool-output')!;
    assert.equal(pre.getAttribute('tabindex'),'0');assert.equal(pre.textContent,output.slice(0,20000));
    assert.equal(pre.querySelector('tool'),null,'captured output remains literal text');
    pre.focus();assert.equal(dom.window.document.activeElement,pre);
    for(const key of ['ArrowDown','ArrowRight','PageDown','Tab','Escape']){
      const event=new dom.window.KeyboardEvent('keydown',{key,bubbles:true,cancelable:true});pre.dispatchEvent(event);assert.equal(event.defaultPrevented,false,'native keyboard behavior is not intercepted');
    }
    dom.window.document.querySelector('#after')!.focus();assert.equal(dom.window.document.activeElement?.id,'after');
    assert.match(markup,/Captured output is truncated/);
  }finally{dom.window.close();}
});
it('terminal commands and separate or combined captured channels expose focusable scroll targets',()=>{
  const separate=renderToStaticMarkup(<ToolRenderer event={{...terminal,command:'tool --path "a b"',stdout:'STDOUT_VALUE',stderr:'STDERR_VALUE'}}/>);
  const combined=renderToStaticMarkup(<ToolRenderer event={{...terminal,output:'COMBINED_VALUE'}}/>);
  assert.equal((separate.match(/<pre tabindex="0" class="terminal-(?:command|output)"/g)??[]).length,3);
  assert.equal((combined.match(/<pre tabindex="0" class="terminal-output"/g)??[]).length,1);
  for(const text of ['STDOUT_VALUE','STDERR_VALUE','Copy stdout','Copy stderr'])assert.ok(separate.includes(text));
  assert.match(combined,/COMBINED_VALUE/);assert.match(combined,/Copy output/);
});
it('read-only diff is focusable while collapsed successful timeline output remains dormant',()=>{
  const diff='+line one\n-line two';
  const html=renderToStaticMarkup(<ToolRenderer event={{...terminal,kind:'generic',diff,diffState:'proposed'}}/>);
  assert.match(html,/<pre tabindex="0" class="tool-diff" aria-label="Read-only code diff">/);
  assert.match(html,/Proposed change/);assert.match(html,/awaiting decision/);assert.match(html,/diff-add/);assert.match(html,/diff-remove/);
  const collapsed=renderToStaticMarkup(<ToolTimeline events={[{...terminal,exitCode:0,output:'DEFERRED_VALUE'}]} active={false} duration={null}/>);
  assert.doesNotMatch(collapsed,/<pre|DEFERRED_VALUE/);
});
