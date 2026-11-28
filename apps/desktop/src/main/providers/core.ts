import {conversationOperation,finalConversationDispatch,acknowledgeConversationDispatch} from '../conversation-operation.js';
import {sameCrossDestination} from '../disclosure-destination.js';
import { abortable, checkAbort } from './run-cancellation.js';
import { randomUUID } from 'node:crypto';
import { claimRunIdentity, type RunIdentityStore } from '../../../../../packages/run-identity/src/index.mjs';
import { TASK_STOP_REQUESTED } from '../trusted-conversation-authority.js';
import {PresentationGuidance} from '../rich-output-hint.js';
import {MuseTurnInterrupted} from '../muse-interrupted.js';
import type {
  EcoTimelineEventPayload,
  ProductPermission,
  ProviderConnection,
  ProviderDescriptor,
  ProviderEvent,
  ProviderId,
  ProviderModel,
  ProviderSessionBinding,
  ProviderUsageSnapshot,
  ContextSnapshot,
} from '@muse-code-desktop/shared-contracts';
import { sameProviderScope } from '@muse-code-desktop/shared-contracts';
import type { EcoBridge } from './eco-bridge.js';
import type { MuxResultContract, NativeFinalResult } from '../../muxbot/result-contracts.js';

export interface ProviderTurnResult {
  readonly text: string;
  readonly stopped: boolean;
  readonly finalResult?: NativeFinalResult;
}

export type ProviderInput = {
  /** MAIN session policy; Coordinator overwrites caller values. */
  readonly readOnlyReview?: boolean;
  readonly expectedResultContract?: MuxResultContract;
  readonly resultScopeId?: string;
  readonly reasoning?: import('@muse-code-desktop/shared-contracts').ReasoningSelection;
  readonly text: string;
  readonly images?: readonly string[];
  readonly skillSelections?: readonly import('@muse-code-desktop/shared-contracts').SkillSelection[];
};

/**
 * Role-scoped tool surface a caller may pin on session create (Trading role
 * isolation). Only fields the provider's real schema supports may appear:
 *   muse-mcp      -> session/start config.mcpServers (stdio child bound to
 *                    the invocation-scoped host gateway).
 *   codex-dynamic -> thread/start.dynamicTools (item/tool/call lane).
 * Adapters that cannot represent the surface fail closed (unsupported);
 * an ignored key is never an authority boundary.
 */
export type ProviderToolSurface =
  | {
      readonly kind: 'muse-mcp';
      readonly mcpServers: Record<string, {
        readonly transport: 'stdio' | 'streamableHttp';
        readonly command?: string;
        readonly args?: readonly string[];
        readonly env?: Record<string, string>;
        readonly framing?: 'auto' | 'contentLength' | 'lineDelimitedJson';
        readonly mode?: 'required' | 'optional';
        readonly url?: string;
      }>;
      /**
       * The role's allowed PROVIDER-NATIVE tool catalog. A muse-mcp surface
       * always opens on a restricted host whose `run.toolset` is exactly this
       * list — native tools outside it are not registered for the session at
       * all (not merely approval-denied). Absent => []: no native tools.
       */
      readonly nativeToolset?: readonly string[];
      readonly policyHash: string;
    }
  | {
      readonly kind: 'codex-dynamic';
      readonly surface: {
        readonly tools: readonly { readonly type: 'function'; readonly name: string; readonly description: string; readonly inputSchema: unknown }[];
        handle(tool: string, args: unknown, call: { signal: AbortSignal; live: () => boolean; hostSessionId?: string }): Promise<{ success: boolean; text: string }>;
        onCard(fn: (card: { key: string; title: string; detail: string }) => void): () => void;
        decide(key: string, choice: 'approve' | 'deny'): boolean;
        setApprovalMode(mode: 'ask' | 'auto' | 'full' | 'readonly'): void;
        dispose(): void;
      };
      /**
       * Native-capability overlay lowered verbatim onto the official
       * thread/start `config` field (Codex 0.158.0 schema: WebSearchMode
       * enum 'disabled'|'cached'|'indexed'|'live'). `web_search:'disabled'`
       * removes the provider-NATIVE search capability from the session —
       * distinct from the dynamicTools function surface, which it does not
       * govern. Only schema-supported keys may be declared; an ignored key
       * is never an authority boundary.
       */
      readonly config?: { readonly web_search?: 'disabled' };
      /**
       * Explicit Personal lane policy. This is enforced independently of
       * `surface.tools`: Codex-native Apps, configured MCP servers, shell, and
       * subagent controls are compiled from the effective config/read result
       * into a per-thread config overlay. Personal threads are fresh-only
       * until native resume enforcement has been verified end to end.
       */
      readonly personalNativePolicy?: true;
      /**
       * Native-execution containment lowered onto the first-class
       * thread/start `sandbox`/`approvalPolicy` fields (0.158.0 schema:
       * SandboxMode 'read-only'|'workspace-write'|'danger-full-access',
       * AskForApproval 'untrusted'|'on-request'|'never') and the turn/start
       * `sandboxPolicy`/`approvalPolicy` fields. Codex exposes no supported
       * key that removes the built-in shell tool, so a restricted surface
       * pins the strictest real controls: `read-only` bounds residual
       * commands to a sandboxed read-only lane with no network; `never`
       * makes every escalation auto-deny inside the runtime — no
       * requestApproval RPC can ever mint a human surface.
       */
      readonly threadPolicy?: {
        readonly sandbox: 'read-only';
        readonly approvalPolicy: 'never';
      };
      readonly policyHash: string;
    };
