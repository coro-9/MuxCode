// Activity sub-modes (final pass §06/§18): HISTORY — normalized ledger rows
// over the retained event store with structured filters + text search; USAGE —
// the Mux Meter over deduped MuxUsageRecords. Every value carries provenance;
// absent fields render as —, never an invented zero.

import * as React from 'react';
import type {
  MuxBotActivityEvent,
  MuxBotDetail,
  MuxUsageRecord,
} from '../../muxbot/contracts.js';
import {
  aggregateUsage,
  groupUsage,
  searchLedger,
  toLedgerRows,
  type LedgerCategory,
  type LedgerContext,
  type MuxLedgerRow,
} from './ledger.js';
import type { MuxBotState } from './state.js';

const CATEGORIES: readonly { readonly id: LedgerCategory | 'all'; readonly label: string }[] = [
  { id: 'all', label: 'All categories' },
  { id: 'STUDIO', label: 'Studio' },
  { id: 'TASK', label: 'Task' },
  { id: 'HANDOFF', label: 'Handoff' },
  { id: 'MODEL', label: 'Model' },
  { id: 'TOOL', label: 'Tool' },
  { id: 'APPROVAL', label: 'Approval' },
  { id: 'RESULT', label: 'Result' },
  { id: 'ERROR', label: 'Error' },
  { id: 'STATE', label: 'State' },
];

const TIME_PRESETS = [
  { id: 'all', label: 'All time' },
  { id: '1h', label: 'Last hour' },
  { id: '24h', label: '24 hours' },
  { id: 'today', label: 'Today' },
  { id: '7d', label: '7 days' },
  { id: 'custom', label: 'Custom' },
] as const;
type TimePreset = (typeof TIME_PRESETS)[number]['id'];

// F10: bounded pages — mounted DOM never grows past one page of rows,
// while every retained event stays searchable/addressable via filters.
const HIST_PAGE = 120;

