import { isAllowedWebUrl } from '@muse-code-desktop/shared-contracts/safety';

/** Untrusted, display-only structured response data. Host authority is never read from this contract. */
export const GENUI_LIMITS = Object.freeze({
  specBytes: 96_000,
  maxNodes: 120,
  maxDepth: 8,
  maxString: 8_000,
  totalText: 48_000,
  maxTraversalValues: 4_000,
  maxRows: 200,
  maxColumns: 12,
  maxSeries: 6,
  maxDrafts: 4,
  maxDraftText: 1_000,
  maxChoiceOptions: 4,
  maxChoiceText: 500,
  maxGraphNodes: 40,
  maxGraphEdges: 60,
  /** Patch streams are not accepted by this version; only complete fences are parsed. */
  maxPatches: 0,
});

const forbiddenKeys = new Set(['__proto__', 'prototype', 'constructor']);
const allowedRoots = new Set(['version', 'id', 'title', 'blocks']);
const allowedTypes = new Set(['text', 'markdown', 'metric', 'table', 'chart', 'diagram', 'semantic', 'choice', 'checklist', 'followup-drafts', 'sources', 'test-summary', 'diff']);
const isRecord = (value: unknown): value is Record<string, unknown> => !!value && typeof value === 'object' && !Array.isArray(value);

export type GenUIViewBlock =
  | { id: string; type: 'text'; text: string }
  | { id: string; type: 'markdown'; text: string }
  | { id: string; type: 'metric'; label: string; value: string | number; unit?: string; source?: string }
  | { id: string; type: 'table'; title?: string; columns: string[]; rows: (string | number | boolean | null)[][] }
  | { id: string; type: 'chart'; kind: 'line' | 'bar' | 'area' | 'scatter' | 'pie' | 'donut'; title?: string; xKey: string; series: { key: string; label: string }[]; data: Record<string, string | number | null>[] }
  | { id: string; type: 'diagram'; kind: 'flow' | 'hierarchy' | 'process'; title?: string; nodes: { id: string; label: string }[]; edges: { from: string; to: string; label?: string }[] }
  | { id: string; type: 'semantic'; status: 'success' | 'failure' | 'warning' | 'unknown'; label: string; detail?: string }
  | { id: string; type: 'choice'; mode: 'single' | 'multiple'; prompt: string; options: { id: string; label: string; actionText?: string }[] }
  | { id: string; type: 'checklist'; items: string[] }
  | { id: string; type: 'followup-drafts'; items: string[] }
  | { id: string; type: 'sources'; items: { title: string; url?: string }[] }
  | { id: string; type: 'test-summary'; passed: number; failed: number; skipped: number; details: string[] }
  | { id: string; type: 'diff'; text: string };

export interface GenUIViewSpec { version: 1; id: string; title?: string; blocks: GenUIViewBlock[] }
export interface GenUIViewChoiceContinue {
  messageId: string;
  viewId: string;
  viewVersion: 1;
  viewSpec: GenUIViewSpec;
  blockId: string;
  selectionMode: 'single' | 'multiple';
  selected: { optionId: string; label: string; actionText?: string }[];
}
export type GenUIViewChoiceContinueHandler = (payload: GenUIViewChoiceContinue) => boolean | void | Promise<boolean>;
export type GenUIViewParse =
  | { state: 'absent' | 'incomplete' | 'invalid'; before: string; after: string }
  | { state: 'valid'; before: string; after: string; spec: GenUIViewSpec };

function checkKeys(value: Record<string, unknown>, allowed: readonly string[]): boolean {
  return Object.keys(value).every(key => !forbiddenKeys.has(key) && allowed.includes(key));
}
function shortText(value: unknown, max: number = GENUI_LIMITS.maxString, allowEmpty: boolean = true): value is string {
  return typeof value === 'string' && value.length <= max && (allowEmpty || value.trim().length > 0);
}
function safeKey(value: unknown): value is string {
  return typeof value === 'string' && /^[A-Za-z][A-Za-z0-9_-]{0,39}$/.test(value) && !forbiddenKeys.has(value);
}
function finite(value: unknown): value is number { return typeof value === 'number' && Number.isFinite(value) && Math.abs(value) <= 1e15; }
function displayUrl(value: unknown): value is string {
  return shortText(value, 4096, false) && isAllowedWebUrl(value);
}

