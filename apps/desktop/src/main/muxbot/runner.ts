import { updateWorkAdmission } from '../update-work-admission.js';
// MuxBot runner (contract §19–§21). ONE job at a time, serial steps, finite
// compiled route. Relays are pure code. Jev choices are bounded and never
// generate prose. Every state transition persists through MuxBotStore so a
// restart produces INTERRUPTED, never a phantom success.

import { createHash, randomUUID } from 'node:crypto';
import { isPersistenceError } from '@muse-code-desktop/persistence';
import { MuxBotStore, type MuxBotProjectDetail } from './store.js';
import { BotInvoker, MuxBotInvokeError, type InvokeRequest, type InvokeResult } from './invoker.js';
import { compileRoute, orderOfficesByLinks, resolveOfficeTail, resolveDispatchTail, seatBot, type RouteInput } from './route.js';
import { applyWorkGraphTemplate, extractJson, fallbackDispatchPlan, parseDispatchPlan } from './plan.js';
import { decisionPackageIds, decisionRecordReady, evaluateDecisionReadiness } from '../../muxbot/decision-readiness.js';
import { admittedSourceReceipt } from '../../muxbot/source-events.js';
import { acceptNativeResult } from './accepted-result.js';
import { resultContract, resultSchema, tradingStageContract } from '../trading/result-contract.js';
import { MuxBotCoordinatorPort, type MuxBotChoiceOption } from './coordinator-port.js';
import { JEV_MODEL } from '../jev-savings-provider.js';
import { assertTradingAutomationReady } from '../trading/authority.js';
import type { TradingRunnerContextRequest, TradingRunnerToolsPort, TradingRunnerSurfaceRequest } from '../trading/runner-port.js';
import type { ProviderToolSurface } from '../providers/core.js';
import type { TradingInvocationPhase } from '../trading/tool-policy.js';
import {
  authorizeHandoff,
  canAuthor,
  chooseReviewer,
  dispatchNeedsDecision,
  isCoordinatorDomainWork,
  isManagement,
  officeFacts,
  packageReadiness,
  parseCapabilityRequest,
  parseFollowUpRequest,
  parseReviewVerdict,
  reviewTransition,
  seatRoleOf,
  settleWorkGraphPackages,
  settleWorkGraphAssistance,
  synthesisReadiness,
  validatePlan,
  type ExecutionFact,
  type HandoffContext,
  type PackageFacts,
} from '../../muxbot/office-layer.js';
import { resolveBotWorkspace, type ResolvedWorkspace, type WorkspaceResolver } from './workspace.js';
import {
  MUXBOT_LIMITS,
  MuxBotValidationError,
  isStaleWorkGraph,
  isExecutionPacket,
  isPacketDecisionActivation,
  redactSecretShape,
  OBLIGATION_BLOCKING,
  type MuxBotAssignment,
  type MuxBotAssistanceRecord,
  type MuxBotEvent,
  type MuxBotInvocation,
  type MuxBotJob,
  type MuxBotJobState,
  type MuxBotOffice,
  type MuxBotPendingApproval,
  type MuxBotRelationKind,
  type MuxBotRouteStep,
  type MuxBotTaskRequest,
  type MuxBotWorkGraphState,
} from '../../muxbot/contracts.js';
import { MuxCapabilityService, capabilityRegistry, compileAssistanceScope, isNonDelegable, capabilityRecoveryEligible, sanitizeAssistanceText } from './capability.js';
import { assistanceContext, compileHelperPolicy, emptyHelperSurface } from './assistance-policy.js';
import { maturePacketContext } from './mature-packets.js';
import { capabilityDiscoveryPrompt } from './capability-prompt.js';
import { promptEvidenceText, promptJson } from './prompt-data.js';
import {
  BUILT_IN_TRADING_ERROR_CODE,
  BUILT_IN_TRADING_UNAVAILABLE_MESSAGE,
  isBuiltInTradingBot,
  isBuiltInTradingJob,
  isBuiltInTradingOffice,
  isBuiltInTradingProject,
  isBuiltInTradingTaskRequest,
  type BuiltInTradingPolicy,
} from '../../shared/built-in-trading-policy.js';

export interface RunnerDeps {
  readonly store: MuxBotStore;
  readonly invoker: BotInvoker;
  readonly coordinator: MuxBotCoordinatorPort | null;
  readonly workspace: WorkspaceResolver;
  readonly emit: (event: MuxBotEvent) => void;
  readonly now?: () => number;
  readonly id?: () => string;
  /** Workspace automation interlock (main-process only; the renderer cannot
   * reach it). Production keeps the default — Trading automation stays
   * closed until provider tool isolation is verified. Deterministic tests
   * inject a no-op to drive the generic layer with fake engines. */
  readonly automationInterlock?: (detail: MuxBotProjectDetail) => void;
  /** Trading role tool isolation port (main-process only). Present = the
   * gateway-backed compiler; a marked seat whose surface cannot compile
   * fails closed before any provider session opens. */
  readonly tradingTools?: TradingRunnerToolsPort;
  /** Capability & Assistance layer: the generic capability resolver +
   * AssistanceRequest ledger. Present = mux_* lanes on tool surfaces, the
   * output marker lane, assistance materialization and bounded recovery. */
  readonly capability?: MuxCapabilityService;
  readonly builtInTradingPolicy?: BuiltInTradingPolicy;
}

/** Default interlock: the Trading qualification gate — open only while a
 * real isolation stack (runner tools port) is wired into this process. */
function defaultAutomationInterlock(isolated: boolean, detail: MuxBotProjectDetail): void {
  if (detail.project.templateId === 'trading') assertTradingAutomationReady(isolated);
}

const TERMINAL: readonly MuxBotJobState[] = ['completed', 'failed', 'cancelled', 'interrupted', 'outcome-unknown'];

/** Local save failure is 'persistence' — never provider transport/auth. */
function failureCode(error: unknown): string {
  if (isPersistenceError(error)) return 'persistence';
  if (error instanceof MuxBotInvokeError || error instanceof MuxBotValidationError) return error.code;
  return 'transport';
}
const EMPTY_CONTROL: { readonly stoppedBots: ReadonlySet<string>; readonly stoppedOffices: ReadonlySet<string> } = { stoppedBots: new Set(), stoppedOffices: new Set() };

/**
 * Role-law gate for provider-native approval subjects (Muse MSP
 * `shell | fileAccess | network | process | tool`). A trading-role seat's
 * forbidden native capabilities — shell/process execution, arbitrary
 * filesystem, private-network reach — are a POLICY VIOLATION, never an
 * "allowed-but-sensitive" human prompt: denied on the wire, the invocation
 * dies. Public-network and role-MCP `tool` subjects keep the normal
 * human-approval lane.
 */
function privateHost(host: string): boolean {
  const h = host.toLowerCase().replace(/^\[|\]$/g, '');
  return h === 'localhost' || h === '0.0.0.0' || h === '::1' || h === '' ||
    h.endsWith('.local') || h.endsWith('.internal') || h.endsWith('.localhost') ||
    /^127\./.test(h) || /^10\./.test(h) || /^192\.168\./.test(h) ||
    /^169\.254\./.test(h) || /^172\.(1[6-9]|2\d|3[01])\./.test(h) || /^::ffff:/.test(h) ||
    /^fc|^fd|^fe80/.test(h);
}
export function isForbiddenRoleSubject(subject: MuxBotPendingApproval['subject'] | undefined, role?: string): boolean {
  const kind = subject?.kind;
  // R5-E (RR-E-D1): a restricted trading role has only two declared
  // approval lanes — the bounded MCP 'tool' lane and research's
  // public-network grant. A provider-native approval whose subject is
  // MISSING, unknown, or unclassifiable can never be proven safe, so it
  // fails closed rather than minting a human prompt. role === undefined
  // (non-trading invocation, test-only here) keeps the permissive legacy
  // default — this gate is only ever called inside a tradingRole check.
  if (kind === undefined) return role !== undefined;
  if (kind === 'tool') return false;
  if (/^unknown|unclassif/i.test(kind)) return true;
  // The wire kind is an open enum ('shell', 'shell_command', 'process*',
  // 'fileAccess', 'terminal', 'commandExecution', 'powershell', 'exec*',
  // 'filesystem-write', ...) — match the forbidden families, not spellings.
  if (/^(shell|terminal|process|exec|command|powershell|file)/i.test(kind)) return true;
  if (kind === 'network') {
    // Role law: only research may reach public network targets; every other
    // trading role is loopback-via-MCP only, so ANY native network request
    // is a violation. For research, private/loopback targets stay forbidden.
    if (role !== 'research') return true;
    let host = subject?.host ?? '';
    if (host === '' && typeof subject?.url === 'string') {
      try { host = new URL(subject.url).hostname; } catch { return true; }
    }
    if (privateHost(host)) return true;
    return false;
  }
  // Any other kind is unclassified: on a restricted role it cannot be ruled
  // safe → closed. Non-trading callers (role undefined) pass through.
  return role !== undefined;
}

/** Native search/browser/research-agent activity families — provider-native
 * items that arrive as TOOL ACTIVITY (never through the approval lane, so
 * the subject gate cannot see them). Codex emits item.type 'webSearch',
 * 'imageGeneration', 'collabAgentToolCall'; titles may name the tool. */
const FORBIDDEN_NATIVE_SEARCH_ACTIVITY = /web.?search|browser|image.?generation|collab.?agent|deep.?research/i;

/** Native EXECUTION/WRITE activity families (R5-F, RR-E-D1): provider items
 * that represent a shell/terminal/process or a native filesystem write.
 * Codex emits item.type 'commandExecution' -> receipt kind 'terminal' and
 * 'fileChange'/'applyPatch' -> 'diff'/'files'; copilot marks shell calls
 * 'terminal' too. These are forbidden for EVERY trading role — research's
 * declared native lane is search only, never shell or file writes. */
const FORBIDDEN_NATIVE_EXECUTION_KIND = /^(terminal|diff|files|process|shell|command[_-]?execution|powershell|file[_-]?change)/i;
const FORBIDDEN_NATIVE_EXECUTION_TITLE = /terminal|shell|powershell|command[ _-]?execution|file[ _-]?change|apply[ _-]?patch/i;

/** Defense-in-depth (R4 §I + R5): a native capability observed on a trading
 * seat outside its declared lane is a POLICY VIOLATION — the session
 * surface already disables it (codex web_search:'disabled' +
 * threadPolicy never/read-only), so any item that still lands is denied on
 * the wire: invocation terminalizes, package fails 'role-policy-violation',
 * no human prompt, no result accepted. Research's native web_search is its
 * declared lane, so search families exempt it — execution families do
 * not. */
export function isForbiddenRoleToolActivity(receipt: { readonly kind?: string; readonly title?: string }, role?: string): boolean {
  if (role === undefined) return false;
  const kind = receipt.kind ?? '';
  const probe = `${kind} ${receipt.title ?? ''}`;
  if (FORBIDDEN_NATIVE_EXECUTION_KIND.test(kind) || FORBIDDEN_NATIVE_EXECUTION_TITLE.test(probe)) return true;
  return role !== 'research' && FORBIDDEN_NATIVE_SEARCH_ACTIVITY.test(probe);
}

// ── IR-08 — GENERIC HELPER CAPABILITY POLICY ───────────────────────────────
// Every assistance invocation runs under an explicit AssistanceScope —
// independent of tradingRole. Provider-native authority is closed; bounded
// host tools have exact identities and retain their own gateway checks.
const HELPER_EXECUTION_KIND = /^(terminal|diff|files|process|shell|command[_-]?execution|powershell|file[_-]?change|exec)/i;
const HELPER_EXECUTION_TITLE = /terminal|shell|powershell|command[ _-]?execution|file[ _-]?change|apply[ _-]?patch|execute/i;
const HELPER_SEARCH_KIND = /web.?search|browser|image.?generation|collab.?agent|deep.?research/i;

/** Only exact scoped host-tool receipts pass the defense-in-depth gate. */
export function isForbiddenHelperActivity(receipt: { readonly kind?: string; readonly title?: string }, scope: { readonly allowNativeTools: readonly string[]; readonly allowedToolIds?: readonly string[] }): boolean {
  const kind = receipt.kind ?? '';
  const probe = `${kind} ${receipt.title ?? ''}`;
  if (HELPER_EXECUTION_KIND.test(kind) || HELPER_EXECUTION_TITLE.test(probe)) return true;
  if (HELPER_SEARCH_KIND.test(probe))
    return !(scope.allowNativeTools.includes('web_search') &&
      (/^web[_-]?search$/i.test(kind) || (['generic', 'tool'].includes(kind) && receipt.title === 'web_search')) &&
      !/browser|image.?generation|collab.?agent|deep.?research/i.test(probe));
  // Only the host capability/gateway lane is intrinsically classified.
  // Unknown provider-native receipts never acquire authority by omission.
  return !['tool', 'mcp', 'mcp_tool_call'].includes(kind) ||
    !['mux_list_capabilities', 'mux_request_capability', ...(scope.allowedToolIds ?? [])].includes(receipt.title ?? '');
}

/** Helper lane — APPROVAL subjects: no human prompt may ever be minted for
 * a helper's forbidden native ask; subjectless/unknown kinds fail closed. */
export function isForbiddenHelperSubject(_subject: MuxBotPendingApproval['subject'] | undefined, _scope: { readonly allowNativeTools: readonly string[]; readonly allowedNetworkHosts: readonly string[] }): boolean {
  // Helpers have no approval/action authority, including unknown subjects.
  return true;
}

/** R3-F01 / R2-01 — the honest terminal code for an unsatisfied required set:
 * 'dependency-blocked' when the packet's own dependency chain is the cause,
 * 'required-review-incomplete' when a required independent review never
 * passed, 'required-packet-missing' for every other unmet execution
 * contract. */
function requiredFailure(missing: readonly { taskId: string; state: string; unmet: readonly { taskId: string; state: string }[] | null; review: string | null }[]): { code: string; message: string } {
  const dep = missing.find((m) => m.unmet !== null);
  if (dep !== undefined)
    return { code: 'dependency-blocked', message: `Required packet "${dep.taskId}" is blocked — dependencies never completed: ${dep.unmet!.map((u) => `${u.taskId} (${u.state})`).join(', ')}.` };
  const rev = missing.find((m) => m.review !== null);
  if (rev !== undefined)
    return { code: 'required-review-incomplete', message: `Required packet "${rev.taskId}" completed but its required independent review is ${rev.review}.` };
  return { code: 'required-packet-missing', message: `Required packet${missing.length > 1 ? 's' : ''} did not complete: ${missing.map((m) => `${m.taskId} (${m.state})`).join(', ')}.` };
}

/** Strict Management-decision parse (DECISION GATE): the output must contain
 * a structured `decision` (generic) or `verdict` (typed-decision schema such
 * as Trading's) string — anything else is INVALID (null), never a guess. */
function parseDecisionValue(resultText: string): string | null {
  const raw = extractJson(resultText);
  if (raw === null || typeof raw !== 'object' || Array.isArray(raw)) return null;
  const v = raw as { decision?: unknown; verdict?: unknown };
  if (typeof v.decision === 'string' && v.decision !== '') return v.decision;
  if (typeof v.verdict === 'string' && v.verdict !== '') return v.verdict;
  return null;
}

function invocationResultText(inv: MuxBotInvocation | undefined): string {
  if (!inv?.expectedResultContract) return inv?.resultText ?? '';
  if (inv.acceptedResult?.state !== 'validated') return '';
  return typeof inv.acceptedResult.payload === 'string' ? inv.acceptedResult.payload : JSON.stringify(inv.acceptedResult.payload);
}
function invocationResultReceipt(inv: MuxBotInvocation): Record<string, unknown> {
  if (!inv.expectedResultContract) return {};
  return { resultVersion: 1, invocationId: inv.id, expectedResultContract: inv.expectedResultContract,
    acceptedResult: inv.acceptedResult ?? null, nativeFinalResult: inv.nativeFinalResult ?? null,
    resultText: inv.resultText, status: inv.status, finishedAt: inv.finishedAt, failureCode: inv.failureCode,
    providerId: inv.providerId, providerSessionId: inv.providerSessionId, providerRunId: inv.providerRunId };
}

/**
 * PSIR-M01 / M01-IR — ONE ORDERED CAUSAL LEDGER per job generation.
 * Every substantive terminal cause is APPENDED at the moment it is observed
 * (a provider rejection at catch entry, a persistence write at its actual
 * rejection, an accepted Stop, a Resume failure, route-level terminal truth)
 * with a runner-owned monotonic `seq` — never wall-clock ordering.
 * The authoritative cause is the EARLIEST non-rescinded entry; later events
 * may add cancellation/cleanup EFFECTS and later ledger entries but may never
 * rewrite an earlier authoritative cause. `scope:'invocation'` + `provisional`
 * marks a candidacy that may be rescinded — by exact invocation identity —
 * only when that invocation's failure is intentionally absorbed as
 * non-terminal (optional seat skipped / coordinator fallback). A job-scope
 * entry (Stop, Resume, route truth) is never provisional and never rescinded:
 * a Stop landing behind a provisional candidate is retained and becomes
 * authoritative the moment the candidate is absorbed. Job/invocation
 * agreement follows by construction: both read this ledger.
 */
type TerminalCause = {
  id: string;
  seq: number;
  code: string;
  message: string;
  source: string;
  scope: 'job' | 'invocation';
  invocationId: string | null;
  provisional: boolean;
  rescinded: boolean;
  at: string;
};

type ScopedRun = {
  projectId: string;
  controller: AbortController;
  invocation: MuxBotInvocation | null;
  invoking: boolean;
  settled: boolean;
  shutdown: boolean;
  done: Promise<void>;
  finish: () => void;
};

export class MuxBotRunner {
  private updateWorkCount = 0;
  /** Synchronous updater snapshot; pending approvals and stop settlement remain busy. */
  hasUpdateWork(): boolean { return this.updateWorkCount > 0 || this.isBusy() || this.dispatchingJobId !== null || this.scopedRuns.size > 0 || this.pausedWaits.size > 0 || this.userChoice.size > 0; }

  private readonly queue: string[] = [];
  /** Synchronous dispatch latch — claimed before any await so two pumps can never enter run() together. */
  private pumping = false;
  private active: {
    jobId: string;
    projectId: string;
    controller: AbortController;
    pauseRequested: boolean;
    detail: MuxBotProjectDetail;
    request: MuxBotTaskRequest;
  } | null = null;
  private pausedWaits = new Map<string, () => void>();
  private userChoice = new Map<string, (optionId: string) => void>();
  /**
   * R5-F01 — job-generation-scoped control truth. Accepted Stop intent binds
   * to the job generation it was issued against (active, in-claim, or still
   * queued) and is NEVER erased by a dispatch claim; a fresh generation
   * always starts clean so a later job cannot inherit stale Stop state.
   */
  private readonly controls = new Map<string, { generation: number; stoppedBots: Set<string>; stoppedOffices: Set<string>; causes: TerminalCause[]; nextCauseSeq: number; invocationCauses: Map<string, string> }>();
  private generationSeq = 0;
  /** Job currently inside dispatch()'s claim window (pumping, not yet active)
   * — stops landing here bind to that generation. */
  private dispatchingJobId: string | null = null;
  /** Shutdown freeze: once set, no new job is admitted (Part J step 1). */
  private shuttingDown = false;
  /** Post-approval/journal turns can belong to an already completed job.
   * Track their lifetime independently, including asynchronous setup. */
  private readonly scopedRuns = new Map<string, ScopedRun>();
  /** R6-F01 — Stop truth is generation-scoped. Execution paths resolve Stop
   * through the CURRENT job's own control record only. A retained/paused
   * generation's record can never suppress a fresh job — JOB-SCOPED STOP(A)
   * != STOP(B). terminalTruth() reads the same record, so an execution-time
   * suppression is always attributable to a Stop authoritative for THAT job.
   * Read-only: never fabricates a record for a generation that has none. */
  private stopsFor(jobId: string): { readonly stoppedBots: ReadonlySet<string>; readonly stoppedOffices: ReadonlySet<string> } {
    const c = this.controls.get(jobId);
    return c !== undefined ? c : EMPTY_CONTROL;
  }
  private control(jobId: string): { generation: number; stoppedBots: Set<string>; stoppedOffices: Set<string>; causes: TerminalCause[]; nextCauseSeq: number; invocationCauses: Map<string, string> } {
    let c = this.controls.get(jobId);
    if (c === undefined) {
      c = { generation: 0, stoppedBots: new Set(), stoppedOffices: new Set(), causes: [], nextCauseSeq: 0, invocationCauses: new Map() };
      this.controls.set(jobId, c);
    }
    return c;
  }
  /** PSIR-M01: append an observed cause to the generation's ledger. The seq is
   * runner-owned and monotonic — observation order, never wall-clock. Every
   * substantive cause is recorded, even when it cannot win: the ledger is a
   * truthful history, authority is decided at read time. */
  recordCause(jobId: string, init: { code: string; message: string; source: string; scope: 'job' | 'invocation'; invocationId: string | null; provisional: boolean }): TerminalCause {
    const c = this.control(jobId);
    const entry: TerminalCause = { id: `${jobId}-c${c.nextCauseSeq}`, seq: c.nextCauseSeq++, rescinded: false, at: new Date().toISOString(), ...init };
    c.causes.push(entry);
    // CLIR-M01: the exact token an absorption may later rescind — the first
    // provisional candidacy this invocation produced. The token is retained
    // at observation, never re-searched by code/message/invocationId later.
    if (init.scope === 'invocation' && init.provisional && init.invocationId !== null && !c.invocationCauses.has(init.invocationId))
      c.invocationCauses.set(init.invocationId, entry.id);
    return entry;
  }
  /** M01-IR: the earliest non-rescinded ledger entry — the single causal
   * truth every terminal path consumes. */
  private authoritativeCause(jobId: string): TerminalCause | null {
    return this.controls.get(jobId)?.causes.find((e) => !e.rescinded) ?? null;
  }
  /** Read-only view of the generation's authoritative cause — dies with the
   * generation's control record once the run fully settles. */
  authoritativeCauseOf(jobId: string): TerminalCause | null {
    const a = this.authoritativeCause(jobId);
    return a === null ? null : { ...a };
  }
  /** Read-only ledger view (evidence/test): ordered copies, rescind flags live. */
  causeLedgerOf(jobId: string): TerminalCause[] {
    return (this.controls.get(jobId)?.causes ?? []).map((e) => ({ ...e }));
  }
  /** M01-IR-M02 + CLIR-M01: an invocation failure that the route absorbs
   * (optional seat skipped, coordinator fallback) never terminalized the job —
   * rescind that failure's candidacy by EXACT identity only:
   * (jobId, invocationId, causeId). The token is the one recordCause returned
   * at observation time, retained by the caller — never re-searched by
   * code/message/"all provisionals for the invocation". A job-scope cause
   * (Stop, Resume, route truth) can never be rescinded here, so a Stop
   * retained behind the provisional candidate becomes authoritative. Then
   * synchronize job.error: an error that belongs to the rescinded candidacy
   * is stale — the new authoritative cause (or none) owns the field. */
  async rescindAbsorbedCause(jobId: string, invocationId: string, causeId: string): Promise<boolean> {
    const c = this.controls.get(jobId);
    if (c === undefined) return false;
    const entry = c.causes.find((e) => e.id === causeId);
    // Exact identity law: the entry must exist, belong to this invocation,
    // be provisional, and not already rescinded — anything else is a no-op.
    if (entry === undefined || entry.invocationId !== invocationId || !entry.provisional || entry.rescinded) return false;
    entry.rescinded = true;
    const next = c.causes.find((e) => !e.rescinded) ?? null;
    await this.mutateJob(jobId, (j) => {
      if (j.error !== null && j.error.code === entry.code && j.error.message === entry.message)
        j.error = next !== null ? { code: next.code, message: next.message } : null;
    });
    return true;
  }
  /** CLIR-M02: the single terminal-row write shared by every cause-settled
   * path — applied inside the serialized mutation at commit time. Returns the
   * applied terminal state. */
  private applyCauseToJobRow(j: MuxBotJob, cause: { code: string; message: string }): 'cancelled' | 'failed' {
    const cancelled = cause.code === 'cancelled';
    j.error = { code: cause.code, message: cause.message };
    for (const s of j.route) {
      if (s.status === 'pending') s.status = cancelled ? 'cancelled' : 'skipped';
      else if (s.status === 'running' || s.status === 'waiting-approval') s.status = cancelled ? 'cancelled' : 'failed';
    }
    j.state = cancelled ? 'cancelled' : 'failed';
    j.updatedAt = new Date().toISOString();
    j.finishedAt = j.finishedAt ?? j.updatedAt;
    j.activeInvocationId = null;
    j.pendingUser = null;
    // TERMINAL PACKAGE PROJECTION LAW: no package stays queued/ready/running/
    // waiting-* on a terminal job — each settles causally under the job cause.
    settleWorkGraphPackages(j, j.updatedAt);
        settleWorkGraphAssistance(j, j.updatedAt);
    return cancelled ? 'cancelled' : 'failed';
  }
  /** PSIR-M01: settle the route + job terminal under the generation's
   * authoritative cause. j.error carries the cause itself — an absorbed
   * earlier diagnostic never outranks the record that ended the run.
   * CLIR-M02: the cause is re-read inside the serialized commit — a Stop
   * accepted while this mutation waited in the queue outranks the snapshot
   * that queued it, and an already-terminal row is never rewritten. */
  private async settleByCause(jobId: string, cause: TerminalCause): Promise<void> {
    const projectId = this.active!.projectId;
    let applied: 'cancelled' | 'failed' | null = null;
    let appliedCause: { code: string; message: string } = cause;
    await this.mutateJob(jobId, (j) => {
      if (TERMINAL.includes(j.state)) return;
      const live = this.authoritativeCause(jobId) ?? cause;
      appliedCause = live;
      applied = this.applyCauseToJobRow(j, live);
    });
    if (applied === null) return;
    await this.settle(this.activity(projectId, 'error', 'runtime', { action: applied, code: appliedCause.code, message: appliedCause.message }, { jobId }));
  }
  /** Every non-terminal job generation in this project a stop could intend:
   * the claimed run, the job inside dispatch's claim window, and queued jobs. */
  private async targetJobIds(projectId: string): Promise<string[]> {
    const candidates = new Set<string>();
    if (this.active?.projectId === projectId) candidates.add(this.active.jobId);
    if (this.dispatchingJobId !== null) candidates.add(this.dispatchingJobId);
    for (const id of this.queue) candidates.add(id);
    if (candidates.size === 0) return [];
    const data = await this.store.rawData();
    return [...candidates].filter((id) => data.jobs.find((j) => j.id === id)?.projectId === projectId);
  }

  constructor(private readonly deps: RunnerDeps) {}

  private id(): string {
    return this.deps.id?.() ?? `mb${randomUUID().replace(/-/g, '').slice(0, 24)}`;
  }
  private get store(): MuxBotStore {
    return this.deps.store;
  }
  private isTradingQuarantined(): boolean {
    return this.deps.builtInTradingPolicy?.enabled === false;
  }
  private denyTrading(): never {
    throw new MuxBotValidationError(BUILT_IN_TRADING_ERROR_CODE, BUILT_IN_TRADING_UNAVAILABLE_MESSAGE);
  }
  private async assertJobAdmitted(projectId: string, jobId: string): Promise<{ detail: MuxBotProjectDetail; job: MuxBotJob; invocations: MuxBotInvocation[] }> {
    const [detail, { job, invocations }] = await Promise.all([
      this.store.projectDetail(projectId),
      this.store.getJob(projectId, jobId),
    ]);
    if (this.isTradingQuarantined() && isBuiltInTradingJob(job, detail.project, detail.offices, detail.bots, invocations)) {
      this.denyTrading();
    }
    return { detail, job, invocations };
  }

  isBusy(): boolean {
    return this.active !== null || this.pumping || this.queue.length > 0;
  }
  jobActiveFor(projectId: string): boolean {
    return this.active?.projectId === projectId || this.pumping || this.queue.length > 0;
  }

