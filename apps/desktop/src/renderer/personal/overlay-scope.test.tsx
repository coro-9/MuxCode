import * as React from 'react';
import {test} from 'node:test';
import assert from 'node:assert/strict';
import {renderToStaticMarkup} from 'react-dom/server';
import {OverlayScope, Drawer, Dialog} from '../primitives.js';

test('inactive Personal overlays are hidden but retain their form subtree',()=>{
  for(const active of [true,false]){
    const html=renderToStaticMarkup(<OverlayScope active={active}><Drawer title="Tasks" triggerKey="tasks" onClose={()=>{}}><input defaultValue="unsaved task draft"/></Drawer></OverlayScope>);
    assert.match(html,/unsaved task draft/);
    assert.equal(html.includes('display:none'),!active);
    assert.equal(html.includes('aria-hidden="true" style="display:none"'),!active);
  }
});
test('default Studio drawers and dialogs retain their active behavior',()=>{
  const html=renderToStaticMarkup(<><Drawer title="Studio" triggerKey="studio" onClose={()=>{}}>Body</Drawer><Dialog title="Other" triggerKey="other" onCancel={()=>{}}>Body</Dialog></>);
  assert.doesNotMatch(html,/display:none/);
  assert.match(html,/aria-label="Studio"/);assert.match(html,/aria-modal="true"/);
});