/** Validate an already-parsed value, including direct/cyclic caller input. */
export function validateGenUIView(input: unknown, serializedBytes?: number): GenUIViewSpec | null {
  try {
    const active = new WeakSet<object>();
    let allStrings = 0;
    let visitedValues = 0;
    let estimatedBytes = 2;
    const encoder = new TextEncoder();
    const addStringBudget = (value: string): boolean => {
      if (value.length > GENUI_LIMITS.maxString || allStrings + value.length > GENUI_LIMITS.totalText) return false;
      allStrings += value.length;
      estimatedBytes += encoder.encode(JSON.stringify(value)).byteLength + 1;
      return estimatedBytes <= GENUI_LIMITS.specBytes;
    };
    const shapeWithinBounds = (value: unknown, depth: number): boolean => {
      if (depth > GENUI_LIMITS.maxDepth || ++visitedValues > GENUI_LIMITS.maxTraversalValues) return false;
      if (typeof value === 'string') return addStringBudget(value);
      if (value === null || typeof value === 'boolean' || typeof value === 'number') {
        estimatedBytes += 16;
        return (value === null || typeof value === 'boolean' || Number.isFinite(value)) && estimatedBytes <= GENUI_LIMITS.specBytes;
      }
      if (typeof value !== 'object') return false;
      if (active.has(value)) return false;
      const prototype = Object.getPrototypeOf(value);
      if (!Array.isArray(value) && prototype !== Object.prototype && prototype !== null) return false;
      if (Object.getOwnPropertyDescriptor(value, 'toJSON')) return false;
      active.add(value);
      let safe = true;
      if (Array.isArray(value)) {
        estimatedBytes += 2;
        if (value.length > GENUI_LIMITS.maxRows) safe = false;
        for (let index = 0; safe && index < value.length; index++) {
          const descriptor = Object.getOwnPropertyDescriptor(value, String(index));
          safe = !!descriptor && Object.hasOwn(descriptor, 'value') && shapeWithinBounds(descriptor.value, depth + 1);
        }
        if (safe) {
          for (const key in value) {
            if (!Object.hasOwn(value, key)) continue;
            if (!/^(0|[1-9]\d*)$/.test(key) || Number(key) >= value.length) { safe = false; break; }
          }
        }
      } else {
        estimatedBytes += 2;
        for (const key in value) {
          if (!safe) break;
          if (!Object.hasOwn(value, key)) continue;
          if (++visitedValues > GENUI_LIMITS.maxTraversalValues || !addStringBudget(key)) { safe = false; break; }
          const descriptor = Object.getOwnPropertyDescriptor(value, key);
          safe = !forbiddenKeys.has(key) && !!descriptor && Object.hasOwn(descriptor, 'value') && shapeWithinBounds(descriptor.value, depth + 1);
        }
      }
      active.delete(value);
      return safe && estimatedBytes <= GENUI_LIMITS.specBytes;
    };
    if (!shapeWithinBounds(input, 0)) return null;
    if ((serializedBytes ?? estimatedBytes) > GENUI_LIMITS.specBytes) return null;
    if (!isRecord(input) || !checkKeys(input, [...allowedRoots]) || input.version !== 1 || !safeKey(input.id)) return null;
    if (input.title !== undefined && !shortText(input.title, 200)) return null;
    if (!Array.isArray(input.blocks) || input.blocks.length < 1 || input.blocks.length > GENUI_LIMITS.maxNodes) return null;
    const seenObjects = new WeakSet<object>();
    const seenIds = new Set<string>();
    let nodeCount = 0;
    let totalText = 0;
    const addText = (value: unknown, max: number = GENUI_LIMITS.maxString, allowEmpty: boolean = true): value is string => {
      if (!shortText(value, max, allowEmpty)) return false;
      totalText += value.length;
      return totalText <= GENUI_LIMITS.totalText;
    };
    const visit = (node: unknown, depth: number): GenUIViewBlock | null => {
      if (depth > GENUI_LIMITS.maxDepth || ++nodeCount > GENUI_LIMITS.maxNodes || !isRecord(node) || seenObjects.has(node)) return null;
      seenObjects.add(node);
      if (!shortText(node.id, 80, false) || seenIds.has(node.id) || typeof node.type !== 'string' || !allowedTypes.has(node.type)) return null;
      seenIds.add(node.id);
      switch (node.type) {
        case 'text': case 'markdown':
          if (!checkKeys(node, ['id', 'type', 'text']) || !addText(node.text, GENUI_LIMITS.maxString)) return null;
          return { id: node.id, type: node.type, text: node.text };
        case 'metric':
          if (!checkKeys(node, ['id', 'type', 'label', 'value', 'unit', 'source']) || !addText(node.label, 120) || !(shortText(node.value, 80) || finite(node.value)) || (node.unit !== undefined && !addText(node.unit, 24)) || (node.source !== undefined && !addText(node.source, 160))) return null;
          return { id: node.id, type: 'metric', label: node.label, value: node.value, ...(node.unit === undefined ? {} : { unit: node.unit }), ...(node.source === undefined ? {} : { source: node.source }) };
        case 'table': {
          if (!checkKeys(node, ['id', 'type', 'title', 'columns', 'rows']) || (node.title !== undefined && !addText(node.title, 200)) || !Array.isArray(node.columns) || node.columns.length < 1 || node.columns.length > GENUI_LIMITS.maxColumns || !node.columns.every(c => addText(c, 120, false)) || new Set(node.columns).size !== node.columns.length || !Array.isArray(node.rows) || node.rows.length > GENUI_LIMITS.maxRows) return null;
          const rows: (string | number | boolean | null)[][] = [];
          for (const row of node.rows) {
            if (!Array.isArray(row) || row.length !== node.columns.length) return null;
            const cells: (string | number | boolean | null)[] = [];
            for (const cell of row) {
              if (cell === null || typeof cell === 'boolean' || finite(cell)) cells.push(cell as string | number | boolean | null);
              else if (addText(cell, 2_000)) cells.push(cell);
              else return null;
            }
            rows.push(cells);
          }
          return { id: node.id, type: 'table', ...(node.title === undefined ? {} : { title: node.title }), columns: node.columns as string[], rows };
        }
        case 'chart': {
          if (!checkKeys(node, ['id', 'type', 'kind', 'title', 'xKey', 'series', 'data']) || !['line', 'bar', 'area', 'scatter', 'pie', 'donut'].includes(String(node.kind)) || (node.title !== undefined && !addText(node.title, 200)) || !safeKey(node.xKey) || !Array.isArray(node.series) || node.series.length < 1 || node.series.length > GENUI_LIMITS.maxSeries || !Array.isArray(node.data) || node.data.length < 1 || node.data.length > GENUI_LIMITS.maxRows) return null;
          const series: { key: string; label: string }[] = [];
          for (const item of node.series) {
            if (!isRecord(item) || !checkKeys(item, ['key', 'label']) || !safeKey(item.key) || item.key === node.xKey || !addText(item.label, 120, false)) return null;
            series.push({ key: item.key, label: item.label });
          }
          if (new Set(series.map(s => s.key)).size !== series.length) return null;
          if ((node.kind === 'pie' || node.kind === 'donut') && series.length !== 1) return null;
          const keys = new Set([node.xKey, ...series.map(s => s.key)]);
          const data: Record<string, string | number | null>[] = [];
          for (const row of node.data) {
            if (!isRecord(row) || !checkKeys(row, [...keys]) || Object.keys(row).some(k => !keys.has(k))) return null;
            const x = row[node.xKey];
            if (!(shortText(x, 128) || finite(x))) return null;
            const out: Record<string, string | number | null> = { [node.xKey]: x };
            for (const item of series) {
              const y = row[item.key];
              if (y !== null && !finite(y)) return null;
              if ((node.kind === 'pie' || node.kind === 'donut') && (typeof y !== 'number' || y < 0)) return null;
              out[item.key] = y as number | null;
            }
            data.push(out);
          }
          return { id: node.id, type: 'chart', kind: node.kind as 'line' | 'bar' | 'area' | 'scatter' | 'pie' | 'donut', ...(node.title === undefined ? {} : { title: node.title }), xKey: node.xKey, series, data };
        }
        case 'diagram': {
          if (!checkKeys(node, ['id', 'type', 'kind', 'title', 'nodes', 'edges']) || !['flow', 'hierarchy', 'process'].includes(String(node.kind)) || (node.title !== undefined && !addText(node.title, 200)) || !Array.isArray(node.nodes) || node.nodes.length < 2 || node.nodes.length > GENUI_LIMITS.maxGraphNodes || !Array.isArray(node.edges) || node.edges.length < 1 || node.edges.length > GENUI_LIMITS.maxGraphEdges) return null;
          const nodes: { id: string; label: string }[] = [];
          for (const item of node.nodes) {
            if (!isRecord(item) || !checkKeys(item, ['id', 'label']) || !safeKey(item.id) || !addText(item.label, 200, false)) return null;
            nodes.push({ id: item.id, label: item.label });
          }
          if (new Set(nodes.map(item => item.id)).size !== nodes.length) return null;
          const ids = new Set(nodes.map(item => item.id));
          const edges: { from: string; to: string; label?: string }[] = [];
          const edgeKeys = new Set<string>();
          for (const item of node.edges) {
            if (!isRecord(item) || !checkKeys(item, ['from', 'to', 'label']) || !safeKey(item.from) || !safeKey(item.to) || item.from === item.to || !ids.has(item.from) || !ids.has(item.to) || (item.label !== undefined && !addText(item.label, 120))) return null;
            const edgeKey = `${item.from}\u0000${item.to}`;
            if (edgeKeys.has(edgeKey)) return null;
            edgeKeys.add(edgeKey);
            edges.push({ from: item.from, to: item.to, ...(item.label === undefined ? {} : { label: item.label }) });
          }
          return { id: node.id, type: 'diagram', kind: node.kind as 'flow' | 'hierarchy' | 'process', ...(node.title === undefined ? {} : { title: node.title }), nodes, edges };
        }
        case 'semantic':
          if (!checkKeys(node, ['id', 'type', 'status', 'label', 'detail']) || !['success', 'failure', 'warning', 'unknown'].includes(String(node.status)) || !addText(node.label, 200, false) || (node.detail !== undefined && !addText(node.detail, 1_000))) return null;
          return { id: node.id, type: 'semantic', status: node.status as 'success' | 'failure' | 'warning' | 'unknown', label: node.label, ...(node.detail === undefined ? {} : { detail: node.detail }) };
        case 'choice': {
          if (!checkKeys(node, ['id', 'type', 'mode', 'prompt', 'options']) || !['single', 'multiple'].includes(String(node.mode)) || !addText(node.prompt, 300, false) || !Array.isArray(node.options) || node.options.length < 2 || node.options.length > GENUI_LIMITS.maxChoiceOptions) return null;
          const options: { id: string; label: string; actionText?: string }[] = [];
          for (const item of node.options) {
            if (!isRecord(item) || !checkKeys(item, ['id', 'label', 'actionText']) || !safeKey(item.id) || !addText(item.label, GENUI_LIMITS.maxChoiceText, false) || (item.actionText !== undefined && !addText(item.actionText, GENUI_LIMITS.maxChoiceText))) return null;
            options.push({ id: item.id, label: item.label, ...(item.actionText === undefined ? {} : { actionText: item.actionText }) });
          }
          if (new Set(options.map(item => item.id)).size !== options.length) return null;
          return { id: node.id, type: 'choice', mode: node.mode as 'single' | 'multiple', prompt: node.prompt, options };
        }
        case 'checklist':
          if (!checkKeys(node, ['id', 'type', 'items']) || !Array.isArray(node.items) || node.items.length > 40 || !node.items.every(item => addText(item, 500, false))) return null;
          return { id: node.id, type: 'checklist', items: node.items as string[] };
        case 'followup-drafts':
          if (!checkKeys(node, ['id', 'type', 'items']) || !Array.isArray(node.items) || node.items.length < 1 || node.items.length > GENUI_LIMITS.maxDrafts || !node.items.every(item => addText(item, GENUI_LIMITS.maxDraftText, false))) return null;
          return { id: node.id, type: 'followup-drafts', items: node.items as string[] };
        case 'sources': {
          if (!checkKeys(node, ['id', 'type', 'items']) || !Array.isArray(node.items) || node.items.length > 30) return null;
          const items: { title: string; url?: string }[] = [];
          for (const item of node.items) {
            if (!isRecord(item) || !checkKeys(item, ['title', 'url']) || !addText(item.title, 200, false) || (item.url !== undefined && (!displayUrl(item.url) || !addText(item.url, 4096, false)))) return null;
            items.push({ title: item.title, ...(item.url === undefined ? {} : { url: item.url }) });
          }
          return { id: node.id, type: 'sources', items };
        }
        case 'test-summary':
          if (!checkKeys(node, ['id', 'type', 'passed', 'failed', 'skipped', 'details']) || !Number.isSafeInteger(node.passed) || (node.passed as number) < 0 || (node.passed as number) > 1_000_000_000 || !Number.isSafeInteger(node.failed) || (node.failed as number) < 0 || (node.failed as number) > 1_000_000_000 || (node.skipped !== undefined && (!Number.isSafeInteger(node.skipped) || (node.skipped as number) < 0 || (node.skipped as number) > 1_000_000_000)) || (node.details !== undefined && (!Array.isArray(node.details) || node.details.length > 20 || !node.details.every(d => addText(d, 500))))) return null;
          return { id: node.id, type: 'test-summary', passed: node.passed as number, failed: node.failed as number, skipped: (node.skipped ?? 0) as number, details: (node.details ?? []) as string[] };
        case 'diff':
          if (!checkKeys(node, ['id', 'type', 'text']) || !addText(node.text, GENUI_LIMITS.maxString)) return null;
          return { id: node.id, type: 'diff', text: node.text };
        default: return null;
      }
    };
    const blocks = input.blocks.map(block => visit(block, 1));
    if (blocks.some(block => block === null)) return null;
    return { version: 1, id: input.id, ...(input.title === undefined ? {} : { title: input.title as string }), blocks: blocks as GenUIViewBlock[] };
  } catch { return null; }
}

