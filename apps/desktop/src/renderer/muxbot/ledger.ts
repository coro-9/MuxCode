// MuxBot ledger (final pass §04): the ONE normalized observation layer over
// durable ActivityEvents. Pure projection — nothing here persists; every row
// is rebuildable from the canonical event store, so search/replay/pulses all
// consume the same shape without duplicating payload bytes. Large payloads
// stay referenced by packet/invocation/artifact ids, never copied.
//
// Sources joined per event: bots (actor/provider/model), offices (names),
// links (handoff endpoints), jobs (objective/route step → invocationId).

import { redactSecretShape } from '../../muxbot/contracts.js';
import { eventReceiptSources, reconcileLegacySourceEvents } from '../../muxbot/source-events.js';
import type {
  MuxBotActivityEvent,
  MuxBotAssignment,
  MuxBotJob,
  MuxBotJobIndexEntry,
  MuxBotInvocation,
  MuxBotOffice,
  MuxBotOfficeLink,
  MuxUsageRecord,
} from '../../muxbot/contracts.js';

// ── Normalized ledger row ───────────────────────────────────────────────────
export type LedgerCategory =
  | 'STUDIO'
  | 'TASK'
  | 'HANDOFF'
  | 'MODEL'
  | 'TOOL'
  | 'APPROVAL'
  | 'RESULT'
  | 'ERROR'
  | 'STATE';

export interface LedgerContext {
  readonly bots: readonly MuxBotAssignment[];
  readonly offices: readonly MuxBotOffice[];
  readonly links: readonly MuxBotOfficeLink[];
  readonly jobs: readonly MuxBotJob[];
  /** Lean run metadata for retained events whose job fell outside `jobs`
   * (F08) — carries the same immutable start snapshot. */
  readonly jobIndex?: readonly MuxBotJobIndexEntry[];
}

export interface MuxLedgerRow {
  readonly id: string; // eventId — rawEventRef
  readonly at: string;
  readonly atMs: number;
  readonly seq: number;
  readonly projectId: string;
  readonly runId: string | null; // jobId
  readonly task: string | null; // job objective (bounded)
  readonly stepId: string | null;
  readonly invocationId: string | null;
  readonly botId: string | null;
  readonly actorName: string | null;
  readonly actorRole: string | null;
  readonly officeId: string | null;
  readonly officeName: string | null;
  readonly targetOfficeId: string | null;
  readonly targetOfficeName: string | null;
  readonly category: LedgerCategory;
  readonly kind: string;
  readonly action: string;
  readonly status: string | null;
  readonly providerId: string | null;
  readonly modelId: string | null;
  readonly errorCode: string | null;
  readonly summary: string;
  readonly packetRef: string | null;
  readonly artifactRef: string | null;
  readonly receiptRef: string | null;
  readonly linkId: string | null;
  readonly searchText: string;
  readonly event: MuxBotActivityEvent;
}

const CATEGORY: Record<MuxBotActivityEvent['kind'], LedgerCategory> = {
  project: 'STUDIO',
  job: 'TASK',
  route: 'TASK',
  handoff: 'HANDOFF',
  invocation: 'MODEL',
  output: 'RESULT',
  tool: 'TOOL',
  approval: 'APPROVAL',
  jev: 'MODEL',
  capability: 'TASK',
  error: 'ERROR',
  system: 'STATE',
};

function str(p: Record<string, unknown>, k: string): string | null {
  const v = p[k];
  return typeof v === 'string' && v !== '' ? v : null;
}

/** Best-effort public summary — same strings Activity shows, never raw JSON. */
function summarize(e: MuxBotActivityEvent, ctx: LedgerContext): string {
  const p = e.payload;
  const officeName = (id: unknown) =>
    typeof id === 'string' ? ctx.offices.find((o) => o.id === id)?.name ?? 'office' : null;
  switch (e.kind) {
    case 'job':
      return str(p, 'text') ?? str(p, 'message') ?? `Task ${str(p, 'action') ?? 'updated'}`;
    case 'route': {
      const a = str(p, 'action');
      if (a === 'dispatch-resolved') {
        return `Packet ${str(p, 'packetTitle') ?? ''} → ${officeName(p.officeId) ?? str(p, 'office') ?? 'office'}`.slice(0, 280);
      }
      if (a === 'link-enabled' || a === 'link-disabled' || a === 'link-created' || a === 'link-removed')
        return `Link ${a.replace('link-', '')} — ${str(p, 'from') ?? '?'} → ${str(p, 'to') ?? '?'}`;
      return str(p, 'message') ?? str(p, 'note') ?? `Route ${a ?? 'updated'}`;
    }
    case 'handoff': {
      return str(p, 'note') ?? 'Packet handed off';
    }
    case 'invocation':
      return str(p, 'message') ?? `${str(p, 'role') ?? 'Model'} turn ${str(p, 'action') ?? ''}`.trim();
    case 'output': {
      const b = typeof p.bytes === 'number' ? ` (${p.bytes} B)` : '';
      return str(p, 'text') ?? `Result delivered${b}`;
    }
    case 'tool':
      return `${str(p, 'action') ?? str(p, 'title') ?? 'Tool'} — ${str(p, 'state') ?? 'done'}`;
    case 'approval':
      return `Approval ${str(p, 'action') ?? 'requested'} — ${str(p, 'title') ?? 'action needs a decision'}`;
    case 'jev':
      return str(p, 'message') ?? `Routing decision${str(p, 'choice') ? `: ${str(p, 'choice')}` : ''}${str(p, 'reason') ? ` — ${str(p, 'reason')}` : ''}`;
    case 'error':
      return str(p, 'message') ?? `Error ${str(p, 'code') ?? ''}`.trim();
    case 'project':
      return str(p, 'message') ?? str(p, 'text') ?? 'Project updated';
    default:
      return str(p, 'text') ?? str(p, 'message') ?? e.kind;
  }
}

/** Status best-effort from the bounded payload vocabulary. */
function statusOf(e: MuxBotActivityEvent): string | null {
  const p = e.payload;
  const s = str(p, 'state') ?? str(p, 'status');
  if (s !== null) return s;
  const a = str(p, 'action');
  if (a === null) return null;
  if (e.kind === 'error') return 'failed';
  if (['completed', 'resolved', 'result', 'delivered'].includes(a)) return 'completed';
  if (['started', 'created', 'requested', 'running'].includes(a)) return 'running';
  if (['cancelled', 'stopped', 'denied', 'rejected'].includes(a)) return a;
  if (['failed'].includes(a) || a.endsWith('-failed')) return 'failed';
  return a;
}

