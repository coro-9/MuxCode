// Office Operating Layer — acceptance matrix for the core runtime law.
// Offices are functional departments: MANAGEMENT = control plane, WORK =
// domain plane. Seat role, office function and model assignment are three
// separate axes. Pure-layer laws + store enforcement + a full runner pass
// through a generic work-graph template (fixture engines only — zero real
// provider turns).

import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { JsonStore } from '@muse-code-desktop/persistence';
import { MuxBotStore, MUXBOT_BLANK, migrateOfficeLayer, type MuxBotData } from './store.js';
import { MuxBotRunner } from './runner.js';
import type { BotInvoker, InvokeRequest } from './invoker.js';
import {
  MUXBOT_OFFICE_LAYER_VERSION,
  MUXBOT_WORKGRAPH_VERSION,
  officeClassFor,
  type MuxBotJob,
  type MuxBotOffice,
  type MuxBotWorkGraphTemplate,
  type MuxBotWorkPacket,
} from '../../muxbot/contracts.js';
import {
  auditOffices,
  authorizeHandoff,
  canAuthor,
  chooseReviewer,
  coordinatorMay,
  defaultSeatRole,
  dispatchNeedsDecision,
  eligibleOffices,
  isCoordinatorDomainWork,
  isManagement,
  officeFacts,
  packageReadiness,
  parseFollowUpRequest,
  parseReviewVerdict,
  reviewTransition,
  seatRoleOf,
  synthesisReadiness,
  validatePlan,
  validateSeatRole,
} from '../../muxbot/office-layer.js';

// ── Fixture helpers ──────────────────────────────────────────────────────────

const office = (id: string, type: 'management' | 'work', over: Partial<MuxBotOffice> = {}): MuxBotOffice => ({
  id, projectId: 'p', revision: 1, type, officeClass: officeClassFor(type),
  department: type === 'management' ? null : 'custom', capabilities: [],
  name: id, description: '', workflowProfile: 'custom', position: { x: 0, y: 0 },
  parentManagementOfficeId: null, slots: {}, enabled: true, ...over,
});
const bot = (id: string, officeId: string, over: Record<string, unknown> = {}): any => ({
  id, projectId: 'p', officeId, slotKey: 'worker-1', revision: 1, name: id,
  enabled: true, engineKind: 'provider', providerId: 'prov', connectionId: 'c',
  accountId: 'a', modelId: 'm', providerLabel: null, modelLabel: null,
  roleId: 'worker', seatRole: 'worker', specialization: null, instructions: '',
  workspaceBinding: { kind: 'inherit' }, permissionPolicy: 'ask', connectorSelection: [], ...over,
});
const pkt = (taskId: string, allowedOfficeIds: string[], over: Partial<MuxBotWorkPacket> = {}): MuxBotWorkPacket => ({
  taskId, title: taskId, instructions: 'do it', allowedOfficeIds,
  preferredOfficeId: allowedOfficeIds[0] ?? null, required: true,
  dependsOnTaskIds: [], completionCriteria: [], ...over,
});

// ── OFFICE CLASS (items 1–5) ─────────────────────────────────────────────────

test('office class is first-class: MANAGEMENT vs WORK derived from type', () => {
  assert.equal(officeClassFor('management'), 'MANAGEMENT');
  assert.equal(officeClassFor('work'), 'WORK');
  assert.ok(isManagement(office('m', 'management')));
  assert.ok(!isManagement(office('w', 'work')));
  const mgmt = officeFacts(office('m', 'management', { department: 'research', capabilities: ['x'] } as any));
  assert.deepEqual(mgmt, { officeClass: 'MANAGEMENT', department: null, capabilities: [] }, 'Management never carries department/capabilities');
  const work = officeFacts(office('w', 'work', { department: 'research', capabilities: ['research'] }));
  assert.deepEqual(work, { officeClass: 'WORK', department: 'research', capabilities: ['research'] });
});

test('department metadata persists; unknown values fall back deterministically', () => {
  assert.equal(officeFacts(office('w', 'work', { department: 'quant' })).department, 'quant');
  // Legacy/unknown department values migrate to the profile-derived default.
  assert.equal(officeFacts(office('w', 'work', { department: 'bogus' as any, workflowProfile: 'coding' })).department, 'development');
  assert.equal(officeFacts(office('w', 'work', { department: null, workflowProfile: 'research' })).department, 'research');
  // Capability tags are bounded lowercase words; junk is dropped.
  assert.deepEqual(officeFacts(office('w', 'work', { capabilities: ['ok-tag', 'Bad Tag', 'x'.repeat(40)] })).capabilities, ['ok-tag']);
});

// ── MANAGEMENT RESTRICTION (items 6–11) ──────────────────────────────────────

