import type { MainUpdateBarrier } from './windows-update-native.js';
import type { UpdateRestartSnapshot } from './windows-update-policy.js';
import { inspectWindowsUpdateRestart } from './windows-update-policy.js';
import { UpdateWorkAdmission, updateWorkAdmission } from './update-work-admission.js';

type Work = Pick<UpdateRestartSnapshot, 'known' | 'running' | 'approvalPending' | 'pendingSend' | 'stopping' | 'persistencePending'>;
interface Dependencies {
  actionable(): boolean;
  work(): Work;
  dataRevision(): number;
  flush(): Promise<void>;
  requestQuit(): void;
  resume(): void;
}
interface HeldRestart {
  release(): void;
  current(): boolean;
  approved?: UpdateRestartSnapshot;
  pending?: () => void;
  committed?: boolean;
}
// These are the existing mounted-writer persistence channels. They cannot admit
// a new provider/job; a write changing dataRevision invalidates restart consent.
const persistenceChannels = new Set(['conv:update', 'authority:saveRun', 'attach:commitDraft', 'settings:set', 'persistence:flushed']);
const updateChannels = new Set(['app-update:open', 'app-update:status', 'app-update:action', 'app-update:close']);

/** Holds work admission across renderer flush, normal Phase A shutdown and the
 * final native dispatch. A controller's finally/release cannot release a queued
 * quit's hold. Nothing persists a next-launch install instruction. */
export class MainInstalledUpdateBarrier implements MainUpdateBarrier {
  private held?: HeldRestart;
  private report?: string;
  private flushing = false;
  constructor(private readonly deps: Dependencies, private readonly admission: UpdateWorkAdmission = updateWorkAdmission) {}
  actionable(): boolean { return this.deps.actionable(); }
  private snapshot(): UpdateRestartSnapshot {
    const work = this.deps.work();
    const signature = JSON.stringify(work);
    if (this.report !== undefined && this.report !== signature) this.admission.changed();
    this.report = signature;
    return { ...work, running: work.running || this.admission.active > 0,
      persistencePending: work.persistencePending || this.flushing,
      activityEpoch: this.admission.epoch, dataRevision: this.deps.dataRevision() };
  }
  /** Called by secureIpc after sender/startup validation, before the listener. */
  enterIpc(channel: string): () => void {
    if (updateChannels.has(channel) || persistenceChannels.has(channel)) return () => {};
    if (channel === 'work:report') {
      this.snapshot();
      return () => { this.snapshot(); };
    }
    return this.admission.enter();
  }
  async acquire(current: () => boolean) {
    if (this.held || !current() || !this.actionable()) throw Error('UPDATE_RESTART_UNAVAILABLE');
    const release = this.admission.hold();
    const hold: HeldRestart = { release, current };
    this.held = hold;
    const check = () => { if (this.held !== hold || !current() || !this.actionable()) throw Error('UPDATE_RESTART_STALE'); };
    return {
      snapshot: () => { check(); return this.snapshot(); },
      flush: async () => {
        check();
        try { this.flushing = true; await this.deps.flush(); }
        catch { return false; }
        finally { this.flushing = false; }
        check(); return true;
      },
      release: () => { if (this.held === hold && !hold.pending && !hold.committed) { this.held = undefined; release(); this.deps.resume(); } },
    };
  }
  requestQuit(commit: () => void): void {
    const hold = this.held;
    if (!hold || hold.pending || !hold.current() || !this.actionable()) throw Error('UPDATE_RESTART_STALE');
    const snap = this.snapshot();
    if (!inspectWindowsUpdateRestart(snap, snap, { requested: true, activityEpoch: snap.activityEpoch, dataRevision: snap.dataRevision }, true).ok)
      throw Error('UPDATE_RESTART_BUSY');
    hold.approved = snap; hold.pending = commit;
    try { this.deps.requestQuit(); } catch (error) { this.abort(); throw error; }
  }
  /** Reject revoked/busy manual consent while shutdown is still abortable.
   * This preflight deliberately does not dispatch a helper. */
  validateShutdown(): void {
    const hold = this.held;
    if (!hold?.pending || !hold.approved) return;
    // This is the original controller/MAIN-frame generation, not the adapter's
    // single-use dispatch callback (which is deliberately consumed already).
    if (!hold.current()) throw Error('UPDATE_SHUTDOWN_REVOKED');
    const before = hold.approved;
    if (!inspectWindowsUpdateRestart(before, this.snapshot(), { requested: true, activityEpoch: before.activityEpoch, dataRevision: before.dataRevision }, true).ok)
      throw Error('UPDATE_SHUTDOWN_CHANGED');
  }
  /** Dispatch only after service settlement AND the final persistence barrier.
   * Recheck the same consent/floors; a late failure skips apply without
   * attempting to resurrect an app whose services have already stopped. */
  commitShutdown(): void {
    this.validateShutdown();
    const hold = this.held;
    if (!hold?.pending || !hold.approved) return;
    const commit = hold.pending;
    hold.pending = undefined;
    commit();
    hold.committed = true;
    // Keep admission held until process exit. No callback remains to replay.
  }
  abort(): void {
    const hold = this.held; this.held = undefined;
    if (hold) { hold.pending = undefined; hold.release(); this.deps.resume(); }
  }
}
