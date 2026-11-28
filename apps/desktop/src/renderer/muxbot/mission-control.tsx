import * as React from 'react';
import { receiptSources, type MuxBotApi, type MuxBotDetail, type MuxBotInvocation, type MuxBotJob, type MuxUsageRecord, type MuxBotActivityEvent } from '../../muxbot/contracts.js';
import { safeRichUrl } from '../rich-content.js';
import type { ReplaySession } from './replay.js';
import { MuxBotCharacterV2 } from './approved-v2/MuxBotCharacterV2.js';
import { HEAD_CX, HEAD_CY, STAGE_SCALE } from './bot-avatar.js';
import { filterMissionEvents, missionCaption, missionGraphLayout, missionIsActiveRun, MISSION_PULSE_MS, projectMissionControl, type MissionControlProjection, type MissionFilter } from './mission-control-projection.js';
import { isBuiltInTradingProject } from '../../shared/built-in-trading-policy.js';

type ReadApi = Pick<MuxBotApi, 'activity' | 'usage' | 'jobDetail' | 'onEvent'>;
interface Observations { job: MuxBotJob; invocations: readonly MuxBotInvocation[]; events: readonly MuxBotActivityEvent[]; usage: readonly MuxUsageRecord[] }
const fmt = (n: number | null | undefined) => n == null ? '—' : n.toLocaleString();
const duration = (ms: number | null) => ms === null ? '—' : `${Math.floor(ms / 60000)}m ${Math.floor(ms / 1000) % 60}s`;
const time = (at: string | null) => at === null ? '—' : new Date(at).toLocaleTimeString();

/** Read existing ledgers on relevant notifications; no polling, provider calls or writes. */
function useObservations(api: ReadApi | null, projectId: string, jobId: string | null, active: boolean, frozen: boolean) {
  const [data, setData] = React.useState<Observations | null>(null);
  const [error, setError] = React.useState<string | null>(null);
  React.useEffect(() => {
    if (!api || !jobId || !active) return;
    let dead = false;
    let generation = 0;
    let timer: ReturnType<typeof setTimeout> | null = null;
    const read = async () => {
      const request = ++generation;
      try {
        const [j, e, u] = await Promise.all([api.jobDetail({ projectId, jobId }), api.activity({ projectId }), api.usage({ projectId, jobId })]);
        if (dead || request !== generation) return;
        if (!j.ok || !e.ok || !u.ok) { setError('Some retained telemetry could not be loaded.'); return; }
        setData({ ...j.value, events: e.value, usage: u.value }); setError(null);
      } catch { if (!dead && request === generation) setError('Telemetry is unavailable.'); }
    };
    void read();
    const off = frozen ? () => undefined : api.onEvent(e => {
      if (!('projectId' in e) || e.projectId !== projectId || e.type === 'delta' || e.type === 'approval') return;
      if ('jobId' in e && e.jobId !== null && e.jobId !== jobId) return;
      if (timer !== null) return;
      timer = setTimeout(() => { timer = null; void read(); }, 120);
    });
    return () => { dead = true; off(); if (timer !== null) clearTimeout(timer); };
  }, [api, projectId, jobId, active, frozen]);
  return { data: data?.job.id === jobId && data.job.projectId === projectId ? data : null, error };
}