test('Manager plans, Coordinator routes — but Management never executes domain work', () => {
  const mgmt = office('m', 'management');
  const work = office('w', 'work');
  const seats = [bot('astra', 'm', { slotKey: 'manager', seatRole: 'manager', roleId: 'manager' }), bot('jev', 'm', { slotKey: 'coordinator', seatRole: 'coordinator', roleId: 'coordinator', engineKind: 'coordinator' })];
  // Planning/coordination seats are lawful in Management.
  assert.equal(validateSeatRole(mgmt, 'manager', 'manager'), null);
  assert.equal(validateSeatRole(mgmt, 'coordinator', 'coordinator'), null);
  // Domain roles in the control plane are rejected with a named code.
  for (const role of ['worker', 'researcher', 'reviewer', 'executor', 'qa', 'security', 'analyst'] as const)
    assert.equal(validateSeatRole(mgmt, 'meeting-1', role)?.code, 'invalid-management-role', `${role} must not seat in Management`);
  // A Manager seat in a Work office is equally invalid (control leaks down).
  assert.equal(validateSeatRole(work, 'worker-1', 'manager')?.code, 'invalid-seat-role');
  // Management can never be an eligible domain target.
  const plan = { packets: [pkt('w1', ['w'])], relations: [] };
  const v = validatePlan({ source: 'manager', objective: '', acceptanceCriteria: [], packets: plan.packets }, [mgmt, work], seats);
  assert.ok(v.ok);
  const bad = validatePlan({ source: 'manager', objective: '', acceptanceCriteria: [], packets: [pkt('w1', ['m'])] }, [mgmt, work], seats);
  assert.equal(bad.rejection?.code, 'management-domain-work', 'Manager-assigned domain work to the control plane');
});

test('missing eligible work office escalates/fails closed — never silently re-routes', () => {
  const mgmt = office('m', 'management');
  const work = office('w', 'work', { capabilities: ['security'] });
  const plan = { source: 'manager' as const, objective: '', acceptanceCriteria: [], packets: [pkt('w1', ['w'], { capability: 'quant' })] };
  const v = validatePlan(plan, [mgmt, work], []);
  assert.equal(v.rejection, null);
  assert.equal(v.ok, false, 'the packet survives the plan but cannot execute');
  assert.equal(v.escalations[0]?.code, 'no-eligible-office');
  // The eligibility report names the capability mismatch.
  const { eligible, rejected } = eligibleOffices(plan.packets[0], [mgmt, work], []);
  assert.equal(eligible.length, 0);
  assert.equal(rejected[0].reason, 'capability-mismatch');
  // Disabled offices are equally ineligible.
  const v2 = validatePlan({ ...plan, packets: [pkt('w1', ['w'])] }, [mgmt, { ...work, enabled: false }], []);
  assert.equal(v2.escalations[0]?.code, 'no-eligible-office');
});

// ── SEAT ROLE (items 12–15) ─────────────────────────────────────────────────

test('seat role is independent from provider/model — same provider, different roles', () => {
  const a = bot('a', 'w', { seatRole: 'researcher' });
  const b = bot('b', 'w', { seatRole: 'reviewer' });
  assert.equal(a.providerId, b.providerId, 'same provider fills both roles');
  assert.notEqual(seatRoleOf(a), seatRoleOf(b));
  // Legacy rows default deterministically from the slot, not the engine.
  assert.equal(defaultSeatRole('worker-1'), 'worker');
  assert.equal(defaultSeatRole('supervisor'), 'lead');
  assert.equal(defaultSeatRole('meeting-2'), 'advisor');
  assert.equal(defaultSeatRole('manager'), 'manager');
  assert.equal(seatRoleOf(bot('c', 'w', { seatRole: 'bogus' })), 'worker', 'invalid persisted role heals to the slot default');
});

// ── WORK PACKAGE + DEPENDENCIES (items 16–25) ────────────────────────────────

test('packet fields persist through the plan — owner, required, deps, review, criteria', () => {
  const p = pkt('qa-packet', ['w'], {
    required: false,
    dependsOnTaskIds: ['impl'],
    review: { required: true, reviewerOfficeId: 'w2', reviewerRole: 'reviewer', maxCorrections: 1, instructions: '' },
    completionCriteria: ['tests pass'],
    capability: 'qa',
    seatRole: 'qa',
  });
  assert.equal(p.allowedOfficeIds[0], 'w');
  assert.equal(p.required, false);
  assert.deepEqual(p.dependsOnTaskIds, ['impl']);
  assert.equal(p.review?.reviewerRole, 'reviewer');
  assert.deepEqual(p.completionCriteria, ['tests pass']);
});

test('dependency readiness state machine: waiting → ready/running → completed; failed deps block', () => {
  const plan = { packets: [pkt('a', ['w']), pkt('b', ['w2'], { dependsOnTaskIds: ['a'] }), pkt('c', ['w2'], { required: false })] };
  // a pending → b waits on dependency.
  let r = packageReadiness(plan, { a: { execution: 'pending', dispatched: true, review: null }, b: { execution: 'none', dispatched: false, review: null }, c: { execution: 'none', dispatched: false, review: null } });
  assert.equal(r.b.state, 'waiting-dependency');
  assert.equal(r.c.state, 'ready', 'dependency-free optional packet is ready immediately');
  // a completed → b unblocks.
  r = packageReadiness(plan, { a: { execution: 'completed', dispatched: true, review: null }, b: { execution: 'pending', dispatched: true, review: null }, c: { execution: 'none', dispatched: false, review: null } });
  assert.equal(r.b.state, 'running');
  // a failed → b fails dependency-blocked (never waits forever).
  r = packageReadiness(plan, { a: { execution: 'failed', dispatched: true, review: null }, b: { execution: 'none', dispatched: false, review: null }, c: { execution: 'none', dispatched: false, review: null } });
  assert.equal(r.b.state, 'failed');
  assert.equal(r.b.reason, 'dependency-blocked');
  assert.deepEqual(r.b.unmet, [{ taskId: 'a', state: 'failed' }]);
});

