import { conversationOperation } from '../conversation-operation.js';
// MuxBotStore — the single MuxBot state owner (contract §05/§06/§07).
// One JsonStore file under the app data root; every write is validated,
// serialized through a mutation queue, and revision-checked. Never stores
// credentials: providers/accounts/workspaces persist as references only.

import { createHash, randomUUID } from 'node:crypto';
import { isDeepStrictEqual } from 'node:util';
import { isPersistenceError, type JsonStore } from '@muse-code-desktop/persistence';
import {
  MUXBOT_SCHEMA_VERSION,
  MUXBOT_WORKGRAPH_VERSION,
  MUXBOT_LIMITS,
  MuxBotValidationError,
  isMuxBotOfficeType,
  isMuxBotPermission,
  isMuxBotTemplate,
  isMuxBotToolId,
  isMuxBotWorkflowProfile,
  isStaleWorkGraph,
  profileSpec,
  mbCamera,
  mbId,
  mbName,
  mbObject,
  mbPosition,
  mbText,
  mbFinite,
  redactPayload,
  redactSecretShape,
  defaultRoleFor,
  slotsFor,
  type MuxBotActivityEvent,
  type MuxBotArtifact,
  type MuxBotAssignment,
  type MuxBotCamera,
  type MuxBotJob,
  type MuxBotJobIndexEntry,
  type MuxBotInvocation,
  type MuxBotToolReceipt,
  type MuxBotOffice,
  type MuxBotOfficeLink,
  type MuxBotOfficeType,
  type MuxBotProject,
  type MuxBotTemplateId,
  type MuxBotWorkspaceRef,
  type MuxUsageRecord,
  type SlotKey,
} from '../../muxbot/contracts.js';
import type { MuxBotProviderFacts } from './catalog.js';
import { sourceReceiptPayload } from '../../muxbot/source-events.js';
import { TRADING_OFFICES, TRADING_TOPOLOGY } from '../../trading/contracts.js';
import { tradingWorkGraph, tradingReviewGraphBlockers, upgradeTradingReviewGraph } from '../trading/workflow.js';
import {
  MUXBOT_CAPABILITY_RE,
  MUXBOT_MAX_CAPABILITIES,
  MUXBOT_OFFICE_LAYER_VERSION,
  isMuxBotDepartment,
  isMuxBotSeatRole,
  officeClassFor,
  type MuxBotDepartment,
  type MuxBotSeatRole,
} from '../../muxbot/contracts.js';
import { DEPARTMENT_CAPABILITIES, defaultSeatRole, departmentForProfile, normalizeOfficeInPlace, seatRoleOf, settleWorkGraphPackages, settleWorkGraphAssistance, validateSeatRole } from '../../muxbot/office-layer.js';
import {
  BUILT_IN_TRADING_ERROR_CODE,
  BUILT_IN_TRADING_UNAVAILABLE_MESSAGE,
  isBuiltInTradingBot,
  isBuiltInTradingJob,
  isBuiltInTradingOffice,
  isBuiltInTradingProject,
  isBuiltInTradingWorkGraph,
  isReservedTradingWorkspaceToolId,
  type BuiltInTradingPolicy,
} from '../../shared/built-in-trading-policy.js';

/** Seat role → trading authority marker (keeps the host gate and invoker
 * interlock bound to every provider seat of a Trading workspace). */
const SEAT_TO_TRADING: Partial<Record<MuxBotSeatRole, 'manager' | 'research' | 'risk' | 'quant' | 'execution'>> = {
  manager: 'manager', researcher: 'research', reviewer: 'risk', analyst: 'quant', executor: 'execution',
};

function parseCapabilities(v: unknown): string[] {
  if (!Array.isArray(v) || v.length > MUXBOT_MAX_CAPABILITIES) throw new MuxBotValidationError('invalid-input', 'capabilities');
  return [...new Set(v.map((c) => {
    if (typeof c !== 'string' || !MUXBOT_CAPABILITY_RE.test(c)) throw new MuxBotValidationError('invalid-input', 'capability tag');
    return c;
  }))];
}

export interface MuxBotData {
  readonly schemaVersion: number;
  /** Office Operating Layer normalization marker (deterministic migration;
   * historical events/jobs/snapshots are never rewritten). */
  officeLayerVersion?: number;
  /** Global monotonic revision — optimistic concurrency for every row. */
  revision: number;
  selectedProjectId: string | null;
  projects: MuxBotProject[];
  offices: MuxBotOffice[];
  bots: MuxBotAssignment[];
  jobs: MuxBotJob[];
  invocations: MuxBotInvocation[];
  events: MuxBotActivityEvent[];
  artifacts: MuxBotArtifact[];
  links: MuxBotOfficeLink[];
  /** F09: compact run metadata for pruned terminal jobs — retained events
   * still resolve immutable attribution (F08) without keeping job bodies. */
  runIndex: MuxBotJobIndexEntry[];
  /** Mux Meter ledger: deduped normalized usage records (§13). */
  usage: MuxUsageRecord[];
  /** Client-request-id dedupe for project creation (contract §08). */
  requestIndex: Record<string, string>;
}

export const MUXBOT_BLANK: MuxBotData = {
  schemaVersion: MUXBOT_SCHEMA_VERSION,
  officeLayerVersion: MUXBOT_OFFICE_LAYER_VERSION,
  revision: 0,
  selectedProjectId: null,
  projects: [],
  offices: [],
  bots: [],
  jobs: [],
  invocations: [],
  events: [],
  artifacts: [],
  links: [],
  runIndex: [],
  usage: [],
  requestIndex: {},
};

// Positions follow the shared world grid (§11): 16-unit step, rooms ≥64 apart.
export const WORLD_GRID = 16;
export const MANAGEMENT_SIZE = { w: 640, h: 480 };
export const WORK_SIZE = { w: 720, h: 480 };
export const OFFICE_GAP = 96;

export function officeSize(type: MuxBotOfficeType): { w: number; h: number } {
  return type === 'management' ? MANAGEMENT_SIZE : WORK_SIZE;
}

/** Next clear grid slot: scans a deterministic spiral, avoiding overlaps. */
export function nextOfficePosition(
  existing: readonly MuxBotOffice[],
  type: MuxBotOfficeType,
  near?: { x: number; y: number },
): { x: number; y: number } {
  const size = officeSize(type);
  const overlaps = (x: number, y: number): boolean =>
    existing.some((o) => {
      const s = officeSize(o.type);
      return (
        x < o.position.x + s.w + OFFICE_GAP &&
        x + size.w + OFFICE_GAP > o.position.x &&
        y < o.position.y + s.h + OFFICE_GAP &&
        y + size.h + OFFICE_GAP > o.position.y
      );
    });
  const base = near ?? { x: 0, y: 0 };
  for (let ring = 0; ring < 12; ring++) {
    for (let dx = -ring; dx <= ring; dx++) {
      for (let dy = -ring; dy <= ring; dy++) {
        if (Math.max(Math.abs(dx), Math.abs(dy)) !== ring) continue;
        const x = snap16(base.x + dx * (size.w + OFFICE_GAP));
        const y = snap16(base.y + dy * (size.h + OFFICE_GAP));
        if (!overlaps(x, y)) return { x, y };
      }
    }
  }
  return { x: snap16(base.x), y: snap16(base.y) };
}

export function snap16(v: number): number {
  return Math.round(v / WORLD_GRID) * WORLD_GRID;
}

export interface MuxBotStoreDeps {
  readonly tradingCatalog?: () => Promise<import('../../muxbot/contracts.js').MuxBotCatalog>;
  readonly now?: () => number;
  readonly id?: () => string;
  /** Workspace references must resolve to an authorized project. */
  readonly workspaceExists?: (projectId: string) => Promise<boolean>;
  /** True when a job for the project is active — blocks project delete. */
  readonly jobActive?: (projectId: string) => boolean;
  /**
   * Normalized public auth facts for a provider (never tokens/secrets).
   * When wired, provider engines can only be assigned while the live
   * connection proves a signed-in subscription identity.
   */
  readonly providerFacts?: (providerId: string) => MuxBotProviderFacts | null;
  /** True when the coordinator decision service is configured. */
  readonly coordinatorAvailable?: () => boolean | Promise<boolean>;
  /** Synchronous post-initialization fact, rechecked at commit. Required for async readiness. */
  readonly coordinatorConfigured?: () => boolean;
  readonly onCoordinatorChange?: (listener: () => void) => () => void;
  /**
   * Canonical workspace binding offered at project creation. Trading Studio
   * requires a workspace for provider sessions; when creation omits
   * workspaceRef entirely the template binds this canonical workspace.
   * An explicit null stays null — a deliberate scene-only choice.
   */
  readonly defaultWorkspaceRef?: (templateId: MuxBotTemplateId) => Promise<MuxBotWorkspaceRef | null>;
  /** Deferred re-commit tiers (ms) after a persistence failure; tests shrink it. */
  readonly deferScheduleMs?: readonly number[];
  readonly builtInTradingPolicy?: BuiltInTradingPolicy;
}

/** Bounded deferred re-commit tiers: ~112 s worst case, then only an explicit
 * trigger (next mutation or flushIfLagging) re-attempts — never a loop. */
const DEFER_SCHEDULE_MS: readonly number[] = [1500, 3000, 6000, 12000, 30000, 60000];

export class MuxBotStore {
  private tail: Promise<unknown> = Promise.resolve();
  private data: MuxBotData | null = null;
  private loading: Promise<MuxBotData> | null = null;
  private readonly listeners = new Set<() => void>();
  private seq = 0;

  constructor(
    private readonly store: JsonStore<{ version: 1; data: MuxBotData }>,
    private readonly deps: MuxBotStoreDeps = {},
  ) {}

  private id(): string {
    return this.deps.id?.() ?? `mb${randomUUID().replace(/-/g, '').slice(0, 24)}`;
  }
  private now(): string {
    return new Date(this.deps.now?.() ?? Date.now()).toISOString();
  }
  private isTradingQuarantined(): boolean {
    return this.deps.builtInTradingPolicy?.enabled === false;
  }
  private denyTrading(): never {
    throw new MuxBotValidationError(BUILT_IN_TRADING_ERROR_CODE, BUILT_IN_TRADING_UNAVAILABLE_MESSAGE);
  }
  private isQuarantinedJobInData(data: MuxBotData, job: MuxBotJob): boolean {
    const p = data.projects.find((x) => x.id === job.projectId);
    return isBuiltInTradingJob(job, p, data.offices, data.bots, data.invocations);
  }
  private assertProjectMutable(data: MuxBotData, projectId: string): MuxBotProject {
    const p = this.project(data, projectId);
    if (this.isTradingQuarantined() && isBuiltInTradingProject(p)) this.denyTrading();
    return p;
  }
  onChange(fn: () => void): () => void {
    this.listeners.add(fn);
    return () => this.listeners.delete(fn);
  }
  private changed(): void {
    for (const fn of this.listeners)
      try {
        fn();
      } catch {
        /* observer isolation */
      }
  }

  /** Load once; provably running jobs at restart become INTERRUPTED. */
  async load(): Promise<MuxBotData> {
    if (this.data) return this.data;
    // Studio detail and Trading preflight can open together. A late first
    // read must not replace a graph that another caller already migrated.
    if (!this.loading) this.loading = this.loadData();
    try { return await this.loading; } finally { this.loading = null; }
  }

