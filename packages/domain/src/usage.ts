// Account-allowance normalization + read scheduler policy (UX3 sections 20-21).
// Pure module (no DOM, no Node, no timers of its own): the Electron main
// process owns the actual reader child; this file owns the math and the
// single-owner scheduling policy so both are unit-testable with fake time.
//
// Scope: SUBSCRIPTION ALLOWANCE windows (current/weekly) only. Session
// token counters and context occupancy are separate concepts owned by
// host-service/msp-client and must never be fed into this normalizer.

/** Fresh reading TTL: 120s (section 20). */
export const USAGE_FRESH_TTL_MS = 120_000;
/** Stale display permitted up to 30min with explicit age (section 20). */
export const USAGE_STALE_MAX_MS = 30 * 60_000;
/** Menu/Usage open serves cache; refreshes when older than 30s (21). */
export const USAGE_MENU_REFRESH_AFTER_MS = 30_000;
/** Minimum spacing between read starts, except first auth (21). */
export const USAGE_MIN_SPACING_MS = 15_000;
/** Periodic cadence while visible or a task is active (21). */
export const USAGE_PERIODIC_MS = 120_000;
/** Post-turn coalescing delay: one refresh after terminal event (21). */
export const USAGE_POST_TURN_DELAY_MS = 750;
/** Failure backoff ladder with cap (21). */
export const USAGE_BACKOFF_MS = [240_000, 480_000, 960_000] as const;
/** Hard reader deadline (21). The reader child is killed past this. */
export const USAGE_READ_TIMEOUT_MS = 15_000;
/** Bounded sanitized reader output (21). Oversized output is rejected. */
export const USAGE_MAX_OUTPUT_BYTES = 256 * 1024;

/** Provenance of one normalized snapshot (section 20). */
export type UsageSourceKind = 'sdk-control' | 'official-cli' | 'verified-tui-read';

export type UsageWindowId = 'current' | 'weekly';

/**
 * Raw per-window source metric. Exactly one convention per reading, as the
 * source documents it — never two, never guessed.
 */
export type RawWindowInput =
  | { readonly convention: 'usedPercent'; readonly value: unknown }
  | { readonly convention: 'remainingPercent'; readonly value: unknown }
  | {
    readonly convention: 'counts';
    readonly used: unknown;
    readonly limit: unknown;
    /** True only when the documented source permits overage. */
    readonly allowsOverage?: boolean;
  }
  | { readonly convention: 'unlimited' }
  | { readonly convention: 'missing'; readonly reason: string };

/**
 * Normalized per-window result. `known` carries full float precision —
 * display formatting (never the normalizer) decides decimals, and must
 * never round 0.4% up to 1% or 99.6% to 100%.
 */
export type NormalizedWindow =
  | { readonly state: 'known'; readonly remainingPercent: number }
  | { readonly state: 'unknown'; readonly reason: string }
  | { readonly state: 'unlimited' };

function isFiniteNumber(v: unknown): v is number {
  return typeof v === 'number' && Number.isFinite(v);
}

/** Normalize one allowance window per section 20 math rules. */
export function normalizeUsageWindow(input: RawWindowInput): NormalizedWindow {
  switch (input.convention) {
    case 'usedPercent': {
      const u = input.value;
      if (u === null || u === undefined) return { state: 'unknown', reason: 'missing usedPercent' };
      if (!isFiniteNumber(u)) return { state: 'unknown', reason: 'non-numeric usedPercent' };
      if (u < 0 || u > 100) return { state: 'unknown', reason: `out-of-range usedPercent ${u}` };
      return { state: 'known', remainingPercent: 100 - u };
    }
    case 'remainingPercent': {
      const r = input.value;
      if (r === null || r === undefined) return { state: 'unknown', reason: 'missing remainingPercent' };
      if (!isFiniteNumber(r)) return { state: 'unknown', reason: 'non-numeric remainingPercent' };
      if (r < 0 || r > 100) return { state: 'unknown', reason: `out-of-range remainingPercent ${r}` };
      return { state: 'known', remainingPercent: r };
    }
    case 'counts': {
      const { used, limit } = input;
      if (used === null || used === undefined || limit === null || limit === undefined) {
        return { state: 'unknown', reason: 'missing counts used/limit' };
      }
      if (!isFiniteNumber(used) || !isFiniteNumber(limit)) {
        return { state: 'unknown', reason: 'non-numeric counts used/limit' };
      }
      if (used < 0 || limit < 0) return { state: 'unknown', reason: 'negative counts used/limit' };
      // limit=0 does not mean unused; unlimited is its own convention.
      if (limit === 0) return { state: 'unknown', reason: 'limit 0 is not unused (use unlimited when the source says so)' };
      if (used <= limit) return { state: 'known', remainingPercent: 100 * (1 - used / limit) };
      if (input.allowsOverage === true) return { state: 'known', remainingPercent: 0 };
      return { state: 'unknown', reason: 'over-limit without documented overage' };
    }
    case 'unlimited':
      return { state: 'unlimited' };
    case 'missing':
      return { state: 'unknown', reason: input.reason };
  }
}