// ── VERTICAL + HORIZONTAL ROUTING (items 26–34) ─────────────────────────────

test('handoff law: vertical dispatch/return/escalation; horizontal needs plan authorization', () => {
  const mgmt = office('m', 'management');
  const A = office('A', 'work');
  const B = office('B', 'work');
  const C = office('C', 'work');
  const plan = {
    packets: [pkt('p1', ['A']), pkt('p2', ['B'], { dependsOnTaskIds: ['p1'] })],
    relations: [] as any[],
  };
  const ctx = { plan, offices: [mgmt, A, B, C], ownerOf: { p1: 'A', p2: 'B' } };
  // Vertical: Management dispatches a planned package to its allowed office.
  assert.equal(authorizeHandoff(ctx, { fromOfficeId: 'm', toOfficeId: 'A', relation: 'dispatch', workPackageId: 'p1' }).basis, 'vertical-dispatch');
  assert.equal(authorizeHandoff(ctx, { fromOfficeId: 'A', toOfficeId: 'm', relation: 'return', workPackageId: 'p1' }).basis, 'vertical-return');
  assert.equal(authorizeHandoff(ctx, { fromOfficeId: 'A', toOfficeId: 'm', relation: 'escalation', workPackageId: 'p1' }).basis, 'escalation');
  // A Work office can never hand domain work TO Management.
  assert.equal(authorizeHandoff(ctx, { fromOfficeId: 'A', toOfficeId: 'm', relation: 'dependency', workPackageId: 'p1', sourceWorkPackageId: 'p1' }).allowed, false);
  // Horizontal: the declared dependency A(result)→B authorizes exactly that edge.
  assert.equal(authorizeHandoff(ctx, { fromOfficeId: 'A', toOfficeId: 'B', relation: 'dependency', workPackageId: 'p2', sourceWorkPackageId: 'p1' }).basis, 'dependency');
  // Same direction without a declared dependency/relation: denied.
  assert.equal(authorizeHandoff(ctx, { fromOfficeId: 'B', toOfficeId: 'A', relation: 'dependency', workPackageId: 'p2', sourceWorkPackageId: 'p1' }).allowed, false);
  assert.equal(authorizeHandoff(ctx, { fromOfficeId: 'A', toOfficeId: 'B', relation: 'follow-up', workPackageId: 'p2' }).allowed, false, 'no relation declared → no follow-up');
  // A declared bidirectional collaboration relation authorizes both ways.
  const collab = { plan: { ...plan, relations: [{ fromOfficeId: 'A', toOfficeId: 'B', kind: 'collaboration' as const, bidirectional: true, workPackageId: null, reason: 'declared' }] }, offices: ctx.offices, ownerOf: ctx.ownerOf };
  assert.equal(authorizeHandoff(collab, { fromOfficeId: 'A', toOfficeId: 'B', relation: 'follow-up', workPackageId: 'p2' }).basis, 'plan-relation');
  assert.equal(authorizeHandoff(collab, { fromOfficeId: 'B', toOfficeId: 'A', relation: 'follow-up', workPackageId: 'p2' }).basis, 'plan-relation', 'bidirectional authorizes B→A');
  // The answer leg of an authorized follow-up rides the same relation.
  assert.equal(authorizeHandoff(collab, { fromOfficeId: 'B', toOfficeId: 'A', relation: 'follow-up', workPackageId: 'p2', reply: true }).allowed, true);
  // Management dispatch to an office the plan never assigned is denied.
  assert.equal(authorizeHandoff(ctx, { fromOfficeId: 'm', toOfficeId: 'C', relation: 'dispatch', workPackageId: 'p1' }).allowed, false);
});

// ── REVIEW LAW (items 35–40) ────────────────────────────────────────────────

test('reviewer is a distinct seat, preferring a distinct office — author never self-certifies', () => {
  const A = office('A', 'work');
  const B = office('B', 'work');
  const author = bot('a1', 'A', { seatRole: 'worker' });
  const sameOfficeReviewer = bot('a2', 'A', { slotKey: 'worker-2', seatRole: 'reviewer' });
  const otherOfficeReviewer = bot('b1', 'B', { seatRole: 'reviewer' });
  const p = pkt('p', ['A'], { review: { required: true, reviewerOfficeId: null, reviewerRole: 'reviewer', maxCorrections: 1, instructions: '' } });
  const choice = chooseReviewer(p, 'A', [author.id], [A, B], [author, sameOfficeReviewer, otherOfficeReviewer]);
  assert.equal(choice?.botId, 'b1', 'distinct-office reviewer preferred');
  assert.equal(choice?.sameOffice, false);
  // No other office: the same-office reviewer still qualifies (author excluded).
  const only = chooseReviewer(p, 'A', [author.id], [A], [author, sameOfficeReviewer]);
  assert.equal(only?.botId, 'a2');
  assert.equal(only?.sameOffice, true);
  // No reviewer seat at all → null (escalation), never the author.
  assert.equal(chooseReviewer(p, 'A', [author.id], [A], [author]), null);
});