export function toLedgerRow(e: MuxBotActivityEvent, ctx: LedgerContext): MuxLedgerRow {
  const p = e.payload;
  const job = e.jobId !== null ? ctx.jobs.find((j) => j.id === e.jobId) ?? null : null;
  // F08: retained run metadata — an event's job may sit outside the detail
  // window yet still be referenced by retained events (jobIndex).
  const jobMeta =
    job ?? (e.jobId !== null ? ctx.jobIndex?.find((j) => j.id === e.jobId) ?? null : null);
  const step = job !== null && e.stepId !== null ? job.route.find((s) => s.stepId === e.stepId) ?? null : null;
  // R2-04: when the job body is pruned the tombstone's compact step refs keep
  // step→task/invocation attribution — never silently null.
  const idxEntry: MuxBotJobIndexEntry | null = job === null && jobMeta !== null && !('route' in jobMeta) ? jobMeta : null;
  const idxStep =
    idxEntry !== null && e.stepId !== null
      ? idxEntry.steps?.find((s) => s.stepId === e.stepId) ?? null
      : null;
  const resolvedInvocationId = step?.invocationId ?? idxStep?.invocationId ?? null;
  // F08: attribution is RUN-TIME identity — the job's immutable start
  // snapshot — not the current bot/office record (renames/re-engines must
  // never rewrite history). Current records are only a legacy fallback.
  const bot =
    e.botId !== null
      ? jobMeta?.snapshot.bots[e.botId] ?? ctx.bots.find((b) => b.id === e.botId) ?? null
      : null;
  const officeId = step?.officeId ?? bot?.officeId ?? (typeof p.officeId === 'string' ? p.officeId : null);
  const office =
    officeId !== null
      ? jobMeta?.snapshot.offices[officeId] ?? ctx.offices.find((o) => o.id === officeId) ?? null
      : null;
  const linkId = str(p, 'linkId');
  const link = linkId !== null ? ctx.links.find((l) => l.id === linkId) ?? null : null;
  const category = e.kind === 'route' && str(p, 'action') === 'dispatch-resolved' && linkId !== null ? 'HANDOFF' : CATEGORY[e.kind];
  const providerId = e.kind === 'jev' ? 'jev' : bot?.engineKind === 'local' ? 'mu-1' : bot?.providerId ?? null;
  const modelId = e.kind === 'jev' ? str(p, 'model') ?? 'jev-choice' : bot?.engineKind === 'local' ? 'mu-1' : bot?.modelId ?? null;
  // F08: display summary stays truncated at 280 — the SEARCH index is
  // independent and keeps a bounded 2048-char corpus so a safe tail marker
  // past the display slice is still findable. Payloads arrive already
  // redacted (F12) — the index never duplicates beyond this bound.
  // F12 belt: payloads are redacted at persist — the index re-redacts so no
  // bypass path (legacy rows, fixtures) can make a credential searchable.
  const summaryFull = redactSecretShape(summarize(e, ctx));
  const summary = summaryFull.slice(0, 280);
  const searchField = (v: string | null) => (v === null ? '' : redactSecretShape(v).slice(0, 2048));
  const errorCode = e.kind === 'error' ? str(p, 'code') : null;
  const packetRef = str(p, 'packetId');
  const searchText = [
    summaryFull.slice(0, 2048),
    searchField(str(p, 'message')),
    searchField(str(p, 'text')),
    e.kind,
    str(p, 'action') ?? '',
    statusOf(e) ?? '',
    errorCode ?? '',
    bot?.name ?? '',
    bot?.roleId ?? '',
    office?.name ?? '',
    link !== null ? `${ctx.offices.find((o) => o.id === link.fromOfficeId)?.name ?? ''} ${ctx.offices.find((o) => o.id === link.toOfficeId)?.name ?? ''}` : '',
    providerId ?? '',
    modelId ?? '',
    jobMeta?.objective.slice(0, 160) ?? '',
    e.jobId ?? '',
    e.stepId ?? '',
    step?.taskId ?? idxStep?.taskId ?? '',
    str(p, 'note') ?? '',
    str(p, 'title') ?? '',
    str(p, 'choice') ?? '',
    str(p, 'office') ?? '',
    str(p, 'bot') ?? '',
  ]
    .join(' ')
    .toLowerCase();
  return {
    id: e.eventId,
    at: e.at,
    atMs: Date.parse(e.at),
    seq: e.seq,
    projectId: e.projectId,
    runId: e.jobId,
    task: jobMeta !== null ? jobMeta.objective.slice(0, 200) : null,
    stepId: e.stepId,
    invocationId: resolvedInvocationId,
    botId: bot?.id ?? null,
    actorName: bot?.name ?? (e.kind === 'jev' ? 'Coordinator' : null),
    actorRole: bot?.roleId ?? (e.kind === 'jev' ? 'coordinator' : null),
    officeId,
    officeName: office?.name ?? null,
    targetOfficeId: link?.toOfficeId ?? (typeof p.officeId === 'string' && e.kind === 'route' ? p.officeId : null),
    targetOfficeName:
      link !== null
        ? ctx.offices.find((o) => o.id === link.toOfficeId)?.name ?? null
        : typeof p.officeId === 'string' && e.kind === 'route'
          ? ctx.offices.find((o) => o.id === (p.officeId as string))?.name ?? str(p, 'office')
          : str(p, 'office'),
    category,
    kind: e.kind,
    action: str(p, 'action') ?? e.kind,
    status: statusOf(e),
    providerId,
    modelId,
    errorCode,
    summary,
    packetRef,
    artifactRef: str(p, 'artifactId'),
    receiptRef: resolvedInvocationId,
    linkId,
    searchText,
    event: e,
  };
}

export function toLedgerRows(events: readonly MuxBotActivityEvent[], ctx: LedgerContext): MuxLedgerRow[] {
  return events.map((e) => toLedgerRow(e, ctx)).sort((a, b) => a.seq - b.seq);
}

// ── Search ──────────────────────────────────────────────────────────────────
export interface LedgerFilters {
  readonly botId?: string;
  readonly officeId?: string;
  readonly providerId?: string;
  readonly modelId?: string;
  readonly category?: LedgerCategory | 'all';
  readonly status?: string;
  readonly jobId?: string;
  readonly errorOnly?: boolean;
  readonly fromMs?: number;
  readonly toMs?: number;
}

/** AND-combined filters + all-tokens substring match on searchText. Time is
 * inclusive [from,to]. No query-parser — structured fields per §20. */
export function searchLedger(
  rows: readonly MuxLedgerRow[],
  text: string,
  f: LedgerFilters,
): MuxLedgerRow[] {
  const tokens = text
    .toLowerCase()
    .split(/\s+/)
    .filter((t) => t.length > 0);
  return rows.filter((r) => {
    if (f.botId !== undefined && r.botId !== f.botId) return false;
    if (f.officeId !== undefined && r.officeId !== f.officeId && r.targetOfficeId !== f.officeId) return false;
    if (f.providerId !== undefined && r.providerId !== f.providerId) return false;
    if (f.modelId !== undefined && r.modelId !== f.modelId) return false;
    if (f.category !== undefined && f.category !== 'all' && r.category !== f.category) return false;
    if (f.status !== undefined && f.status !== '' && f.status !== 'all' && r.status !== f.status) return false;
    if (f.jobId !== undefined && r.runId !== f.jobId) return false;
    if (f.errorOnly === true && r.category !== 'ERROR' && r.errorCode === null) return false;
    if (f.fromMs !== undefined && r.atMs < f.fromMs) return false;
    if (f.toMs !== undefined && r.atMs > f.toMs) return false;
    for (const t of tokens) if (!r.searchText.includes(t)) return false;
    return true;
  });
}

// ── Handoff pulses ──────────────────────────────────────────────────────────
export type PulseKind = 'task' | 'result' | 'review' | 'assist' | 'error';
export type PulseStatus = 'sent' | 'delivered' | 'failed' | 'rejected';

export interface MuxPulse {
  readonly eventId: string;
  /** Declared link id for office→office pulses; null on management edges
   * (F13) — those match scene segments by office endpoint pair. */
  readonly linkId: string | null;
  readonly fromOfficeId: string;
  readonly toOfficeId: string;
  readonly fromOfficeName: string;
  readonly toOfficeName: string;
  readonly fromBotId: string | null;
  readonly toBotId: string | null;
  readonly kind: PulseKind;
  readonly status: PulseStatus;
  readonly action: string;
  readonly summary: string;
  readonly jobId: string | null;
  readonly stepId: string | null;
  readonly at: string;
  readonly atMs: number;
  readonly durationMs: number;
  readonly packetRef: string | null;
}

export const PULSE_TTL_MS = 1400;

/** A pulse exists ONLY for a real event that crosses a drawn edge: relay
 * handoffs over a declared link, or endpoint-addressed management↔office
 * crossings (F13). Stage→kind: 'result' = result relay, 'return' = result
 * (R3-F05 — a Results→Management return transfers a COMPLETED result, it is
 * not a review request), 'staffing' = error (packet bypassed), 'handoff' =
 * task dispatch. Jev dispatch resolutions crossing management→office
 * produce 'assist' pulses. */
