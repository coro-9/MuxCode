import * as React from "react";
import { useState } from "react";
import { CopyContent } from './rich-response.js';
import { FileCard } from './rich-file.js';
import { safeRichUrl } from './rich-content.js';
import { extractToolReceiptFacts } from './live-progress.js';
export function SourceCards({sources}:{sources:NonNullable<ToolActivity['sources']>}):React.ReactElement {
  const [error,setError]=useState('');
  const rows=[...new Map(sources.map(s=>[`${s.id}:${s.url}`,s])).values()];
  return <div className="rich-sources" aria-label="Tool sources">{rows.map(s=>{const url=safeRichUrl(s.url);let domain='';if(url){try{domain=new URL(url).hostname.replace(/^www\./i,'');}catch{domain='';}}return <div key={`${s.id}:${s.url}`} id={`source-${encodeURIComponent(s.id)}`}><small>Tool-provided reference · {s.id}{domain?` · ${domain}`:''}</small>{url?<a href={url} onClick={e=>{e.preventDefault();void window.museCode.openExternal(url).catch(()=>setError('Source could not be opened under the application URL policy.'));}}>{s.title||url}</a>:<span>{s.title||s.id}</span>}</div>;})}{error&&<p role="status">{error}</p>}</div>;
}
import type {
  ToolActivity,
  OwnedToolActivity,
} from "@muse-code-desktop/shared-contracts";
export type { OwnedToolActivity } from "@muse-code-desktop/shared-contracts";
/** Project only this owning turn's activity. Persisted provider events stay immutable. */
export function projectTurnActivity(events: readonly OwnedToolActivity[], turnState: string): readonly OwnedToolActivity[] {
  if (turnState !== 'stopped') return events;
  return events.map(event => event.state === 'running' ? {...event, state: 'stopped', incomplete: true} : event);
}
export function mergeToolActivity(
  previous: readonly OwnedToolActivity[],
  event: OwnedToolActivity,
): readonly OwnedToolActivity[] {
  const index = previous.findIndex(
    (w) =>
      w.invocationId === event.invocationId &&
      w.providerId === event.providerId &&
      w.conversationId === event.conversationId &&
      w.runId === event.runId &&
      w.generation === event.generation,
  );
  if (index < 0) return [...previous, event].slice(-500);
  const old = previous[index]!;
  if (old.state === 'stopped') return previous;
  if (old.state !== "running" && event.state === "running") return previous;
  return previous.map((w, i) =>
    i === index
      ? {
          ...w,
          ...event,
          truncated:w.truncated||event.truncated||(event.appendOutput&&((w.output?.length??0)+(event.output?.length??0)>20000)),
          output: event.appendOutput
            ? ((w.output ?? "") + (event.output ?? "")).slice(-20000)
            : (event.output ?? w.output),
        }
      : w,
  );
}
export function terminalStatus(event: ToolActivity): string {
  if (event.state === 'stopped' || event.outcome === 'cancelled') return 'Cancelled';
  if (event.outcome === 'denied') return 'Denied';
  if (event.outcome === 'timed-out') return 'Timed out';
  if (event.state === 'running') return 'Running';
  if (event.state === 'failed' || event.outcome === 'failed') return 'Failed';
  if (typeof event.exitCode === 'number') return event.exitCode === 0 ? 'Succeeded' : 'Failed';
  return 'Status unavailable';
}
export function ReadOnlyDiff({source, state = 'read-only'}: {source:string;state?:ToolActivity['diffState']}):React.ReactElement {
  const bounded = source.slice(0,20000);
  return <div className="rich-diff"><div className="msg-code-head"><span>{state === 'applied' ? 'Applied change' : state === 'proposed' ? 'Proposed change · awaiting decision' : 'Read-only diff'}</span><CopyContent text={source} label="Copy diff"/></div><pre tabIndex={0} className="tool-diff" aria-label="Read-only code diff">{bounded.split('\n').map((line,i)=><span key={i} className={line.startsWith('+')?'diff-add':line.startsWith('-')?'diff-remove':undefined}>{line}{'\n'}</span>)}</pre>{source.length>bounded.length&&<p>Diff display truncated.</p>}</div>;
}
export function ToolRenderer({
  event,
  conversationId,
}: {
  event: ToolActivity;
  conversationId?:string;
}): React.ReactElement {
  const facts = event.kind !== 'terminal' ? extractToolReceiptFacts(event, event.invocationId) : null;
  const resolvedSources = event.sources?.length
    ? event.sources
    : facts && facts.sources.length > 0
      ? facts.sources.map((s) => ({ id: s.id, url: s.url, ...(s.title ? { title: s.title } : {}) }))
      : undefined;
  const hideRawJsonOutput =
    event.kind !== 'terminal' &&
    facts !== null &&
    (facts.query !== null || (resolvedSources?.length ?? 0) > 0) &&
    typeof event.output === 'string' &&
    event.output.trim().startsWith('{');
  return (
    <div className={"tool-detail tool-" + event.kind}>
      {event.kind === "terminal" && (
        <>
          <p className="tool-result">{terminalStatus(event)}{typeof event.durationMs === 'number' ? ` · ${(event.durationMs/1000).toFixed(2)} s` : ''}</p>
          {event.command && (
            <pre tabIndex={0} className="terminal-command">
              <code>{event.command}</code>
            </pre>
          )}
          {event.cwd && <p className="tool-cwd">{event.cwd}</p>}
          {event.output !== undefined && event.stdout === undefined && event.stderr === undefined && (
            <div><small>Captured output · channel ordering as supplied</small><pre tabIndex={0} className="terminal-output">{event.output.slice(0,20000)}</pre><CopyContent text={event.output} label="Copy output"/></div>
          )}
          {(['stdout','stderr'] as const).map(channel => event[channel] !== undefined ? <div key={channel}><strong>{channel}</strong><pre tabIndex={0} className="terminal-output">{event[channel]!.slice(0,20000)}</pre><CopyContent text={event[channel]!} label={`Copy ${channel}`}/></div> : null)}
          <span className="tool-result">Exit code {typeof event.exitCode === 'number' ? event.exitCode : 'unavailable'}</span>
        </>
      )}
      {event.diff && <ReadOnlyDiff source={event.diff} state={event.diffState}/>}
      {event.files?.length ? (
        <ul className="tool-files" aria-label="Touched files">
          {[...new Set(event.files)].map((path) => (
            <li key={path}>
              <FileCard path={path} conversationId={conversationId ?? ('conversationId' in event ? String(event.conversationId) : undefined)}/>
            </li>
          ))}
        </ul>
      ) : null}
      {facts?.query && <p className="tool-query">Search query: <code>{facts.query}</code></p>}
      {event.kind !== "terminal" && event.output && !hideRawJsonOutput && (
        <pre tabIndex={0} className="tool-output">{event.output.slice(0,20000)}</pre>
      )}
      {(event.truncated || (event.output?.length ?? 0)>20000) && <p role="status">Captured output is truncated.</p>}
      {event.incomplete && <p role="status">Output capture is incomplete.</p>}
      {event.progress && <label>{event.progress.scope} · {event.progress.completed}/{event.progress.total}<progress max={event.progress.total} value={event.progress.completed}/></label>}
      {event.plan && <ol>{event.plan.map((p,i)=><li key={i}>{p.text} · {p.state === 'running' && event.state === 'stopped' ? 'stopped' : p.state}</li>)}</ol>}
      {resolvedSources?.length ? <SourceCards sources={resolvedSources}/> : null}
      {facts?.urlsUnavailable && !resolvedSources?.length && <p role="status" className="muted small">Source URLs were not exposed by the provider for this step.</p>}
      {event.error && (
        <p className="tool-error" role="status">
          {event.error}
        </p>
      )}
    </div>
  );
}
function formatToolRowTitle(e: ToolActivity): string {
  const facts = e.kind !== 'terminal' ? extractToolReceiptFacts(e, e.invocationId) : null;
  if (facts?.query) {
    const count = e.sources?.length ?? facts.sources.length;
    return `${e.title === 'web_search' ? 'Web search' : e.title} — "${facts.query}"${count > 0 ? ` (${count} ${count === 1 ? 'source' : 'sources'})` : ''}`;
  }
  return e.title;
}
/** Keep collapsed event output dormant, especially for long recovered runs. */
const ToolEventRow = React.memo(function ToolEventRow({event:e,conversationId}:{event:ToolActivity;conversationId?:string}):React.ReactElement {
  const [open,setOpen]=useState(false);
  const attention=e.state==='failed'||e.state==='stopped';
  const expanded=open||attention;
  return <li data-tool-id={e.invocationId}>
    <details open={expanded} onToggle={event=>setOpen(event.currentTarget.open)}>
      <summary>
        <span className={'tool-state '+e.state} aria-label={e.state}>
          {e.state==='running'?'◌':e.state==='completed'&&(e.kind!=='terminal'||terminalStatus(e)==='Succeeded')?'✓':'!'}
        </span>
        <span>{formatToolRowTitle(e)}</span>
      </summary>
      {expanded&&<ToolRenderer event={e} conversationId={conversationId}/>}
    </details>
  </li>;
});
export function ToolTimeline({
  events,
  active,
  duration,
  conversationId,
}: {
  events: readonly ToolActivity[];
  active: boolean;
  duration: string | null;
  conversationId?:string;
}): React.ReactElement | null {
  const [open, setOpen] = useState(false);
  if (!events.length) return null;
  const files = new Set(events.flatMap((e) => e.files ?? []));
  const last = events[events.length - 1]!;
  const attention = events.some(e => e.state === 'failed' || e.state === 'stopped');
  const expanded = open || attention;
  const changes = [...new Map(events.flatMap(e=>e.diffState==='applied' ? (e.changedFiles??[]).map(f=>[f.path,f] as const) : [])).values()];
  const summary = events.some((e) => e.state === "failed" || (e.kind === 'terminal' && terminalStatus(e)==='Failed'))
    ? "Work encountered an error"
    : events.some((e) => e.state === "stopped")
      ? "Work stopped"
      : events.some((e) => e.state === "unknown" || e.state === "running" || (e.kind === 'terminal' && terminalStatus(e)==='Status unavailable'))
        ? "Work status unavailable"
        : "Work completed";
  const label = active
    ? last.state === "running"
      ? last.title
      : "Working…"
    : `${summary === "Work completed" && duration ? "Worked for " + duration : summary} · ${events.length} ${events.length === 1 ? "step" : "steps"}${files.size ? " · " + files.size + (files.size === 1 ? " file reference" : " file references") : ""}`;
  return (
    <div className="tool-timeline">
      <button
        type="button"
        className="tool-timeline-toggle"
        aria-expanded={expanded}
        onClick={() => setOpen((v) => !v)}
      >
        <span aria-hidden="true">{expanded ? "⌄" : "›"}</span>
        {label}
      </button>
      {changes.length > 0 && <details className="changed-files"><summary>{changes.length} changed {changes.length===1?'file':'files'}</summary><ul>{changes.map(f=><li key={f.path}><code>{f.from ? `${f.from} → ` : ''}{f.path}</code> · {f.kind}{f.added!==undefined?` +${f.added}`:''}{f.removed!==undefined?` −${f.removed}`:''}</li>)}</ul></details>}
      {expanded && (
        <ol className="tool-timeline-events">
          {events.map((e) => (
            <ToolEventRow key={e.invocationId} event={e} conversationId={conversationId}/>
          ))}
        </ol>
      )}
    </div>
  );
}
