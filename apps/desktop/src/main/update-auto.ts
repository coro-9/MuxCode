import type { AppUpdateState } from '@muse-code-desktop/shared-contracts';
import type { AppUpdateController } from './app-updates.js';

/**
 * MAIN owns discovery after startup. A temporarily unavailable Windows service
 * is probed again with capped backoff and a fresh protected session. An index request
 * refused for rate limiting may retry once after GitHub's reset. A verified
 * eligible update is downloaded, cryptographically qualified and staged
 * automatically under the existing quarantine/native/ledger pipeline.
 *
 * Installation happens at the next normal lifecycle boundary: the Phase-B
 * normal-shutdown commit point dispatches the pinned Squirrel helper without
 * relaunching, so the next normal launch runs the new version. A previously
 * accepted prepared package is resumed locally BEFORE discovery. A valid local
 * preparation needs no network request; a rejected resume stops the pass.
 *
 * Every failure closes to a blocked/disabled state and never throws: an
 * unavailable network, a GitHub error or any security rejection can never
 * prevent normal application startup or normal shutdown.
 */
export interface AutomaticUpdateDriver {
  readonly began: boolean;
  /** Synchronous offline-fixture view. Native callers must use stateAsync. */
  readonly state: () => AppUpdateState;
  readonly stateAsync: () => Promise<AppUpdateState>;
  /** Bounded display events; never proof of current authorization. */
  presentation(): AppUpdateState;
  subscribe(listener: (state: AppUpdateState) => void): () => void;
  /** Runs the single launch pass; subsequent calls are no-ops. */
  begin(): void;
  /** Called at the Phase-B normal-shutdown commit point. Returns the fully
   * validated apply closure or null; the caller may invoke it inline. A
   * failure must be skipped, never allowed to abort the shutdown. */
  exitApplyCommit(): (() => void) | null;
  dispose(): void;
}

export function createAutomaticUpdateDriver(options: {
  readonly controller: () => AppUpdateController | Promise<AppUpdateController>;
  /** Full-app liveness for network/staging phases; false during shutdown. */
  readonly running: () => boolean;
  readonly scheduleRetry?: (callback: () => void, delayMs: number) => () => void;
}): AutomaticUpdateDriver {
  let controller: AppUpdateController | undefined;
  let ran = false;
  let epoch = 0;
  let disposed = false;
  let unsubscribe: (() => void) | undefined;
  let cancelRetry: (() => void) | undefined;
  let attempts = 0;
  const schedule = options.scheduleRetry ?? ((callback, delayMs) => {
    const timer = setTimeout(callback, delayMs);
    timer.unref();
    return () => clearTimeout(timer);
  });
  let displayed: AppUpdateState = { state: 'unconfigured', reason: 'trusted-release-not-configured' };
  const listeners = new Set<(state: AppUpdateState) => void>();
  const display = (value: AppUpdateState) => {
    // The automatic UI receives no action/consent tokens. It never authorizes
    // installation, and a stale display cannot bypass fresh shutdown checks.
    displayed = value.state === 'verified-available' ? { state: 'checking', reason: 'authenticated-release-found' }
      : value.state === 'restart-awaiting-approval' ? { state: 'current', reason: 'update-prepared-for-normal-exit' } : { ...value };
    for (const listener of listeners) { try { listener({ ...displayed }); } catch {} }
  };
  function retryAuthority(state: AppUpdateState) {
    if (state.state !== 'disabled' || !['authority-helper-absent', 'authority-bootstrap', 'authority-observation'].includes(state.reason)) return;
    const delays = [5000, 30000, 120000, 900000];
    cancelRetry = schedule(() => {
      cancelRetry = undefined;
      if (!disposed && options.running()) void run();
    }, delays[Math.min(attempts++, delays.length - 1)]);
  }
  async function run() {
    const at = ++epoch;
    const valid = () => !disposed && at === epoch && options.running();
    unsubscribe?.();
    controller?.invalidate();
    controller = undefined;
    try {
      const created = await options.controller();
      if (!valid()) { created.invalidate(); return; }
      controller = created;
      unsubscribe = created.subscribe(display);
      display(created.presentation());
      const resumed = await created.resumePrepared(valid);
      if (!valid() || resumed.state === 'restart-awaiting-approval' || resumed.state === 'blocked') return;
      if (resumed.state === 'disabled') { retryAuthority(resumed); return; }
      const offered = await created.check(valid);
      if (!valid()) return;
      if (offered.state === 'verified-available' && offered.actionable) {
        await created.action({ kind: 'download-install', token: offered.offerId, approved: true }, valid);
      } else {
        retryAuthority(offered);
      }
    } catch { if (valid()) display({ state: 'blocked', reason: 'automatic-update-start-failed' }); }
  }
  const driver: AutomaticUpdateDriver = {
    get began() { return ran; },
    state: () => controller?.snapshot() ?? { state: 'unconfigured', reason: 'trusted-release-not-configured' },
    stateAsync: async () => controller?.snapshotAsync() ?? { state: 'unconfigured', reason: 'trusted-release-not-configured' },
    presentation: () => ({ ...displayed }),
    subscribe(listener) { listeners.add(listener); return () => { listeners.delete(listener); }; },
    begin() {
      if (ran || disposed) return;
      ran = true;
      void run();
    },
    exitApplyCommit() {
      if (disposed || !controller || typeof controller.exitApply !== 'function') return null;
      try { return controller.exitApply(() => !disposed); } catch { return null; }
    },
    dispose() { disposed = true; cancelRetry?.(); unsubscribe?.(); unsubscribe = undefined; controller?.invalidate(); controller = undefined; epoch++; listeners.clear(); },
  };
  return driver;
}
