// Run timeline grouping (UX3 §§15-16, W02/W06/W07). Pure module: a flat
// transcript turn list folds into one section per user-initiated run, so
// the transcript shows a single Thinking/Working status row per active
// conversation with honest, timestamp-derived spans. No timers, no text
// rewriting, no hidden entries — grouping only.

export interface TimelineTurn {
  readonly id: string;
  readonly role: 'user' | 'assistant' | 'status';
  readonly state: string;
  /** ISO event time; absent on turns created before timestamps existed. */
  readonly at?: string;
}

export type RunState = 'running' | 'completed' | 'stopped' | 'failed';

export interface RunSegment<E extends TimelineTurn = TimelineTurn> {
  /** The user turn that opened the run; null for leading history. */
  readonly userTurnId: string | null;
  readonly entries: readonly E[];
  readonly state: RunState;
  readonly startedAt: string | null;
  readonly endedAt: string | null;
  /** Honest span in ms, or null when timestamps are missing/unordered. */
  readonly durationMs: number | null;
}

function stateOf(last: TimelineTurn | undefined): RunState {
  if (last === undefined) return 'completed';
  if (last.state === 'failed') return 'failed';
  if (last.state === 'stopped') return 'stopped';
  if (last.state === 'running' || last.state === 'streaming') return 'running';
  return 'completed';
}

function durationMs(startedAt: string | null, endedAt: string | null): number | null {
  if (startedAt === null || endedAt === null) return null;
  const a = Date.parse(startedAt);
  const b = Date.parse(endedAt);
  if (!Number.isFinite(a) || !Number.isFinite(b) || b < a) return null;
  return b - a;
}

/**
 * Fold turns into run sections. Every user turn opens a segment; status
 * and assistant turns attach to the open segment; leading non-user turns
 * form a preamble. Terminal labels come from the last entry's real
 * state — never invented, never hidden.
 */
export function groupRunSegments<E extends TimelineTurn>(turns: readonly E[]): RunSegment<E>[] {
  const segments: RunSegment<E>[] = [];
  let current: E[] = [];
  let userTurnId: string | null = null;
  const flush = (): void => {
    if (current.length === 0 && userTurnId === null) return;
    const last = current[current.length - 1];
    const firstAt = current.find((e) => e.at !== undefined)?.at ?? null;
    const lastAt = [...current].reverse().find((e) => e.at !== undefined)?.at ?? null;
    const state = stateOf(last);
    segments.push({
      userTurnId,
      entries: current,
      state,
      startedAt: firstAt,
      endedAt: state === 'running' ? null : lastAt,
      durationMs: state === 'running' ? null : durationMs(firstAt, lastAt),
    });
  };
  for (const turn of turns) {
    if (turn.role === 'user') {
      flush();
      current = [turn];
      userTurnId = turn.id;
    } else if (current.length === 0 && userTurnId === null && segments.length === 0) {
      // Leading history before any user turn: one preamble segment.
      current = [turn];
    } else if (current.length === 0) {
      current = [turn];
      userTurnId = null;
    } else {
      current.push(turn);
    }
  }
  flush();
  return segments;
}

/**
 * Locale-neutral duration label for terminal spans ('12s', '3m 05s').
 * Returns null when the span is unknown — the UI then shows the bare
 * terminal label instead of a fabricated duration.
 */
export function formatRunDuration(durationMsValue: number | null): string | null {
  if (durationMsValue === null || !Number.isFinite(durationMsValue) || durationMsValue < 0) {
    return null;
  }
  const totalSeconds = Math.floor(durationMsValue / 1000);
  if (totalSeconds < 60) return `${totalSeconds}s`;
  const minutes = Math.floor(totalSeconds / 60);
  const seconds = totalSeconds % 60;
  return `${minutes}m ${String(seconds).padStart(2, '0')}s`;
}
