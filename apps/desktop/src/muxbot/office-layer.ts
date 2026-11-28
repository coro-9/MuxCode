// Office Operating Layer — the CORE MuxBot runtime law (pure, no node/IO).
//
// Offices are functional departments, not containers:
//   MANAGEMENT office = control plane (intake, planning, DispatchPlan, office
//                       assignment, dependencies, review requirements,
//                       escalation, adjudication, final synthesis)
//   WORK offices      = domain plane (research, development, QA, security,
//                       review, quant, execution, operations, custom)
// Three axes stay separate: office function, seat role, model assignment.
//
// This module owns VALIDATION and DECISIONS only. It never invokes a model,
// never mutates persisted state and never schedules work — the existing
// MuxBot route compiler / runner consume its verdicts (no second
// orchestrator). Every template (Coding, Trading, Research, custom) is
// configuration over these same rules.

import {
  MANAGEMENT_SEAT_ROLES,
  MUXBOT_CAPABILITY_RE,
  MUXBOT_LIMITS,
  isMuxBotDepartment,
  isMuxBotSeatRole,
  isExecutionPacket,
  isPacketDecisionActivation,
  officeClassFor,
  type MuxBotAssignment,
  type MuxBotDepartment,
  type MuxBotDispatchPlan,
  type MuxBotOffice,
  type MuxBotOfficeClass,
  type MuxBotRelationKind,
  type MuxBotReviewState,
  type MuxBotReviewVerdict,
  type MuxBotSeatRole,
  type MuxBotWorkPackageState,
  type MuxBotWorkPacket,
  type MuxBotWorkflowProfile,
  type SlotKey,
} from './contracts.js';

// ── Office function ─────────────────────────────────────────────────────────

/** Deterministic legacy default: profile → department. Unknown → custom. */
export function departmentForProfile(profile: MuxBotWorkflowProfile | undefined): MuxBotDepartment {
  if (profile === 'coding') return 'development';
  if (profile === 'research') return 'research';
  return 'custom';
}

/** Suggested capability tags for a department (new offices only; legacy
 * offices migrate to [] = general so they stay eligible for any package). */
export const DEPARTMENT_CAPABILITIES: Readonly<Record<MuxBotDepartment, readonly string[]>> = {
  research: ['research', 'evidence'],
  review: ['review'],
  development: ['development'],
  qa: ['qa', 'testing'],
  security: ['security'],
  execution: ['execution'],
  quant: ['quant', 'analysis'],
  operations: ['operations'],
  custom: [],
};

export interface OfficeFacts {
  readonly officeClass: MuxBotOfficeClass;
  readonly department: MuxBotDepartment | null;
  readonly capabilities: readonly string[];
}

export function officeFacts(o: Pick<MuxBotOffice, 'type' | 'department' | 'capabilities' | 'workflowProfile'>): OfficeFacts {
  const officeClass = officeClassFor(o.type);
  if (officeClass === 'MANAGEMENT') return { officeClass, department: null, capabilities: [] };
  return {
    officeClass,
    department: isMuxBotDepartment(o.department) ? o.department : departmentForProfile(o.workflowProfile),
    capabilities: Array.isArray(o.capabilities) ? o.capabilities.filter((c) => MUXBOT_CAPABILITY_RE.test(c)) : [],
  };
}

export const isManagement = (o: Pick<MuxBotOffice, 'type'>): boolean => officeClassFor(o.type) === 'MANAGEMENT';

/** Normalize office-layer fields in place (deterministic; idempotent). */
export function normalizeOfficeInPlace(o: MuxBotOffice): boolean {
  const f = officeFacts(o);
  const before = JSON.stringify([o.officeClass, o.department, o.capabilities]);
  o.officeClass = f.officeClass;
  o.department = f.department;
  o.capabilities = [...f.capabilities];
  return before !== JSON.stringify([o.officeClass, o.department, o.capabilities]);
}

// ── Seat roles ──────────────────────────────────────────────────────────────

const TRADING_ROLE_TO_SEAT: Readonly<Record<string, MuxBotSeatRole>> = {
  manager: 'manager',
  research: 'researcher',
  risk: 'reviewer',
  quant: 'analyst',
  execution: 'executor',
};

/** Deterministic legacy seat-role default from the structural slot. */
export function defaultSeatRole(slotKey: string, tradingRole?: string | null): MuxBotSeatRole {
  if (slotKey === 'manager') return 'manager';
  if (slotKey === 'coordinator') return 'coordinator';
  if (tradingRole && TRADING_ROLE_TO_SEAT[tradingRole]) return TRADING_ROLE_TO_SEAT[tradingRole];
  if (slotKey.startsWith('meeting-')) return 'advisor';
  if (slotKey === 'supervisor') return 'lead';
  return 'worker';
}

export function seatRoleOf(bot: Pick<MuxBotAssignment, 'seatRole' | 'slotKey' | 'tradingRole'>): MuxBotSeatRole {
  return isMuxBotSeatRole(bot.seatRole) ? bot.seatRole : defaultSeatRole(bot.slotKey, bot.tradingRole ?? null);
}

export interface LayerIssue {
  readonly code: string;
  readonly message: string;
  readonly officeId?: string;
  readonly botId?: string;
  readonly workPackageId?: string | null;
}

/** Seat-role law for one seat. Returns null when valid. Management seats are
 * control-plane roles only; the structural manager/coordinator slots keep
 * their own role; a Manager never sits in a Work office. */