// ── Freshness (section 20: fresh 120s, stale to 30min with age, then unknown) ──

export type WindowFreshness =
  | { readonly status: 'fresh' }
  | { readonly status: 'stale'; readonly ageMs: number }
  | { readonly status: 'expired' }
  | { readonly status: 'none' };

/** Classify one window's reading age. Never invents a refill. */
export function windowFreshness(lastObservedAt: number | null, now: number): WindowFreshness {
  if (lastObservedAt === null) return { status: 'none' };
  const age = now - lastObservedAt;
  if (age <= USAGE_FRESH_TTL_MS) return { status: 'fresh' };
  if (age <= USAGE_STALE_MAX_MS) return { status: 'stale', ageMs: age };
  return { status: 'expired' };
}

// ── Scheduler policy: one owner per account/runtime target (section 21) ───────

export type SchedulerTrigger =
  | 'auth-ready'
  | 'menu-open'
  | 'usage-open'
  | 'turn-terminal'
  | 'turn-terminal-due'
  | 'periodic'
  | 'manual'
  | 'refocus';

export interface SchedulerState {
  readonly lastStartAt: number | null;
  readonly inFlight: boolean;
  readonly consecutiveErrors: number;
  readonly backoffUntil: number | null;
  readonly pendingTurnCoalesceAt: number | null;
  readonly firstAuthDone: boolean;
  /** Minimized/hidden AND idle: periodic reads pause (refocus refreshes if stale). */
  readonly hidden: boolean;
  /** An approved long task is active: periodic reads continue while hidden. */
  readonly taskActive: boolean;
  readonly online: boolean;
  readonly authed: boolean;
  readonly lastKnownAt: number | null;
  /** Opaque auth generation: change invalidates cache + in-flight application. */
  readonly authGeneration: number;
}

export function createSchedulerState(init?: Partial<SchedulerState>): SchedulerState {
  return {
    lastStartAt: null,
    inFlight: false,
    consecutiveErrors: 0,
    backoffUntil: null,
    pendingTurnCoalesceAt: null,
    firstAuthDone: false,
    hidden: false,
    taskActive: false,
    online: true,
    authed: true,
    lastKnownAt: null,
    authGeneration: 0,
    ...init,
  };
}

export type ScheduleDecision =
  | { readonly start: true }
  | { readonly start: false; readonly reason: string; readonly retryAt?: number };

function spaced(state: SchedulerState, now: number): number | null {
  if (state.lastStartAt === null) return null;
  const wait = USAGE_MIN_SPACING_MS - (now - state.lastStartAt);
  return wait > 0 ? state.lastStartAt + USAGE_MIN_SPACING_MS : null;
}

/**
 * Pure policy gate. Returns start=true only when a read may begin now.
 * `turn-terminal` never starts immediately: it arms one trailing refresh
 * after USAGE_POST_TURN_DELAY_MS (see `pollCoalesce`). No timers, no I/O.
 */
