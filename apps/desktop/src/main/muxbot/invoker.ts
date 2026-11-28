// MuxBot invoker (contract §14/§17). The ONLY execution seam bots have:
// provider engines go through the canonical ProviderCoordinator (owned
// sessions, run fencing, scoped approval ids); the local engine goes
// through the existing MuxBoost MU-1 chat + Host action authority. No bot
// ever gets a raw shell, a new auth path, or a second approval surface.

import { isPersistenceError } from '@muse-code-desktop/persistence';
import { mkdtemp, rm } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { ProviderFault, type ProviderCoordinator, type ProviderToolSurface } from '../providers/core.js';
import type { ProviderEvent } from '@muse-code-desktop/shared-contracts';
import { resolveReasoning } from '@muse-code-desktop/shared-contracts';
import type {
  MuxBotAssignment,
  MuxBotInvocation,
  MuxBotPendingApproval,
  MuxBotToolReceipt,
} from '../../muxbot/contracts.js';
import { MUXBOT_LIMITS, normalizeSearchResultSources } from '../../muxbot/contracts.js';
import { assertTradingAutomationReady } from '../trading/authority.js';
import type { ProviderCapabilityPolicy } from './assistance-policy.js';
import type { MuxResultContract, NativeFinalResult } from '../../muxbot/result-contracts.js';
import {
  BUILT_IN_TRADING_ERROR_CODE,
  BUILT_IN_TRADING_UNAVAILABLE_MESSAGE,
  isBuiltInTradingBot,
  isBuiltInTradingToolSurface,
  type BuiltInTradingPolicy,
} from '../../shared/built-in-trading-policy.js';

export interface InvokeHooks {
  readonly onDelta: (text: string) => void;
  readonly onTool: (receipt: MuxBotToolReceipt) => void;
  readonly onApproval: (pending: MuxBotPendingApproval) => void;
  readonly onApprovalResolved: (approvalId: string) => void;
  /** Human-readable limitation notes (e.g. permission policy unenforced). */
  readonly onLimitation: (note: string) => void;
}

export interface InvokeRequest {
  readonly expectedResultContract?: MuxResultContract;
  readonly invocationId: string;
  readonly bot: MuxBotAssignment;
  readonly prompt: string;
  /** Canonical workspace root (null only for the local engine). */
  readonly workspacePath: string | null;
  /** Registry project id the workspace binds to (MU-1 tool scope); null when
   * the environment has no allowed workspace. */
  readonly registryProjectId: string | null;
  /** Canonical subdir authority scope for the local engine; null = project root. */
  readonly scopeDir: string | null;
  readonly signal: AbortSignal;
  readonly hooks: InvokeHooks;
  /** Role-scoped tool surface (Trading isolation). Required for seats
   * carrying a trading authority marker; only the invocation-scoped host
   * gateway can mint one — every tool call on it re-enters the gateway. */
  readonly toolSurface?: ProviderToolSurface;
  readonly assistancePolicy?: ProviderCapabilityPolicy;
}

export interface InvokeResult {
  readonly finalResult?: NativeFinalResult;
  readonly text: string;
  readonly stopped: boolean;
  readonly providerId: string | null;
  readonly providerSessionId: string | null;
  readonly providerRunId: string | null;
  /** Latest runtime-observed context/token counters for this session turn —
   * absent entirely when the runtime reported nothing (never fabricated).
   * F06: exact per-turn counters (input/output/cacheRead/cacheWrite/
   * reasoning/counted-once total) attach when the runtime reports them. */
  readonly usage: {
    readonly contextTokens?: number;
    readonly contextLimit?: number;
    readonly totalTokens?: number;
    readonly inputTokens?: number;
    readonly outputTokens?: number;
    readonly cacheReadTokens?: number;
    readonly cacheWriteTokens?: number;
    readonly reasoningTokens?: number;
    readonly observedAt: string;
    readonly modelId?: string;
    readonly source: string;
  } | null;
}

export class MuxBotInvokeError extends Error {
  constructor(
    readonly code: string,
    message: string,
  ) {
    super(message);
    this.name = 'MuxBotInvokeError';
  }
}