export function pulseFromEvent(e: MuxBotActivityEvent, ctx: LedgerContext): MuxPulse | null {
  const stage = str(e.payload, 'stage');
  let linkId: string | null = null;
  let fromOfficeId: string | null = null;
  let toOfficeId: string | null = null;
  let kind: PulseKind;
  let action: string;
  if (e.kind === 'handoff') {
    linkId = str(e.payload, 'linkId');
    if (linkId !== null) {
      const link = ctx.links.find((l) => l.id === linkId) ?? null;
      if (link === null) return null;
      fromOfficeId = link.fromOfficeId;
      toOfficeId = link.toOfficeId;
    } else {
      // Management-edge pulses carry explicit endpoints (F13): toOfficeId
      // falls back to the recording office; a missing from only resolves for
      // genuine downward crossings (work office with a management parent).
      toOfficeId = str(e.payload, 'toOfficeId') ?? str(e.payload, 'officeId');
      fromOfficeId = str(e.payload, 'fromOfficeId');
      if (fromOfficeId === null && toOfficeId !== null) {
        const dest = ctx.offices.find((o) => o.id === toOfficeId);
        if (dest !== undefined && dest.type === 'work' && dest.parentManagementOfficeId !== null)
          fromOfficeId = dest.parentManagementOfficeId;
      }
      if (fromOfficeId === null || toOfficeId === null || fromOfficeId === toOfficeId) return null;
    }
    kind = stage === 'staffing' ? 'error' : stage === 'review' ? 'review' : stage === 'result' || stage === 'return' ? 'result' : 'task';
    action = kind === 'error' ? 'Staffing' : kind === 'review' ? 'Review' : kind === 'result' ? 'Result' : 'Execute';
  } else if (e.kind === 'route' && str(e.payload, 'action') === 'dispatch-resolved') {
    // F13: a dispatch resolution is a real management→office crossing —
    // the coordinator's choice is 'assist', plan/user resolutions are 'task'.
    toOfficeId = str(e.payload, 'officeId');
    if (toOfficeId === null) return null;
    const to = ctx.offices.find((o) => o.id === toOfficeId) ?? null;
    if (to === null || to.type !== 'work' || to.parentManagementOfficeId === null) return null;
    fromOfficeId = to.parentManagementOfficeId;
    // R2-06: the runner records the RESOLVER on dispatch-resolved —
    // 'coordinator' means the real Jev decision service answered (the jev
    // decision event itself carries by='jev'; keep that spelling mapped too).
    // 'manager-plan' and 'user' resolutions are deterministic executions.
    const by = str(e.payload, 'by');
    kind = by === 'coordinator' || by === 'jev' ? 'assist' : 'task';
    action = kind === 'assist' ? 'Assist' : 'Execute';
  } else {
    return null;
  }
  const from = ctx.offices.find((o) => o.id === fromOfficeId) ?? null;
  const to = ctx.offices.find((o) => o.id === toOfficeId) ?? null;
  return {
    eventId: e.eventId,
    linkId,
    fromOfficeId,
    toOfficeId,
    fromOfficeName: from?.name ?? (from?.type === 'management' ? 'Management' : 'Work Office'),
    toOfficeName: to?.name ?? (to?.type === 'management' ? 'Management' : 'Work Office'),
    fromBotId: e.botId,
    toBotId: null,
    kind,
    status: kind === 'error' ? 'failed' : 'delivered',
    action,
    summary: str(e.payload, 'note')?.slice(0, 280) ?? str(e.payload, 'office')?.slice(0, 280) ?? `${from?.name ?? 'Office'} → ${to?.name ?? 'Office'}`,
    jobId: e.jobId,
    stepId: e.stepId,
    at: e.at,
    atMs: Date.parse(e.at),
    durationMs: PULSE_TTL_MS,
    packetRef: str(e.payload, 'packetId'),
  };
}

/** Live mode: pulses for handoff events younger than their TTL. */
export function livePulses(
  events: readonly MuxBotActivityEvent[],
  ctx: LedgerContext,
  nowMs: number,
): MuxPulse[] {
  const out: MuxPulse[] = [];
  for (const e of events) {
    const p = pulseFromEvent(e, ctx);
    if (p !== null && nowMs - p.atMs >= 0 && nowMs - p.atMs < p.durationMs) out.push(p);
  }
  return out;
}

// ── Replay ──────────────────────────────────────────────────────────────────
export type MarkerKind = 'start' | 'handoff' | 'model' | 'approval' | 'error' | 'result' | 'done';

export interface ReplayMarker {
  readonly index: number;
  readonly kind: MarkerKind;
  readonly eventId: string;
}

export function replayMarkers(events: readonly MuxBotActivityEvent[]): ReplayMarker[] {
  const out: ReplayMarker[] = [];
  events.forEach((e, i) => {
    const a = str(e.payload, 'action');
    if (e.kind === 'job' && a === 'started') out.push({ index: i, kind: 'start', eventId: e.eventId });
    else if (e.kind === 'job' && a === 'completed') out.push({ index: i, kind: 'done', eventId: e.eventId });
    else if (e.kind === 'handoff' || (e.kind === 'route' && a === 'dispatch-resolved'))
      out.push({ index: i, kind: 'handoff', eventId: e.eventId });
    else if (e.kind === 'invocation') out.push({ index: i, kind: 'model', eventId: e.eventId });
    else if (e.kind === 'approval') out.push({ index: i, kind: 'approval', eventId: e.eventId });
    else if (e.kind === 'output' && a === 'result') out.push({ index: i, kind: 'result', eventId: e.eventId });
    else if (e.kind === 'error') out.push({ index: i, kind: 'error', eventId: e.eventId });
    else if (e.kind === 'tool' && (str(e.payload, 'state') === 'failed')) out.push({ index: i, kind: 'error', eventId: e.eventId });
  });
  return out;
}

/** F10: a marker cell — dense runs coalesce to a bounded DOM count; `count`
 * reports the coalesced markers and `lastIndex` the cell's furthest event. */
export interface ReplayCell {
  readonly index: number;
  readonly lastIndex: number;
  readonly kind: MarkerKind;
  readonly eventId: string;
  readonly count: number;
}

/** Severity precedence inside a coalesced cell — errors always surface. */
const MARKER_RANK: Record<MarkerKind, number> = {
  error: 0,
  result: 1,
  handoff: 2,
  approval: 3,
  model: 4,
  done: 5,
  start: 6,
};

/** Bound the timeline DOM: at most `cap` cells; a cell shows the highest-
 * severity marker it covers and reports how many it coalesced. */
export function coalesceMarkers(markers: readonly ReplayMarker[], cap = 96): ReplayCell[] {
  if (markers.length <= cap)
    return markers.map((m) => ({ index: m.index, lastIndex: m.index, kind: m.kind, eventId: m.eventId, count: 1 }));
  const per = Math.ceil(markers.length / cap);
  const out: ReplayCell[] = [];
  for (let i = 0; i < markers.length; i += per) {
    const cell = markers.slice(i, i + per);
    let best = cell[0];
    for (const m of cell) if (MARKER_RANK[m.kind] < MARKER_RANK[best.kind]) best = m;
    out.push({ index: best.index, lastIndex: cell[cell.length - 1].index, kind: best.kind, eventId: best.eventId, count: cell.length });
  }
  return out;
}

export interface ReplayFrame {
  /** bots with an open invocation at the cursor (their V2 rig wakes). */
  readonly busyBots: ReadonlySet<string>;
  /** bots waiting on an unresolved approval. */
  readonly waitingBots: ReadonlySet<string>;
  readonly busyOffices: ReadonlySet<string>;
  readonly current: MuxBotActivityEvent | null;
}

/** Event-prefix state at cursor — pure derivation, zero inference calls.
 * An invocation opens a (botId,stepId) seat; the matching output/error for
 * the same step closes it. Approvals open waiting state; the resolve event
 * (any later event on the same step after an approval 'requested') closes it
 * conservatively at the invocation's next output/error. */
