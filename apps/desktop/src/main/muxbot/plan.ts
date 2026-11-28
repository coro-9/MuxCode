// Manager DispatchPlan (contract §19, F03). The Manager's 'plan' step output
// is parsed as the AUTHORITATIVE work-packet list: packets cannot exist before
// the plan, and the coordinator only ever ASSIGNS them — it can never create,
// rewrite, or drop packet work. An invalid plan fails safely to a deterministic
// per-office fallback; the fallback is declared on the job, never silent.

import {
  MUXBOT_CAPABILITY_RE,
  MUXBOT_LIMITS,
  isMuxBotSeatRole,
  isExecutionPacket,
  isPacketDecisionActivation,
  type MuxBotDispatchPlan,
  type MuxBotOffice,
  type MuxBotPlanRelation,
  type MuxBotReviewRequirement,
  type MuxBotWorkGraphTemplate,
  type MuxBotWorkPacket,
} from '../../muxbot/contracts.js';

const TASK_ID = /^[A-Za-z0-9_-]{1,64}$/;
const RELATION_KINDS = new Set(['collaboration', 'follow-up', 'dependency', 'review']);

/** Office-layer packet fields (all optional — legacy plans omit them). */
function parseReview(v: unknown, valid: ReadonlySet<string>): MuxBotReviewRequirement | null | 'invalid' {
  if (v === undefined || v === null || v === false) return null;
  if (v === true) return { required: true, reviewerOfficeId: null, reviewerRole: 'reviewer', maxCorrections: 1, instructions: '' };
  if (typeof v !== 'object' || Array.isArray(v)) return 'invalid';
  const r = v as Record<string, unknown>;
  const reviewerOfficeId = typeof r.reviewerOfficeId === 'string' ? r.reviewerOfficeId : null;
  if (reviewerOfficeId !== null && !valid.has(reviewerOfficeId)) return 'invalid';
  const max = typeof r.maxCorrections === 'number' && Number.isInteger(r.maxCorrections) ? r.maxCorrections : 1;
  return {
    required: r.required !== false,
    reviewerOfficeId,
    reviewerRole: isMuxBotSeatRole(r.reviewerRole) ? r.reviewerRole : 'reviewer',
    maxCorrections: Math.max(0, Math.min(MUXBOT_LIMITS.maxReviewCorrections, max)),
    instructions: text(r.instructions, 2000),
  };
}

function parseRelations(v: unknown, valid: ReadonlySet<string>): MuxBotPlanRelation[] | 'invalid' {
  if (v === undefined || v === null) return [];
  if (!Array.isArray(v) || v.length > 16) return 'invalid';
  const out: MuxBotPlanRelation[] = [];
  for (const raw of v) {
    if (raw === null || typeof raw !== 'object' || Array.isArray(raw)) return 'invalid';
    const r = raw as Record<string, unknown>;
    if (typeof r.fromOfficeId !== 'string' || typeof r.toOfficeId !== 'string' || !valid.has(r.fromOfficeId) || !valid.has(r.toOfficeId) || r.fromOfficeId === r.toOfficeId) return 'invalid';
    if (typeof r.kind !== 'string' || !RELATION_KINDS.has(r.kind)) return 'invalid';
    out.push({
      fromOfficeId: r.fromOfficeId,
      toOfficeId: r.toOfficeId,
      kind: r.kind as MuxBotPlanRelation['kind'],
      bidirectional: r.bidirectional === true,
      workPackageId: typeof r.workPackageId === 'string' && TASK_ID.test(r.workPackageId) ? r.workPackageId : null,
      reason: text(r.reason, 200),
    });
  }
  return out;
}

function text(v: unknown, max: number): string {
  return typeof v === 'string' ? v.slice(0, max) : '';
}
function stringList(v: unknown, maxItems: number, maxLen: number): string[] {
  return Array.isArray(v)
    ? v.filter((x): x is string => typeof x === 'string').slice(0, maxItems).map((s) => s.slice(0, maxLen))
    : [];
}

/** First balanced {...} JSON object — fenced block preferred, raw object as fallback. */
export function extractJson(input: string): unknown | null {
  const fenced = /```(?:json)?\s*([\s\S]*?)```/i.exec(input);
  for (const candidate of fenced !== null ? [fenced[1], input] : [input]) {
    const start = candidate.indexOf('{');
    if (start < 0) continue;
    let depth = 0;
    let end = -1;
    let inStr = false;
    let esc = false;
    for (let i = start; i < candidate.length; i++) {
      const c = candidate[i];
      if (inStr) {
        if (esc) esc = false;
        else if (c === '\\') esc = true;
        else if (c === '"') inStr = false;
        continue;
      }
      if (c === '"') inStr = true;
      else if (c === '{') depth++;
      else if (c === '}') {
        depth--;
        if (depth === 0) { end = i; break; }
      }
    }
    if (end < 0) continue;
    try {
      return JSON.parse(candidate.slice(start, end + 1));
    } catch { /* try the next candidate */ }
  }
  return null;
}