/** Minimal local-engine surface; wired to MuxBoostService in index.ts. */
export interface MuxBotLocalPort {
  readonly ready: () => Promise<{ readonly ok: boolean; readonly reason: string | null }>;
  readonly turn: (
    projectId: string | null,
    text: string,
    threadId: string,
    signal: AbortSignal,
    policy: 'ask' | 'auto' | 'full' | 'readonly',
    /** Canonical absolute dir inside the project; narrows Host mutation authority. */
    scopeDir?: string | null,
    /** Personal opt-in: run this turn on the bounded tool-free Eco lane. */
    eco?: boolean,
  ) => Promise<{
    readonly id: string;
    readonly messages: readonly {
      readonly role: string;
      readonly text: string;
      readonly toolEvents?: readonly { readonly tool: string; readonly status: string; readonly detail: string }[];
      readonly actionResults?: readonly {
        readonly status: string;
        readonly error?: string;
        readonly diff?: string;
        readonly filesChanged?: readonly { readonly path: string }[];
        readonly binding: { readonly approvalId: string; readonly action: string; readonly relativePath: string };
      }[];
    }[];
  }>;
  readonly approvals: () => readonly {
    readonly binding: {
      readonly approvalId: string;
      readonly action: string;
      readonly relativePath: string;
      readonly localConversationId: string;
    };
    readonly reason: string;
    readonly diff: string;
  }[];
  readonly decide: (binding: Record<string, unknown>, choice: 'approve' | 'deny') => void;
}

function mapLocalPolicy(policy: MuxBotAssignment['permissionPolicy']): 'ask' | 'auto' | 'full' | 'readonly' {
  return policy === 'scoped-auto' ? 'auto' : policy;
}

export class BotInvoker {
  constructor(
    private readonly deps: {
      readonly providers: ProviderCoordinator;
      readonly local: MuxBotLocalPort | null;
      readonly builtInTradingPolicy?: BuiltInTradingPolicy;
    },
  ) {}

  /** Track live invocations for cancel/decide routing. */
  private readonly live = new Map<
    string,
    {
      readonly kind: 'provider' | 'local';
      readonly sessionId: string | null;
      readonly threadId: string | null;
      readonly localBindings: Map<string, Record<string, unknown>>;
    }
  >();

  /**
   * Per-invocation abort authority (F02). The runner's request.signal is the
   * JOB-level controller — seat/office stops must not abort it. Each invoke
   * gets its own controller; cancel() aborts it whether the engine is a
   * provider session or a local MU-1 turn. Tombstones cover the race where
   * cancel lands before the live entry registers.
   */
  private readonly controllers = new Map<string, AbortController>();
  private readonly cancelledInvocations = new Set<string>();

  /**
   * One-time seat proof before a route starts. Provider seats must still prove
   * the SAME signed-in subscription account that was bound; local seats must
   * be ready. Failures land as the job error — never silently re-routed.
   */
  async preflight(bot: MuxBotAssignment, isolated = false): Promise<void> {
    if (this.deps.builtInTradingPolicy?.enabled === false && isBuiltInTradingBot(bot))
      throw new MuxBotInvokeError(BUILT_IN_TRADING_ERROR_CODE, BUILT_IN_TRADING_UNAVAILABLE_MESSAGE);
    if (bot.tradingRole) assertTradingAutomationReady(isolated);
    switch (bot.engineKind) {
      case 'provider':
        this.assertProviderAuth(bot);
        if (bot.reasoning) {
          const models = await this.deps.providers.adapter(bot.providerId as never).models();
          resolveReasoning(models.find(m => m.modelId === bot.modelId)?.reasoning, bot.reasoning);
        }
        return;
      case 'local': {
        const local = this.deps.local;
        if (local === null) throw new MuxBotInvokeError('unavailable', 'The local engine is not available in this build.');
        const ready = await local.ready();
        if (!ready.ok) throw new MuxBotInvokeError('unavailable', `${bot.name}: ${ready.reason ?? 'the local engine is not ready.'}`);
        return;
      }
      case 'coordinator':
        throw new MuxBotInvokeError('invalid-input', 'Coordinator seats never invoke a chat model.');
      default:
        throw new MuxBotInvokeError('invalid-input', 'Unknown engine.');
    }
  }

