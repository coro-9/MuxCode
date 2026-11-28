import * as React from 'react';
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { renderToStaticMarkup } from 'react-dom/server';
import { PersonalReportCard } from './report-card.js';
import type { StudioReportNotice } from '../../personal/notices.js';

describe('trusted Studio report card',()=>{
  it('renders a distinct escaped system delivery with explicit status and no model rendering',()=>{
    const notice:StudioReportNotice={
      kind:'studio-report',eventId:'evt1',reportVersion:'v1',deliveryKey:'delivery1',routeId:'route1',projectId:'p1',officeId:'o1',jobId:'j1',
      projectName:'<Project>',officeName:'Review',title:'<script>bad()</script>',status:'completed',sourceAt:'2026-10-09T10:00:00Z',sentAt:'2026-10-09T10:01:00Z',
      summary:'<img src=x onerror=alert(1)>',provenance:{stepIds:['step1','step2']},
    };
    const html=renderToStaticMarkup(<PersonalReportCard notice={notice} botId="b1" messageId="m1" recipientName="Nova"/>);
    assert.ok(html.replace(/<[^>]+>/g,'').includes('Completed · delivered to Nova'));
    assert.ok(html.includes('Completed')&&html.includes('delivered'));
    assert.ok(html.includes('&lt;script&gt;bad()&lt;/script&gt;')&&html.includes('&lt;img src=x onerror=alert(1)&gt;'));
    assert.ok(!html.includes('<script>bad()')&&!html.includes('<img src=x'));
    assert.ok(html.includes('aria-label="Studio report delivery"')&&html.includes('Source steps: 2'));
    assert.ok(html.includes('Show source report')&&html.includes('Open in Studio'));
    assert.ok(!html.includes('pm-msg-assistant')&&!html.includes('pm-studio-report-source'), 'report is distinct and source text is not fetched automatically');
  });
});
