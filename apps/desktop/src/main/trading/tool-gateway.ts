// Role-scoped Trading tool gateway (Office Operating Layer, Part D/I/Q).
//
// The ONLY tool authority trading seat invocations can reach. Every
// provider-visible tool call — Muse stdio MCP child over the loopback lane,
// or Codex item/tool/call on the dynamic surface — lands here and is
// decided by the compiled role policy bound to THIS invocation.
//
// Laws:
//  - invocation/job scoped: a surface is opened for one
//    (projectId, jobId, invocationId, workPackageId) and dies with it.
//  - strict allowlist: unknown or policy-denied tools fail, with a
//    secret-free denial event.
//  - no secrets anywhere: tokens and capability values are never logged,
//    never returned to the model, never serialized into events — authority
//    rides on identity binding, not bearer strings the model could leak.
//  - execution is one bounded lane: `trading_execution_request` consumes an
//    approval-bound single-use capability; the host revalidates the
//    proposal/preview/environment binding inside the consume.
//  - deterministic cleanup: closeSurface/revokeForJob settle everything.

import { createHash, randomUUID } from 'node:crypto';
import type { IncomingMessage, Server, ServerResponse } from 'node:http';
import { createServer } from 'node:http';
import type { TradingToolId } from './tool-specs.js';
import { isTradingToolId } from './tool-specs.js';
import {
  compileTradingRolePolicy,
  SEAT_ROLE_TO_TRADING_ROLE,
  type TradingInvocationPhase,
  type TradingPolicyScope,
  type TradingRoleToolPolicy,
} from './tool-policy.js';
import type { TradingRole } from '../../trading/contracts.js';
import type { MuxBotSeatRole, MuxBotAssistanceScope } from '../../muxbot/contracts.js';
import { TRADING_TOOL_SPEC_BY_NAME, tradingToolInputSchema } from './tool-specs.js';
import { CAPABILITY_TOOL_INPUT_SCHEMAS } from '../muxbot/native-input.js';

// ── Scope / binding types ────────────────────────────────────────────────

export interface TradingSurfaceScope {
  readonly projectId: string;
  readonly jobId: string;
  readonly invocationId: string;
  readonly officeId: string;
  readonly seatRole: MuxBotSeatRole;
  readonly role: TradingRole;
  readonly workPackageId: string | null;
  readonly phase: TradingInvocationPhase;
  readonly environment: 'PAPER' | 'SPOT_TESTNET' | null;
  readonly approvalId: string | null;
  /** IR-04: assistance authority narrowing — when this surface serves a
   * helper invocation, its effective tool authority is the role policy
   * INTERSECT this scope (never a union). */
  readonly assistScope?: Partial<MuxBotAssistanceScope> & { readonly allowedToolIds: readonly string[] } | null;
}

export interface TradingOpenedSurface {
  readonly assistScope?: TradingSurfaceScope['assistScope'];
  readonly surfaceId: string;
  readonly policy: TradingRoleToolPolicy;
  /** Loopback bearer for the MCP child. In-process (Codex) surfaces never
   * need it — identity binding does the same work without a token. */
  readonly sessionToken: string;
}

interface LiveSurface {
  readonly surfaceId: string;
  readonly scope: TradingSurfaceScope;
  readonly policy: TradingRoleToolPolicy;
  readonly token: string;
  readonly openedAt: number;
  closedAt: number | null;
}

/** Post-approval execution capability (Part I). Issued only after a valid
 * human approval; bound to identity + normalized proposal + expiry +
 * useCount=1; revoked on use/expiry/reject/cancel/terminal job. */
export interface TradingExecutionCapability {
  readonly capabilityId: string;
  readonly projectId: string;
  readonly jobId: string;
  readonly workPackageId: string;
  readonly invocationId: string;
  readonly proposalId: string;
  readonly approvalId: string;
  readonly previewHash: string;
  readonly environment: 'PAPER' | 'SPOT_TESTNET';
  readonly symbol: string;
  readonly side: 'BUY' | 'SELL';
  readonly type: 'LIMIT' | 'MARKET';
  /** Normalized quantity the proposal fixes; the consume path re-matches it. */
  readonly quantity: string;
  readonly price: string | null;
  readonly expiresAt: number;
  /** Mutable: the consume commits the single use before the delegate runs. */
  uses: number;
  readonly maxUses: 1;
  state: 'issued' | 'used' | 'expired' | 'revoked';
  readonly issuedAt: number;
}