  /**
   * Live binding proof against the adapter's own connection record — the
   * ONLY auth source. No API-key path exists; anything unproven fails closed.
   */
  private assertProviderAuth(bot: MuxBotAssignment): void {
    const providerId = bot.providerId;
    const label = bot.providerLabel ?? providerId ?? 'Provider';
    if (providerId === null || bot.connectionId === null || bot.modelId === null)
      throw new MuxBotInvokeError('invalid-input', `${label}: this bot has no provider/connection/model bound.`);
    const adapter = this.deps.providers.adapter(providerId as Parameters<ProviderCoordinator['adapter']>[0]);
    const c = adapter.connection();
    if (c.state !== 'connected')
      throw new MuxBotInvokeError('auth-required', `${label} is not connected.`);
    if (c.authentication !== 'signed-in' || typeof c.accountId !== 'string' || c.accountId.length === 0)
      throw new MuxBotInvokeError('auth-required', `${label} is not signed in — sign in with the provider subscription first.`);
    if (c.accessState === 'policy-blocked' || c.accessState === 'unavailable')
      throw new MuxBotInvokeError('auth-required', `${label}: this account has no provider access (membership required).`);
    if (c.connectionId !== bot.connectionId)
      throw new MuxBotInvokeError('stale-binding', `${label}: the connection changed; pick the engine again for this bot.`);
    if (bot.accountId !== null && c.accountId !== bot.accountId)
      throw new MuxBotInvokeError('stale-binding', `${label}: a different account is signed in; pick the engine again.`);
  }

  private providerError(error: unknown, codeMap?: Record<string, string>): MuxBotInvokeError {
    if (error instanceof MuxBotInvokeError) return error;
    if (isPersistenceError(error)) return new MuxBotInvokeError('persistence', error.message);
    if (error instanceof ProviderFault)
      return new MuxBotInvokeError(codeMap?.[error.code] ?? error.code, error.message || `Provider error: ${error.code}`);
    return new MuxBotInvokeError('transport', error instanceof Error ? error.message : String(error));
  }

  async invoke(request: InvokeRequest): Promise<InvokeResult> {
    if (
      this.deps.builtInTradingPolicy?.enabled === false &&
      (isBuiltInTradingBot(request.bot) ||
        request.expectedResultContract?.id?.startsWith('trading.') ||
        isBuiltInTradingToolSurface(request.toolSurface))
    ) {
      throw new MuxBotInvokeError(BUILT_IN_TRADING_ERROR_CODE, BUILT_IN_TRADING_UNAVAILABLE_MESSAGE);
    }
    if (request.assistancePolicy !== undefined && request.bot.engineKind === 'provider' &&
        (request.bot.providerId !== 'muse' || request.toolSurface?.kind !== 'muse-mcp' ||
          (request.toolSurface.nativeToolset ?? []).some(t => t !== 'web_search' || !request.assistancePolicy!.nativeTools.includes(t))))
      throw new MuxBotInvokeError('tool-isolation-unavailable', 'Helper native authority cannot be represented by this provider.');
    // Trading authority law: a marked seat may invoke ONLY under a
    // gateway-minted role-scoped surface. Without one the interlock stays
    // closed; with one, every tool call still re-enters the host gateway.
    if (request.bot.tradingRole !== undefined) assertTradingAutomationReady(request.toolSurface !== undefined);
    if (request.toolSurface !== undefined && request.bot.permissionPolicy !== 'ask')
      throw new MuxBotInvokeError('permission-unsupported', 'Role-scoped tool surfaces require Ask-for-approval mode — relaxed provider permission modes would defeat the authority gate.');
    // Link the per-invocation controller to the job signal — either aborts
    // the turn, but a seat-level cancel never touches the job controller.
    const controller = new AbortController();
    if (request.signal.aborted || this.cancelledInvocations.has(request.invocationId)) controller.abort();
    else
      request.signal.addEventListener('abort', () => controller.abort(), { once: true });
    this.controllers.set(request.invocationId, controller);
    try {
      switch (request.bot.engineKind) {
        case 'provider':
          return await this.invokeProvider(request, controller.signal);
        case 'local':
          return await this.invokeLocal(request, controller.signal);
        case 'coordinator':
          throw new MuxBotInvokeError('invalid-input', 'Coordinator seats never invoke a chat model.');
        default:
          throw new MuxBotInvokeError('invalid-input', 'Unknown engine.');
      }
    } finally {
      this.controllers.delete(request.invocationId);
      this.cancelledInvocations.delete(request.invocationId);
    }
  }

