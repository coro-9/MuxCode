import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { renderToStaticMarkup } from 'react-dom/server';
import { createElement as h } from 'react';
import { TestsPanel } from './panels.js';
import type { MuxBotDetail } from '../../muxbot/contracts.js';

describe('TestsPanel receipt status', () => {
  it('keeps pending test-like receipts unresolved instead of counting them passed', () => {
    const detail = {
      bots: [], offices: [],
      invocations: [{
        id: 'inv-1', botId: 'bot-1', stage: 'research', startedAt: '2026-01-01T00:00:00.000Z', finishedAt: null,
        toolReceipts: [{ kind: 'terminal', title: 'pytest', command: 'pytest -q', state: 'pending', exitCode: null }],
      }],
    } as unknown as MuxBotDetail;
    const html = renderToStaticMarkup(h(TestsPanel, { detail }));
    assert.match(html, /0 passed/);
    assert.match(html, /1 unresolved/);
    assert.match(html, />pending</);
    assert.doesNotMatch(html, /1 passed/);
    assert.doesNotMatch(html, /class="mb-state mb-state-completed">pending/);
  });
});