/** Topological order over dependsOnTaskIds (Kahn, declaration order breaks
 * ties). Returns null on unknown ids, self-deps, or cycles. */
export function topoOrderPackets(packets: readonly MuxBotWorkPacket[]): MuxBotWorkPacket[] | null {
  const ids = new Set(packets.map((p) => p.taskId));
  const indeg = new Map<string, number>(packets.map((p) => [p.taskId, 0]));
  const out = new Map<string, string[]>();
  for (const p of packets) {
    for (const dep of p.dependsOnTaskIds) {
      if (!ids.has(dep) || dep === p.taskId) return null;
      indeg.set(p.taskId, (indeg.get(p.taskId) ?? 0) + 1);
      out.set(dep, [...(out.get(dep) ?? []), p.taskId]);
    }
  }
  const ready = packets.filter((p) => (indeg.get(p.taskId) ?? 0) === 0);
  const ordered: MuxBotWorkPacket[] = [];
  while (ready.length > 0) {
    const p = ready.shift()!;
    ordered.push(p);
    for (const next of out.get(p.taskId) ?? []) {
      const d = (indeg.get(next) ?? 0) - 1;
      indeg.set(next, d);
      if (d === 0) {
        const target = packets.find((x) => x.taskId === next);
        if (target) ready.push(target);
      }
    }
  }
  return ordered.length === packets.length ? ordered : null;
}

/** Why a plan was rejected — recorded on the dispatch-plan event so an
 * invalid dependency graph is named honestly, not collapsed into a generic
 * "invalid plan" note (R2-01 validation). */
export interface DispatchPlanParse {
  readonly plan: MuxBotDispatchPlan | null;
  readonly reason: string | null;
  /** Office-layer rejection code when the defect is a runtime-law breach. */
  readonly code?: 'management-domain-work';
}

/**
 * Parse + validate the Manager's plan text against the enabled work offices.
 * ANY violation rejects the plan — the caller substitutes the deterministic
 * fallback and records it. Bounds: ≤ maxPacketsPerPlan packets, unique task ids,
 * allowedOfficeIds ⊆ valid offices, preferred ∈ allowed, acyclic deps whose
 * ids all resolve (R2-01: cycles and unknown ids are rejected before any
 * packet executes, and the reason names the dependency defect).
 */