export interface TradingToolCallContext {
  readonly signal?: AbortSignal;
  readonly live?: () => boolean;
}

/** One tool invocation result in the MCP wire shape (content/isError). */
export interface TradingToolResult {
  readonly content: readonly { readonly type: 'text'; readonly text: string }[];
  readonly isError?: boolean;
}

/** Data-plane handlers a runtime owner (TradingService) registers. The
 * gateway owns authority; handlers own data. `trading_execution_request`
 * is NOT registerable — the gateway consumes the capability itself and
 * delegates to the bound executor dep so authority never leaves here. */
export type TradingToolHandler = (
  args: Record<string, unknown>,
  scope: TradingSurfaceScope,
) => Promise<TradingToolResult>;

export interface TradingGatewayDeps {
  readonly emit: (
    projectId: string,
    payload: Record<string, unknown>,
    ids?: { readonly jobId?: string | null; readonly botId?: string | null; readonly stepId?: string | null },
  ) => Promise<unknown>;
  readonly now?: () => number;
  readonly id?: () => string;
}

const ok = (text: string): TradingToolResult => ({ content: [{ type: 'text', text }] });
const deny = (code: string): TradingToolResult => ({ content: [{ type: 'text', text: code }], isError: true });
const MAX_BODY = 64 * 1024;

/** The two worker-facing capability primitives (generic layer — structured,
 * never shell text). Advertised on every bounded surface when the host's
 * capability lane is bound. */
export const MUX_CAPABILITY_TOOL_IDS = ['mux_list_capabilities', 'mux_request_capability'] as const;

export class TradingToolGateway {
  private readonly surfaces = new Map<string, LiveSurface>(); // keyed by invocationId
  private readonly byToken = new Map<string, string>(); // token -> invocationId
  private readonly capabilities = new Map<string, TradingExecutionCapability>();
  private readonly handlers = new Map<TradingToolId, TradingToolHandler>();
  private server: Server | null = null;
  private serverUrl: string | null = null;
  private serverError: string | null = null;
  private disposed = false;
  /** Host executor for the capability-bound lane — installed by the service
   * at construction; absent => execution requests fail closed. */
  private executor: ((capability: TradingExecutionCapability, args: Record<string, unknown>) => Promise<TradingToolResult>) | null = null;

  constructor(private readonly deps: TradingGatewayDeps) {}

  bindExecutor(fn: (capability: TradingExecutionCapability, args: Record<string, unknown>) => Promise<TradingToolResult>): void {
    this.executor = fn;
  }

  private now(): number { return this.deps.now?.() ?? Date.now(); }
  private id(): string { return this.deps.id?.() ?? randomUUID(); }

  // ── Surface lifecycle ─────────────────────────────────────────────────

