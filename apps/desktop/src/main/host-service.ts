// HostService: owns the official Muse host process via the official SDK.
// Spawns hidden, explicit argv, controlled env/HOME, capability snapshot,
// exit classification, explicit bounded recovery. Sessions and turns route
// exclusively through the official host: there is no model-API path
// anywhere in this file.
//
// Connection discipline: the service builds ONE `MuseClient` around ONE
// connection it also keeps for queries/commands (`model/list`,
// `session/setModel`, `session/setApprovalMode`). The connection's
// notification slot belongs to the client's event router (single-slot by
// SDK construction) — notification facts (token usage, context, model and
// approval changes) are read from each session's fold, never by stealing
// the handler.

import {conversationOperation,finalConversationDispatch,acknowledgeConversationDispatch} from './conversation-operation.js';
import { randomUUID } from 'node:crypto';
import {MuseIdleClock, type MuseSleepMinutes} from './muse-idle-clock.js';
import {MuseTurnInterrupted} from './muse-interrupted.js';
import { MuseUsageObserver, supportsSubscriptionUsage, type SubscriptionUsage } from './muse-usage.js';
import { MetaReplayIncompatible, isMetaReplayIncompatible, metaResumeInput, type MetaResumeRecovery } from './meta-resume.js';
import { ToolPresentation } from './providers/tool-presentation.js';
import type { CompletedAgentItem } from './providers/final-result.js';
import {PresentationGuidance} from './rich-output-hint.js';
import {museReasoning,museCatalogReasoning} from './providers/reasoning.js';
import {resolveReasoning,type ReasoningSelection,type ReasoningReceipt} from '@muse-code-desktop/shared-contracts';
import {
  isLaunchFailure, MspError, MuseClient, MuseHostDiedError, readSessionDurability, spawnMspConnection,
  type Connection, type Session, type SpawnedMspConnection, type Turn,
} from '@muse-code/sdk';
import type { TurnParts } from './turn-input.js';
import { checkMuseRuntimeCompat, CapabilityMap, type CompatVerdict } from '@muse-code-desktop/msp-client';
import { classifyHostExit, type HostExitKind } from '@muse-code-desktop/runtime-manager';
import type {
  ApprovalChoiceView, ApprovalPrompt, ContextReading, ModelCatalogReport, ModelView, PermissionReport,
  ProductPermission, SessionUsageReport, TokenTotals,
} from '@muse-code-desktop/shared-contracts';

export interface HostStatus {
  readonly state: 'stopped' | 'starting' | 'ready' | 'degraded' | 'failed';
  readonly museVersion?: string;
  readonly fingerprint?: string;
  readonly compat?: CompatVerdict;
  readonly exitKind?: HostExitKind;
  readonly diagnosticsCode?: string;
  readonly processExit?: {readonly code:number|null;readonly signal:string|null};
}

export interface SpawnConfig {
  /** Explicit native muse executable. Never a command string. */
  readonly exe: string;
  readonly args: readonly string[];
  /**
   * HOME for the host environment. Leave empty to inherit the user's
   * profile (preserves the official `muse login` identity).
   */
  readonly museHome: string;
  readonly workspace: string;
  /**
   * Reserved and always undefined on the native backend: sessions receive
   * canonical Windows paths directly, with no distro mapping.
   */
  readonly distro?: string;
}

/** Host environment: only when the config names an app-owned root do we
 * repoint the runtime's config/data resolution (HOME + XDG roots +
 * USERPROFILE so a Windows-native binary resolves the same root no matter
 * which lookup it prefers). Proven live: `settings.run.toolset` under
 * $XDG_CONFIG_HOME/muse narrows the native tool catalog host-wide. */
function hostEnv(museHome: string): NodeJS.ProcessEnv {
  if (!museHome) return { ...process.env };
  return {
    ...process.env,
    HOME: museHome,
    USERPROFILE: museHome,
    XDG_CONFIG_HOME: `${museHome}/.config`,
    XDG_DATA_HOME: `${museHome}/.local/share`,
  };
}

export interface TurnResult {
  /** Assistant text accumulated from official item/delta frames. */
  readonly text: string;
  readonly turnId: string;
  readonly stopped: boolean;
  /** Official completed-item objects; display deltas are not final results. */
  readonly nativeSessionId?: string;
  readonly completedAgentItems?: readonly CompletedAgentItem[];
}

export interface OpenedSession {
  /** Renderer-side handle for subsequent turn calls. */
  readonly id: string;
  /** Official host session ID (proves a real session was created). */
  readonly hostSessionId: string;
}

/**
 * One session-scoped MCP server (live-schema `SessionMcpServerConfig`).
 * Shapes mirror `muse schema` output exactly: stdio needs command,
 * streamableHttp needs url; mode defaults to required server-side.
 */
/**
 * Session-scoped Eco MCP binding for a canonical Windows project root
 * (live-schema `session/start` `config.mcpServers`). The server is the
 * bundled Eco MCP child (`process.execPath` + script, running as plain
 * Node outside Electron via ELECTRON_RUN_AS_NODE), confined to the
 * project root. Shared by every Muse session creator (legacy session:new
 * and provider-owned alike) so Eco binds uniformly at session creation.
 */
export function ecoSessionMcpServers(
  projectRoot: string,
  serverScript: string,
  opts?: {
    readonly conversationId?: string;
    readonly approvalMode?: 'ask' | 'auto' | 'full' | 'readonly';
    /**
     * Canonical eco_* tool names the session-open policy resolved (subset
     * only; serialized as MUXCODE_ECO_TOOL_ALLOWLIST). Absent/empty => the
     * server registers its full canonical set, identical to not passing it.
     */
    readonly toolAllowlist?: readonly string[];
    /**
     * Generic connector-discovery surface (plugin_* / local_tool_*).
     * 'none' omits it entirely — Personal sessions broker connectors via
     * per-bot host grants, never raw MCP discovery. Absent => 'all'
     * (unchanged coding-session behavior).
     */
    readonly connectorTools?: 'all' | 'none';
    readonly lease?: import('./eco-revocation.js').EcoLease;
  },
): Record<string, SessionMcpServerConfig> {
  return {
    'muxcode-eco': {
      transport: 'stdio',
      command: process.execPath,
      args: [serverScript],
      env: {
        ELECTRON_RUN_AS_NODE: '1',
        MUXCODE_ECO_PROJECT_ROOT: projectRoot,
        ...(opts?.lease ? {MUXCODE_ECO_LEASE_ENDPOINT:opts.lease.endpoint,MUXCODE_ECO_LEASE_TOKEN:opts.lease.token}:{}),
        ...(opts?.conversationId !== undefined && opts.conversationId !== ''
          ? { MUXCODE_ECO_CONVERSATION_ID: opts.conversationId }
          : {}),
        ...(opts?.approvalMode !== undefined ? { MUXCODE_ECO_APPROVAL_MODE: opts.approvalMode } : {}),
        ...(opts?.toolAllowlist !== undefined && opts.toolAllowlist.length > 0
          ? { MUXCODE_ECO_TOOL_ALLOWLIST: opts.toolAllowlist.join(',') }
          : {}),
        ...(opts?.connectorTools === 'none' ? { MUXCODE_ECO_CONNECTOR_TOOLS: 'none' } : {}),
      },
      mode: 'required',
    },
  };
}

/**
 * One session-scoped MCP server (live-schema `SessionMcpServerConfig`).
 * Shapes mirror `muse schema` output exactly: stdio needs command,
 * streamableHttp needs url; mode defaults to required server-side.
 */
export interface SessionMcpServerConfig {
  readonly transport: 'stdio' | 'streamableHttp';
  readonly command?: string;
  readonly args?: readonly string[];
  readonly env?: Record<string, string>;
  readonly framing?: 'auto' | 'contentLength' | 'lineDelimitedJson';
  readonly mode?: 'required' | 'optional';
  readonly url?: string;
}

export interface ApprovalSink {
  readonly requested: (sessionId: string, approval: ApprovalPrompt) => void;
  readonly resolved: (sessionId: string, approvalId: string, choiceId: string) => void;
}

interface PendingApproval {
  /** Local handle that most recently presented the stage (event attribution). */
  sessionId: string;
  /** Durable host session owning the approval — the decide/listPending route. */
  hostSessionId: string;
  /** Current stage token; the `approval/decide` race guard on the wire. */
  requirementId: { readonly approvalId: string; readonly sourceIndex: number } | null;
  /** Last-presented renderer prompt; re-emitted on stage advance. */
  prompt: ApprovalPrompt;
  /** Per-stage user-decision timeout. */
  timer: NodeJS.Timeout;
  /** A decide command is in flight for the current stage. */
  deciding: boolean;
  /** Last decide was accepted nonterminal; the host owes the next stage. */
  awaitingAdvance: boolean;
  /** Choice sent on the last accepted stage — projected on final resolution. */
  lastChoiceId: string | null;
}

/** Pending approvals wait for the user; after 10 minutes the host's deny
 * choice wins (a wedged session is worse than a denied tool call). */
const APPROVAL_DECISION_TIMEOUT_MS = 10 * 60_000;

const APP_VERSION = '0.1.0';

/**
 * Reduce a host/SDK rejection to a short single-line cause token for staged
 * errors. Bounded (no dumps), single-line (no log injection); the IPC layer
 * redacts secrets on top.
 */
function boundCause(raw: string): string {
  const flat = raw.replace(/[\r\n\t]+/g, ' ').trim();
  return flat.length > 160 ? flat.slice(0, 160) + '…' : flat;
}

function sessionOpenCause(err: unknown): string {
  const raw = err instanceof Error ? `${err.name}: ${err.message}` : String(err);
  return boundCause(raw);
}
const INTERRUPTED_WORK_PENDING='HOST_INTERRUPTED_WORK_PENDING: Stop and disconnect in Connections, then Reconnect. History and draft are retained.';

function isRecord(v: unknown): v is Record<string, unknown> {
  return typeof v === 'object' && v !== null;
}

/** Stage token identity: approvalId + sourceIndex, per the wire contract. */
function parseRequirementId(
  raw: unknown,
): { readonly approvalId: string; readonly sourceIndex: number } | null {
  if (!isRecord(raw) || typeof raw.approvalId !== 'string' || typeof raw.sourceIndex !== 'number') return null;
  return { approvalId: raw.approvalId, sourceIndex: raw.sourceIndex };
}

function sameRequirement(
  a: { readonly approvalId: string; readonly sourceIndex: number } | null,
  b: { readonly approvalId: string; readonly sourceIndex: number } | null,
): boolean {
  return a === b || (a !== null && b !== null && a.approvalId === b.approvalId && a.sourceIndex === b.sourceIndex);
}

function parseStageChoices(raw: unknown): ApprovalChoiceView[] {
  if (!Array.isArray(raw)) return [];
  const out: ApprovalChoiceView[] = [];
  for (const c of raw) {
    if (!isRecord(c) || typeof c.choiceId !== 'string') continue;
    out.push({
      choiceId: c.choiceId,
      label: typeof c.label === 'string' ? c.label : c.choiceId,
      decision: typeof c.decision === 'string' ? c.decision : '',
      scope: typeof c.scope === 'string' ? c.scope : '',
      ...(typeof c.rulePreview === 'string' ? { rulePreview: c.rulePreview } : {}),
    });
  }
  return out;
}

function num(v: unknown): number | null {
  return typeof v === 'number' && Number.isFinite(v) && v >= 0 ? v : null;
}

/** Product permission labels onto verified wire modes (select, never create). */
export const PERMISSION_TO_WIRE_MODE = {
  'ask': 'onRequest',
  'scoped-auto': 'promptUnmatched',
  'full': 'allowAll',
} as const;