  private async loadData(): Promise<MuxBotData> {
    const loaded = await this.store.load();
    const data = validateMuxBotData(loaded.data.data, { preserveTrading: this.isTradingQuarantined() });
    for (const event of data.events) this.seq = Math.max(this.seq, event.seq);
    let dirty = false;
    const interrupted = new Set<string>();
    for (const job of data.jobs) {
      if (this.isTradingQuarantined() && this.isQuarantinedJobInData(data, job)) continue;
      if (
        ['queued', 'running', 'waiting-approval', 'waiting-user', 'pause-requested', 'paused', 'cancelling'].includes(job.state)
      ) {
        job.state = 'interrupted';
        job.finishedAt = job.finishedAt ?? this.now();
        job.interruptionReason = 'App restarted while the task was active. No further steps were scheduled.';
        job.activeInvocationId = null;
        job.pendingUser = null;
        interrupted.add(job.id);
        dirty = true;
      }
    }
    // PSIR-L01: a settled job never carries live-looking metadata across a
    // restart — a crash mid-settle can strand 'running'/'waiting-approval'
    // steps or a pendingUser badge on a row whose state already terminated.
    for (const job of data.jobs) {
      if (this.isTradingQuarantined() && this.isQuarantinedJobInData(data, job)) continue;
      if (!isTerminalJob(job.state)) continue;
      const beforeGraph = structuredClone(job.workGraph);
      const beforeSteps = new Map(job.route.map(s => [s.stepId, s.status]));
      const beforeSequence = this.seq;
      if (job.activeInvocationId !== null) { job.activeInvocationId = null; dirty = true; }
      if (job.pendingUser !== null) {
        job.pendingUser = null;
        dirty = true;
      }
      for (const s of job.route) {
        if (s.status === 'running' || s.status === 'waiting-approval') {
          s.status = 'cancelled';
          dirty = true;
        }
      }
      // TERMINAL PACKAGE PROJECTION LAW (R4 §J/K/M): a terminal job never
      // leaves queued/ready/running/waiting-* package projections — older
      // rows written before the law reconcile through the SAME causal
      // settle, and every reconciliation is a durable recovery event.
      const settled = settleWorkGraphPackages(job, this.now());
      for (const r of settled) {
        dirty = true;
        this.appendEvent(data, job.projectId, 'route', 'decision', {
          action: 'work-package-recovered', workPackageId: r.taskId, previousState: r.previousState, state: r.state,
          causeCode: r.causeCode, relatedTaskId: r.relatedTaskId, recovery: 'restart', jobState: job.state,
        }, { jobId: job.id });
      }
      // IR-13: assistance records + obligations settle in the same causal
      // pass — a restarted job leaves no falsely-active helper.
      const beforeAssistanceSequence = this.seq;
      const beforeAssistanceSteps = job.route.map(s => s.status).join(',');
      for (const r of settleWorkGraphAssistance(job, this.now())) {
        dirty = true;
        this.appendEvent(data, job.projectId, 'capability', 'decision', {
          action: 'assistance-recovered', assistanceId: r.assistanceId, previousState: r.previousState,
          state: 'failed', causeCode: r.causeCode, recovery: 'restart', jobState: job.state,
        }, { jobId: job.id });
      }
      this.recordWorkGraphTransitions(data, job, beforeGraph, true);
      for (const s of job.route) if (beforeSteps.get(s.stepId) !== s.status)
        this.appendEvent(data, job.projectId, 'route', 'runtime', { action: 'step-recovered', status: s.status, recovery: 'restart' }, { jobId: job.id, stepId: s.stepId, botId: s.botId });
      if (this.seq !== beforeSequence) dirty = true;
      if (this.seq !== beforeAssistanceSequence || job.route.map(s => s.status).join(',') !== beforeAssistanceSteps) dirty = true;
    }
    for (const inv of data.invocations) {
      const invJob = data.jobs.find((j) => j.id === inv.jobId);
      if (
        this.isTradingQuarantined() &&
        ((invJob && this.isQuarantinedJobInData(data, invJob)) ||
          isBuiltInTradingBot(data.bots.find((b) => b.id === inv.botId)) ||
          inv.expectedResultContract?.id?.startsWith('trading.'))
      ) {
        continue;
      }
      if (inv.status === 'running' || inv.status === 'waiting-approval' || inv.status === 'queued') {
        inv.status = 'cancelled';
        inv.finishedAt = inv.finishedAt ?? this.now();
        dirty = true;
        const job = data.jobs.find(j => j.id === inv.jobId);
        if (job) this.appendEvent(data, job.projectId, 'invocation', 'runtime', {
          action: 'recovered', invocationId: inv.id, status: inv.status, finishedAt: inv.finishedAt,
          failureCode: inv.failureCode, recovery: 'restart',
        }, { jobId: job.id, stepId: inv.stepId, botId: inv.botId });
      }
      if (inv.pendingApproval !== null) {
        inv.pendingApproval = null;
        dirty = true;
      }
    }
    for (const job of data.jobs) if (interrupted.has(job.id))
      this.appendEvent(data, job.projectId, 'job', 'runtime', {
        action: 'interrupted', recovery: 'restart', finishedAt: job.finishedAt,
        interruptionReason: job.interruptionReason,
      }, { jobId: job.id });
    this.data = data;
    // Event sequence stays monotonic across restarts even after trimming.
    for (const e of data.events) if (e.seq > this.seq) this.seq = e.seq;
    if (dirty) await this.save();
    return data;
  }

  /**
   * Deferred re-commit: a persistence failure leaves live memory ahead of
   * disk; deferred saves write the CURRENT data (never a stale snapshot), so
   * a later-committed state can never be overwritten by an older delayed
   * write. ONE pending timer, debounced to the latest failure; the tier
   * escalates only when a deferred attempt itself fails. Bounded by the
   * schedule length; any successful save resets it.
   */
  private lagging = false;
  private deferTier = 0;
  private deferTimer: ReturnType<typeof setTimeout> | null = null;
  private deferSave(fromDeferred: boolean): void {
    const schedule = this.deps.deferScheduleMs ?? DEFER_SCHEDULE_MS;
    if (fromDeferred) this.deferTier += 1;
    if (this.deferTimer !== null) clearTimeout(this.deferTimer);
    this.deferTimer = null;
    if (this.deferTier >= schedule.length) return;
    const t = setTimeout(() => {
      this.deferTimer = null;
      this.tail = this.tail.then(() => this.save(true)).catch(() => undefined);
    }, schedule[this.deferTier]);
    (t as unknown as { unref?: () => void }).unref?.();
    this.deferTimer = t;
  }

  private async save(fromDeferred = false, candidate = this.data): Promise<void> {
    if (!candidate) return;
    try {
      await this.store.save({ version: 1, data: candidate });
    } catch (error) {
      if (candidate === this.data && isPersistenceError(error)) {
        this.lagging = true;
        this.deferSave(fromDeferred);
      }
      throw error;
    }
    this.data = candidate;
    this.lagging = false;
    this.deferTier = 0;
    if (this.deferTimer !== null) clearTimeout(this.deferTimer);
    this.deferTimer = null;
    this.changed();
  }

  /**
   * Recovery trigger once the bounded deferred tiers are spent: ONE
   * serialized commit of current memory when disk lags. Wired to the IPC
   * read path so a settled state converges without repeating the semantic
   * action (e.g. a second Stop). Never throws; true only when it committed.
   */
  private flushing: Promise<boolean> | null = null;
  flushIfLagging(): Promise<boolean> {
    if (!this.lagging) return Promise.resolve(false);
    // Coalesce: rapid reads during a wall share ONE pending attempt.
    if (this.flushing !== null) return this.flushing;
    const work = this.tail.then(async () => {
      if (!this.lagging) return false;
      await this.save();
      return true;
    });
    this.tail = work.catch(() => undefined);
    const settled = work.catch(() => false).finally(() => { this.flushing = null; });
    this.flushing = settled;
    return settled;
  }

  /**
   * Serialize every mutation; validation happens inside the queue.
   * The callback edits a candidate clone — a throw anywhere leaves both
   * live memory and the persisted file untouched (atomic commit).
   */
  private mutate<T>(fn: (data: MuxBotData) => Promise<T> | T, durableMigration = false, beforeCommit?: () => void): Promise<T> {
    const work = this.tail.then(async () => {
      const data = await this.load();
      const candidate = structuredClone(data);
      const out = await fn(candidate);
      beforeCommit?.();
      if (durableMigration && isDeepStrictEqual(candidate, data)) {
        if (this.lagging) await this.save();
        return out;
      }
      candidate.revision = data.revision + 1;
      // Future-project migration must be durable before readers can see it.
      // Runtime settlement mutations retain their existing deferred-save law.
      if (!durableMigration) this.data = candidate;
      await this.save(false, candidate);
      return out;
    });
    this.tail = work.catch(() => undefined);
    return work;
  }

  private project(data: MuxBotData, projectId: string): MuxBotProject {
    const p = data.projects.find((x) => x.id === projectId);
    if (!p) throw new MuxBotValidationError('not-found', 'Workspace not found.');
    return p;
  }
  private office(data: MuxBotData, projectId: string, officeId: string): MuxBotOffice {
    const o = data.offices.find((x) => x.id === officeId && x.projectId === projectId);
    if (!o) throw new MuxBotValidationError('not-found', 'Office not found.');
    return o;
  }
  private bot(data: MuxBotData, projectId: string, botId: string): MuxBotAssignment {
    const b = data.bots.find((x) => x.id === botId && x.projectId === projectId);
    if (!b) throw new MuxBotValidationError('not-found', 'Bot not found.');
    return b;
  }
  private checkRevision(entity: { revision: number }, revision: number | undefined, ctx: string): void {
    if (revision !== undefined && revision !== entity.revision)
      throw new MuxBotValidationError('revision-conflict', `${ctx} changed; reload and retry.`);
  }

  // ── Projects ────────────────────────────────────────────────────────────
  async listProjects(): Promise<{ selectedProjectId: string | null; projects: { id: string; name: string; revision: number; officeCount: number; botCount: number; activeJobs: number; updatedAt: string }[] }> {
    const data = await this.load();
    return {
      selectedProjectId: data.selectedProjectId,
      projects: data.projects.map((p) => ({
        id: p.id,
        name: p.name,
        revision: p.revision,
        officeCount: data.offices.filter((o) => o.projectId === p.id).length,
        botCount: data.bots.filter((b) => b.projectId === p.id).length,
        activeJobs: data.jobs.filter((j) => j.projectId === p.id && !isTerminalJob(j.state)).length,
        updatedAt: p.updatedAt,
      })),
    };
  }

  async projectDetail(projectId: string): Promise<MuxBotProjectDetail> {
    const data = await this.load();
    const project = this.project(data, projectId);
    return this.detailOf(data, project);
  }

  /** Operator-facing open path. Historical ledger reads remain read-only. */
  async openProject(projectId: string): Promise<MuxBotProjectDetail> {
    const detail = await this.projectDetail(projectId);
    if (this.isTradingQuarantined() && isBuiltInTradingProject(detail.project)) return detail;
    return detail.project.templateId === 'trading' ? this.prepareTradingProjectForRun(projectId) : detail;
  }

  /** Provider-zero preparation shared by UI/preflight and runner admission.
   * Migration commits atomically, then the authoritative project is re-read
   * and structurally validated. No job/provider service exists on this path. */
  async prepareTradingProjectForRun(projectId: string): Promise<MuxBotProjectDetail> {
    if (this.isTradingQuarantined()) this.denyTrading();
    const before = await this.projectDetail(projectId);
    if (before.project.templateId !== 'trading') throw new MuxBotValidationError('invalid-input', 'TRADING_WORKSPACE_REQUIRED');
    try {
      await this.upgradeProjectWorkGraph(projectId);
      const detail = await this.projectDetail(projectId);
      this.assertTradingProjectGraph(detail.project);
      return detail;
    } catch (error) {
      if (error instanceof MuxBotValidationError) throw error;
      throw new MuxBotValidationError('workgraph-migration-required', 'TRADING_PROJECT_GRAPH_SAVE_FAILED');
    }
  }

  private assertTradingProjectGraph(project: MuxBotProject): void {
    if (tradingReviewGraphBlockers(project.workGraph).length > 0
      || project.workGraph?.packets.some(p => !p.allowedOfficeIds.length || p.allowedOfficeIds.some(id => !project.officeIds.includes(id))))
      throw new MuxBotValidationError('workgraph-migration-required', 'TRADING_PROJECT_GRAPH_INVALID');
  }

  /** Snapshot view — cloned so callers never observe live post-mutation state. */
  private detailOf(data: MuxBotData, project: MuxBotProject): MuxBotProjectDetail {
    const projectEvents = data.events.filter((e) => e.projectId === project.id);
    const events = projectEvents.slice(-500);
    const jobs = data.jobs
      .filter((j) => j.projectId === project.id)
      .sort((a, b) => b.createdAt.localeCompare(a.createdAt))
      .slice(0, 100);
    // F08 + R3-F04: events referencing a job outside the 100-job window still
    // need its immutable run metadata (objective + start snapshot). The index
    // must span the ENTIRE retained event horizon — listActivity serves all
    // retained events, not just the 500-event detail window, so every run a
    // retained event can reference gets compact metadata (never the body).
    const inWindow = new Set(jobs.map((j) => j.id));
    const needed = new Set<string>();
    for (const e of projectEvents) if (e.jobId !== null && !inWindow.has(e.jobId)) needed.add(e.jobId);
    const jobIndex: MuxBotJobIndexEntry[] = data.jobs
      .filter((j) => j.projectId === project.id && needed.has(j.id))
      .map((j) => ({
        id: j.id,
        projectId: j.projectId,
        objective: j.objective.slice(0, 512),
        createdAt: j.createdAt,
        finishedAt: j.finishedAt,
        state: j.state,
        snapshot: j.snapshot,
        steps: j.route.map((s) => ({ stepId: s.stepId, taskId: s.taskId ?? null, invocationId: s.invocationId })),
      }));
    // F09: runs pruned by retention keep attribution via the durable index.
    for (const r of data.runIndex)
      if (r.projectId === project.id && needed.has(r.id) && !jobIndex.some((j) => j.id === r.id))
        jobIndex.push(r);
    return structuredClone({
      project,
      offices: data.offices.filter((o) => o.projectId === project.id),
      bots: data.bots.filter((b) => b.projectId === project.id),
      jobs,
      jobIndex,
      invocations: data.invocations.filter((i) =>
        data.jobs.some((j) => j.id === i.jobId && j.projectId === project.id),
      ),
      events,
      artifacts: data.artifacts.filter((a) => a.projectId === project.id),
      links: data.links.filter((l) => l.projectId === project.id),
    });
  }