export function HistoryPanel({
  detail,
  events,
  onSelectBot,
  onReplay,
  focusEventId,
}: {
  readonly detail: MuxBotDetail;
  readonly events: readonly MuxBotActivityEvent[];
  readonly onSelectBot?: ((botId: string) => void) | undefined;
  readonly onReplay?: ((jobId: string, eventId?: string) => void) | undefined;
  readonly focusEventId?: string | null | undefined;
}): JSX.Element {
  const ctx = React.useMemo<LedgerContext>(
    () => ({ bots: detail.bots, offices: detail.offices, links: detail.links, jobs: detail.jobs, jobIndex: detail.jobIndex ?? [] }),
    [detail],
  );
  const rows = React.useMemo(() => toLedgerRows(events, ctx), [events, ctx]);
  // R3-F04: replay requires the retained run BODY (route + invocations) —
  // only jobs inside the detail window have one. A tombstoned run's events
  // still display/search/jump, but its Replay control must say so honestly
  // instead of silently no-op'ing on a missing job.
  const replayableRuns = React.useMemo(() => new Set(detail.jobs.map((j) => j.id)), [detail.jobs]);

  const [text, setText] = React.useState('');
  const [botId, setBotId] = React.useState('');
  const [officeId, setOfficeId] = React.useState('');
  const [providerId, setProviderId] = React.useState('');
  const [modelId, setModelId] = React.useState('');
  const [category, setCategory] = React.useState<LedgerCategory | 'all'>('all');
  const [status, setStatus] = React.useState('');
  const [jobId, setJobId] = React.useState('');
  const [errorOnly, setErrorOnly] = React.useState(false);
  const [preset, setPreset] = React.useState<TimePreset>('all');
  const [customFrom, setCustomFrom] = React.useState('');
  const [customTo, setCustomTo] = React.useState('');
  const [openId, setOpenId] = React.useState<string | null>(null);
  const [page, setPage] = React.useState(0);
  // "Open Activity Event" from the packet inspector lands on the row —
  // cleared filters first, then the row's page once results recompute.
  const pendingFocus = React.useRef<string | null>(null);
  React.useEffect(() => {
    if (focusEventId != null) {
      pendingFocus.current = focusEventId;
      setOpenId(focusEventId);
      setText('');
      setErrorOnly(false);
    }
  }, [focusEventId]);

  const providers = React.useMemo(() => [...new Set(rows.map((r) => r.providerId).filter((x): x is string => x !== null))], [rows]);
  const models = React.useMemo(() => [...new Set(rows.map((r) => r.modelId).filter((x): x is string => x !== null))], [rows]);
  const statuses = React.useMemo(() => [...new Set(rows.map((r) => r.status).filter((x): x is string => x !== null))], [rows]);
  // F08: the run dropdown covers indexed retained runs too — not just the
  // 100-job detail window.
  const runOptions = React.useMemo(
    () =>
      [
        ...detail.jobs.map((j) => ({ id: j.id, createdAt: j.createdAt, objective: j.objective })),
        ...(detail.jobIndex ?? []).map((j) => ({ id: j.id, createdAt: j.createdAt, objective: j.objective })),
      ].sort((a, b) => b.createdAt.localeCompare(a.createdAt)),
    [detail],
  );

  const range = React.useMemo(() => {
    const now = Date.now();
    switch (preset) {
      case '1h': return { fromMs: now - 3600_000, toMs: undefined };
      case '24h': return { fromMs: now - 86400_000, toMs: undefined };
      case '7d': return { fromMs: now - 7 * 86400_000, toMs: undefined };
      case 'today': {
        const d = new Date();
        d.setHours(0, 0, 0, 0);
        return { fromMs: d.getTime(), toMs: undefined };
      }
      case 'custom':
        return {
          fromMs: customFrom !== '' ? Date.parse(customFrom) : undefined,
          toMs: customTo !== '' ? Date.parse(customTo) : undefined,
        };
      default: return { fromMs: undefined, toMs: undefined };
    }
  }, [preset, customFrom, customTo]);

  const results = React.useMemo(
    () =>
      searchLedger(rows, text, {
        ...(botId !== '' ? { botId } : {}),
        ...(officeId !== '' ? { officeId } : {}),
        ...(providerId !== '' ? { providerId } : {}),
        ...(modelId !== '' ? { modelId } : {}),
        category,
        ...(status !== '' ? { status } : {}),
        ...(jobId !== '' ? { jobId } : {}),
        errorOnly,
        fromMs: range.fromMs,
        toMs: range.toMs,
      }),
    [rows, text, botId, officeId, providerId, modelId, category, status, jobId, errorOnly, range],
  );
  React.useEffect(() => setPage(0), [text, botId, officeId, providerId, modelId, category, status, jobId, errorOnly, range]);
  React.useEffect(() => {
    const id = pendingFocus.current;
    if (id === null) return;
    const i = results.findIndex((r) => r.id === id);
    if (i >= 0) {
      setPage(Math.floor(i / HIST_PAGE));
      pendingFocus.current = null;
    }
  }, [results]);
  const pageCount = Math.max(1, Math.ceil(results.length / HIST_PAGE));
  const cur = Math.min(page, pageCount - 1);
  const shown = results.slice(cur * HIST_PAGE, cur * HIST_PAGE + HIST_PAGE);

  const selCls = 'mb-hist-sel';
  return (
    <div className="mb-history">
      <div className="mb-hist-search">
        <input
          type="search"
          className="mb-hist-input"
          placeholder="Search runs, bots, errors, handoffs…"
          value={text}
          onChange={(e) => setText(e.target.value)}
          aria-label="Search history"
        />
        <label className="mb-hist-erronly">
          <input type="checkbox" checked={errorOnly} onChange={(e) => setErrorOnly(e.target.checked)} /> Errors only
        </label>
      </div>
      <div className="mb-hist-filters">
        <select className={selCls} value={jobId} onChange={(e) => setJobId(e.target.value)} aria-label="Filter by run">
          <option value="">All runs</option>
          {runOptions.map((j) => (
            <option key={j.id} value={j.id}>
              {new Date(j.createdAt).toLocaleDateString()} · {j.objective.slice(0, 40)}
            </option>
          ))}
        </select>
        <select className={selCls} value={botId} onChange={(e) => setBotId(e.target.value)} aria-label="Filter by bot">
          <option value="">All bots</option>
          {detail.bots.map((b) => (
            <option key={b.id} value={b.id}>{b.name}</option>
          ))}
        </select>
        <select className={selCls} value={officeId} onChange={(e) => setOfficeId(e.target.value)} aria-label="Filter by office">
          <option value="">All offices</option>
          {detail.offices.map((o) => (
            <option key={o.id} value={o.id}>{o.name || 'Office'}</option>
          ))}
        </select>
        <select className={selCls} value={providerId} onChange={(e) => setProviderId(e.target.value)} aria-label="Filter by provider">
          <option value="">All providers</option>
          {providers.map((p) => (
            <option key={p} value={p}>{p}</option>
          ))}
        </select>
        <select className={selCls} value={modelId} onChange={(e) => setModelId(e.target.value)} aria-label="Filter by model">
          <option value="">All models</option>
          {models.map((m) => (
            <option key={m} value={m}>{m}</option>
          ))}
        </select>
        <select className={selCls} value={category} onChange={(e) => setCategory(e.target.value as LedgerCategory | 'all')} aria-label="Filter by category">
          {CATEGORIES.map((c) => (
            <option key={c.id} value={c.id}>{c.label}</option>
          ))}
        </select>
        <select className={selCls} value={status} onChange={(e) => setStatus(e.target.value)} aria-label="Filter by status">
          <option value="">All statuses</option>
          {statuses.map((s) => (
            <option key={s} value={s}>{s}</option>
          ))}
        </select>
        <select className={selCls} value={preset} onChange={(e) => setPreset(e.target.value as TimePreset)} aria-label="Time range">
          {TIME_PRESETS.map((t) => (
            <option key={t.id} value={t.id}>{t.label}</option>
          ))}
        </select>
        {preset === 'custom' ? (
          <span className="mb-hist-custom">
            <input type="datetime-local" value={customFrom} onChange={(e) => setCustomFrom(e.target.value)} aria-label="From" />
            <input type="datetime-local" value={customTo} onChange={(e) => setCustomTo(e.target.value)} aria-label="To" />
          </span>
        ) : null}
      </div>
      <div className="mb-panel-list mb-hist-list" role="log" aria-label="History results">
        {shown.length === 0 ? (
          <p className="muted small mb-panel-empty">
            {rows.length === 0 ? 'No recorded history yet.' : 'No events match the current filters.'}
          </p>
        ) : null}
        {shown.map((row) => (
          <HistoryRow
            key={row.id}
            row={row}
            open={openId === row.id}
            onToggle={() => setOpenId((cur) => (cur === row.id ? null : row.id))}
            onSelectBot={onSelectBot}
            onReplay={onReplay}
            replayable={row.runId !== null && replayableRuns.has(row.runId)}
          />
        ))}
      </div>
      {/* R2-05: the pager lives OUTSIDE the scrolling list — a flex sibling
       * pinned to the panel bottom, always reachable at any scroll depth. */}
      {results.length > HIST_PAGE ? (
        <div className="mb-hist-pager">
          <button type="button" className="btn" disabled={cur === 0} onClick={() => setPage(cur - 1)} aria-label="Previous page">
            ‹ Prev
          </button>
          <span className="muted small">
            Page {cur + 1} of {pageCount} · {results.length} events
          </span>
          <button type="button" className="btn" disabled={cur >= pageCount - 1} onClick={() => setPage(cur + 1)} aria-label="Next page">
            Next ›
          </button>
        </div>
      ) : null}
    </div>
  );
}

