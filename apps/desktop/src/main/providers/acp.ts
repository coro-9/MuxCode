import { isNewModelSelectionAllowed } from './model-selection-policy.js';
// Shared Agent Client Protocol (ACP) provider adapter (KIMI/GROK dual
// integration). One reusable adapter serves both vendors; everything
// vendor-specific lives in the AcpSpec descriptor below. The wire protocol
// never leaves this file — the app boundary stays ProviderAdapter.
//
// Isolation contract (same law as codex/copilot):
//   - The runtime is a MuxCode-owned binary launched with a private
//     provider home (KIMI_CODE_HOME / GROK_HOME). No inherited API keys,
//     no global home, no PATH discovery, no external runtime selector.
//   - Vendor-owned subscription login only. Device challenges are parsed
//     from a bounded owned login child; ACP peer stderr stays private.
//   - Fail-closed typed faults; unknown agent names fail the handshake.
import {
  existsSync,
  mkdirSync,
  readFileSync,
  writeFileSync,
} from 'node:fs';
import { createHash, randomUUID } from 'node:crypto';
import { join, resolve } from 'node:path';
import {
  sameProviderScope,
  sanitizeToolActivity,
  safeToolText,
  extractSkillMentions,
  type Capability,
  type ContextSnapshot,
  type ProductPermission,
  type ProviderCapabilities,
  type ProviderConnection,
  type ProviderDescriptor,
  type ProviderModel,
  type ProviderUsageSnapshot,
  type ReasoningCapability,
  type RuntimeSkillsReport,
  type ProviderSkillsReport,
  type SkillSelection,
  type ToolActivity,
} from '@muse-code-desktop/shared-contracts';
import { accountEpoch } from './acp-ownership.js';
import { abortable, checkAbort } from './run-cancellation.js';
import { ToolPresentation } from './tool-presentation.js';
import { syncHomeSkills } from './acp-skills.js';
export { syncHomeSkills } from './acp-skills.js';
import { NativeProvider } from './native-provider.js';
import {
  ProviderFault,
  type AdapterSession,
  type AdapterTurn,
  type ProviderInput,
  type ProviderToolSurface,
  validateSkillSelections,
} from './core.js';
import type { RpcFactory, RpcObject, RpcPeer } from './rpc.js';
import { acpDeviceLogin, type LoginProcess } from './acp-login.js';
import type { BundledSkillStore } from './bundled-skill-store.js';
import { rememberReasoningModels, forgetReasoningModels, prepareReasoning } from './reasoning.js';
import type { AcpMuxBoostTools } from '../muxboost/acp-tools.js';
import { SUPPLEMENT_LIMITS } from '../../muxboost/pass2-contracts.js';

const yes: Capability = { state: 'supported' };
const no = (reason: string): Capability => ({ state: 'unsupported', reason });

/** Everything vendor-specific about an ACP peer. */
export interface AcpSpec {
  readonly id: 'kimi' | 'grok';
  readonly name: string;
  readonly runtime: string;
  /** Spawn arguments for the ACP stdio server. */
  readonly args: readonly string[];
  /** Official device-login child arguments (bounded separate process). */
  readonly loginArgs: readonly string[];
  /** Documented public verification URL shape emitted by the login flow. */
  readonly loginUrl: RegExp;
  /** agentInfo.name must match this or the handshake fails closed. */
  readonly agentName: RegExp;
  /** Grok dialect: when the runtime omits agentInfo, this initialize._meta
   * key must be === true and _meta.agentVersion carries the version. */
  readonly agentMetaMarker?: string;
  /** Private-home environment variable owned by this spec. */
  readonly homeEnv: 'KIMI_CODE_HOME' | 'GROK_HOME';
  /** Explicit skill invocation prefix inside prompt text. */
  readonly skillPrefix: (name: string) => string;
  /** Product approval modes -> candidate provider mode ids (first wins). */
  readonly modes: Record<ProductPermission, readonly string[]>;
  /** Official sign-out RPC supported over ACP (kimi `logout`). */
  readonly logoutRpc: boolean;
  /** Official CLI fallback logout arguments when no ACP RPC exists. */
  readonly logoutArgs?: readonly string[];
  /** session/delete is advertised (probe sessions leave no trace). */
  readonly canDeleteSession: boolean;
  readonly images: boolean;
  readonly capabilities: ProviderCapabilities;
  /** Auth-session probes may leave a trace; session/delete removes it. */
  readonly authNotice: string;
  readonly signOutNotice: string;
}