  async cancel(invocationId: string): Promise<void> {
    this.cancelledInvocations.add(invocationId);
    this.controllers.get(invocationId)?.abort();
    const live = this.live.get(invocationId);
    if (!live) return;
    if (live.kind === 'provider' && live.sessionId !== null) {
      await this.deps.providers.cancel(live.sessionId).catch(() => undefined);
    }
    // Local: the invocation controller above aborts the MU-1 turn's signal;
    // a port that ignores it has its late result fenced as stopped anyway.
  }

  async decide(invocationId: string, approvalId: string, choice: string): Promise<void> {
    const live = this.live.get(invocationId);
    if (!live) throw new MuxBotInvokeError('stale-binding', 'This approval is no longer active.');
    if (live.kind === 'provider') {
      if (!live.sessionId) throw new MuxBotInvokeError('stale-binding', 'This approval is no longer active.');
      await this.deps.providers.decide(live.sessionId, approvalId, choice);
      return;
    }
    const binding = live.localBindings.get(approvalId);
    if (!binding) throw new MuxBotInvokeError('stale-binding', 'This approval is no longer active.');
    if (choice !== 'approve' && choice !== 'deny') throw new MuxBotInvokeError('invalid-input', 'Unknown choice.');
    this.deps.local?.decide(binding, choice);
    live.localBindings.delete(approvalId);
  }