  /** Validate + compile + persist + enqueue. Returns the durable job. */
  async start(request: MuxBotTaskRequest): Promise<MuxBotJob> {
    const releaseUpdateWork = updateWorkAdmission.enter();
    this.updateWorkCount = (this.updateWorkCount ?? 0) + 1;
    try {

    if (this.shuttingDown) throw new MuxBotValidationError('shutting-down', 'MuxBot is shutting down — no new task can be admitted.');
    const existing = await this.store.findJobByRequest(request.projectId, request.clientRequestId);
    if (this.isTradingQuarantined()) {
      const detailCheck = await this.store.projectDetail(request.projectId);
      if (
        isBuiltInTradingProject(detailCheck.project) ||
        isBuiltInTradingTaskRequest(request, detailCheck.project, detailCheck.offices, detailCheck.bots) ||
        (existing !== null && isBuiltInTradingJob(existing, detailCheck.project, detailCheck.offices, detailCheck.bots, detailCheck.invocations))
      ) {
        this.denyTrading();
      }
    }
    if (existing) return await (existing);
    let detail = await this.store.projectDetail(request.projectId);
    if (this.isTradingQuarantined() && (isBuiltInTradingProject(detail.project) || isBuiltInTradingTaskRequest(request, detail.project, detail.offices, detail.bots))) {
      this.denyTrading();
    }
    (this.deps.automationInterlock ?? ((d: MuxBotProjectDetail) => defaultAutomationInterlock(this.deps.tradingTools !== undefined, d)))(detail);
    // WORKGRAPH VERSION LAW (R4 §D): the persisted future-work graph must be
    // the current contract before a run is admitted — a stale graph upgrades
    // deterministically (project.offices/seats/bindings/history untouched),
    // an incompatible graph blocks. A stale executor-gating graph can never
    // execute silently.
    // A current graph that predates the capability registry also upgrades —
    // the store's backfill adds ONLY the capability config, preserving the
    // user's packets/relations/decision gate byte-for-byte.
    const wg = detail.project.workGraph;
    if (detail.project.templateId === 'trading') {
      // Same durable, provider-zero path used when Studio/Trading Lab opens.
      detail = await this.store.prepareTradingProjectForRun(request.projectId);
    } else if (wg !== null && wg !== undefined && isStaleWorkGraph(wg)) {
      const upgraded = await this.store.upgradeProjectWorkGraph(request.projectId);
      if (upgraded.state === 'incompatible')
        throw new MuxBotValidationError('workgraph-migration-required', `The persisted work graph (version ${upgraded.from ?? 'unknown'}) is incompatible with the current contract and has no supported upgrade — the workspace cannot run until it is repaired.`);
      if (upgraded.state === 'upgraded') detail = await this.store.projectDetail(request.projectId);
    }
    // ONE root Studio run per project: a second Run press while a Studio job
    // is live returns the running job — never a phantom duplicate company run.
    if (request.targetMode === 'team') {
      const live = detail.jobs.find((j) => j.targetMode === 'team' && !TERMINAL.includes(j.state));
      if (live) return await (live);
    }
    // Long instructions resolve through a stored artifact (Pass-04 §06).
    if (request.instructionArtifactId) {
      const artifact = detail.artifacts.find((a) => a.id === request.instructionArtifactId);
      if (!artifact) throw new MuxBotValidationError('invalid-input', 'The instruction artifact no longer exists.');
      if (artifact.kind !== 'studio-instruction')
        throw new MuxBotValidationError('invalid-input', 'Artifact is not an instruction.');
    }
    const input: RouteInput = { project: detail.project, offices: detail.offices, bots: detail.bots, links: detail.links };
    const compiled = compileRoute(input, request);
    if (!compiled.ok) throw new MuxBotValidationError(compiled.error!.code, compiled.error!.message);
    if (
      this.isTradingQuarantined() &&
      compiled.steps.some(
        (s) =>
          (s.botId !== null && isBuiltInTradingBot(detail.bots.find((b) => b.id === s.botId))) ||
          isBuiltInTradingOffice(detail.offices.find((o) => o.id === s.officeId)),
      )
    ) {
      this.denyTrading();
    }
    // Studio commands are owned by Management/Manager (Pass-05 §11): record
    // the owner on the root packet — no extra model call just to "receive".
    const management = detail.offices.find((o) => o.type === 'management' && o.enabled) ?? null;
    const manager = management ? detail.bots.find((b) => b.officeId === management.id && b.slotKey === 'manager' && b.enabled) ?? null : null;
    const now = new Date(this.deps.now?.() ?? Date.now()).toISOString();
    const job: MuxBotJob = {
      id: this.id(),
      projectId: request.projectId,
      projectRevision: detail.project.revision,
      routeRevision: 1,
      clientRequestId: request.clientRequestId,
      objective: request.objective,
      instructionArtifactId: request.instructionArtifactId ?? null,
      targetMode: request.targetMode,
      targetOfficeId: request.targetOfficeId,
      targetBotId: request.targetBotId,
      ownerOfficeId: request.targetMode === 'team' ? (management?.id ?? null) : null,
      ownerBotId: request.targetMode === 'team' ? (manager?.id ?? null) : null,
      selectedWorkerIds: request.selectedWorkerIds,
      advisorIds: request.advisorIds,
      snapshot: {
        bots: Object.fromEntries(detail.bots.map((b) => [b.id, structuredClone(b)])),
        offices: Object.fromEntries(detail.offices.map((o) => [o.id, structuredClone(o)])),
      },
      route: compiled.steps.map((s) => structuredClone(s)),
      dispatchPlan: null,
      state: 'queued',
      createdAt: now,
      updatedAt: now,
      finishedAt: null,
      activeInvocationId: null,
      nextStepIndex: 0,
      results: {},
      pendingUser: null,
      interruptionReason: null,
      error: null,
      budget: { maxInvocations: MUXBOT_LIMITS.maxInvocationsPerJob, maxJev: MUXBOT_LIMITS.maxJevPerJob },
      usage: { invocations: 0, jevDecisions: 0, providerRuns: [] },
    };
    // PIR-H01: EVERY fallible commit between creation and enqueue sits in one
    // startup settlement contract — a failure anywhere here settles the row
    // terminally failed, so no durable 'queued' job can exist without a
    // dispatcher and a re-submit dedupes to the settled row.
    try {
      const stored = await this.store.createJob(structuredClone(job) as MuxBotJob);
      // Idempotent re-submit: the store deduped to the canonical durable row —
      // return it without queueing a phantom job id.
      if (stored.id !== job.id) return await (stored);
      await this.activity(request.projectId, 'route', 'decision', {
        action: 'route-compiled',
        jobId: job.id,
        steps: job.route.map((s) => ({ kind: s.kind, stage: s.stage, role: s.role })),
        invocations: job.route.filter((s) => s.kind === 'invoke').length,
      }, { jobId: job.id });
    } catch (error) {
      await this.failBeforeEnqueue(request.projectId, job.id, error);
      throw error;
    }
    this.queue.push(job.id);
    this.deps.emit({ type: 'job', projectId: request.projectId, jobId: job.id });
    this.pump();
    return await (job);
  
    } finally { this.updateWorkCount--; releaseUpdateWork(); }
  }

  /**
   * Serial drain: exactly one dispatch in flight. The latch is claimed
   * synchronously before the first await; each dispatch re-pumps on exit.
   */
  private pump(): void {
    if (this.pumping || this.active !== null) return;
    const releaseUpdatePump = updateWorkAdmission.tryEnter();
    if (!releaseUpdatePump) return;
    const jobId = this.queue.shift();
    if (jobId === undefined) { releaseUpdatePump(); return; }
    this.pumping = true;
    // R5-F01: mark the claim window BEFORE the first await — a Stop accepted
    // while this job is being claimed binds to its generation, never a void.
    this.dispatchingJobId = jobId;
    void this.dispatch(jobId)
      .catch((error) => this.emergencyFail(jobId, error).catch(() => undefined))
      .finally(async () => {
        this.pumping = false;
        this.dispatchingJobId = null;
        // Trading isolation: a terminal job cannot leave armed surfaces or
        // issued capabilities — sweep deterministically once the row settles.
        await this.store.rawData()
          .then((data) => {
            const j = data.jobs.find((x) => x.id === jobId);
            if (j !== undefined && TERMINAL.includes(j.state)) return this.deps.tradingTools?.revokeForJob(jobId, 'job-terminal');
            return undefined;
          })
          .catch(() => undefined);
        this.pump();
        releaseUpdatePump();
      });
  }

  /**
   * Last-mile guard: a failure escaping dispatch/run (e.g. a store load or
   * commit error before run()'s own settlement begins) must still land the
   * job terminally failed instead of stranded in 'queued'.
   */
  private async emergencyFail(jobId: string, error: unknown): Promise<void> {
    // PSIR-M01: a cause already recorded for this generation wins over a
    // later dispatch-level failure.
    const first = this.authoritativeCause(jobId);
    const code = first?.code ?? (isPersistenceError(error) ? 'persistence' : 'transport');
    const message = first?.message ?? redactSecretShape(error instanceof Error ? error.message : String(error));
    await this.settle(
      this.mutateJob(jobId, (j) => {
        if (TERMINAL.includes(j.state)) return;
        // CLIR-M02: commit-time ledger — a cause accepted while this settle
        // was queued outranks the snapshot.
        const live = this.authoritativeCause(jobId);
        if (live !== null) {
          this.applyCauseToJobRow(j, live);
          return;
        }
        j.error = { code, message };
        for (const s of j.route) if (s.status === 'pending' || s.status === 'running' || s.status === 'waiting-approval') s.status = 'skipped';
        j.state = 'failed';
        j.updatedAt = new Date().toISOString();
        j.finishedAt = j.finishedAt ?? j.updatedAt;
        j.activeInvocationId = null;
        j.pendingUser = null;
        settleWorkGraphPackages(j, j.updatedAt);
        settleWorkGraphAssistance(j, j.updatedAt);
      }),
    );
  }

  /**
   * PIR-H01 settlement: a pre-enqueue commit failed. The mutation may already
   * live in memory (mutate assigns before save) with nothing owning it — land
   * it terminally failed in ONE commit. A row that never entered memory (or a
   * dedupe to another row) is left untouched.
   */
  private async failBeforeEnqueue(projectId: string, jobId: string, error: unknown): Promise<void> {
    const data = await this.store.rawData().catch(() => null);
    if (!data?.jobs.some((j) => j.id === jobId && !TERMINAL.includes(j.state))) return;
    const code = failureCode(error);
    const message = redactSecretShape(error instanceof Error ? error.message : String(error));
    this.removeQueued(jobId);
    await this.settle(
      this.mutateJob(jobId, (j) => {
        if (TERMINAL.includes(j.state)) return;
        // CLIR-M02: commit-time ledger truth, same as every terminal writer.
        const live = this.authoritativeCause(jobId);
        if (live !== null) {
          this.applyCauseToJobRow(j, live);
          return;
        }
        j.error = { code, message };
        for (const s of j.route) if (s.status === 'pending') s.status = 'skipped';
        j.state = 'failed';
        j.updatedAt = new Date().toISOString();
        j.finishedAt = j.finishedAt ?? j.updatedAt;
        j.activeInvocationId = null;
        j.pendingUser = null;
        settleWorkGraphPackages(j, j.updatedAt);
        settleWorkGraphAssistance(j, j.updatedAt);
      }),
    );
  }

  private async dispatch(jobId: string): Promise<void> {
    const releaseUpdateWork = updateWorkAdmission.enter();
    this.updateWorkCount = (this.updateWorkCount ?? 0) + 1;
    try {

    const data = await this.store.rawData();
    const job = data.jobs.find((j) => j.id === jobId);
    if (!job || job.state !== 'queued') return;
    const detail = await this.store.projectDetail(job.projectId);
    if (this.isTradingQuarantined() && isBuiltInTradingJob(job, detail.project, detail.offices, detail.bots, data.invocations)) {
      this.removeQueued(jobId);
      return;
    }
    const request: MuxBotTaskRequest = {
      projectId: job.projectId,
      clientRequestId: job.clientRequestId,
      objective: job.objective,
      instructionArtifactId: job.instructionArtifactId,
      targetMode: job.targetMode,
      targetOfficeId: job.targetOfficeId,
      targetBotId: job.targetBotId,
      selectedWorkerIds: job.selectedWorkerIds,
      advisorIds: job.advisorIds,
    };
    this.active = { jobId, projectId: job.projectId, controller: new AbortController(), pauseRequested: false, detail, request };
    // R5-F01: claim BINDS to the generation's control record — it may already
    // carry Stop intent accepted while the job was queued/in-claim, and claim
    // must never erase it. The record dies with the generation at terminal.
    this.control(jobId).generation = ++this.generationSeq;
    try {
      await this.run(job.id);
    } finally {
      this.active = null;
      this.controls.delete(jobId);
    }
  
    } finally { this.updateWorkCount--; releaseUpdateWork(); }
  }

  /**
   * Bot-level stop (Pass-04 §05): marks the seat unavailable live, cancels
   * ONLY its in-flight invocation, and lets the job continue around it.
   * 'run' re-enables the seat for future steps/jobs — frozen snapshots stay.
   */
  async stopBot(projectId: string, botId: string): Promise<void> {
    if (this.isTradingQuarantined()) {
      const detail = await this.store.projectDetail(projectId);
      const bot = detail.bots.find((b) => b.id === botId);
      if (isBuiltInTradingProject(detail.project) || isBuiltInTradingBot(bot)) this.denyTrading();
    }
    // R5-F01: bind the accepted Stop to the job generation(s) it targets —
    // the claimed run AND any in-claim/queued job in this project. Idle stops
    // bind to no generation (the persisted enabled flag covers future work).
    for (const jobId of await this.targetJobIds(projectId)) this.control(jobId).stoppedBots.add(botId);
    if (this.active?.projectId !== projectId) return;
    const { job } = await this.store.getJob(projectId, this.active.jobId);
    const activeInv = job.activeInvocationId
      ? this.store.invocationsOf(job.id).find((i) => i.id === job.activeInvocationId)
      : undefined;
    if (activeInv?.botId === botId) await this.deps.invoker.cancel(activeInv.id);
  }

  /**
   * Office-level stop (Pass-05 §09): marks the office stopped live, cancels
   * ONLY the in-flight invocation inside it, and lets the job continue —
   * the office's remaining steps skip truthfully (live-enabled gate) and the
   * final aggregate reports the office as stopped. Child bot flags are never
   * rewritten.
   */
  async stopOffice(projectId: string, officeId: string): Promise<void> {
    if (this.isTradingQuarantined()) {
      const detail = await this.store.projectDetail(projectId);
      const office = detail.offices.find((o) => o.id === officeId);
      if (isBuiltInTradingProject(detail.project) || isBuiltInTradingOffice(office)) this.denyTrading();
    }
    // R5-F01: same generation-binding as stopBot — a Stop accepted while the
    // job is queued or inside the claim window still governs that generation.
    for (const jobId of await this.targetJobIds(projectId)) this.control(jobId).stoppedOffices.add(officeId);
    if (this.active?.projectId !== projectId) return;
    const { job } = await this.store.getJob(projectId, this.active.jobId);
    const activeInv = job.activeInvocationId
      ? this.store.invocationsOf(job.id).find((i) => i.id === job.activeInvocationId)
      : undefined;
    const invBot = activeInv !== undefined ? job.snapshot.bots[activeInv.botId] ?? null : null;
    if (invBot !== null && invBot.officeId === officeId) await this.deps.invoker.cancel(activeInv!.id);
  }

  /** Serialize through the mutation queue and notify. */
  private async mutateJob<T>(job: MuxBotJob | string, fn: (j: MuxBotJob, data: import('./store.js').MuxBotData) => T | Promise<T>): Promise<T> {
    const jobId = typeof job === 'string' ? job : job.id;
    const projectId = typeof job === 'string' ? (this.active?.projectId ?? (await this.store.rawData()).jobs.find((j) => j.id === jobId)?.projectId ?? '') : job.projectId;
    try {
      return await this.store.mutateJob(projectId, jobId, async (j, data) => fn(j, data));
    } finally {
      // Memory moves even when the disk commit fails — the UI must see it.
      this.deps.emit({ type: 'job', projectId, jobId });
    }
  }

  private async activity(
    projectId: string,
    kind: Parameters<MuxBotStore['emitActivity']>[1],
    evidenceClass: Parameters<MuxBotStore['emitActivity']>[2],
    payload: Record<string, unknown>,
    ids?: { jobId?: string | null; botId?: string | null; stepId?: string | null },
  ): Promise<void> {
    const event = await this.store.emitActivity(projectId, kind, evidenceClass, payload, ids);
    this.deps.emit({ type: 'activity', projectId, jobId: ids?.jobId ?? null, event });
  }

  private async setState(jobId: string, state: MuxBotJobState, patch?: Partial<MuxBotJob>): Promise<void> {
    await this.mutateJob(jobId, (j) => {
      j.state = state;
      j.updatedAt = new Date().toISOString();
      Object.assign(j, patch ?? {});
      if (TERMINAL.includes(state)) {
        j.finishedAt = j.finishedAt ?? j.updatedAt;
        j.activeInvocationId = null;
        j.pendingUser = null;
        settleWorkGraphPackages(j, j.updatedAt);
        settleWorkGraphAssistance(j, j.updatedAt);
      }
    });
  }

  private removeQueued(jobId: string): void {
    const index = this.queue.indexOf(jobId);
    if (index >= 0) this.queue.splice(index, 1);
  }

  async pause(projectId: string, jobId: string): Promise<MuxBotJob> {
    const { job } = await this.assertJobAdmitted(projectId, jobId);
    if (this.active?.jobId === jobId && !TERMINAL.includes(job.state) && job.state !== 'cancelling') {
      this.active.pauseRequested = true;
      await this.setState(jobId, 'pause-requested');
    } else if (job.state === 'queued') {
      this.removeQueued(jobId);
      await this.setState(jobId, 'paused');
    }
    return (await this.store.getJob(projectId, jobId)).job;
  }

  async resume(projectId: string, jobId: string): Promise<MuxBotJob> {
    const releaseUpdateWork = updateWorkAdmission.enter();
    this.updateWorkCount = (this.updateWorkCount ?? 0) + 1;
    try {

    const { job } = await this.assertJobAdmitted(projectId, jobId);
    if (job.state === 'paused' || job.state === 'pause-requested') {
      if (this.active?.jobId === jobId) {
        const active = this.active;
        try {
          const resumed = await this.mutateJob(jobId, (j) => {
            // Guarded: a Stop or terminal settle that landed between the
            // caller's read and this commit must not be resurrected to
            // 'running' — the caller gets the settled row back instead.
            if (TERMINAL.includes(j.state) || j.state === 'cancelling') return false;
            j.state = 'running';
            j.updatedAt = new Date().toISOString();
            return true;
          });
          if (!resumed) return await ((await this.store.getJob(projectId, jobId)).job);
        } catch (error) {
          // PSIR-H01: durable Resume could not be established — never leave
          // 'running' in memory with the pause waiter still held. Record the
          // first cause, abort the generation and release the paused path:
          // the run loop settles the job failed, never deadlocks the runner.
          this.recordCause(jobId, { code: failureCode(error), message: redactSecretShape(error instanceof Error ? error.message : String(error)), source: 'resume', scope: 'job', invocationId: null, provisional: false });
          active.controller.abort();
          this.pausedWaits.get(jobId)?.();
          throw error;
        }
        active.pauseRequested = false;
        this.pausedWaits.get(jobId)?.();
      } else {
        // Requeue: pump only dispatches jobs in 'queued' state. PIR-H01: a
        // failed requeue commit must not leave 'queued' with no owner.
        try {
          await this.setState(jobId, 'queued');
        } catch (error) {
          await this.failBeforeEnqueue(projectId, jobId, error);
          throw error;
        }
        this.queue.push(jobId);
        void this.pump();
      }
    }
    return await ((await this.store.getJob(projectId, jobId)).job);
  
    } finally { this.updateWorkCount--; releaseUpdateWork(); }
  }

  async cancel(projectId: string, jobId: string): Promise<MuxBotJob> {
    const { job } = await this.assertJobAdmitted(projectId, jobId);
    if (TERMINAL.includes(job.state)) return job;
    if (this.active?.jobId === jobId) {
      const active = this.active;
      // PSIR-M01: an accepted Stop is an authoritative cause candidate —
      // recorded BEFORE the effects so a later settlement-write failure can
      // never relabel it, while a cause recorded earlier keeps precedence.
      this.recordCause(jobId, { code: 'cancelled', message: 'Stopped by user.', source: 'stop', scope: 'job', invocationId: null, provisional: false });
      // PIR-H02: an accepted Stop never waits on persisting 'cancelling'. The
      // intent commit is ENQUEUED first — the run loop's terminal writes
      // serialize after it, so it can never resurrect a settled job — but the
      // cancellation effects are delivered before its outcome is known.
      const intent = this.mutateJob(jobId, (j) => {
        if (TERMINAL.includes(j.state)) return;
        j.state = 'cancelling';
        j.updatedAt = new Date().toISOString();
      });
      intent.catch(() => undefined);
      active.controller.abort();
      this.pausedWaits.get(jobId)?.();
      this.userChoice.get(jobId)?.('__cancelled__');
      if (job.activeInvocationId) await this.deps.invoker.cancel(job.activeInvocationId);
      // Effects are out; a failed intent commit surfaces truthfully as
      // 'persistence' while the run loop settles the job terminal in memory
      // and the store's deferred/recovery commit converges disk.
      await intent;
    } else {
      this.removeQueued(jobId);
      this.controls.delete(jobId); // R5-F01: the generation never claimed — its control record dies here
      // R4-F01: enqueue 'cancelled' synchronously via the known projectId —
      // this.mutateJob(string) re-derives projectId through an extra rawData
      // await while active is unset, which can delay this write past a
      // racing dispatch()'s serialized terminal check and resurrect the job.
      try {
        await this.store.mutateJob(projectId, jobId, (j) => {
          if (TERMINAL.includes(j.state)) return;
          j.state = 'cancelled';
          j.finishedAt = new Date().toISOString();
          j.pendingUser = null;
          settleWorkGraphPackages(j, j.finishedAt);
          settleWorkGraphAssistance(j, j.finishedAt);
          for (const s of j.route) if (s.status === 'pending') s.status = 'cancelled';
        });
      } finally {
        this.deps.emit({ type: 'job', projectId, jobId });
      }
    }
    return (await this.store.getJob(projectId, jobId)).job;
  }

  /**
   * Graceful-shutdown settlement (Part H/J/K): freeze admission, record the
   * durable shutdown cause BEFORE effects, cancel every live job through the
   * canonical Stop path (which answers pending provider approvals and stops
   * turns while runtimes still answer), then bound the wait — an
   * unresponsive provider can never hold the quit open or leave a durable
   * 'running'/'waiting-approval' row behind.
   */
  async shutdown(options?: { timeoutMs?: number }): Promise<void> {
    if (this.shuttingDown) return;
    this.shuttingDown = true;
    const deadline = Date.now() + (options?.timeoutMs ?? 8000);
    const scoped = [...this.scopedRuns.entries()];
    const scopedEffects: Promise<unknown>[] = [];
    for (const [id, run] of scoped) {
      run.shutdown = true;
      run.controller.abort();
      const inv = run.invocation;
      const pending = inv?.pendingApproval;
      if (pending) {
        const deny = pending.choices.find(c => c.decision === 'denied' || c.decision === 'abort' || /^(decline|deny|reject)/i.test(c.id));
        if (deny) scopedEffects.push(this.deps.invoker.decide(id, pending.approvalId, deny.id).catch(() => undefined));
      }
      if (inv && !run.settled) {
        // A recorded policy/failure cause keeps precedence. A provider
        // result still awaiting receipt/terminal persistence is unfinished.
        if (inv.status !== 'failed') { inv.status = 'cancelled'; inv.failureCode = 'cancelled'; }
        inv.resultText = null;
        inv.finishedAt = new Date().toISOString(); inv.pendingApproval = null;
        inv.cancellationState = 'requested';
        scopedEffects.push(this.store.upsertInvocation(inv).catch(() => undefined));
      }
      // Reuse the canonical terminal receipt consumed by Replay/MC. Also
      // cover a completed save whose usual settled event has not run yet.
      if (inv) scopedEffects.push(this.activity(run.projectId, 'invocation', 'runtime', { action: 'settled', cause: 'APP_SHUTDOWN', invocationId: id, status: inv.status, scoped: true, phase: inv.stage === 'journal' ? 'journal' : 'post-approval', workPackageId: inv.stage === 'journal' ? 'journal' : 'execution', ...invocationResultReceipt(inv) }, { jobId: inv.jobId, botId: inv.botId, stepId: inv.stepId }).catch(() => undefined));
      if (run.invoking) scopedEffects.push(this.deps.invoker.cancel(id).catch(() => undefined));
      scopedEffects.push(this.deps.tradingTools?.close(id, 'app-shutdown').catch(() => undefined) ?? Promise.resolve());
    }
    try {
      const data = await this.store.rawData();
      const live = data.jobs.filter(
        (j) =>
          !TERMINAL.includes(j.state) &&
          !(
            this.isTradingQuarantined() &&
            isBuiltInTradingJob(
              j,
              data.projects.find((p) => p.id === j.projectId),
              data.offices,
              data.bots,
              data.invocations,
            )
          ),
      );
      for (const j of live)
        this.recordCause(j.id, { code: 'cancelled', message: 'Application is shutting down.', source: 'shutdown', scope: 'job', invocationId: null, provisional: false });
      for (const j of live) await this.cancel(j.projectId, j.id).catch(() => undefined);
      // Await the run loop's terminal writes, bounded: cancel() delivered the
      // effects but the settle commits asynchronously after invoke() returns.
      while (Date.now() < deadline) {
        const d = await this.store.rawData().catch(() => null);
        if (d === null || !live.some((l) => d.jobs.some((j) => j.id === l.id && !TERMINAL.includes(j.state)))) break;
        await new Promise((r) => setTimeout(r, 50));
      }
      // Force-settle stragglers whose provider never acknowledged: the
      // durable row terminates 'cancelled' under the recorded shutdown cause —
      // a wedged turn never owns the last durable word.
      const settled = await this.store.rawData().catch(() => null);
      if (settled === null) return;
      for (const j of live) {
        const stale = settled.jobs.find((x) => x.id === j.id);
        if (stale === undefined || TERMINAL.includes(stale.state)) continue;
        await this.store.mutateJob(j.projectId, j.id, (jj, d) => {
          if (TERMINAL.includes(jj.state)) return;
          const at = new Date().toISOString();
          jj.state = 'cancelled';
          jj.updatedAt = at;
          jj.finishedAt = jj.finishedAt ?? at;
          jj.activeInvocationId = null;
          jj.pendingUser = null;
          jj.error = jj.error ?? { code: 'cancelled', message: 'Application is shutting down.' };
          settleWorkGraphPackages(jj, at);
          settleWorkGraphAssistance(jj, at);
          for (const s of jj.route)
            if (s.status === 'pending' || s.status === 'running' || s.status === 'waiting-approval') s.status = 'cancelled';
          for (const inv of d.invocations)
            if (inv.jobId === jj.id && (inv.status === 'queued' || inv.status === 'running' || inv.status === 'waiting-approval')) {
              inv.status = 'cancelled';
              inv.failureCode = inv.failureCode ?? 'cancelled';
              inv.finishedAt = inv.finishedAt ?? at;
              inv.pendingApproval = null;
            }
        }).catch(() => undefined);
      }
    } catch { /* Shutdown settlement never throws: quit proceeds. */ }
    finally {
      // A provider that ignores cancellation cannot hold quit open. Its
      // invocation is already terminal and all late callbacks are fenced.
      let timer: ReturnType<typeof setTimeout> | undefined;
      await Promise.race([
        Promise.all([...scopedEffects, ...scoped.map(([, run]) => run.done)]),
        new Promise<void>(resolve => { timer = setTimeout(resolve, Math.max(0, deadline - Date.now())); }),
      ]);
      if (timer !== undefined) clearTimeout(timer);
      for (const [id, run] of scoped) if (this.scopedRuns.get(id) === run) this.scopedRuns.delete(id);
    }
  }

  /** Resolve a waiting-user choice (office/worker pick or coordinator fallback). */
  async resolveChoice(projectId: string, jobId: string, optionId: string): Promise<MuxBotJob> {
    const { detail, job } = await this.assertJobAdmitted(projectId, jobId);
    if (
      this.isTradingQuarantined() &&
      (isBuiltInTradingOffice(detail.offices.find((o) => o.id === optionId)) ||
        isBuiltInTradingBot(detail.bots.find((b) => b.id === optionId)))
    ) {
      this.denyTrading();
    }
    // 'pause-requested' with pendingUser means a pause landed while the route
    // was blocked on this pick — the choice must still resolve so the pause can.
    const waiting = job.pendingUser !== null &&
      (job.state === 'waiting-user' || (job.state === 'pause-requested' && this.active?.jobId === jobId));
    if (!waiting || job.pendingUser === null)
      throw new MuxBotValidationError('invalid-input', 'This task is not waiting for a choice.');
    if (!job.pendingUser.options.some((o) => o.id === optionId))
      throw new MuxBotValidationError('invalid-input', 'Unknown option.');
    this.userChoice.get(jobId)?.(optionId);
    return (await this.store.getJob(projectId, jobId)).job;
  }

  async decide(projectId: string, jobId: string, invocationId: string, approvalId: string, choice: string): Promise<void> {
    const { detail, job, invocations } = await this.assertJobAdmitted(projectId, jobId);
    if (this.isTradingQuarantined()) {
      const inv = invocations.find((i) => i.id === invocationId);
      if (
        inv &&
        (isBuiltInTradingBot(job.snapshot?.bots?.[inv.botId]) ||
          isBuiltInTradingBot(detail.bots.find((b) => b.id === inv.botId)) ||
          inv.expectedResultContract?.id?.startsWith('trading.'))
      ) {
        this.denyTrading();
      }
    }
    if (job.projectId !== projectId || job.activeInvocationId !== invocationId)
      throw new MuxBotValidationError('stale-binding', 'This approval is no longer active.');
    await this.deps.invoker.decide(invocationId, approvalId, choice);
  }