interface ParkedMuseSession {
  hostSessionId: string; generation: string; lastTurn: TokenTotals | null;
  requestedPermission: ProductPermission | null; permission: PermissionReport;
  usage: SessionUsageReport; workspace: string; modelId: string | null; providerId: string | null;
  recovery?: MetaResumeRecovery;
}
export class HostService {
  private autoState: 'active'|'suspending'|'suspended'|'waking'|'error' = 'active';
  private autoEpoch = 0;
  private startAttempt = 0;
  private startOwner:number|null=null;
  private autoDisposed = false;
  private autoTransition: Promise<void> | null = null;
  private autoConfig: SpawnConfig | null = null;
  private autoAllowed = (): boolean => false;
  private autoBusy = (): boolean => false;
  private readonly parked = new Map<string, ParkedMuseSession>();
  private readonly catalogs = new Map<string, ModelCatalogReport>();
  private readonly idleClock = new MuseIdleClock(() => this.canAutoSleep(), () => this.suspend());
  transportState(): 'active'|'suspending'|'suspended'|'waking'|'error' { return this.autoState; }
  configureAutoSleep(minutes: MuseSleepMinutes, allowed?:()=>boolean, busy?:()=>boolean): void {
    if (allowed) this.autoAllowed = allowed; if (busy) this.autoBusy = busy;
    this.idleClock.configure(minutes);
  }
  withLiveHost<T>(work:()=>Promise<T>):Promise<T>{return this.tracked(work);}
  idleActivity(): void { this.idleClock.activity(); }
  recheckIdle(): void { this.idleClock.recheck(); }
  disposeAutoSleep(): void { this.autoDisposed=true;this.idleClock.dispose(); this.autoEpoch++; }
  startEpoch():number{return this.autoEpoch;}
  invalidatePendingStarts():void{this.startAttempt++;this.autoEpoch++;this.idleClock.cancel();}
  private finishCancelledStart(attempt:number):void{
    if(this.startOwner===attempt&&this.status.state==='starting'&&this.connection===null){this.startOwner=null;this.setStatus({state:'stopped'});}
  }
  private autoStatus(state: typeof this.autoState): void { this.autoState = state; this.setStatus(this.status); }
  private canAutoSleep(): boolean {
    if (this.autoDisposed || this.autoState !== 'active' || this.autoTransition || !this.autoAllowed() || this.autoBusy()
      || this.status.state !== 'ready' || this.hasWork() || !this.spawned || !this.lastConfig || this.sessions.size > 128) return false;
    if (readSessionDurability(this.spawned.initializeResult).kind !== 'durable' || !this.sessionViewsQuiescent()) return false;
    for (const [id, entry] of this.sessions) {
      const meta = entry.session.opening?.result.session;
      if (!meta?.path || !meta.workspaceRoot || !this.permissionState(id).effectiveMode) return false;
    }
    return true;
  }
  private suspend(): Promise<void> {
    if (!this.canAutoSleep()) return Promise.resolve();
    const epoch = this.autoEpoch;
    this.autoConfig = this.lastConfig;
    for (const [id, entry] of this.sessions) {
      const meta = entry.session.opening!.result.session;
      this.parked.set(id, {hostSessionId:entry.hostSessionId, generation:this.nativeSessionIdentity(id).sessionGeneration,
        lastTurn:entry.lastTurn, requestedPermission:entry.requestedPermission, permission:this.permissionState(id),
        usage:this.sessionUsage(id), workspace:meta.workspaceRoot!, providerId:meta.providerId,
        modelId:(this.foldFamily(id,'session/modelChanged')?.modelId as string|undefined) ?? meta.modelId,
        recovery:this.resumeRecovery.get(id)});
    }
    // The phase/fence are installed synchronously with the final predicate.
    this.autoState = 'suspending'; this.idleClock.cancel();
    const close = this.closeOwned();
    const work = close.then(() => { if (epoch === this.autoEpoch) this.autoStatus('suspended'); }, error => {
      if (epoch === this.autoEpoch) this.autoStatus('error'); throw error;
    });
    this.autoTransition = work;
    void work.finally(() => { if(this.autoTransition === work) this.autoTransition = null; }).catch(()=>undefined);
    this.setStatus(this.status); return work;
  }
  /** Demand only: render/focus/usage projection never calls this method. */
  async awake(): Promise<void> {
    if(this.autoDisposed)throw Error('MUSE_WAKE_CANCELLED');
    this.idleClock.activity();
    if (this.autoState === 'active') return;
    if (!this.autoAllowed()) throw Error('MUSE_WAKE_CANCELLED');
    if (this.autoState === 'suspending') await this.autoTransition;
    if (this.autoState === 'waking') { await this.autoTransition; return; }
    if (!this.autoAllowed() || !this.autoConfig) throw Error('MUSE_WAKE_CANCELLED');
    const epoch = this.autoEpoch, config = this.autoConfig;
    const valid = () => { if(epoch !== this.autoEpoch || !this.autoAllowed()) throw Error('MUSE_WAKE_CANCELLED'); };
    this.autoState = 'waking';
    const work = (async () => {
      try {
        valid(); const status = await this.start(config, true); valid();
        if (status.state !== 'ready') throw Error('MUSE_WAKE_FAILED');
        for (const [id, saved] of this.parked) {
          valid(); const session = await this.client!.resumeSession({sessionId:saved.hostSessionId}); valid();
          const meta = session.opening?.result.session;
          if (session.sessionId !== saved.hostSessionId || meta?.workspaceRoot !== saved.workspace
            || meta.providerId !== saved.providerId || meta.modelId !== saved.modelId
            || meta.approvalMode?.mode !== saved.permission.effectiveMode) throw Error('MUSE_RESTORE_CONTEXT_MISMATCH');
          this.adoptSession(session,id);
          const entry = this.sessions.get(id)!; entry.lastTurn = saved.lastTurn; entry.requestedPermission = saved.requestedPermission;
          if(saved.recovery) this.resumeRecovery.set(id,saved.recovery);
          // Same durable authority, verified above; old SDK ingress remains fenced by object identity.
          this.nativeSessionGenerations.set(session,saved.generation);
          await this.refreshSessionApprovalsCore(id, true); valid();
        }
        if (!this.sessionViewsQuiescent()) throw Error('MUSE_RESTORE_UNSETTLED');
        // Refresh model and subscription facts on this transport, without a model request.
        await this.modelCatalogCore(); valid();
        if(this.subscriptionUsageAvailable()) await this.usageObserver.read(); valid();
        this.parked.clear(); this.autoConfig = null; this.autoStatus('active');
      } catch(error) {
        await this.closeOwned().catch(()=>undefined);
        if(epoch === this.autoEpoch) this.autoStatus('error');
        throw error;
      }
    })();
    this.autoTransition = work; this.setStatus(this.status);
    try { await work; } finally { if(this.autoTransition === work) this.autoTransition = null; this.idleClock.activity(); }
  }

  private readonly presentation = new PresentationGuidance();
  private client: MuseClient | null = null;
  private connection: Connection | null = null;
  private readonly usageListeners = new Set<(usage: SubscriptionUsage) => void>();
  private readonly usageObserver = new MuseUsageObserver(usage => {
    for (const fn of this.usageListeners) { try { fn(usage); } catch { /* Observer isolation. */ } }
  });
  onSubscriptionUsage(fn: (usage: SubscriptionUsage) => void): () => void {
    this.usageListeners.add(fn); return () => this.usageListeners.delete(fn);
  }
  clearSubscriptionUsage(): void { this.usageObserver.clear(); }
  subscriptionUsageAvailable(): boolean { return supportsSubscriptionUsage(this.status.fingerprint); }
  async subscriptionUsage(): Promise<SubscriptionUsage | undefined> {
    return this.operation(async () => {
      this.requireConnection();
      if (!this.subscriptionUsageAvailable()) throw new Error('SUBSCRIPTION_USAGE_NOT_EXPOSED');
      return this.usageObserver.read();
    });
  }
  private spawned: SpawnedMspConnection | null = null;
  private pendingHandshake: {attempt:number; handshake:ReturnType<typeof spawnMspConnection>} | null = null;
  private status: HostStatus = { state: 'stopped' };
  private lastConfig: SpawnConfig | null = null;
  private skillsChanging=false;
  private skillChangeStatus:HostStatus|null=null;
  private operations=0;
  private stopping: Promise<void> | null = null;
  private readonly hostTurns=new Set<symbol>();
  private readonly sessionTurnLeases=new Map<string,symbol>();
  private readonly startingTurns=new Map<string,{stopped:boolean}>();
  private readonly permissionChanges=new Set<string>();
  private readonly activitySinks=new Map<string,{turnId:string;emit:(a:import('@muse-code-desktop/shared-contracts').ToolActivity)=>void}>();
  private readonly reviewing=new Map<string,{localId:string;turnId:string;approvalId:string}>();
  private readonly earlyReviews=new Map<string,{sessionId:string;turnId:string;approvalId:string}[]>();
  private readonly resumeRecovery = new Map<string, MetaResumeRecovery>();
  private readonly recoveryStops = new Map<string, { stopped: boolean }>();
  private readonly wakingSends = new Map<string, { stopped: boolean }>();
  private readonly sessions = new Map<string, {
    session: Session; hostSessionId: string; lastTurn: TokenTotals | null;
    requestedPermission: ProductPermission | null;
  }>();
  private readonly nativeSessionGenerations=new WeakMap<object,string>();
  /** MAIN-only identity of the actual SDK session object, including resume/replacement. */
  nativeSessionIdentity(sessionId:string){const saved=this.parked.get(sessionId);if(saved)return{runtimeSessionId:saved.hostSessionId,sessionGeneration:saved.generation};const entry=this.sessions.get(sessionId);if(!entry)throw Error('HOST_UNKNOWN_SESSION');let sessionGeneration=this.nativeSessionGenerations.get(entry.session);if(!sessionGeneration){sessionGeneration=randomUUID();this.nativeSessionGenerations.set(entry.session,sessionGeneration);}return{runtimeSessionId:entry.hostSessionId,sessionGeneration};}
  private readonly stoppedTurns = new Set<string>();
  private readonly inFlight = new Map<string, string>();
  private readonly pendingApprovals = new Map<string, PendingApproval>();
  /** Exact native work observed on our lost transport; never a replay grant. */
  private readonly interruptedNativeTurns = new Map<string, Set<string>>();
  private readonly loadedInterruptedSessions = new Map<string, {connection:Connection; token:symbol}>();
  private approvalSink: ApprovalSink | null = null;