  invocationsOf(jobId: string): MuxBotInvocation[] {
    return (this.data?.invocations ?? []).filter((i) => i.jobId === jobId);
  }

  async createProject(input: unknown): Promise<MuxBotProjectDetail> {
    const v = mbObject(input, 'project');
    const requestId = mbId(v.requestId, 'requestId');
    const name = mbName(v.name, 'name');
    if (!isMuxBotTemplate(v.templateId)) throw new MuxBotValidationError('invalid-input', 'templateId');
    const templateId: MuxBotTemplateId = v.templateId;
    if (this.isTradingQuarantined()) {
      if (
        templateId === 'trading' ||
        isBuiltInTradingWorkGraph(v.workGraph as never) ||
        (Array.isArray(v.enabledToolIds) && v.enabledToolIds.some(isReservedTradingWorkspaceToolId))
      ) {
        this.denyTrading();
      }
      const initial = await this.load();
      const existingId = initial.requestIndex[requestId];
      if (existingId && isBuiltInTradingProject(initial.projects.find((x) => x.id === existingId))) {
        this.denyTrading();
      }
    }
    const tradingCatalog = templateId === 'trading' ? await this.deps.tradingCatalog?.() : undefined;
    let workspaceRef: MuxBotWorkspaceRef | null = null;
    if (v.workspaceRef !== undefined && v.workspaceRef !== null) {
      const w = mbObject(v.workspaceRef, 'workspaceRef');
      if (w.kind !== 'registry') throw new MuxBotValidationError('invalid-input', 'workspaceRef.kind');
      const projectId = mbId(w.projectId, 'workspaceRef.projectId');
      if (this.deps.workspaceExists && !(await this.deps.workspaceExists(projectId)))
        throw new MuxBotValidationError('workspace-unavailable', 'The chosen workspace is not authorized.');
      workspaceRef = { kind: 'registry', projectId, label: mbName(w.label ?? projectId, 'workspaceRef.label') };
    }
    // Trading Studio requires a workspace for provider sessions
    // (TradingService.start law). Omitted binding auto-resolves the
    // canonical Trading workspace; an explicit null stays scene-only.
    if (workspaceRef === null && v.workspaceRef === undefined && templateId === 'trading')
      workspaceRef = (await this.deps.defaultWorkspaceRef?.('trading')) ?? null;
    return this.mutate(async (data) => {
      const existing = data.requestIndex[requestId];
      if (existing) {
        const p = data.projects.find((x) => x.id === existing);
        if (p) return this.detailOf(data, p);
      }
      const now = this.now();
      const project: MuxBotProject = {
        id: this.id(),
        schemaVersion: MUXBOT_SCHEMA_VERSION,
        revision: 1,
        name,
        templateId,
        workspaceRef,
        connectorRefs: [],
        officeIds: [],
        enabledToolIds: ['files', 'output', 'tests'],
        camera: { x: 0, y: 0, scale: 1 },
        createdAt: now,
        updatedAt: now,
      };
      const office = (type: MuxBotOfficeType, name: string, profile: MuxBotOffice['workflowProfile'], department: MuxBotDepartment | null, capabilities: readonly string[], position: { x: number; y: number }, parent: string | null): MuxBotOffice => ({
        id: this.id(),
        projectId: project.id,
        revision: 1,
        type,
        officeClass: officeClassFor(type),
        department: type === 'management' ? null : department,
        capabilities: type === 'management' ? [] : [...capabilities],
        name,
        description: '',
        workflowProfile: profile,
        position,
        parentManagementOfficeId: parent,
        slots: emptySlots(type),
        enabled: true,
      });
      const mgmt = office('management', 'Management', 'custom', null, [], { x: 0, y: 0 }, null);
      const offices: MuxBotOffice[] = [mgmt];
      if (templateId === 'coding') {
        // Work offices stack under their management office by default.
        offices.push(office('work', 'Development', 'coding', 'development', DEPARTMENT_CAPABILITIES.development, nextOfficePosition(offices, 'work', { x: 0, y: MANAGEMENT_SIZE.h + OFFICE_GAP }), mgmt.id));
      }
      if (templateId === 'trading') {
        // Trading Studio = configuration over the generic Office Operating
        // Layer: 3 functional offices, explicit seat roles, a declared work
        // graph. No Trading route or runner branch exists.
        project.enabledToolIds = ['output'];
        const byKey = new Map<string, MuxBotOffice>([['management', mgmt]]);
        for (const spec of TRADING_OFFICES) {
          if (spec.type !== 'work') continue;
          const o = office('work', spec.name, 'trading', spec.department, spec.capabilities, nextOfficePosition(offices, 'work', { x: 0, y: MANAGEMENT_SIZE.h + OFFICE_GAP }), mgmt.id);
          offices.push(o);
          byKey.set(spec.key, o);
        }
        for (const seat of TRADING_TOPOLOGY) {
          const home = byKey.get(seat.office)!;
          const provider = tradingCatalog?.providers.find(p => p.providerId === seat.provider && p.auth.provenance === 'subscription');
          const model = provider?.models.find(m => seat.model === 'spark' ? /spark.*1[._-]3|1[._-]3.*spark/i.test(m.displayName + m.modelId) : new RegExp(`gpt[ -]?6.*${seat.model}`, 'i').test(m.displayName + m.modelId));
          const levels = model?.reasoning?.status === 'supported' ? model.reasoning.options : [];
          const bot: MuxBotAssignment = {
            id: this.id(), projectId: project.id, officeId: home.id, slotKey: seat.slot, revision: 1,
            name: seat.name, enabled: seat.role === 'coordinator' || !!model,
            engineKind: seat.role === 'coordinator' ? 'coordinator' : 'provider',
            providerId: seat.provider, connectionId: model?.connectionId ?? null, accountId: model?.accountId ?? null,
            modelId: model?.modelId ?? null, providerLabel: provider?.label ?? null, modelLabel: model?.displayName ?? null,
            roleId: defaultRoleFor(seat.slot), seatRole: seat.seatRole, specialization: seat.specialty,
            ...(seat.role !== 'coordinator' ? { tradingRole: seat.role, reasoning: levels.length ? { mode: 'native' as const, nativeValue: levels.at(-1)!.nativeValue } : { mode: 'providerDefault' as const } } : {}),
            instructions: 'Binance Spot Lab. Public research only. Never access credentials, execute shell trading commands, place orders, change risk limits, or force a trade. WAIT / NO_TRADE is a valid result. Follow the structured host packet for this step.',
            workspaceBinding: { kind: 'inherit' }, permissionPolicy: 'ask', connectorSelection: [],
          };
          data.bots.push(bot); home.slots[seat.slot] = bot.id;
        }
        project.workGraph = tradingWorkGraph({ researchRisk: byKey.get('research-risk')!.id, quantExecution: byKey.get('quant-execution')!.id });
      }
      data.projects.push(project);
      for (const o of offices) {
        data.offices.push(o);
        project.officeIds.push(o.id);
      }
      data.requestIndex[requestId] = project.id;
      data.selectedProjectId = project.id;
      this.appendEvent(data, project.id, 'project', 'info', { action: 'created', name, templateId });
      return this.detailOf(data, project);
    });
  }

  async selectProject(projectId: string | null): Promise<{ selectedProjectId: string | null }> {
    if (projectId !== null) await this.openProject(projectId);
    return this.mutate((data) => {
      if (projectId !== null) this.project(data, projectId);
      data.selectedProjectId = projectId;
      return { selectedProjectId: data.selectedProjectId };
    });
  }

  async updateProject(input: unknown): Promise<MuxBotProjectDetail> {
    const v = mbObject(input, 'project');
    const projectId = mbId(v.projectId, 'projectId');
    if (
      this.isTradingQuarantined() &&
      (v.templateId === 'trading' ||
        isBuiltInTradingWorkGraph(v.workGraph as never) ||
        (Array.isArray(v.enabledToolIds) && v.enabledToolIds.some(isReservedTradingWorkspaceToolId)))
    ) {
      this.denyTrading();
    }
    return this.mutate(async (data) => {
      const p = this.assertProjectMutable(data, projectId);
      this.checkRevision(p, typeof v.revision === 'number' ? v.revision : undefined, 'Workspace');
      if (v.name !== undefined) p.name = mbName(v.name, 'name');
      if (v.camera !== undefined) p.camera = mbCamera(v.camera);
      if (v.workspaceRef !== undefined) {
        if (v.workspaceRef === null) {
          p.workspaceRef = null;
        } else {
          const w = mbObject(v.workspaceRef, 'workspaceRef');
          if (w.kind !== 'registry') throw new MuxBotValidationError('invalid-input', 'workspaceRef.kind');
          const registryId = mbId(w.projectId, 'workspaceRef.projectId');
          if (this.deps.workspaceExists && !(await this.deps.workspaceExists(registryId)))
            throw new MuxBotValidationError('workspace-unavailable', 'The chosen workspace is not authorized.');
          p.workspaceRef = { kind: 'registry', projectId: registryId, label: mbName(w.label ?? registryId, 'workspaceRef.label') };
        }
      }
      if (v.enabledToolIds !== undefined) {
        const ids = Array.isArray(v.enabledToolIds) ? v.enabledToolIds : [];
        p.enabledToolIds = [
          ...new Set(
            ids.map((x) => {
              if (!isMuxBotToolId(x)) throw new MuxBotValidationError('invalid-input', 'enabledToolIds');
              return x;
            }),
          ),
        ];
      }
      p.revision += 1;
      p.updatedAt = this.now();
      return this.detailOf(data, p);
    });
  }

  /**
   * WORKGRAPH VERSION LAW (R4 §A/B/D/E): upgrade ONLY the project's persisted
   * FUTURE work graph when it predates the current contract — offices, seats,
   * bindings, workspaceRef and every historical job/route/event stay exactly
   * as recorded. Returns 'current' when nothing was required, 'upgraded' with
   * the before/after versions, or 'incompatible' when no supported upgrade
   * path exists (the caller then blocks admission — never a silent stale
   * graph).
   */
  async upgradeProjectWorkGraph(projectId: string): Promise<{ state: 'absent' | 'current' | 'upgraded' | 'incompatible'; from: number | null; to: number | null }> {
    if (this.isTradingQuarantined()) {
      const detail = await this.projectDetail(projectId);
      if (isBuiltInTradingProject(detail.project)) this.denyTrading();
    }
    return this.mutate((data) => {
      const p = this.assertProjectMutable(data, projectId);
      let g = p.workGraph ?? null;
      if (p.templateId === 'trading' && (g === null || g.version > MUXBOT_WORKGRAPH_VERSION))
        throw new MuxBotValidationError('workgraph-migration-required', 'TRADING_PROJECT_GRAPH_INVALID');
      if (g === null) return { state: 'absent' as const, from: null, to: null };
      if (!isStaleWorkGraph(g) || p.templateId === 'trading' && g.version === MUXBOT_WORKGRAPH_VERSION) {
        let remediated = false;
        if (p.templateId === 'trading') {
          const reviewGraph = upgradeTradingReviewGraph(g);
          if (reviewGraph !== null) { g = reviewGraph; remediated = true; }
          // Missing built-in scope predates scoped public research. Preserve
          // explicitly configured scopes, all custom capability declarations,
          // and the complete historical run ledger.
          const capabilities = g.capabilities?.map(c => {
            if (c.scope !== undefined || c.owner !== 'office' || c.seatRole !== 'researcher' || !['public-research', 'source-verification'].includes(c.id)) return c;
            remediated = true;
            return { ...c, scope: { allowNativeTools: ['web_search'], dataClassification: 'public' as const, maxResultBytes: MUXBOT_LIMITS.resultSummary } };
          });
          if (remediated) g = { ...g, capabilities };
          this.assertTradingProjectGraph({ ...p, workGraph: g });
        }
        // Capability & Assistance layer backfill: a CURRENT trading graph
        // that predates the capability registry gains ONLY the template's
        // capability configuration — the user's packets/relations/decision
        // gate are preserved exactly. Non-trading graphs derive their
        // registry from office capability tags (no write needed).
        if (p.templateId === 'trading' && g.capabilities === undefined) {
          const rr = g.packets.find((x) => x.seatRole === 'researcher')?.allowedOfficeIds[0] ?? null;
          const qe = g.packets.find((x) => x.seatRole === 'executor' || x.capability === 'execution')?.allowedOfficeIds[0] ?? null;
          if (rr !== null && qe !== null) {
            const cfg = tradingWorkGraph({ researchRisk: rr, quantExecution: qe }).capabilities;
            p.workGraph = { ...g, capabilities: cfg };
            p.revision += 1;
            p.updatedAt = this.now();
            this.appendEvent(data, p.id, 'project', 'info', { action: 'workgraph-capability-backfill', fromVersion: g.version, capabilities: (cfg ?? []).map((c) => c.id) });
            return { state: 'upgraded' as const, from: g.version, to: g.version };
          }
        }
        if (remediated) {
          p.workGraph = g;
          p.revision += 1;
          p.updatedAt = this.now();
          this.appendEvent(data, p.id, 'project', 'info', { action: 'workgraph-review-assistance-backfill', fromVersion: g.version });
          return { state: 'upgraded' as const, from: g.version, to: g.version };
        }
        return { state: 'current' as const, from: g.version, to: g.version };
      }
      const from = g.version;
      if (p.templateId === 'trading') {
        // Deterministic rebuild on the workspace's REAL office ids — packet
        // office lists identify Research&Risk vs Quant&Execution; the current
        // template supplies the gated structure (activation + decisionPrompt).
        const packetOffice = (taskIds: readonly string[]): string | null => {
          for (const id of taskIds) {
            const pkt = g.packets.find((x) => x.taskId === id);
            const oid = pkt?.allowedOfficeIds[0];
            if (oid !== undefined && p.officeIds.includes(oid)) return oid;
          }
          return null;
        };
        const researchRisk = packetOffice(['research', 'challenge', 'risk']) ?? g.packets.find((x) => x.seatRole === 'researcher')?.allowedOfficeIds[0] ?? null;
        const quantExecution = packetOffice(['quant', 'proposal']) ?? g.packets.find((x) => x.seatRole === 'executor' || x.capability === 'execution')?.allowedOfficeIds[0] ?? null;
        if (researchRisk === null || quantExecution === null) {
          this.appendEvent(data, p.id, 'project', 'info', { action: 'workgraph-migration-required', reason: 'office-shape-unrecognized', fromVersion: from });
          return { state: 'incompatible' as const, from, to: null };
        }
        const upgraded = tradingWorkGraph({ researchRisk, quantExecution });
        this.assertTradingProjectGraph({ ...p, workGraph: upgraded });
        p.workGraph = upgraded;
        p.revision += 1;
        p.updatedAt = this.now();
        this.appendEvent(data, p.id, 'project', 'info', {
          action: 'workgraph-upgraded', fromVersion: from, toVersion: upgraded.version,
          packets: upgraded.packets.map((x) => ({ taskId: x.taskId, seatRole: x.seatRole, activation: x.activation ?? null })),
        });
        return { state: 'upgraded' as const, from, to: upgraded.version };
      }
      // No supported upgrade path for this template — admission blocks.
      this.appendEvent(data, p.id, 'project', 'info', { action: 'workgraph-migration-required', reason: 'unsupported-template', templateId: p.templateId, fromVersion: from });
      return { state: 'incompatible' as const, from, to: null };
    }, true);
  }

