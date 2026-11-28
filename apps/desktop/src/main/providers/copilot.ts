import { randomUUID } from 'node:crypto';
import type { CopilotMuxBoostTools } from '../muxboost/copilot-tools.js';
import { SUPPLEMENT_LIMITS } from '../../muxboost/pass2-contracts.js';
import { ToolPresentation } from './tool-presentation.js';
import { copilotCatalog } from './copilot-catalog.js';
import {rememberReasoningModels,prepareReasoning} from './reasoning.js';
import { resolve } from 'node:path';
import {
  sameProviderScope,
  extractSkillMentions,
  type ProviderDescriptor,
  type ProviderConnection,
  type ProviderModel,
  type ProviderUsageSnapshot,
} from '@muse-code-desktop/shared-contracts';
import {
  ProviderFault,
  type AdapterSession,
  type AdapterTurn,
  type ProviderInput,
  type ProviderToolSurface,
} from './core.js';
import { NativeProvider } from './native-provider.js';
import { isConnectorToolName } from '../connector-tools.js';
import type { RpcFactory, RpcObject, RpcPeer } from './rpc.js';
import type { CopilotLogin, LoginProcess } from './copilot-login.js';
import { copilotQuota } from './quota.js';
import {
  assertApprovalMode,
  copilotAutoEligible,
  copilotManagedRequired,
} from './approval-modes.js';
import type { ProductPermission } from '@muse-code-desktop/shared-contracts';
import { contextSnapshot } from './context.js';
import { officialCopilotHost } from './copilot-auth.js';
import type { ContextSnapshot } from '@muse-code-desktop/shared-contracts';
import type { BundledSkillStore } from './bundled-skill-store.js';
const yes = { state: 'supported' as const };

/**
 * Upstream SDK errors meaning the persisted session id is gone (unknown,
 * expired, or invalid on a fresh server process) as opposed to a
 * transient transport/auth failure that may succeed on retry.
 */
