import { buildTurnInput } from '../turn-input.js';
import { randomUUID } from 'node:crypto';
import { museFinalResult, museResultInstruction } from './final-result.js';
import type { AuthService } from '../auth-service.js';
import type { HostService } from '../host-service.js';
import { ecoSessionMcpServers } from '../host-service.js';
import {
  emitEcoSessionToolExposure,
  resolveEcoSessionPolicy,
  type EcoSessionPolicyDecision,
} from '../eco-tool-subset.js';
import type {
  ProviderConnection,
  ProviderDescriptor,
  ProviderEvent,
  ProviderModel,
  ProviderUsageSnapshot,
} from '@muse-code-desktop/shared-contracts';
import type {
  AdapterSession,
  AdapterTurn,
  ProviderAdapter,
  ProviderInput,
  ProviderToolSurface,
  ProviderTurnResult,
} from './core.js';
import { ProviderFault } from './core.js';
import { sameProviderScope } from '@muse-code-desktop/shared-contracts';
import { contextSnapshot } from './context.js';
import { museQuota } from './quota.js';
import { isNewModelSelectionAllowed } from './model-selection-policy.js';

const yes = { state: 'supported' as const };
const absent = (reason: string) => ({ state: 'unavailable' as const, reason });

/**
 * Live Eco MCP session binding (beta.13.8, unit-seam for LM-01/LM-02;
 * Phase-3 session-open capability subset added beta.13.18).
 * OFF (or unwired/empty script) advertises zero Eco tools: null means the
 * session starts plain. ON yields exactly the 'muxcode-eco' server config;
 * the tool set itself is advertised by the server child (tools/list).
 *
 * Exposure selection is the deterministic session-open policy in
 * eco-tool-subset.ts: closed-vocabulary signals only, no inference, and any
 * uncertainty resolves to the full six-tool set (ALL6). A resolved subset
 * travels as MUXCODE_ECO_TOOL_ALLOWLIST; ALL6 serializes no allowlist, so
 * the fallback wire shape is byte-identical to before. Capability exposure
 * never grants authority — it only chooses which bounded schemas exist.
 */
export function ecoMcpServersForSession(
  enabled: boolean,
  projectPath: string,
  serverScript: string,
  signals?: {
    /** Explicit capability allowlist from structured session state. */
    readonly explicitCapabilities?: readonly string[];
    readonly lease?: import('../eco-revocation.js').EcoLease;
  },
): {
  servers: Record<string, import('../host-service.js').SessionMcpServerConfig>;
  toolDecision: EcoSessionPolicyDecision;
} | null {
  const decision = resolveEcoSessionPolicy({
    ecoEnabled: enabled,
    projectPresent: projectPath.trim().length > 0,
    explicitCapabilities: signals?.explicitCapabilities,
  });
  if (!enabled) {
    emitEcoSessionToolExposure(decision, []);
    return null;
  }
  if (!serverScript) throw new Error('ECO_HELPER_IDENTITY_UNAVAILABLE');
  emitEcoSessionToolExposure(decision, decision.toolNames);
  return {
    servers: ecoSessionMcpServers(projectPath, serverScript, {
      lease: signals?.lease,
      ...(decision.narrowed ? { toolAllowlist: decision.toolNames } : {}),
    }),
    toolDecision: decision,
  };
}
/** Inverse of host-service PERMISSION_TO_WIRE_MODE — kept local because the
 * wire vocabulary belongs to the Host contract, not the coordinator. */
function museWireModeToPermission(
  wire: string,
): import('@muse-code-desktop/shared-contracts').ProductPermission | null {
  return wire === 'onRequest' ? 'ask' : wire === 'promptUnmatched' ? 'scoped-auto' : wire === 'allowAll' ? 'full' : null;
}

