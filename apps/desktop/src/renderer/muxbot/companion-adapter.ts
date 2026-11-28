// Approved-V2 adapter: the ONE projection from current MuxBot source types
// into the supplied kit's CharacterProps + scoped PublicOutputRows. Consumes
// only already-redacted Host data the existing Output panel renders —
// invocation tool receipts, the live assistant delta stream, result text and
// failure codes. No model calls, no new channels, no synthetic rows.

import type {
  MuxBotAssignment,
  MuxBotDetail,
  MuxBotInvocation,
  MuxBotJob,
  MuxBotJobState,
  MuxBotOffice,
} from '../../muxbot/contracts.js';
import { defaultRoleFor, suggestedWorkerLabel } from '../../muxbot/contracts.js';
import type { CharacterProps, CharacterState, OutputScope, PublicOutputRow } from './approved-v2/character-v2.mjs';

/** V2 station artwork proportions (viewBox 0 0 520 440). */
export const STATION_ASPECT = 440 / 520;

/** Reserve the kit's identity row (name · role · office · status) under the
 * artwork. The leaf compacts it automatically below 320px host width. */
export const STATION_LABEL_H = 50;

/** Center of the character's seat inside the artwork (fraction of the full
 * station block incl. label) — used to position empty-seat affordances. */
const SEAT_CENTER = 0.42;

const ACTIVE_JOB: ReadonlySet<MuxBotJobState> = new Set([
  'queued',
  'running',
  'waiting-approval',
  'waiting-user',
  'pause-requested',
  'paused',
  'cancelling',
]);

const ACTIVE_INV: ReadonlySet<string> = new Set(['queued', 'running', 'waiting-approval']);

export { SEAT_CENTER };

// ── Seat anchors (normalized room math, presentation-only) ─────────────────

export interface SeatAnchor {
  readonly slot: string;
  readonly x: number;
  readonly y: number;
  readonly width: number;
}

/** Slot anchors inside one office floor, as normalized fractions. The same
 * layout the office furniture geometry already assumes. */
function roomAnchors(kind: 'management' | 'work', width: number, height: number): readonly SeatAnchor[] {
  if (!Number.isFinite(width) || !Number.isFinite(height) || width < 320 || height < 280) throw new Error('ROOM_GEOMETRY_INVALID');
  const w = Math.min(width * 0.245, height * 0.31);
  const at = (slot: string, x: number, y: number): SeatAnchor => ({ slot, x: x * width - w / 2, y: y * height - w * SEAT_CENTER, width: w });
  return kind === 'management'
    ? [
        at('manager', 0.48, 0.21), at('meeting-1', 0.29, 0.45), at('meeting-2', 0.68, 0.45),
        at('meeting-3', 0.23, 0.70), at('meeting-4', 0.75, 0.70), at('meeting-5', 0.49, 0.84), at('coordinator', 0.84, 0.21),
      ]
    : [
        at('supervisor', 0.49, 0.20), at('coordinator', 0.83, 0.20),
        at('worker-1', 0.18, 0.49), at('worker-2', 0.49, 0.49), at('worker-3', 0.80, 0.49),
        at('worker-4', 0.18, 0.80), at('worker-5', 0.49, 0.80), at('worker-6', 0.80, 0.80),
      ];
}

/** Station anchors for one office, in floor coordinates (below the header
 * strip). Normalized math applied to the live footprint — never a saved
 * position rewrite. */
export function stationAnchors(officeType: 'management' | 'work', floorW: number, floorH: number): Readonly<Record<string, SeatAnchor>> {
  const anchors = roomAnchors(officeType, floorW, floorH);
  const map: Record<string, SeatAnchor> = {};
  for (const a of anchors) map[a.slot] = a;
  return map;
}

// ── Current work truth ─────────────────────────────────────────────────────

/** The active job that actually involves this bot (a route step in its
 * office or aimed at the bot), newest first. A stale history item is never
 * promoted to current runtime. */
function currentJobFor(detail: MuxBotDetail, bot: MuxBotAssignment): MuxBotJob | undefined {
  return [...detail.jobs]
    .sort((a, b) => b.createdAt.localeCompare(a.createdAt))
    .find(
      (j) =>
        ACTIVE_JOB.has(j.state) &&
        j.route.some((s) => s.botId === bot.id || s.officeId === bot.officeId),
    );
}

/** The bot's current invocation inside its current job: the job's active
 * invocation when it belongs to this bot, else the bot's latest invocation
 * in that job (persisted order). */
function currentInvocationFor(detail: MuxBotDetail, bot: MuxBotAssignment, job: MuxBotJob | undefined): MuxBotInvocation | undefined {
  if (!job) return undefined;
  const active = job.activeInvocationId ? detail.invocations.find((i) => i.id === job.activeInvocationId) : undefined;
  if (active && active.botId === bot.id) return active;
  return [...detail.invocations].reverse().find((i) => i.jobId === job.id && i.botId === bot.id);
}

/** Deterministic per-invocation generation: its position in the persisted
 * project invocation order (unique, stable within a session). */
function invocationGeneration(detail: MuxBotDetail, invocationId: string): number {
  return detail.invocations.findIndex((i) => i.id === invocationId);
}

/** Current Host truth → the kit's approved visual states.
 * stopping: disable/cancel requested while work is still in flight.
 * stopped: bot disabled, nothing in flight. paused: office stopped.
 * standby: enabled and powered but no turn in flight — the robot sleeps
 * (closed eyes, dark laptop, pearl body), ready for future work. An
 * enabled bot only wakes for a real queued/running/waiting invocation —
 * or while its coordinator decision step is live. */
