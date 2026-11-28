// Studio Replay (final pass §09-10): an event-sourced, renderer-only replay
// of a finished/active run. Pure derivation from durable ActivityEvents —
// it never calls a model, a tool, Jev, or any mutation. The scene renders a
// transformed detail (buildReplayDetail) and pulses derived at the cursor.

import * as React from 'react';
import type { MuxBotActivityEvent, MuxBotInvocation, MuxBotJob } from '../../muxbot/contracts.js';
import { reconcileLegacySourceEvents } from '../../muxbot/source-events.js';
import { coalesceMarkers, replayCaption, replayMarkers, type LedgerContext, type MarkerKind } from './ledger.js';

export type ReplaySpeed = 0.5 | 1 | 2 | 5 | 'instant';
export const REPLAY_SPEEDS: readonly { readonly id: ReplaySpeed; readonly label: string }[] = [
  { id: 0.5, label: '0.5×' },
  { id: 1, label: '1×' },
  { id: 2, label: '2×' },
  { id: 5, label: '5×' },
  { id: 'instant', label: 'Instant' },
];

export interface ReplaySession {
  readonly jobId: string;
  readonly job: MuxBotJob;
  readonly invocations: readonly MuxBotInvocation[];
  readonly events: readonly MuxBotActivityEvent[];
  readonly startedAtMs: number;
  readonly endedAtMs: number;
}

export function makeSession(
  job: MuxBotJob,
  invocations: readonly MuxBotInvocation[],
  events: readonly MuxBotActivityEvent[],
): ReplaySession | null {
  if (events.length === 0) return null;
  return {
    jobId: job.id,
    job,
    invocations,
    events: reconcileLegacySourceEvents(job, invocations, events),
    startedAtMs: Date.parse(events[0].at),
    endedAtMs: Date.parse(events[events.length - 1].at),
  };
}

/** cursor → event index: last event at-or-before cursorMs. */
export function cursorToIndex(events: readonly MuxBotActivityEvent[], cursorMs: number): number {
  let idx = -1;
  for (let i = 0; i < events.length; i++) {
    if (Date.parse(events[i].at) <= cursorMs) idx = i;
    else break;
  }
  return idx;
}

const MARKER_LABEL: Record<MarkerKind, string> = {
  start: 'Task start',
  handoff: 'Handoff',
  model: 'Model',
  approval: 'Approval',
  error: 'Error',
  result: 'Result',
  done: 'Complete',
};

