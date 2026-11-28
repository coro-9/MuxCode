// Mux Capability & Assistance layer — the GENERIC capability resolver,
// native-utility lane and AssistanceRequest ledger service. Integrates with
// the existing Office Operating Layer: capability ownership is independent
// of provider/model; assistance materializes as bounded child WorkPackage
// steps spliced by Jev (code-only) — never a second orchestrator.
//
// Resolution ladder (per request):
//   L0 direct role capability (owned tool/seat)         → resolved-direct
//   L1 Mux-native safe utility (host executes)          → resolved-mux-native
//   L2 AssistanceRequest → Jev routes to owning office  → assistance-pending
//   L3 no/ambiguous owner                               → management-escalation
//   L4 non-delegable / loops / bounds                   → denied / fail closed
//
// Remediation-6 laws implemented here:
//   IR-03  workspace httpAllowHosts resolved at EVERY entry point and passed
//          into the native transport (enforced per redirect hop).
//   IR-04  typed AssistanceScope compiled at request time — helper authority
//          is role policy INTERSECT scope, never union.
//   IR-06  canonical non-delegable capability CLASSES — aliases/legacy tags
//          cannot reclassify side-effect authority as delegable.
//   IR-07  every material request opens a durable obligation; parents stay
//          blocked until resolved/denied/waived.
//   IR-10  assistance check-and-create is ONE serialized store mutation.
//   IR-11  canonical idempotency key — equivalent requests dedupe, distinct
//          ones never conflate.
//   IR-15  native utility args get typed validation — no silent truncation.
import { createHash } from 'node:crypto';
import {
  MUXBOT_LIMITS,
  redactSecretShape,
  type MuxBotAssistanceRecord,
  type MuxBotAssistanceScope,
  type MuxBotCapabilityObligation,
  type MuxBotCapabilitySpec,
  type MuxBotCapabilityEffect,
  type MuxBotJob,
  type MuxBotProject,
  type MuxBotSeatRole,
} from '../../muxbot/contracts.js';
import { MUX_NATIVE_UTILITIES, type MuxNativeExecutor, type MuxNativeResult } from './mux-native.js';
import { hostPolicy, intersectHostPolicy } from './host-policy.js';
import { CAPABILITY_INPUT_MAX_ATTEMPTS, CAPABILITY_TOOL_INPUT_SCHEMAS, nativeArgumentProvenance, nativeInputContract, nativeInputError } from './native-input.js';
import {
  BUILT_IN_TRADING_UNAVAILABLE_MESSAGE,
  isBuiltInTradingBot,
  isBuiltInTradingCapabilitySpec,
  isBuiltInTradingJob,
  isBuiltInTradingOffice,
  isBuiltInTradingProject,
  isReservedTradingToolId,
  type BuiltInTradingPolicy,
} from '../../shared/built-in-trading-policy.js';

// ── Canonical non-delegable capability classes (IR-06) ──────────────────────
// NEVER routed through assistance — exact ids AND their class families, so
// aliases/legacy tags cannot launder side-effect authority into a delegable
// name. Enforced at registry derivation, request resolution, AssistanceRequest
// creation, and helper-scope compilation.
const NON_DELEGABLE_EXACT = new Set([
  'human-approval', 'approval-token', 'execution-token', 'raw-credentials',
  'credential', 'credentials', 'secret', 'secrets', 'private-key', 'seed-phrase',
  'order-side-effect', 'withdrawal', 'withdraw', 'transfer', 'payment',
  'admin-override', 'security-override', 'admin-security-override',
  'bypass-risk-gate', 'unrelated-account-actions', 'private-account',
  'arbitrary-substitution', 'bounded-approved-execution', 'execution',
  'execute', 'order-execution', 'wallet', 'signing', 'filesystem-write',
]);
/** Class-family matcher: a capability id whose COMPONENTS contain a
 * side-effect class token is non-delegable regardless of the exact spelling
 * ('execute-order', 'withdraw-funds', 'approve-transfer' all classify). */
const NON_DELEGABLE_CLASS = /(^|[-_])(execute|execution|executing|withdraw|withdrawal|withdrawals?|transfers?|payments?|payout|credentials?|secrets?|approvals?|approval[-_]tokens?|admin|override|wallet|signing|sign[-_]key|bridge|vault)([-_]|$)/i;

export function isNonDelegable(spec: MuxBotCapabilitySpec | undefined, capabilityId: string): boolean {
  return spec?.delegable === false || ['WRITE', 'EXECUTE', 'APPROVE', 'SECRET_ACCESS', 'ADMIN'].includes(capabilityEffect(capabilityId, spec?.effect));
}

export function capabilityEffect(id: string, declared?: MuxBotCapabilityEffect): MuxBotCapabilityEffect {
  const name = id.replace(/([a-z0-9])([A-Z])/g, '$1-$2').toLowerCase().replace(/[^a-z0-9]+/g, '-');
  if (/(^|-)(secret|secrets|credential|credentials|token|password|private-key|seed|wallet|signing)(-|$)/.test(name)) return 'SECRET_ACCESS';
  if (/(^|-)(admin|override|bypass)(-|$)/.test(name)) return 'ADMIN';
  if (/(^|-)(approve|approval|authorize)(-|$)/.test(name)) return 'APPROVE';
  if (NON_DELEGABLE_EXACT.has(name) || NON_DELEGABLE_CLASS.test(name) || /(^|-)(exec|place|submit|order|trade-execution)(-|$)/.test(name)) return 'EXECUTE';
  if (/(^|-)(write|delete|remove|mutate)(-|$)/.test(name)) return 'WRITE';
  return declared ?? (/research|source-verification/.test(name) ? 'RESEARCH' : /review|qa/.test(name) ? 'REVIEW' : /math|compute|quant/.test(name) ? 'COMPUTE' : 'READ_ONLY');
}

/** BOUNDED RECOVERY ELIGIBILITY: one forbidden-capability recovery exists
 * only for NON-EXECUTION work by a restricted seat — execution roles and
 * decision-gated packages fail closed immediately, never auto-retried. */
export function capabilityRecoveryEligible(bot: { tradingRole?: string | null }, packet: { capability?: string | null; seatRole?: string | null } | null): boolean {
  if (bot.tradingRole === undefined || bot.tradingRole === null || bot.tradingRole === 'execution') return false;
  if (packet?.capability === 'execution' || packet?.seatRole === 'executor') return false;
  return true;
}

// ── Registry ────────────────────────────────────────────────────────────────

/** The capability registry for a project: template-declared specs when the
 * work graph configures them, else derived from office `capabilities` tags
 * (legacy workspaces keep working — the tag IS the capability id).
 * IR-06: non-delegable CLASS law is applied at derivation — a declared or
 * tag-derived spec in a forbidden class is forcibly delegable:false; a
 * workspace can never reclassify side-effect authority as delegable. */