  // ── Provider engine ─────────────────────────────────────────────────────
  private async invokeProvider(request: InvokeRequest, signal: AbortSignal): Promise<InvokeResult> {
    const { bot, hooks } = request;
    if (bot.permissionPolicy === 'readonly')
      throw new MuxBotInvokeError(
        'permission-unsupported',
        'Provider engines cannot enforce Read-only. Choose Ask/Approve or use the local engine.',
      );
    // Fail closed (F01): a seat persisted before the containment gate, or any
    // future path that skips store validation, must never reach setApproval
    // with 'full' — the wire would emit dangerFullAccess with no
    // writableRoots, silently widening authority machine-wide.
    if (bot.permissionPolicy === 'full')
      throw new MuxBotInvokeError(
        'permission-unsupported',
        'Full auto removes provider workspace containment and is not allowed for provider bots. Set the seat to Ask each time or Auto in workspace scope.',
      );
    if (request.workspacePath === null && request.assistancePolicy === undefined)
      throw new MuxBotInvokeError('workspace-unavailable', 'Provider bots need a workspace; pick one in the environment settings.');
    this.assertProviderAuth(bot);
    const providerId = bot.providerId!;
    if (signal.aborted) throw new MuxBotInvokeError('cancelled', 'Task cancelled.');

    // Register BEFORE create: a cancel arriving during session open is fenced
    // by the abort check below, which releases the fresh session.
    const live = { kind: 'provider' as const, sessionId: null as string | null, threadId: null, localBindings: new Map<string, Record<string, unknown>>() };
    this.live.set(request.invocationId, live);
    let session;
    // The provider still requires a cwd. A helper receives a fresh empty
    // directory, never the requester's files or repository instructions.
    const isolatedRoot = request.assistancePolicy ? await mkdtemp(join(tmpdir(), 'mux-assistance-')) : null;
    const cleanupRoot = async () => { if (isolatedRoot !== null) await rm(isolatedRoot, { recursive: true, force: true }).catch(() => undefined); };
    try {
      session = await this.deps.providers.create(
        providerId as Parameters<ProviderCoordinator['create']>[0],
        isolatedRoot ?? request.workspacePath!,
        bot.modelId ?? undefined,
        undefined,
        ...(request.toolSurface !== undefined ? [{ toolSurface: request.toolSurface }] : []),
      );
    } catch (error) {
      this.live.delete(request.invocationId);
      await cleanupRoot();
      throw this.providerError(error);
    }
    if (signal.aborted || (bot.modelId !== null && session.modelId !== bot.modelId)) {
      await this.deps.providers.release(session.sessionId).catch(() => undefined);
      await cleanupRoot();
      this.live.delete(request.invocationId);
      if (signal.aborted) throw new MuxBotInvokeError('cancelled', 'Task cancelled.');
      throw new MuxBotInvokeError(
        'model-unavailable',
        `Model substitution refused: requested "${bot.modelId}" but the provider opened "${session.modelId}". Pick the model again for this bot.`,
      );
    }
    live.sessionId = session.sessionId;
    // MuxBot sessions carry no conversation row: mark the binding internal so
    // the host approval sink forwards this session's approvals into the
    // provider event model (approval -> onApproval below) instead of leaving
    // them stranded on the conversation-bound legacy lane.
    this.deps.providers.markInternal(session.sessionId);
    // Runtime-observed token counters (Mux Meter): context events carry the
    // coordinator session id but no run binding — match on the session only.
    // The LATEST snapshot wins; the runner seals it at invocation completion.
    let usage: InvokeResult['usage'] = null;
    let receiptIndex = 0;
    const unsubscribe = this.deps.providers.subscribe((event: ProviderEvent) => {
      if (event.type === 'context' && event.context.sessionId === session.sessionId) {
        usage = {
          ...(event.context.usedTokens !== undefined ? { contextTokens: event.context.usedTokens } : {}),
          ...(event.context.capacityTokens !== undefined ? { contextLimit: event.context.capacityTokens } : {}),
          // F06: exact per-turn counters ride the same snapshot when the
          // runtime publishes them (Codex tokenUsage.last, Muse fold).
          ...(event.context.usage?.inputTokens !== undefined ? { inputTokens: event.context.usage.inputTokens } : {}),
          ...(event.context.usage?.outputTokens !== undefined ? { outputTokens: event.context.usage.outputTokens } : {}),
          ...(event.context.usage?.cacheReadTokens !== undefined ? { cacheReadTokens: event.context.usage.cacheReadTokens } : {}),
          ...(event.context.usage?.cacheWriteTokens !== undefined ? { cacheWriteTokens: event.context.usage.cacheWriteTokens } : {}),
          ...(event.context.usage?.reasoningTokens !== undefined ? { reasoningTokens: event.context.usage.reasoningTokens } : {}),
          ...(event.context.usage?.totalTokens !== undefined ? { totalTokens: event.context.usage.totalTokens } : {}),
          observedAt: event.context.observedAt,
          ...(event.context.modelId !== '' ? { modelId: event.context.modelId } : {}),
          source: event.context.source,
        };
        return;
      }
      if (!('binding' in event) || event.binding.sessionId !== session.sessionId || event.runId !== request.invocationId) return;
      switch (event.type) {
        case 'delta':
          hooks.onDelta(event.text);
          break;
        case 'tool': {
          const a = event.activity;
          const at = new Date().toISOString();
          // Source normalization at the ingestion boundary: provider-declared
          // sources always win; a native search receipt carrying only a
          // structured result `output` is normalized once here so every
          // downstream ledger reads the same sources[].
          const sources = a.sources !== undefined
            ? a.sources.slice(0, 30)
            : normalizeSearchResultSources({ invocationId: request.invocationId, kind: a.kind, title: a.title, output: a.output, at }, receiptIndex);
          hooks.onTool({
            invocationId: request.invocationId,
            kind: a.kind,
            title: a.title,
            state: a.state,
            ...(a.command !== undefined ? { command: a.command } : {}),
            ...(a.output !== undefined ? { output: a.output.slice(0, MUXBOT_LIMITS.outputText) } : {}),
            ...(a.stdout !== undefined ? { stdout: a.stdout.slice(0, MUXBOT_LIMITS.outputText) } : {}),
            ...(a.stderr !== undefined ? { stderr: a.stderr.slice(0, MUXBOT_LIMITS.outputText) } : {}),
            ...(a.exitCode !== undefined ? { exitCode: a.exitCode } : {}),
            ...(a.outcome !== undefined ? { outcome: a.outcome } : {}),
            ...(a.diff !== undefined ? { diff: a.diff.slice(0, MUXBOT_LIMITS.outputText) } : {}),
            ...(a.files !== undefined ? { files: a.files } : {}),
            sources,
            ...(a.provenance !== undefined ? { provenance: a.provenance } : {}),
            at,
          });
          receiptIndex++;
          break;
        }
        case 'approval':
          hooks.onApproval({
            approvalId: event.approval.id,
            title: event.approval.title,
            detail: event.approval.detail,
            choices: event.approval.choices,
            ...(event.approval.subject !== undefined ? { subject: event.approval.subject } : {}),
            at: new Date().toISOString(),
          });
          break;
        case 'approval-resolved':
          hooks.onApprovalResolved(event.approvalId);
          break;
        default:
          break;
      }
    });
    try {
      // Fail closed: the declared permission policy must be applied AND the
      // runtime must confirm it — provider defaults never substitute silently.
      const approval = await this.deps.providers
        .setApproval(session.sessionId, bot.permissionPolicy)
        .catch((error: unknown) => {
          throw this.providerError(error, { unsupported: 'permission-unsupported', busy: 'permission-unsupported' });
        });
      if (approval.effectiveMode !== bot.permissionPolicy)
        throw new MuxBotInvokeError(
          'permission-unsupported',
          `Permission policy "${bot.permissionPolicy}" could not be enforced — the runtime reports "${approval.effectiveMode}".`,
        );
      if (signal.aborted) throw new MuxBotInvokeError('cancelled', 'Task cancelled.');
      // Live scope fence right before the send: binding() rejects any
      // connection/account/generation drift since the session was created.
      this.deps.providers.binding(session.sessionId);
      const result = await this.deps.providers.send(
        session.sessionId,
        { text: request.prompt, ...(bot.reasoning ? { reasoning: bot.reasoning } : {}), ...(request.expectedResultContract ? { expectedResultContract: request.expectedResultContract, resultScopeId: request.invocationId } : {}) },
        request.invocationId,
      ).catch((error: unknown) => { throw this.providerError(error); });
      // F06: runtimes that answer context() on demand (Muse — no in-turn
      // context events) get one post-send read; the query is read-only and
      // never fails the turn. Muse resolves sessions by runtime id; the other
      // providers bind by coordinator id.
      const ctxSid = providerId === 'muse' ? session.runtimeSessionId : session.sessionId;
      const settled = await this.deps.providers
        .context(providerId as Parameters<ProviderCoordinator['context']>[0], ctxSid)
        .catch(() => null);
      if (settled !== null) {
        usage = {
          ...(settled.usedTokens !== undefined ? { contextTokens: settled.usedTokens } : {}),
          ...(settled.capacityTokens !== undefined ? { contextLimit: settled.capacityTokens } : {}),
          ...(settled.usage?.inputTokens !== undefined ? { inputTokens: settled.usage.inputTokens } : {}),
          ...(settled.usage?.outputTokens !== undefined ? { outputTokens: settled.usage.outputTokens } : {}),
          ...(settled.usage?.cacheReadTokens !== undefined ? { cacheReadTokens: settled.usage.cacheReadTokens } : {}),
          ...(settled.usage?.cacheWriteTokens !== undefined ? { cacheWriteTokens: settled.usage.cacheWriteTokens } : {}),
          ...(settled.usage?.reasoningTokens !== undefined ? { reasoningTokens: settled.usage.reasoningTokens } : {}),
          ...(settled.usage?.totalTokens !== undefined ? { totalTokens: settled.usage.totalTokens } : {}),
          observedAt: settled.observedAt,
          ...(settled.modelId !== '' ? { modelId: settled.modelId } : {}),
          source: settled.source,
        };
      }
      return {
        text: result.text.slice(0, MUXBOT_LIMITS.outputText),
        ...(result.finalResult ? { finalResult: result.finalResult } : {}),
        stopped: result.stopped || signal.aborted,
        providerId: session.providerId,
        providerSessionId: session.sessionId,
        providerRunId: request.invocationId,
        usage,
      };
    } finally {
      unsubscribe();
      this.live.delete(request.invocationId);
      await this.deps.providers.release(session.sessionId).catch(() => undefined);
      await cleanupRoot();
    }
  }