test('review transitions: PASS closes, CHALLENGE bounded-corrects, REJECT/malformed blocks', () => {
  assert.deepEqual(reviewTransition({ rounds: 1 }, 'PASS', 1), { state: 'passed', action: 'close' });
  assert.deepEqual(reviewTransition({ rounds: 1 }, 'CHALLENGE', 2), { state: 'challenged', action: 'correct' });
  assert.deepEqual(reviewTransition({ rounds: 3 }, 'CHALLENGE', 2), { state: 'unresolved', action: 'block' }, 'past the bound → blocked');
  assert.deepEqual(reviewTransition({ rounds: 1 }, 'REJECT', 2), { state: 'rejected', action: 'block' });
  assert.deepEqual(reviewTransition({ rounds: 1 }, null, 2), { state: 'blocked', action: 'block' }, 'malformed verdict never passes');
  // Verdict parsing: strict JSON first, leading token otherwise.
  assert.equal(parseReviewVerdict('{"verdict":"PASS","reasons":["ok"]}')?.verdict, 'PASS');
  assert.equal(parseReviewVerdict('CHALLENGE: needs a null check')?.verdict, 'CHALLENGE');
  assert.equal(parseReviewVerdict('looks fine to me'), null, 'unparseable text is not a verdict');
  assert.equal(parseReviewVerdict('{"verdict":"APPROVE"}'), null, 'unknown verdict word rejected');
});

// ── SYNTHESIS READINESS (items 41–45) ───────────────────────────────────────

test('synthesis eligibility: all required terminal + reviews passed; optional never blocks', () => {
  const plan = { packets: [pkt('a', ['w']), pkt('b', ['w'], { dependsOnTaskIds: ['a'], review: { required: true, reviewerOfficeId: null, reviewerRole: 'reviewer', maxCorrections: 1, instructions: '' } }), pkt('opt', ['w'], { required: false })] };
  const ready = (facts: Parameters<typeof packageReadiness>[1]) => synthesisReadiness(plan, packageReadiness(plan, facts));
  // Everything required completed + review passed → eligible.
  assert.equal(ready({ a: { execution: 'completed', dispatched: true, review: null }, b: { execution: 'completed', dispatched: true, review: { state: 'passed' } }, opt: { execution: 'failed', dispatched: true, review: null } }).eligible, true, 'failed OPTIONAL packet never blocks');
  // Required packet incomplete → blocked.
  const blocked = ready({ a: { execution: 'completed', dispatched: true, review: null }, b: { execution: 'pending', dispatched: true, review: null }, opt: { execution: 'none', dispatched: false, review: null } });
  assert.equal(blocked.eligible, false);
  assert.equal(blocked.blockers[0].reason, 'package-incomplete');
  // Review pending → named blocker.
  const reviewOpen = ready({ a: { execution: 'completed', dispatched: true, review: null }, b: { execution: 'completed', dispatched: true, review: { state: 'in-review' } }, opt: { execution: 'none', dispatched: false, review: null } });
  assert.equal(reviewOpen.blockers[0].reason, 'review-pending');
  // Dependency pending → named blocker.
  const depOpen = ready({ a: { execution: 'pending', dispatched: true, review: null }, b: { execution: 'none', dispatched: false, review: null }, opt: { execution: 'none', dispatched: false, review: null } });
  assert.equal(depOpen.blockers.find((x) => x.taskId === 'b')?.reason, 'dependency-pending');
});

// ── JEV AUTHORITY (items 46–50) ─────────────────────────────────────────────

test('coordinator actions are bounded; Jev never authors, relays cost no model call', () => {
  assert.ok(coordinatorMay('route-handoff') && coordinatorMay('escalate') && coordinatorMay('track-dependency'));
  assert.ok(!coordinatorMay('code') && !coordinatorMay('web-search'));
  const jev = bot('jev', 'm', { slotKey: 'coordinator', seatRole: 'coordinator', roleId: 'coordinator', engineKind: 'coordinator' });
  // A coordinator seat on an invoke step is domain work — fenced.
  assert.equal(isCoordinatorDomainWork(jev, { kind: 'invoke', role: 'worker' }), true);
  // Its only lawful invocation is a bounded multi-option choice.
  assert.equal(isCoordinatorDomainWork(jev, { kind: 'jev-choice', role: 'coordinator', offeredIds: ['A', 'B'] }), false);
  // A one-option "choice" is a deterministic assignment — no decision exists.
  assert.equal(dispatchNeedsDecision(['A']), false);
  assert.equal(dispatchNeedsDecision(['A', 'B']), true);
  assert.equal(canAuthor(jev, null), false, 'coordinator seats never author');
});

// ── Store: office/seat validation + migration (items 3–5, 14–15, 58–62) ─────

function make() {
  const dir = mkdtempSync(join(tmpdir(), 'muxbot-layer-'));
  const inner = new JsonStore<{ version: 1; data: MuxBotData }>(join(dir, 'm.json'), { version: 1, data: MUXBOT_BLANK });
  let n = 0;
  const store = new MuxBotStore(inner, { id: () => `id${(++n).toString(36).padStart(6, '0')}` });
  return { store, dir };
}

test('store: work offices carry department/capabilities; Management refuses them', async () => {
  const { store, dir } = make();
  const d = await store.createProject({ requestId: 'ol', name: 'LayerCo', templateId: 'coding' });
  const created = await store.createOffice({ projectId: d.project.id, type: 'work', name: 'QA Lab', department: 'qa' });
  const qa = created.offices.find((o) => o.name === 'QA Lab')!;
  assert.equal(qa.officeClass, 'WORK');
  assert.equal(qa.department, 'qa');
  assert.deepEqual(qa.capabilities, ['qa', 'testing']);
  await assert.rejects(store.updateOffice({ projectId: d.project.id, officeId: qa.id, department: 'bogus' }), /department/i);
  const mgmt = created.offices.find((o) => o.type === 'management')!;
  await assert.rejects(store.updateOffice({ projectId: d.project.id, officeId: mgmt.id, capabilities: ['x'] }), /control plane/i);
  await assert.rejects(store.updateOffice({ projectId: d.project.id, officeId: mgmt.id, department: 'research' }), /Work office/i);
  rmSync(dir, { recursive: true, force: true, maxRetries: 60, retryDelay: 100 });
});