  getStatus(): HostStatus {
    return this.skillChangeStatus??this.status;
  }
  hasWork():boolean{
    for(const [id,owner] of this.loadedInterruptedSessions)if(owner.connection!==this.connection)this.loadedInterruptedSessions.delete(id);
    return this.hasLocalWork()||(this.status.state==='ready'&&this.loadedInterruptedSessions.size>0);
  }
  private hasLocalWork():boolean{return this.status.state==='starting'||this.stopping!==null||this.skillsChanging||this.operations>0||this.hostTurns.size>0||this.sessionTurnLeases.size>0||this.startingTurns.size>0||this.recoveryStops.size>0||this.permissionChanges.size>0||this.inFlight.size>0||this.pendingApprovals.size>0||this.reviewing.size>0||this.earlyReviews.size>0;}
  /** Explicit Stop and disconnect only: the failed resume never adopted this
   * work, so there is no local turn to stop. Graceful SDK close drains the
   * loaded interrupted native session without deciding its approval. */
  async stopUnadoptedInterruptedWork():Promise<void>{
    if(![...this.loadedInterruptedSessions.values()].some(o=>o.connection===this.connection)||this.hasLocalWork()||!this.sessionViewsQuiescent())return;
    await this.stop();
  }
  /** Cancel only the handshake captured here; never a subsequently ready host. */
  async cancelPendingStart():Promise<void>{
    const pending=this.pendingHandshake,owner=this.startOwner;
    if(this.status.state!=='starting'&&!pending)return;
    this.invalidatePendingStarts();
    if(owner!==null)this.finishCancelledStart(owner);
    await pending?.handshake.close();
  }
  private async tracked<T>(work:()=>Promise<T>):Promise<T>{if(this.stopping&&this.autoState==='active')throw new Error('HOST_NOT_READY');this.operations++;this.idleClock.cancel();try{await this.awake();return await work();}finally{this.operations--;this.idleClock.activity();}}
  private async operation<T>(work:()=>Promise<T>):Promise<T>{if(this.skillsChanging)throw new Error('HOST_BUSY: Meta Skills are being refreshed.');return this.tracked(work);}
  /** Only explicit disconnected-provider teardown uses this boundary. Live
   * session/usage subscriptions on a connected provider are not idle proof.
   * The predicate and stop fence run in one JS turn, before any await. */
  async stopIfIdle(): Promise<boolean> {
    if(this.autoState!=='active'){await this.stop();return true;}
    if (this.stopping) { await this.stopping; return true; }
    if (this.hasWork() || !this.sessionViewsQuiescent()) return false;
    await this.stop();
    return true;
  }
  private sessionViewsQuiescent(): boolean {
    // A resumed native turn/queue need not have a local send lease. Check
    // the SDK's metadata as well; unavailable/incomplete views defer close.
    // Opening facts are deliberately conservative: a formerly busy resume
    // remains retained rather than guessing that a missing frame settled it.
    for (const { session } of this.sessions.values()) {
      try {
        const opening = session.opening;
        const fold = session.fold;
        const terminal=(id:string|null|undefined):boolean=>{if(!id)return false;const turn=fold.turn(id);return turn?.state==='settled' && typeof turn.terminal==='string' && ['completed','failed','cancelled'].includes(turn.terminal);};
        if (!opening || (opening.result.session.status !== 'idle' && !terminal(opening.result.session.activeTurnId)) || (opening.result.session.activeTurnId !== null && !terminal(opening.result.session.activeTurnId))
          || (opening.result.session.attention?.length ?? 0) > 0 || session.pending.size !== 0
          || !fold.current || fold.pendingGap !== undefined || fold.activeTurnId !== undefined
          || fold.pendingApprovals().length > 0 || fold.pendingUserInputs().length > 0
          || fold.turns().some(turn => turn.state === 'running')
          || fold.items.ephemeralSessionDiscarded
          || fold.items.list().some(item => item.status === 'inProgress' || fold.items.isTerminalUnknown(item.itemId))) return false;
        if (opening.verb === 'session/resume') {
          const result = opening.result;
          if (result.pendingRequests.length > 0 || !['inline','snapshot','anchoredSnapshot'].includes(result.history.mode)
            || (result.history.mode === 'inline' && !Array.isArray(result.history.items))
            || result.history.items?.some(item => item.status === 'inProgress')) return false;
          const state = result.history.snapshot?.state;
          if (state && (state.activeTurn !== null || state.queuedTurns.length > 0
            || state.pendingApprovals.length > 0 || state.pendingUserInputs.length > 0
            || state.items.some(item => item.status === 'inProgress'))) return false;
          if (result.history.mode !== 'inline' && !state) return false;
        }
      } catch { return false; }
    }
    return true;
  }
  /** Muse 1.0.3 caches Skills for the host lifetime. Change them only while
   * idle, then replace this same owned host and resume durable local handles. */
  async changeSkills(mutate:()=>Promise<void>):Promise<void>{
    if(this.autoState!=='active')await this.awake();
    if(this.hasWork())throw new Error('HOST_BUSY: Finish active work before changing Meta Skills.');
    const config=this.lastConfig;if(!config||!this.spawned||this.status.state!=='ready')throw new Error('HOST_NOT_READY');
    if(this.sessions.size&&readSessionDurability(this.spawned.initializeResult).kind!=='durable')throw new Error('HOST_EPHEMERAL: Close memory-only sessions before changing Meta Skills.');
    const retained=[...this.sessions.entries()];this.skillChangeStatus=this.status;this.skillsChanging=true;
    let mutationError:unknown;
    try{
      try{await mutate();}catch(error){mutationError=error;}
      // Never start a replacement if orderly close cannot be confirmed.
      await this.stop();const status=await this.start(config);if(status.state!=='ready')throw new Error('HOST_SKILLS_REFRESH_FAILED');
      for(const [id,entry] of retained){const session=await this.client!.resumeSession({sessionId:entry.hostSessionId});this.adoptSession(session,id);const restored=this.sessions.get(id)!;restored.lastTurn=entry.lastTurn;restored.requestedPermission=entry.requestedPermission;}
      if(mutationError)throw mutationError;
    }catch(error){if(!mutationError||error!==mutationError)await this.stop().catch(()=>undefined);throw error;}
    finally{this.skillsChanging=false;this.skillChangeStatus=null;this.idleClock.activity();this.setStatus(this.status);}
  }
  stopOwnedWork():void{for(const sessionId of new Set([...this.inFlight.keys(),...this.wakingSends.keys(),...this.startingTurns.keys()]))this.stopTurn(sessionId);}

  /**
   * Readiness observers (MUX-04 connected-provider repair): Meta provider
   * readiness conjoins host state with auth proof, so every host
   * transition must fan out to the provider layer. Observer isolation
   * matches AuthService.onChange.
   */
  private readonly statusListeners = new Set<() => void>();

  onStatusChange(fn: () => void): () => void {
    this.statusListeners.add(fn);
    return () => this.statusListeners.delete(fn);
  }

  private setStatus(next: HostStatus): void {
    this.status = next;
    this.idleClock.recheck();
    for (const fn of this.statusListeners) {
      try {
        fn();
      } catch {
        /* Observer isolation. */
      }
    }
  }

  /** Last successful spawn config (drives login/logout on the same target). */
  getSpawnConfig(): SpawnConfig | null {
    return this.lastConfig;
  }

  /** Distro the ready host runs in (absent unless start() named one). */
  getDistro(): string | null {
    return this.lastConfig?.distro ?? null;
  }

  setApprovalSink(sink: ApprovalSink | null): void {
    this.approvalSink = sink;
  }

  async start(config: SpawnConfig, restoring = false, expectedEpoch=this.autoEpoch): Promise<HostStatus> {
    if(this.autoDisposed||expectedEpoch!==this.autoEpoch)return this.status;
    if(!restoring && this.autoState !== 'active'){await this.awake();return this.status;}
    const attempt=++this.startAttempt;
    const valid=()=>!this.autoDisposed&&expectedEpoch===this.autoEpoch&&attempt===this.startAttempt;
    if(!valid())return this.status;
    await this.closeOwned().catch(() => undefined);
    if(!valid())return this.status;
    this.startOwner=attempt;
    this.setStatus({ state: 'starting' });
    if(!valid()){this.finishCancelledStart(attempt);return this.status;}
    // The SDK spawns the native serve host with shell:false and explicit
    // argv (no shell, no PowerShell string); stdio stays piped so the
    // window is never shown for the child.
    const handshake = spawnMspConnection({
      command: config.exe,
      args: [...config.args],
      cwd: config.workspace,
      env: hostEnv(config.museHome),
    });
    const pending={attempt,handshake};this.pendingHandshake=pending;
    let spawned: SpawnedMspConnection;
    try {
      spawned = await handshake.initialize({
        clientInfo: { name: 'muse_code_desktop', version: APP_VERSION },
        // Official capability request (live-schema CapabilityName):
        // `sessionMcp` lets session/start carry per-session MCP servers
        // (the Eco tool path). Unknown names are simply not granted, so
        // this is safe against hosts that predate the capability.
        capabilities: { requestedCapabilities: ['sessionMcp'] },
      });
      if(!valid()){await spawned.close().catch(()=>undefined);this.finishCancelledStart(attempt);return this.status;}
    } catch (err) {
      if(!valid()){await handshake.close().catch(()=>undefined);this.finishCancelledStart(attempt);return this.status;}
      // Spawn refusal (no process) vs early exit (process died before the
      // handshake): read off the owned child, never guessed.
      let code: string;
      try {
        const pid = (handshake.child as { pid?: unknown }).pid;
        code = pid === undefined ? 'HOST_SPAWN_FAILED' : 'HOST_EARLY_EXIT';
      } catch {
        code = 'HOST_SPAWN_FAILED';
      }
      this.setStatus({
        state: 'failed',
        exitKind: classifyHostExit(1, null),
        diagnosticsCode: code,
      });
      void err;
      try {
        await handshake.close();
      } catch {
        // Already gone — the failed status above is what matters.
      }
      return this.status;
    } finally {
      if(this.pendingHandshake===pending)this.pendingHandshake=null;
    }
    try {
      const r = spawned.initializeResult;
      const compat = checkMuseRuntimeCompat(r.schema?.fingerprint, r.schema?.version, r.serverInfo?.version);
      if (compat.kind === 'blocked') { await spawned.close(); if(!valid()){this.finishCancelledStart(attempt);return this.status;} this.setStatus({state:'failed',museVersion:r.serverInfo?.version,fingerprint:r.schema?.fingerprint,compat,diagnosticsCode:'COMPAT_BLOCKED'}); return this.status; }
      const durability = readSessionDurability(r);
      this.spawned = spawned;
      this.connection = spawned.connection;
      this.observeConnectionExit(spawned.connection,spawned.exited);
      // The SDK answers no server-initiated requests; `approval/request` is
      // the host's stage presentation (re-issued on subscribe, and the way a
      // nonterminal decide's next stage can arrive). Acknowledge it here —
      // the decision itself always travels as an `approval/decide` command.
      const ownedConnection=this.connection;
      this.connection.onServerRequest(async (request) => {
        if(this.autoDisposed||this.connection!==ownedConnection||this.status.state!=='ready'||this.stopping)return {};
        return this.onHostServerRequest(request);
      });
      this.client = new MuseClient(this.usageObserver.attach(spawned.connection), { durability, host: spawned });
      this.startOwner=null;
      this.setStatus({
        state: 'ready',
        museVersion: r.serverInfo?.version,
        fingerprint: r.schema?.fingerprint,
        compat,
        diagnosticsCode: undefined,
      });
      void new CapabilityMap(r.grantedCapabilities ?? []);
      if (this.status.state === 'ready') {this.lastConfig = config;this.idleClock.activity();}
      return this.status;
    } catch (err) {
      // Handshake answered but unusable (schema/durability refusal):
      // distinct from spawn/early-exit so diagnostics can tell them apart.
      try {
        await spawned.close();
      } catch {
        // Already gone — the failed status below is what matters.
      }
      if(!valid()){this.finishCancelledStart(attempt);return this.status;}
      this.spawned = null;
      this.usageObserver.detach();
      this.connection = null;
      this.client = null;
      this.setStatus({
        state: 'failed',
        exitKind: classifyHostExit(1, null),
        diagnosticsCode: 'HOST_EARLY_EXIT',
      });
      void err;
      return this.status;
    }
  }

  /**
   * Open an official session rooted at the chosen project. `workspaceRoot`
   * MUST already be a host-native absolute path (the IPC layer canonicalizes
   * the Windows project folder first) — the host rejects anything else,
   * and that rejection is staged, never swallowed.
   */
  async openSession(workspaceRoot: string): Promise<OpenedSession> {
    return this.operation(()=>this.openSessionCore(workspaceRoot));
  }
  private async openSessionCore(workspaceRoot: string): Promise<OpenedSession> {
    const client = this.requireClient();
    let session: Session;
    try {
      session = await client.startSession({ workspaceRoot, approvalMode: 'onRequest' });
    } catch (err) {
      throw new Error(`SESSION_OPEN_FAILED:${sessionOpenCause(err)}`);
    }
    return this.adoptSession(session);
  }

  /**
   * Open an official session with per-session MCP servers (live-schema
   * `session/start` `config.mcpServers` — the official Eco tool path).
   *
   * The pinned `@muse-code/sdk` facade withholds `config`, so this uses the
   * same package's official wire layer (`connection.command`) with the
   * live-schema shape — never a private protocol — then attaches the
   * facade `Session` via `resumeSession` on the durable host. Every later
   * turn, approval, cancel, model, usage, and telemetry flow is the
   * unchanged facade path.
   */
  async openSessionWithMcp(
    workspaceRoot: string,
    mcpServers: Record<string, SessionMcpServerConfig>,
  ): Promise<OpenedSession> {
    return this.operation(() => this.openSessionWithMcpCore(workspaceRoot, mcpServers));
  }
  private async openSessionWithMcpCore(
    workspaceRoot: string,
    mcpServers: Record<string, SessionMcpServerConfig>,
  ): Promise<OpenedSession> {
    const client = this.requireClient();
    const connection = this.requireConnection();
    let raw: Record<string, unknown>;
    try {
      raw = await connection.command('session/start', {
        workspaceRoot,
        approvalMode: 'onRequest',
        config: { mcpServers },
      });
    } catch (err) {
      throw new Error(`SESSION_OPEN_FAILED:${sessionOpenCause(err)}`);
    }
    const sessionId = isRecord(raw.session) && typeof raw.session.sessionId === 'string'
      ? (raw.session.sessionId as string)
      : null;
    if (!sessionId) throw new Error('SESSION_OPEN_FAILED:wire session/start returned no session id');
    let session: Session;
    try {
      session = await client.resumeSession({ sessionId });
      if (session.sessionId !== sessionId) throw new Error('Native resume returned a different session identity.');
    } catch (err) {
      throw new Error(`SESSION_RESUME_FAILED:${sessionOpenCause(err)}`);
    }
    return this.adoptSession(session);
  }