export function replayFrameAt(events: readonly MuxBotActivityEvent[], cursor: number, ctx: LedgerContext): ReplayFrame {
  const busy = new Map<string, string>(); // stepId → botId
  const officeByStep = new Map<string, string>(); // stepId → officeId
  const job = ctx.jobs[0] ?? null;
  if (job !== null) for (const s of job.route) officeByStep.set(s.stepId, s.officeId);
  const waiting = new Set<string>();
  for (let i = 0; i <= cursor && i < events.length; i++) {
    const e = events[i];
    const a = str(e.payload, 'action');
    if (e.stepId !== null && typeof e.payload.officeId === 'string' && !officeByStep.has(e.stepId))
      officeByStep.set(e.stepId, e.payload.officeId as string);
    if (e.kind === 'invocation' && a === 'started' && e.botId !== null && e.stepId !== null) {
      busy.set(e.stepId, e.botId);
      waiting.delete(e.botId);
    } else if (e.kind === 'approval' && a === 'requested' && e.botId !== null) {
      waiting.add(e.botId);
    } else if (e.kind === 'output' && e.stepId !== null) {
      const bot = busy.get(e.stepId);
      busy.delete(e.stepId);
      if (bot !== undefined) waiting.delete(bot);
      if (e.botId !== null) waiting.delete(e.botId);
    } else if (e.kind === 'error' && e.stepId !== null && a === 'invocation-failed') {
      // R2-03: only a step-TERMINAL error releases the seat — a diagnostic
      // error event mid-turn must not mark the bot idle.
      const bot = busy.get(e.stepId);
      busy.delete(e.stepId);
      if (bot !== undefined) waiting.delete(bot);
      if (e.botId !== null) waiting.delete(e.botId);
    } else if (e.kind === 'error' && e.stepId === null && e.botId !== null && (a === 'failed' || a === 'cancelled')) {
      waiting.delete(e.botId);
    }
  }
  const busyBots = new Set(busy.values());
  const offices = new Set<string>();
  for (const [stepId, botId] of busy) {
    const off = officeByStep.get(stepId) ?? ctx.bots.find((b) => b.id === botId)?.officeId;
    if (off !== undefined) offices.add(off);
  }
  return {
    busyBots,
    waitingBots: waiting,
    busyOffices: offices,
    current: cursor >= 0 && cursor < events.length ? events[cursor] : null,
  };
}

/** Replay pulse: the handoff event crossing AT the cursor frame only —
 * pulses are generated per-frame during playback/scrub, never persisted. */
export function replayPulsesAt(
  events: readonly MuxBotActivityEvent[],
  ctx: LedgerContext,
  cursor: number,
): MuxPulse[] {
  const out: MuxPulse[] = [];
  // Include the current event and events still inside their TTL window as
  // measured against the CURRENT event's time (playback pace), not wall clock.
  const nowMs = cursor >= 0 && cursor < events.length ? Date.parse(events[cursor].at) : 0;
  for (let i = Math.max(0, cursor - 24); i <= cursor && i < events.length; i++) {
    const p = pulseFromEvent(events[i], ctx);
    if (p !== null && nowMs - p.atMs >= 0 && nowMs - p.atMs < p.durationMs) out.push(p);
  }
  return out;
}

/** Human-readable one-line caption for a timeline event (§E5). Names come
 * from the durable context (bots/offices) or the event's own recorded
 * fields; raw ids/codes stay in the Details pane — never in the caption. */
export function replayCaption(e: MuxBotActivityEvent, ctx: LedgerContext): string {
  const a = str(e.payload, 'action');
  const botName =
    (e.botId !== null ? ctx.bots.find((b) => b.id === e.botId)?.name : undefined) ??
    str(e.payload, 'bot') ??
    null;
  const officeName = (id: string | null | undefined) =>
    typeof id === 'string' ? ctx.offices.find((o) => o.id === id)?.name ?? null : null;
  const who = botName ?? 'Studio';
  switch (e.kind) {
    case 'job':
      if (a === 'created') return `Job queued — ${str(e.payload, 'objective') ?? 'new task'}`;
      if (a === 'started') return 'Job started';
      if (a === 'completed') return 'Job completed';
      if (a === 'failed') return `Job failed — ${str(e.payload, 'message') ?? str(e.payload, 'code') ?? 'error'}`;
      if (a === 'cancelled') return 'Job cancelled';
      return `Job ${a ?? 'updated'}`;
    case 'invocation':
      if (a === 'started') {
        const model = str(e.payload, 'model');
        return `${who} started working${model ? ` — ${model}` : ''}`;
      }
      if (a === 'finished') return `${who} finished`;
      return `${who} — ${a ?? 'invocation update'}`;
    case 'output':
      if (a === 'result') return `${who} delivered a result${e.payload.stopped === true ? ' (stopped)' : ''}`;
      return `${who} — output ${a ?? 'update'}`;
    case 'approval':
      if (a === 'requested') return `${who} asked for approval — ${str(e.payload, 'title') ?? 'action'}`;
      return `${who} — approval ${a ?? 'update'}`;
    case 'handoff': {
      const note = str(e.payload, 'note');
      if (note !== null) return note;
      const from = officeName(str(e.payload, 'fromOfficeId'));
      const to = officeName(str(e.payload, 'toOfficeId'));
      return `Handoff ${from ?? '?'} → ${to ?? '?'}`;
    }
    case 'route': {
      if (a === 'route-compiled') {
        const steps = Array.isArray(e.payload.steps) ? e.payload.steps.length : null;
        return `Route planned${steps !== null ? ` — ${steps} steps` : ''}`;
      }
      if (a === 'dispatch-plan') {
        const packets = Array.isArray(e.payload.packets) ? e.payload.packets.length : null;
        return `Dispatch planned${packets !== null ? ` — ${packets} packet${packets === 1 ? '' : 's'}` : ''}`;
      }
      if (a === 'dispatch-resolved') {
        const title = str(e.payload, 'packetTitle') ?? 'Packet';
        const to = officeName(str(e.payload, 'officeId'));
        return `${title} → ${to ?? 'office'}`;
      }
      if (a === 'user-choice-requested') return 'Waiting for a choice';
      if (a === 'seat-vacated') return `${who} vacated the seat`;
      if (a === 'bot-stopped') return `${who} was stopped`;
      if (a === 'office-stopped') return `${officeName(str(e.payload, 'officeId')) ?? 'Office'} stopped`;
      if (a === 'participant-failed') return `${who} failed`;
      if (a === 'dependency-blocked') return 'A step was blocked by a dependency';
      if (a === 'synthesis-withheld') return 'Result withheld — inputs incomplete';
      if (a === 'target-office-resolved' || a === 'worker-resolved') return `Routed to ${officeName(str(e.payload, 'officeId')) ?? 'an office'}`;
      return `Route — ${a ?? 'update'}`;
    }
    case 'jev':
      if (a === 'dispatch-assignment') return 'Coordinator assigned work';
      if (a === 'coordinator-choice') return `Coordinator chose ${str(e.payload, 'choice') ?? 'a route'}`;
      if (a === 'dispatch-fallback') return 'Coordinator fell back to the default route';
      if (a === 'coordinator-choice-invalid') return 'Coordinator choice rejected — invalid';
      if (a === 'coordinator-unavailable') return 'Coordinator unavailable';
      return `Coordinator — ${a ?? 'update'}`;
    case 'tool': {
      const title = str(e.payload, 'title') ?? a ?? 'tool';
      const state = str(e.payload, 'state');
      return `${who} ran ${title}${state !== null && state !== 'done' ? ` — ${state}` : ''}`;
    }
    case 'error': {
      const msg = str(e.payload, 'message') ?? str(e.payload, 'code');
      return `${who} — ${a === 'invocation-failed' ? 'run failed' : a ?? 'error'}${msg ? `: ${msg}` : ''}`;
    }
    case 'project': {
      if (a === 'bot-moved') return `${who} moved to ${str(e.payload, 'to') ?? 'another office'}`;
      if (a === 'bot-removed') return `${who} was removed`;
      return `Project — ${a ?? 'update'}`;
    }
    default:
      return str(e.payload, 'message') ?? `${e.kind} — ${a ?? 'event'}`;
  }
}

