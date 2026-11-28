// MuxBot route compiler (contract §19). PURE: given a project snapshot and a
// validated task request, produce the finite ordered route. No model is ever
// asked to move a packet — 'relay' steps are code-only handoffs, 'jev-choice'
// steps are the bounded optional coordinator decisions. When a target office
// is resolved by a coordinator/user choice at runtime, the deterministic
// office tail is appended by compileOfficeTail() and recorded before it runs.

import {
  MUXBOT_LIMITS,
  type MuxBotAssignment,
  type MuxBotOffice,
  type MuxBotOfficeLink,
  type MuxBotProject,
  type MuxBotRouteStep,
  type MuxBotSeatRole,
  type MuxBotStepRole,
  type MuxBotTaskRequest,
} from '../../muxbot/contracts.js';
import { canAuthor, resolvePacketRole } from '../../muxbot/office-layer.js';

export interface RouteInput {
  readonly project: MuxBotProject;
  readonly offices: readonly MuxBotOffice[];
  readonly bots: readonly MuxBotAssignment[];
  /** Directed Work→Work handoff edges (Pass-05 §12); absent = no links. */
  readonly links?: readonly MuxBotOfficeLink[];
}

export interface CompiledRoute {
  readonly ok: boolean;
  readonly error: { code: string; message: string } | null;
  readonly steps: MuxBotRouteStep[];
  /** True when a choice step will produce the target office; the office
   * tail is then appended at resolve time (still bounded + recorded). */
  readonly tailPending: boolean;
}

export function seatBot(
  bots: readonly MuxBotAssignment[],
  officeId: string,
  slot: string,
): MuxBotAssignment | null {
  return bots.find((b) => b.officeId === officeId && b.slotKey === slot && b.enabled) ?? null;
}

function occupied(
  bots: readonly MuxBotAssignment[],
  officeId: string,
  roleId: string,
): MuxBotAssignment[] {
  return bots
    .filter((b) => b.officeId === officeId && b.enabled && b.roleId === roleId)
    .sort((a, b) => a.slotKey.localeCompare(b.slotKey));
}

class StepBuilder {
  steps: MuxBotRouteStep[] = [];
  private seq = 0;
  push(step: Omit<MuxBotRouteStep, 'stepId' | 'status' | 'invocationId'>): MuxBotRouteStep {
    const s: MuxBotRouteStep = { stepId: `s${++this.seq}`, status: 'pending', invocationId: null, ...step };
    this.steps.push(s);
    return s;
  }
  /** Continue numbering after previously recorded steps (tail resolve). */
  reseed(offset: number): void {
    this.seq = offset;
  }
}

/**
 * Stable topological order over enabled handoff links (Kahn). Sources run
 * before their targets; ties keep declaration order. Residual cycles (a
 * state the store rejects but a stale snapshot could carry) fall back to
 * declaration order rather than dropping offices.
 */
export function orderOfficesByLinks(
  offices: readonly MuxBotOffice[],
  links: readonly MuxBotOfficeLink[] | undefined,
): MuxBotOffice[] {
  const enabled = (links ?? []).filter((l) => l.enabled);
  const ids = new Set(offices.map((o) => o.id));
  const indeg = new Map<string, number>(offices.map((o) => [o.id, 0]));
  const out = new Map<string, string[]>();
  for (const l of enabled) {
    if (!ids.has(l.fromOfficeId) || !ids.has(l.toOfficeId)) continue;
    indeg.set(l.toOfficeId, (indeg.get(l.toOfficeId) ?? 0) + 1);
    out.set(l.fromOfficeId, [...(out.get(l.fromOfficeId) ?? []), l.toOfficeId]);
  }
  const ready = offices.filter((o) => (indeg.get(o.id) ?? 0) === 0);
  const ordered: MuxBotOffice[] = [];
  while (ready.length > 0) {
    const o = ready.shift()!;
    ordered.push(o);
    for (const next of out.get(o.id) ?? []) {
      const d = (indeg.get(next) ?? 0) - 1;
      indeg.set(next, d);
      if (d === 0) {
        const target = offices.find((x) => x.id === next);
        if (target) ready.push(target);
      }
    }
  }
  if (ordered.length < offices.length) {
    const placed = new Set(ordered.map((o) => o.id));
    for (const o of offices) if (!placed.has(o.id)) ordered.push(o);
  }
  return ordered;
}

