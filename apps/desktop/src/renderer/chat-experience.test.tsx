import * as React from 'react';
import {test} from 'node:test';import assert from 'node:assert/strict';
import {renderToStaticMarkup} from 'react-dom/server';
import {proseDirection,BidiText} from './bidi.js';import {RichResponse} from './rich-response.js';import {textareaHeight} from './use-chat-textarea.js';
const rtl='\u0647\u0630\u0647 \u062c\u0645\u0644\u0629 \u0639\u0631\u0628\u064a\u0629 \u0637\u0648\u064a\u0644\u0629';
test('paragraph bases ignore initial headings and technical tokens; isolation retains logical source',()=>{
  assert.equal(proseDirection('MuxCode '+rtl),'rtl');assert.equal(proseDirection('An English reply.'),'ltr');
  for(const line of ['\u05e9\u05dc\u05d5\u05dd','\u0641\u0627\u0631\u0633\u06cc','\u0627\u0631\u062f\u0648'])assert.equal(proseDirection(line),'rtl');
  const text='# English\n\nMuxCode '+rtl+' https://example.org/a test@example.org (42).\n\n1. '+rtl+'\n2. '+rtl+'\n\n> '+rtl+'\n\n~~~json\n{"n":42}\n~~~';
  for(const streaming of [true,false]){
    const html=renderToStaticMarkup(<RichResponse text={text} messageId="bidi" streaming={streaming}/>);
    assert.match(html,/<h1 dir="ltr"/);assert.match(html,/<p dir="rtl"/);assert.match(html,/<ol dir="rtl"/);assert.match(html,/<li dir="rtl"/);assert.match(html,/<blockquote dir="rtl"/);assert.match(html,/<bdi dir="ltr">MuxCode/);assert.match(html,/rich-code" dir="ltr"/);assert.match(html,/&quot;n&quot;:42/);
  }
  const raw=rtl+'\u202e sample\u202c\nEnglish';const html=renderToStaticMarkup(<BidiText text={raw}/>);assert.ok(html.includes('\u202e'));assert.match(html,/dir="rtl"/);assert.match(html,/dir="ltr"/);
});
test('measured textarea bounds include padding and borders at one, two, four and seven lines',()=>{
 for(const line of [20,23,30,34.5])for(const count of [1,2,4,7]){
  const h=textareaHeight(line,4,2,count*line+4);assert.equal(h.height,Math.min(count,4)*line+6);assert.equal(h.overflow,count>4?'auto':'hidden');
 }
});