export function validateSeatRole(office: Pick<MuxBotOffice, 'type'>, slotKey: SlotKey | string, role: MuxBotSeatRole): LayerIssue | null {
  if (slotKey === 'manager' && role !== 'manager') return { code: 'invalid-seat-role', message: 'The manager seat holds the Manager role.' };
  if (slotKey === 'coordinator' && role !== 'coordinator') return { code: 'invalid-seat-role', message: 'The coordinator seat holds the Coordinator role.' };
  if (role === 'coordinator' && slotKey !== 'coordinator') return { code: 'invalid-seat-role', message: 'The Coordinator role belongs to the coordinator seat.' };
  if (isManagement(office)) {
    if (!MANAGEMENT_SEAT_ROLES.includes(role))
      return { code: 'invalid-management-role', message: `Management is the control plane — a ${role} seat performs domain work and belongs in a Work office.` };
    return null;
  }
  if (role === 'manager') return { code: 'invalid-seat-role', message: 'The Manager role belongs to the Management office.' };
  return null;
}

/** Project audit (flags, never rewrites). Legacy rows stay runnable; the
 * flags explain why Management will not execute domain work. */
export function auditOffices(offices: readonly MuxBotOffice[], bots: readonly MuxBotAssignment[]): LayerIssue[] {
  const issues: LayerIssue[] = [];
  const mgmt = offices.filter(isManagement);
  if (mgmt.length === 0) issues.push({ code: 'management-missing', message: 'No Management office — Studio runs have no control plane.' });
  if (mgmt.length > 1) issues.push({ code: 'multiple-management', message: 'More than one Management office.' });
  for (const b of bots) {
    const o = offices.find((x) => x.id === b.officeId);
    if (!o) continue;
    const issue = validateSeatRole(o, b.slotKey, seatRoleOf(b));
    if (issue) issues.push({ ...issue, code: isManagement(o) ? 'management-domain-seat' : issue.code, officeId: o.id, botId: b.id });
  }
  return issues;
}

// ── Eligibility ─────────────────────────────────────────────────────────────

const CONTROL_ROLES: readonly MuxBotSeatRole[] = ['manager', 'coordinator', 'advisor'];

/** A seat that may author domain work for a package. Coordinators (Jev),
 * Managers and advisors never author; reviewers author only review packages. */
export function canAuthor(bot: MuxBotAssignment, seatRole: MuxBotSeatRole | null | undefined): boolean {
  if (!bot.enabled || bot.engineKind === 'coordinator') return false;
  const role = seatRoleOf(bot);
  if (CONTROL_ROLES.includes(role) || bot.roleId === 'supervisor' || bot.roleId === 'manager' || bot.roleId === 'coordinator' || bot.roleId === 'advisor') return false;
  if (seatRole) return role === seatRole;
  return role !== 'reviewer';
}

export function officeAccepts(office: MuxBotOffice, capability: string | null | undefined): boolean {
  const f = officeFacts(office);
  if (f.officeClass !== 'WORK') return false;
  if (!capability) return true;
  return f.capabilities.length === 0 || f.capabilities.includes(capability);
}

export type PacketRoleResolution =
  | { readonly kind: 'resolved'; readonly role: MuxBotSeatRole; readonly inferred: boolean }
  | { readonly kind: 'unstaffed' }
  | { readonly kind: 'ambiguous'; readonly roles: readonly MuxBotSeatRole[] }
  | { readonly kind: 'executor-explicit-required' };

/** Distinct authoring seat roles in one office — the pool an untyped packet
 * would otherwise fan out over. */
export function authorRolePool(bots: readonly MuxBotAssignment[], officeId: string): readonly MuxBotSeatRole[] {
  const roles = new Set<MuxBotSeatRole>();
  for (const b of bots) if (b.officeId === officeId && canAuthor(b, null)) roles.add(seatRoleOf(b));
  return [...roles].sort();
}

/** WORK-PACKET ROLE LAW: an executable packet resolves to exactly one seat
 * role inside its owning office. A packet that declares none is schedulable
 * only when the office's authoring pool mandates exactly one role —
 * deterministic single-role inference. The executor seat is never inferred:
 * execution work must be declared on the packet explicitly. Anything else is
 * ambiguous and fails closed — no fan-out across seats, no guessing one role
 * against another. */
export function resolvePacketRole(
  bots: readonly MuxBotAssignment[],
  officeId: string,
  declared: MuxBotSeatRole | null | undefined,
): PacketRoleResolution {
  if (declared !== null && declared !== undefined) return { kind: 'resolved', role: declared, inferred: false };
  const roles = authorRolePool(bots, officeId);
  if (roles.length === 0) return { kind: 'unstaffed' };
  if (roles.length > 1) return { kind: 'ambiguous', roles };
  return roles[0] === 'executor'
    ? { kind: 'executor-explicit-required' }
    : { kind: 'resolved', role: roles[0], inferred: true };
}

export type IneligibleReason = 'management-office' | 'office-missing' | 'office-disabled' | 'capability-mismatch' | 'role-ambiguous' | 'role-required' | 'no-executing-seat';

/** Untyped-packet block for one office: null when the packet may run there
 * (single safe role, or no authoring seat yet — the runtime staffing bypass
 * stays honest about that case). */
function roleBlock(bots: readonly MuxBotAssignment[], officeId: string): IneligibleReason | null {
  const resolution = resolvePacketRole(bots, officeId, null);
  return resolution.kind === 'ambiguous'
    ? 'role-ambiguous'
    : resolution.kind === 'executor-explicit-required'
      ? 'role-required'
      : null;
}