/** Enabled inbound handoff links whose source already ran earlier in the
 * ordered list — each becomes an explicit code-only relay step before the
 * office tail. */
export function inboundLinksFor(
  office: MuxBotOffice,
  ordered: readonly MuxBotOffice[],
  links: readonly MuxBotOfficeLink[] | undefined,
): MuxBotOfficeLink[] {
  const ran = new Set(ordered.slice(0, ordered.indexOf(office)).map((o) => o.id));
  return (links ?? []).filter((l) => l.enabled && l.toOfficeId === office.id && ran.has(l.fromOfficeId));
}

export function compileRoute(input: RouteInput, request: MuxBotTaskRequest): CompiledRoute {
  // One generic compiler for every template (Office Operating Layer): a
  // template contributes configuration (offices, seat roles, work graph),
  // never its own route.
  const { project, offices, bots } = input;
  const err = (code: string, message: string): CompiledRoute => ({ ok: false, error: { code, message }, steps: [], tailPending: false });
  const b = new StepBuilder();

  const officeOf = (id: string | null): MuxBotOffice | null =>
    id === null ? null : offices.find((o) => o.id === id && o.projectId === project.id && o.enabled) ?? null;
  const botOf = (id: string | null): MuxBotAssignment | null =>
    id === null ? null : bots.find((x) => x.id === id && x.projectId === project.id) ?? null;

  for (const id of [...request.selectedWorkerIds, ...request.advisorIds]) {
    if (botOf(id) === null) return err('no-executor', 'A selected participant is not in this workspace.');
  }

  if (request.targetMode === 'bot') {
    const bot = botOf(request.targetBotId);
    if (!bot || !bot.enabled)
      return err('no-executor', 'Select an enabled bot for a direct task.');
    if (bot.engineKind === 'coordinator')
      return err('no-executor', 'A Coordinator seat cannot execute tasks directly.');
    const office = officeOf(bot.officeId);
    if (!office)
      return err('no-executor', 'The selected bot is unavailable because its office is missing or stopped. Enable the office before routing a direct task.');
    b.push({ kind: 'invoke', stage: 'execute', botId: bot.id, officeId: office.id, role: bot.roleId as MuxBotStepRole, note: 'Direct task' });
    return finalize(b.steps, false);
  }

  const management = offices.find((o) => o.projectId === project.id && o.type === 'management' && o.enabled) ?? null;
  const workOffices = offices.filter((o) => o.projectId === project.id && o.type === 'work' && o.enabled);

  if (request.targetMode === 'office') {
    const office = officeOf(request.targetOfficeId);
    if (!office || office.type !== 'work')
      return err('no-target', 'Choose a Work office for this task.');
    if (!compileOfficeTail(b, input, request, office))
      return err('no-executor', 'Add or select an executor for this task.');
    return finalize(b.steps, false);
  }

  // targetMode === 'team' — STUDIO SOP (Pass-04 §04/§12):
  //   1. Management meeting (all enabled advisors, slot order)
  //   2. Manager brief
  //   3. EVERY enabled work office sequentially: supervisor brief → ALL
  //      enabled workers in seat order → supervisor aggregate
  //   4. Results return to Management → final summary
  // Empty/stopped layers are bypassed honestly at compile time; live stops
  // are re-checked per step by the runner. No office choice exists here —
  // the Studio always runs the whole configured company.
  if (workOffices.length === 0)
    return err('no-target', 'Add a Work office before starting a Studio run.');

  const orderedOffices = orderOfficesByLinks(workOffices, input.links);

  const linked = management;
  // Coordinator dispatch (Pass-06 §04, F03): when Management seats an enabled
  // Coordinator AND the packet count fits the per-job Jev budget, the Manager's
  // plan owns the work packets. No packets exist at compile time — the runner
  // parses the Manager's DispatchPlan at the dispatchAnchor relay and splices
  // one bounded taskId→officeId jev-choice per packet. The coordinator only
  // ever assigns inside the packet's own allowedOfficeIds; the Manager's
  // preferred office is the deterministic fallback — the user is never asked.
  const coordinator = linked !== null ? seatBot(bots, linked.id, 'coordinator') : null;
  // A template-declared work graph is always dispatched through the plan —
  // its packages are pinned, so no coordinator decision budget is consumed.
  const dispatch = linked !== null && ((coordinator !== null && orderedOffices.length <= MUXBOT_LIMITS.maxJevPerJob) || project.workGraph != null);
  if (linked) {
    const advisors =
      request.advisorIds.length > 0
        ? request.advisorIds
            .map((id) => bots.find((x) => x.id === id) ?? null)
            .filter((x): x is MuxBotAssignment => x !== null && x.enabled && x.officeId === linked.id && x.roleId === 'advisor')
            .sort((x, y) => x.slotKey.localeCompare(y.slotKey))
        : occupied(bots, linked.id, 'advisor');
    for (const advisor of advisors)
      b.push({ kind: 'invoke', stage: 'advise', botId: advisor.id, officeId: linked.id, role: 'advisor', note: `Meeting input: ${advisor.name}` });
    const manager = seatBot(bots, linked.id, 'manager');
    if (manager && manager.engineKind !== 'coordinator') {
      b.push({ kind: 'invoke', stage: 'plan', botId: manager.id, officeId: linked.id, role: 'manager', note: dispatch ? 'Manager dispatch plan' : 'Manager work brief' });
      b.push({ kind: 'relay', stage: 'handoff', botId: null, officeId: linked.id, role: 'relay', note: dispatch ? 'Dispatch plan → Coordinator' : 'Brief → work offices', ...(dispatch ? { dispatchAnchor: true } : {}) });
    } else {
      b.push({ kind: 'relay', stage: 'handoff', botId: null, officeId: linked.id, role: 'relay', note: 'No manager — objective → work offices', ...(dispatch ? { dispatchAnchor: true } : {}) });
    }
  } else {
    b.push({ kind: 'relay', stage: 'handoff', botId: null, officeId: workOffices[0].id, role: 'relay', note: 'No Management office — objective → work offices' });
  }

  if (!dispatch) {
    // Work offices run in topological order over enabled handoff links
    // (Pass-05 §12): a source office's aggregate reaches its linked target
    // through an explicit code-only relay step before the target executes.
    for (const office of orderedOffices) {
      for (const link of inboundLinksFor(office, orderedOffices, input.links)) {
        const from = offices.find((o) => o.id === link.fromOfficeId);
        b.push({
          kind: 'relay',
          // F13: a result crossing a declared link is a RESULT pulse, not a task.
          stage: 'result',
          botId: null,
          officeId: office.id,
          role: 'relay',
          linkId: link.id,
          fromOfficeId: link.fromOfficeId,
          note: `${from?.name || 'Work Office'} result → ${office.name || 'Work Office'} (handoff link)`,
        });
      }
      if (!compileOfficeTail(b, input, request, office)) {
        // Honest bypass: enabled office with no usable executor.
        b.push({ kind: 'relay', stage: 'staffing', botId: null, officeId: office.id, role: 'relay', ...(linked !== null ? { fromOfficeId: linked.id } : {}), note: `${office.name} has no enabled worker — NEEDS STAFFING, skipped` });
      }
    }
  }

  if (linked) {
    const manager = seatBot(bots, linked.id, 'manager');
    if (manager && manager.engineKind !== 'coordinator') {
      b.push({ kind: 'relay', stage: 'return', botId: null, officeId: linked.id, role: 'relay', fromOfficeId: orderedOffices.at(-1)?.id, note: 'Results → Management' });
      b.push({ kind: 'invoke', stage: 'summarize', botId: manager.id, officeId: linked.id, role: 'manager', note: 'Final summary' });
    } else {
      b.push({ kind: 'relay', stage: 'return', botId: null, officeId: linked.id, role: 'relay', fromOfficeId: orderedOffices.at(-1)?.id, note: 'No manager — office results are final' });
    }
  }
  return finalize(b.steps, dispatch);
}