  /** Open one invocation-scoped surface. Providers that cannot represent
   * the isolation (anything but muse/codex today) fail closed upstream in
   * the compiler; the gateway itself is provider-neutral. */
  openSurface(scope: TradingSurfaceScope): TradingOpenedSurface {
    scope = structuredClone(scope);
    if (this.disposed) throw Error('TRADING_GATEWAY_DISPOSED');
    if (this.surfaces.has(scope.invocationId)) throw Error('TRADING_SURFACE_EXISTS');
    // Seat-role ↔ authority-role binding: a forged scope (e.g. seatRole
    // 'worker' claiming 'execution') is refused before any surface exists.
    if (SEAT_ROLE_TO_TRADING_ROLE[scope.seatRole] !== scope.role) throw Error('TRADING_SCOPE_ROLE_MISMATCH');
    const rolePolicy = compileTradingRolePolicy({
      jobId: scope.jobId,
      invocationId: scope.invocationId,
      projectId: scope.projectId,
      officeId: scope.officeId,
      seatRole: scope.seatRole,
      role: scope.role,
      workPackageId: scope.workPackageId,
      phase: scope.phase,
      environment: scope.environment,
      approval: { approvalId: scope.approvalId },
    });
    // IR-04: helper authority = role policy INTERSECT AssistanceScope — a
    // helper never gains tools the request did not scope to it, and the
    // scope can never grant tools the role lacks.
    const policy = scope.assistScope != null
      ? { ...rolePolicy, policyHash: createHash('sha256').update(rolePolicy.policyHash + JSON.stringify(scope.assistScope)).digest('hex'), allowedToolIds: rolePolicy.allowedToolIds.filter((t) => scope.assistScope!.allowedToolIds.includes(t) && !['trading_execution_request', 'trading_journal_submit', 'trading_reconcile_status', 'trading_risk_check'].includes(t)) }
      : rolePolicy;
    const surfaceId = `surf_${createHash('sha256').update(`${scope.invocationId}:${policy.policyHash}`).digest('hex').slice(0, 16)}`;
    const token = `trs_${randomUUID().replace(/-/g, '')}`;
    this.surfaces.set(scope.invocationId, { surfaceId, scope, policy, token, openedAt: this.now(), closedAt: null });
    this.byToken.set(token, scope.invocationId);
    void this.deps.emit(scope.projectId, {
      action: 'tool-surface-created', surfaceId, policyHash: policy.policyHash,
      seatRole: scope.seatRole, role: scope.role, phase: scope.phase, workPackageId: scope.workPackageId,
      allowedToolIds: [...policy.allowedToolIds], deniedCapabilities: [...policy.deniedCapabilities],
    }, { jobId: scope.jobId });
    return { surfaceId, policy, sessionToken: token, assistScope: structuredClone(scope.assistScope) };
  }

  /** tools/list for a surface — exactly the policy allowlist, in canonical
   * declaration order (+ the mux_* capability primitives when bound). */
  listTools(invocationId: string): readonly string[] {
    const policy = this.surfaces.get(invocationId)?.policy.allowedToolIds ?? [];
    return [...policy, ...(this.capabilityLane !== undefined ? MUX_CAPABILITY_TOOL_IDS : [])];
  }

  // ── Mux Capability & Assistance lane ────────────────────────────────────
  /** Bound once by the host: mux_* tool calls resolve through the generic
   * capability service under the surface's own scope (policy INTERSECT —
   * never the requester's permissions ∪ the helper's). */
  private capabilityLane: ((scope: TradingSurfaceScope, tool: string, args: Record<string, unknown>, allowedToolIds: readonly string[]) => Promise<TradingToolResult>) | undefined;

  bindCapability(lane: (scope: TradingSurfaceScope, tool: string, args: Record<string, unknown>, allowedToolIds: readonly string[]) => Promise<TradingToolResult>): void {
    this.capabilityLane = lane;
  }

  get capabilityBound(): boolean {
    return this.capabilityLane !== undefined;
  }

  /** Reuse a pre-opened surface (the service opens post-approval surfaces
   * BEFORE scheduling the invocation so the capability can bind to both
   * sides — surface + approval). Null when the invocation has none. */
  surfaceFor(invocationId: string): TradingOpenedSurface | null {
    const s = this.surfaces.get(invocationId);
    if (s === undefined || s.closedAt !== null) return null;
    return { surfaceId: s.surfaceId, policy: s.policy, sessionToken: s.token, assistScope: structuredClone(s.scope.assistScope) };
  }