export function parseGenUIViewFence(text: string): GenUIViewParse {
  // Use explicit line boundaries: multiline $ would stop the lazy body at an interior newline.
  const match = /(^|\r?\n) {0,3}```mux-view[ \t]*\r?\n([\s\S]*?)(?:\r?\n {0,3}```[ \t]*(?=\r?\n|$)|$)/.exec(text);
  if (!match) {
    const open = /(^|\r?\n) {0,3}```mux-view(?:[ \t]*\r?\n|$)/.exec(text);
    return open ? { state: 'incomplete', before: text, after: '' } : { state: 'absent', before: text, after: '' };
  }
  const start = match.index + match[1].length;
  const whole = match[0].slice(match[1].length);
  const body = match[2];
  const closing = /\r?\n {0,3}```[ \t]*(?=\r?\n|$)/.exec(whole);
  if (!closing) return { state: 'incomplete', before: text, after: '' };
  let value: unknown;
  try {
    if (new TextEncoder().encode(body).byteLength > GENUI_LIMITS.specBytes) return { state: 'invalid', before: text, after: '' };
    value = JSON.parse(body, (key, child) => { if (forbiddenKeys.has(key)) throw new Error('unsafe key'); return child; });
  } catch { return { state: 'invalid', before: text, after: '' }; }
  const spec = validateGenUIView(value, new TextEncoder().encode(body).byteLength);
  if (!spec) return { state: 'invalid', before: text, after: '' };
  const afterStart = start + closing.index + closing[0].length;
  return { state: 'valid', before: text.slice(0, start), after: text.slice(afterStart).replace(/^\r?\n/, ''), spec };
}