  // ── Local engine (MU-1 through MuxBoostService + Host approvals) ────────
  private async invokeLocal(request: InvokeRequest, signal: AbortSignal): Promise<InvokeResult> {
    const local = this.deps.local;
    if (local === null)
      throw new MuxBotInvokeError('unavailable', 'The local engine is not available in this build.');
    const ready = await local.ready();
    if (!ready.ok)
      throw new MuxBotInvokeError('unavailable', ready.reason ?? 'The local engine is not ready.');
    const threadId = `muxbot-${request.invocationId}`;
    const live = { kind: 'local' as const, sessionId: null, threadId, localBindings: new Map<string, Record<string, unknown>>() };
    this.live.set(request.invocationId, live);
    const seen = new Set<string>();
    const poll = setInterval(() => {
      for (const card of local.approvals()) {
        const b = card.binding;
        if (b.localConversationId !== threadId || seen.has(b.approvalId)) continue;
        seen.add(b.approvalId);
        live.localBindings.set(b.approvalId, { ...b } as Record<string, unknown>);
        request.hooks.onApproval({
          approvalId: b.approvalId,
          title: `${b.action}: ${b.relativePath}`,
          detail: card.reason.slice(0, 2000),
          choices: [
            { id: 'approve', label: 'Approve' },
            { id: 'deny', label: 'Deny' },
          ],
          at: new Date().toISOString(),
        });
      }
      for (const id of [...live.localBindings.keys()]) {
        if (!local.approvals().some((c) => c.binding.approvalId === id)) {
          live.localBindings.delete(id);
          request.hooks.onApprovalResolved(id);
        }
      }
    }, 400);
    try {
      // The MU-1 tool belt scopes by the registry project id bound on the
      // workspaceRef — resolved by the caller and passed as registryProjectId.
      // scopeDir narrows Host mutation authority to the bound subfolder.
      // The approval policy binds to the thread BEFORE the run starts.
      const thread = await local.turn(request.assistancePolicy ? null : request.registryProjectId, request.prompt, threadId, signal,
        request.assistancePolicy ? 'readonly' : mapLocalPolicy(request.bot.permissionPolicy), request.assistancePolicy ? null : request.scopeDir);
      const last = [...thread.messages].reverse().find((m) => m.role === 'assistant' && m.text.trim().length > 0);
      if (last) {
        for (const ev of last.toolEvents ?? []) {
          request.hooks.onTool({
            invocationId: request.invocationId,
            kind: 'generic',
            title: ev.tool,
            state: ev.status,
            output: ev.detail.slice(0, MUXBOT_LIMITS.outputText),
            provenance: 'host-event',
            at: new Date().toISOString(),
          });
        }
        for (const r of last.actionResults ?? []) {
          request.hooks.onTool({
            invocationId: request.invocationId,
            kind: 'diff',
            title: `${r.binding.action}: ${r.binding.relativePath}`,
            state: r.status === 'OK' ? 'completed' : r.status === 'DENIED' ? 'denied' : r.status === 'CANCELLED' ? 'stopped' : 'failed',
            outcome: r.status === 'OK' ? 'succeeded' : r.status === 'DENIED' ? 'denied' : r.status === 'CANCELLED' ? 'cancelled' : 'failed',
            ...(r.error !== undefined ? { output: r.error.slice(0, MUXBOT_LIMITS.outputText) } : {}),
            ...(r.diff !== undefined ? { diff: r.diff.slice(0, MUXBOT_LIMITS.outputText) } : {}),
            files: (r.filesChanged ?? []).map((f) => f.path),
            provenance: 'host-event',
            at: new Date().toISOString(),
          });
        }
      }
      return {
        text: (last?.text ?? '').slice(0, MUXBOT_LIMITS.outputText),
        stopped: signal.aborted,
        providerId: null,
        providerSessionId: null,
        providerRunId: null,
        // MU-1's local thread carries no token counters — record only the
        // honestly-measured latency; every token field stays unavailable.
        usage: null,
      };
    } finally {
      clearInterval(poll);
      for (const id of live.localBindings.keys()) request.hooks.onApprovalResolved(id);
      this.live.delete(request.invocationId);
    }
  }
}
