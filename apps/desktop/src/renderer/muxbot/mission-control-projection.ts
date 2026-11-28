// Read-only Mission Control projection. No bridge, clock, persistence or accounting writes.
import type { MuxBotActivityEvent, MuxBotAssignment, MuxBotDetail, MuxBotInvocation, MuxBotJob, MuxBotStepStatus, MuxUsageRecord } from '../../muxbot/contracts.js';
import { aggregateUsage, buildReplayDetail, replayCaption, replaySignalsAt, type LedgerContext } from './ledger.js';
import { characterPropsFor } from './companion-adapter.js';
import type { CharacterState } from './approved-v2/character-v2.mjs';
import { reconcileLegacySourceEvents } from '../../muxbot/source-events.js';

export type MissionFilter = 'all' | 'failures' | 'approvals' | 'handoffs' | 'active' | 'turns' | 'tools' | 'completed';
export const MISSION_PULSE_MS = 1400;
export const missionAction = (e: MuxBotActivityEvent): string => typeof e.payload.action === 'string' ? e.payload.action : '';
const str = (p: Record<string, unknown>, k: string): string | null => typeof p[k] === 'string' && p[k] !== '' ? p[k] as string : null;
const terminal = new Set(['completed', 'failed', 'cancelled', 'interrupted', 'outcome-unknown']);
export const missionIsActiveRun = (s: string): boolean => !terminal.has(s) && s !== 'draft';

export function missionEvents(events: readonly MuxBotActivityEvent[]): MuxBotActivityEvent[] {
  return [...new Map(events.map(e => [e.eventId, e])).values()].sort((a, b) => a.seq - b.seq || a.eventId.localeCompare(b.eventId));
}

/** Only semantic receipts settle steps; diagnostics and arbitrary invocation updates do not. */
function stepReceipt(e: MuxBotActivityEvent): MuxBotStepStatus | null {
  const a = missionAction(e);
  if (e.kind === 'capability' && a === 'capability-owner-yielded' && typeof e.payload.invocationId === 'string' && typeof e.payload.providerStopped === 'boolean') return 'completed';
  if ((e.kind === 'invocation' && ['settled', 'recovered'].includes(a)) || (e.kind === 'route' && a === 'step-recovered')) {
    const status = e.payload.status;
    if (status === 'completed' || status === 'failed' || status === 'cancelled' || status === 'skipped') return status;
  }
  if (e.kind === 'output' && a === 'result') {
    if (e.payload.resultVersion === 1 && ['completed', 'failed', 'cancelled'].includes(String(e.payload.status))) return e.payload.status as MuxBotStepStatus;
    return e.payload.stopped === true ? 'cancelled' : 'completed';
  }
  if (e.kind === 'error' && a === 'invocation-failed') return e.payload.code === 'cancelled' ? 'cancelled' : 'failed';
  if (e.kind === 'handoff') return 'completed';
  if (e.kind === 'jev' && ['coordinator-choice', 'dispatch-assignment', 'dispatch-fallback'].includes(a)) return 'completed';
  if (e.kind === 'route') {
    if (['dispatch-resolved', 'target-office-resolved', 'worker-resolved'].includes(a)) return 'completed';
    if (['participant-failed', 'synthesis-withheld'].includes(a)) return 'failed';
    if (['dependency-blocked', 'seat-vacated', 'bot-stopped', 'office-stopped'].includes(a)) return 'skipped';
  }
  return null;
}

export interface MissionEdge {
  readonly id: string;
  readonly from: string;
  readonly to: string;
  readonly events: readonly MuxBotActivityEvent[];
}
export interface MissionBot {
  readonly bot: MuxBotAssignment;
  readonly office: string | null;
  readonly state: CharacterState;
  readonly attention: boolean;
  readonly provider: string | null;
  readonly model: string | null;
  readonly lastTask: string | null;
  readonly lastAt: string | null;
  readonly turns: number;
  readonly tools: number | null;
  readonly approvals: number;
  readonly sent: number | null;
  readonly received: number | null;
  readonly latencyMs: number | null;
}

export interface MissionInput {
  readonly detail: MuxBotDetail;
  readonly job: MuxBotJob | null;
  readonly invocations: readonly MuxBotInvocation[];
  readonly events: readonly MuxBotActivityEvent[];
  readonly usage: readonly MuxUsageRecord[];
  /** Omit in live mode. Existing ReplaySession owns the cursor. */
  readonly cursor?: number;
  readonly projectEvents?: readonly MuxBotActivityEvent[];
}