export function eligibleOffices(
  packet: Pick<MuxBotWorkPacket, 'allowedOfficeIds' | 'capability' | 'seatRole'>,
  offices: readonly MuxBotOffice[],
  bots: readonly MuxBotAssignment[],
): { eligible: string[]; rejected: { officeId: string; reason: IneligibleReason }[] } {
  const eligible: string[] = [];
  const rejected: { officeId: string; reason: IneligibleReason }[] = [];
  for (const id of packet.allowedOfficeIds) {
    const o = offices.find((x) => x.id === id);
    const reason: IneligibleReason | null =
      !o ? 'office-missing'
        : isManagement(o) ? 'management-office'
          : !o.enabled ? 'office-disabled'
            : !officeAccepts(o, packet.capability) ? 'capability-mismatch'
              : packet.seatRole === null || packet.seatRole === undefined
                // An untyped packet may only execute where exactly one safe
                // role exists; more (or an executor-only office) fails closed.
                ? roleBlock(bots, o.id)
                  // An explicit seat-role constraint must be satisfiable at plan
                  // time; plain staffing gaps keep the runtime staffing bypass
                  // (required work then fails as required-packet-missing).
                : !bots.some((b) => b.officeId === o.id && canAuthor(b, packet.seatRole)) ? 'no-executing-seat'
                  : null;
    if (reason === null) eligible.push(id);
    else rejected.push({ officeId: id, reason });
  }
  return { eligible, rejected };
}

/** Coordinator decision only when a real choice exists (>1 eligible office).
 * A single eligible office is a deterministic assignment: no model call. */
export function dispatchNeedsDecision(offered: readonly string[]): boolean {
  return offered.length > 1;
}

// ── Plan validation against the office layer ────────────────────────────────

export interface PlanValidation {
  readonly ok: boolean;
  /** Hard rejection (plan invalid) — the run fails closed before any packet. */
  readonly rejection: LayerIssue | null;
  /** Escalations for Management: fail closed, never silently re-routed. */
  readonly escalations: LayerIssue[];
  /** The plan with allowedOfficeIds narrowed to ELIGIBLE offices only. */
  readonly plan: MuxBotDispatchPlan | null;
}

export function validatePlan(plan: MuxBotDispatchPlan, offices: readonly MuxBotOffice[], bots: readonly MuxBotAssignment[]): PlanValidation {
  const reject = (code: string, message: string, workPackageId: string | null = null): PlanValidation =>
    ({ ok: false, rejection: { code, message, workPackageId }, escalations: [], plan: null });
  const escalations: LayerIssue[] = [];
  const packets: MuxBotWorkPacket[] = [];
  for (const p of plan.packets) {
    // MANAGEMENT DOMAIN-WORK RESTRICTION: Management never owns domain work.
    if (p.allowedOfficeIds.some((id) => { const o = offices.find((x) => x.id === id); return o !== undefined && isManagement(o); }))
      return reject('management-domain-work', `Work package ${p.taskId} assigns domain work to Management — the control plane does not execute domain work.`, p.taskId);
    // Execution work is typed work: the 'execution' capability may only be
    // carried by a packet that explicitly names the executor seat — never
    // inferred onto another role and never declared for one.
    if (p.capability === 'execution' && p.seatRole !== 'executor')
      return reject('capability-role-mismatch', `Work package ${p.taskId} declares the execution capability but does not name the executor seat — execution work runs only under an explicit executor role.`, p.taskId);
    // Conditional activation: a malformed gate (wrong kind/source, empty or
    // non-string accept list) fails closed at plan time, never mid-route.
    const a = p.activation;
    if (a !== undefined && a !== null && !isPacketDecisionActivation(a))
      return reject('invalid-activation', `Work package ${p.taskId} declares a malformed activation gate — conditional packets require { kind: 'decision', source: 'management', accept: [<values>] }.`, p.taskId);
    if (isExecutionPacket(p) && !isPacketDecisionActivation(a))
      return reject('ungated-execution', `Work package ${p.taskId} requires executor work without a valid Management decision activation gate.`, p.taskId);
    const { eligible, rejected } = eligibleOffices(p, offices, bots);
    if (eligible.length === 0) {
      escalations.push({
        code: 'no-eligible-office',
        message: `No eligible Work office for package ${p.taskId}${p.capability ? ` (capability "${p.capability}")` : ''}${p.seatRole ? ` / role ${p.seatRole}` : ''}: ${rejected.map((r) => r.reason).join(', ') || 'none offered'}.`,
        workPackageId: p.taskId,
      });
      continue;
    }
    const preferred = p.preferredOfficeId !== null && eligible.includes(p.preferredOfficeId) ? p.preferredOfficeId : eligible[0];
    if (p.review?.required) {
      const reviewerOk = bots.some((b) => {
        const o = offices.find((x) => x.id === b.officeId);
        return o !== undefined && !isManagement(o) && o.enabled && b.enabled && b.engineKind !== 'coordinator' && seatRoleOf(b) === p.review!.reviewerRole &&
          (p.review!.reviewerOfficeId === null || p.review!.reviewerOfficeId === o.id);
      });
      if (!reviewerOk) escalations.push({ code: 'no-eligible-reviewer', message: `Package ${p.taskId} requires independent review by a ${p.review.reviewerRole} but no eligible reviewer seat exists.`, workPackageId: p.taskId });
    }
    packets.push({ ...p, allowedOfficeIds: eligible, preferredOfficeId: preferred });
  }
  for (const r of plan.relations ?? []) {
    const a = offices.find((o) => o.id === r.fromOfficeId);
    const b = offices.find((o) => o.id === r.toOfficeId);
    if (!a || !b || a.id === b.id || isManagement(a) || isManagement(b))
      return reject('invalid-relation', 'Plan relations may only join two distinct Work offices.');
  }
  return { ok: escalations.length === 0, rejection: null, escalations, plan: { ...plan, packets } };
}