function characterStateFor(
  bot: MuxBotAssignment,
  office: MuxBotOffice | undefined,
  jobState: MuxBotJobState | undefined,
  inv: MuxBotInvocation | undefined,
  deciding: boolean,
): CharacterState {
  const inFlight = inv !== undefined && ACTIVE_INV.has(inv.status);
  const invCancelling = inv !== undefined && inv.cancellationState === 'requested' && inFlight;
  // Cancellation/disable requests are honest 'stopping' only while work is
  // actually in flight — a settled disable is 'stopped'/'paused'.
  if (invCancelling || (jobState === 'cancelling' && inFlight)) return 'stopping';
  if ((!bot.enabled || !(office?.enabled ?? true)) && inFlight) return 'stopping';
  if (!bot.enabled) return 'stopped';
  if (!(office?.enabled ?? true)) return 'paused';
  // A coordinator seat (Jev / decision service) has no chat invocation —
  // its live route step is the only honest wake signal.
  if (deciding) return 'working';
  if (jobState === 'cancelling') return 'stopping';
  if (inv === undefined) return 'standby';
  switch (inv.status) {
    case 'running': return 'working';
    case 'queued':
    case 'waiting-approval': return 'waiting';
    case 'failed': return 'error';
    // completed/cancelled: the turn is over — the enabled bot returns to
    // standby automatically; recorded output stays readable as history.
    default: return 'standby';
  }
}

type RowKind = PublicOutputRow['kind'];
const KIND_MAP: Record<string, RowKind> = {
  command: 'tool-result',
  stdout: 'stdout',
  stderr: 'stderr',
  progress: 'assistant-text',
  final: 'assistant-text',
};

/** Scoped public output rows for the bubble — the same fields the Output
 * panel already displays, mapped to the kit's PublicOutputRow contract.
 * `renderSafe` is asserted HERE, after picking only allowed fields (the
 * renderer never trusts a payload flag). */
export function scopedPublicRows(detail: MuxBotDetail, deltas: Readonly<Record<string, string>>, inv: MuxBotInvocation, scope: OutputScope): PublicOutputRow[] {
  const rows: PublicOutputRow[] = [];
  let seq = 0;
  const push = (kind: string, text: string | null | undefined) => {
    if (typeof text !== 'string' || text.trim() === '') return;
    const mapped = KIND_MAP[kind];
    if (!mapped) return;
    rows.push({ id: `${inv.id}:${seq++}`, scope: { ...scope }, kind: mapped, text, renderSafe: true });
  };
  for (const r of inv.toolReceipts) {
    push('command', r.command ?? (r.title ? `${r.title}` : undefined));
    push('stdout', r.stdout);
    push('stderr', r.stderr);
    if (!r.stdout && !r.stderr) push('stdout', r.output);
  }
  // Live assistant stream (bounded public text, accumulated in state.deltas).
  push('progress', deltas[inv.id]);
  // Final assistant text is a public result, not a stream replay.
  push('final', inv.resultText);
  if (!inv.resultText && inv.status === 'failed' && inv.failureCode) {
    push('stderr', `task failed: ${inv.failureCode}`);
  }
  return rows;
}

export interface CharacterFrameOptions {
  readonly layout?: 'station' | 'portrait';
  readonly active?: boolean;
  /** Replay/one-shot outcome glyph (✓/×) keyed to the event that produced it. */
  readonly feedback?: CharacterProps['feedback'];
}

/** The one projection: current Host truth → supplied-kit CharacterProps.
 * Callback props (onOpenFullOutput/getViewport/overlayRoot) are wired by the
 * mount sites, which own the app's real output navigation and viewport. */
export function characterPropsFor(
  detail: MuxBotDetail,
  deltas: Readonly<Record<string, string>>,
  bot: MuxBotAssignment,
  office: MuxBotOffice | undefined,
  opts: CharacterFrameOptions = {},
): CharacterProps {
  const job = currentJobFor(detail, bot);
  const inv = currentInvocationFor(detail, bot, job);
  // Coordinator seats never own an invocation — a live jev-choice step
  // carrying this bot is the seat's real "routing" moment.
  const deciding =
    job !== undefined &&
    job.route.some((s) => s.kind === 'jev-choice' && s.botId === bot.id && s.status === 'running');
  const generation = inv ? invocationGeneration(detail, inv.id) : -1;
  const scope: OutputScope | undefined =
    inv && generation >= 0
      ? { projectId: detail.project.id, jobId: inv.jobId, botId: bot.id, invocationId: inv.id, generation }
      : undefined;
  return {
    name: bot.name,
    roleLabel: bot.tradingRole && bot.specialization ? bot.specialization : bot.slotKey.startsWith('worker-') ? suggestedWorkerLabel(office?.workflowProfile, bot.slotKey) : defaultRoleFor(bot.slotKey),
    ...(office?.name ? { officeLabel: office.name } : {}),
    state: characterStateFor(bot, office, job?.state, inv, deciding),
    // '?' face while a real approval is unanswered — live and replay frames
    // both surface waiting-approval through the same invocation status.
    ...(inv?.status === 'waiting-approval' ? { attention: true } : {}),
    ...(opts.active !== undefined ? { active: opts.active } : {}),
    ...(opts.feedback !== undefined ? { feedback: opts.feedback } : {}),
    ...(opts.layout !== undefined ? { layout: opts.layout } : {}),
    ...(scope && inv ? { scope, outputRows: scopedPublicRows(detail, deltas, inv, scope) } : {}),
  };
}
