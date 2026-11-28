import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { GENUI_LIMITS, genUIViewText, parseGenUIViewFence, validateGenUIView } from './genui-view.js';

const spec = { version: 1, id: 'comparison', title: 'Compare options', blocks: [
  { id: 'intro', type: 'markdown', text: 'A **useful** comparison' },
  { id: 'table', type: 'table', columns: ['Option', 'Fit'], rows: [['A', 4], ['B', null]] },
  { id: 'metric', type: 'metric', label: 'Model claim', value: 4, unit: 'items', source: 'provided data' },
] };

describe('bounded general-purpose view contract', () => {
  it('parses one complete versioned fence and preserves surrounding text', () => {
    const parsed = parseGenUIViewFence(`Before\n\n\`\`\`mux-view\n${JSON.stringify(spec)}\n\`\`\`\nAfter`);
    assert.equal(parsed.state, 'valid');
    if (parsed.state !== 'valid') return;
    assert.equal(parsed.before, 'Before\n\n');
    assert.equal(parsed.after, 'After');
    assert.equal(parsed.spec.id, 'comparison');
    assert.match(genUIViewText(parsed.spec), /Option \| Fit/);
    assert.match(genUIViewText(parsed.spec), /Model claim: 4 items/);
  });
  it('projects table and chart text with labels, kind, and explicit unavailable values', () => {
    const accepted = validateGenUIView({ version: 1, id: 'chart-view', blocks: [
      { id: 'table', type: 'table', columns: ['Name', 'Value'], rows: [['A', null]] },
      { id: 'chart', type: 'chart', kind: 'bar', title: 'Totals', xKey: 'month', series: [{ key: 'count', label: 'Count' }], data: [{ month: 'Jan', count: null }] },
    ] });
    assert.ok(accepted);
    if (!accepted) return;
    const projected = genUIViewText(accepted);
    assert.match(projected, /A \| Unavailable/);
    assert.match(projected, /Bar chart: Totals/);
    assert.match(projected, /month \| Count \(count\)/);
    assert.match(projected, /Jan \| Unavailable/);
  });
  it('preserves chart precision, signs, zero, null, and validates part-to-whole data', () => {
    const accepted = validateGenUIView({ version: 1, id: 'fidelity', blocks: [
      { id: 'line', type: 'chart', kind: 'line', xKey: 'x', series: [{ key: 'y', label: 'Y' }], data: [{ x: 'tiny', y: 0.00042 }, { x: 'precise', y: 1.23456 }, { x: 'zero', y: 0 }, { x: 'negative', y: -2 }, { x: 'missing', y: null }] },
      { id: 'pie', type: 'chart', kind: 'donut', xKey: 'part', series: [{ key: 'value', label: 'Value' }], data: [{ part: 'A', value: 0 }, { part: 'B', value: 2 }] },
    ] });
    assert.ok(accepted);
    if (!accepted) return;
    const line = accepted.blocks[0];
    assert.equal(line.type, 'chart');
    if (line.type === 'chart') {
      assert.deepEqual(line.data.map(row => row.y), [0.00042, 1.23456, 0, -2, null]);
      const projected = genUIViewText({ version: 1, id: 'fidelity', blocks: [line] });
      for (const value of ['0.00042', '1.23456', '0', '-2', 'Unavailable']) assert.ok(projected.includes(value));
    }
    assert.equal(validateGenUIView({ version: 1, id: 'negative-pie', blocks: [{ id: 'p', type: 'chart', kind: 'pie', xKey: 'part', series: [{ key: 'value', label: 'Value' }], data: [{ part: 'A', value: -1 }] }] }), null);
    assert.equal(validateGenUIView({ version: 1, id: 'unknown-pie', blocks: [{ id: 'p', type: 'chart', kind: 'pie', xKey: 'part', series: [{ key: 'value', label: 'Value' }], data: [{ part: 'A', value: null }] }] }), null);
    assert.equal(validateGenUIView({ version: 1, id: 'multi-pie', blocks: [{ id: 'p', type: 'chart', kind: 'pie', xKey: 'part', series: [{ key: 'a', label: 'A' }, { key: 'b', label: 'B' }], data: [{ part: 'A', a: 2, b: 3 }] }] }), null);
  });
  it('bounds diagrams and choice cards and rejects unsafe or unresolved graph relations', () => {
    const view = validateGenUIView({ version: 1, id: 'interactive', blocks: [
      { id: 'graph', type: 'diagram', kind: 'flow', title: 'Process', nodes: [{ id: 'start', label: 'Start' }, { id: 'end', label: 'Finish' }], edges: [{ from: 'start', to: 'end', label: 'continue' }] },
      { id: 'state', type: 'semantic', status: 'success', label: 'Model says complete', detail: 'Unverified claim.' },
      { id: 'answer', type: 'choice', mode: 'single', prompt: 'Which option?', options: [{ id: 'first', label: 'First', actionText: 'Ask about first' }, { id: 'second', label: 'Second' }] },
    ] });
    assert.ok(view);
    if (view) {
      const projected = genUIViewText(view);
      assert.match(projected, /start -> end \(continue\)/);
      assert.match(projected, /Model-reported success · unverified/);
      assert.match(projected, /Ask about first/);
    }
    const badGraph = (nodes: unknown, edges: unknown) => validateGenUIView({ version: 1, id: 'bad', blocks: [{ id: 'g', type: 'diagram', kind: 'hierarchy', nodes, edges }] });
    assert.equal(badGraph([{ id: 'a', label: 'A' }, { id: 'b', label: 'B' }], [{ from: 'a', to: 'missing' }]), null);
    assert.equal(badGraph([{ id: 'a', label: 'A' }, { id: 'a', label: 'Duplicate' }], [{ from: 'a', to: 'a' }]), null);
    assert.equal(badGraph([{ id: 'a', label: 'A' }, { id: 'b', label: 'B' }], [{ from: 'a', to: 'b', onClick: 'run' }]), null);
    assert.equal(validateGenUIView({ version: 1, id: 'bad-choice', blocks: [{ id: 'c', type: 'choice', mode: 'single', prompt: 'Choose', options: [{ id: 'same', label: 'A' }, { id: 'same', label: 'B' }] }] }), null);
    assert.equal(validateGenUIView({ version: 1, id: 'too-many', blocks: [{ id: 'c', type: 'choice', mode: 'multiple', prompt: 'Choose', options: Array.from({ length: GENUI_LIMITS.maxChoiceOptions + 1 }, (_, i) => ({ id: `o${i}`, label: `Option ${i}` })) }] }), null);
    assert.equal(validateGenUIView({ version: 1, id: 'bad-semantic', blocks: [{ id: 's', type: 'semantic', status: 'success', label: 'Passed', verified: true }] }), null);
  });
  it('keeps incomplete or invalid payloads as ordinary text fallback', () => {
    assert.equal(parseGenUIViewFence('Before\n```mux-view\n{"version":1').state, 'incomplete');
    assert.equal(parseGenUIViewFence('```mux-view\n{bad json}\n```').state, 'invalid');
    assert.equal(parseGenUIViewFence('plain response').state, 'absent');
  });
  it('rejects unknown authority fields, prototype pollution, unsafe source URLs, and cycles', () => {
    assert.equal(validateGenUIView({ ...spec, verified: true }), null);
    assert.equal(validateGenUIView(JSON.parse('{"version":1,"id":"x","blocks":[{"id":"x","type":"text","text":"ok","__proto__":{"polluted":true}}]}')), null);
    for (const url of ['javascript:alert(1)', 'https://127.0.0.1/private', 'http://localhost/admin', 'https://192.168.1.4/a', 'https://[::1]/', 'https://user:pass@example.com/', 'http://printer.local/']) {
      assert.equal(validateGenUIView({ version: 1, id: 'x', blocks: [{ id: 's', type: 'sources', items: [{ title: 'bad', url }] }] }), null, url);
    }
    assert.equal(validateGenUIView({ version: 1, id: 'x', blocks: [{ id: 's', type: 'sources', items: [{ title: 'good', url: 'https://example.org/article' }] }] })?.blocks.length, 1);
    const cyclic: Record<string, unknown> = { version: 1, id: 'x', blocks: [] };
    cyclic.extra = cyclic;
    assert.equal(validateGenUIView(cyclic), null);
    let getterRan = false;
    const getter: Record<string, unknown> = { version: 1, id: 'x', blocks: [] };
    Object.defineProperty(getter, 'extra', { enumerable: true, get() { getterRan = true; return 'large'; } });
    assert.equal(validateGenUIView(getter), null);
    assert.equal(getterRan, false);
  });
  it('enforces explicit byte, string, node, row, series, and finite-number bounds', () => {
    assert.equal(validateGenUIView(spec, GENUI_LIMITS.specBytes + 1), null);
    assert.equal(validateGenUIView({ version: 1, id: 'x', blocks: [{ id: 'a', type: 'text', text: 'x'.repeat(GENUI_LIMITS.maxString + 1) }] }), null);
    assert.equal(validateGenUIView({ version: 1, id: 'x', blocks: Array.from({ length: GENUI_LIMITS.maxNodes + 1 }, (_, i) => ({ id: `a${i}`, type: 'text', text: 'x' })) }), null);
    assert.equal(validateGenUIView({ version: 1, id: 'x', blocks: [{ id: 't', type: 'table', columns: ['a'], rows: Array.from({ length: GENUI_LIMITS.maxRows + 1 }, () => ['x']) }] }), null);
    assert.equal(validateGenUIView({ version: 1, id: 'x', blocks: [{ id: 'c', type: 'chart', kind: 'line', xKey: 'x', series: Array.from({ length: GENUI_LIMITS.maxSeries + 1 }, (_, i) => ({ key: `y${i}`, label: `Series ${i}` })), data: [{ x: 'a' }] }] }), null);
    assert.equal(validateGenUIView({ version: 1, id: 'x', blocks: [{ id: 'c', type: 'chart', kind: 'line', xKey: 'x', series: [{ key: 'y', label: 'Y' }], data: [{ x: 'a', y: Number.POSITIVE_INFINITY }] }] }), null);
    assert.equal(validateGenUIView({ version: 1, id: 'x', blocks: Array.from({ length: 7 }, (_, i) => ({ id: `t${i}`, type: 'text', text: 'x'.repeat(8_000) })) }), null);
    let nested: Record<string, unknown> = { leaf: 1 };
    for (let i = 0; i < GENUI_LIMITS.maxDepth + 1; i++) nested = { child: nested };
    const deep = { version: 1, id: 'x', blocks: [{ id: 'a', type: 'text', text: 'x', extra: nested }] };
    assert.equal(validateGenUIView(deep), null);
    assert.equal(GENUI_LIMITS.maxPatches, 0);
    assert.equal(validateGenUIView({ ...spec, patches: [{ revision: 1, value: spec }] }), null);
    const flooded = { version: 1, id: 'x', blocks: [], ...Object.fromEntries(Array.from({ length: GENUI_LIMITS.maxTraversalValues + 10 }, (_, i) => [`k${i}`, i])) };
    assert.equal(validateGenUIView(flooded), null);
    assert.equal(validateGenUIView({ version: 1, id: 'x', blocks: [{ id: 't', type: 'table', columns: ['x'], rows: new Array(1_000_000) }] }), null);
    assert.equal(validateGenUIView({ version: 1, id: 'x', blocks: [{ id: 't', type: 'text', text: 'x'.repeat(1_000_000) }] }), null);
  });
  it('bounds optional follow-up drafts and keeps them as plain text suggestions', () => {
    const drafts = { version: 1, id: 'drafts', blocks: [{ id: 'ideas', type: 'followup-drafts', items: ['Explain the first option.', 'Compare the risks.', 'Show an example.', 'Summarize the tradeoffs.'] }] };
    const accepted = validateGenUIView(drafts);
    assert.ok(accepted);
    if (accepted) assert.match(genUIViewText(accepted), /Summarize the tradeoffs/);
    assert.equal(validateGenUIView({ version: 1, id: 'drafts', blocks: [{ id: 'ideas', type: 'followup-drafts', items: [] }] }), null);
    assert.equal(validateGenUIView({ version: 1, id: 'drafts', blocks: [{ id: 'ideas', type: 'followup-drafts', items: Array(5).fill('A safe draft') }] }), null);
    assert.equal(validateGenUIView({ version: 1, id: 'drafts', blocks: [{ id: 'ideas', type: 'followup-drafts', items: ['x'.repeat(GENUI_LIMITS.maxDraftText + 1)] }] }), null);
  });
  it('projects local checklist state without changing the source spec', () => {
    const accepted = validateGenUIView({ version: 1, id: 'todo', blocks: [{ id: 'steps', type: 'checklist', items: ['First', 'Second'] }] });
    assert.ok(accepted);
    if (!accepted) return;
    const source = JSON.stringify(accepted);
    const viewText = genUIViewText(accepted, new Map([['steps', new Set([0])]]));
    assert.match(viewText, /- \[x\] First/);
    assert.match(viewText, /- \[ \] Second/);
    assert.equal(JSON.stringify(accepted), source);
  });
});