export const KIMI_SPEC: AcpSpec = {
  id: 'kimi',
  name: 'Kimi Code',
  runtime: 'Official Kimi Code CLI · ACP v1',
  args: ['acp'],
  loginArgs: ['acp', '--login', '--region', 'global'],
  loginUrl: /https:\/\/www\.kimi\.(?:ai|com)\/code\/authorize_device\?[^\s"']+/,
  agentName: /kimi/i,
  homeEnv: 'KIMI_CODE_HOME',
  skillPrefix: (name) => `/skill:${name}`,
  modes: {
    ask: ['manual', 'default', 'ask'],
    'scoped-auto': [],
    full: ['yolo', 'bypassPermissions'],
  },
  logoutRpc: true,
  canDeleteSession: true,
  images: true,
  capabilities: {
    resume: yes,
    modelChange: yes,
    cancellation: yes,
    approvals: yes,
    usage: {
      state: 'unavailable',
      reason: 'The official Kimi runtime does not expose subscription quota over ACP.',
    },
    images: yes,
    files: yes,
    commands: yes,
  },
  authNotice: 'Connect with your Kimi subscription.',
  signOutNotice: 'Signed out through the official Kimi Code logout. Browser SSO may still be active.',
};

export const GROK_SPEC: AcpSpec = {
  id: 'grok',
  name: 'Grok Build',
  runtime: 'Official Grok Build CLI · ACP v1',
  args: ['agent', 'stdio'],
  loginArgs: ['login', '--device-auth'],
  loginUrl: /https:\/\/accounts\.x\.ai\/oauth2\/device\?[^\s"']+/,
  agentName: /grok|xai/i,
  agentMetaMarker: 'grokShell',
  homeEnv: 'GROK_HOME',
  skillPrefix: (name) => `/user:${name}`,
  modes: {
    ask: ['default', 'manual'],
    'scoped-auto': ['auto'],
    full: ['bypassPermissions', 'yolo'],
  },
  logoutRpc: false,
  logoutArgs: ['logout'],
  canDeleteSession: false,
  images: false,
  capabilities: {
    resume: yes,
    modelChange: yes,
    cancellation: yes,
    approvals: yes,
    usage: {
      state: 'unavailable',
      reason: 'The official Grok runtime does not expose subscription quota over ACP.',
    },
    images: no('The official Grok Build ACP runtime reports no image input support.'),
    files: yes,
    commands: yes,
  },
  authNotice: 'Connect with your xAI subscription.',
  signOutNotice: 'Signed out through the official Grok CLI. Browser SSO may still be active.',
};

interface AcpConfigOption {
  id: string;
  name: string;
  value?: string;
  options: { value: string; name: string }[];
}
interface AcpSession {
  id: string;
  project: string;
  model: string;
  generation: number;
  peer: RpcPeer;
  configOptions: AcpConfigOption[];
  modes?: { current: string; available: { id: string; name: string }[] };
  commands: { name: string; description: string }[];
  usage?: { used?: number; size?: number; observedAt: string };
}
interface Run {
  sink: AdapterTurn;
  text: string;
  controller: AbortController;
  presentation: ToolPresentation;
  dispatched: boolean;
}
interface PendingApproval {
  requestId: string | number;
  sessionId: string;
  peer: RpcPeer;
  optionIds: Set<string>;
}

/** Best-effort private-home config: Kimi merges every brand skill dir by
 * default (~/.claude, ~/.codex, generic dirs) — that would leak global
 * skills into the private runtime. Written once at home creation; a
 * runtime-managed config is never clobbered. */
export function ensureHomeConfig(home: string, spec: AcpSpec): void {
  const file = join(home, 'config.toml');
  if (existsSync(file)) return;
  mkdirSync(home, { recursive: true });
  if (spec.id === 'kimi')
    writeFileSync(
      file,
      'merge_all_available_skills = false\ntelemetry = false\n',
      'utf8',
    );
}

function configOptionsOf(res: RpcObject): AcpConfigOption[] {
  const raw = res.configOptions;
  if (!Array.isArray(raw)) return [];
  return raw
    .map((o): AcpConfigOption | null => {
      if (!o || typeof o !== 'object') return null;
      const r = o as Record<string, unknown>;
      const options = Array.isArray(r.options)
        ? r.options
            .map((v): { value: string; name: string } | null => {
              if (typeof v === 'string') return { value: v, name: v };
              if (v && typeof v === 'object') {
                const e = v as Record<string, unknown>;
                if (typeof e.value === 'string')
                  return {
                    value: e.value,
                    name:
                      typeof e.name === 'string' && e.name
                        ? e.name
                        : e.value,
                  };
              }
              return null;
            })
            .filter((v): v is { value: string; name: string } => v !== null)
        : [];
      if (typeof r.id !== 'string' || !options.length) return null;
      return {
        id: r.id,
        name: typeof r.name === 'string' ? r.name : r.id,
        value:
          typeof r.currentValue === 'string'
            ? r.currentValue
            : typeof r.value === 'string'
              ? r.value
              : undefined,
        options,
      };
    })
    .filter((o): o is AcpConfigOption => o !== null);
}
function modesOf(res: RpcObject): AcpSession['modes'] {
  const m = res.modes;
  if (!m || typeof m !== 'object') return undefined;
  const r = m as Record<string, unknown>;
  const available = Array.isArray(r.availableModes)
    ? r.availableModes
        .map((v) => {
          const e = v as Record<string, unknown> | null;
          return e && typeof e.id === 'string'
            ? { id: e.id, name: typeof e.name === 'string' ? e.name : e.id }
            : null;
        })
        .filter((v): v is { id: string; name: string } => v !== null)
    : [];
  return typeof r.currentModeId === 'string'
    ? { current: r.currentModeId, available }
    : undefined;
}
function modelOption(options: readonly AcpConfigOption[]): AcpConfigOption | undefined {
  return (
    options.find((o) => o.id === 'model') ??
    options.find((o) => /model/i.test(o.name)) ??
    options.find((o) => /model/i.test(o.id))
  );
}
function reasoningOption(
  options: readonly AcpConfigOption[],
): AcpConfigOption | undefined {
  return options.find((o) =>
    /think|reason|effort/i.test(`${o.id} ${o.name}`),
  );
}
function reasoningCapability(
  option: AcpConfigOption | undefined,
  version: string | undefined,
): ReasoningCapability | undefined {
  if (!option) return undefined;
  const toggle =
    option.options.length <= 2 &&
    option.options.every((o) => /^(on|off|true|false|enabled|disabled)$/i.test(o.value));
  return {
    status: 'supported',
    kind: toggle ? 'toggle' : 'effort',
    options: option.options
      .slice(0, 10)
      .map((o) => ({ nativeValue: o.value, label: o.name })),
    defaultNativeValue: option.value ?? null,
    appliesTo: 'sessionDefault',
    source: 'liveCatalog',
    runtimeVersion: version ?? 'unknown',
    reset: option.value !== undefined ? 'explicitDefault' : 'unavailable',
    reason: 'Session-scoped provider option; applied before the submitted turn.',
  };
}

export class AcpProvider extends NativeProvider {
  readonly presentationContext = 'session' as const;
  readonly descriptor: ProviderDescriptor;
  private muxBoost?: AcpMuxBoostTools;
  private skillsStore?: BundledSkillStore;
  private home = '';
  private probeDir = '';
  private loginFactory:
    | ((challenge: (url: string, code: string) => void) => LoginProcess)
    | undefined;
  private attempt: { id: string } | undefined;
  private loginProcess: LoginProcess | undefined;
  private readonly logoutOperation?: () => Promise<void>;
  private authChecked: { generation: number; authed: boolean } | undefined;
  private catalog:
    | {
        generation: number;
        runtimeId: string;
        options: AcpConfigOption[];
        info?: { available: { id: string; name: string }[]; current: string };
      }
    | undefined;
  private readonly modelReasoning = new Map<string, AcpConfigOption>();
  private readonly sessions = new Map<string, AcpSession>();
  private readonly runs = new Map<string, Run>();
  private readonly approvals = new Map<string, PendingApproval>();

  constructor(
    factory: RpcFactory | null,
    connectionId: string,
    private readonly spec: AcpSpec,
    options: {
      skills?: BundledSkillStore;
      home?: string;
      probeDir?: string;
      login?: (challenge: (url: string, code: string) => void) => LoginProcess;
      logout?: () => Promise<void>;
    } = {},
  ) {
    super(factory, connectionId);
    this.skillsStore = options.skills;
    this.home = options.home ?? '';
    this.probeDir = options.probeDir ?? '';
    this.loginFactory = options.login;
    this.logoutOperation = options.logout;
    this.descriptor = {
      id: spec.id,
      name: spec.name,
      runtime: spec.runtime,
      stopBehavior: 'remote-cancel',
      capabilities: spec.capabilities,
    };
  }
  configureMuxBoost(tools: AcpMuxBoostTools): void {
    this.muxBoost = tools;
  }
  configureLogin(
    login: (challenge: (url: string, code: string) => void) => LoginProcess,
  ): void {
    this.loginFactory = login;
  }
  configureHome(home: string, probeDir: string): void {
    this.home = home;
    this.probeDir = probeDir;
  }

  /* ---------- lifecycle ---------- */

  protected async handshake(peer: RpcPeer): Promise<void> {
    const res = await peer.call(
      'initialize',
      {
        protocolVersion: 1,
        clientCapabilities: {
          fs: { readTextFile: false, writeTextFile: false },
          terminal: false,
        },
        clientInfo: { name: 'MuxCode', version: '1' },
      },
      30_000,
    );
    if (res.protocolVersion !== 1)
      throw new ProviderFault('unsupported', 'ACP protocol version mismatch.');
    const agent = res.agentInfo as Record<string, unknown> | undefined;
    const meta = res._meta as Record<string, unknown> | undefined;
    if (typeof agent?.name === 'string') {
      if (!this.spec.agentName.test(agent.name))
        throw new ProviderFault('unsupported', 'Unexpected ACP agent identity.');
      this.version =
        typeof agent.version === 'string' ? agent.version : undefined;
    } else if (
      this.spec.agentMetaMarker &&
      meta?.[this.spec.agentMetaMarker] === true &&
      typeof meta.agentVersion === 'string'
    ) {
      this.version = meta.agentVersion;
    } else throw new ProviderFault('unsupported', 'Unexpected ACP agent identity.');
  }

  /** A live, auth-gated `session/new` on the control directory proves the
   * subscription credential inside the private home. The probe session is
   * closed (and deleted where supported) so it leaves no lasting trace.
   * Result is cached per generation so repeated inspect() calls are cheap. */
  private async authProbe(force = false): Promise<boolean> {
    if (
      !force &&
      this.authChecked &&
      this.authChecked.generation === this.generation
    )
      return this.authChecked.authed;
    const peer = this.peer;
    const generation = this.generation;
    if (!peer) return false;
    try {
      const res = await peer.call(
        'session/new',
        { cwd: this.probeDir || process.cwd(), mcpServers: [] },
        30_000,
      );
      const id = typeof res.sessionId === 'string' ? res.sessionId : '';
      if (!id) throw new ProviderFault('transport');
      if (this.peer !== peer || this.generation !== generation) throw new ProviderFault('stale-binding');
      this.harvestCatalog(res);
      await this.closeRuntimeSession(peer, id);
      if (this.peer !== peer || this.generation !== generation) throw new ProviderFault('stale-binding');
      this.authChecked = { generation: this.generation, authed: true };
      return true;
    } catch (e) {
      if (this.peer !== peer || this.generation !== generation) throw new ProviderFault('stale-binding');
      if (e instanceof ProviderFault && e.code === 'auth-required') {
        this.authChecked = { generation: this.generation, authed: false };
        return false;
      }
      // Timeout, transport, entitlement and protocol failures are not auth proof.
      throw e;
    }
  }
  private async closeRuntimeSession(peer: RpcPeer, id: string): Promise<void> {
    try {
      await peer.call('session/close', { sessionId: id }, 10_000);
    } catch {
      /* Closing a runtime binding must never delete remote history. */
    }
  }
  private acceptAccount(rotate = false): void {
    this.requiresSignIn = false;
    this.setAccount(accountEpoch(this.home, rotate));
    this.accountLabel = 'Signed-in account';
    this.changed();
  }
  protected async readAccount(): Promise<void> {
    if (this.requiresSignIn || (this.status === 'connecting' && this.login)) return;
    if (await this.authProbe()) {
      this.acceptAccount();
      return;
    }
    this.clearAccount('disconnected', this.spec.authNotice);
  }

  async connect(mode?: 'browser' | 'device'): Promise<ProviderConnection> {
    void mode; // The vendor decides; both providers use a device flow.
    if (this.attempt) throw new ProviderFault('busy');
    const attempt = { id: randomUUID() };
    this.attempt = attempt;
    this.enableConnection();
    const current = (): void => { if (this.attempt !== attempt || !this.connectionEnabled || this.suspended) throw new ProviderFault('stale-binding'); };
    try {
      await this.ensure();
      if (this.attempt !== attempt) throw new ProviderFault('stale-binding');
      if (!this.connectionEnabled)
        return this.clearThen('disconnected', 'Connection is disabled.');
      if (!this.requiresSignIn && await this.authProbe()) {
        current();
        this.acceptAccount();
        return this.connection();
      }
      current();
      if (!this.loginFactory)
        throw new ProviderFault('unsupported', 'Login is unavailable.');
      this.status = 'connecting';
      this.authentication = 'signing-in';
      this.detail = '';
      this.changed();
      // Vendor-owned device login in a bounded child against the same
      // private home. Only the public URL + user code are surfaced.
      const process = this.loginFactory((url, code) => {
        if (this.attempt !== attempt) return;
        this.login = { attemptId: attempt.id, url, code };
        this.changed();
      });
      this.loginProcess = process;
      await process.completion;
      if (this.attempt !== attempt) throw new ProviderFault('stale-binding');
      this.login = undefined;
      // The running ACP peer may cache pre-login auth state; restart it so
      // the next probe reads the fresh credential.
      const peer = this.peer;
      this.peer = null;
      if (peer) await this.closePeer(peer);
      current();
      await this.ensure();
      current();
      if (await this.authProbe(true)) {
        current();
        this.acceptAccount(true);
        return this.connection();
      }
      throw new ProviderFault('auth-required');
    } catch (e) {
      if (this.attempt !== attempt) throw e;
      this.login = undefined;
      if (e instanceof ProviderFault && e.code === 'auth-required')
        this.clearAccount(
          'disconnected',
          'The vendor sign-in did not complete. Connect to try again.',
        );
      else if (e instanceof ProviderFault && e.code === 'timeout')
        this.clearAccount(
          'error',
          'The vendor sign-in timed out. Connect to try again.',
        );
      else if (e instanceof ProviderFault && e.code === 'setup-required') this.clearAccount('not-installed', e.message);
      else if (e instanceof ProviderFault && e.code === 'entitlement-required') this.clearAccount('attention', 'The vendor runtime requires an eligible subscription. Account access and model entitlement are separate.');
      else this.clearAccount('error', 'The vendor sign-in could not be confirmed. Connect to try again.');
      throw e;
    } finally {
      if (this.attempt === attempt) {
        this.attempt = undefined;
        this.loginProcess = undefined;
      }
    }
  }
  private clearThen(
    state: ProviderConnection['state'],
    detail: string,
  ): ProviderConnection {
    this.clearAccount(state, detail);
    return this.connection();
  }
  async cancelConnect(): Promise<void> {
    const login = this.loginProcess;
    this.attempt = undefined;
    this.loginProcess = undefined;
    this.login = undefined;
    this.clearAccount('disconnected', 'Sign-in was cancelled. Connect to try again.');
    await login?.cancel();
  }
  override async disconnect(): Promise<void> {
    const login = this.loginProcess;
    this.attempt = undefined;
    this.loginProcess = undefined;
    const closing = super.disconnect();
    await login?.cancel();
    await closing;
  }

  async signOut(): Promise<void> {
    if (!this.spec.logoutRpc && !this.spec.logoutArgs)
      throw new ProviderFault('unsupported', 'No official sign-out path.');
    if (this.attempt) await this.cancelConnect();
    await this.logoutWith(async (peer) => {
      this.assertLogoutIdentity(accountEpoch(this.home));
      if (this.logoutOperation) { await this.logoutOperation(); return; }
      if (this.spec.logoutRpc) {
        await peer.call('logout', {}, 30_000);
        return;
      }
      const path = this.launchPath();
      if (!path || !this.spec.logoutArgs)
        throw new ProviderFault('transport');
      const child = acpDeviceLogin(
        path,
        this.spec.logoutArgs,
        /$^/,
        () => undefined,
        this.launchEnv(),
      );
      const timer = setTimeout(() => void child.cancel(), 30_000);
      try {
        await child.completion;
      } finally {
        clearTimeout(timer);
      }
    });
    accountEpoch(this.home, true);
    this.authChecked = undefined;
  }
  /** The factory knows the verified binary path; the registry injects it
   * through configureLogin. We reuse its launch shape for `logout`. */
  private launchPath(): string | undefined {
    return this.launchInfo?.path;
  }
  private launchInfo: { path: string; env?: NodeJS.ProcessEnv; cwd?: string; supervisor?: string } | undefined;
  configureLaunch(path: string, env?: NodeJS.ProcessEnv, cwd?: string, supervisor?: string): void {
    this.launchInfo = { path, env, cwd, supervisor };
  }
  private launchEnv(): { cwd?: string; env?: NodeJS.ProcessEnv; supervisor?: string } {
    return { env: this.launchInfo?.env, cwd: this.launchInfo?.cwd, supervisor: this.launchInfo?.supervisor };
  }

  /* ---------- wire handlers ---------- */

  protected message(method: string, params: RpcObject, id?: string | number): void {
    if (method === 'session/request_permission' && id !== undefined) {
      this.permission(id, params);
      return;
    }
    if (id !== undefined) {
      // fs/terminal/elicitation client services are not implemented; the
      // declared clientCapabilities say so. Reject cleanly instead of
      // hanging the agent.
      this.peer?.reject(id);
      return;
    }
    if (method === 'session/update') this.sessionUpdate(params);
  }

  private permission(requestId: string | number, params: RpcObject): void {
    const sessionId = typeof params.sessionId === 'string' ? params.sessionId : '';
    const run = this.runs.get(sessionId);
    const peer = this.peer;
    if (!run || run.controller.signal.aborted || !peer) {
      this.peer?.reject(requestId);
      return;
    }
    const toolCall = (params.toolCall ?? {}) as Record<string, unknown>;
    const options = Array.isArray(params.options) ? params.options : [];
    const choices = options
      .map((o) => {
        const e = o as Record<string, unknown> | null;
        return e && typeof e.optionId === 'string'
          ? {
              id: e.optionId,
              label: safeToolText(typeof e.name === 'string' && e.name ? e.name : e.optionId, 256) ?? 'Option',
            }
          : null;
      })
      .filter((c): c is { id: string; label: string } => c !== null);
    const approvalId = `acp-${String(requestId)}`;
    this.approvals.set(approvalId, {
      requestId,
      sessionId,
      peer,
      optionIds: new Set(choices.map((c) => c.id)),
    });
    const fields = [
      typeof toolCall.title === 'string' ? toolCall.title : undefined,
      typeof toolCall.kind === 'string' ? `kind: ${toolCall.kind}` : undefined,
    ].filter(Boolean);
    run.sink.approval(
      approvalId,
      'Provider requests approval',
      safeToolText(fields.join(' · '), 2000) ?? '',
      choices.length
        ? choices
        : [
            { id: 'allow', label: 'Allow' },
            { id: 'deny', label: 'Deny' },
          ],
    );
  }

  async decide(
    sessionId: string,
    approvalId: string,
    choice: string,
  ): Promise<void> {
    const pending = this.approvals.get(approvalId);
    if (!pending || pending.sessionId !== sessionId)
      throw new ProviderFault('stale-binding');
    this.approvals.delete(approvalId);
    // An unrecognized choice cancels the request — never silently map it
    // onto an arbitrary allow/deny option.
    const optionId = pending.optionIds.has(choice) ? choice : undefined;
    await pending.peer.answer(pending.requestId, {
      outcome:
        optionId === undefined
          ? { outcome: 'cancelled' }
          : { outcome: 'selected', optionId },
    });
  }

  private sessionUpdate(params: RpcObject): void {
    const sessionId = typeof params.sessionId === 'string' ? params.sessionId : '';
    const run = this.runs.get(sessionId);
    const session = this.sessions.get(sessionId);
    const update = (params.update ?? {}) as Record<string, unknown>;
    const kind = typeof update.sessionUpdate === 'string' ? update.sessionUpdate : '';
    if (kind === 'available_commands_update' && session) {
      session.commands = Array.isArray(update.availableCommands)
        ? update.availableCommands
            .map((c) => {
              const e = c as Record<string, unknown> | null;
              return e && typeof e.name === 'string'
                ? {
                    name: e.name,
                    description:
                      typeof e.description === 'string' ? e.description : '',
                  }
                : null;
            })
            .filter((c): c is { name: string; description: string } => c !== null)
            .slice(0, 64)
        : [];
      return;
    }
    if (kind === 'current_mode_update' && session) {
      session.modes = {
        available: session.modes?.available ?? [],
        current: String(update.currentModeId ?? session.modes?.current ?? ''),
      };
      return;
    }
    if (kind === 'config_option_update' && session) {
      session.configOptions = configOptionsOf({ configOptions: update.configOptions });
      session.model = modelOption(session.configOptions)?.value ?? session.model;
      this.harvestCatalog({ configOptions: update.configOptions });
      forgetReasoningModels(this);
      return;
    }
    if (kind === 'usage_update' && session) {
      session.usage = {
        used: typeof update.used === 'number' ? update.used : undefined,
        size: typeof update.size === 'number' ? update.size : undefined,
        observedAt: new Date().toISOString(),
      };
      return;
    }
    if (!run || run.controller.signal.aborted) return;
    if (kind === 'agent_message_chunk') {
      const content = update.content as Record<string, unknown> | undefined;
      if (content?.type === 'text' && typeof content.text === 'string') {
        run.text += content.text;
        run.sink.delta(content.text);
      }
      return;
    }
    if (kind === 'tool_call' || kind === 'tool_call_update') {
      const safe = run.presentation.acp(update);
      if (safe) run.sink.activity?.(safe);
      return;
    }
    if (kind === 'plan' && Array.isArray(update.entries)) {
      const safe = sanitizeToolActivity({
        invocationId: `plan-${sessionId}`,
        kind: 'generic',
        title: 'Plan',
        state: 'running',
        plan: update.entries
          .map((e) => {
            const entry = e as Record<string, unknown> | null;
            return entry && typeof entry.content === 'string'
              ? {
                  text: entry.content.slice(0, 500),
                  state:
                    entry.status === 'completed'
                      ? ('completed' as const)
                      : entry.status === 'in_progress'
                        ? ('running' as const)
                        : ('pending' as const),
                }
              : null;
          })
          .filter(
            (e): e is { text: string; state: 'pending' | 'running' | 'completed' } =>
              e !== null,
          )
          .slice(0, 32),
      });
      if (safe) run.sink.activity?.(safe);
    }
  }

  /* ---------- catalog / sessions ---------- */

  private harvestCatalog(res: RpcObject): void {
    const options = configOptionsOf(res);
    // Standard ACP `models` block; Grok dialect carries the same shape under
    // `_meta.modelState` on initialize/session responses.
    const meta = res._meta as Record<string, unknown> | undefined;
    const info = (res.models ?? meta?.modelState) as
      | Record<string, unknown>
      | undefined;
    const available = Array.isArray(info?.availableModels)
      ? info!.availableModels
          .map((m) => {
            const e = m as Record<string, unknown> | null;
            if (e && typeof e.modelId === 'string') {
              const meta = e._meta as Record<string, unknown> | undefined;
              if (Array.isArray(meta?.reasoningEfforts)) {
                const values = meta.reasoningEfforts.map(v => typeof v === 'string' ? { value: v, name: v } : v && typeof v === 'object' && typeof (v as any).value === 'string' ? { value: (v as any).value as string, name: String((v as any).label ?? (v as any).value) } : null).filter((v): v is { value: string; name: string } => v !== null);
                this.modelReasoning.set(e.modelId, { id: 'reasoning', name: 'Reasoning', value: typeof meta.reasoningEffort === 'string' ? meta.reasoningEffort : undefined, options: meta.supportsReasoningEffort === false ? [] : values });
              }
            }
            return e && typeof e.modelId === 'string'
              ? {
                  id: e.modelId,
                  name:
                    typeof e.name === 'string' && e.name ? e.name : e.modelId,
                }
              : null;
          })
          .filter((m): m is { id: string; name: string } => m !== null)
      : [];
    const current =
      info && typeof info.currentModelId === 'string'
        ? info.currentModelId
        : '';
    if (options.some((o) => o.id === 'model' || /model/i.test(`${o.id} ${o.name}`)) || available.length)
      this.catalog = {
        generation: this.generation,
        runtimeId: this.runtimeId,
        options,
        info: available.length ? { available, current } : this.catalog?.info,
      };
  }
  private catalogModels(source?: readonly AcpConfigOption[], currentModel?: string): ProviderModel[] {
    const catalog = this.catalog;
    if (
      !catalog ||
      catalog.generation !== this.generation ||
      catalog.runtimeId !== this.runtimeId
    )
      return [];
    const options = source ?? catalog.options;
    const model = modelOption(options);
    const current = currentModel ?? model?.value ?? catalog.info?.current;
    const reasoningFor = (id: string): ReasoningCapability | undefined => {
      const perModel = this.modelReasoning.get(id);
      const perSession = id === current ? reasoningOption(options) : undefined;
      const exact = perModel && perSession ? { ...perModel, options: perModel.options.filter(o => perSession.options.some(s => s.value === o.value)) } : perModel ?? perSession;
      return reasoningCapability(exact, this.version);
    };
    if (model)
      return model.options.map((o) => ({
        providerId: this.spec.id,
        connectionId: this.connectionId,
        generation: this.generation,
        runtimeId: this.runtimeId,
        accountId: this.accountId,
        modelId: o.value,
        displayName: o.name,
        isDefault: o.value === model.value,
        capabilities: { images: this.spec.images },
        reasoning: reasoningFor(o.value),
      }));
    return (catalog.info?.available ?? []).map((m) => ({
      providerId: this.spec.id,
      connectionId: this.connectionId,
      generation: this.generation,
      runtimeId: this.runtimeId,
      accountId: this.accountId,
      modelId: m.id,
      displayName: m.name,
      isDefault: m.id === catalog.info?.current,
      capabilities: { images: this.spec.images },
      reasoning: reasoningFor(m.id),
    }));
  }

  async models(sessionId?: string): Promise<readonly ProviderModel[]> {
    const peer = this.ready();
    const scope = this.connection();
    if (sessionId) {
      const session = this.sessions.get(sessionId);
      if (session?.generation === this.generation) {
        const models = this.catalogModels(session.configOptions, session.model);
        // Session-specific metadata remains complete for historical bindings.
        if (models.length) return rememberReasoningModels(this, models);
      }
    }
    if (
      !this.catalog ||
      this.catalog.generation !== this.generation ||
      this.catalog.runtimeId !== this.runtimeId
    ) {
      // One bounded probe session yields the live catalog.
      const res = await peer.call(
        'session/new',
        { cwd: this.probeDir || process.cwd(), mcpServers: [] },
        30_000,
      );
      if (this.peer !== peer || !sameProviderScope(scope, this.connection()))
        throw new ProviderFault('stale-binding');
      this.harvestCatalog(res);
      if (typeof res.sessionId === 'string')
        await this.closeRuntimeSession(peer, res.sessionId);
    }
    const models = this.catalogModels();
    if (!models.length)
      throw new ProviderFault(
        'unavailable',
        'The runtime did not publish a model catalog.',
      );
    // Preserve the complete native catalog for old sessions and effort validation.
    rememberReasoningModels(this, models);
    return models.filter(m => isNewModelSelectionAllowed(this.spec.id, m.modelId));
  }

  private storeSession(
    peer: RpcPeer,
    res: RpcObject,
    projectPath: string,
  ): AcpSession {
    const id = typeof res.sessionId === 'string' ? res.sessionId : '';
    if (!id) throw new ProviderFault('transport');
    const options = configOptionsOf(res);
    const model = modelOption(options);
    const session: AcpSession = {
      id,
      project: projectPath,
      model: model?.value ?? (res.models as RpcObject | undefined)?.currentModelId ?? (res._meta as RpcObject | undefined)?.modelState?.currentModelId ?? '',
      generation: this.generation,
      peer,
      configOptions: options,
      modes: modesOf(res),
      commands: [],
    };
    this.sessions.set(id, session);
    this.harvestCatalog(res);
    return session;
  }

  async create(
    projectPath: string,
    modelId?: string,
    signal?: { initialRequest?: string; toolSurface?: ProviderToolSurface },
  ): Promise<AdapterSession> {
    // Role-scoped tool surfaces (Trading isolation) cannot be represented on
    // this runtime — fail closed rather than silently ignoring the policy.
    if (signal?.toolSurface !== undefined) throw new ProviderFault('unsupported');
    const peer = this.ready();
    const scope = this.connection();
    this.syncSkills();
    const res = await peer.call(
      'session/new',
      { cwd: projectPath, mcpServers: [] },
      30_000,
    );
    if (this.peer !== peer || !sameProviderScope(scope, this.connection()))
      throw new ProviderFault('stale-binding');
    const session = this.storeSession(peer, res, projectPath);
    if (modelId && modelId !== session.model)
      session.model = await this.selectModel(session.id, modelId);
    try { await this.setApprovalMode(session.id, 'ask'); }
    catch (error) { await this.release(session.id); throw error; }
    return { id: session.id, modelId: session.model };
  }

  async resume(
    runtimeSessionId: string,
    projectPath: string,
    modelId: string,
  ): Promise<AdapterSession> {
    const peer = this.ready();
    const scope = this.connection();
    const attempts: [string, RpcObject][] = [
      ['session/resume', { sessionId: runtimeSessionId, cwd: projectPath, mcpServers: [] }],
      ['session/load', { sessionId: runtimeSessionId, cwd: projectPath, mcpServers: [] }],
    ];
    let res: RpcObject | undefined;
    let last: unknown;
    for (const [method, params] of attempts) {
      try {
        res = await peer.call(method, params, 30_000);
        break;
      } catch (e) {
        last = e;
        if (
          e instanceof ProviderFault &&
          e.code !== 'method-not-found'
        )
          throw e;
      }
    }
    if (!res) throw last instanceof Error ? last : new ProviderFault('transport');
    if (this.peer !== peer || !sameProviderScope(scope, this.connection()))
      throw new ProviderFault('stale-binding');
    const session = this.storeSession(peer, { ...res, sessionId: runtimeSessionId }, projectPath);
    if (modelId && modelId !== session.model)
      session.model = await this.selectModel(session.id, modelId);
    try { await this.setApprovalMode(session.id, 'ask'); }
    catch (error) { await this.release(session.id); throw error; }
    return { id: session.id, modelId: session.model };
  }

  sessionIdentity(id:string){const session=this.sessions.get(id);if(!session)throw new ProviderFault('stale-binding');return session;}
  async release(runtimeSessionId: string): Promise<void> {
    const session = this.sessions.get(runtimeSessionId);
    this.sessions.delete(runtimeSessionId);
    if (session)
      await this.closeRuntimeSession(session.peer, runtimeSessionId);
  }

  private sessionFor(id: string): AcpSession {
    const session = this.sessions.get(id);
    if (!session || session.generation !== this.generation)
      throw new ProviderFault('stale-binding');
    return session;
  }

  /* ---------- model / approval mode ---------- */

  private async setConfigOption(
    session: AcpSession,
    configId: string,
    value: string,
  ): Promise<void> {
    const dedicated: Record<string, [string, RpcObject]> = {
      model: ['session/set_model', { sessionId: session.id, modelId: value }],
      mode: ['session/set_mode', { sessionId: session.id, modeId: value }],
    };
    const attempts: [string, RpcObject][] = [
      ...(dedicated[configId] ? [dedicated[configId]] : []),
      ['session/set_config_option', { sessionId: session.id, configId, value }],
    ];
    let last: unknown;
    for (const [method, params] of attempts) {
      try {
        const response = await session.peer.call(method, params, 15_000);
        if (session.peer !== this.peer || session.generation !== this.generation) throw new ProviderFault('stale-binding');
        if (Array.isArray(response.configOptions)) session.configOptions = configOptionsOf(response);
        const modes = modesOf(response);
        if (modes) session.modes = modes;
        this.harvestCatalog(response);
        forgetReasoningModels(this);
        const acknowledged = session.configOptions.find(o => o.id === configId);
        if (Array.isArray(response.configOptions) && acknowledged?.value !== undefined && acknowledged.value !== value)
          throw new ProviderFault('invalid-input', 'The runtime did not apply the requested option.');
        if (configId === 'mode' && modes && modes.current !== value)
          throw new ProviderFault('unsupported', 'The runtime did not confirm the requested approval mode.');
        return;
      } catch (e) {
        last = e;
        if (
          e instanceof ProviderFault &&
          e.code !== 'method-not-found'
        )
          throw e;
      }
    }
    throw last instanceof Error ? last : new ProviderFault('unsupported');
  }

  async selectModel(sessionId: string, modelId: string): Promise<string> {
    this.ready();
    const session = this.sessionFor(sessionId);
    const option = modelOption(session.configOptions);
    if (option && !option.options.some((o) => o.value === modelId))
      throw new ProviderFault(
        'invalid-input',
        'The requested model is absent from this session catalog.',
      );
    const before = session.configOptions;
    await this.setConfigOption(session, option?.id ?? 'model', modelId);
    if (session.configOptions === before) session.configOptions = session.configOptions.filter(o => o !== reasoningOption(before));
    session.configOptions = session.configOptions.map(o => o.id === (option?.id ?? 'model') ? { ...o, value: modelId } : o);
    session.model = modelId;
    forgetReasoningModels(this);
    return modelId;
  }

  private productMode(session: AcpSession): ProductPermission | 'unknown' {
    const current = session.modes?.current;
    for (const [product, ids] of Object.entries(this.spec.modes) as [
      ProductPermission,
      readonly string[],
    ][])
      if (current && ids.includes(current)) return product;
    return 'unknown';
  }
  approvalModeOf(runtimeSessionId: string): ProductPermission | 'unknown' {
    const session = this.sessions.get(runtimeSessionId);
    return session ? this.productMode(session) : 'unknown';
  }
  async setApprovalMode(
    runtimeSessionId: string,
    mode: ProductPermission,
  ): Promise<ProductPermission> {
    this.ready();
    const session = this.sessionFor(runtimeSessionId);
    if (!['ask', 'scoped-auto', 'full'].includes(mode)) throw new ProviderFault('invalid-input');
    const candidates = this.spec.modes[mode];
    const available = session.modes?.available.map((m) => m.id);
    const target = available?.length
      ? candidates.find((c) => available.includes(c))
      : candidates[0];
    if (!target)
      throw new ProviderFault(
        'unsupported',
        `This runtime exposes no ${mode} approval mode.`,
      );
    await this.setConfigOption(session, 'mode', target);
    // The runtime accepted the mode even when it never advertised a `modes`
    // block (Grok): report the acknowledged target truthfully instead of
    // falling back to 'ask'.
    session.modes = {
      current: target,
      available: session.modes?.available ?? [],
    };
    return mode;
  }

  /* ---------- skills / commands ---------- */

  private syncSkills(): void {
    if (!this.skillsStore || !this.home) return;
    ensureHomeConfig(this.home, this.spec);
    const staged = this.skillsStore.registration(this.spec.id);
    const dir = staged.skillDirectories[0];
    if (dir) syncHomeSkills(this.home, dir, staged.enabled);
    else syncHomeSkills(this.home, join(this.home, 'none'), []);
  }
  async bundledSkills() {
    if (!this.skillsStore) throw new ProviderFault('unavailable');
    return this.skillsStore.list(this.spec.id);
  }
  async setBundledSkillEnabled(skillId: string, enabled: boolean): Promise<void> {
    if (!this.skillsStore) throw new ProviderFault('unavailable');
    if (this.runs.size) throw new ProviderFault('busy');
    this.skillsStore.setEnabled(this.spec.id, skillId, enabled);
    this.syncSkills();
    this.publish({ type: 'skills-changed', scope: this.connection() });
  }
  async runtimeSkills() {
    return {
      scope: this.connection(),
      skills: [],
      unavailable:
        'This private runtime does not report a provider-supplied Skill catalog over ACP. MuxCode Skills staged into the private home are listed under Skills.',
    };
  }
  async prepareSkillInput(
    text: string,
    selections: readonly SkillSelection[] = [],
    projectPath?: string,
  ): Promise<void> {
    const scope = this.connection();
    validateSkillSelections(selections, scope);
    if (!this.skillsStore) {
      if (selections.length || extractSkillMentions(text).length)
        throw new ProviderFault('unsupported', 'Skills are unavailable.');
      return;
    }
    const enabled = this.skillsStore.enabledIds(this.spec.id);
    for (const mention of extractSkillMentions(text))
      if (!enabled.includes(mention))
        throw new ProviderFault(
          'invalid-input',
          'This text references a Skill that is not enabled. Enable it in Skills or remove the mention.',
        );
    for (const s of selections)
      if (!enabled.includes(s.skillId))
        throw new ProviderFault(
          'stale-binding',
          'The selected Skill is not enabled.',
        );
    this.syncSkills();
    void projectPath;
  }

  /** Runtime-advertised ACP commands for the slash palette. */
  runtimeCommands(runtimeSessionId: string): readonly { name: string; description: string }[] {
    const session = this.sessions.get(runtimeSessionId);
    return session?.generation === this.generation ? session.commands : [];
  }

  /* ---------- turn ---------- */

  async send(
    sessionId: string,
    input: ProviderInput,
    sink: AdapterTurn,
    signal?: AbortSignal,
  ): Promise<{ text: string; stopped: boolean }> {
    const peer = this.ready();
    const session = this.sessionFor(sessionId);
    if (this.runs.has(sessionId)) throw new ProviderFault('busy');
    if (this.productMode(session) === 'unknown') throw new ProviderFault('unsupported', 'Approval mode is Unknown / Unconfirmed. Choose a supported mode before sending.');
    const controller = new AbortController();
    const run: Run = { sink, text: '', controller, presentation: new ToolPresentation(), dispatched: false };
    this.runs.set(sessionId, run);
    const stop = (): void => {
      controller.abort();
      try { peer.notify('session/cancel', { sessionId }); } catch { /* Closing. */ }
      for (const [id, pending] of this.approvals) if (pending.sessionId === sessionId) {
        this.approvals.delete(id);
        try { pending.peer.answer(pending.requestId, { outcome: { outcome: 'cancelled' } }); } catch { /* Closing. */ }
        sink.resolved(id);
      }
    };
    const current = (): void => {
      checkAbort(controller.signal);
      if (this.peer !== peer || this.runs.get(sessionId) !== run || session.generation !== this.generation) throw new ProviderFault('stale-binding');
    };
    signal?.addEventListener('abort', stop, { once: true });
    try {
    if (signal?.aborted) stop();
    current();
    await abortable(this.models(sessionId), controller.signal);
    current();
    const reasoning = await abortable(prepareReasoning(this, session.model, input.reasoning), controller.signal);
    current();
    const reasoningId = reasoningOption(session.configOptions)?.id;
    if (
      reasoning.value !== undefined &&
      reasoningId &&
      this.peer === peer
    )
      await abortable(this.setConfigOption(session, reasoningId, reasoning.value), controller.signal);
    current();
    if (reasoning.receipt) sink.reasoning?.(reasoning.receipt);

    // Adaptive Savings: the same bounded, source-cited LocalContextSupplement
    // as the accepted provider paths. Fail-open by contract.
    let text = input.text;
    if (this.muxBoost)
      try {
        const context = await abortable(this.muxBoost.turnContext({
          sessionId,
          projectPath: session.project,
          text: input.text,
          signal: controller.signal,
        }), controller.signal);
        current();
        if (
          context &&
          this.peer === peer &&
          session.generation === this.generation &&
          context.sourceCount > 0 &&
          context.byteCount > 0 &&
          context.byteCount === Buffer.byteLength(context.textForProvider) &&
          context.byteCount <= SUPPLEMENT_LIMITS.eco.bytes
        )
          text = `${input.text}\n\n${context.textForProvider}`;
      } catch {
        /* Fail open: the original request sends unchanged. */
      }

    // MuxCode-managed Skills: verify enablement + sync the staged set into
    // the private home, then dispatch explicit selections and $-mentions
    // through the provider's documented invocation syntax.
    current();
    await abortable(this.prepareSkillInput(input.text, input.skillSelections ?? [], session.project), controller.signal);
    current();
    if (this.peer !== peer || session.generation !== this.generation)
      throw new ProviderFault('stale-binding');
    const enabled = this.skillsStore?.enabledIds(this.spec.id) ?? [];
    const selections = input.skillSelections ?? [];
    const invoked = [
      ...new Set([
        ...selections.map((s) => s.skillId),
        ...extractSkillMentions(input.text).filter((m) => enabled.includes(m)),
      ]),
    ];
    if (invoked.length)
      text =
        invoked.map((id) => this.spec.skillPrefix(id)).join(' ') +
        ' ' +
        text;

    if (input.images?.length && !this.spec.images)
      throw new ProviderFault(
        'unsupported',
        `${this.spec.name} does not accept image attachments.`,
      );
    const prompt: RpcObject[] = [{ type: 'text', text }];
    if (this.spec.images)
      for (const image of input.images ?? []) {
        const m = /^data:([a-z0-9/+.-]+);base64,(.+)$/i.exec(image);
        if (m)
          prompt.push({
            type: 'image',
            data: m[2],
            mimeType: m[1],
          });
      }

    current();
      run.dispatched = true;
      const res = await abortable(peer.call(
        'session/prompt',
        { sessionId, prompt },
        0,
      ), controller.signal);
      current();
      if (this.runs.get(sessionId) !== run)
        throw new ProviderFault('stale-binding');
      return {
        text: run.text,
        stopped: res.stopReason === 'cancelled',
      };
    } catch (error) {
      if (!controller.signal.aborted) throw error;
      // ACP updates carry only sessionId, not turnId. Retire the peer so a
      // late cancelled update can never be attributed to a subsequent turn.
      if (this.peer === peer) {
        this.peer = null;
        this.generation++;
        this.status = 'disconnected';
        this.detail = 'Stopped. Reconnect to resume the saved conversation.';
        this.invalidate();
        this.changed();
      }
      let timer: NodeJS.Timeout | undefined;
      try {
        await Promise.race([this.closePeer(peer), new Promise<never>((_, reject) => {
          timer = setTimeout(() => reject(new ProviderFault('runtime-stop-failed')), 12_000);
        })]);
      } catch { throw new ProviderFault('runtime-stop-failed', 'The owned runtime could not be stopped. Disconnect before reusing this project.'); }
      finally { if (timer) clearTimeout(timer); }
      return { text: run.text, stopped: true };
    } finally {
      signal?.removeEventListener('abort', stop);
      if (this.runs.get(sessionId) === run) this.runs.delete(sessionId);
      for (const [k, a] of this.approvals)
        if (a.sessionId === sessionId) this.approvals.delete(k);
    }
  }

  async cancel(sessionId: string): Promise<void> {
    const run = this.runs.get(sessionId);
    if (!run) return;
    run.controller.abort();
    try { this.sessions.get(sessionId)?.peer.notify('session/cancel', { sessionId }); } catch { /* Closing. */ }
  }

  /* ---------- reporting ---------- */

  async context(sessionId: string): Promise<ContextSnapshot | null> {
    const session = this.sessions.get(sessionId);
    const scope = this.connection();
    if (!session || session.generation !== this.generation) return null;
    const u = session.usage;
    if (!u || (u.used === undefined && u.size === undefined)) return null;
    return {
      ...scope,
      sessionId,
      modelId: session.model,
      source: `${this.spec.name} ACP session/usage_update`,
      observedAt: u.observedAt,
      state: 'partial',
      usedTokens: u.used,
      capacityTokens: u.size,
    };
  }
  async usage(): Promise<ProviderUsageSnapshot> {
    const scope = this.connection();
    const observed = [...this.sessions.values()].find(
      (s) => s.generation === this.generation && s.usage,
    );
    return {
      ...scope,
      state: 'unavailable',
      fetchedAt: new Date().toISOString(),
      buckets: [],
      detail:
        observed?.usage?.used !== undefined
          ? 'The runtime reports per-session token counts only; subscription quota is not exposed over ACP.'
          : 'The official runtime does not expose subscription quota over ACP.',
      source: `${this.spec.name} ACP`,
      unavailableReason: 'not-exposed',
      freshness: 'unknown',
      runtimeVersion: scope.version,
    };
  }

  hasWork(): boolean {
    return this.runs.size > 0 || this.approvals.size > 0;
  }
  async stopOwnedWork(): Promise<void> {
    for (const sessionId of this.runs.keys())
      try {
        await this.cancel(sessionId);
      } catch {
        /* Best effort. */
      }
  }

  isBundledRuntimeSkill(_id: string, _path: string | null): boolean {
    return false;
  }

  protected invalidate(): void {
    this.sessions.clear();
    for (const run of this.runs.values()) run.controller.abort();
    this.runs.clear();
    this.catalog = undefined;
    this.modelReasoning.clear();
    forgetReasoningModels(this);
    this.authChecked = undefined;
    for (const [key, pending] of this.approvals) {
      this.approvals.delete(key);
      try {
        pending.peer.answer(pending.requestId, {
          outcome: { outcome: 'cancelled' },
        });
      } catch {
        /* Peer already closed. */
      }
    }
  }
}

/** Method-scoped codes only; arbitrary upstream messages never cross IPC. */
export function acpClassifyError(method: string, error: RpcObject): string | undefined {
  const code = typeof error.code === 'number' ? error.code : 0;
  const message = typeof error.message === 'string' ? error.message : '';
  if (code === -32601) return 'method-not-found';
  // Explicit status wins over generic sign-in wording in an entitlement error.
  if (code === 401) return 'auth-required';
  if (code === 403) return 'entitlement-required';
  if (/authentication required|auth.required|not authenticated|unauthorized|sign in|log.?in required/i.test(message)) return 'auth-required';
  if (/\b403\b|entitlement|membership|subscription required|not subscribed/i.test(message)) return 'entitlement-required';
  if (['session/resume', 'session/load'].includes(method) && /(?:session.*(?:not found|expired|invalid|unknown)|unknown session|no such session)/i.test(message)) return 'session-unresumable';
  if (code === -32602) return 'invalid-input';
  return undefined;
}