export function projectMissionControl(input: MissionInput) {
  const { detail, job } = input;
  const replay = input.cursor !== undefined;
  const ordered = missionEvents(input.events.filter(e => job !== null && e.jobId === job.id));
  const all = replay && job ? reconcileLegacySourceEvents(job, input.invocations, ordered) : ordered;
  const events = replay ? all.slice(0, Math.max(0, input.cursor! + 1)) : all;
  const current = events.at(-1) ?? null;
  const steps = new Map<string, MuxBotStepStatus>();
  const started = new Set<string>();
  const ended = new Set<string>();
  const yieldedInvocations = new Set<string>();
  let recordedState: MuxBotJob['state'] = 'queued';
  let terminalAt: string | null = null;
  let handoffs = 0;
  let tools = 0;
  const series: { seq: number; handoffs: number; tools: number; completed: number }[] = [];
  const packetIds = new Set<string>();
  let planSeen = false;
  for (const e of events) {
    const a = missionAction(e);
    if (e.kind === 'job' && a === 'started' && !terminalAt) recordedState = 'running';
    if (e.kind === 'invocation' && a === 'started' && e.stepId) {
      started.add(e.stepId); steps.set(e.stepId, 'running');
      if (!terminalAt) recordedState = 'running';
    }
    if (e.kind === 'approval' && a === 'requested' && e.stepId) steps.set(e.stepId, 'waiting-approval');
    if (e.kind === 'tool' && e.stepId && !ended.has(e.stepId)) steps.set(e.stepId, 'running');
    if (e.kind === 'route' && a === 'user-choice-requested' && !terminalAt) recordedState = 'waiting-user';
    const receipt = stepReceipt(e);
    if (receipt && e.stepId) {
      steps.set(e.stepId, receipt); ended.add(e.stepId);
      if (e.kind === 'capability' && a === 'capability-owner-yielded') yieldedInvocations.add(String(e.payload.invocationId));
      if (!terminalAt) recordedState = 'running';
    }
    if (((e.kind === 'job' || (e.kind === 'error' && e.stepId === null)) && terminal.has(a)) && !terminalAt) {
      recordedState = a as MuxBotJob['state']; terminalAt = e.at;
    }
    if (e.kind === 'job' && ['paused', 'pause-requested', 'running', 'queued', 'cancelling'].includes(a) && !terminalAt) recordedState = a as MuxBotJob['state'];
    if (e.kind === 'handoff') handoffs++;
    if (e.kind === 'tool') tools++;
    if (e.kind === 'route' && a === 'dispatch-plan' && Array.isArray(e.payload.packets)) {
      planSeen = true;
      for (const p of e.payload.packets) if (p && typeof p === 'object' && typeof p.taskId === 'string') packetIds.add(p.taskId);
    }
    series.push({ seq: e.seq, handoffs, tools, completed: [...steps.values()].filter(s => s === 'completed').length });
  }
  if (!terminalAt && [...steps.values()].includes('waiting-approval')) recordedState = 'waiting-approval';

  // Immutable start identities are the historical truth, even after rename/removal/model switch.
  const bots = job ? Object.values(job.snapshot.bots).map(b => ({ ...b })) : detail.bots.map(b => ({ ...b }));
  const offices = job ? Object.values(job.snapshot.offices).map(o => ({ ...o })) : detail.offices.map(o => ({ ...o }));
  if (!replay) {
    for (const b of bots) {
      const live = detail.bots.find(x => x.id === b.id);
      if (live) { b.enabled = live.enabled; b.officeId = live.officeId; }
    }
    for (const o of offices) o.enabled = detail.offices.find(x => x.id === o.id)?.enabled ?? o.enabled;
  }
  if (job && replay && current) {
    for (const e of missionEvents(input.projectEvents ?? [])) {
      if (e.seq > current.seq || Date.parse(e.at) < Date.parse(job.createdAt)) continue;
      if (e.kind === 'project' && missionAction(e) === 'bot-moved') {
        const b = bots.find(b => b.id === e.botId);
        const to = str(e.payload, 'toOfficeId');
        if (b && to && offices.some(o => o.id === to)) b.officeId = to;
      }
    }
  }
  const base = job && replay ? buildReplayDetail(detail, job, input.invocations, all, input.cursor!) : null;
  const run = job === null ? null : !replay ? job : {
    ...base!.jobs[0], state: recordedState, finishedAt: terminalAt,
    route: base!.jobs[0].route.map(s => ({ ...s, status: steps.get(s.stepId) ?? 'pending' as MuxBotStepStatus })),
  };
  const invocations = job === null ? [] : !replay ? input.invocations.filter(i => i.jobId === job.id) : base!.invocations
    .filter(i => started.has(i.stepId))
    .map(i => {
      // Yield completes coordination even when the owner provider was stopped.
      // Keep the invocation outcome reconstructed from its own yield receipt.
      if (yieldedInvocations.has(i.id)) return i;
      const status = steps.get(i.stepId);
      return { ...i, status: status === 'waiting-approval' ? 'waiting-approval' as const : status === 'failed' ? 'failed' as const : status === 'cancelled' ? 'cancelled' as const : status === 'completed' ? 'completed' as const : 'running' as const,
        providerSessionId: ended.has(i.stepId) ? i.providerSessionId : null,
        providerRunId: ended.has(i.stepId) ? i.providerRunId : null,
        cancellationState: 'none' as const,
      };
    });
  const frame: MuxBotDetail = { ...detail, bots, offices, jobs: run ? [run] : [], invocations, events, links: [] };
  const ctx: LedgerContext = { bots, offices, jobs: run ? [run] : [], links: [] };
  const eventSteps = new Set(events.flatMap(e => e.stepId ? [e.stepId] : []));
  const participantIds = new Set<string>(events.flatMap(e => e.botId ? [e.botId] : []));
  for (const s of job?.route ?? []) if (s.botId && (!s.spliced || eventSteps.has(s.stepId))) participantIds.add(s.botId);
  if (!job) for (const b of bots) participantIds.add(b.id);
  const eligible = input.usage.filter(r => job !== null && r.jobId === job.id && r.projectId === detail.project.id && (!replay || (
    current !== null && Date.parse(r.timestamp) < Date.parse(current.at) && r.stepId !== null && ended.has(r.stepId)
  )));
  const usage = [...new Map(eligible.map(r => [r.dedupeKey, r])).values()];
  const edges = new Map<string, { id: string; from: string; to: string; events: MuxBotActivityEvent[] }>();
  for (const e of events) {
    if (e.kind !== 'handoff' && !(e.kind === 'route' && missionAction(e) === 'dispatch-resolved')) continue;
    const step = job?.route.find(s => s.stepId === e.stepId);
    let from = str(e.payload, 'fromOfficeId') ?? step?.fromOfficeId ?? null;
    let to = str(e.payload, 'toOfficeId') ?? step?.toOfficeId ?? null;
    if (missionAction(e) === 'dispatch-resolved') {
      to = str(e.payload, 'toOfficeId') ?? str(e.payload, 'officeId');
      // Office-layer events carry the recorded dispatch origin; legacy rows
      // fall back to the office's declared management parent.
      from = str(e.payload, 'fromOfficeId') ?? offices.find(o => o.id === to)?.parentManagementOfficeId ?? null;
    }
    if (!from || !to || from === to || !offices.some(o => o.id === from) || !offices.some(o => o.id === to)) continue;
    const id = `${from}→${to}`;
    const edge = edges.get(id) ?? { id, from, to, events: [] };
    edge.events.push(e); edges.set(id, edge);
  }
  const cards: MissionBot[] = bots.filter(b => participantIds.has(b.id)).map(bot => {
    const be = events.filter(e => e.botId === bot.id);
    const bi = invocations.filter(i => i.botId === bot.id).at(-1);
    const office = offices.find(o => o.id === bot.officeId);
    const props = characterPropsFor(frame, {}, bot, office);
    let state = props.state;
    if (run?.state === 'paused' || run?.state === 'pause-requested') state = 'paused';
    if (bi?.status === 'failed') state = 'error';
    if (bi?.status === 'cancelled') state = 'stopped';
    const last = be.at(-1);
    const lastStep = last?.stepId ? job?.route.find(s => s.stepId === last.stepId) : null;
    const bu = usage.filter(r => r.botId === bot.id).at(-1);
    return { bot, office: office?.name ?? null, state, attention: bi?.status === 'waiting-approval',
      provider: bu?.providerId ?? bi?.providerId ?? bot.providerLabel ?? bot.providerId,
      model: bu?.modelId ?? bot.modelLabel ?? bot.modelId,
      lastTask: lastStep?.packetTitle ?? lastStep?.stage ?? null, lastAt: last?.at ?? null,
      turns: be.filter(e => e.kind === 'invocation' && missionAction(e) === 'started').length,
      tools: be.some(e => e.kind === 'tool') ? be.filter(e => e.kind === 'tool').length : null,
      approvals: be.filter(e => e.kind === 'approval' && missionAction(e) === 'requested').length,
      // Office-level relays do not imply a bot-level sender/receiver.
      sent: events.some(e => str(e.payload, 'fromBotId') === bot.id) ? events.filter(e => e.kind === 'handoff' && str(e.payload, 'fromBotId') === bot.id).length : null,
      received: events.some(e => str(e.payload, 'toBotId') === bot.id) ? events.filter(e => e.kind === 'handoff' && str(e.payload, 'toBotId') === bot.id).length : null,
      latencyMs: bu?.latencyMs ?? null };
  });
  const activeBots = cards.filter(c => c.state === 'working' || c.state === 'waiting' || c.state === 'stopping');
  const endMs = Date.parse(replay ? terminalAt ?? current?.at ?? '' : job?.finishedAt ?? current?.at ?? job?.updatedAt ?? '');
  const startMs = Date.parse(job?.createdAt ?? '');
  const elapsedMs = Number.isFinite(endMs) && Number.isFinite(startMs) ? Math.max(0, endMs - startMs) : null;
  const statuses = replay ? [...steps.values()] : job?.route.map(s => s.status) ?? [];
  return { replay, job: run, frame, ctx, events, current, cards, activeBots, edges: [...edges.values()] as MissionEdge[], usage, totals: aggregateUsage(usage), series,
    signals: replaySignalsAt(events, events.length - 1), elapsedMs,
    summary: { active: activeBots.length, standby: cards.filter(c => c.state === 'standby' || c.state === 'ready').length,
      completed: statuses.filter(s => s === 'completed').length, failed: statuses.filter(s => s === 'failed').length,
      approvals: events.filter(e => e.kind === 'approval' && missionAction(e) === 'requested').length, handoffs,
      turns: events.filter(e => e.kind === 'invocation' && missionAction(e) === 'started' && job?.snapshot.bots[e.botId ?? '']?.engineKind === 'provider').length,
      tools: tools || null, packets: planSeen ? packetIds.size : null,
    },
  };
}
export type MissionControlProjection = ReturnType<typeof projectMissionControl>;