export function isUnresumableError(error: unknown): boolean {
  const detail =
    error instanceof ProviderFault
      ? `${error.code} ${error.message}`
      : error instanceof Error
        ? error.message
        : String(error ?? '');
  // Explicit dead-session meaning only. The installed failure showed a
  // generic-transport dead end when the persisted native session was gone
  // but the error surfaced outside session.resume (post-resume
  // verification calls), so the patterns cover the whole resume path —
  // never bare transport noise, which keeps its retry semantics.
  return /\bsession[^a-z0-9]{0,6}(?:is\s+)?(not\s*found|unknown|expired|gone|invalid|missing|no\s*longer\s*(valid|active|available|exists?)|closed|unavailable|not\s*active)\b|\bno\s*such\s*session\b|\bunknown\s*session\b|\binvalid\s*session\b|\bno\s*active\s*session\b|\bsession\s*does\s*not\s*exist\b/i.test(
    detail,
  );
}
/** Project containment for the Approve-for-me risk reviewer. */
function insideSessionProject(
  project: string | undefined,
  target: string,
): boolean {
  if (!project) return false;
  const base = project.replace(/\\/g, '/').replace(/\/+$/, '').toLowerCase();
  const norm = target.replace(/\\/g, '/');
  if (/^(?:[A-Za-z]:\/|\/)/.test(norm)) {
    const low = norm.toLowerCase();
    return low === base || low.startsWith(base + '/');
  }
  return !norm.split('/').includes('..');
}
type Run = {
  muxController: AbortController;
  muxRequests: Map<string, AbortController>;
  muxToolIds: Set<string>;
  peer: RpcPeer;
  sink: AdapterTurn;
  messageId?: string;
  root?: string;
  text: string;
  queue: RpcObject[];
  ids: Set<string>;
  resolve: (r: { text: string; stopped: boolean }) => void;
  reject: (e: Error) => void;
  stopping: boolean;
};
/** Version-pinned SDK v1.0.13 wire compatibility shim: CLI 1.0.83 / protocol 3. */
export class CopilotProvider extends NativeProvider {
  readonly presentationContext = 'session' as const;
  private muxBoost?: CopilotMuxBoostTools;
  configureMuxBoost(tools: CopilotMuxBoostTools): void { this.muxBoost = tools; }
  readonly descriptor: ProviderDescriptor = {
    id: 'copilot',
    name: 'GitHub Copilot',
    runtime: 'Official GitHub Copilot CLI · protocol 3',
    stopBehavior: 'remote-cancel',
    capabilities: {
      resume: yes,
      modelChange: yes,
      cancellation: yes,
      approvals: yes,
      usage: yes,
      images: yes,
      files: yes,
      commands: {
        state: 'unavailable',
        reason: 'Provider commands are not exposed as app commands.',
      },
    },
  };
  private loginProcess: LoginProcess | undefined;
  private loginAttempt: string | undefined;
  private readonly sessions = new Map<
    string,
    { model: string; generation: number; skillsKey: string; project: string; muxTools: readonly string[] }
  >();
  private readonly runs = new Map<string, Run>();
  private readonly toolPresentations = new WeakMap<Run, ToolPresentation>();
  private readonly approvals = new Map<
    string,
    { sessionId: string; run: Run; requestId: string }
  >();
  /**
   * Unified approval mode per session (beta.12). Keyed by native session
   * id so a resumed session keeps its mode AND its permission handler:
   * turnEvent routes by session id on this instance, so resume reattaches
   * the selected handler automatically. Entries survive release/resume
   * and are dropped only on disconnect/invalidate.
   */
  private readonly approvalModes = new Map<string, ProductPermission>();
  private reading: Promise<void> | null = null;
  private catalogState:NonNullable<ProviderConnection['catalogState']>='unknown';
  private accessState:NonNullable<ProviderConnection['accessState']>='unknown';
  private connectionIssue:ProviderConnection['connectionIssue'];
  private catalogDiagnostics: ProviderConnection['catalogDiagnostics'];
  private catalogFingerprint: string | undefined;
  override connection():ProviderConnection{const c=super.connection();return {...c,catalogState:this.catalogState,accessState:this.accessState,connectionIssue:this.connectionIssue,catalogDiagnostics:this.catalogDiagnostics?.generation===c.generation&&this.catalogDiagnostics.runtimeId===c.runtimeId&&this.catalogState==='ready'?this.catalogDiagnostics:undefined};}
  private readonly openingSessions = new Set<string>();
  private readonly busyResumes = new Set<string>();
  private readonly failedOpens = new Map<string, RpcPeer>();
  private readonly contexts=new Map<string,ContextSnapshot>();
  private readonly contextParents=new Map<string,Set<string>>();
  async context(id:string):Promise<ContextSnapshot|null>{return this.contexts.get(id)??null;}
  private recordContext(sessionId:string,data:RpcObject,runId?:string):void{
    const s=this.sessions.get(sessionId);if(!s||s.generation!==this.generation)return;
    const c=contextSnapshot(this.connection(),sessionId,s.model,'Copilot 1.0.83 session.usage_info',data.currentTokens,data.tokenLimit,undefined,runId);
    this.contexts.set(sessionId,c);this.publish({type:'context',context:c});
  }
  constructor(
    factory: RpcFactory | null,
    connectionId?: string,
    private loginFactory?: CopilotLogin,
    /** Official SDK 1.0.13 / CLI 1.0.83 session skill configuration. */
    readonly skills?: BundledSkillStore,
    private readonly configDirectory?: string,
  ) {
    super(factory, connectionId);
  }
  configureLogin(factory: CopilotLogin): void {
    this.loginFactory = factory;
  }
  protected async handshake(peer: RpcPeer): Promise<void> {
    const r = await peer.call('connect', {
      supportedTaskKinds: ['agent', 'client', 'shell'],
    });
    if (r.ok !== true || r.protocolVersion !== 3 || r.version !== '1.0.83')
      throw new ProviderFault('unsupported');
    this.version = r.version;
  }
  protected async readAccount(): Promise<void> {
    if (this.reading) return this.reading;
    const peer = this.peer,
      epoch = this.generation;
    if (!peer || this.suspended) return;
    const work = (async () => {
      let r:RpcObject;
      try{r=await peer.call('auth.getStatus');}catch(error){
        if(this.peer!==peer||this.generation!==epoch||this.suspended)return;
        if(this.status!=='connected'){this.authentication='unknown';this.status='error';}
        this.connectionIssue='auth-unavailable';this.detail='GitHub account status could not be checked. Existing owned work retains its Stop and approval controls. Retry the connection after it ends.';this.changed();return;
      }
      if (this.peer !== peer || this.generation !== epoch || this.suspended)
        return;
      this.connectionIssue=undefined;
      if (
        r.isAuthenticated === true &&
        r.authType === 'user' &&
        typeof r.login === 'string' &&
        r.login.length > 0 &&
        officialCopilotHost(r.host)
      ) {
        if(this.requiresSignIn)return;
        this.connectionIssue=undefined;
        const plan=typeof r.copilotPlan==='string'?r.copilotPlan:undefined;
        const catalogReady=this.catalogState==='ready'&&this.accountLabel===r.login&&this.plan===plan;
        const retainedConnection=this.status==='connected'&&this.accountLabel===r.login&&this.plan===plan;
        this.setAccount(r.login,plan,catalogReady||retainedConnection);
        if(catalogReady||retainedConnection)return;
        const scope=this.connection();this.catalogState='loading';this.detail='Finishing GitHub connection.';this.changed();
        try{
          const catalog=await peer.call('models.list');
          if(this.peer!==peer||!sameProviderScope(scope,this.connection())||this.suspended)return;
          if(!Array.isArray(catalog.models))throw new ProviderFault('transport');
          this.catalogState='ready';this.accessState='available';this.connectionIssue=undefined;
          this.setAccount(r.login,typeof r.copilotPlan==='string'?r.copilotPlan:undefined);
        }catch(error){
          if(this.peer!==peer||!sameProviderScope(scope,this.connection())||this.suspended)return;
          this.catalogFailure(error);
        }
      }
      else if (r.isAuthenticated === true)
        this.clearAccount(
          'attention',
          'Use official GitHub OAuth sign-in. Environment tokens, API keys and CLI token fallbacks are not accepted.',
        );
      else if (r.isAuthenticated!==false){this.connectionIssue='auth-unavailable';this.status='error';this.detail='GitHub did not return a valid account status. Retry to check again.';this.changed();}
      else if (this.status !== 'connecting')
        this.clearAccount(
          'disconnected',
          'Connect with official GitHub OAuth. Subscription eligibility is checked by Copilot.',
        );
    })();
    this.reading = work;
    try {
      await work;
    } finally {
      if (this.reading === work) this.reading = null;
    }
  }
  async connect(): Promise<ProviderConnection> {
    if (this.loginAttempt || this.loginProcess) return this.connection();
    if(this.status==='connected')return this.connection();
    const attempt = randomUUID();
    this.loginAttempt = attempt;
    try {
      // Retry is a new owned generation, with stored OAuth checked first.
      // Retiring before any awaits fences old account/catalog/quota results.
      await super.disconnect();
      if(this.loginAttempt!==attempt)return this.connection();
      this.reading=null;this.enableConnection();
      await this.ensure();
      if (this.loginAttempt !== attempt) return this.connection();
      await this.readAccount();
      if (this.loginAttempt !== attempt) return this.connection();
      if (this.connection().state === 'connected'||this.authentication==='signed-in'||this.connectionIssue==='auth-unavailable') {
        this.loginAttempt = undefined;
        return this.connection();
      }
      if (!this.loginFactory)
        throw new ProviderFault(
          'unavailable',
          'The bundled GitHub sign-in helper is unavailable.',
        );
      this.status = 'connecting';
      this.detail = 'Complete GitHub device sign-in in your browser.';
      this.changed();
      const peer = this.peer;
      this.peer = null;this.generation++;this.invalidate();this.reading=null;
      if (peer) await this.closePeer(peer);
      if (this.loginAttempt !== attempt) return this.connection();
      const process: LoginProcess = this.loginFactory((url, code) => {
        if (this.loginAttempt !== attempt) return;
        this.login = { attemptId: attempt, url, code };
        this.changed();
      });
      this.loginProcess = process;
      void process.completion
        .then(async () => {
          if (this.loginAttempt !== attempt) return;
          this.loginProcess = undefined;
          this.login = undefined;
          this.status = 'disconnected';
          this.requiresSignIn = false;
          await this.ensure();
          if (this.loginAttempt !== attempt) return;
          await this.readAccount();
          if(this.loginAttempt===attempt&&this.authentication!=='signed-in'&&!this.connectionIssue){this.connectionIssue='auth-unavailable';this.status='attention';this.detail='GitHub authorization finished, but stored sign-in is not available to this private runtime. Retry to recheck it.';this.changed();}
          if (this.loginAttempt === attempt) this.loginAttempt = undefined;
        })
        .catch(async () => {
          if (this.loginAttempt !== attempt) return;
          this.loginAttempt = undefined;
          this.login = undefined;
          // A timeout may reject completion before the child actually exits.
          // Retain its owner until cancellation confirms exit, including retry.
          try {
            await process.cancel();
            if (this.loginProcess === process) this.loginProcess = undefined;
            this.clearAccount('error', 'GitHub sign-in did not complete.');
          } catch {
            this.clearAccount(
              'error',
              'The sign-in process has not exited. Retry Disconnect before reconnecting or quitting.',
            );
          }
        });
      return this.connection();
    } catch (e) {
      if (this.loginAttempt !== attempt) return this.connection();
      this.loginAttempt = undefined;
      this.login = undefined;
      this.clearAccount('error', 'GitHub sign-in could not be started.');
      throw e;
    }
  }
  async cancelConnect(): Promise<void> {
    this.connectionEnabled=false;
    this.loginAttempt = undefined;
    this.login = undefined;
    this.suspended = true;
    const process = this.loginProcess;
    try {
      await process?.cancel();
    } catch {
      this.clearAccount(
        'error',
        'The sign-in process has not exited. Retry Disconnect before reconnecting or quitting.',
      );
      throw new ProviderFault('timeout', this.detail);
    }
    if (this.loginProcess === process) this.loginProcess = undefined;
    this.clearAccount('disconnected', 'Sign-in cancelled.');
  }
  override async disconnect(): Promise<void> {
    if (this.loginAttempt || this.loginProcess) await this.cancelConnect();
    await super.disconnect();
  }
  async signOut(): Promise<void> {
    if(this.loginAttempt||this.loginProcess)await this.cancelConnect();
    this.requiresSignIn=true;
    await this.logoutWith(async peer=>{
      const before=await peer.call('auth.getStatus');
      if(typeof before.isAuthenticated!=='boolean')throw new ProviderFault('transport');
      if(before.isAuthenticated===true){if(before.authType!=='user'||typeof before.login!=='string'||!officialCopilotHost(before.host))throw new ProviderFault('auth-mode-rejected');this.assertLogoutIdentity(before.login);}
      const r=await peer.call('account.logout',{});
      if(typeof r.hasMoreUsers!=='boolean')throw new ProviderFault('transport');
      // Do not adopt a remaining user or gh fallback after official logout.
    });
  }
  private catalogFailure(error:unknown,retainConnection=false):void{
    const before = JSON.stringify(this.connection());
    const code=error instanceof ProviderFault?error.code:'';
    this.catalogState='unavailable';
    this.accessState=code==='copilot-access-unavailable'?'unavailable':code==='copilot-policy-blocked'?'policy-blocked':'unknown';
    this.connectionIssue=this.accessState==='unavailable'?'access-unavailable':this.accessState==='policy-blocked'?'policy-blocked':'catalog-unavailable';
    // Metadata refresh must not strand a previously admitted turn's events,
    // Stop or approval handle. Initial connection still requires catalog success.
    if(!retainConnection)this.status='attention';
    this.detail=this.accessState==='unavailable'?'Signed in. Copilot reports that this account does not have access.':this.accessState==='policy-blocked'?'Signed in. Copilot reports that organization policy prevents access.':'Signed in. The GitHub model catalog is temporarily unavailable. Retry to start a fresh private runtime.';
    if (JSON.stringify(this.connection()) !== before) this.changed();
  }
  async models(): Promise<readonly ProviderModel[]> {
    const scope = this.connection(),peer=this.ready();
    let r:RpcObject;
    try{r=await peer.call('models.list');if(!Array.isArray(r.models))throw new ProviderFault('transport');}
    catch(error){if(this.authentication==='signed-in'&&sameProviderScope(scope,this.connection()))this.catalogFailure(error,scope.state==='connected');throw error;}
    if (!sameProviderScope(scope, this.connection()))
      throw new ProviderFault('stale-binding');
    if (!Array.isArray(r.models)) throw new ProviderFault('transport');
    const catalog = copilotCatalog(r, scope);
    // observedAt is a read timestamp, not a change in provider facts.
    const fingerprint = JSON.stringify({
      scope: [scope.providerId, scope.connectionId, scope.accountId, scope.runtimeId, scope.generation],
      models: catalog.models.map(({modelId, displayName, isDefault, reasoning, capabilities}) => ({modelId, displayName, isDefault, reasoning, capabilities})),
      rows: catalog.diagnostics.rows,
    });
    const changed = this.catalogState !== 'ready' || this.accessState !== 'available' ||
      this.connectionIssue !== undefined || this.detail !== '' || this.catalogFingerprint !== fingerprint;
    if (changed) this.catalogDiagnostics = catalog.diagnostics;
    this.catalogFingerprint = fingerprint;
    this.catalogState='ready';this.accessState='available';this.connectionIssue=undefined;this.detail='';
    if (changed) this.changed();
    return rememberReasoningModels(this,catalog.models);
  }
  private async open(
    project: string,
    model?: string,
    existing?: string,
    signal?: { initialRequest?: string },
  ): Promise<AdapterSession> {
    const peer = this.ready(),
      scope = this.connection(),
      sessionId = existing ?? randomUUID();
    // A rejected resume can still have attached this client. Keep that handle
    // until detach succeeds, and prohibit accumulating further failed joins.
    await this.releaseFailedOpens();
    this.openingSessions.add(sessionId);
    try {
      const registration=this.skills?.registration('copilot');
      // Fresh sessions only: the committed first draft drives the one
      // bounded pre-session Adaptive Savings decision (session-scoped
      // read-only tool exposure). Resumed sessions carry no signal; the
      // bridge resolves its ordinary full surface for them.
      const muxTools=await this.muxBoost?.registration(existing===undefined?signal:undefined);
      const r = await peer.call(
        existing ? 'session.resume' : 'session.create',
        {
          sessionId,
          model,
          workingDirectory: project,
          ...(this.configDirectory?{configDir:this.configDirectory,enableConfigDiscovery:false}:{}),
          requestPermission: true,
          streaming: true,
          includeSubAgentStreamingEvents: true,
          ...(existing ? { continuePendingWork: false } : {}),
          ...(registration ? {skillDirectories:registration.skillDirectories,disabledSkills:registration.disabledSkills,enableSkills:true} : {}),
          ...(muxTools ? {tools:muxTools} : {}),
          ...(muxTools ? this.muxBoost?.diagnosticSessionOptions() : {}),
        },
      );
      if (
        r.sessionId !== sessionId ||
        !sameProviderScope(scope, this.connection())
      )
        throw new ProviderFault('stale-binding');
      if (this.busyResumes.delete(sessionId))
        throw new ProviderFault(
          'busy',
          'This Copilot session is active in another client.',
        );
      await this.assertIdle(peer, sessionId);
      const current = await peer.call('session.model.getCurrent', {
        sessionId,
      });
      if (
        !sameProviderScope(scope, this.connection()) ||
        typeof current.modelId !== 'string'
      )
        throw new ProviderFault('stale-binding');
      this.sessions.set(sessionId, {
        model: current.modelId,
        generation: this.generation,
        skillsKey: JSON.stringify(registration??null),
        project,
        muxTools: muxTools?.map((t) => t.name) ?? [],
      });
      return { id: sessionId, modelId: current.modelId };
    } catch (error) {
      if (this.peer === peer && !this.suspended) {
        this.failedOpens.set(sessionId, peer);
        await this.releaseFailedOpens().catch(() => undefined);
      }
      // An unknown/expired upstream session is unresumable, not transient:
      // surface a typed fault so the conversation shows a recoverable state
      // instead of looking Connected-but-broken. Never silently create a
      // duplicate session here; recovery opens an explicit new draft chat.
      if (existing != null && isUnresumableError(error)) {
        throw new ProviderFault(
          'session-unresumable',
          'This GitHub session can’t be resumed. Start a new chat.',
        );
      }
      throw error;
    } finally {
      this.openingSessions.delete(sessionId);
    }
  }
  private async releaseFailedOpens(): Promise<void> {
    for (const [sessionId, peer] of this.failedOpens) {
      const result = await peer.call('session.detach', { sessionId });
      if (result.success !== true)
        throw new ProviderFault(
          'transport',
          'A rejected session is still attached. Retry Disconnect.',
        );
      this.failedOpens.delete(sessionId);
      this.busyResumes.delete(sessionId);
    }
  }
  create(
    project: string,
    model?: string,
    signal?: { initialRequest?: string; toolSurface?: ProviderToolSurface },
  ): Promise<AdapterSession> {
    // Role-scoped tool surfaces (Trading isolation) cannot be represented
    // on this runtime — fail closed rather than silently dropping them.
    if (signal?.toolSurface !== undefined) throw new ProviderFault('unsupported');
    return this.open(project, model, undefined, signal);
  }
  resume(id: string, project: string, model: string): Promise<AdapterSession> {
    // The selected permission handler stays attached: approvalModes is
    // keyed by native session id and turnEvent routes on this instance,
    // so the resumed session keeps its unified mode with no re-registration.
    return this.open(project, model, id);
  }
  /**
   * Effective unified approval mode for a session. New sessions start in
   * Ask for approval; resumed sessions retain their stored mode.
   */
  approvalModeOf(sessionId: string): ProductPermission {
    return this.approvalModes.get(sessionId) ?? 'ask';
  }
  /**
   * Change the mode at a turn boundary. Rejected while a turn is opening
   * or running so a mode can never appear active mid-turn.
   */
  async setApprovalMode(
    sessionId: string,
    mode: ProductPermission,
  ): Promise<ProductPermission> {
    const session = this.sessions.get(sessionId);
    if (!session || session.generation !== this.generation)
      throw new ProviderFault('stale-binding');
    if (
      this.runs.has(sessionId) ||
      this.openingSessions.has(sessionId) ||
      this.busyResumes.has(sessionId)
    )
      throw new ProviderFault('busy');
    this.approvalModes.set(sessionId, assertApprovalMode(mode));
    return this.approvalModes.get(sessionId)!;
  }
  async selectModel(id:string,modelId:string):Promise<string>{
    const peer=this.ready(),scope=this.connection(),session=this.sessions.get(id);
    if(!session||session.generation!==this.generation)throw new ProviderFault('stale-binding');
    if(this.runs.has(id)||this.openingSessions.has(id)||this.busyResumes.has(id))throw new ProviderFault('busy');
    if(typeof modelId!=='string'||!modelId||modelId.length>256)throw new ProviderFault('invalid-input');
    if(session.model===modelId)return modelId;
    await this.assertIdle(peer,id);
    if(!sameProviderScope(scope,this.connection())||this.peer!==peer)throw new ProviderFault('stale-binding');
    // Native preflight returns a confirmation if compaction would be needed.
    // No compaction decision, inference or queued model command is authorized here.
    let result:RpcObject;
    try{
    result=await peer.call('session.model.switchTo',{sessionId:id,modelId,requireAvailable:true,runCompactionPreflight:true});
    if(!sameProviderScope(scope,this.connection())||this.peer!==peer)throw new ProviderFault('stale-binding');
    if(result.deferred===true||result.persistenceError)throw new ProviderFault('model-state-uncertain');
    const current=await peer.call('session.model.getCurrent',{sessionId:id});
    if(!sameProviderScope(scope,this.connection())||this.peer!==peer)throw new ProviderFault('stale-binding');
    if(current.modelId===session.model&&(result.confirmation||result.modelId!==modelId))throw new ProviderFault('unsupported','Copilot could not change this model without additional work. The current model is retained.');
    if(result.confirmation||result.modelId!==modelId||current.modelId!==modelId)throw new ProviderFault('model-state-uncertain');
    session.model=modelId;this.contexts.delete(id);this.contextParents.delete(id);return modelId;
    }catch(error){
      if(error instanceof ProviderFault&&['unsupported','stale-binding'].includes(error.code))throw error;
      // A timed-out, deferred or post-apply persistence failure may have changed
      // native state. Fence dispatch and detach; never claim the old model won.
      this.sessions.delete(id);this.contexts.delete(id);this.contextParents.delete(id);
      if(this.peer===peer&&!this.suspended){this.failedOpens.set(id,peer);await this.releaseFailedOpens().catch(()=>undefined);}
      throw new ProviderFault('model-state-uncertain','Copilot could not confirm the model change. Reopen this conversation before sending; its history is retained.');
    }
  }
  sessionIdentity(id:string){const session=this.sessions.get(id);if(!session)throw new ProviderFault('stale-binding');return session;}
  async release(sessionId: string): Promise<void> {
    if (this.runs.has(sessionId)) throw new ProviderFault('busy');
    if (!this.sessions.has(sessionId)) return;
    const r = await this.ready().call('session.detach', { sessionId });
    if (r.success !== true) throw new ProviderFault('transport');
    this.sessions.delete(sessionId);
    this.busyResumes.delete(sessionId);
  }
  private async assertIdle(peer: RpcPeer, sessionId: string): Promise<void> {
    const activity = await peer.call('session.metadata.activity', {
        sessionId,
      }),
      queue = await peer.call('session.queue.pendingItems', { sessionId });
    if (
      activity.hasActiveWork !== false ||
      !Array.isArray(queue.items) ||
      queue.items.length ||
      !Array.isArray(queue.steeringMessages) ||
      queue.steeringMessages.length
    )
      throw new ProviderFault(
        'busy',
        'The Copilot session has existing active or queued work.',
      );
  }
  async send(
    sessionId: string,
    input: ProviderInput,
    sink: AdapterTurn,
  ): Promise<{ text: string; stopped: boolean }> {
    const peer = this.ready(),
      session = this.sessions.get(sessionId);
    if (
      !session ||
      session.generation !== this.generation ||
      this.busyResumes.has(sessionId)
    )
      throw new ProviderFault('stale-binding');
    if (this.runs.has(sessionId)) throw new ProviderFault('busy');
    await this.readAccount();
    if (session.generation !== this.generation || this.ready() !== peer)
      throw new ProviderFault('stale-binding');
    await this.assertIdle(peer, sessionId);
    await this.prepareSkills(peer,sessionId,input.text,session);
    const reasoning=await prepareReasoning(this,session.model,input.reasoning);
    if(reasoning.value!==undefined){
      const result=await peer.call('session.model.switchTo',{sessionId,modelId:session.model,reasoningEffort:reasoning.value});
      if(result.deferred===true||result.confirmation||result.persistenceError)throw new ProviderFault('transport','Copilot could not confirm the requested reasoning configuration. No response was submitted.');
      const current=await peer.call('session.model.getCurrent',{sessionId});
      if(current.modelId!==session.model||session.generation!==this.generation||this.ready()!==peer)throw new ProviderFault('stale-binding');
    }
    let run!: Run;
    const done = new Promise<{ text: string; stopped: boolean }>(
      (resolve, reject) => {
        run = {
          muxController: new AbortController(),
          muxRequests: new Map(),
          muxToolIds: new Set(),
          peer,
          sink,
          text: '',
          queue: [],
          ids: new Set(),
          resolve,
          reject,
          stopping: false,
        };
      },
    );
    this.runs.set(sessionId, run);
    this.contextParents.delete(sessionId);
    void done.catch(() => undefined);
    const rootTimer = setTimeout(() => {
      if (!run.root) {
        run.reject(
          new ProviderFault(
            'timeout',
            'Copilot did not confirm the submitted message.',
          ),
        );
        void this.cancel(sessionId).catch(() => undefined);
      }
    }, 60_000);
    try {
      const attachments = (input.images ?? []).map((url) => {
        const m =
          /^data:(image\/(?:png|jpeg|webp|gif));base64,([A-Za-z0-9+/=]+)$/.exec(
            url,
          );
        if (!m) throw new ProviderFault('invalid-input');
        return {
          type: 'blob',
          mimeType: m[1],
          data: m[2],
          displayName: 'Image',
        };
      });
      if(reasoning.receipt)sink.reasoning?.(reasoning.receipt);
      // Adaptive Savings: bounded pre-turn local context. When the shared
      // assist path returns a grounded LocalContextSupplement it is
      // appended to the model-facing prompt while displayPrompt preserves
      // the user's exact text on the timeline. Any failure, abstention or
      // malformed result keeps the byte-identical original request.
      let prompt=input.text,displayPrompt:string|undefined;
      if(this.muxBoost)
        try{
          const context=await this.muxBoost.turnContext({
            sessionId,
            projectPath:session.project,
            text:input.text,
            signal:run.muxController.signal,
          });
          if(context&&this.peer===peer&&session.generation===this.generation&&
            context.sourceCount>0&&context.byteCount>0&&
            context.byteCount===Buffer.byteLength(context.textForProvider)&&
            context.byteCount<=SUPPLEMENT_LIMITS.eco.bytes){
            prompt=`${input.text}\n\n${context.textForProvider}`;
            displayPrompt=input.text;
          }
        }catch{/* An ordinary helper failure preserves the original request. Stop is fenced below. */}
      if(run.stopping || run.muxController.signal.aborted) return {text:'',stopped:true};
      const r = await peer.call('session.send', {
        sessionId,
        prompt,
        mode: 'enqueue',
        ...(displayPrompt!==undefined?{displayPrompt}:{}),
        ...(attachments.length ? { attachments } : {}),
      });
      if (this.runs.get(sessionId) !== run || typeof r.messageId !== 'string')
        throw new ProviderFault('stale-binding');
      run.messageId = r.messageId;
      if(reasoning.receipt)sink.reasoning?.({...reasoning.receipt,acknowledged:true});
      this.drain(sessionId, run);
      if (run.stopping) await this.cancel(sessionId);
      return await done;
    } catch (e) {
      try {
        await this.disconnect();
      } catch {
        throw new ProviderFault(
          'runtime-stop-failed',
          'The runtime has not exited. This project remains locked; retry Disconnect in Connections.',
        );
      }
      throw e;
    } finally {
      run.muxController.abort();
      for (const controller of run.muxRequests.values()) controller.abort();
      clearTimeout(rootTimer);
      if(this.runs.get(sessionId)===run)this.contextParents.set(sessionId,run.ids);
      if (this.runs.get(sessionId) === run) this.runs.delete(sessionId);
      for (const [k, a] of this.approvals)
        if (a.run === run) this.approvals.delete(k);
    }
  }
  private async prepareSkills(peer:RpcPeer,sessionId:string,text:string,session:{skillsKey:string}):Promise<void>{
    if(!this.skills)return;
    const registration=this.skills.registration('copilot'), key=JSON.stringify(registration);
    if(key!==session.skillsKey){
      const changed=await peer.call('session.options.update',{sessionId,skillDirectories:registration.skillDirectories,disabledSkills:registration.disabledSkills,enableSkills:true});
      if(changed.success!==true)throw new ProviderFault('unsupported','Copilot could not update skills. Open a new conversation; this turn was not sent.');
      await peer.call('session.skills.reload',{sessionId});session.skillsKey=key;
    }
    const selected=this.skills.resolveMentions('copilot',extractSkillMentions(text));
    if(!selected.length)return;
    const list=await peer.call('session.skills.list',{sessionId});
    if(!Array.isArray(list.skills))throw new ProviderFault('unsupported','Copilot skill registration could not be verified.');
    for(const name of selected){
      const path=this.skills.enabledPath('copilot',name),matches=list.skills.filter(s=>s.name===name&&s.enabled===true);
      if(!path||matches.length!==1||typeof matches[0].path!=='string'||resolve(matches[0].path).toLowerCase()!==resolve(path).toLowerCase())throw new ProviderFault('unsupported','The selected skill did not resolve to its verified MuxCode file. This turn was not sent.');
    }
  }
  async runtimeSkills():Promise<import('@muse-code-desktop/shared-contracts').RuntimeSkillsReport>{
    const scope=this.connection(),peer=this.peer;
    const active=[...this.sessions.entries()].find(([,s])=>s.generation===scope.generation);
    if(!peer||this.status!=='connected'||!active)return {scope,skills:[],unavailable:'Provider Skills are reported by an existing Copilot conversation. No conversation is started to query Skills.'};
    const raw=await peer.call('session.skills.list',{sessionId:active[0]});
    if(this.peer!==peer||!sameProviderScope(scope,this.connection()))throw new ProviderFault('stale-binding');
    if(!Array.isArray(raw.skills))throw new ProviderFault('transport');
    // The verified 1.0.83 private session exposes the five custom MuxCode Skills.
    // No provider-owned catalog has been proven. Never promote arbitrary custom
    // files or an unverified source spelling to official provider ownership.
    const unclassified=raw.skills.some(s=>s.source!=='custom');
    return {scope,skills:[],unavailable:unclassified?'This runtime reported additional Skills without verified provider provenance. They are not available in MuxCode.':'This private runtime does not expose additional provider-supplied Skills.'};
  }
  async cancel(sessionId: string): Promise<void> {
    const run = this.runs.get(sessionId);
    if (!run) return;
    run.stopping = true;
    run.muxController.abort();
    if (!run.messageId) return;
    const r = await run.peer.call('session.abort', { sessionId });
    if (r.success !== true)
      throw new ProviderFault('transport', 'Copilot did not acknowledge stop.');
  }
  /**
   * Manual permission card (Ask for approval, ineligible auto requests,
   * and every managed-required request). Managed-required requests keep
   * their reason in the card so a Full Access user sees WHY the runtime
   * still asked instead of a silent fallback.
   */
  private surfacePermissionCard(
    sessionId: string,
    run: Run,
    e: { agentId?: unknown },
    data: RpcObject,
  ): void {
    const permission = (data.permissionRequest ?? {}) as Record<string, unknown>;
    const key = randomUUID();
    this.approvals.set(key, {
      sessionId,
      run,
      requestId: data.requestId as string,
    });
    const base =
      typeof permission.fullCommandText === 'string'
        ? permission.fullCommandText
        : typeof permission.intention === 'string'
          ? permission.intention
          : typeof permission.path === 'string'
            ? permission.path
            : 'Review the requested workspace access.';
    const detail =
      permission.managedApprovalRequired === true
        ? `Managed approval required by the Copilot runtime: ${base}`
        : (base as string);
    run.sink.approval(
      key,
      `Copilot ${typeof e.agentId === 'string' && e.agentId ? 'sub-agent ' : ''}${typeof permission.kind === 'string' ? (permission.kind as string) : 'workspace'} permission`,
      detail,
      [
        { id: 'approve', label: 'Allow once' },
        { id: 'reject', label: 'Decline' },
      ],
    );
  }
  async decide(sessionId: string, key: string, choice: string): Promise<void> {
    const a = this.approvals.get(key);
    if (
      !a ||
      a.sessionId !== sessionId ||
      a.run !== this.runs.get(sessionId) ||
      !['approve', 'reject'].includes(choice)
    )
      throw new ProviderFault('stale-binding');
    const r = await a.run.peer.call(
      'session.permissions.handlePendingPermissionRequest',
      {
        sessionId,
        requestId: a.requestId,
        result:
          choice === 'approve'
            ? { kind: 'approve-once', approvedInteractively: true }
            : { kind: 'reject' },
      },
    );
    if (r.success !== true)
      throw new ProviderFault(
        'stale-binding',
        'Permission was already resolved.',
      );
    this.approvals.delete(key);
  }
  async usage(): Promise<ProviderUsageSnapshot> {
    const scope = this.connection(),
      r = await this.ready().call('account.getQuota');
    if (!sameProviderScope(scope, this.connection()))
      throw new ProviderFault('stale-binding');
    return copilotQuota(scope, r);
  }
  protected message(method: string, p: RpcObject, id?: string | number): void {
    if (id !== undefined) {
      this.peer?.reject(id);
      return;
    }
    if (method !== 'session.event' || typeof p.sessionId !== 'string') return;
    if (
      p.event?.type === 'session.resume' &&
      (this.openingSessions.has(p.sessionId) ||
        this.sessions.has(p.sessionId)) &&
      (p.event.data?.alreadyInUse ||
        p.event.data?.sessionWasActive ||
        p.event.data?.continuePendingWork)
    ) {
      this.busyResumes.add(p.sessionId);
      this.runs
        .get(p.sessionId)
        ?.reject(
          new ProviderFault(
            'busy',
            'This Copilot session was resumed with existing work.',
          ),
        );
      return;
    }
    const run = this.runs.get(p.sessionId),
      e = p.event;
    if(!run&&e?.type==='session.usage_info'&&!e.agentId&&this.contextParents.get(p.sessionId)?.has(e.parentId)){
      this.recordContext(p.sessionId,e.data??{});return;
    }
    if (
      !run ||
      !e ||
      typeof e.id !== 'string' ||
      typeof e.type !== 'string' ||
      !(e.parentId === null || typeof e.parentId === 'string')
    )
      return;
    if (run.ids.has(e.id) || run.queue.some((x) => x.id === e.id)) return;
    if (run.queue.length >= 4096 || run.ids.size >= 100_000) {
      run.reject(new ProviderFault('transport'));
      return;
    }
    run.queue.push(e);
    if (run.messageId) this.drain(p.sessionId, run);
  }
  private drain(sessionId: string, run: Run): void {
    let progress = true;
    while (progress) {
      progress = false;
      for (let i = 0; i < run.queue.length; i++) {
        const e = run.queue[i],
          data = e.data ?? {};
        const root =
          e.type === 'user.message' && data.messageId === run.messageId;
        if (!root && (!run.root || !run.ids.has(e.parentId))) continue;
        run.queue.splice(i--, 1);
        run.ids.add(e.id);
        if (root) run.root = e.id;
        progress = true;
        if(e.type==='external_tool.completed' && typeof data.requestId==='string') run.muxRequests.get(data.requestId)?.abort();
        if(e.type==='external_tool.requested' && !e.agentId && typeof data.toolName==='string' && (data.toolName.startsWith('muxboost_') || isConnectorToolName(data.toolName)) && typeof data.requestId==='string' && !run.muxRequests.has(data.requestId)) {
          const bridge=this.muxBoost, session=this.sessions.get(sessionId);
          if(bridge && session && run.messageId && !run.stopping && run.muxRequests.size<16) {
            const controller=new AbortController();run.muxRequests.set(data.requestId,controller);
            const abort=()=>controller.abort();run.muxController.signal.addEventListener('abort',abort,{once:true});
            const epoch=this.generation;
            void bridge.respond(data,{providerId:'copilot',sessionId,turnId:run.messageId,projectPath:session.project},run.peer,run.sink,controller.signal,()=>this.runs.get(sessionId)===run && this.peer===run.peer && this.generation===epoch && !run.stopping,session.muxTools).finally(()=>run.muxController.signal.removeEventListener('abort',abort)).catch(()=>undefined);
          } else if (bridge && !run.stopping && typeof data.requestId==='string') {
            void run.peer.call('session.tools.handlePendingToolCall',{sessionId,requestId:data.requestId,error:'MuxBoost tool-call budget reached or session unavailable.'}).catch(()=>undefined);
          }
        }
        if(typeof data.toolCallId==='string' && typeof data.toolName==='string' && (data.toolName.startsWith('muxboost_') || isConnectorToolName(data.toolName)))run.muxToolIds.add(data.toolCallId);
        if (!e.agentId && !run.muxToolIds.has(data.toolCallId)) {
          let presentation = this.toolPresentations.get(run);
          if (!presentation) { presentation = new ToolPresentation(); this.toolPresentations.set(run, presentation); }
          const activity = presentation.copilot(e.type, data);
          if (activity) run.sink.activity?.(activity);
        }
        if(e.type==='session.usage_info'&&!e.agentId)this.recordContext(sessionId,data,run.messageId);
        if (
          e.type === 'assistant.message_delta' &&
          !e.agentId &&
          typeof data.deltaContent === 'string'
        ) {
          run.text += data.deltaContent;
          run.sink.delta(data.deltaContent);
        } else if (e.type === 'session.idle' && !e.agentId)
          run.resolve({ text: run.text, stopped: data.aborted === true });
        else if (e.type === 'session.error')
          run.reject(new ProviderFault('transport'));
        else if (
          e.type === 'permission.completed' &&
          typeof data.requestId === 'string'
        ) {
          for (const [key, a] of this.approvals)
            if (a.run === run && a.requestId === data.requestId) {
              this.approvals.delete(key);
              run.sink.resolved(key);
            }
        } else if (
          e.type === 'permission.requested' &&
          !data.resolvedByHook &&
          typeof data.requestId === 'string'
        ) {
          if (
            [...this.approvals.values()].some(
              (a) => a.run === run && a.requestId === data.requestId,
            )
          )
            continue;
          const permission = data.permissionRequest ?? {};
          // Unified modes: Approve-for-me auto-resolves only eligible
          // bounded requests; Full Access auto-resolves everything the
          // managed settings permit. Managed-required requests always
          // surface. Auto-resolution uses the official permission RPC
          // with approvedInteractively:false (non-interactive reviewer);
          // a failed auto-resolution falls through to the user card.
          const mode = this.approvalModeOf(sessionId);
          const project = this.sessions.get(sessionId)?.project;
          if (
            mode !== 'ask' &&
            !copilotManagedRequired(permission) &&
            (mode === 'full' ||
              copilotAutoEligible(permission, (target) =>
                insideSessionProject(project, target),
              ))
          ) {
            const requestId: string = data.requestId;
            void run.peer
              .call('session.permissions.handlePendingPermissionRequest', {
                sessionId,
                requestId,
                result: { kind: 'approve-once', approvedInteractively: false },
              })
              .then(
                (r) => {
                  if (r?.success !== true)
                    this.surfacePermissionCard(sessionId, run, e, data);
                },
                () =>
                  this.surfacePermissionCard(sessionId, run, e, data),
              );
            continue;
          }
          this.surfacePermissionCard(sessionId, run, e, data);
        }
      }
    }
  }
  protected invalidate(): void {
    this.catalogFingerprint = undefined;
    this.catalogState='unknown';this.accessState='unknown';this.reading=null;this.connectionIssue=undefined;
    this.contexts.clear();this.contextParents.clear();
    for (const run of this.runs.values()) {
      run.muxController.abort();
      run.reject(new ProviderFault('stale-binding'));
    }
    this.runs.clear();
    this.sessions.clear();
    this.approvals.clear();
    this.approvalModes.clear();
    if (this.suspended) {
      this.failedOpens.clear();
      this.busyResumes.clear();
    }
  }
}