export function shouldStart(
  state: SchedulerState,
  trigger: SchedulerTrigger,
  now: number,
): ScheduleDecision {
  if (!state.authed) return { start: false, reason: 'signed-out' };
  if (!state.online) return { start: false, reason: 'offline' };
  if (state.backoffUntil !== null && now < state.backoffUntil) {
    return { start: false, reason: 'backing-off', retryAt: state.backoffUntil };
  }
  if (trigger === 'turn-terminal') {
    return { start: false, reason: 'coalesced-750ms' };
  }
  if (state.inFlight) return { start: false, reason: 'deduplicated-in-flight' };
  if (trigger === 'auth-ready' && !state.firstAuthDone) return { start: true };
  if (trigger === 'periodic' && state.hidden && !state.taskActive) {
    return { start: false, reason: 'paused-while-hidden-idle' };
  }
  if (trigger === 'periodic' && state.lastStartAt !== null &&
    now - state.lastStartAt < USAGE_PERIODIC_MS) {
    return { start: false, reason: 'periodic-cadence', retryAt: state.lastStartAt + USAGE_PERIODIC_MS };
  }
  if ((trigger === 'menu-open' || trigger === 'usage-open' || trigger === 'refocus') &&
    state.lastKnownAt !== null && now - state.lastKnownAt <= USAGE_MENU_REFRESH_AFTER_MS) {
    return { start: false, reason: 'cache-fresh' };
  }
  const waitUntil = spaced(state, now);
  if (waitUntil !== null) return { start: false, reason: 'min-spacing', retryAt: waitUntil };
  return { start: true };
}

/** Record a read start. `turn-terminal` arms the coalesced trailing refresh. */
export function onTrigger(state: SchedulerState, trigger: SchedulerTrigger, now: number): SchedulerState {
  if (trigger === 'turn-terminal') {
    return { ...state, pendingTurnCoalesceAt: now + USAGE_POST_TURN_DELAY_MS };
  }
  return state;
}

/** Mark the reader child started (the only in-flight read). */
export function onReadStarted(state: SchedulerState, now: number, trigger: SchedulerTrigger): SchedulerState {
  return {
    ...state,
    inFlight: true,
    lastStartAt: now,
    pendingTurnCoalesceAt: trigger === 'turn-terminal-due' ? null : state.pendingTurnCoalesceAt,
    firstAuthDone: state.firstAuthDone || trigger === 'auth-ready',
  };
}

/**
 * Settle a finished read. Success clears backoff and stamps the reading;
 * failure applies the 240/480/960s ladder (capped) and honors an official
 * retry-after when supplied (max wins). Never touches auth/host ownership.
 */
export function onReadFinished(
  state: SchedulerState,
  now: number,
  ok: boolean,
  retryAfterMs?: number,
): SchedulerState {
  if (ok) {
    return { ...state, inFlight: false, consecutiveErrors: 0, backoffUntil: null, lastKnownAt: now };
  }
  const errors = state.consecutiveErrors + 1;
  const ladder = USAGE_BACKOFF_MS[Math.min(errors - 1, USAGE_BACKOFF_MS.length - 1)] ??
    USAGE_BACKOFF_MS[USAGE_BACKOFF_MS.length - 1] as number;
  const wait = Math.max(ladder, retryAfterMs ?? 0);
  return { ...state, inFlight: false, consecutiveErrors: errors, backoffUntil: now + wait };
}

/** True when a coalesced post-turn refresh is due (caller re-runs shouldStart). */
export function coalesceDue(state: SchedulerState, now: number): boolean {
  return state.pendingTurnCoalesceAt !== null && now >= state.pendingTurnCoalesceAt;
}

/**
 * Sleep/resume or visibility change: cancel stale trailing timers, never
 * replay missed intervals. The caller schedules at most one fresh check
 * (via `refocus`) afterwards.
 */
export function onWake(state: SchedulerState): SchedulerState {
  return { ...state, pendingTurnCoalesceAt: null };
}

/**
 * Auth generation change (logout/switch while a read is in flight): drop
 * the cache and any pending trailing refresh. The caller must also discard
 * the late reader result (U12) — this state makes that the default.
 */
export function onAuthGenerationChanged(state: SchedulerState, generation: number): SchedulerState {
  if (generation === state.authGeneration) return state;
  return {
    ...state,
    authGeneration: generation,
    lastKnownAt: null,
    pendingTurnCoalesceAt: null,
    inFlight: false,
    consecutiveErrors: 0,
    backoffUntil: null,
  };
}