export function capabilityRegistry(project: Pick<MuxBotProject, 'workGraph' | 'id'> | null | undefined, offices: readonly { id: string; enabled: boolean; type: string; capabilities?: string[] }[]): MuxBotCapabilitySpec[] {
  const enforce = (s: MuxBotCapabilitySpec): MuxBotCapabilitySpec => ({ ...s, effect: capabilityEffect(s.id, s.effect), delegable: !isNonDelegable(s, s.id) });
  const declared = project?.workGraph?.capabilities;
  if (declared !== undefined && declared.length > 0) {
    // Mux-native utilities are host-owned — always present alongside the
    // declared workspace config (dedupe by id if the workspace names one).
    const ids = new Set(declared.map((s) => s.id));
    return [...declared.map(enforce), ...Object.keys(MUX_NATIVE_UTILITIES).filter((id) => !ids.has(id)).map((id) => ({ id, owner: 'mux-native' as const, delegable: true }))];
  }
  const specs: MuxBotCapabilitySpec[] = [];
  for (const o of offices) {
    if (o.type === 'management') continue;
    for (const tag of o.capabilities ?? [])
      specs.push(enforce({ id: tag, owner: 'office', officeId: o.id, delegable: true }));
  }
  // Mux-native utilities are always registered host-side.
  for (const id of Object.keys(MUX_NATIVE_UTILITIES)) specs.push({ id, owner: 'mux-native', delegable: true });
  return specs;
}

// ── AssistanceScope compile (IR-04) ─────────────────────────────────────────

export const ASSISTANCE_POLICY_VERSION = 2 as const;

/** Compile the helper-authority scope for one request. Defaults are CLOSED:
 * no provider-native tools, no filesystem roots, no network narrowing beyond
 * the workspace policy, only the capability's own bound tool id. A spec may
 * declare a `scope` partial to open exactly what the capability requires —
 * it can never make the capability delegable or grant non-delegable lanes. */
export function compileAssistanceScope(
  spec: MuxBotCapabilitySpec | undefined,
  input: { parentWorkPackageId: string | null; dataClassification?: 'public' | 'internal' },
): MuxBotAssistanceScope {
  const declared = spec?.scope;
  return {
    allowedToolIds: [...new Set([...(spec?.toolId !== undefined ? [spec.toolId] : []), ...(declared?.allowedToolIds ?? [])])],
    allowNativeUtilities: declared?.allowNativeUtilities ?? false,
    allowNativeTools: [...(declared?.allowNativeTools ?? [])],
    allowedNetworkHosts: [...(declared?.allowedNetworkHosts ?? [])],
    allowedFilesystemRoots: [...(declared?.allowedFilesystemRoots ?? [])],
    allowedPacketRefs: [...new Set(declared?.allowedPacketRefs ?? [])],
    allowedEvidenceRefs: [...(declared?.allowedEvidenceRefs ?? [])],
    allowedCapabilities: [...(declared?.allowedCapabilities ?? [])],
    maxResultBytes: declared?.maxResultBytes ?? MUXBOT_LIMITS.resultSummary,
    dataClassification: input.dataClassification ?? declared?.dataClassification ?? 'internal',
    policyVersion: ASSISTANCE_POLICY_VERSION,
  };
}

/** Onward help can only narrow the caller's already bounded authority. */
export function intersectAssistanceScope(scope: MuxBotAssistanceScope, parent: MuxBotAssistanceScope | null): MuxBotAssistanceScope {
  if (parent === null) return scope;
  const both = (a: readonly string[], b: readonly string[]) => a.filter(v => b.includes(v));
  const net = intersectHostPolicy(hostPolicy(scope.allowedNetworkHosts), hostPolicy(parent.allowedNetworkHosts));
  return { ...scope,
    allowedToolIds: both(scope.allowedToolIds, parent.allowedToolIds),
    allowNativeUtilities: scope.allowNativeUtilities && parent.allowNativeUtilities,
    allowNativeTools: both(scope.allowNativeTools, parent.allowNativeTools),
    allowedNetworkHosts: net.kind === 'ALLOWLIST' ? net.hosts : [],
    allowedFilesystemRoots: both(scope.allowedFilesystemRoots, parent.allowedFilesystemRoots),
    allowedPacketRefs: both(scope.allowedPacketRefs, parent.allowedPacketRefs),
    allowedEvidenceRefs: both(scope.allowedEvidenceRefs, parent.allowedEvidenceRefs),
    allowedCapabilities: both(scope.allowedCapabilities, parent.allowedCapabilities),
    maxResultBytes: Math.min(scope.maxResultBytes, parent.maxResultBytes),
  };
}

// ── Resolution context ──────────────────────────────────────────────────────

/** The requester's authority scope — derived from the invocation/step, never
 * from provider identity. */
export interface CapabilityRequestCtx {
  readonly projectId: string;
  readonly jobId: string;
  readonly invocationId: string;
  readonly officeId: string;
  readonly botId: string;
  readonly seatRole: MuxBotSeatRole | string | null;
  readonly role: string | null;
  readonly workPackageId: string | null;
  /** Bounded tool ids the role already owns (L0 direct resolution). */
  readonly allowedTools?: readonly string[];
  /** Route-step identity (null for service-scoped invocations). */
  readonly stepId?: string | null;
  /** Hop lineage: set when this invocation IS an assistance step. */
  readonly assistanceId?: string | null;
}

export type CapabilityResolution =
  | { readonly outcome: 'resolved-direct'; readonly capabilityId: string; readonly toolId?: string; readonly reason: string }
  | { readonly outcome: 'resolved-mux-native'; readonly capabilityId: string; readonly obligationId: string; readonly result: MuxNativeResult }
  | { readonly outcome: 'assistance-pending'; readonly capabilityId: string; readonly assistanceId: string; readonly targetOfficeId: string | null }
  | { readonly outcome: 'assistance-completed'; readonly capabilityId: string; readonly assistanceId: string; readonly result: string | null }
  | { readonly outcome: 'management-escalation-required'; readonly capabilityId: string; readonly reason: string }
  | { readonly outcome: 'denied-by-policy'; readonly capabilityId: string; readonly reason: string }
  | { readonly outcome: 'unavailable'; readonly capabilityId: string; readonly reason: string }
  | { readonly outcome: 'failed'; readonly capabilityId: string; readonly reason: string };

// ── Data minimization ───────────────────────────────────────────────────────