/** A facade, never a second HostService, MuseClient, WSL or login owner. */
export class MuseProvider implements ProviderAdapter {
  private readonly reviewSessions=new Set<string>();
  readonly presentationContext = 'session' as const;
  readonly ownsDispatchFence=true as const;
  sessionIdentity(id:string){return this.hostFor(id).nativeSessionIdentity(id).sessionGeneration;}
  readOnlyReviewSurface():ProviderToolSurface{
    if(this.restricted===undefined)throw new ProviderFault('unavailable','The restricted Muse reviewer host is unavailable.');
    return{kind:'muse-mcp',mcpServers:{},nativeToolset:[],policyHash:'cross-review-no-tools-v1'};
  }
  readonly descriptor: ProviderDescriptor = {
    id: 'muse',
    name: 'Meta Muse',
    runtime: 'Official Muse runtime (native Windows)',
    usageRefresh: 'push',
    stopBehavior: 'local-observation',
    capabilities: {
      resume: yes,
      modelChange: yes,
      cancellation: yes,
      approvals: yes,
      usage: yes,
      images: yes,
      files: yes,
      commands: yes,
    },
  };
  private lastUsage: ProviderUsageSnapshot | undefined;
  private lastModels: readonly ProviderModel[] = [];
  private prewake: ReturnType<typeof setTimeout> | undefined;
  // Restricted lanes carry the same owner-configured idle contract as the
  // main host: same minutes (incl. 'never'), same auth gates, same busy
  // predicate. Sessions park durably and restore on demand. Until the first
  // configureAutoSleep call a lane keeps the fail-closed default — exactly
  // today's no-suspend behavior.
  private restrictedSleep: { minutes: 1|5|15|'never'; busy?:()=>boolean } | undefined;
  private readonly restrictedSleepApplied = new WeakSet<HostService>();
  private applyRestrictedAutoSleep(host: HostService, force = false): void {
    const cfg = this.restrictedSleep;
    if (cfg === undefined || (!force && this.restrictedSleepApplied.has(host))) return;
    this.restrictedSleepApplied.add(host);
    host.configureAutoSleep(cfg.minutes,
      () => !this.detached && !this.auth.isFlowActive() && !this.auth.isLogoutUnconfirmed?.() && this.auth.status(host.getStatus().state).lastProven,
      cfg.busy);
  }
  configureAutoSleep(minutes: 1|5|15|'never', busy?:()=>boolean): void {
    this.host.configureAutoSleep(minutes,()=>!this.detached && !this.auth.isFlowActive() && !this.auth.isLogoutUnconfirmed?.() && this.auth.status(this.host.getStatus().state).lastProven,busy);
    this.restrictedSleep = { minutes, busy };
    for (const laneHost of this.restricted?.hosts() ?? []) this.applyRestrictedAutoSleep(laneHost, true);
  }
  composerActivity(): void {
    if(this.detached || this.auth.isFlowActive() || !this.auth.status(this.host.getStatus().state).lastProven)return;
    this.host.idleActivity();
    if(!['suspended','suspending'].includes(this.host.transportState())||this.prewake)return;
    // First input wins; subsequent keystrokes do not postpone wake indefinitely.
    this.prewake=setTimeout(()=>{this.prewake=undefined;void this.host.awake().catch(()=>{this.changed();});},150);this.prewake.unref();
  }
  private cancelPrewake(): void {clearTimeout(this.prewake);this.prewake=undefined;}
  private generation = 1;
  private readonly runtimeId = randomUUID();
  private detached = false;
  private ordinaryDisconnect: Promise<boolean> | null = null;
  private connectionIntent = 0;
  private prepareRuntime:(()=>Promise<{state:string}>)|undefined;
  configureRuntimePreparation(prepare:()=>Promise<{state:string}>):void{this.prepareRuntime=prepare;}
  private wasConnected = false;
  private readonly usageOff: () => void;
  private catalogDiagnostics: import('@muse-code-desktop/shared-contracts').ProviderCatalogDiagnostics | undefined;
  private readonly turns = new Map<string, AdapterTurn>();
  private readonly projects=new Map<string,string>();
  private readonly preparing=new Map<string,{cancelled:boolean}>();
  private readonly listeners = new Set<(event: ProviderEvent) => void>();
  private bundled:import('./muse-bundled-skills.js').MuseBundledSkills|undefined;
  private ecoMcp: {
    isEnabled(): Promise<boolean>;
    lease(): Promise<import('../eco-revocation.js').EcoLease|null>;
    serverScript(): string;
    /**
     * Optional structured session-open capability signal (closed vocabulary
     * tokens; see eco-tool-subset.ts). Absent/undefined result => ALL6.
     */
    sessionCapabilities?(): readonly string[] | undefined;
  } | undefined;
  /** Wire the official Eco session-MCP path (absent = Eco unwired, plain sessions). */
  configureEcoMcp(eco: {
    isEnabled(): Promise<boolean>;
    lease(): Promise<import('../eco-revocation.js').EcoLease|null>;
    serverScript(): string;
    sessionCapabilities?(): readonly string[] | undefined;
  }): void {
    this.ecoMcp = eco;
  }
  private async ecoMcpFor(
    projectPath: string,
  ): Promise<{ servers: Record<string, import('../host-service.js').SessionMcpServerConfig> } | null> {
    if (!this.ecoMcp) return null;
    if (!(await this.ecoMcp.isEnabled())) return null;
    const lease=await this.ecoMcp.lease();if(!lease)return null;
    return ecoMcpServersForSession(
      await this.ecoMcp.isEnabled(),
      projectPath,
      this.ecoMcp.serverScript(),
      { explicitCapabilities: this.ecoMcp.sessionCapabilities?.(), lease },
    );
  }
  configureSkills(skills:import('./muse-bundled-skills.js').MuseBundledSkills):void{this.bundled=skills;}
  isBundledRuntimeSkill(id:string,path:string|null):boolean{return this.bundled?.ownsRuntimeRow(id,path,'native')??false;}
  reservesBundledIdentity(id:string):boolean{return this.bundled?.reservesIdentity(id,'native')??false;}
  async bundledSkills():Promise<import('@muse-code-desktop/shared-contracts').ProviderSkillsReport>{if(!this.bundled)throw new ProviderFault('unavailable');return this.bundled.report();}
  async setBundledSkillEnabled(id:string,enabled:boolean):Promise<void>{if(!this.bundled)throw new ProviderFault('unavailable');if(this.preparing.size||this.turns.size)throw new ProviderFault('busy');await this.host.changeSkills(()=>this.bundled!.setEnabled(id,enabled));}
  async prepareSkillInput(text:string,selections:readonly import('@muse-code-desktop/shared-contracts').SkillSelection[]=[],projectPath?:string):Promise<void>{
    return this.host.withLiveHost(()=>this.prepareSkillInputCore(text,selections,projectPath));
  }
  private async prepareSkillInputCore(text:string,selections:readonly import('@muse-code-desktop/shared-contracts').SkillSelection[]=[],projectPath?:string):Promise<void>{
    await this.host.awake();
    const scope=this.connection();if(selections.some(s=>s.providerId!=='muse'||!sameProviderScope(s.scope,scope)))throw new ProviderFault('stale-binding');
    await this.bundled?.prepare(text,selections,projectPath?await this.workspace(projectPath):undefined);
    if(!sameProviderScope(scope,this.connection())||this.connection().state!=='connected')throw new ProviderFault('stale-binding');
  }
  constructor(
    readonly host: HostService,
    readonly auth: AuthService,
    private readonly workspace: (path: string) => Promise<string>,
    private readonly connectionId: string = randomUUID(),
    /**
     * Restricted native lane (role-scoped sessions): a SEPARATE `muse serve`
     * process launched with `--disable-shell --disable-write` — the only
     * supported mechanism that removes the provider-native shell/PowerShell
     * and workspace-write tools (serve fixes the native toolset for the
     * host lifetime; nothing on the session wire can). `ensure` lazily
     * starts it; `host` lets lifecycle/counts include it. Absent => pinned
     * role sessions fail closed, never a fallback to the full host.
     */
    private readonly restricted?: {
      /** Lazily starts (or returns) the restricted host serving EXACTLY
       * `nativeToolset` — distinct toolsets get distinct hosts because the
       * native catalog is a host-lifetime contract, not a wire field. */
      readonly ensure: (nativeToolset: readonly string[]) => Promise<HostService>;
      /** Every restricted host already spawned (lifecycle/counts). */
      readonly hosts: () => readonly HostService[];
    },
  ) {
    this.usageOff = this.host.onSubscriptionUsage?.(raw => {
      const scope = this.connection();
      if (scope.state !== 'connected' || !this.host.subscriptionUsageAvailable?.()) return;
      const event: ProviderEvent = { type: 'usage', usage: this.lastUsage=museQuota(scope, raw, 'usage/changed') };
      for (const fn of this.listeners) fn(event);
    }) ?? (() => {});
  }
  /** Sessions opened on a restricted host route every call there. */
  private readonly sessionHosts = new Map<string, HostService>();
  // Opening/resuming and the final restricted release share one ownership
  // boundary. A new demand cannot acquire a host halfway through its close.
  private restrictedLifecycle: Promise<void> = Promise.resolve();
  private readonly restrictedIdle = new Map<HostService, ReturnType<typeof setTimeout>>();
  private cancelRestrictedIdle(host: HostService): void {
    clearTimeout(this.restrictedIdle.get(host)); this.restrictedIdle.delete(host);
  }
  private releaseRestrictedAfterGrace(host: HostService): void {
    this.cancelRestrictedIdle(host);
    const timer = setTimeout(() => {
      void this.restrictedOperation(async () => {
        if (this.restrictedIdle.get(host) !== timer) return;
        this.restrictedIdle.delete(host);
        if (![...this.sessionHosts.values()].includes(host) && !host.hasWork()) await host.stop();
      }).catch(() => console.warn('Restricted Muse idle close failed; retry normal shutdown.'));
    }, 30_000);
    timer.unref?.(); this.restrictedIdle.set(host, timer);
  }
  private restrictedOperation<T>(work: () => Promise<T>): Promise<T> {
    const pending = this.restrictedLifecycle.then(work, work);
    this.restrictedLifecycle = pending.then(() => undefined, () => undefined);
    return pending;
  }
  private hostFor(sessionId: string): HostService {
    return this.sessionHosts.get(sessionId) ?? this.host;
  }
  restoreIntent(enabled:boolean):void {this.detached=!enabled;}
  hasWork():boolean{return this.preparing.size>0||this.turns.size>0||(this.host.hasWork?.()??false)||(this.restricted?.hosts().some(h=>h.hasWork?.())??false);}
  workSettled():void{this.host.idleActivity?.();}
  async stopOwnedWork():Promise<void>{this.host.stopOwnedWork();for(const h of this.restricted?.hosts()??[])h.stopOwnedWork();await this.host.stopUnadoptedInterruptedWork?.();}
  async drainStoppedWork():Promise<void>{await this.host.stopUnadoptedInterruptedWork?.();}
  connection(): ProviderConnection {
    const h = this.host.getStatus(),
      a = this.auth.status(h.state);
    const transport = this.host.transportState?.() ?? 'active';
    const available = a.lastProven && transport !== 'active' && !this.auth.isFlowActive();
    const state = this.detached
      ? 'disconnected'
      : this.auth.isLogoutUnconfirmed?.() ? 'attention'
      : (a.state === 'authenticated' && h.state === 'ready') || available
        ? 'connected'
        : this.auth.isFlowActive()||(h.state==='starting'&&transport==='active')
          ? 'connecting'
          : a.lastProven
            ? 'attention'
            : 'disconnected';
    if (this.wasConnected && state !== 'connected') { this.generation++; this.lastUsage=undefined; this.host.clearSubscriptionUsage?.(); }
    this.wasConnected = state === 'connected';
    return {
      providerId: 'muse',
      connectionId: this.connectionId,
      generation: this.generation,
      runtimeId: this.runtimeId,
      state,
      connectionEnabled: !this.detached,
      requiresSignIn:this.auth.isLogoutUnconfirmed?.()===true,
      authentication: this.auth.isLogoutUnconfirmed?.() ? 'error' : this.auth.isFlowActive() ? 'signing-in' : a.state === 'authenticated' || available ? 'signed-in' : a.lastProven ? 'unknown' : 'signed-out',
      runtimeHealth: transport==='error'||h.state==='failed'?'failed':transport!=='active'?transport:h.state==='ready'?'ready':h.state==='starting'?'starting':'stopped',
      // Account identity (Pass-05 §24): MSP 1.3.0 exposes no account/read
      // method — the official device-flow proof (host-proven 'authenticated')
      // IS the signed-in subscription runtime. One official profile exists
      // per machine, so a stable non-secret sentinel scopes bindings
      // truthfully without reading tokens or auth.json.
      ...(a.state === 'authenticated' || available
        ? { accountId: 'meta-official-profile', accountLabel: 'Meta account (official sign-in)' }
        : {}),
      detail: this.detached&&a.lastProven?'Muse is disconnected. Reconnect retains official authentication.':h.diagnosticsCode==='HOST_TRANSPORT_CLOSED'?'Muse stopped unexpectedly. Your saved chats and draft are retained. Reconnect to continue; interrupted work is not retried.':transport==='suspended'?'Muse is sleeping. Typing or sending wakes it automatically.':transport==='suspending'?'Muse is going to sleep.':transport==='waking'?'Muse is waking and restoring your sessions.':transport==='error'?'Muse could not restore its sessions. Your draft is retained; retry Send.':a.detail,
      version: h.museVersion,
      catalogDiagnostics: this.catalogDiagnostics?.generation === this.generation && state === 'connected' ? this.catalogDiagnostics : undefined,
    };
  }
  async inspect(): Promise<ProviderConnection> {
    return this.connection();
  }
  changed(): void {
    if((this.host.transportState?.()??'active')!=='active' && (this.auth.isFlowActive() || !this.auth.status(this.host.getStatus().state).lastProven || this.auth.isLogoutUnconfirmed?.())){
      this.cancelPrewake();void this.host.stop().catch(()=>undefined);
    }
    this.host.recheckIdle?.();
    const event: ProviderEvent = {
      type: 'connection',
      connection: this.connection(),
    };
    for (const fn of this.listeners) fn(event);
  }
  async connect(): Promise<ProviderConnection> {
    // A reconnect cannot reuse the ordinary transport while its explicit
    // disconnect is still closing it. Runtime preparation remains the
    // existing single-flight runtime:repair path, with unchanged auth proof.
    const intent = ++this.connectionIntent;
    await this.ordinaryDisconnect;
    if (intent !== this.connectionIntent) return this.connection();
    this.detached = false;
    // Existing proof needs runtime preparation, never another login.
    if (!this.auth.status(this.host.getStatus().state).lastProven) {
      const r = await this.auth.beginLogin();
      if (!r.started) throw new ProviderFault('auth-required', r.message);
    } else if(this.prepareRuntime&&(this.host.transportState?.()??'active')==='active'&&this.host.getStatus().state!=='ready'){
      if(this.hasWork())throw new ProviderFault('busy','Wait for the interrupted work to settle before reconnecting Muse.');
      const status=await this.prepareRuntime();
      if(intent!==this.connectionIntent||this.detached||!this.auth.status(this.host.getStatus().state).lastProven)return this.connection();
      if(status.state!=='ready')throw new ProviderFault('transport','Muse could not reconnect. Your draft is retained. Try Reconnect again.');
    }
    this.changed();
    return this.connection();
  }
  async cancelConnect(): Promise<void> {
    this.connectionIntent++;
    if(this.host.getStatus().state==='starting'&&(this.host.transportState?.()??'active')==='active')this.detached=true;
    this.auth.cancelLogin();
    await this.host.cancelPendingStart?.();
    this.changed();
  }
  async disconnect(): Promise<void> {
    this.cancelPrewake();
    this.host.invalidatePendingStarts?.();
    this.connectionIntent++;
    this.detached = true;
    this.generation++;
    // Disconnect already invalidates bindings and suspends provider usage.
    // Retain authenticated credentials/durable sessions, but do not retain
    // an unused ordinary process. Direct busy callers still detach safely;
    // they never close pending preparation, native work, or sign-in flows.
    const closing = this.preparing.size || this.turns.size || this.auth.isFlowActive()
      ? Promise.resolve(false) : this.host.stopIfIdle();
    this.ordinaryDisconnect = closing;
    // Publish only after installing the close barrier: a synchronous status
    // observer is allowed to request reconnect without racing this close.
    this.changed();
    try { await closing; }
    finally { if (this.ordinaryDisconnect === closing) this.ordinaryDisconnect = null; }
  }
  async signOut(): Promise<void> {
    this.cancelPrewake();
    this.connectionIntent++;this.host.invalidatePendingStarts?.();
    this.detached=true;this.generation++;this.changed();
    try {await this.auth.signOut();await this.host.stop();}
    finally {this.changed();}
  }
  async models(sessionId?: string): Promise<readonly ProviderModel[]> {
    const scope = this.connection();
    if (scope.state !== 'connected') return [];
    if((this.host.transportState?.()??'active')!=='active')return this.lastModels.filter(m=>sameProviderScope(m,scope));
    // Official model/list allows an omitted sessionId. Prefer session
    // context for the active marker, then discover globally without creating
    // a session, conversation or project just to populate the picker.
    const candidates: Array<string | undefined> =
      sessionId !== undefined && sessionId !== ''
        ? [sessionId]
        : [];
    const live = this.host.anyLiveSessionId();
    if (live !== null && !candidates.includes(live)) candidates.push(live);
    candidates.push(undefined);
    let lastError: unknown = null;
    for (const id of candidates) {
      try {
        const catalog = await this.host.modelCatalog(id);
        if (!sameProviderScope(scope, this.connection()))
          throw new ProviderFault('stale-binding');
        if (catalog.unavailable)
          throw new ProviderFault('transport', catalog.unavailable);
        const models = catalog.models.filter((m) => isNewModelSelectionAllowed('muse', m.id)).map((m) => ({
          ...scope,
          modelId: m.id,
          displayName: m.label,
          isDefault: m.isDefault,
          reasoning: m.reasoning??museReasoning(m.id,scope.version??'unknown'),
          capabilities: {
            images: true,
            ...(m.contextLimit === null
              ? {}
              : { contextLimit: m.contextLimit }),
          },
        }));
        const next: NonNullable<typeof this.catalogDiagnostics> = {
          source: 'Muse model/list', runtimeVersion:scope.version, pages:1, profile:catalog.profile, catalogSource:catalog.source, observedAt:new Date().toISOString(), runtimeId:scope.runtimeId, generation:scope.generation,
          rows:catalog.models.map((m,index)=>({index,id:m.id,name:m.label,decision:isNewModelSelectionAllowed('muse',m.id)?'included':'retired',capabilitiesPresent:m.contextLimit!==null,billingPresent:m.billingPresent})),
          normalizedModelIds:models.map(m=>m.modelId), classification:models.length===0?'EMPTY_CATALOG':models.length===1?'UPSTREAM_SINGLE_AVAILABLE_MODEL':'MULTIPLE_AVAILABLE_MODELS',
        };
        if (JSON.stringify({...this.catalogDiagnostics,observedAt:undefined})!==JSON.stringify({...next,observedAt:undefined})) { this.catalogDiagnostics=next; this.changed(); }
        return this.lastModels=models;
      } catch (err) {
        // Generation drift invalidates every candidate: abort so a late
        // result can never repopulate a newer provider generation.
        if (err instanceof ProviderFault && err.code === 'stale-binding')
          throw err;
        lastError = err;
      }
    }
    if (lastError instanceof ProviderFault) throw lastError;
    throw new ProviderFault(
      'transport',
      lastError instanceof Error ? lastError.message : 'The Muse model catalog could not be read.',
    );
  }
  async create(
    projectPath: string,
    modelId?: string,
    signal?: { initialRequest?: string; toolSurface?: ProviderToolSurface; purpose?: 'read-only-review' },
  ): Promise<AdapterSession> {
    return signal?.toolSurface?.kind === 'muse-mcp'
      ? this.restrictedOperation(() => this.createCore(projectPath, modelId, signal))
      : this.host.withLiveHost(()=>this.createCore(projectPath, modelId, signal));
  }
  private async createCore(
    projectPath: string, modelId?: string,
    signal?: { initialRequest?: string; toolSurface?: ProviderToolSurface; purpose?: 'read-only-review' },
  ): Promise<AdapterSession> {
    const mapped = await this.workspace(projectPath);
    // Role-scoped surface pin (Trading isolation): the invocation's
    // compiled MCP binding REPLACES the generic Eco surface — a role-scoped
    // seat must never see the unscoped tool set alongside its own.
    if (signal?.toolSurface !== undefined && signal.toolSurface.kind !== 'muse-mcp')
      throw new ProviderFault('unsupported');
    // Eco through the official session-MCP path when ON: the session
    // starts with the Eco MCP server bound (TrustedEcoExecutor reader),
    // so Muse invokes Eco as a real tool with approvals — never a
    // fenced-block custom seam. Plain sessions are unchanged.
    const pinned = signal?.toolSurface?.kind === 'muse-mcp' ? signal.toolSurface.mcpServers : null;
    // Role-scoped (muse-mcp pinned) sessions live on the RESTRICTED host:
    // no shell/PowerShell, no workspace writes — enforced by the host's own
    // serve flags, not by prompt text or UI rejection. No lane => fail
    // closed; the unscoped host never substitutes.
    let host = this.host;
    if (pinned !== null) {
      if (this.restricted === undefined)
        throw new ProviderFault('unavailable', 'Role-scoped Muse sessions require the restricted native host (shell/write tools disabled).');
      host = await this.restricted.ensure(signal?.toolSurface?.kind === 'muse-mcp' ? signal.toolSurface.nativeToolset ?? [] : []);
      this.applyRestrictedAutoSleep(host);
      this.cancelRestrictedIdle(host);
    }
    const eco = pinned === null ? await this.ecoMcpFor(projectPath) : null;
    const opened = pinned !== null
      ? await host.openSessionWithMcp(mapped, pinned)
      : eco
        ? await this.host.openSessionWithMcp(mapped, eco.servers)
        : await this.host.openSession(mapped);
    if (pinned !== null) this.sessionHosts.set(opened.id, host);
    this.projects.set(opened.id,projectPath);
    if(signal?.purpose==='read-only-review')this.reviewSessions.add(opened.id);
    let effective =
      (await host.modelCatalog(opened.id)).effectiveModelId ?? '';
    if (modelId) {
      try {
        const r = await host.selectModel(opened.id, modelId);
        if (!r.applied || r.effectiveModelId !== modelId)
          throw new ProviderFault('unsupported', 'Muse did not preserve the selected model and privacy profile.');
        effective = r.effectiveModelId;
      } catch {
        await this.releaseCore(opened.id);
        throw new ProviderFault('unsupported', 'Muse did not preserve the selected model and privacy profile.');
      }
    }
    return { id: opened.id, modelId: effective };
  }
  async resume(
    runtimeSessionId: string,
    projectPath: string,
    modelId: string,
    signal?: { toolSurface?: import('./core.js').ProviderToolSurface },
  ): Promise<AdapterSession> {
    return signal?.toolSurface?.kind === 'muse-mcp'
      ? this.restrictedOperation(() => this.resumeCore(runtimeSessionId, projectPath, modelId, signal))
      : this.host.withLiveHost(()=>this.resumeCore(runtimeSessionId, projectPath, modelId, signal));
  }
  private async resumeCore(
    runtimeSessionId: string, projectPath: string, modelId: string,
    signal?: { toolSurface?: ProviderToolSurface },
  ): Promise<AdapterSession> {
    await this.workspace(projectPath);
    // A session created under a pinned muse-mcp surface lives on the
    // restricted lane for its nativeToolset — resume it there, never on the
    // unrestricted host (which would re-expose shell/write tools). The
    // session's stored MCP config (Eco or not) is unchanged on resume; the
    // caller's surface key already proved it still matches.
    const pinned =
      signal?.toolSurface === undefined
        ? null
        : signal.toolSurface.kind === 'muse-mcp'
          ? signal.toolSurface
          : (() => { throw new ProviderFault('unsupported'); })();
    const host = pinned === null
      ? this.host
      : await (this.restricted?.ensure(pinned.nativeToolset ?? []) ??
          Promise.reject(new ProviderFault('unavailable', 'Role-scoped Muse sessions require the restricted native host (shell/write tools disabled).')));
    if (pinned !== null) { this.applyRestrictedAutoSleep(host); this.cancelRestrictedIdle(host); }
    const opened = await host.resumeSession(runtimeSessionId);
    if (pinned !== null) this.sessionHosts.set(opened.id, host);
    this.projects.set(opened.id,projectPath);
    const effective = (await host.modelCatalog(opened.id)).effectiveModelId ?? '';
    if (modelId && effective !== modelId) {
      await this.releaseCore(opened.id);
      throw new ProviderFault('session-unresumable', 'Muse did not preserve this session’s model and privacy profile. The saved session has been retained.');
    }
    return {
      id: opened.id,
      modelId: effective,
    };
  }
  async send(
    sessionId: string,
    input: ProviderInput,
    sink: AdapterTurn,
  ): Promise<ProviderTurnResult> {
    this.turns.set(sessionId, sink);const preparation={cancelled:false};this.preparing.set(sessionId,preparation);
    try {
      await this.hostFor(sessionId).awake();
      if(preparation.cancelled)return {text:'',stopped:true};
      if (input.expectedResultContract && !input.resultScopeId) throw new ProviderFault('invalid-input');
      const prompt = input.text + (input.expectedResultContract ? museResultInstruction(input.expectedResultContract, input.resultScopeId!) : '');
      if(!!input.readOnlyReview!==this.reviewSessions.has(sessionId))throw new ProviderFault('invalid-input');
      if(!input.readOnlyReview)await this.prepareSkillInput(prompt,input.skillSelections,this.projects.get(sessionId));
      if(preparation.cancelled)return {text:'',stopped:true};
      if(this.preparing.get(sessionId)!==preparation)throw new ProviderFault('stale-binding');
      this.preparing.delete(sessionId);
      const result = await this.hostFor(sessionId).sendTurn(
        sessionId,
        prompt,
        sink.delta,
        input.images?.length ? buildTurnInput(prompt, [], input.images.map((url, i) => {
          const m = /^data:(image\/(?:png|jpeg|gif|webp));base64,([A-Za-z0-9+/]+={0,2})$/.exec(url);
          if (!m) throw new ProviderFault('invalid-input', 'Invalid image payload.');
          return {displayName: 'Image ' + (i + 1), mediaType: m[1]!, base64Data: m[2]!};
        })).input : undefined,
        sink.activity,
        input.reasoning,
        sink.reasoning,
        input.expectedResultContract !== undefined,
        input.readOnlyReview === true,
      );
      return { text: result.text, stopped: result.stopped,
        ...(input.expectedResultContract ? { finalResult: museFinalResult(result.nativeSessionId ?? '', result.turnId, result.completedAgentItems ?? [], result.stopped, input.expectedResultContract, input.resultScopeId!) } : {}),
      };
    } finally {
      this.turns.delete(sessionId);
      if(this.preparing.get(sessionId)===preparation)this.preparing.delete(sessionId);
      this.host.idleActivity?.();
    }
  }
  /** Existing IPC ApprovalSink forwards facts here; it remains the only sink. */
  approvalRequested(
    sessionId: string,
    approval: import('@muse-code-desktop/shared-contracts').ApprovalPrompt,
  ): void {
    this.turns.get(sessionId)?.approval(
      approval.approvalId,
      approval.toolName,
      approval.summary,
      approval.choices.map((c) => ({ id: c.choiceId, label: c.label, decision: c.decision })),
      approval.subject,
    );
  }
  approvalResolved(sessionId: string, approvalId: string): void {
    this.turns.get(sessionId)?.resolved(approvalId);
  }
  /** Coordinator surface used by MuxBot owned sessions: the host owns the
   * wire permission command (`session/setApprovalMode`); the adapter
   * projects ProductPermission <-> wire mode and refuses silently-applied
   * fallbacks — an unconfirmed mode is a fault, never a quiet substitute. */
  approvalModeOf(runtimeSessionId: string): import('@muse-code-desktop/shared-contracts').ProductPermission | 'unknown' {
    const st = this.hostFor(runtimeSessionId).permissionState(runtimeSessionId);
    const fromWire = st.effectiveMode === null ? null : museWireModeToPermission(st.effectiveMode);
    return fromWire ?? 'unknown';
  }
  async setApprovalMode(
    runtimeSessionId: string,
    mode: import('@muse-code-desktop/shared-contracts').ProductPermission,
  ): Promise<import('@muse-code-desktop/shared-contracts').ProductPermission> {
    const report = await this.hostFor(runtimeSessionId)
      .setPermission(runtimeSessionId, mode)
      .catch((err: unknown) => {
        throw new ProviderFault('unsupported', err instanceof Error ? err.message : String(err));
      });
    const effective = report.effectiveMode === null ? null : museWireModeToPermission(report.effectiveMode);
    if (effective !== mode)
      throw new ProviderFault(
        'unsupported',
        `Permission mode "${mode}" was not confirmed by the Muse runtime (effective: ${report.effectiveMode ?? 'none'}).`,
      );
    return mode;
  }
  async cancel(sessionId: string): Promise<void> {
    const pending=this.preparing.get(sessionId);if(pending)pending.cancelled=true;
    this.hostFor(sessionId).stopTurn(sessionId);
  }
  /** Coordinator teardown lane (core.ts release): drop the session→host
   * binding so a freed restricted session stops routing. */
  async release(sessionId: string): Promise<void> {
    if (this.sessionHosts.has(sessionId))
      return this.restrictedOperation(() => this.releaseCore(sessionId));
    return this.releaseCore(sessionId);
  }
  private async releaseCore(sessionId: string): Promise<void> {
    const host = this.sessionHosts.get(sessionId);
    // Explicit final-reference release, not a timer-based guess that an open
    // conversation is idle. Unsettled Stop/approval/operation leases prevent
    // closing; ordinary Muse is never affected by this scoped cleanup.
    if (host && ![...this.sessionHosts].some(([id, value]) => id !== sessionId && value === host))
      this.releaseRestrictedAfterGrace(host);
    this.reviewSessions.delete(sessionId);
    this.sessionHosts.delete(sessionId);
    this.projects.delete(sessionId);
    this.preparing.delete(sessionId);
    this.turns.delete(sessionId);
  }
  async decide(
    _sessionId: string,
    approvalId: string,
    choice: string,
  ): Promise<void | 'submitted'> {
    const r = await this.hostFor(_sessionId).decideApproval(approvalId, choice);
    // A nonterminal receipt means the approval stays pending for the next
    // stage — 'submitted' keeps the coordinator's pending entry open.
    return r?.terminal === false ? 'submitted' : undefined;
  }
  async selectModel(sessionId: string, modelId: string): Promise<string> {
    const r = await this.hostFor(sessionId).selectModel(sessionId, modelId);
    if (!r.applied) throw new ProviderFault('unsupported', r.note);
    return r.effectiveModelId ?? modelId;
  }
  async usage(): Promise<ProviderUsageSnapshot> {
    const scope = this.connection();
    if (scope.state !== 'connected') return { ...museQuota(scope, undefined), unavailableReason: 'disconnected' };
    if((this.host.transportState?.()??'active')!=='active')return this.lastUsage && sameProviderScope(scope,this.lastUsage)
      ? {...this.lastUsage,state:'stale',freshness:'last-observed',detail:'Muse is sleeping. Last observed subscription data.'}
      : {...museQuota(scope,undefined),detail:'Muse is sleeping. No subscription data has been observed.'};
    // Qualification is tied to the installed stable protocol, not a newer website or SDK guess.
    if (!this.host.subscriptionUsageAvailable?.()) return { ...museQuota(scope, undefined), unavailableReason: 'not-exposed', detail: 'Subscription usage is not qualified for this Muse protocol fingerprint.' };
    const raw = await this.host.subscriptionUsage();
    if (!sameProviderScope(scope, this.connection())) throw new ProviderFault('stale-binding');
    return this.lastUsage=museQuota(scope, raw);
  }
  async context(sessionId:string):Promise<import('@muse-code-desktop/shared-contracts').ContextSnapshot|null>{
    const scope=this.connection();if(scope.state!=='connected')return null;
    const r=this.hostFor(sessionId).sessionUsage(sessionId);if(!r.context&&r.usage===null)return null;
    // F06: attach the last-turn exact counters (tokenUsage.usage) — the
    // counted-once total is the runtime's own, cacheRead never added on top.
    return {
      ...contextSnapshot(scope,sessionId,r.modelId??'',`Muse ${scope.version??''} session/contextUsage`,r.context?.usedTokens,r.context?.windowTokens,r.fetchedAt),
      ...(r.usage !== null ? { usage: r.usage } : {}),
    };
  }
  subscribe(fn: (event: ProviderEvent) => void): () => void {
    this.listeners.add(fn);
    return () => this.listeners.delete(fn);
  }
  async dispose(): Promise<void> {
    this.cancelPrewake();this.host.disposeAutoSleep?.();
    for (const laneHost of this.restricted?.hosts() ?? []) laneHost.disposeAutoSleep?.();
    for (const host of this.restrictedIdle.keys()) this.cancelRestrictedIdle(host);
    this.usageOff();
    this.listeners.clear(); /* Existing composition owns host/auth disposal. */
  }
}
import {museReasoning} from './reasoning.js';