test('store: seat role is editable independent of engine; invalid management role rejected; effort survives a role edit', async () => {
  const { store, dir } = make();
  const d = await store.createProject({ requestId: 'ol2', name: 'RoleCo', templateId: 'coding' });
  const w = d.offices.find((o) => o.type === 'work')!;
  const mgmt = d.offices.find((o) => o.type === 'management')!;
  const d2 = await store.assignBot({ projectId: d.project.id, officeId: w.id, slotKey: 'worker-1', name: 'Kite', engineKind: 'local', seatRole: 'researcher', reasoning: { mode: 'native', nativeValue: 'max' } });
  const kite = d2.bots.find((b) => b.name === 'Kite')!;
  assert.equal(kite.seatRole, 'researcher');
  assert.equal(kite.engineKind, 'local', 'role change never touches the engine');
  // Edit role again — reasoning effort persists untouched (item 14).
  const d3 = await store.updateBot({ projectId: d.project.id, botId: kite.id, revision: kite.revision, seatRole: 'reviewer' });
  const edited = d3.bots.find((b) => b.id === kite.id)!;
  assert.equal(edited.seatRole, 'reviewer');
  assert.deepEqual(edited.reasoning, { mode: 'native', nativeValue: 'max' });
  // A domain role cannot enter Management; a bogus role is schema-invalid.
  await assert.rejects(store.assignBot({ projectId: d.project.id, officeId: mgmt.id, slotKey: 'meeting-1', name: 'Spy', engineKind: 'local', seatRole: 'researcher' }), /control plane/i);
  await assert.rejects(store.updateBot({ projectId: d.project.id, botId: kite.id, revision: edited.revision, seatRole: 'overlord' }), /seatRole/i);
  // A worker seat cannot hold the Manager role.
  await assert.rejects(store.updateBot({ projectId: d.project.id, botId: kite.id, revision: edited.revision, seatRole: 'manager' }), /Management office/i);
  rmSync(dir, { recursive: true, force: true, maxRetries: 60, retryDelay: 100 });
});

test('legacy migration: offices/seats normalized deterministically, events untouched, idempotent', () => {
  const data = structuredClone(MUXBOT_BLANK);
  data.projects.push({ id: 'p', schemaVersion: 1, revision: 1, name: 'Legacy', templateId: 'coding', workspaceRef: null, connectorRefs: [], officeIds: ['m', 'w'], enabledToolIds: [], camera: { x: 0, y: 0, scale: 1 }, createdAt: 't', updatedAt: 't' });
  // Legacy rows lack officeClass/department/capabilities/seatRole entirely.
  data.offices.push({ id: 'm', projectId: 'p', revision: 1, type: 'management', name: '', description: '', workflowProfile: 'custom', position: { x: 0, y: 0 }, parentManagementOfficeId: null, slots: {}, enabled: true } as any);
  data.offices.push({ id: 'w', projectId: 'p', revision: 1, type: 'work', name: '', description: '', workflowProfile: 'coding', position: { x: 0, y: 0 }, parentManagementOfficeId: 'm', slots: {}, enabled: true } as any);
  data.bots.push(bot('old-worker', 'w', { seatRole: undefined }));
  data.events.push({ eventId: 'e1', projectId: 'p', jobId: null, botId: null, stepId: null, seq: 1, at: 't', kind: 'project', payload: { action: 'created' }, evidenceClass: 'runtime' } as any);
  const r1 = migrateOfficeLayer(data);
  assert.equal(r1.officesNormalized, 2);
  assert.equal(r1.seatRolesDefaulted, 1);
  assert.equal(data.offices.find((o) => o.id === 'm')!.officeClass, 'MANAGEMENT');
  const w = data.offices.find((o) => o.id === 'w')!;
  assert.equal(w.officeClass, 'WORK');
  assert.equal(w.department, 'development', 'profile-derived department');
  assert.deepEqual(w.capabilities, [], 'legacy offices stay general — eligible for any package');
  assert.equal(data.bots[0].seatRole, 'worker');
  assert.equal(data.officeLayerVersion, MUXBOT_OFFICE_LAYER_VERSION);
  assert.deepEqual(data.events.map((e) => e.eventId), ['e1'], 'historical events untouched');
  const r2 = migrateOfficeLayer(data);
  assert.equal(r2.officesNormalized, 0, 'idempotent second pass');
  assert.equal(r2.fromVersion, MUXBOT_OFFICE_LAYER_VERSION);
});

test('audit flags control-plane violations without rewriting rows', () => {
  const mgmt = office('m', 'management');
  const issues = auditOffices([mgmt, office('w', 'work')], [bot('rogue', 'm', { slotKey: 'meeting-1', seatRole: 'researcher' })]);
  assert.equal(issues[0]?.code, 'management-domain-seat');
  assert.equal(issues[0]?.officeId, 'm');
});

// ── Runner integration: generic work-graph template (items 26–40, 51–55) ────