  async deleteProject(input: unknown): Promise<{ deleted: true }> {
    const v = mbObject(input, 'project');
    const projectId = mbId(v.projectId, 'projectId');
    return this.mutate((data) => {
      const p = this.assertProjectMutable(data, projectId);
      this.checkRevision(p, typeof v.revision === 'number' ? v.revision : undefined, 'Workspace');
      if (this.deps.jobActive?.(projectId))
        throw new MuxBotValidationError('busy', 'Stop the active task before deleting this workspace.');
      const keep = (x: { projectId: string }) => x.projectId !== projectId;
      data.projects = data.projects.filter((p) => p.id !== projectId);
      data.offices = data.offices.filter(keep);
      data.bots = data.bots.filter(keep);
      const jobIds = new Set(data.jobs.filter((j) => j.projectId === projectId).map((j) => j.id));
      data.jobs = data.jobs.filter(keep);
      data.invocations = data.invocations.filter((i) => !jobIds.has(i.jobId));
      data.events = data.events.filter(keep);
      data.artifacts = data.artifacts.filter(keep);
      for (const [k, val] of Object.entries(data.requestIndex)) if (val === projectId) delete data.requestIndex[k];
      if (data.selectedProjectId === projectId)
        data.selectedProjectId = data.projects[0]?.id ?? null;
      return { deleted: true };
    });
  }

  // ── Offices ─────────────────────────────────────────────────────────────
  async createOffice(input: unknown): Promise<MuxBotProjectDetail> {
    const v = mbObject(input, 'office');
    const projectId = mbId(v.projectId, 'projectId');
    if (!isMuxBotOfficeType(v.type)) throw new MuxBotValidationError('invalid-input', 'type');
    const officeType: MuxBotOfficeType = v.type;
    if (this.isTradingQuarantined() && v.workflowProfile === 'trading') this.denyTrading();
    const name = v.name === undefined ? (officeType === 'management' ? 'Management' : 'Work Office') : mbName(v.name, 'name');
    return this.mutate((data) => {
      const p = this.assertProjectMutable(data, projectId);
      const offices = data.offices.filter((o) => o.projectId === projectId);
      if (officeType === 'management' && offices.some((o) => o.type === 'management'))
        throw new MuxBotValidationError('invalid-input', 'A workspace has at most one Management office.');
      let parent: string | null = null;
      if (officeType === 'work') {
        const requested = v.parentManagementOfficeId;
        if (requested !== undefined && requested !== null) {
          const mgmt = this.office(data, projectId, mbId(requested, 'parentManagementOfficeId'));
          if (mgmt.type !== 'management') throw new MuxBotValidationError('invalid-input', 'parent must be a Management office');
          parent = mgmt.id;
        } else {
          parent = offices.find((o) => o.type === 'management')?.id ?? null;
        }
      }
      const near =
        v.near !== undefined
          ? mbPosition(v.near)
          : parent !== null
            ? (() => {
                const m = this.office(data, projectId, parent);
                return { x: m.position.x, y: m.position.y + MANAGEMENT_SIZE.h + OFFICE_GAP };
              })()
            : undefined;
      const profile =
        officeType === 'management'
          ? 'custom'
          : v.workflowProfile === undefined
            ? 'custom'
            : isMuxBotWorkflowProfile(v.workflowProfile)
              ? v.workflowProfile
              : (() => { throw new MuxBotValidationError('invalid-input', 'workflowProfile'); })();
      const spec = profileSpec(profile);
      // Office function: department + bounded capabilities (work offices).
      // Absent department → deterministic default from the profile.
      if (v.department !== undefined && v.department !== null && !isMuxBotDepartment(v.department))
        throw new MuxBotValidationError('invalid-input', 'department');
      const department: MuxBotDepartment | null = officeType === 'management' ? null : isMuxBotDepartment(v.department) ? v.department : departmentForProfile(profile);
      const capabilities = officeType === 'management' ? [] : v.capabilities !== undefined ? parseCapabilities(v.capabilities) : isMuxBotDepartment(v.department) ? [...DEPARTMENT_CAPABILITIES[v.department]] : [];
      const office: MuxBotOffice = {
        id: this.id(),
        projectId,
        revision: 1,
        type: officeType,
        officeClass: officeClassFor(officeType),
        department,
        capabilities,
        name,
        description:
          v.description === undefined
            ? officeType === 'work' ? spec.purpose : ''
            : mbText(v.description, MUXBOT_LIMITS.officeDescription, 'description'),
        workflowProfile: officeType === 'work' ? profile : 'custom',
        position: nextOfficePosition(offices, officeType, near),
        parentManagementOfficeId: parent,
        slots: emptySlots(officeType),
        enabled: true,
      };
      data.offices.push(office);
      p.officeIds.push(office.id);
      // Profile tool suggestions land as enabled tools; the user can change
      // them in the Tools dialog. Never enables connector/provider work.
      if (officeType === 'work')
        p.enabledToolIds = [...new Set([...p.enabledToolIds, ...spec.suggestedToolIds])].slice(0, 16);
      p.revision += 1;
      p.updatedAt = this.now();
      this.appendEvent(data, projectId, 'project', 'info', { action: 'office-created', office: office.name, officeType: office.type, officeClass: office.officeClass, department: office.department });
      return this.detailOf(data, p);
    });
  }

  async updateOffice(input: unknown): Promise<MuxBotProjectDetail> {
    const v = mbObject(input, 'office');
    const projectId = mbId(v.projectId, 'projectId');
    const officeId = mbId(v.officeId, 'officeId');
    if (this.isTradingQuarantined() && v.workflowProfile === 'trading') this.denyTrading();
    return this.mutate((data) => {
      this.assertProjectMutable(data, projectId);
      const o = this.office(data, projectId, officeId);
      if (this.isTradingQuarantined() && isBuiltInTradingOffice(o)) this.denyTrading();
      this.checkRevision(o, typeof v.revision === 'number' ? v.revision : undefined, 'Office');
      if (v.name !== undefined) o.name = mbName(v.name, 'name');
      if (v.description !== undefined) o.description = mbText(v.description, MUXBOT_LIMITS.officeDescription, 'description');
      if (v.workflowProfile !== undefined) {
        if (o.type !== 'work' || !isMuxBotWorkflowProfile(v.workflowProfile))
          throw new MuxBotValidationError('invalid-input', 'workflowProfile');
        o.workflowProfile = v.workflowProfile;
      }
      if (v.department !== undefined) {
        if (o.type !== 'work' || !isMuxBotDepartment(v.department))
          throw new MuxBotValidationError('invalid-input', 'Only Work offices carry a department.');
        o.department = v.department;
        // Department drives capability suggestions: when the caller does not
        // pass an explicit list, re-derive the bounds from the new department
        // so a rename never leaves mismatched stale capabilities behind.
        if (v.capabilities === undefined) o.capabilities = [...DEPARTMENT_CAPABILITIES[v.department]];
      }
      if (v.capabilities !== undefined) {
        if (o.type !== 'work') throw new MuxBotValidationError('invalid-input', 'Management is the control plane and carries no domain capabilities.');
        o.capabilities = parseCapabilities(v.capabilities);
      }
      if (v.enabled !== undefined) {
        if (typeof v.enabled !== 'boolean') throw new MuxBotValidationError('invalid-input', 'enabled');
        o.enabled = v.enabled;
      }
      if (v.parentManagementOfficeId !== undefined) {
        if (o.type !== 'work') throw new MuxBotValidationError('invalid-input', 'only work offices link to management');
        if (v.parentManagementOfficeId === null) o.parentManagementOfficeId = null;
        else {
          const mgmt = this.office(data, projectId, mbId(v.parentManagementOfficeId, 'parentManagementOfficeId'));
          if (mgmt.type !== 'management') throw new MuxBotValidationError('invalid-input', 'parent must be a Management office');
          o.parentManagementOfficeId = mgmt.id;
        }
      }
      o.revision += 1;
      return this.detailOf(data, this.project(data, projectId));
    });
  }

  /** Geometry-only move: authority, identity and routing never change. */
  async moveOffice(input: unknown): Promise<MuxBotProjectDetail> {
    const v = mbObject(input, 'office');
    const projectId = mbId(v.projectId, 'projectId');
    const officeId = mbId(v.officeId, 'officeId');
    return this.mutate((data) => {
      this.assertProjectMutable(data, projectId);
      const o = this.office(data, projectId, officeId);
      if (this.isTradingQuarantined() && isBuiltInTradingOffice(o)) this.denyTrading();
      o.position = mbPosition(v.position);
      return this.detailOf(data, this.project(data, projectId));
    });
  }

  async deleteOffice(input: unknown): Promise<MuxBotProjectDetail> {
    const v = mbObject(input, 'office');
    const projectId = mbId(v.projectId, 'projectId');
    const officeId = mbId(v.officeId, 'officeId');
    return this.mutate((data) => {
      const p = this.assertProjectMutable(data, projectId);
      const o = this.office(data, projectId, officeId);
      if (this.isTradingQuarantined() && isBuiltInTradingOffice(o)) this.denyTrading();
      this.checkRevision(o, typeof v.revision === 'number' ? v.revision : undefined, 'Office');
      if (Object.values(o.slots).some((x) => x !== null))
        throw new MuxBotValidationError('busy', 'Remove the bots in this office first.');
      data.offices = data.offices.filter((x) => x.id !== officeId);
      p.officeIds = p.officeIds.filter((x) => x !== officeId);
      for (const other of data.offices.filter((x) => x.projectId === projectId))
        if (other.parentManagementOfficeId === officeId) other.parentManagementOfficeId = null;
      data.links = data.links.filter((l) => l.fromOfficeId !== officeId && l.toOfficeId !== officeId);
      p.revision += 1;
      this.appendEvent(data, projectId, 'project', 'info', { action: 'office-removed', office: o.name });
      return this.detailOf(data, p);
    });
  }

  // ── Office links (Pass-05 §12): directed Work→Work handoff edges ─────────
  // Validation: distinct ends, both Work offices in this project, no
  // duplicate pair, and enabling must not close a cycle over enabled links.