/** Deterministic face signals (§E3): the event AT the cursor produces the
 * outcome glyph for its bot — result→✓, failure→× — keyed by eventId so
 * the kit flashes it once per event. Nothing is stored; scrubbing back
 * then forward to the same event replays the same signal. */
export function replaySignalsAt(
  events: readonly MuxBotActivityEvent[],
  cursor: number,
): Map<string, import('./approved-v2/character-v2.mjs').CharacterFeedback> {
  const out = new Map<string, import('./approved-v2/character-v2.mjs').CharacterFeedback>();
  const e = cursor >= 0 && cursor < events.length ? events[cursor] : null;
  if (e === null || e.botId === null) return out;
  const a = str(e.payload, 'action');
  if (e.kind === 'output' && a === 'result') out.set(e.botId, { kind: e.payload.resultVersion === 1 && e.payload.status !== 'completed' ? 'failure' : 'success', key: `ev:${e.eventId}` });
  else if (e.kind === 'error' && (a === 'invocation-failed' || a === 'failed' || a === 'cancelled'))
    out.set(e.botId, { kind: 'failure', key: `ev:${e.eventId}` });
  else if (e.kind === 'job' && a === 'completed') out.set(e.botId, { kind: 'success', key: `ev:${e.eventId}` });
  return out;
}

/** Route actions that TERMINATE a step (R2-03): a 'user-choice-requested'
 * pauses the step, it does not end it — only resolution/completion markers
 * close a step's timeline. */
const STEP_TERMINAL_ROUTE = new Set([
  'seat-vacated',
  'bot-stopped',
  'office-stopped',
  'participant-failed',
  'dependency-blocked',
  'synthesis-withheld',
  'dispatch-resolved',
  'target-office-resolved',
  'worker-resolved',
]);
/** Jev events that resolve a choice step — diagnostics like
 * 'coordinator-choice-invalid'/'coordinator-unavailable' leave it open. */
const STEP_TERMINAL_JEV = new Set(['coordinator-choice', 'dispatch-assignment', 'dispatch-fallback']);

/** Full-scene state at the cursor (§09, R2-03): a transformed MuxBotDetail
 * where invocations/route steps/job state reflect ONLY events at-or-before
 * the cursor — the frame is derived from the causal prefix, never by
 * hiding fields on the final live object. Timestamp is display metadata
 * only: tool receipts are gated by their own 'tool' EVENT count (same-ms
 * receipts stay causally ordered), step end requires a step-terminal event
 * kind+action, and a diagnostic error never closes a step. */
