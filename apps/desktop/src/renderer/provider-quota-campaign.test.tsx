import * as React from 'react';
import { it } from 'node:test';
import assert from 'node:assert/strict';
import { renderToStaticMarkup } from 'react-dom/server';
import { UsageSummary } from './connections.js';
import { codexQuota, copilotQuota, museQuota } from '../main/providers/quota.js';
const scope={providerId:'codex' as const,connectionId:'fixture',runtimeId:'runtime',generation:1};
it('two actual windows draw two bars; weekly-only and absent data never manufacture 5h',()=>{
  const window=(usedPercent:number,windowDurationMins:number)=>({usedPercent,windowDurationMins});
  const render=(raw:any)=>renderToStaticMarkup(<UsageSummary usage={codexQuota(scope,raw)}/>);
  const both=render({rateLimits:{primary:window(10,300),secondary:window(20,10080)}});
  assert.equal((both.match(/<progress/g)??[]).length,2);assert.match(both,/5h/);assert.match(both,/Weekly/);
  const weekly=render({rateLimits:{secondary:window(20,10080)}});assert.equal((weekly.match(/<progress/g)??[]).length,1);assert.doesNotMatch(weekly,/5h/);
  assert.doesNotMatch(render({}),/<progress/);
  assert.doesNotMatch(render({rateLimits:{primary:window(140,300)}}),/<progress/);
});
it('last-observed time and overage facts remain visible without a live-balance claim',()=>{
  const muse=museQuota({...scope,providerId:'muse'},{observedAtMs:1800000000000,tier:'tier',window:{usedPercent:140,windowDurationMins:300,resetsAtMs:1800000100000},weekly:{usedPercent:30,resetsAtMs:1800000200000}});
  const m=renderToStaticMarkup(<UsageSummary usage={muse}/>);assert.match(m,/As of/);assert.match(m,/140% used/);assert.match(m,/does not refresh/);
  const copilot=copilotQuota({...scope,providerId:'copilot'},{quotaSnapshots:{premium_interactions:{remainingPercentage:0,overageAllowedWithExhaustedQuota:true,usageAllowedWithExhaustedQuota:true}}});
  const c=renderToStaticMarkup(<UsageSummary usage={copilot}/>);assert.match(c,/0% remaining/);assert.match(c,/may be billable/);assert.match(c,/Measurement time unknown/);
});

it('empty Muse read is not a received measurement and has expandable diagnostics',()=>{
 const q=museQuota({...scope,providerId:'muse',version:'1.3.0'} as any,undefined);
 assert.equal(q.freshness,'unknown');assert.equal(q.observedAt,undefined);assert.equal(q.unavailableReason,'not-observed');
 const out=renderToStaticMarkup(<UsageSummary usage={q}/>);
 assert.match(out,/Not yet observed by this Muse host./);
 assert.match(out,/Last attempted read/);assert.match(out,/None returned/);assert.ok(out.includes('usage/read'));
 assert.doesNotMatch(out,/<progress|As of|Received/);
});