  /** True when `to` can still reach `from` through enabled edges — adding
   * from→to would then close a cycle. Deterministic DFS over enabled links. */
  private static linksReach(data: MuxBotData, projectId: string, from: string, to: string): boolean {
    const stack = [from];
    const seen = new Set<string>();
    while (stack.length > 0) {
      const cur = stack.pop()!;
      if (cur === to) return true;
      if (seen.has(cur)) continue;
      seen.add(cur);
      for (const l of data.links)
        if (l.projectId === projectId && l.enabled && l.fromOfficeId === cur) stack.push(l.toOfficeId);
    }
    return false;
  }

  async linkCreate(input: unknown): Promise<MuxBotProjectDetail> {
    const v = mbObject(input, 'link');
    const projectId = mbId(v.projectId, 'projectId');
    const fromOfficeId = mbId(v.fromOfficeId, 'fromOfficeId');
    const toOfficeId = mbId(v.toOfficeId, 'toOfficeId');
    const enabled = v.enabled === undefined ? true : v.enabled === true;
    return this.mutate((data) => {
      const p = this.assertProjectMutable(data, projectId);
      const from = this.office(data, projectId, fromOfficeId);
      const to = this.office(data, projectId, toOfficeId);
      if (this.isTradingQuarantined() && (isBuiltInTradingOffice(from) || isBuiltInTradingOffice(to))) this.denyTrading();
      if (from.id === to.id)
        throw new MuxBotValidationError('invalid-input', 'An office cannot link to itself.');
      if (from.type !== 'work' || to.type !== 'work')
        throw new MuxBotValidationError('invalid-input', 'Links join two Work offices.');
      if (data.links.some((l) => l.projectId === projectId && l.fromOfficeId === from.id && l.toOfficeId === to.id))
        throw new MuxBotValidationError('invalid-input', 'These offices are already linked.');
      if (enabled && MuxBotStore.linksReach(data, projectId, to.id, from.id))
        throw new MuxBotValidationError('invalid-input', 'This link would create a cycle.');
      const link: MuxBotOfficeLink = {
        id: this.id(),
        projectId,
        fromOfficeId: from.id,
        toOfficeId: to.id,
        kind: 'handoff',
        enabled,
        createdAt: this.now(),
      };
      data.links.push(link);
      p.revision += 1;
      this.appendEvent(data, projectId, 'route', 'info', { action: 'link-created', from: from.name || 'Work Office', to: to.name || 'Work Office' });
      return this.detailOf(data, p);
    });
  }

  async linkUpdate(input: unknown): Promise<MuxBotProjectDetail> {
    const v = mbObject(input, 'link');
    const projectId = mbId(v.projectId, 'projectId');
    const linkId = mbId(v.linkId, 'linkId');
    if (typeof v.enabled !== 'boolean') throw new MuxBotValidationError('invalid-input', 'enabled');
    const enabled = v.enabled;
    return this.mutate((data) => {
      this.assertProjectMutable(data, projectId);
      const link = data.links.find((l) => l.id === linkId && l.projectId === projectId);
      if (!link) throw new MuxBotValidationError('invalid-input', 'Unknown link.');
      if (
        this.isTradingQuarantined() &&
        (isBuiltInTradingOffice(this.office(data, projectId, link.fromOfficeId)) ||
          isBuiltInTradingOffice(this.office(data, projectId, link.toOfficeId)))
      ) {
        this.denyTrading();
      }
      if (enabled && !link.enabled) {
        link.enabled = true;
        if (MuxBotStore.linksReach(data, projectId, link.toOfficeId, link.fromOfficeId)) {
          link.enabled = false;
          throw new MuxBotValidationError('invalid-input', 'Enabling this link would create a cycle.');
        }
      } else {
        link.enabled = enabled;
      }
      this.appendEvent(data, projectId, 'route', 'info', { action: link.enabled ? 'link-enabled' : 'link-disabled', from: this.office(data, projectId, link.fromOfficeId).name, to: this.office(data, projectId, link.toOfficeId).name });
      return this.detailOf(data, this.project(data, projectId));
    });
  }

  async linkDelete(input: unknown): Promise<MuxBotProjectDetail> {
    const v = mbObject(input, 'link');
    const projectId = mbId(v.projectId, 'projectId');
    const linkId = mbId(v.linkId, 'linkId');
    return this.mutate((data) => {
      this.assertProjectMutable(data, projectId);
      const link = data.links.find((l) => l.id === linkId && l.projectId === projectId);
      if (!link) throw new MuxBotValidationError('invalid-input', 'Unknown link.');
      if (
        this.isTradingQuarantined() &&
        (isBuiltInTradingOffice(data.offices.find((o) => o.id === link.fromOfficeId)) ||
          isBuiltInTradingOffice(data.offices.find((o) => o.id === link.toOfficeId)))
      ) {
        this.denyTrading();
      }
      this.appendEvent(data, projectId, 'route', 'info', { action: 'link-removed', from: link.fromOfficeId, to: link.toOfficeId });
      data.links = data.links.filter((l) => l.id !== linkId);
      return this.detailOf(data, this.project(data, projectId));
    });
  }

  private coordinatorConfigured(): boolean {
    if (this.deps.coordinatorConfigured) return this.deps.coordinatorConfigured();
    // Preserve synchronous fixture callers; async composition must supply the current fact.
    if (!this.deps.coordinatorAvailable) return true;
    return this.deps.coordinatorAvailable() === true;
  }

  private async coordinatorMutation<T>(needed: boolean, current: () => boolean, work: (check: () => void) => Promise<T>): Promise<T> {
    const operation = conversationOperation();
    let revoked = false;
    const check = () => {
      if (!current()) throw new MuxBotValidationError('permission-denied', 'The request owner is no longer current.');
      operation?.check();
      if (needed && (revoked || !this.coordinatorConfigured()))
        throw new MuxBotValidationError('engine-unavailable', 'The decision service is not configured.');
    };
    // An invalidation remains sticky even if replacement has completed by commit.
    const unsubscribe = needed ? this.deps.onCoordinatorChange?.(() => {
      if (!this.coordinatorConfigured()) revoked = true;
    }) : undefined;
    try {
      if (!current()) throw new MuxBotValidationError('permission-denied', 'The request owner is no longer current.');
      operation?.check();
      if (needed && this.deps.coordinatorAvailable) {
        let ready = false;
        try { ready = await this.deps.coordinatorAvailable(); } catch { /* fail closed */ }
        if (!ready) throw new MuxBotValidationError('engine-unavailable', 'The decision service is not configured.');
      }
      check();
      return await work(check);
    } finally { unsubscribe?.(); }
  }

  // ── Bots ────────────────────────────────────────────────────────────────
  async assignBot(input: unknown, current: () => boolean = () => true): Promise<MuxBotProjectDetail> {
    const v = structuredClone(mbObject(input, 'bot'));
    const projectId = mbId(v.projectId, 'projectId');
    const officeId = mbId(v.officeId, 'officeId');
    const slotKey = mbId(v.slotKey, 'slotKey') as SlotKey;
    if (this.isTradingQuarantined() && v.tradingRole !== undefined && v.tradingRole !== null) this.denyTrading();
    return this.coordinatorMutation(v.engineKind === 'coordinator', current, check => this.mutate((data) => {
      this.assertProjectMutable(data, projectId);
      const o = this.office(data, projectId, officeId);
      if (this.isTradingQuarantined() && isBuiltInTradingOffice(o)) this.denyTrading();
      if (!slotsFor(o.type).includes(slotKey))
        throw new MuxBotValidationError('invalid-input', 'slotKey not in office template');
      if (o.slots[slotKey] !== null && o.slots[slotKey] !== undefined)
        throw new MuxBotValidationError('busy', 'This seat is occupied.');
      const bot = this.botFromInput(data, projectId, officeId, slotKey, v);
      o.slots[slotKey] = bot.id;
      data.bots.push(bot);
      this.appendEvent(data, projectId, 'project', 'info', { action: 'bot-created', bot: bot.name, seat: slotKey });
      return this.detailOf(data, this.project(data, projectId));
    }, false, check));
  }

  private botFromInput(
    data: MuxBotData,
    projectId: string,
    officeId: string,
    slotKey: SlotKey,
    v: Record<string, unknown>,
    existing?: MuxBotAssignment,
  ): MuxBotAssignment {
    const o = this.office(data, projectId, officeId);
    const roleId = defaultRoleFor(slotKey);
    const engineKind = v.engineKind === undefined ? (existing?.engineKind ?? 'provider') : v.engineKind;
    if (!['provider', 'local', 'coordinator'].includes(engineKind as string))
      throw new MuxBotValidationError('invalid-input', 'engineKind');
    const policy = v.permissionPolicy === undefined ? (existing?.permissionPolicy ?? 'ask') : v.permissionPolicy;
    if (!isMuxBotPermission(policy)) throw new MuxBotValidationError('invalid-input', 'permissionPolicy');
    const bind = v.workspaceBinding;
    let workspaceBinding: MuxBotAssignment['workspaceBinding'] = existing?.workspaceBinding ?? { kind: 'inherit' };
    if (bind !== undefined) {
      const b = mbObject(bind, 'workspaceBinding');
      if (b.kind === 'inherit') workspaceBinding = { kind: 'inherit' };
      else if (b.kind === 'subdir') {
        const path = mbText(b.path, 260, 'workspaceBinding.path');
        if (path.includes('..') || /^[A-Za-z]:/.test(path) || path.startsWith('/') || path.startsWith('\\'))
          throw new MuxBotValidationError('invalid-input', 'workspaceBinding.path must be a relative subfolder');
        workspaceBinding = { kind: 'subdir', path };
      } else throw new MuxBotValidationError('invalid-input', 'workspaceBinding.kind');
    }
    const providerId = v.providerId === undefined ? (existing?.providerId ?? null) : v.providerId === null ? null : mbText(v.providerId, 32, 'providerId');
    const connectionId = v.connectionId === undefined ? (existing?.connectionId ?? null) : v.connectionId === null ? null : mbText(v.connectionId, 128, 'connectionId');
    const accountId = v.accountId === undefined ? (existing?.accountId ?? null) : v.accountId === null ? null : mbText(v.accountId, 128, 'accountId');
    const modelId = v.modelId === undefined ? (existing?.modelId ?? null) : v.modelId === null ? null : mbText(v.modelId, 256, 'modelId');
    const rawReasoning = v.reasoning === undefined ? existing?.reasoning : v.reasoning;
    let reasoning: MuxBotAssignment['reasoning'];
    if (rawReasoning !== undefined) {
      const r = mbObject(rawReasoning, 'reasoning');
      if (r.mode === 'providerDefault') reasoning = { mode: 'providerDefault' };
      else if (r.mode === 'native' && typeof r.nativeValue === 'string' && /^[a-zA-Z0-9_-]{1,40}$/.test(r.nativeValue)) reasoning = { mode: 'native', nativeValue: r.nativeValue };
      else throw new MuxBotValidationError('invalid-input', 'Invalid reasoning selection.');
    }
    // SEAT ROLE (Office Operating Layer): explicit responsibility, never
    // derived from the provider/model. Management seats only control-plane
    // roles; an invalid role is rejected, not silently coerced.
    if (v.seatRole !== undefined && !isMuxBotSeatRole(v.seatRole)) throw new MuxBotValidationError('invalid-input', 'seatRole');
    const seatRole: MuxBotSeatRole = isMuxBotSeatRole(v.seatRole) ? v.seatRole : existing ? seatRoleOf(existing) : defaultSeatRole(slotKey);
    const roleIssue = validateSeatRole(o, slotKey, seatRole);
    if (roleIssue) throw new MuxBotValidationError(roleIssue.code, roleIssue.message);
    const tradingRole = this.project(data, projectId).templateId === 'trading' && engineKind !== 'coordinator' ? (SEAT_TO_TRADING[seatRole] ?? existing?.tradingRole) : existing?.tradingRole;
    this.checkEngineForSeat(engineKind as MuxBotAssignment['engineKind'], roleId, policy, { providerId, connectionId, accountId, modelId });
    const spec = v.specialization === undefined || v.specialization === null ? (existing?.specialization ?? null) : mbText(v.specialization, MUXBOT_LIMITS.specialization, 'specialization').trim() || null;
    return {
      id: existing?.id ?? this.id(),
      projectId,
      officeId,
      slotKey,
      revision: (existing?.revision ?? 0) + 1,
      name: v.name === undefined ? (existing?.name ?? defaultBotName(roleId, o)) : mbName(v.name, 'name'),
      enabled: v.enabled === undefined ? (existing?.enabled ?? true) : v.enabled === true,
      engineKind: engineKind as MuxBotAssignment['engineKind'],
      providerId,
      connectionId,
      accountId,
      modelId,
      ...(reasoning ? { reasoning } : {}),
      ...(tradingRole ? { tradingRole } : {}),
      providerLabel: v.providerLabel === undefined ? (existing?.providerLabel ?? null) : v.providerLabel === null ? null : mbText(v.providerLabel, 80, 'providerLabel'),
      modelLabel: v.modelLabel === undefined ? (existing?.modelLabel ?? null) : v.modelLabel === null ? null : mbText(v.modelLabel, 128, 'modelLabel'),
      roleId,
      seatRole,
      specialization: spec,
      instructions: v.instructions === undefined ? (existing?.instructions ?? '') : mbText(v.instructions, MUXBOT_LIMITS.instructions, 'instructions'),
      workspaceBinding,
      permissionPolicy: policy,
      connectorSelection: Array.isArray(v.connectorSelection)
        ? v.connectorSelection.map((x) => mbId(x, 'connectorSelection')).slice(0, 16)
        : (existing?.connectorSelection ?? []),
    };
  }

