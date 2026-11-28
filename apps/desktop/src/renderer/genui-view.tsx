import * as React from 'react';
import { lazy, Suspense, useMemo, useRef, useState } from 'react';
import Markdown from 'react-markdown';
import remarkGfm from 'remark-gfm';
import { bidiMarkdown, proseDirection } from './bidi.js';
import type { GenUIViewBlock, GenUIViewChoiceContinue, GenUIViewChoiceContinueHandler, GenUIViewSpec } from '../shared/genui-view.js';
import { genUIViewText } from '../shared/genui-view.js';
import { compareCells, scalarText } from './wave1-presentation.js';
import { safeRichUrl } from './rich-content.js';
import { CopyContent } from './rich-response.js';
import type { CodeProjection } from './rich-content.js';

const RichChart = lazy(() => import('./rich-chart.js'));

export function toRichChartSource(block: Extract<GenUIViewBlock, { type: 'chart' }>): string {
  return JSON.stringify({ version: 1, type: block.kind, title: block.title, xKey: block.xKey, series: block.series, data: block.data });
}

function DiagramBlock({ block }: { block: Extract<GenUIViewBlock, { type: 'diagram' }> }): React.ReactElement {
  const markerId = `genui-arrow-${React.useId().replace(/[^a-z0-9_-]/gi, '')}`;
  const columns = 4, cellWidth = 180, cellHeight = 112, nodeWidth = 148, nodeHeight = 58;
  const rows = Math.ceil(block.nodes.length / columns), width = columns * cellWidth, height = Math.max(1, rows) * cellHeight;
  const points = new Map(block.nodes.map((node, index) => [node.id, { x: 16 + (index % columns) * cellWidth, y: 16 + Math.floor(index / columns) * cellHeight }]));
  const labelLines = (label: string) => {
    const words = label.split(/\s+/), lines: string[] = [];
    let line = '';
    for (const word of words) {
      if (line && `${line} ${word}`.length > 22) { lines.push(line); line = ''; }
      line = line ? `${line} ${word}` : word;
      if (lines.length === 2) break;
    }
    if (line && lines.length < 3) lines.push(line);
    if (lines.join(' ').length < label.length && lines.length) lines[lines.length - 1] = `${lines[lines.length - 1].slice(0, 19)}…`;
    return lines;
  };
  return <section className="genui-diagram" data-block-id={block.id} aria-label={`${block.kind} diagram: ${block.title ?? 'Untitled'}`}>
    <h3>{block.title ?? `${block.kind[0].toUpperCase()}${block.kind.slice(1)} diagram`}</h3>
    <div className="genui-diagram-scroll" role="img" aria-label={`${block.nodes.length} nodes and ${block.edges.length} directed relations`}>
      <svg viewBox={`0 0 ${width} ${height}`} width="100%" height={height} role="presentation" aria-hidden="true">
        <defs><marker id={markerId} markerWidth="8" markerHeight="8" refX="7" refY="3" orient="auto"><path d="M0,0 L0,6 L8,3 z" fill="var(--text-secondary)"/></marker></defs>
        {block.edges.map(edge => {
          const from = points.get(edge.from)!, to = points.get(edge.to)!;
          const x1 = from.x + nodeWidth / 2, y1 = from.y + nodeHeight / 2, x2 = to.x + nodeWidth / 2, y2 = to.y + nodeHeight / 2;
          const dx = x2 - x1, dy = y2 - y1;
          const boundary = 1 / Math.max(Math.abs(dx) / (nodeWidth / 2), Math.abs(dy) / (nodeHeight / 2));
          const sx = x1 + dx * boundary, sy = y1 + dy * boundary, ex = x2 - dx * boundary, ey = y2 - dy * boundary;
          return <g key={`${edge.from}:${edge.to}`}><path d={`M${sx},${sy} L${ex},${ey}`} fill="none" stroke="var(--text-secondary)" strokeWidth="1.5" markerEnd={`url(#${markerId})`}/>{edge.label && <text x={(sx + ex) / 2} y={(sy + ey) / 2 - 5} textAnchor="middle" fill="var(--text-secondary)" fontSize="11">{edge.label.slice(0, 36)}</text>}</g>;
        })}
        {block.nodes.map(node => {
          const point = points.get(node.id)!, lines = labelLines(node.label);
          return <g key={node.id}><rect x={point.x} y={point.y} width={nodeWidth} height={nodeHeight} rx="8" fill="var(--surface)" stroke="var(--border)" strokeWidth="1.5"/><text x={point.x + nodeWidth / 2} y={point.y + nodeHeight / 2 - (lines.length - 1) * 7} textAnchor="middle" dominantBaseline="middle" fill="var(--text)" fontSize="12">{lines.map((line, lineIndex) => <tspan key={lineIndex} x={point.x + nodeWidth / 2} dy={lineIndex === 0 ? 0 : 14}>{line}</tspan>)}</text></g>;
        })}
      </svg>
    </div>
    <details><summary>View nodes and relations</summary><ul>{block.nodes.map(node => <li key={node.id}><bdi dir="ltr">{node.id}</bdi>: {node.label}</li>)}</ul><ul>{block.edges.map(edge => <li key={`${edge.from}:${edge.to}`}><bdi dir="ltr">{edge.from} → {edge.to}</bdi>{edge.label ? ` · ${edge.label}` : ''}</li>)}</ul></details>
  </section>;
}