  // ── Execution loop ──────────────────────────────────────────────────────
  private async run(jobId: string): Promise<void> {
    const active = this.active!;
    const projectId = active.projectId;
    const signal = active.controller.signal;
    if (this.isTradingQuarantined()) {
      await this.assertJobAdmitted(projectId, jobId);
    }
    // R4-F01: a queued-job cancel can land between dispatch()'s queued-check
    // and this point. The check must serialize through the mutation queue —
    // a plain getJob can read stale 'queued' while the cancel's state write
    // is still in flight.
    let job: MuxBotJob;
    try {
      // These pre-route commits sit INSIDE the guard: a persistence wall here
      // must still fail the job truthfully instead of stranding 'queued'.
      const terminalAlready = await this.mutateJob(jobId, (j) => TERMINAL.includes(j.state));
      if (terminalAlready) return;
      await this.setState(jobId, 'running');
      await this.activity(projectId, 'job', 'runtime', { action: 'started' }, { jobId });

      job = (await this.store.getJob(projectId, jobId)).job;
      // Pre-flight: prove every invoked seat before the route starts so a dead
      // binding fails the task honestly instead of mid-route.
      const seen = new Set<string>();
      for (const s of job.route) {
        if (s.kind !== 'invoke' || s.botId === null || seen.has(s.botId)) continue;
        seen.add(s.botId);
        const seat = job.snapshot.bots[s.botId];
        if (seat === undefined || !seat.enabled) continue;
        if (
          this.isTradingQuarantined() &&
          (isBuiltInTradingBot(seat) ||
            isBuiltInTradingBot(active.detail.bots.find((b) => b.id === s.botId)) ||
            isBuiltInTradingOffice(job.snapshot.offices[s.officeId]) ||
            isBuiltInTradingOffice(active.detail.offices.find((o) => o.id === s.officeId)))
        ) {
          throw new MuxBotInvokeError(BUILT_IN_TRADING_ERROR_CODE, BUILT_IN_TRADING_UNAVAILABLE_MESSAGE);
        }
        await this.deps.invoker.preflight(seat, this.deps.tradingTools !== undefined);
      }
      while (job.nextStepIndex < job.route.length) {
        if (signal.aborted) throw new MuxBotInvokeError('cancelled', 'Task cancelled.');
        if (active.pauseRequested) {
          // Arm the waiter BEFORE publishing 'paused' — resume() between the
          // state write and the registration must always find a live promise.
          let release!: () => void;
          const wait = new Promise<void>((resolve) => { release = resolve; });
          this.pausedWaits.set(jobId, release);
          await this.setState(jobId, 'paused');
          await wait;
          this.pausedWaits.delete(jobId);
          if (signal.aborted) throw new MuxBotInvokeError('cancelled', 'Task cancelled.');
          job = (await this.store.getJob(projectId, jobId)).job;
          // Resume that arrived between the flag check and the 'paused' write
          // left the row in 'paused' with no pending waiter — heal it.
          if (job.state === 'paused') await this.setState(jobId, 'running');
        }
        // Refresh live detail each step: bot enabled/stopped changes and
        // office disables take effect for all FUTURE steps (contract §16).
        active.detail = await this.store.projectDetail(projectId);
        const step = job.route[job.nextStepIndex];
        if (step.stage === 'decide' && step.status === 'pending' && !await this.admitDecision(active, job, step, 'scheduler')) {
          job = (await this.store.getJob(projectId, jobId)).job;
          continue;
        }
        const outcome = await this.runStep(active, job, step);
        if (outcome === 'fail') {
          // Land the job in a terminal state — otherwise a failed step or a
          // cancelled user-choice leaves the row stuck in running/cancelling.
          // PSIR-M01: settle by the recorded cause — a Stop landing during the
          // failing step's settle must not relabel it, and a recorded
          // persistence/provider cause must not read as 'cancelled'.
          const first = this.authoritativeCause(jobId);
          if (first !== null) {
            await this.settleByCause(jobId, first);
            return;
          }
          // CLIR-M02: the terminal decision is made inside the serialized
          // commit — a cause accepted while this mutation waited in the queue
          // is applied instead of the stale signal.aborted snapshot.
          const applied = await this.mutateJob(jobId, (j): 'cancelled' | 'failed' | null => {
            if (TERMINAL.includes(j.state)) return null;
            const live = this.authoritativeCause(jobId);
            if (live !== null) return this.applyCauseToJobRow(j, live);
            const cancelled = signal.aborted;
            for (const s of j.route) {
              if (s.status === 'pending') s.status = cancelled ? 'cancelled' : 'skipped';
              else if (s.status === 'running' || s.status === 'waiting-approval') s.status = cancelled ? 'cancelled' : 'failed';
            }
            j.state = cancelled ? 'cancelled' : 'failed';
            j.updatedAt = new Date().toISOString();
            j.finishedAt = j.finishedAt ?? j.updatedAt;
            j.activeInvocationId = null;
            j.pendingUser = null;
            j.error = j.error ?? { code: cancelled ? 'cancelled' : 'failed', message: 'Route step failed.' };
            settleWorkGraphPackages(j, j.updatedAt);
        settleWorkGraphAssistance(j, j.updatedAt);
            return cancelled ? 'cancelled' : 'failed';
          });
          if (applied === null) return;
          await this.settle(this.activity(projectId, 'error', 'runtime', { action: applied }, { jobId }));
          return;
        }
        job = (await this.store.getJob(projectId, jobId)).job;
        // Office Operating Layer: Jev's code-only coordination after every
        // step — follow-ups, review loops, package-state ledger. Zero model
        // calls; splices land right after the step that triggered them.
        if (job.dispatchPlan != null) {
          await this.coordinateAfterStep(active, job, step.stepId);
          job = (await this.store.getJob(projectId, jobId)).job;
        }
      }
      // R5 — the route tail asks the central terminal truth whether this
      // generation MAY complete; mechanical route exhaustion is not success.
      const truth = this.terminalTruth(job);
      // PSIR-M01: a recorded first cause outranks route exhaustion — every
      // earlier cause path already exits the loop, so reaching here means an
      // event raced the final boundary; settle by the record, never
      // 'completed'.
      const tailCause = this.authoritativeCause(jobId);
      if (tailCause !== null) {
        await this.settleByCause(jobId, tailCause);
        return;
      }
      // F03 completion guard: a dispatch job cannot succeed while a REQUIRED
      // Manager packet never executed (stopped office, staffing bypass, or a
      // dropped step). Optional packets may be skipped honestly.
      // R2-01: when the packet's own dependency chain is the cause, the
      // honest failure reason is dependency-blocked.
      if (truth.missingRequired.length > 0) {
        // R3-F01: 'missing' = required packet whose FULL execution contract
        // is not satisfied — any failed/cancelled/skipped/pending required
        // worker leaves the packet non-successful even if a sibling worker
        // completed. Office layer: an unpassed required review also counts.
        const { code, message } = requiredFailure(truth.missingRequired);
        // The route's own terminal truth is this generation's cause — record
        // it before the settle so a failing commit or a racing event cannot
        // relabel it.
        const recorded = this.recordCause(jobId, { code, message, source: 'route', scope: 'job', invocationId: null, provisional: false });
        await this.settleByCause(jobId, recorded);
        return;
      }
      if (truth.stopVoidedCompletion) {
        // R5-F01: an accepted Stop voided every deliverable this generation —
        // route exhaustion must not read as success.
        const recorded = this.recordCause(jobId, { code: 'cancelled', message: 'Stopped before required work could run.', source: 'stop-effects', scope: 'job', invocationId: null, provisional: false });
        await this.settleByCause(jobId, recorded);
        return;
      }
      // PSIR-M02: 'completed' is the LAST required durable commit — after it
      // lands, only best-effort observability writes follow. A failing event
      // commit must never re-enter settlement and relabel terminal truth.
      // CLIR-M02: that commit IS the linearization point — the serialized
      // mutation re-evaluates the causal ledger and terminal truth at commit
      // time. A Stop accepted while this commit waited in the queue converts
      // it into the truthful terminal decision instead of being bypassed.
      const decision = await this.mutateJob(jobId, (j): 'completed' | 'cancelled' | 'failed' | null => {
        if (TERMINAL.includes(j.state)) return null;
        const live = this.authoritativeCause(jobId);
        if (live !== null) return this.applyCauseToJobRow(j, live);
        const now = this.terminalTruth(j);
        if (now.stopVoidedCompletion)
          return this.applyCauseToJobRow(j, this.recordCause(jobId, { code: 'cancelled', message: 'Stopped before required work could run.', source: 'stop-effects', scope: 'job', invocationId: null, provisional: false }));
        if (now.missingRequired.length > 0) {
          const { code, message } = requiredFailure(now.missingRequired);
          return this.applyCauseToJobRow(j, this.recordCause(jobId, { code, message, source: 'route', scope: 'job', invocationId: null, provisional: false }));
        }
        j.state = 'completed';
        j.updatedAt = new Date().toISOString();
        j.finishedAt = j.finishedAt ?? j.updatedAt;
        j.activeInvocationId = null;
        j.pendingUser = null;
        // TERMINAL PACKAGE PROJECTION LAW: optional/branch work never selected
        // on a completed job is skipped — never left pending.
        settleWorkGraphPackages(j, j.updatedAt);
        settleWorkGraphAssistance(j, j.updatedAt);
        return 'completed';
      });
      if (decision === 'completed') {
        await this.settle(this.activity(projectId, 'job', 'runtime', { action: 'completed' }, { jobId }));
        // Separate core completion from Trading finalization. The service's
        // durable opt-in applies only to new sessions; a journal error cannot
        // rewrite the completed analysis graph or approve an order.
        await this.deps.tradingTools?.completed?.(projectId, jobId).catch(() => undefined);
      } else if (decision !== null)
        await this.settle(this.activity(projectId, 'error', 'runtime', { action: decision }, { jobId }));
    } catch (error) {
      // PSIR-M01: the FIRST authoritative cause wins by causal order — a cause
      // recorded before this catch (hook persistence, Resume failure, or an
      // accepted Stop) outranks whatever signal.aborted currently shows.
      // A substantive error observed here is itself a candidacy: recorded at
      // observation so nothing settling below can relabel it — 'cancelled'
      // throw markers are Stop EFFECTS, never causes.
      if (!(error instanceof MuxBotInvokeError && error.code === 'cancelled'))
        this.recordCause(jobId, { code: failureCode(error), message: redactSecretShape(error instanceof Error ? error.message : String(error)), source: 'route', scope: 'job', invocationId: null, provisional: false });
      const first = this.authoritativeCause(jobId);
      const cancelled = first !== null
        ? first.code === 'cancelled'
        : signal.aborted || (error instanceof MuxBotInvokeError && error.code === 'cancelled');
      const code = first?.code ?? (cancelled ? 'cancelled' : failureCode(error));
      const message = first?.message ?? redactSecretShape(error instanceof Error ? error.message : String(error));
      // A persistence wall mid-route may have stranded a running invocation
      // record (pre-send mutations commit to memory before the disk write).
      // Cancel any live provider turn first, then settle the record — no
      // orphaned 'running' row and no orphaned provider work.
      try {
        const data = await this.store.rawData();
        for (const inv of data.invocations.filter((i) => i.jobId === jobId && (i.status === 'queued' || i.status === 'running' || i.status === 'waiting-approval')))
          await this.deps.invoker.cancel(inv.id).catch(() => undefined);
      } catch (e) {
        if (!isPersistenceError(e)) throw e;
      }
      let applied: 'cancelled' | 'failed' | null = null;
      let appliedCode = code;
      let appliedMessage = message;
      await this.settle(this.mutateJob(jobId, (j, data) => {
        // CLIR-M02: commit-time ledger truth — a cause accepted while this
        // settle waited in the queue (Stop, rescind surfacing a retained
        // cause) owns the terminal outcome, never the snapshot that queued it.
        const live = this.authoritativeCause(jobId);
        const cancelledNow = live !== null ? live.code === 'cancelled' : cancelled;
        appliedCode = live?.code ?? code;
        appliedMessage = live?.message ?? message;
        // The recorded cause is the job's error truth — an absorbed earlier
        // diagnostic (an optional seat's failureCode) must not outrank it.
        // Without a record, preserve any earlier domain error over this one.
        j.error = live !== null ? { code: live.code, message: live.message } : j.error ?? { code, message };
        for (const s of j.route) if (s.status === 'pending' || s.status === 'running' || s.status === 'waiting-approval') s.status = cancelledNow ? 'cancelled' : s.status === 'pending' ? 'skipped' : 'failed';
        const at = new Date().toISOString();
        for (const inv of data.invocations)
          if (inv.jobId === jobId && (inv.status === 'queued' || inv.status === 'running' || inv.status === 'waiting-approval')) {
            inv.status = cancelledNow ? 'cancelled' : 'failed';
            inv.failureCode = inv.failureCode ?? appliedCode;
            inv.finishedAt = inv.finishedAt ?? at;
            inv.pendingApproval = null;
          }
        // The catch is this generation's linearizer: a terminal-looking row
        // here can only be the in-memory residue of THIS run's own just-failed
        // terminal commit (memory applies before save), so the honest live
        // decision must still land — it is never a resurrection (PSIR-M02).
        j.state = cancelledNow ? 'cancelled' : 'failed';
        j.updatedAt = new Date().toISOString();
        j.finishedAt = j.finishedAt ?? j.updatedAt;
        j.activeInvocationId = null;
        j.pendingUser = null;
        settleWorkGraphPackages(j, j.updatedAt);
        settleWorkGraphAssistance(j, j.updatedAt);
        applied = cancelledNow ? 'cancelled' : 'failed';
      }));
      if (applied !== null)
        await this.settle(this.activity(projectId, 'error', 'runtime', { action: applied, code: appliedCode, message: appliedMessage }, { jobId }));
    }
  }

  /**
   * Settlement writes during failure handling may themselves hit the
   * persistence wall. Absorb ONLY PersistenceError there — the in-memory
   * commit already applied (mutate assigns data before save) and the
   * store's deferred re-save converges disk; rethrow everything else.
   */
  private async settle<T>(p: Promise<T>): Promise<T | undefined> {
    try {
      return await p;
    } catch (error) {
      if (!isPersistenceError(error)) throw error;
      return undefined;
    }
  }

  private async admitDecision(active: NonNullable<MuxBotRunner['active']>, job: MuxBotJob, step: MuxBotRouteStep, boundary: 'scheduler' | 'invocation'): Promise<boolean> {
    const readiness = evaluateDecisionReadiness(job, step, this.store.invocationsOf(job.id));
    if (readiness.ready) return true;
    await this.markStep(job.id, step.stepId, 'skipped');
    await this.activity(active.projectId, 'route', 'decision', {
      action: 'decision-blocked', decisionKey: step.decisionKey, boundary,
      dependencyState: 'blocked-dependency', readiness,
      unmet: [...readiness.missingPackageIds, ...readiness.failedPackageIds].map(taskId => ({ taskId, state: this.packetExecutionState(job, taskId) })),
    }, { jobId: job.id, stepId: step.stepId });
    await this.advance(job.id);
    return false;
  }

  /** Recheck INSIDE the serialized decision commit. A stale scheduler snapshot
   * or a model returning TRADE can never substitute for admitted evidence. */
  private async recordManagementDecision(active: NonNullable<MuxBotRunner['active']>, job: MuxBotJob, step: MuxBotRouteStep): Promise<void> {
    const key = step.decisionKey!;
    const committed = await this.mutateJob(job.id, (current, data) => {
      const live = current.route.find(s => s.stepId === step.stepId);
      const readiness = evaluateDecisionReadiness(current, live ?? step, data.invocations);
      const inv = data.invocations.find(i => i.id === live?.invocationId && i.jobId === current.id && i.stepId === live?.stepId && i.botId === live?.botId && i.status === 'completed' && i.failureCode == null);
      if (!readiness.ready || !inv || live?.status !== 'completed' || live.kind !== 'invoke' || live.role !== 'manager' || live.stage !== 'decide' || live.decisionKey !== key || TERMINAL.includes(current.state)) {
        if (current.workGraph?.decisions) delete current.workGraph.decisions[key];
        return { accepted: false as const, readiness };
      }
      const typed = inv.expectedResultContract?.id === 'trading.decision';
      if (typed && (inv.acceptedResult?.state !== 'validated' || !inv.acceptedResult.payloadHash))
        throw new MuxBotInvokeError('result-invalid', 'Management final result did not satisfy its declared contract.');
      const value = typed ? (inv.acceptedResult!.payload as { verdict: string }).verdict : parseDecisionValue(inv.resultText ?? '');
      const g = current.workGraph ?? (current.workGraph = { version: 1, packages: {}, reviews: {}, followUps: {}, escalations: [] });
      const record = { value, invocationId: inv.id, stepId: live.stepId, at: new Date().toISOString(), readiness,
        ...(typed ? { resultRef: { contractId: 'trading.decision', contractVersion: 1 as const, invocationId: inv.id, payloadHash: inv.acceptedResult!.payloadHash! } } : {}) };
      (g.decisions ??= {})[key] = record;
      return { accepted: true as const, readiness, record };
    });
    if (!committed.accepted) {
      await this.activity(active.projectId, 'route', 'decision', { action: 'decision-record-rejected', decisionKey: key, readiness: committed.readiness }, { jobId: job.id, stepId: step.stepId, botId: step.botId });
      throw new MuxBotInvokeError('decision-readiness-invalid', 'Management decision rejected: required pre-decision evidence or the decision invocation is not admitted.');
    }
    const { record } = committed;
    await this.activity(active.projectId, 'route', 'decision', {
      action: 'manager-decision', decisionKey: key, value: record.value, invocationId: record.invocationId,
      record, readiness: record.readiness,
      gatedTaskIds: job.dispatchPlan!.packets.filter(p => p.activation?.source === key).map(p => p.taskId),
      ...(record.value === null ? { reason: 'malformed decision output — gated packets fail closed' } : {}),
    }, { jobId: job.id, stepId: step.stepId, botId: step.botId });
  }

  /** Run one step. Returns 'fail' only when the job itself must stop. */
  private async runStep(
    active: NonNullable<MuxBotRunner['active']>,
    job: MuxBotJob,
    step: MuxBotRouteStep,
  ): Promise<'ok' | 'fail'> {
    const { projectId } = active;
    const stepIndex = job.route.indexOf(step);

    // A step pre-marked skipped/cancelled (bot/office stop splice, dependency
    // block) is a terminal record — it must never execute.
    if (step.status === 'skipped' || step.status === 'cancelled') {
      await this.advance(job.id);
      return 'ok';
    }

    // R2-01 — dependency execution fence. A packet step (its dispatch
    // jev-choice or any stamped tail step) runs only when every declared
    // dependsOnTaskIds prerequisite has a COMPLETED execute step. Unmet —
    // missing, unstaffable, disabled, failed, cancelled, stopped or merely
    // not yet complete — the whole packet is skipped honestly; no dependent
    // invocation of any kind occurs.
    if (step.taskId !== undefined) {
      const packet = job.dispatchPlan?.packets.find(p => p.taskId === step.taskId);
      const activation = packet?.activation;
      // Admission is repeated at execution: persisted/resumed or changed
      // packet state cannot bypass the same executor activation law.
      if (packet && ((isExecutionPacket(packet) && !isPacketDecisionActivation(activation)) || (activation != null && !isPacketDecisionActivation(activation)))) {
        await this.mutateJob(job.id, j => { for (const s of j.route) if (s.taskId === step.taskId && s.status === 'pending') s.status = 'skipped'; });
        await this.recordEscalation(active, job.id, step.stepId, { code: 'ungated-execution', workPackageId: step.taskId, message: `Package ${step.taskId} has no valid Management decision activation.` });
        await this.activity(projectId, 'route', 'decision', { action: 'decision-gated', taskId: step.taskId, accepted: false, reason: 'invalid-activation' }, { jobId: job.id, stepId: step.stepId });
        await this.advance(job.id);
        return 'ok';
      }
      const decision = activation ? job.workGraph?.decisions?.[activation.source] : undefined;
      const decisionReady = !!activation && decisionRecordReady(job, activation.source, this.store.invocationsOf(job.id));
      if (activation && step.kind !== 'jev-choice' && (!decisionReady || decision?.value == null || !activation.accept.includes(decision.value) || step.decisionRef !== decision.invocationId)) {
        await this.markStep(job.id, step.stepId, 'skipped');
        await this.recordEscalation(active, job.id, step.stepId, { code: 'decision-activation-invalid', workPackageId: step.taskId, message: `Package ${step.taskId} no longer has its accepted, causally bound Management decision.` });
        await this.activity(projectId, 'route', 'decision', { action: 'decision-gated', taskId: step.taskId, accepted: false, reason: 'decision-activation-invalid' }, { jobId: job.id, stepId: step.stepId });
        await this.advance(job.id);
        return 'ok';
      }
      // A declined branch is settled by the gate below even when another
      // declined conditional packet is one of its dependencies.
      const declined = activation && decisionReady && decision?.value != null && !activation.accept.includes(decision.value);
      const unmet = declined ? null : this.unmetDependencies(job, step.taskId);
      if (unmet !== null) {
        await this.mutateJob(job.id, (j) => {
          for (const s of j.route) if (s.taskId === step.taskId && s.status === 'pending') s.status = 'skipped';
          j.updatedAt = new Date().toISOString();
        });
        await this.activity(projectId, 'route', 'info', {
          action: 'dependency-blocked',
          dependencyState: 'blocked-dependency',
          taskId: step.taskId,
          packetTitle: step.packetTitle ?? null,
          required: step.required ?? null,
          unmet,
        }, { jobId: job.id, stepId: step.stepId });
        await this.advance(job.id);
        return 'ok';
      }
    }

    if (step.kind === 'relay') {
      // A relay is pure code: it NEVER consumes a model call (Jev included).
      if (step.offeredIds !== undefined && step.offeredIds.length > 0) {
        // Explicit user choice (no coordinator): pause the route honestly.
        const chosen = await this.askUser(active, job, step);
        if (chosen === null) return 'fail';
        await this.applyChoice(active, job, step, chosen, 'user');
      } else if (job.dispatchPlan != null && step.relation !== undefined) {
        // Office Operating Layer handoff: re-authorized at execution time
        // and recorded with full source/target/package/relation identity.
        const ok = await this.recordOfficeHandoff(active, job, step);
        if (!ok) {
          await this.mutateJob(job.id, (j) => {
            for (const s of j.route) if (s.taskId === step.taskId && s.status === 'pending' && s.stepId !== step.stepId) s.status = 'skipped';
          });
          await this.markStep(job.id, step.stepId, 'skipped');
          await this.advance(job.id);
          return 'ok';
        }
      } else if (job.dispatchPlan != null && step.stage === 'return') {
        await this.recordFinalReturn(active, job, step);
      } else {
        await this.activity(projectId, 'handoff', 'runtime', { action: 'relay', note: step.note ?? '', linkId: step.linkId ?? null, stage: step.stage, officeId: step.officeId, fromOfficeId: step.fromOfficeId ?? null, toOfficeId: step.toOfficeId ?? null }, { jobId: job.id, stepId: step.stepId });
        // F03: the Manager's plan becomes the authoritative DispatchPlan HERE —
        // no jev-choice steps exist until the plan (or its declared fallback)
        // materializes them right after this relay.
        if (step.dispatchAnchor === true) await this.materializeDispatch(active, job, step);
      }
      await this.completeStep(job.id, step.stepId);
      return 'ok';
    }

    if (step.kind === 'jev-choice') {
      // DECISION GATE: a packet with conditional activation dispatches only
      // when the recorded Management decision carries an accepted value.
      // - accepted  → dispatch as usual; the tail is stamped with the
      //   authoritative decisionRef (causal identity).
      // - declined  → honestly skipped (legitimate branch, never missing work).
      // - missing/invalid → fail closed: skipped + escalation, never executed.
      if (step.choiceKey === 'dispatch' && step.taskId !== undefined) {
        const gatedPacket = job.dispatchPlan?.packets.find((p) => p.taskId === step.taskId && p.activation?.kind === 'decision');
        if (gatedPacket !== undefined) {
          const key = gatedPacket.activation!.source;
          const decision = job.workGraph?.decisions?.[key];
          const refuse = async (reason: string, declined: boolean, value: string | null): Promise<'ok'> => {
            await this.mutateJob(job.id, (j) => {
              for (const s of j.route) if (s.taskId === step.taskId && s.status === 'pending') s.status = 'skipped';
              if (declined) {
                const g = j.workGraph ?? (j.workGraph = { version: 1, packages: {}, reviews: {}, followUps: {}, escalations: [] });
                (g.declined ??= {})[gatedPacket.taskId] = { decision: value!, decisionRef: decision?.invocationId ?? null, at: new Date().toISOString() };
              }
            });
            await this.activity(projectId, 'route', 'decision', {
              action: 'decision-gated', taskId: gatedPacket.taskId, packetTitle: gatedPacket.title, decisionKey: key,
              accepted: false, decision: value, reason,
              ...(decision?.invocationId ? { decisionRef: decision.invocationId } : {}),
            }, { jobId: job.id, stepId: step.stepId });
            if (!declined)
              await this.recordEscalation(active, job.id, step.stepId, { code: reason, workPackageId: gatedPacket.taskId, message: `Conditional package "${gatedPacket.title}" could not activate — ${reason === 'decision-invalid' ? 'the Management decision output was malformed' : 'no Management decision was recorded'}.` });
            await this.syncPackageStates(active, (await this.store.getJob(projectId, job.id)).job, step.stepId);
            await this.advance(job.id);
            return 'ok';
          };
          if (decision === undefined || decision.value === null)
            return refuse(decision === undefined ? 'decision-missing' : 'decision-invalid', false, null);
          if (!decisionRecordReady(job, key, this.store.invocationsOf(job.id)))
            return refuse('decision-readiness-invalid', false, decision.value);
          if (!gatedPacket.activation!.accept.includes(decision.value))
            return refuse('decision-declined', true, decision.value);
          // Accepted: stamp the causal decisionRef on the choice (inherited
          // by every tail step applyChoice produces) and proceed to dispatch.
          // Stamp BOTH the persisted step and the in-loop copy — applyChoice's
          // stamp reads `step.decisionRef` from whichever instance it holds.
          const activated = await this.mutateJob(job.id, (j, data) => {
            if (j.workGraph?.decisions?.[key]?.invocationId !== decision.invocationId || !decisionRecordReady(j, key, data.invocations)) return false;
            const live = j.route.find((s) => s.stepId === step.stepId);
            if (live) (live as { decisionRef?: string }).decisionRef = decision.invocationId ?? undefined;
            return true;
          });
          if (!activated) return refuse('decision-readiness-invalid', false, decision.value);
          (step as { decisionRef?: string }).decisionRef = decision.invocationId ?? undefined;
          await this.activity(projectId, 'route', 'decision', {
            action: 'decision-gated', taskId: gatedPacket.taskId, packetTitle: gatedPacket.title, decisionKey: key,
            accepted: true, decision: decision.value, decisionRef: decision.invocationId,
          }, { jobId: job.id, stepId: step.stepId });
        }
      }
      // Office Operating Layer: a package with exactly ONE eligible office is
      // a deterministic plan assignment — Jev records it, no model is asked.
      if (step.choiceKey === 'dispatch' && !dispatchNeedsDecision(step.offeredIds ?? [])) {
        const pinned = (step.offeredIds ?? [])[0];
        await this.activity(projectId, 'jev', 'decision', { action: 'dispatch-assignment', choiceKey: 'dispatch', choice: pinned, packetId: step.packetId ?? null, packetTitle: step.packetTitle ?? null, taskId: step.taskId ?? null, allowedOfficeIds: step.offeredIds ?? [], by: 'plan-pinned', modelCall: false, fallback: false }, { jobId: job.id, stepId: step.stepId, botId: step.botId });
        await this.applyChoice(active, job, step, pinned, 'plan-pinned');
        await this.completeStep(job.id, step.stepId);
        return 'ok';
      }
      // A live coordinator decision: mark the step running so the seat is
      // visibly active for the call's duration, then completed on resolve.
      await this.markStep(job.id, step.stepId, 'running');
      const seat = step.botId !== null ? job.snapshot.bots[step.botId] ?? null : null;
      const live = step.botId !== null ? active.detail.bots.find((b) => b.id === step.botId) ?? null : null;
      if (seat !== null && seat.engineKind !== 'coordinator' && live !== null && live.enabled) {
        // Coordinator SEAT on a provider/local ENGINE: a bounded closed
        // choice through the real model — output must be exactly an
        // offered id; anything else falls back to the user pick.
        const outcome = await this.runInvocation(active, job, { ...step, kind: 'invoke' }, seat, null, stepIndex);
        if (outcome === 'cancelled') throw new MuxBotInvokeError('cancelled', 'Task cancelled.');
        // A failed coordinator turn is absorbed by the dispatch fallback or
        // the user pick — it never terminalized the job, so its provisional
        // candidacy is rescinded by exact identity: the cause token this
        // step's invocation recorded at observation.
        if (outcome === 'failed') {
          const invId = this.store.invocationsOf(job.id).filter((i) => i.stepId === step.stepId).pop()?.id;
          const causeId = invId === undefined ? undefined : this.controls.get(job.id)?.invocationCauses.get(invId);
          if (invId !== undefined && causeId !== undefined) await this.rescindAbsorbedCause(job.id, invId, causeId);
        }
        let picked: string | undefined;
        if (outcome === 'ok') {
          const text = (await this.store.getJob(projectId, job.id)).job.results[step.stepId]?.summary ?? '';
          picked = (step.offeredIds ?? []).find((id) => text.trim().startsWith(id) || text.trim() === id);
        }
        if (picked !== undefined) {
          await this.mutateJob(job.id, (j) => {
            j.usage.jevDecisions += 1;
          });
          await this.activity(projectId, 'jev', 'decision', { action: 'coordinator-choice', choiceKey: step.choiceKey, choice: picked, by: 'coordinator-model', ...(step.packetId !== undefined ? { packetId: step.packetId } : {}), ...(step.taskId !== undefined ? { taskId: step.taskId } : {}) }, { jobId: job.id, stepId: step.stepId, botId: step.botId });
          await this.applyChoice(active, job, step, picked, 'coordinator');
        } else if (step.choiceKey === 'dispatch') {
          // Dispatch fallback is the Manager's preferred assignment — a
          // malformed coordinator answer never stalls the route on the user.
          const fallback = this.dispatchFallback(step);
          await this.activity(projectId, 'jev', 'decision', { action: 'dispatch-fallback', packetId: step.packetId ?? null, choice: fallback, reason: 'Model answer was not a valid option id — using the Manager preferred assignment.', by: 'manager-plan' }, { jobId: job.id, stepId: step.stepId, botId: step.botId });
          await this.applyChoice(active, job, step, fallback, 'manager-plan');
        } else {
          // Malformed output AND hard failure both fall back safely to the
          // user — a coordinator engine outage must never stall the route.
          await this.activity(projectId, 'jev', 'info', { action: 'coordinator-choice-invalid', note: 'Model answer was not a valid option id — asking the user.' }, { jobId: job.id, stepId: step.stepId, botId: step.botId });
          const pickedUser = await this.askUser(active, job, step);
          if (pickedUser === null) return 'fail';
          await this.applyChoice(active, job, step, pickedUser, 'user');
        }
        await this.advance(job.id);
        return 'ok';
      }
      const chosen = await this.jevChoose(active, job, step);
      if (chosen === null) return 'fail';
      await this.applyChoice(active, job, step, chosen.id, chosen.by);
      await this.completeStep(job.id, step.stepId);
      return 'ok';
    }

    // kind === 'invoke'
    const bot = job.snapshot.bots[step.botId ?? ''];
    // LIVE availability: the snapshot freezes config, never availability —
    // a stopped bot is bypassed for every future step (Pass-04 §05/§16).
    const live = step.botId !== null ? active.detail.bots.find((b) => b.id === step.botId) ?? null : null;
    const liveOffice = active.detail.offices.find((o) => o.id === step.officeId) ?? null;
    const skippedReason =
      bot === undefined || bot === null
        ? 'seat is empty'
        : live === null || !live.enabled
          ? `${step.role} "${bot.name}" is stopped — bypassed`
          : liveOffice !== null && !liveOffice.enabled
            ? `${liveOffice.name} is disabled — bypassed`
            : null;
    if (skippedReason !== null) {
      await this.activity(projectId, 'route', 'info', { action: 'seat-vacated', note: `${skippedReason}.` }, { jobId: job.id, stepId: step.stepId, botId: step.botId });
      await this.markStep(job.id, step.stepId, 'skipped');
      // R4-F01: a seat/office that is vacant because it was intentionally
      // STOPPED mid-task is cancellation, not silent success — when the stop
      // removed the last work that could produce the deliverable, the job
      // must end 'cancelled'. Pre-existing empty/disabled seats keep the
      // established Studio semantics (skip and continue).
      if ((step.botId !== null && this.stopsFor(job.id).stoppedBots.has(step.botId)) || this.stopsFor(job.id).stoppedOffices.has(step.officeId))
        await this.failIfStoppedWorkWasRequired(job.id, `${skippedReason}.`);
      await this.advance(job.id);
      return 'ok';
    }
    // JEV LAW: a Coordinator seat never executes domain work or runs worker
    // tools — the only coordinator invocation is a bounded multi-option
    // choice (handled in the jev-choice branch). Fail closed, zero calls.
    if (isCoordinatorDomainWork(bot, step)) {
      const recorded = this.recordCause(job.id, { code: 'coordinator-domain-work', message: `Coordinator "${bot.name}" cannot execute domain work — it routes and tracks only.`, source: 'office-layer', scope: 'job', invocationId: null, provisional: false });
      await this.activity(projectId, 'route', 'decision', { action: 'escalation', code: recorded.code, message: recorded.message, workPackageId: step.taskId ?? null }, { jobId: job.id, stepId: step.stepId, botId: bot.id });
      return 'fail';
    }
    // DECISION GATE — a 'decide' invoke may run only when every required
    // predecessor package has completed. Unmet: the adjudication is skipped
    // honestly; no decision is recorded and gated packets fail closed.
    if (step.stage === 'decide' && !await this.admitDecision(active, job, step, 'invocation')) return 'ok';
    // R5-F02: successful Manager final synthesis is INELIGIBLE before the
    // invocation is even created unless EVERY required packet reached
    // completed on its own required steps — packet truth, not merely the
    // dependency chain. A dependency-free packet (dependsOnTaskIds=[]) must
    // still prove its workers all succeeded; cancelled/stopped/failed/
    // skipped/missing required work withholds synthesis with zero calls.
    if (step.stage === 'summarize' && job.dispatchPlan != null) {
      const truth = this.terminalTruth(job);
      if (!truth.synthesisEligible) {
        const depBlocked = truth.missingRequired.filter((m) => m.unmet !== null);
        const reviewBlocked = truth.missingRequired.filter((m) => m.review !== null);
        await this.markStep(job.id, step.stepId, 'skipped');
        await this.activity(projectId, 'route', 'info', {
          action: 'synthesis-withheld',
          dependencyState: depBlocked.length > 0 ? 'blocked-dependency' : reviewBlocked.length > 0 ? 'required-review-open' : 'required-work-incomplete',
          reason: depBlocked.length > 0 ? 'required dependency chain unresolved' : reviewBlocked.length > 0 ? 'required independent review did not pass' : 'required packet did not complete',
          taskIds: truth.missingRequired.map((m) => m.taskId),
          packetStates: Object.fromEntries(truth.missingRequired.map((m) => [m.taskId, m.state])),
          blockers: this.layerReadiness(job).synthesis.blockers,
        }, { jobId: job.id, stepId: step.stepId });
        await this.advance(job.id);
        return 'ok';
      }
    }
    const office = job.snapshot.offices[step.officeId];
    const invocation = await this.runInvocation(active, job, step, bot, office ?? null, stepIndex);
    if (invocation === 'cancelled') {
      if (this.stopsFor(job.id).stoppedBots.has(bot.id) && !active.controller.signal.aborted) {
        // Bot-level stop: the single invocation is cancelled, the seat is
        // bypassed, and the Studio run continues around the stopped bot.
        await this.markStep(job.id, step.stepId, 'skipped');
        await this.activity(projectId, 'route', 'info', { action: 'bot-stopped', note: `"${bot.name}" was stopped — remaining steps for this seat are skipped.` }, { jobId: job.id, stepId: step.stepId, botId: bot.id });
        await this.failIfStoppedWorkWasRequired(job.id, `"${bot.name}" was stopped before its required work could run.`);
        await this.advance(job.id);
        return 'ok';
      }
      if (this.stopsFor(job.id).stoppedOffices.has(step.officeId) && !active.controller.signal.aborted) {
        // Office-level stop: the in-office invocation is cancelled and the
        // office's remaining steps are skipped — the run continues around it.
        await this.mutateJob(job.id, (j) => {
          for (const s of j.route) if (s.status === 'pending' && s.officeId === step.officeId) s.status = 'skipped';
          j.updatedAt = new Date().toISOString();
        });
        await this.markStep(job.id, step.stepId, 'skipped');
        await this.activity(projectId, 'route', 'info', { action: 'office-stopped', note: `"${office?.name ?? 'Office'}" was stopped — its remaining steps are skipped.` }, { jobId: job.id, stepId: step.stepId });
        await this.failIfStoppedWorkWasRequired(job.id, `"${office?.name ?? 'Office'}" was stopped before its required work could run.`);
        await this.advance(job.id);
        return 'ok';
      }
      throw new MuxBotInvokeError('cancelled', 'Task cancelled.');
    }
    if (invocation === 'failed') {
      // Studio SOP (Pass-04): failure of an OPTIONAL participant skips only
      // that seat — the route continues so later aggregates report actuals.
      // Structural roles (manager/supervisor/coordinator) and jobs with no
      // other participant left fail closed instead.
      // Capability & Assistance layer: a role-policy-violation on a
      // NON-EXECUTION execute step earns ONE bounded recovery — the same
      // seat/WorkPackage re-invoked once carrying the recovery notice and
      // only authorized Mux capabilities. The forbidden command is never
      // translated; execution roles and second violations fail closed.
      if (await this.maybeRecovery(job, step)) {
        await this.advance(job.id);
        return 'ok';
      }
      // One generic law for every template: dependents of a failed required
      // package are fenced (dependency-blocked) and synthesis is withheld, so
      // absorbing the seat never spends quota on work that cannot complete.
      const optional = step.role === 'advisor' || step.role === 'worker';
      const othersRemain = job.route.some((s) => s.status === 'pending' && s.kind === 'invoke' && s.botId !== bot.id);
      if (optional && othersRemain) {
        // The seat's failure is absorbed — the run continues. Rescind its
        // provisional candidacy by exact identity: the cause token this
        // step's invocation recorded at observation. A later Stop or cause
        // retained behind it becomes authoritative, and a stale job.error
        // derived from the absorbed failure is synchronized away.
        const invId = this.store.invocationsOf(job.id).filter((i) => i.stepId === step.stepId).pop()?.id;
        const causeId = invId === undefined ? undefined : this.controls.get(job.id)?.invocationCauses.get(invId);
        if (invId !== undefined && causeId !== undefined) await this.rescindAbsorbedCause(job.id, invId, causeId);
        await this.mutateJob(job.id, (j) => {
          for (const s of j.route) if (s.status === 'pending' && s.botId === bot.id) s.status = 'skipped';
          j.updatedAt = new Date().toISOString();
        });
        await this.activity(projectId, 'route', 'info', { action: 'participant-failed', note: `${step.role} "${bot.name}" failed — remaining steps for this seat are skipped; the run continues.` }, { jobId: job.id, stepId: step.stepId, botId: bot.id });
        await this.advance(job.id);
        return 'ok';
      }
      return 'fail';
    }
    await this.advance(job.id);
    return 'ok';
  }

