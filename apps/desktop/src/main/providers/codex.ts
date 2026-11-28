import { randomUUID } from 'node:crypto';
import { conversationOperation } from '../conversation-operation.js';
import { codexFinalResult, type CompletedAgentItem } from './final-result.js';
import { codexOutputSchema } from './codex-output-schema.js';
import type { MuxResultContract } from '../../muxbot/result-contracts.js';
import { ToolPresentation } from './tool-presentation.js';
import { resolve } from 'node:path';
import { CodexSkills, assertExplicitSkillText } from './codex-skills.js';
import { assertOfficialCodexRouting } from './codex-routing.js';
import {
  codexDirectDeprecated,
  extractSkillMentions,
  sameProviderScope,
  type ProviderConnection,
  type ProviderDescriptor,
  type ProviderModel,
  type ProviderUsageSnapshot,
} from '@muse-code-desktop/shared-contracts';
import {
  ProviderFault,
  type AdapterSession,
  type AdapterTurn,
  type ProviderInput,
  type ProviderToolSurface,
  type ProviderTurnResult,
} from './core.js';
import { NativeProvider } from './native-provider.js';
import type { RpcFactory, RpcObject, RpcPeer } from './rpc.js';
import { codexQuota } from './quota.js';
import { isNewModelSelectionAllowed } from './model-selection-policy.js';
import {
  assertApprovalMode,
  codexApprovalWire,
} from './approval-modes.js';
import type { ProductPermission } from '@muse-code-desktop/shared-contracts';
import { contextSnapshot } from './context.js';
import type { ContextSnapshot } from '@muse-code-desktop/shared-contracts';
import type { BundledSkillStore } from './bundled-skill-store.js';
import type {
  CodexEcoSurface,
  CodexEcoToolsHost,
} from '../codex-eco-tools.js';
const yes = { state: 'supported' as const };
function recordOrEmpty(value: unknown, label: string): RpcObject {
  if (value === undefined || value === null) return {};
  if (typeof value !== 'object' || Array.isArray(value))
    throw new ProviderFault('unsupported', `The Personal native ${label} manifest could not be verified.`);
  return value as RpcObject;
}
/**
 * Compile Personal's native-capability deny policy from Codex's effective
 * config/read result. Keep every configured MCP definition intact while
 * disabling it: passing only `{ enabled: false }` drops required transport
 * fields and can make config parsing fail open via fallback behavior.
 */
function personalNativeConfig(effective: RpcObject, requested?: RpcObject): RpcObject {
  if (effective.features === undefined || effective.features === null)
    throw new ProviderFault('unsupported', 'The Personal native feature manifest is unavailable.');
  const features = recordOrEmpty(effective.features, 'feature');
  // config/read serializes unset features as null (0.158.0 network_proxy).
  // thread/start config is TOML-shaped: null is not a FeatureToml value.
  const featureOverrides = Object.fromEntries(Object.entries(features).filter(([, value]) => value !== null && value !== undefined));
  const apps = recordOrEmpty(effective.apps, 'Apps');
  const mcp = recordOrEmpty(effective.mcp_servers, 'MCP');
  const requestedConfig = requested ?? {};
  const requestedFeatures = recordOrEmpty(requestedConfig.features, 'requested feature');
  const requestedApps = recordOrEmpty(requestedConfig.apps, 'requested Apps');
  const requestedMcp = recordOrEmpty(requestedConfig.mcp_servers, 'requested MCP');
  const mergedApps = { ...apps, ...requestedApps };
  const explicitApps: RpcObject = {};
  for (const [id, entry] of Object.entries(mergedApps)) {
    if (id === '_default') continue;
    explicitApps[id] = { ...recordOrEmpty(entry, 'Apps'), enabled: false };
  }
  const defaultApp = recordOrEmpty(mergedApps._default, 'Apps default');
  const mergedMcp = { ...mcp, ...requestedMcp };
  const disabledMcp: RpcObject = {};
  for (const [id, entry] of Object.entries(mergedMcp))
    disabledMcp[id] = { ...recordOrEmpty(entry, 'MCP'), enabled: false };
  // Native deny fields are written last so caller config cannot reopen them.
  return {
    ...requestedConfig,
    features: { ...featureOverrides, ...requestedFeatures, apps: false, shell_tool: false, multi_agent: false },
    apps: {
      ...mergedApps,
      _default: { ...defaultApp, enabled: false },
      ...explicitApps,
    },
    mcp_servers: { ...mcp, ...requestedMcp, ...disabledMcp },
  };
}
type Run = {
  sink: AdapterTurn;
  turnId?: string;
  text: string;
  resultContract?: MuxResultContract;
  agentItems: Map<string, CompletedAgentItem>;
  agentDeltas: Map<string, string>;
  settled: boolean;
  queue: { method: string; params: RpcObject; id?: string | number }[];
  resolve: (r: ProviderTurnResult) => void;
  reject: (e: Error) => void;
  peer: RpcPeer;
  stopping: boolean;
  /** In-flight item/tool/call abort handles for the Eco dynamic-tool bridge. */
  ecoCalls: Set<AbortController>;
};
export function officialCodexLoginUrl(raw: unknown): raw is string {
  if (typeof raw !== 'string') return false;
  try {
    const u = new URL(raw);
    return (
      u.protocol === 'https:' &&
      !u.username &&
      !u.password &&
      ['auth.openai.com', 'chatgpt.com'].includes(u.hostname) &&
      (!u.port || u.port === '443')
    );
  } catch {
    return false;
  }
}
/**
 * Preserve only explicit missing/expired-thread meaning for thread/resume,
 * never upstream text. Anything else stays a transport fault so genuinely
 * transient failures keep their retry semantics.
 */
export function isUnresumableThreadError(error: unknown): boolean {
  if (!error || typeof error !== 'object') return false;
  const value = error as { message?: unknown; data?: { message?: unknown } };
  const explicitThreadFailure =
    /^(?:thread (?:not found|expired|does not exist)|unknown thread|no such thread)(?::\s*[a-z0-9_-]{1,256})?\.?$/i;
  return [value.message, value.data?.message].some(
    (message) =>
      typeof message === 'string' &&
      message.length <= 320 &&
      explicitThreadFailure.test(message.trim()),
  );
}
/**
 * Codex wire-error taxonomy (app-server JSON-RPC error objects). Method-scoped
 * classification ONLY — upstream text selects a ProviderFault code, it is never
 * forwarded. A semantic/model failure is request-scoped: it must NOT collapse
 * into transport (which the send path treats as connection-invalidating).
 */