function ChoiceBlock({ block, messageId, originMessageId, viewId, viewSpec, onContinue, disabled = false }: { block: Extract<GenUIViewBlock, { type: 'choice' }>; messageId: string; originMessageId: string; viewId: string; viewSpec: GenUIViewSpec; onContinue?: GenUIViewChoiceContinueHandler; disabled?: boolean }): React.ReactElement {
  const [selectedIds, setSelectedIds] = useState<ReadonlySet<string>>(() => new Set());
  const [pending, setPending] = useState(false), [result, setResult] = useState<'accepted' | 'rejected' | 'unconfirmed' | null>(null);
  const pendingRef = useRef(false);
  const selected = block.options.filter(option => selectedIds.has(option.id));
  const toggle = (id: string, checked: boolean) => {
    setResult(null);
    setSelectedIds(current => {
      const next = new Set(current);
      if (block.mode === 'single') { next.clear(); if (checked) next.add(id); }
      else if (checked) next.add(id); else next.delete(id);
      return next;
    });
  };
  const submit = async () => {
    if (!onContinue || pendingRef.current || !selected.length) return;
    pendingRef.current = true; setPending(true); setResult(null);
    const payload: GenUIViewChoiceContinue = {
      messageId: originMessageId, viewId, viewVersion: viewSpec.version, viewSpec, blockId: block.id, selectionMode: block.mode,
      selected: selected.map(option => ({ optionId: option.id, label: option.label, ...(option.actionText === undefined ? {} : { actionText: option.actionText }) })),
    };
    try {
      const acknowledgement = await onContinue(payload);
      setResult(acknowledgement === true ? 'accepted' : acknowledgement === false ? 'rejected' : 'unconfirmed');
    } catch { setResult('rejected'); }
    finally { pendingRef.current = false; setPending(false); }
  };
  const groupName = `${messageId}:${viewSpec.id}:${block.id}`;
  return <fieldset className="genui-choice" data-block-id={block.id}>
    <legend>{block.prompt}</legend>
    {block.options.map(option => <label key={option.id}><input type={block.mode === 'single' ? 'radio' : 'checkbox'} name={groupName} checked={selectedIds.has(option.id)} disabled={disabled || pending || result === 'accepted'} onChange={event => toggle(option.id, event.currentTarget.checked)}/><span dir="auto"><strong>{option.label}</strong>{option.actionText && <small>{option.actionText}</small>}</span></label>)}
    <div className="genui-choice-preview" aria-live="polite"><strong>Will continue with</strong>{selected.length ? <ul>{selected.map(option => <li key={option.id}>{option.label}{option.actionText ? ` — ${option.actionText}` : ''}</li>)}</ul> : <span> Select an option.</span>}</div>
    <button type="button" disabled={!onContinue || disabled || !selected.length || pending || result === 'accepted'} onClick={() => { void submit(); }}>{pending ? 'Preparing…' : 'Continue'}</button>
    {!onContinue && <small className="muted">Choice handoff is unavailable in this conversation.</small>}
    {onContinue && disabled && <small className="muted">Choice handoff is currently unavailable.</small>}
    {result === 'accepted' && <p role="status">Added for review in the composer. Use the normal Send control to continue.</p>}
    {result === 'rejected' && <p role="status">This choice could not be added. The conversation may have changed.</p>}
    {result === 'unconfirmed' && <p role="status">The host did not confirm the handoff. Check the composer before sending.</p>}
  </fieldset>;
}