  /**
   * Reattach a durable host session by its official ID (restart resume).
   * Withheld by the host itself after ephemeral death or in
   * `--no-session-log` mode — those refusals stage as
   * SESSION_RESUME_FAILED, never as a fake new session.
   */
  async resumeSession(hostSessionId: string, recovery?: MetaResumeRecovery): Promise<OpenedSession> {
    return this.operation(async()=>{
      const opened = await this.resumeSessionCore(hostSessionId);
      if (recovery) this.resumeRecovery.set(opened.id, recovery);
      return opened;
    });
  }
  private async resumeSessionCore(hostSessionId: string): Promise<OpenedSession> {
    const client = this.requireClient();
    const connection = this.requireConnection();
    const current=()=>!this.autoDisposed&&this.connection===connection&&this.client===client&&this.status.state==='ready'&&!this.stopping;
    let session: Session;
    try {
      session = await client.resumeSession({ sessionId: hostSessionId });
      if(!current())throw new MuseTurnInterrupted();
      if (session.sessionId !== hostSessionId) throw new Error('Native resume returned a different session identity.');
      // Native opening/readback replaces volatile receipts after an app restart.
      // A resumed unsettled turn has no current local owner: never project its
      // old approval as a fresh choice. Store identities only, never grants.
      const opening=session.opening?.verb==='session/resume'?session.opening.result:undefined;
      if(!this.interruptedNativeTurns.has(hostSessionId)&&opening&&
        (opening.session.status!=='idle'||opening.session.activeTurnId!=null||opening.pendingRequests.length>0)){
        const ids=new Set<string>();this.interruptedNativeTurns.set(hostSessionId,ids);
        const remember=(id:unknown)=>{if(typeof id==='string'&&id.length>0&&id.length<=256)ids.add(id);};
        remember(opening.session.activeTurnId);
        const owner={connection,token:Symbol('resumed-unknown-work')};this.loadedInterruptedSessions.set(hostSessionId,owner);
        const valid=current;
        try{
          const pending=await connection.request('approval/listPending',{sessionId:hostSessionId});
          if(!valid())throw new MuseTurnInterrupted();
          if(!Array.isArray(pending.approvals))throw Error(INTERRUPTED_WORK_PENDING);
          for(const row of pending.approvals)if(isRecord(row)&&row.sessionId===hostSessionId)remember(row.turnId);
        }catch{
          if(!valid())throw new MuseTurnInterrupted();
          throw Error(INTERRUPTED_WORK_PENDING);
        }finally{
          if(!valid()&&this.loadedInterruptedSessions.get(hostSessionId)===owner)this.loadedInterruptedSessions.delete(hostSessionId);
        }
      }
      if(await this.retireInterruptedNativeWork(session,connection)){
        // Refresh the public opening snapshot after cancellation. Keeping its
        // old pendingRequests would incorrectly prevent ordinary idle sleep.
        session=await client.resumeSession({sessionId:hostSessionId});
        if(session.sessionId!==hostSessionId)throw new Error('Native resume returned a different session identity.');
      }
      if(!current())throw new MuseTurnInterrupted();
    } catch (err) {
      throw new Error(`SESSION_RESUME_FAILED:${sessionOpenCause(err)}`);
    }
    return this.adoptSession(session);
  }

  private async retireInterruptedNativeWork(session:Session,connection:Connection):Promise<boolean>{
    const interrupted=this.interruptedNativeTurns.get(session.sessionId);
    if(!interrupted)return false;
    const valid=()=>!this.autoDisposed&&this.connection===connection&&this.status.state==='ready'&&!this.stopping;
    const check=()=>{if(!valid())throw new MuseTurnInterrupted();};
    check();
    const owner={connection,token:Symbol('interrupted-load')};
    this.loadedInterruptedSessions.set(session.sessionId,owner);
    try{
    // Public cancellation of exact work we observed die, never an approval
    // decision, re-grant or re-submission of the uncertain user operation.
    for(const turnId of interrupted){
      try{await connection.command('turn/interrupt',{sessionId:session.sessionId,turnId});}
      catch{check();} // An already-terminal turn is proved below, not assumed.
      check();
    }
    const pending=await connection.request('approval/listPending',{sessionId:session.sessionId});check();
    if(Array.isArray(pending.approvals))for(const approval of pending.approvals){
      if(!isRecord(approval)||typeof approval.turnId!=='string'||!interrupted.has(approval.turnId)||typeof approval.taskId!=='string')continue;
      try{await connection.command('task/stop',{sessionId:session.sessionId,taskId:approval.taskId});}catch{check();}
      check();
    }
    const until=Date.now()+3000;
    do{
      const read=await connection.request('session/read',{sessionId:session.sessionId,excludeItems:true});check();
      if(isRecord(read.session)&&read.session.status==='idle'&&read.session.activeTurnId==null&&Array.isArray(read.pendingRequests)&&read.pendingRequests.length===0){
        if(this.interruptedNativeTurns.get(session.sessionId)===interrupted)this.interruptedNativeTurns.delete(session.sessionId);
        if(this.loadedInterruptedSessions.get(session.sessionId)===owner)this.loadedInterruptedSessions.delete(session.sessionId);
        return true;
      }
      await new Promise<void>(resolve=>setTimeout(resolve,50));check();
    }while(Date.now()<until);
    throw new Error(INTERRUPTED_WORK_PENDING);
    }finally{
      if(!valid()&&this.loadedInterruptedSessions.get(session.sessionId)===owner)this.loadedInterruptedSessions.delete(session.sessionId);
    }
  }

  private adoptSession(session: Session,id:string = randomUUID()): OpenedSession {
    const hostSessionId = session.sessionId;
    // Canonical handle law: one durable host session owns one local handle.
    // A re-resume rebinds the existing handle to the fresh session object
    // instead of stacking a second owner — duplicate handles once forked one
    // provider approval into two projections racing the same pending entry.
    for (const [existingId, entry] of this.sessions) {
      if (entry.hostSessionId !== hostSessionId) continue;
      this.finishReviewing(existingId,undefined,'unknown');this.activitySinks.delete(existingId);
      entry.session = session;
      this.bindApprovalFrames(existingId, session);
      this.schedulePendingApprovalsRefresh(existingId, session);
      return { id: existingId, hostSessionId };
    }
    this.sessions.set(id, { session, hostSessionId, lastTurn: null, requestedPermission: null });
    this.bindApprovalFrames(id, session);
    this.schedulePendingApprovalsRefresh(id, session);
    return { id, hostSessionId };
  }

  /**
   * A resume can return pending approval pointers (SS5.6): pull the host's
   * pending list so a reopened card stays actionable through the same stage
   * upsert a live frame would use.
   */
  private schedulePendingApprovalsRefresh(localId: string, session: Session): void {
    const opening = (session as Session & { opening?: { result?: unknown } }).opening?.result;
    const pointers = isRecord(opening) && Array.isArray(opening.pendingRequests) ? opening.pendingRequests : [];
    if (pointers.some((p) => isRecord(p) && p.kind === 'approval')) {
      void this.refreshSessionApprovals(localId).catch(() => undefined);
    }
  }

  /**
   * Intercept the approval frames the SDK routes to every Session object for
   * one durable session. `session.apply` is the single ingress point (view
   * notifications land here; `approval/request` server requests enter through
   * onHostServerRequest). A superseded session object — a re-resume rebound
   * this handle to a newer Session — must not touch the pending map.
   */
  private bindApprovalFrames(localId: string, session: Session): void {
    const connection=this.connection;
    const target = session as Session & { apply?: (event: unknown) => unknown };
    const inner = target.apply?.bind(session);
    if (inner) {
      const wrapped = (event: unknown): unknown => {
        const entry = this.sessions.get(localId);
        if (entry !== undefined && entry.session === session && !this.autoDisposed && this.connection===connection && this.status.state==='ready' && !this.stopping && isRecord(event)) {
          if (event.method === 'approval/reviewing') this.onApprovalReviewing(localId,event.params);
          else if (event.method === 'approval/requested') {this.finishReviewing(localId,event.params,'completed');this.onApprovalStage(localId, event.params, false);}
          else if (event.method === 'approval/updated') this.onApprovalStage(localId, event.params, true);
          else if (event.method === 'approval/resolved') {this.finishReviewing(localId,event.params,'completed');this.onApprovalResolved(event.params);}
        }
        const result=inner(event);
        if(this.sessions.get(localId)?.session===session)this.idleClock.activity();
        return result;
      };
      target.apply = wrapped as typeof target.apply;
    }
    session.onApprovalError((failure) => {
      console.error(`[host] approval failure session=${localId} kind=${failure.kind}`);
    });
  }

  /** A native reviewer notice is progress only, never a user decision card. */
  private onApprovalReviewing(localId:string,params:unknown):void {
    const entry=this.sessions.get(localId),sink=this.activitySinks.get(localId);
    if(!entry||!isRecord(params)||params.sessionId!==entry.hostSessionId||typeof params.turnId!=='string'||!params.turnId||params.turnId.length>256||typeof params.approvalId!=='string'||!params.approvalId||params.approvalId.length>256)return;
    if(!sink){const starting=this.startingTurns.get(localId);if(starting&&!starting.stopped){const rows=this.earlyReviews.get(localId)??[];if(rows.length<8&&!rows.some(r=>r.approvalId===params.approvalId&&r.turnId===params.turnId)){rows.push({sessionId:entry.hostSessionId,turnId:params.turnId,approvalId:params.approvalId});this.earlyReviews.set(localId,rows);}}return;}
    if(params.turnId!==sink.turnId||this.stoppedTurns.has(`${localId}:${sink.turnId}`))return;
    const key=`${localId}:${sink.turnId}:review:${params.approvalId}`;
    if(this.reviewing.has(key)||this.reviewing.size>=128)return;
    this.reviewing.set(key,{localId,turnId:sink.turnId,approvalId:params.approvalId});
    try{sink.emit({invocationId:key,kind:'generic',title:'Muse is reviewing a tool approval',state:'running',provenance:'host-event'});}catch{/* Progress observers cannot alter authority. */}
  }
  private finishReviewing(localId:string,params:unknown,state:'completed'|'stopped'|'unknown'):void {
    // undefined is internal lifecycle cleanup. Wire frames require every identity.
    if(params!==undefined&&(!isRecord(params)||params.sessionId!==this.sessions.get(localId)?.hostSessionId||typeof params.turnId!=='string'||typeof params.approvalId!=='string'))return;
    const approvalId=isRecord(params)?params.approvalId:undefined,turnId=isRecord(params)?params.turnId:undefined;
    if(approvalId===undefined)this.earlyReviews.delete(localId);else{const rows=this.earlyReviews.get(localId)?.filter(r=>r.approvalId!==approvalId||r.turnId!==turnId);if(rows?.length)this.earlyReviews.set(localId,rows);else this.earlyReviews.delete(localId);}
    for(const[key,row]of this.reviewing){if(row.localId!==localId||(approvalId!==undefined&&(row.approvalId!==approvalId||row.turnId!==turnId)))continue;this.reviewing.delete(key);try{this.activitySinks.get(localId)?.emit({invocationId:key,kind:'generic',title:'Muse approval review ended',state,provenance:'host-event'});}catch{/* Progress only. */}}
  }

  /** Server-initiated requests the SDK cannot answer. */
  private onHostServerRequest(request: { method?: unknown; params?: unknown }): Record<string, never> {
    if (request.method === 'approval/request' && isRecord(request.params)) {
      const durable = typeof request.params.sessionId === 'string' ? request.params.sessionId : null;
      const owner = durable === null ? undefined
        : [...this.sessions.entries()].find(([, e]) => e.hostSessionId === durable);
      if (owner !== undefined) this.onApprovalStage(owner[0], request.params, false);
      // RequestReceipt: presentation acknowledged only; the decide is a command.
      return {};
    }
    throw new MspError({
      code: -32601,
      message: `method not found: ${String(request.method)}`,
      data: { kind: 'methodNotFound', retryable: false },
    });
  }