function HistoryRow({
  row,
  open,
  onToggle,
  onSelectBot,
  onReplay,
  replayable,
}: {
  readonly row: MuxLedgerRow;
  readonly open: boolean;
  readonly onToggle: () => void;
  readonly onSelectBot?: ((botId: string) => void) | undefined;
  readonly onReplay?: ((jobId: string, eventId?: string) => void) | undefined;
  readonly replayable?: boolean;
}): JSX.Element {
  const p = row.event.payload;
  const raw = open ? JSON.stringify(p, null, 1).slice(0, 4000) : null;
  return (
    <div className={`mb-hist-row${row.category === 'ERROR' ? ' mb-hist-err' : ''}`}>
      <button type="button" className="mb-hist-main" onClick={onToggle} aria-expanded={open}>
        <span className="muted small mb-activity-time">{new Date(row.at).toLocaleTimeString()}</span>
        <span className={`mb-activity-kind mb-hist-cat-${row.category.toLowerCase()}`}>{row.category}</span>
        {row.actorName !== null ? (
          <span
            className="mb-activity-bot"
            role={onSelectBot && row.botId !== null ? 'button' : undefined}
            onClick={(e) => {
              if (onSelectBot && row.botId !== null) {
                e.stopPropagation();
                onSelectBot(row.botId);
              }
            }}
          >
            {row.actorName}
          </span>
        ) : null}
        {row.officeName !== null ? <span className="muted small">{row.officeName}</span> : null}
        <span className="mb-activity-text">{row.summary}</span>
        {row.status !== null ? <span className={`mb-state mb-state-${row.status}`}>{row.status}</span> : null}
        {row.errorCode !== null ? <span className="mb-hist-code">{row.errorCode}</span> : null}
      </button>
      {open ? (
        <div className="mb-hist-detail">
          <div className="mb-packet-ids muted small">
            <span>event {row.id.slice(0, 12)}</span>
            {row.runId !== null ? <span>run {row.runId.slice(0, 12)}</span> : null}
            {row.stepId !== null ? <span>step {row.stepId}</span> : null}
            {row.invocationId !== null ? <span>invocation {row.invocationId.slice(0, 12)}</span> : null}
            {row.providerId !== null ? <span>{row.providerId}</span> : null}
            {row.modelId !== null ? <span>{row.modelId}</span> : null}
            {row.packetRef !== null ? <span>packet {row.packetRef.slice(0, 12)}</span> : null}
          </div>
          <div className="mb-packet-actions">
            {onReplay && row.runId !== null ? (
              replayable === true ? (
                <>
                  <button type="button" className="btn" onClick={() => onReplay(row.runId ?? '', row.id)}>
                    Replay from here
                  </button>
                  <button type="button" className="btn" onClick={() => onReplay(row.runId ?? '')}>
                    Replay run
                  </button>
                </>
              ) : (
                <span className="muted small">Run retained as metadata only — replay unavailable.</span>
              )
            ) : null}
          </div>
          <details className="mb-hist-raw">
            <summary>Details</summary>
            <pre>{raw}</pre>
          </details>
        </div>
      ) : null}
    </div>
  );
}

