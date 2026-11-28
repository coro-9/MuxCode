import test from 'node:test';
import assert from 'node:assert/strict';
import type { Chart, Overlay } from 'klinecharts';
import {
  addMarketChartDrawing,
  captureMarketChartDrawings,
  clearMarketChartDrawingScope,
  rememberedMarketChartChoice,
  rememberedMarketChartDrawings,
  rememberMarketChartChoice,
  removeMarketChartDrawing,
  restoreMarketChartDrawings,
  type MarketChartScope,
} from './market-chart-state.js';

function overlay(name: string, id = 'source-overlay'): Overlay {
  return {
    id, name, groupId: 'mux-market-user-drawing', points: [{ timestamp: 60_000, value: 12 }, { timestamp: 120_000, value: 18 }],
    visible: true, lock: false, zLevel: 0, needDefaultPointFigure: true, needDefaultXAxisFigure: true,
    needDefaultYAxisFigure: true, mode: 'normal', modeSensitivity: 0, styles: null,
  } as Overlay;
}

test('sequential trend and horizontal adds coexist and issue no remove action', () => {
  const overlays: Array<{ id: string; name: string; groupId: string }> = [];
  const removeCalls: unknown[] = [];
  const fakeChart = {
    createOverlay(input: { name: string; groupId: string } | Array<{ name: string; groupId?: string }>) {
      const created = Array.isArray(input) ? input : [input];
      const ids = created.map((item, index) => {
        const id = `overlay-${overlays.length + index + 1}`;
        overlays.push({ id, name: item.name, groupId: item.groupId ?? 'mux-market-user-drawing' });
        return id;
      });
      return Array.isArray(input) ? ids : ids[0];
    },
    removeOverlay(filter: unknown) { removeCalls.push(filter); return true; },
  } as unknown as Pick<Chart, 'createOverlay' | 'removeOverlay'>;

  addMarketChartDrawing(fakeChart, 'trend');
  addMarketChartDrawing(fakeChart, 'horizontal');
  addMarketChartDrawing(fakeChart, 'trend');
  assert.deepEqual(overlays.map(item => item.name), ['segment', 'horizontalStraightLine', 'segment']);
  assert.deepEqual(removeCalls, []);
});

test('drawings and remembered selections are isolated by project, venue, symbol, and interval', () => {
  const a: MarketChartScope = { projectId: 'state-project-A', venue: 'binance', symbol: 'BTCUSDT', interval: '1h' };
  const b = { ...a, projectId: 'state-project-B' };
  const bySymbol: MarketChartScope = { ...a, symbol: 'ETHUSDT' };
  const byVenue: MarketChartScope = { ...a, venue: 'other-public-venue' };
  captureMarketChartDrawings(a, [overlay('segment'), overlay('horizontalStraightLine', 'source-overlay-2'), { ...overlay('segment', 'outside'), groupId: 'other' }]);
  captureMarketChartDrawings(bySymbol, []);
  captureMarketChartDrawings(byVenue, [overlay('horizontalStraightLine', 'venue-overlay')]);

  const restoredA: unknown[] = [];
  const chartA = { createOverlay: ((input: unknown) => { restoredA.push(input); return ['restored-1', 'restored-2']; }) as unknown as Pick<Chart, 'createOverlay'>['createOverlay'] };
  restoreMarketChartDrawings(chartA, a);
  assert.equal(restoredA.length, 1);
  assert.deepEqual((restoredA[0] as Array<{ name: string }>).map(item => item.name), ['segment', 'horizontalStraightLine']);

  const restoredB: unknown[] = [];
  const chartB = { createOverlay: ((input: unknown) => { restoredB.push(input); return ['unexpected']; }) as unknown as Pick<Chart, 'createOverlay'>['createOverlay'] };
  restoreMarketChartDrawings(chartB, b);
  assert.equal(restoredB.length, 0, 'project B cannot replay project A drawings for the same BTCUSDT:1h');
  assert.deepEqual(rememberedMarketChartDrawings(bySymbol), [], 'instrument scope remains separate');
  assert.equal(rememberedMarketChartDrawings(byVenue).length, 1, 'venue scope remains separate');

  rememberMarketChartChoice('state-project-A', { symbol: 'ETHUSDT', interval: '5m' });
  rememberMarketChartChoice('state-project-B', { symbol: 'BNBUSDT', interval: '1d' });
  rememberMarketChartChoice('state-project-A', { symbol: 'BNBUSDT', interval: '1m' }, 'other-public-venue');
  assert.deepEqual(rememberedMarketChartChoice('state-project-A'), { symbol: 'ETHUSDT', interval: '5m' });
  assert.deepEqual(rememberedMarketChartChoice('state-project-A', 'other-public-venue'), { symbol: 'BNBUSDT', interval: '1m' });
  assert.deepEqual(rememberedMarketChartChoice('state-project-B'), { symbol: 'BNBUSDT', interval: '1d' });
  assert.deepEqual(rememberedMarketChartChoice('state-project-C'), { symbol: 'BTCUSDT', interval: '1h' });
});

test('clearing a view only clears its drawing group and its exact project scope', () => {
  const a: MarketChartScope = { projectId: 'clear-project-A', venue: 'binance', symbol: 'BTCUSDT', interval: '1h' };
  const b = { ...a, projectId: 'clear-project-B' };
  captureMarketChartDrawings(a, [overlay('segment')]);
  captureMarketChartDrawings(b, [overlay('segment')]);
  const removed: unknown[] = [];
  const fakeChart = { removeOverlay: ((filter: unknown) => { removed.push(filter); return true; }) as unknown as Pick<Chart, 'removeOverlay'>['removeOverlay'] };

  clearMarketChartDrawingScope(fakeChart, a);
  assert.deepEqual(removed, [{ groupId: 'mux-market-user-drawing' }]);
  assert.deepEqual(rememberedMarketChartDrawings(a), []);
  assert.equal(rememberedMarketChartDrawings(b).length, 1);
});

test('cache stays bounded and a chosen annotation removal is id-scoped', () => {
  const first: MarketChartScope = { projectId: 'bounded-project-0', venue: 'binance', symbol: 'BTCUSDT', interval: '1h' };
  let last = first;
  for (let index = 0; index < 13; index++) {
    last = { ...first, projectId: `bounded-project-${index}` };
    captureMarketChartDrawings(last, [overlay('segment', `bounded-overlay-${index}`)]);
  }
  assert.deepEqual(rememberedMarketChartDrawings(first), [], 'oldest view is evicted after the fixed cache bound');
  assert.equal(rememberedMarketChartDrawings(last).length, 1);

  const calls: unknown[] = [];
  const fakeChart = { removeOverlay: ((filter: unknown) => { calls.push(filter); return true; }) as unknown as Pick<Chart, 'removeOverlay'>['removeOverlay'] };
  assert.equal(removeMarketChartDrawing(fakeChart, 'chosen-overlay'), true);
  assert.deepEqual(calls, [{ id: 'chosen-overlay', groupId: 'mux-market-user-drawing' }]);
});