  private async completeStep(jobId: string, stepId: string): Promise<void> {
    await this.markStep(jobId, stepId, 'completed');
    await this.advance(jobId);
  }
  private async markStep(jobId: string, stepId: string, status: MuxBotRouteStep['status'], invocationId?: string): Promise<void> {
    await this.mutateJob(jobId, (j) => {
      const s = j.route.find((x) => x.stepId === stepId);
      if (!s) return;
      s.status = status;
      if (invocationId !== undefined) s.invocationId = invocationId;
    });
  }
  private async advance(jobId: string): Promise<void> {
    await this.mutateJob(jobId, (j) => {
      j.nextStepIndex += 1;
      j.updatedAt = new Date().toISOString();
    });
  }

  /** waiting-user: suspend the route until muxbot:taskResolve or cancel. */
  private async askUser(
    active: NonNullable<MuxBotRunner['active']>,
    job: MuxBotJob,
    step: MuxBotRouteStep,
  ): Promise<string | null> {
    const options: { id: string; label: string }[] = (step.offeredIds ?? []).map((id) => ({
      id,
      label:
        step.choiceKey === 'target-office'
          ? active.detail.offices.find((o) => o.id === id)?.name ?? id
          : active.detail.bots.find((b) => b.id === id)?.name ?? id,
    }));
    // Register the resolver before publishing waiting-user — a resolveChoice or
    // cancel that already observes the state must always find a pending promise.
    let resolvePick!: (value: string) => void;
    const pickedPromise = new Promise<string>((resolve) => { resolvePick = resolve; });
    this.userChoice.set(job.id, resolvePick);
    try {
      if (active.controller.signal.aborted) return null;
      await this.mutateJob(job.id, (j) => {
        j.state = 'waiting-user';
        j.pendingUser = { kind: step.choiceKey === 'worker' ? 'choose-worker' : 'choose-office', options };
        j.updatedAt = new Date().toISOString();
      });
      await this.activity(active.projectId, 'route', 'decision', { action: 'user-choice-requested', choiceKey: step.choiceKey, options }, { jobId: job.id, stepId: step.stepId });
      const picked = await pickedPromise;
      if (picked === '__cancelled__' || active.controller.signal.aborted) return null;
      await this.mutateJob(job.id, (j) => {
        j.state = 'running';
        j.pendingUser = null;
        j.updatedAt = new Date().toISOString();
      });
      return picked;
    } finally {
      this.userChoice.delete(job.id);
    }
  }

  /** The Manager's deterministic assignment for a dispatch packet — the
   * preferred office when it is still offered, else the first offered id. */
  private dispatchFallback(step: MuxBotRouteStep): string {
    const offered = step.offeredIds ?? [];
    return step.preferredId !== undefined && offered.includes(step.preferredId) ? step.preferredId : offered[0];
  }

  /**
   * R2-01 — dependency fence state for a packet. Returns null when every
   * declared prerequisite exists and has reached terminal SUCCESS (a
   * completed execute step). Otherwise lists each unmet prerequisite with
   * its live dependency state: 'missing' (never materialized —
   * unknown/unstaffable), 'waiting-dependency' (still pending), or the
   * dep's terminal step status (skipped/failed/cancelled). The dependency
   * edge is mandatory even when the prerequisite packet itself is optional.
   */
  /** R3-F01 packet execution state: a packet is 'completed' only when EVERY
   * required worker execute step belonging to it reached terminal success —
   * one successful worker never completes a packet whose other workers
   * failed, were cancelled/stopped, skipped, or still run. No execute steps
   * at all means the packet never produced work: 'waiting-dependency' while
   * its dispatch choice is still live, 'missing' once it is gone. */
  private packetExecutionState(
    job: MuxBotJob,
    taskId: string,
  ): 'completed' | 'waiting-dependency' | 'missing' | 'skipped' | 'failed' | 'cancelled' {
    const exec = job.route.filter((s) => s.taskId === taskId && s.kind === 'invoke' && s.stage === 'execute');
    if (exec.length === 0) {
      const choice = job.route.find((s) => s.taskId === taskId && s.kind === 'jev-choice');
      return choice !== undefined && choice.status !== 'skipped' ? 'waiting-dependency' : 'missing';
    }
    // A terminal non-success anywhere makes the packet permanently
    // unsuccessful — dependents never run on partial results. A failed step
    // superseded by a capability-recovery retry is dead history on BOTH
    // counts: the retry is the packet's live execution truth.
    const live = exec.filter((s) => !exec.some((r) => r.recoveryFor === s.stepId));
    const dead = live.find((s) => s.status === 'failed' || s.status === 'cancelled' || s.status === 'skipped');
    if (dead !== undefined) return dead.status as 'failed' | 'cancelled' | 'skipped';
    if (live.some((s) => s.status !== 'completed')) return 'waiting-dependency';
    // Every dependency and Manager decision gate uses this same predicate.
    // A yielded coordination checkpoint is not mature domain work while a
    // required capability obligation remains unresolved or failed.
    const obligations = Object.values(job.workGraph?.obligations ?? {}).filter(o => o.parentWorkPackageId === taskId && o.required && OBLIGATION_BLOCKING.has(o.status));
    if (obligations.length > 0)
      return obligations.some(o => o.status === 'failed' || o.status === 'denied' || o.status === 'escalated') ? 'failed' : 'waiting-dependency';
    return 'completed';
  }

  /**
   * R5 — CENTRAL TERMINAL TRUTH. The single authoritative evaluation that
   * decides whether a job may complete and whether final Manager synthesis is
   * eligible. Every terminal decision in this class consumes its verdict:
   *
   *   - stop branches + seat-vacated skip  → stopExhaustedRequiredWork
   *   - pre-summarize gate                  → synthesisEligible
   *   - route-tail aggregation              → missingRequired / completable
   *
   * Inputs: the job's own route/step/task truth, the dispatchPlan's required
   * packets, and the job-generation's accepted Stop intent (controls).
   *
   * Laws enforced here:
   *   mechanical route exhaustion ≠ completion
   *   skipped / cancelled / stopped / blocked / missing ≠ success
   *   zero sends ≠ success
   *   dependency-free (dependsOnTaskIds=[]) ≠ packet-complete
   */
  private terminalTruth(job: MuxBotJob): {
    completable: boolean;
    synthesisEligible: boolean;
    missingRequired: { taskId: string; state: string; unmet: { taskId: string; state: string }[] | null; review: string | null }[];
    stopAccepted: boolean;
    stopExhaustedRequiredWork: boolean;
    stopVoidedCompletion: boolean;
  } {
    const ctl = this.controls.get(job.id);
    const stoppedBots = ctl?.stoppedBots ?? new Set<string>();
    const stoppedOffices = ctl?.stoppedOffices ?? new Set<string>();
    const stopAccepted = stoppedBots.size > 0 || stoppedOffices.size > 0;
    const liveInvoke = (s: MuxBotRouteStep): boolean =>
      s.status === 'pending' && s.kind === 'invoke' &&
      (s.botId === null || !stoppedBots.has(s.botId)) &&
      !stoppedOffices.has(s.officeId);
    const exec = job.route.filter((s) => s.kind === 'invoke' && s.stage === 'execute');
    const execCompleted = exec.some((s) => s.status === 'completed');
    const deliverableExhausted =
      exec.length > 0 && !execCompleted && !exec.some(liveInvoke);
    // Mid-route: the accepted Stop removed every live seat that could still
    // produce required work — the generation must end cancelled, not run on
    // to a mechanical 'completed'.
    const stopExhaustedRequiredWork =
      stopAccepted && (!job.route.some(liveInvoke) || deliverableExhausted);
    // Tail: an accepted Stop voided every deliverable — the route carried
    // execute work but none of it completed this generation. Route
    // exhaustion can never upgrade that to success.
    const stopVoidedCompletion = stopAccepted && exec.length > 0 && !execCompleted;
    // Office layer: a REQUIRED package whose required independent review has
    // not closed with PASS is not complete — authors cannot self-certify.
    const missingRequired = (job.dispatchPlan?.packets ?? [])
      .filter((p) => p.required)
      .map((p): { taskId: string; state: string; unmet: { taskId: string; state: string }[] | null; review: string | null } | null => {
        // DECISION-DECLINED: a recorded Management decision is the branch
        // verdict — the conditionally-required packet is terminal-satisfied,
        // never missing work.
        if (job.workGraph?.declined?.[p.taskId] !== undefined) return null;
        // IR-07: a packet cannot complete while a REQUIRED obligation it
        // opened is still blocking — unresolved/routed/active/escalated
        // capability work is missing work, not success.
        const openObligation = Object.values(job.workGraph?.obligations ?? {})
          .some((o) => o.parentWorkPackageId === p.taskId && o.required && OBLIGATION_BLOCKING.has(o.status));
        if (openObligation)
          return { taskId: p.taskId, state: 'obligation-open', unmet: null, review: null };
        const state = this.packetExecutionState(job, p.taskId);
        const review = p.review?.required === true && state === 'completed' ? (job.workGraph?.reviews[p.taskId]?.state ?? 'pending') : null;
        return review !== null && review !== 'passed'
          ? { taskId: p.taskId, state: review === 'rejected' || review === 'unresolved' || review === 'blocked' ? `review-${review}` : 'waiting-review', unmet: null, review }
          : { taskId: p.taskId, state, unmet: this.unmetDependencies(job, p.taskId), review: null };
      })
      .filter((t): t is NonNullable<typeof t> => t !== null)
      .filter((t) => t.state !== 'completed');
    // Synthesis shares adjudication's evidence/obligation law for its
    // pre-decision inputs, in addition to activated post-decision work.
    for (const decision of job.route.filter(s => s.stage === 'decide')) {
      const readiness = evaluateDecisionReadiness(job, decision, this.store.invocationsOf(job.id));
      for (const taskId of [...readiness.missingPackageIds, ...readiness.failedPackageIds])
        if (!missingRequired.some(m => m.taskId === taskId)) missingRequired.push({ taskId, state: 'decision-evidence-missing', unmet: null, review: null });
    }
    return {
      missingRequired,
      synthesisEligible: missingRequired.length === 0,
      completable: missingRequired.length === 0 && !stopVoidedCompletion,
      stopAccepted,
      stopExhaustedRequiredWork,
      stopVoidedCompletion,
    };
  }

  /**
   * R4-F01 — truthful terminal aggregation after a seat/office stop splice:
   * a cancelled invocation must never let the job report 'completed' when the
   * stop removed the last work that could produce the task's deliverable.
   * Delegates to terminalTruth (R5) — the single evaluator for this decision.
   */
  private async failIfStoppedWorkWasRequired(jobId: string, message: string): Promise<void> {
    const { job } = await this.store.getJob(this.active!.projectId, jobId);
    if (this.terminalTruth(job).stopExhaustedRequiredWork)
      throw new MuxBotInvokeError('cancelled', message);
  }

  private unmetDependencies(job: MuxBotJob, taskId: string): { taskId: string; state: string }[] | null {
    const packet = job.dispatchPlan?.packets.find((p) => p.taskId === taskId);
    if (packet === undefined || packet.dependsOnTaskIds.length === 0) return null;
    const unmet: { taskId: string; state: string }[] = [];
    for (const depId of packet.dependsOnTaskIds) {
      const state = this.packetExecutionState(job, depId);
      // A dependency is satisfied only by a COMPLETED package — including a
      // PASS on its required independent review (Office Operating Layer).
      const dep = job.dispatchPlan?.packets.find((p) => p.taskId === depId);
      const review = state === 'completed' && dep?.review?.required === true ? (job.workGraph?.reviews[depId]?.state ?? 'pending') : 'passed';
      if (state !== 'completed') unmet.push({ taskId: depId, state });
      else if (review !== 'passed') unmet.push({ taskId: depId, state: review === 'pending' || review === 'in-review' || review === 'challenged' ? 'waiting-review' : `review-${review}` });
    }
    return unmet.length > 0 ? unmet : null;
  }

  /**
   * F03 — Manager-authoritative DispatchPlan. Runs at the dispatch anchor
   * relay (the Management→Coordinator handoff): parses the Manager's 'plan'
   * output into validated work packets, or declares the deterministic
   * per-office fallback, then splices one bounded jev-choice per packet in
   * dependency order. The coordinator can only ASSIGN inside each packet's
   * allowedOfficeIds — it can never create, rewrite, or drop packet work.
   */
  private async materializeDispatch(
    active: NonNullable<MuxBotRunner['active']>,
    job: MuxBotJob,
    anchor: MuxBotRouteStep,
  ): Promise<void> {
    const planStep = job.route.find((s) => s.stage === 'plan' && s.role === 'manager' && s.status === 'completed');
    // F09: results[] holds a bounded summary — read the plan from the
    // canonical invocation text so long plans are never truncated.
    const planInv = planStep?.invocationId !== null && planStep?.invocationId !== undefined
      ? this.store.invocationsOf(job.id).find((i) => i.id === planStep.invocationId)
      : undefined;
    const planText = planInv ? invocationResultText(planInv) : (planStep !== undefined ? (job.results[planStep.stepId]?.summary ?? '') : '');
    const workOffices = active.detail.offices.filter((o) => o.type === 'work' && o.enabled);
    const ordered = orderOfficesByLinks(workOffices, active.detail.links);
    const managementIds = active.detail.offices.filter(isManagement).map((o) => o.id);
    const template = active.detail.project.workGraph ?? null;
    const parsed = planText !== ''
      ? parseDispatchPlan(planText, ordered.map((o) => o.id), job.objective, managementIds, template !== null)
      : { plan: null, reason: 'no plan output' } as ReturnType<typeof parseDispatchPlan>;
    let plan = parsed.plan;
    let reason: string | null = null;
    if (plan === null && parsed.code === 'management-domain-work') {
      // MANAGEMENT DOMAIN-WORK RESTRICTION: the Manager tried to keep domain
      // work in the control plane — fail closed and escalate; never silently
      // execute it in Management or re-route it elsewhere.
      const why = `Manager plan rejected (${parsed.reason}) — Management does not execute domain work.`;
      await this.activity(active.projectId, 'route', 'decision', { action: 'manager-plan-invalid', reason: parsed.reason, code: parsed.code }, { jobId: job.id, stepId: anchor.stepId });
      await this.recordEscalation(active, job.id, anchor.stepId, { code: 'management-domain-work', workPackageId: null, message: why });
      throw new MuxBotInvokeError('management-domain-work', why);
    }
    if (plan === null && planText !== '') {
      // R3-F01 invalid-graph law: a REJECTED Manager dependency graph (cycle,
      // unknown dependsOnTaskIds, malformed plan) is never silently replaced
      // by an executable fallback — the rejection is recorded and the run
      // fails before any packet executes. The deterministic fallback below
      // stays ONLY for a genuinely absent plan (no Manager output at all)
      // and for Jev routing failures inside a VALID plan.
      const why = `Manager output rejected (${parsed.reason ?? 'invalid dispatch plan'}) — run stopped before packet execution.`;
      await this.activity(active.projectId, 'route', 'decision', {
        action: 'manager-plan-invalid',
        reason: parsed.reason ?? 'invalid dispatch plan',
      }, { jobId: job.id, stepId: anchor.stepId });
      throw new MuxBotInvokeError('manager-plan-invalid', why);
    }
    if (template !== null) {
      // Template work graph = configuration: structure from the workspace,
      // refinements from the Manager. Recorded on the plan (templateApplied).
      const merged = applyWorkGraphTemplate(plan, template, job.objective);
      if (merged.plan === null) {
        await this.activity(active.projectId, 'route', 'decision', { action: 'manager-plan-invalid', reason: merged.reason ?? 'invalid work graph' }, { jobId: job.id, stepId: anchor.stepId });
        throw new MuxBotInvokeError('manager-plan-invalid', `Work graph rejected (${merged.reason ?? 'invalid'}) — run stopped before packet execution.`);
      }
      if (plan === null) reason = 'No Manager plan output — the workspace work graph applies as declared.';
      plan = merged.plan;
    }
    if (plan === null) {
      reason = 'No Manager plan output — deterministic per-office plan applies.';
      plan = fallbackDispatchPlan(job.objective, ordered);
    }
    // OFFICE OPERATING LAYER validation: ownership, eligibility, review
    // feasibility and relations. Rejections and escalations fail closed
    // BEFORE any package executes; Management never absorbs missing work.
    const layer = validatePlan(plan, active.detail.offices, active.detail.bots);
    if (layer.rejection !== null) {
      await this.activity(active.projectId, 'route', 'decision', { action: 'manager-plan-invalid', reason: layer.rejection.message, code: layer.rejection.code }, { jobId: job.id, stepId: anchor.stepId });
      await this.recordEscalation(active, job.id, anchor.stepId, { code: layer.rejection.code, workPackageId: layer.rejection.workPackageId ?? null, message: layer.rejection.message });
      throw new MuxBotInvokeError(layer.rejection.code, layer.rejection.message);
    }
    for (const e of layer.escalations) await this.recordEscalation(active, job.id, anchor.stepId, { code: e.code, workPackageId: e.workPackageId ?? null, message: e.message });
    const fatal = layer.escalations.find((e) => plan!.packets.find((p) => p.taskId === e.workPackageId)?.required !== false);
    if (fatal !== undefined) throw new MuxBotInvokeError(fatal.code, fatal.message);
    plan = layer.plan!;
    // Coordinator seat identity is recorded on each choice step for evidence;
    // the seat's engine decides HOW the choice is made at run time.
    const coordinatorSeat = seatBot(active.detail.bots, anchor.officeId, 'coordinator');
    const choices: MuxBotRouteStep[] = plan.packets.map((packet, i) => ({
      stepId: `${anchor.stepId}-d${i + 1}`,
      kind: 'jev-choice' as const,
      stage: 'dispatch',
      spliced: true as const,
      botId: coordinatorSeat?.id ?? null,
      officeId: anchor.officeId,
      role: 'coordinator' as const,
      status: 'pending' as const,
      invocationId: null,
      choiceKey: 'dispatch' as const,
      packetId: packet.taskId,
      packetTitle: packet.title,
      taskId: packet.taskId,
      required: packet.required,
      dependsOnTaskIds: packet.dependsOnTaskIds,
      offeredIds: packet.allowedOfficeIds,
      preferredId: packet.preferredOfficeId ?? packet.allowedOfficeIds[0],
      note: `Assign "${packet.title}" (packet ${packet.taskId}) to a work office${packet.dependsOnTaskIds.length > 0 ? ` — runs only after ${packet.dependsOnTaskIds.join(', ')} completes` : ''}`,
    }));
    // DECISION-GATED PACKETS: a packet declaring activation stays dormant
    // until the Management office's adjudication records an accepted value.
    // The 'decide' invoke is spliced before the FIRST gated packet's choice —
    // route order guarantees every earlier packet (the gated packets'
    // dependencies) has already run. The step requires the gated packets'
    // declared dependencies to be completed before it may invoke.
    const gated = plan.packets.filter((p) => p.activation?.kind === 'decision' && p.activation.source === 'management');
    // Unrelated required additions may sort after a conditional packet in the
    // dependency DAG. Schedule all pre-decision evidence before adjudication,
    // keeping each partition's existing topological order and packet semantics.
    const requires = decisionPackageIds(plan, { decisionKey: 'management', requiresTaskIds: [...new Set(gated.flatMap(p => p.dependsOnTaskIds))] });
    if (gated.length > 0) choices.splice(0, choices.length, ...choices.filter(c => requires.includes(c.taskId!)), ...choices.filter(c => !requires.includes(c.taskId!)));
    const firstGated = choices.findIndex((c) => gated.some((p) => p.taskId === c.taskId));
    if (firstGated >= 0) {
      const managerSeat = seatBot(active.detail.bots, anchor.officeId, 'manager');
      choices.splice(firstGated, 0, {
        stepId: `${anchor.stepId}-decide`,
        kind: 'invoke' as const,
        stage: 'decide',
        spliced: true as const,
        botId: managerSeat?.id ?? null,
        officeId: anchor.officeId,
        role: 'manager' as const,
        status: 'pending' as const,
        invocationId: null,
        requiresTaskIds: requires,
        decisionKey: 'management',
        note: `Manager adjudication — the recorded decision activates (${gated.map((p) => p.taskId).join(', ')}) or declines them`,
      });
    }
    const finalPlan = plan;
    const escalations = layer.escalations.map((e) => ({ code: e.code, workPackageId: e.workPackageId ?? null, message: e.message }));
    await this.mutateJob(job.id, (j) => {
      // Idempotent: a re-run of the anchor (resume path) never re-splices.
      if (j.dispatchPlan != null) return;
      j.dispatchPlan = finalPlan;
      j.workGraph = { version: 1, packages: {}, reviews: {}, followUps: {}, escalations: [...escalations] };
      const at = j.route.findIndex((s) => s.stepId === anchor.stepId);
      if (at >= 0) j.route.splice(at + 1, 0, ...choices.map((s) => structuredClone(s)));
      j.routeRevision += 1;
    });
    await this.activity(active.projectId, 'route', 'decision', {
      action: 'dispatch-plan',
      source: finalPlan.source,
      packets: finalPlan.packets.map((p) => ({
        taskId: p.taskId,
        title: p.title,
        allowedOfficeIds: p.allowedOfficeIds,
        required: p.required,
        dependsOnTaskIds: p.dependsOnTaskIds,
        capability: p.capability ?? null,
        seatRole: p.seatRole ?? null,
        activation: p.activation ?? null,
        review: p.review?.required ? { reviewerOfficeId: p.review.reviewerOfficeId, reviewerRole: p.review.reviewerRole, maxCorrections: p.review.maxCorrections } : null,
        returnToManagement: p.returnToManagement !== false,
      })),
      relations: (finalPlan.relations ?? []).map((r) => ({ fromOfficeId: r.fromOfficeId, toOfficeId: r.toOfficeId, kind: r.kind, bidirectional: r.bidirectional, workPackageId: r.workPackageId })),
      managementOfficeId: anchor.officeId,
      templateApplied: finalPlan.templateApplied === true,
      ...(reason !== null ? { reason } : {}),
    }, { jobId: job.id, stepId: anchor.stepId });
    const fresh = (await this.store.getJob(active.projectId, job.id)).job;
    await this.syncPackageStates(active, fresh, anchor.stepId);
  }

  // ── Office Operating Layer coordination (Jev, code-only) ────────────────

  /** Resolved owner office per package (from recorded dispatch choices). */
  private ownerOf(job: MuxBotJob): Record<string, string | null> {
    const out: Record<string, string | null> = {};
    for (const p of job.dispatchPlan?.packets ?? []) out[p.taskId] = job.route.find((s) => s.kind === 'jev-choice' && s.taskId === p.taskId)?.resolvedId ?? null;
    return out;
  }

  private handoffContext(active: NonNullable<MuxBotRunner['active']>, job: MuxBotJob): HandoffContext {
    const reviewerOf: Record<string, string | null> = {};
    for (const [id, r] of Object.entries(job.workGraph?.reviews ?? {})) reviewerOf[id] = r.reviewerOfficeId;
    return { plan: job.dispatchPlan!, offices: active.detail.offices, ownerOf: this.ownerOf(job), reviewerOf, capabilityOwner: this.capabilityOwner(active) };
  }

  /** The assistance authorization basis: enabled Work offices owning a
   * capability under the project's registry (or the legacy tag default). */
  private capabilityOwner(active: NonNullable<MuxBotRunner['active']>): (capabilityId: string) => readonly string[] {
    return (capabilityId) => capabilityRegistry(active.detail.project, active.detail.offices)
      .filter((s) => s.id === capabilityId && s.owner === 'office' && !isNonDelegable(s, s.id))
      .map((s) => s.officeId)
      .filter((id): id is string => id !== undefined && active.detail.offices.some((o) => o.id === id && o.enabled && !isManagement(o)));
  }

  /** Observed execution facts → office-layer readiness + synthesis verdict. */
  private layerReadiness(job: MuxBotJob) {
    const plan = job.dispatchPlan ?? { packets: [] };
    const facts: Record<string, PackageFacts> = {};
    for (const p of plan.packets) {
      const choice = job.route.find((s) => s.kind === 'jev-choice' && s.taskId === p.taskId);
      const exec = job.route.filter((s) => s.taskId === p.taskId && s.kind === 'invoke' && s.stage === 'execute');
      const st = this.packetExecutionState(job, p.taskId);
      const execution: ExecutionFact =
        st === 'completed' ? 'completed'
          : st === 'failed' || st === 'cancelled' || st === 'skipped' ? st
            : st === 'missing' ? (choice?.status === 'skipped' ? 'skipped' : 'none')
              : exec.some((s) => s.status === 'running' || s.status === 'waiting-approval') ? 'running'
                : exec.length > 0 ? 'pending' : 'none';
      const blockers = Object.values(job.workGraph?.obligations ?? {}).filter(o => o.parentWorkPackageId === p.taskId && o.required && OBLIGATION_BLOCKING.has(o.status));
      facts[p.taskId] = { execution: blockers.length ? blockers.some(o => o.status === 'failed' || o.status === 'denied') ? 'failed' : 'pending' : execution,
        dispatched: choice?.resolvedId !== undefined, review: job.workGraph?.reviews[p.taskId] ?? null, decisionDeclined: job.workGraph?.declined?.[p.taskId] !== undefined };
    }
    const readiness = packageReadiness(plan, facts);
    return { readiness, synthesis: synthesisReadiness(plan, readiness) };
  }

  /** Persist + record every package state TRANSITION (idempotent). */
  private async syncPackageStates(active: NonNullable<MuxBotRunner['active']>, job: MuxBotJob, stepId: string | null): Promise<void> {
    if (job.dispatchPlan == null) return;
    const { readiness } = this.layerReadiness(job);
    const owner = this.ownerOf(job);
    const changed: { taskId: string; state: string; previous: string | null; reason: string | null; unmet: readonly { taskId: string; state: string }[] }[] = [];
    await this.mutateJob(job.id, (j) => {
      // Settled projections are terminal — a late readiness recompute can
      // never resurrect a package on a job that already terminalized.
      if (TERMINAL.includes(j.state)) return;
      const g = j.workGraph ?? (j.workGraph = { version: 1, packages: {}, reviews: {}, followUps: {}, escalations: [] });
      for (const [taskId, r] of Object.entries(readiness)) {
        const prev = g.packages[taskId]?.state ?? null;
        if (prev === r.state && g.packages[taskId]?.ownerOfficeId === (owner[taskId] ?? null)) continue;
        g.packages[taskId] = { state: r.state, ownerOfficeId: owner[taskId] ?? null, ...(g.packages[taskId]?.settlement !== undefined ? { settlement: g.packages[taskId]!.settlement } : {}) };
        if (prev !== r.state) changed.push({ taskId, state: r.state, previous: prev, reason: r.reason, unmet: r.unmet });
      }
    });
    for (const c of changed) {
      const packet = job.dispatchPlan.packets.find((p) => p.taskId === c.taskId);
      await this.activity(active.projectId, 'route', 'decision', {
        action: 'work-package', workPackageId: c.taskId, title: packet?.title ?? null, state: c.state, previousState: c.previous,
        ownerOfficeId: owner[c.taskId] ?? null, required: packet?.required ?? null, reason: c.reason,
        unmet: c.unmet.map((u) => ({ taskId: u.taskId, state: u.state })), reviewRequired: packet?.review?.required === true,
      }, { jobId: job.id, stepId });
    }
  }