  async updateBot(input: unknown, current: () => boolean = () => true): Promise<MuxBotProjectDetail> {
    const v = structuredClone(mbObject(input, 'bot'));
    const projectId = mbId(v.projectId, 'projectId');
    const botId = mbId(v.botId, 'botId');
    if (this.isTradingQuarantined() && v.tradingRole !== undefined && v.tradingRole !== null) this.denyTrading();
    const original = this.bot(await this.load(), projectId, botId);
    const revision = original.revision;
    const disableOnly = v.enabled === false && Object.keys(v).every(k => ['projectId', 'botId', 'enabled', 'revision'].includes(k));
    const coordinator = !disableOnly && (v.engineKind ?? original.engineKind) === 'coordinator';
    return this.coordinatorMutation(coordinator, current, check => this.mutate((data) => {
      this.assertProjectMutable(data, projectId);
      const existing = this.bot(data, projectId, botId);
      if (
        this.isTradingQuarantined() &&
        (isBuiltInTradingBot(existing) || isBuiltInTradingOffice(this.office(data, projectId, existing.officeId)))
      ) {
        this.denyTrading();
      }
      if (coordinator) this.checkRevision(existing, revision, 'Bot');
      if (disableOnly) {
        this.checkRevision(existing, typeof v.revision === 'number' ? v.revision : undefined, 'Bot');
        existing.enabled = false;
        existing.revision += 1;
        return this.detailOf(data, this.project(data, projectId));
      }
      this.checkRevision(existing, typeof v.revision === 'number' ? v.revision : undefined, 'Bot');
      const next = this.botFromInput(data, projectId, existing.officeId, existing.slotKey, v, existing);
      data.bots = data.bots.map((b) => (b.id === botId ? next : b));
      return this.detailOf(data, this.project(data, projectId));
    }, false, check));
  }

  /**
   * Seat/engine gate — both directions, on assign, update and move:
   * coordinator seats only run the decision service; provider seats require a
   * live subscription-proven binding; read-only is enforceable only locally.
   */
  private checkEngineForSeat(
    engineKind: MuxBotAssignment['engineKind'],
    roleId: string,
    policy: MuxBotAssignment['permissionPolicy'],
    binding: { providerId: string | null; connectionId: string | null; accountId: string | null; modelId: string | null },
  ): void {
    if (engineKind === 'coordinator' && roleId !== 'coordinator')
      throw new MuxBotValidationError('invalid-input', 'The decision service is only valid for a Coordinator seat.');
    // Coordinator SEAT may run Jev, a provider model or the local engine —
    // the role is fixed, the engine is a choice (Pass-04 §11). Jev stays a
    // coordinator-only engine, never a normal inference row.
    if (engineKind === 'coordinator' && !this.coordinatorConfigured())
      throw new MuxBotValidationError('engine-unavailable', 'The decision service is not configured.');
    if (engineKind === 'provider') {
      if (policy === 'readonly')
        throw new MuxBotValidationError('invalid-input', 'Read-only permission is enforceable only for the local engine.');
      // Workspace containment (F01): no provider engine can combine
      // no-prompts approval with a bounded filesystem scope. 'full' would
      // silently map to a machine-wide mode (dangerFullAccess) — the option
      // is disabled for provider seats rather than silently widening
      // authority. Approval behavior and containment stay separated:
      // 'ask'/'scoped-auto' keep workspace-write.
      if (policy === 'full')
        throw new MuxBotValidationError(
          'invalid-input',
          'Full auto is not available for provider engines — it removes workspace containment. Use Ask each time or Auto in workspace scope, or assign the local engine.',
        );
      if (!binding.providerId || !binding.connectionId || !binding.modelId)
        throw new MuxBotValidationError('invalid-input', 'Provider engines require provider, connection and model selections.');
      const facts = this.deps.providerFacts?.(binding.providerId);
      if (facts !== undefined) {
        if (facts === null || facts.provenance !== 'subscription')
          throw new MuxBotValidationError('sign-in-required', facts?.reason ?? 'This provider is not signed in.');
        if (facts.connectionId !== binding.connectionId)
          throw new MuxBotValidationError('stale-binding', 'The provider connection changed; pick the engine again.');
        if (binding.accountId && facts.accountId && facts.accountId !== binding.accountId)
          throw new MuxBotValidationError('stale-binding', 'The signed-in account changed; pick the engine again.');
      }
    }
  }

  async moveBot(input: unknown, current: () => boolean = () => true): Promise<MuxBotProjectDetail> {
    const v = structuredClone(mbObject(input, 'bot'));
    const projectId = mbId(v.projectId, 'projectId');
    const botId = mbId(v.botId, 'botId');
    const officeId = mbId(v.officeId, 'officeId');
    const slotKey = mbId(v.slotKey, 'slotKey') as SlotKey;
    const original = this.bot(await this.load(), projectId, botId);
    const revision = original.revision;
    return this.coordinatorMutation(original.engineKind === 'coordinator', current, check => this.mutate((data) => {
      this.assertProjectMutable(data, projectId);
      const b = this.bot(data, projectId, botId);
      if (original.engineKind === 'coordinator') this.checkRevision(b, revision, 'Bot');
      const target = this.office(data, projectId, officeId);
      const from = this.office(data, projectId, b.officeId);
      if (
        this.isTradingQuarantined() &&
        (isBuiltInTradingBot(b) || isBuiltInTradingOffice(target) || isBuiltInTradingOffice(from))
      ) {
        this.denyTrading();
      }
      if (!slotsFor(target.type).includes(slotKey))
        throw new MuxBotValidationError('invalid-input', 'slotKey not in office template');
      if (target.slots[slotKey] !== null && target.slots[slotKey] !== undefined)
        throw new MuxBotValidationError('busy', 'This seat is occupied.');
      const roleId = defaultRoleFor(slotKey);
      this.checkEngineForSeat(b.engineKind, roleId, b.permissionPolicy, b);
      // The seat's responsibility travels with it — and must stay lawful in
      // the target office (no domain seat may enter the control plane).
      const roleIssue = validateSeatRole(target, slotKey, seatRoleOf(b));
      if (roleIssue) throw new MuxBotValidationError(roleIssue.code, roleIssue.message);
      from.slots[b.slotKey] = null;
      b.officeId = officeId;
      b.slotKey = slotKey;
      b.roleId = roleId;
      b.revision += 1;
      target.slots[slotKey] = b.id;
      // §E4: seat moves are product facts — record one minimal event so the
      // activity log and future replay frames can show the move truthfully
      // (project-scoped, jobId null; no animation frames are stored).
      this.appendEvent(
        data,
        projectId,
        'project',
        'info',
        {
          action: 'bot-moved',
          bot: b.name,
          from: from.name ?? from.type,
          fromOfficeId: from.id,
          to: target.name ?? target.type,
          toOfficeId: target.id,
          seat: slotKey,
        },
        { botId: b.id },
      );
      return this.detailOf(data, this.project(data, projectId));
    }, false, check));
  }

  async removeBot(input: unknown): Promise<MuxBotProjectDetail> {
    const v = mbObject(input, 'bot');
    const projectId = mbId(v.projectId, 'projectId');
    const botId = mbId(v.botId, 'botId');
    return this.mutate((data) => {
      this.assertProjectMutable(data, projectId);
      const b = this.bot(data, projectId, botId);
      this.checkRevision(b, typeof v.revision === 'number' ? v.revision : undefined, 'Bot');
      const o = this.office(data, projectId, b.officeId);
      if (this.isTradingQuarantined() && (isBuiltInTradingBot(b) || isBuiltInTradingOffice(o))) this.denyTrading();
      if (o.slots[b.slotKey] === b.id) o.slots[b.slotKey] = null;
      data.bots = data.bots.filter((x) => x.id !== botId);
      this.appendEvent(data, projectId, 'project', 'info', { action: 'bot-removed', bot: b.name });
      return this.detailOf(data, this.project(data, projectId));
    });
  }

  // ── Instruction artifacts (Pass-04 §06) ───────────────────────────────────
  /** Bounded project-scoped artifact; content is plain markdown, never a
   * provider credential or workspace path. Jobs reference it by id and the
   * runner treats the content as an untrusted user brief. */
  async artifactPut(input: unknown): Promise<MuxBotArtifact> {
    const v = mbObject(input, 'artifact');
    const projectId = mbId(v.projectId, 'projectId');
    const name = mbName(v.name ?? 'Studio instructions', 'name');
    const content = mbText(v.content, MUXBOT_LIMITS.artifactBytes, 'content');
    if (content.trim().length === 0)
      throw new MuxBotValidationError('invalid-input', 'artifact content required');
    return this.mutate((data) => {
      this.assertProjectMutable(data, projectId);
      const mine = data.artifacts.filter((a) => a.projectId === projectId);
      if (mine.length >= MUXBOT_LIMITS.artifactsPerProject)
        throw new MuxBotValidationError('invalid-input', 'Too many stored artifacts — remove one first.');
      const artifact: MuxBotArtifact = {
        id: this.id(),
        projectId,
        kind: 'studio-instruction',
        name,
        mimeType: 'text/markdown',
        bytes: Buffer.byteLength(content, 'utf8'),
        sha256: createHash('sha256').update(content, 'utf8').digest('hex'),
        content,
        createdAt: this.now(),
      };
      data.artifacts.push(artifact);
      return artifact;
    });
  }

  artifactContent(projectId: string, artifactId: string): MuxBotArtifact | undefined {
    return this.data?.artifacts.find((a) => a.projectId === projectId && a.id === artifactId);
  }

  async artifactDelete(input: unknown): Promise<MuxBotProjectDetail> {
    const v = mbObject(input, 'artifact');
    const projectId = mbId(v.projectId, 'projectId');
    const artifactId = mbId(v.artifactId, 'artifactId');
    return this.mutate((data) => {
      this.assertProjectMutable(data, projectId);
      if (!data.artifacts.some((a) => a.projectId === projectId && a.id === artifactId))
        throw new MuxBotValidationError('invalid-input', 'artifact not found');
      data.artifacts = data.artifacts.filter((a) => a.id !== artifactId);
      return this.detailOf(data, this.project(data, projectId));
    });
  }

  // ── Jobs & invocations (runner-facing; CAS enforced on user edits) ────────
  async createJob(job: MuxBotJob): Promise<MuxBotJob> {
    return this.mutate((data) => {
      this.assertProjectMutable(data, job.projectId);
      if (this.isTradingQuarantined() && this.isQuarantinedJobInData(data, job)) this.denyTrading();
      const dup = data.jobs.find(
        (j) => j.projectId === job.projectId && j.clientRequestId === job.clientRequestId,
      );
      if (dup) {
        if (this.isTradingQuarantined() && this.isQuarantinedJobInData(data, dup)) this.denyTrading();
        return dup;
      }
      // F04: Studio admission is atomic in the durable layer — under the
      // mutation queue a second team start can never observe a stale read and
      // create a duplicate live job, whatever its clientRequestId.
      if (job.targetMode === 'team') {
        const live = data.jobs.find(
          (j) => j.projectId === job.projectId && j.targetMode === 'team' && !isTerminalJob(j.state),
        );
        if (live) return live;
      }
      const created: MuxBotJob = { ...job, workspaceReadPolicyVersion: 1 };
      data.jobs.push(created);
      this.appendEvent(data, job.projectId, 'job', 'info', { action: 'created', objective: job.objective.slice(0, 200) }, { jobId: job.id });
      this.retainJobs(data, job.projectId);
      return created;
    });
  }