function ChartBlock({ block, messageId }: { block: Extract<GenUIViewBlock, { type: 'chart' }>; messageId: string }): React.ReactElement {
  const source = useMemo(() => toRichChartSource(block), [block]);
  const code: CodeProjection = { id: `${messageId}:genui:${block.id}`, provenance: 'model-text', language: 'mux-chart', source, complete: true };
  return <Suspense fallback={<p role="status">Chart is loading; its data remains available in text view.</p>}><RichChart block={code}/></Suspense>;
}

function TableBlock({ block }: { block: Extract<GenUIViewBlock, { type: 'table' }> }): React.ReactElement {
  const [query, setQuery] = useState('');
  const [sort, setSort] = useState<{ column: number; direction: 1 | -1 } | null>(null);
  const rows = useMemo(() => {
    const filtered = block.rows.filter(row => !query || row.some(cell => String(cell ?? '').toLocaleLowerCase().includes(query.toLocaleLowerCase())));
    if (!sort) return filtered;
    return [...filtered].sort((left, right) => compareCells(left[sort.column], right[sort.column]) * sort.direction);
  }, [block.rows, query, sort]);
  return <section className="rich-table-scroll" dir={proseDirection(block.title ?? block.columns.join(' '))} tabIndex={0} aria-label={block.title ?? 'Response table'}>
    <div className="msg-code-head" dir={proseDirection(block.title ?? 'Table')}><strong>{block.title ?? 'Table'}</strong><span className="rich-spacer"/><label dir="ltr">Filter <input type="search" value={query} onChange={event => setQuery(event.currentTarget.value)} aria-label="Filter table rows"/></label></div>
    <table><thead><tr>{block.columns.map((column, index) => <th scope="col" dir={proseDirection(column)} aria-sort={sort?.column === index ? (sort.direction === 1 ? 'ascending' : 'descending') : 'none'} key={column}><button type="button" onClick={() => setSort(current => current?.column === index ? { column: index, direction: current.direction === 1 ? -1 : 1 } : { column: index, direction: 1 })}>{column}{sort?.column === index ? (sort.direction === 1 ? ' ↑' : ' ↓') : ''}</button></th>)}</tr></thead><tbody>{rows.map((row, i) => <tr key={i}>{row.map((cell, j) => <td key={j} dir={typeof cell === 'number' ? 'ltr' : proseDirection(scalarText(cell))}><bdi dir={typeof cell === 'number' ? 'ltr' : 'auto'}>{scalarText(cell)}</bdi></td>)}</tr>)}</tbody></table>
    <small className="muted">Filter and sort apply to this table only · {rows.length} of {block.rows.length} rows</small>
  </section>;
}

function MarkdownBlock({ block }: { block: Extract<GenUIViewBlock, { type: 'markdown' }> }): React.ReactElement {
  const [linkError, setLinkError] = useState(false);
  return <div className="msg-prose" dir="auto" data-block-id={block.id}>
    <Markdown remarkPlugins={[remarkGfm]} rehypePlugins={[bidiMarkdown]} skipHtml urlTransform={url => safeRichUrl(url) ?? ''} components={{
      a: ({ href, children }) => { const url = safeRichUrl(href); return url ? <a href={url} title="Model-written link · unverified" onClick={event => { event.preventDefault(); void window.museCode.openExternal(url).catch(() => setLinkError(true)); }}>{children}</a> : <span>{children}</span>; },
    }}>{block.text}</Markdown>
    {linkError && <p role="status">This link could not be opened under the application URL policy.</p>}
  </div>;
}