// ── USAGE (Mux Meter) ───────────────────────────────────────────────────────

const SOURCE_LABEL: Record<MuxUsageRecord['source'], string> = {
  'provider-reported': 'Provider reported',
  'runtime-reported': 'Runtime reported',
  'local-runtime-reported': 'Runtime reported',
  'local-tokenizer-estimate': 'Estimated',
  unavailable: 'Unavailable',
};
const CONF_LABEL: Record<MuxUsageRecord['confidence'], string> = {
  exact: 'Exact',
  estimated: 'Estimated',
  unavailable: 'Unavailable',
};

function fmt(v: number | null | undefined): string {
  if (v === null || v === undefined) return '—';
  if (v >= 1_000_000) return `${(v / 1_000_000).toFixed(1)}M`;
  if (v >= 1000) return `${(v / 1000).toFixed(1)}K`;
  return String(v);
}

function provBadge(records: readonly MuxUsageRecord[]): JSX.Element | null {
  if (records.length === 0) return null;
  const srcs = new Set(records.map((r) => r.source));
  const confs = new Set(records.map((r) => r.confidence));
  const label =
    srcs.size > 1 || confs.size > 1
      ? 'Mixed provenance'
      : `${SOURCE_LABEL[records[0].source]} · ${CONF_LABEL[records[0].confidence].toLowerCase()}`;
  return <span className={`mb-usage-prov mb-usage-prov-${confs.size > 1 ? 'mixed' : records[0].confidence}`} title={label}>{label}</span>;
}

export interface UsageQuerySnapshot {
  readonly key: string;
  readonly status: 'loading' | 'ready' | 'error';
  readonly records: readonly MuxUsageRecord[] | null;
  readonly error: string | null;
}

export function usageQuerySnapshot(
  key: string,
  result: { readonly ok: true; readonly value: readonly MuxUsageRecord[] } | { readonly ok: false; readonly error: { readonly message: string } },
): UsageQuerySnapshot {
  return result.ok
    ? { key, status: 'ready', records: result.value, error: null }
    : { key, status: 'error', records: null, error: result.error.message };
}

export function usageQueryForKey(query: UsageQuerySnapshot, key: string): UsageQuerySnapshot {
  return query.key === key ? query : { key, status: 'loading', records: null, error: null };
}