  /** One bounded call. Every path emits a receipt; denials name a stable
   * code and carry no secret material. */
  async call(invocationId: string, tool: string, args: unknown, ctx: TradingToolCallContext = {}): Promise<TradingToolResult> {
    const surface = this.surfaces.get(invocationId);
    const denied = async (code: string): Promise<TradingToolResult> => {
      await this.deps.emit(surface?.scope.projectId ?? 'unknown', {
        action: 'tool-call-denied', code, tool: String(tool).slice(0, 64),
        surfaceId: surface?.surfaceId ?? null, invocationId: String(invocationId).slice(0, 80),
      }, { jobId: surface?.scope.jobId ?? null });
      return deny(code);
    };
    if (surface === undefined) return denied('TRADING_SURFACE_UNKNOWN');
    if (surface.closedAt !== null) return denied('TRADING_SURFACE_CLOSED');
    if (ctx.live !== undefined && !ctx.live()) return denied('TRADING_SURFACE_STALE');
    // Mux capability lane: mux_list_capabilities / mux_request_capability —
    // resolved by the generic capability service under THIS surface's scope.
    if (typeof tool === 'string' && tool.startsWith('mux_')) {
      if (this.capabilityLane === undefined || !Object.hasOwn(CAPABILITY_TOOL_INPUT_SCHEMAS, tool)) return denied('TRADING_TOOL_UNKNOWN');
      const schema = CAPABILITY_TOOL_INPUT_SCHEMAS[tool as keyof typeof CAPABILITY_TOOL_INPUT_SCHEMAS];
      const parsed = schema.safeParse(args === undefined ? {} : args);
      if (!parsed.success) return denied('MUX_CAPABILITY_ARGS_INVALID');
      try {
        return await this.capabilityLane(surface.scope, tool, parsed.data, surface.policy.allowedToolIds);
      } catch (error) {
        return deny(`MUX_CAPABILITY_FAILED ${error instanceof Error ? error.message.slice(0, 160) : 'failed'}`);
      }
    }
    if (!isTradingToolId(tool)) return denied('TRADING_TOOL_UNKNOWN');
    if (!(surface.policy.allowedToolIds as readonly string[]).includes(tool)) return denied('TRADING_TOOL_DENIED');
    const spec = TRADING_TOOL_SPEC_BY_NAME.get(tool);
    if (spec === undefined) return denied('TRADING_TOOL_UNKNOWN');
    const parsed = tradingToolInputSchema(spec).safeParse(args === undefined ? {} : args);
    if (!parsed.success) return denied('TRADING_TOOL_ARGS_INVALID');
    if (surface.scope.assistScope != null) {
      const scope = surface.scope.assistScope;
      if (tool === 'trading_packet_read' && !(scope.allowedPacketRefs ?? []).includes(String(parsed.data.taskId ?? '')))
        return denied('ASSISTANCE_PACKET_OUT_OF_SCOPE');
      if (tool === 'trading_execution_request' || tool === 'trading_journal_submit') return denied('ASSISTANCE_ACTION_DENIED');
    }
    await this.deps.emit(surface.scope.projectId, {
      action: 'tool-call-allowed', tool, surfaceId: surface.surfaceId, invocationId,
      policyHash: surface.policy.policyHash, phase: surface.scope.phase,
    }, { jobId: surface.scope.jobId });
    try {
      if (tool === 'trading_execution_request') return await this.executeRequest(surface, parsed.data);
      const handler = this.handlers.get(tool);
      if (handler === undefined) return deny('TRADING_TOOL_UNBOUND');
      const result = await handler(parsed.data, surface.scope);
      if (surface.scope.assistScope != null && Buffer.byteLength(JSON.stringify(result), 'utf8') > (surface.scope.assistScope.maxResultBytes ?? 4096)) return denied('ASSISTANCE_RESULT_TOO_LARGE');
      return result;
    } catch (error) {
      return deny(`TRADING_TOOL_FAILED ${error instanceof Error ? error.message.slice(0, 160) : 'failed'}`);
    }
  }

  /** Loopback-lane entry: token resolves the invocation, then the same
   * call() law applies. */
  async callByToken(token: string, tool: string, args: unknown): Promise<TradingToolResult> {
    const invocationId = this.byToken.get(token);
    if (invocationId === undefined) return deny('TRADING_SURFACE_UNKNOWN');
    return this.call(invocationId, tool, args);
  }

  /** Close one invocation's surface and revoke its outstanding capability. */
  async closeSurface(invocationId: string, reason = 'invocation-closed'): Promise<void> {
    const surface = this.surfaces.get(invocationId);
    if (surface === undefined || surface.closedAt !== null) return;
    surface.closedAt = this.now();
    this.byToken.delete(surface.token);
    for (const cap of this.capabilities.values())
      if (cap.invocationId === invocationId && cap.state === 'issued')
        await this.transitionCapability(cap, 'revoked', reason, surface.scope.projectId, surface.scope.jobId);
    await this.deps.emit(surface.scope.projectId, {
      action: 'tool-surface-closed', surfaceId: surface.surfaceId, invocationId, reason,
    }, { jobId: surface.scope.jobId });
  }