export function missionCaption(e: MuxBotActivityEvent, p: MissionControlProjection): string {
  const edge = p.edges.find(edge => edge.events.some(x => x.eventId === e.eventId));
  if (edge) return `${p.frame.offices.find(o => o.id === edge.from)?.name ?? 'Office'} → ${p.frame.offices.find(o => o.id === edge.to)?.name ?? 'Office'} · ${str(e.payload, 'packetTitle') ?? str(e.payload, 'stage') ?? 'handoff'}`;
  if (e.kind === 'jev' && missionAction(e) === 'coordinator-choice') {
    const choice = str(e.payload, 'choice');
    return `Coordinator chose ${p.frame.bots.find(b => b.id === choice)?.name ?? p.frame.offices.find(o => o.id === choice)?.name ?? 'a route'}`;
  }
  return replayCaption(e, p.ctx);
}

export function filterMissionEvents(p: MissionControlProjection, filter: MissionFilter, botId: string | null, officeId: string | null) {
  return p.events.filter(e => {
    if (botId && e.botId !== botId && str(e.payload, 'fromBotId') !== botId && str(e.payload, 'toBotId') !== botId) return false;
    if (officeId && p.job?.snapshot.bots[e.botId ?? '']?.officeId !== officeId && !p.edges.some(x => (x.from === officeId || x.to === officeId) && x.events.some(x => x.eventId === e.eventId))) return false;
    switch (filter) {
      case 'failures': return e.kind === 'error' || stepReceipt(e) === 'failed';
      case 'approvals': return e.kind === 'approval';
      case 'handoffs': return e.kind === 'handoff' || (e.kind === 'route' && missionAction(e) === 'dispatch-resolved');
      case 'turns': return e.kind === 'invocation';
      case 'tools': return e.kind === 'tool';
      case 'completed': return stepReceipt(e) === 'completed';
      case 'active': return p.activeBots.some(c => c.bot.id === e.botId);
      default: return true;
    }
  });
}

/** Stable fixed grid keyed by immutable office order; cursor/edges never move nodes. */
export function missionGraphLayout(p: MissionControlProjection) {
  const cols = Math.max(1, Math.min(3, p.frame.offices.length - 1));
  return p.frame.offices.map((o, i) => ({ id: o.id, name: o.name,
    x: i === 0 ? 330 : 330 + ((i - 1) % cols - (cols - 1) / 2) * 240,
    y: i === 0 ? 40 : 145 + Math.floor((i - 1) / cols) * 100,
  }));
}