export function MissionGraph({ projection: p, pulseIds, onOffice, onEvent, officeId }: {
  readonly projection: MissionControlProjection;
  readonly pulseIds: readonly string[];
  readonly onOffice: (id: string) => void;
  readonly onEvent: (id: string) => void;
  readonly officeId: string | null;
}): JSX.Element {
  const nodes = missionGraphLayout(p);
  const h = Math.max(120, ...nodes.map(n => n.y + 40));
  const marker = React.useId().replace(/:/g, '');
  return <section className="mc-panel mc-graph" aria-label="Recorded handoff graph">
    <div className="mc-panel-title"><h3>Handoff map</h3><span className="muted small">{p.edges.length} recorded paths · select an office or transfer</span></div>
    {nodes.length ? <svg viewBox={`0 0 660 ${h}`} role="group" aria-label="Office handoff relationships">
      <defs><marker id={marker} markerWidth="7" markerHeight="7" refX="6" refY="3" orient="auto"><path d="M0 0 L6 3 L0 6" fill="none" stroke="currentColor" /></marker></defs>
      {p.edges.map(edge => {
        const from = nodes.find(n => n.id === edge.from)!;
        const to = nodes.find(n => n.id === edge.to)!;
        const dx = to.x - from.x, dy = to.y - from.y;
        const length = Math.max(1, Math.hypot(dx, dy));
        const x1 = from.x + dx / length * 44, y1 = from.y + dy / length * 27;
        const x2 = to.x - dx / length * 44, y2 = to.y - dy / length * 27;
        const event = edge.events.at(-1)!;
        return <g key={edge.id} className="mc-edge">
          <path d={`M${x1} ${y1} L${x2} ${y2}`} markerEnd={`url(#${marker})`} />
          {edge.events.filter(e => pulseIds.includes(e.eventId)).map(e => <circle key={e.eventId} r="5" cx="0" cy="0" className="mc-pulse" style={{ '--mc-x1': `${x1}px`, '--mc-y1': `${y1}px`, '--mc-x2': `${x2}px`, '--mc-y2': `${y2}px` } as React.CSSProperties} />)}
          <g role="button" tabIndex={0} aria-label={`${from.name} to ${to.name}, ${edge.events.length} transfers. Show latest transfer`} onClick={() => onEvent(event.eventId)} onKeyDown={e => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); onEvent(event.eventId); } }}>
            <rect x={(x1 + x2) / 2 - 18} y={(y1 + y2) / 2 - 12} width="36" height="24" rx="8" /><text x={(x1 + x2) / 2} y={(y1 + y2) / 2 + 4}>{edge.events.length}</text>
          </g>
        </g>;
      })}
      {nodes.map(n => <g key={n.id} className={`mc-node${officeId === n.id ? ' selected' : ''}`} role="button" tabIndex={0} aria-label={`Filter ${n.name}`} aria-pressed={officeId === n.id} onClick={() => onOffice(n.id)} onKeyDown={e => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); onOffice(n.id); } }}>
        <rect x={n.x - 78} y={n.y - 23} width="156" height="46" rx="12" /><text x={n.x} y={n.y + 4}>{n.name.length > 22 ? `${n.name.slice(0, 21)}…` : n.name}</text><title>{n.name}</title>
      </g>)}
    </svg> : <p className="muted">No participating offices.</p>}
    {!p.edges.length && <p className="muted small">No recorded handoff with known endpoints at this point.</p>}
  </section>;
}

/** Render a discrete event series using horizontal steps, never interpolated values. */
export function MissionSparkline({ projection: p }: { readonly projection: MissionControlProjection }): JSX.Element | null {
  if (p.series.length < 2) return null;
  const values = p.series.map(s => s.handoffs);
  const max = Math.max(...values, 1);
  const path = values.map((v, i) => `${i ? 'H' : 'M'}${i / (values.length - 1) * 240}${i ? ' V' : ' '}${36 - v / max * 30}`).join(' ');
  return <figure className="mc-spark"><svg viewBox="0 0 240 40" role="img" aria-label={`Cumulative recorded handoffs: ${values.at(-1)} across ${values.length} events`}><path d={path} /></svg><figcaption className="muted small">Cumulative handoffs · event sequence</figcaption></figure>;
}