  /** Terminal-job cleanup: close every surface and revoke every issued
   * capability bound to the job. */
  async revokeForJob(jobId: string, reason: string): Promise<void> {
    for (const s of this.surfaces.values())
      if (s.scope.jobId === jobId && s.closedAt === null) await this.closeSurface(s.scope.invocationId, reason);
    for (const cap of this.capabilities.values())
      if (cap.jobId === jobId && cap.state === 'issued')
        await this.transitionCapability(cap, 'revoked', reason, cap.projectId, jobId);
  }

  /** Invocation-scoped identity check used by in-process (Codex) surfaces. */
  surfaceOpen(invocationId: string): boolean {
    const s = this.surfaces.get(invocationId);
    return s !== undefined && s.closedAt === null;
  }

  // ── Data-plane handlers ───────────────────────────────────────────────

  registerHandler(tool: TradingToolId, handler: TradingToolHandler): void {
    if (tool === 'trading_execution_request') throw Error('TRADING_EXECUTION_INTERNAL');
    this.handlers.set(tool, handler);
  }

  // ── Execution capability (Part I) ─────────────────────────────────────

  issueExecutionCapability(binding: Omit<TradingExecutionCapability, 'capabilityId' | 'state' | 'uses' | 'maxUses' | 'issuedAt'>): TradingExecutionCapability {
    const surface = this.surfaces.get(binding.invocationId);
    if (surface === undefined || surface.closedAt !== null) throw Error('TRADING_CAPABILITY_SURFACE_REQUIRED');
    if (surface.scope.approvalId === null || surface.scope.approvalId !== binding.approvalId)
      throw Error('TRADING_CAPABILITY_APPROVAL_UNBOUND');
    if (surface.policy.executionCapability !== 'approval-bound-single-use')
      throw Error('TRADING_CAPABILITY_ROLE_DENIED');
    const cap: TradingExecutionCapability = {
      ...binding, capabilityId: `cap_${randomUUID()}`, state: 'issued', uses: 0, maxUses: 1, issuedAt: this.now(),
    };
    this.capabilities.set(cap.capabilityId, cap);
    void this.deps.emit(binding.projectId, {
      action: 'execution-capability-issued', capabilityId: cap.capabilityId,
      invocationId: binding.invocationId, proposalId: binding.proposalId, approvalId: binding.approvalId,
      environment: binding.environment, symbol: binding.symbol, side: binding.side, type: binding.type,
      expiresAt: binding.expiresAt, workPackageId: binding.workPackageId, policyHash: surface.policy.policyHash,
    }, { jobId: binding.jobId });
    return cap;
  }

  private async transitionCapability(cap: TradingExecutionCapability, state: TradingExecutionCapability['state'], reason: string, projectId: string, jobId: string): Promise<void> {
    cap.state = state;
    const action = state === 'used' ? 'execution-capability-used' : state === 'expired' ? 'execution-capability-expired' : 'execution-capability-revoked';
    await this.deps.emit(projectId, { action, capabilityId: cap.capabilityId, invocationId: cap.invocationId, proposalId: cap.proposalId, reason }, { jobId });
  }

  /** The capability-bound execution lane. Revalidates identity, proposal,
   * expiry and single-use before delegating to the bound host executor. */
  private async executeRequest(surface: LiveSurface, args: Record<string, unknown>): Promise<TradingToolResult> {
    const proposalId = args.proposalId;
    const cap = [...this.capabilities.values()].find(
      (c) => c.invocationId === surface.scope.invocationId && c.proposalId === proposalId,
    );
    const fail = async (code: string): Promise<TradingToolResult> => deny(code);
    if (cap === undefined) return fail('TRADING_CAPABILITY_UNBOUND');
    if (cap.state === 'used') return fail('TRADING_CAPABILITY_CONSUMED');
    if (cap.state !== 'issued') return fail('TRADING_CAPABILITY_INACTIVE');
    if (this.now() >= cap.expiresAt) {
      await this.transitionCapability(cap, 'expired', 'expiry', cap.projectId, cap.jobId);
      return fail('TRADING_CAPABILITY_EXPIRED');
    }
    if (cap.approvalId !== surface.scope.approvalId) return fail('TRADING_CAPABILITY_APPROVAL_MISMATCH');
    if (cap.environment !== surface.scope.environment) return fail('TRADING_CAPABILITY_ENV_MISMATCH');
    if (this.executor === null) return fail('TRADING_EXECUTION_RUNTIME_UNAVAILABLE');
    // Single-use commits BEFORE the delegate runs — a crash mid-call can
    // never be replayed into a second order.
    cap.uses += 1;
    await this.transitionCapability(cap, 'used', 'consumed', cap.projectId, cap.jobId);
    return this.executor(cap, args);
  }

