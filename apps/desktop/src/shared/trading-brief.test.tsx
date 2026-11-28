import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { renderToStaticMarkup } from 'react-dom/server';
import { createElement as h } from 'react';
import { tradingBriefConflicts } from './trading-brief.js';
import { TradingWorkspace } from '../renderer/muxbot/trading.js';

describe('Trading Studio brief', () => {
  it('starts with a neutral, non-forcing objective', () => {
    const html = renderToStaticMarkup(h(TradingWorkspace, { projectId: 'project-1', active: false }));
    assert.match(html, /Analyze the selected instrument using current public market data and relevant public sources/);
    assert.match(html, /WAIT or NO_TRADE is acceptable\. Do not force a trade\./);
  });

  it('preserves authored text while disclosing symbol and execution-mode conflicts', () => {
    const text = 'Compare ETHUSDT with public sources; use TESTNET only if policy allows.';
    const before = text;
    const conflicts = tradingBriefConflicts(text, 'BTCUSDT', 'PAPER');
    assert.equal(text, before);
    assert.equal(conflicts.length, 2);
    assert.match(conflicts[0]!, /different instrument/i);
    assert.match(conflicts[1]!, /different execution mode/i);
  });

  it('accepts the selected symbol and mode, including TESTNET aliasing', () => {
    assert.deepEqual(tradingBriefConflicts('BTCUSDT analysis in PAPER mode', 'BTCUSDT', 'PAPER'), []);
    assert.deepEqual(tradingBriefConflicts('Check ETHUSDT on TESTNET', 'ETHUSDT', 'SPOT_TESTNET'), []);
  });

  it('does not infer a conflict from symbols or mode words embedded in larger tokens', () => {
    assert.deepEqual(tradingBriefConflicts('BTCUSDTX and PAPERLESS', 'BTCUSDT', 'PAPER'), []);
  });
});
