import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import * as React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { createRequire } from 'node:module';
import type { MarketFeedRequest, MarketFeedSnapshot } from '../../shared/market-feed.js';
import { barsAfterPoll, barsForLoad, marketSourceLabel, MarketChart, pollHasGap } from './market-chart.js';

const JSDOM: any = createRequire(import.meta.url)('jsdom').JSDOM;

const snapshot: MarketFeedSnapshot = {
  venue: 'binance', symbol: 'BTCUSDT', interval: '1h',
  candles: [{ timestamp: 1_800_000_000_000, open: 100, high: 110, low: 90, close: 105, volume: 2, closed: false }],
  sourceTime: 1_800_003_599_999, acquiredAt: 1_800_000_030_000,
  freshness: 'fresh', state: 'connected', delivery: 'network', hasGaps: false,
};

test('Trading market chart exposes the limited public catalog and source/candle status', () => {
  let readCalls = 0;
  const html = renderToStaticMarkup(<MarketChart projectId="ssr-project" active={true} read={async (_input: MarketFeedRequest) => { readCalls++; return snapshot; }} onUseSymbol={() => {}} />);
  assert.match(html, /Public Binance market chart/);
  assert.match(html, /BTCUSDT/);
  assert.match(html, /ETHUSDT/);
  assert.match(html, /BNBUSDT/);
  assert.match(html, /1m/);
  assert.match(html, /5m/);
  assert.match(html, /1h/);
  assert.match(html, /1d/);
  assert.match(html, /Use BTCUSDT in next analysis/);
  assert.match(html, /Read-only public market data/);
  assert.match(html, /Clear drawings for this project/);
  assert.match(html, /not saved to disk/);
  assert.doesNotMatch(html, /wallet balance|place order|cancel order/i);
  assert.equal(readCalls, 0, 'server-rendered fixture does not call the market bridge');
  const dom = new JSDOM(html);
  const clear = dom.window.document.querySelector('button[aria-label*="Clear drawings"]') as HTMLButtonElement | null;
  assert.ok(clear);
  assert.match(clear.getAttribute('aria-label') ?? '', /this project · Binance BTCUSDT · 1h/);
  assert.equal(dom.window.document.querySelectorAll('button[aria-label*="Clear drawings"]').length, 1);
  dom.window.close();
});

test('chart does not render outside the active Trading view', () => {
  const html = renderToStaticMarkup(<MarketChart projectId="inactive-project" active={false} read={async () => snapshot} />);
  assert.equal(html, '');
});

test('chart source has no renderer-side fetch and keeps chart load lazy behind active state', () => {
  const source = readFileSync(resolve(process.cwd(), 'apps/desktop/src/renderer/muxbot/market-chart.tsx'), 'utf8');
  assert.match(source, /if \(!active \|\| !hostRef\.current\) return/);
  assert.match(source, /import\('klinecharts'\)/);
  assert.doesNotMatch(source, /fetch\s*\(/);
  assert.doesNotMatch(source, /api\.binance/);
});

test('loader serves initial bars once, stops backward pagination, and filters forward/update requests', () => {
  const bars = [0, 1, 2].map(index => ({ timestamp: index * 60_000, open: 1, high: 2, low: 1, close: 2, volume: index }));
  assert.deepEqual(barsForLoad(bars, 'init', null), bars);
  assert.deepEqual(barsForLoad(bars, 'backward', 0), []);
  assert.deepEqual(barsForLoad(bars, 'forward', 60_000), [bars[2]]);
  assert.deepEqual(barsForLoad(bars, 'update', null), [bars[2]]);
  assert.deepEqual(barsAfterPoll([...bars, { ...bars[2], timestamp: 180_000 }], 120_000).map(bar => bar.timestamp), [120_000, 180_000]);
  assert.equal(pollHasGap([...bars, { ...bars[2], timestamp: 180_000 }], 120_000, 60_000), false);
  assert.equal(pollHasGap([{ ...bars[2], timestamp: 300_000 }], 120_000, 60_000), true);
});

test('cache status is called out as cached in the market source caption', () => {
  assert.match(marketSourceLabel({ ...snapshot, delivery: 'cache' }), /Recent cached public data/);
  assert.match(marketSourceLabel({ ...snapshot, delivery: 'cache', freshness: 'stale' }), /Cached public data · stale/);
  assert.match(marketSourceLabel({ ...snapshot, delivery: 'cache', freshness: 'stale', errorCode: 'rate-limited', state: 'rate-limited' }), /Cached public data · rate limited · stale/);
});