/** Legacy single-office management head — still used by resolveOfficeTail
 * for stored routes compiled before the Studio SOP. */
function compileTeamHead(
  b: StepBuilder,
  input: RouteInput,
  request: MuxBotTaskRequest,
  management: MuxBotOffice | null,
  targetOffice: MuxBotOffice,
): void {
  const { bots } = input;
  const linked = targetOffice.parentManagementOfficeId !== null
    ? input.offices.find((o) => o.id === targetOffice.parentManagementOfficeId && o.enabled) ?? null
    : management;
  if (!linked) return;
  for (const advisor of occupied(bots, linked.id, 'advisor').filter(
    (a) => request.advisorIds.length === 0 || request.advisorIds.includes(a.id),
  )) {
    b.push({ kind: 'invoke', stage: 'advise', botId: advisor.id, officeId: linked.id, role: 'advisor', note: `Meeting input: ${advisor.name}` });
  }
  const manager = seatBot(bots, linked.id, 'manager');
  if (manager && manager.engineKind !== 'coordinator') {
    b.push({ kind: 'invoke', stage: 'plan', botId: manager.id, officeId: linked.id, role: 'manager', note: 'Manager work brief' });
    b.push({ kind: 'relay', stage: 'handoff', botId: null, officeId: linked.id, role: 'relay', fromOfficeId: linked.id, toOfficeId: targetOffice.id, note: `Brief → ${targetOffice.name}` });
  } else {
    b.push({ kind: 'relay', stage: 'handoff', botId: null, officeId: linked.id, role: 'relay', fromOfficeId: linked.id, toOfficeId: targetOffice.id, note: `No manager: objective → ${targetOffice.name}` });
  }
}

