import * as React from 'react';
import {describe,it} from 'node:test';
import assert from 'node:assert/strict';
import {renderToStaticMarkup} from 'react-dom/server';
import {readFileSync} from 'node:fs';
import {CodingNoticeCard} from './coding-notice-card.js';
import type {CodingNotice} from '../../personal/notices.js';

const common={eventId:'private-event',routeId:'private-route',conversationId:'conv-1',projectId:'project-1',projectName:'Project <One>',title:'Ignored source title',runId:'private-run',sourceAt:'2026-10-09T10:00:00.000Z',sentAt:'2026-10-09T10:01:00.000Z',summary:'A <script> string is escaped.'};

describe('Personal Coding notice card',()=>{
  it('renders completion summary as escaped read-only text without source identifiers',()=>{
    const notice:CodingNotice={...common,kind:'coding-completed',status:'completed'};
    const html=renderToStaticMarkup(<CodingNoticeCard notice={notice} botId="bot-private" messageId="message-private"/>);
    assert.ok(html.includes('Coding run completed')&&html.includes('Completed'));
    assert.ok(html.includes('Project &lt;One&gt;')&&html.includes('A &lt;script&gt; string is escaped.'));
    assert.ok(html.includes('Open in Coding'));
    assert.ok(!html.includes('private-event')&&!html.includes('private-route')&&!html.includes('private-run')&&!html.includes('bot-private'));
    assert.ok(!html.includes('Approve')&&!html.includes('Reject'));
  });
  it('distinguishes pending and stale approval states without a decision affordance',()=>{
    for(const status of ['pending','resolved','expired'] as const){
      const notice:CodingNotice={...common,kind:'coding-approval',approvalId:'approval-private',status};
      const html=renderToStaticMarkup(<CodingNoticeCard notice={notice} botId="bot-private" messageId="message-private"/>);
      assert.ok(html.includes(status==='pending'?'Coding run needs approval':'Coding approval'));
      assert.ok(html.includes(status==='pending'?'Pending approval':status==='resolved'?'Approval resolved':'Approval expired'));
      assert.ok(!html.includes('approval-private')&&!html.includes('Approve')&&!html.includes('Reject'));
    }
  });
  it('opens only after host validation and cross-checks canonical source IDs',()=>{
    const source=readFileSync('apps/desktop/src/renderer/personal/coding-notice-card.tsx','utf8');
    assert.ok(source.includes('codingNoticeOpen({botId,messageId})'));
    assert.ok(source.includes('target.conversationId!==notice.conversationId||target.projectId!==notice.projectId'));
    assert.ok(source.includes("'muxcode:coding-notice-open'"));
    assert.ok(source.includes("disabled={!api||busy}"));
  });
});
