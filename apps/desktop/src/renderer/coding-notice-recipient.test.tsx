import * as React from 'react';
import {describe,it} from 'node:test';
import assert from 'node:assert/strict';
import {renderToStaticMarkup} from 'react-dom/server';
import {readFileSync} from 'node:fs';
import {CodingNoticeRecipient} from './coding-notice-recipient.js';

describe('Coding Personal notification selector',()=>{
  it('makes the destination explicit, defaults to None and states what is notified',()=>{
    const html=renderToStaticMarkup(<CodingNoticeRecipient conversationId="conversation-1"/>);
    assert.ok(html.includes('Notify Personal bot')&&html.includes('value=""')&&html.includes('>None</option>'));
    assert.ok(html.includes('pending-approval notices'));
  });
  it('uses the conversation-scoped saved route and no polling',()=>{
    const source=readFileSync('apps/desktop/src/renderer/coding-notice-recipient.tsx','utf8');
    assert.ok(source.includes('codingRouteView({conversationId})'));
    assert.ok(source.includes('codingRoute({conversationId,botId})'));
    assert.ok(source.includes("event.type==='list'||event.type==='bot'"));
    assert.ok(!source.includes('setInterval'));
    const shell=readFileSync('apps/desktop/src/renderer/shell.tsx','utf8');
    assert.ok(shell.includes("codingProviderId!=='muse'"));
    assert.ok(shell.includes('convProject&&!isLocal'));
    assert.ok(shell.includes("addEventListener('muxcode:coding-notice-open'"));
    assert.ok(shell.includes("props.onModeChange?.('muxcode')"));
    assert.ok(shell.includes('target.projectId!==sourceProjectId'));
    assert.ok(shell.includes('codingNoticeOpenRef.current(detail.conversationId,detail.projectId)'));
  });
});