// ── Dependency readiness ────────────────────────────────────────────────────

export type ExecutionFact = 'none' | 'pending' | 'running' | 'completed' | 'failed' | 'cancelled' | 'skipped';

export interface PackageFacts {
  readonly execution: ExecutionFact;
  readonly dispatched: boolean;
  readonly review: Pick<MuxBotReviewState, 'state'> | null;
  readonly waitingUser?: boolean;
  /** A recorded Management decision declined this packet's activation —
   * honestly skipped, never missing work. */
  readonly decisionDeclined?: boolean;
}

export interface PackageReadiness {
  readonly state: MuxBotWorkPackageState;
  readonly reason: string | null;
  readonly unmet: readonly { readonly taskId: string; readonly state: MuxBotWorkPackageState }[];
}

/** Work-package state machine over observed facts. A package is READY only
 * when every declared dependency COMPLETED (dependency edges are mandatory,
 * even toward an optional prerequisite — the optional policy is truthful:
 * the dependent waits/blocks, it never runs on missing input). */
export function packageReadiness(plan: Pick<MuxBotDispatchPlan, 'packets'>, facts: Readonly<Record<string, PackageFacts>>): Record<string, PackageReadiness> {
  const out: Record<string, PackageReadiness> = {};
  const visit = (taskId: string, seen: Set<string>): PackageReadiness => {
    if (out[taskId]) return out[taskId];
    const packet = plan.packets.find((p) => p.taskId === taskId);
    const f = facts[taskId] ?? { execution: 'none', dispatched: false, review: null };
    if (!packet || seen.has(taskId)) return { state: 'failed', reason: 'packet-missing', unmet: [] };
    seen.add(taskId);
    const deps = packet.dependsOnTaskIds.map((d) => ({ taskId: d, r: visit(d, seen) }));
    const unmet = deps.filter((d) => d.r.state !== 'completed').map((d) => ({ taskId: d.taskId, state: d.r.state }));
    const deadDep = unmet.some((u) => u.state === 'failed' || u.state === 'cancelled');
    let r: PackageReadiness;
    if (f.execution === 'cancelled') r = { state: 'cancelled', reason: 'cancelled', unmet };
    else if (f.execution === 'failed') r = { state: 'failed', reason: 'execution-failed', unmet };
    else if (f.decisionDeclined === true) r = { state: 'skipped', reason: 'decision-declined', unmet };
    else if (f.execution === 'skipped') r = { state: 'failed', reason: deadDep ? 'dependency-blocked' : 'execution-skipped', unmet };
    else if (f.review?.state === 'rejected') r = { state: 'failed', reason: 'review-rejected', unmet };
    else if (f.review?.state === 'unresolved' || f.review?.state === 'blocked') r = { state: 'failed', reason: `review-${f.review.state}`, unmet };
    else if (deadDep) r = { state: 'failed', reason: 'dependency-blocked', unmet };
    else if (unmet.length > 0) r = { state: 'waiting-dependency', reason: 'dependency-pending', unmet };
    else if (f.waitingUser) r = { state: 'waiting-user', reason: null, unmet };
    else if (f.execution === 'completed') {
      const reviewOpen = packet.review?.required === true && f.review?.state !== 'passed';
      r = reviewOpen ? { state: 'waiting-review', reason: 'review-pending', unmet } : { state: 'completed', reason: null, unmet };
    } else if (f.execution === 'pending' || f.execution === 'running') r = { state: 'running', reason: null, unmet };
    else r = { state: f.dispatched ? 'running' : 'ready', reason: null, unmet };
    out[taskId] = r;
    return r;
  };
  for (const p of plan.packets) visit(p.taskId, new Set());
  return out;
}

// ── Cross-office handoff authorization ──────────────────────────────────────

export interface HandoffRequest {
  readonly fromOfficeId: string;
  readonly toOfficeId: string;
  readonly relation: MuxBotRelationKind;
  /** Package the traffic belongs to (the receiving package for dependency). */
  readonly workPackageId: string | null;
  /** Producing package (dependency handoffs). */
  readonly sourceWorkPackageId?: string | null;
  /** The answer leg of an already-authorized follow-up (target → requester):
   * authorized by the SAME relation that authorized the request. */
  readonly reply?: boolean;
  /** 'assistance' relation only: the capability the helper must own. */
  readonly capability?: string;
}

export type HandoffBasis = 'intra-office' | 'vertical-dispatch' | 'vertical-return' | 'escalation' | 'management-update' | 'plan-relation' | 'dependency' | 'review' | 'capability-assistance';

export interface HandoffDecision {
  readonly allowed: boolean;
  readonly basis: HandoffBasis | null;
  readonly reason: string;
}

export interface HandoffContext {
  readonly plan: Pick<MuxBotDispatchPlan, 'packets' | 'relations'>;
  readonly offices: readonly MuxBotOffice[];
  /** Resolved owner office per package. */
  readonly ownerOf: Readonly<Record<string, string | null>>;
  /** Resolved reviewer office per package (review loops). */
  readonly reviewerOf?: Readonly<Record<string, string | null>>;
  /** Capability & Assistance layer: office ids owning a capability (the
   * authorized assistance target set). Injected by the runner from the
   * project's capability registry. */
  readonly capabilityOwner?: (capabilityId: string) => readonly string[];
}