const SECRET_KEY_RE = /secret|password|passwd|token|api[-_]?key|authorization|credential|private[-_]?key|seed|mnemonic|bearer|cookie|session|vault|signing/i;
const SECRET_VALUE_RE = /-----BEGIN [A-Z ]*PRIVATE KEY|sk-[A-Za-z0-9_-]{12,}|api[_-]?key["']?\s*[:=]|bearer\s+[a-z0-9._~+/=-]{16,}/i;

/** Recursively strip secret-shaped keys/values and bound size — ONLY the
 * minimized result may ever be routed to a helper office. */
export function minimizeContext(value: unknown, budget = { remaining: MUXBOT_LIMITS.capabilityContext }, depth = 0): unknown {
  if (depth > 6 || budget.remaining <= 0) return undefined;
  if (value === null || typeof value === 'number' || typeof value === 'boolean') return value;
  if (typeof value === 'string') {
    if (SECRET_VALUE_RE.test(value)) return '[redacted]';
    const clean = sanitizeAssistanceText(value);
    const s = clean.slice(0, Math.min(clean.length, budget.remaining));
    budget.remaining -= s.length;
    return s;
  }
  if (Array.isArray(value)) {
    const out: unknown[] = [];
    for (const item of value.slice(0, 32)) {
      const m = minimizeContext(item, budget, depth + 1);
      if (m !== undefined) out.push(m);
    }
    return out;
  }
  if (typeof value === 'object') {
    const out: Record<string, unknown> = Object.create(null) as Record<string, unknown>;
    for (const [k, v] of Object.entries(value as Record<string, unknown>).slice(0, 48)) {
      if (SECRET_KEY_RE.test(k)) continue;
      const m = minimizeContext(v, budget, depth + 1);
      if (m !== undefined) out[k] = m;
    }
    return out;
  }
  return undefined;
}

export function sanitizeAssistanceText(text: string): string {
  return redactSecretShape(text).replace(/(?:approval[-_ ]?token|execution[-_ ]?token|secret|password|token|credential|api[-_ ]?key)\s*[=:]\s*["']?[^\s,"'}]+/gi, '[redacted]');
}

/** IR-15: Mux-native utility arguments carry OPERANDS, not context — they get
 * typed validation inside each utility and are NEVER passed through
 * minimizeContext (a truncated operand list silently changes the answer). */
function nativeArgs(raw: Record<string, unknown> | undefined): Record<string, unknown> {
  return raw !== undefined && raw !== null ? { ...raw } : {};
}

export function stableKey(v: unknown): string {
  if (v === null || typeof v !== 'object') return JSON.stringify(v) ?? '';
  if (Array.isArray(v)) return `[${v.map(stableKey).join(',')}]`;
  return `{${Object.keys(v as Record<string, unknown>).sort().map((k) => `${JSON.stringify(k)}:${stableKey((v as Record<string, unknown>)[k])}`).join(',')}}`;
}

/** IR-11 — canonical assistance idempotency key: parent package, capability,
 * recipient scope, compiled AssistanceScope, sanitized question, minimized
 * args, policy version, and the hop discriminator. Equivalent requests map to
 * the SAME key (and the same deterministic assistanceId); a different
 * question/args/scope maps to a DIFFERENT one. */
export function assistanceDedupeKey(input: {
  readonly parentWorkPackageId: string | null;
  readonly capabilityId: string;
  readonly targetOfficeId: string | null;
  readonly preferredOfficeId: string | null;
  readonly requiredSeatRole?: string | null;
  readonly scope: MuxBotAssistanceScope;
  readonly question: string;
  readonly args: Record<string, unknown>;
  readonly hopCount: number;
}): string {
  const scopeKey = stableKey({
    t: [...input.scope.allowedToolIds].sort(),
    n: [...input.scope.allowNativeTools].sort(),
    h: [...input.scope.allowedNetworkHosts].sort(),
    f: [...input.scope.allowedFilesystemRoots].sort(),
    p: [...input.scope.allowedPacketRefs].sort(),
    e: [...input.scope.allowedEvidenceRefs].sort(),
    c: [...input.scope.allowedCapabilities].sort(),
    u: input.scope.allowNativeUtilities,
    m: input.scope.maxResultBytes,
    d: input.scope.dataClassification,
    v: input.scope.policyVersion,
  });
  return createHash('sha256')
    .update(stableKey({
      p: input.parentWorkPackageId,
      c: input.capabilityId,
      t: input.targetOfficeId ?? input.preferredOfficeId ?? '',
      role: input.requiredSeatRole ?? null,
      s: scopeKey,
      q: input.question,
      a: stableKey(input.args),
      h: input.hopCount,
    }))
    .digest('hex')
    .slice(0, 24);
}

// ── Service ─────────────────────────────────────────────────────────────────

export interface MuxCapabilityDeps {
  readonly store: {
    projectDetail(projectId: string): Promise<{ offices: readonly { id: string; enabled: boolean; type: string; name: string; capabilities?: string[] }[]; bots: readonly { id: string; officeId: string; enabled: boolean; seatRole?: string | null }[]; project: MuxBotProject | null }>;
    getJob(projectId: string, jobId: string): Promise<{ job: MuxBotJob }>;
    invocationsOf(jobId: string): readonly { id: string; stepId: string | null; botId: string }[];
    mutateJob<T>(projectId: string, jobId: string, fn: (job: MuxBotJob) => T): Promise<T>;
  };
  /** Activity/event emitter (runner passes its own — 'capability' kind). */
  readonly emit: (projectId: string, payload: Record<string, unknown>, ids: { jobId?: string; stepId?: string; botId?: string }) => Promise<unknown>;
  readonly native?: Readonly<Record<string, MuxNativeExecutor>>;
  readonly builtInTradingPolicy?: BuiltInTradingPolicy;
}

/** MuxCapabilityService — worker-facing surface lane + run-loop ledger. */
export class MuxCapabilityService {
  private readonly wakeups = new Map<string, (reason: 'assistance' | 'blocked') => void>();
  private readonly nativeInFlight = new Map<string, Promise<MuxNativeResult>>();
  private readonly invocationRequests = new Map<string, Set<Promise<CapabilityResolution>>>();

  /** The runner yields the CURRENT turn before Jev schedules child work.
   * Awaiting the parent turn before routing creates a circular wait. */
  observeInvocation(invocationId: string, wake: (reason: 'assistance' | 'blocked') => void): () => void {
    this.wakeups.set(invocationId, wake);
    return () => { if (this.wakeups.get(invocationId) === wake) this.wakeups.delete(invocationId); };
  }

  async drainInvocation(invocationId: string): Promise<void> {
    const pending = this.invocationRequests.get(invocationId);
    while (pending !== undefined && pending.size > 0) await Promise.all([...pending]);
  }

  constructor(
    private readonly deps: MuxCapabilityDeps,
    private readonly executors: Readonly<Record<string, MuxNativeExecutor>> = MUX_NATIVE_UTILITIES,
  ) {}

  private isTradingQuarantined(): boolean {
    return this.deps.builtInTradingPolicy?.enabled === false;
  }

  private hasQuarantinedLineage(
    ctx: CapabilityRequestCtx,
    detail: Awaited<ReturnType<MuxCapabilityDeps['store']['projectDetail']>>,
    job: MuxBotJob,
    botId: string,
    assistanceId: string | null,
  ): boolean {
    if (isBuiltInTradingProject(detail.project)) return true;
    if (typeof ctx.role === 'string' && ctx.role.trim().length > 0) return true;
    const snapOffices = job.snapshot?.offices ?? {};
    const snapBots = job.snapshot?.bots ?? {};
    if (isBuiltInTradingOffice(snapOffices[ctx.officeId]) || isBuiltInTradingOffice(detail.offices.find((o) => o.id === ctx.officeId))) return true;
    if (botId !== '' && (isBuiltInTradingBot(snapBots[botId]) || isBuiltInTradingBot(detail.bots.find((b) => b.id === botId)))) return true;
    if (Array.isArray(ctx.allowedTools) && ctx.allowedTools.some(isReservedTradingToolId)) return true;
    for (const a of this.ancestry(job.workGraph?.assist ?? {}, assistanceId)) {
      if (
        isBuiltInTradingOffice(snapOffices[a.sourceOfficeId]) ||
        isBuiltInTradingOffice(detail.offices.find((o) => o.id === a.sourceOfficeId)) ||
        isBuiltInTradingBot(snapBots[a.sourceBotId]) ||
        isBuiltInTradingBot(detail.bots.find((b) => b.id === a.sourceBotId)) ||
        isReservedTradingToolId(a.requiredCapability) ||
        (Array.isArray(a.scope?.allowedToolIds) && a.scope.allowedToolIds.some(isReservedTradingToolId))
      ) {
        return true;
      }
    }
    return false;
  }

  /** Capability ids authorized for THIS invocation scope: direct (owned),
   * mux-native, and delegable office capabilities the worker may request.
   * Helper invocations are further narrowed by their AssistanceScope. */
  async list(ctx: CapabilityRequestCtx): Promise<{ capabilityId: string; lane: 'direct' | 'mux-native' | 'assistance'; description?: string; inputSchema?: unknown; constraints?: Record<string, unknown> }[]> {
    const detail = await this.deps.store.projectDetail(ctx.projectId);
    const specs = capabilityRegistry(detail.project, detail.offices);
    // Helper lane narrowing: a nested request may only name capabilities the
    // parent AssistanceScope permits (empty list = any delegable), and
    // mux-native lanes honor scope.allowNativeUtilities.
    let scope: MuxBotAssistanceScope | null = null;
    const job = (await this.deps.store.getJob(ctx.projectId, ctx.jobId)).job;
    {
      const helper = job.route.find(s => s.invocationId === ctx.invocationId);
      const aid = ctx.assistanceId ?? (helper?.stage === 'follow-up' ? helper.assistanceId : null) ?? null;
      const effBotId = ctx.botId !== '' ? ctx.botId : this.deps.store.invocationsOf(ctx.jobId).find((i) => i.id === ctx.invocationId)?.botId ?? '';
      if (this.isTradingQuarantined() && this.hasQuarantinedLineage(ctx, detail, job, effBotId, aid)) {
        return [];
      }
      scope = aid != null ? job.workGraph?.assist?.[aid]?.scope ?? compileAssistanceScope(undefined, { parentWorkPackageId: null }) : null;
    }
    const out: { capabilityId: string; lane: 'direct' | 'mux-native' | 'assistance'; description?: string; inputSchema?: unknown; constraints?: Record<string, unknown> }[] = [];
    const seen = new Set<string>();
    for (const s of specs) {
      if (seen.has(s.id)) continue;
      if (this.isTradingQuarantined() && isBuiltInTradingCapabilitySpec(s, detail.offices, detail.bots, job.snapshot)) continue;
      if (scope !== null && !scope.allowedCapabilities.includes(s.id)) continue;
      if (s.owner === 'mux-native') {
        if (scope !== null && scope.allowNativeUtilities === false) continue;
        seen.add(s.id); out.push({ capabilityId: s.id, lane: 'mux-native', description: s.description, ...nativeInputContract(s.id) }); continue;
      }
      if (isNonDelegable(s, s.id)) continue;
      const ownedHere = s.officeId === ctx.officeId;
      if (ownedHere && (s.seatRole === undefined || s.seatRole === null || s.seatRole === ctx.seatRole)) { seen.add(s.id); out.push({ capabilityId: s.id, lane: 'direct', description: s.description }); continue; }
      if (s.toolId !== undefined && ctx.allowedTools?.includes(s.toolId)) { seen.add(s.id); out.push({ capabilityId: s.id, lane: 'direct', description: s.description }); continue; }
      if (!ownedHere) { seen.add(s.id); out.push({ capabilityId: s.id, lane: 'assistance', description: s.description }); }
    }
    return out;
  }

  /** The resolver — L0→L4. Returns the outcome AND performs durable writes
   * (capability events, obligation + assistance ledgers, escalations). */
  request(ctx: CapabilityRequestCtx, req: { capabilityId: string; purpose?: string; args?: Record<string, unknown>; preferredOfficeId?: string | null; recoveryObligationId?: string; rawArgs?: unknown }): Promise<CapabilityResolution> {
    let requests = this.invocationRequests.get(ctx.invocationId);
    if (requests === undefined) { requests = new Set(); this.invocationRequests.set(ctx.invocationId, requests); }
    const pending = this.resolveRequest(ctx, req).finally(() => {
      requests!.delete(pending);
      if (requests!.size === 0) this.invocationRequests.delete(ctx.invocationId);
    });
    requests.add(pending);
    return pending;
  }

  private async resolveRequest(ctx: CapabilityRequestCtx, req: { capabilityId: string; purpose?: string; args?: Record<string, unknown>; preferredOfficeId?: string | null; recoveryObligationId?: string; rawArgs?: unknown }): Promise<CapabilityResolution> {
    // Enrich the requester identity from the durable route — a surface scope
    // carries no step lineage, but the job does (provenance + hop ancestry).
    const job = (await this.deps.store.getJob(ctx.projectId, ctx.jobId)).job;
    const routeStep = job.route.find((s) => s.invocationId === ctx.invocationId);
    const eff = {
      stepId: ctx.stepId ?? routeStep?.stepId ?? null,
      assistanceId: ctx.assistanceId ?? (routeStep?.stage === 'follow-up' ? routeStep.assistanceId : null) ?? null,
      workPackageId: ctx.workPackageId ?? routeStep?.taskId ?? null,
      botId: ctx.botId !== '' ? ctx.botId : this.deps.store.invocationsOf(ctx.jobId).find((i) => i.id === ctx.invocationId)?.botId ?? '',
    };
    const detail = await this.deps.store.projectDetail(ctx.projectId);
    const specs = capabilityRegistry(detail.project, detail.offices);
    const capabilityId = req.capabilityId;
    const spec = specs.find((s) => s.id === capabilityId);
    if (
      this.isTradingQuarantined() &&
      (this.hasQuarantinedLineage(ctx, detail, job, eff.botId, eff.assistanceId) ||
        isReservedTradingToolId(capabilityId) ||
        isBuiltInTradingCapabilitySpec(spec, detail.offices, detail.bots, job.snapshot) ||
        specs.some((s) => s.id === capabilityId && isBuiltInTradingCapabilitySpec(s, detail.offices, detail.bots, job.snapshot)) ||
        (req.preferredOfficeId != null &&
          (isBuiltInTradingOffice(job.snapshot?.offices?.[req.preferredOfficeId]) ||
            isBuiltInTradingOffice(detail.offices.find((o) => o.id === req.preferredOfficeId)))))
    ) {
      return { outcome: 'denied-by-policy', capabilityId, reason: BUILT_IN_TRADING_UNAVAILABLE_MESSAGE };
    }
    const provenance = spec?.owner === 'mux-native' ? {
      raw: nativeArgumentProvenance(capabilityId, Object.hasOwn(req, 'rawArgs') ? req.rawArgs : req.args),
      parsed: nativeArgumentProvenance(capabilityId, req.args),
    } : undefined;
    const emit = (payload: Record<string, unknown>) => this.deps.emit(ctx.projectId, payload, { jobId: ctx.jobId, stepId: eff.stepId ?? undefined, botId: eff.botId });
    // IR-05: the bounded question is classified AND secret-redacted at the
    // boundary — secret-shaped purpose text can never reach a helper.
    const semanticPurpose = sanitizeAssistanceText(req.purpose ?? '');
    const purpose = semanticPurpose.slice(0, MUXBOT_LIMITS.capabilityQuestion);
    await emit({ action: 'capability-requested', capabilityId, sourceOfficeId: ctx.officeId, sourceBotId: eff.botId, sourceSeatRole: ctx.seatRole, purpose, workPackageId: eff.workPackageId, ...(provenance ? { argumentProvenance: provenance } : {}) });

    // Helper-scope narrowing (IR-04/06): a nested request may only name
    // capabilities the parent AssistanceScope allows; mux-native lanes are
    // denied when the scope closes them; non-delegable classes can never be
    // granted by any scope.
    const parentScope = eff.assistanceId != null ? job.workGraph?.assist?.[eff.assistanceId]?.scope ?? compileAssistanceScope(undefined, { parentWorkPackageId: null }) : null;
    const packetRequired = eff.workPackageId !== null
      ? (job.dispatchPlan?.packets.find((p) => p.taskId === eff.workPackageId)?.required ?? true)
      : true;
    // Native operands identify the need; provider wording and invocation
    // retries must not mint a fresh HTTP obligation for the same operands.
    const semanticKey = createHash('sha256').update(stableKey({ parent: eff.workPackageId, capabilityId,
      purpose: spec?.owner === 'mux-native' ? '' : semanticPurpose, args: req.args ?? {},
      target: req.preferredOfficeId ?? null, spec, parentScope })).digest('hex');
    let obligationId = `obl_${semanticKey.slice(0, 24)}`;
    const settle = async (status: MuxBotCapabilityObligation['status'], resolutionRef: string | null, cause: string | null): Promise<void> => {
      const changed = await this.deps.store.mutateJob(ctx.projectId, ctx.jobId, (j) => {
        const o = j.workGraph?.obligations?.[obligationId];
        if (o === undefined || o.settledAt !== null) return false;
        o.status = status; o.resolutionRef = resolutionRef; o.cause = cause; o.settledAt = new Date().toISOString();
        return true;
      });
      if (changed) await emit({ action: 'capability-obligation-settled', obligationId, status, capabilityId, resolutionRef, cause, workPackageId: eff.workPackageId });
    };
    // IR-07: EVERY material request opens a durable obligation FIRST.
    const admission = await this.deps.store.mutateJob(ctx.projectId, ctx.jobId, (j) => {
      if (j.workGraph !== null && j.workGraph !== undefined) {
        const obs = (j.workGraph.obligations ??= {});
        const sameOwner = (o: MuxBotCapabilityObligation) => o.parentWorkPackageId === eff.workPackageId &&
          o.parentAssistanceId === eff.assistanceId && o.sourceBotId === eff.botId && o.sourceOfficeId === ctx.officeId && o.capabilityId === capabilityId;
        const named = req.recoveryObligationId !== undefined ? obs[req.recoveryObligationId] : undefined;
        if (req.recoveryObligationId !== undefined && (named === undefined || !sameOwner(named) || named.inputRecovery === undefined || spec?.owner !== 'mux-native' || isNonDelegable(spec, capabilityId)))
          return { kind: 'invalid-recovery' as const };
        // An unresolved correction (or its exhausted blocker) cannot mint a
        // second need by changing operands, purpose, invocation or wording.
        const correction = spec?.owner === 'mux-native' ? Object.values(obs).find(o => sameOwner(o) && o.inputRecovery !== undefined && o.inputRecovery.state !== 'resolved') : undefined;
        const prior = named ?? correction ?? obs[obligationId] ?? Object.values(obs).find(o => o.semanticKey === semanticKey || o.inputSemanticKeys?.includes(semanticKey));
        if (prior !== undefined) return { kind: 'existing' as const, obligation: structuredClone(prior) };
        if (obs[`budget_${eff.workPackageId ?? 'run'}`] !== undefined) return { kind: 'budget' as const, created: false };
        const uniqueNeeds = new Set(Object.values(obs).map(o => o.semanticKey ?? o.requestId));
        if ((!uniqueNeeds.has(semanticKey) && uniqueNeeds.size >= MUXBOT_LIMITS.maxObligationsPerJob) || Object.keys(obs).length >= 512) {
          // One bounded overflow sentinel per owning package. Never drop a
          // material need because the regular ledger is full.
          const overflowId = `budget_${eff.workPackageId ?? 'run'}`;
          obs[overflowId] ??= { requestId: overflowId, parentWorkPackageId: eff.workPackageId,
            parentAssistanceId: eff.assistanceId, sourceOfficeId: ctx.officeId, sourceBotId: eff.botId, sourceStepId: eff.stepId,
            capabilityId: 'obligation-budget-exhausted', required: true, status: 'failed', resolutionRef: null,
            escalationRef: null, cause: 'obligation-budget-exhausted', createdAt: new Date().toISOString(), settledAt: new Date().toISOString() };
          return { kind: 'budget' as const, created: true };
        }
        obs[obligationId] = {
          requestId: obligationId, semanticKey, parentWorkPackageId: eff.workPackageId,
          parentAssistanceId: eff.assistanceId,
          sourceOfficeId: ctx.officeId, sourceBotId: eff.botId, sourceStepId: eff.stepId,
          capabilityId, required: packetRequired, status: 'unresolved',
          resolutionRef: null, escalationRef: null, cause: null,
          createdAt: new Date().toISOString(), settledAt: null,
        };
        return { kind: 'created' as const };
      }
      return { kind: 'budget' as const, created: false };
    });
    if (admission.kind === 'invalid-recovery') return { outcome: 'denied-by-policy', capabilityId, reason: 'invalid-recovery-owner-or-obligation' };
    if (admission.kind === 'budget') {
      if (admission.created) {
        await emit({ action: 'capability-obligation-opened', obligationId: `budget_${eff.workPackageId ?? 'run'}`, capabilityId: 'obligation-budget-exhausted', workPackageId: eff.workPackageId, required: true, parentAssistanceId: eff.assistanceId });
        await emit({ action: 'capability-obligation-settled', obligationId: `budget_${eff.workPackageId ?? 'run'}`, status: 'failed', cause: 'obligation-budget-exhausted' });
      }
      await this.escalate(ctx, eff, `budget_${eff.workPackageId ?? 'run'}`, { code: 'obligation-budget-exhausted', message: 'Required capability could not reserve an obligation.' });
      this.wakeups.get(ctx.invocationId)?.('blocked');
      return { outcome: 'failed', capabilityId, reason: 'obligation-budget-exhausted' };
    }
    if (admission.kind === 'created') await emit({ action: 'capability-obligation-opened', obligationId, capabilityId, workPackageId: eff.workPackageId, required: packetRequired, parentAssistanceId: eff.assistanceId });
    else {
      const prior = admission.obligation;
      obligationId = prior.requestId;
      if (prior.status === 'failed' || prior.status === 'denied' || prior.status === 'escalated') {
        this.wakeups.get(ctx.invocationId)?.('blocked');
        return { outcome: prior.status === 'denied' ? 'denied-by-policy' : 'failed', capabilityId, reason: prior.cause ?? 'capability-attempt-exhausted' };
      }
      if (spec?.owner === 'mux-native' && prior.result !== undefined && !(prior.inputRecovery?.state === 'pending' && req.recoveryObligationId === prior.requestId))
        return { outcome: 'resolved-mux-native', capabilityId, obligationId, result: prior.result as MuxNativeResult };
    }

    // Base non-delegable law precedes the registry: a forbidden capability
    // name is a policy denial, never an "unavailable" shrug.
    if (isNonDelegable(spec, capabilityId)) {
      await emit({ action: 'capability-denied', capabilityId, reason: 'non-delegable' });
      await settle('denied', null, 'non-delegable');
      return { outcome: 'denied-by-policy', capabilityId, reason: `capability "${capabilityId}" is non-delegable — it cannot be requested through assistance` };
    }
    if (spec === undefined) {
      await emit({ action: 'capability-denied', capabilityId, reason: 'unavailable' });
      await settle('failed', null, 'unavailable');
      await this.escalate(ctx, eff, obligationId, { code: 'unresolved-capability', message: `no capability "${capabilityId}" is registered` });
      return { outcome: 'unavailable', capabilityId, reason: `no capability "${capabilityId}" is registered` };
    }
    if (parentScope !== null && !parentScope.allowedCapabilities.includes(capabilityId)) {
      await emit({ action: 'capability-denied', capabilityId, reason: 'scope-closed' });
      await settle('denied', null, 'scope-closed');
      return { outcome: 'denied-by-policy', capabilityId, reason: 'the assistance scope does not permit this capability' };
    }

    // L0 — direct: this seat already owns the capability (or its tool).
    const directTool = spec.toolId !== undefined && ctx.allowedTools?.includes(spec.toolId) ? spec.toolId : undefined;
    const ownedBySeat = spec.owner === 'office' && spec.officeId === ctx.officeId && (spec.seatRole === undefined || spec.seatRole === null || spec.seatRole === ctx.seatRole);
    if (directTool !== undefined || ownedBySeat) {
      await emit({ action: 'capability-resolved-direct', capabilityId, toolId: directTool ?? null });
      await settle('resolved', `direct:${directTool ?? spec.officeId ?? capabilityId}`, null);
      return { outcome: 'resolved-direct', capabilityId, toolId: directTool, reason: 'the role already owns this capability — use it directly' };
    }

    // L1 — Mux-native safe utility: the host executes, the same worker gets
    // the structured result. Domain tools always win over generic HTTP.
    if (spec.owner === 'mux-native') {
      if (parentScope !== null && parentScope.allowNativeUtilities === false) {
        await emit({ action: 'capability-denied', capabilityId, reason: 'scope-closed' });
        await settle('denied', null, 'scope-closed');
        return { outcome: 'denied-by-policy', capabilityId, reason: 'the assistance scope closes Mux-native utilities' };
      }
      const exec = this.executors[capabilityId];
      if (exec === undefined) {
        await emit({ action: 'capability-denied', capabilityId, reason: 'native-unavailable' });
        await settle('failed', null, 'native-unavailable');
        return { outcome: 'unavailable', capabilityId, reason: 'utility not available in this build' };
      }
      // IR-15: typed operands, never minimized/truncated. IR-03: workspace
      // httpAllowHosts resolved HERE, at the entry point, ∩ the assistance
      // scope's network narrowing — both lanes share this policy because
      // both lanes resolve through request().
      const wsHosts = detail.project?.workGraph?.httpAllowHosts;
      const scopeHosts = parentScope?.allowedNetworkHosts;
      const networkPolicy = intersectHostPolicy(hostPolicy(wsHosts), hostPolicy(scopeHosts));
      const flightKey = `${ctx.jobId}:${obligationId}`;
      const pending = this.nativeInFlight.get(flightKey);
      if (pending !== undefined) return { outcome: 'resolved-mux-native', capabilityId, obligationId, result: await pending };
      const claimed = await this.deps.store.mutateJob(ctx.projectId, ctx.jobId, j => {
        const o = j.workGraph?.obligations?.[obligationId];
        if (o === undefined || o.settledAt !== null) return 0;
        const correcting = o.inputRecovery?.state === 'pending' && req.recoveryObligationId === o.requestId && (o.attempts ?? 0) < CAPABILITY_INPUT_MAX_ATTEMPTS;
        if ((o.attempts ?? 0) > 0 && !correcting) return 0;
        o.attempts = (o.attempts ?? 0) + 1; o.status = 'active';
        if (correcting) { o.inputRecovery!.state = 'retrying'; delete o.result; }
        (o.inputSemanticKeys ??= []).push(semanticKey);
        (o.attemptHistory ??= []).push({ attempt: o.attempts, invocationId: ctx.invocationId, at: new Date().toISOString(), status: 'pending', provenance: provenance ?? {}, code: null });
        return o.attempts;
      });
      if (!claimed) {
        const current = (await this.deps.store.getJob(ctx.projectId, ctx.jobId)).job.workGraph?.obligations?.[obligationId];
        const underway = this.nativeInFlight.get(flightKey);
        if (underway !== undefined) return { outcome: 'resolved-mux-native', capabilityId, obligationId, result: await underway };
        if (current?.result !== undefined) return { outcome: 'resolved-mux-native', capabilityId, obligationId, result: current.result as MuxNativeResult };
        return { outcome: 'failed', capabilityId, reason: 'capability-attempt-already-reserved' };
      }
      // Share the complete enforcement + durable settlement promise. A
      // concurrent caller must never observe an unchecked raw executor value.
      const work = (async (): Promise<MuxNativeResult> => {
        await emit({ action: 'capability-attempt-started', obligationId, capabilityId, attempt: claimed, argumentProvenance: provenance });
        const args = nativeArgs(req.args);
        const inputError = nativeInputError(capabilityId, args);
        let result: MuxNativeResult = inputError !== null ? { ok: false, error: inputError } : await Promise.resolve().then(() => exec(args, { hostPolicy: networkPolicy }))
          .catch((): MuxNativeResult => ({ ok: false, error: 'native-failed' }));
        let recoverable = inputError !== null && nativeInputContract(capabilityId) !== undefined;
        if (recoverable) result = { ...result, type: 'CapabilityInputError', code: inputError,
          retryableByOwner: claimed < CAPABILITY_INPUT_MAX_ATTEMPTS, obligationId, recoveryObligationId: obligationId,
          expectedSchema: nativeInputContract(capabilityId), attempt: claimed, maxAttempts: CAPABILITY_INPUT_MAX_ATTEMPTS };
        if (parentScope !== null && Buffer.byteLength(JSON.stringify(result), 'utf8') > parentScope.maxResultBytes) {
          result = { ok: false, error: 'assistance-result-too-large' }; recoverable = false;
        }
        await emit({ action: 'capability-attempt-completed', obligationId, capabilityId, attempt: claimed, ok: result.ok === true, code: result.error ?? null });
        await emit({ action: 'capability-resolved-mux', capabilityId, ok: result.ok === true, error: result.error ?? null });
        await this.deps.store.mutateJob(ctx.projectId, ctx.jobId, j => {
          const o = j.workGraph?.obligations?.[obligationId];
          if (!o) return;
          // The utility response may contain a query URL. Never persist its
          // credentials/query in the durable result cache.
          const stored = { ...result };
          if (capabilityId === 'public-http-read' && typeof stored.finalUrl === 'string') {
            try { const u = new URL(stored.finalUrl); u.username = ''; u.password = ''; u.search = ''; u.hash = ''; stored.finalUrl = u.toString(); } catch { delete stored.finalUrl; }
          }
          o.result = stored;
          const attempt = o.attemptHistory?.find(a => a.attempt === claimed);
          if (attempt) { attempt.status = result.ok === true ? 'succeeded' : 'failed'; attempt.code = result.error ?? null; }
          if (recoverable || o.inputRecovery !== undefined) o.inputRecovery = { state: result.ok === true ? 'resolved' : recoverable && claimed < CAPABILITY_INPUT_MAX_ATTEMPTS ? 'pending' : 'exhausted', maxAttempts: CAPABILITY_INPUT_MAX_ATTEMPTS };
          if (o.inputRecovery?.state === 'pending') { o.status = 'unresolved'; o.cause = inputError; }
        });
        if (result.ok === true) await settle('resolved', `mux-native:${capabilityId}`, null);
        else if (recoverable && claimed < CAPABILITY_INPUT_MAX_ATTEMPTS) {
          await emit({ action: 'capability-input-recovery-notice', obligationId, capabilityId, workPackageId: eff.workPackageId,
            sourceBotId: eff.botId, notice: result });
          // Return to the SAME still-running owner; no cancellation,
          // delegation, extra obligation or invocation budget is consumed.
        }
        else {
          await settle('failed', null, result.error ?? 'native-failed');
          await this.escalate(ctx, eff, obligationId, { code: 'capability-failed', message: `Required capability "${capabilityId}" failed: ${result.error ?? 'native-failed'}` });
          this.wakeups.get(ctx.invocationId)?.('blocked');
        }
        return result;
      })().finally(() => this.nativeInFlight.delete(flightKey));
      this.nativeInFlight.set(flightKey, work);
      return { outcome: 'resolved-mux-native', capabilityId, obligationId, result: await work };
    }

    // L2 — assistance: bounded child WorkPackage to an office OWNING it.
    // Requires the Office Operating Layer (a planned work graph): on a
    // plan-less job there is no Jev materialization lane — honest
    // 'unavailable', never a silently dangling request.
    if (job.dispatchPlan == null) {
      await emit({ action: 'capability-denied', capabilityId, reason: 'assistance-requires-planned-graph' });
      await settle('failed', null, 'assistance-requires-planned-graph');
      return { outcome: 'unavailable', capabilityId, reason: 'assistance requires a planned work graph' };
    }
    const assist = job.workGraph?.assist ?? {};
    // Loop/dedupe/bounds BEFORE creating anything.
    const ancestry = this.ancestry(assist, eff.assistanceId ?? null);
    if (eff.assistanceId != null && ancestry.length + 1 > MUXBOT_LIMITS.maxAssistanceHops) {
      await emit({ action: 'assistance-loop-blocked', capabilityId, reason: 'hop-limit', hops: ancestry.length + 1 });
      await settle('failed', null, 'hop-limit');
      return { outcome: 'denied-by-policy', capabilityId, reason: 'assistance hop limit reached' };
    }
    const owners = specs.filter((s) => s.id === capabilityId && s.owner === 'office' && !isNonDelegable(s, s.id) && detail.offices.some((o) => o.id === s.officeId && o.enabled && o.type !== 'management'));
    const candidate = req.preferredOfficeId != null && owners.some((s) => s.officeId === req.preferredOfficeId)
      ? owners.find((s) => s.officeId === req.preferredOfficeId)!
      : owners.length === 1 ? owners[0]! : null;
    if (candidate !== null) {
      const scope = intersectAssistanceScope(compileAssistanceScope(candidate, { parentWorkPackageId: eff.workPackageId }), parentScope);
      const dedupeKey = assistanceDedupeKey({
        parentWorkPackageId: eff.workPackageId, capabilityId,
        targetOfficeId: candidate.officeId ?? null, preferredOfficeId: req.preferredOfficeId ?? null,
        requiredSeatRole: candidate.seatRole ?? null,
        scope, question: semanticPurpose, args: req.args ?? {}, hopCount: ancestry.length,
      });
      const created = await this.deps.store.mutateJob(ctx.projectId, ctx.jobId, (j): { kind: 'dup' | 'limit' | 'cycle' | 'created'; rec: MuxBotAssistanceRecord | null } => {
        // ATOMIC check-and-create (IR-10): everything is recomputed against
        // the CURRENT committed job inside this one serialized mutation.
        const ledger = j.workGraph?.assist ?? {};
        // IR-11: dedupe is the CANONICAL identity only — a weak heuristic
        // fallback would conflate distinct requests (different args sharing
        // the same capability/question). Records written before the key law
        // simply do not dedupe — they never conflate, which is the safe side.
        const prior = Object.values(ledger).filter((a) => a.dedupeKey === dedupeKey);
        const live = prior.find((a) => a.state !== 'failed' && a.state !== 'loop-blocked');
        if (live !== undefined) {
          live.obligationIds = [...new Set([...(live.obligationIds ?? []), ...(live.obligationId ? [live.obligationId] : []), obligationId])];
          const o = j.workGraph?.obligations?.[obligationId];
          if (o) { o.assistanceId = live.assistanceId; o.resolutionRef = live.assistanceId; o.status = live.state === 'completed' ? 'resolved' : 'routing'; if (live.state === 'completed') o.settledAt = new Date().toISOString(); }
          return { kind: 'dup', rec: live };
        }
        const selfChain = this.ancestry(ledger, eff.assistanceId ?? null);
        if (selfChain.some((a) => a.sourceOfficeId === candidate.officeId || (a.sourceOfficeId === ctx.officeId && a.targetOfficeId === candidate.officeId && a.requiredCapability === capabilityId)))
          return { kind: 'cycle', rec: null };
        const siblings = Object.values(ledger).filter((a) => a.parentWorkPackageId === eff.workPackageId).length;
        if (siblings >= MUXBOT_LIMITS.maxAssistancePerPackage) return { kind: 'limit', rec: null };
        const attempt = prior.length + 1;
        const record: MuxBotAssistanceRecord = {
          assistanceId: `asst_${dedupeKey}${attempt > 1 ? `~${attempt}` : ''}`,
          parentWorkPackageId: eff.workPackageId,
          sourceOfficeId: ctx.officeId, sourceBotId: eff.botId,
          sourceStepId: eff.stepId ?? null, sourceInvocationId: ctx.invocationId,
          requiredCapability: capabilityId,
          question: purpose,
          context: (minimizeContext(req.args ?? {}) ?? {}) as Record<string, unknown>,
          scope, dedupeKey, obligationId, obligationIds: [obligationId],
          targetOfficeId: candidate.officeId ?? null, targetBotId: null,
          state: 'requested', hopCount: ancestry.length, at: new Date().toISOString(),
        };
        const g = j.workGraph;
        if (g === undefined || g === null) return { kind: 'created', rec: null };
        (g.assist ??= {})[record.assistanceId] = record;
        const o = g.obligations?.[obligationId];
        if (o !== undefined) { o.status = 'routing'; o.assistanceId = record.assistanceId; o.resolutionRef = record.assistanceId; }
        return { kind: 'created', rec: record };
      });
      if (created.kind === 'dup' && created.rec !== null) {
        const dup = created.rec;
        await emit({ action: 'obligation-linked-to-assistance', obligationId, assistanceId: dup.assistanceId, status: dup.state === 'completed' ? 'resolved' : 'routing' });
        await this.deps.store.mutateJob(ctx.projectId, ctx.jobId, (j) => {
          const o = j.workGraph?.obligations?.[obligationId];
          if (o !== undefined && o.settledAt === null) {
            o.status = dup.state === 'completed' ? 'resolved' : dup.state === 'failed' || dup.state === 'loop-blocked' ? 'failed' : 'routing';
            o.resolutionRef = dup.assistanceId;
            if (dup.state === 'completed') o.settledAt = new Date().toISOString();
          }
        });
        if (dup.state === 'completed') return { outcome: 'assistance-completed', capabilityId, assistanceId: dup.assistanceId, result: dup.resultSummary ?? null };
        this.wakeups.get(ctx.invocationId)?.('assistance');
        return { outcome: 'assistance-pending', capabilityId, assistanceId: dup.assistanceId, targetOfficeId: dup.targetOfficeId };
      }
      if (created.kind === 'cycle') {
        await emit({ action: 'assistance-loop-blocked', capabilityId, reason: 'cycle', targetOfficeId: candidate.officeId });
        await settle('failed', null, 'cycle');
        return { outcome: 'denied-by-policy', capabilityId, reason: 'assistance cycle blocked — the target office already requested help in this lineage' };
      }
      if (created.kind === 'limit') {
        await this.escalate(ctx, eff, obligationId, { code: 'assistance-limit', message: `WorkPackage reached the bounded assistance limit (${MUXBOT_LIMITS.maxAssistancePerPackage}).` });
        return { outcome: 'management-escalation-required', capabilityId, reason: 'bounded assistance limit reached' };
      }
      if (created.rec === null) {
        await settle('failed', null, 'no-workgraph');
        return { outcome: 'unavailable', capabilityId, reason: 'assistance requires a planned work graph' };
      }
      const record = created.rec;
      await emit({ action: 'assistance-requested', assistanceId: record.assistanceId, capabilityId, sourceOfficeId: ctx.officeId, targetOfficeId: record.targetOfficeId, workPackageId: eff.workPackageId, question: record.question, hopCount: ancestry.length, scope: record.scope, obligationIds: record.obligationIds });
      await emit({ action: 'obligation-linked-to-assistance', obligationId, assistanceId: record.assistanceId, status: 'routing' });
      this.wakeups.get(ctx.invocationId)?.('assistance');
      return { outcome: 'assistance-pending', capabilityId, assistanceId: record.assistanceId, targetOfficeId: record.targetOfficeId };
    }

    // L3 — no owner / ambiguity → Management escalation (recorded; the
    // Manager adjudicates the plan — it never silently does domain work).
    // The obligation stays ESCALATED — blocking the parent until Management
    // adjudicates (IR-07).
    const reason = owners.length === 0 ? `no enabled office owns capability "${capabilityId}"` : `capability "${capabilityId}" has ${owners.length} owners — ambiguous`;
    await this.escalate(ctx, eff, obligationId, { code: 'unresolved-capability', message: reason });
    return { outcome: 'management-escalation-required', capabilityId, reason };
  }

  /** Walk the requester's assistance ancestry (hop lineage). */
  private ancestry(assist: Readonly<Record<string, MuxBotAssistanceRecord>>, parentId: string | null): MuxBotAssistanceRecord[] {
    const chain: MuxBotAssistanceRecord[] = [];
    let cur = parentId;
    for (let i = 0; i < 16 && cur !== null; i++) {
      const rec = assist[cur];
      if (rec === undefined) break;
      chain.push(rec);
      cur = rec.parentWorkPackageId !== null && rec.parentWorkPackageId.startsWith('asst_') ? rec.parentWorkPackageId : null;
    }
    return chain;
  }

  private async escalate(ctx: CapabilityRequestCtx, eff: { workPackageId: string | null; stepId: string | null; botId: string }, obligationId: string, e: { code: string; message: string }): Promise<void> {
    const escalationId = `esc_${createHash('sha256').update(`${ctx.jobId}:${obligationId}:${e.code}`).digest('hex').slice(0, 16)}`;
    const created = await this.deps.store.mutateJob(ctx.projectId, ctx.jobId, (j) => {
      if (!j.workGraph || j.workGraph.escalations.some(x => x.escalationId === escalationId)) return false;
      j.workGraph.escalations.push({ code: e.code, workPackageId: eff.workPackageId, message: e.message, escalationId });
      const o = j.workGraph?.obligations?.[obligationId];
      if (o !== undefined) { o.escalationRef = escalationId; if (o.settledAt === null) { o.status = 'escalated'; o.cause = e.code; } }
      return true;
    });
    if (created) await this.deps.emit(ctx.projectId, { action: 'capability-escalated', ...e, obligationId, escalationId, workPackageId: eff.workPackageId, sourceOfficeId: ctx.officeId, sourceBotId: eff.botId }, { jobId: ctx.jobId, stepId: eff.stepId ?? undefined, botId: eff.botId });
  }

  /** The two worker-facing mux_* tools — shared by codex surfaces and the
   * MCP loopback. Returns a structured result object for the tool lane. */
  async surfaceCall(ctx: CapabilityRequestCtx, tool: string, args: unknown): Promise<{ ok: boolean; result?: unknown; error?: string }> {
    if (tool === 'mux_list_capabilities') {
      if (!CAPABILITY_TOOL_INPUT_SCHEMAS.mux_list_capabilities.safeParse(args === undefined ? {} : args).success) return { ok: false, error: 'invalid-input: capability tool arguments' };
      return { ok: true, result: { capabilities: await this.list(ctx) } };
    }
    if (tool !== 'mux_request_capability') return { ok: false, error: `unknown-mux-tool:${tool}` };
    const parsed = CAPABILITY_TOOL_INPUT_SCHEMAS.mux_request_capability.safeParse(args === undefined ? {} : args);
    if (!parsed.success) return { ok: false, error: 'invalid-input: capability tool arguments' };
    const input = parsed.data;
    const resolution = await this.request(ctx, {
      capabilityId: input.capabilityId,
      purpose: input.purpose ?? '',
      args: input.args ?? {},
      preferredOfficeId: input.preferredOfficeId ?? null,
      recoveryObligationId: input.recoveryObligationId,
      rawArgs: input.args,
    });
    return { ok: true, result: { ...resolution } };
  }
}
