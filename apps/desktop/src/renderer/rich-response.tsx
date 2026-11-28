import {en} from './locales/en.js';
import {ar} from './locales/ar.js';
import { bidiMarkdown } from './bidi.js';
import * as React from 'react';
import { memo, useEffect, useState, lazy, Suspense } from 'react';
import Markdown from 'react-markdown';
import remarkGfm from 'remark-gfm';
import type { ThemedToken } from 'shiki/types';
import type {ToolActivity} from '@muse-code-desktop/shared-contracts';
import { boundedRichText, HIGHLIGHT_LIMIT, projectCode, safeRichUrl, type CodeProjection } from './rich-content.js';
import { ReadOnlyDiff } from './tool-timeline.js';
import { GenUIView } from './genui-view.js';
import { parseGenUIViewFence, type GenUIViewChoiceContinueHandler } from '../shared/genui-view.js';
const Chart = lazy(() => import('./rich-chart.js'));
const Diagram = lazy(() => import('./rich-diagram.js'));

async function copyLogicalText(text: string): Promise<void> {
  try { await navigator.clipboard.writeText(text); return; } catch { /* Strict Electron permission handler can deny the async API. */ }
  const focused=document.activeElement as HTMLElement | null;
  const selection=window.getSelection();
  const ranges=selection?Array.from({length:selection.rangeCount},(_,i)=>selection.getRangeAt(i).cloneRange()):[];
  const field=document.createElement('textarea');
  field.value=text;field.dir='ltr';field.style.cssText='position:fixed;opacity:0;pointer-events:none';field.setAttribute('aria-hidden','true');
  document.body.append(field);
  try { field.select();if(!document.execCommand('copy'))throw Error('Clipboard unavailable'); }
  finally { field.remove();focused?.focus({preventScroll:true});if(selection){selection.removeAllRanges();for(const range of ranges)selection.addRange(range);} }
}

export function CopyContent({text, label = 'Copy',rtl=false}: {text: string; label?: string;rtl?:boolean}): React.ReactElement {
  const t=rtl?ar:en;
  const [state, setState] = useState<'idle'|'copied'|'error'>('idle');
  useEffect(() => { if (state === 'idle') return; const timer = setTimeout(() => setState('idle'), 2500); return () => clearTimeout(timer); }, [state]);
  return <span className="rich-copy"><button type="button" title={label} aria-label={state === 'copied' ? t.copiedMessage : label} onClick={() => { void copyLogicalText(text).then(() => setState('copied'), () => setState('error')); }}>{state === 'copied' ? t.copiedMessage : label}</button>{state !== 'idle' && <span role="status">{state === 'copied' ? t.copiedMessage : t.clipboardUnavailable}</span>}</span>;
}

export const CodeBlock = memo(function CodeBlock({block, streaming}: {block: CodeProjection; streaming: boolean}): React.ReactElement {
  const [wrap, setWrap] = useState(false);
  const [tokens, setTokens] = useState<ThemedToken[][]>([]);
  const [dark, setDark] = useState(false);
  useEffect(() => {
    const update = () => setDark(/dark/.test(document.documentElement.dataset.theme ?? document.body.dataset.theme ?? ''));
    update(); const observer = new MutationObserver(update); observer.observe(document.documentElement, {attributes: true, attributeFilter: ['data-theme']});
    return () => observer.disconnect();
  }, []);
  useEffect(() => {
    let current = true; setTokens([]);
    if (!streaming && block.complete && block.source.length <= HIGHLIGHT_LIMIT) {
      void import('./rich-highlight.js').then(m => m.highlightCode(block.source, block.language, dark)).then(t => { if (current) setTokens(t); }).catch(() => { /* Plain source remains readable. */ });
    }
    return () => { current = false; };
  }, [block.source, block.language, block.complete, streaming, dark]);
  return <div className="msg-code rich-code" dir="ltr" data-block-id={block.id} data-provenance={block.provenance}>
    <div className="msg-code-head"><span className="msg-code-lang">{block.language}</span><span className="rich-spacer"/><button type="button" aria-pressed={wrap} onClick={() => setWrap(!wrap)}>Wrap</button><CopyContent text={block.source} label="Copy code"/></div>
    <pre className={wrap ? 'rich-wrap' : undefined}><code>{tokens.length ? tokens.map((line, i) => <React.Fragment key={i}>{line.map((token, j) => <span key={j} style={{color: token.color}}>{token.content}</span>)}{i < tokens.length - 1 ? '\n' : ''}</React.Fragment>) : block.source}</code></pre>
  </div>;
});