const TERMINAL = new Set(['completed', 'failed', 'cancelled', 'interrupted', 'outcome-unknown']);
async function untilTerminal(store: MuxBotStore, p: string, j: string): Promise<MuxBotJob> {
  const end = Date.now() + 8000;
  for (;;) {
    const { job } = await store.getJob(p, j);
    if (TERMINAL.has(job.state)) {
      await new Promise((r) => setTimeout(r, 60));
      return (await store.getJob(p, j)).job;
    }
    if (Date.now() > end) throw new Error(`timeout; state=${job.state}`);
    await new Promise((r) => setTimeout(r, 15));
  }
}

/** Answers per seat: a value may be a string or a queue of strings (earlier
 * invocations consume the queue in order — CHALLENGE → PASS review loops). */
class LayerInvoker {
  calls: InvokeRequest[] = [];
  perBot: Record<string, string | string[]> = {};
  async invoke(req: InvokeRequest) {
    this.calls.push(req);
    const v = this.perBot[req.bot.name];
    const text = Array.isArray(v) ? v.shift() ?? v.at(-1) ?? `done:${req.bot.name}` : v ?? `done:${req.bot.name}`;
    return { text, stopped: false, providerSessionId: 's', providerRunId: 'r' };
  }
  async cancel() {}
  async decide() {}
  async preflight() {}
}

class LayerCoordinator {
  calls: { question: string; options: readonly { id: string }[] }[] = [];
  answers: string[] = [];
  async choose(input: { question: string; options: readonly { id: string; label: string; description: string }[] }) {
    this.calls.push(input);
    return { choice: this.answers[this.calls.length - 1] ?? input.options[0].id, confidence: 0.9, model: 'jev', latencyMs: 1, inputTokens: null, outputTokens: null };
  }
}

function runnerFor(store: MuxBotStore, invoker: LayerInvoker, coordinator: LayerCoordinator) {
  return new MuxBotRunner({
    store,
    invoker: invoker as unknown as BotInvoker,
    coordinator: coordinator as never,
    workspace: { projectPathFor: async () => { throw new Error('no workspace'); } },
    emit: () => {},
    automationInterlock: () => {},
    id: (() => { let n = 0; return () => `job${(++n).toString(36)}`; })(),
  });
}

/** Generic 3-office template: Management (Morgan+Relay), Office A (two
 * author seats + a reviewer), Office B (one author). A work graph declares
 * a → b dependency, a required independent review on b, and a declared A↔B
 * collaboration — the Trading shape without any Trading code. */
async function seeded3(store: MuxBotStore) {
  const d = await store.createProject({ requestId: 'rl', name: 'LayerRun', templateId: 'coding' });
  const mgmt = d.offices.find((o) => o.type === 'management')!;
  const A = d.offices.find((o) => o.type === 'work')!;
  await store.updateOffice({ projectId: d.project.id, officeId: A.id, name: 'Research', department: 'research', capabilities: ['research', 'evidence'] });
  const d2 = await store.createOffice({ projectId: d.project.id, type: 'work', name: 'Quant', department: 'quant' });
  const B = d2.offices.find((o) => o.name === 'Quant')!;
  await store.assignBot({ projectId: d.project.id, officeId: mgmt.id, slotKey: 'manager', name: 'Morgan', engineKind: 'local' });
  await store.assignBot({ projectId: d.project.id, officeId: mgmt.id, slotKey: 'coordinator', name: 'Relay', engineKind: 'coordinator' });
  await store.assignBot({ projectId: d.project.id, officeId: A.id, slotKey: 'worker-1', name: 'Ada', engineKind: 'local', seatRole: 'researcher' });
  await store.assignBot({ projectId: d.project.id, officeId: A.id, slotKey: 'worker-2', name: 'Rey', engineKind: 'local', seatRole: 'reviewer' });
  await store.assignBot({ projectId: d.project.id, officeId: B.id, slotKey: 'worker-1', name: 'Lin', engineKind: 'local', seatRole: 'analyst' });
  return { projectId: d.project.id, mgmt, A, B };
}

const graph = (A: string, B: string, review: MuxBotWorkPacket['review'] = { required: true, reviewerOfficeId: A, reviewerRole: 'reviewer', maxCorrections: 1, instructions: 'Review it.' }) => ({
  version: MUXBOT_WORKGRAPH_VERSION,
  packets: [
    { taskId: 'research', title: 'Research packet', instructions: 'Gather evidence.', allowedOfficeIds: [A], preferredOfficeId: A, required: true, dependsOnTaskIds: [] as string[], completionCriteria: [], capability: 'research', seatRole: 'researcher' as const },
    { taskId: 'quant', title: 'Quant packet', instructions: 'Analyze.', allowedOfficeIds: [B], preferredOfficeId: B, required: true, dependsOnTaskIds: ['research'], completionCriteria: [], capability: 'quant', seatRole: 'analyst' as const, review },
  ],
  relations: [{ fromOfficeId: A, toOfficeId: B, kind: 'collaboration' as const, bidirectional: true, workPackageId: null, reason: 'declared A↔B collaboration' }],
  synthesisInstructions: 'Adjudicate.',
});

/** Attach a work graph to the project the same way the Trading template does
 * — as declarative configuration on the project row. */