  /**
   * One logical approval = one pending entry keyed by `approvalId`; each stage
   * is a distinct `requirementId`. A frame for a stage the entry already holds
   * (duplicate handle replay, redelivery) updates attribution only — it never
   * creates a second actionable projection and never clears the stage.
   */
  private onApprovalStage(localId: string, params: unknown, updatedOnly: boolean): void {
    const entry = this.sessions.get(localId);
    if (!entry || !isRecord(params) || typeof params.approvalId !== 'string') return;
    if(typeof params.turnId==='string'&&this.interruptedNativeTurns.get(entry.hostSessionId)?.has(params.turnId))return;
    const approvalId = params.approvalId;
    const requirementId = parseRequirementId(params.currentRequirementId);
    const choices = parseStageChoices(params.availableChoices);
    const existing = this.pendingApprovals.get(approvalId);
    if (existing !== undefined) {
      const stageChanged = requirementId !== null && !sameRequirement(existing.requirementId, requirementId);
      const handleChanged = existing.sessionId !== localId;
      existing.sessionId = localId;
      existing.hostSessionId = entry.hostSessionId;
      if (requirementId !== null) existing.requirementId = requirementId;
      if (choices.length > 0 || handleChanged) {
        // The renderer binds the card by prompt.sessionId — keep attribution
        // on the handle that most recently presented the stage.
        existing.prompt = { ...existing.prompt, sessionId: localId, ...(choices.length > 0 ? { choices } : {}) };
      }
      if (stageChanged) {
        // Nonterminal advance: the next stage refreshes the card face but the
        // logical approval stays open — no resolved projection.
        existing.awaitingAdvance = false;
        existing.lastChoiceId = null;
        this.armApprovalTimer(approvalId, existing);
      }
      if (stageChanged || handleChanged) this.approvalSink?.requested(localId, existing.prompt);
      return;
    }
    if (updatedOnly) return; // An update for an unknown approval refreshes nothing.
    const subject = isRecord(params.subject) ? params.subject : undefined;
    const detail =
      typeof subject?.command === 'string' ? subject.command
      : typeof subject?.path === 'string' ? subject.path
      : typeof subject?.url === 'string' ? subject.url : '';
    const toolName = typeof params.toolName === 'string' ? params.toolName : 'tool';
    const prompt: ApprovalPrompt = {
      approvalId,
      sessionId: localId,
      toolName,
      turnId: typeof params.turnId === 'string' ? params.turnId : '',
      summary: `${toolName}${detail ? ` — ${boundCause(detail).slice(0, 120)}` : ''}`,
      protectedWrite: params.protectedWrite === true,
      judgeEscalated: params.judgeEscalated === true,
      choices,
      ...(subject !== undefined
        ? {
            subject: {
              ...(typeof subject.kind === 'string' ? { kind: subject.kind } : {}),
              ...(typeof subject.command === 'string' ? { command: subject.command.slice(0, 500) } : {}),
              ...(typeof subject.path === 'string' ? { path: subject.path.slice(0, 500) } : {}),
              ...(typeof subject.url === 'string' ? { url: subject.url.slice(0, 500) } : {}),
              ...(typeof subject.host === 'string' ? { host: subject.host.slice(0, 200) } : {}),
              ...(typeof subject.port === 'number' ? { port: subject.port } : {}),
            },
          }
        : {}),
    };
    const pending: PendingApproval = {
      sessionId: localId,
      hostSessionId: entry.hostSessionId,
      requirementId,
      prompt,
      timer: undefined as never,
      deciding: false,
      awaitingAdvance: false,
      lastChoiceId: null,
    };
    this.pendingApprovals.set(approvalId, pending);
    this.armApprovalTimer(approvalId, pending);
    this.approvalSink?.requested(localId, prompt);
  }

  private onApprovalResolved(params: unknown): void {
    if (!isRecord(params) || typeof params.approvalId !== 'string') return;
    const pending = this.pendingApprovals.get(params.approvalId);
    if (pending === undefined) return;
    this.finalizeApproval(params.approvalId, pending);
  }

  /** Terminal settle: remove the entry once and emit the one resolved event. */
  private finalizeApproval(approvalId: string, pending: PendingApproval): void {
    if (this.pendingApprovals.get(approvalId) !== pending) return;
    this.pendingApprovals.delete(approvalId);
    clearTimeout(pending.timer);
    this.approvalSink?.resolved(pending.sessionId, approvalId, pending.lastChoiceId ?? '');
  }

  /**
   * Pending approvals wait for the user; after 10 minutes the host's deny
   * choice wins (a wedged session is worse than a denied tool call). The
   * timer is per-stage: a nonterminal advance re-arms it.
   */
  private armApprovalTimer(approvalId: string, pending: PendingApproval): void {
    clearTimeout(pending.timer);
    pending.timer = setTimeout(() => {
      const live = this.pendingApprovals.get(approvalId);
      if (live !== pending || pending.deciding) return;
      void (async () => {
        if (pending.awaitingAdvance) await this.refreshApprovalStage(approvalId, pending);
        if (pending.awaitingAdvance || this.pendingApprovals.get(approvalId) !== pending) return;
        // Timeout denies when the host offered a deny choice; otherwise the
        // request stays with the host (its own timeouts still apply).
        const deny = pending.prompt.choices.find((c) => c.decision === 'denied' || c.decision === 'abort');
        if (deny === undefined) {
          console.error(`[host] approval timeout with no deny choice approval=${approvalId}`);
          return;
        }
        await this.decideApproval(approvalId, deny.choiceId);
      })().catch((err) => {
        console.error(`[host] approval timeout decide failed approval=${approvalId} cause=${sessionOpenCause(err)}`);
      });
      // Defensive only — never hold the event loop (or a test process) open.
    }, APPROVAL_DECISION_TIMEOUT_MS).unref();
  }

  /**
   * Point-in-time pull of the host's pending approvals for one durable
   * session (SS5.7). Used after a stale-requirement rejection, while waiting
   * for the next stage, and on resume — the host's re-issued frames flow
   * through the same upsert either way.
   */
  private async refreshSessionApprovals(localId: string): Promise<void> {
    return this.tracked(() => this.refreshSessionApprovalsCore(localId));
  }
  private async refreshSessionApprovalsCore(localId: string, strict = false): Promise<void> {
    const entry = this.sessions.get(localId);
    const connection = this.connection;
    if (!entry || !connection) { if(strict)throw Error('MUSE_RESTORE_APPROVALS_UNAVAILABLE');return; }
    const result = await connection.request('approval/listPending', { sessionId: entry.hostSessionId }).catch(error => {if(strict)throw error;return null;});
    if (this.connection !== connection || this.sessions.get(localId) !== entry) { if(strict)throw Error('MUSE_RESTORE_APPROVALS_STALE');return; }
    if(strict && (!isRecord(result)||!Array.isArray(result.approvals)))throw Error('MUSE_RESTORE_APPROVALS_UNAVAILABLE');
    const approvals = isRecord(result) && Array.isArray(result.approvals) ? result.approvals : [];
    for (const approval of approvals) this.onApprovalStage(localId, approval, false);
  }

  private async refreshApprovalStage(approvalId: string, pending: PendingApproval): Promise<void> {
    return this.tracked(() => this.refreshApprovalStageCore(approvalId, pending));
  }
  private async refreshApprovalStageCore(approvalId: string, pending: PendingApproval): Promise<void> {
    const connection = this.connection;
    if (!connection) return;
    let result: unknown;
    try {
      result = await connection.request('approval/listPending', { sessionId: pending.hostSessionId });
    } catch {
      return; // Cannot read; the host still owns the lifecycle.
    }
    if (this.connection !== connection || this.pendingApprovals.get(approvalId) !== pending) return;
    const approvals = isRecord(result) && Array.isArray(result.approvals) ? result.approvals : [];
    const found = approvals.find((a) => isRecord(a) && a.approvalId === approvalId);
    if (found === undefined) {
      // Absent from the pending set while awaiting the next stage: the
      // lifecycle moved on without a frame we saw — stay awaiting; the
      // eventual approval/resolved frame (or host stop) settles the entry.
      return;
    }
    this.onApprovalStage(pending.sessionId, found, false);
    const live = this.pendingApprovals.get(approvalId);
    if (live !== undefined) live.awaitingAdvance = false;
  }

  /**
   * Answer the CURRENT stage of a pending host approval with one of ITS
   * choice IDs. Returns the host receipt's terminal flag: `false` means the
   * lifecycle continues — the pending entry is retained until the host
   * re-issues the next stage or resolves the approval. Every stage still
   * requires its own explicit decision; nothing auto-approves.
   */
  async decideApproval(approvalId: string, choiceId: string): Promise<{ terminal: boolean }> {
    const pending = this.pendingApprovals.get(approvalId);
    if (!pending) throw new Error('APPROVAL_UNKNOWN: no pending approval with that id');
    if (pending.deciding) throw new Error('APPROVAL_BUSY: a decision is already in flight');
    if (pending.awaitingAdvance) {
      await this.refreshApprovalStage(approvalId, pending);
      const live = this.pendingApprovals.get(approvalId);
      if (live === undefined) throw new Error('APPROVAL_UNKNOWN: no pending approval with that id');
      if (live.awaitingAdvance) throw new Error('APPROVAL_ADVANCING: the host has not issued the next stage yet');
    }
    if (pending.requirementId === null) {
      throw new Error('APPROVAL_UNSUPPORTED: the host request carries no requirement token');
    }
    if (!pending.prompt.choices.some((c) => c.choiceId === choiceId)) {
      throw new Error('APPROVAL_UNKNOWN_CHOICE: choice is not offered by the host');
    }
    pending.deciding = true;
    try {
      const receipt = await this.requireConnection().command('approval/decide', {
        approvalId,
        sessionId: pending.hostSessionId,
        requirementId: pending.requirementId,
        choiceId,
      });
      pending.lastChoiceId = choiceId;
      if (this.pendingApprovals.get(approvalId) !== pending) return { terminal: true };
      const terminal = isRecord(receipt) && receipt.terminal === true;
      if (terminal) this.finalizeApproval(approvalId, pending);
      else pending.awaitingAdvance = true;
      return { terminal };
    } catch (err) {
      // A stale requirement means the stage moved underneath us; reconcile
      // from the host's pending list before reporting the failure.
      if (isRecord(err) && (err as { code?: unknown }).code === -32053) {
        await this.refreshApprovalStage(approvalId, pending).catch(() => undefined);
      }
      throw err;
    } finally {
      pending.deciding = false;
    }
  }