  /** Force-expire a capability (preview expiry sweep, terminal states). */
  async revokeCapability(capabilityId: string, reason: string): Promise<void> {
    const cap = this.capabilities.get(capabilityId);
    if (cap === undefined || cap.state !== 'issued') return;
    await this.transitionCapability(cap, 'revoked', reason, cap.projectId, cap.jobId);
  }

  capabilityOf(capabilityId: string): TradingExecutionCapability | undefined {
    const c = this.capabilities.get(capabilityId);
    return c === undefined ? undefined : { ...c };
  }

  // ── Loopback lane for the stdio MCP child ─────────────────────────────

  /** Loop-only HTTP endpoint the spawned MCP child posts tools/call to.
   * Lazily bound on 127.0.0.1:0; token in the Authorization header, never
   * in the body or logs. */
  async ensureLoopback(): Promise<string> {
    if (this.serverUrl !== null) return this.serverUrl;
    if (this.serverError !== null) throw Error(this.serverError);
    try {
      this.server = createServer((req, res) => void this.handleHttp(req, res));
      // Serving MCP children only — never a reason to keep the process alive.
      this.server.unref();
      await new Promise<void>((resolve, reject) => {
        this.server!.once('error', reject);
        this.server!.listen(0, '127.0.0.1', () => resolve());
      });
      const addr = this.server.address();
      if (addr === null || typeof addr === 'object' === false) throw Error('loopback-bind');
      this.serverUrl = `http://127.0.0.1:${addr.port}`;
      return this.serverUrl;
    } catch (error) {
      this.serverError = `TRADING_LOOPBACK_UNAVAILABLE:${error instanceof Error ? error.message : 'failed'}`;
      this.server = null;
      throw Error(this.serverError);
    }
  }

  private async handleHttp(req: IncomingMessage, res: ServerResponse): Promise<void> {
    const send = (status: number, body: Record<string, unknown>) => {
      res.writeHead(status, { 'content-type': 'application/json' });
      res.end(JSON.stringify(body));
    };
    if (req.method !== 'POST' || req.url !== '/tools/call') return send(404, { error: 'not-found' });
    const auth = req.headers.authorization;
    if (typeof auth !== 'string' || !auth.startsWith('Bearer ')) return send(401, { error: 'TRADING_SURFACE_UNKNOWN' });
    const token = auth.slice('Bearer '.length).trim();
    let raw = '';
    try {
      raw = await new Promise<string>((resolve, reject) => {
        let acc = '';
        req.on('data', (c: Buffer) => { acc += c.toString('utf8'); if (acc.length > MAX_BODY) reject(Error('too-large')); });
        req.on('end', () => resolve(acc));
        req.on('error', reject);
      });
    } catch {
      return send(413, { error: 'too-large' });
    }
    let body: { tool?: unknown; arguments?: unknown };
    try { body = JSON.parse(raw); } catch { return send(400, { error: 'bad-json' }); }
    const result = await this.callByToken(token, String(body.tool ?? ''), body.arguments ?? {});
    send(result.isError === true ? 403 : 200, result as unknown as Record<string, unknown>);
  }

  /** Deterministic teardown: close the loopback and every surface. */
  async dispose(): Promise<void> {
    this.disposed = true;
    for (const s of [...this.surfaces.values()]) if (s.closedAt === null) await this.closeSurface(s.scope.invocationId, 'gateway-disposed');
    this.byToken.clear();
    if (this.server !== null) await new Promise<void>((r) => this.server!.close(() => r()));
    this.server = null;
    this.serverUrl = null;
  }
}