export function genUIViewText(spec: GenUIViewSpec, checkedLists: ReadonlyMap<string, ReadonlySet<number>> = new Map()): string {
  return [spec.title, ...spec.blocks.map(block => {
    switch (block.type) {
      case 'text': case 'markdown': return block.text;
      case 'metric': return `${block.label}: ${block.value}${block.unit ? ` ${block.unit}` : ''}${block.source ? ` (source: ${block.source})` : ''}`;
      case 'table': return `${block.title ?? 'Table'}\n${block.columns.join(' | ')}\n${block.rows.map(row => row.map(v => v === null ? 'Unavailable' : String(v)).join(' | ')).join('\n')}`;
      case 'chart': return `${block.kind[0].toUpperCase()}${block.kind.slice(1)} chart: ${block.title ?? 'Chart'}\n${[block.xKey, ...block.series.map(series => `${series.label} (${series.key})`)].join(' | ')}\n${block.data.map(row => [row[block.xKey], ...block.series.map(series => row[series.key])].map(value => value === null ? 'Unavailable' : String(value)).join(' | ')).join('\n')}`;
      case 'diagram': return `${block.kind[0].toUpperCase()}${block.kind.slice(1)} diagram: ${block.title ?? 'Diagram'}\nNodes: ${block.nodes.map(node => `${node.id} = ${node.label}`).join(' | ')}\nRelations: ${block.edges.map(edge => `${edge.from} -> ${edge.to}${edge.label ? ` (${edge.label})` : ''}`).join(' | ')}`;
      case 'semantic': return `Model-reported ${block.status} · unverified: ${block.label}${block.detail ? `\n${block.detail}` : ''}`;
      case 'choice': return `${block.prompt}\n${block.options.map(option => `- ${option.label}${option.actionText ? ` — ${option.actionText}` : ''}`).join('\n')}`;
      case 'checklist': return block.items.map((item, index) => `- [${checkedLists.get(block.id)?.has(index) ? 'x' : ' '}] ${item}`).join('\n');
      case 'followup-drafts': return `Follow-up draft suggestions\n${block.items.map((item, i) => `${i + 1}. ${item}`).join('\n')}`;
      case 'sources': return block.items.map(item => `Source: ${item.title}${item.url ? ` (${item.url})` : ''}`).join('\n');
      case 'test-summary': return `Model-reported test summary: ${block.passed} passed, ${block.failed} failed, ${block.skipped} skipped\n${block.details.join('\n')}`;
      case 'diff': return `Read-only diff\n${block.text}`;
    }
  })].filter(Boolean).join('\n\n');
}