/** The CROSS-OFFICE HANDOFF LAW. Vertical flow (Management↔Work) follows the
 * plan; horizontal Work↔Work traffic is allowed ONLY when the plan declares
 * the relation, a declared dependency requires it, or a review requirement
 * requires it. Everything else fails closed — no uncontrolled group chat. */
export function authorizeHandoff(ctx: HandoffContext, req: HandoffRequest): HandoffDecision {
  const deny = (reason: string): HandoffDecision => ({ allowed: false, basis: null, reason });
  const allow = (basis: HandoffBasis, reason: string): HandoffDecision => ({ allowed: true, basis, reason });
  const from = ctx.offices.find((o) => o.id === req.fromOfficeId);
  const to = ctx.offices.find((o) => o.id === req.toOfficeId);
  if (!from || !to) return deny('unknown-office');
  if (from.id === to.id) return allow('intra-office', 'same office');
  const packet = req.workPackageId !== null ? ctx.plan.packets.find((p) => p.taskId === req.workPackageId) ?? null : null;
  if (isManagement(from)) {
    if (req.relation === 'dispatch')
      return ctx.plan.packets.some((p) => ctx.ownerOf[p.taskId] === to.id || p.allowedOfficeIds.includes(to.id))
        ? allow('vertical-dispatch', 'Management dispatches a planned package')
        : deny('unauthorized-handoff: the plan assigns no package to this office');
    if (req.relation === 'follow-up') return allow('management-update', 'Management requests bounded follow-up');
    return deny(`unauthorized-handoff: Management → Work relation "${req.relation}" is not a plan action`);
  }
  if (isManagement(to)) {
    if (req.relation === 'return') return allow('vertical-return', 'result returns to Management');
    if (req.relation === 'escalation') return allow('escalation', 'blocker escalates to Management');
    return deny('management-domain-work: a Work office cannot hand domain work to Management');
  }
  // Horizontal Work ↔ Work.
  const owner = (id: string | null | undefined) => (id ? ctx.ownerOf[id] ?? null : null);
  if (req.relation === 'dependency') {
    const src = req.sourceWorkPackageId ?? null;
    if (packet && src && packet.dependsOnTaskIds.includes(src) && owner(src) === from.id && owner(packet.taskId) === to.id)
      return allow('dependency', `package ${packet.taskId} declares dependency on ${src}`);
  }
  if (req.relation === 'review' && packet?.review?.required && owner(packet.taskId) === from.id && (ctx.reviewerOf?.[packet.taskId] ?? packet.review.reviewerOfficeId) === to.id)
    return allow('review', `package ${packet.taskId} requires independent review`);
  if (req.relation === 'review-challenge' && packet?.review?.required && owner(packet.taskId) === to.id && (ctx.reviewerOf?.[packet.taskId] ?? packet.review.reviewerOfficeId) === from.id)
    return allow('review', `reviewer returns bounded correction for ${packet.taskId}`);
  // Assistance: the helper office must OWN the requested capability — the
  // request leg requires the target to own it, the reply leg the sender.
  // Ownership comes from the project's capability registry (capability
  // config over office capability tags), never from provider/model identity.
  if (req.relation === 'assistance') {
    const ownerOffice = req.reply === true ? from.id : to.id;
    if (req.capability !== undefined && ctx.capabilityOwner?.(req.capability)?.includes(ownerOffice))
      return allow('capability-assistance', `${req.reply === true ? 'helper returns assistance for' : 'office owns capability'} "${req.capability}"`);
    return deny(`unauthorized-handoff: office does not own capability "${req.capability ?? ''}"`);
  }
  const [a, b] = req.reply === true && req.relation === 'follow-up' ? [to, from] : [from, to];
  const rel = (ctx.plan.relations ?? []).find((r) => {
    const forward = r.fromOfficeId === a.id && r.toOfficeId === b.id;
    const backward = r.bidirectional && r.fromOfficeId === b.id && r.toOfficeId === a.id;
    if (!forward && !backward) return false;
    if (r.workPackageId !== null && r.workPackageId !== req.workPackageId && r.workPackageId !== (req.sourceWorkPackageId ?? null)) return false;
    return r.kind === 'collaboration' || r.kind === req.relation || (req.relation === 'dependency' && r.kind === 'follow-up');
  });
  if (rel) return allow('plan-relation', `plan declares ${rel.kind}${rel.bidirectional ? ' (bidirectional)' : ''}: ${rel.reason}`);
  return deny(`unauthorized-handoff: no plan relation, dependency or review requirement authorizes ${req.relation} from this office to that office`);
}

// ── Independent review law ──────────────────────────────────────────────────

export interface ReviewerChoice {
  readonly officeId: string;
  readonly botId: string;
  readonly sameOffice: boolean;
}

/** Reviewer must be a distinct seat from every authoring seat, preferring a
 * distinct office. The author can never self-certify. */