  /**
   * Send one user turn through the official host and stream its text.
   * Every delta comes from an official `item/delta` frame; `onDelta`
   * forwards each chunk to the renderer as it arrives. Resolves with the
   * accumulated text only after the host settles the turn — the returned
   * text is host-authored, never locally composed.
   */
  async sendTurn(...args:Parameters<HostService['sendTurnWork']>):Promise<TurnResult>{
    const connection=this.connection;
    try{return await this.sendTurnWork(...args);}
    catch(error){
      if(error instanceof MuseHostDiedError||(connection!==null&&this.connection===connection&&this.status.state==='failed'&&this.status.diagnosticsCode==='HOST_TRANSPORT_CLOSED'))throw new MuseTurnInterrupted();
      throw error;
    }
  }
  private async sendTurnWork(
    sessionId: string,
    prompt: string,
    onDelta: (text: string) => void,
    input?: TurnParts,
    onActivity?: (activity: import('@muse-code-desktop/shared-contracts').ToolActivity) => void,
    reasoning?:ReasoningSelection,
    onReasoning?:(receipt:ReasoningReceipt)=>void,
    requireFinalResult = false,
    readOnlyReview = false,
  ): Promise<TurnResult> {
    // Preserve synchronous turn admission on an already-live host. A parked
    // send is cancellable before its first await and never replays on Stop.
    if(this.autoState!=='active') {
      if(this.wakingSends.has(sessionId))throw Error('HOST_BUSY');
      const pending={stopped:false};this.wakingSends.set(sessionId,pending);
      try {await this.awake();if(pending.stopped)return{text:'',turnId:'',stopped:true};}
      finally {this.wakingSends.delete(sessionId);}
    }
    const recovery = this.resumeRecovery.get(sessionId);
    if(readOnlyReview&&recovery)throw Error('INSPECT_FRESH_SESSION_REQUIRED');
    if (!recovery) return this.sendTurnCore(sessionId, prompt, onDelta, input, onActivity,reasoning,onReasoning,requireFinalResult,readOnlyReview);
    if (this.recoveryStops.has(sessionId)) throw new Error('HOST_BUSY');
    const stop = { stopped: false };
    this.recoveryStops.set(sessionId, stop);
    try {
      return await this.operation(async () => {
        let result: TurnResult;
        try {
          result = await this.sendTurnCore(sessionId, prompt, onDelta,
            recovery.seedPending ? metaResumeInput(recovery.messages, prompt, input) : input, onActivity,reasoning,onReasoning,requireFinalResult,readOnlyReview);
        } catch (error) {
          if (!(error instanceof MetaReplayIncompatible) || recovery.seedPending || stop.stopped || this.pendingApprovals.size) throw error;
          const entry = this.requireEntry(sessionId);
          const catalog = await this.modelCatalog(sessionId);
          if (catalog.provider !== 'meta' || !catalog.effectiveModelId || catalog.unavailable) throw error;
          if (stop.stopped) return { text: '', turnId: error.turnId, stopped: true };
          const mode = this.foldFamily(sessionId, 'session/approvalModeChanged')?.mode
            ?? entry.session.opening?.result.session.approvalMode?.mode;
          if (mode !== undefined && !['onRequest', 'promptUnmatched', 'allowAll'].includes(String(mode))) throw error;
          // Same owned MSP host. Keep the original session/log; never edit it.
          const session = await this.requireClient().startSession({
            workspaceRoot: recovery.workspaceRoot, providerId: 'meta', modelId: catalog.effectiveModelId,
            ...(mode === undefined ? {} : { approvalMode: mode as 'onRequest' | 'promptUnmatched' | 'allowAll' }),
          });
          // The installed MSP can echo start metadata without installing that
          // route. Use its proven model-selection command before any inference.
          const selected = await this.requireConnection().command('session/setModel', {
            sessionId: session.sessionId, model: { modelId: catalog.effectiveModelId },
          });
          if (selected.status !== 'accepted') throw new Error('SESSION_RECOVERY_MODEL: Native model selection was refused.');
          if (mode !== undefined) {
            const permission = await this.requireConnection().command('session/setApprovalMode', { sessionId: session.sessionId, mode });
            if (permission.status !== 'accepted' || !isRecord(permission.effectiveMode) || permission.effectiveMode.mode !== mode)
              throw new Error('SESSION_RECOVERY_PERMISSION: Native permission restoration was refused.');
          }
          await recovery.persist(entry.hostSessionId, session.sessionId, true);
          this.adoptSession(session, sessionId);
          this.requireEntry(sessionId).requestedPermission = entry.requestedPermission;
          recovery.seedPending = true;
          if (stop.stopped) return { text: '', turnId: error.turnId, stopped: true };
          result = await this.sendTurnCore(sessionId, prompt, onDelta, metaResumeInput(recovery.messages, prompt, input), onActivity,reasoning,onReasoning,requireFinalResult,readOnlyReview);
        }
        if (!result.stopped) {
          if (recovery.seedPending) {
            const id = this.requireEntry(sessionId).hostSessionId;
            // If this metadata save fails, retain the pending seed for restart;
            // never turn a completed provider action into a retryable failure.
            await recovery.persist(id, id, false).catch(() => undefined);
          }
          this.resumeRecovery.delete(sessionId);
        }
        return result;
      });
    } finally {
      this.recoveryStops.delete(sessionId);
    }
  }

  private async sendTurnCore(
    sessionId: string,
    prompt: string,
    onDelta: (text: string) => void,
    input?: TurnParts,
    onActivity?: (activity: import('@muse-code-desktop/shared-contracts').ToolActivity) => void,
    reasoning?:ReasoningSelection,
    onReasoning?:(receipt:ReasoningReceipt)=>void,
    requireFinalResult = false,
    readOnlyReview = false,
  ): Promise<TurnResult> {
    if(this.stopping)throw new Error('HOST_NOT_READY');
    if(this.skillsChanging)throw new Error('HOST_BUSY: Meta Skills are being refreshed.');
    const entry = this.sessions.get(sessionId);
    if (!entry) throw new Error('HOST_UNKNOWN_SESSION');
    if(this.sessionTurnLeases.has(sessionId)||this.startingTurns.has(sessionId)||this.inFlight.has(sessionId))throw new Error('HOST_BUSY: This session already has a turn in progress.');
    if(this.permissionChanges.has(sessionId))throw new Error('HOST_BUSY: Finish the approval change before submitting a turn.');
    const session = entry.session;
    const connection=this.requireConnection();
    const lease=Symbol('native-turn'),observation={stopped:false};this.hostTurns.add(lease);this.sessionTurnLeases.set(sessionId,lease);this.startingTurns.set(sessionId,observation);
    const releaseLease=()=>{this.hostTurns.delete(lease);if(this.sessionTurnLeases.get(sessionId)===lease)this.sessionTurnLeases.delete(sessionId);this.idleClock.activity();};
    let modelId='',effort:string|undefined,receipt:ReasoningReceipt|undefined;
    try {
    // Confirm the actual mode before a 1.4.9 turn; a request/default is never an authority receipt.
    if (this.status.museVersion === '1.4.9') {
      const desired=entry.requestedPermission??'ask',confirmed=await this.setPermissionCore(sessionId,desired);
      if(confirmed.effectiveMode!==PERMISSION_TO_WIRE_MODE[desired])throw new Error('PERMISSION_NOT_CONFIRMED: Muse refused the selected approval posture.');
    }
    const catalog=reasoning?await this.modelCatalog(sessionId):undefined;modelId=catalog?.effectiveModelId??'';
    const model=catalog?.models.find(m=>m.id===modelId);
    effort=reasoning?resolveReasoning(model?.reasoning??museReasoning(modelId,this.getStatus().museVersion??'unknown'),reasoning):undefined;
    receipt=reasoning?{requested:reasoning,sentNativeValue:effort??null,effectiveNativeValue:null,acknowledged:false,source:'Muse '+(this.status.museVersion??'unknown')+' turn/start; request acceptance only',scope:'turn',modelId}:undefined;
    if(observation.stopped){releaseLease();if(this.startingTurns.get(sessionId)===observation)this.startingTurns.delete(sessionId);return{text:'',turnId:'',stopped:true};}
    } catch(error){releaseLease();if(this.startingTurns.get(sessionId)===observation)this.startingTurns.delete(sessionId);throw error;}
    let turn:Turn;
    const present = (text: string) => requireFinalResult || readOnlyReview ? text : this.presentation.input(entry, text);
    let textPresented = false;
    const presentedInput = input?.map(part => {
      if (textPresented || part.type !== 'text' || typeof part.text !== 'string') return part;
      textPresented = true;
      return { ...part, text: present(part.text) };
    }) ?? [{ type: 'text' as const, text: present(prompt) }];
    if (input && !textPresented) presentedInput.push({ type: 'text', text: present(prompt) });
    let disclosureDestination:unknown,disclosureReceipt:string|undefined;
    try{if(conversationOperation()){
      const liveCatalog=await this.modelCatalog(sessionId);if(!liveCatalog.effectiveModelId)throw Error('SESSION_MODEL_UNAVAILABLE');
      disclosureDestination={providerId:'muse',sessionId,...this.nativeSessionIdentity(sessionId),modelId:liveCatalog.effectiveModelId};
      disclosureReceipt=await finalConversationDispatch(disclosureDestination,{payload:presentedInput});
      if(observation.stopped||this.sessions.get(sessionId)!==entry)throw Error('HOST_SESSION_STALE');
    }if(receipt)onReasoning?.(receipt);turn=await this.awaitTurnAdmission(connection,()=>session.sendUserTurn({displayText:prompt,input:presentedInput,...(effort===undefined?{}:{reasoningEffort:effort as NonNullable<import('@muse-code/sdk').SendUserTurnOptions<unknown>['reasoningEffort']>})}));if(receipt)onReasoning?.({...receipt,acknowledged:true});}
    catch(error){releaseLease();this.earlyReviews.delete(sessionId);if(observation.stopped)return{text:'',turnId:'',stopped:true};throw error;}
    finally{if(this.startingTurns.get(sessionId)===observation)this.startingTurns.delete(sessionId);}
    void turn.completed.then(releaseLease,releaseLease);
    const turnKey = `${sessionId}:${turn.turnId}`;
    this.inFlight.set(sessionId, turnKey);
    if(onActivity)this.activitySinks.set(sessionId,{turnId:turn.turnId,emit:onActivity});
    const early=this.earlyReviews.get(sessionId)??[];this.earlyReviews.delete(sessionId);if(onActivity)for(const params of early)this.onApprovalReviewing(sessionId,params);
    if(observation.stopped){this.stoppedTurns.add(turnKey);this.interruptTurn(sessionId,turnKey);}
    let text = '';
    let hadActivity = false;
    const resultItems = new Map<string, CompletedAgentItem>();
    let resultItemsFailed = false;
    const presentation = new ToolPresentation();
    const itemStream = turn.items();
    const timing = process.env.MUXCODE_TURN_TIMING === '1';
    const t0 = performance.now();
    const tMark = (label: string) => {
      if (timing) console.log(`[turn-timing] ${turn.turnId} ${label} +${Math.round(performance.now() - t0)}ms`);
    };
    const observedItems = (async () => {
      for await (const item of itemStream) {
        if (this.stoppedTurns.has(turnKey) || this.inFlight.get(sessionId) !== turnKey) break;
        if (item.turnId !== turn.turnId) continue;
        tMark(`item:${item.kind}:${String((item as { status?: string }).status ?? '-')}`);
        if (requireFinalResult && item.kind === 'agentMessage' && item.status === 'completed') {
          const prior = resultItems.get(item.itemId);
          resultItems.set(item.itemId, {
            itemId: item.itemId, text: typeof item.text === 'string' ? item.text : '', ...(item.truncated === true ? { truncated: true } : {}),
            ...(prior?.invalid || prior && prior.text !== item.text ? { invalid: true } : {}),
          });
        }
        // Do not retry a turn that already produced a provider response or
        // user-directed work, even when the timeline has no renderer for it.
        if (item.kind !== 'userMessage' && item.kind !== 'agentMessage' && item.kind !== 'reminderChild') hadActivity = true;
        if (item.kind === 'agentMessage' && typeof item.text === 'string' && item.text.length) hadActivity = true;
        const activity = presentation.muse(item);
        if (activity) { hadActivity = true; onActivity?.(activity); }
      }
    })();
    // Observation errors never change execution or approvals; completed below
    // remains the authoritative turn result.
    void observedItems.catch(() => undefined);
    let deltasEnded = false;
    let firstDelta = false;
    try {
      for await (const frame of turn.deltas()) {
        if (this.stoppedTurns.has(turnKey)) {
          return { text, turnId: turn.turnId, stopped: true };
        }
        // Exact SDK kinds, not a field-name guess: summary.* and reasoning.text
        // never reach IPC, transcript storage, or the display.
        const field = frame.field ?? 'text';
        const item = session.fold.items.get(frame.itemId);
        if (item?.kind === 'agentMessage' && item.turnId === turn.turnId && field === 'text') {
          if (!firstDelta) { firstDelta = true; tMark('first-delta'); }
          text += frame.delta;
          onDelta(frame.delta);
        }
      }
      deltasEnded = true;
      tMark('last-delta/stream-end');
    } finally {
      // Normal terminal settlement ends both SDK streams, but items may still
      // have buffered final revisions. return() would discard that backlog.
      if (!deltasEnded) await itemStream.return?.();
      tMark('itemstream-closed');
      await observedItems.catch(() => { resultItemsFailed = true; });
      tMark('items-drained');
      this.finishReviewing(sessionId,undefined,this.stoppedTurns.has(turnKey)?'stopped':'unknown');this.activitySinks.delete(sessionId);
      this.stoppedTurns.delete(turnKey);
      if (this.inFlight.get(sessionId) === turnKey) this.inFlight.delete(sessionId);
    }
    const outcome = await turn.completed;
    tMark('turn.completed');
    if (outcome.kind !== 'completed') {
      throw new Error('HOST_TURN_UNSETTLED:' + outcome.kind);
    }
    // A stopped/interrupted turn ends with terminal "cancelled" — possibly
    // with no further delta frame — so the pump's stoppedTurns check alone
    // cannot observe it. Report stopped truthfully; the interrupted turn is
    // never a successful answer either.
    if (outcome.params.terminal === 'cancelled')
      return { text, turnId: turn.turnId, stopped: true };
    // A `completed` wait-resolution is NOT a successful answer: mid-turn
    // failures (notably "not logged in") arrive as an EMBEDDED error on the
    // completed params — never as a JSON-RPC error. An empty "success"
    // here would show a blank assistant message and swallow the auth
    // signal, so every embedded error becomes a staged failure instead.
    const embedded = outcome.params.error;
    if (embedded) {
      const kind = typeof embedded.kind === 'string' ? embedded.kind : 'unknown';
      const detail = typeof embedded.message === 'string' ? embedded.message : 'model error';
      const staged = boundCause(`${kind}: ${detail}`);
      if (isLaunchFailure(outcome)) throw new Error(`HOST_TURN_LAUNCH:${staged}`);
      if (!text && !hadActivity && isMetaReplayIncompatible(kind, detail))
        throw new MetaReplayIncompatible(`HOST_TURN_FAILED:${staged}`, turn.turnId);
      throw new Error(`HOST_TURN_FAILED:${staged}`);
    }
    if (requireFinalResult && (outcome.params.terminal !== 'completed' || outcome.params.turnId !== turn.turnId || outcome.params.sessionId !== entry.hostSessionId))
      throw new Error('HOST_TURN_RESULT_IDENTITY_INVALID');
    if (requireFinalResult && resultItemsFailed) throw new Error('HOST_TURN_RESULT_ITEMS_INCOMPLETE');
    if (!readOnlyReview && !requireFinalResult && outcome.params.terminal === 'completed') this.presentation.acknowledge(entry);
    // Official per-turn aggregate (input+output summed locally from official
    // counters; formula documented in the usage report notes).
    const usage = outcome.params.usage;
    if (isRecord(usage)) {
      const input = num(usage.inputTokens);
      const output = num(usage.outputTokens);
      if (input !== null && output !== null) {
        entry.lastTurn = { prompt: input, output, total: input + output };
      }
    }
    if(disclosureDestination)await acknowledgeConversationDispatch(disclosureDestination,text,disclosureReceipt);
    return { text, turnId: turn.turnId, stopped: false, ...(requireFinalResult ? { nativeSessionId: entry.hostSessionId, completedAgentItems: [...resultItems.values()] } : {}) };
  }