export function buildReplayDetail(
  detail: {
    readonly jobs: readonly MuxBotJob[];
    readonly invocations: readonly import('../../muxbot/contracts.js').MuxBotInvocation[];
  },
  job: MuxBotJob,
  invocations: readonly import('../../muxbot/contracts.js').MuxBotInvocation[],
  events: readonly MuxBotActivityEvent[],
  cursor: number,
): {
  readonly jobs: readonly MuxBotJob[];
  readonly invocations: readonly import('../../muxbot/contracts.js').MuxBotInvocation[];
  readonly events: readonly MuxBotActivityEvent[];
} {
  events = reconcileLegacySourceEvents(job, invocations, events);
  const seen = new Set<string>();
  const ended = new Set<string>();
  const capabilityYields = new Map<string, { providerStopped: boolean; at: string }>();
  // Versioned results are self-contained causal facts. New accepted/native
  // payloads may NEVER be recovered from the retained final invocation.
  const resultAt = new Map<string, Partial<MuxBotInvocation>>();
  const startedIds = new Set<string>();
  const versionedSteps = new Set<string>();
  const terminalByStep = new Map<string, { status: MuxBotInvocation['status']; finishedAt: string; failureCode: string | null }>();
  const terminalByInvocation = new Map<string, { status: MuxBotInvocation['status']; finishedAt: string; failureCode: string | null }>();
  /** stepId → receipts reconstructed from THAT step's own 'tool' events in
   * the prefix (R3-F03). The retained invocation.toolReceipts list is capped
   * and holds the TAIL — it can only ever leak a future receipt into an
   * early frame, so the projection never reads it. */
  const receiptsByStep = new Map<string, import('../../muxbot/contracts.js').MuxBotToolReceipt[]>();
  /** stepId → the LAST approval requested on it inside the prefix (R3-F03) —
   * approval identity is rebuilt from the request event, so a future
   * approval B can never surface while the cursor sits at approval A. */
  const pendingApprovalByStep = new Map<string, import('../../muxbot/contracts.js').MuxBotPendingApproval>();
  /** stepId → user-choice request reconstructed from its route event —
   * the live job.pendingUser record is never consulted (R3-F03). */
  const pendingUserByStep = new Map<string, NonNullable<MuxBotJob['pendingUser']>>();
  /** Step that requested a user choice and has not resolved — drives the
   * derived 'waiting-user' state and pendingUser gating. */
  let userWaitStep: string | null = null;
  let invocationsStarted = 0;
  let jevDecisions = 0;
  // IR-12 — assistance/obligations/recovery exist at a cursor ONLY when
  // their own lifecycle events are inside the prefix. The final job's
  // workGraph never seeds historical frames.
  const assistAt: Record<string, Record<string, unknown>> = {};
  const obligationsAt: Record<string, Record<string, unknown>> = {};
  const recoveryAt: Record<string, Record<string, unknown>> = {};
  const packagesAt: NonNullable<MuxBotJob['workGraph']>['packages'] = {};
  const decisionsAt: NonNullable<MuxBotJob['workGraph']>['decisions'] = {};
  const reviewsAt: NonNullable<MuxBotJob['workGraph']>['reviews'] = {};
  const declinedAt: NonNullable<MuxBotJob['workGraph']>['declined'] = {};
  const followUpsAt: NonNullable<MuxBotJob['workGraph']>['followUps'] = {};
  const graphAt = { packages: packagesAt, reviews: reviewsAt, decisions: decisionsAt, declined: declinedAt, followUps: followUpsAt };
  const canonicalGraph = new Set<string>();
  const stepStateAt = new Map<string, import('../../muxbot/contracts.js').MuxBotRouteStep['status']>();
  const stepRecoveredAt = new Map<string, string>();
  const invocationStateAt = new Map<string, { status: import('../../muxbot/contracts.js').MuxBotInvocation['status']; finishedAt: string; failureCode: string | null }>();
  const canonicalAssist = new Set<string>();
  const canonicalObligations = new Set<string>();
  const canonicalRecovery = new Set<string>();
  let escalationsAt: NonNullable<MuxBotJob['workGraph']>['escalations'] = [];
  /** Terminal state derived from the job's OWN terminal event — never from
   * the final record (the event is the causal fact). */
  let jobTerminal: 'completed' | 'failed' | 'cancelled' | 'interrupted' | 'outcome-unknown' | null = null;
  let terminalAt: string | null = null;
  let planSeen = false;
  for (let i = 0; i <= cursor && i < events.length; i++) {
    const e = events[i];
    const a = str(e.payload, 'action');
    if (e.kind === 'invocation' && a === 'started' && typeof e.payload.invocationId === 'string' && e.stepId !== null) {
      startedIds.add(e.payload.invocationId);
      versionedSteps.add(e.stepId);
    }
    const terminalResult = e.kind === 'output' && a === 'result'
      || e.kind === 'invocation' && ['settled', 'completed', 'failed', 'cancelled'].includes(a ?? '')
      || e.kind === 'error' && a === 'invocation-failed'
      || e.kind === 'capability' && a === 'capability-owner-yielded';
    if (terminalResult && e.stepId !== null) {
      const status = typeof e.payload.status === 'string' && ['completed', 'failed', 'cancelled'].includes(e.payload.status)
        ? e.payload.status as MuxBotInvocation['status'] : e.kind === 'error' ? e.payload.code === 'cancelled' ? 'cancelled' : 'failed'
          : e.payload.stopped === true || e.payload.providerStopped === true ? 'cancelled' : 'completed';
      terminalByStep.set(e.stepId, { status, finishedAt: str(e.payload, 'finishedAt') ?? e.at, failureCode: str(e.payload, 'failureCode') ?? (e.kind === 'error' ? str(e.payload, 'code') : null) });
      if (typeof e.payload.invocationId === 'string' && invocations.some(row => row.id === e.payload.invocationId && row.jobId === job.id && row.stepId === e.stepId && (e.botId === null || row.botId === e.botId)) && e.jobId === job.id && e.projectId === job.projectId)
        terminalByInvocation.set(e.payload.invocationId, terminalByStep.get(e.stepId)!);
      if (e.payload.resultVersion === 1 && typeof e.payload.invocationId === 'string') {
        const id = e.payload.invocationId;
        const invocation = invocations.find(row => row.id === id && row.jobId === job.id && row.stepId === e.stepId && (e.botId === null || row.botId === e.botId));
        if (invocation && e.jobId === job.id && e.projectId === job.projectId) {
          const accepted = e.payload.acceptedResult as MuxBotInvocation['acceptedResult'];
          const provenance = accepted?.provenance;
          const acceptedInScope = !accepted || provenance?.invocationId === id && provenance.jobId === job.id && provenance.projectId === job.projectId && provenance.stepId === invocation.stepId && provenance.botId === invocation.botId;
          if (acceptedInScope) resultAt.set(id, {
            ...terminalByStep.get(e.stepId)!,
            resultText: str(e.payload, 'resultText'),
            providerId: str(e.payload, 'providerId'), providerSessionId: str(e.payload, 'providerSessionId'), providerRunId: str(e.payload, 'providerRunId'),
            ...(e.payload.expectedResultContract ? { expectedResultContract: structuredClone(e.payload.expectedResultContract) as MuxBotInvocation['expectedResultContract'] } : {}),
            ...(accepted ? { acceptedResult: structuredClone(accepted) } : {}),
            ...(e.payload.nativeFinalResult ? { nativeFinalResult: structuredClone(e.payload.nativeFinalResult) as MuxBotInvocation['nativeFinalResult'] } : {}),
          });
        }
      }
    }
    const taskId = str(e.payload, 'workPackageId');
    if (a === 'work-graph-state' && e.payload.graphVersion === 1 && typeof e.payload.field === 'string' && Object.hasOwn(graphAt, e.payload.field) && typeof e.payload.key === 'string') {
      const rows = graphAt[e.payload.field as keyof typeof graphAt] as Record<string, unknown>;
      canonicalGraph.add(`${e.payload.field}:${e.payload.key}`);
      if (e.payload.record === null) delete rows[e.payload.key];
      else rows[e.payload.key] = structuredClone(e.payload.record);
    }
    if ((a === 'work-package' || a === 'work-package-recovered') && taskId !== null && !canonicalGraph.has(`packages:${taskId}`) && typeof e.payload.state === 'string')
      packagesAt[taskId] = { ...packagesAt[taskId], state: e.payload.state as import('../../muxbot/contracts.js').MuxBotWorkPackageState, ownerOfficeId: str(e.payload, 'ownerOfficeId') ?? packagesAt[taskId]?.ownerOfficeId ?? null };
    if (a === 'manager-decision' && typeof e.payload.decisionKey === 'string' && !canonicalGraph.has(`decisions:${e.payload.decisionKey}`) && e.payload.record && typeof e.payload.record === 'object')
      decisionsAt[e.payload.decisionKey] = structuredClone(e.payload.record) as NonNullable<typeof decisionsAt>[string];
    if (a === 'decision-record-rejected' && typeof e.payload.decisionKey === 'string' && !canonicalGraph.has(`decisions:${e.payload.decisionKey}`)) delete decisionsAt[e.payload.decisionKey];
    if (a === 'decision-gated' && e.payload.reason === 'decision-declined' && typeof e.payload.taskId === 'string' && !canonicalGraph.has(`declined:${e.payload.taskId}`))
      declinedAt[e.payload.taskId] = { decision: str(e.payload, 'decision') ?? '', decisionRef: str(e.payload, 'decisionRef'), at: e.at };
    if (a === 'review-requested' && taskId !== null && !canonicalGraph.has(`reviews:${taskId}`)) reviewsAt[taskId] = { workPackageId: taskId, state: 'in-review', reviewerOfficeId: str(e.payload, 'reviewerOfficeId'), reviewerBotId: str(e.payload, 'reviewerBotId'), authorOfficeId: str(e.payload, 'authorOfficeId'), authorBotIds: Array.isArray(e.payload.authorBotIds) ? e.payload.authorBotIds.filter((id): id is string => typeof id === 'string') : [], rounds: 0, lastVerdict: null };
    if (a === 'review-verdict' && taskId !== null && reviewsAt[taskId] && !canonicalGraph.has(`reviews:${taskId}`)) {
      const verdict = e.payload.verdict;
      const recordedState = e.payload.state;
      const state = typeof recordedState === 'string' && ['pending', 'in-review', 'challenged', 'passed', 'rejected', 'unresolved', 'blocked'].includes(recordedState)
        ? recordedState as import('../../muxbot/contracts.js').MuxBotReviewState['state'] : verdict === 'PASS' ? 'passed' : verdict === 'REJECT' ? 'rejected' : verdict === 'CHALLENGE' ? 'challenged' : 'blocked';
      reviewsAt[taskId] = { ...reviewsAt[taskId], state, lastVerdict: verdict === 'PASS' || verdict === 'REJECT' || verdict === 'CHALLENGE' ? verdict : null, rounds: typeof e.payload.round === 'number' ? e.payload.round : reviewsAt[taskId].rounds };
    }
    // Job-level facts only become visible when their own event lands.
    // First terminal event wins — a terminal state cannot un-happen.
    if (e.kind === 'job' && (a === 'completed' || a === 'failed' || a === 'cancelled' || a === 'interrupted' || a === 'outcome-unknown')) { jobTerminal ??= a; terminalAt ??= str(e.payload, 'finishedAt') ?? e.at; }
    if (e.kind === 'error' && e.stepId === null && (a === 'failed' || a === 'cancelled')) { jobTerminal ??= a; terminalAt ??= e.at; }
    if (e.kind === 'route' && a === 'dispatch-plan') planSeen = true;
    if (e.kind === 'invocation' && a === 'started') invocationsStarted += 1;
    if (e.kind === 'jev' && a !== null && STEP_TERMINAL_JEV.has(a)) jevDecisions += 1;
    if (e.kind === 'approval' && a === 'requested' && e.stepId !== null) {
      pendingApprovalByStep.set(e.stepId, {
        approvalId: str(e.payload, 'approvalId') ?? '',
        title: str(e.payload, 'title') ?? 'Approval requested',
        detail: str(e.payload, 'detail') ?? '',
        choices: [],
        at: e.at,
      });
    }
    // IR-12 capability lifecycle — prefix-only reconstruction.
    if (e.kind === 'capability' || (e.kind === 'jev' && a === 'assistance-routed')) {
      if (e.payload.lifecycleVersion === 1 && Array.isArray(e.payload.escalations)) escalationsAt = structuredClone(e.payload.escalations) as typeof escalationsAt;
      const aid = str(e.payload, 'assistanceId');
      const oid = str(e.payload, 'obligationId');
      const record = e.payload.lifecycleVersion === 1 && typeof e.payload.record === 'object' && e.payload.record !== null ? e.payload.record as Record<string, unknown> : null;
      if (record !== null) {
        if (aid !== null) { assistAt[aid] = structuredClone(record); canonicalAssist.add(aid); }
        if (oid !== null) { obligationsAt[oid] = structuredClone(record); canonicalObligations.add(oid); }
        const recoveryId = str(e.payload, 'failedStepId');
        if (recoveryId !== null) { recoveryAt[recoveryId] = structuredClone(record); canonicalRecovery.add(recoveryId); }
      }
      if (aid !== null && !canonicalAssist.has(aid)) {
      if (a === 'assistance-requested')
        assistAt[aid] = {
          assistanceId: aid, requiredCapability: str(e.payload, 'capabilityId') ?? str(e.payload, 'capability'),
          sourceOfficeId: str(e.payload, 'sourceOfficeId'), targetOfficeId: str(e.payload, 'targetOfficeId'),
          parentWorkPackageId: str(e.payload, 'workPackageId'), question: str(e.payload, 'question'),
          hopCount: typeof e.payload.hopCount === 'number' ? e.payload.hopCount : 0,
          state: 'requested', at: e.at,
        };
      else if (a === 'assistance-routed' && aid !== null && assistAt[aid] !== undefined)
        assistAt[aid] = { ...assistAt[aid]!, state: 'routed', targetBotId: str(e.payload, 'targetBotId'), targetOfficeId: str(e.payload, 'toOfficeId') ?? assistAt[aid]!.targetOfficeId };
      else if (a === 'assistance-completed' && aid !== null && assistAt[aid] !== undefined)
        assistAt[aid] = { ...assistAt[aid]!, state: 'completed', resultInvocationId: str(e.payload, 'resultInvocationId') };
      else if ((a === 'assistance-failed' || a === 'assistance-recovered') && aid !== null && assistAt[aid] !== undefined)
        assistAt[aid] = { ...assistAt[aid]!, state: 'failed', cause: str(e.payload, 'causeCode') ?? str(e.payload, 'reason') };
      else if (a === 'assistance-loop-blocked' && aid !== null && assistAt[aid] !== undefined)
        assistAt[aid] = { ...assistAt[aid]!, state: 'loop-blocked' };
      }
      if (oid !== null && !canonicalObligations.has(oid)) {
      if (a === 'capability-obligation-opened' && oid !== null)
        obligationsAt[oid] ??= { requestId: oid, status: 'unresolved', capabilityId: str(e.payload, 'capabilityId'), parentWorkPackageId: str(e.payload, 'workPackageId'), required: e.payload.required === true, createdAt: e.at, settledAt: null };
      else if (a === 'capability-obligation-settled' && oid !== null && obligationsAt[oid] !== undefined)
        obligationsAt[oid] = { ...obligationsAt[oid]!, status: str(e.payload, 'status'), resolutionRef: str(e.payload, 'resolutionRef'), settledAt: e.at };
      }
      const fsid = str(e.payload, 'failedStepId');
      if (a === 'capability-recovery-started' && fsid !== null && !canonicalRecovery.has(fsid))
        recoveryAt[fsid] = { failedStepId: fsid, retryStepId: str(e.payload, 'retryStepId'), state: 'started', at: e.at };
    }
    if (e.kind === 'route' && a === 'user-choice-requested' && e.stepId !== null) {
      userWaitStep = e.stepId;
      const rawOpts = Array.isArray(e.payload.options) ? e.payload.options : [];
      pendingUserByStep.set(e.stepId, {
        kind: str(e.payload, 'choiceKey') === 'worker' ? 'choose-worker' : 'choose-office',
        options: rawOpts
          .filter((o): o is Record<string, unknown> => typeof o === 'object' && o !== null)
          .map((o) => ({ id: String(o.id ?? ''), label: String(o.label ?? '') })),
      });
    }
    if (e.stepId === null) continue;
    seen.add(e.stepId);
    if (e.kind === 'capability' && a === 'capability-owner-yielded' && typeof e.payload.invocationId === 'string' && typeof e.payload.providerStopped === 'boolean') {
      // The owner turn and coordination checkpoint ended; the package stays
      // blocked on its own obligations and subsequent resume, not this turn.
      ended.add(e.stepId);
      stepStateAt.set(e.stepId, 'completed');
      capabilityYields.set(e.payload.invocationId, { providerStopped: e.payload.providerStopped, at: e.at });
    }
    if (a === 'step-recovered' && typeof e.payload.status === 'string') {
      stepStateAt.set(e.stepId, e.payload.status as import('../../muxbot/contracts.js').MuxBotRouteStep['status']);
      stepRecoveredAt.set(e.stepId, e.at);
      ended.add(e.stepId);
    }
    if (e.kind === 'invocation' && a === 'recovered' && typeof e.payload.invocationId === 'string')
      invocationStateAt.set(e.payload.invocationId, { status: 'cancelled', finishedAt: str(e.payload, 'finishedAt') ?? e.at, failureCode: str(e.payload, 'failureCode') });
    if (e.kind === 'tool') {
      const arr = receiptsByStep.get(e.stepId) ?? [];
      arr.push({
        invocationId: '',
        kind: str(e.payload, 'kind') ?? 'tool',
        title: str(e.payload, 'title') ?? str(e.payload, 'action') ?? 'Tool',
        state: str(e.payload, 'state') ?? 'done',
        at: str(e.payload, 'receiptAt') ?? e.at,
        sources: eventReceiptSources(e.payload),
        ...(typeof e.payload.receiptId === 'string' ? { receiptId: e.payload.receiptId } : {}),
        ...(typeof e.payload.provenance === 'string' ? { provenance: e.payload.provenance } : {}),
      });
      receiptsByStep.set(e.stepId, arr);
      // A tool receipt proves the turn resumed — the approval it was
      // waiting on must have been decided (there is no 'resolved' event;
      // the ledger records the request, and work continuing IS the
      // resolution). Keeps 'waiting-approval' honest instead of sticky.
      pendingApprovalByStep.delete(e.stepId);
    }
    // A step ends ONLY on its own terminal event: handoff relay emission, a
    // resolving jev decision, an output receipt, a step-terminal
    // invocation-failed error, a terminal route marker, or any invocation
    // lifecycle event past 'started'. Diagnostic/system/tool events and
    // waiting markers (user-choice-requested) do NOT end a step.
    if (
      e.kind === 'handoff' ||
      (e.kind === 'output' && a === 'result') ||
      (e.kind === 'jev' && a !== null && STEP_TERMINAL_JEV.has(a)) ||
      (e.kind === 'error' && a === 'invocation-failed') ||
      (e.kind === 'route' && a !== null && STEP_TERMINAL_ROUTE.has(a)) ||
      (e.kind === 'invocation' && a !== null && ['settled', 'recovered', 'completed', 'failed', 'cancelled'].includes(a))
    ) {
      ended.add(e.stepId);
      if (e.stepId === userWaitStep) userWaitStep = null;
    }
  }
  const started = seen;
  // Causal receipts: each 'tool' event in the prefix IS the receipt record —
  // ordering is the event order, never timestamps and never the capped
  // retained tail (same-millisecond receipts stay correctly ordered and a
   // receipt that only exists in retained storage cannot appear early).
  const inv = invocations
    .filter((i) => i.jobId === job.id && i.stepId !== null && started.has(i.stepId) && (!versionedSteps.has(i.stepId) || startedIds.has(i.id)))
    .map((i) => {
      // Drop authority from the final object first, for every branch below
      // (running, recovery, capability yield, ordinary/scoped completion).
      const { acceptedResult: _accepted, nativeFinalResult: _native, ...withoutResult } = i;
      const recorded = resultAt.get(i.id);
      const typed = i.expectedResultContract !== undefined || recorded?.expectedResultContract !== undefined;
      const terminal = versionedSteps.has(i.stepId) ? terminalByInvocation.get(i.id) : terminalByStep.get(i.stepId);
      const causal: MuxBotInvocation = {
        ...withoutResult,
        ...(typed ? { resultText: null, providerSessionId: null, providerRunId: null, ...(terminal ?? {}) } : {}),
        ...recorded,
        // Replay displays the exact event-carried final item. The ordinary
        // display transcript remains on the live invocation; it is not used
        // as an authority fallback at a historical cursor.
        ...(recorded?.nativeFinalResult && recorded.resultText == null ? { resultText: recorded.nativeFinalResult.rawText ?? recorded.nativeFinalResult.text } : {}),
      };
      const receipts = (i.stepId !== null ? receiptsByStep.get(i.stepId) ?? [] : []).map((r) => ({ ...r, invocationId: i.id }));
      if (i.stepId !== null && (versionedSteps.has(i.stepId) ? !terminalByInvocation.has(i.id) : !ended.has(i.stepId))) {
        const waitingOnApproval = pendingApprovalByStep.has(i.stepId);
        return {
          ...causal,
          // A recorded, undecided approval request makes the invocation
          // 'waiting-approval' — the character reads 'waiting' + '?'
          // instead of silently looking like work is still running.
          status: waitingOnApproval ? ('waiting-approval' as const) : ('running' as const),
          resultText: null,
          finishedAt: null,
          failureCode: null,
          providerSessionId: null,
          providerRunId: null,
          cancellationState: 'none' as const,
          toolReceipts: receipts,
          pendingApproval: pendingApprovalByStep.get(i.stepId) ?? null,
        };
      }
      // A terminal invocation cannot hold an actionable approval — anything
      // still recorded pending was cleared by the end itself.
      const yielded = capabilityYields.get(i.id);
      if (yielded) return {
        ...causal, status: yielded.providerStopped ? ('cancelled' as const) : ('completed' as const),
        finishedAt: yielded.at, failureCode: yielded.providerStopped ? 'capability-yield' : null,
        cancellationState: yielded.providerStopped ? ('confirmed' as const) : ('none' as const),
        toolReceipts: receipts, pendingApproval: null,
      };
      const recovery = invocationStateAt.get(i.id);
      if (recovery || stepRecoveredAt.has(i.stepId)) return {
        ...causal, status: 'cancelled' as const, finishedAt: stepRecoveredAt.get(i.stepId) ?? null, failureCode: null,
        ...recovery, resultText: null, providerSessionId: null, providerRunId: null,
        cancellationState: 'confirmed' as const, toolReceipts: receipts, pendingApproval: null,
      };
      return { ...causal, toolReceipts: receipts, pendingApproval: null };
    });
  const activeInv = inv.find((i) => i.status === 'running' || i.status === 'waiting-approval')?.id ?? null;
  // Runtime-spliced steps did not exist until dispatched — a pre-splice frame
  // must not show them. A materialized dispatch choice becomes visible with
  // the dispatch-plan event; tail steps appear at their first event.
  const route = job.route
    .filter((s) => s.spliced !== true || started.has(s.stepId) || (s.kind === 'jev-choice' && planSeen))
    .map((s) => {
      if (stepStateAt.has(s.stepId)) return { ...s, status: stepStateAt.get(s.stepId)! };
      if (s.stepId === null || !started.has(s.stepId)) return { ...s, status: 'pending' as const };
      if (!ended.has(s.stepId)) return { ...s, status: pendingApprovalByStep.has(s.stepId) ? ('waiting-approval' as const) : ('running' as const) };
      return s;
    });
  // A truncated tape is incomplete evidence, even at its final cursor.
  // End-of-array is never proof that the final live state already happened.
  const done = jobTerminal !== null;
  const replayJob: MuxBotJob = {
    ...job,
    route,
    // IR-12: the workGraph's capability ledgers are the PREFIX projection —
    // never the final record spread into a historical frame.
    workGraph: job.workGraph === null || job.workGraph === undefined ? job.workGraph : {
      ...job.workGraph,
      packages: packagesAt,
      reviews: reviewsAt,
      decisions: decisionsAt,
      declined: declinedAt,
      followUps: followUpsAt,
      assist: assistAt as unknown as Record<string, import('../../muxbot/contracts.js').MuxBotAssistanceRecord>,
      obligations: obligationsAt as unknown as Record<string, import('../../muxbot/contracts.js').MuxBotCapabilityObligation>,
      recovery: recoveryAt as unknown as Record<string, import('../../muxbot/contracts.js').MuxBotRecoveryRecord>,
      escalations: escalationsAt,
    },
    dispatchPlan: planSeen ? (job.dispatchPlan ?? null) : null,
    results: Object.fromEntries(Object.entries(job.results ?? {}).filter(([stepId]) => ended.has(stepId))),
    error: done ? job.error : null,
    finishedAt: terminalAt,
    interruptionReason: done ? job.interruptionReason : null,
    pendingUser: userWaitStep !== null && !ended.has(userWaitStep) ? pendingUserByStep.get(userWaitStep) ?? null : null,
    activeInvocationId: activeInv,
    nextStepIndex: route.filter((s) => s.status === 'completed' || s.status === 'skipped' || s.status === 'failed' || s.status === 'cancelled').length,
    usage: {
      invocations: invocationsStarted,
      jevDecisions,
      providerRuns: inv.filter((i) => i.providerRunId !== null && i.stepId !== null && ended.has(i.stepId)).map((i) => i.providerRunId!),
    },
    state: jobTerminal ?? (userWaitStep !== null ? 'waiting-user' : 'running'),
  };
  return {
    jobs: [replayJob],
    invocations: inv,
    events: events.slice(0, cursor + 1),
  };
}