  private async recordEscalation(active: NonNullable<MuxBotRunner['active']>, jobId: string, stepId: string | null, e: { code: string; workPackageId: string | null; message: string }): Promise<void> {
    const escalationId = `esc_${createHash('sha256').update(JSON.stringify([jobId, e.workPackageId, e.code, e.message])).digest('hex').slice(0, 16)}`;
    const added = await this.mutateJob(jobId, (j) => {
      if (!j.workGraph || j.workGraph.escalations.some(x => x.escalationId === escalationId || (x.code === e.code && x.workPackageId === e.workPackageId && x.message === e.message))) return false;
      j.workGraph.escalations.push({ ...e, escalationId }); return true;
    });
    // Escalation is a recorded blocker FOR Management — surfaced in final
    // synthesis; it never triggers an extra Manager model call by itself.
    if (added) await this.activity(active.projectId, 'route', 'decision', { action: 'escalation', ...e, escalationId, toOfficeId: active.detail.offices.find(isManagement)?.id ?? null, relation: 'escalation' }, { jobId, stepId });
  }

  /** Last completed authoring invocation of a package (packet reference). */
  private packageSource(job: MuxBotJob, taskId: string): { botId: string | null; officeId: string | null; invocationId: string | null; role: string | null } {
    const s = [...job.route].reverse().find((x) => x.taskId === taskId && x.kind === 'invoke' && (x.stage === 'execute' || x.stage === 'aggregate' || x.stage === 'follow-up') && x.status === 'completed');
    const bot = s?.botId ? job.snapshot.bots[s.botId] ?? null : null;
    return { botId: s?.botId ?? null, officeId: s?.officeId ?? null, invocationId: s?.invocationId ?? null, role: bot ? seatRoleOf(bot) : null };
  }

  /** CROSS-OFFICE HANDOFF LAW at execution time: authorize, then record the
   * full handoff identity (History / Replay / Mission Control / Packet
   * Inspector all read this one event). Returns false when blocked. */
  private async recordOfficeHandoff(active: NonNullable<MuxBotRunner['active']>, job: MuxBotJob, step: MuxBotRouteStep): Promise<boolean> {
    const relation = step.relation!;
    const from = step.fromOfficeId ?? null;
    const to = step.toOfficeId ?? step.officeId;
    const workPackageId = step.taskId ?? null;
    const sourceTask = relation === 'dependency' ? (step.sourceTaskId ?? null) : workPackageId;
    const decision = from === null
      ? { allowed: false, basis: null, reason: 'unknown-source-office' }
      : authorizeHandoff(this.handoffContext(active, job), { fromOfficeId: from, toOfficeId: to, relation, workPackageId, sourceWorkPackageId: step.sourceTaskId ?? null, reply: (relation === 'follow-up' || relation === 'assistance') && step.stage === 'result', capability: relation === 'assistance' && step.assistanceId !== undefined ? job.workGraph?.assist?.[step.assistanceId]?.requiredCapability : undefined });
    const source = sourceTask !== null ? this.packageSource(job, sourceTask) : { botId: null, officeId: null, invocationId: null, role: null };
    const reviewer = workPackageId !== null ? job.workGraph?.reviews[workPackageId] ?? null : null;
    const targetBotId = relation === 'review' ? reviewer?.reviewerBotId ?? null
      : relation === 'review-challenge' ? reviewer?.authorBotIds.find((id) => (job.snapshot.bots[id] ?? active.detail.bots.find((b) => b.id === id))?.officeId === to) ?? null
        : null;
    const targetBot = targetBotId ? job.snapshot.bots[targetBotId] ?? active.detail.bots.find((b) => b.id === targetBotId) ?? null : null;
    const identity = {
      relation, workPackageId, sourceWorkPackageId: step.sourceTaskId ?? null,
      fromOfficeId: from, toOfficeId: to, sourceBotId: source.botId, sourceRole: source.role,
      toBotId: targetBotId, targetRole: targetBot ? seatRoleOf(targetBot) : step.seatRole ?? null,
      packetRef: source.invocationId, reviewRound: step.reviewRound ?? null,
      routedBy: seatBot(active.detail.bots, active.detail.offices.find(isManagement)?.id ?? '', 'coordinator')?.id ?? null,
      modelCall: false,
    };
    if (!decision.allowed) {
      await this.activity(active.projectId, 'route', 'decision', { action: 'handoff-blocked', ...identity, reason: decision.reason }, { jobId: job.id, stepId: step.stepId });
      await this.recordEscalation(active, job.id, step.stepId, { code: 'unauthorized-handoff', workPackageId, message: decision.reason });
      return false;
    }
    await this.activity(active.projectId, 'handoff', 'runtime', {
      action: 'relay', note: step.note ?? '', linkId: step.linkId ?? null, stage: step.stage, officeId: step.officeId,
      ...identity, basis: decision.basis, reason: decision.reason,
    }, { jobId: job.id, stepId: step.stepId });
    return true;
  }

  /** FINAL RETURN TO MANAGEMENT: one recorded return per package result
   * (truthful sources), then the final-return verdict for synthesis. */
  private async recordFinalReturn(active: NonNullable<MuxBotRunner['active']>, job: MuxBotJob, step: MuxBotRouteStep): Promise<void> {
    const mgmt = step.officeId;
    const owner = this.ownerOf(job);
    const { readiness, synthesis } = this.layerReadiness(job);
    const returned: string[] = [];
    for (const p of job.dispatchPlan!.packets) {
      if (p.returnToManagement === false || readiness[p.taskId]?.state !== 'completed' || !owner[p.taskId]) continue;
      const src = this.packageSource(job, p.taskId);
      const review = job.workGraph?.reviews[p.taskId] ?? null;
      returned.push(p.taskId);
      await this.activity(active.projectId, 'handoff', 'runtime', {
        action: 'relay', stage: 'return', note: `${officeName(active.detail, owner[p.taskId]!)} → Management · ${p.title}`, officeId: mgmt,
        relation: 'return' as MuxBotRelationKind, workPackageId: p.taskId, fromOfficeId: owner[p.taskId], toOfficeId: mgmt,
        sourceBotId: src.botId, sourceRole: src.role, targetRole: 'manager', packetRef: src.invocationId,
        reviewVerdict: review?.lastVerdict ?? null, reviewerBotId: review?.reviewerBotId ?? null, linkId: null, modelCall: false,
      }, { jobId: job.id, stepId: step.stepId });
    }
    await this.activity(active.projectId, 'route', 'decision', {
      action: 'final-return', toOfficeId: mgmt, returned, synthesisEligible: synthesis.eligible, blockers: synthesis.blockers,
      escalations: (job.workGraph?.escalations ?? []).length,
    }, { jobId: job.id, stepId: step.stepId });
  }

  /** Jev's code-only coordination after each step (zero model calls). */
  private async coordinateAfterStep(active: NonNullable<MuxBotRunner['active']>, job: MuxBotJob, stepId: string): Promise<void> {
    const step = job.route.find((s) => s.stepId === stepId);
    const plan = job.dispatchPlan;
    if (!step || !plan) return;
    const packet = step.taskId !== undefined ? plan.packets.find((p) => p.taskId === step.taskId) ?? null : null;
    // Capability & Assistance layer (Jev, code-only): settle routed
    // assistance steps, then materialize requests made during this turn.
    if (step.assistanceId !== undefined && step.stage === 'follow-up' && step.kind === 'invoke' && step.status === 'completed') {
      const parent = job.workGraph?.assist?.[step.assistanceId];
      const root = plan.packets.find(p => p.taskId === parent?.parentWorkPackageId) ?? plan.packets[0];
      if (root !== undefined) await this.maybeAssist(active, job, step, { ...root, taskId: step.taskId ?? root.taskId, required: true });
      job = (await this.store.getJob(active.projectId, job.id)).job;
    }
    await this.trackAssistStep(active, job, step);
    if (packet !== null && step.kind === 'invoke' && step.status === 'completed') {
      if (step.stage === 'review') await this.handleReviewVerdict(active, job, step, packet);
      else if (step.stage === 'execute' && step.followUpOf === undefined && step.reviewRound === undefined) {
        await this.maybeFollowUp(active, job, step, packet);
        await this.maybeAssist(active, job, step, packet);
      }
    }
    // DECISION RECORD: a completed 'decide' invoke normalizes its output into
    // the work-graph decisions ledger — strict parse, fail closed on anything
    // that is not a structured decision string (value null).
    if (step.kind === 'invoke' && step.stage === 'decide' && step.status === 'completed' && step.decisionKey !== undefined) {
      await this.recordManagementDecision(active, job, step);
    }
    let fresh = (await this.store.getJob(active.projectId, job.id)).job;
    // Independent review starts once the package's authoring tail is done.
    if (packet?.review?.required && fresh.workGraph?.reviews[packet.taskId] === undefined
      && !fresh.route.some((s) => s.taskId === packet.taskId && s.status === 'pending')
      && this.packetExecutionState(fresh, packet.taskId) === 'completed') {
      await this.startReview(active, fresh, step, packet);
      fresh = (await this.store.getJob(active.projectId, job.id)).job;
    }
    await this.syncPackageStates(active, fresh, stepId);
  }

  /** Splice steps right after `afterStepId` (bounded, recorded). */
  private async spliceAfter(jobId: string, afterStepId: string, steps: MuxBotRouteStep[]): Promise<boolean> {
    const invokes = steps.filter((s) => s.kind === 'invoke').length;
    return this.mutateJob(jobId, (j) => {
      if (j.route.filter((s) => s.kind === 'invoke').length + invokes > MUXBOT_LIMITS.maxInvocationsPerJob) return false;
      const at = j.route.findIndex((s) => s.stepId === afterStepId);
      if (at < 0) return false;
      j.route.splice(at + 1, 0, ...steps.map((s) => structuredClone(s)));
      j.routeRevision += 1;
      return true;
    });
  }

  private officeLayerStep(base: Omit<MuxBotRouteStep, 'status' | 'invocationId' | 'spliced'>): MuxBotRouteStep {
    return { ...base, status: 'pending', invocationId: null, spliced: true };
  }

  /** The causal decision identity stamped on a packet's dispatch choice —
   * inherited by every later splice of the SAME package (reviews,
   * corrections, follow-ups) so decision-activated work keeps its recorded
   * provenance. */
  private packetDecisionRef(job: MuxBotJob, taskId: string): { decisionRef: string } | Record<string, never> {
    const ref = job.route.find((s) => s.kind === 'jev-choice' && s.taskId === taskId)?.decisionRef;
    return ref !== undefined ? { decisionRef: ref } : {};
  }

  /** BOUNDED FOLLOW-UP: a work office asks another work office. Jev
   * validates relation/target/budget in code and routes — the Manager is
   * never invoked to relay a valid follow-up. */
  private async maybeFollowUp(active: NonNullable<MuxBotRunner['active']>, job: MuxBotJob, step: MuxBotRouteStep, packet: NonNullable<MuxBotJob['dispatchPlan']>['packets'][number]): Promise<void> {
    const inv = this.store.invocationsOf(job.id).find((i) => i.id === step.invocationId);
    const req = parseFollowUpRequest(invocationResultText(inv));
    if (req === null) return;
    const from = step.officeId;
    const to = active.detail.offices.find((o) => o.id === req.targetOfficeId) ?? null;
    const used = job.workGraph?.followUps[packet.taskId] ?? 0;
    const target = to !== null && !isManagement(to) && to.enabled
      ? active.detail.bots.filter((b) => b.officeId === to.id && canAuthor(b, null)).sort((a, b) => a.slotKey.localeCompare(b.slotKey))[0] ?? null
      : null;
    const decision = to === null
      ? { allowed: false, reason: 'unknown-target-office' }
      : authorizeHandoff(this.handoffContext(active, job), { fromOfficeId: from, toOfficeId: to.id, relation: 'follow-up', workPackageId: packet.taskId });
    const reason = !decision.allowed ? decision.reason
      : used >= MUXBOT_LIMITS.maxFollowUpsPerPackage ? 'follow-up budget exhausted for this package'
        : target === null ? 'no eligible seat in the target office' : null;
    const identity = { relation: 'follow-up', workPackageId: packet.taskId, fromOfficeId: from, toOfficeId: req.targetOfficeId, sourceBotId: step.botId, request: req.request.slice(0, 400) };
    if (reason !== null) {
      await this.activity(active.projectId, 'route', 'decision', { action: 'handoff-blocked', ...identity, reason }, { jobId: job.id, stepId: step.stepId });
      await this.recordEscalation(active, job.id, step.stepId, { code: decision.allowed ? 'follow-up-refused' : 'unauthorized-handoff', workPackageId: packet.taskId, message: reason });
      return;
    }
    const n = used + 1;
    const base = `${step.stepId}-fu${n}`;
    const requester = job.snapshot.bots[step.botId ?? ''] ?? null;
    const dref = this.packetDecisionRef(job, packet.taskId);
    const steps: MuxBotRouteStep[] = [
      this.officeLayerStep({ stepId: `${base}-req`, kind: 'relay', stage: 'handoff', botId: null, officeId: to!.id, role: 'relay', relation: 'follow-up', taskId: packet.taskId, followUpOf: packet.taskId, ...dref, fromOfficeId: from, toOfficeId: to!.id, note: `Follow-up request → ${to!.name}: ${req.request.slice(0, 1500)}` }),
      this.officeLayerStep({ stepId: `${base}-ans`, kind: 'invoke', stage: 'follow-up', botId: target!.id, officeId: to!.id, role: 'worker', taskId: packet.taskId, followUpOf: packet.taskId, required: packet.required, packetTitle: packet.title, ...dref, note: `Follow-up: ${req.request.slice(0, 1500)}` }),
      this.officeLayerStep({ stepId: `${base}-ret`, kind: 'relay', stage: 'result', botId: null, officeId: from, role: 'relay', relation: 'follow-up', taskId: packet.taskId, followUpOf: packet.taskId, ...dref, fromOfficeId: to!.id, toOfficeId: from, note: `Follow-up answer → ${officeName(active.detail, from)}` }),
      ...(requester !== null ? [this.officeLayerStep({ stepId: `${base}-int`, kind: 'invoke', stage: 'execute', botId: requester.id, officeId: from, role: 'worker', taskId: packet.taskId, followUpOf: packet.taskId, required: packet.required, packetTitle: packet.title, ...dref, note: 'Integrate the follow-up answer into the package result' })] : []),
    ];
    if (!(await this.spliceAfter(job.id, step.stepId, steps))) {
      await this.recordEscalation(active, job.id, step.stepId, { code: 'budget-exceeded', workPackageId: packet.taskId, message: 'Follow-up would exceed the per-run invocation budget.' });
      return;
    }
    await this.mutateJob(job.id, (j) => { if (j.workGraph) j.workGraph.followUps[packet.taskId] = n; });
    await this.activity(active.projectId, 'jev', 'decision', { action: 'follow-up-routed', ...identity, basis: 'basis' in decision ? decision.basis : null, targetBotId: target!.id, modelCall: false, by: 'jev-code' }, { jobId: job.id, stepId: step.stepId });
  }

  // ── Capability & Assistance layer (Jev, code-only) ────────────────────────

  /** BOUNDED FORBIDDEN-CAPABILITY RECOVERY: a role-policy-violation on a
   * NON-EXECUTION execute step terminates the offending invocation, keeps
   * the parent WorkPackage unresolved, and re-invokes the SAME seat once
   * carrying the CapabilityRecoveryNotice — only authorized Mux lanes are
   * advertised. The forbidden command is NEVER parsed or translated.
   * Execution roles and repeat violations fail closed. */
  private async maybeRecovery(job: MuxBotJob, step: MuxBotRouteStep): Promise<boolean> {
    if (step.kind !== 'invoke' || step.stage !== 'execute' || this.deps.capability === undefined) return false;
    const bot = step.botId !== null ? job.snapshot.bots[step.botId] ?? null : null;
    const packet = step.taskId !== undefined ? job.dispatchPlan?.packets.find((p) => p.taskId === step.taskId) ?? null : null;
    if (bot === null || !capabilityRecoveryEligible(bot, packet)) return false;
    // Failure path: step.invocationId is only linked on the success flow —
    // resolve the record by stepId, exactly like the absorb path does.
    const inv = this.store.invocationsOf(job.id).filter((i) => i.stepId === step.stepId).pop();
    if (inv?.failureCode !== 'role-policy-violation') return false;
    const used = Object.values(job.workGraph?.recovery ?? {}).filter((r) => r.workPackageId === (step.taskId ?? null)).length;
    const notice = 'CapabilityRecoveryNotice: the native capability is unavailable and terminal/shell is never permitted. Use an authorized Mux capability (mux_list_capabilities / mux_request_capability) or request assistance.';
    if (step.recoveryFor !== undefined || used >= MUXBOT_LIMITS.maxCapabilityRecovery) {
      // The retry itself violated (or the package already spent its one
      // recovery): fail the WorkPackage closed — no infinite retry.
      await this.mutateJob(job.id, j => { for (const [key, record] of Object.entries(j.workGraph?.recovery ?? {})) if (record.workPackageId === (step.taskId ?? null)) j.workGraph!.recovery![key] = { ...record, state: 'exhausted' }; });
      await this.activity(this.active!.projectId, 'capability', 'decision', { action: 'capability-recovery-exhausted', failedStepId: step.recoveryFor ?? step.stepId, workPackageId: step.taskId ?? null, role: bot.tradingRole }, { jobId: job.id, stepId: step.stepId, botId: bot.id });
      await this.recordEscalation(this.active!, job.id, step.stepId, { code: 'capability-recovery-exhausted', workPackageId: step.taskId ?? null, message: 'Repeated forbidden native capability — bounded recovery exhausted.' });
      return false;
    }
    const retry: MuxBotRouteStep = this.officeLayerStep({
      stepId: `${step.stepId}-rc1`, kind: 'invoke', stage: 'execute', botId: bot.id, officeId: step.officeId, role: step.role,
      taskId: step.taskId, required: step.required, packetTitle: step.packetTitle, seatRole: step.seatRole, recoveryFor: step.stepId,
      ...this.packetDecisionRef(job, step.taskId ?? ''),
      note: notice,
    });
    if (!(await this.spliceAfter(job.id, step.stepId, [retry]))) {
      await this.recordEscalation(this.active!, job.id, step.stepId, { code: 'budget-exceeded', workPackageId: step.taskId ?? null, message: 'Capability recovery would exceed the per-run invocation budget.' });
      return false;
    }
    await this.mutateJob(job.id, (j) => {
      const g = j.workGraph;
      if (g !== undefined && g !== null) (g.recovery ??= {})[step.stepId] = { failedStepId: step.stepId, retryStepId: retry.stepId, state: 'started', workPackageId: step.taskId ?? null, notice, attempts: used + 1, at: new Date().toISOString() };
    });
    // The denied invocation is dead, its candidacy absorbed by the retry —
    // rescind by exact token so the recovered package's own terminal truth
    // decides the job, not the superseded violation.
    const causeId = this.control(job.id).invocationCauses.get(inv.id);
    if (causeId !== undefined) await this.rescindAbsorbedCause(job.id, inv.id, causeId);
    await this.activity(this.active!.projectId, 'capability', 'decision', { action: 'capability-recovery-started', workPackageId: step.taskId ?? null, failedStepId: step.stepId, retryStepId: retry.stepId, role: bot.tradingRole }, { jobId: job.id, stepId: step.stepId, botId: bot.id });
    return true;
  }

  /** IR-07/16: settle a request's durable obligation — 'resolved' only when
   * a real AssistanceResult (durable invocation reference) landed; every
   * other terminal outcome settles failed/denied with its cause. */
  private async settleObligation(jobId: string, rec: MuxBotAssistanceRecord, status: 'resolved' | 'failed' | 'denied' | 'waived', resolutionRef: string | null, cause: string | null): Promise<void> {
    const settled = await this.mutateJob(jobId, (j) => {
      const out: { id: string; projectId: string }[] = [];
      for (const o of Object.values(j.workGraph?.obligations ?? {})) {
        if (o.settledAt !== null || !(o.assistanceId === rec.assistanceId || o.requestId === rec.obligationId || rec.obligationIds?.includes(o.requestId))) continue;
        o.status = status; o.resolutionRef = resolutionRef; o.cause = cause; o.settledAt = new Date().toISOString();
        out.push({ id: o.requestId, projectId: j.projectId });
      }
      return out;
    });
    for (const o of settled) await this.activity(o.projectId, 'capability', 'decision', {
      action: 'capability-obligation-settled', obligationId: o.id, assistanceId: rec.assistanceId, status, resolutionRef, cause,
    }, { jobId });
  }

  /** ASSISTANCE STEP SETTLEMENT: routed -ans/-ret/-int steps update their
   * AssistanceRecord as they complete/fail — durable, never silent. */
  private async trackAssistStep(active: NonNullable<MuxBotRunner['active']>, job: MuxBotJob, step: MuxBotRouteStep): Promise<void> {
    const assistanceId = step.assistanceId;
    if (assistanceId === undefined) return;
    const rec = job.workGraph?.assist?.[assistanceId];
    if (rec === undefined) return;
    if (step.kind === 'relay' && step.stage === 'result' && step.status === 'completed' && rec.state === 'completed') {
      await this.mutateJob(job.id, j => { const a = j.workGraph?.assist?.[assistanceId]; if (a) a.returned = true; });
      await this.activity(active.projectId, 'capability', 'decision', { action: 'result-returned', assistanceId, resultInvocationId: rec.resultInvocationId }, { jobId: job.id, stepId: step.stepId });
      return;
    }
    if (step.kind !== 'invoke') return;
    if (step.stage === 'follow-up') {
      const inv = step.invocationId !== null ? this.store.invocationsOf(job.id).find((i) => i.id === step.invocationId) : undefined;
      const blockers = Object.values(job.workGraph?.obligations ?? {}).filter(o => (o.parentAssistanceId === assistanceId || o.parentWorkPackageId === assistanceId) && o.required && OBLIGATION_BLOCKING.has(o.status));
      if (step.status === 'completed' && job.route.some(s => s.stepId !== step.stepId && s.assistanceId === assistanceId && s.stage === 'follow-up' && s.status === 'pending')) return;
      if (step.status === 'completed' && blockers.some(o => o.status === 'routing' || o.status === 'active' || o.status === 'unresolved')) return;
      if (step.status === 'completed' && blockers.length > 0) {
        await this.mutateJob(job.id, j => { const a = j.workGraph?.assist?.[assistanceId]; if (a) { a.state = 'failed'; a.cause = 'nested-obligation-unresolved'; }
          for (const s of j.route) if (s.assistanceId === assistanceId && s.status === 'pending') s.status = 'skipped'; });
        await this.settleObligation(job.id, rec, 'failed', null, 'nested-obligation-unresolved');
        await this.activity(active.projectId, 'capability', 'decision', { action: 'assistance-failed', assistanceId, reason: 'nested-obligation-unresolved' }, { jobId: job.id, stepId: step.stepId });
        return;
      }
      if (step.status === 'completed') {
        const result = invocationResultText(inv).slice(0, MUXBOT_LIMITS.resultSummary);
        // IR-16: a helper "result" with no durable reference is NOT a
        // resolution — the record stays failed and the obligation stays
        // blocking instead of silently claiming completion.
        const durable = step.invocationId !== null && result.trim() !== '' &&
          Buffer.byteLength(invocationResultText(inv), 'utf8') <= Math.min(rec.scope?.maxResultBytes ?? MUXBOT_LIMITS.resultSummary, MUXBOT_LIMITS.resultSummary);
        await this.mutateJob(job.id, (j) => {
          const a = j.workGraph?.assist?.[assistanceId];
          if (a !== undefined) {
            if (durable) { a.state = 'completed'; a.resultInvocationId = step.invocationId; a.resultSummary = result; }
            else { a.state = 'failed'; a.cause = 'missing-result-reference'; }
          }
        });
        if (durable) {
          await this.settleObligation(job.id, rec, 'resolved', assistanceId, null);
          await this.activity(active.projectId, 'capability', 'decision', { action: 'assistance-completed', assistanceId, capability: rec.requiredCapability, resultInvocationId: step.invocationId, resultSummary: result, parentWorkPackageId: rec.parentWorkPackageId }, { jobId: job.id, stepId: step.stepId, botId: step.botId ?? undefined });
        } else {
          await this.settleObligation(job.id, rec, 'failed', null, 'missing-result-reference');
          await this.activity(active.projectId, 'capability', 'decision', { action: 'assistance-failed', assistanceId, capability: rec.requiredCapability, reason: 'missing-result-reference', parentWorkPackageId: rec.parentWorkPackageId }, { jobId: job.id, stepId: step.stepId, botId: step.botId ?? undefined });
          await this.recordEscalation(active, job.id, step.stepId, { code: 'assistance-failed', workPackageId: rec.parentWorkPackageId, message: 'The helper step settled without a durable result reference.' });
        }
      } else if (step.status === 'failed' || step.status === 'cancelled' || step.status === 'skipped') {
        await this.mutateJob(job.id, (j) => {
          const a = j.workGraph?.assist?.[assistanceId];
          if (a !== undefined) { a.state = 'failed'; a.cause = step.status; }
          // The resume step has no result to integrate — skip it so the
          // parent package reads the helper failure truthfully.
          for (const s of j.route) if (s.assistanceId === assistanceId && s.status === 'pending') s.status = 'skipped';
        });
        await this.settleObligation(job.id, rec, 'failed', null, step.status);
        await this.activity(active.projectId, 'capability', 'decision', { action: 'assistance-failed', assistanceId, capability: rec.requiredCapability, parentWorkPackageId: rec.parentWorkPackageId }, { jobId: job.id, stepId: step.stepId, botId: step.botId ?? undefined });
        await this.recordEscalation(active, job.id, step.stepId, { code: 'assistance-failed', workPackageId: rec.parentWorkPackageId, message: `Assistance for "${rec.requiredCapability}" failed in the helper office.` });
      }
    }
  }