/** Work-office stages: supervisor brief → relay → ALL enabled workers in
 * seat order → supervisor aggregate. Returns false when the office has no
 * usable worker at compile time (the Studio bypasses it with a note). */
export function compileOfficeTail(
  b: StepBuilder,
  input: RouteInput,
  request: MuxBotTaskRequest,
  office: MuxBotOffice,
  management: MuxBotOffice | null = null,
  /** Dispatch packages only: seat-role constraint (null = any authoring
   * seat; reviewers never author unless the package asks for a reviewer). */
  packageRole?: MuxBotSeatRole | null,
): boolean {
  const { bots } = input;
  const explicitWorkers = request.selectedWorkerIds
    .map((id) => bots.find((x) => x.id === id) ?? null)
    .filter((x): x is MuxBotAssignment => x !== null && x.enabled && x.roleId === 'worker' && x.officeId === office.id);
  const pool = explicitWorkers.length > 0 ? explicitWorkers : occupied(bots, office.id, 'worker');
  const workers = packageRole === undefined ? pool : pool.filter((w) => canAuthor(w, packageRole));
  if (workers.length === 0) return false;

  const supervisor = seatBot(bots, office.id, 'supervisor');
  const supervisorActive = supervisor !== null && supervisor.engineKind !== 'coordinator';
  if (supervisorActive) {
    b.push({ kind: 'invoke', stage: 'brief', botId: supervisor!.id, officeId: office.id, role: 'supervisor', note: 'Supervisor work instructions' });
    b.push({ kind: 'relay', stage: 'handoff', botId: null, officeId: office.id, role: 'relay', note: 'Instructions → workers' });
  } else {
    // Honest substitution: workers receive the objective/brief directly.
    b.push({ kind: 'relay', stage: 'handoff', botId: null, officeId: office.id, role: 'relay', note: 'No supervisor seated — workers act on the brief directly' });
  }

  for (const worker of workers) {
    b.push({ kind: 'invoke', stage: 'execute', botId: worker.id, officeId: office.id, role: 'worker', note: `Execute: ${worker.name}` });
    // Intra-office result relay — self-edge, no drawn edge, no pulse.
    b.push({ kind: 'relay', stage: 'result', botId: null, officeId: office.id, role: 'relay', fromOfficeId: office.id, note: 'Result → office' });
  }

  if (supervisorActive) {
    b.push({ kind: 'invoke', stage: 'aggregate', botId: supervisor!.id, officeId: office.id, role: 'aggregator', note: 'Aggregate worker results' });
  }
  if (management) {
    const manager = seatBot(bots, management.id, 'manager');
    if (manager && manager.engineKind !== 'coordinator') {
      b.push({ kind: 'relay', stage: 'return', botId: null, officeId: management.id, role: 'relay', fromOfficeId: office.id, note: 'Results → Management' });
      b.push({ kind: 'invoke', stage: 'summarize', botId: manager.id, officeId: management.id, role: 'manager', note: 'Final summary' });
    }
  }
  return true;
}