export function parseDispatchPlan(
  planText: string,
  validOfficeIds: readonly string[],
  objective: string,
  managementOfficeIds: readonly string[] = [],
  /** Template-declared package ids may be omitted by the Manager. */
  allowEmptyPackets = false,
): DispatchPlanParse {
  const reject = (reason: string): DispatchPlanParse => ({ plan: null, reason });
  const raw = extractJson(planText);
  if (raw === null || typeof raw !== 'object' || Array.isArray(raw)) return reject('output is not a JSON dispatch plan');
  const v = raw as Record<string, unknown>;
  const rawPackets = v.packets ?? (allowEmptyPackets ? [] : undefined);
  if (!Array.isArray(rawPackets) || (rawPackets.length === 0 && !allowEmptyPackets) || rawPackets.length > MUXBOT_LIMITS.maxPacketsPerPlan) return reject('packet list missing or out of bounds');
  const valid = new Set(validOfficeIds);
  const management = new Set(managementOfficeIds);
  const seen = new Set<string>();
  const packets: MuxBotWorkPacket[] = [];
  for (const rp of rawPackets) {
    if (rp === null || typeof rp !== 'object' || Array.isArray(rp)) return reject('malformed packet');
    const p = rp as Record<string, unknown>;
    const taskId = text(p.taskId ?? p.id, 64).trim();
    if (!TASK_ID.test(taskId) || seen.has(taskId)) return reject('invalid or duplicate taskId');
    seen.add(taskId);
    const allowed = Array.isArray(p.allowedOfficeIds)
      ? [...new Set(p.allowedOfficeIds.filter((x): x is string => typeof x === 'string'))]
      : [];
    // MANAGEMENT DOMAIN-WORK RESTRICTION: named explicitly, never collapsed
    // into a generic "invalid office" — the control plane cannot own work.
    if (allowed.some((id) => management.has(id)))
      return { plan: null, reason: `packet ${taskId} assigns domain work to Management (control plane)`, code: 'management-domain-work' };
    if (allowed.length === 0 || allowed.some((id) => !valid.has(id))) return reject(`packet ${taskId} has no valid allowedOfficeIds`);
    const preferred = typeof p.preferredOfficeId === 'string' ? p.preferredOfficeId : null;
    if (preferred !== null && !allowed.includes(preferred)) return reject(`packet ${taskId} preferred office outside allowedOfficeIds`);
    const review = parseReview(p.review, valid);
    if (review === 'invalid') return reject(`packet ${taskId} has an invalid review requirement`);
    if (Object.hasOwn(p, 'activation') && !isPacketDecisionActivation(p.activation)) return reject(`packet ${taskId} has an invalid activation gate`);
    const capability = typeof p.capability === 'string' && MUXBOT_CAPABILITY_RE.test(p.capability) ? p.capability : null;
    packets.push({
      taskId,
      title: text(p.title, 200).trim() || `Packet ${taskId}`,
      instructions: text(p.instructions, 4000),
      allowedOfficeIds: allowed,
      preferredOfficeId: preferred,
      required: p.required !== false,
      dependsOnTaskIds: stringList(p.dependsOnTaskIds, 8, 64),
      completionCriteria: stringList(p.completionCriteria, 8, 200),
      ...(capability !== null ? { capability } : {}),
      ...(isMuxBotSeatRole(p.seatRole) ? { seatRole: p.seatRole } : {}),
      ...(Object.hasOwn(p, 'review') ? { review } : {}),
      ...(isPacketDecisionActivation(p.activation) ? { activation: { kind: 'decision', source: 'management', accept: [...p.activation.accept] } } : {}),
      ...(p.returnToManagement === false ? { returnToManagement: false } : {}),
    });
  }
  const relations = parseRelations(v.relations, valid);
  if (relations === 'invalid') return reject('plan relations must join two distinct work offices with a known kind');
  // Dependency-graph validation BEFORE any packet may execute: unknown ids,
  // self-deps and cycles each reject the plan with a named reason.
  const ids = new Set(packets.map((p) => p.taskId));
  for (const p of packets) {
    for (const dep of p.dependsOnTaskIds) {
      if (!ids.has(dep)) return reject(`packet ${p.taskId} depends on unknown taskId "${dep}"`);
      if (dep === p.taskId) return reject(`packet ${p.taskId} depends on itself`);
    }
  }
  const ordered = topoOrderPackets(packets);
  if (ordered === null) return reject('dependency cycle in dependsOnTaskIds');
  return {
    plan: {
      source: 'manager',
      objective: text(v.objective, 500).trim() || objective.slice(0, 500),
      acceptanceCriteria: stringList(v.acceptanceCriteria, 8, 200),
      packets: ordered,
      ...(relations.length > 0 ? { relations } : {}),
    },
    reason: null,
  };
}

/**
 * Template-declared work graph (configuration over the generic layer).
 * Structure — ownership, dependencies, review requirements, seat roles,
 * relations — comes from the workspace template; the Manager's plan refines
 * objective, titles, instructions and completion criteria per package and may
 * ADD packages (validated like any other). A missing Manager plan uses the
 * template alone. The merge is recorded on the plan (templateApplied/source).
 */