export function chooseReviewer(
  packet: Pick<MuxBotWorkPacket, 'review'>,
  authorOfficeId: string,
  authorBotIds: readonly string[],
  offices: readonly MuxBotOffice[],
  bots: readonly MuxBotAssignment[],
): ReviewerChoice | null {
  const review = packet.review;
  if (!review?.required) return null;
  const candidates = bots
    .filter((b) => {
      const o = offices.find((x) => x.id === b.officeId);
      return o !== undefined && !isManagement(o) && o.enabled && b.enabled && b.engineKind !== 'coordinator' &&
        seatRoleOf(b) === review.reviewerRole && !authorBotIds.includes(b.id) &&
        (review.reviewerOfficeId === null || review.reviewerOfficeId === o.id);
    })
    .sort((a, b) => Number(a.officeId === authorOfficeId) - Number(b.officeId === authorOfficeId) || a.slotKey.localeCompare(b.slotKey));
  const pick = candidates[0];
  return pick ? { officeId: pick.officeId, botId: pick.id, sameOffice: pick.officeId === authorOfficeId } : null;
}

/** Strict verdict parse: a JSON "verdict" field first, else a leading token. */
export function parseReviewVerdict(text: string): { verdict: MuxBotReviewVerdict; reasons: string[] } | null {
  const json = /\{[\s\S]*\}/.exec(text);
  if (json) {
    try {
      const v = JSON.parse(json[0]) as { verdict?: unknown; reasons?: unknown };
      if (v.verdict === 'PASS' || v.verdict === 'CHALLENGE' || v.verdict === 'REJECT')
        return { verdict: v.verdict, reasons: Array.isArray(v.reasons) ? v.reasons.filter((r): r is string => typeof r === 'string').slice(0, 8).map((r) => r.slice(0, 300)) : [] };
    } catch { /* fall through to token form */ }
  }
  const m = /^\s*(PASS|CHALLENGE|REJECT)\b[:\s-]*(.*)$/s.exec(text);
  return m ? { verdict: m[1] as MuxBotReviewVerdict, reasons: m[2].trim() ? [m[2].trim().slice(0, 300)] : [] } : null;
}

/** PASS closes; CHALLENGE routes a bounded correction back to the author
 * office (then re-review); REJECT — or a CHALLENGE past the bound — blocks
 * required completion. A malformed verdict is never treated as PASS. */
export function reviewTransition(
  review: Pick<MuxBotReviewState, 'rounds'>,
  verdict: MuxBotReviewVerdict | null,
  maxCorrections: number,
): { state: MuxBotReviewState['state']; action: 'close' | 'correct' | 'block' } {
  const bound = Math.max(0, Math.min(maxCorrections, MUXBOT_LIMITS.maxReviewCorrections));
  if (verdict === 'PASS') return { state: 'passed', action: 'close' };
  if (verdict === 'REJECT') return { state: 'rejected', action: 'block' };
  if (verdict === 'CHALLENGE') return review.rounds <= bound ? { state: 'challenged', action: 'correct' } : { state: 'unresolved', action: 'block' };
  return { state: 'blocked', action: 'block' };
}

// ── Bounded follow-up requests ──────────────────────────────────────────────

/** A work office asks another work office for bounded follow-up by emitting
 * {"followUp":{"targetOfficeId":"…","request":"…"}} in its result. */
export function parseFollowUpRequest(text: string): { targetOfficeId: string; request: string } | null {
  const at = text.indexOf('"followUp"');
  if (at < 0) return null;
  const start = text.lastIndexOf('{', at);
  for (let end = text.indexOf('}', at); end > 0; end = text.indexOf('}', end + 1)) {
    try {
      const v = JSON.parse(text.slice(start, end + 1)) as { followUp?: { targetOfficeId?: unknown; request?: unknown } };
      const f = v.followUp;
      if (f && typeof f.targetOfficeId === 'string' && /^[A-Za-z0-9_-]{1,80}$/.test(f.targetOfficeId) && typeof f.request === 'string' && f.request.trim())
        return { targetOfficeId: f.targetOfficeId, request: f.request.trim().slice(0, 2000) };
      return null;
    } catch { /* extend to the next closing brace */ }
  }
  return null;
}

/** Capability & Assistance layer: the worker-facing marker for runtimes
 * without a mux_request_capability tool surface. Emitted in worker output:
 *   {"mux_capability_request":{"capabilityId":"...","purpose":"...","args":{...}}}
 * Structured only — never shell text. */
export interface ParsedCapabilityRequest {
  readonly capabilityId: string;
  readonly purpose: string;
  readonly args: Record<string, unknown>;
  /** Ephemeral ingress value; only bounded safe provenance may be stored. */
  readonly rawArgs?: unknown;
  readonly preferredOfficeId: string | null;
  readonly recoveryObligationId?: string;
}

export function parseCapabilityRequest(text: string): ParsedCapabilityRequest | null {
  const at = text.indexOf('"mux_capability_request"');
  if (at < 0) return null;
  const start = text.lastIndexOf('{', at);
  for (let end = text.lastIndexOf('}'); end > at; end = text.lastIndexOf('}', end - 1)) {
    try {
      const v = JSON.parse(text.slice(start, end + 1)) as { mux_capability_request?: { capabilityId?: unknown; purpose?: unknown; args?: unknown; preferredOfficeId?: unknown; recoveryObligationId?: unknown } };
      const r = v.mux_capability_request;
      if (r === undefined || r === null || typeof r !== 'object') return null;
      if (typeof r.capabilityId !== 'string' || !/^[a-z][A-Za-z0-9_.-]{0,127}$/.test(r.capabilityId)) return null;
      const args = r.args !== undefined && r.args !== null && typeof r.args === 'object' && !Array.isArray(r.args) ? r.args as Record<string, unknown> : {};
      return {
        capabilityId: r.capabilityId,
        purpose: typeof r.purpose === 'string' ? r.purpose.trim() : '',
        args,
        rawArgs: r.args,
        ...(typeof r.recoveryObligationId === 'string' ? { recoveryObligationId: r.recoveryObligationId } : {}),
        preferredOfficeId: typeof r.preferredOfficeId === 'string' && /^[A-Za-z0-9_-]{1,80}$/.test(r.preferredOfficeId) ? r.preferredOfficeId : null,
      };
    } catch { /* shrink to the previous closing brace */ }
  }
  return null;
}

