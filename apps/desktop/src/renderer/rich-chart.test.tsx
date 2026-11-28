import * as React from 'react';
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { renderToStaticMarkup } from 'react-dom/server';
import RichChart from './rich-chart.js';

const block = (id: string, data: unknown) => ({ id, provenance: 'model-text' as const, language: 'mux-chart', source: JSON.stringify(data), complete: true });

describe('bounded chart renderer', () => {
  it('renders existing line/bar/area and added scatter/pie/donut types as visual charts', () => {
    const fixtures = [
      { type: 'bar', xKey: 'label', series: [{ key: 'value', label: 'Value' }], data: [{ label: 'A', value: -2 }, { label: 'B', value: 3 }] },
      { type: 'line', xKey: 'label', series: [{ key: 'value', label: 'Value' }], data: [{ label: 'A', value: 0.00042 }, { label: 'B', value: 1.23456 }] },
      { type: 'area', xKey: 'label', series: [{ key: 'value', label: 'Value' }], data: [{ label: 'A', value: 1 }, { label: 'B', value: 2 }] },
      { type: 'scatter', xKey: 'x', series: [{ key: 'y', label: 'Y' }], data: [{ x: 0.00042, y: 1.23456 }, { x: 2, y: null }] },
      { type: 'pie', xKey: 'label', series: [{ key: 'value', label: 'Value' }], data: [{ label: 'A', value: 0 }, { label: 'B', value: 3 }] },
      { type: 'donut', xKey: 'label', series: [{ key: 'value', label: 'Value' }], data: [{ label: 'A', value: 1 }, { label: 'B', value: 3 }] },
    ];
    for (const [index, fixture] of fixtures.entries()) {
      const html = renderToStaticMarkup(<RichChart block={block(`chart-${index}`, { version: 1, ...fixture })}/>);
      assert.match(html, new RegExp(`data-chart-kind="${fixture.type}"`));
      assert.match(html, /rich-chart-plot/);
      assert.match(html, /recharts-wrapper/);
      assert.match(html, /View JSON source/);
      assert.doesNotMatch(html, /Chart source exceeds|Invalid series/);
    }
  });
});