export function usageCoverage(records: readonly MuxUsageRecord[]): string {
  if (records.length === 0) return 'No usage fields reported.';
  const fields = [
    ['input', 'inputTokens'],
    ['output', 'outputTokens'],
    ['cache read', 'cacheReadTokens'],
    ['cache write', 'cacheWriteTokens'],
    ['reasoning', 'reasoningTokens'],
  ] as const;
  return fields
    .map(([label, field]) => `${label} ${records.filter((record) => typeof record[field] === 'number').length}/${records.length}`)
    .join(' · ');
}

export function UsagePanel({ state, detail, fixedJobId, compact = false }: { state: MuxBotState; detail: MuxBotDetail; fixedJobId?: string; compact?: boolean }): JSX.Element {
  const projectId = detail.project.id;
  const [groupBy, setGroupBy] = React.useState<'botId' | 'officeId' | 'providerId' | 'modelId' | 'jobId'>('botId');
  const [selectedJobId, setJobId] = React.useState('');
  const jobId = fixedJobId ?? selectedJobId;
  const queryKey = JSON.stringify([projectId, jobId]);
  const [query, setQuery] = React.useState<UsageQuerySnapshot>(() =>
    state.api?.usage
      ? { key: queryKey, status: 'loading', records: null, error: null }
      : { key: queryKey, status: 'error', records: null, error: 'Usage query is unavailable.' },
  );
  // detail refreshes on every store event (incl. 'usage') — coalesced 120ms
  // batches keep the meter live without per-token re-renders (§19).
  React.useEffect(() => {
    const api = state.api;
    if (api?.usage === undefined) {
      setQuery({ key: queryKey, status: 'error', records: null, error: 'Usage query is unavailable.' });
      return;
    }
    let off = false;
    setQuery({ key: queryKey, status: 'loading', records: null, error: null });
    void api
      .usage({ projectId, ...(jobId !== '' ? { jobId } : {}) })
      .then((r) => {
        if (!off) setQuery(usageQuerySnapshot(queryKey, r));
      })
      .catch((error: unknown) => {
        if (!off) setQuery({
          key: queryKey,
          status: 'error',
          records: null,
          error: error instanceof Error ? error.message : 'Usage query failed.',
        });
      });
    return () => {
      off = true;
    };
  }, [state.api, projectId, queryKey, jobId]);

  const scopedQuery = usageQueryForKey(query, queryKey);
  const records = scopedQuery.records;

  const totals = React.useMemo(() => aggregateUsage(records ?? []), [records]);
  const groups = React.useMemo(() => groupUsage(records ?? [], groupBy), [records, groupBy]);
  const nameOf = (key: string): string => {
    switch (groupBy) {
      case 'botId': return detail.bots.find((b) => b.id === key)?.name ?? (key === '—' ? '—' : key.slice(0, 14));
      case 'officeId': return detail.offices.find((o) => o.id === key)?.name ?? (key === '—' ? '—' : key.slice(0, 14));
      case 'jobId': return detail.jobs.find((j) => j.id === key)?.objective.slice(0, 30) ?? (key === '—' ? '—' : key.slice(0, 10));
      default: return key;
    }
  };

  return (
    <div className="mxw1 mb-usage" aria-label="Usage">
      {!compact && <div className="mb-hist-filters">
        <select className="mb-hist-sel" value={jobId} onChange={(e) => setJobId(e.target.value)} aria-label="Run">
          <option value="">Studio total (all runs)</option>
          {detail.jobs.map((j) => (
            <option key={j.id} value={j.id}>{new Date(j.createdAt).toLocaleDateString()} · {j.objective.slice(0, 40)}</option>
          ))}
        </select>
        <select className="mb-hist-sel" value={groupBy} onChange={(e) => setGroupBy(e.target.value as typeof groupBy)} aria-label="Group by">
          <option value="botId">By Bot</option>
          <option value="officeId">By Office</option>
          <option value="providerId">By Provider</option>
          <option value="modelId">By Model</option>
          <option value="jobId">By Run</option>
        </select>
        {scopedQuery.status === 'ready' ? provBadge(records ?? []) : null}
      </div>}
      {compact && <><h3>Usage</h3>{scopedQuery.status === 'ready' ? provBadge(records ?? []) : null}<p className="muted small">Selected run · recorded fields</p></>}
      {scopedQuery.status === 'loading' ? <p className="muted small mb-panel-empty" role="status">Loading usage for this filter…</p> : null}
      {scopedQuery.status === 'error' ? <p className="mb-error" role="alert">Usage query failed: {scopedQuery.error}</p> : null}
      {scopedQuery.status === 'ready' && records?.length === 0 ? (
        <p className="muted small mb-panel-empty">No usage records yet — run the Studio or a bot.</p>
      ) : null}
      {scopedQuery.status === 'ready' && records !== null && records.length > 0 ? (
        <>
          <div className="mb-usage-total">
            <Metric label="Total" v={totals.total} />
            <Metric label="Input" v={totals.input} />
            <Metric label="Cache read" v={totals.cacheRead} />
            <Metric label="Cache write" v={totals.cacheWrite} />
            <Metric label="Output" v={totals.output} />
            <Metric label="Reasoning" v={totals.reasoning} />
            <Metric label="Latency" v={totals.latencyMs} unit="ms" />
            <span className="muted small">{totals.records} record{totals.records === 1 ? '' : 's'}</span>
          </div>
          <details className="mxw1-usage-breakdown" open={compact ? undefined : true}><summary>Breakdown and provenance</summary><table className="mb-usage-table">
            <thead>
              <tr>
                <th>{groupBy === 'botId' ? 'Bot' : groupBy === 'officeId' ? 'Office' : groupBy === 'providerId' ? 'Provider' : groupBy === 'modelId' ? 'Model' : 'Run'}</th>
                <th>Input</th>
                <th>Cache R</th>
                <th>Cache W</th>
                <th>Output</th>
                <th>Reason</th>
                <th>Total</th>
                <th>Ctx</th>
                <th>Latency</th>
                <th>Source</th>
              </tr>
            </thead>
            <tbody>
              {groups.map((g) => {
                const ctxVals = (records ?? []).filter((r) => (groupBy === 'botId' ? r.botId : groupBy === 'officeId' ? r.officeId : groupBy === 'providerId' ? r.providerId : groupBy === 'modelId' ? r.modelId : r.jobId) === g.key || (g.key === '—' && (groupBy === 'botId' ? r.botId : groupBy === 'officeId' ? r.officeId : groupBy === 'providerId' ? r.providerId : groupBy === 'modelId' ? r.modelId : r.jobId) === null));
                const ctxTok = ctxVals.map((r) => r.contextTokens).filter((v): v is number => typeof v === 'number');
                return (
                  <tr key={g.key}>
                    <td>{nameOf(g.key)}</td>
                    <td>{fmt(g.totals.input)}</td>
                    <td>{fmt(g.totals.cacheRead)}</td>
                    <td>{fmt(g.totals.cacheWrite)}</td>
                    <td>{fmt(g.totals.output)}</td>
                    <td>{fmt(g.totals.reasoning)}</td>
                    <td>{fmt(g.totals.total)}</td>
                    <td>{ctxTok.length > 0 ? fmt(Math.max(...ctxTok)) : '—'}</td>
                    <td>{fmt(g.totals.latencyMs)}{g.totals.latencyMs !== null ? 'ms' : ''}</td>
                    <td>{provBadge(ctxVals)}</td>
                  </tr>
                );
              })}
            </tbody>
          </table></details>
          <p className="muted small">Cache and reasoning may overlap other fields. Only supplied totals are counted; the breakdown is not added to the total.</p>
          <p className="muted small">Field coverage ({records.length} query-scoped records): {usageCoverage(records)}.</p>
          <p className="muted small">
            Usage counts are per-provider tokenizer results, not cross-provider cost equivalence. Provenance above
            identifies provider or runtime reports and estimates; missing fields remain unavailable.
          </p>
        </>
      ) : null}
    </div>
  );
}

function Metric({ label, v, unit }: { label: string; v: number | null; unit?: string }): JSX.Element {
  return (
    <span className="mb-usage-metric">
      <span className="muted small">{label}</span>
      <strong><bdi dir="ltr">{v === null ? 'Unavailable' : `${v.toLocaleString('en-US')}${unit ?? ''}`}</bdi></strong>
    </span>
  );
}