  /**
   * F09: bound durable run history inside the serialized mutation. Terminal
   * unpinned jobs beyond MUXBOT_LIMITS.jobsPerProject are pruned
   * oldest-first; each pruned run leaves a compact immutable index entry so
   * retained events still resolve run metadata (F08). The run's invocations
   * go with its body. Active/running and pinned runs are never pruned.
   */
  private retainJobs(data: MuxBotData, projectId: string): void {
    const mine = data.jobs.filter((j) => j.projectId === projectId);
    const excess = mine.length - MUXBOT_LIMITS.jobsPerProject;
    if (excess <= 0) return;
    const prunable = mine
      .filter((j) => isTerminalJob(j.state) && j.pinned !== true)
      .sort((a, b) => a.createdAt.localeCompare(b.createdAt) || a.id.localeCompare(b.id));
    const pruned = prunable.slice(0, excess);
    if (pruned.length === 0) return;
    const prunedIds = new Set(pruned.map((j) => j.id));
    const indexed = new Set(data.runIndex.map((r) => r.id));
    for (const j of pruned)
      if (!indexed.has(j.id))
        data.runIndex.push({
          id: j.id,
          projectId: j.projectId,
          objective: j.objective.slice(0, 512),
          createdAt: j.createdAt,
          finishedAt: j.finishedAt,
          state: j.state,
          snapshot: j.snapshot,
          // R2-04: compact step refs so retained events keep task/invocation
          // attribution after the route body is gone.
          steps: j.route.map((s) => ({ stepId: s.stepId, taskId: s.taskId ?? null, invocationId: s.invocationId })),
        });
    data.jobs = data.jobs.filter((j) => !prunedIds.has(j.id));
    data.invocations = data.invocations.filter((i) => !prunedIds.has(i.jobId));
    // Bound the index itself — oldest entries age out beyond the cap.
    const projectIndex = data.runIndex
      .filter((r) => r.projectId === projectId)
      .sort((a, b) => a.createdAt.localeCompare(b.createdAt) || a.id.localeCompare(b.id));
    const drop = new Set(projectIndex.slice(0, Math.max(0, projectIndex.length - MUXBOT_LIMITS.runIndexPerProject)).map((r) => r.id));
    if (drop.size > 0) {
      data.runIndex = data.runIndex.filter((r) => !drop.has(r.id));
      // R2-04 horizon coherence: a retained event may NEVER reference run
      // metadata beyond the index horizon — events of a dropped run leave at
      // the same boundary so History never sees a dangling job/task ref.
      data.events = data.events.filter((e) => e.projectId !== projectId || e.jobId === null || !drop.has(e.jobId));
    }
    this.appendEvent(data, projectId, 'system', 'info', { action: 'retention', prunedJobs: pruned.length });
  }

  /** F09: pin/unpin exempts a run from retention sweeps (user-facing). */
  async jobPin(input: unknown): Promise<MuxBotProjectDetail> {
    const v = mbObject(input, 'jobPin');
    const projectId = mbId(v.projectId, 'projectId');
    const jobId = mbId(v.jobId, 'jobId');
    const pinned = v.pinned === true;
    return this.mutate((data) => {
      this.assertProjectMutable(data, projectId);
      const job = data.jobs.find((j) => j.id === jobId && j.projectId === projectId);
      if (!job) throw new MuxBotValidationError('not-found', 'Task not found.');
      if (this.isTradingQuarantined() && this.isQuarantinedJobInData(data, job)) this.denyTrading();
      job.pinned = pinned;
      return this.detailOf(data, this.project(data, projectId));
    });
  }

  async getJob(projectId: string, jobId: string): Promise<{ job: MuxBotJob; invocations: MuxBotInvocation[] }> {
    const data = await this.load();
    const job = data.jobs.find((j) => j.id === jobId && j.projectId === projectId);
    if (!job) throw new MuxBotValidationError('not-found', 'Task not found.');
    return { job, invocations: data.invocations.filter((i) => i.jobId === jobId) };
  }

  /** Runner-facing invocation upsert; bounded receipts per invocation. */
  async upsertInvocation(inv: MuxBotInvocation): Promise<void> {
    return this.mutate((data) => {
      if (this.isTradingQuarantined()) {
        const job = data.jobs.find((j) => j.id === inv.jobId);
        if (
          (job && this.isQuarantinedJobInData(data, job)) ||
          isBuiltInTradingBot(data.bots.find((b) => b.id === inv.botId)) ||
          inv.expectedResultContract?.id?.startsWith('trading.')
        ) {
          this.denyTrading();
        }
      }
      if (inv.toolReceipts.length > MUXBOT_LIMITS.receiptsPerInvocation)
        inv.toolReceipts = inv.toolReceipts.slice(-MUXBOT_LIMITS.receiptsPerInvocation);
      const i = data.invocations.findIndex((x) => x.id === inv.id);
      if (i >= 0) data.invocations[i] = inv;
      else data.invocations.push(inv);
    });
  }

  /** Receipt truth and its replay representation share one durable commit. */
  async recordToolReceipt(projectId: string, inv: MuxBotInvocation, receipt: MuxBotToolReceipt): Promise<MuxBotActivityEvent> {
    const snapshot = structuredClone(inv);
    return this.mutate(data => {
      this.assertProjectMutable(data, projectId);
      if (this.isTradingQuarantined()) {
        const job = data.jobs.find((j) => j.id === snapshot.jobId);
        if (
          (job && this.isQuarantinedJobInData(data, job)) ||
          isBuiltInTradingBot(data.bots.find((b) => b.id === snapshot.botId)) ||
          snapshot.expectedResultContract?.id?.startsWith('trading.')
        ) {
          this.denyTrading();
        }
      }
      snapshot.toolReceipts = snapshot.toolReceipts.slice(-MUXBOT_LIMITS.receiptsPerInvocation);
      const index = data.invocations.findIndex(i => i.id === snapshot.id);
      if (index >= 0) data.invocations[index] = snapshot;
      else data.invocations.push(snapshot);
      return this.appendEvent(data, projectId, 'tool', 'receipt', sourceReceiptPayload(receipt), { jobId: snapshot.jobId, botId: snapshot.botId, stepId: snapshot.stepId });
    });
  }

  /** Runner mutation: projectId+jobId fence, no user CAS. */
  async mutateJob<T>(projectId: string, jobId: string, fn: (job: MuxBotJob, data: MuxBotData) => T): Promise<T> {
    return this.mutate(async (data) => {
      this.assertProjectMutable(data, projectId);
      const job = data.jobs.find((j) => j.id === jobId && j.projectId === projectId);
      if (!job) throw new MuxBotValidationError('not-found', 'Task not found.');
      if (this.isTradingQuarantined() && this.isQuarantinedJobInData(data, job)) this.denyTrading();
      const before = structuredClone(job.workGraph);
      const result = await fn(job, data);
      this.recordWorkGraphTransitions(data, job, before);
      return result;
    });
  }

  /** State and its causal event commit together, including terminal/restart
   * settlement. Projection consumes these bounded records, never final state. */
  private recordWorkGraphTransitions(data: MuxBotData, job: MuxBotJob, before: MuxBotJob['workGraph'], restart = false): void {
    // Package/review/decision state shares the same durable commit as its
    // replay fact, including branches with no subsequent runner event.
    for (const field of ['packages', 'reviews', 'decisions', 'declined', 'followUps'] as const) {
      const oldRows = before?.[field] ?? {}, rows = job.workGraph?.[field] ?? {};
      for (const id of new Set([...Object.keys(oldRows), ...Object.keys(rows)])) {
        const prev = (oldRows as Record<string, unknown>)[id], record = (rows as Record<string, unknown>)[id];
        if (JSON.stringify(prev) === JSON.stringify(record)) continue;
        this.appendEvent(data, job.projectId, 'route', 'decision', {
          action: 'work-graph-state', graphVersion: 1, field, key: id, record: record === undefined ? null : structuredClone(record),
          recovery: restart ? 'restart' : null,
        }, { jobId: job.id });
      }
    }
    const emit = (action: string, payload: Record<string, unknown>) => this.appendEvent(data, job.projectId, 'capability', 'decision', { action, lifecycleVersion: 1, ...payload }, { jobId: job.id });
    for (const [id, rec] of Object.entries(job.workGraph?.assist ?? {})) {
      const prev = before?.assist?.[id];
      if (JSON.stringify(prev) === JSON.stringify(rec)) continue;
      const action = !prev ? 'assistance-requested' : restart ? 'restart-interrupted' : rec.returned && !prev.returned ? 'result-returned' : rec.helperStarted && !prev.helperStarted ? 'helper-started' : rec.state !== prev.state ? `assistance-${rec.state}` : 'assistance-linked';
      // Context is already minimized; omit it from lifecycle events entirely.
      const { context: _context, ...record } = rec;
      emit(action, { assistanceId: id, capability: rec.requiredCapability, workPackageId: rec.parentWorkPackageId,
        sourceOfficeId: rec.sourceOfficeId, targetOfficeId: rec.targetOfficeId, targetBotId: rec.targetBotId,
        modelCall: false, record: structuredClone(record) });
    }
    for (const [id, rec] of Object.entries(job.workGraph?.obligations ?? {})) {
      const prev = before?.obligations?.[id];
      if (JSON.stringify(prev) === JSON.stringify(rec)) continue;
      const action = !prev ? rec.parentAssistanceId ? 'nested-obligation-created' : 'obligation-created' : rec.settledAt !== null ? rec.status === 'resolved' || rec.status === 'waived' ? 'obligation-resolved' : 'obligation-failed' : rec.assistanceId !== prev.assistanceId ? 'obligation-linked-to-assistance' : rec.status === 'escalated' ? 'escalation-created' : 'obligation-updated';
      emit(action, { obligationId: id, record: structuredClone(rec) });
    }
    for (const [id, rec] of Object.entries(job.workGraph?.recovery ?? {})) {
      if (JSON.stringify(before?.recovery?.[id]) !== JSON.stringify(rec)) emit(`recovery-${rec.state ?? 'started'}`, { failedStepId: id, record: structuredClone(rec) });
    }
    const escalations = job.workGraph?.escalations ?? [];
    if (JSON.stringify(before?.escalations ?? []) !== JSON.stringify(escalations))
      emit(escalations.length < (before?.escalations.length ?? 0) ? 'escalation-resolved' : 'escalation-created', { escalations: structuredClone(escalations) });
  }

  async findJobByRequest(projectId: string, clientRequestId: string): Promise<MuxBotJob | null> {
    const data = await this.load();
    return data.jobs.find((j) => j.projectId === projectId && j.clientRequestId === clientRequestId) ?? null;
  }

  async activeJob(): Promise<MuxBotJob | null> {
    const data = await this.load();
    return data.jobs.find((j) => !isTerminalJob(j.state)) ?? null;
  }

  async listActivity(projectId: string, jobId?: string): Promise<MuxBotActivityEvent[]> {
    const data = await this.load();
    return data.events.filter((e) => e.projectId === projectId && (jobId === undefined || e.jobId === jobId));
  }

  appendEvent(
    data: MuxBotData,
    projectId: string,
    kind: MuxBotActivityEvent['kind'],
    evidenceClass: MuxBotActivityEvent['evidenceClass'],
    payload: Record<string, unknown>,
    ids?: { jobId?: string | null; botId?: string | null; stepId?: string | null },
  ): MuxBotActivityEvent {
    const event: MuxBotActivityEvent = {
      eventId: this.id(),
      projectId,
      jobId: ids?.jobId ?? null,
      botId: ids?.botId ?? null,
      stepId: ids?.stepId ?? null,
      seq: ++this.seq,
      at: this.now(),
      kind,
      // F12: payloads persist + feed the History index — credential-shaped
      // substrings (Authorization/Bearer/token=…) are redacted at the
      // boundary, never stored.
      payload: redactPayload(payload),
      evidenceClass,
    };
    data.events.push(event);
    const own = data.events.filter((e) => e.projectId === projectId);
    if (own.length > MUXBOT_LIMITS.eventsPerProject) {
      const drop = own.length - MUXBOT_LIMITS.eventsPerProject;
      // Trading replay and the terminal outbox need complete causal history
      // while a run body is retained. Project provenance has no job body to
      // age with. This is a soft event cap: only archived-run events may leave;
      // the existing job/index retention horizon remains unchanged.
      const retainedTradingJobs = data.projects.find(p => p.id === projectId)?.templateId === 'trading'
        ? new Set(data.jobs.filter(j => j.projectId === projectId).map(j => j.id)) : null;
      let removed = 0;
      data.events = data.events.filter((e) => {
        if (e.projectId === projectId && removed < drop
          && (!retainedTradingJobs || e.jobId !== null && !retainedTradingJobs.has(e.jobId))) {
          removed++;
          return false;
        }
        return true;
      });
    }
    return event;
  }

  async emitActivity(
    projectId: string,
    kind: MuxBotActivityEvent['kind'],
    evidenceClass: MuxBotActivityEvent['evidenceClass'],
    payload: Record<string, unknown>,
    ids?: { jobId?: string | null; botId?: string | null; stepId?: string | null },
  ): Promise<MuxBotActivityEvent> {
    return this.mutate((data) => {
      this.assertProjectMutable(data, projectId);
      if (this.isTradingQuarantined()) {
        if (ids?.jobId) {
          const j = data.jobs.find((x) => x.id === ids.jobId);
          if (j && this.isQuarantinedJobInData(data, j)) this.denyTrading();
        }
        if (ids?.botId && isBuiltInTradingBot(data.bots.find((b) => b.id === ids.botId))) this.denyTrading();
      }
      return this.appendEvent(data, projectId, kind, evidenceClass, payload, ids);
    });
  }