async function seedGraph(store: MuxBotStore, projectId: string, g: MuxBotWorkGraphTemplate): Promise<void> {
  await (store as unknown as { mutate(fn: (d: MuxBotData) => void): Promise<void> }).mutate((d) => {
    d.projects.find((p) => p.id === projectId)!.workGraph = g;
  });
}

test('runner: template work graph executes via the generic layer — dependency, review, final return', async () => {
  const { store, dir } = make();
  const invoker = new LayerInvoker();
  const coordinator = new LayerCoordinator();
  const runner = runnerFor(store, invoker, coordinator);
  const { projectId, mgmt, A, B } = await seeded3(store);
  await seedGraph(store, projectId, graph(A.id, B.id));
  // Empty Manager plan → the declared template IS the plan (source 'template').
  invoker.perBot = { Morgan: '', Rey: '{"verdict":"PASS","reasons":["sound"]}' };
  const job = await runner.start({
    projectId, clientRequestId: 'ol-run', objective: 'Run the declared work graph',
    targetMode: 'team', targetOfficeId: null, targetBotId: null, selectedWorkerIds: [], advisorIds: [],
  });
  const done = await untilTerminal(store, projectId, job.id);
  assert.equal(done.state, 'completed', `failed: ${done.error ?? ''}`);
  assert.equal(done.dispatchPlan?.source, 'template');
  assert.equal(done.dispatchPlan?.templateApplied, true);
  // Every packet pinned to its single allowed office — zero coordinator calls.
  assert.equal(coordinator.calls.length, 0, 'pinned packets never consume a coordinator model call');
  const events = await store.listActivity(projectId, job.id);
  // Dependency law: quant's steps come after research completed, linked by a
  // recorded dependency handoff A → B (code-only relay).
  const depRelay = events.find((e) => e.payload.action === 'relay' && e.payload.relation === 'dependency')!;
  assert.equal(depRelay.payload.fromOfficeId, A.id);
  assert.equal(depRelay.payload.toOfficeId, B.id);
  assert.equal(depRelay.payload.workPackageId, 'quant');
  assert.equal(depRelay.payload.sourceWorkPackageId, 'research');
  assert.equal(depRelay.payload.modelCall, false);
  const adaAt = invoker.calls.findIndex((c) => c.bot.name === 'Ada');
  const linAt = invoker.calls.findIndex((c) => c.bot.name === 'Lin');
  assert.ok(adaAt >= 0 && linAt > adaAt, 'quant ran only after research completed');
  // Independent review: Rey (research office) reviewed Lin's quant package —
  // a distinct office, never the author.
  const requested = events.find((e) => e.payload.action === 'review-requested')!;
  assert.equal(requested.payload.workPackageId, 'quant');
  assert.equal(requested.payload.reviewerOfficeId, A.id);
  assert.equal(requested.payload.authorOfficeId, B.id);
  assert.equal(requested.payload.sameOffice, false);
  const verdict = events.find((e) => e.payload.action === 'review-verdict')!;
  assert.equal(verdict.payload.verdict, 'PASS');
  assert.equal(verdict.payload.outcome, 'close');
  // Final return: both package results returned to Management; synthesis ran.
  const ret = events.find((e) => e.payload.action === 'final-return')!;
  assert.equal(ret.payload.toOfficeId, mgmt.id);
  assert.deepEqual((ret.payload.returned as string[]).sort(), ['quant', 'research']);
  assert.equal(ret.payload.synthesisEligible, true);
  assert.ok(done.route.some((s) => s.stage === 'summarize' && s.status === 'completed'), 'Management synthesized');
  // Package state transitions are on the record.
  assert.ok(events.some((e) => e.payload.action === 'work-package' && e.payload.workPackageId === 'quant' && e.payload.state === 'waiting-dependency'), 'quant waited on its dependency');
  rmSync(dir, { recursive: true, force: true, maxRetries: 60, retryDelay: 100 });
});

test('runner: declared A↔B relation authorizes a bounded follow-up with no Manager/Jev model call', async () => {
  const { store, dir } = make();
  const invoker = new LayerInvoker();
  const coordinator = new LayerCoordinator();
  const runner = runnerFor(store, invoker, coordinator);
  const { projectId, A, B } = await seeded3(store);
  await seedGraph(store, projectId, { ...graph(A.id, B.id), packets: graph(A.id, B.id).packets.map((p) => p.taskId === 'quant' ? { ...p, review: null } : p) });
  // Ada (research author) asks the Quant office for a bounded follow-up.
  invoker.perBot = { Morgan: '', Ada: `{"followUp":{"targetOfficeId":"${B.id}","request":"need the volatility table"}}` };
  const job = await runner.start({
    projectId, clientRequestId: 'ol-fu', objective: 'Follow-up over a declared relation',
    targetMode: 'team', targetOfficeId: null, targetBotId: null, selectedWorkerIds: [], advisorIds: [],
  });
  const done = await untilTerminal(store, projectId, job.id);
  assert.equal(done.state, 'completed', `failed: ${done.error ?? ''}`);
  const events = await store.listActivity(projectId, job.id);
  const routed = events.find((e) => e.payload.action === 'follow-up-routed')!;
  assert.equal(routed.payload.fromOfficeId, A.id);
  assert.equal(routed.payload.toOfficeId, B.id);
  assert.equal(routed.payload.modelCall, false);
  assert.equal(routed.payload.by, 'jev-code', 'Jev routed it in code — no relay-only model call');
  // Lin answered; the answer returned to A for integration.
  assert.ok(invoker.calls.some((c) => c.bot.name === 'Lin' && c.prompt.includes('volatility table')), 'follow-up request reached the target seat');
  const adas = invoker.calls.filter((c) => c.bot.name === 'Ada').length;
  assert.ok(adas >= 2, 'author integrated the answer');
  assert.equal(coordinator.calls.length, 0);
  rmSync(dir, { recursive: true, force: true, maxRetries: 60, retryDelay: 100 });
});