export function codexClassifyError(method: string, error: RpcObject): string | undefined {
  if (!error || typeof error !== 'object') return undefined;
  const code = typeof error.code === 'number' ? error.code : 0;
  const status =
    typeof error.data === 'object' && error.data !== null && typeof (error.data as RpcObject).status === 'number'
      ? ((error.data as RpcObject).status as number)
      : code;
  const message = [error.message, (error.data as RpcObject | undefined)?.message]
    .filter((m): m is string => typeof m === 'string')
    .join('\n');
  // auth/entitlement/quota before semantic classes — a 403 model denial is an
  // entitlement truth, not a catalog truth.
  if (code === 401 || status === 401 || /authentication required|not authenticated|unauthorized|invalid[_ ]api[_ ]?key|token (?:expired|invalid|revoked)|session expired|sign[- ]?in required|log ?in required/i.test(message))
    return 'auth-required';
  if (code === 403 || status === 403 || /entitlement|membership|subscription required|not subscribed|permission denied|forbidden|not eligible|plan does not include/i.test(message))
    return 'entitlement-required';
  if (code === 429 || status === 429 || /rate.?limit|insufficient[_ ]?quota|quota exceeded|usage limit|too many requests/i.test(message))
    return 'rate-limit';
  // Model-specific denial: the proven gpt-6-luna HTTP 400 invalid_request_error
  // lands here — BEFORE generic invalid-request so it keeps its own truth.
  if (/\bmodel\b[^.]{0,160}\b(?:not supported|not available|not found|not recognized|does not exist|is unavailable)\b/i.test(message)
    || /not supported when using codex/i.test(message)
    || /unsupported model|unknown model|no such model|invalid model/i.test(message))
    return 'unsupported-model';
  if (code === -32601) return 'unsupported';
  if (status >= 500 || code === -32603 || /internal (?:server )?error|upstream (?:error|failure)/i.test(message))
    return 'provider-internal';
  if (code === -32602 || status === 400 || /invalid[_ ]request|invalid params|bad request|malformed/i.test(message))
    return 'invalid-request';
  if (/cancelled|canceled|aborted/i.test(message)) return 'cancelled';
  return undefined;
}
/** Turn-completion failures carry the same semantic truth as wire errors. */
function codexTurnFault(error: unknown): ProviderFault {
  if (error && typeof error === 'object') {
    const classified = codexClassifyError('turn/completed', error as RpcObject);
    if (classified !== undefined) return new ProviderFault(classified);
  }
  return new ProviderFault('provider-internal');
}
/** Connection-invalidating codes: the ONLY send-failure classes allowed to tear
 * down the shared connection. Semantic/model-specific failures are request-
 * scoped — the authenticated connection remains valid for other seats. */
