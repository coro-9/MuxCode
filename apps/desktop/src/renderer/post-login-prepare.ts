// Post-login host preparation trigger (AUTH_C repair).
//
// Proven defect: the official `muse login` device flow can complete
// successfully (exit 0, lastProven persisted) while the Muse host was never
// prepared, so resolveLaunchAuthState keeps reporting runtime-preparing and
// the app behaves as not authenticated.
//
// Repair rule: after a PROVEN login success, trigger the EXISTING runtime
// preparation path (`runtime:repair` IPC -> resolveNativeMuseTarget + host.start).
// This module owns only the trigger decision and terminal-event routing; it
// never discovers distros/binaries, never spawns, never touches credentials
// or auth-state, and never marks anyone authenticated. Host readiness stays
// reported truthfully by the existing resolveLaunchAuthState gate.
//
// Duplicate-host protection: a live host (ready), an in-flight preparation
// (starting), or a live-but-impaired host (degraded, reserved state) is never
// replaced from the login path — the existing preparation runs only when no
// host exists to protect (stopped/failed/unknown).

/** Terminal outcome of one official device-flow run. */
export type LoginTerminalKind = 'succeeded' | 'failed' | 'cancelled';

/** Outcome shape of the existing runtime preparation operation. */
export interface PostLoginRepairResult {
  readonly state: string;
  readonly detail: string;
}

export interface PostLoginPrepareDeps {
  /** Terminal event observed from the official device flow. */
  readonly terminal: LoginTerminalKind;
  /** Fresh host lifecycle state (stopped | starting | ready | degraded | failed). */
  readonly getHostState: () => Promise<string | null | undefined> | string | null | undefined;
  /**
   * The EXISTING runtime preparation operation (renderer `runtime:repair`
   * IPC). Invoked at most once per run, only after proven login success
   * with no live host to protect.
   */
  readonly repairHost: () => Promise<PostLoginRepairResult>;
  /** True once this run is abandoned (unmounted/cancelled): skip callbacks. */
  readonly isCancelled?: () => boolean;
  /** Advance onboarding after host readiness is established or confirmed. */
  readonly onHostReady: () => void;
  /**
   * Surface the existing repairable runtime-failure state. Must offer an
   * engine-only retry — never a new Meta login, never a sign-out.
   */
  readonly onPrepareFailed: (detail: string) => void;
  /** Detail shown when the preparation call itself throws. */
  readonly repairFailedDetail: string;
}

export type PostLoginPrepareOutcome =
  | 'advanced-ready'
  | 'already-ready'
  | 'already-preparing'
  | 'prepare-failed'
  | 'not-success'
  | 'cancelled';

/**
 * True only when no live host exists that preparation could disturb.
 * Anything else (ready, starting, degraded) is a host the login path must
 * not recycle: HostService.start() stops first, so invoking it there would
 * kill or duplicate a live process.
 */
export function shouldPrepareHostAfterLogin(hostState: string | null | undefined): boolean {
  if (hostState === 'ready' || hostState === 'starting' || hostState === 'degraded') {
    return false;
  }
  return true;
}

/**
 * Route one terminal login event to at most one preparation attempt.
 * Never invokes preparation for failed/cancelled logins; never clears or
 * rewrites credentials; never reports authenticated — readiness is left to
 * the existing host-state gate.
 */
export async function runPostLoginPrepare(deps: PostLoginPrepareDeps): Promise<PostLoginPrepareOutcome> {
  if (deps.terminal !== 'succeeded') {
    return 'not-success';
  }
  const isCancelled = deps.isCancelled ?? (() => false);
  if (isCancelled()) {
    return 'cancelled';
  }
  // Fresh read at success time: a cached report could predate an in-flight
  // preparation started through the existing runtime screen.
  let hostState: string | null | undefined = null;
  try {
    hostState = await deps.getHostState();
  } catch {
    // Unreadable status proves nothing about the host; attempt the existing
    // repair path rather than stranding a proven login.
    hostState = null;
  }
  if (isCancelled()) {
    return 'cancelled';
  }
  if (!shouldPrepareHostAfterLogin(hostState)) {
    // No duplicate preparation: the live/preparing host settles through its
    // own existing path while auth state reports it truthfully.
    deps.onHostReady();
    return hostState === 'ready' ? 'already-ready' : 'already-preparing';
  }
  if (isCancelled()) {
    return 'cancelled';
  }
  let repaired: PostLoginRepairResult;
  try {
    repaired = await deps.repairHost();
  } catch {
    repaired = { state: 'failed', detail: deps.repairFailedDetail };
  }
  if (isCancelled()) {
    return 'cancelled';
  }
  if (repaired.state === 'ready') {
    deps.onHostReady();
    return 'advanced-ready';
  }
  // Host failure is not auth failure: credentials stay proven (untouched
  // here), the caller surfaces its existing retry state, and a later retry
  // re-enters this same function for a fresh attempt.
  deps.onPrepareFailed(repaired.detail);
  return 'prepare-failed';
}