function ChecklistBlock({ block, messageId, checked, onToggle }: { block: Extract<GenUIViewBlock, { type: 'checklist' }>; messageId: string; checked: ReadonlySet<number>; onToggle: (index: number, checked: boolean) => void }): React.ReactElement {
  return <fieldset className="genui-checklist" data-block-id={block.id}>
    <legend>Checklist · {checked.size} of {block.items.length} checked · local view state</legend>
    {block.items.map((item, index) => {
      const id = `${messageId}:${block.id}:${index}`;
      return <label key={id}><input type="checkbox" checked={checked.has(index)} onChange={event => onToggle(index, event.currentTarget.checked)}/><span dir="auto">{item}</span></label>;
    })}
  </fieldset>;
}

function FollowUpDraftBlock({ block, onFollowUpDraft }: { block: Extract<GenUIViewBlock, { type: 'followup-drafts' }>; onFollowUpDraft?: (text: string) => void }): React.ReactElement {
  return <section data-block-id={block.id} aria-label="Follow-up draft suggestions">
    <h3>Follow-up drafts</h3>
    <ul>{block.items.map((text, index) => <li key={`${block.id}:${index}`}><span>{text}</span>{onFollowUpDraft && <button type="button" onClick={() => onFollowUpDraft(text)}>Prepare draft</button>}</li>)}</ul>
    {onFollowUpDraft && <small className="muted">Adds text to the composer only. Review and send it yourself.</small>}
  </section>;
}

function SourcesBlock({ block }: { block: Extract<GenUIViewBlock, { type: 'sources' }> }): React.ReactElement {
  const [linkError, setLinkError] = useState(false);
  return <section data-block-id={block.id}>
    <h3>Sources · model supplied, unverified</h3>
    <ul>{block.items.map((item, index) => {
      const url = safeRichUrl(item.url);
      return <li key={`${block.id}:${index}`}>{url ? <a href={url} title="Model-written source link · unverified" onClick={event => { event.preventDefault(); void window.museCode.openExternal(url).catch(() => setLinkError(true)); }}>{item.title}</a> : item.title}{item.url && <span dir="ltr"> · {item.url}</span>}</li>;
    })}</ul>
    {linkError && <p role="status">This source could not be opened under the application URL policy.</p>}
  </section>;
}

function ViewBlock({ block, messageId, originMessageId, viewId, viewSpec, checkedLists, onChecklistToggle, onFollowUpDraft, onChoiceContinue, choiceDisabled }: { block: GenUIViewBlock; messageId: string; originMessageId: string; viewId: string; viewSpec: GenUIViewSpec; checkedLists: ReadonlyMap<string, ReadonlySet<number>>; onChecklistToggle: (blockId: string, index: number, checked: boolean) => void; onFollowUpDraft?: (text: string) => void; onChoiceContinue?: GenUIViewChoiceContinueHandler; choiceDisabled?: boolean }): React.ReactElement {
  switch (block.type) {
    case 'text': return <p dir="auto" key={block.id}>{block.text}</p>;
    case 'markdown': return <MarkdownBlock key={block.id} block={block}/>;
    case 'metric': return <section className="rich-chart" key={block.id}><small>{block.label}</small><strong>{String(block.value)}{block.unit ? ` ${block.unit}` : ''}</strong>{block.source && <small>Model-provided source label: {block.source}</small>}</section>;
    case 'table': return <TableBlock key={block.id} block={block}/>;
    case 'chart': return <ChartBlock key={block.id} block={block} messageId={messageId}/>;
    case 'diagram': return <DiagramBlock key={block.id} block={block}/>;
    case 'semantic': return <section className={`genui-semantic genui-semantic-${block.status}`} key={block.id} data-status={block.status}><span className="genui-semantic-icon" aria-hidden="true">{block.status === 'success' ? '✓' : block.status === 'failure' ? '!' : block.status === 'warning' ? '⚠' : '·'}</span><div><strong>{block.label}</strong>{block.detail && <p>{block.detail}</p>}<small>Model-reported · unverified</small></div></section>;
    case 'choice': return <ChoiceBlock key={`${messageId}:${viewSpec.id}:${block.id}`} block={block} messageId={messageId} originMessageId={originMessageId} viewId={viewId} viewSpec={viewSpec} onContinue={onChoiceContinue} disabled={choiceDisabled}/>;
    case 'checklist': return <ChecklistBlock key={`${messageId}:${block.id}`} block={block} messageId={messageId} checked={checkedLists.get(block.id) ?? new Set()} onToggle={(index, checked) => onChecklistToggle(block.id, index, checked)}/>;
    case 'followup-drafts': return <FollowUpDraftBlock key={block.id} block={block} onFollowUpDraft={onFollowUpDraft}/>;
    case 'sources': return <SourcesBlock key={block.id} block={block}/>;
    case 'test-summary': return <section className="rich-chart" key={block.id}><h3>Model-reported test summary · unverified</h3><p>{block.passed} passed · {block.failed} failed · {block.skipped} skipped</p>{block.details.length > 0 && <details><summary>Details</summary><ul>{block.details.map((detail, i) => <li key={i}>{detail}</li>)}</ul></details>}</section>;
    case 'diff': return <details key={block.id}><summary>Read-only diff · model supplied</summary><pre dir="ltr">{block.text}</pre></details>;
  }
}