// ── Usage aggregation ───────────────────────────────────────────────────────
export interface UsageTotals {
  readonly input: number | null;
  readonly cacheRead: number | null;
  readonly cacheWrite: number | null;
  readonly output: number | null;
  readonly reasoning: number | null;
  /** Sum of provider-defined counted-once totals only — never recomputed
   *  from parts (§14 cache semantics differ per provider). */
  readonly total: number | null;
  readonly latencyMs: number | null;
  readonly records: number;
  /** 'exact' | 'estimated' | 'unavailable' | 'mixed' — provenance of the set. */
  readonly provenance: 'exact' | 'estimated' | 'unavailable' | 'mixed';
}

function sumField(records: readonly MuxUsageRecord[], key: keyof MuxUsageRecord): number | null {
  let sum = 0;
  let any = false;
  for (const r of records) {
    const v = r[key];
    if (typeof v === 'number' && Number.isFinite(v)) {
      sum += v;
      any = true;
    }
  }
  return any ? sum : null;
}

export function aggregateUsage(records: readonly MuxUsageRecord[]): UsageTotals {
  const confs = new Set(records.map((r) => r.confidence));
  const provenance: UsageTotals['provenance'] =
    records.length === 0
      ? 'unavailable'
      : confs.size > 1
        ? 'mixed'
        : records[0].confidence;
  return {
    input: sumField(records, 'inputTokens'),
    cacheRead: sumField(records, 'cacheReadTokens'),
    cacheWrite: sumField(records, 'cacheWriteTokens'),
    output: sumField(records, 'outputTokens'),
    reasoning: sumField(records, 'reasoningTokens'),
    total: sumField(records, 'totalTokens'),
    latencyMs: sumField(records, 'latencyMs'),
    records: records.length,
    provenance,
  };
}

export type UsageGroupKey = 'botId' | 'officeId' | 'providerId' | 'modelId' | 'jobId';

export function groupUsage(
  records: readonly MuxUsageRecord[],
  key: UsageGroupKey,
): { key: string; totals: UsageTotals }[] {
  const groups = new Map<string, MuxUsageRecord[]>();
  for (const r of records) {
    const k = (r[key] ?? '—') as string;
    const arr = groups.get(k) ?? [];
    arr.push(r);
    groups.set(k, arr);
  }
  return [...groups.entries()].map(([k, rs]) => ({ key: k, totals: aggregateUsage(rs) }));
}