// ── Final return / synthesis readiness ──────────────────────────────────────

export type SynthesisBlocker = 'packet-missing' | 'package-incomplete' | 'review-pending' | 'review-rejected' | 'dependency-pending' | 'dependency-blocked';

/** Management synthesis may start only when every REQUIRED package is
 * terminal-complete, every REQUIRED review closed with PASS, and no required
 * dependency is unresolved. Optional packages never block. */
export function synthesisReadiness(
  plan: Pick<MuxBotDispatchPlan, 'packets'>,
  readiness: Readonly<Record<string, PackageReadiness>>,
): { eligible: boolean; blockers: { taskId: string; reason: SynthesisBlocker; state: MuxBotWorkPackageState }[] } {
  const blockers: { taskId: string; reason: SynthesisBlocker; state: MuxBotWorkPackageState }[] = [];
  for (const p of plan.packets) {
    if (!p.required) continue;
    const r = readiness[p.taskId];
    if (!r) { blockers.push({ taskId: p.taskId, reason: 'packet-missing', state: 'failed' }); continue; }
    if (r.state === 'completed') continue;
    // A decision-declined package is terminal-satisfied: the recorded
    // Management decision is the branch verdict, not missing work.
    if (r.state === 'skipped' && r.reason === 'decision-declined') continue;
    const reason: SynthesisBlocker =
      r.state === 'waiting-review' ? 'review-pending'
        : r.reason?.startsWith('review-') ? 'review-rejected'
          : r.state === 'waiting-dependency' ? 'dependency-pending'
            : r.reason === 'dependency-blocked' ? 'dependency-blocked'
              : r.reason === 'packet-missing' ? 'packet-missing'
                : 'package-incomplete';
    blockers.push({ taskId: p.taskId, reason, state: r.state });
  }
  return { eligible: blockers.length === 0, blockers };
}

// ── Jev (Coordinator) authority ─────────────────────────────────────────────

export const COORDINATOR_ACTIONS = [
  'validate-routing', 'distribute-packet', 'track-dependency', 'track-completion',
  'request-follow-up', 'route-handoff', 'escalate', 'maintain-graph', 'return-to-management', 'choose-office',
] as const;
export type CoordinatorAction = (typeof COORDINATOR_ACTIONS)[number];

/** Jev routes and tracks; it never codes, researches, runs worker tools,
 * fabricates results, or spends a model call merely to relay a packet. */
export function coordinatorMay(action: string): action is CoordinatorAction {
  return (COORDINATOR_ACTIONS as readonly string[]).includes(action);
}

/** True when a coordinator seat is being asked for domain work. The only
 * coordinator invocation ever allowed is a bounded multi-option choice. */
export function isCoordinatorDomainWork(bot: Pick<MuxBotAssignment, 'seatRole' | 'slotKey' | 'tradingRole' | 'engineKind'>, step: { readonly kind: string; readonly role: string; readonly offeredIds?: readonly string[] }): boolean {
  const coordinator = bot.engineKind === 'coordinator' || seatRoleOf(bot) === 'coordinator';
  if (!coordinator) return false;
  return !(step.role === 'coordinator' && (step.offeredIds?.length ?? 0) > 1);
}

// ── TERMINAL PACKAGE PROJECTION LAW (remediation-4 §J/K) ───────────────────
// When a job goes terminal no package may stay queued/ready/running/
// waiting-dependency/waiting-review/waiting-user. Each nonterminal projection
// settles causally — active work is cancelled with the job's cause, work
// blocked by a dead dependency records 'dependency-blocked', and a branch
// never selected in a completed job is skipped. The settlement record keeps
// previousState + cause + dependency relation + job terminal state — no
// silent deletion, no blanket 'completed'. Shared by the live terminal write
// AND the restart reconciliation of older stale projections.
const PACKAGE_TERMINAL = new Set(['completed', 'failed', 'cancelled', 'skipped']);
const PACKAGE_ACTIVE = new Set(['running', 'waiting-review', 'waiting-user']);

export interface PackageSettleResult {
  readonly taskId: string;
  readonly previousState: string;
  readonly state: string;
  readonly causeCode: string;
  readonly relatedTaskId: string | null;
}