  /** A Trading terminal outbox retries a committed fact after interruption.
   * Dedupe and append share this store's existing serialization boundary. */
  async emitTradingActivityOnce(projectId: string, jobId: string, commitId: string, payload: Record<string, unknown>): Promise<MuxBotActivityEvent> {
    if (this.isTradingQuarantined()) this.denyTrading();
    return this.mutate(data => {
      const previous = data.events.find(e => e.projectId === projectId && e.jobId === jobId && e.payload.tradingCommitId === commitId);
      return previous ?? this.appendEvent(data, projectId, 'tool', 'runtime', { ...payload, tradingCommitId: commitId }, { jobId });
    });
  }

  // ── Mux Meter ledger ─────────────────────────────────────────────────────
  /** Idempotent usage append: one canonical record per `dedupeKey`. A live
   * runtime snapshot upserts over the same key rather than double-counting;
   * per-project cap bounds the ledger alongside the event history. */
  async appendUsage(record: MuxUsageRecord): Promise<void> {
    await this.mutate((data) => {
      this.assertProjectMutable(data, record.projectId);
      if (this.isTradingQuarantined() && record.jobId) {
        const j = data.jobs.find((x) => x.id === record.jobId);
        if (j && this.isQuarantinedJobInData(data, j)) this.denyTrading();
      }
      const at = data.usage.findIndex((u) => u.dedupeKey === record.dedupeKey || u.id === record.id);
      // A field absent from the newer observation must NOT erase a previously
      // reported one — strip undefined so upserts only refine known values.
      const clean = Object.fromEntries(Object.entries(record).filter(([, v]) => v !== undefined)) as MuxUsageRecord;
      if (at >= 0) {
        data.usage[at] = { ...data.usage[at], ...clean };
      } else {
        data.usage.push(record);
      }
      const own = data.usage.filter((u) => u.projectId === record.projectId);
      if (own.length > MUXBOT_LIMITS.usagePerProject) {
        let drop = own.length - MUXBOT_LIMITS.usagePerProject;
        data.usage = data.usage.filter((u) => u.projectId !== record.projectId || drop-- <= 0);
      }
    });
  }

  async listUsage(projectId: string, jobId?: string): Promise<MuxUsageRecord[]> {
    const data = await this.load();
    return data.usage.filter((u) => u.projectId === projectId && (jobId === undefined || u.jobId === jobId));
  }

  async rawData(): Promise<MuxBotData> {
    return this.load();
  }

  /** Read a durable snapshot for cross-store routing. Waits for in-flight
   * mutations and refuses to expose memory that has not reached disk. */
  async committedSnapshot(): Promise<MuxBotData> {
    const work = this.tail.then(async () => {
      const data = await this.load();
      if (this.lagging) throw new MuxBotValidationError('persistence', 'Studio state is not durably committed.');
      return structuredClone(data);
    });
    this.tail = work.catch(() => undefined);
    return work;
  }
}

export interface MuxBotProjectDetail {
  readonly project: MuxBotProject;
  readonly offices: readonly MuxBotOffice[];
  readonly bots: readonly MuxBotAssignment[];
  readonly jobs: readonly MuxBotJob[];
  readonly jobIndex: readonly import('../../muxbot/contracts.js').MuxBotJobIndexEntry[];
  readonly invocations: readonly import('../../muxbot/contracts.js').MuxBotInvocation[];
  readonly events: readonly MuxBotActivityEvent[];
  readonly artifacts: readonly MuxBotArtifact[];
  readonly links: readonly MuxBotOfficeLink[];
}

export function emptySlots(type: MuxBotOfficeType): Record<string, string | null> {
  return Object.fromEntries(slotsFor(type).map((s) => [s, null]));
}

export function isTerminalJob(state: MuxBotJob['state']): boolean {
  return ['completed', 'failed', 'cancelled', 'interrupted', 'outcome-unknown'].includes(state);
}

export function defaultBotName(roleId: string, office: MuxBotOffice): string {
  const base =
    roleId === 'manager' ? 'Manager' :
    roleId === 'supervisor' ? 'Supervisor' :
    roleId === 'coordinator' ? 'Coordinator' :
    roleId === 'advisor' ? 'Advisor' : 'Worker';
  const count = Object.entries(office.slots).filter(([k, v]) => v !== null && defaultRoleFor(k as SlotKey) === roleId).length;
  return count > 0 ? `${base} ${count + 1}` : base;
}

/**
 * Office Operating Layer migration — deterministic, idempotent, LIVE ROWS
 * ONLY. A recognized Management office becomes MANAGEMENT; every other office
 * becomes WORK with a profile-derived department and NO capability narrowing
 * (capabilities [] = general, so legacy work offices stay eligible for every
 * package). Seat roles are derived from the structural slot (or the legacy
 * trading marker). Jobs, snapshots, run index and events are never touched —
 * history is immutable.
 */
export function migrateOfficeLayer(
  data: MuxBotData,
  options?: { readonly preserveTrading?: boolean },
): { readonly officesNormalized: number; readonly seatRolesDefaulted: number; readonly fromVersion: number | null } {
  const fromVersion = typeof data.officeLayerVersion === 'number' ? data.officeLayerVersion : null;
  const preserveTrading = options?.preserveTrading === true;
  const tradingProjectIds = preserveTrading
    ? new Set(data.projects.filter(isBuiltInTradingProject).map((p) => p.id))
    : new Set<string>();
  let officesNormalized = 0;
  let seatRolesDefaulted = 0;
  let skippedQuarantinedMigration = false;
  for (const o of data.offices) {
    if (preserveTrading && (tradingProjectIds.has(o.projectId) || isBuiltInTradingOffice(o))) {
      if (o.officeClass !== officeClassFor(o.type)) skippedQuarantinedMigration = true;
      continue;
    }
    if (normalizeOfficeInPlace(o)) officesNormalized++;
  }
  for (const b of data.bots) {
    if (preserveTrading && (tradingProjectIds.has(b.projectId) || isBuiltInTradingBot(b))) {
      if (!isMuxBotSeatRole(b.seatRole)) skippedQuarantinedMigration = true;
      continue;
    }
    if (!isMuxBotSeatRole(b.seatRole)) {
      b.seatRole = defaultSeatRole(b.slotKey, b.tradingRole ?? null);
      seatRolesDefaulted++;
    }
  }
  if (!skippedQuarantinedMigration) {
    data.officeLayerVersion = MUXBOT_OFFICE_LAYER_VERSION;
  }
  return { officesNormalized, seatRolesDefaulted, fromVersion };
}

/** Validate the persisted file; corruption quarantines upstream (JsonStore). */
export function validateMuxBotData(raw: unknown, options?: { readonly preserveTrading?: boolean }): MuxBotData {
  const v = mbObject(raw, 'muxbot');
  if (v.schemaVersion !== MUXBOT_SCHEMA_VERSION)
    throw new MuxBotValidationError('unsupported', `schemaVersion ${String(v.schemaVersion)}`);
  const preserveTrading = options?.preserveTrading === true;
  const data: MuxBotData = {
    schemaVersion: MUXBOT_SCHEMA_VERSION,
    ...(typeof v.officeLayerVersion === 'number' ? { officeLayerVersion: v.officeLayerVersion } : {}),
    revision: typeof v.revision === 'number' ? v.revision : 0,
    selectedProjectId: typeof v.selectedProjectId === 'string' ? (v.selectedProjectId as string) : null,
    projects: Array.isArray(v.projects) ? (v.projects as MuxBotProject[]) : [],
    offices: Array.isArray(v.offices) ? (v.offices as MuxBotOffice[]) : [],
    bots: Array.isArray(v.bots) ? (v.bots as MuxBotAssignment[]) : [],
    jobs: Array.isArray(v.jobs) ? (v.jobs as MuxBotJob[]) : [],
    invocations: Array.isArray(v.invocations) ? (v.invocations as MuxBotInvocation[]) : [],
    events: Array.isArray(v.events) ? (v.events as MuxBotActivityEvent[]) : [],
    artifacts: Array.isArray(v.artifacts) ? (v.artifacts as MuxBotArtifact[]) : [],
    links: Array.isArray(v.links) ? (v.links as MuxBotOfficeLink[]) : [],
    // Pre-retention files have no runIndex — heal to an empty index.
    runIndex: Array.isArray(v.runIndex) ? (v.runIndex as MuxBotJobIndexEntry[]) : [],
    // Pre-ledger files have no usage rows — heal to an empty ledger.
    usage: Array.isArray(v.usage) ? (v.usage as MuxUsageRecord[]) : [],
    requestIndex:
      typeof v.requestIndex === 'object' && v.requestIndex !== null && !Array.isArray(v.requestIndex)
        ? { ...(v.requestIndex as Record<string, string>) }
        : {},
  };
  const projectIds = new Set(data.projects.map((p) => p.id));
  const tradingProjectIds = preserveTrading
    ? new Set(data.projects.filter(isBuiltInTradingProject).map((p) => p.id))
    : new Set<string>();
  data.offices = data.offices.filter((o) => projectIds.has(o.projectId));
  data.bots = data.bots.filter((b) => projectIds.has(b.projectId));
  data.jobs = data.jobs.filter((j) => projectIds.has(j.projectId));
  if (preserveTrading && tradingProjectIds.size > 0) {
    const validArtifacts = data.artifacts.filter((a) => projectIds.has(a.projectId));
    const nonTradingArtifacts = validArtifacts.filter((a) => !tradingProjectIds.has(a.projectId));
    const keptNonTrading = new Set(nonTradingArtifacts.slice(-500));
    data.artifacts = validArtifacts.filter((a) => tradingProjectIds.has(a.projectId) || keptNonTrading.has(a));
  } else {
    data.artifacts = data.artifacts.filter((a) => projectIds.has(a.projectId)).slice(-500);
  }
  data.runIndex = data.runIndex.filter((r) => projectIds.has(r.projectId ?? ''));
  data.usage = data.usage.filter((u) => projectIds.has(u.projectId));
  // Links whose endpoints vanished are dead rows — drop them; any residual
  // cycle is also healed (routing falls back to declaration order anyway).
  const officeIds = new Set(data.offices.map((o) => o.id));
  data.links = data.links.filter(
    (l) =>
      (preserveTrading && tradingProjectIds.has(l.projectId)) ||
      (l.kind === 'handoff' &&
        projectIds.has(l.projectId) &&
        officeIds.has(l.fromOfficeId) &&
        officeIds.has(l.toOfficeId) &&
        l.fromOfficeId !== l.toOfficeId),
  );
  // Older files predate office profiles / job artifact refs — heal defaults.
  for (const o of data.offices) {
    if (preserveTrading && (tradingProjectIds.has(o.projectId) || isBuiltInTradingOffice(o))) continue;
    if (!isMuxBotWorkflowProfile(o.workflowProfile) || o.type === 'management') o.workflowProfile = 'custom';
  }
  migrateOfficeLayer(data, { preserveTrading });
  for (const j of data.jobs) {
    if (
      preserveTrading &&
      (tradingProjectIds.has(j.projectId) ||
        isBuiltInTradingJob(
          j,
          data.projects.find((p) => p.id === j.projectId),
          data.offices,
          data.bots,
          data.invocations,
        ))
    ) {
      continue;
    }
    if (typeof j.instructionArtifactId !== 'string') (j as { instructionArtifactId: string | null }).instructionArtifactId = null;
    // Pass-05 §11 owner fields — absent on pre-Pass-05 jobs.
    const jj = j as { ownerOfficeId?: unknown; ownerBotId?: unknown };
    if (typeof jj.ownerOfficeId !== 'string') jj.ownerOfficeId = null;
    if (typeof jj.ownerBotId !== 'string') jj.ownerBotId = null;
  }
  const seatOwner = new Set<string>();
  for (const o of data.offices) {
    if (preserveTrading && (tradingProjectIds.has(o.projectId) || isBuiltInTradingOffice(o))) continue;
    const slots = emptySlots(o.type);
    for (const [key, botId] of Object.entries(o.slots ?? {})) {
      if (!(key in slots)) continue;
      if (botId === null) continue;
      const bot = data.bots.find((b) => b.id === botId && b.projectId === o.projectId);
      const seatKey = `${o.id}:${key}`;
      if (!bot || seatOwner.has(botId) || seatOwner.has(seatKey)) continue;
      slots[key] = botId;
      seatOwner.add(botId);
      seatOwner.add(seatKey);
    }
    o.slots = slots;
  }
  for (const p of data.projects) {
    if (preserveTrading && tradingProjectIds.has(p.id)) continue;
    p.officeIds = p.officeIds.filter((id) => data.offices.some((o) => o.id === id && o.projectId === p.id));
    if (!p.camera || !Number.isFinite(p.camera.x) || !Number.isFinite(p.camera.y) || !Number.isFinite(p.camera.scale) || p.camera.scale < MUXBOT_LIMITS.scaleMin || p.camera.scale > MUXBOT_LIMITS.scaleMax)
      p.camera = { x: 0, y: 0, scale: 1 };
  }
  if (data.selectedProjectId !== null && !projectIds.has(data.selectedProjectId)) data.selectedProjectId = null;
  return data;
}