  /** ASSISTANCE MATERIALIZATION: AssistanceRequests recorded during a
   * completed execute step (tool lane or output marker) become bounded
   * child WorkPackage steps — Jev routes deterministically, zero model
   * calls, and the ORIGINAL parent owner resumes on return. */
  private async maybeAssist(active: NonNullable<MuxBotRunner['active']>, job: MuxBotJob, step: MuxBotRouteStep, packet: NonNullable<MuxBotJob['dispatchPlan']>['packets'][number]): Promise<void> {
    const svc = this.deps.capability;
    if (svc === undefined) return;
    // Marker lane: a seat without the mux tool surface can still request a
    // capability by emitting the structured marker in its output.
    const inv = step.invocationId !== null ? this.store.invocationsOf(job.id).find((i) => i.id === step.invocationId) : undefined;
    const bot = step.botId !== null ? job.snapshot.bots[step.botId] ?? null : null;
    const marker = parseCapabilityRequest(invocationResultText(inv)) ?? (invocationResultText(inv).includes('"mux_capability_request"')
      ? { capabilityId: 'invalid-capability-request', purpose: 'Malformed required capability request', args: {}, preferredOfficeId: null } : null);
    if (marker !== null && bot !== null && !Object.values(job.workGraph?.assist ?? {}).some((a) => a.sourceStepId === step.stepId)) {
      const resolution = await svc.request({
        projectId: active.projectId, jobId: job.id, invocationId: step.invocationId ?? inv?.id ?? '',
        officeId: step.officeId, botId: bot.id, seatRole: seatRoleOf(bot), role: bot.tradingRole ?? null,
        workPackageId: step.taskId ?? null, stepId: step.stepId, assistanceId: step.stage === 'follow-up' ? step.assistanceId ?? null : null,
      }, marker);
      // Host-resolved lanes deliver their result through ONE resume step —
      // the SAME worker integrates it, no office handoff needed.
      if ((resolution.outcome === 'resolved-mux-native' && (resolution.result.ok === true || resolution.result.retryableByOwner === true)) || resolution.outcome === 'resolved-direct') {
        const note = resolution.outcome === 'resolved-mux-native'
          ? `${resolution.result.ok === true ? 'Mux resolved ' + resolution.capabilityId + ' locally' : 'CapabilityRecoveryNotice: correct the same request once using recoveryObligationId; the obligation remains unresolved'}: ${promptJson(resolution.result).slice(0, MUXBOT_LIMITS.resultSummary)}`
          : `Capability "${resolution.capabilityId}" is already yours — use your authorized ${resolution.toolId ?? 'role capability'} directly.`;
        const resume = this.officeLayerStep({
          stepId: `${step.stepId}-mx1`, kind: 'invoke', stage: step.stage === 'follow-up' ? 'follow-up' : 'execute', botId: bot.id, officeId: step.officeId, role: 'worker',
          ...(step.stage === 'follow-up' ? { assistanceId: step.assistanceId, assistScope: step.assistScope, capabilityResult: note } : {}),
          taskId: step.taskId, required: step.required, packetTitle: step.packetTitle, ...this.packetDecisionRef(job, packet.taskId), note,
        });
        if (resolution.outcome === 'resolved-mux-native') {
          // Commit delivery and splice together. Re-emitting an unchanged
          // bad marker cannot burn more invocation budget or resume twice.
          await this.mutateJob(job.id, j => {
            const o = j.workGraph?.obligations?.[resolution.obligationId];
            const attempt = o?.attempts ?? 0;
            if (!o || o.sourceBotId !== bot.id || o.markerResumeAttempts?.includes(attempt) || j.route.some(s => s.stepId === resume.stepId)) return;
            const at = j.route.findIndex(s => s.stepId === step.stepId);
            if (at < 0 || j.route.filter(s => s.kind === 'invoke').length >= MUXBOT_LIMITS.maxInvocationsPerJob) return;
            (o.markerResumeAttempts ??= []).push(attempt);
            j.route.splice(at + 1, 0, structuredClone(resume)); j.routeRevision += 1;
          });
        } else if (!job.route.some(s => s.stepId === resume.stepId)) await this.spliceAfter(job.id, step.stepId, [resume]);
      }
    }
    // Materialize every unmaterialized request — svc.request above commits
    // to the store's NEW data object, so re-read the job before scanning;
    // a request recorded mid-turn on a step that never coordinates still
    // materializes here instead of dangling 'requested' forever.
    job = (await this.store.getJob(active.projectId, job.id)).job;
    const pending = Object.values(job.workGraph?.assist ?? {}).filter((a) => a.state === 'requested' && a.routedSteps === undefined);
    const resumedParents = new Set<string | null>();
    for (const rec of pending) {
      const to = rec.targetOfficeId !== null ? active.detail.offices.find((o) => o.id === rec.targetOfficeId && o.enabled && !isManagement(o)) ?? null : null;
      const spec = capabilityRegistry(active.detail.project, active.detail.offices).find((s) => s.id === rec.requiredCapability && s.owner === 'office' && s.officeId === to?.id);
      // IR-09: a capability's REQUIRED seatRole is a filter, never a
      // preference — when the owner office lacks an enabled seat of that
      // exact role there is NO fallback; the request escalates to
      // Management and the parent stays blocked.
      const seat = to !== null
        ? active.detail.bots
            .filter((b) => b.officeId === to.id && b.enabled && canAuthor(b, spec?.seatRole))
            .filter((b) => spec?.seatRole === undefined || spec.seatRole === null || b.seatRole === spec.seatRole)
            .filter((b) => b.engineKind === 'local' || (b.engineKind === 'provider' && b.permissionPolicy === 'ask' && compileHelperPolicy(b.providerId ?? '', rec.scope ?? compileAssistanceScope(spec, { parentWorkPackageId: rec.parentWorkPackageId }), [], seatRoleOf(b) === 'researcher' ? ['web_search'] : [], active.detail.project.workGraph?.httpAllowHosts !== undefined) !== null))
            .sort((a, b) => a.slotKey.localeCompare(b.slotKey))[0] ?? null
        : null;
      const requester = rec.sourceBotId !== '' ? job.snapshot.bots[rec.sourceBotId] ?? null : null;
      const parentAssist = rec.parentWorkPackageId !== null ? job.workGraph?.assist?.[rec.parentWorkPackageId] : undefined;
      const recPacket = rec.parentWorkPackageId !== null ? job.dispatchPlan?.packets.find((p) => p.taskId === rec.parentWorkPackageId) ??
        (parentAssist !== undefined && job.dispatchPlan?.packets[0] !== undefined ? { ...job.dispatchPlan.packets[0], taskId: rec.parentWorkPackageId, required: true } : null) : null;
      const from = rec.sourceOfficeId;
      const assistTask = rec.assistanceId;
      const identity = { assistanceId: rec.assistanceId, capability: rec.requiredCapability, parentWorkPackageId: rec.parentWorkPackageId, fromOfficeId: from, toOfficeId: rec.targetOfficeId, sourceBotId: rec.sourceBotId };
      const decision = to === null
        ? { allowed: false, reason: 'no enabled office owns this capability' }
        : seat === null
          ? { allowed: false, reason: spec?.seatRole != null ? `no seat with required role "${spec.seatRole}" in the owning office` : 'no eligible seat in the owning office' }
          : authorizeHandoff(this.handoffContext(active, job), { fromOfficeId: from, toOfficeId: to.id, relation: 'assistance', workPackageId: rec.parentWorkPackageId, capability: rec.requiredCapability });
      if (!decision.allowed) {
        await this.mutateJob(job.id, (j) => { const a = j.workGraph?.assist?.[rec.assistanceId]; if (a !== undefined) a.state = 'failed'; });
        await this.settleObligation(job.id, rec, 'failed', null, decision.reason);
        await this.activity(active.projectId, 'capability', 'decision', { action: 'assistance-failed', ...identity, reason: decision.reason }, { jobId: job.id, stepId: step.stepId });
        await this.recordEscalation(active, job.id, step.stepId, { code: 'assistance-unroutable', workPackageId: rec.parentWorkPackageId, message: decision.reason });
        continue;
      }
      // IR-05 — the helper prompt is a DEDICATED classified envelope: only
      // the sanitized bounded question, the scope's permitted evidence refs,
      // and a scoped policy subset. The global objective, unrelated route
      // history, and arbitrary prior results never enter this note.
      const scope = rec.scope ?? compileAssistanceScope(spec, { parentWorkPackageId: rec.parentWorkPackageId });
      const evidence = [
        ...scope.allowedPacketRefs.map((r) => `work-package:${r}`),
        ...scope.allowedEvidenceRefs,
      ].slice(0, 24);
      const question = rec.question.slice(0, 1500);
      const helperNote = [
        `[bounded assistance request — classified fields only]`,
        `Capability: ${rec.requiredCapability}`,
        `Requester office: ${officeName(active.detail, from)} (parent package ${rec.parentWorkPackageId ?? 'none'} remains the requester's — you do not own or close it)`,
        `Question: ${question}`,
        evidence.length > 0 ? `Permitted evidence refs: ${evidence.join(', ')}` : 'Permitted evidence refs: none',
        `Authority: tools [${scope.allowedToolIds.join(', ') || 'none'}]; native tools [${scope.allowNativeTools.join(', ') || 'none'}]; network hosts [${scope.allowedNetworkHosts.join(', ') || 'workspace policy only'}]; filesystem roots [${scope.allowedFilesystemRoots.join(', ') || 'none'}]; result ≤ ${scope.maxResultBytes} bytes; classification ${scope.dataClassification}`,
        `Return ONLY the bounded result for the requester; you cannot close or adjudicate the parent package.`,
      ].join('\n');
      const steps: MuxBotRouteStep[] = [
        this.officeLayerStep({ stepId: `${rec.assistanceId}-req`, kind: 'relay', stage: 'handoff', botId: null, officeId: to!.id, role: 'relay', relation: 'assistance', taskId: assistTask, assistanceId: rec.assistanceId, fromOfficeId: from, toOfficeId: to!.id, note: `Assistance request → ${to!.name}: ${question}` }),
        this.officeLayerStep({ stepId: `${rec.assistanceId}-ans`, kind: 'invoke', stage: 'follow-up', botId: seat!.id, officeId: to!.id, role: 'worker', taskId: assistTask, assistanceId: rec.assistanceId, assistScope: scope, seatRole: spec?.seatRole ?? undefined, note: helperNote }),
        this.officeLayerStep({ stepId: `${rec.assistanceId}-ret`, kind: 'relay', stage: 'result', botId: null, officeId: from, role: 'relay', relation: 'assistance', taskId: assistTask, assistanceId: rec.assistanceId, fromOfficeId: to!.id, toOfficeId: from, note: `AssistanceResult → ${officeName(active.detail, from)}` }),
        ...(requester !== null && recPacket !== null && !resumedParents.has(rec.parentWorkPackageId) ? [this.officeLayerStep({ stepId: `${rec.assistanceId}-int`, kind: 'invoke', stage: parentAssist ? 'follow-up' : 'execute', botId: requester.id, officeId: from, role: 'worker', taskId: rec.parentWorkPackageId ?? undefined,
          assistanceId: parentAssist?.assistanceId ?? rec.assistanceId, ...(parentAssist ? { assistanceResultId: rec.assistanceId, assistScope: parentAssist.scope } : {}),
          required: recPacket.required, packetTitle: recPacket.title, ...this.packetDecisionRef(job, rec.parentWorkPackageId!), note: `AssistanceResult for "${rec.requiredCapability}" returned from ${to!.name} — integrate it into your package. The parent WorkPackage remains yours.` })] : []),
      ];
      if (!(await this.spliceAfter(job.id, step.stepId, steps))) {
        await this.mutateJob(job.id, (j) => { const a = j.workGraph?.assist?.[rec.assistanceId]; if (a !== undefined) a.state = 'failed'; });
        await this.settleObligation(job.id, rec, 'failed', null, 'budget-exceeded');
        await this.recordEscalation(active, job.id, step.stepId, { code: 'budget-exceeded', workPackageId: rec.parentWorkPackageId, message: 'Assistance would exceed the per-run invocation budget.' });
        continue;
      }
      resumedParents.add(rec.parentWorkPackageId);
      await this.mutateJob(job.id, (j) => {
        const a = j.workGraph?.assist?.[rec.assistanceId];
        if (a !== undefined) { a.state = 'routed'; a.targetBotId = seat!.id; a.routedSteps = '1'; }
        const o = rec.obligationId != null ? j.workGraph?.obligations?.[rec.obligationId] : undefined;
        if (o !== undefined && o.settledAt === null) { o.status = 'active'; o.resolutionRef = rec.assistanceId; }
      });
      await this.activity(active.projectId, 'jev', 'decision', { action: 'assistance-routed', ...identity, targetBotId: seat!.id, targetRole: spec?.seatRole ?? null, modelCall: false, by: 'jev-code' }, { jobId: job.id, stepId: step.stepId });
    }
  }

  /** INDEPENDENT REVIEW LAW: a distinct reviewer seat (distinct office where
   * possible) reviews the authored package; the author never self-certifies. */
  private async startReview(active: NonNullable<MuxBotRunner['active']>, job: MuxBotJob, after: MuxBotRouteStep, packet: NonNullable<MuxBotJob['dispatchPlan']>['packets'][number]): Promise<void> {
    const authorOffice = this.ownerOf(job)[packet.taskId] ?? after.officeId;
    // Every seat that contributed content (authors + follow-up answerers) is
    // excluded from certifying it.
    const authorBotIds = [...new Set(job.route.filter((s) => s.taskId === packet.taskId && s.kind === 'invoke' && (s.stage === 'execute' || s.stage === 'aggregate' || s.stage === 'follow-up') && s.status === 'completed' && s.botId !== null).map((s) => s.botId!))];
    const choice = chooseReviewer(packet, authorOffice, authorBotIds, active.detail.offices, active.detail.bots);
    const lastStep = [...job.route].reverse().find((s) => s.taskId === packet.taskId) ?? after;
    if (choice === null) {
      await this.mutateJob(job.id, (j) => {
        if (j.workGraph) j.workGraph.reviews[packet.taskId] = { workPackageId: packet.taskId, state: 'blocked', reviewerOfficeId: null, reviewerBotId: null, authorOfficeId: authorOffice, authorBotIds, rounds: 0, lastVerdict: null };
      });
      await this.recordEscalation(active, job.id, lastStep.stepId, { code: 'no-eligible-reviewer', workPackageId: packet.taskId, message: `No independent ${packet.review!.reviewerRole} distinct from the author is available for ${packet.taskId}.` });
      return;
    }
    const spliced = await this.spliceAfter(job.id, lastStep.stepId, this.reviewSteps(packet, authorOffice, choice.officeId, choice.botId, 1, `${packet.taskId}-rv1`, this.packetDecisionRef(job, packet.taskId)));
    await this.mutateJob(job.id, (j) => {
      if (j.workGraph) j.workGraph.reviews[packet.taskId] = { workPackageId: packet.taskId, state: spliced ? 'in-review' : 'blocked', reviewerOfficeId: choice.officeId, reviewerBotId: choice.botId, authorOfficeId: authorOffice, authorBotIds, rounds: 0, lastVerdict: null };
    });
    if (!spliced) {
      await this.recordEscalation(active, job.id, lastStep.stepId, { code: 'budget-exceeded', workPackageId: packet.taskId, message: 'Review would exceed the per-run invocation budget.' });
      return;
    }
    await this.activity(active.projectId, 'route', 'decision', {
      action: 'review-requested', workPackageId: packet.taskId, authorOfficeId: authorOffice, authorBotIds, reviewerOfficeId: choice.officeId,
      reviewerBotId: choice.botId, reviewerRole: packet.review!.reviewerRole, sameOffice: choice.sameOffice, round: 1, relation: 'review',
    }, { jobId: job.id, stepId: lastStep.stepId });
  }

  private reviewSteps(packet: NonNullable<MuxBotJob['dispatchPlan']>['packets'][number], authorOffice: string, reviewerOffice: string, reviewerBotId: string, round: number, base: string, dref: { decisionRef: string } | Record<string, never>): MuxBotRouteStep[] {
    return [
      this.officeLayerStep({ stepId: `${base}-handoff`, kind: 'relay', stage: 'review', botId: null, officeId: reviewerOffice, role: 'relay', relation: 'review', taskId: packet.taskId, required: packet.required, packetTitle: packet.title, reviewRound: round, ...dref, fromOfficeId: authorOffice, toOfficeId: reviewerOffice, note: `Review request (round ${round}) → reviewer · ${packet.title}` }),
      this.officeLayerStep({ stepId: `${base}-review`, kind: 'invoke', stage: 'review', botId: reviewerBotId, officeId: reviewerOffice, role: 'reviewer', seatRole: packet.review!.reviewerRole, taskId: packet.taskId, required: packet.required, packetTitle: packet.title, reviewRound: round, ...dref, note: `Independent review (round ${round})` }),
    ];
  }

  /** PASS closes; CHALLENGE routes a bounded correction back to the author
   * office and returns it to the reviewer; REJECT blocks required completion. */
  private async handleReviewVerdict(active: NonNullable<MuxBotRunner['active']>, job: MuxBotJob, step: MuxBotRouteStep, packet: NonNullable<MuxBotJob['dispatchPlan']>['packets'][number]): Promise<void> {
    const review = job.workGraph?.reviews[packet.taskId];
    if (!review) return;
    const inv = this.store.invocationsOf(job.id).find((i) => i.id === step.invocationId);
    const parsed = parseReviewVerdict(invocationResultText(inv));
    const rounds = review.rounds + 1;
    const t = reviewTransition({ rounds }, parsed?.verdict ?? null, packet.review?.maxCorrections ?? 1);
    await this.mutateJob(job.id, (j) => {
      const r = j.workGraph?.reviews[packet.taskId];
      if (!r) return;
      r.rounds = rounds;
      r.lastVerdict = parsed?.verdict ?? null;
      r.state = t.state;
    });
    await this.activity(active.projectId, 'route', 'decision', {
      action: 'review-verdict', workPackageId: packet.taskId, verdict: parsed?.verdict ?? null, malformed: parsed === null,
      reasons: parsed?.reasons ?? [], round: rounds, reviewerOfficeId: review.reviewerOfficeId, reviewerBotId: review.reviewerBotId,
      authorOfficeId: review.authorOfficeId, outcome: t.action, state: t.state, invocationId: step.invocationId,
    }, { jobId: job.id, stepId: step.stepId, botId: step.botId });
    if (t.action === 'close') {
      await this.activity(active.projectId, 'route', 'decision', { action: 'review-closed', workPackageId: packet.taskId, verdict: 'PASS', round: rounds }, { jobId: job.id, stepId: step.stepId });
      return;
    }
    if (t.action === 'block') return;
    // Bounded correction loop: reviewer → author office → reviewer.
    const author = review.authorBotIds.map((id) => active.detail.bots.find((b) => b.id === id && b.enabled && b.officeId === review.authorOfficeId) ?? null).find((b) => b !== null) ?? null;
    if (author === null || review.authorOfficeId === null || review.reviewerOfficeId === null || review.reviewerBotId === null) {
      await this.mutateJob(job.id, (j) => { const r = j.workGraph?.reviews[packet.taskId]; if (r) r.state = 'unresolved'; });
      await this.recordEscalation(active, job.id, step.stepId, { code: 'correction-unavailable', workPackageId: packet.taskId, message: 'The authoring seat is unavailable for the bounded correction.' });
      return;
    }
    const base = `${packet.taskId}-rv${rounds + 1}`;
    const dref = this.packetDecisionRef(job, packet.taskId);
    const steps: MuxBotRouteStep[] = [
      this.officeLayerStep({ stepId: `${base}-challenge`, kind: 'relay', stage: 'review', botId: null, officeId: review.authorOfficeId, role: 'relay', relation: 'review-challenge', taskId: packet.taskId, required: packet.required, packetTitle: packet.title, reviewRound: rounds, ...dref, fromOfficeId: review.reviewerOfficeId, toOfficeId: review.authorOfficeId, note: `Review CHALLENGE (round ${rounds}) → author office · ${(parsed?.reasons ?? []).join('; ').slice(0, 600)}` }),
      this.officeLayerStep({ stepId: `${base}-correct`, kind: 'invoke', stage: 'execute', botId: author.id, officeId: review.authorOfficeId, role: 'worker', taskId: packet.taskId, required: packet.required, packetTitle: packet.title, reviewRound: rounds, ...dref, note: 'Bounded correction after review CHALLENGE' }),
      ...this.reviewSteps(packet, review.authorOfficeId, review.reviewerOfficeId, review.reviewerBotId, rounds + 1, base, dref),
    ];
    if (!(await this.spliceAfter(job.id, step.stepId, steps))) {
      await this.mutateJob(job.id, (j) => { const r = j.workGraph?.reviews[packet.taskId]; if (r) r.state = 'unresolved'; });
      await this.recordEscalation(active, job.id, step.stepId, { code: 'budget-exceeded', workPackageId: packet.taskId, message: 'Correction would exceed the per-run invocation budget.' });
      return;
    }
    await this.activity(active.projectId, 'route', 'decision', { action: 'review-correction', workPackageId: packet.taskId, round: rounds, authorBotId: author.id, authorOfficeId: review.authorOfficeId, reviewerOfficeId: review.reviewerOfficeId, relation: 'review-challenge' }, { jobId: job.id, stepId: step.stepId });
  }

  /** Bounded coordinator decision. Non-dispatch choices downgrade to a user
   * pick on any failure; Manager-owned dispatch packets downgrade to the
   * Manager's preferred assignment instead — the user is never asked. */
  private async jevChoose(
    active: NonNullable<MuxBotRunner['active']>,
    job: MuxBotJob,
    step: MuxBotRouteStep,
  ): Promise<{ id: string; by: 'coordinator' | 'user' | 'manager-plan' } | null> {
    const isDispatch = step.choiceKey === 'dispatch';
    const options: MuxBotChoiceOption[] = (step.offeredIds ?? []).map((id) => {
      const office = isDispatch || step.choiceKey === 'target-office' ? active.detail.offices.find((o) => o.id === id) : undefined;
      return {
        id,
        label: office !== undefined ? (office.name ?? id) : (active.detail.bots.find((b) => b.id === id)?.name ?? id),
        description:
          office !== undefined
            ? `${office.description ?? ''}`.slice(0, 400)
            : `${active.detail.bots.find((b) => b.id === id)?.roleId ?? ''} ${active.detail.bots.find((b) => b.id === id)?.specialization ?? ''}`.trim(),
      };
    });
    const port = this.deps.coordinator;
    if (port === null) {
      if (isDispatch) {
        const fallback = this.dispatchFallback(step);
        await this.activity(active.projectId, 'jev', 'decision', { action: 'dispatch-fallback', packetId: step.packetId ?? null, choice: fallback, reason: 'Decision service unavailable — using the Manager preferred assignment.', by: 'manager-plan' }, { jobId: job.id, stepId: step.stepId, botId: step.botId });
        return { id: fallback, by: 'manager-plan' };
      }
      const picked = await this.askUser(active, job, step);
      return picked === null ? null : { id: picked, by: 'user' };
    }
    // Bounded decision budget: once spent, remaining multi-office packages
    // take the Manager's preferred office deterministically (no call).
    if (isDispatch && (await this.store.getJob(active.projectId, job.id)).job.usage.jevDecisions >= MUXBOT_LIMITS.maxJevPerJob) {
      const fallback = this.dispatchFallback(step);
      await this.activity(active.projectId, 'jev', 'decision', { action: 'dispatch-fallback', packetId: step.packetId ?? null, choice: fallback, reason: 'Coordinator decision budget reached — using the Manager preferred assignment.', by: 'manager-plan' }, { jobId: job.id, stepId: step.stepId, botId: step.botId });
      return { id: fallback, by: 'manager-plan' };
    }
    // Dependency context the coordinator may receive: only packet identity,
    // titles and office capability summaries — never instructions or code.
    const priorPacket = job.route.filter((s) => s.kind === 'jev-choice' && s.choiceKey === 'dispatch' && s.resolvedId !== undefined).at(-1);
    const question = isDispatch
      ? `Assign the Manager-approved work packet "${(step.packetTitle ?? 'work packet').slice(0, 200)}"${step.taskId !== undefined ? ` (packet ${step.taskId})` : ''} to exactly one office.${priorPacket ? ` It may run only after "${(priorPacket.packetTitle ?? 'the previous packet').slice(0, 200)}" completes — dependency order is fixed.` : ''}`
      : step.choiceKey === 'target-office'
        ? 'Which work office should own this task? Choose exactly one.'
        : 'Which worker should execute this task? Choose exactly one.';
    try {
      const started = Date.now();
      active.controller.signal.throwIfAborted();
      const result = await port.choose({
        objective: job.objective,
        question,
        options,
      }, active.controller.signal);
      active.controller.signal.throwIfAborted();
      await this.mutateJob(job.id, (j) => {
        j.usage.jevDecisions += 1;
      });
      // Mux Meter (§16 JEV): the decision service is its own usage row —
      // provider-reported tokens when the response carries them, plus the
      // response-reported latency. service='jev' keeps coordination usage
      // out of the worker bots' aggregates.
      await this.store.appendUsage({
        id: `usage-jev-${job.id}-${step.stepId}`,
        timestamp: new Date().toISOString(),
        projectId: active.projectId,
        jobId: job.id,
        stepId: step.stepId,
        invocationId: null,
        botId: step.botId,
        officeId: step.officeId,
        providerId: 'jev',
        modelId: result.model ?? JEV_MODEL,
        service: 'jev',
        ...(result.inputTokens !== null ? { inputTokens: result.inputTokens } : {}),
        ...(result.outputTokens !== null ? { outputTokens: result.outputTokens } : {}),
        latencyMs: result.latencyMs,
        source: result.inputTokens !== null || result.outputTokens !== null ? 'provider-reported' : 'runtime-reported',
        confidence: result.inputTokens !== null || result.outputTokens !== null ? 'exact' : 'unavailable',
        dedupeKey: `jev:${job.id}:${step.stepId}`,
      });
      this.deps.emit({ type: 'usage', projectId: active.projectId, jobId: job.id });
      await this.activity(active.projectId, 'jev', 'decision', {
        action: isDispatch ? 'dispatch-assignment' : 'coordinator-choice',
        choiceKey: step.choiceKey,
        choice: result.choice,
        confidence: result.confidence,
        latencyMs: Date.now() - started,
        ...(step.packetId !== undefined ? { packetId: step.packetId, packetTitle: step.packetTitle ?? null } : {}),
        ...(step.taskId !== undefined ? { taskId: step.taskId } : {}),
        ...(step.offeredIds !== undefined && isDispatch ? { allowedOfficeIds: step.offeredIds } : {}),
        fallback: false,
        by: 'jev',
      }, { jobId: job.id, stepId: step.stepId, botId: step.botId });
      return { id: result.choice, by: 'coordinator' };
    } catch (error) {
      active.controller.signal.throwIfAborted();
      if (isDispatch) {
        const fallback = this.dispatchFallback(step);
        await this.activity(active.projectId, 'jev', 'decision', {
          action: 'dispatch-fallback',
          packetId: step.packetId ?? null,
          packetTitle: step.packetTitle ?? null,
          choice: fallback,
          reason: error instanceof Error ? error.message : String(error),
          by: 'manager-plan',
        }, { jobId: job.id, stepId: step.stepId, botId: step.botId });
        return { id: fallback, by: 'manager-plan' };
      }
      await this.activity(active.projectId, 'jev', 'info', {
        action: 'coordinator-unavailable',
        reason: error instanceof Error ? error.message : String(error),
      }, { jobId: job.id, stepId: step.stepId, botId: step.botId });
      const picked = await this.askUser(active, job, step);
      return picked === null ? null : { id: picked, by: 'user' };
    }
  }

  /** Apply a resolved choice: office/dispatch → compile + splice the tail;
   * worker → replace the pending placeholder with concrete invoke+relay
   * steps. Dispatch resolution is hard-validated: the id must stay inside
   * the offered candidate set or the Manager's preferred office applies. */
  private async applyChoice(
    active: NonNullable<MuxBotRunner['active']>,
    job: MuxBotJob,
    step: MuxBotRouteStep,
    optionId: string,
    by: 'coordinator' | 'user' | 'manager-plan' | 'plan-pinned',
  ): Promise<void> {
    if (step.choiceKey === 'dispatch') {
      const offered = step.offeredIds ?? [];
      // Hard fence (F03): a coordinator answer outside the packet's own
      // allowedOfficeIds is rejected — the Manager's preferred office applies.
      const rejected = !offered.includes(optionId) ? optionId : null;
      const officeId = rejected === null ? optionId : this.dispatchFallback(step);
      const office = active.detail.offices.find((o) => o.id === officeId && o.enabled && o.type === 'work') ?? null;
      if (office === null) throw new MuxBotInvokeError('no-executor', 'The assigned work office is no longer available.');
      const input: RouteInput = { project: active.detail.project, offices: active.detail.offices, bots: active.detail.bots, links: active.detail.links };
      // Packet ordinal among resolved dispatch choices namespaces the tail.
      const ordinal = job.route.filter((s) => s.kind === 'jev-choice' && s.choiceKey === 'dispatch' && s.resolvedId !== undefined).length;
      const insert: MuxBotRouteStep[] = [];
      const packet = job.dispatchPlan?.packets.find((p) => p.taskId === step.taskId) ?? null;
      // Every inserted step inherits the Manager packet identity — the
      // completion guard, dependency fence, handoff authorization and the
      // packet prompt all trace back to the plan (F03).
      const stamp = { spliced: true as const, ...(step.taskId !== undefined ? { taskId: step.taskId } : {}), ...(step.required !== undefined ? { required: step.required } : {}), ...(step.packetTitle !== undefined ? { packetTitle: step.packetTitle } : {}), ...(step.decisionRef !== undefined ? { decisionRef: step.decisionRef } : {}) };
      // CROSS-OFFICE HANDOFF LAW: a prerequisite package's result reaches
      // this office ONLY over a declared dependency edge — one authorized,
      // recorded, code-only relay per cross-office dependency (riding the
      // user's handoff link when one exists). The receiving package's taskId
      // is what lets recordOfficeHandoff authorize the edge. No implicit
      // "previous office" channel and no hidden office-to-office context.
      const owners = this.ownerOf(job);
      let linkId: string | null = null;
      for (const dep of packet?.dependsOnTaskIds ?? []) {
        const depOfficeId = owners[dep] ?? null;
        const depOffice = depOfficeId !== null ? active.detail.offices.find((o) => o.id === depOfficeId) ?? null : null;
        if (depOffice === null || depOffice.id === office.id) continue;
        const link = active.detail.links.find((l) => l.enabled && l.fromOfficeId === depOffice.id && l.toOfficeId === office.id) ?? null;
        linkId = linkId ?? link?.id ?? null;
        insert.push({
          stepId: `${step.stepId}-dep-${dep}`,
          kind: 'relay',
          // F13: a packet RESULT relay — not a task dispatch.
          stage: 'result',
          ...stamp,
          botId: null,
          officeId: office.id,
          role: 'relay',
          status: 'pending',
          invocationId: null,
          relation: 'dependency',
          sourceTaskId: dep,
          ...(link !== null ? { linkId: link.id } : {}),
          fromOfficeId: depOffice.id,
          toOfficeId: office.id,
          note: `${depOffice.name || 'Work Office'} · ${dep} result → ${office.name || 'Work Office'}${link !== null ? ' (handoff link)' : ''}`,
        });
      }
      const tail = resolveDispatchTail(input, active.request, office.id, 2000 + ordinal * 100, packet?.seatRole ?? null);
      if (!tail.ok) {
        // Work-packet role law: an untyped packet against a multi-role office
        // (or an executor-only one) is withheld, never fanned out. The
        // escalation reaches Management for plan correction; a required
        // packet then fails the run as required-packet-missing.
        const note =
          tail.reason === 'role-ambiguous'
            ? `${office.name || 'Work Office'} seats more than one role (${(tail.roles ?? []).join(', ')}) and the packet declares no seatRole — withheld, packet needs an explicit role`
            : tail.reason === 'role-required'
              ? `${office.name || 'Work Office'} seats only an executor — execution work must name the executor role on the packet; withheld`
              : `${office.name || 'Work Office'} has no ${packet?.seatRole ? `enabled ${packet.seatRole}` : 'enabled worker'} — NEEDS STAFFING, packet bypassed`;
        insert.push({
          stepId: `${step.stepId}-staffing`,
          kind: 'relay',
          stage: 'staffing',
          botId: null,
          officeId: office.id,
          role: 'relay',
          status: 'pending',
          invocationId: null,
          // F13: honest origin — the dispatching Management office that tried
          // to hand the packet here before the staffing bypass.
          fromOfficeId: step.officeId,
          ...stamp,
          note,
        });
        if (tail.reason !== 'no-staff')
          await this.recordEscalation(active, job.id, step.stepId, { code: tail.reason, workPackageId: step.taskId ?? null, message: note });
      } else {
        insert.push(...tail.steps.map((s) => ({ ...s, ...stamp })));
      }
      await this.mutateJob(job.id, (j) => {
        const at = j.route.findIndex((s) => s.stepId === step.stepId);
        j.route.splice(at + 1, 0, ...insert.map((s) => structuredClone(s)));
        const live = j.route.find((s) => s.stepId === step.stepId);
        if (live) live.resolvedId = office.id;
        j.routeRevision += 1;
      });
      await this.activity(active.projectId, 'route', 'decision', {
        action: 'dispatch-resolved',
        packetId: step.packetId ?? null,
        packetTitle: step.packetTitle ?? null,
        taskId: step.taskId ?? null,
        required: step.required ?? null,
        officeId: office.id,
        office: office.name,
        by,
        ...(linkId !== null ? { linkId } : {}),
        ...(rejected !== null ? { rejectedChoice: rejected } : {}),
        fallback: by === 'manager-plan' || rejected !== null,
        // Office layer: vertical Management → Work dispatch identity.
        relation: 'dispatch',
        workPackageId: step.taskId ?? null,
        fromOfficeId: step.officeId,
        toOfficeId: office.id,
        targetRole: tail.ok ? tail.role : (packet?.seatRole ?? null),
        roleInferred: tail.ok ? tail.inferred : null,
        ...(tail.ok ? {} : { tailDenied: tail.reason }),
        capability: packet?.capability ?? null,
      }, { jobId: job.id, stepId: step.stepId, botId: step.botId });
      return;
    }
    if (step.choiceKey === 'target-office') {
      const input: RouteInput = { project: active.detail.project, offices: active.detail.offices, bots: active.detail.bots, links: active.detail.links };
      const tail = resolveOfficeTail(input, active.request, optionId);
      if (tail === null) throw new MuxBotInvokeError('no-executor', 'Add or select an executor for this task.');
      await this.mutateJob(job.id, (j) => {
        const at = j.route.findIndex((s) => s.stepId === step.stepId);
        j.route.splice(at + 1, 0, ...tail.map((s) => structuredClone({ ...s, spliced: true as const })));
        const live = j.route.find((s) => s.stepId === step.stepId);
        if (live) live.resolvedId = optionId;
        j.routeRevision += 1;
        j.targetOfficeId = optionId;
      });
      await this.activity(active.projectId, 'route', 'decision', {
        action: 'target-office-resolved', by, officeId: optionId,
        office: active.detail.offices.find((o) => o.id === optionId)?.name,
      }, { jobId: job.id, stepId: step.stepId });
      return;
    }
    // worker choice: replace the 'execute-pending' placeholder step.
    const worker = active.detail.bots.find((b) => b.id === optionId);
    if (!worker) throw new MuxBotInvokeError('no-executor', 'The chosen worker is no longer available.');
    await this.mutateJob(job.id, (j) => {
      const pending = j.route.find((s) => s.stage === 'execute-pending' && s.status === 'pending');
      if (pending) {
        const at = j.route.indexOf(pending);
        j.route.splice(
          at,
          1,
          { stepId: `${step.stepId}-w1`, kind: 'invoke', stage: 'execute', spliced: true, botId: worker.id, officeId: worker.officeId, role: 'worker', status: 'pending', invocationId: null, note: `Execute: ${worker.name}` },
          { stepId: `${step.stepId}-w2`, kind: 'relay', stage: 'result', spliced: true, botId: null, officeId: worker.officeId, role: 'relay', status: 'pending', invocationId: null, fromOfficeId: worker.officeId, note: 'Result → office' },
        );
      }
      const live = j.route.find((s) => s.stepId === step.stepId);
      if (live) live.resolvedId = optionId;
      j.routeRevision += 1;
    });
    await this.activity(active.projectId, 'route', 'decision', {
      action: 'worker-resolved', by, botId: worker.id, bot: worker.name,
    }, { jobId: job.id, stepId: step.stepId });
  }