function GenUIViewContent({ spec, messageId, onFollowUpDraft, onChoiceContinue, choiceDisabled }: { spec: GenUIViewSpec; messageId: string; onFollowUpDraft?: (text: string) => void; onChoiceContinue?: GenUIViewChoiceContinueHandler; choiceDisabled?: boolean }): React.ReactElement {
  const [plain, setPlain] = useState(false);
  const [checkedLists, setCheckedLists] = useState<ReadonlyMap<string, ReadonlySet<number>>>(() => new Map());
  const onChecklistToggle = (blockId: string, index: number, checked: boolean) => setCheckedLists(current => {
    const next = new Map(current);
    const block = new Set(next.get(blockId) ?? []);
    if (checked) block.add(index); else block.delete(index);
    next.set(blockId, block);
    return next;
  });
  const projected = useMemo(() => genUIViewText(spec, checkedLists), [spec, checkedLists]);
  return <section className="rich-response mxw1 genui-view" dir="auto" data-view-id={`${messageId}:${spec.id}`} data-provenance="model-derived" aria-label={spec.title ?? 'Structured response'}>
    <div className="msg-code-head" dir={proseDirection(spec.title ?? 'Structured response')}><strong>{spec.title ?? 'Structured response'}</strong><span className="rich-spacer"/><span className="muted" dir="ltr">Model-provided · unverified</span><button type="button" aria-pressed={plain} onClick={() => setPlain(value => !value)}>{plain ? 'Interactive view' : 'Plain text'}</button>{plain && <CopyContent text={projected} label="Copy response"/>}</div>
    {plain ? <pre className="genui-plain" dir="auto">{projected}</pre> : <div className="genui-blocks">{spec.blocks.map(block => <ViewBlock key={`${messageId}:${spec.id}:${block.id}`} block={block} messageId={`${messageId}:${spec.id}`} originMessageId={messageId} viewId={`${messageId}:${spec.id}`} viewSpec={spec} checkedLists={checkedLists} onChecklistToggle={onChecklistToggle} onFollowUpDraft={onFollowUpDraft} onChoiceContinue={onChoiceContinue} choiceDisabled={choiceDisabled}/>)}</div>}
  </section>;
}

/** Local widget state belongs to the exact response revision. */
export function GenUIView(props: { spec: GenUIViewSpec; messageId: string; onFollowUpDraft?: (text: string) => void; onChoiceContinue?: GenUIViewChoiceContinueHandler; choiceDisabled?: boolean }): React.ReactElement {
  return <GenUIViewContent key={JSON.stringify([props.messageId, props.spec])} {...props}/>;
}