const CODEX_CONNECTION_INVALIDATING = new Set([
  'auth-required',
  'auth-mode-rejected',
  'transport',
  'timeout',
  // The generation/peer binding died mid-turn: account change, sign-out, or
  // runtime loss invalidated every session. Connection-scoped, not semantic.
  'stale-binding',
]);
/** Protocol pinned to generated codex-cli 0.153.4 schema. No token-owned auth. */
export class CodexProvider extends NativeProvider {
  private catalogDiagnostics: import('@muse-code-desktop/shared-contracts').ProviderCatalogDiagnostics | undefined;
  override connection(): import('@muse-code-desktop/shared-contracts').ProviderConnection {
    const scope = super.connection();
    return { ...scope, catalogDiagnostics: this.catalogDiagnostics?.generation === scope.generation && this.catalogDiagnostics.runtimeId === scope.runtimeId ? this.catalogDiagnostics : undefined };
  }
  readonly presentationContext = 'session' as const;
  readonly descriptor: ProviderDescriptor = {
    id: 'codex',
    name: 'OpenAI Codex',
    runtime: 'Official Codex App Server',
    usageRefresh: 'push',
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
        reason: 'Use Codex tools through a submitted turn.',
      },
    },
  };
  constructor(
    factory: RpcFactory | null,
    connectionId?: string,
    private readonly skills?: BundledSkillStore,
    private readonly expectedHome?: string,
  ) {
    super(factory, connectionId);
  }
  private privateSkills: CodexSkills | null = null;
  /**
   * Adaptive Savings bridge (optional). When configured, fresh threads may
   * carry an official thread/start.dynamicTools surface backed by the
   * shared trusted Eco executor; item/tool/call requests route to it.
   */
  private ecoTools: CodexEcoToolsHost | undefined;
  /** thread id -> resolved dynamic-tool surface (fresh threads only). */
  private readonly ecoSurfaces = new Map<string, CodexEcoSurface>();
  /** surfaced authority-card key -> owning thread + surface. */
  private readonly ecoCards = new Map<
    string,
    { thread: string; surface: CodexEcoSurface }
  >();
  configureEcoTools(host: CodexEcoToolsHost | undefined): void {
    this.ecoTools = host;
  }
  private readonly preparingSkills=new Map<string,{cancelled:boolean}>();
  private attempt:
    | { id: string; loginId?: string; cancelled: boolean }
    | undefined;
  private readonly sessions = new Map<
    string,
    {
      project: string;
      model: string;
      generation: number;
      /**
       * R5: set when the thread was started under a pinned restricted
       * surface (`threadPolicy`). Every turn on the thread inherits the
       * containment — approvalPolicy:'never' + a read-only sandboxPolicy —
       * so a native shell/terminal escalation can never mint a human
       * approval surface inside the runtime.
       */
      restrictedNative?: boolean;
      reviewOnly?: boolean;
    }
  >();
  /**
   * Unified approval mode per thread (beta.12). Keyed by native thread id
   * so a resumed thread retains its effective mode; entries survive
   * release/resume and are dropped only on disconnect/invalidate.
   */
  private readonly approvalModes = new Map<string, ProductPermission>();
  private readonly runs = new Map<string, Run>();
  private readonly toolPresentations = new WeakMap<Run, ToolPresentation>();
  private readonly approvals = new Map<
    string,
    {
      thread: string;
      turn: string;
      requestId: string | number;
      choices: readonly string[];
      peer: RpcPeer;
    }
  >();
  private reading: Promise<void> | null = null;
  private earlyLogin: RpcObject | undefined;
  private readonly contexts=new Map<string,ContextSnapshot>();
  private readonly latestTurns=new Map<string,string>();
  async context(id:string):Promise<ContextSnapshot|null>{return this.contexts.get(id)??null;}
  protected async handshake(peer: RpcPeer): Promise<void> {
    const result = await peer.call('initialize', {
      clientInfo: { name: 'muxcode', title: 'MuxCode', version: '0.1.0' },
      // Official client capability opt-in (InitializeCapabilities schema,
      // codex-cli 0.153.4): required for the experimental thread/start
      // dynamicTools surface + item/tool/call requests. Harmless for
      // sessions that never carry a dynamic-tool surface.
      capabilities: { experimentalApi: true },
    });
    if (
      typeof result.userAgent !== 'string' ||
      !/^muxcode\/0\.(?:158|163)\.0(?:\s|\()/.test(result.userAgent) ||
      typeof result.codexHome !== 'string' ||
      typeof result.platformFamily !== 'string' ||
      typeof result.platformOs !== 'string'
    )
      throw new ProviderFault('unsupported');
    this.version = /^muxcode\/0\.163\.0(?:\s|\()/.test(result.userAgent) ? '0.163.0' : '0.158.0';
    if(this.expectedHome && resolve(result.codexHome).toLowerCase()!==resolve(this.expectedHome).toLowerCase())throw new ProviderFault('unsupported','The OpenAI engine did not use its private MuxCode home.');
    peer.notify('initialized');
    await this.verifyConfiguration(peer);
    if(this.skills){
      const catalog=new CodexSkills(this.skills,this.expectedHome??result.codexHome,undefined,this.version);
      this.privateSkills=catalog;
      await catalog.register(peer);
      await catalog.list(peer,this.expectedHome??result.codexHome,()=>this.peer===peer&&this.privateSkills===catalog);
    }
  }
  async runtimeSkills():Promise<import('@muse-code-desktop/shared-contracts').RuntimeSkillsReport>{
    const scope=this.connection(),peer=this.peer,catalog=this.privateSkills;
    if(!peer||this.status!=='connected'||!catalog)return {scope,skills:[],unavailable:'OpenAI runtime Skills require an available private connection.'};
    await catalog.sync(peer);
    const skills=await catalog.list(peer,this.expectedHome??'.',()=>this.peer===peer&&sameProviderScope(scope,this.connection()));
    return {scope,skills,unavailable:null,quarantinedCount:catalog.quarantinedCount};
  }
  async setRuntimeSkillEnabled(id:string,enabled:boolean):Promise<void>{
    const peer=this.ready(),scope=this.connection();
    if(!this.privateSkills)throw new ProviderFault('unsupported');
    await this.runtimeSkills();
    if(!sameProviderScope(scope,this.connection())||this.peer!==peer)throw new ProviderFault('stale-binding');
    await this.privateSkills.setEnabled(peer,id,enabled,()=>this.peer===peer&&sameProviderScope(scope,this.connection()));
    if(!sameProviderScope(scope,this.connection())||this.peer!==peer)throw new ProviderFault('stale-binding');
    this.publish({type:'skills-changed',scope:this.connection()});
  }
  private async verifyConfiguration(
    peer: RpcPeer,
    cwd?: string,
  ): Promise<RpcObject> {
    const r = await peer.call('config/read', {
        includeLayers: false,
        ...(cwd ? { cwd } : {}),
      }),
      c = r.config;
    if (!c || typeof c !== 'object') throw new ProviderFault('transport');
    if(this.expectedHome&&(c.features?.plugins!==false||c.features?.remote_plugin!==false))throw new ProviderFault('unsupported','Automatic plugin synchronization must be disabled in the private OpenAI runtime.');
    if(this.expectedHome&&(c.skills?.include_instructions!==false||c.features?.skill_search!==false||c.features?.skill_mcp_dependency_install!==false))throw new ProviderFault('unsupported','The private OpenAI Skill quarantine policy could not be verified.');
    // RuntimeRegistry's sole production factory verifies the bundled engine;
    // handshake above has already checked its exact release and private home.
    assertOfficialCodexRouting(c,!!this.expectedHome&&['0.158.0','0.163.0'].includes(this.version ?? ''));
    return c;
  }
  protected async readAccount(): Promise<void> {
    if (this.reading) return this.reading;
    const peer = this.peer,
      epoch = this.generation;
    if (!peer || this.suspended) return;
    const work = (async () => {
      const raw = await peer.call('account/read', { refreshToken: false });
      if (this.peer !== peer || this.generation !== epoch || this.suspended)
        return;
      if (raw.account?.type === 'chatgpt' && !this.requiresSignIn)
        this.setAccount(
          typeof raw.account.email === 'string' ? raw.account.email : undefined,
          typeof raw.account.planType === 'string'
            ? raw.account.planType
            : undefined,
        );
      else if (raw.account)
        this.clearAccount(
          'attention',
          'This runtime uses a credential mode that MuxCode does not support. Use official ChatGPT sign-in.',
        );
      else if (this.status !== 'connecting')
        this.clearAccount(
          'disconnected',
          'Connect using your ChatGPT subscription.',
        );
    })();
    this.reading = work;
    try {
      await work;
    } finally {
      if (this.reading === work) this.reading = null;
    }
  }
  async connect(
    mode: 'browser' | 'device' = 'browser',
  ): Promise<ProviderConnection> {
    if (this.attempt && !this.attempt.cancelled) return this.connection();
    const attempt = {
      id: randomUUID(),
      cancelled: false,
      loginId: undefined as string | undefined,
    };
    this.attempt = attempt;
    this.earlyLogin = undefined;
    this.enableConnection();
    try {
      const peer = await this.ensure();
      if (attempt.cancelled || this.attempt !== attempt)
        return this.connection();
      await this.readAccount();
      if (attempt.cancelled || this.attempt !== attempt)
        return this.connection();
      if (this.status === 'connected') {
        this.attempt = undefined;
        return this.connection();
      }
      this.status = 'connecting';
      this.detail = 'Complete official ChatGPT sign-in.';
      this.changed();
      const r = await peer.call('account/login/start', {
        type: mode === 'device' ? 'chatgptDeviceCode' : 'chatgpt',
      });
      if (
        typeof r.loginId !== 'string' ||
        r.type !== (mode === 'device' ? 'chatgptDeviceCode' : 'chatgpt')
      )
        throw new ProviderFault('transport');
      attempt.loginId = r.loginId;
      if (attempt.cancelled || this.attempt !== attempt || this.peer !== peer) {
        await peer.call('account/login/cancel', { loginId: r.loginId });
        return this.connection();
      }
      const url = mode === 'device' ? r.verificationUrl : r.authUrl;
      if (!officialCodexLoginUrl(url)) throw new ProviderFault('transport');
      this.login = {
        attemptId: attempt.id,
        url,
        code: typeof r.userCode === 'string' ? r.userCode : undefined,
      };
      this.changed();
      const early = this.earlyLogin;
      this.earlyLogin = undefined;
      if (early) this.message('account/login/completed', early);
      return this.connection();
    } catch (e) {
      if (attempt.cancelled) return this.connection();
      if (this.attempt === attempt) {
        attempt.cancelled = true;
        this.attempt = undefined;
        this.login = undefined;
        this.clearAccount('error', e instanceof ProviderFault&&e.code==='unsupported'?e.message:'ChatGPT sign-in could not be started.');
      }
      throw e;
    }
  }
  async cancelConnect(): Promise<void> {
    this.connectionEnabled=false;
    const attempt = this.attempt;
    if (attempt) attempt.cancelled = true;
    this.attempt = undefined;
    this.login = undefined;
    this.suspended = true;
    this.clearAccount('disconnected', 'Sign-in cancelled.');
    if (attempt?.loginId && this.peer)
      await this.peer.call('account/login/cancel', {
        loginId: attempt.loginId,
      });
  }
  override async disconnect(): Promise<void> {
    if (this.attempt) await this.cancelConnect().catch(() => undefined);
    await super.disconnect();
  }
  async signOut(): Promise<void> {
    if (this.attempt) await this.cancelConnect();
    await this.logoutWith(async peer => {
      const before=await peer.call('account/read',{refreshToken:false});
      if(before.account!==null&&(!before.account||before.account.type!=='chatgpt'||typeof before.account.email!=='string'))throw new ProviderFault('auth-mode-rejected');
      if(before.account)this.assertLogoutIdentity(before.account.email);
      await peer.call('account/logout');
      const result = await peer.call('account/read', { refreshToken: false });
      if (result.account !== null) throw new ProviderFault('transport');
    });
  }
  async models(): Promise<readonly ProviderModel[]> {
    const peer = this.ready(),
      scope = this.connection();
    const rows: ProviderModel[] = [];
    const nativeIds = new Set<string>();
    const seenModels = new Set<string>(), cursors = new Set<string>();
    const diagnostics: import('@muse-code-desktop/shared-contracts').ProviderCatalogDiagnostics['rows'][number][] = [];
    let complete = false, pages = 0;
    let cursor: string | undefined;
    for (let page = 0; page < 20; page++) {
      const r = await peer.call('model/list', {
        limit: 100,
        includeHidden: false,
        ...(cursor ? { cursor } : {}),
      });
      if (!Array.isArray(r.data)) throw new ProviderFault('transport');
      pages++;
      for (const m of r.data) {
        if (!m || typeof m !== 'object') { diagnostics.push({index:diagnostics.length,decision:'invalid-entry',billingPresent:false,capabilitiesPresent:false}); continue; }
        const valid = typeof m.model === 'string' && m.model.length > 0 && m.model.length <= 256 && typeof m.displayName === 'string' && m.displayName.length <= 256;
        const decision = !valid ? 'invalid-entry' : m.hidden === true ? 'hidden' : seenModels.has(m.model) ? 'duplicate' : codexDirectDeprecated(m.model) || !isNewModelSelectionAllowed('codex',m.model) ? 'retired' : 'included';
        diagnostics.push({ index:diagnostics.length, id:valid?m.model:undefined, name:valid?m.displayName:undefined, decision, billingPresent:false, capabilitiesPresent:Array.isArray(m.inputModalities),
          reasoningEfforts:catalogReasoning(scope,m.supportedReasoningEfforts,m.defaultReasoningEffort).options.map(o=>o.nativeValue), defaultReasoningEffort:typeof m.defaultReasoningEffort==='string'?m.defaultReasoningEffort:undefined });
        if (typeof m.model === 'string' && m.hidden !== true) nativeIds.add(m.model);
        if (
          !valid || m.hidden === true || seenModels.has(m.model)
        )
          continue;
        seenModels.add(m.model);
        rows.push({
          ...scope,
          modelId: m.model,
          displayName: m.displayName,
          isDefault: m.isDefault === true,
          reasoning: catalogReasoning(scope,m.supportedReasoningEfforts,m.defaultReasoningEffort),
          capabilities: {
            images:
              Array.isArray(m.inputModalities) &&
              m.inputModalities.includes('image'),
          },
        });
      }
      if (r.nextCursor === null || r.nextCursor === undefined) { complete = true; break; }
      if (typeof r.nextCursor !== 'string' || r.nextCursor.length === 0 || cursors.has(r.nextCursor))
        throw new ProviderFault('transport');
      cursors.add(r.nextCursor);
      cursor = r.nextCursor;
    }
    if (!complete) throw new ProviderFault('transport', 'The runtime model catalog exceeded its bounded pagination limit; no partial catalog was accepted.');
    if (!sameProviderScope(scope, this.connection()))
      throw new ProviderFault('stale-binding');
    // Direct OpenAI new-selection catalog (Pass-04 §10): deprecated direct
    // ids leave every picker that consumes this list; historical
    // conversations still resolve by stored id at send time.
    // R6-codex: the engine's model/list is the ONLY runnable truth — a model
    // absent from the authoritative catalog is never advertised as runnable
    // (the static GPT-6 injection admitted gpt-6-luna, which the runtime then
    // rejected with a semantic HTTP 400). Persisted ids still resolve at
    // send/resume time, where the catalog preflight reports them honestly.
    const fresh = rows.filter(
      (m) => !codexDirectDeprecated(m.modelId) && isNewModelSelectionAllowed('codex', m.modelId),
    );
    const next: NonNullable<typeof this.catalogDiagnostics> = { source:'Codex model/list', runtimeVersion:scope.version, pages, observedAt:new Date().toISOString(), runtimeId:scope.runtimeId, generation:scope.generation, rows:diagnostics, normalizedModelIds:fresh.map(m=>m.modelId), classification:fresh.length===0?'EMPTY_CATALOG':fresh.length===1?'UPSTREAM_SINGLE_AVAILABLE_MODEL':'MULTIPLE_AVAILABLE_MODELS' };
    if (JSON.stringify({ ...this.catalogDiagnostics, observedAt:undefined }) !== JSON.stringify({ ...next, observedAt:undefined })) { this.catalogDiagnostics = next; this.changed(); }
    this.knownCatalog = {
      generation: this.generation,
      // Keep the complete native catalog as runtime evidence. Retirement is
      // only a new-picker rule; a saved session can still use an old model
      // while this connection continues to advertise it.
      ids: nativeIds,
    };
    return rememberReasoningModels(this,fresh);
  }
  /**
   * Effective unified approval mode for a thread. New threads start in
   * Ask for approval; a resumed thread retains its stored mode so the UI
   * effective mode matches the runtime effective mode.
   */
  approvalModeOf(threadId: string): ProductPermission {
    return this.approvalModes.get(threadId) ?? 'ask';
  }
  /**
   * Change the mode at a turn boundary: the next thread/start or
   * turn/start carries the new policy. Rejected while a turn (or skill
   * preparation) is active so a mode can never appear active mid-turn.
   */
  async setApprovalMode(
    threadId: string,
    mode: ProductPermission,
  ): Promise<ProductPermission> {
    const session = this.sessions.get(threadId);
    if (!session || session.generation !== this.generation)
      throw new ProviderFault('stale-binding');
    if (this.runs.has(threadId) || this.preparingSkills.has(threadId))
      throw new ProviderFault('busy');
    this.approvalModes.set(threadId, assertApprovalMode(mode));
    // Keep the Eco surface's shared mutation authority in lockstep with
    // the product mode (same mapping the Meta bridge applies).
    this.ecoSurfaces
      .get(threadId)
      ?.setApprovalMode(
        mode === 'scoped-auto' ? 'auto' : mode === 'full' ? 'full' : 'ask',
      );
    return this.approvalModes.get(threadId)!;
  }
  /** Last catalog truth proven this generation; open/selectModel preflights reuse it. */
  private knownCatalog: { generation: number; ids: Set<string> } | null = null;
  /**
   * The engine's model/list ids — the ONLY runnable catalog truth. Returns
   * null when the catalog cannot be proven (unreachable/malformed): callers then
   * proceed and let the runtime's own answer classify, never inventing a block.
   * A catalog already proven this generation is reused instead of a second
   * wire call: selectModel runs inside coordinator leases where a fresh
   * model/list round-trip can deadlock against a send-held catalog refresh.
   */
  private async catalogIds(peer: RpcPeer): Promise<Set<string> | null> {
    if (this.knownCatalog && this.knownCatalog.generation === this.generation)
      return this.knownCatalog.ids;
    const generation = this.generation;
    try {
      const ids = new Set<string>();
      let cursor: string | undefined;
      for (let page = 0; page < 20; page++) {
        const r = await peer.call('model/list', {
          limit: 100,
          includeHidden: false,
          ...(cursor ? { cursor } : {}),
        });
        if (!Array.isArray(r.data)) return null;
        for (const m of r.data)
          if (typeof m.model === 'string' && m.hidden !== true) ids.add(m.model);
        if (!r.nextCursor) {
          this.knownCatalog = { generation, ids };
          return ids;
        }
        if (typeof r.nextCursor !== 'string' || r.nextCursor === cursor)
          return null;
        cursor = r.nextCursor;
      }
      return null;
    } catch {
      return null;
    }
  }
  /** Preflight: a catalog-proven unsupported id fails BEFORE any provider send. */
  private async assertModelSupported(
    peer: RpcPeer,
    scope: ReturnType<NativeProvider['connection']>,
    model: string | undefined,
  ): Promise<void> {
    if (model === undefined) return;
    const ids = await this.catalogIds(peer);
    if (this.peer !== peer || !sameProviderScope(scope, this.connection()))
      throw new ProviderFault('stale-binding');
    if (ids !== null && !ids.has(model))
      throw new ProviderFault(
        'unsupported-model',
        'The selected model is not in the runtime’s current model catalog. Choose a supported model.',
      );
  }
  private async open(
    project: string,
    model?: string,
    id?: string,
    signal?: { initialRequest?: string; toolSurface?: ProviderToolSurface; purpose?: 'read-only-review' },
  ): Promise<AdapterSession> {
    const operation = conversationOperation();
    operation?.check();
    const peer = this.ready(),
      scope = this.connection();
    const effectiveConfig = await this.verifyConfiguration(peer, project);
    await this.assertModelSupported(peer, scope, model);
    // Role-scoped surface pin (Trading isolation): a caller-compiled
    // dynamicTools surface replaces Adaptive Savings resolution entirely —
    // the seat sees only its policy tools, never the generic Eco set.
    const pinned = signal?.toolSurface ?? null;
    if (pinned !== null && pinned.kind !== 'codex-dynamic')
      throw new ProviderFault('unsupported');
    const personalPolicy = pinned?.kind === 'codex-dynamic' && pinned.personalNativePolicy === true;
    if (personalPolicy && id !== undefined)
      throw new ProviderFault('unsupported', 'Personal native-policy threads must start fresh until resume containment is verified.');
    if (personalPolicy && (!this.expectedHome || !['0.158.0','0.163.0'].includes(this.version ?? '')))
      throw new ProviderFault('unsupported', 'Personal native containment requires a verified private Codex runtime.');
    // Adaptive Savings: fresh threads may expose an official dynamicTools
    // surface resolved by the shared session-open policy (one bounded Jev
    // decision, ALL6 on uncertainty, null on Eco OFF/NONE). thread/resume
    // has no dynamicTools field in the 0.153.4 schema, so resumed threads
    // never get a surface. A resolution fault degrades to a plain session,
    // never a blocked one.
    let ecoSurface: CodexEcoSurface | null = null;
    if (pinned !== null) {
      ecoSurface = pinned.surface;
    } else if (!id && this.ecoTools) {
      try {
        ecoSurface = await this.ecoTools.resolveThreadTools({
          projectPath: project,
          ...(signal?.initialRequest !== undefined
            ? { initialRequest: signal.initialRequest }
            : {}),
          approvalMode: 'ask',
          generation: this.generation,
        });
      } catch {
        ecoSurface = null;
      }
      if (this.peer !== peer || !sameProviderScope(scope, this.connection())) {
        ecoSurface?.dispose();
        throw new ProviderFault('stale-binding');
      }
      if (ecoSurface !== null && ecoSurface.tools.length === 0) {
        ecoSurface.dispose();
        ecoSurface = null;
      }
    }
    // Resumed threads keep their stored unified mode; new threads start
    // in Ask for approval. The mode selects real thread/start fields.
    const wire = codexApprovalWire(
      id ? (this.approvalModes.get(id) ?? 'ask') : 'ask',
    );
    // R5: a pinned restricted surface pins the strictest supported thread
    // containment — provider-side, before any host gate. sandbox:'read-only'
    // leaves only a bounded read-only command lane; approvalPolicy:'never'
    // makes every escalation auto-deny inside the runtime instead of
    // emitting item/*/requestApproval to a human surface.
    const threadPolicy = personalPolicy
      ? { sandbox: 'read-only' as const, approvalPolicy: 'never' as const }
      : pinned?.kind === 'codex-dynamic' ? pinned.threadPolicy : undefined;
    const nativeConfig = personalPolicy
      ? personalNativeConfig(effectiveConfig, pinned?.kind === 'codex-dynamic' ? pinned.config as RpcObject | undefined : undefined)
      : pinned?.kind === 'codex-dynamic' && pinned.config !== undefined
        ? { ...pinned.config }
        : undefined;
    let r: RpcObject;
    try {
      // An ordinary optional decision failure may use a plain session;
      // revoked MAIN ownership/Stop must not create a native thread.
      operation?.check();
      r = await peer.call(id ? 'thread/resume' : 'thread/start', {
        ...(id ? { threadId: id } : {}),
        cwd: project,
        model,
        modelProvider: 'openai',
        approvalPolicy: threadPolicy?.approvalPolicy ?? wire.approvalPolicy,
        approvalsReviewer: wire.approvalsReviewer,
        sandbox: threadPolicy?.sandbox ?? wire.sandbox,
        ...(id ? {} : { serviceName: 'muxcode' }),
        ...(!id && ecoSurface ? { dynamicTools: ecoSurface.tools } : {}),
        // Native-capability overlay (official thread/start `config`, 0.158.0
        // schema): a pinned role surface may disable provider-native
        // capabilities — e.g. config.web_search='disabled' removes the
        // native Responses-API web-search lane the dynamicTools surface
        // cannot govern. Emitted verbatim; only declared keys travel.
        ...(nativeConfig !== undefined ? { config: nativeConfig } : {}),
      });
    } catch (error) {
      ecoSurface?.dispose();
      // A dead native thread is unresumable, not a transport blip: let the
      // conversation layer recover (empty legacy rows migrate to a draft)
      // instead of parking the user on generic transport forever.
      if (id != null && isUnresumableThreadError(error))
        throw new ProviderFault(
          'session-unresumable',
          "This OpenAI session can't be resumed. Start a new chat.",
        );
      throw error;
    }
    if (!sameProviderScope(scope, this.connection())) {
      ecoSurface?.dispose();
      throw new ProviderFault('stale-binding');
    }
    if (
      typeof r.thread?.id !== 'string' ||
      typeof r.model !== 'string' ||
      r.modelProvider !== 'openai' ||
      (id && r.thread.id !== id)
    ) {
      ecoSurface?.dispose();
      throw new ProviderFault('transport');
    }
    this.sessions.set(r.thread.id, {
      project,
      model: r.model,
      generation: this.generation,
      ...(threadPolicy !== undefined ? { restrictedNative: true } : {}),
      ...(signal?.purpose==='read-only-review'?{reviewOnly:true}:{}),
    });
    if (ecoSurface) this.ecoSurfaces.set(r.thread.id, ecoSurface);
    // New threads start in Ask for approval; resumed threads keep theirs.
    if (!this.approvalModes.has(r.thread.id))
      this.approvalModes.set(r.thread.id, id ? (this.approvalModes.get(id) ?? 'ask') : 'ask');
    return { id: r.thread.id, modelId: r.model };
  }
  create(
    project: string,
    model?: string,
    signal?: { initialRequest?: string; toolSurface?: ProviderToolSurface; purpose?: 'read-only-review' },
  ): Promise<AdapterSession> {
    return this.open(project, model, undefined, signal);
  }
  resume(id: string, project: string, model: string, signal?: { toolSurface?: ProviderToolSurface }): Promise<AdapterSession> {
    return this.open(project, model, id, signal);
  }
  async selectModel(id:string,modelId:string):Promise<string>{
    const peer=this.ready(),scope=this.connection();const session=this.sessions.get(id);
    if(!session||session.generation!==this.generation)throw new ProviderFault('stale-binding');
    if(this.runs.has(id)||this.preparingSkills.has(id))throw new ProviderFault('busy');
    if(typeof modelId!=='string'||!modelId||modelId.length>256)throw new ProviderFault('invalid-input');
    if(session.model===modelId)return modelId;
    await this.assertModelSupported(peer,scope,modelId);
    // rust-v0.153.4 TurnStartParams.model applies to this and subsequent turns.
    // Preserve the native thread/history; no turn is created by model selection.
    session.model=modelId;this.contexts.delete(id);this.latestTurns.delete(id);
    return modelId;
  }
  sessionIdentity(id:string){const session=this.sessions.get(id);if(!session)throw new ProviderFault('stale-binding');return session;}
  readOnlyReviewSurface():ProviderToolSurface{
    if(!this.expectedHome||!['0.158.0','0.163.0'].includes(this.version??''))throw new ProviderFault('unsupported','The installed Codex native isolation policy is not qualified.');
    return{kind:'codex-dynamic',policyHash:'cross-review-native-deny-v1',personalNativePolicy:true,config:{web_search:'disabled'},threadPolicy:{sandbox:'read-only',approvalPolicy:'never'},surface:{tools:[],handle:async()=>({success:false,text:'Cross-Review exposes no tools.'}),onCard:()=>()=>{},decide:()=>false,setApprovalMode:()=>{},dispose:()=>{}}};
  }
  async release(id: string): Promise<void> {
    if (this.runs.has(id)) throw new ProviderFault('busy');
    if (!this.sessions.has(id)) return;
    const r = await this.ready().call('thread/unsubscribe', { threadId: id });
    if (!['unsubscribed', 'notSubscribed', 'notLoaded'].includes(r.status))
      throw new ProviderFault('transport');
    this.sessions.delete(id);
    this.ecoSurfaces.get(id)?.dispose();
    this.ecoSurfaces.delete(id);
    for (const [key, card] of this.ecoCards)
      if (card.thread === id) this.ecoCards.delete(key);
  }
  /** Re-list native metadata at dispatch; never construct paths from renderer input. */
  private async skillItemsForTurn(peer:RpcPeer,input:ProviderInput,cwd:string):Promise<{items:readonly RpcObject[];admit:()=>void}>{
    if(!this.skills){assertExplicitSkillText(input.text,[]);const scope=this.connection();return {items:[],admit:()=>{if(this.peer!==peer||!sameProviderScope(scope,this.connection()))throw new ProviderFault('stale-binding');}};}
    const catalog=this.privateSkills,scope=this.connection();
    if(!catalog)throw new ProviderFault('unsupported');
    await catalog.sync(peer);
    await catalog.list(peer,cwd,()=>this.peer===peer&&sameProviderScope(scope,this.connection()));
    const selections=input.skillSelections??[];
    if(selections.some(s=>s.providerId!=='codex'||!sameProviderScope(s.scope,scope)))throw new ProviderFault('stale-binding');
    // Stable bundled ids retain the existing typed $id shorthand. Runtime display
    // names require an explicit scoped UI selection and cannot resolve by name.
    const stableIds=extractSkillMentions(input.text).filter(id=>this.skills!.list('codex').skills.some(s=>s.id===id));
    const items=catalog.items([...stableIds,...selections.map(s=>s.skillId)]);
    assertExplicitSkillText(input.text,items);return {items,admit:catalog.admission(()=>this.peer===peer&&sameProviderScope(scope,this.connection()))};
  }
  async send(
    id: string,
    input: ProviderInput,
    sink: AdapterTurn,
  ): Promise<ProviderTurnResult> {
    const peer = this.ready(),
      session = this.sessions.get(id);
    if (!session || session.generation !== this.generation)
      throw new ProviderFault('stale-binding');
    if (this.runs.has(id)) throw new ProviderFault('busy');
    if(!!input.readOnlyReview!==!!session.reviewOnly)throw new ProviderFault('invalid-input');
    const outputSchema = input.expectedResultContract?.kind === 'json'
      ? input.expectedResultContract.jsonSchema ? codexOutputSchema(input.expectedResultContract.jsonSchema) : (() => { throw new ProviderFault('invalid-input', 'CODEX_OUTPUT_SCHEMA_MISSING'); })()
      : undefined;
    await this.verifyConfiguration(peer, session.project);
    await this.readAccount();
    if (session.generation !== this.generation || this.ready() !== peer)
      throw new ProviderFault('stale-binding');
    const reasoning=await prepareReasoning(this,session.model,input.reasoning);
    // MUX-04: resolve skill items BEFORE the run starts. An unsupported
    // pinned server then fails this turn honestly WITHOUT tearing down
    // the runtime (the try below disconnects on turn failures by design).
    const preparation={cancelled:false};this.preparingSkills.set(id,preparation);
    let skillItems:readonly RpcObject[],admit=()=>{};
    try{
      const ticket=input.readOnlyReview?{items:[] as readonly RpcObject[],admit:()=>{}}:await this.skillItemsForTurn(peer,input,session.project);ticket.admit();skillItems=ticket.items;
      admit=ticket.admit;
      if(preparation.cancelled)return {text:'',stopped:true};
    }finally{if(this.preparingSkills.get(id)===preparation)this.preparingSkills.delete(id);}
    let run!: Run;
    const completed = new Promise<ProviderTurnResult>(
      (resolve, reject) => {
        run = {
          sink,
          text: '',
          ...(input.expectedResultContract ? { resultContract: input.expectedResultContract } : {}),
          agentItems: new Map(),
          agentDeltas: new Map(),
          settled: false,
          queue: [],
          resolve,
          reject,
          peer,
          stopping: false,
          ecoCalls: new Set(),
        };
      },
    );
    this.runs.set(id, run);
    // Parked Eco authority cards surface through the ordinary provider
    // approval channel (coordinator opaque id -> renderer -> decide).
    // Cards are surfaced only while this run owns the thread.
    const ecoSurface = this.ecoSurfaces.get(id);
    const unsubEco = ecoSurface?.onCard((card) => {
      if (this.runs.get(id) !== run) return;
      this.ecoCards.set(card.key, { thread: id, surface: ecoSurface });
      run.sink.approval(card.key, card.title, card.detail, [
        { id: 'accept', label: 'Allow once' },
        { id: 'decline', label: 'Decline' },
      ]);
    });
    // Attach rejection handler before turn/start: connection loss can occur before its reply.
    void completed.catch(() => undefined);
    try {
      admit();
      // The thread's unified approval mode selects real turn/start fields:
      // Ask surfaces on-request approvals to the user, Approve-for-me routes
      // them to the runtime auto reviewer, Full Access sends never plus a
      // relaxed per-turn sandbox. The UI effective mode is this same value.
      const wire = codexApprovalWire(this.approvalModeOf(id));
      // R5: a restricted thread keeps its containment on every turn —
      // 'never' + readOnly sandboxPolicy. Without this the first-class
      // turn/start fields would re-open the workspaceWrite/on-request lane
      // the thread-level restriction closed.
      const restricted = session.restrictedNative === true;
      if(reasoning.receipt)sink.reasoning?.(reasoning.receipt);
      const r = await peer.call('turn/start', {
        threadId: id,
        input: [
          { type: 'text', text: input.text, text_elements: [] },
          ...(input.images ?? []).map((url) => ({ type: 'image', url })),
          ...skillItems,
        ],
        cwd: session.project,
        model: session.model,
        ...(outputSchema ? { outputSchema } : {}),
        ...(reasoning.value===undefined?{}:{effort:reasoning.value}),
        approvalPolicy: restricted ? 'never' : wire.approvalPolicy,
        approvalsReviewer: wire.approvalsReviewer,
        sandboxPolicy: restricted ? {
          type: 'readOnly',
        } : wire.sandbox === 'danger-full-access' ? {
          type: 'dangerFullAccess',
        } : {
          type: 'workspaceWrite',
          writableRoots: [session.project],
          networkAccess: wire.turnNetworkAccess,
          excludeTmpdirEnvVar: true,
          excludeSlashTmp: true,
        },
      });
      if (this.runs.get(id) !== run) throw new ProviderFault('stale-binding');
      if (typeof r.turn?.id !== 'string') throw new ProviderFault('transport');
      run.turnId = r.turn.id;
      if(reasoning.receipt)sink.reasoning?.({...reasoning.receipt,acknowledged:true});
      this.latestTurns.set(id,r.turn.id);
      const queued = run.queue.splice(0);
      for (const e of queued) this.turnEvent(run, id, e.method, e.params, e.id);
      if (run.stopping) await this.cancel(id);
      return await completed;
    } catch (e) {
      // Shared-connection law: a semantic/model-specific failure is
      // request-scoped — it must NOT tear down a valid authenticated
      // connection that other seats share (the gpt-6-luna 400 killed every
      // sibling seat). Disconnect only when the connection itself is
      // invalid: real auth rejection, wire death, timeout, or an unknown
      // failure class (conservative).
      const code = e instanceof ProviderFault ? e.code : undefined;
      if (code === undefined || CODEX_CONNECTION_INVALIDATING.has(code)) {
        try {
          await this.disconnect();
        } catch {
          throw new ProviderFault(
            'runtime-stop-failed',
            'The runtime has not exited. This project remains locked; retry Disconnect in Connections.',
          );
        }
      }
      throw e;
    } finally {
      if (this.runs.get(id) === run) this.runs.delete(id);
      unsubEco?.();
      for (const c of run.ecoCalls) c.abort();
      for (const [key, card] of this.ecoCards)
        if (card.thread === id) this.ecoCards.delete(key);
      for (const [key, a] of this.approvals)
        if (a.thread === id) this.approvals.delete(key);
    }
  }
  async cancel(id: string): Promise<void> {
    const preparation=this.preparingSkills.get(id);if(preparation)preparation.cancelled=true;
    const run = this.runs.get(id);
    if (!run) return;
    run.stopping = true;
    // Stop in-flight Eco tool work first so parked authority cards and
    // spawned helper actions cancel before the runtime interrupt lands.
    for (const c of run.ecoCalls) c.abort();
    if (run.turnId)
      await run.peer.call('turn/interrupt', {
        threadId: id,
        turnId: run.turnId,
      });
  }
  async decide(id: string, key: string, choice: string): Promise<'submitted'> {
    const eco = this.ecoCards.get(key);
    if (eco) {
      // Parked Eco authority card: the user's choice settles the shared
      // mutation authority, then the tool call completes in-band.
      const run = this.runs.get(id);
      if (
        eco.thread !== id ||
        !run ||
        (choice !== 'accept' && choice !== 'decline') ||
        !eco.surface.decide(key, choice === 'accept' ? 'approve' : 'deny')
      )
        throw new ProviderFault('stale-binding');
      this.ecoCards.delete(key);
      run.sink.resolved(key);
      return 'submitted';
    }
    const a = this.approvals.get(key),
      run = this.runs.get(id);
    if (
      !a ||
      a.thread !== id ||
      a.turn !== run?.turnId ||
      !a.choices.includes(choice) ||
      a.peer !== this.peer
    )
      throw new ProviderFault('stale-binding');
    a.peer.answer(a.requestId, { decision: choice });
    return 'submitted';
  }
  async usage(): Promise<ProviderUsageSnapshot> {
    const scope = this.connection(),
      raw = await this.ready().call('account/rateLimits/read');
    if (!sameProviderScope(scope, this.connection()))
      throw new ProviderFault('stale-binding');
    return codexQuota(scope, raw);
  }
  protected message(
    method: string,
    params: RpcObject,
    requestId?: string | number,
  ): void {
    if(method==='thread/tokenUsage/updated'){
      const pending=this.runs.get(params.threadId);
      if(pending&&!pending.turnId){if(pending.queue.length>=4096)pending.reject(new ProviderFault('transport'));else pending.queue.push({method,params});return;}
      const s=this.sessions.get(params.threadId);
      if(s&&s.generation===this.generation&&typeof params.turnId==='string'&&this.latestTurns.get(params.threadId)===params.turnId){
        // F06 audit: tokenUsage.last carries per-turn sub-counters — attach
        // them when the runtime reports them (absent keys stay absent).
        const last=params.tokenUsage?.last;
        const n=(v:unknown):v is number=>typeof v==='number'&&Number.isSafeInteger(v)&&v>=0;
        const usage=last&&typeof last==='object'?{
          ...(n((last as RpcObject).inputTokens)?{inputTokens:(last as RpcObject).inputTokens as number}:{}),
          ...(n((last as RpcObject).outputTokens)?{outputTokens:(last as RpcObject).outputTokens as number}:{}),
          ...(n((last as RpcObject).cachedInputTokens)?{cacheReadTokens:(last as RpcObject).cachedInputTokens as number}:{}),
          ...(n((last as RpcObject).reasoningOutputTokens)?{reasoningTokens:(last as RpcObject).reasoningOutputTokens as number}:{}),
          ...(n((last as RpcObject).totalTokens)?{totalTokens:(last as RpcObject).totalTokens as number}:{}),
        }:undefined;
        const c={...contextSnapshot(this.connection(),params.threadId,s.model,'Codex '+this.version+' thread/tokenUsage/updated.last',params.tokenUsage?.last?.totalTokens,params.tokenUsage?.modelContextWindow,undefined,params.turnId),...(usage&&Object.keys(usage).length>0?{usage}:{})};
        this.contexts.set(params.threadId,c);this.publish({type:'context',context:c});
      }
      return;
    }
    if (method === 'account/login/completed') {
      const a = this.attempt;
      if (!a || a.cancelled) return;
      if (!a.loginId) {
        this.earlyLogin = params;
        return;
      }
      if (params.loginId !== a.loginId) return;
      this.attempt = undefined;
      this.login = undefined;
      if (params.success === true) {
        this.requiresSignIn=false;
        this.status = 'disconnected';
        void this.readAccount().catch(() =>
          this.clearAccount('error', 'The account could not be verified.'),
        );
      } else this.clearAccount('error', 'Sign-in did not complete.');
      return;
    }
    if(method==='skills/changed'){this.privateSkills?.invalidate();this.publish({type:'skills-changed',scope:this.connection()});return;}
    if (method === 'account/updated') {
      if (!this.suspended && !this.attempt)
        void this.readAccount().catch(() =>
          this.clearAccount('attention', 'Account status needs attention.'),
        );
      return;
    }
    if (method === 'account/rateLimits/updated') {
      if (this.status === 'connected')
        this.publish({
          type: 'usage',
          usage: codexQuota(this.connection(), params, 'patch'),
        });
      return;
    }
    if (method === 'serverRequest/resolved') {
      for (const [key, a] of this.approvals)
        if (a.requestId === params.requestId && a.thread === params.threadId) {
          this.runs.get(a.thread)?.sink.resolved(key);
          this.approvals.delete(key);
        }
      return;
    }
    const thread = typeof params.threadId === 'string' ? params.threadId : '',
      run = this.runs.get(thread);
    if (!run) {
      if (requestId !== undefined) this.peer?.reject(requestId);
      return;
    }
    if (!run.turnId) {
      if (run.queue.length >= 4096) {
        run.reject(new ProviderFault('transport'));
        return;
      }
      run.queue.push({ method, params, id: requestId });
      return;
    }
    this.turnEvent(run, thread, method, params, requestId);
  }
  private turnEvent(
    run: Run,
    thread: string,
    method: string,
    p: RpcObject,
    id?: string | number,
  ): void {
    if (run.settled) { if (id !== undefined) run.peer.reject(id); return; }
    const turn = p.turnId ?? p.turn?.id;
    if (turn !== run.turnId) {
      if (id !== undefined) run.peer.reject(id);
      return;
    }
    if(method==='thread/tokenUsage/updated'){this.message(method,p,id);return;}
    let presentation = this.toolPresentations.get(run);
    if (!presentation) { presentation = new ToolPresentation(); this.toolPresentations.set(run, presentation); }
    const activity = presentation.codex(method, p);
    if (activity) run.sink.activity?.(activity);
    if (method === 'item/agentMessage/delta' && typeof p.delta === 'string') {
      if (typeof p.itemId === 'string') {
        if (run.agentItems.has(p.itemId)) return;
        run.agentDeltas.set(p.itemId, (run.agentDeltas.get(p.itemId) ?? '') + p.delta);
      }
      run.text += p.delta;
      run.sink.delta(p.delta);
    } else if (method === 'item/completed' && p.item?.type === 'agentMessage' && typeof p.item.id === 'string') {
      const item: CompletedAgentItem = { itemId: p.item.id, text: typeof p.item.text === 'string' ? p.item.text : '', phase: p.item.phase, ...(p.item.truncated === true ? { truncated: true } : {}) };
      const prior = run.agentItems.get(item.itemId);
      if (prior) {
        if (prior.text !== item.text || prior.phase !== item.phase) run.agentItems.set(item.itemId, { ...prior, invalid: true });
      } else {
        run.agentItems.set(item.itemId, item);
        // A completed item is authoritative. Only its unseen suffix is a
        // display delta; never append the full final item after its deltas.
        const streamed = run.agentDeltas.get(item.itemId) ?? '';
        if (item.text.startsWith(streamed)) {
          const suffix = item.text.slice(streamed.length);
          if (suffix) { run.text += suffix; run.sink.delta(suffix); }
        }
      }
    } else if (method === 'turn/completed') {
      run.settled = true;
      if (p.turn?.status === 'failed')
        run.reject(codexTurnFault(p.turn?.error));
      else if (['completed', 'interrupted'].includes(p.turn?.status))
        run.resolve({
          text: run.text,
          stopped: p.turn.status === 'interrupted',
          ...(run.resultContract ? { finalResult: codexFinalResult(thread, run.turnId!, [...run.agentItems.values()], p.turn.status === 'interrupted', run.resultContract) } : {}),
        });
      else run.reject(new ProviderFault('transport'));
    } else if (
      id !== undefined &&
      [
        'item/commandExecution/requestApproval',
        'item/fileChange/requestApproval',
      ].includes(method)
    ) {
      const choices = ['accept', 'decline'].filter(
        (c) =>
          !Array.isArray(p.availableDecisions) ||
          p.availableDecisions.includes(c),
      );
      if (!choices.includes('decline')) choices.push('decline');
      const key = randomUUID();
      this.approvals.set(key, {
        thread,
        turn: run.turnId!,
        requestId: id,
        choices,
        peer: run.peer,
      });
      // R5-D: every provider-native approval carries a structured subject
      // derived from the RPC method — never from human command text. A
      // missing subject on a restricted Trading role must never reach a
      // human surface (RR-E-D1: a subjectless commandExecution approval
      // persisted Allow once/Decline on Luna Quant).
      const subject =
        method === 'item/commandExecution/requestApproval'
          ? {
              kind: 'terminal',
              ...(typeof p.command === 'string' ? { command: p.command } : {}),
            }
          : method === 'item/fileChange/requestApproval'
            ? {
                kind: 'filesystem-write',
                ...(typeof p.grantRoot === 'string'
                  ? { path: p.grantRoot }
                  : {}),
              }
            : { kind: 'unknown-native' };
      run.sink.approval(
        key,
        method.includes('commandExecution')
          ? 'Codex command permission'
          : 'Codex file permission',
        typeof p.command === 'string'
          ? p.command
          : typeof p.reason === 'string'
            ? p.reason
            : 'Review the requested workspace change.',
        choices.map((c) => ({
          id: c,
          label: c === 'accept' ? 'Allow once' : 'Decline',
        })),
        subject,
      );
    } else if (
      id !== undefined &&
      method === 'item/permissions/requestApproval'
    )
      run.peer.answer(id, { permissions: {}, scope: 'turn' });
    else if (id !== undefined && method === 'item/tool/call')
      this.ecoToolCall(run, thread, p, id);
    else if (id !== undefined) run.peer.reject(id);
  }
  /**
   * Official dynamic-tool request (experimental API, codex-cli 0.153.4):
   * route the structured call into this thread's Eco surface and answer
   * with DynamicToolCallResponse. A surfaced card parks inside the call
   * until the user decides through the ordinary approval channel. The
   * request always gets a structured response — never a raw reject — so a
   * helper failure reads as a bounded tool error to the planner.
   */
  private ecoToolCall(
    run: Run,
    thread: string,
    p: RpcObject,
    id: string | number,
  ): void {
    const surface = this.ecoSurfaces.get(thread),
      peer = run.peer;
    if (!surface || typeof p.tool !== 'string') {
      peer.answer(id, {
        success: false,
        contentItems: [{ type: 'inputText', text: 'ECO_TOOL_UNAVAILABLE' }],
      });
      return;
    }
    const controller = new AbortController();
    run.ecoCalls.add(controller);
    const live = (): boolean =>
      this.runs.get(thread) === run && this.peer === peer && !run.stopping;
    void surface
      .handle(p.tool, p.arguments, {
        signal: controller.signal,
        live,
        hostSessionId: thread,
      })
      .then((r) =>
        peer.answer(id, {
          success: r.success === true,
          contentItems: [{ type: 'inputText', text: r.text }],
        }),
      )
      .catch((e) =>
        peer.answer(id, {
          success: false,
          contentItems: [
            {
              type: 'inputText',
              text: `ECO_DENIED ${e instanceof Error ? e.message : 'failed'}`.slice(0, 2000),
            },
          ],
        }),
      )
      .finally(() => run.ecoCalls.delete(controller));
  }
  protected invalidate(): void {
    this.privateSkills?.invalidate();
    this.contexts.clear();this.latestTurns.clear();
    for (const run of this.runs.values()) {
      for (const c of run.ecoCalls) c.abort();
      run.reject(new ProviderFault('stale-binding'));
    }
    this.runs.clear();
    this.sessions.clear();
    this.approvals.clear();
    this.approvalModes.clear();
    for (const surface of this.ecoSurfaces.values()) surface.dispose();
    this.ecoSurfaces.clear();
    this.ecoCards.clear();
  }
}
import {catalogReasoning,rememberReasoningModels,prepareReasoning} from './reasoning.js';