export function MissionDashboard({ projection: p, pulseIds = [], filter, botId, officeId, selectedEventId, onFilter, onBot, onOffice, onEvent, onReplay, extension }: {
  readonly projection: MissionControlProjection;
  readonly pulseIds?: readonly string[];
  readonly filter: MissionFilter;
  readonly botId: string | null;
  readonly officeId: string | null;
  readonly selectedEventId: string | null;
  readonly onFilter: (f: MissionFilter) => void;
  readonly onBot: (id: string) => void;
  readonly onOffice: (id: string) => void;
  readonly onEvent: (id: string) => void;
  readonly onReplay: (jobId: string, eventId?: string) => void;
  /** Read-only workspace telemetry, always projected from the same event prefix. */
  readonly extension?: React.ReactNode;
}): JSX.Element {
  const rows = filterMissionEvents(p, filter, botId, officeId);
  const selected = p.events.find(e => e.eventId === selectedEventId) ?? null;
  const selectedEdge = selected ? p.edges.find(x => x.events.some(e => e.eventId === selected.eventId)) : null;
  // Same causal law as the receipts ledger: verified sources recorded by the
  // event-prefix frame (replay) or all current receipts (live). Read-only.
  const sources = receiptSources(p.frame.invocations);
  const metrics: { label: string; value: number | null; filter: MissionFilter }[] = [
    { label: 'Active bots', value: p.summary.active, filter: 'active' }, { label: 'Completed steps', value: p.summary.completed, filter: 'completed' },
    { label: 'Failed steps', value: p.summary.failed, filter: 'failures' }, { label: 'Approval requests', value: p.summary.approvals, filter: 'approvals' },
    { label: 'Handoffs', value: p.summary.handoffs, filter: 'handoffs' }, { label: 'Provider turns', value: p.summary.turns, filter: 'turns' },
    { label: 'Tool receipts', value: p.summary.tools, filter: 'tools' },
  ];
  return <>
    <div className="mc-summary" aria-label="Run metrics">
      <div className="mc-metric"><span>Run state</span><strong>{p.job?.state ?? 'Idle'}</strong></div>
      <div className="mc-metric"><span>Elapsed at observation</span><strong>{duration(p.elapsedMs)}</strong></div>
      {metrics.map(m => <button type="button" key={m.label} className={`mc-metric${filter === m.filter ? ' selected' : ''}`} aria-pressed={filter === m.filter} onClick={() => onFilter(m.filter)}><span>{m.label}</span><strong>{p.job ? fmt(m.value) : '—'}</strong></button>)}
      <div className="mc-metric"><span>Standby bots</span><strong>{p.summary.standby}</strong></div>
    </div>
    <section aria-label="Bot telemetry" className="mc-bots">
      {p.cards.map(c => <article key={c.bot.id} className={`mc-bot${botId === c.bot.id || (filter === 'active' && p.activeBots.includes(c)) ? ' selected' : ''}`} data-state={c.state}>
        <div className="mc-bot-head"><span className="mb-bot-avatar" style={{ width: 46, height: 46 }}><span className="mb-bot-avatar-stage" style={{ width: 46 * STAGE_SCALE, marginLeft: 23 - 46 * STAGE_SCALE * HEAD_CX, marginTop: 23 - 46 * STAGE_SCALE * HEAD_CY }}>
          <MuxBotCharacterV2 name={c.bot.name} roleLabel={c.bot.roleId} state={c.state} attention={c.attention} layout="portrait" feedback={p.signals.get(c.bot.id)} />
        </span></span><div><button type="button" className="mc-name" aria-pressed={botId === c.bot.id} onClick={() => onBot(c.bot.id)}>{c.bot.name}</button><span className="muted small">{c.bot.roleId} · {c.office ?? '—'}</span></div><span className="mc-state">{c.attention ? 'Approval' : c.state}</span></div>
        <p className="mc-provider">{c.provider ?? (c.bot.engineKind === 'coordinator' ? 'Coordinator' : '—')} · {c.model ?? '—'}</p>
        <p className="mc-task">{c.lastTask ?? 'No recorded work yet'}</p>
        <dl className="mc-card-facts"><div><dt>Turns</dt><dd>{c.turns}</dd></div><div><dt>Tools</dt><dd>{fmt(c.tools)}</dd></div><div><dt>Approvals</dt><dd>{c.approvals}</dd></div><div><dt>Sent / received</dt><dd>{fmt(c.sent)} / {fmt(c.received)}</dd></div><div><dt>Last latency</dt><dd>{c.latencyMs === null ? '—' : `${fmt(c.latencyMs)} ms`}</dd></div><div><dt>Last event</dt><dd>{time(c.lastAt)}</dd></div></dl>
      </article>)}
      {!p.cards.length && <p className="muted">No bots in this run.</p>}
    </section>
    <MissionGraph projection={p} pulseIds={pulseIds} onOffice={onOffice} onEvent={onEvent} officeId={officeId} />
    <div className="mc-bottom">
      <section className="mc-panel" aria-label="Mission activity"><div className="mc-panel-title"><h3>Activity</h3><button className="btn" type="button" onClick={() => onFilter('all')}>Clear filters</button></div>
        <p className="muted small">{filter === 'all' ? 'All events' : filter} · {rows.length} events{botId || officeId ? ' · selection filter' : ''} · chronological</p>
        <ol className="mc-feed">{rows.slice(-200).map(e => <li key={e.eventId}><button type="button" className={selected?.eventId === e.eventId ? 'selected' : ''} onClick={() => onEvent(e.eventId)}><time dateTime={e.at}>{time(e.at)}</time><span>{missionCaption(e, p)}</span><small>{e.kind}</small></button></li>)}</ol>
        {rows.length === 0 && <p className="muted">No matching events at this point.</p>}
        {rows.length > 200 && <p className="muted small">Showing the latest 200 matching events. History retains the full available feed.</p>}
      </section>
      <aside className="mc-panel" aria-label="Usage and event details">
        <h3>Mux Meter</h3><p className="muted small">{p.usage.length} existing records · {p.totals.provenance} accounting</p>
        <dl className="mc-usage"><div><dt>Reported total tokens</dt><dd>{fmt(p.totals.total)}</dd></div><div><dt>Input / output</dt><dd>{fmt(p.totals.input)} / {fmt(p.totals.output)}</dd></div><div><dt>Cache read / write</dt><dd>{fmt(p.totals.cacheRead)} / {fmt(p.totals.cacheWrite)}</dd></div><div><dt>Reasoning tokens</dt><dd>{fmt(p.totals.reasoning)}</dd></div><div><dt>Recorded packets</dt><dd>{fmt(p.summary.packets)}</dd></div></dl>
        {(p.replay || sources.length > 0) && <p className="muted small">Sources recorded: {sources.length} verified tool source{sources.length === 1 ? '' : 's'}</p>}
        {sources.length > 0 && <details><summary>Verified tool sources ({sources.length})</summary><ul className="mc-sources">{sources.slice(0, 12).map(s => { const url = safeRichUrl(s.url); return <li key={s.url}><code dir="ltr">{s.domain ?? s.url}</code>{' '}{url !== null ? <a href={url} onClick={e => { e.preventDefault(); void window.museCode.openExternal(url).catch(() => undefined); }}>{s.title ?? s.url}</a> : <span>{s.title ?? s.url}</span>}</li>; })}</ul>{sources.length > 12 && <p className="muted small">+{sources.length - 12} more recorded sources</p>}</details>}
        <p className="muted small">{[...new Set(p.cards.map(c => `${c.provider ?? c.bot.engineKind} / ${c.model ?? '—'}`))].join(' · ') || 'No provider observations'}</p>
        <MissionSparkline projection={p} />
        {p.replay && <p className="muted small">Usage appears only after a settled step and a later timestamp. Equal-time observations stay unavailable. Historical pause/resume and unrecorded position changes cannot be reconstructed.</p>}
        <details><summary>Usage provenance</summary>{p.usage.map(r => <dl className="mc-provenance" key={r.dedupeKey}><dt>{r.providerId ?? r.service} · {r.modelId ?? '—'}</dt><dd>{r.source} · {r.confidence} · {time(r.timestamp)}</dd><dd>Invocation: {r.invocationId ?? '—'} · Observation: {r.rawUsageRef ?? '—'}</dd></dl>)}</details>
        <div className="mc-details" tabIndex={-1} aria-label="Selected event details"><h3>Event details</h3>
          {selected ? <><p>{missionCaption(selected, p)}</p><dl className="mc-usage"><div><dt>Time</dt><dd>{new Date(selected.at).toLocaleString()}</dd></div>{selectedEdge && <><div><dt>Source</dt><dd>{p.frame.offices.find(o => o.id === selectedEdge.from)?.name}</dd></div><div><dt>Target</dt><dd>{p.frame.offices.find(o => o.id === selectedEdge.to)?.name}</dd></div></>}</dl><button type="button" className="btn" onClick={() => { if (selected.jobId) onReplay(selected.jobId, selected.eventId); }}>Replay from this event</button><details><summary>Recorded identifiers and payload</summary><pre>{JSON.stringify(selected, null, 2)}</pre></details></> : <p className="muted small">Select an event or handoff to inspect its recorded facts.</p>}
        </div>{extension}
      </aside>
    </div>
  </>;
}