export function ReplayBar({
  session,
  ctx,
  cursorIdx,
  playing,
  speed,
  errorsOnly,
  onSeek,
  onTogglePlay,
  onRestart,
  onPrev,
  onNext,
  onSpeed,
  onErrorsOnly,
  onJumpError,
  onExit,
}: {
  readonly session: ReplaySession;
  /** Durable name context for human-readable captions (§E5). */
  readonly ctx: LedgerContext;
  /** Exact event index (F07) — timestamps are display/seek metadata only. */
  readonly cursorIdx: number;
  readonly playing: boolean;
  readonly speed: ReplaySpeed;
  readonly errorsOnly: boolean;
  /** Seek resolves a millisecond position to the exact event index
   * (last event at-or-before — deterministic). */
  readonly onSeek: (index: number) => void;
  readonly onTogglePlay: () => void;
  readonly onRestart: () => void;
  readonly onPrev: () => void;
  readonly onNext: () => void;
  readonly onSpeed: (s: ReplaySpeed) => void;
  readonly onErrorsOnly: () => void;
  readonly onJumpError: (index: number) => void;
  readonly onExit: () => void;
}): JSX.Element {
  const events = session.events;
  const markers = React.useMemo(() => replayMarkers(events), [events]);
  // F10: bounded timeline DOM — dense runs coalesce to ≤96 cells.
  const shownMarkers = React.useMemo(
    () => coalesceMarkers(errorsOnly ? markers.filter((m) => m.kind === 'error' || m.kind === 'handoff') : markers),
    [markers, errorsOnly],
  );
  const errorIdx = markers.filter((m) => m.kind === 'error').map((m) => m.index);
  const span = Math.max(1, session.endedAtMs - session.startedAtMs);
  const cursorMs = cursorIdx >= 0 && cursorIdx < events.length ? Date.parse(events[cursorIdx].at) : session.startedAtMs;
  const pct = Math.min(100, Math.max(0, ((cursorMs - session.startedAtMs) / span) * 100));
  const current = cursorIdx >= 0 && cursorIdx < events.length ? events[cursorIdx] : null;
  return (
    <div className="mb-replay" role="region" aria-label="Studio replay">
      <div className="mb-replay-head">
        <span className="mb-replay-badge">REPLAY</span>
        <span className="mb-replay-name" title={session.job.objective}>
          {session.job.objective.slice(0, 120)}
        </span>
        <span className="muted small">{new Date(session.startedAtMs).toLocaleString()}</span>
        <span className="mb-replay-spacer" />
        <span className="muted small">
          {cursorIdx + 1}/{events.length}
        </span>
        <button type="button" className="btn" onClick={onExit}>
          Exit replay
        </button>
      </div>
      <div className="mb-replay-controls">
        <button type="button" className="btn" onClick={onRestart} title="Restart from first event">
          ⏮
        </button>
        <button type="button" className="btn" onClick={onPrev} title="Previous event" disabled={cursorIdx <= 0}>
          ‹
        </button>
        <button type="button" className="btn mb-replay-play" onClick={onTogglePlay}>
          {playing ? 'Pause' : 'Play'}
        </button>
        <button type="button" className="btn" onClick={onNext} title="Next event" disabled={cursorIdx >= events.length - 1}>
          ›
        </button>
        <div className="mb-replay-speeds" role="group" aria-label="Replay speed">
          {REPLAY_SPEEDS.map((s) => (
            <button
              key={s.id}
              type="button"
              className={`mb-chip${speed === s.id ? ' active' : ''}`}
              aria-pressed={speed === s.id}
              onClick={() => onSpeed(s.id)}
            >
              {s.label}
            </button>
          ))}
        </div>
        <button
          type="button"
          className={`btn${errorsOnly ? ' active' : ''}`}
          aria-pressed={errorsOnly}
          onClick={onErrorsOnly}
          title="Show only errors and handoffs on the timeline"
        >
          Errors/handoffs
        </button>
        <button
          type="button"
          className="btn"
          disabled={errorIdx.length === 0}
          title={errorIdx.length === 0 ? 'No errors' : 'Jump to first error'}
          onClick={() => {
            const next = errorIdx.find((i) => i > cursorIdx) ?? errorIdx[0];
            if (next !== undefined) onJumpError(next);
          }}
        >
          {errorIdx.length === 0 ? 'No errors' : 'Jump to error'}
        </button>
      </div>
      <div className="mb-replay-track" role="group" aria-label="Replay timeline">
        <input
          type="range"
          className="mb-replay-scrub"
          min={0}
          max={1000}
          value={Math.round(pct * 10)}
          aria-label="Seek"
          onChange={(e) => onSeek(cursorToIndex(events, session.startedAtMs + (Number(e.target.value) / 1000) * span))}
        />
        <div className="mb-replay-marks" aria-hidden="true">
          {shownMarkers.map((m) => (
            <span
              key={m.eventId}
              className={`mb-replay-mark mb-replay-mark-${m.kind}${m.lastIndex <= cursorIdx ? ' past' : ''}`}
              style={{ left: `${(Date.parse(events[m.index].at) - session.startedAtMs) / span * 100}%` }}
              title={
                m.count > 1
                  ? `${MARKER_LABEL[m.kind]} ×${m.count}`
                  : `${MARKER_LABEL[m.kind]} — ${replayCaption(events[m.index], ctx)}`
              }
            />
          ))}
        </div>
      </div>
      {current !== null ? (
        <div className="mb-replay-current small" aria-live="polite">
          <span className="mb-replay-now">{replayCaption(current, ctx)}</span>
          <span className="muted">
            {' '}
            · {new Date(current.at).toLocaleTimeString()} · event {cursorIdx + 1} of {events.length}
          </span>
        </div>
      ) : (
        <div className="mb-replay-current muted small">Before first event — press Play or Next.</div>
      )}
    </div>
  );
}