export function settleWorkGraphPackages(
  job: { workGraph?: { packages: Record<string, { state: MuxBotWorkPackageState; ownerOfficeId: string | null; settlement?: import('./contracts.js').MuxBotPackageSettlement }>; declined?: Record<string, unknown> } | null; dispatchPlan?: { packets: readonly { taskId: string; required?: boolean; dependsOnTaskIds?: readonly string[] }[] } | null; state: string; error?: { code?: string } | null },
  at: string,
): PackageSettleResult[] {
  const g = job.workGraph;
  if (g === null || g === undefined) return [];
  const jobCause = job.error?.code ?? job.state;
  const completed = job.state === 'completed';
  // A dependency counts as DEAD when it is already failed/cancelled/declined
  // — or, on a failing/cancelling job, still nonterminal: it dies in this
  // same pass, so order never decides a dependent's recorded cause.
  const dead = (taskId: string): boolean => {
    const p = g.packages[taskId];
    if (p === undefined) return g.declined?.[taskId] !== undefined;
    if (p.state === 'failed' || p.state === 'cancelled' || g.declined?.[taskId] !== undefined) return true;
    return !completed && !PACKAGE_TERMINAL.has(p.state);
  };
  const results: PackageSettleResult[] = [];
  for (const [taskId, pkg] of Object.entries(g.packages)) {
    if (PACKAGE_TERMINAL.has(pkg.state)) continue;
    const previous = pkg.state;
    const deps = job.dispatchPlan?.packets.find((p) => p.taskId === taskId)?.dependsOnTaskIds ?? [];
    const deadDep = deps.find(dead) ?? null;
    // completed job → the branch was never required (skipped); failed /
    // cancelled job → ACTIVE work stops under the job cause while
    // never-started work behind a dead dependency is dependency-blocked.
    const state: MuxBotWorkPackageState = completed ? 'skipped' : 'cancelled';
    const causeCode = completed
      ? 'branch-not-required'
      : PACKAGE_ACTIVE.has(previous)
        ? jobCause
        : deadDep !== null
          ? 'dependency-blocked'
          : job.state === 'cancelled'
            ? 'cancelled'
            : jobCause;
    // relatedTaskId names the blocking dependency ONLY when the dependency
    // is the story — an active package already crossed the fence and stops
    // under the job cause, not a dependency tale.
    const relatedTaskId = completed || PACKAGE_ACTIVE.has(previous) ? null : deadDep;
    pkg.state = state;
    pkg.settlement = { previousState: previous, causeCode, relatedTaskId, jobState: job.state, at };
    results.push({ taskId, previousState: previous, state, causeCode, relatedTaskId });
  }
  return results;
}

// ── IR-13 — ASSISTANCE RESTART/TERMINAL RECONCILIATION ─────────────────────
// The sibling of settleWorkGraphPackages: when a job terminalizes (crash,
// restart → 'interrupted', cancel, fail), EVERY non-terminal assistance
// record and obligation settles in the SAME causal pass — no assistance may
// remain 'requested'/'routed' after its job died, no helper resume step may
// stay pending, and no unresolved obligation may outlive the run. Identities
// and history are preserved — only the state/cause lands.
export interface AssistanceSettleResult {
  readonly assistanceId: string;
  readonly previousState: string;
  readonly causeCode: string;
}

export function settleWorkGraphAssistance(
  job: {
    workGraph?: {
      assist?: Record<string, import('./contracts.js').MuxBotAssistanceRecord>;
      obligations?: Record<string, import('./contracts.js').MuxBotCapabilityObligation>;
      reviews?: Record<string, import('./contracts.js').MuxBotReviewState>;
      recovery?: Record<string, import('./contracts.js').MuxBotRecoveryRecord>;
    } | null;
    route?: readonly { stepId: string; status: string; assistanceId?: string }[];
    state: string; error?: { code?: string } | null;
  },
  at: string,
): AssistanceSettleResult[] {
  const g = job.workGraph;
  if (g === null || g === undefined) return [];
  const cause = job.error?.code ?? job.state;
  const results: AssistanceSettleResult[] = [];
  const settledIds = new Set<string>();
  for (const rec of Object.values(g.assist ?? {})) {
    // 'completed'/'failed'/'loop-blocked' are already terminal truth.
    if (rec.state !== 'requested' && rec.state !== 'routed') continue;
    results.push({ assistanceId: rec.assistanceId, previousState: rec.state, causeCode: cause });
    rec.state = 'failed';
    rec.cause = cause;
    settledIds.add(rec.assistanceId);
  }
  // Obligations: every still-BLOCKING one fails under the job's cause — the
  // capability it represented never resolved in this generation.
  for (const o of Object.values(g.obligations ?? {})) {
    if (o.settledAt !== null) continue;
    o.status = 'failed';
    o.cause = cause;
    o.settledAt = at;
  }
  // A dead run cannot retain an active review or a runnable recovery. Keep
  // the original identity and verdict; unfinished work is never a PASS.
  for (const review of Object.values(g.reviews ?? {}))
    if (['pending', 'in-review', 'challenged'].includes(review.state)) review.state = 'unresolved';
  for (const [id, rec] of Object.entries(g.recovery ?? {})) {
    if (rec.state !== undefined && rec.state !== 'started') continue;
    const retry = job.route?.find(s => s.stepId === rec.retryStepId);
    const completed = retry?.status === 'completed';
    g.recovery![id] = { ...rec, state: completed ? 'completed' : 'interrupted', settledAt: at, cause: completed ? null : cause };
    if (retry && ['pending', 'running', 'waiting-approval'].includes(retry.status))
      (retry as { status: string }).status = job.state === 'completed' ? 'skipped' : 'cancelled';
  }
  // Pending resume/return steps of settled OR already-terminal assistance
  // have nothing to integrate on a dead run — they settle 'skipped' so no
  // helper stays falsely active and no pending step survives its record.
  for (const s of job.route ?? []) {
    if (s.status !== 'pending' || s.assistanceId === undefined) continue;
    const rec = g.assist?.[s.assistanceId];
    if (rec !== undefined && rec.state !== 'requested' && rec.state !== 'routed')
      (s as { status: string }).status = 'skipped';
  }
  return results;
}