/** Dispatch-tail resolution: the inserted steps plus the role they carry,
 * or the reason the packet cannot execute in the office. 'no-staff' keeps
 * the honest staffing bypass; 'role-ambiguous' and 'role-required' fail
 * closed — an untyped packet never fans out across seats and the executor
 * seat is never inferred (office-layer work-packet role law). */
export type DispatchTailResult =
  | { readonly ok: true; readonly steps: MuxBotRouteStep[]; readonly role: MuxBotSeatRole | null; readonly inferred: boolean }
  | { readonly ok: false; readonly reason: 'no-staff' | 'role-ambiguous' | 'role-required'; readonly roles?: readonly MuxBotSeatRole[] };

/** The work-office tail one dispatch packet executes: supervisor brief →
 * workers → aggregate — WITHOUT the management return tail (the route owns
 * one final 'Results → Management' + summary for the whole run). `seed`
 * namespaces generated step ids per packet so tails never collide. */
export function resolveDispatchTail(
  input: RouteInput,
  request: MuxBotTaskRequest,
  officeId: string,
  seed: number,
  packageRole: MuxBotSeatRole | null = null,
): DispatchTailResult {
  const office = input.offices.find((o) => o.id === officeId && o.projectId === input.project.id && o.enabled && o.type === 'work');
  if (!office) return { ok: false, reason: 'no-staff' };
  const resolution = resolvePacketRole(input.bots, office.id, packageRole);
  if (resolution.kind === 'ambiguous') return { ok: false, reason: 'role-ambiguous', roles: resolution.roles };
  if (resolution.kind === 'executor-explicit-required') return { ok: false, reason: 'role-required' };
  const role = resolution.kind === 'resolved' ? resolution.role : null;
  const b = new StepBuilder();
  b.reseed(seed);
  if (!compileOfficeTail(b, input, request, office, null, role)) return { ok: false, reason: 'no-staff' };
  return { ok: true, steps: role !== null ? b.steps.map((s) => ({ ...s, seatRole: role })) : b.steps, role, inferred: resolution.kind === 'resolved' && resolution.inferred };
}

/** Append the resolved office tail after a target-office choice resolves
 * (kept for routes persisted before the Studio SOP). */
export function resolveOfficeTail(
  input: RouteInput,
  request: MuxBotTaskRequest,
  officeId: string,
): MuxBotRouteStep[] | null {
  const office = input.offices.find((o) => o.id === officeId && o.projectId === input.project.id && o.enabled && o.type === 'work');
  if (!office) return null;
  const management = input.offices.find((o) => o.projectId === input.project.id && o.type === 'management' && o.enabled) ?? null;
  const b = new StepBuilder();
  b.reseed(1000); // tail step ids are namespaced; never collide with head
  compileTeamHead(b, input, request, management, office);
  if (!compileOfficeTail(b, input, request, office, management)) return null;
  return b.steps;
}

function finalize(steps: MuxBotRouteStep[], tailPending: boolean): CompiledRoute {
  const invocations = steps.filter((s) => s.kind === 'invoke').length;
  const jev = steps.filter((s) => s.kind === 'jev-choice').length;
  if (invocations > MUXBOT_LIMITS.maxInvocationsPerJob)
    return { ok: false, error: { code: 'budget-exceeded', message: `Route exceeds the ${MUXBOT_LIMITS.maxInvocationsPerJob}-invocation budget.` }, steps: [], tailPending: false };
  if (jev > MUXBOT_LIMITS.maxJevPerJob)
    return { ok: false, error: { code: 'budget-exceeded', message: 'Route exceeds the coordinator decision budget.' }, steps: [], tailPending: false };
  // Zero invoke steps is only acceptable when a bounded runtime choice
  // (worker or target office) will introduce them at resolve time.
  const resolvable = steps.some((s) => (s.offeredIds?.length ?? 0) > 0);
  if (invocations === 0 && !tailPending && !resolvable)
    return { ok: false, error: { code: 'no-executor', message: 'Add or select an executor for this task.' }, steps: [], tailPending: false };
  return { ok: true, error: null, steps, tailPending };
}
