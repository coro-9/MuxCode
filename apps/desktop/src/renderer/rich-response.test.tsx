import * as React from 'react';
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { renderToStaticMarkup } from 'react-dom/server';
import { RichResponse } from './rich-response.js';
import { projectCode, safeRichUrl, boundedRichText } from './rich-content.js';
import { toRichChartSource } from './genui-view.js';
import { parseChart } from './rich-chart-data.js';
describe('shared rich responses', () => {
  it('preserves exact fenced source and stable provenance while streaming', () => {
    const raw = '```python\n  print("مرحبا 🌏")\n```';
    const block = projectCode('m1', raw, 8, '', '');
    assert.equal(block.source, '  print("مرحبا 🌏")\n');
    assert.equal(block.id, 'm1:code:8'); assert.equal(block.provenance, 'model-text'); assert.equal(block.complete, true);
    assert.equal(projectCode('m1', raw.slice(0,-3), 8, '', '').complete, false);
  });
  it('renders GFM and legacy text, never HTML or remote tracking images', () => {
    const html = renderToStaticMarkup(<RichResponse messageId="one" streaming={false} text={'# Title\n\n**Bold** and `inline`\n\n| A | B |\n| - | - |\n| 1 | — |\n\n<script>alert(1)</script>\n\n![private](https://track.test/img)\n\n[bad](javascript:alert(1))'}/>);
    assert.match(html, /<h1 dir="ltr"><bdi dir="ltr">Title/); assert.match(html, /<strong><bdi dir="ltr">Bold/); assert.match(html, /<table>/); assert.match(html, /<th dir="ltr"><bdi dir="ltr">A/);
    assert.doesNotMatch(html, /<script|<img|href="javascript/);
  });
  it('keeps incomplete and unknown-language blocks readable', () => {
    const html = renderToStaticMarkup(<RichResponse messageId="m" streaming text={'before\n\n```unknown\n  a < b\n'}/>);
    assert.match(html, /before/); assert.match(html, /a &lt; b/); assert.match(html, /Copy code/); assert.match(html, /data-block-id="m:code:8"/);
  });
  it('rejects unsafe URL schemes and bounds historical text', () => {
    for (const url of ['javascript:alert(1)', 'file:///secret', 'data:image/svg+xml,x', 'https://user:secret@example.org/x', 'https://localhost/x', 'http://127.0.0.1/x', 'https://192.168.1.4/x', 'https://[::1]/', 'http://printer.local/x', 'https://test/\nx']) assert.equal(safeRichUrl(url), null);
    assert.equal(safeRichUrl('https://example.org/path'), 'https://example.org/path'); assert.ok(boundedRichText('x'.repeat(300000)).length < 200100);
  });
  it('labels only links backed by actual supplied source metadata as references',()=>{
    const html=renderToStaticMarkup(<RichResponse messageId="refs" streaming={false} sources={[{id:'native-7',url:'https://example.org/source',title:'Native source'}]} text={'[Known](https://example.org/source) and [Plain](https://example.org/other)'}/>);
    assert.match(html,/data-source-id="native-7"/);assert.match(html,/Model-written link · unverified/);assert.match(html,/Tool-provided reference/);
  });
  it('renders a validated view within the existing response and marks claims unverified',()=>{
    const spec={version:1,id:'topic-view',title:'Compare approaches',blocks:[{id:'intro',type:'text',text:'Two options'},{id:'table',type:'table',columns:['Option','Fit'],rows:[['A',4],['B',null]]},{id:'summary',type:'test-summary',passed:4,failed:0,details:[]}]};
    const text=`Before\n\n\`\`\`mux-view\n${JSON.stringify(spec)}\n\`\`\`\nAfter`;
    const html=renderToStaticMarkup(<RichResponse messageId="m1" streaming={false} text={text}/>);
    assert.match(html,/Before/);assert.match(html,/Compare approaches/);assert.match(html,/Model-provided · unverified/);assert.match(html,/Model-reported test summary · unverified/);assert.match(html,/Option/);assert.match(html,/After/);assert.match(html,/Filter table rows/);
    assert.match(html,/data-view-id="m1:topic-view"/);
  });
  it('falls back to the original Markdown for incomplete, invalid, or streaming view fences',()=>{
    const incomplete=renderToStaticMarkup(<RichResponse messageId="i" streaming={false} text={'before\n```mux-view\n{"version":1'} />);
    const invalid=renderToStaticMarkup(<RichResponse messageId="x" streaming={false} text={'```mux-view\n{"version":1,"id":"x","verified":true,"blocks":[]}\n```'} />);
    const streaming=renderToStaticMarkup(<RichResponse messageId="s" streaming text={'```mux-view\n{"version":1,"id":"x","blocks":[]}\n```'} />);
    for(const html of [incomplete,invalid,streaming]){assert.doesNotMatch(html,/data-view-id=/);assert.match(html,/mux-view/);}
  });
  it('allows the host to disable model-authored views for evidence-bound surfaces',()=>{
    const text='```mux-view\n{"version":1,"id":"x","blocks":[{"id":"t","type":"text","text":"claim"}]}\n```';
    const html=renderToStaticMarkup(<RichResponse messageId="host" streaming={false} allowGenerativeUi={false} text={text}/>);
    assert.doesNotMatch(html,/data-view-id=/);assert.match(html,/mux-view/);assert.match(html,/claim/);
  });
  it('keeps escaped Arabic and mixed-direction text readable as inert content',()=>{
    const arabic='\u0645\u0631\u062d\u0628\u0627';
    const text=`\`\`\`mux-view\n${JSON.stringify({version:1,id:'bidi',blocks:[{id:'text',type:'text',text:`${arabic} MuxCode 42`} ]})}\n\`\`\``;
    const html=renderToStaticMarkup(<RichResponse messageId="bidi" streaming={false} text={text}/>);
    assert.match(html,/dir="auto"/);assert.match(html,new RegExp(arabic));assert.match(html,/MuxCode 42/);
  });
  it('activates only the first complete fence and keeps subsequent fences as text',()=>{
    const first={version:1,id:'one',blocks:[{id:'a',type:'text',text:'First view'}]};
    const second={version:1,id:'two',blocks:[{id:'b',type:'text',text:'Second fence'}]};
    const text=`\`\`\`mux-view\n${JSON.stringify(first)}\n\`\`\`\n\n\`\`\`mux-view\n${JSON.stringify(second)}\n\`\`\``;
    const html=renderToStaticMarkup(<RichResponse messageId="multiple" streaming={false} text={text}/>);
    assert.equal((html.match(/data-view-id=/g)??[]).length,1);
    assert.match(html,/First view/);assert.match(html,/mux-view/);assert.match(html,/Second fence/);
  });
  it('renders bounded draft buttons, local checklist controls, and accessible safe sources without dispatching',()=>{
    const callbacks:string[]=[];
    const view={version:1,id:'controls',blocks:[
      {id:'steps',type:'checklist',items:['First step','Second step']},
      {id:'drafts',type:'followup-drafts',items:['Explain the first point.','Compare both choices.']},
      {id:'sources',type:'sources',items:[{title:'Public reference',url:'https://example.org/source'}]},
    ]};
    const text=`\`\`\`mux-view\n${JSON.stringify(view)}\n\`\`\``;
    const html=renderToStaticMarkup(<RichResponse messageId="controls-message" streaming={false} text={text} onFollowUpDraft={draft=>callbacks.push(draft)}/>);
    assert.match(html,/type="checkbox"/);assert.match(html,/local view state/);assert.match(html,/Prepare draft/);assert.match(html,/adds text to the composer only/i);
    assert.match(html,/href="https:\/\/example.org\/source"/);assert.match(html,/Public reference/);
    assert.match(html,/data-view-id="controls-message:controls"/);assert.deepEqual(callbacks,[]);
  });
  it('keeps follow-up suggestions inert when no composer callback is supplied',()=>{
    const text='```mux-view\n{"version":1,"id":"no-callback","blocks":[{"id":"drafts","type":"followup-drafts","items":["Keep this as text."]}]}\n```';
    const html=renderToStaticMarkup(<RichResponse messageId="none" streaming={false} text={text}/>);
    assert.match(html,/Keep this as text/);assert.doesNotMatch(html,/Prepare draft/);
  });
  it('adapts GenUI charts to the existing bounded RichChart contract',()=>{
    const chart={id:'prices',type:'chart' as const,kind:'line' as const,title:'Example',xKey:'day',series:[{key:'value',label:'Value'}],data:[{day:'Mon',value:2},{day:'Tue',value:null}]};
    const parsed=parseChart(toRichChartSource(chart));
    assert.ok(parsed.data);assert.equal(parsed.data?.type,'line');assert.equal(parsed.data?.data.length,2);
  });
  it('accepts scatter and part-to-whole charts while preserving exact numeric source data',()=>{
    const scatter=parseChart(JSON.stringify({version:1,type:'scatter',xKey:'x',series:[{key:'y',label:'Measurement'}],data:[{x:0.00042,y:1.23456},{x:2,y:null}]}));
    assert.ok(scatter.data);assert.deepEqual(scatter.data?.data.map(row=>[row.x,row.y]),[[0.00042,1.23456],[2,null]]);
    const pie=parseChart(JSON.stringify({version:1,type:'pie',xKey:'part',series:[{key:'value',label:'Count'}],data:[{part:'A',value:0},{part:'B',value:2}]}));
    assert.ok(pie.data);assert.equal(parseChart(JSON.stringify({version:1,type:'pie',xKey:'part',series:[{key:'value',label:'Count'}],data:[{part:'A',value:-1}]})).error,'Pie and donut values must be known non-negative numbers.');
    assert.equal(parseChart(JSON.stringify({version:1,type:'scatter',xKey:'x',series:[{key:'y',label:'Y'}],data:[{x:'one',y:1}]})).error,'Scatter chart x values must be finite numbers.');
  });
  it('renders actual bounded node relations, neutral semantic state, and explicit local choice controls',()=>{
    let continued=0;
    const view={version:1,id:'visual-controls',title:'Options',blocks:[
      {id:'graph',type:'diagram',kind:'flow',title:'Route',nodes:[{id:'start',label:'Start'},{id:'finish',label:'Finish'}],edges:[{from:'start',to:'finish',label:'next'}]},
      {id:'status',type:'semantic',status:'unknown',label:'No verification available'},
      {id:'pick',type:'choice',mode:'single',prompt:'Choose a next step',options:[{id:'inspect',label:'Inspect the result',actionText:'Review details'},{id:'summarize',label:'Summarize'}]},
    ]};
    const text='```mux-view\n'+JSON.stringify(view)+'\n```';
    const html=renderToStaticMarkup(<RichResponse messageId="choice-message" streaming={false} text={text} onChoiceContinue={()=>{continued++;return true;}}/>);
    assert.match(html,/genui-diagram/);assert.match(html,/2 nodes and 1 directed relations/);assert.match(html,/marker-end="url\(#genui-arrow-[^)]+\)"/);assert.match(html,/View nodes and relations/);
    assert.match(html,/genui-semantic-unknown/);assert.match(html,/Model-reported · unverified/);
    assert.match(html,/type="radio"/);assert.match(html,/Continue/);assert.match(html,/Select an option/);assert.match(html,/Review details/);
    assert.match(html,/data-view-id="choice-message:visual-controls"/);assert.equal(continued,0);
    const disabled = renderToStaticMarkup(<RichResponse messageId="choice-message" streaming={false} text={text} choiceDisabled onChoiceContinue={() => true}/>);
    assert.match(disabled, /<button type="button" disabled=""[^>]*>Continue<\/button>/);
    assert.match(disabled, /Choice handoff is currently unavailable/);
  });
});