  /**
   * Stop: mark the turn stopped locally, then actually settle the native
   * wait — deny every pending approval the session holds so the runtime
   * releases its approval pause, and interrupt the turn over the wire so the
   * SDK streams end and `turn.completed` settles. Flags alone cannot unblock
   * a turn whose deltas pump is suspended on a pending approval: the send
   * would never return and every cancellation waiting on it (MuxBot job,
   * office/seat stop, provider disconnect) would hang in 'cancelling'.
   */
  stopTurn(sessionId: string): void {
    const wake=this.wakingSends.get(sessionId);if(wake){wake.stopped=true;return;}
    if (!this.sessions.has(sessionId)) throw new Error('HOST_UNKNOWN_SESSION');
    const starting=this.startingTurns.get(sessionId);if(starting)starting.stopped=true;
    const recovery = this.recoveryStops.get(sessionId); if (recovery) recovery.stopped = true;
    const turnKey = this.inFlight.get(sessionId);
    this.finishReviewing(sessionId,undefined,'stopped');
    if (turnKey) {
      this.stoppedTurns.add(turnKey);
      this.interruptTurn(sessionId, turnKey);
    }
    for (const [approvalId, pending] of this.pendingApprovals) {
      if (pending.sessionId !== sessionId) continue;
      // Raw deny over the wire (same shape as decideApproval) — routed
      // directly because decideApproval's entry-driven validation must not
      // race the local finalize below, and a stage refresh must not
      // resurrect an approval the user already stopped.
      const deny = pending.prompt.choices.find((c) => c.decision === 'denied' || c.decision === 'abort');
      if (deny !== undefined && pending.requirementId !== null && !pending.deciding) {
        void this.connection?.command('approval/decide', {
          approvalId,
          sessionId: pending.hostSessionId,
          requirementId: pending.requirementId,
          choiceId: deny.choiceId,
        }).catch(() => undefined);
        pending.lastChoiceId = deny.choiceId;
      }
      this.finalizeApproval(approvalId, pending);
    }
  }

  /**
   * `turn/interrupt` is the protocol's "user pressed stop" gesture on the
   * priority lane (tdd SS3.4). Admission is enough — the runtime folds a
   * terminal `turn/completed` (`terminal:"cancelled"`), which ends the
   * turn's SDK streams and settles the wait `sendTurnCore` is holding.
   * Late or already-terminal interrupts are ignored by the runtime and
   * swallowed here.
   */
  private interruptTurn(sessionId: string, turnKey: string): void {
    const entry = this.sessions.get(sessionId);
    const connection = this.connection;
    if (!entry || !connection) return;
    void connection
      .command('turn/interrupt', {
        sessionId: entry.hostSessionId,
        turnId: turnKey.slice(sessionId.length + 1),
      })
      .catch(() => undefined);
  }

  private requireClient(): MuseClient {
    if(this.stopping)throw new Error('HOST_NOT_READY');
    if(this.skillsChanging)throw new Error('HOST_BUSY: Meta Skills are being refreshed.');
    if (!this.client || this.status.state !== 'ready') throw new Error('HOST_NOT_READY');
    return this.client;
  }

  private observeConnectionExit(connection: Connection, exited?:Promise<{code:number|null;signal:NodeJS.Signals|null}>): void {
    let processExit:{code:number|null;signal:NodeJS.Signals|null}|undefined;
    const metadata=()=>processExit?{processExit:{...processExit},exitKind:(processExit.code===0&&!processExit.signal?'clean':processExit.signal?'killed':'crash') as HostExitKind}:{};
    // Public SDK transport completion, fenced to this exact connection.
    // Expected graceful close already owns the stopping fence.
    void connection.closed.then(()=>{
      if(this.connection!==connection || this.stopping)return;
      this.idleClock.cancel();
      this.usageObserver.detach();
      const remember=(local:string,turnId:string)=>{const entry=this.sessions.get(local);if(!entry||!turnId)return;let ids=this.interruptedNativeTurns.get(entry.hostSessionId);if(!ids)this.interruptedNativeTurns.set(entry.hostSessionId,ids=new Set());ids.add(turnId);};
      for(const [local,key] of this.inFlight)remember(local,key.slice(local.length+1));
      for(const pending of this.pendingApprovals.values())if(typeof pending.prompt?.turnId==='string')remember(pending.sessionId,pending.prompt.turnId);
      for(const [local,rows] of this.earlyReviews)for(const row of rows)remember(local,row.turnId);
      for(const local of this.startingTurns.keys()){
        const fold=this.sessions.get(local)?.session?.fold;
        if(typeof fold?.activeTurnId==='string')remember(local,fold.activeTurnId);
        for(const turn of fold?.turns?.()??[])if(turn.state==='running')remember(local,turn.turnId);
      }
      for(const [id,owner] of this.loadedInterruptedSessions)if(owner.connection===connection)this.loadedInterruptedSessions.delete(id);
      for(const [id,pending] of this.pendingApprovals){clearTimeout(pending.timer);this.approvalSink?.resolved(pending.sessionId,id,'');}
      this.pendingApprovals.clear();
      this.setStatus({...this.status,...metadata(),state:'failed',diagnosticsCode:'HOST_TRANSPORT_CLOSED'});
    }).catch(()=>undefined);
    void exited?.then(exit=>{
      processExit=exit;
      if(this.connection!==connection||this.stopping||this.status.diagnosticsCode!=='HOST_TRANSPORT_CLOSED')return;
      // A Windows force termination can report code 1. Do not infer a
      // configuration error, spontaneous crash cause, or retry from that code.
      this.setStatus({...this.status,...metadata()});
    }).catch(()=>undefined);
  }

  private async awaitTurnAdmission<T>(connection:Connection,send:()=>Promise<T>):Promise<T>{
    // An accepted response can arrive around EOF before the SDK has minted
    // its turn handle. Never leave the application waiting for that handle,
    // and never dispatch another turn to reconcile uncertain completion.
    const lost=()=>this.connection!==connection||this.status.state!=='ready';
    if(lost())throw new MuseTurnInterrupted();
    let off=()=>{};
    const ended=new Promise<never>((_resolve,reject)=>{off=this.onStatusChange(()=>{if(lost())reject(new MuseTurnInterrupted());});});
    try{return await Promise.race([send(),ended]);}finally{off();}
  }

  private requireConnection(): Connection {
    if(this.stopping)throw new Error('HOST_NOT_READY');
    if(this.skillsChanging)throw new Error('HOST_BUSY: Meta Skills are being refreshed.');
    if (!this.connection || this.status.state !== 'ready') throw new Error('HOST_NOT_READY');
    return this.connection;
  }

  private requireEntry(sessionId: string): {
    session: Session; hostSessionId: string; lastTurn: TokenTotals | null;
    requestedPermission: ProductPermission | null;
  } {
    if(this.stopping)throw new Error('HOST_NOT_READY');
    if(this.skillsChanging)throw new Error('HOST_BUSY: Meta Skills are being refreshed.');
    const entry = this.sessions.get(sessionId);
    if (!entry || this.status.state !== 'ready') throw new Error('HOST_UNKNOWN_SESSION');
    return entry;
  }

  // ── Fold readers: notification facts without stealing the router ──────────
  // Every getter below returns null (never zero/placeholder) when the host
  // has not reported that leg yet. Invalid values are logged main-side and
  // read as null — a diagnostic, never a misleading gauge.

  private foldFamily(localId: string, family: string): Record<string, unknown> | null {
    const entry = this.sessions.get(localId);
    if (!entry) return null;
    try {
      const store = entry.session.fold.sessionState as {
        get: (family: string) => unknown;
      };
      const v = store.get(family);
      return isRecord(v) ? v : null;
    } catch {
      return null;
    }
  }

  /** Official session cumulative + context + model, read live from the fold. */
  sessionUsage(localId: string): SessionUsageReport {
    const saved=this.parked.get(localId);if(saved && this.autoState!=='active')return saved.usage;
    const entry = this.requireEntry(localId);
    const tu = this.foldFamily(localId, 'session/tokenUsage');
    let cumulative: TokenTotals | null = null;
    if (tu !== null) {
      const c = tu.cumulative;
      if (isRecord(c)) {
        const prompt = num(c.promptTokens);
        const output = num(c.outputTokens);
        const total = num(c.totalTokens);
        if (prompt !== null && output !== null && total !== null) {
          cumulative = { prompt, output, total };
        } else {
          console.error(`[host] invalid cumulative tokenUsage session=${localId}`);
        }
      }
    }
    const cu = this.foldFamily(localId, 'session/contextUsage');
    let context: ContextReading | null = null;
    if (cu !== null) {
      const used = num(cu.usedTokens);
      if (used !== null) {
        const windowTokens = cu.windowTokens === undefined || cu.windowTokens === null
          ? null
          : num(cu.windowTokens);
        context = {
          usedTokens: used,
          windowTokens,
          pressure: typeof cu.pressure === 'string' ? cu.pressure : 'unknown',
        };
      } else {
        console.error(`[host] invalid contextUsage session=${localId}`);
      }
    }
    // F06: last-turn exact counters live at tokenUsage.usage (per-turn), NOT
    // cumulative — input/output/cacheRead/cacheWrite/reasoning + the
    // counted-once total (cacheRead is never added on top of prompt).
    let turnUsage: import('@muse-code-desktop/shared-contracts').TurnUsageCounters | null = null;
    if (tu !== null) {
      const u = tu.usage;
      if (isRecord(u)) {
        const pick = (k: string) => num(u[k]);
        const counters: import('@muse-code-desktop/shared-contracts').TurnUsageCounters = {
          ...(pick('inputTokens') !== null ? { inputTokens: pick('inputTokens')! } : {}),
          ...(pick('outputTokens') !== null ? { outputTokens: pick('outputTokens')! } : {}),
          ...(pick('cacheReadTokens') !== null ? { cacheReadTokens: pick('cacheReadTokens')! } : {}),
          ...(pick('cacheWriteTokens') !== null ? { cacheWriteTokens: pick('cacheWriteTokens')! } : {}),
          ...(pick('reasoningTokens') !== null ? { reasoningTokens: pick('reasoningTokens')! } : {}),
          ...(num(tu.totalTokens) !== null ? { totalTokens: num(tu.totalTokens)! } : {}),
        };
        if (Object.keys(counters).length > 0) turnUsage = counters;
      }
    }
    const mc = this.foldFamily(localId, 'session/modelChanged');
    const modelId = mc !== null && typeof mc.modelId === 'string' && mc.modelId.length > 0
      ? mc.modelId
      : null;
    return {
      sessionId: localId,
      hostSessionId: entry.hostSessionId,
      cumulative,
      lastTurn: entry.lastTurn,
      usage: turnUsage,
      context,
      modelId,
      fetchedAt: new Date().toISOString(),
      allowance: {
        available: false,
        reason: 'Account allowance is read separately through the shared Muse provider usage observer. These session token counters are not subscription quota.',
      },
    };
  }

