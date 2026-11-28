import { updateWorkAdmission } from '../update-work-admission.js';
// PersonalScheduler — lightweight background tasks for Personal MuxBot.
// File-watch tasks use the metadata-only PersonalFileWatches owner; they are
// never dispatched as model turns and never poll their raw legacy paths.

import { randomUUID } from 'node:crypto';
import type { PersonalEvent, PersonalTask } from '../../personal/contracts.js';
import type { PersonalAgentRuntime } from './runtime.js';
import type { PersonalStore } from './store.js';
import type { PersonalFileWatches } from './file-watch.js';

export interface PersonalSchedulerDeps {
  readonly store: PersonalStore;
  readonly runtime: PersonalAgentRuntime;
  readonly emit: (event: PersonalEvent) => void;
  /** Kept for older fixtures; legacy watch tasks are intentionally never probed. */
  readonly watchMtime?: (path: string) => Promise<number | null>;
  readonly watches?: PersonalFileWatches;
  readonly tickMs?: number;
}

export class PersonalScheduler {
  private updateWorkCount = 0;
  /** Synchronous updater snapshot; pending approvals and stop settlement remain busy. */
  hasUpdateWork(): boolean { return this.updateWorkCount > 0 || this.ticking || this.inFlight.size > 0 || (this.deps.watches?.hasUpdateWork() ?? false); }

  private timer: ReturnType<typeof setInterval> | null = null;
  private ticking = false;
  private readonly inFlight = new Set<string>();

  constructor(private readonly deps: PersonalSchedulerDeps) {}

  start(): void {
    if (this.timer !== null) return;
    const t = setInterval(() => void this.tick(), this.deps.tickMs ?? 30_000);
    (t as unknown as { unref?: () => void }).unref?.();
    this.timer = t;
    void this.deps.watches?.reconcile().catch(() => undefined);
    void this.tick();
  }

  stop(): void {
    if (this.timer !== null) clearInterval(this.timer);
    this.timer = null;
    this.deps.watches?.dispose();
  }

  /** Immediate scan — used after task edits and manual "run now". */
  async kick(): Promise<void> {
    await this.tick();
  }

  private async tick(): Promise<void> {
    const releaseUpdateWork = updateWorkAdmission.tryEnter();
    if (!releaseUpdateWork) return;
    this.updateWorkCount = (this.updateWorkCount ?? 0) + 1;
    try {

    if (this.ticking) return;
    this.ticking = true;
    try {
      void this.deps.watches?.reconcileIfDue().catch(() => undefined);
      void this.deps.watches?.drainFollowUps().catch(() => undefined);
      const nowMs = Date.now();
      for (const task of this.deps.store.dueTasks(nowMs)) {
        // Watch schedules have no nextRun and can never fall through to the
        // model-dispatch lane, including persisted legacy raw-path rows.
        if (task.type === 'watch') continue;
        void this.dispatch(task);
      }
    } finally {
      this.ticking = false;
    }
  
    } finally { this.updateWorkCount--; releaseUpdateWork(); }
  }

  /** Manual trigger from the Tasks drawer — watch tasks are notices, not runs. */
  async runNow(botId: string, taskId: string): Promise<boolean> {
    const releaseUpdateWork = updateWorkAdmission.enter();
    this.updateWorkCount = (this.updateWorkCount ?? 0) + 1;
    try {

    const data = await this.deps.store.snapshot();
    const task = data.tasks.find((t) => t.id === taskId && t.botId === botId);
    if (!task || !task.enabled || task.type === 'watch') return await (false);
    return await (this.dispatch(task));
  
    } finally { this.updateWorkCount--; releaseUpdateWork(); }
  }

  private async dispatch(task: PersonalTask): Promise<boolean> {
    const releaseUpdateWork = updateWorkAdmission.enter();
    this.updateWorkCount = (this.updateWorkCount ?? 0) + 1;
    try {

    if (task.type === 'watch' || this.inFlight.has(task.id)) return await (false);
    const token = `run-${randomUUID()}`;
    const claimed = await this.deps.store.claimTaskRun(task.botId, task.id, token).catch(() => null);
    if (claimed === null) return await (false);
    this.inFlight.add(task.id);
    this.emit({ type: 'task', botId: task.botId, taskId: task.id });
    try {
      const { turn } = await this.deps.store.beginTurn({
        botId: task.botId,
        text: task.prompt,
        clientRequestId: `task-${task.id}-${token}`,
        source: 'task',
        taskId: task.id,
      });
      await this.deps.runtime.run(turn.id);
      const settled = this.deps.store.turn(turn.id);
      const ok = settled?.status === 'completed';
      await this.deps.store.settleTaskRun(task.botId, task.id, token, {
        status: ok ? 'done' : settled?.status === 'cancelled' ? 'missed' : 'error',
        turnId: turn.id,
      });
      return await (true);
    } catch {
      await this.deps.store.settleTaskRun(task.botId, task.id, token, { status: 'missed', turnId: null });
      return await (false);
    } finally {
      this.inFlight.delete(task.id);
      this.emit({ type: 'task', botId: task.botId, taskId: task.id });
    }
  
    } finally { this.updateWorkCount--; releaseUpdateWork(); }
  }

  private emit(event: PersonalEvent): void {
    try { this.deps.emit(event); } catch { /* observer isolation */ }
  }
}