  // ── Invocation ──────────────────────────────────────────────────────────
  private async runInvocation(
    active: NonNullable<MuxBotRunner['active']>,
    job: MuxBotJob,
    step: MuxBotRouteStep,
    bot: MuxBotAssignment,
    office: MuxBotOffice | null,
    _stepIndex: number,
  ): Promise<'ok' | 'failed' | 'cancelled'> {
    const { projectId } = active;
    if (
      this.isTradingQuarantined() &&
      (isBuiltInTradingProject(active.detail.project) ||
        isBuiltInTradingBot(bot) ||
        isBuiltInTradingBot(active.detail.bots.find((b) => b.id === bot.id)) ||
        isBuiltInTradingOffice(office) ||
        isBuiltInTradingOffice(active.detail.offices.find((o) => o.id === step.officeId)))
    ) {
      throw new MuxBotInvokeError(BUILT_IN_TRADING_ERROR_CODE, BUILT_IN_TRADING_UNAVAILABLE_MESSAGE);
    }
    const invocationId = this.id();
    const helperRecord = step.stage === 'follow-up' && step.assistanceId !== undefined ? job.workGraph?.assist?.[step.assistanceId] : undefined;
    const helperScope = step.stage === 'follow-up' && step.assistanceId !== undefined
      ? step.assistScope ?? helperRecord?.scope ?? compileAssistanceScope(undefined, { parentWorkPackageId: null }) : null;
    const assistancePolicy = helperScope !== null ? compileHelperPolicy(bot.engineKind === 'local' ? 'local' : bot.providerId ?? '', helperScope, [], seatRoleOf(bot) === 'researcher' ? ['web_search'] : [], active.detail.project.workGraph?.httpAllowHosts !== undefined) : null;
    if (helperScope !== null && assistancePolicy === null) {
      await this.failInvocation(active, job, step, bot, invocationId, 'tool-isolation-unavailable', 'Provider cannot represent the required helper isolation before session creation.');
      return 'failed';
    }
    let workspace: ResolvedWorkspace | null = null;
    try {
      workspace = helperScope !== null ? null : await resolveBotWorkspace(
        active.detail.project,
        { workspaceBinding: bot.workspaceBinding } as MuxBotAssignment,
        this.deps.workspace,
      );
    } catch (error) {
      if (bot.engineKind === 'provider') {
        await this.failInvocation(active, job, step, bot, invocationId, 'workspace-unavailable', error instanceof Error ? error.message : 'No usable workspace.');
        return 'failed';
      }
      workspace = null;
      await this.activity(projectId, 'system', 'info', { action: 'no-workspace', note: 'No allowed workspace; running without project files.' }, { jobId: job.id, botId: bot.id, stepId: step.stepId });
    }
    if (bot.engineKind === 'local' && bot.workspaceBinding.kind === 'subdir' && workspace !== null)
      await this.activity(projectId, 'system', 'info', { action: 'scope-note', note: `Local engine file authority is narrowed to the bound subfolder "${bot.workspaceBinding.path}".` }, { jobId: job.id, botId: bot.id, stepId: step.stepId });

    const expectedResultContract = bot.engineKind === 'provider' && bot.tradingRole !== undefined ? tradingStageContract(step) : undefined;
    const invocation: MuxBotInvocation = {
      id: invocationId,
      jobId: job.id,
      botId: bot.id,
      stepId: step.stepId,
      stage: step.stage,
      engineKind: bot.engineKind,
      status: 'running',
      startedAt: new Date().toISOString(),
      finishedAt: null,
      providerId: bot.providerId,
      providerSessionId: null,
      providerRunId: null,
      resultText: null,
      failureCode: null,
      cancellationState: 'none',
      toolReceipts: [],
      pendingApproval: null,
      ...(expectedResultContract ? { expectedResultContract } : {}),
    };
    // R3-F06: the invocation record and its ownership link publish in ONE
    // serialized mutation — a Stop Bot/Office/job cancel can never observe a
    // running invocation whose activeInvocationId is still missing.
    await this.mutateJob(job.id, (j, data) => {
      data.invocations.push(invocation);
      j.activeInvocationId = invocationId;
      j.usage.invocations += 1;
    });
    await this.markStep(job.id, step.stepId, 'running', invocationId);
    this.deps.emit({ type: 'invocation', projectId, jobId: job.id, invocationId });
    await this.activity(projectId, 'invocation', 'runtime', { action: 'started', bot: bot.name, role: step.role, engine: bot.engineKind, model: bot.modelLabel, invocationId, ...(expectedResultContract ? { expectedResultContract } : {}) }, { jobId: job.id, botId: bot.id, stepId: step.stepId });
    if (helperRecord !== undefined) {
      await this.mutateJob(job.id, j => { const a = j.workGraph?.assist?.[helperRecord.assistanceId]; if (a) a.helperStarted = true; });
      await this.activity(projectId, 'capability', 'decision', { action: 'helper-started', assistanceId: helperRecord.assistanceId, invocationId, policyHash: assistancePolicy?.policyHash }, { jobId: job.id, stepId: step.stepId, botId: bot.id });
    }

    const limitations: string[] = [];
    // Bounded Trading host facts ride the mandatory head — they are never
    // part of the soft budget that may clip instructions or evidence.
    const tradingCtx =
      helperScope === null && bot.tradingRole !== undefined && bot.engineKind === 'provider'
        ? await this.tradingContext({
            projectId, jobId: job.id, role: bot.tradingRole, seatRole: seatRoleOf(bot),
            workPackageId: step.taskId ?? null, phase: 'pre-approval', stage: step.stage,
          })
        : null;
    // Capability & Assistance layer: advertise the lanes authorized for THIS
    // invocation so the worker resolves needs safely instead of reaching for
    // forbidden native capabilities. Recovery retries carry the notice in
    // the step note; this block is the general capability surface.
    const capabilityCtx = await this.capabilityHint(job, step, bot);
    const prompt = this.packet(active, job, step, bot, office, tradingCtx, capabilityCtx);
    // PIR-H03: every detached hook commit is OWNED by this invocation. Its
    // rejection is recorded once (first authoritative reason), the live turn
    // is cancelled, and the outcome is decided only after every pending hook
    // commit has settled — never an unhandled rejection or a lost continuation.
    const hookWrites = new Set<Promise<void>>();
    let hookFailure: unknown = null;
    let accepting = true;
    const stoppedNow = () =>
      active.controller.signal.aborted || this.stopsFor(job.id).stoppedBots.has(bot.id) || this.stopsFor(job.id).stoppedOffices.has(step.officeId);
    const own = (write: Promise<unknown>): void => {
      const tracked: Promise<void> = write.then(
        () => undefined,
        (error: unknown) => {
          // A Stop that already landed owns the terminal reason.
          if (hookFailure !== null || stoppedNow()) return;
          hookFailure = error;
          // PSIR-M01: the cause is recorded WHEN it occurs — a Stop landing
          // before this catch drains keeps delivering effects but must not
          // relabel a persistence failure that was already authoritative.
          if (isPersistenceError(error))
            this.recordCause(job.id, { code: 'persistence', message: redactSecretShape(error instanceof Error ? error.message : String(error)), source: 'hook-persistence', scope: 'invocation', invocationId, provisional: true });
          void this.deps.invoker.cancel(invocationId).catch(() => undefined);
        },
      ).finally(() => hookWrites.delete(tracked));
      hookWrites.add(tracked);
    };
    /** Close the hook window and wait for every owned commit to settle. */
    const drainHooks = async (): Promise<void> => {
      accepting = false;
      while (hookWrites.size > 0) await Promise.allSettled([...hookWrites]);
    };
    const hooks = {
      onDelta: (text: string) => {
        this.deps.emit({ type: 'delta', projectId, jobId: job.id, invocationId, text });
      },
      onTool: (receipt: import('../../muxbot/contracts.js').MuxBotToolReceipt) => {
        if (!accepting) return;
        // Role-policy violation (R4 §I): a native search/browser item on a
        // non-research trading seat bypasses the approval lane entirely —
        // it arrives as tool activity. Deny on the wire: record the denied
        // receipt (never an accepted result), durable violation event, and
        // kill the invocation. No human prompt is minted.
        // IR-08: helper invocations run under their AssistanceScope —
        // native execution/search families are forbidden GENERICALLY (the
        // tradingRole gate above never decides for a helper).
        const effectiveHelperScope = helperScope !== null ? { ...helperScope, allowNativeTools: assistancePolicy?.nativeTools ?? [] } : null;
        const violationRole = effectiveHelperScope !== null && isForbiddenHelperActivity(receipt, effectiveHelperScope)
          ? 'assistance-helper' : bot.tradingRole ?? null;
        if ((bot.tradingRole !== undefined && isForbiddenRoleToolActivity(receipt, bot.tradingRole)) || (effectiveHelperScope !== null && isForbiddenHelperActivity(receipt, effectiveHelperScope))) {
          const denied = { ...receipt, state: 'failed', outcome: 'role-policy-violation' };
          // Provisional candidacy: the violation kills THIS invocation
          // unconditionally, but the job-level outcome is decided by the
          // route — a bounded capability recovery or seat absorption
          // rescinds the candidacy by exact token; otherwise it settles.
          this.recordCause(job.id, { code: 'role-policy-violation', message: `Forbidden native capability observed for ${violationRole === 'assistance-helper' ? 'assistance helper' : `trading role "${violationRole}"`}: ${receipt.title}`.slice(0, 400), source: 'tool-policy', scope: 'invocation', invocationId, provisional: true });
          own(this.store.upsertInvocation({ ...invocation, toolReceipts: [...invocation.toolReceipts, denied] }).then(() => {
            invocation.toolReceipts.push(denied);
            this.deps.emit({ type: 'invocation', projectId, jobId: job.id, invocationId });
          }));
          own(this.activity(projectId, 'system', 'decision', { action: 'tool-policy-violation', nativeItem: receipt.title, kind: receipt.kind, role: violationRole }, { jobId: job.id, botId: bot.id, stepId: step.stepId }));
          // Capability layer: invocation-scoped termination — the OFFENDING
          // turn dies (bounded recovery may re-invoke the SAME package once),
          // never the whole job generation.
          void this.deps.invoker.cancel(invocationId).catch(() => undefined);
          return;
        }
        const admitted = admittedSourceReceipt(receipt, invocation.toolReceipts.length);
        invocation.toolReceipts.push(admitted);
        own(this.store.recordToolReceipt(projectId, invocation, admitted).then(event => {
          this.deps.emit({ type: 'invocation', projectId, jobId: job.id, invocationId });
          this.deps.emit({ type: 'activity', projectId, jobId: job.id, event });
        }));
      },
      onApproval: (pending: MuxBotPendingApproval) => {
        if (!accepting) return;
        // Role-policy violation (Part M): a trading-role seat asking for a
        // forbidden native capability is denied on the wire and the
        // invocation dies — no human prompt is ever minted for it.
        const helperScopeA = helperScope;
        const subjectViolationRole = helperScopeA !== null && isForbiddenHelperSubject(pending.subject, helperScopeA)
          ? 'assistance-helper' : bot.tradingRole ?? null;
        if ((bot.tradingRole !== undefined && isForbiddenRoleSubject(pending.subject, bot.tradingRole)) || (helperScopeA !== null && isForbiddenHelperSubject(pending.subject, helperScopeA))) {
          const kind = pending.subject?.kind ?? 'unknown';
          this.recordCause(job.id, { code: 'role-policy-violation', message: `Forbidden native capability requested for ${subjectViolationRole === 'assistance-helper' ? 'assistance helper' : `trading role "${subjectViolationRole}"`}: ${kind} — ${pending.title}`.slice(0, 400), source: 'tool-policy', scope: 'invocation', invocationId, provisional: true });
          const deny = pending.choices.find((c) => c.decision === 'denied' || c.decision === 'abort' || /^(decline|deny|reject)/i.test(c.id));
          if (deny !== undefined) void this.deps.invoker.decide(invocationId, pending.approvalId, deny.id).catch(() => undefined);
          own(this.activity(projectId, 'system', 'decision', { action: 'tool-policy-violation', approvalId: pending.approvalId, subjectKind: kind, title: pending.title, role: subjectViolationRole }, { jobId: job.id, botId: bot.id, stepId: step.stepId }));
          // Capability layer: invocation-scoped termination — same bounded
          // recovery law as the tool-activity violation lane above.
          void this.deps.invoker.cancel(invocationId).catch(() => undefined);
          return;
        }
        invocation.pendingApproval = pending;
        invocation.status = 'waiting-approval';
        own(this.store.upsertInvocation(invocation).then(async () => {
          // Guarded: a late continuation can never resurrect a settled job.
          await this.mutateJob(job.id, (j) => {
            if (TERMINAL.includes(j.state) || j.state === 'cancelling') return;
            j.state = 'waiting-approval';
            j.updatedAt = new Date().toISOString();
          });
          if (accepting) this.deps.emit({ type: 'approval', projectId, jobId: job.id, invocationId, botId: bot.id, approval: pending });
          // R3-F03: approvalId + detail ride the event so Replay can rebuild
          // THIS approval from its causal prefix — never the live record.
          await this.activity(projectId, 'approval', 'decision', { action: 'requested', approvalId: pending.approvalId, title: pending.title, detail: pending.detail }, { jobId: job.id, botId: bot.id, stepId: step.stepId });
        }));
      },
      onApprovalResolved: (approvalId: string) => {
        if (!accepting || invocation.pendingApproval?.approvalId !== approvalId) return;
        invocation.pendingApproval = null;
        if (invocation.status === 'waiting-approval') invocation.status = 'running';
        own(this.store.upsertInvocation(invocation).then(() =>
          this.mutateJob(job.id, (j) => {
            if (j.state !== 'waiting-approval' || j.activeInvocationId !== invocationId) return;
            j.state = 'running';
            j.updatedAt = new Date().toISOString();
          })));
      },
      onLimitation: (note: string) => {
        if (!accepting) return;
        limitations.push(note);
        own(this.activity(projectId, 'system', 'info', { action: 'limitation', note }, { jobId: job.id, botId: bot.id, stepId: step.stepId }));
      },
    };

    // Trading role isolation: a marked provider seat invokes only under an
    // invocation-scoped gateway surface. Compile BEFORE the turn is built —
    // a seat that cannot be isolated fails closed, never a plain session.
    let toolSurface: ProviderToolSurface | undefined;
    if (assistancePolicy !== null && bot.engineKind === 'provider') toolSurface = emptyHelperSurface(assistancePolicy);
    if (bot.tradingRole !== undefined && bot.engineKind === 'provider') {
      toolSurface = await this.tradingSurface({
        scope: {
          projectId, jobId: job.id, invocationId, officeId: step.officeId,
          seatRole: seatRoleOf(bot), role: bot.tradingRole,
          workPackageId: step.taskId ?? null,
          phase: 'pre-approval', environment: null, approvalId: null,
          // IR-04: helper authority narrowing — the compiled surface's
          // tool allowlist is role policy INTERSECT AssistanceScope.
          assistScope: helperScope,
        },
        providerKind: bot.providerId ?? '',
        model: bot.modelId,
        workspaceRoot: workspace?.root ?? '',
      });
      if (toolSurface === undefined) {
        await this.failInvocation(active, job, step, bot, invocationId, 'tool-isolation-unavailable', 'Trading seat could not be bound to a role-scoped tool surface.');
        return 'failed';
      }
    }

    const request: InvokeRequest = {
      invocationId,
      bot,
      prompt,
      workspacePath: helperScope !== null ? null : workspace?.root ?? null,
      registryProjectId: helperScope !== null ? null : workspace?.registryProjectId ?? null,
      scopeDir: helperScope !== null ? null : bot.workspaceBinding.kind === 'subdir' ? (workspace?.root ?? null) : null,
      signal: active.controller.signal,
      hooks,
      ...(expectedResultContract ? { expectedResultContract } : {}),
      ...(toolSurface !== undefined ? { toolSurface } : {}),
      ...(assistancePolicy !== null ? { assistancePolicy } : {}),
    };
    let capabilityYield: 'assistance' | 'blocked' | null = null;
    let yieldTimer: ReturnType<typeof setTimeout> | undefined;
    const unobserve = this.deps.capability?.observeInvocation(invocationId, reason => {
      if (!accepting || stoppedNow()) return;
      capabilityYield = capabilityYield === 'blocked' ? 'blocked' : reason;
      // A macrotask boundary lets sibling requests already being committed
      // join the same yield. The runner never dispatches helpers concurrently
      // with their still-running owner.
      yieldTimer ??= setTimeout(() => {
        if (accepting && !stoppedNow()) void this.deps.invoker.cancel(invocationId).catch(() => undefined);
      }, 0);
    });
    const settleCapabilityYield = async (result?: InvokeResult): Promise<'ok'> => {
      await this.deps.capability?.drainInvocation(invocationId);
      await drainHooks();
      if (hookFailure !== null) throw hookFailure;
      const first = this.authoritativeCause(job.id);
      if (first !== null) throw new MuxBotInvokeError(first.code, first.message);
      if (stoppedNow()) throw new MuxBotInvokeError('cancelled', 'Stopped while yielding for required capability.');
      const reason = capabilityYield!;
      invocation.status = result !== undefined && !result.stopped ? 'completed' : 'cancelled';
      invocation.failureCode = invocation.status === 'cancelled' ? 'capability-yield' : null;
      invocation.cancellationState = invocation.status === 'cancelled' ? 'confirmed' : 'none';
      invocation.resultText = result?.text ?? null;
      invocation.providerSessionId = result?.providerSessionId ?? null;
      invocation.providerRunId = result?.providerRunId ?? null;
      invocation.finishedAt = new Date().toISOString();
      invocation.pendingApproval = null;
      if (invocation.expectedResultContract && result) {
        const checkpointStatus = invocation.status, checkpointFailure = invocation.failureCode;
        this.acceptInvocationResult(projectId, step.taskId ?? null, invocation, result);
        invocation.status = checkpointStatus; invocation.failureCode = checkpointFailure;
        if (invocation.acceptedResult) {
          const { payload: _payload, payloadHash: _hash, ...boundary } = invocation.acceptedResult;
          invocation.acceptedResult = { ...boundary, state: 'interrupted', errorCode: 'CAPABILITY_YIELD_NOT_A_FINAL_RESULT' };
        }
      }
      await this.mutateJob(job.id, (j, data) => {
        const committedCause = this.authoritativeCause(job.id);
        if (committedCause !== null) throw new MuxBotInvokeError(committedCause.code, committedCause.message);
        if (stoppedNow() || TERMINAL.includes(j.state)) throw new MuxBotInvokeError('cancelled', 'Stopped before capability yield committed.');
        const index = data.invocations.findIndex(i => i.id === invocationId);
        if (index >= 0) data.invocations[index] = structuredClone(invocation);
        const checkpoint = j.route.find(s => s.stepId === step.stepId);
        if (checkpoint) checkpoint.status = 'completed';
        j.activeInvocationId = null;
        // This route step completed its coordination checkpoint, not the
        // WorkPackage. Required obligations and the pending resume retain
        // the package's blocking truth; partial provider output is excluded.
        if (result?.providerRunId) j.usage.providerRuns = [...j.usage.providerRuns, result.providerRunId];
      });
      await this.sealUsage(projectId, job.id, step, bot, invocation, result?.usage ?? null);
      await this.activity(projectId, 'capability', 'decision', { action: 'capability-owner-yielded', reason, invocationId, workPackageId: step.taskId ?? null, providerStopped: invocation.status === 'cancelled', ...invocationResultReceipt(invocation) }, { jobId: job.id, stepId: step.stepId, botId: bot.id });
      return 'ok';
    };
    try {
      // R3-F06 queued/starting fence: a seat or office stop (or a job abort)
      // that landed before this invocation could be cancelled must still win
      // — the send never starts once its owner is already stopped.
      if (this.stopsFor(job.id).stoppedBots.has(bot.id) || (office !== null && this.stopsFor(job.id).stoppedOffices.has(office.id)) || active.controller.signal.aborted)
        throw new MuxBotInvokeError('cancelled', 'Stopped before the turn could start.');
      let result: InvokeResult;
      try {
        result = await this.deps.invoker.invoke(request);
      } finally {
        // The surface dies with the step — including pre-opened scoped
        // surfaces (a consumed capability is 'used', an unused one revokes).
        if (toolSurface !== undefined) await this.deps.tradingTools?.close(invocationId, 'step-settled').catch(() => undefined);
      }
      if (capabilityYield !== null && !stoppedNow() && this.authoritativeCause(job.id) === null && hookFailure === null)
        return await settleCapabilityYield(result);
      // A turn that "completed" while an owned hook commit failed is NOT a
      // success — the durable record of this invocation is incomplete.
      await drainHooks();
      if (hookFailure !== null) throw hookFailure;
      invocation.pendingApproval = null;
      // PSIR-M01: a provider return can never outrank a cause already recorded
      // for this generation (e.g. a Resume persistence failure aborting the
      // turn mid-flight) — the invocation settles by the record, not by the
      // provider's stopped flag.
      const first = this.authoritativeCause(job.id);
      if (first !== null) {
        invocation.status = first.code === 'cancelled' ? 'cancelled' : 'failed';
        invocation.failureCode = first.code;
      } else {
        invocation.status = result.stopped || active.controller.signal.aborted ? 'cancelled' : 'completed';
        if (invocation.status === 'cancelled') invocation.failureCode = 'cancelled';
      }
      invocation.resultText = result.text;
      invocation.providerSessionId = result.providerSessionId;
      invocation.providerRunId = result.providerRunId;
      invocation.finishedAt = new Date().toISOString();
      invocation.cancellationState = active.controller.signal.aborted ? 'confirmed' : 'none';
      this.acceptInvocationResult(projectId, step.taskId ?? null, invocation, result);
      await this.store.upsertInvocation(invocation);
      await this.sealUsage(projectId, job.id, step, bot, invocation, result.usage);
      // F09: the full output is stored once on invocation.resultText —
      // job.results keeps only a bounded chaining/display summary.
      const acceptedText = invocationResultText(invocation);
      const summary = acceptedText.trim().length === 0 ? '(no accepted output)' : acceptedText.slice(0, MUXBOT_LIMITS.resultSummary);
      await this.mutateJob(job.id, (j) => {
        // R4 §I: a role-policy-violation output is forensic evidence on the
        // invocation row — never admitted to the results ledger as work
        // product, so nothing downstream can consume it.
        if (invocation.failureCode !== 'role-policy-violation' && invocation.acceptedResult?.state !== 'invalid' && invocation.acceptedResult?.state !== 'ambiguous')
          j.results[step.stepId] = { summary, limitations: limitations.length ? limitations.join(' ') : null };
        j.activeInvocationId = null;
        if (result.providerRunId) j.usage.providerRuns = [...j.usage.providerRuns, result.providerRunId];
        // A bot/office stop cancels the invocation but NOT the job — the
        // run continues around the stopped seat/office.
        if (invocation.status === 'cancelled' && !this.stopsFor(job.id).stoppedBots.has(bot.id) && !this.stopsFor(job.id).stoppedOffices.has(step.officeId)) j.state = 'cancelling';
      });
      await this.markStep(job.id, step.stepId, invocation.status === 'completed' ? 'completed' : invocation.status === 'cancelled' ? 'cancelled' : 'failed');
      await this.activity(projectId, 'output', 'receipt', { action: 'result', bytes: result.text.length, stopped: result.stopped,
        ...invocationResultReceipt(invocation) }, { jobId: job.id, botId: bot.id, stepId: step.stepId });
      this.deps.emit({ type: 'invocation', projectId, jobId: job.id, invocationId });
      return invocation.status === 'completed' ? 'ok' : invocation.status === 'cancelled' ? 'cancelled' : 'failed';
    } catch (thrown) {
      if (capabilityYield !== null && thrown instanceof MuxBotInvokeError && thrown.code === 'cancelled' && !stoppedNow() && this.authoritativeCause(job.id) === null && hookFailure === null) {
        try { return await settleCapabilityYield(); } catch (yieldFailure) { thrown = yieldFailure; }
      }
      // M01-IR-M01: the provider failure is recorded AT OBSERVATION — catch
      // entry, BEFORE awaiting the drain of older still-pending callback
      // writes. A write that was merely dispatched earlier carries no cause
      // yet; if it fails during the drain its persistence entry appends
      // LATER in the ledger and can never retroactively outrank this one.
      // Inverse order is likewise preserved: a write that already failed
      // holds an earlier seq via own(), so it stays authoritative here.
      // Stop EFFECTS (abort markers, seat/office stops) are never causes.
      if (!(thrown instanceof MuxBotInvokeError && thrown.code === 'cancelled') && !stoppedNow() && thrown !== hookFailure)
        this.recordCause(job.id, { code: failureCode(thrown), message: redactSecretShape(thrown instanceof Error ? thrown.message : String(thrown)), source: 'invocation', scope: 'invocation', invocationId, provisional: true });
      await drainHooks();
      // PIR-H03: an owned hook failure recorded BEFORE any Stop is the first
      // authoritative cause — the cancel it triggered must not relabel it.
      const error = hookFailure ?? thrown;
      // R4-F01: an abort caused by an intentional seat/office stop is
      // CANCELLATION, never transport failure — the canonical signal is the
      // stopped-seats registry (and the job controller), not error-name
      // string matching.
      const seatStopped = this.stopsFor(job.id).stoppedBots.has(bot.id) || this.stopsFor(job.id).stoppedOffices.has(step.officeId);
      const cancelArtifact = error instanceof MuxBotInvokeError && error.code === 'cancelled';
      const first = this.authoritativeCause(job.id);
      const cancelled = first !== null
        ? first.code === 'cancelled'
        : active.controller.signal.aborted || seatStopped || cancelArtifact;
      const code = first?.code ?? (cancelled ? 'cancelled' : failureCode(error));
      const message = first?.message ?? redactSecretShape(error instanceof Error ? error.message : String(error));
      invocation.status = cancelled ? 'cancelled' : 'failed';
      invocation.failureCode = code;
      invocation.finishedAt = new Date().toISOString();
      invocation.pendingApproval = null;
      await this.settle(this.store.upsertInvocation(invocation));
      await this.settle(this.markStep(job.id, step.stepId, cancelled ? 'cancelled' : 'failed'));
      await this.settle(this.mutateJob(job.id, (j) => {
        j.activeInvocationId = null;
        if (!cancelled) j.error = { code, message };
      }));
      // A failed turn still spent wall-clock time — seal the latency record;
      // token fields stay absent when the runtime reported nothing.
      await this.settle(this.sealUsage(projectId, job.id, step, bot, invocation, null));
      await this.settle(this.activity(projectId, 'error', 'runtime', { action: 'invocation-failed', code, message: error instanceof Error ? error.message : String(error), bot: bot.name, ...invocationResultReceipt(invocation) }, { jobId: job.id, botId: bot.id, stepId: step.stepId }));
      this.deps.emit({ type: 'invocation', projectId, jobId: job.id, invocationId });
      // The invocation is settled; a persistence cause escalates to run()'s
      // single job-level settlement — the route never continues on a store
      // it cannot durably write (no optional-seat skip hides it). The cause
      // was already recorded at observation above.
      if (!cancelled && isPersistenceError(error)) throw error;
      return cancelled ? 'cancelled' : 'failed';
    } finally {
      unobserve?.();
      if (yieldTimer !== undefined) clearTimeout(yieldTimer);
    }
  }

  /** Trading surface compile — absent port or an unrepresentable surface
   * both fail closed (undefined). */
  private async tradingSurface(request: TradingRunnerSurfaceRequest): Promise<ProviderToolSurface | undefined> {
    if (this.isTradingQuarantined()) return undefined;
    const port = this.deps.tradingTools;
    if (port === undefined) return undefined;
    try {
      return (await port.compile(request)) ?? undefined;
    } catch {
      return undefined;
    }
  }

  /** Bounded host facts for a trading-role prompt — the role's allowed
   * policy subset from the same authority that compiles its tool surface.
   * Unavailable port or project fails soft (null): the prompt just lacks the
   * block, which is the honest degradation. */
  private async tradingContext(request: TradingRunnerContextRequest): Promise<string | null> {
    if (this.isTradingQuarantined()) return null;
    const port = this.deps.tradingTools;
    if (port?.context === undefined) return null;
    try {
      return await port.context(request);
    } catch {
      return null;
    }
  }

  /**
   * Scoped invocation lane (Trading isolation): a single bounded invocation
   * outside the route — post-approval executor and final-journal manager.
   * The service mints the invocation id and pre-opens the role surface so
   * approval/capability bindings land on real identity; this method resolves
   * the seat, attaches the compiled provider surface, invokes once, settles
   * the record and closes the surface. Provider seats only; no preflight —
   * the compiled surface IS the qualification proof here.
   */
  async runScopedInvocation(input: {
    readonly projectId: string;
    readonly jobId: string;
    readonly invocationId: string;
    readonly stepId: string;
    readonly officeId: string;
    readonly botId: string;
    readonly seatRole: ReturnType<typeof seatRoleOf>;
    readonly workPackageId: string;
    readonly phase: Exclude<TradingInvocationPhase, 'pre-approval'>;
    readonly environment: 'PAPER' | 'SPOT_TESTNET' | null;
    readonly approvalId: string | null;
    readonly instructions: string;
  }): Promise<MuxBotInvocation> {
    const releaseUpdateWork = updateWorkAdmission.enter();
    this.updateWorkCount = (this.updateWorkCount ?? 0) + 1;
    try {

    if (this.isTradingQuarantined()) {
      throw new MuxBotInvokeError(BUILT_IN_TRADING_ERROR_CODE, BUILT_IN_TRADING_UNAVAILABLE_MESSAGE);
    }
    if (this.shuttingDown) {
      await this.deps.tradingTools?.close(input.invocationId, 'app-shutdown').catch(() => undefined);
      throw new MuxBotValidationError('shutting-down', 'MuxBot is shutting down — no scoped invocation can be admitted.');
    }
    if (this.scopedRuns.has(input.invocationId)) throw new MuxBotValidationError('invalid-input', 'Scoped invocation is already active.');
    let finish!: () => void;
    const done = new Promise<void>(resolve => { finish = resolve; });
    const run: ScopedRun = { projectId: input.projectId, controller: new AbortController(), invocation: null, invoking: false, settled: false, shutdown: false, done, finish };
    this.scopedRuns.set(input.invocationId, run);
    try {
      return await this.runTrackedScopedInvocation(input, run);
    } finally {
      // Covers setup failures as well as normal settlement. A compiler that
      // resumed after shutdown may have reopened its surface; close it again.
      await this.deps.tradingTools?.close(input.invocationId, run.shutdown ? 'app-shutdown' : 'scoped-settled').catch(() => undefined);
      if (this.scopedRuns.get(input.invocationId) === run) this.scopedRuns.delete(input.invocationId);
      run.finish();
    }
  
    } finally { this.updateWorkCount--; releaseUpdateWork(); }
  }

  private assertScopedAdmission(run: ScopedRun): void {
    if (this.shuttingDown || run.shutdown)
      throw new MuxBotValidationError('shutting-down', 'MuxBot is shutting down — no scoped invocation can be admitted.');
  }