  /**
   * Read-only peek at any live session id, for session-flagged read-only
   * queries (provider model catalog) when the caller holds no session.
   * Returns null when none exists; never creates sessions, never a second
   * ownership — the sessions map stays the single authority.
   */
  anyLiveSessionId(): string | null {
    if (this.status.state !== 'ready') return null;
    for (const id of this.sessions.keys()) return id;
    return null;
  }

  /** Host model catalog (`model/list` query, optionally session-flagged). */
  async modelCatalog(localId?: string): Promise<ModelCatalogReport> {
    if(this.autoState !== 'active') return this.catalogs.get(localId??'') ?? {models:[],provider:'',source:'sleeping',profile:null,effectiveModelId:null,unavailable:'Muse is sleeping. Type or send to wake it.'};
    return this.operation(async () => {const result=await this.modelCatalogCore(localId);this.catalogs.set(localId??'',result);return result;});
  }
  private async modelCatalogCore(localId?: string): Promise<ModelCatalogReport> {
    const entry = localId === undefined ? null : this.requireEntry(localId);
    const connection = this.requireConnection();
    let raw: Record<string, unknown>;
    try {
      raw = await connection.request('model/list', entry ? { sessionId: entry.hostSessionId } : {});
    } catch (err) {
      return {
        models: [], provider: '', source: 'host', profile: null,
        effectiveModelId: null,
        unavailable: `The host did not return a catalog: ${sessionOpenCause(err)}`,
      };
    }
    const rows = Array.isArray(raw.models) ? raw.models : null;
    if (rows === null) {
      return {
        models: [], provider: '', source: 'host', profile: null,
        effectiveModelId: null,
        unavailable: 'The host returned a malformed model catalog (no models array).',
      };
    }
    const models: ModelView[] = [];
    for (const row of rows) {
      if (!isRecord(row) || typeof row.modelId !== 'string' || row.modelId.length === 0) continue;
      models.push({
        id: row.modelId,
        label: typeof row.displayLabel === 'string' && row.displayLabel.length > 0
          ? row.displayLabel
          : row.modelId,
        active: row.isActive === true,
        isDefault: row.isDefault === true,
        // The catalog declares no contributor/data-use field: null means
        // "undeclared", never an inference.
        contributor: null,
        contextLimit: num(row.contextLimit),
        billingPresent: row.cost != null,
        profileId: typeof row.profileId === 'string' ? row.profileId : null,
        reasoning: this.status.museVersion === '1.4.9' ? museCatalogReasoning(row,this.status.fingerprint) : museReasoning(row.modelId,this.status.museVersion??'unknown'),
      });
    }
    // A model ID alone cannot authorize a tier from one of several profiles.
    for (let i=0;i<models.length;i++) if(models.some((m,j)=>j!==i&&m.id===models[i].id)) {
      const reasoning=models[i].reasoning;
      if(reasoning)models[i]={...models[i],reasoning:{...reasoning,status:'unknown',kind:undefined,options:[],defaultNativeValue:null,reason:'The catalog has multiple profiles for this model ID; manual effort selection is unavailable.'}};
    }
    const mc = localId === undefined ? null : this.foldFamily(localId, 'session/modelChanged');
    let effectiveModelId = mc !== null && typeof mc.modelId === 'string' && mc.modelId.length > 0
      ? mc.modelId
      : models.find((m) => m.active)?.id ?? null;
    // A resumed session can have a durable model without a catalog active
    // marker or a new modelChanged event. Read current metadata, never invent
    // a catalog row or trust an old opening snapshot as current authority.
    if (!effectiveModelId && entry && this.status.museVersion === '1.4.9') {
      const read = await connection.request('session/read', {sessionId:entry.hostSessionId,excludeItems:true});
      const native = read.session, opening = entry.session.opening?.result.session;
      if (this.connection !== connection || this.sessions.get(localId!) !== entry || !isRecord(native)
        || native.sessionId !== entry.hostSessionId || native.workspaceRoot !== opening?.workspaceRoot
        || native.providerId !== opening?.providerId) throw Error('SESSION_MODEL_IDENTITY_MISMATCH');
      if(typeof native.modelId==='string' && native.modelId.length>0 && native.modelId.length<=256)effectiveModelId=native.modelId;
    }
    return {
      models,
      provider: typeof raw.providerId === 'string' ? raw.providerId : '',
      source: typeof raw.source === 'string' ? raw.source : 'host',
      profile: typeof raw.profileId === 'string' ? raw.profileId : null,
      effectiveModelId,
      unavailable: null,
    };
  }

  /**
   * Apply a model through the official session command and observe the
   * result. The ack admits the selection for the next model-call
   * boundary; `effectiveModelId` is the fold's current truth (may lag the
   * ack) — optimistic UI must reconcile against it, not assume it.
   */
  async selectModel(localId: string, modelId: string): Promise<{
    applied: boolean; effectiveModelId: string | null; note: string;
  }> {
    if(this.recoveryStops.size||this.hostTurns.size||this.inFlight.size||this.pendingApprovals.size)throw new Error('HOST_BUSY: Finish the original Meta work before changing its model.');
    return this.operation(()=>this.selectModelCore(localId,modelId));
  }
  private async selectModelCore(localId:string,modelId:string):Promise<{applied:boolean;effectiveModelId:string|null;note:string}>{
    const entry = this.requireEntry(localId);
    if (typeof modelId !== 'string' || modelId.length === 0 || modelId.length > 256) {
      throw new Error('MODEL_ARG: modelId');
    }
    const connection = this.requireConnection();
    let result: Record<string, unknown>;
    try {
      result = await connection.command('session/setModel', {
        sessionId: entry.hostSessionId,
        model: { modelId },
      });
    } catch (err) {
      throw new Error(`MODEL_SELECT_FAILED:${sessionOpenCause(err)}`);
    }
    const applied = result.status === 'accepted';
    if (applied) this.presentation.forget(entry);
    const mc = this.foldFamily(localId, 'session/modelChanged');
    const effectiveModelId = mc !== null && typeof mc.modelId === 'string' && mc.modelId.length > 0
      ? mc.modelId
      : null;
    return {
      applied,
      effectiveModelId,
      note: applied
        ? 'The host admitted the selection for the next model call; earlier messages keep their original model.'
        : `The host did not accept the selection (status ${String(result.status ?? 'unknown')}).`,
    };
  }

  /** Effective permission projection for a session (null leg = unset). */
  permissionState(localId: string | null): PermissionReport {
    const saved=localId===null?undefined:this.parked.get(localId);if(saved && this.autoState!=='active')return {...saved.permission,unavailable:'Muse is sleeping; permissions will be verified on wake.'};
    let effectiveMode: string | null = null;
    let effectiveSource: string | null = null;
    let requested: ProductPermission | null = null;
    if (localId !== null) {
      const entry = this.sessions.get(localId);
      requested = entry?.requestedPermission ?? null;
      const opening=entry?.session.opening?.result.session.approvalMode;
      const am = this.foldFamily(localId, 'session/approvalModeChanged') ?? (isRecord(opening)?opening:null);
      if (am !== null) {
        effectiveMode = typeof am.mode === 'string' ? am.mode : null;
        effectiveSource = typeof am.source === 'string' ? am.source : null;
      }
    }
    return {
      requested: requested ?? 'ask',
      effectiveMode,
      effectiveSource,
      sandbox: { rendererSandbox: true, hostSandboxDefaultOn: true },
      unavailable: this.status.state === 'ready' ? null : 'The Muse engine is not ready.',
    };
  }

  /**
   * Select a preconfigured host approval mode (select, never create).
   * `full` (allowAll) is session-scoped and must arrive with fresh
   * renderer-side confirmation; the report always shows what is
   * EFFECTIVE, so a rejected change can never appear active.
   */
  async setPermission(localId: string, permission: ProductPermission): Promise<PermissionReport> {
    if (this.recoveryStops.has(localId)) throw new Error('HOST_BUSY: Finish Meta session recovery before changing its permission.');
    if(this.status.museVersion==='1.4.9'&&(this.sessionTurnLeases.has(localId)||this.startingTurns.has(localId)||this.inFlight.has(localId)||this.permissionChanges.has(localId)))throw new Error('HOST_BUSY: Finish the current turn or approval change first.');
    this.permissionChanges.add(localId);
    try{return await this.operation(()=>this.setPermissionCore(localId,permission));}finally{this.permissionChanges.delete(localId);this.idleClock.activity();}
  }
  private async setPermissionCore(localId:string,permission:ProductPermission):Promise<PermissionReport>{
    const entry = this.requireEntry(localId);
    const mode = PERMISSION_TO_WIRE_MODE[permission];
    if (mode === undefined) throw new Error('PERMISSION_ARG: permission');
    const connection = this.requireConnection();
    let result: Record<string, unknown>;
    try {
      result = await connection.command('session/setApprovalMode', {
        sessionId: entry.hostSessionId,
        mode,
      });
    } catch (err) {
      throw new Error(`PERMISSION_SET_FAILED:${sessionOpenCause(err)}`);
    }
    const effective = isRecord(result.effectiveMode) ? result.effectiveMode : null;
    if(this.status.museVersion==='1.4.9'&&(result.status!=='accepted'||!['completed','noop'].includes(String(result.applyOutcome))||effective?.mode!==mode))throw new Error('PERMISSION_NOT_CONFIRMED: Muse refused the selected approval posture.');
    if (typeof result.applyOutcome === 'string' && result.applyOutcome !== 'completed' && result.applyOutcome !== 'noop') {
      console.error(`[host] approval mode apply outcome session=${localId} outcome=${result.applyOutcome}`);
    }
    entry.requestedPermission = permission;
    return {
      requested: permission,
      effectiveMode: effective !== null && typeof effective.mode === 'string' ? effective.mode : null,
      effectiveSource: effective !== null && typeof effective.source === 'string' ? effective.source : null,
      sandbox: { rendererSandbox: true, hostSandboxDefaultOn: true },
      unavailable: null,
    };
  }

  stop(): Promise<void> {
    this.invalidatePendingStarts();this.catalogs.clear();
    const pending=this.autoTransition;
    if(!pending){this.parked.clear();this.autoConfig=null;this.autoState='active';return this.closeOwned();}
    return pending.catch(()=>undefined).then(async()=>{this.parked.clear();this.autoConfig=null;this.autoState='active';await this.closeOwned();});
  }
  private closeOwned(): Promise<void> {
    if (this.stopping) return this.stopping;
    // Install the fence before orderly SDK close can yield/re-enter. Starts
    // await this same promise; readers cannot enter a half-closed transport.
    const closing = Promise.resolve().then(() => this.stopCore());
    this.stopping = closing;
    const clear = () => { if (this.stopping === closing) this.stopping = null; };
    void closing.then(clear, clear);
    return closing;
  }
  private async stopCore(): Promise<void> {
    this.usageObserver.detach();
    for (const pending of this.pendingApprovals.values()) {
      clearTimeout(pending.timer);
    }
    this.pendingApprovals.clear();
    try {
      // With `host` set, close() shuts the owned host down orderly; the
      // EOF it produces is not reported as a host death.
      await this.client?.close();
    } finally {
      this.client = null;
      this.connection = null;
      this.spawned = null;
      this.sessions.clear();
      this.loadedInterruptedSessions.clear();
      this.resumeRecovery.clear();
      for (const recovery of this.recoveryStops.values()) recovery.stopped = true;
      this.stoppedTurns.clear();
      this.inFlight.clear();
      this.hostTurns.clear();this.sessionTurnLeases.clear();this.startingTurns.clear();this.permissionChanges.clear();
      this.activitySinks.clear();this.reviewing.clear();this.earlyReviews.clear();
      this.lastConfig = null;
      this.setStatus({ state: 'stopped' });
    }
  }
}