export function applyWorkGraphTemplate(
  plan: MuxBotDispatchPlan | null,
  template: MuxBotWorkGraphTemplate | null | undefined,
  objective: string,
): DispatchPlanParse {
  if (!template) return { plan, reason: null };
  const managerPackets = plan?.packets ?? [];
  const reject = (taskId: string, reason: string): DispatchPlanParse => ({ plan: null, reason: `packet ${taskId} ${reason}` });
  // Even an explicit refinement of an existing id cannot broaden or remove
  // the template's activation. A narrower accepted-value set is retained.
  for (const mp of managerPackets) {
    if (Object.hasOwn(mp, 'activation') && !isPacketDecisionActivation(mp.activation)) return reject(mp.taskId, 'has an invalid activation gate');
    const tp = template.packets.find(p => p.taskId === mp.taskId);
    if (tp?.activation && mp.activation && (!isPacketDecisionActivation(tp.activation) || mp.activation.accept.some(v => !tp.activation!.accept.includes(v))))
      return reject(mp.taskId, 'activation conflicts with the workspace decision gate');
  }
  const merged: MuxBotWorkPacket[] = template.packets.map((tp) => {
    const mp = managerPackets.find((p) => p.taskId === tp.taskId);
    if (!mp) return { ...tp };
    return {
      ...tp,
      title: mp.title && !/^Packet /.test(mp.title) ? mp.title : tp.title,
      instructions: [tp.instructions, mp.instructions.trim() ? `Manager refinement:\n${mp.instructions}` : ''].filter((x) => x !== '').join('\n\n').slice(0, 6000),
      completionCriteria: [...new Set([...tp.completionCriteria, ...mp.completionCriteria])].slice(0, 12),
      ...(tp.activation && mp.activation ? { activation: mp.activation } : {}),
    };
  });
  for (const mp of managerPackets) if (!template.packets.some((tp) => tp.taskId === mp.taskId)) {
    if (isExecutionPacket(mp)) {
      if (mp.seatRole !== 'executor') return reject(mp.taskId, 'declares execution without the executor seat');
      const candidates = template.packets.filter(tp => isExecutionPacket(tp) && tp.seatRole === 'executor' && mp.allowedOfficeIds.every(id => tp.allowedOfficeIds.includes(id)));
      if (candidates.length === 0) return reject(mp.taskId, 'has no compatible workspace executor constraint template');
      if (candidates.some(tp => !isPacketDecisionActivation(tp.activation))) return reject(mp.taskId, 'has an invalid workspace executor decision gate');
      const signature = (tp: MuxBotWorkPacket) => JSON.stringify({ activation: { ...tp.activation, accept: [...tp.activation!.accept].sort() }, review: tp.review ?? null });
      if (new Set(candidates.map(signature)).size !== 1) return reject(mp.taskId, 'has ambiguous workspace executor constraints');
      const floor = candidates[0];
      if (mp.activation && mp.activation.accept.some(v => !floor.activation!.accept.includes(v))) return reject(mp.taskId, 'activation conflicts with the workspace decision gate');
      const review = floor.review?.required ? floor.review : mp.review;
      if (floor.review?.required && Object.hasOwn(mp, 'review') && (!mp.review?.required || mp.review.reviewerRole !== floor.review.reviewerRole || (floor.review.reviewerOfficeId !== null && mp.review.reviewerOfficeId !== floor.review.reviewerOfficeId) || mp.review.maxCorrections > floor.review.maxCorrections))
        return reject(mp.taskId, 'review conflicts with the workspace executor review requirement');
      merged.push({ ...mp,
        activation: mp.activation ?? structuredClone(floor.activation!),
        dependsOnTaskIds: [...new Set([...mp.dependsOnTaskIds, ...candidates.flatMap(tp => tp.dependsOnTaskIds)])],
        ...(review ? { review: floor.review?.required && mp.review ? { ...mp.review, instructions: [floor.review.instructions, mp.review.instructions].filter(Boolean).join('\n\n') } : structuredClone(review) } : {}),
      });
      continue;
    }
    // A Manager may add a review package, but its alternate task id cannot
    // remove the workspace's review prerequisites. Match the declared role
    // and eligible office, never domain/provider names. Dependencies remain
    // an additive floor; incompatible cycles fail the normal validation.
    const reviewPrerequisites = mp.seatRole === 'reviewer'
      ? template.packets.filter(tp => tp.required && tp.seatRole === 'reviewer' && tp.allowedOfficeIds.some(id => mp.allowedOfficeIds.includes(id))).flatMap(tp => tp.dependsOnTaskIds)
      : [];
    merged.push(reviewPrerequisites.length === 0 ? mp : { ...mp, dependsOnTaskIds: [...new Set([...mp.dependsOnTaskIds, ...reviewPrerequisites])] });
  }
  if (merged.length > MUXBOT_LIMITS.maxPacketsPerPlan) return { plan: null, reason: 'template + Manager packets exceed the per-plan bound' };
  const ids = new Set(merged.map((p) => p.taskId));
  for (const p of merged) for (const d of p.dependsOnTaskIds) if (!ids.has(d) || d === p.taskId) return { plan: null, reason: `packet ${p.taskId} depends on unknown taskId "${d}"` };
  const ordered = topoOrderPackets(merged);
  if (ordered === null) return { plan: null, reason: 'dependency cycle in dependsOnTaskIds' };
  return {
    plan: {
      source: plan ? 'manager+template' : 'template',
      objective: plan?.objective || objective.slice(0, 500),
      acceptanceCriteria: plan?.acceptanceCriteria ?? [],
      packets: ordered,
      relations: [...(template.relations ?? []), ...(plan?.relations ?? [])],
      templateApplied: true,
    },
    reason: null,
  };
}

/** Deterministic fallback: one REQUIRED packet pinned to each enabled work
 * office in link-topological order, each depending on the previous — the same
 * order the pre-plan route used, now declared and inspectable. */
export function fallbackDispatchPlan(
  objective: string,
  orderedOffices: readonly MuxBotOffice[],
): MuxBotDispatchPlan {
  return {
    source: 'fallback',
    objective: objective.slice(0, 500),
    acceptanceCriteria: [],
    packets: orderedOffices.map((o, i) => ({
      taskId: `wp-${i + 1}`,
      title: `${o.name || 'Work Office'} work packet`,
      instructions: '',
      allowedOfficeIds: [o.id],
      preferredOfficeId: o.id,
      required: true,
      dependsOnTaskIds: i > 0 ? [`wp-${i}`] : [],
      completionCriteria: [],
    })),
  };
}