export function MissionControl({ detail, api, active, replay, onReplay }: {
  readonly detail: MuxBotDetail;
  readonly api: ReadApi | null;
  readonly active: boolean;
  readonly replay: { session: ReplaySession; cursor: number } | null;
  readonly onReplay: (jobId: string, eventId?: string) => void;
}): JSX.Element {
  const [chosen, setChosen] = React.useState<string | null>(null);
  const [filter, setFilter] = React.useState<MissionFilter>('all');
  const [botId, setBot] = React.useState<string | null>(null);
  const [officeId, setOffice] = React.useState<string | null>(null);
  const [eventId, setEvent] = React.useState<string | null>(null);
  const [pulseIds, setPulses] = React.useState<readonly string[]>([]);
  const jobs = [...detail.jobs].sort((a, b) => b.createdAt.localeCompare(a.createdAt));
  const liveJob = jobs.find(j => j.id === chosen) ?? jobs.find(j => missionIsActiveRun(j.state)) ?? jobs[0] ?? null;
  const jobId = replay?.session.jobId ?? liveJob?.id ?? null;
  const isQuarantinedTrading = isBuiltInTradingProject(detail.project);
  const { data, error } = useObservations(isQuarantinedTrading ? null : api, detail.project.id, jobId, active && !isQuarantinedTrading, replay !== null);
  const p = React.useMemo(() => projectMissionControl({ detail,
    job: replay?.session.job ?? data?.job ?? liveJob,
    invocations: replay?.session.invocations ?? data?.invocations ?? detail.invocations,
    events: replay?.session.events ?? data?.events ?? detail.events,
    usage: data?.usage ?? [], projectEvents: data?.events ?? detail.events,
    ...(replay ? { cursor: replay.cursor } : {}),
  }), [detail, replay?.session, replay?.cursor, data, liveJob]);
  React.useEffect(() => { setFilter('all'); setBot(null); setOffice(null); setEvent(null); }, [jobId]);
  const pulseKey = replay ? `replay:${jobId}:${replay.cursor}` : `live:${jobId}:${p.current?.eventId ?? ''}`;
  React.useEffect(() => {
    if (!active) { setPulses([]); return; }
    const ids = p.edges.flatMap(e => e.events).filter(e => replay ? e.eventId === p.current?.eventId : Date.now() - Date.parse(e.at) >= 0 && Date.now() - Date.parse(e.at) < MISSION_PULSE_MS).map(e => e.eventId);
    setPulses(ids);
    if (!ids.length) return;
    const timer = setTimeout(() => setPulses([]), MISSION_PULSE_MS);
    return () => clearTimeout(timer);
  }, [pulseKey, active]);
  const selectEvent = (id: string) => { setEvent(id); requestAnimationFrame(() => document.querySelector<HTMLElement>('.mc-details')?.focus()); };
  return <section className="mc-root" hidden={!active} aria-label="Mission Control" data-mode={replay ? 'replay' : 'live'}>
    <header className="mc-heading"><div><span className="mc-eyebrow">{replay ? 'REPLAY' : 'LIVE TELEMETRY'}</span><h2>Mission Control</h2><p className="muted small">{p.job ? `${p.job.objective.slice(0, 200)}${p.job.objective.length > 200 ? '…' : ''}` : 'Waiting for a Studio run'} · read-only</p></div>
      <div className="mc-run-picker">{!replay && <label>Run<select className="mb-select" value={liveJob?.id ?? ''} onChange={e => setChosen(e.target.value)}><option value="" disabled>No run</option>{jobs.map(j => <option key={j.id} value={j.id}>{j.objective.slice(0, 90)} · {j.state}</option>)}</select></label>}{p.job && !replay && <button type="button" className="btn" onClick={() => onReplay(p.job!.id)}>Replay run</button>}</div>
    </header>
    {error && <p role="status" className="mc-notice">{error}</p>}
    {!data && jobId && <p className="muted small">Loading retained telemetry; showing available event window.</p>}
    <MissionDashboard projection={p} pulseIds={pulseIds} filter={filter} botId={botId} officeId={officeId} selectedEventId={eventId} extension={undefined}
      onFilter={f => { setFilter(f === filter ? 'all' : f); setBot(null); setOffice(null); }} onBot={id => { setBot(botId === id ? null : id); setOffice(null); }} onOffice={id => { setOffice(officeId === id ? null : id); setBot(null); }} onEvent={selectEvent} onReplay={onReplay} />
  </section>;
}