export interface AdapterSession {
  readonly id: string;
  readonly modelId: string;
}
export interface AdapterTurn {
  readonly reasoning?: (receipt:import('@muse-code-desktop/shared-contracts').ReasoningReceipt)=>void;
  readonly activity?: (activity: import('@muse-code-desktop/shared-contracts').ToolActivity) => void;
  readonly delta: (text: string) => void;
  readonly approval: (
    id: string,
    title: string,
    detail: string,
    choices: readonly { id: string; label: string; decision?: string }[],
    subject?: { readonly kind?: string; readonly command?: string; readonly path?: string; readonly url?: string; readonly host?: string; readonly port?: number },
  ) => void;
  readonly resolved: (id: string) => void;
}
/** Optional operations must agree with descriptor capabilities. No token fields. */
export interface ProviderAdapter {
  /** MAIN-only actual adapter session object/incarnation; never supplied by renderer. */
  sessionIdentity?(runtimeSessionId:string):object|string;
  /** Actual adapter-supported native isolation. Missing implementation is unavailable. */
  readOnlyReviewSurface?():ProviderToolSurface;
  /** This adapter's Host owns the final actual egress fence and acknowledgement. */
  readonly ownsDispatchFence?:true;
  /** Opt in only when sends append to the same native conversation. */
  readonly presentationContext?: 'session';
  reservesBundledIdentity?(id:string):boolean;
  readonly descriptor: ProviderDescriptor;
  connection(): ProviderConnection;
  inspect(): Promise<ProviderConnection>;
  connect(mode?: 'browser' | 'device'): Promise<ProviderConnection>;
  cancelConnect?(): Promise<void>;
  disconnect(): Promise<void>;
  signOut?(): Promise<void>;
  hasWork?(): boolean;
  /** The coordinator released its final shared work holder; no provider request. */
  workSettled?(): void;
  stopOwnedWork?():Promise<void>;
  drainStoppedWork?():Promise<void>;
  context?(sessionId: string): Promise<ContextSnapshot | null>;
  runtimeSkills?(): Promise<import('@muse-code-desktop/shared-contracts').RuntimeSkillsReport>;
  setRuntimeSkillEnabled?(skillId:string,enabled:boolean):Promise<void>;
  bundledSkills?():Promise<import('@muse-code-desktop/shared-contracts').ProviderSkillsReport>;
  setBundledSkillEnabled?(skillId:string,enabled:boolean):Promise<void>;
  prepareSkillInput?(text:string,selections?:readonly import('@muse-code-desktop/shared-contracts').SkillSelection[],projectPath?:string):Promise<void>;
  isBundledRuntimeSkill?(id:string,path:string|null):boolean;
  models(sessionId?: string): Promise<readonly ProviderModel[]>;
  create(
    projectPath: string,
    modelId?: string,
    signal?: { initialRequest?: string; toolSurface?: ProviderToolSurface; purpose?: 'read-only-review' },
  ): Promise<AdapterSession>;
  resume?(
    runtimeSessionId: string,
    projectPath: string,
    modelId: string,
    /**
     * The caller's pinned surface for this session (same object as create).
     * Adapters that bind the surface host-side at creation (Muse restricted
     * lanes) re-select that lane on resume. Adapters must enforce the pin
     * or reject resume. Personal Codex starts fresh pending resume proof.
     */
    signal?: { toolSurface?: ProviderToolSurface },
  ): Promise<AdapterSession>;
  release?(runtimeSessionId: string): Promise<void>;
  send(
    sessionId: string,
    input: ProviderInput,
    sink: AdapterTurn,
    signal?: AbortSignal,
  ): Promise<ProviderTurnResult>;
  cancel?(sessionId: string): Promise<void>;
  decide?(
    sessionId: string,
    approvalId: string,
    choice: string,
  ): Promise<void | 'submitted'>;
  /**
   * Native host approval forwarding for internal (MuxBot-owned) runtime
   * sessions. The main-side approval sink calls these only when the runtime
   * session is marked internal — conversation-bound sessions keep the single
   * legacy approval lane, so approvals never double-surface. Keyed by the
   * adapter's native runtime session id (NOT the coordinator session id).
   * Adapters without a host-side approval surface omit both.
   */
  approvalRequested?(
    sessionId: string,
    approval: import('@muse-code-desktop/shared-contracts').ApprovalPrompt,
  ): void;
  approvalResolved?(sessionId: string, approvalId: string): void;
  /**
   * Unified approval mode (beta.12, optional). Adapters that implement
   * the three-mode contract expose the effective mode per native
   * session and accept turn-boundary changes. Keyed by the adapter's
   * native runtime session id (NOT the coordinator session id).
   */
  approvalModeOf?(runtimeSessionId: string): ProductPermission | 'unknown';
  setApprovalMode?(
    runtimeSessionId: string,
    mode: ProductPermission,
  ): Promise<ProductPermission>;
  selectModel?(sessionId: string, modelId: string): Promise<string>;
  /** Runtime-advertised native commands for a live session (ACP
   * `available_commands_update`). Read-only metadata; never a raw bridge. */
  runtimeCommands?(runtimeSessionId: string): readonly { name: string; description: string }[];
  usage?(): Promise<ProviderUsageSnapshot>;
  subscribe(listener: (event: ProviderEvent) => void): () => void;
  dispose(): Promise<void>;
}
export class ProviderFault extends Error {
  constructor(
    readonly code: string,
    message = code,
  ) {
    super(message);
  }
}
export function validateSkillSelections(value:unknown,scope:import('@muse-code-desktop/shared-contracts').ProviderScope):asserts value is readonly import('@muse-code-desktop/shared-contracts').SkillSelection[]{
  if(!Array.isArray(value)||value.length>20||new Set(value.map(s=>s?.skillId)).size!==value.length||value.some(s=>!s||typeof s.skillId!=='string'||s.skillId.length>256||s.providerId!==scope.providerId||!s.scope||!sameProviderScope(s.scope,scope)))throw new ProviderFault('stale-binding','The selected Skills belong to a different or expired provider context.');
}
export function requireSupported(
  adapter: ProviderAdapter,
  op: keyof ProviderDescriptor['capabilities'],
): void {
  const c = adapter.descriptor.capabilities[op];
  if (c.state !== 'supported') throw new ProviderFault('unsupported', c.reason);
  const methods = {
    resume: 'resume',
    modelChange: 'selectModel',
    cancellation: 'cancel',
    approvals: 'decide',
    usage: 'usage',
  } as const;
  if (
    op in methods &&
    typeof adapter[methods[op as keyof typeof methods]] !== 'function'
  )
    throw new ProviderFault('unsupported');
}
/** One authority for provider bindings; immutable run ownership survives UI changes. */
export class ProviderCoordinator {
  constructor(private readonly runIdentityStore?: RunIdentityStore) {}
  private readonly presentation = new PresentationGuidance();
  private readonly nativeIncarnations=new WeakMap<object,string>();
  private readonly freshSessions=new Set<string>();
  private readonly reviewSessions=new Set<string>();
  private readonly seenNativeSessions=new Set<string>();
  private freshCertificationDisabled=false;
  disclosureDestination(sessionId:string){
    const b=this.binding(sessionId),identity=this.adapter(b.providerId).sessionIdentity?.(b.runtimeSessionId)??b;
    let sessionGeneration:string;
    if(typeof identity==='string'){if(!identity)throw new ProviderFault('stale-binding');sessionGeneration=identity;}
    else{let token=this.nativeIncarnations.get(identity);if(!token){token=randomUUID();this.nativeIncarnations.set(identity,token);}sessionGeneration=token;}
    return{...b,sessionGeneration};
  }
  private readonly adapters = new Map<ProviderId, ProviderAdapter>();
  private readonly sessions = new Map<string, ProviderSessionBinding>();
  private readonly runs = new Map<
    string,
    { id: string; binding: ProviderSessionBinding }
  >();
  private readonly projects = new Set<string>();
  private readonly disconnecting = new Set<ProviderId>();
  private readonly connecting = new Map<ProviderId,Promise<ProviderConnection>>();
  private readonly changingModel = new Set<string>();
  private readonly deciding = new Set<string>();
  private readonly pending = new Map<
    string,
    {
      sessionId: string;
      runId: string;
      choices: readonly string[];
      submitted?: boolean;
    }
  >();
  private readonly listeners = new Set<(e: ProviderEvent) => void>();
  private readonly unsubscribe: (() => void)[] = [];
  /**
   * beta.13.3 Meta→Eco bridge (optional, off unless configured AND the
   * existing preferences.eco.enabled control is ON). The bridge never
   * changes run ownership: delegations execute inside the same runId with
   * the same current() fence as the primary turn.
   */
  private ecoBridge?: EcoBridge;
  private readonly ecoSignals = new Map<string, AbortController>();
  configureEcoBridge(bridge: EcoBridge | undefined): void {
    this.ecoBridge = bridge;
  }
  /**
   * Publish one Eco timeline event into the canonical provider stream.
   * The event is attached to its owning run only; an event whose parent
   * run already settled is dropped — never faked into a newer run.
   */
  emitEcoEvent(event: EcoTimelineEventPayload): void {
    for (const run of this.runs.values()) {
      if (run.id === event.parentRunId) {
        this.emit({ type: 'eco', binding: run.binding, runId: run.id, event });
        return;
      }
    }
  }
  private sequence = 0;
  private readonly quarantined = new Map<ProviderId, Set<() => void>>();
  register(adapter: ProviderAdapter): void {
    if (this.adapters.has(adapter.descriptor.id))
      throw new ProviderFault('duplicate-provider');
    this.adapters.set(adapter.descriptor.id, adapter);
    this.unsubscribe.push(
      adapter.subscribe((e) => {
        if(e.type==='skills-changed'&&sameProviderScope(e.scope,adapter.connection()))this.emit(e);
        if (
          e.type === 'connection' &&
          sameProviderScope(e.connection, adapter.connection())
        )
          this.emit(e);
        if (
          e.type === 'usage' &&
          sameProviderScope(e.usage, adapter.connection())
        )
          this.emit(e);
        if(e.type==='context'&&sameProviderScope(e.context,adapter.connection())){
          for(const b of this.sessions.values())if(b.runtimeSessionId===e.context.sessionId&&sameProviderScope(b,e.context)&&b.modelId===e.context.modelId)this.emit({type:'context',context:{...e.context,sessionId:b.sessionId}});
        }
      }),
    );
  }
  adapter(id: ProviderId): ProviderAdapter {
    const a = this.adapters.get(id);
    if (!a) throw new ProviderFault('unavailable');
    return a;
  }
  list(): readonly {
    descriptor: ProviderDescriptor;
    connection: ProviderConnection;
  }[] {
    return [...this.adapters.values()].map((a) => ({
      descriptor: a.descriptor,
      connection: a.connection(),
    }));
  }
  subscribe(fn: (e: ProviderEvent) => void): () => void {
    this.listeners.add(fn);
    return () => this.listeners.delete(fn);
  }
  private emit(e: ProviderEvent): void {
    const event = { ...e, sequence: ++this.sequence };
    for (const fn of this.listeners) {
      try {
        fn(event);
      } catch {
        /* Isolate observers. */
      }
    }
  }
  reserveProject(canonicalPath: string): () => void {
    const key = canonicalPath.replace(/\\/g, '/').toLowerCase();
    if (this.projects.has(key))
      throw new ProviderFault(
        'busy',
        'Project busy: a turn is already active in this project.',
      );
    this.projects.add(key);
    let released = false;
    return () => {
      if (!released) {
        released = true;
        this.projects.delete(key);
      }
    };
  }
  /**
   * MuxBot-owned provider sessions carry no conversation row, so the
   * host-level approval sink routes their approvals through the provider
   * event model for the owning invocation. The mark is keyed by coordinator
   * session id and dies with the binding.
   */
  private readonly internalSessions = new Set<string>();
  markInternal(sessionId: string): void {
    this.binding(sessionId);
    this.internalSessions.add(sessionId);
  }
  isInternalRuntimeSession(runtimeSessionId: string): boolean {
    for (const b of this.sessions.values())
      if (b.runtimeSessionId === runtimeSessionId)
        return this.internalSessions.has(b.sessionId);
    return false;
  }
  binding(id: string): ProviderSessionBinding {
    const b = this.sessions.get(id);
    if (!b) throw new ProviderFault('stale-binding');
    const c = this.adapter(b.providerId).connection();
    if (
      c.state !== 'connected' ||
      this.disconnecting.has(b.providerId) ||
      !sameProviderScope(c, b)
    )
      throw new ProviderFault('stale-binding');
    return b;
  }
  async create(
    providerId: ProviderId,
    projectPath: string,
    modelId?: string,
    resume?: { runtimeSessionId: string; accountId?: string },
    signal?: { initialRequest?: string; toolSurface?: ProviderToolSurface; purpose?: 'read-only-review' },
  ): Promise<ProviderSessionBinding> {
    const a = this.adapter(providerId),
      scope = { ...a.connection() };
    if (scope.state !== 'connected' || this.disconnecting.has(providerId))
      throw new ProviderFault('auth-required');
    if (!projectPath) throw new ProviderFault('workspace-unavailable');
    if (resume && resume.accountId !== scope.accountId)
      throw new ProviderFault(
        'stale-binding',
        'This conversation belongs to another account.',
      );
    if(signal?.purpose==='read-only-review'){
      if(resume||!a.readOnlyReviewSurface)throw new ProviderFault('unsupported');
      signal={...signal,initialRequest:undefined,toolSurface:a.readOnlyReviewSurface()};
    }
    if (resume) requireSupported(a, 'resume');
    // Bound idle subscriptions. Persisted remote sessions remain resumable.
    const idle = [...this.sessions.values()].filter(
      (b) => b.providerId === providerId && !this.runs.has(b.sessionId),
    );
    for (const old of idle.slice(0, Math.max(0, idle.length - 23)))
      await this.release(old.sessionId);
    const opened = resume
      ? await a.resume!(resume.runtimeSessionId, projectPath, modelId ?? '', signal)
      : await a.create(projectPath, modelId, signal);
    if (
      !sameProviderScope(scope, a.connection()) ||
      a.connection().state !== 'connected' ||
      this.disconnecting.has(providerId)
    ) {
      if (sameProviderScope(scope, a.connection()))
        await a.release?.(opened.id);
      throw new ProviderFault('stale-binding');
    }
    const b: ProviderSessionBinding = {
      providerId,
      connectionId: scope.connectionId,
      generation: scope.generation,
      runtimeId: scope.runtimeId,
      ...(scope.accountId ? { accountId: scope.accountId } : {}),
      sessionId: randomUUID(),
      runtimeSessionId: opened.id,
      modelId: opened.modelId,
      projectPath,
    };
    this.sessions.set(b.sessionId, b);
    if(signal?.purpose==='read-only-review')this.reviewSessions.add(b.sessionId);
    const nativeKey=JSON.stringify([b.providerId,b.accountId??null,b.connectionId,b.runtimeId,b.generation,b.runtimeSessionId]);
    if(!this.freshCertificationDisabled&&!resume&&!this.seenNativeSessions.has(nativeKey))this.freshSessions.add(b.sessionId);
    if(!this.freshCertificationDisabled)this.seenNativeSessions.add(nativeKey);
    // Conservative bounded cache: overflow stops certifying fresh sessions, never clears history to call reused IDs fresh.
    if(this.seenNativeSessions.size>10000){this.freshCertificationDisabled=true;this.freshSessions.clear();this.seenNativeSessions.clear();}
    return b;
  }
  async release(sessionId: string): Promise<void> {
    const b = this.sessions.get(sessionId);
    if (!b) return;
    if (this.runs.has(sessionId)||this.changingModel.has(sessionId)) throw new ProviderFault('busy');
    const a = this.adapter(b.providerId);
    if (sameProviderScope(b, a.connection()))
      await a.release?.(b.runtimeSessionId);
    this.sessions.delete(sessionId);
    this.freshSessions.delete(sessionId);
    this.reviewSessions.delete(sessionId);
    this.internalSessions.delete(sessionId);
  }
  async send(
    sessionId: string,
    input: ProviderInput,
    requestedRunId?: string,
    ecoScope?: { conversationId: string; projectId: string },
    onAccepted?: (signal: AbortSignal) => void | Promise<void>,
    beforeDispatch?: () => Promise<void>,
  ): Promise<ProviderTurnResult> {
    const b = this.binding(sessionId),
      a = this.adapter(b.providerId);
    const destination=this.disclosureDestination(sessionId);
    const readOnlyReview=this.reviewSessions.has(sessionId);
    if(readOnlyReview&&(input.images?.length||input.skillSelections?.length||input.expectedResultContract))throw new ProviderFault('invalid-input');
    input={...input,readOnlyReview};
    validateSkillSelections(input.skillSelections??[],b);
    const key = b.projectPath.replace(/\\/g, '/').toLowerCase();
    if (this.runs.has(sessionId) || this.changingModel.has(sessionId))
      throw new ProviderFault('busy');
    if (!input.text.trim() && !input.images?.length)
      throw new ProviderFault('invalid-input');
    if (input.images?.length) requireSupported(a, 'images');
    const runId = requestedRunId ?? randomUUID();
    const release = this.reserveProject(key);
    // A wrapped conversation transfers its already committed MAIN receipt once;
    // other MAIN callers reserve in the same profile ledger. No FIFO replay window.
    try { claimRunIdentity(runId, this.runIdentityStore, sessionId); }
    catch (error) {
      release();
      if ((error as { code?: string })?.code === 'RUN_ID_REPLAY')
        throw new ProviderFault('invalid-input', 'TASK_ID_REPLAY');
      throw error;
    }
    let unsafe = false;
    this.runs.set(sessionId, { id: runId, binding: b });
    // The optional read-only admission observer is awaited below, under the existing cancellation fence.
    // beta.13.3: aborting this controller cancels in-flight Eco delegation
    // work for the run (the executor links its per-delegation controller).
    const ecoController = new AbortController();
    this.ecoSignals.set(sessionId, ecoController);
    const current = (): boolean =>
      !ecoController.signal.aborted &&
      this.runs.get(sessionId)?.id === runId &&
      sameProviderScope(b, a.connection()) &&
      a.connection().state === 'connected' && (()=>{try{return sameCrossDestination(destination,this.disclosureDestination(sessionId));}catch{return false;}})();
    // beta.13.3: offer the Eco delegation capability inside the primary
    // turn input ONLY when the bridge is eligible (muse + Eco ON). OFF
    // sends the turn untouched and the drive below is skipped entirely.
    // Typed Studio result protocols own their output shape. Ordinary chat stays
    // topic agnostic; retained native sessions receive presentation once.
    let effectiveInput = { ...input, text: readOnlyReview || input.expectedResultContract ? input.text : this.presentation.input(b, input.text, a.presentationContext === 'session') };
    let ecoParent:
      | {
          conversationId: string;
          projectId: string;
          providerId: ProviderId;
          generation: number;
          sessionId: string;
          runId: string;
        }
      | undefined;
    try {
    // Execution/ownership failures must propagate. Observation degradation is recorded by its owner.
    if (onAccepted) await abortable(Promise.resolve(onAccepted(ecoController.signal)), ecoController.signal);
    checkAbort(ecoController.signal);
    if(!current())throw new ProviderFault('stale-binding');
    if (!readOnlyReview && this.ecoBridge && ecoScope) {
      const instruction = await abortable(this.ecoBridge.instruction(b.providerId), ecoController.signal);
      if (instruction !== null) {
        effectiveInput = { ...effectiveInput, text: effectiveInput.text + '\n\n' + instruction };
        ecoParent = {
          conversationId: ecoScope.conversationId,
          projectId: ecoScope.projectId,
          providerId: b.providerId,
          generation: a.connection().generation,
          sessionId,
          runId,
        };
      }
    }
      checkAbort(ecoController.signal);
      const observedInvocations=new Set<string>();
      const sink: AdapterTurn = {
        activity: activity => {
          // Stop fences new progress; retain genuine final receipts, including tools that report only on completion.
          if (ecoController.signal.aborted && activity.state==='running' && !observedInvocations.has(activity.invocationId)) return;
          if (this.runs.get(sessionId)?.id===runId && sameProviderScope(b,a.connection())) {
            if(observedInvocations.size<10000)observedInvocations.add(activity.invocationId);
            this.emit({ type: 'tool', binding: b, runId, activity: ecoController.signal.aborted ? {...activity,incomplete:true} : activity });
          }
        },
        reasoning: receipt => { if (current()) this.emit({type:'reasoning',binding:b,runId,receipt}); },
        delta: (text) => {
          if (current()) this.emit({ type: 'delta', binding: b, runId, text });
        },
        approval: (id, title, detail, choices, subject) => {
          if (!current()) return;
          const opaque = randomUUID();
          this.pending.set(opaque, {
            sessionId,
            runId,
            choices: choices.map((c) => c.id),
          });
          this.approvalIds.set(opaque, id);
          this.emit({
            type: 'approval',
            binding: b,
            runId,
            approval: { id: opaque, title, detail, choices, ...(subject !== undefined ? { subject } : {}) },
          });
        },
        resolved: (id) => {
          if (!current()) return;
          for (const [opaque, raw] of this.approvalIds) {
            if (
              raw === id &&
              this.pending.get(opaque)?.sessionId === sessionId &&
              this.pending.get(opaque)?.runId === runId
            ) {
              this.pending.delete(opaque);
              this.approvalIds.delete(opaque);
              this.emit({
                type: 'approval-resolved',
                binding: b,
                runId,
                approvalId: opaque,
              });
            }
          }
        },
      };
      if (beforeDispatch) await abortable(Promise.resolve(beforeDispatch()),ecoController.signal);
      checkAbort(ecoController.signal);if(!current())throw new ProviderFault('stale-binding');
      const disclosureReceipt=conversationOperation()&&!a.ownsDispatchFence?await finalConversationDispatch(destination,{payload:effectiveInput,freshSession:this.freshSessions.has(sessionId)}):undefined;checkAbort(ecoController.signal);if(!current())throw new ProviderFault('stale-binding');
      this.freshSessions.delete(sessionId);
      let result = await a.send(b.runtimeSessionId, effectiveInput, sink, ecoController.signal);
      if(!a.ownsDispatchFence)await acknowledgeConversationDispatch(destination,result.text,disclosureReceipt);
      if (ecoController.signal.aborted) {
        result = { text: result.text, stopped: true };
        this.emit({ type: 'completed', binding: b, runId, ...result });
        return result;
      }
      if (!current()) throw new ProviderFault('stale-binding');
      if (!readOnlyReview && !result.stopped && !input.expectedResultContract) this.presentation.acknowledge(b);
      // beta.13.3: drive bounded Eco delegations inside the same run.
      // Follow-ups ride the same adapter instance (no provider switch);
      // a late result after stop/cancel is discarded by the drive, never
      // merged into a newer turn.
      if (this.ecoBridge && ecoParent) {
        let finalResult = result.finalResult;
        const outcome = await this.ecoBridge.drive({
          scope: ecoParent,
          text: result.text,
          primaryStopped: result.stopped,
          current,
          signal: ecoController.signal,
          sendFollowUp: async (text) => { checkAbort(ecoController.signal); const followUpReceipt=conversationOperation()&&!a.ownsDispatchFence?await finalConversationDispatch(destination,{payload:{...input,text}}):undefined;checkAbort(ecoController.signal);if(!current())throw new ProviderFault('stale-binding'); const next = await a.send(b.runtimeSessionId, { ...input, text }, sink, ecoController.signal); if(!a.ownsDispatchFence)await acknowledgeConversationDispatch(destination,next.text,followUpReceipt); finalResult = next.finalResult; return next; },
        });
        result = { text: outcome.text, stopped: result.stopped || outcome.stopped, ...(finalResult ? { finalResult } : {}) };
      }
      if (!current()) throw new ProviderFault('stale-binding');
      this.emit({ type: 'completed', binding: b, runId, ...result });
      return result;
    } catch (e) {
      unsafe = e instanceof ProviderFault && e.code === 'runtime-stop-failed';
      // The MAIN-private native decision is raised before this run's transport
      // release. Its Stop remains authentic even if the original cancel callback
      // threw before aborting the coordinator. Strings never enter this branch.
      if (e === TASK_STOP_REQUESTED && conversationOperation()?.route === 'provider:send') {
        const result = { text: '', stopped: true };
        this.emit({ type: 'completed', binding: b, runId, ...result });
        return result;
      }
      if (!unsafe && ecoController.signal.aborted) {
        const result = { text: '', stopped: true };
        this.emit({ type: 'completed', binding: b, runId, ...result });
        return result;
      }
      const interrupted=e instanceof MuseTurnInterrupted&&b.providerId==='muse'&&this.runs.get(sessionId)?.id===runId&&this.runs.get(sessionId)?.binding===b;
      if (current()||interrupted)
        this.emit({
          type: 'failed',
          binding: b,
          runId,
          error: {
            // Semantic codes keep their truth all the way to the UI — an
            // unsupported model must never read as a transport failure.
            code: (() => {
              const c = e instanceof ProviderFault ? e.code : 'transport';
              const pass: readonly string[] = [
                'timeout', 'auth-required', 'entitlement-required', 'invalid-input',
                'unsupported-model', 'invalid-request', 'rate-limit',
                'provider-internal', 'cancelled', 'unsupported', 'busy',
              ];
              return (pass.includes(c) ? c : 'transport') as import('@muse-code-desktop/shared-contracts').ProviderErrorCode;
            })(),
            message: interrupted?e.message:e instanceof ProviderFault && e.code === 'entitlement-required' ? 'The provider requires an eligible subscription or membership for this request.' : e instanceof ProviderFault && e.code === 'auth-required' ? 'The provider requires sign-in.' : e instanceof ProviderFault && e.code === 'unsupported-model' ? 'The selected model is not supported by this provider account. Choose a supported model.' : e instanceof ProviderFault && e.code === 'rate-limit' ? 'The provider rate limit or quota was reached. Try again later.' : 'The provider could not complete this turn.',
            retryable: false,
          },
        });
      throw e;
    } finally {
      this.runs.delete(sessionId);
      this.ecoSignals.delete(sessionId);
      if (unsafe) {
        const held = this.quarantined.get(b.providerId) ?? new Set();
        held.add(release);
        this.quarantined.set(b.providerId, held);
      } else release();
      for (const [id, p] of this.pending)
        if (p.sessionId === sessionId) {
          this.pending.delete(id);
          this.approvalIds.delete(id);
          this.emit({
            type: 'approval-resolved',
            binding: b,
            runId,
            approvalId: id,
          });
        }
      a.workSettled?.();
      this.emit({ type: 'connection', connection: a.connection() });
    }
  }
  private readonly approvalIds = new Map<string, string>();
  /** Read-only authority check for host notice routing; no approval payload escapes. */
  hasPendingApproval(sessionId: string, runId: string, approvalId: string): boolean {
    const pending = this.pending.get(approvalId);
    return !!pending && pending.sessionId === sessionId && pending.runId === runId &&
      pending.submitted !== true && this.runs.get(sessionId)?.id === runId;
  }
  async cancel(sessionId: string): Promise<void> {
    // beta.13.3: stop in-flight Eco delegation work first so no late Eco
    // result can enter this run or a newer turn.
    this.ecoSignals.get(sessionId)?.abort();
    const run = this.runs.get(sessionId);
    if (!run) return;
    const a = this.adapter(run.binding.providerId);
    if (!sameProviderScope(run.binding, a.connection()))
      throw new ProviderFault('stale-binding');
    requireSupported(a, 'cancellation');
    await a.cancel!(run.binding.runtimeSessionId); // Original runtime; never the UI's next selection.
  }
  async decide(
    sessionId: string,
    approvalId: string,
    choice: string,
  ): Promise<void> {
    const b = this.binding(sessionId),
      p = this.pending.get(approvalId);
    if (
      !p ||
      p.submitted ||
      p.sessionId !== sessionId ||
      p.runId !== this.runs.get(sessionId)?.id ||
      !p.choices.includes(choice) ||
      this.deciding.has(approvalId)
    )
      throw new ProviderFault('stale-binding');
    const a = this.adapter(b.providerId);
    requireSupported(a, 'approvals');
    this.deciding.add(approvalId);
    const raw = this.approvalIds.get(approvalId)!;
    try {
      const result = await a.decide!(b.runtimeSessionId, raw, choice);
      if (result === 'submitted') {
        p.submitted = true;
        return;
      }
      if (
        this.runs.get(sessionId)?.id === p.runId &&
        sameProviderScope(b, a.connection()) &&
        this.pending.has(approvalId)
      ) {
        this.pending.delete(approvalId);
        this.approvalIds.delete(approvalId);
        this.emit({
          type: 'approval-resolved',
          binding: b,
          runId: p.runId,
          approvalId,
        });
      }
    } finally {
      this.deciding.delete(approvalId);
    }
  }
  /**
   * Unified approval mode routing (beta.12). The UI effective mode is the
   * adapter's reported mode for the native session — never a renderer
   * guess — so UI and runtime cannot disagree.
   */
  async approvalState(sessionId: string): Promise<{
    readonly requested: ProductPermission;
    readonly effectiveMode: ProductPermission | 'unknown';
  }> {
    const b = this.binding(sessionId),
      a = this.adapter(b.providerId);
    if (
      typeof a.approvalModeOf !== 'function' ||
      typeof a.setApprovalMode !== 'function'
    )
      throw new ProviderFault('unsupported');
    const mode = a.approvalModeOf(b.runtimeSessionId);
    if (mode !== 'ask' && mode !== 'scoped-auto' && mode !== 'full' && mode !== 'unknown')
      throw new ProviderFault('transport');
    return { requested: mode === 'unknown' ? 'ask' : mode, effectiveMode: mode };
  }
  async setApproval(
    sessionId: string,
    mode: ProductPermission,
  ): Promise<{
    readonly requested: ProductPermission;
    readonly effectiveMode: ProductPermission | 'unknown';
  }> {
    const b = this.binding(sessionId),
      a = this.adapter(b.providerId);
    if (
      typeof a.approvalModeOf !== 'function' ||
      typeof a.setApprovalMode !== 'function'
    )
      throw new ProviderFault('unsupported');
    if (mode !== 'ask' && mode !== 'scoped-auto' && mode !== 'full')
      throw new ProviderFault('invalid-input');
    if (this.runs.has(sessionId))
      throw new ProviderFault('busy');
    const effective = await a.setApprovalMode(b.runtimeSessionId, mode);
    this.binding(sessionId);
    return { requested: effective, effectiveMode: effective };
  }
  async selectModel(
    sessionId: string,
    modelId: string,
    commit?: (binding:ProviderSessionBinding)=>Promise<void>,
  ): Promise<ProviderSessionBinding> {
    const b = this.binding(sessionId);
    if (this.runs.has(sessionId) || this.changingModel.has(sessionId))
      throw new ProviderFault('busy');
    const a = this.adapter(b.providerId);
    requireSupported(a, 'modelChange');
    this.changingModel.add(sessionId);
    try {
      const effective = await a.selectModel!(b.runtimeSessionId, modelId);
      this.binding(sessionId);
      const next = { ...b, modelId: effective };
      try{await commit?.(next);this.binding(sessionId);}catch(error){
        // A failed local persistence must not silently leave a different model.
        try{await a.selectModel!(b.runtimeSessionId,b.modelId);}catch{await a.release?.(b.runtimeSessionId).catch(()=>undefined);this.sessions.delete(sessionId);this.internalSessions.delete(sessionId);}
        throw error;
      }
      this.sessions.set(sessionId, next);
      return next;
    } catch(error) {
      if(error instanceof ProviderFault&&error.code==='model-state-uncertain'){this.sessions.delete(sessionId);this.internalSessions.delete(sessionId);}
      throw error;
    } finally {
      this.changingModel.delete(sessionId);
      a.workSettled?.();
    }
  }
  hasWork(providerId?: ProviderId): boolean {
    return [...this.changingModel].some(id=>!providerId||this.sessions.get(id)?.providerId===providerId)||[...this.adapters.values()].some(a=>(!providerId||a.descriptor.id===providerId)&&a.hasWork?.()) || [...this.runs.values()].some(
      (r) => !providerId || r.binding.providerId === providerId,
    );
  }
  async stopAndDisconnect(id:ProviderId,signOut:boolean):Promise<void>{
    if(this.disconnecting.has(id))throw new ProviderFault('busy');
    this.disconnecting.add(id);
    try{
      await this.cancelConnect(id);
      const a=this.adapter(id),runs=[...this.runs.values()].filter(r=>r.binding.providerId===id);
      await Promise.all(runs.map(r=>this.cancel(r.binding.sessionId)));
      await a.stopOwnedWork?.();
      const deadline=Date.now()+10000;
      while(this.hasWork(id)&&Date.now()<deadline){await new Promise(r=>setTimeout(r,50));await a.drainStoppedWork?.();}
      if(this.hasWork(id))throw new ProviderFault('busy','The original work has not stopped yet. Wait for its result and retry.');
      if(signOut){if(!a.signOut)throw new ProviderFault('unsupported');await a.signOut();}else await a.disconnect();
    }finally{this.disconnecting.delete(id);}
  }
  connect(id:ProviderId,mode?:'browser'|'device', beforeConnect?:()=>void):Promise<ProviderConnection>{
    const pending=this.connecting.get(id);if(pending)return pending;
    if(this.disconnecting.has(id))return Promise.reject(new ProviderFault('busy'));
    if(this.hasWork(id))return Promise.resolve(this.adapter(id).connection());
    beforeConnect?.();
    const work=this.adapter(id).connect(mode).finally(()=>{if(this.connecting.get(id)===work)this.connecting.delete(id);});
    this.connecting.set(id,work);return work;
  }
  async cancelConnect(id:ProviderId):Promise<void>{
    const pending=this.connecting.get(id),a=this.adapter(id);
    if(!a.cancelConnect){if(pending)throw new ProviderFault('busy');return;}
    await a.cancelConnect();
    if(pending&&this.connecting.get(id)===pending)this.connecting.delete(id);
  }
  async disconnect(id: ProviderId): Promise<void> {
    if (this.disconnecting.has(id))
      throw new ProviderFault(
        'busy',
        'Stop the active turn before disconnecting.',
      );
    this.disconnecting.add(id);
    try {
      if(this.connecting.has(id))await this.cancelConnect(id);
      if(this.hasWork(id))throw new ProviderFault('busy','Stop the active turn before disconnecting.');
      await this.adapter(id).disconnect();
      for (const release of this.quarantined.get(id) ?? []) release();
      this.quarantined.delete(id);
    } finally {
      this.disconnecting.delete(id);
    }
  }
  async signOut(id: ProviderId): Promise<void> {
    if (this.hasWork(id) || this.disconnecting.has(id) || this.connecting.has(id))
      throw new ProviderFault('busy', 'Finish or explicitly stop the active work before signing out.');
    const adapter = this.adapter(id);
    if (!adapter.signOut) throw new ProviderFault('unsupported', 'Official sign-out is unavailable for this runtime.');
    this.disconnecting.add(id);
    try { await adapter.signOut(); }
    finally { this.disconnecting.delete(id); }
  }
  async context(id:ProviderId,sessionId:string):Promise<ContextSnapshot|null>{
    const a=this.adapter(id),scope=a.connection();if(scope.state!=='connected')return null;
    const b=id==='muse'?undefined:this.binding(sessionId);
    if(b&&b.providerId!==id)throw new ProviderFault('stale-binding');
    const c=await a.context?.(b?.runtimeSessionId??sessionId);
    if(!c||!sameProviderScope(c,a.connection())||!sameProviderScope(scope,a.connection())||(b&&c.modelId!==b.modelId))return null;
    return {...c,sessionId};
  }
  async dispose(): Promise<void> {
    await Promise.allSettled(
      [...this.runs.values()].map(async (run) => {
        const a = this.adapter(run.binding.providerId);
        if (
          a.descriptor.stopBehavior !== 'remote-cancel' ||
          !a.cancel ||
          !sameProviderScope(run.binding, a.connection())
        )
          return;
        let timer: NodeJS.Timeout | undefined;
        try {
          await Promise.race([
            a.cancel(run.binding.runtimeSessionId),
            new Promise<void>((resolve) => {
              timer = setTimeout(resolve, 2000);
            }),
          ]);
        } finally {
          if (timer) clearTimeout(timer);
        }
      }),
    );
    const results = await Promise.allSettled(
      [...this.adapters.values()].map((a) => a.dispose()),
    );
    if (results.some((r) => r.status === 'rejected'))
      throw new ProviderFault(
        'timeout',
        'An owned provider runtime did not stop.',
      );
    for (const off of this.unsubscribe) off();
    this.listeners.clear();
    for (const held of this.quarantined.values())
      for (const release of held) release();
    this.quarantined.clear();
  }
}
