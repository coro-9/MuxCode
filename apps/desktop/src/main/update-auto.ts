import type { AppUpdateState } from '@muse-code-desktop/shared-contracts';
import type { AppUpdateController } from './app-updates.js';

/**
 * MAIN-owned automatic update pass. At most one authenticated GitHub discovery
 * per application launch, started only after startup is ready; there are no
 * timers, no polling and no periodic checks anywhere in this path. A verified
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
}): AutomaticUpdateDriver {
  let controller: AppUpdateController | undefined;
  let ran = false;
  let epoch = 0;
  let disposed = false;
  let unsubscribe: (() => void) | undefined;
  let displayed: AppUpdateState = { state: 'unconfigured', reason: 'trusted-release-not-configured' };
  const listeners = new Set<(state: AppUpdateState) => void>();
  const display = (value: AppUpdateState) => {
    // The automatic UI receives no action/consent tokens. It never authorizes
    // installation, and a stale display cannot bypass fresh shutdown checks.
    displayed = value.state === 'verified-available' ? { state: 'checking', reason: 'authenticated-release-found' }
      : value.state === 'restart-awaiting-approval' ? { state: 'current', reason: 'update-prepared-for-normal-exit' } : { ...value };
    for (const listener of listeners) { try { listener({ ...displayed }); } catch {} }
  };
  const driver: AutomaticUpdateDriver = {
    get began() { return ran; },
    state: () => controller?.snapshot() ?? { state: 'unconfigured', reason: 'trusted-release-not-configured' },
    stateAsync: async () => controller?.snapshotAsync() ?? { state: 'unconfigured', reason: 'trusted-release-not-configured' },
    presentation: () => ({ ...displayed }),
    subscribe(listener) { listeners.add(listener); return () => { listeners.delete(listener); }; },
    begin() {
      if (ran || disposed) return;
      ran = true;
      const at = ++epoch;
      const valid = () => !disposed && at === epoch && options.running();
      void (async () => {
        try {
          const created = await options.controller();
          if(!valid()){created.invalidate();return;}
          controller = created;
          unsubscribe = controller.subscribe(display);
          display(controller.presentation());
          const resumed = await controller.resumePrepared(valid);
          if (!valid() || resumed.state === 'restart-awaiting-approval' || resumed.state === 'blocked' || resumed.state === 'disabled') return;
          const offered = await controller.check(valid);
          if (!valid()) return;
          if (offered.state === 'verified-available' && offered.actionable) {
            // MAIN policy authorization: eligible updates download and stage
            // automatically. The single-use offer token was earned by this
            // same pass and is never a renderer, profile or wire value.
            await controller.action({ kind: 'download-install', token: offered.offerId, approved: true }, valid);
          }
        } catch { display({ state: 'blocked', reason: 'automatic-update-start-failed' }); }
      })();
    },
    exitApplyCommit() {
      if (disposed || !controller || typeof controller.exitApply !== 'function') return null;
      try { return controller.exitApply(() => !disposed); } catch { return null; }
    },
    dispose() { disposed = true; unsubscribe?.(); unsubscribe = undefined; controller = undefined; epoch++; listeners.clear(); },
  };
  return driver;
}