class BlockBoundary extends React.Component<{source: string; children: React.ReactNode}, {failed: boolean}> {
  state = {failed: false};
  static getDerivedStateFromError(): {failed: boolean} { return {failed: true}; }
  render(): React.ReactNode { return this.state.failed ? <div role="status">Content could not be displayed.<pre>{this.props.source}</pre><CopyContent text={this.props.source}/></div> : this.props.children; }
}
export { BlockBoundary };
const RichMarkdown = memo(function RichMarkdown({source,messageId,streaming,sources=[]}: {source:string;messageId:string;streaming:boolean;sources?:ToolActivity['sources']}):React.ReactElement {
  const [linkError, setLinkError] = useState(false);
  const references=new Map(sources.map(s=>[safeRichUrl(s.url),s]));
  return <div className="msg-prose rich-response" dir="auto" data-provenance="model-text">
    <Markdown remarkPlugins={[remarkGfm]} rehypePlugins={[bidiMarkdown]} skipHtml urlTransform={url => safeRichUrl(url) ?? ''} components={{
      a: ({href, children, dir}) => { const url = safeRichUrl(href),reference=url?references.get(url):undefined; return url ? <a dir={dir ?? "auto"} href={url} className={reference?'rich-citation':undefined} data-source-id={reference?.id} title={reference?`Tool-provided reference · ${reference.id}`:'Model-written link · unverified'} onClick={event => { event.preventDefault(); void window.museCode.openExternal(url).catch(() => setLinkError(true)); }}>{children}{reference&&<sup> [{reference.id}]</sup>}</a> : <span>{children}</span>; },
      img: ({alt}) => <span className="muted">[Image: {alt || 'image'} — remote loading disabled]</span>,
      table: ({children}) => <div className="rich-table-scroll" tabIndex={0} role="region" aria-label="Data table"><table>{children}</table></div>,
      pre: ({children}) => <div className="rich-pre">{children}</div>,
      code: ({children, className, node}) => {
        const start = node?.position?.start.offset ?? 0, end = node?.position?.end.offset ?? start;
        const raw = source.slice(start, end);
        if (!/^ {0,3}(`{3,}|~{3,})/.test(raw) && !className && !String(children).includes('\n')) return <code dir="ltr">{children}</code>;
        const block = projectCode(messageId, raw, start, String(children), className?.replace(/^language-/, '') ?? 'text');
        const fallback=<CodeBlock block={block} streaming={streaming}/>;
        if(streaming||!block.complete)return fallback;
        return <BlockBoundary key={block.id} source={block.source}><Suspense fallback={fallback}>{block.language==='mux-chart'?<Chart block={block}/>:block.language==='mermaid'?<Diagram block={block}/>:block.language==='diff'?<ReadOnlyDiff source={block.source}/>:fallback}</Suspense></BlockBoundary>;
      },
    }}>{source}</Markdown>
    {linkError && <p role="status">This link could not be opened under the application URL policy.</p>}
  </div>;
});

const EMPTY_SOURCES: NonNullable<ToolActivity['sources']> = [];
const expandedResponses = new Set<string>();
export const RichResponse = memo(function RichResponse({text, messageId, streaming,sources=EMPTY_SOURCES,allowGenerativeUi=true,onFollowUpDraft,onChoiceContinue,choiceDisabled}: {text: string; messageId: string; streaming: boolean;sources?:ToolActivity['sources'];allowGenerativeUi?:boolean;onFollowUpDraft?:(text:string)=>void;onChoiceContinue?:GenUIViewChoiceContinueHandler;choiceDisabled?:boolean}): React.ReactElement {
  const [expanded, setExpanded] = useState(() => expandedResponses.has(messageId));
  if (text.length > 20_000 && !streaming) return <div className="rich-response-host" data-provenance="model-text">
    <p>{text.length.toLocaleString()} characters · Long response</p><CopyContent text={text} label="Copy full response"/>
    <button type="button" aria-expanded={expanded} onClick={() => { if (expanded) expandedResponses.delete(messageId); else expandedResponses.add(messageId); setExpanded(!expanded); }}>{expanded ? 'Collapse full response' : 'Show full response'}</button>
    {expanded && <pre dir="auto" style={{ whiteSpace: 'pre-wrap', overflowWrap: 'anywhere' }}>{text}</pre>}
  </div>;
  const source = boundedRichText(text);
  const view = streaming || !allowGenerativeUi ? null : parseGenUIViewFence(source);
  return <div className="rich-response-host" data-provenance="model-text"><BlockBoundary source={source}>
    {view?.state === 'valid' ? <>
      {view.before.trim() && <RichMarkdown source={view.before} messageId={`${messageId}:before`} streaming={false} sources={sources}/>}
      <GenUIView key={`${messageId}:${view.spec.id}`} spec={view.spec} messageId={messageId} onFollowUpDraft={onFollowUpDraft} onChoiceContinue={onChoiceContinue} choiceDisabled={choiceDisabled}/>
      {view.after.trim() && <RichMarkdown source={view.after} messageId={`${messageId}:after`} streaming={false} sources={sources}/>}
    </> : <RichMarkdown source={source} messageId={messageId} streaming={streaming} sources={sources}/>}
  </BlockBoundary></div>;
});
