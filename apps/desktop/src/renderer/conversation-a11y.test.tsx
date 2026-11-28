import * as React from 'react';
import {test} from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {resolve} from 'node:path';
import {renderToStaticMarkup} from 'react-dom/server';
import {RunSection} from './shell.js';
import {en} from './locales/en.js';

test('consecutive turn regions have distinct localized names without changing visible content',()=>{
  const segment={userTurnId:'u',entries:[{id:'u',role:'user' as const,text:'VISIBLE_TASK_TEXT',state:'sent'}],state:'completed' as const,startedAt:null,endedAt:null,durationMs:null};
  for(const rtl of [false,true]){
    const html=renderToStaticMarkup(<>{[1,2].map(turnNumber=><RunSection key={turnNumber} t={en} segment={segment} turnNumber={turnNumber} rtl={rtl} defaultOpen renderEntry={e=><span>{e.text}</span>}/>)}</>);
    const labels=[...html.matchAll(/<section class="run-section"[^>]*aria-label="([^"]+)"/g)].map(m=>m[1]);
    assert.deepEqual(labels,rtl?['جولة المحادثة 1','جولة المحادثة 2']:['Conversation turn 1','Conversation turn 2']);
    assert.equal(new Set(labels).size,2);assert.equal((html.match(/VISIBLE_TASK_TEXT/g)??[]).length,2);
  }
});

test('attachment chip metadata token has sufficient normal-text contrast on its actual themed backgrounds',()=>{
  const root=resolve('apps/desktop/src/renderer'),styles=readFileSync(resolve(root,'styles.css'),'utf8'),tokens=readFileSync(resolve(root,'tokens.css'),'utf8');
  const chip=/\.chip-meta\{([^}]+)\}/.exec(styles);assert(chip);const token=/color:var\(--([\w-]+)\)/.exec(chip[1])?.[1];assert(token);
  const luminance=(hex:string)=>{assert.match(hex,/^#[0-9a-f]{6}$/i);const rgb=[0,2,4].map(i=>{const c=parseInt(hex.slice(i+1,i+3),16)/255;return c<=0.04045?c/12.92:((c+0.055)/1.055)**2.4;});return rgb[0]!*0.2126+rgb[1]!*0.7152+rgb[2]!*0.0722;};
  for(const selector of [':root {',':root[data-theme="dark"]',':root[data-theme="hc-dark"]',':root[data-theme="hc-light"]']){
    const start=tokens.indexOf(selector);assert(start>=0);const block=tokens.slice(tokens.indexOf('{',start)+1,tokens.indexOf('}',start)),vars=new Map([...block.matchAll(/--([\w-]+)\s*:\s*([^;]+);/g)].map(m=>[m[1]!,m[2]!.trim()]));
    for(const bg of ['subtle','danger-subtle']){const a=luminance(vars.get(token)!),b=luminance(vars.get(bg)!);assert((Math.max(a,b)+0.05)/(Math.min(a,b)+0.05)>=4.5,`${selector}: ${token} on ${bg}`);}
  }
});