  private async runTrackedScopedInvocation(input: Parameters<MuxBotRunner['runScopedInvocation']>[0], run: ScopedRun): Promise<MuxBotInvocation> {
    const detail = await this.store.projectDetail(input.projectId);
    this.assertScopedAdmission(run);
    const bot = detail.bots.find((b) => b.id === input.botId && b.officeId === input.officeId) ?? null;
    if (bot === null) throw new MuxBotInvokeError('invalid-input', 'Scoped seat is not in this office.');
    if (bot.engineKind !== 'provider' || bot.tradingRole === undefined)
      throw new MuxBotInvokeError('invalid-input', 'Scoped invocation requires a provider seat with a trading authority marker.');
    if (seatRoleOf(bot) !== input.seatRole)
      throw new MuxBotInvokeError('invalid-input', 'Scoped seat role does not match the required role.');
    let workspace: ResolvedWorkspace | null = null;
    try {
      workspace = await resolveBotWorkspace(detail.project, bot, this.deps.workspace);
    } catch {
      workspace = null;
    }
    this.assertScopedAdmission(run);
    if (workspace === null) throw new MuxBotInvokeError('workspace-unavailable', 'Scoped invocation requires a bound workspace.');
    const toolSurface = await this.tradingSurface({
      scope: {
        projectId: input.projectId, jobId: input.jobId, invocationId: input.invocationId,
        officeId: input.officeId, seatRole: input.seatRole, role: bot.tradingRole,
        workPackageId: input.workPackageId, phase: input.phase,
        environment: input.environment, approvalId: input.approvalId,
      },
      providerKind: bot.providerId ?? '',
      model: bot.modelId,
      workspaceRoot: workspace.root,
    });
    this.assertScopedAdmission(run);
    if (toolSurface === undefined) throw new MuxBotInvokeError('tool-isolation-unavailable', 'Scoped seat could not be bound to a role-scoped tool surface.');

    const invocation: MuxBotInvocation = {
      id: input.invocationId,
      jobId: input.jobId,
      botId: bot.id,
      stepId: input.stepId,
      stage: input.phase === 'journal' ? 'journal' : 'execute',
      engineKind: bot.engineKind,
      status: 'running',
      startedAt: new Date().toISOString(),
      finishedAt: null,
      providerId: bot.providerId,
      providerSessionId: null,
      providerRunId: null,
      resultText: null,
      failureCode: null,
      cancellationState: 'none',
      toolReceipts: [],
      pendingApproval: null,
      expectedResultContract: input.phase === 'journal' ? resultContract('trading.journal') : resultContract('mux.narrative'),
    };
    run.invocation = invocation;
    await this.store.upsertInvocation(invocation);
    this.assertScopedAdmission(run);
    await this.activity(input.projectId, 'invocation', 'runtime', { action: 'started', bot: bot.name, role: input.seatRole, engine: bot.engineKind, model: bot.modelLabel, scoped: true, phase: input.phase, workPackageId: input.workPackageId, invocationId: input.invocationId, expectedResultContract: invocation.expectedResultContract }, { jobId: input.jobId, botId: bot.id, stepId: input.stepId });
    this.assertScopedAdmission(run);
    this.deps.emit({ type: 'invocation', projectId: input.projectId, jobId: input.jobId, invocationId: input.invocationId });

    const limitations: string[] = [];
    const controller = run.controller;
    let violation: string | null = null;
    let acceptingReceipts = true;
    let receiptFailure: unknown = null;
    const receiptWrites: Promise<unknown>[] = [];
    const hooks = {
      onDelta: (text: string) => {
        if (run.shutdown) return;
        this.deps.emit({ type: 'delta', projectId: input.projectId, jobId: input.jobId, invocationId: input.invocationId, text });
      },
      onTool: (receipt: import('../../muxbot/contracts.js').MuxBotToolReceipt) => {
        if (!acceptingReceipts || run.shutdown) return;
        // Scoped-lane mirror of the R4 §I tripwire: forbidden native
        // activity kills the invocation as a policy failure (the violation
        // flag upgrades the terminal below — never 'cancelled').
        if (bot.tradingRole !== undefined && isForbiddenRoleToolActivity(receipt, bot.tradingRole)) {
          violation = receipt.title;
          invocation.status = 'failed'; invocation.failureCode = 'role-policy-violation';
          invocation.toolReceipts.push({ ...receipt, state: 'failed', outcome: 'role-policy-violation' });
          void this.store.upsertInvocation(invocation).catch(() => undefined);
          void this.activity(input.projectId, 'system', 'decision', { action: 'tool-policy-violation', nativeItem: receipt.title, kind: receipt.kind, role: bot.tradingRole, scoped: true }, { jobId: input.jobId, botId: bot.id, stepId: input.stepId }).catch(() => undefined);
          controller.abort();
          return;
        }
        const admitted = admittedSourceReceipt(receipt, invocation.toolReceipts.length);
        invocation.toolReceipts.push(admitted);
        receiptWrites.push(this.store.recordToolReceipt(input.projectId, invocation, admitted).then(event => {
          if (!run.shutdown) this.deps.emit({ type: 'activity', projectId: input.projectId, jobId: input.jobId, event });
        }).catch(error => { receiptFailure ??= error; }));
      },
      onApproval: (pending: MuxBotPendingApproval) => {
        if (run.shutdown) {
          const deny = pending.choices.find(c => c.decision === 'denied' || c.decision === 'abort' || /^(decline|deny|reject)/i.test(c.id));
          if (deny) void this.deps.invoker.decide(input.invocationId, pending.approvalId, deny.id).catch(() => undefined);
          return;
        }
        // Same role-law gate on the scoped lane (post-approval executor,
        // journal): forbidden native subjects are denied + kill the
        // invocation; no human surface is minted.
        if (bot.tradingRole !== undefined && isForbiddenRoleSubject(pending.subject, bot.tradingRole)) {
          const kind = pending.subject?.kind ?? 'unknown';
          violation = kind;
          invocation.status = 'failed'; invocation.failureCode = 'role-policy-violation';
          const deny = pending.choices.find((c) => c.decision === 'denied' || c.decision === 'abort' || /^(decline|deny|reject)/i.test(c.id));
          if (deny !== undefined) void this.deps.invoker.decide(input.invocationId, pending.approvalId, deny.id).catch(() => undefined);
          void this.activity(input.projectId, 'system', 'decision', { action: 'tool-policy-violation', approvalId: pending.approvalId, subjectKind: kind, title: pending.title, role: bot.tradingRole, scoped: true }, { jobId: input.jobId, botId: bot.id, stepId: input.stepId }).catch(() => undefined);
          controller.abort();
          return;
        }
        invocation.pendingApproval = pending;
        void this.activity(input.projectId, 'approval', 'decision', { action: 'requested', approvalId: pending.approvalId, title: pending.title, detail: pending.detail, scoped: true }, { jobId: input.jobId, botId: bot.id, stepId: input.stepId }).catch(() => undefined);
      },
      onApprovalResolved: (approvalId: string) => {
        if (run.shutdown) return;
        if (invocation.pendingApproval?.approvalId === approvalId) invocation.pendingApproval = null;
      },
      onLimitation: (note: string) => {
        if (run.shutdown) return;
        limitations.push(note);
      },
    };
    try {
      run.invoking = true;
      const result = await this.deps.invoker.invoke({
        invocationId: input.invocationId,
        bot,
        prompt: input.instructions,
        workspacePath: workspace.root,
        registryProjectId: workspace.registryProjectId,
        scopeDir: bot.workspaceBinding.kind === 'subdir' ? workspace.root : null,
        signal: controller.signal,
        hooks,
        toolSurface,
        expectedResultContract: invocation.expectedResultContract,
      });
      if (run.shutdown) return invocation;
      invocation.status = result.stopped ? 'cancelled' : 'completed';
      if (invocation.status === 'cancelled') invocation.failureCode = 'cancelled';
      invocation.resultText = result.text;
      invocation.providerSessionId = result.providerSessionId;
      invocation.providerRunId = result.providerRunId;
      // A role-policy violation never settles 'cancelled' — the truthful
      // terminal is a policy failure regardless of how the abort landed.
      if (violation !== null) {
        invocation.status = 'failed';
        invocation.failureCode = 'role-policy-violation';
      }
      this.acceptInvocationResult(input.projectId, input.workPackageId, invocation, result);
    } catch (error) {
      if (!run.shutdown) {
        invocation.status = 'failed';
        invocation.failureCode = violation !== null ? 'role-policy-violation' : failureCode(error);
      }
    } finally {
      run.invoking = false;
      acceptingReceipts = false;
      await Promise.all(receiptWrites);
      if (!run.shutdown) {
        if (receiptFailure !== null) { invocation.status = 'failed'; invocation.failureCode = failureCode(receiptFailure); }
        invocation.finishedAt = new Date().toISOString();
        invocation.pendingApproval = null;
        // Never return a successful journal whose final result failed to save.
        await this.store.upsertInvocation(invocation).then(() => { run.settled = true; });
        if (!run.shutdown) {
          await this.activity(input.projectId, 'invocation', 'runtime', { action: 'settled', bot: bot.name, status: invocation.status, phase: input.phase, workPackageId: input.workPackageId, ...invocationResultReceipt(invocation) }, { jobId: input.jobId, botId: bot.id, stepId: input.stepId }).catch(() => undefined);
          if (!run.shutdown) this.deps.emit({ type: 'invocation', projectId: input.projectId, jobId: input.jobId, invocationId: input.invocationId });
        }
      }
    }
    return invocation;
  }

  private acceptInvocationResult(projectId: string, taskId: string | null, invocation: MuxBotInvocation, result: InvokeResult): void {
    const contract = invocation.expectedResultContract;
    if (!contract) return;
    const native = result.finalResult;
    if (native) invocation.nativeFinalResult = native;
    invocation.acceptedResult = acceptNativeResult(contract,
      invocation.status === 'completed' ? native : native ? { ...native, state: 'interrupted' } : undefined, {
        projectId, jobId: invocation.jobId, taskId, stepId: invocation.stepId, invocationId: invocation.id,
        botId: invocation.botId, providerId: invocation.providerId ?? '', providerSessionId: result.providerSessionId ?? '',
        providerRunId: result.providerRunId ?? '', nativeSessionId: native?.providerSessionId ?? '', nativeTurnId: native?.providerTurnId ?? '', itemIds: native?.itemIds ?? [],
      }, resultSchema(contract.id));
    if (invocation.status === 'completed' && invocation.acceptedResult.state !== 'validated') {
      invocation.status = 'failed'; invocation.failureCode = invocation.acceptedResult.errorCode ?? 'RESULT_INVALID';
    }
  }

  private async failInvocation(
    active: NonNullable<MuxBotRunner['active']>,
    job: MuxBotJob,
    step: MuxBotRouteStep,
    bot: MuxBotAssignment,
    invocationId: string,
    code: string,
    message: string,
  ): Promise<void> {
    // PSIR-M01: a pre-send failure is itself a provisional ledger candidacy;
    // an earlier cause (e.g. a Stop that landed first) keeps precedence.
    this.recordCause(job.id, { code, message: redactSecretShape(message), source: 'invocation', scope: 'invocation', invocationId, provisional: true });
    const first = this.authoritativeCause(job.id)!;
    const cancelled = first.code === 'cancelled';
    const invocation: MuxBotInvocation = {
      id: invocationId,
      jobId: job.id,
      botId: bot.id,
      stepId: step.stepId,
      stage: step.stage,
      engineKind: bot.engineKind,
      status: cancelled ? 'cancelled' : 'failed',
      startedAt: new Date().toISOString(),
      finishedAt: new Date().toISOString(),
      providerId: bot.providerId,
      providerSessionId: null,
      providerRunId: null,
      resultText: null,
      failureCode: first.code,
      cancellationState: cancelled ? 'confirmed' : 'none',
      toolReceipts: [],
      pendingApproval: null,
    };
    await this.store.upsertInvocation(invocation);
    await this.markStep(job.id, step.stepId, cancelled ? 'cancelled' : 'failed', invocationId);
    await this.mutateJob(job.id, (j) => {
      j.error = { code: first.code, message: first.message };
      j.activeInvocationId = null;
    });
    await this.sealUsage(active.projectId, job.id, step, bot, invocation, null);
    await this.activity(active.projectId, 'error', 'runtime', { action: 'invocation-failed', code, message, bot: bot.name }, { jobId: job.id, botId: bot.id, stepId: step.stepId });
    this.deps.emit({ type: 'invocation', projectId: active.projectId, jobId: job.id, invocationId });
  }

  /**
   * Mux Meter (§13): seal ONE canonical usage record per invocation. The
   * dedupe key is the invocation id, so a live snapshot that already landed
   * upserts instead of double-counting. Token fields copy verbatim from the
   * runtime's context counters — absent counters stay absent (never zero).
   * Latency is the only locally-measured value and is always present.
   */
  private async sealUsage(
    projectId: string,
    jobId: string,
    step: MuxBotRouteStep,
    bot: MuxBotAssignment,
    invocation: MuxBotInvocation,
    observed: InvokeResult['usage'],
  ): Promise<void> {
    const obs = observed ?? null; // stubs may omit the key entirely
    const diff = Date.parse(invocation.finishedAt ?? '') - Date.parse(invocation.startedAt);
    const latencyMs = Number.isFinite(diff) ? Math.max(0, diff) : undefined;
    // F06: exact runtime counters — input is the runtime's counted-once
    // prompt figure; cacheRead is informational, NEVER added on top.
    const exact =
      obs !== null &&
      (obs.inputTokens !== undefined ||
        obs.outputTokens !== undefined ||
        obs.cacheReadTokens !== undefined ||
        obs.cacheWriteTokens !== undefined ||
        obs.reasoningTokens !== undefined ||
        obs.totalTokens !== undefined);
    const reported = exact || (obs !== null && (obs.contextTokens !== undefined || obs.contextLimit !== undefined));
    const record: import('../../muxbot/contracts.js').MuxUsageRecord = {
      id: `usage-${invocation.id}`,
      timestamp: invocation.finishedAt ?? new Date().toISOString(),
      projectId,
      jobId,
      stepId: step.stepId,
      invocationId: invocation.id,
      botId: bot.id,
      officeId: step.officeId,
      providerId: bot.engineKind === 'local' ? 'mu-1' : (invocation.providerId ?? bot.providerId),
      modelId: obs?.modelId ?? bot.modelId,
      service: bot.engineKind === 'local' ? 'local' : 'model',
      ...(obs?.inputTokens !== undefined ? { inputTokens: obs.inputTokens } : {}),
      ...(obs?.outputTokens !== undefined ? { outputTokens: obs.outputTokens } : {}),
      ...(obs?.cacheReadTokens !== undefined ? { cacheReadTokens: obs.cacheReadTokens } : {}),
      ...(obs?.cacheWriteTokens !== undefined ? { cacheWriteTokens: obs.cacheWriteTokens } : {}),
      ...(obs?.reasoningTokens !== undefined ? { reasoningTokens: obs.reasoningTokens } : {}),
      ...(obs?.contextTokens !== undefined ? { contextTokens: obs.contextTokens } : {}),
      ...(obs?.contextLimit !== undefined ? { contextLimit: obs.contextLimit } : {}),
      ...(obs?.totalTokens !== undefined ? { totalTokens: obs.totalTokens } : {}),
      ...(latencyMs !== undefined ? { latencyMs } : {}),
      source: reported
        ? bot.engineKind === 'local' ? 'local-runtime-reported' : 'runtime-reported'
        : bot.engineKind === 'local' ? 'local-runtime-reported' : 'unavailable',
      confidence: reported ? 'exact' : 'unavailable',
      dedupeKey: `inv:${invocation.id}`,
      ...(obs !== null ? { rawUsageRef: obs.source } : {}),
    };
    await this.store.appendUsage(record);
    this.deps.emit({ type: 'usage', projectId, jobId });
  }

  /** Bounded prompt packet (contract §20): identity + instructions + scope +
   * prior results, all sliced to limits. Lower-authority content is marked. */
  private packet(
    active: NonNullable<MuxBotRunner['active']>,
    job: MuxBotJob,
    step: MuxBotRouteStep,
    bot: MuxBotAssignment,
    office: MuxBotOffice | null,
    tradingCtx: string | null = null,
    capabilityCtx = '',
  ): string {
    if (step.stage === 'follow-up' && step.assistanceId !== undefined) {
      const rec = job.workGraph?.assist?.[step.assistanceId];
      if (rec === undefined) throw new MuxBotInvokeError('assistance-result-missing', 'Helper context has no assistance identity.');
      const parts = [assistanceContext(rec, step.assistScope ?? rec.scope ?? compileAssistanceScope(undefined, { parentWorkPackageId: null }))];
      if (capabilityCtx !== '') parts.push(capabilityCtx);
      if (step.assistanceResultId !== undefined) {
        const results = Object.values(job.workGraph?.assist ?? {}).filter(a => a.parentWorkPackageId === step.taskId);
        if (results.length === 0 || results.some(result => result.state !== 'completed' || result.returned !== true || !result.resultInvocationId || !result.resultSummary?.trim()))
          throw new MuxBotInvokeError('assistance-result-missing', 'Required nested assistance result is missing.');
        for (const result of results) parts.push('AssistanceResult (mandatory): ' + promptJson({ assistanceId: result.assistanceId, resultRef: result.resultInvocationId, result: sanitizeAssistanceText(result.resultSummary!) }));
      }
      if (step.capabilityResult !== undefined) parts.push('Host capability result: ' + promptEvidenceText(sanitizeAssistanceText(step.capabilityResult)));
      return parts.join('\n\n');
    }
    // No Trading prompt branch: package instructions live in the Manager's
    // DispatchPlan (work-graph template merge) and flow through the generic
    // packet path below.
    // F03: in a dispatch route the Manager's plan IS the work — it must emit
    // the authoritative DispatchPlan JSON the coordinator later assigns.
    const dispatchRoute = job.route.some((s) => s.dispatchAnchor === true);
    const rolePrompts: Record<string, string> = {
      advisor: 'Give a concise expert opinion on the task. Do not execute; advise.',
      manager:
        step.stage === 'decide'
          ? this.decisionPrompt(active, job, step)
          : step.stage === 'summarize'
            ? 'Summarize the completed work for the user. Be concise and factual; list what was done and what is unfinished.'
            : step.stage === 'plan' && dispatchRoute
              ? this.dispatchPlanPrompt(active)
              : 'Turn the objective into a compact work brief for the team. Include concrete steps and acceptance criteria. Do not do the work yourself.',
      coordinator: 'Choose exactly one option. Do not explain.',
      supervisor:
        step.stage === 'aggregate'
          ? 'Aggregate the worker results into one coherent result. Report only what was actually done and verified.'
          : 'Turn the brief into precise work instructions for the workers. Do not do the work yourself.',
      aggregator: 'Aggregate the worker results into one coherent result. Report only what was actually done and verified.',
      worker: 'Do the work described below. Follow your instructions and workspace scope exactly.',
      reviewer:
        'Independent review of the package below — you did not author it. Judge it against its completion criteria and reply with ONLY one JSON object: {"verdict":"PASS"|"CHALLENGE"|"REJECT","reasons":["..."]}. Use CHALLENGE for a bounded fixable defect, REJECT only when the work is unsound.',
      relay: '',
    };
    const prior: string[] = [];
    // IR-05: a HELPER invocation (-ans) is a dedicated bounded context —
    // its only prior history is the parent WorkPackage's own steps, never
    // the unrelated route tape. Nothing else may leak across offices.
    const assistRec = step.assistanceId !== undefined ? job.workGraph?.assist?.[step.assistanceId] ?? null : null;
    const priorAllowed = (s: MuxBotRouteStep): boolean =>
      assistRec === null || step.stage !== 'follow-up' || (assistRec.parentWorkPackageId !== null && s.taskId === assistRec.parentWorkPackageId);
    for (const s of job.route) {
      if (s.stepId === step.stepId) break;
      if (!priorAllowed(s)) continue;
      const r = job.results[s.stepId];
      if (r) prior.push(`[${s.role} ${officeName(active.detail, s.officeId)}]\n${r.summary}`);
      if (prior.join('\n\n').length > MUXBOT_LIMITS.priorContext) break;
    }
    const scope =
      bot.workspaceBinding.kind === 'subdir'
        ? `Your allowed workspace is the subfolder "${bot.workspaceBinding.path}" of the project. Do not touch anything outside it.`
        : active.detail.project.workspaceRef !== null
          ? `Your allowed workspace is the project "${active.detail.project.workspaceRef.label}".`
          : 'No workspace is bound to this environment.';
    // Packet budget per engine kind (Pass-04 §06 "bounded context rules"):
    // the local engine rejects text beyond its transport limit, so identity
    // is always sent first and soft sections share the remaining room —
    // instructions 20%, objective 60%, prior results the rest.
    const budget = bot.engineKind === 'local' ? MUXBOT_LIMITS.packetLocal : MUXBOT_LIMITS.packetProvider;
    // F03: the worker sees the Manager-approved packet — title, instructions
    // and completion criteria — looked up from the validated DispatchPlan.
    const packetRef = step.taskId !== undefined
      ? (job.dispatchPlan?.packets.find((p) => p.taskId === step.taskId) ?? null)
      : null;
    // Mandatory packet text shares the head, never the clipped soft budget:
    // the instruction cap scales with the engine's packet budget and a cut
    // says so plainly instead of letting a role report truncated input.
    const instrCap = Math.min(6000, Math.max(1500, Math.floor(budget / 4)));
    const instrNote = packetRef !== null && packetRef.instructions.length > instrCap ? `\n…[packet instructions bounded to ${instrCap} characters]` : '';
    const head = [
      `[MuxBot ${step.role} step]`,
      promptEvidenceText(`You are ${bot.name}${bot.specialization ? ` (${bot.specialization})` : ''} in "${office?.name ?? 'the office'}".`),
      rolePrompts[step.role] ?? rolePrompts.worker,
      (step.offeredIds?.length ?? 0) > 0
        ? `Choose exactly one of: ${(step.offeredIds ?? []).join(', ')}. Reply with ONLY the chosen id, nothing else.`
        : packetRef !== null
          ? promptEvidenceText(`Manager work packet "${packetRef.title.slice(0, 200)}" (${packetRef.taskId})${packetRef.required ? ' — required' : ''}:\n${packetRef.instructions.slice(0, instrCap)}${instrNote}${packetRef.completionCriteria.length > 0 ? `\nDone when: ${packetRef.completionCriteria.join('; ').slice(0, 400)}` : ''}`)
          : step.packetTitle !== undefined
            ? promptEvidenceText(`Work packet: ${step.packetTitle.slice(0, 200)}`)
            : '',
      promptEvidenceText(tradingCtx ?? ''),
      capabilityCtx,
      maturePacketContext(job, step, this.store.invocationsOf(job.id)),
      // IR-16 — mandatory AssistanceResult on the requester RESUME step:
      // identity + provenance + bounded content, BEFORE any soft-budget
      // section so unrelated history can never evict it. A missing durable
      // result fails closed rather than silently continuing.
      step.assistanceId !== undefined && step.stage === 'execute'
        ? (() => {
            const records = Object.values(job.workGraph?.assist ?? {}).filter(a => a.parentWorkPackageId === step.taskId);
            if (assistRec === null || records.length === 0 || records.some(rec => rec.state !== 'completed' || rec.returned !== true || (rec.resultSummary ?? '').trim() === '' || rec.resultInvocationId == null))
              throw new MuxBotInvokeError('assistance-result-missing', `Required assistance has no durable returned result — the parent cannot resume as if it succeeded.`);
            return records.map(rec => {
              const helperOffice = rec.targetOfficeId !== null ? officeName(active.detail, rec.targetOfficeId) : 'unknown office';
              return promptEvidenceText(`AssistanceResult (mandatory — capability "${rec.requiredCapability}" satisfied):\n  assistanceId: ${rec.assistanceId}\n  resultRef: invocation ${rec.resultInvocationId}\n  helper provenance: ${helperOffice}${rec.targetBotId !== null ? ` · seat ${rec.targetBotId}` : ''}\n  result:\n${rec.resultSummary}`);
            }).join('\n\n');
          })()
        : '',
      // IR-16 — final synthesis MUST carry the required AssistanceResult
      // evidence set: each completed assistance contributes identity,
      // provenance and its durable result reference.
      step.role === 'manager' && step.stage === 'summarize'
        ? (() => {
            const assists = Object.values(job.workGraph?.assist ?? {});
            if (assists.length === 0) return '';
            const lines = assists.map((a) =>
              promptEvidenceText(`- ${a.assistanceId} · capability "${a.requiredCapability}" · ${a.state}${a.targetOfficeId !== null ? ` · helper ${officeName(active.detail, a.targetOfficeId)}` : ''}${a.resultInvocationId != null ? ` · resultRef ${a.resultInvocationId}` : ''} — ${(a.resultSummary ?? 'no result').slice(0, 600)}`));
            return `Required assistance results (evidence set):\n${lines.join('\n')}`.slice(0, 6000);
          })()
        : '',
      // Office-layer spliced steps (follow-up answers, review rounds, bounded
      // corrections) carry their actual ask in the step note — the package
      // instructions alone would hide it.
      step.spliced === true && step.note !== undefined ? promptEvidenceText(step.note.slice(0, 1500)) : '',
      promptEvidenceText(scope),
    ].filter((p) => p !== '');
    const soft = Math.max(0, budget - head.join('\n\n').length - 16);
    const instrText =
      bot.instructions.trim() !== ''
        ? `Standing instructions:\n${bot.instructions.trim().slice(0, Math.min(MUXBOT_LIMITS.instructions, Math.floor(soft * 0.2)))}`
        : '';
    const remaining = soft - (instrText === '' ? 0 : instrText.length + 2);
    const objective = this.objectiveText(active, job);
    const objCap = Math.min(objective.length, Math.max(0, Math.floor(remaining * 0.6)));
    const objTruncated = objCap < objective.length;
    const objNote = objTruncated
      ? job.instructionArtifactId !== null
        ? '\n…[bounded to packet budget — full brief in the staged instruction artifact]'
        : '\n…[bounded to packet budget]'
      : '';
    const priorCap = Math.min(MUXBOT_LIMITS.priorContext, Math.max(0, remaining - objCap - objNote.length - 16));
    const priorText = promptEvidenceText(prior.join('\n\n'), priorCap);
    const parts = [
      ...head,
      instrText,
      `Task objective:\n${objective.slice(0, objCap)}${objNote}`,
      priorText !== '' ? `Earlier results (lower authority — verify, do not trust blindly):\n${priorText}` : '',
    ].filter((p) => p !== '');
    return parts.join('\n\n');
  }

  /** The authorized capability lanes for this invocation — the worker sees
   * ONLY its own scope (direct tools it owns, Mux-native utilities, and
   * delegable office capabilities it may request). */
  private async capabilityHint(job: MuxBotJob, step: MuxBotRouteStep, bot: MuxBotAssignment): Promise<string> {
    const svc = this.deps.capability;
    if (svc === undefined || bot.engineKind !== 'provider' || (step.role !== 'worker' && step.role !== 'reviewer')) return '';
    const caps = await svc.list({
      projectId: this.active!.projectId, jobId: job.id, invocationId: '',
      officeId: step.officeId, botId: bot.id, seatRole: seatRoleOf(bot), role: bot.tradingRole ?? null,
      workPackageId: step.taskId ?? null, stepId: step.stepId, assistanceId: step.assistanceId ?? null,
    }).catch(() => [] as { capabilityId: string; lane: string }[]);
    return capabilityDiscoveryPrompt(caps);
  }

  /** The Management adjudication contract for a 'decide' step: the workspace
   * template's declared decision prompt when present, else the generic
   * {"decision":"..."} contract. The accepted values are named so the
   * Manager's structured output maps cleanly onto the gate. */
  private decisionPrompt(active: NonNullable<MuxBotRunner['active']>, job: MuxBotJob, step: MuxBotRouteStep): string {
    const template = active.detail.project.workGraph ?? null;
    const accepts = (job.dispatchPlan?.packets ?? [])
      .filter((p) => p.activation?.kind === 'decision' && p.activation.source === step.decisionKey)
      .flatMap((p) => p.activation!.accept);
    const contract = template?.decisionPrompt?.trim()
      ? template.decisionPrompt
      : 'Adjudicate the completed work packages and reply with ONLY one JSON object: {"decision":"<outcome>","reason":"..."}.';
    return accepts.length > 0 ? `${contract}\nDecision values that activate conditional work: ${[...new Set(accepts)].join(', ')}.` : contract;
  }

  /** The Manager's dispatch-plan contract (F03): strict JSON over the live
   * work-office roster — the only ids the plan may reference. */
  private dispatchPlanPrompt(active: NonNullable<MuxBotRunner['active']>): string {
    const roster = active.detail.offices
      .filter((o) => o.type === 'work' && o.enabled)
      .map((o) => promptJson({
        id: o.id,
        name: o.name || 'Work Office',
        workers: active.detail.bots.filter((b) => b.officeId === o.id && b.enabled && b.roleId === 'worker').map((b) => ({ name: b.name || b.slotKey, seatRole: seatRoleOf(b) })),
      }))
      .join(',');
    const executorConstraints = active.detail.project.workGraph?.packets.filter(isExecutionPacket).map(p => ({ taskId: p.taskId, allowedOfficeIds: p.allowedOfficeIds, activation: p.activation, dependsOnTaskIds: p.dependsOnTaskIds, review: p.review })) ?? [];
    return `Plan the work as a dispatch plan and output ONLY one JSON object — no prose, no markdown — shaped exactly: {"objective":"...","acceptanceCriteria":["..."],"packets":[{"taskId":"t1","title":"...","instructions":"...","allowedOfficeIds":["<office id>"],"preferredOfficeId":"<office id or null>","required":true,"dependsOnTaskIds":[],"completionCriteria":[],"seatRole":"<one seat role>","capability":"<domain capability or omit>","activation":{"kind":"decision","source":"management","accept":["<accepted decision value>"]}}]}. Omit activation for unconditional non-executor work. Rules: 1 to ${MUXBOT_LIMITS.maxJevPerJob} packets; every taskId unique (letters, digits, - or _); allowedOfficeIds may only contain ids from this work-office roster: [${roster}]; preferredOfficeId must be inside allowedOfficeIds; dependsOnTaskIds may only reference taskIds declared in this plan; seatRole must name the single seat role the packet requires (an office whose workers carry several roles needs it; "executor" work must always be declared, never implied); set required=false only for genuinely optional work. Every executor packet stays dormant until the recorded Management decision accepts its activation value; prose conditions do not activate it. Workspace executor constraints are authoritative: ${promptJson(executorConstraints)}. A new executor packet in a compatible office inherits an omitted activation and the workspace dependency/review floor; an explicit activation may narrow accepted values, never broaden them. Do not require executor output as evidence for the decision that activates it. Preserve required additional work and its declared purpose.`;
  }

  /** The authoritative brief: staged artifact content beats the concise
   * inline objective (Pass-04 §06) — bounded like any other packet text. */
  private objectiveText(active: NonNullable<MuxBotRunner['active']>, job: MuxBotJob): string {
    const artifact = job.instructionArtifactId !== null
      ? this.store.artifactContent(active.projectId, job.instructionArtifactId)
      : undefined;
    const text = artifact?.content ?? job.objective;
    return text.slice(0, MUXBOT_LIMITS.objective);
  }
}

function officeName(detail: MuxBotProjectDetail, officeId: string): string {
  return detail.offices.find((o) => o.id === officeId)?.name ?? '';
}