test('runner: undeclared cross-office follow-up is blocked and escalated — no uncontrolled group chat', async () => {
  const { store, dir } = make();
  const invoker = new LayerInvoker();
  const coordinator = new LayerCoordinator();
  const runner = runnerFor(store, invoker, coordinator);
  const { projectId, mgmt, A, B } = await seeded3(store);
  await seedGraph(store, projectId, { ...graph(A.id, B.id), relations: [], packets: graph(A.id, B.id).packets.map((p) => ({ ...p, review: null })) });
  // Ada tries a follow-up into Management — and any office — with NO relation.
  invoker.perBot = { Morgan: '', Ada: `{"followUp":{"targetOfficeId":"${mgmt.id}","request":"skip the queue"}}` };
  const job = await runner.start({
    projectId, clientRequestId: 'ol-bad', objective: 'Unauthorized handoff attempt',
    targetMode: 'team', targetOfficeId: null, targetBotId: null, selectedWorkerIds: [], advisorIds: [],
  });
  const done = await untilTerminal(store, projectId, job.id);
  assert.equal(done.state, 'completed', 'the run still completes — only the handoff is denied');
  const events = await store.listActivity(projectId, job.id);
  const blocked = events.find((e) => e.payload.action === 'handoff-blocked')!;
  assert.equal(blocked.payload.relation, 'follow-up');
  assert.equal(blocked.payload.toOfficeId, mgmt.id);
  assert.ok(events.some((e) => e.payload.action === 'escalation' && e.payload.code === 'unauthorized-handoff'), 'escalated to Management');
  assert.equal(invoker.calls.filter((c) => c.bot.name === 'Lin').length, 1, 'no follow-up invocation was created');
  rmSync(dir, { recursive: true, force: true, maxRetries: 60, retryDelay: 100 });
});

test('runner: CHALLENGE routes a bounded correction back to the author, then re-reviews to PASS', async () => {
  const { store, dir } = make();
  const invoker = new LayerInvoker();
  const coordinator = new LayerCoordinator();
  const runner = runnerFor(store, invoker, coordinator);
  const { projectId, A, B } = await seeded3(store);
  await seedGraph(store, projectId, graph(A.id, B.id));
  invoker.perBot = { Morgan: '', Rey: ['{"verdict":"CHALLENGE","reasons":["missing drawdown bound"]}', '{"verdict":"PASS","reasons":["fixed"]}'] };
  const job = await runner.start({
    projectId, clientRequestId: 'ol-ch', objective: 'Review challenge loop',
    targetMode: 'team', targetOfficeId: null, targetBotId: null, selectedWorkerIds: [], advisorIds: [],
  });
  const done = await untilTerminal(store, projectId, job.id);
  assert.equal(done.state, 'completed', `failed: ${done.error ?? ''}`);
  const events = await store.listActivity(projectId, job.id);
  const verdicts = events.filter((e) => e.payload.action === 'review-verdict').map((e) => e.payload.verdict);
  assert.deepEqual(verdicts, ['CHALLENGE', 'PASS']);
  const correction = events.find((e) => e.payload.action === 'review-correction')!;
  assert.equal(correction.payload.relation, 'review-challenge');
  // The correction invoked the AUTHOR (Lin in B), then returned to Rey.
  assert.equal(invoker.calls.filter((c) => c.bot.name === 'Lin').length, 2, 'original + correction');
  assert.equal(invoker.calls.filter((c) => c.bot.name === 'Rey').length, 2, 'two review rounds');
  assert.ok(events.some((e) => e.payload.action === 'final-return' && e.payload.synthesisEligible === true));
  rmSync(dir, { recursive: true, force: true, maxRetries: 60, retryDelay: 100 });
});

test('runner: REJECT blocks required completion — synthesis withheld, run fails', async () => {
  const { store, dir } = make();
  const invoker = new LayerInvoker();
  const coordinator = new LayerCoordinator();
  const runner = runnerFor(store, invoker, coordinator);
  const { projectId, A, B } = await seeded3(store);
  await seedGraph(store, projectId, graph(A.id, B.id));
  invoker.perBot = { Morgan: '', Rey: '{"verdict":"REJECT","reasons":["unsound"]}' };
  const job = await runner.start({
    projectId, clientRequestId: 'ol-rj', objective: 'Rejected required review',
    targetMode: 'team', targetOfficeId: null, targetBotId: null, selectedWorkerIds: [], advisorIds: [],
  });
  const done = await untilTerminal(store, projectId, job.id);
  assert.equal(done.state, 'failed', 'a rejected REQUIRED review fails the run');
  const events = await store.listActivity(projectId, job.id);
  const ret = events.find((e) => e.payload.action === 'final-return')!;
  assert.equal(ret.payload.synthesisEligible, false, 'synthesis never ran');
  assert.ok((ret.payload.blockers as { reason: string }[]).some((b) => b.reason === 'review-rejected'));
  rmSync(dir, { recursive: true, force: true, maxRetries: 60, retryDelay: 100 });
});
